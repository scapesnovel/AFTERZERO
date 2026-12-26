import { mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applyMigrations, createDatabase, requireWorkCommandSchema } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { callDigest, checkCommands, committedWorkCommands, currentWorkEpoch, queueWorkCommand,
  readWorkResults, recordWorkResult, rotateWorkEpoch, type CommandArgs } from "../economy/work/commands.js";
import { installThrough } from "./schema-fixture.js";
import { MIGRATION_V20, MIGRATION_V21, MIGRATION_V22, MIGRATION_V23 } from "../state/schema.js";
import { sha256 } from "../economy/work/store.js";

let home: string, file: string, db: Database.Database, owner: string;
const turnId = "01JGBJ7K00AAAAAAAAAAAAAAAA", call = "call_hostile text is not retained";
const hash = "a".repeat(64), now = 1798279200000;
const args: CommandArgs = { kind: 3, source: null, ref: null, revision: null, lastStep: null };
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "work-command-")); file = join(home, "state.db");
  const state = createDatabase(file); db = state.raw; owner = getOrCreateLocalIdentity(state).id;
});
afterEach(() => { if (db.open) db.close(); rmSync(home, { recursive: true, force: true }); });
function queue(change: CommandArgs = args) {
  return queueWorkCommand(db, { turnId, callSha256: callDigest(call) }, change, now);
}
function commitCall(id = call, turn = turnId, name = "plan_work"): void {
  db.prepare("INSERT OR IGNORE INTO turns(id,timestamp,state,thinking) VALUES (?,'2026-12-26T10:00Z','running','')").run(turn);
  db.prepare("INSERT INTO tool_calls(id,turn_id,name) VALUES (?,?,?)").run(id, turn, name);
}
function result(command = 1) {
  return { command, epoch: currentWorkEpoch(db)!, code: 1, ref: null, outcomeSha256: hash, outcomeDigest: hash,
    total: 1, accepted: 0, held: 1, deferred: 0, atMs: now };
}
function insert(table: string, row: Record<string, unknown>, prefix = "INSERT"): void {
  const keys = Object.keys(row);
  db.prepare(`${prefix} INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map(k => row[k]));
}
function row(table: string): Record<string, unknown> { return db.prepare(`SELECT * FROM ${table} LIMIT 1`).get() as Record<string, unknown>; }

it("restores the same backup twice with different epochs and preserves all old command/result rows", async () => {
  queue(); recordWorkResult(db, result());
  const commands = db.prepare("SELECT * FROM work_commands").all(), results = db.prepare("SELECT * FROM work_results").all();
  const backup = join(home, "backup.db"), profile = { backend: "local" as const };
  const expected = await checkpointDatabase(file, backup, profile);
  const epochs: string[] = [];
  for (const n of [1, 2]) {
    const target = join(home, `restore-${n}.db`); copyFileSync(backup, target);
    prepareRecoveredDatabase(target, expected);
    const recovered = new Database(target);
    epochs.push(currentWorkEpoch(recovered)!);
    expect(recovered.prepare("SELECT * FROM work_commands").all()).toEqual(commands);
    expect(recovered.prepare("SELECT * FROM work_results").all()).toEqual(results);
    expect(committedWorkCommands(recovered)).toEqual([]);
    recovered.close();
  }
  expect(new Set(epochs).size).toBe(2); expect(epochs).not.toContain(currentWorkEpoch(db));
});
it("upgrades a version 23 backup and gives it a fresh epoch on each recovery", async () => {
  const older = join(home, "older.db"), old = new Database(older);
  installThrough(old, 19);
  for (const [version, sql] of [[20, MIGRATION_V20], [21, MIGRATION_V21], [22, MIGRATION_V22], [23, MIGRATION_V23]] as const) {
    old.exec(sql); old.prepare("INSERT INTO schema_version(version) VALUES (?)").run(version);
  }
  old.prepare("INSERT INTO identity(key,value) VALUES ('localId',?),('localCreatedAt',?)").run(owner, new Date(now).toISOString());
  old.close();
  const expected = { backend: "local" as const, subject: `${owner}/${new Date(now).toISOString()}` };
  prepareRecoveredDatabase(older, expected);
  const recovered = new Database(older); expect(currentWorkEpoch(recovered)).toMatch(/^[0-9a-f]{64}$/); recovered.close();
});
for (const point of ["before_commit", "after_prepare"]) {
  it(`SIGKILL ${point} never publishes a staged file with an old epoch`, async () => {
    queue();
    const before = currentWorkEpoch(db), staged = join(home, "staged.db");
    const expected = await checkpointDatabase(file, staged, { backend: "local" });
    const script = point === "before_commit"
      ? `import Database from 'better-sqlite3'; import {rotateWorkEpoch} from './src/economy/work/commands.ts';
         const db = new Database(${JSON.stringify(staged)}); db.transaction(() => {rotateWorkEpoch(db);
         process.kill(process.pid,'SIGKILL');})()`
      : `import {prepareRecoveredDatabase} from './src/state/checkpoint-db.ts';
         prepareRecoveredDatabase(${JSON.stringify(staged)},${JSON.stringify(expected)});process.kill(process.pid,'SIGKILL')`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { encoding: "utf8" });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    const copy = new Database(staged);
    const epoch = currentWorkEpoch(copy); copy.close();
    if (point === "before_commit") {
      // This is still private staging, never a published installation. Retry preparation before publication.
      expect(epoch).toBe(before); prepareRecoveredDatabase(staged, expected);
      const retry = new Database(staged); expect(currentWorkEpoch(retry)).not.toBe(before); retry.close();
    } else expect(epoch).not.toBe(before);
    expect(currentWorkEpoch(db)).toBe(before);
  });
}
