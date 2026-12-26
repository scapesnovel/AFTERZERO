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
it("two real writers serialize lazy epoch initialization and reserve separate command places", async () => {
  const run = (call: string) => child(`import Database from 'better-sqlite3';
    import {queueWorkCommand} from './src/economy/work/commands.ts';
    const db=new Database(${JSON.stringify(file)}); db.pragma('busy_timeout=10000');
    console.log(queueWorkCommand(db,{turnId:'${turnId}',callSha256:'${call}'},
    {kind:3,source:null,ref:null,revision:null,lastStep:null}).sequence); db.close();`);
  const outputs = await Promise.all([run(hash), run("b".repeat(64))]);
  expect(outputs.map(Number).sort()).toEqual([1, 2]);
  checkCommands(db);
  expect(db.prepare("SELECT * FROM work_epochs").all()).toHaveLength(1);
});
