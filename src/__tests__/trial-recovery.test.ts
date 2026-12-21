/** Operator commands close their handles every time. Exercise a real portable restore, no live services. */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, it, vi } from "vitest";
import { saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { stateDirLocations } from "../state-dir.js";
import { financialReport } from "../ledger/reports.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { CSV_HEADER } from "../economy/discovery.js";
import { runOpportunityCommand } from "../economy/command.js";
import type { TrialReceipt } from "../economy/trial.js";
import * as packaging from "../economy/package.js";

function audit() {
  const dir = stateDirLocations().current;
  expect(fs.readdirSync(dir).filter(name => !/^state\.db(-wal|-shm)?$/.test(name))).toEqual(["automaton.json"]);
  const db = new Database(path.join(dir, "state.db"), { readonly: true, fileMustExist: true });
  try {
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db.pragma("foreign_key_check")).toEqual([]);
    for (const name of ["turns", "tool_calls", "goals", "task_graph", "event_stream", "children", "wake_events",
      "heartbeat_history", "approvals", "inference_costs", "policy_decisions", "ledger_entries", "ledger_holds",
      "transactions", "onchain_transactions", "spend_tracking", "installed_tools", "inbox_messages"]) {
      expect(db.prepare(`SELECT count(*) FROM ${name}`).pluck().get(), name).toBe(0);
    }
    expect(financialReport(db)).toMatchObject({ bookCashCents: 0, availableCents: 0, revenueCents: 0, profitCents: 0 });
    return {
      owner: readLocalIdentity({ raw: db }),
      observations: db.prepare("SELECT * FROM opportunity_observations ORDER BY ref").all(),
      reviews: db.prepare("SELECT * FROM opportunity_reviews").all(),
    };
  } finally { db.close(); }
}

it("recovers exact bytes and receipts, not approval, money, credentials or permission to run a stale draft", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "synthetic trial-")));
  const home = path.join(root, "initial"), recovered = path.join(root, "recovered");
  const archive = path.join(root, "sealed.azsnap"), key = path.join(root, "operator.key");
  const signed = vi.fn();
  async function command<T = unknown>(...args: string[]): Promise<T> {
    const lines: string[] = [];
    const write = vi.spyOn(process.stdout, "write").mockImplementation(chunk => { lines.push(String(chunk)); return true; });
    try {
      await runCommand(parseRuntimeCommand(args), signed);
      expect(lines).toHaveLength(1);
      return JSON.parse(lines[0]);
    } finally { write.mockRestore(); }
  }
  try {
    for (const dir of [home, recovered]) fs.mkdirSync(dir, { mode: 0o700 });
    vi.stubEnv("HOME", home);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected transport")));
    fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
    saveNewLocalConfig();
    const state = createDatabase(path.join(stateDirLocations().current, "state.db"));
    try { getOrCreateLocalIdentity(state); } finally { state.close(); }

    async function* input() {
      yield Buffer.from(CSV_HEADER + "\no0001,r000001,2026-12-21,retail,duplicates,request,6000\n");
      yield Buffer.from("o0002,r000002,2026-12-21,retail,formats,request,4500\n");
    }
    await runOpportunityCommand({ action: "--opportunities", operation: "import" }, input());
    const [lead] = await command<{ id: string; revision: string }[]>("--opportunities");
    const reviewed = await command<{ revision: string }>("--opportunities", "assess", lead.id, lead.revision,
      "fit=local", "scope=bounded", "competition=medium", "quote_cents=4000", "cost_cents=0", "minutes=90");
    expect(await command("--opportunities", "plan", lead.id, reviewed.revision)).toMatchObject({ maxSpendCents: 0 });
    await expect(command("--trial", "run", lead.id, lead.revision)).rejects.toThrow(/refused/);
    const before = audit();
    expect(await command("--trial")).toEqual([]);
    const { receipt } = await command<{ receipt: TrialReceipt }>("--trial", "run", lead.id, reviewed.revision);
    expect(receipt.outcome).toBe("verified_for_review");
    expect(audit()).toEqual(before);
    const first = await command<{ file: string }>("--trial", "export", "1");
    const expected = fs.readFileSync(path.join(home, first.file));
    expect(createHash("sha256").update(expected).digest("hex")).toBe(receipt.archiveSha256);
    expect(await command("--snapshot", archive, "--key-file", key)).toMatchObject({ stateFiles: 0, backend: "local" });
    fs.rmSync(home, { recursive: true });

    vi.stubEnv("HOME", recovered);
    const build = vi.spyOn(packaging, "buildReview").mockImplementation(() => { throw new Error("Unexpected recompute"); });
    expect(await command("--restore", archive, "--key-file", key)).toMatchObject({ profile: "local-offline", retiredApprovals: 0 });
    expect(fs.existsSync(path.join(recovered, first.file))).toBe(false);
    expect(await command("--trial", "history")).toEqual([receipt]);
    expect(await command("--trial", "run", lead.id, reviewed.revision)).toEqual({ receipt, reused: true });
    vi.setSystemTime(new Date("2027-01-25T12:00:00Z"));
    await expect(command("--trial", "run", lead.id, reviewed.revision)).rejects.toThrow(/refused/);
    expect(await command("--trial", "export", "1")).toEqual(first);
    expect(fs.readFileSync(path.join(recovered, first.file)).equals(expected)).toBe(true);
    expect(audit()).toEqual(before);
    expect(build).not.toHaveBeenCalled();
    expect(signed).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
