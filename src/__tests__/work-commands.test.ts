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

it("opens and upgrades without adding epochs, and preserves every prior table row", () => {
  expect(currentWorkEpoch(db)).toBeNull();
  db.close(); db = new Database(file);
  applyMigrations(db); expect(currentWorkEpoch(db)).toBeNull();
  const before = db.prepare("SELECT * FROM identity").all();
  db.close(); const state = createDatabase(file); db = state.raw;
  expect(db.prepare("SELECT * FROM identity").all()).toEqual(before);
  expect(currentWorkEpoch(db)).toBeNull();
});
it("queues closed fields only, lazily initializes once, and rejects duplicate call bindings", () => {
  const first = queue(); expect(first.sequence).toBe(1); expect(first.epoch).toMatch(/^[0-9a-f]{64}$/);
  expect(() => queue()).toThrow();
  const second = queueWorkCommand(db, { turnId, callSha256: hash }, { kind: 1, source: "o0001", ref: null, revision: null, lastStep: null }, now);
  expect(second.epoch).toBe(first.epoch); checkCommands(db);
  expect(JSON.stringify(db.prepare("SELECT * FROM work_commands").all())).not.toContain("hostile text");
});
it("stores assess revision and last-step without retaining request text", () => {
  expect(queue({ kind: 2, source: null, ref: "r000001", revision: 256, lastStep: 300 }).lastStep).toBe(300);
});
it("drains only matching committed calls, bounds reads and makes results historical/idempotent", () => {
  queue(); expect(committedWorkCommands(db)).toEqual([]);
  commitCall("wrong"); expect(committedWorkCommands(db)).toEqual([]);
  commitCall(); expect(committedWorkCommands(db)).toHaveLength(1);
  const input = result(), first = recordWorkResult(db, input);
  expect(recordWorkResult(db, input)).toEqual(first);
  expect(() => recordWorkResult(db, { ...input, code: 2 })).toThrow(/Conflicting/);
  expect(committedWorkCommands(db)).toEqual([]);
  expect(readWorkResults(db)).toEqual({ historical: true, total: 1, rows: [first] });
  expect(() => readWorkResults(db, 51)).toThrow();
  expect(() => committedWorkCommands(db, 251)).toThrow();
});
it("does not drain a call committed under another turn or another tool", () => {
  queue(); commitCall(call, "01JGBJ7K00BBBBBBBBBBBBBBBB", "plan_work");
  expect(committedWorkCommands(db)).toEqual([]);
  db.prepare("DELETE FROM tool_calls").run(); commitCall(call, turnId, "find_work");
  expect(committedWorkCommands(db)).toEqual([]);
});
it("cannot drain uncommitted turns/calls even when their rows are visible in the same transaction", () => {
  expect(() => db.transaction(() => {
    queue(); commitCall();
    expect(() => committedWorkCommands(db)).toThrow(/outside/);
    throw new Error("rollback");
  })()).toThrow("rollback");
  expect(committedWorkCommands(db)).toEqual([]);
});
it("joins the call to this turn, not to an unrelated committed turn", () => {
  queue();
  db.prepare("INSERT INTO turns(id,timestamp,state,thinking) VALUES (?,'today','running','')").run(turnId);
  commitCall(call, "01JGBJ7K00BBBBBBBBBBBBBBBB");
  expect(committedWorkCommands(db)).toEqual([]);
});
it("refuses a missing local identity, non-integer bounds, zero and negative read limits", () => {
  db.prepare("DELETE FROM identity").run();
  expect(() => queue()).toThrow(/identity/);
  for (const limit of [NaN, 1.5, 0, -1, "1" as unknown as number]) {
    expect(() => committedWorkCommands(db, limit)).toThrow();
    expect(() => readWorkResults(db, limit)).toThrow();
  }
});
it("writes refuse a damaged newest command and result, including idempotent retries", () => {
  queue(); const input = result(); recordWorkResult(db, input);
  for (const table of ["command", "result"]) {
    const name = `work_${table}_no_update`;
    const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(name)!;
    const before = db.prepare<[], string>(`SELECT digest FROM work_${table}s`).pluck().get()!;
    db.exec(`DROP TRIGGER ${name}`); db.prepare(`UPDATE work_${table}s SET digest=?`).run("b".repeat(64)); db.exec(sql);
    if (table === "command") {
      expect(() => queueWorkCommand(db, { turnId, callSha256: hash }, args, now)).toThrow(/Damaged/);
      expect(() => recordWorkResult(db, input)).toThrow(/Damaged/);
    } else expect(() => recordWorkResult(db, input)).toThrow(/Damaged/);
    db.exec(`DROP TRIGGER ${name}`); db.prepare(`UPDATE work_${table}s SET digest=?`).run(before); db.exec(sql);
  }
});
it("detects a validly rehashed sequence gap independently of the chain digest", () => {
  queue();
  const epoch = row("work_epochs");
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_epoch_no_update'").pluck().get()!;
  db.exec("DROP TRIGGER work_epoch_no_update");
  db.prepare("UPDATE work_epochs SET sequence=2,digest=?").run(sha256(["work-epoch-1", null, 2, epoch.epoch, epoch.at_ms]));
  db.exec(sql);
  expect(() => checkCommands(db)).toThrow(/Damaged/);
});
it("turn/savepoint rollback removes both queued intent and initial epoch", () => {
  expect(() => db.transaction(() => { queue(); throw new Error("rollback"); })()).toThrow("rollback");
  expect(db.prepare("SELECT * FROM work_commands").all()).toEqual([]); expect(currentWorkEpoch(db)).toBeNull();
});
it("refuses old-epoch commands after rotation but can publish their one historical result", () => {
  const command = queue(), input = result(); commitCall();
  const next = db.transaction(() => rotateWorkEpoch(db, now))();
  expect(next.epoch).not.toBe(command.epoch); expect(committedWorkCommands(db)).toEqual([]);
  expect(recordWorkResult(db, input).epoch).toBe(command.epoch);
  const old = row("work_commands");
  expect(() => insert("work_commands", { ...old, sequence: 2, call_sha256: hash })).toThrow();
  expect(() => rotateWorkEpoch(db)).toThrow(/transaction/);
});
for (const table of ["work_epochs", "work_commands", "work_results"]) {
  for (const operation of ["INSERT OR REPLACE", "UPDATE OR REPLACE", "UPSERT", "DELETE", "UPDATE"]) {
    it(`${table} rejects ${operation} with recursive_triggers off`, () => {
      queue(); recordWorkResult(db, result()); db.pragma("recursive_triggers=OFF");
      const original = row(table);
      expect(() => {
        if (operation === "INSERT OR REPLACE") insert(table, original, operation);
        else if (operation === "UPSERT") {
          const keys = Object.keys(original);
          db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})
            ON CONFLICT(sequence) DO UPDATE SET digest=excluded.digest`).run(...Object.values(original));
        } else db.exec(`${operation === "DELETE" ? "DELETE FROM" : operation} ${table}${operation === "DELETE" ? "" : " SET at_ms = at_ms+1"}`);
      }).toThrow();
      expect(row(table)).toEqual(original);
    });
  }
}
for (const [column, value] of [
  ["owner", "injected free text"], ["owner", "a".repeat(36)], ["epoch", "z".repeat(64)], ["turn_id", "hostile".repeat(4)],
  ["call_sha256", "text"], ["source", "prompt"], ["ref", "secret"], ["kind", "secret"], ["kind", 4],
  ["revision", "secret"], ["last_step", -1], ["at_ms", 0], ["digest", "g".repeat(64)],
  ["source", "o0001"], ["revision", 1], ["last_step", 1], ["ref", "r000001"], ["kind", 1], ["kind", 2],
] as const) {
  it(`command rejects hostile or mismatched ${column}=${value}`, () => {
    queue(); const original = row("work_commands");
    expect(() => insert("work_commands", { ...original, sequence: 2, call_sha256: hash, [column]: value })).toThrow();
  });
}
it("rejects nullable assess holes and epoch/call replacement through other unique keys", () => {
  queue();
  const original = row("work_commands");
  for (const key of ["revision", "last_step"]) {
    expect(() => insert("work_commands", { ...original, sequence: 2, call_sha256: hash, kind: 2, ref: "r000001",
      revision: 1, last_step: 1, [key]: null })).toThrow();
  }
  expect(() => insert("work_commands", { ...original, sequence: 2 }, "INSERT OR REPLACE")).toThrow();
  const epoch = row("work_epochs");
  expect(() => insert("work_epochs", { ...epoch, sequence: 2 }, "INSERT OR REPLACE")).toThrow();
});
for (const [column, value] of [
  ["command", 2], ["epoch", "b".repeat(64)], ["code", 99], ["ref", "prompt"], ["outcome_sha256", "prompt"],
  ["outcome_digest", null], ["total", -1], ["accepted", 2], ["held", 2], ["deferred", 2],
  ["at_ms", "secret"], ["digest", "prompt"],
] as const) {
  it(`result rejects hostile or mismatched ${column}=${value}`, () => {
    queue(); recordWorkResult(db, result());
    const original = row("work_results");
    db.exec("DROP TRIGGER work_result_no_delete"); db.exec("DELETE FROM work_results");
    // Restore its exact protection before exercising the other independent insert guard.
    db.exec("CREATE TRIGGER work_result_no_delete BEFORE DELETE ON work_results BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END");
    expect(() => insert("work_results", { ...original, [column]: value })).toThrow();
  });
}
for (const name of ["epoch", "command", "result"]) {
  for (const guard of ["next", "no_update", "no_delete"]) {
    it(`missing and altered work_${name}_${guard} are refused, not repaired`, async () => {
      const trigger = `work_${name}_${guard}`;
      const original = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(trigger)!;
      db.exec(`DROP TRIGGER ${trigger}`);
      expect(() => requireWorkCommandSchema(db)).toThrow();
      db.exec(`CREATE TRIGGER ${trigger} BEFORE INSERT ON work_${name}s BEGIN SELECT 1; END`);
      expect(() => requireWorkCommandSchema(db)).toThrow();
      await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
      db.close(); expect(() => createDatabase(file)).toThrow(); db = new Database(file);
      db.exec(`DROP TRIGGER ${trigger}`); db.exec(original);
      requireWorkCommandSchema(db);
    });
  }
}
it("detects a changed chain digest on read and backup", async () => {
  queue(); const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_command_no_update'").pluck().get()!;
  db.exec("DROP TRIGGER work_command_no_update"); db.prepare("UPDATE work_commands SET digest=?").run(hash); db.exec(sql);
  expect(() => checkCommands(db)).toThrow(/Damaged/);
});
it("100000 commands reserve exactly 100000 results, while epochs can still advance", () => {
  queue(); recordWorkResult(db, result());
  const commandFields = ["sequence", "owner", "epoch", "turn_id", "call_sha256", "kind", "source", "ref", "revision", "last_step", "at_ms"];
  const resultFields = ["sequence", "command", "epoch", "code", "ref", "outcome_sha256", "outcome_digest", "total", "accepted", "held", "deferred", "at_ms"];
  const seed = (table: string, fields: string[], tag: string, last: number) => {
    const original = row(table), keys = [...fields, "digest"];
    const write = db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`);
    let digest = original.digest;
    for (let sequence = 2; sequence <= last; sequence++) {
      const next: Record<string, unknown> = { ...original, sequence };
      if (table === "work_commands") next.call_sha256 = sequence.toString(16).padStart(64, "0");
      else next.command = sequence;
      digest = sha256([tag, digest, ...fields.map(key => next[key])]);
      write.run(...fields.map(key => next[key]), digest);
    }
  };
  db.transaction(() => {
    seed("work_commands", commandFields, "work-command-1", 100000);
    seed("work_results", resultFields, "work-result-1", 99999);
  })();
  expect(() => queueWorkCommand(db, { turnId, callSha256: hash }, args, now)).toThrow(/full/);
  const final = recordWorkResult(db, { ...result(), command: 100000 });
  expect(final.sequence).toBe(100000);
  expect(db.transaction(() => rotateWorkEpoch(db, now))().sequence).toBe(2);
}, 120000);
