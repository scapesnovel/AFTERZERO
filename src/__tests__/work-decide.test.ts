/** E4c.3c: a day of AFTERZERO's own decisions, from a pretend source and a pretend model to jobs in the protected registry. The owner sets the
 * limits once and does nothing more. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideRound, QUESTIONS_PER_ROUND, type Round } from "../economy/work/decide.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, WorkRegistryError, type Place } from "../economy/work/protected-store.js";
import type { SourceRequest } from "../economy/work/source.js";
import { listRequests } from "../economy/work/store.js";
import { syntheticOrders } from "../economy/orders.js";
import type { Capacity } from "../hosting/review.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { fits, pretendModel, type Ad } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";

const world = vi.hoisted(() => ({ capacity: { memoryUsedPct: 10, diskUsedPct: 10 } as Capacity, book: null as null | ((real: never) => unknown) }));
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => world.capacity }));
vi.mock("../ledger/reports.js", async load => {
  const real = await load<typeof import("../ledger/reports.js")>();
  return { ...real, financialReport: (...args: Parameters<typeof real.financialReport>) => { const report = real.financialReport(...args); return world.book ? world.book(report as never) : report; } };
});

const FILE = syntheticOrders(), HEADER = FILE.slice(0, FILE.indexOf("\n") + 1), MINUTE = 60_000, OPENS = Date.parse("2026-12-28T05:00:00Z");
/** An ad in words of its own with a file of its own, so that no two are the same job. */
const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `My shop list no. ${n}`, task: `Same orders twice in this one, please tidy (${n}).`, terms: "I pay when it is right.", priceCents: 100, feesCents: 0,
  input: `${HEADER}ORD-${String(n).padStart(6, "0")},1,2024-02-01,PAD-108,Notebook,1,3.95,North\r\n`, ...change });
let root: string, place: Place, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], judging: (text: Ad) => string | number;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const limits = (change: Partial<WorkPolicy> = {}, rules = {}) => policyFor({
  sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, ...rules })], model: { origin: model.origin, name: "pretend:1b" }, ...change });
