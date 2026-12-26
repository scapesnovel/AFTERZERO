import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { checkCommands, currentWorkEpoch, queueWorkCommand } from "../economy/work/commands.js";
import { MIGRATION_V20, MIGRATION_V21, MIGRATION_V22, MIGRATION_V23 } from "../state/schema.js";
import { installThrough } from "./schema-fixture.js";

let home: string, file: string, db: Database.Database, owner: string, createdAt: string;
const turnId = "01JGBJ7K00AAAAAAAAAAAAAAAA", hash = "a".repeat(64);
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "work-adversarial-")); file = join(home, "state.db");
  const state = createDatabase(file); db = state.raw;
  ({ id: owner, createdAt } = getOrCreateLocalIdentity(state));
});
afterEach(() => { if (db.open) db.close(); rmSync(home, { recursive: true, force: true }); });
function queue() {
  return queueWorkCommand(db, { turnId, callSha256: hash }, { kind: 3, source: null, ref: null, revision: null, lastStep: null });
}
function child(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script]);
    let output = "";
    p.stdout.on("data", part => { output += String(part); });
    p.stderr.on("data", part => { output += String(part); });
    p.on("error", reject);
    p.on("exit", code => code === 0 ? resolve(output) : reject(new Error(`child ${code}: ${output}`)));
  });
}
for (const version of [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23] as const) {
  it(`version ${version} restore preserves every old row and gains an epoch`, () => {
    const target = join(home, `old-${version}.db`), old = new Database(target);
    installThrough(old, Math.min(version, 19) as 13 | 14 | 15 | 16 | 17 | 18 | 19);
    for (const [v, sql] of [[20, MIGRATION_V20], [21, MIGRATION_V21], [22, MIGRATION_V22], [23, MIGRATION_V23]] as const) {
      if (version >= v) { old.exec(sql); old.prepare("INSERT INTO schema_version(version) VALUES (?)").run(v); }
    }
    old.prepare("INSERT INTO identity(key,value) VALUES ('localId',?),('localCreatedAt',?)").run(owner, createdAt);
    old.prepare("INSERT INTO kv(key,value) VALUES ('preserved','old value')").run();
    const names = old.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all();
    const before = new Map(names.map(name => [name, old.prepare(`SELECT * FROM ${name}`).all()]));
    old.close();
    prepareRecoveredDatabase(target, { backend: "local", subject: `${owner}/${createdAt}` });
    const restored = new Database(target);
    try {
      expect(currentWorkEpoch(restored)).toMatch(/^[0-9a-f]{64}$/);
      for (const [table, rows] of before) {
        if (table === "schema_version") expect(restored.prepare("SELECT * FROM schema_version WHERE version<=?").all(version)).toEqual(rows);
        else if (table === "work_reads") {
          const after = restored.prepare("SELECT * FROM work_reads ORDER BY sequence").all();
          expect(after.slice(0, rows.length)).toEqual(rows);
          expect(after).toHaveLength(rows.length + 1); // The pre-existing E4b restore marker is expected.
        } else expect(restored.prepare(`SELECT * FROM ${table}`).all(), table).toEqual(rows);
      }
    } finally { restored.close(); }
  });
}
for (const name of ["epoch", "command", "result"]) {
  for (const guard of ["next", "no_update", "no_delete"]) {
    it(`restore refuses missing ${name}_${guard} before touching the live database`, async () => {
      queue();
      const staged = join(home, "copy.db"), expected = await checkpointDatabase(file, staged, { backend: "local" });
      const copy = new Database(staged); copy.exec(`DROP TRIGGER work_${name}_${guard}`); copy.close();
      const epoch = currentWorkEpoch(db);
      expect(() => prepareRecoveredDatabase(staged, expected)).toThrow();
      expect(currentWorkEpoch(db)).toBe(epoch);
    });
  }
}
it("backup and restore refuse damaged row digests even if guards are restored exactly", async () => {
  queue();
  const staged = join(home, "copy.db");
  const expected = await checkpointDatabase(file, staged, { backend: "local" });
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_command_no_update'").pluck().get()!;
  db.exec("DROP TRIGGER work_command_no_update"); db.prepare("UPDATE work_commands SET digest=?").run("b".repeat(64)); db.exec(sql);
  await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow(/Damaged/);
  db.pragma("wal_checkpoint(TRUNCATE)"); copyFileSync(file, staged);
  expect(() => prepareRecoveredDatabase(staged, expected)).toThrow(/Damaged/);
});
