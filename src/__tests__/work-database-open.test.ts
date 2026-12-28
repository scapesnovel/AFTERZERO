import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import Database from "better-sqlite3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";

let home: string, file: string, other: Database.Database;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "work-open-")); file = join(home, "state.db");
  const state = createDatabase(file); getOrCreateLocalIdentity(state); state.close();
});
afterEach(() => { if (other?.open) other.close(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });

it("preserves a transient exclusive-open failure, bounds the first wait and closes its failed handle", () => {
  other = new Database(file);
  other.pragma("locking_mode = EXCLUSIVE");
  other.exec("BEGIN EXCLUSIVE");
  const closed = vi.spyOn(Database.prototype, "close"), before = performance.now();
  let failure: unknown;
  try { createDatabase(file, "all", "existing-local", 500); } catch (error) { failure = error; }
  expect(failure).toMatchObject({ code: "SQLITE_BUSY" });
  expect(performance.now() - before).toBeLessThan(1000);
  expect(closed).toHaveBeenCalledTimes(1);
  other.exec("ROLLBACK"); other.close();
  const state = createDatabase(file, "all", "existing-local", 500);
  expect(state.raw.pragma("busy_timeout", { simple: true })).toBe(500); state.close();
});

it("keeps the ordinary database wait unchanged when no service limit is supplied", () => {
  const state = createDatabase(file, "all", "existing-local");
  expect(state.raw.pragma("busy_timeout", { simple: true })).toBe(5000); state.close();
});

it("closes a handle when startup fails before migrations", () => {
  const closed = vi.spyOn(Database.prototype, "close");
  vi.spyOn(Database.prototype, "exec").mockImplementationOnce(() => { throw new Error("Startup fixture"); });
  expect(() => createDatabase(file, "all", "existing-local", 500)).toThrow("Startup fixture");
  expect(closed).toHaveBeenCalledTimes(1);
});
