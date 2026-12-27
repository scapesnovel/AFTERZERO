/** E4c.3d: what the second review of AFTERZERO's own decisions found: a tool or a model that is away for a while, and many ads and sources that
 * want their turn. A pretend source and a pretend model on this machine only. Each group has cases that failed before its repair (HANDOFF §5). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as stages from "../economy/isolate.js";
import { decideRound, type Round } from "../economy/work/decide.js";
import { minutesFor, wordsKey, type Ask } from "../economy/work/judge.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { taskText, termsText, type SourceRules } from "../economy/work/rules.js";
import type { SourceRequest } from "../economy/work/source.js";
import { listRequests, reviseRequest } from "../economy/work/store.js";
import { syntheticOrders } from "../economy/orders.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { fits, pretendModel, type Ad } from "./work-model-server.js";
import { decided, policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));

const FILE = syntheticOrders(), HEADER = FILE.slice(0, FILE.indexOf("\n") + 1), MINUTE = 60_000, DAY = 1_440 * MINUTE, OPENS = Date.parse("2026-12-28T05:00:00Z");
/** An ad in words of its own with a file of its own, so that no two are the same job. */
const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `My shop list no. ${n}`, task: `Same orders twice in this one, please tidy (${n}).`, terms: "I pay when it is right.", priceCents: 100, feesCents: 0,
  input: `${HEADER}ORD-${String(n).padStart(6, "0")},1,2024-02-01,PAD-108,Notebook,1,3.95,North\r\n`, ...change });
