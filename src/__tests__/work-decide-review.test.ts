/** E4c.3d: what the review of AFTERZERO's own decisions found, from a pretend source and a pretend model to jobs in the protected registry. Each
 * case failed before its repair. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideRound, QUESTIONS_PER_ROUND, type Round } from "../economy/work/decide.js";
import * as stages from "../economy/isolate.js";
import { minutesFor, type Ask } from "../economy/work/judge.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { taskText, termsText, type SourceRules } from "../economy/work/rules.js";
import type { SourceRequest } from "../economy/work/source.js";
import { checkRequest, listRequests, receiveRequest } from "../economy/work/store.js";
import { syntheticOrders } from "../economy/orders.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { estimateRunway } from "../ledger/runway.js";
import { createDatabase } from "../state/database.js";
import { fits, pretendModel, type Ad } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";

const world = vi.hoisted(() => ({ cash: null as null | number }));
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("../ledger/reports.js", async load => {
  const real = await load<typeof import("../ledger/reports.js")>();
  return { ...real, financialReport: (...args: Parameters<typeof real.financialReport>) => {
    const report = real.financialReport(...args), cash = world.cash;
    return cash === null ? report : { ...report, bookCashCents: cash, availableCents: cash, runway: estimateRunway(cash, 300) };
  } };
});

const FILE = syntheticOrders(), HEADER = FILE.slice(0, FILE.indexOf("\n") + 1), MINUTE = 60_000, DAY = 1_440 * MINUTE, OPENS = Date.parse("2026-12-28T05:00:00Z");
const orders = (n: number, lines = 1) => HEADER + Array.from({ length: lines }, (_, i) => `ORD-${String(n).padStart(6, "0")},${i + 1},2024-02-01,PAD-108,Notebook,1,3.95,North\r\n`).join("");
/** An ad in words of its own with a file of its own, so that no two are the same job. */
const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `My shop list no. ${n}`, task: `Same orders twice in this one, please tidy (${n}).`, terms: "I pay when it is right.", priceCents: 100, feesCents: 0, input: orders(n), ...change });
const many = (count: number, from = 1, change: Partial<SourceRequest> = {}) => Array.from({ length: count }, (_, i) => ad(from + i, change));
const approved = (origin: string, change: Partial<SourceRules> = {}) => rulesFor(origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, ...change });
let root: string, place: Place, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], judging: (text: Ad) => string | number;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const open: { close(): Promise<void> }[] = [];
const limits = (change: Partial<WorkPolicy> = {}, rules: Partial<SourceRules> = {}) => policyFor({ sources: [approved(source.origin, rules)], model: { origin: model.origin, name: "pretend:1b" }, ...change });
const start = (change: Partial<WorkPolicy> = {}, rules: Partial<SourceRules> = {}) => { registry.setLimits(limits(change, rules)); registry.enable(); };
const round = (ask?: Ask): Promise<Round> => decideRound(state.raw, registry, undefined, ask);
const later = (minutes: number) => { clock += minutes * MINUTE; };
const active = () => registry.status().taken.filter(each => each.counts);
const refs = (result: Round) => result.taken.map(each => each.ref);
/** One more source with ads of its own. */
async function another(requests: () => object[]) {
  const more = await pretendSource(() => ({ requests: requests(), next: null }));
  open.push(more);
  return more;
}
beforeEach(async () => {
  clock = OPENS; ads = []; judging = () => fits(); world.cash = null;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-decide-review-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  source = await pretendSource(() => ({ requests: ads, next: null })); model = await pretendModel(text => judging(text));
  registry = WorkRegistry.init(place);
});
afterEach(async () => {
  for (const each of [source, model, ...open.splice(0)]) await each.close();
  state.close(); vi.restoreAllMocks(); registry.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("a job that waits for its day", () => {
  it("is taken again each day, also when nothing new turns up or its source is silent about it", async () => {
    start(); ads = [ad(1)]; expect(refs(await round())).toEqual(["r000001"]);
    for (let day = 1; day <= 3; day++) {
      clock = OPENS + day * DAY; ads = day === 2 ? [] : [ad(1)];
      expect(refs(await round()), `day ${day}`).toEqual(["r000001"]); later(15); expect(await round()).toMatchObject({ taken: [], left: [] });
    }
    expect(registry.status().taken.map(each => each.state)).toEqual(["expired", "expired", "expired", "active"]);
  });
});

describe("limits and models that changed", () => {
  it.each<[string, Partial<SourceRules>]>([["rights denied", { rights: "denied" }], ["AI denied", { ai: "denied" }], ["no payout", { payout: "blocked" }], ["no access", { access: "blocked" }], ["higher fees", { feeBps: 9_999 }],
    ["fixed fees", { feesCents: 100 }], ["a higher minimum", { minimumCents: 101 }], ["fewer minutes", { maxMinutes: 10 }], ["fees not known", { feesCents: null }]])("reach a job already on record: %s", async (_what, change) => {
    start(); ads = [ad(1)]; expect(refs(await round())).toEqual(["r000001"]);
    registry.setLimits(limits({}, change)); registry.enable(); later(1);
    const early = await round(); expect(early).toMatchObject({ reads: [], taken: [] }); expect(early.left.map(each => each.ref)).toEqual(["r000001"]); // Its source may not be read again yet.
    later(15); expect(await round()).toMatchObject({ reads: [{ end: "complete" }], taken: [] });
    ads = []; clock = OPENS + DAY; expect(await round()).toMatchObject({ reads: [{ end: "complete" }], taken: [] });
  });
  it("never bring back a job that has left its source, and take one again as soon as it was read there under them", async () => {
    start(); ads = [ad(1), ad(2)]; expect(refs(await round())).toEqual(["r000001", "r000002"]);
    // What its source calls the work changes nothing: a judged job is ours by its words and its file.
    registry.setLimits(limits({}, { validUntil: "2027-01-19T00:00Z", kinds: [] })); registry.enable(); ads = [ad(2)]; later(15);
    expect(await round()).toMatchObject({ asked: 0, taken: [{ ref: "r000002", policy: 2 }], left: [{ ref: "r000001", why: "unseen" }] });
    clock = OPENS + DAY; expect(await round()).toMatchObject({ taken: [{ ref: "r000002" }], left: [{ ref: "r000001", why: "unseen" }] });
  });
  it("ask a new model about every job before one is taken", async () => {
    start(); ads = [ad(1), ad(2)]; await round();
    registry.setLimits(limits({ model: { origin: model.origin, name: "other:1b" } })); registry.enable(); later(1);
    expect(await round()).toMatchObject({ asked: 0, taken: [], left: [{ ref: "r000001", why: "unseen" }, { ref: "r000002", why: "unseen" }] });
    judging = text => fits({ other_duties: text.title.endsWith("1") }); later(15);
    expect(await round()).toMatchObject({ asked: 2, taken: [{ ref: "r000002" }], left: [] }); expect(model.seen.map(each => each.model)).toEqual(["pretend:1b", "pretend:1b", "other:1b", "other:1b"]);
  });
  it("leave a job alone whose source is no longer in them", async () => {
    start(); ads = [ad(1)]; await round(); const more = await another(() => []);
    registry.setLimits(limits({ sources: [approved(more.origin, { source: "o0002" })] })); registry.enable(); later(15);
    expect(await round()).toMatchObject({ reads: [{ source: "o0002" }], taken: [], left: [{ ref: "r000001", why: "no_source" }] });
  });
});

describe("what only the agent's own database says", () => {
  it("is never enough to take a job", async () => {
    start(); ads = [ad(1)]; await round();
    const [{ facts }] = listRequests(state.raw), { ref, step } = receiveRequest(state.raw, { ...facts, sourceRefSha256: "f".repeat(64), taskSha256: "e".repeat(64), inputSha256: "d".repeat(64), grossCents: 4_900 });
    expect(checkRequest(state.raw, ref, step).ready).toBe(true); later(15);
    expect(await round()).toMatchObject({ taken: [], left: [{ ref: "r000002", why: "unseen" }] }); expect(active().map(each => each.ref)).toEqual(["r000001"]);
  });
  it("is noted only for jobs that are in order, so that the registry does not grow with every ad", async () => {
    start({ minNetCents: 50 }); ads = [ad(1), ad(2, { title: "Call my clients" }), ad(3, { priceCents: null }), ad(4, { priceCents: 1 }), ad(5, { title: "Poem" })];
    judging = text => fits(text.title === "Call my clients" ? { other_duties: true } : text.title === "Poem" ? { same_work: false } : {}); expect(await round()).toMatchObject({ taken: [{ ref: "r000001" }] });
    const db = new Database(path.join(place.root, "work.db"), { readonly: true }); try { expect(db.prepare("SELECT count(*) FROM seen").pluck().get()).toBe(2); } finally { db.close(); }
  });
  it("waits for the next read of the source when the round was cut off before the registry knew", async () => {
    start(); ads = [ad(1)]; vi.spyOn(registry, "see").mockImplementationOnce(() => { throw new Error("cut off"); });
    await expect(round()).rejects.toThrow("cut off"); expect(listRequests(state.raw)[0].ready).toBe(true); later(1);
    expect(await round()).toMatchObject({ reads: [], taken: [], left: [{ ref: "r000001", why: "unseen" }] }); later(14);
    expect(await round()).toMatchObject({ asked: 0, taken: [{ ref: "r000001" }] });
  });
  it("tells nothing about a job taken before that database was replaced", async () => {
    start(); ads = [ad(1), ad(2), ad(3)]; expect(refs(await round())).toEqual(["r000001", "r000002", "r000003"]); registry.cancel(1);
    state.close(); state = createDatabase(path.join(root, "replaced.db")); getOrCreateLocalIdentity(state);
    ads = [ad(3), ad(1), ad(2)]; later(15); // Our numbers start again, in another order.
    expect(refs(await round())).toEqual(["r000001", "r000003"]);
    expect(registry.status().taken.map(each => [each.ref, each.state])).toEqual([["r000001", "cancelled"], ["r000002", "expired"], ["r000003", "expired"], ["r000001", "active"], ["r000003", "active"]]);
    clock = OPENS + DAY; expect(await round()).toMatchObject({ taken: { length: 2 }, left: [] }); // The owner cancelled the first ad for good, not its number.
    const cancelled = listRequests(state.raw)[1]; expect(cancelled.ready).toBe(true); expect(active().map(each => each.ref)).not.toContain(cancelled.ref);
  });
});

describe("words the model gives no answer for", () => {
  it("do not keep it from the others", async () => {
    start({ maxOutstanding: 40 }); ads = many(QUESTIONS_PER_ROUND + 1); judging = text => text.title.endsWith(` ${QUESTIONS_PER_ROUND + 1}`) ? fits() : "I cannot say.";
    expect(await round()).toMatchObject({ asked: QUESTIONS_PER_ROUND, taken: [] }); later(15);
    expect(await round()).toMatchObject({ asked: 4, taken: [{ ref: `r0000${QUESTIONS_PER_ROUND + 1}` }] });
    // For the rest of the day each of them gets its turn again, and none of them every time.
    for (let i = 2; i < 32; i++) { later(15); expect((await round()).asked).toBeLessThanOrEqual(3); }
    const times = many(QUESTIONS_PER_ROUND).map(({ title }) => model.seen.filter(each => each.ad.title === title).length);
    expect(Math.min(...times)).toBeGreaterThan(1); expect(Math.max(...times)).toBeLessThan(8);
  });
  it("wait longer each time, at most four hours, and are taken once they are understood", async () => {
    start(); ads = [ad(1)]; judging = () => "?"; const asked: number[] = [];
    for (let minute = 0; minute < 1_440 && asked.length < 8; minute += 15) {
      clock = OPENS + Math.floor(minute / 480) * DAY + (minute % 480) * MINUTE;
      if ((await round()).asked) asked.push(clock);
    }
    expect(asked.slice(1, 6).map((each, i) => (each - asked[i]) / MINUTE)).toEqual([15, 30, 60, 120, 240]); expect(asked[6]).toBe(OPENS + DAY);
    judging = () => fits(); clock = OPENS + 2 * DAY; expect(await round()).toMatchObject({ asked: 1, taken: [{ ref: "r000001" }] });
  });
  it("cost one source its own share, never another's", async () => {
    let day = 0; const more = await another(() => many(2, 500 + 2 * day, { due: "open" }));
    start({ maxOutstanding: 40, sources: [approved(source.origin), approved(more.origin, { source: "o0002" })] }); judging = text => Number(/\d+$/.exec(text.title)![0]) < 500 ? "?" : fits();
    for (; day < 3; day++) {
      ads = many(QUESTIONS_PER_ROUND, 100 * day + 1); // New words that nobody can read, each time.
      expect(await round()).toMatchObject({ asked: QUESTIONS_PER_ROUND / 2 + 2, taken: { length: 2 } }); later(15);
    }
  });
  it("leave their share to the next source, and a source that is not due takes none", async () => {
    let words = many(QUESTIONS_PER_ROUND, 100); const more = await another(() => words);
    start({ maxOutstanding: 80, sources: [approved(source.origin, { everyMinutes: 60 }), approved(more.origin, { source: "o0002" })] }); ads = many(2);
    expect(await round()).toMatchObject({ asked: QUESTIONS_PER_ROUND, reads: [{ source: "o0001" }, { source: "o0002" }] }); expect(model.seen.slice(0, 3).map(each => each.ad.title)).toEqual([ad(1).title, ad(2).title, ad(100).title]);
    later(15); words = many(QUESTIONS_PER_ROUND, 200); expect(await round()).toMatchObject({ asked: QUESTIONS_PER_ROUND, reads: [{ source: "o0002" }] });
  });
});

describe("a model that is away", () => {
  it("is asked six times in a round at most, also over two sources, and everything goes on once it is back", async () => {
    const more = await another(() => many(12, 100)); start({ maxOutstanding: 40, sources: [approved(source.origin), approved(more.origin, { source: "o0002" })] }); ads = many(12); judging = () => 503;
    expect(await round()).toMatchObject({ waits: null, asked: 6, taken: [] }); expect(new Set(model.seen.map(each => each.ad.title.length)).size).toBe(2); // Both were asked about.
    judging = () => fits(); let taken = 0; for (let i = 0; i < 3; i++) { later(15); taken += (await round()).taken.length; }
    expect(taken).toBe(24);
  });
  it("is asked once when nothing runs there, and no word waits for that", async () => {
    start(); ads = many(10); await model.close();
    for (let i = 0; i < 4; i++) { expect(await round()).toMatchObject({ waits: null, asked: 1, taken: [], reads: [{ end: "complete" }] }); later(15); }
    const back: Ask = async () => fits(); expect(await round(back)).toMatchObject({ asked: 10, taken: { length: 10 } });
  });
});

describe("the owner's stop and the end of the hours", () => {
  it.each<[string, () => void, string]>([["stop", () => requestWorkStop(place), "stopped"], ["end of the hours", () => { clock = OPENS + 480 * MINUTE; }, "closed"]])("end the questions at the next one: %s", async (_what, happens, waits) => {
    start(); ads = many(10); judging = () => { happens(); return fits(); };
    expect(await round()).toMatchObject({ waits, asked: 1, taken: [], reads: [{ end: "rules" }] }); expect(model.seen).toHaveLength(1); expect(listRequests(state.raw)).toEqual([]);
    judging = () => fits(); clock = OPENS + DAY; registry.enable(); expect(await round()).toMatchObject({ asked: 9, taken: { length: 10 } }); // The one answer was kept.
  });
  it("count for the words as well: an ad was last seen when its page came, not when the model was done", async () => {
    start(); ads = [ad(1), ad(2)]; judging = () => { later(10); return fits(); }; await round();
    expect(listRequests(state.raw).map(each => [each.facts.observed, each.receivedMs])).toEqual([["2026-12-28T05:00Z", OPENS + 20 * MINUTE], ["2026-12-28T05:00Z", OPENS + 20 * MINUTE]]);
  });
});

describe("the best jobs for the places and the time that are left", () => {
  it.each([["short", 0], ["ample", 1_000_000]])("takes the best paid when places are few and cash is %s", async (_what, cash) => {
    world.cash = cash; start({ maxOutstanding: 2 }); ads = [ad(1, { priceCents: 1 }), ad(2, { priceCents: 4_900 }), ad(3, { priceCents: 2, due: "2026-12-28T06:00Z" }), ad(4, { priceCents: 5_000, due: "2026-12-28T07:00Z" })];
    expect((await round()).taken.map(each => each.netCents)).toEqual([5_000, 4_900]);
  });
  it.each([["short", 0], ["ample", 1_000_000]])("does not give up pay for a minute when the time is short and cash is %s", async (_what, cash) => {
    world.cash = cash; start({ window: { startMinuteUtc: 300, minutes: 22 } }); ads = [ad(1, { priceCents: 1 }), ad(2, { priceCents: 4_900, input: orders(2, 150) })];
    expect(await round()).toMatchObject({ taken: [{ netCents: 4_900, minutes: 12 }], left: [{ ref: "r000001", why: "other_jobs" }] });
  });
  it.each([["short", 0, 100], ["ample", 1_000_000, 200]])("prefers money that comes a day sooner only when cash is %s", async (_what, cash, expected) => {
    const more = await another(() => [ad(9, { priceCents: 200 })]); world.cash = cash; ads = [ad(1)];
    start({ window: { startMinuteUtc: 300, minutes: 21 }, sources: [approved(source.origin), approved(more.origin, { source: "o0002", delayMinutes: 2_880 })] });
    expect((await round()).taken.map(each => each.netCents)).toEqual([expected]);
  });
  it("looks at the best paid ones first when there are more than it can compare", async () => {
    const task = { sha256: taskText("Tidy", "Same as always."), minutes: 20 }, terms = { sha256: termsText("As agreed."), feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0 };
    const known = (n: number, change: Partial<SourceRequest> = {}) => ad(n, { title: "Tidy", task: "Same as always.", terms: "As agreed.", priceCents: 1, due: "2026-12-28T12:00Z", ...change });
    const sources = [approved(source.origin, { tasks: [task], terms: [terms] })]; ads = Array.from({ length: 50 }, (_, i) => known(i + 1));
    for (let i = 1; i <= 5; i++) {
      const more = await another(() => Array.from({ length: 50 }, (_, n) => known(100 * i + n, i === 5 && n === 49 ? { priceCents: 4_900, due: "open" } : {})));
      sources.push(approved(more.origin, { source: `o000${i + 1}`, tasks: [task], terms: [terms] }));
    }
    start({ sources, maxOutstanding: 3 }); const result = await round();
    expect(listRequests(state.raw).filter(each => each.ready)).toHaveLength(300); expect(result).toMatchObject({ asked: 0, taken: { length: 3 }, left: { length: 297 } }); expect(result.taken.map(each => each.netCents)).toContain(4_900);
  });
});

describe("the owner's cancel by an older number", () => {
  it("ends today's copy of the same job and keeps it away", async () => {
    start(); ads = [ad(1), ad(2)]; await round(); clock = OPENS + DAY; await round();
    registry.cancel(1); expect(registry.status().taken.map(each => [each.id, each.ref, each.state])).toEqual([[1, "r000001", "cancelled"], [2, "r000002", "expired"], [3, "r000001", "cancelled"], [4, "r000002", "active"]]);
    later(15); expect(await round()).toMatchObject({ taken: [], left: [] }); clock = OPENS + 2 * DAY; expect(refs(await round())).toEqual(["r000002"]);
  });
});

describe("a file tool that could not run for once", () => {
  const silent = () => { throw new stages.StageAway("no room for another process"); };
  /** Makes the program forget what the tool said about every file so far. */
  const forget = () => { const run = vi.spyOn(stages, "runStage").mockReturnValue("ok"); for (let i = 0; i < 2_001; i++) minutesFor(`${clock} ${i}`); run.mockRestore(); };
  it("says nothing about the file: the job keeps its place and its record", async () => {
    start(); ads = [ad(1), ad(2)]; expect(refs(await round())).toEqual(["r000001", "r000002"]); later(15);
    forget(); vi.spyOn(stages, "runStage").mockImplementationOnce(silent);
    expect(await round()).toMatchObject({ waits: null, reads: [{ end: "complete", counts: { listed: 1, unchanged: 1, revised: 0 } }], taken: [], left: [] });
    expect(listRequests(state.raw).map(each => [each.revision, each.ready])).toEqual([[1, true], [1, true]]); expect(active()).toHaveLength(2);
  });
  it("leaves a new job for the next read, and the others go on", async () => {
    start(); ads = [ad(701), ad(702)]; vi.spyOn(stages, "runStage").mockImplementationOnce(silent);
    expect(await round()).toMatchObject({ asked: 1, reads: [{ end: "complete", counts: { listed: 1, created: 1 } }], taken: { length: 1 } }); later(15);
    expect(await round()).toMatchObject({ asked: 1, reads: [{ counts: { listed: 2, created: 1, unchanged: 1 } }], taken: [{ ref: "r000002" }] });
  });
  it("runs once for a file, however often it is listed", async () => {
    const run = vi.spyOn(stages, "runStage"); start(); ads = [ad(801), ad(802, { input: "a,b\n1,2\n" })];
    for (let i = 0; i < 3; i++) { await round(); later(15); } expect(run).toHaveBeenCalledTimes(2); expect(active()).toHaveLength(1);
  });
  it("is still an error of the program when it is anything else", async () => {
    start(); ads = [ad(1)]; vi.spyOn(registry.memory, "get").mockImplementation(() => { throw new Error("broken program"); });
    await expect(round()).rejects.toThrow("broken program");
  });
});
