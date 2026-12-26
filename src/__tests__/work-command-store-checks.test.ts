import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { callDigest, committedWorkCommands, currentWorkEpoch, queueWorkCommand, recordWorkResult } from "../economy/work/commands.js";
import { sha256 } from "../economy/work/store.js";

let home: string, db: Database.Database;
const turnId = "01JGBJ7K00AAAAAAAAAAAAAAAA", hash = "a".repeat(64);
const args = { kind: 3 as const, source: null, ref: null, revision: null, lastStep: null };
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "work-checked-row-"));
  const state = createDatabase(join(home, "state.db")); db = state.raw; getOrCreateLocalIdentity(state);
});
afterEach(() => { if (db.open) db.close(); rmSync(home, { recursive: true, force: true }); });
const queue = (call = "call") => queueWorkCommand(db, { turnId, callSha256: callDigest(call) }, args);
const result = (command = 1) => ({ command, epoch: currentWorkEpoch(db)!, code: 1, ref: null,
  outcomeSha256: null, outcomeDigest: null, total: 0, accepted: 0, held: 0, deferred: 0, atMs: 1 });
it("every drain query sees the same owned read transaction", () => {
  queue();
  db.prepare("INSERT INTO turns(id,timestamp,state,thinking) VALUES (?,'today','running','')").run(turnId);
  db.prepare("INSERT INTO tool_calls(id,turn_id,name) VALUES ('call',?,'plan_work')").run(turnId);
  // A fixture view reveals a call only while the connection owns a SQLite snapshot.
  db.pragma("trusted_schema=ON"); // Only this disposable fixture view invokes a test function.
  db.function("in_command_snapshot", () => db.inTransaction ? 1 : 0);
  db.exec(`ALTER TABLE tool_calls RENAME TO committed_calls;
    CREATE VIEW tool_calls AS SELECT * FROM committed_calls WHERE in_command_snapshot()=1`);
  expect(committedWorkCommands(db)).toHaveLength(1);
  expect(db.inTransaction).toBe(false);
});
it("a missing touched command refuses as damage, not as another command's result", () => {
  queue();
  expect(() => recordWorkResult(db, result(2))).toThrow(/Damaged/);
});
it("writes detect a validly rehashed newest-epoch gap without replaying the whole log", () => {
  queue();
  const epoch = db.prepare<[], { epoch: string; at_ms: number }>("SELECT epoch,at_ms FROM work_epochs").get()!;
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_epoch_no_update'").pluck().get()!;
  db.exec("DROP TRIGGER work_epoch_no_update");
  db.prepare("UPDATE work_epochs SET sequence=2,digest=?").run(sha256(["work-epoch-1", null, 2, epoch.epoch, epoch.at_ms]));
  db.exec(sql);
  expect(() => queue("other")).toThrow(/Damaged/);
});
it("queue refuses the newest command belonging to another canonical local owner", () => {
  queue();
  db.prepare("UPDATE identity SET value='ffffffff-ffff-4fff-8fff-ffffffffffff' WHERE key='localId'").run();
  expect(() => queue("other")).toThrow(/Damaged/);
});
it("result publication refuses a touched command belonging to another local owner", () => {
  queue(); const input = result();
  db.prepare("UPDATE identity SET value='ffffffff-ffff-4fff-8fff-ffffffffffff' WHERE key='localId'").run();
  expect(() => recordWorkResult(db, input)).toThrow(/Damaged/);
});
