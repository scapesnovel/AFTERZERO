/** E4c.4a: the program that runs AFTERZERO's decisions. The owner starts it once and does nothing more. A pretend source and a pretend model on
 * this machine, one user: the agent's database is made to look like another user's, as it is in real use (scripts/debug/e4c4-two-users.sh). */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseWorkCommand, runWorkCommand, WORK_USAGE, WorkControlError } from "../economy/work/owner.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { runWork, workProgram, type Line } from "../economy/work/service.js";
import { listRequests } from "../economy/work/store.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { ad, openRules } from "./work-ads-fixture.js";
import { fits, pretendModel, type Ad } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { pretendSource } from "./work-source-server.js";

const world = vi.hoisted(() => ({ busy: false }));
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: world.busy ? 99 : 10, diskUsedPct: 10 }) }));

const MINUTE = 60_000, DAY = 1_440 * MINUTE, OPENS = Date.parse("2026-12-28T05:00:00Z"), HOURS = 480;
let root: string, place: Place, config: string, database: string, clock: number, ads: object[], judging: (text: Ad) => string | number, end: AbortController, lines: Line[];
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const put = (name: string, value: unknown) => { const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file; };
const control = (kind: string, ...rest: string[]) => runWorkCommand(parseWorkCommand([kind, config, ...rest]));
const limits = (change: Partial<WorkPolicy> = {}) => policyFor({ sources: [openRules(source.origin)], model: { origin: model.origin, name: "pretend:1b" }, maxOutstanding: 40, ...change });
/** Everything the owner does. */
const setUp = async (change: Partial<WorkPolicy> = {}) => { await control("init"); await control("limits", put("limits.json", limits(change))); await control("enable"); };
/** Runs until the clock stands at `untilMs`, one minute for each round. `each` is what happens in between. */
const run = (untilMs: number, each: () => unknown = () => {}, once = false) => runWork(place, database, { once, signal: end.signal, say: line => { lines.push(line); }, everyMs: MINUTE, lookMs: MINUTE,
  rest: async () => { clock += MINUTE; await each(); if (clock >= untilMs) end.abort(); } });