const start = (change: Partial<WorkPolicy> = {}, rules = {}) => { registry.setLimits(limits(change, rules)); registry.enable(); };
const round = (signal?: AbortSignal): Promise<Round> => decideRound(state.raw, registry, signal);
const later = (minutes: number) => { clock += minutes * MINUTE; };
const active = () => registry.status().taken.filter(each => each.counts);
const refs = (result: Round) => result.taken.map(each => each.ref);
beforeEach(async () => {
  clock = OPENS; ads = []; judging = () => fits(); world.capacity = { memoryUsedPct: 10, diskUsedPct: 10 }; world.book = null;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-decide-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  source = await pretendSource(() => ({ requests: ads, next: null })); model = await pretendModel(text => judging(text));
  registry = WorkRegistry.init(place);
});
afterEach(async () => {
  await source.close(); await model.close(); state.close(); vi.restoreAllMocks();
  try { registry.close(); } catch { /* Broken on purpose. */ } vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("a day without the owner", () => {
  it("finds, judges and takes jobs in words nobody has reviewed, and goes on by itself the next day", async () => {
    start(); // The last thing the owner does.
    ads = [ad(1, { priceCents: 1 }), ad(2, { title: "Doppelte Bestellungen", task: "Bitte aufräumen." }), ad(3, { title: "Poem", task: "Write a poem about the sea." })];
    judging = text => fits(text.title === "Poem" ? { same_work: false } : {});
    const first = await round();
    expect(first).toMatchObject({ waits: null, asked: 3, left: [], forOwner: 0, reads: [{ end: "complete", counts: { created: 2, skipped: 1 } }] });
    expect(first.taken).toMatchObject([{ minutes: 11 }, { minutes: 11 }]); expect(first.taken.map(each => each.netCents).sort()).toEqual([1, 100]);
    let n = 4, last: Round | undefined;
    for (; n <= 40; n++) {
      later(15); ads = [ad(n)]; last = await round();
      const booked = active().reduce((sum, each) => sum + each.minutes, 0) * MINUTE; expect(clock + booked).toBeLessThanOrEqual(OPENS + 480 * MINUTE);
      if (!last.taken.length) break;
      expect(last, `round ${n}`).toMatchObject({ waits: null, asked: 1, taken: [{ netCents: 100 }], left: [] });
    }
    // The day is full: the minutes that are left are booked. The last job waits for the next day.
    expect(active().length).toBeGreaterThan(15); expect(last).toMatchObject({ waits: null, asked: 1, left: [{ why: "other_jobs" }] });
    clock = OPENS + 480 * MINUTE; expect(await round()).toMatchObject({ waits: "closed", reads: [] });
    clock = OPENS + 1_440 * MINUTE; ads = [];
    const tomorrow = await round(); expect(tomorrow.waits).toBeNull(); expect(refs(tomorrow)).toContain(last!.left[0].ref);
    expect(registry.status().taken.filter(each => each.state === "active").every(each => each.startMs === OPENS + 1_440 * MINUTE)).toBe(true);
  });
  it("asks about the same words once and takes a job once", async () => {
    start(); ads = [ad(1), ad(2)];
    expect(refs(await round())).toEqual(["r000001", "r000002"]); later(15);
    expect(await round()).toMatchObject({ waits: null, asked: 0, taken: [], left: [] }); expect(model.seen).toHaveLength(2);
    registry.cancel(1); later(15); expect(await round()).toMatchObject({ taken: [], left: [] }); expect(active()).toHaveLength(1);
  });
  it("reads at most its share of new words in one round and the rest in the next", async () => {
    start({ maxOutstanding: 40 }); ads = Array.from({ length: QUESTIONS_PER_ROUND + 6 }, (_, i) => ad(i + 1));
    const first = await round(); expect(first.asked).toBe(QUESTIONS_PER_ROUND); expect(first.taken).toHaveLength(QUESTIONS_PER_ROUND);
    later(15); expect(await round()).toMatchObject({ asked: 6, taken: { length: 6 } });
  });
  it("leaves the owner's cases to the owner and goes on with the others", async () => {
    start(); ads = [ad(1, { title: "Sign our contract" }), ad(2), ad(3, { title: "Find me staff" }), ad(4)];
    judging = text => fits(text.title.startsWith("Sign") ? { needs: ["contract"] } : text.title.startsWith("Find") ? { needs: ["hiring"] } : {});
    expect(await round()).toMatchObject({ waits: null, forOwner: 1, taken: [{ ref: "r000002" }, { ref: "r000004" }] });
    expect(listRequests(state.raw).map(each => each.state)).toEqual(["held", "ready", "excluded", "ready"]);
  });
});

describe("the plan of the day", () => {
  it("takes the jobs that pay most when not all fit, in the order of their deadlines", async () => {
    start({ window: { startMinuteUtc: 300, minutes: 25 } });
    ads = [ad(1, { priceCents: 100 }), ad(2, { priceCents: 900, due: "2026-12-28T05:24Z" }), ad(3, { priceCents: 500, due: "2026-12-28T05:12Z" })];
    const result = await round(); expect(result.taken.map(each => each.netCents)).toEqual([500, 900]);
    expect(result.left).toEqual([{ ref: "r000001", why: "other_jobs" }]);
  });
  it("counts the booked jobs before a new deadline", async () => {
    start(); ads = [ad(1)]; await round(); later(1);
    ads = [ad(2, { due: "2026-12-28T05:20Z" }), ad(3, { due: "2026-12-28T05:24Z" })];
    later(-1); clock += 15 * MINUTE; ads = [ad(2, { due: "2026-12-28T05:36Z" }), ad(3, { due: "2026-12-28T05:38Z" })];
    expect(await round()).toMatchObject({ taken: [{ ref: "r000003" }], left: [{ ref: "r000002", why: "too_late" }] });
  });
  it("plans the new jobs behind the booked ones, so that the better paid one is not lost", async () => {
    start(); ads = [ad(1)]; await round(); later(15);
    ads = [ad(2, { due: "2026-12-28T05:37Z" }), ad(3, { due: "2026-12-28T05:45Z", priceCents: 900 }), ad(4, { due: "2026-12-28T05:48Z" })];
    expect(await round()).toMatchObject({ taken: [{ netCents: 900 }, { ref: "r000004" }], left: [{ ref: "r000002", why: "other_jobs" }] });
  });
  it("fills the places that are left and leaves the others for later", async () => {
    start({ maxOutstanding: 2 }); ads = [ad(1), ad(2), ad(3)];
    expect(await round()).toMatchObject({ waits: null, taken: { length: 2 }, left: [{ why: "other_jobs" }] });
  });
  it("goes on with the others when one no longer fits at the moment of taking", async () => {
    start({ window: { startMinuteUtc: 300, minutes: 22 } }); ads = [ad(1), ad(2)];
    const take = registry.take.bind(registry); vi.spyOn(registry, "take").mockImplementationOnce(jobs => { clock += 1; return take(jobs); });
    expect(await round()).toMatchObject({ waits: null, taken: [{ ref: "r000001" }], left: [{ ref: "r000002", why: "time" }] });
  });
  it("takes the same demand once, however often it is listed", async () => {
    start(); const { id: _id, ...same } = ad(1); ads = [ad(1), { ...same, id: "again" }];
    expect(await round()).toMatchObject({ taken: [{ ref: "r000001" }], left: [] }); expect(listRequests(state.raw)[1]).toMatchObject({ state: "held", reasons: ["duplicate"] });
  });
  it("frees the place of a job that can no longer be done in time", async () => {
    start(); ads = [ad(1, { due: "2026-12-28T05:40Z" })]; await round(); expect(active()).toHaveLength(1);
    later(35); ads = [ad(2)]; expect(await round()).toMatchObject({ taken: [{ ref: "r000002" }] });
    expect(registry.status().taken.map(each => each.state)).toEqual(["expired", "active"]);
  });
  it("leaves out what a limit refuses and takes the rest", async () => {
    start({ minNetCents: 100 }); ads = [ad(1, { priceCents: 99 }), ad(2), ad(3, { priceCents: 101 })];
    expect(await round()).toMatchObject({ taken: { length: 2 }, left: [{ ref: "r000001", why: "pays_too_little" }] });
  });
  it("frees the place of a job whose request changed or closed, and decides on the new words", async () => {
    start({ maxOutstanding: 2 }); ads = [ad(1), ad(2)]; await round(); later(15);
    ads = [ad(1, { priceCents: 700 }), ad(2, { status: "closed" }), ad(3)];
    const next = await round();
    expect(next.taken.map(each => [each.ref, each.revision, each.netCents])).toEqual([["r000001", 2, 700], ["r000003", 1, 100]]);
    expect(registry.status().taken.map(each => [each.ref, each.revision, each.state])).toEqual([["r000001", 1, "expired"], ["r000002", 1, "expired"], ["r000001", 2, "active"], ["r000003", 1, "active"]]);
  });
});

describe("when nothing can be taken for now", () => {
  it("waits while it is off, outside the hours, and asks no source and no model", async () => {
    ads = [ad(1)]; expect(await round()).toMatchObject({ waits: "new", reads: [] });
    registry.setLimits(limits()); expect(await round()).toMatchObject({ waits: "new_limits" }); registry.enable();
    requestWorkStop(place); expect(await round()).toMatchObject({ waits: "stopped" }); registry.enable();
    clock = OPENS - 1; expect((await round()).waits).toBe("clock"); clock = OPENS + 480 * MINUTE; expect(await round()).toMatchObject({ waits: "closed" });
    expect(source.calls).toEqual([]); expect(model.seen).toEqual([]);
  });
  it("waits for the machine and the books, from both sides of their limits, and goes on by itself", async () => {
    start({ maxMemoryPercent: 80, maxDiskPercent: 70, minCashCents: 5 }); ads = [ad(1)];
    const cash = (availableCents: number, more = {}) => { world.book = real => ({ ...(real as object), bookCashCents: availableCents, availableCents, ...more }); };
    cash(5);
    for (const [capacity, waits] of [[{ memoryUsedPct: 81, diskUsedPct: 1 }, "machine_busy"], [{ memoryUsedPct: 1, diskUsedPct: 71 }, "machine_busy"], [{ memoryUsedPct: null, diskUsedPct: 1 }, "machine_unknown"], [{ memoryUsedPct: 1, diskUsedPct: null }, "machine_unknown"]] as const) {
      world.capacity = capacity; expect(await round()).toMatchObject({ waits, reads: [] });
    }
    world.capacity = { memoryUsedPct: 80, diskUsedPct: 70 };
    cash(4); expect(await round()).toMatchObject({ waits: "cash", reads: [] });
    cash(0, { bookCashCents: 5, committedCents: 9, shortfallCents: 4 }); expect(await round()).toMatchObject({ waits: "cash" });
    cash(5, { shortfallCents: 1 }); expect(await round()).toMatchObject({ waits: "books" });
    world.book = () => { throw new Error("damaged books"); }; expect(await round()).toMatchObject({ waits: "books" });
    cash(5); expect(await round()).toMatchObject({ waits: null, taken: [{ ref: "r000001" }] });
  });
  it("waits while more is promised than there is, also when no cash is asked for", async () => {
    start(); ads = [ad(1)]; world.book = real => ({ ...(real as object), bookCashCents: 5, committedCents: 9, availableCents: 0, shortfallCents: 4 });
    expect(await round()).toMatchObject({ waits: "cash", taken: [] });
  });
  it("measures again before it takes, because reading and judging take time", async () => {
    start(); ads = [ad(1)]; judging = () => { world.capacity = { memoryUsedPct: 99, diskUsedPct: 10 }; return fits(); };
    expect(await round()).toMatchObject({ waits: "machine_busy", taken: [], reads: [{ end: "complete", ready: 1 }] });
    world.capacity = { memoryUsedPct: 10, diskUsedPct: 10 }; later(15); expect(await round()).toMatchObject({ taken: [{ ref: "r000001" }] });
  });
  it("goes on with known words when the model is away", async () => {
    start(); ads = [ad(1)]; judging = () => 503;
    expect(await round()).toMatchObject({ waits: null, asked: 1, taken: [] }); later(15); judging = () => fits();
    expect(await round()).toMatchObject({ asked: 1, taken: [{ ref: "r000001" }] });
  });
});

describe("the owner's stop in the middle", () => {
  it("drops the page while it is judging and takes nothing", async () => {
    start(); ads = [ad(1)]; judging = () => { requestWorkStop(place); return fits(); };
    expect(await round()).toMatchObject({ waits: "stopped", taken: [], reads: [{ end: "rules", counts: { created: 0 } }] });
    registry.enable(); judging = () => fits(); later(15); expect(await round()).toMatchObject({ taken: [{ ref: "r000001" }] });
  });
  it("counts at the very moment of taking", async () => {
    start(); ads = [ad(1)]; const status = registry.status.bind(registry); let asked = 0;
    vi.spyOn(registry, "take").mockImplementationOnce(jobs => { requestWorkStop(place); return WorkRegistry.prototype.take.call(registry, jobs); });
    expect(await round()).toMatchObject({ waits: "stopped", taken: [], left: [] }); expect(asked++).toBe(0); expect(status().total).toBe(0);
  });
  it("takes nothing that was ready before when the program is told to end", async () => {
    start(); ads = [ad(1)]; judging = () => { world.capacity = { memoryUsedPct: 99, diskUsedPct: 10 }; return fits(); }; await round();
    world.capacity = { memoryUsedPct: 10, diskUsedPct: 10 }; later(15); expect(listRequests(state.raw)[0].ready).toBe(true);
    expect(await round(AbortSignal.abort())).toMatchObject({ taken: [] }); expect(registry.status().total).toBe(0);
  });
  it("ends the round when the program itself is told to end", async () => {
    start(); ads = [ad(1)]; const end = new AbortController(); judging = () => { end.abort(); return fits(); };
    expect(await round(end.signal)).toMatchObject({ waits: null, taken: [], reads: [{ end: "stopped" }] }); expect(registry.status().total).toBe(0);
  });
});

describe("damage, kills and a second program", () => {
  it("decides nothing on damaged requests", async () => {
    start(); ads = [ad(1)]; await round(); later(15);
    const guard = state.raw.prepare("SELECT sql FROM sqlite_schema WHERE name = 'work_request_no_update'").pluck().get() as string;
    state.raw.exec(`DROP TRIGGER work_request_no_update; UPDATE work_requests SET gross_cents = 900000; ${guard}`);
    await expect(round()).rejects.toThrow(/Damaged/); expect(registry.status().total).toBe(1);
  });
  it("puts no word of an ad into the registry", async () => {
    start(); ads = [ad(1, { title: "private-word-7731" })]; await round();
    for (const name of fs.readdirSync(place.root)) expect(fs.readFileSync(path.join(place.root, name)).toString("latin1")).not.toMatch(/private-word|Same orders|job-1/);
  });
  it.each(["inside", "before", "after"] as const)("takes every job once when killed %s its step", async moment => {
    start(); ads = [ad(1), ad(2)]; registry.close();
    const child = (kill: boolean) => new Promise<{ signal: NodeJS.Signals | null; out: string; err: string }>(done => {
      const script = `
        import fs from "node:fs"; import Database from "better-sqlite3";
        import { decideRound } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/decide.ts", import.meta.url)))};
        import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
        import { createDatabase } from ${JSON.stringify(fileURLToPath(new URL("../state/database.ts", import.meta.url)))};
        Date.now = () => ${clock};
        const moment = ${JSON.stringify(kill ? moment : "none")}, kill = () => process.kill(process.pid, "SIGKILL"), rename = fs.renameSync.bind(fs), prepare = Database.prototype.prepare;
        let taking = false; const take = WorkRegistry.prototype.take; WorkRegistry.prototype.take = function (jobs) { taking = true; return take.call(this, jobs); };
        fs.renameSync = (from, to) => { const hit = taking && String(to) === ${JSON.stringify(place.witness)}; if (hit && moment === "before") kill(); rename(from, to); if (hit && moment === "after") kill(); };
        Database.prototype.prepare = function (sql) { if (taking && moment === "inside" && sql.startsWith("UPDATE meta SET generation")) kill(); return prepare.call(this, sql); };
        const state = createDatabase(${JSON.stringify(path.join(root, "state.db"))}), registry = WorkRegistry.open(${JSON.stringify(place)});
        const result = await decideRound(state.raw, registry); console.log(JSON.stringify(result.taken.map(each => each.ref))); registry.close(); state.close();`;
      import("node:child_process").then(({ spawn }) => {
        const proc = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
        let out = "", err = ""; proc.stdout.on("data", chunk => { out += String(chunk); }); proc.stderr.on("data", chunk => { err += String(chunk); }); proc.once("exit", (_code, signal) => done({ signal, out, err }));
      });
    });
    // The real machine is measured here, so the limits leave it room.
    registry = WorkRegistry.open(place); registry.setLimits(limits({ maxMemoryPercent: 89, maxDiskPercent: 89 })); registry.enable(); registry.close();
    const first = await child(true); expect(first.signal, first.err).toBe("SIGKILL"); later(15);
    const second = await child(false); expect(second.signal, second.err).toBeNull();
    expect(JSON.parse(second.out)).toEqual(moment === "inside" ? ["r000001", "r000002"] : []);
    registry = WorkRegistry.open(place); expect(active().map(each => each.ref)).toEqual(["r000001", "r000002"]);
  });
  it("lets no second program decide beside the first", () => {
    start(); const second = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      try { WorkRegistry.open(${JSON.stringify(place)}); console.log("open"); } catch { console.log("refused"); }`], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(second.stdout.trim()).toBe("refused"); expect(() => WorkRegistry.open(place)).toThrow(WorkRegistryError);
  });
});
