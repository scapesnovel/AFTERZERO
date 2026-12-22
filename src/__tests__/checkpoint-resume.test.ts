/** Two hosts, no provider configuration, keys generated only for this test. */
import { randomBytes } from "node:crypto";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { stateDirLocations } from "../state-dir.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { createBusiness, postEntry, recordHold } from "../ledger/ledger.js";
import { hostingReview, recordIncident } from "../hosting/review.js";
import { financialReport } from "../ledger/reports.js";
import { createLocalTools } from "../agent/local-tools.js";
import { claim, decide, pending } from "../approvals/queue.js";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
const start = ["--import", "tsx", entry];
function env(home: string) {
  return { HOME: home, PATH: process.env.PATH, GIT_EXEC_PATH: process.env.GIT_EXEC_PATH };
}
function cli(home: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [...start, ...args], {
    env: env(home), timeout: 20_000, encoding: "utf8",
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout);
}
function git(dir: string, ...args: string[]) {
  return execFileSync("git", ["-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "user.name=Test",
    "-c", "user.email=test@example.invalid", ...args], { cwd: dir, encoding: "utf8" }).trim();
}

// Drive the actual local loop. Wait for a completed tick, not an arbitrary sleep.
async function runUntilReady(home: string, stop: "SIGKILL" | "SIGTERM") {
  const proc = spawn(process.execPath, [...start, "--run", "--backend", "local"], { env: env(home) });
  let output = "", ready = false;
  const timeout = setTimeout(() => proc.kill("SIGKILL"), 18_000);
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
    if (!ready && output.includes("Waiting for a local model")) {
      ready = true;
      proc.kill(stop);
    }
  };
  proc.stdout.on("data", collect);
  proc.stderr.on("data", collect);
  try {
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      proc.once("error", reject);
      proc.once("close", (code, signal) => resolve({ code, signal }));
    });
    expect(ready, output).toBe(true);
    if (stop === "SIGKILL") expect(exit.signal).toBe(stop);
    else expect(exit.code).toBe(0);
    return output;
  } finally { clearTimeout(timeout); }
}

it("recovers committed work after SIGKILL, without the source home or a reusable grant", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "afterzero resume-")));
  const host = path.join(root, "source"), runner = path.join(root, "runner");
  const src = stateDirLocations(host).current, dst = stateDirLocations(runner).current;
  const file = path.join(src, "state.db");
  const archive = path.join(root, "state.azsnap"), key = path.join(root, "operator.key");
  try {
    for (const dir of [host, runner, src]) fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
    fs.writeFileSync(path.join(src, "automaton.json"), JSON.stringify({ backend: "local", walletEnabled: false }));
    git(src, "init", "-q", "--template=", "-b", "state");
    fs.writeFileSync(path.join(src, "notes.md"), "checkpoint one");
    git(src, "add", "notes.md");
    git(src, "commit", "-qm", "notes");
    const head = git(src, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(src, "notes.md"), "new working revision");
    const db = createDatabase(file);
    const identity = getOrCreateLocalIdentity(db);
    const reminder = recordIncident(db.raw, "terms_changed", Date.now()).review;
    expect(reminder.pending).not.toBeNull();
    const approval = claim(db.raw, "pay", "fixture", "{}");
    try {
      decide(db.raw, approval.id, "approve");
      createBusiness(db.raw, "store");
      postEntry(db.raw, { entityId: "store", reference: "sale", kind: "income", category: "sales", amountCents: 725 });
      recordHold(db.raw, { entityId: "store", reference: "stock", kind: "reserve", amountCents: 125 });
      db.raw.exec(`INSERT INTO goals(id,title,description,created_at) VALUES ('g','order','fixture',datetime('now'));
        INSERT INTO task_graph(id,goal_id,title,description,status,created_at)
        VALUES ('t','g','invoice','fixture','completed',datetime('now'))`);
      const [result] = await createLocalTools(db, identity).run([{ type: "function", id: "test",
        function: { name: "save_local_note", arguments: JSON.stringify({ content: "order ready" }) } }]);
      expect(result.error).toBeUndefined();
    } finally { db.close(); }
    expect(await runUntilReady(host, "SIGKILL")).toContain(identity.id);
    expect(fs.statSync(file + "-wal").size).toBeGreaterThan(0);
    expect(cli(host, "--snapshot", archive, "--key-file", key)).toMatchObject({ action: "snapshot", git: true });
    fs.rmSync(host, { recursive: true }); // runner loss; only archive and key survive
    expect(cli(runner, "--restore", archive, "--key-file", key)).toMatchObject({
      action: "restore", profile: "local-offline", git: true, retiredApprovals: 1,
    });
    expect(git(dst, "rev-parse", "HEAD")).toBe(head);
    expect(git(dst, "show", "HEAD:notes.md")).toBe("checkpoint one");
    expect(fs.readFileSync(path.join(dst, "notes.md"), "utf8")).toBe("new working revision");
    expect(git(dst, "status", "--porcelain")).toBe("M notes.md");
    const recovered = createDatabase(path.join(dst, "state.db"), "all", "existing-local");
    try {
      expect(readLocalIdentity(recovered)).toEqual(identity);
      expect(hostingReview(recovered.raw)).toMatchObject({ policy: reminder.policy, pending: reminder.pending });
      expect(recovered.getKV("local_last_heartbeat")).toBeTruthy();
      const [notes] = await createLocalTools(recovered, identity).run([{ type: "function", id: "read",
        function: { name: "list_local_notes", arguments: "{}" } }]);
      expect(JSON.parse(notes.result)).toEqual(["order ready"]);
      expect(financialReport(recovered.raw, "store")).toMatchObject({ bookCashCents: 725, availableCents: 600 });
      expect(recovered.raw.prepare("SELECT status FROM task_graph WHERE id='t'").pluck().get()).toBe("completed");
      expect(recovered.raw.prepare("SELECT decision,consumed,invalidated_by_restore_ms FROM approvals WHERE id=?")
        .get(approval.id)).toMatchObject({ decision: "approve", consumed: null, invalidated_by_restore_ms: expect.any(Number) });
      expect(pending(recovered.raw)).toEqual([]);
      const next = claim(recovered.raw, "pay", "fixture", "{}");
      expect(next.status).toBe("pending");
      expect(next.id).not.toBe(approval.id);
    } finally { recovered.close(); }
    expect(await runUntilReady(runner, "SIGTERM")).toContain(identity.id);
    const resumed = createDatabase(path.join(dst, "state.db"), "all", "existing-local");
    try {
      expect(resumed.getKV("local_state")).toBe("stopped");
      expect(hostingReview(resumed.raw).pending).toEqual(reminder.pending);
    } finally { resumed.close(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}, 60_000);