const taken = () => { const view = WorkRegistry.view(place); try { return view.status().taken; } finally { view.close(); } };
const agent = <T>(work: (db: Database.Database) => T, file = database): T => { const db = createDatabase(file); try { return work(db.raw); } finally { db.close(); } };
/** What the file of the agent's database looks like to the program. */
let seem: (file: string, stat: fs.Stats) => fs.Stats;
beforeEach(async () => {
  clock = OPENS; ads = []; judging = () => fits(); end = new AbortController(); lines = []; world.busy = false; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-service-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 }; config = put("config.json", { version: 1, ...place });
  const folder = path.join(root, "agent"); fs.mkdirSync(folder); database = path.join(folder, "state.db"); const state = createDatabase(database); getOrCreateLocalIdentity(state); state.close();
  seem = (_file, stat) => Object.assign(Object.create(Object.getPrototypeOf(stat) as object) as fs.Stats, stat, { uid: place.modelUid });
  const real = fs.lstatSync; vi.spyOn(fs, "lstatSync").mockImplementation(((file: string, options?: object) => { const stat = real(file, options as undefined); return stat && file === database ? seem(file, stat) : stat; }) as typeof fs.lstatSync);
  source = await pretendSource(() => ({ requests: ads, next: null })); model = await pretendModel(text => judging(text));
});
afterEach(async () => { await source.close(); await model.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("a program that runs by itself", () => {
  it("finds, judges and takes jobs for two days without the owner", async () => {
    await setUp(); let n = 0; // From here on nobody does anything.
    expect(await run(OPENS + DAY + 60 * MINUTE, () => { if (clock % (15 * MINUTE) === 0 && clock < OPENS + 200 * MINUTE) ads = [...ads.slice(-9), ad(++n, { priceCents: 1 })]; })).toEqual({ ended: "told_to_end" });
    const jobs = taken(); expect(new Set(jobs.map(each => each.startMs))).toEqual(new Set([OPENS, OPENS + DAY])); expect(jobs.filter(each => each.startMs === OPENS)).toHaveLength(n); expect(jobs.every(each => each.netCents === 1)).toBe(true);
    // It says what it took and when the reason to wait changed, not each of its 1,500 rounds.
    expect(lines.flatMap(each => each.taken).length).toBe(jobs.length); expect(lines.filter(each => !each.taken.length).map(each => each.waits)).toEqual([null, "closed"]); expect(lines.at(-1)!.waits).toBeNull();
    expect(model.seen).toHaveLength(n); expect(source.calls.length).toBeLessThan(45);
  });
  it("waits for a busy machine, a clock behind its last decision and a model that is away, and goes on by itself", async () => {
    await setUp(); ads = [ad(1)]; world.busy = true; const seen: (string | null)[] = []; let back = false;
    await run(OPENS + 90 * MINUTE, () => {
      seen.push(lines.at(-1)!.waits); const minute = (clock - OPENS) / MINUTE;
      if (minute === 5) { world.busy = false; judging = () => 503; } if (minute === 40) judging = () => fits(); if (minute === 60 && !back) { back = true; clock -= 20 * MINUTE; }
    });
    expect([...new Set(seen)]).toEqual(["machine_busy", null, "clock"]); expect(lines.at(-1)!.waits).toBeNull(); expect(taken()).toMatchObject([{ ref: "r000001", state: "active" }]);
  });
  it("says when a source cannot be read and when it can again", async () => {
    await setUp(); let down = true; await source.close(); source = await pretendSource(() => down ? { status: 500, body: "secret-word" } : { requests: [], next: null });
    await control("limits", put("limits.json", limits())); await control("enable"); await run(OPENS + 90 * MINUTE, () => { if (clock === OPENS + 20 * MINUTE) down = false; });
    expect(lines.map(each => each.sources)).toEqual([{ o0001: "refused" }, { o0001: "complete" }]); expect(JSON.stringify(lines)).not.toContain("secret-word");
  });
  it("does one round and no more when asked for one", async () => {
    await setUp(); ads = [ad(1), ad(2, { title: "Sign no. 2" }), ad(3, { priceCents: 1_000, due: "2026-12-28T05:12Z" }), ad(4, { due: "2026-12-28T05:12Z" })]; judging = text => fits(text.title.startsWith("Sign") ? { needs: ["contract"] } : {});
    expect(await run(OPENS, undefined, true)).toEqual({ ended: "once" });
    expect(lines).toEqual([{ at: "2026-12-28T05:00:00.000Z", waits: null, sources: { o0001: "complete" }, asked: 4, taken: [{ id: 1, ref: "r000003", source: "o0001", minutes: 11, netCents: 1_000 }, { id: 2, ref: "r000001", source: "o0001", minutes: 11, netCents: 100 }], left: { other_jobs: 1 }, forOwner: 1 }]);
    await run(OPENS, undefined, true); expect(lines[1]).toMatchObject({ asked: 0, taken: [], left: { too_late: 1 }, forOwner: 1 }); // A round always speaks when it was asked for.
  });
});

describe("the owner and the program", () => {
  it.each<[string, () => unknown]>([["his control", () => control("stop")], ["the request itself", () => requestWorkStop(place)]])("ends at his stop by %s, and lets go of the registry", async (_what, stop) => {
    await setUp(); ads = [ad(1)]; let stopped = 0;
    expect(await run(OPENS + 60 * MINUTE, async () => { if (clock === OPENS + 2 * MINUTE) { await stop(); stopped = clock; } })).toEqual({ ended: "stopped" }); expect(clock).toBe(stopped);
    expect(await run(OPENS + 60 * MINUTE)).toEqual({ ended: "stopped" }); expect(lines).toHaveLength(1); // It does not start again before he switches it on.
    await control("enable"); expect(await run(clock + 5 * MINUTE)).toEqual({ ended: "told_to_end" });
  });
  it("needs nothing of the agent while it is off", async () => {
    await control("init"); fs.rmSync(path.dirname(database), { recursive: true }); expect(await run(OPENS + 60 * MINUTE)).toEqual({ ended: "new" });
    await control("limits", put("limits.json", limits())); expect(await run(OPENS + 60 * MINUTE)).toEqual({ ended: "new_limits" }); expect(source.calls).toEqual([]);
  });
  it("stands in his way with a clear word when it is the one that writes, and shows him the status", async () => {
    await setUp(); const said: string[] = [];
    await run(OPENS + 3 * MINUTE, async () => {
      if (said.length) return;
      for (const [kind, ...rest] of [["cancel", "1"], ["enable"], ["limits", put("limits.json", limits())], ["backup", path.join(root, "copy")]]) await control(kind, ...rest).catch((error: Error) => { expect(error).toBeInstanceOf(WorkControlError); said.push(error.message); });
      expect(await control("status")).toMatchObject({ on: true, decides: "AFTERZERO, on every job by itself" });
    });
    expect(said).toHaveLength(4); expect(new Set(said)).toEqual(new Set([expect.stringMatching(/^The control stopped\. The program is running/)])); await expect(control("cancel", "1")).rejects.toThrow("The control stopped. Look at the status first");
  });
  it("takes nothing of a round that is on its way when the program is told to end", async () => {
    await setUp(); ads = [ad(1)]; judging = () => { end.abort(); return fits(); }; expect(await run(OPENS + 60 * MINUTE)).toEqual({ ended: "told_to_end" }); expect(taken()).toEqual([]); expect(lines).toEqual([]);
  });
});

describe("the agent's own database", () => {
  it("may be busy for a while: the round is left out and the next one comes", async () => {
    await setUp(); ads = [ad(1)]; const other = new Database(database); other.exec("BEGIN IMMEDIATE");
    await run(OPENS + 5 * MINUTE, () => { if (clock === OPENS + MINUTE) { expect(lines.at(-1)!.waits).toBe("database"); other.exec("ROLLBACK"); } }); other.close();
    expect(lines.map(each => each.waits)).toEqual(["database", null]); expect(taken()).toHaveLength(1);
  });
  it("may be away or replaced: the program looks again and opens the one that lies there", async () => {
    await setUp(); ads = [ad(1)]; const away = database + "-old"; let files: string[] = [];
    await run(OPENS + 40 * MINUTE, () => {
      const minute = (clock - OPENS) / MINUTE;
      if (minute === 1) { files = fs.readdirSync(path.dirname(database)); for (const name of files) fs.renameSync(path.join(path.dirname(database), name), path.join(path.dirname(database), name.replace("state.db", "state.db-old"))); }
      if (minute === 3) { expect(lines.at(-1)!.waits).toBe("database"); const state = createDatabase(database); getOrCreateLocalIdentity(state); state.close(); ads = [ad(2), ad(1)]; }
    });
    expect(files).toContain("state.db"); expect(agent(db => listRequests(db).map(each => each.ref), away)).toEqual(["r000001"]); expect(agent(listRequests)).toHaveLength(2); expect(taken().filter(each => each.state === "active")).toHaveLength(2);
  });
  it.each<[string, () => unknown]>([["of another user", () => { seem = (_file, stat) => stat; }], ["behind a link", () => { fs.renameSync(database, database + "-real"); fs.symlinkSync(database + "-real", database); }],
    ["with a second name", () => { fs.linkSync(database, database + "-twin"); }], ["that is no file", () => { fs.rmSync(database); fs.mkdirSync(database); }], ["that is no database", () => { fs.writeFileSync(database, "hello"); }],
    ["without an installation", () => { fs.rmSync(database); new Database(database).close(); }], ["with damaged records", () => { agent(db => { db.exec("DROP TRIGGER work_epoch_next"); }); }]])("ends the program with one fixed text when it is one %s", async (_what, change) => {
    await setUp(); ads = [ad(1)]; for (const name of fs.readdirSync(path.dirname(database))) if (name !== "state.db") fs.rmSync(path.join(path.dirname(database), name)); change();
    const error = await workProgram(["run", config, database], end.signal, line => { lines.push(line); }).then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(WorkControlError); expect((error as Error).message).toMatch(/^The program ended\. Look at the status first/); expect((error as Error).message).not.toContain(root); expect(taken()).toEqual([]); expect(lines).toEqual([]);
    await control("cancel", "1").catch((thrown: Error) => { expect(thrown.message).toContain("Look at the status first"); }); // The registry is free again.
  });
});

describe("what can be asked of it", () => {
  it("is one round or running, each in one form, and the owner's controls", async () => {
    const ask = (...options: string[]) => workProgram(options, end.signal, line => { lines.push(line); });
    for (const options of [["run"], ["run", config], ["run", config, "state.db"], ["run", "config.json", database], ["run", config, database, "--force"], ["once", config], ["Run", config, database], ["start", config, database]]) await expect(ask(...options), options.join(" ")).rejects.toThrow(WORK_USAGE);
    expect(await ask()).toEqual({ usage: WORK_USAGE }); await setUp(); expect(await ask("status", config)).toMatchObject({ on: true }); expect(await ask("once", config, database)).toEqual({ ended: "once" }); expect(lines).toHaveLength(1);
    await expect(ask("run", config + "-none", database)).rejects.toThrow("The program ended.");
  });
});

describe("a real process", () => {
  const children: ChildProcess[] = [];
  /** The program itself, with the one user of this test standing in for two. */
  const program = (...options: string[]) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import fs from "node:fs"; const real = fs.lstatSync;
      fs.lstatSync = (file, options) => { const stat = real(file, options); if (stat && file === ${JSON.stringify(database)}) stat.uid = ${place.modelUid}; return stat; };
      process.argv.splice(1, process.argv.length, "main", ...${JSON.stringify(options)}); await import(${JSON.stringify(fileURLToPath(new URL("../economy/work/main.ts", import.meta.url)))});`], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    children.push(child); let out = "", err = ""; child.stdout.on("data", chunk => { out += String(chunk); }); child.stderr.on("data", chunk => { err += String(chunk); });
    const gone = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(done => child.once("close", (code, signal) => done({ code, signal })));
    return { child, gone, out: () => out, err: () => err, says: async (text: string) => { for (let i = 0; i < 400 && !out.includes(text) && child.exitCode === null; i++) await new Promise(done => setTimeout(done, 25)); expect(out + err).toContain(text); } };
  };
  /** The real clock counts here, and the hours are open around it. */
  const real = async (change: Partial<WorkPolicy> = {}) => {
    vi.mocked(Date.now).mockRestore(); const now = Date.now(), minute = (at: number) => new Date(at).toISOString().slice(0, 16) + "Z";
    await setUp({ sources: [openRules(source.origin, { reviewed: minute(now - DAY), validUntil: minute(now + DAY) })], window: { startMinuteUtc: (Math.floor(now / MINUTE) - 60 + 1_440) % 1_440, minutes: 480 }, maxMemoryPercent: 89, maxDiskPercent: 89, ...change });
  };
  afterEach(() => { for (const child of children.splice(0)) child.kill("SIGKILL"); });
  it("takes jobs, lets no second one in, and ends well at the owner's stop", async () => {
    await real(); ads = [ad(1), ad(2)]; const first = program("run", config, database); await first.says('"taken":[{"id":1');
    const second = program("run", config, database); expect(await second.gone).toEqual({ code: 1, signal: null }); expect(second.err()).toMatch(/^The program ended\. .*\n$/); expect(second.out()).toBe("");
    await control("stop"); expect(await first.gone).toEqual({ code: 0, signal: null }); expect(first.out()).toContain('"ended": "stopped"'); expect(first.err()).toBe(""); expect(taken().map(each => each.ref)).toEqual(["r000001", "r000002"]);
    expect(first.out()).not.toMatch(/shop list|orders twice|job-1/);
  });
  it.each(["SIGTERM", "SIGINT"] as const)("ends well when the system says %s, also in the middle of a question", async name => {
    let asked = () => {}; const question = new Promise<void>(done => { asked = done; }), silent = await pretendSource(() => { asked(); return null; });
    try {
      await real({ model: { origin: silent.origin, name: "pretend:1b" } }); ads = [ad(1)]; const child = program("run", config, database); await question; child.child.kill(name);
      expect(await child.gone, child.err()).toEqual({ code: 0, signal: null }); expect(child.out()).toContain('"ended": "told_to_end"'); expect(taken()).toEqual([]);
    } finally { await silent.close(); }
  });
  it("goes on after a kill and takes no job twice", async () => {
    await real(); ads = [ad(1), ad(2)]; const first = program("run", config, database); await first.says('"taken":[{"id":1'); first.child.kill("SIGKILL"); expect((await first.gone).signal).toBe("SIGKILL");
    const second = program("run", config, database); await second.says('"waits":null'); expect(second.out()).toContain('"taken":[]'); second.child.kill("SIGTERM"); expect((await second.gone).code).toBe(0); expect(taken().map(each => [each.id, each.state])).toEqual([[1, "active"], [2, "active"]]);
  });
});
