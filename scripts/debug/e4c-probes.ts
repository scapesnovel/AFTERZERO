/**
 * Purpose: the probes of the separate E4c.1 review (src/economy/work/commands.ts), kept outside the
 * test suite: reading the queue inside an unfinished turn, 1,000 queued commands, and two programs
 * that queue at the same time.
 * Introduced: HANDOFF.md, note 34.28 (26.12.2026).
 * Run from the repository root: HOME=$(mktemp -d) node --import tsx scripts/debug/e4c-probes.ts
 * It uses its own database in a temporary folder and removes it. It prints no secrets. Exit code 1
 * means a probe failed. The times are information only.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { callDigest, committedWorkCommands, queueWorkCommand } from "../../src/economy/work/commands.js";
import { getOrCreateLocalIdentity } from "../../src/identity/local.js";
import { createDatabase } from "../../src/state/database.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "e4c-probes-"));
const file = path.join(root, "state.db");
const turnId = "01JGBJ7K00CCCCCCCCCCCCCCCC";
const args = { kind: 3 as const, source: null, ref: null, revision: null, lastStep: null };
let failed = false;
const report = (probe: string, ok: boolean, seen: Record<string, unknown>): void => {
  failed ||= !ok;
  console.log(JSON.stringify({ probe, ok, ...seen }));
};

try {
  const state = createDatabase(file);
  const db = state.raw;
  getOrCreateLocalIdentity(state);
  const count = (): unknown => db.prepare("SELECT count(*) FROM work_commands").pluck().get();

  // The queue must refuse to be read while the turn is open, and a rollback must leave nothing.
  let stoppedBy = "";
  try {
    db.transaction(() => {
      queueWorkCommand(db, { turnId, callSha256: callDigest("uncommitted") }, args);
      db.prepare("INSERT INTO turns(id,timestamp,state,thinking) VALUES (?, 'today','running','')").run(turnId);
      db.prepare("INSERT INTO tool_calls(id,turn_id,name) VALUES ('uncommitted',?,'plan_work')").run(turnId);
      committedWorkCommands(db);
      throw new Error("the read was allowed");
    })();
  } catch (error) {
    stoppedBy = (error as Error).message;
  }
  report("read_inside_open_turn", stoppedBy !== "the read was allowed" && count() === 0, { stoppedBy, commandsLeft: count() });

  const times: Record<string, number> = {};
  let started = performance.now();
  for (let n = 1; n <= 1000; n++) {
    queueWorkCommand(db, { turnId, callSha256: callDigest(`speed-${n}`) }, args);
    if (n === 250 || n === 500 || n === 1000) {
      times[`to_${n}`] = Math.round(performance.now() - started);
      started = performance.now();
    }
  }
  report("queue_1000_ms", count() === 1000, times);
  state.close();

  const child = `
import { createDatabase } from "./src/state/database.ts";
import { callDigest, queueWorkCommand } from "./src/economy/work/commands.ts";
const state = createDatabase(${JSON.stringify(file)});
for (let n = 0; n < 20; n++) queueWorkCommand(state.raw, { turnId: ${JSON.stringify(turnId)}, callSha256: callDigest(process.argv[1] + n) },
  { kind: 3, source: null, ref: null, revision: null, lastStep: null });
state.close();`;
  const run = (id: string): Promise<{ code: number | null; error: string }> => new Promise((resolve) => {
    const program = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", child, id]);
    let error = "";
    program.stderr.on("data", (data) => { error += String(data); });
    program.on("close", (code) => resolve({ code, error }));
  });
  const programs = await Promise.all([run("A"), run("B")]);
  // Reading the whole queue also checks its order and every digest.
  const after = createDatabase(file);
  committedWorkCommands(after.raw);
  const total = after.raw.prepare("SELECT count(*) FROM work_commands").pluck().get();
  after.close();
  report("two_programs", programs.every((p) => p.code === 0) && total === 1040, { programs, commands: total });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
