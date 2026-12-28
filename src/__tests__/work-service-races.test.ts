import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { runWork, type Line } from "../economy/work/service.js";
import { WorkRegistry, requestWorkStop, type Place } from "../economy/work/protected-store.js";
import { policyFor } from "./work-policy-fixture.js";

const seen = vi.hoisted(() => ({ calls: 0, moved: false, afterOpen: null as (() => void) | null,
  handles: [] as { raw: Database.Database }[] }));
vi.mock("../state/database.js", async original => {
  const actual = await original<typeof import("../state/database.js")>();
  return { ...actual, createDatabase: (...args: Parameters<typeof actual.createDatabase>) => {
    const state = actual.createDatabase(...args); seen.handles.push(state); seen.afterOpen?.(); return state;
  } };
});
vi.mock("../economy/work/decide.js", () => ({ decideRound: async () => {
  seen.calls++;
  if (seen.moved) throw Object.assign(new Error("private moved filename"), { code: "SQLITE_READONLY_DBMOVED" });
  return { waits: null, reads: [], asked: 0, taken: [], left: [], forOwner: 0 };
} }));
let root: string, place: Place, database: string, end: AbortController, lines: Line[];
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-28T05:00Z"));
  Object.assign(seen, { calls: 0, moved: false, afterOpen: null }); seen.handles.length = 0;
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-service-races-"))); database = path.join(root, "state.db");
  const state = createDatabase(database); getOrCreateLocalIdentity(state); state.close(); seen.handles.length = 0;
  fs.copyFileSync(database, path.join(root, "replacement.db"));
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  const registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable(); registry.close();
  const real = fs.lstatSync;
  vi.spyOn(fs, "lstatSync").mockImplementation(((file: string, options?: object) => {
    const stat = real(file, options as undefined);
    return file === database ? Object.assign(Object.create(Object.getPrototypeOf(stat) as object), stat, { uid: place.modelUid }) as fs.Stats : stat;
  }) as typeof fs.lstatSync);
  end = new AbortController(); lines = [];
});
afterEach(() => {
  end.abort(); seen.afterOpen = null;
  for (const state of seen.handles) if (state.raw.open) state.raw.close();
  vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true });
});
const run = (once = true, extra = {}) => runWork(place, database, { once, signal: end.signal, say: line => { lines.push(line); }, ...extra });

it("does not use a handle if another file replaced its pathname during the opening", async () => {
  seen.afterOpen = () => {
    seen.afterOpen = null;
    fs.renameSync(database, path.join(root, "old.db")); fs.copyFileSync(path.join(root, "replacement.db"), database);
  };
  expect(await run()).toEqual({ ended: "once" });
  expect(seen.calls).toBe(0); expect(lines).toMatchObject([{ waits: "database", taken: [] }]);
  expect(seen.handles).toHaveLength(1); expect(seen.handles[0].raw.open).toBe(false);
});
it("leaves a DBMOVED round out, then reopens the replacement on its next round", async () => {
  seen.moved = true; let rests = 0;
  expect(await run(false, { everyMs: 1, lookMs: 1, rest: async () => {
    if (++rests === 1) {
      fs.renameSync(database, path.join(root, "old.db")); fs.copyFileSync(path.join(root, "replacement.db"), database); seen.moved = false;
    } else end.abort();
  } })).toEqual({ ended: "told_to_end" });
  expect(seen.calls).toBe(2); expect(lines.map(line => line.waits)).toEqual(["database", null]);
  expect(seen.handles).toHaveLength(2); expect(seen.handles.every(state => !state.raw.open)).toBe(true);
});
it("notices the owner switch before resting again, even before the monitor's next timer", async () => {
  let rests = 0;
  expect(await run(false, { everyMs: 10, lookMs: 1, rest: async () => { rests++; requestWorkStop(place); } }))
    .toEqual({ ended: "stopped" });
  expect(rests).toBe(1); expect(seen.calls).toBe(1);
});