const many = (count: number, from = 1, change: Partial<SourceRequest> = {}) => Array.from({ length: count }, (_, i) => ad(from + i, change));
const approved = (origin: string, change: Partial<SourceRules> = {}) => rulesFor(origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, ...change });
/** The limits of an owner who has reviewed these words. */
const reviewed = { tasks: [{ sha256: taskText("Tidy", "Same as always."), minutes: 20 }], terms: [{ sha256: termsText("As agreed."), feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0 }] };
const known = (n: number, change: Partial<SourceRequest> = {}) => ad(n, { title: "Tidy", task: "Same as always.", terms: "As agreed.", ...change });
let root: string, place: Place, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], pages: ((cursor: string | null) => object) | null, judging: (text: Ad) => string | number;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const open: { close(): Promise<void> }[] = [];
const limits = (change: Partial<WorkPolicy> = {}, rules: Partial<SourceRules> = {}) => policyFor({ sources: [approved(source.origin, rules)], model: { origin: model.origin, name: "pretend:1b" }, maxOutstanding: 40, ...change });
const start = (change: Partial<WorkPolicy> = {}, rules: Partial<SourceRules> = {}) => { registry.setLimits(limits(change, rules)); registry.enable(); };
const round = (ask?: Ask, signal?: AbortSignal): Promise<Round> => decideRound(state.raw, registry, signal, ask);
const later = (minutes: number) => { clock += minutes * MINUTE; };
const active = () => registry.status().taken.filter(each => each.counts);
const number = (text: Ad) => Number(/\d+$/.exec(text.title)![0]);
/** How often the model was asked about the ad with this number. */
const times = (n: number) => model.seen.filter(each => number(each.ad) === n).length;
const misses = (n: number) => registry.memory.misses(wordsKey("pretend:1b", ad(n))).times;
const noted = () => { const db = new Database(path.join(place.root, "work.db"), { readonly: true }); try { return db.prepare("SELECT count(*) FROM seen").pluck().get(); } finally { db.close(); } };
/** Sources of their own beside the first one, each with its ads. */
async function others(...requests: (() => object[])[]) {
  const more = await Promise.all(requests.map(each => pretendSource(() => ({ requests: each(), next: null })))); open.push(...more);
  return [approved(source.origin), ...more.map((each, i) => approved(each.origin, { source: `o000${i + 2}` }))];
}
beforeEach(async () => {
  clock = OPENS; ads = []; pages = null; judging = () => fits(); vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-decide-turns-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  source = await pretendSource(cursor => pages?.(cursor) ?? { requests: ads, next: null }); model = await pretendModel(text => judging(text));
  registry = WorkRegistry.init(place);
});
afterEach(async () => {
  for (const each of [source, model, ...open.splice(0)]) await each.close();
  state.close(); vi.restoreAllMocks(); registry.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("a file tool that cannot run (S1, S8)", () => {
  const silent = () => { throw new stages.StageAway("no room for another process"); };
  /** Makes the program forget what the tool said about every file so far, as a new start does. */
  const forget = () => { const run = vi.spyOn(stages, "runStage").mockReturnValue("ok"); for (let i = 0; i < 2_001; i++) minutesFor(`${clock} ${i}`); run.mockRestore(); };
  it.each<[string, Partial<SourceRequest>]>([["a price below the limit", { priceCents: 2 }], ["an ad that has closed", { status: "closed" }], ["fees above the price", { feesCents: 100 }], ["no AI any more", { ai: "denied" }],
    ["other words", { task: "Something else." }]])("never leaves a job as it was before its ad changed: %s", async (_what, change) => {
    start({ minNetCents: 50 }); ads = [ad(1)]; expect(await round()).toMatchObject({ taken: [{ ref: "r000001" }] });
    forget(); clock = OPENS + DAY; ads = [ad(1, change)]; const run = vi.spyOn(stages, "runStage").mockImplementation(silent);
    expect(await round()).toMatchObject({ asked: 0, taken: [], left: [], reads: [{ end: "complete", counts: { listed: 1, revised: 1 } }] }); expect(listRequests(state.raw)[0]).toMatchObject({ revision: 2, ready: false });
    run.mockRestore(); ads = [ad(1)]; later(15); expect(await round()).toMatchObject({ taken: [{ ref: "r000001", revision: 3, netCents: 100 }] });
  });
  it("never keeps a price that was true only in between", async () => {
    start(); ads = [ad(1)]; await round(); later(15); ads = [ad(1, { priceCents: 700 })]; expect(await round()).toMatchObject({ taken: [{ revision: 2, netCents: 700 }] });
    forget(); later(15); ads = [ad(1)]; const run = vi.spyOn(stages, "runStage").mockImplementation(silent); expect(await round()).toMatchObject({ taken: [], left: [] }); expect(active()).toEqual([]);
    run.mockRestore(); later(15); expect(await round()).toMatchObject({ taken: [{ revision: 4, netCents: 100 }] });
  });
  it("changes nothing on record for a job that stands as it was, whatever AFTERZERO made of it", async () => {
    start(); ads = [ad(1), ad(2, { title: "Call me no. 2" }), ad(3, { title: "Sign no. 3" }), ad(4, { priceCents: null }), ad(5, { title: "Mumble no. 5" })];
    judging = text => number(text) === 2 ? fits({ other_duties: true }) : number(text) === 3 ? fits({ needs: ["contract"] }) : number(text) === 5 ? "?" : fits();
    expect(await round()).toMatchObject({ forOwner: 1, taken: [{ ref: "r000001" }] }); const before = listRequests(state.raw).map(each => [each.revision, each.state, each.reasons]);
    forget(); later(1); later(14); vi.spyOn(stages, "runStage").mockImplementation(silent);
    expect(await round()).toMatchObject({ forOwner: 1, taken: [], left: [], reads: [{ counts: { listed: 0, revised: 0 } }] }); expect(listRequests(state.raw).map(each => [each.revision, each.state, each.reasons])).toEqual(before); expect(active()).toHaveLength(1);
  });
  it("is tried twice in a round, over all sources, and again in the next", async () => {
    start({ sources: await others(() => many(5, 820)) }); ads = many(5, 810); const run = vi.spyOn(stages, "runStage").mockImplementation(silent);
    expect(await round()).toMatchObject({ asked: 0, reads: [{ end: "complete", counts: { listed: 0 } }, { end: "complete", counts: { listed: 0 } }] }); expect(run).toHaveBeenCalledTimes(2);
    later(15); await round(); expect(run).toHaveBeenCalledTimes(4); run.mockRestore(); later(15); expect(await round()).toMatchObject({ asked: 10, taken: { length: 10 } });
  });
  it.each<[string, (end: AbortController) => void]>([["the owner's stop", () => requestWorkStop(place)], ["the end of the program", end => end.abort()], ["the end of the hours", () => { clock = OPENS + 480 * MINUTE; }]])("is not tried after %s", async (_what, happens) => {
    forget(); start(); ads = many(5); const end = new AbortController(), run = vi.spyOn(stages, "runStage").mockImplementation(() => { happens(end); return "ok"; });
    expect(await round(undefined, end.signal)).toMatchObject({ asked: 0, taken: [] }); expect(run).toHaveBeenCalledTimes(1); expect(listRequests(state.raw)).toEqual([]);
  });
});

describe("a job in words the owner reviewed (S2)", () => {
  it.each(["cleanup", "dedupe"])("is taken when his limits call the work %s", async skill => {
    start({}, { ...reviewed, kinds: [{ kind: "csv-cleanup", skill }] }); ads = [known(1)]; expect(await round()).toMatchObject({ asked: 0, taken: [{ ref: "r000001" }], left: [] });
  });
});

describe("a model that was away (S3)", () => {
  it.each([[1, 1, 503], [1, 5, 404], [10, 4, 500], [20, 4, 503]])("costs %i good ads only the time it was away: %i hours of %i", async (count, hours, status) => {
    start(); ads = many(count); judging = () => status;
    for (let i = 0; i < hours * 4; i++) { const { asked, taken } = await round(); expect(taken).toEqual([]); expect(asked).toBeLessThanOrEqual(6); later(15); }
    judging = () => fits(); expect(await round()).toMatchObject({ asked: count, taken: { length: count } });
  });
  it("is asked about three jobs in a round while it stays away, each in its turn", async () => {
    start(); ads = many(7); judging = () => 503; expect((await round()).asked).toBe(6); later(15); expect((await round()).asked).toBeLessThanOrEqual(4);
    for (let i = 0; i < 7; i++) { later(15); expect((await round()).asked).toBe(3); }
    const counts = many(7).map((_, i) => times(i + 1)); expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1); expect(misses(1)).toBe(0);
  });
  it("is noticed as back also behind three jobs that make it fail each time", async () => {
    start(); ads = many(4); judging = () => 503; for (let i = 0; i < 3; i++) { await round(); later(15); }
    judging = text => number(text) === 4 ? fits() : 503; let rounds = 1; while (!(await round()).taken.length && rounds < 9) { rounds++; later(15); }
    expect(rounds).toBeLessThanOrEqual(2);
  });
  it("is told from words that make it fail, which wait longer each time", async () => {
    start(); judging = text => number(text) === 1 ? 503 : fits(); const asked: number[] = [];
    for (let i = 0; i < 32; i++) { ads = [ad(1), ad(100 + i)]; const before = times(1); expect(await round()).toMatchObject({ left: expect.any(Array) }); if (times(1) > before) asked.push(i * 15); later(15); }
    expect(asked).toEqual([0, 15, 45, 105, 225, 465]); expect(misses(1)).toBe(6);
  });
  it.each<[string, (end: AbortController) => Error]>([["nothing runs there any more", () => Object.assign(new Error("refused"), { code: "ECONNREFUSED" })], ["the program ends", end => { end.abort(); return new Error("aborted"); }]])("does not count against the words when %s", async (_what, fails) => {
    start(); ads = [ad(1), ad(2), ad(3)]; const end = new AbortController(); let calls = 0;
    expect(await round(async () => { if (++calls === 1) return fits(); throw fails(end); }, end.signal)).toMatchObject({ asked: 2 }); expect([1, 2, 3].map(misses)).toEqual([0, 0, 0]);
  });
});

describe("words without an answer (S4)", () => {
  it("never hold up new ads for more than their own first try", async () => {
    start({ sources: await others(() => []) }); judging = text => number(text) <= 12 ? 503 : fits(); let missed = 0;
    for (let i = 0; i < 12; i++) {
      ads = [...many(12), ...many(i + 1, 101)]; await round(); later(15); // Twelve that make the model fail stand above one new good ad each time.
      if (i >= 4) expect(times(101 + i), `round ${i + 1}`).toBe(1); else missed += times(101 + i);
    }
    expect(missed).toBe(0); expect(active()).toHaveLength(12); expect(Math.min(...many(12).map((_, i) => times(i + 1)))).toBeGreaterThan(0);
  });
  it.each([[6, 0, 4], [3, 1, 3]])("leave a question for a page further down: %i that make the model fail, %i sources beside this one", async (failing, beside, asked) => {
    pages = cursor => { clock += 1_000; return cursor ? { requests: [ad(9)], next: null } : { requests: many(failing), next: "two" }; };
    start({ sources: await others(...Array.from({ length: beside }, () => () => [])) }); judging = text => number(text) === 9 ? fits() : 503;
    expect(await round()).toMatchObject({ asked: failing, taken: [] }); later(15); expect(await round()).toMatchObject({ asked, taken: [{ netCents: 100 }] });
  });
  it("come after new ads also when their source has room for one failed call", async () => {
    let i = 0; start({ sources: await others(() => [ad(200 + i)], () => [], () => [], () => [], () => []) }); judging = text => number(text) === 1 ? 503 : fits();
    for (; i < 4; i++) { ads = [ad(1), ad(101 + i)]; await round(); later(15); if (i) expect(times(101 + i), `round ${i + 1}`).toBe(1); }
  });
  it("are asked about again for each source by itself", async () => {
    start({ sources: await others(() => many(5, 20)) }); ads = many(5); judging = () => "?"; expect((await round()).asked).toBe(10); later(15); expect((await round()).asked).toBe(6);
  });
  it("get a second try also when the share of their source is small", async () => {
    start({ sources: await others(...Array.from({ length: 5 }, () => () => [])) }); ads = [ad(1)]; judging = () => "?"; await round(); later(15); judging = () => fits(); expect(await round()).toMatchObject({ asked: 1, taken: { length: 1 } });
  });
  it("are asked about once in a round, however often they are listed", async () => {
    start(); const words = { title: "Tidy no. 1", task: "Twice." }; ads = [ad(1, words), ad(2, words), ad(3, words)]; judging = () => "?"; expect(await round()).toMatchObject({ asked: 1 });
  });
  it("wait from the start of their round, not from its end", async () => {
    start(); ads = [ad(1)]; judging = () => { later(5); return "?"; }; await round(); clock = OPENS + 15 * MINUTE; expect(await round()).toMatchObject({ asked: 1 });
  });
});

describe("a row of sources (S5)", () => {
  it("gives each its turn, also when all questions go to words that make the model fail", async () => {
    let n = 1_000; const failing = Array.from({ length: 5 }, () => () => [ad(n += 2)]); // A new one each time: odd numbers fail.
    start({ sources: await others(...failing, () => [ad(2), ad(n += 2)]) }); judging = text => number(text) % 2 ? 503 : fits(); n++;
    const orders: string[][] = [];
    for (let i = 0; i < 3; i++) { ads = [ad(n += 2)]; const { reads, asked } = await round(); expect(asked).toBeLessThanOrEqual(7); orders.push(reads.map(each => each.source!)); later(15); }
    expect(orders.map(each => each[0])).toEqual(["o0001", "o0007", "o0006"]); expect(orders.map(each => each.length)).toEqual([7, 7, 7]); expect(times(2)).toBe(1); expect(active()).toHaveLength(1);
  });
});

describe("a source with more than one page (S6)", () => {
  it("is read on when its new ads of the day are used up, so that jobs further down still count", async () => {
    let from = 100, last: object[] = [ad(1)]; pages = cursor => { clock += 1_000; return cursor ? { requests: last, next: null } : { requests: many(2, from), next: "two" }; };
    start({}, { newPerDay: 3 }); expect(await round()).toMatchObject({ taken: { length: 3 } }); const mine = listRequests(state.raw)[2].ref;
    registry.setLimits(limits({}, { newPerDay: 3, validUntil: "2027-01-19T00:00Z" })); registry.enable(); from = 200; later(15);
    expect(await round()).toMatchObject({ reads: [{ end: "day_limit", counts: { pages: 2, postponed: 2, unchanged: 1 } }], taken: [{ ref: mine, policy: 2 }] });
    last = [ad(1, { status: "closed" })]; from = 300; later(15); expect(await round()).toMatchObject({ reads: [{ end: "day_limit", counts: { pages: 2, revised: 1 } }] }); expect(active()).toEqual([]);
  });
  it("says that new ads had to wait, also at the last page it may read, and an end that needs a pause goes first", async () => {
    pages = cursor => { clock += 1_000; return { requests: many(2, cursor ? 20 : 10), next: cursor ? "three" : "two" }; }; start({}, { newPerDay: 1, pages: 2 });
    expect(await round()).toMatchObject({ reads: [{ end: "day_limit", counts: { pages: 2, created: 1, postponed: 3 } }] }); later(15);
    pages = cursor => { clock += 1_000; return cursor ? { status: 500, body: "" } : { requests: many(2, 30), next: "two" }; }; expect(await round()).toMatchObject({ reads: [{ end: "refused", counts: { pages: 1, postponed: 2 } }] });
  });
});

describe("a cancelled job that the registry knows only by our number", () => {
  it("is passed over like any other", async () => {
    start(); expect(registry.take([decided(1)])).toMatchObject({ taken: [{ ref: "r000001" }] }); registry.cancel(1); ads = [ad(1), ad(2)]; expect(await round()).toMatchObject({ taken: [{ ref: "r000002" }], left: [] });
  });
});

describe("what the registry notes (S7)", () => {
  it("is on record the same way, so it grows no faster than the records", async () => {
    start({}, { ...reviewed, newPerDay: 1 });
    for (let i = 0; i < 4; i++) { ads = many(5).map((_, n) => known(n + 1, { priceCents: 100 + i })); await round(); later(15); }
    expect(listRequests(state.raw)).toMatchObject([{ revision: 4 }]); expect(noted()).toBe(4);
  });
  it("is nothing of a request whose record is full", async () => {
    start({}, reviewed); ads = [known(1)]; await round(); const [{ ref, step, facts }] = listRequests(state.raw); let last = step;
    for (let n = 2; n <= 255; n++) last = reviseRequest(state.raw, ref, last, { ...facts, grossCents: 1_000 + n }).step;
    for (let i = 0; i < 3; i++) { later(15); ads = [known(1, { priceCents: 5_000 + i })]; await round(); } expect(listRequests(state.raw)).toMatchObject([{ revision: 256, ready: false }]); expect(noted()).toBe(1);
  });
  it("is nothing of a page that was dropped", async () => {
    start(); ads = [ad(1)]; judging = () => { requestWorkStop(place); return fits(); }; expect(await round()).toMatchObject({ waits: "stopped" }); expect(noted()).toBe(0);
  });
});
