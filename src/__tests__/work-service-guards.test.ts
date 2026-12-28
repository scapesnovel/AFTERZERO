import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import type Database from "better-sqlite3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { runWork, workProgram, type Line } from "../economy/work/service.js";
import { WorkRegistry, requestWorkStop, type Place } from "../economy/work/protected-store.js";
import { policyFor } from "./work-policy-fixture.js";

const seen = vi.hoisted(() => ({ db: null as Database.Database | null, timeout: 0, calls: 0, pending: false }));
vi.mock("../economy/work/decide.js", () => ({
  decideRound: async (db: Database.Database, _registry: unknown, signal: AbortSignal) => {
    seen.db = db; seen.timeout = Number(db.pragma("busy_timeout", { simple: true })); seen.calls++;
    if (seen.pending) await new Promise<void>(done => { signal.addEventListener("abort", () => done(), { once: true }); });
    return { waits: null, reads: [], asked: 0, taken: [], left: [], forOwner: 0 };
  },
}));
let root: string, place: Place, database: string, config: string, end: AbortController, lines: Line[];
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-28T05:00Z"));
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "service-guards-")));
  fs.mkdirSync(path.join(root, "agent")); database = path.join(root, "agent", "state.db");
  const state = createDatabase(database); getOrCreateLocalIdentity(state); state.close();
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  config = path.join(root, "config.json"); fs.writeFileSync(config, JSON.stringify({ version: 1, ...place }), { mode: 0o600 });
  const registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable(); registry.close();
  const real = fs.lstatSync;
  vi.spyOn(fs, "lstatSync").mockImplementation(((file: string, options?: object) => {
    const stat = real(file, options as undefined);
    return file === database ? Object.assign(Object.create(Object.getPrototypeOf(stat) as object), stat, { uid: place.modelUid }) as fs.Stats : stat;
  }) as typeof fs.lstatSync);
  Object.assign(seen, { db: null, timeout: 0, calls: 0, pending: false }); end = new AbortController(); lines = [];
});
afterEach(() => { end.abort(); vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
const once = () => workProgram(["once", config, database], end.signal, line => { lines.push(line); });

it("refuses a regular owned database when its parent folder is a link", async () => {
  fs.symlinkSync(path.join(root, "agent"), path.join(root, "linked"));
  database = path.join(root, "linked", "state.db");
  await expect(once()).rejects.toThrow("The program ended."); expect(seen.calls).toBe(0);
});
it("refuses a file without an installation before any schema or sidecar is created", async () => {
  for (const name of fs.readdirSync(path.dirname(database))) fs.rmSync(path.join(path.dirname(database), name));
  fs.writeFileSync(database, "");
  const before = fs.readFileSync(database), files = fs.readdirSync(path.dirname(database));
  await expect(once()).rejects.toThrow("The program ended.");
  expect(fs.readFileSync(database)).toEqual(before); expect(fs.readdirSync(path.dirname(database))).toEqual(files);
  expect(seen.calls).toBe(0);
});
it("sets the short wait before the round, closes its database and releases its registry on once", async () => {
  expect(await once()).toEqual({ ended: "once" }); expect(seen.timeout).toBe(500); expect(seen.db!.open).toBe(false);
  const registry = WorkRegistry.open(place); registry.close(); expect(lines).toHaveLength(1);
});
it("does not enter a round for an already-ended system signal and removes its listener", async () => {
  end.abort(); const remove = vi.spyOn(end.signal, "removeEventListener");
  expect(await once()).toEqual({ ended: "told_to_end" }); expect(seen.calls).toBe(0); expect(lines).toEqual([]);
  expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
});
it("propagates a freshness fault noticed only by the monitor, without a round line or leaked handle", async () => {
  seen.pending = true;
  const actual = WorkRegistry.prototype.off; let calls = 0;
  vi.spyOn(WorkRegistry.prototype, "off").mockImplementation(function (this: WorkRegistry) {
    if (++calls === 2) throw new Error("private-monitor-value");
    return actual.call(this);
  });
  const started = performance.now(), fallback = setTimeout(() => end.abort(), 10_000); // Without the monitor it would last this long.
  try {
    await expect(once()).rejects.toThrow("The program ended.");
    expect(lines).toEqual([]); expect(seen.db!.open).toBe(false); expect(performance.now() - started).toBeLessThan(8_000);
  } finally { clearTimeout(fallback); }
});
it("does not enter even an already-open round after the owner has stopped", async () => {
  requestWorkStop(place);
  expect(await runWork(place, database, { once: true, signal: end.signal, say: line => { lines.push(line); } })).toEqual({ ended: "stopped" });
  expect(seen.calls).toBe(0); expect(lines).toEqual([]);
});
