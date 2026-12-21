/** Real entry point, separate processes, synthetic observations and two disposable homes. */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import type { evaluate } from "../economy/review.js";
import { CSV_HEADER } from "../economy/discovery.js";
import { stateDirLocations } from "../state-dir.js";
import { financialReport } from "../ledger/reports.js";
import { readLocalIdentity } from "../identity/local.js";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
const guard = new URL("./offline.ts", import.meta.url).href;
const flag = "--opportunities";

// A fixed UTC clock avoids a midnight change of revision between separate commands.
const clock = "data:text/javascript," + encodeURIComponent(`
  const Original = Date;
  globalThis.Date = class extends Original {
    constructor(...args) { super(...(args.length ? args : [Date.now()])); }
    static now() { return Original.parse("2026-12-21T12:00:00Z"); }
  };
`);

function cli(home: string, args: string[], input = "", status = 0): unknown {
  const result = spawnSync(process.execPath, ["--import", "tsx", "--import", guard, "--import", clock, entry, ...args], {
    encoding: "utf8", input, timeout: 20_000, env: { HOME: home, PATH: process.env.PATH },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(status);
  if (status) {
    const output = result.stdout + result.stderr;
    expect(output).toMatch(/refused|stale/);
    expect(output).not.toContain("private-fixture");
    expect(output).not.toContain(home);
    return;
  }
  return JSON.parse(result.stdout);
}

/** Budget ceilings and reviews must not turn into money, work, credentials or authorizations. */
function inspected(home: string) {
  const root = stateDirLocations(home).current;
  expect(fs.readdirSync(root).filter(name => !/^state\.db(-wal|-shm)?$/.test(name))).toEqual(["automaton.json"]);
  const db = new Database(path.join(root, "state.db"), { readonly: true, fileMustExist: true });
  try {
    for (const table of ["turns", "tool_calls", "goals", "task_graph", "event_stream", "children", "wake_events",
      "heartbeat_history", "approvals", "inference_costs", "policy_decisions", "ledger_entries", "ledger_holds",
      "transactions", "onchain_transactions", "spend_tracking", "installed_tools", "inbox_messages"]) {
      expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), table).toBe(0);
    }
    expect(financialReport(db)).toMatchObject({ bookCashCents: 0, availableCents: 0, revenueCents: 0, profitCents: 0 });
    const identity = readLocalIdentity({ raw: db });
    expect(identity).toBeDefined();
    return {
      identity, observations: db.prepare("SELECT * FROM opportunity_observations ORDER BY ref").all(),
      reviews: db.prepare("SELECT * FROM opportunity_reviews ORDER BY id, sequence").all(),
    };
  } finally { db.close(); }
}

it("restarts with reviewed demand and rebuilds only a draft after loss of the source installation", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "offline opportunities-")));
  const source = path.join(root, "source"), dest = path.join(root, "dest");
  const key = path.join(root, "operator.key"), archive = path.join(root, "history.azsnap");
  const day = "2026-12-21";
  const csv = [CSV_HEADER, `o0001,r000001,${day},retail,duplicates,request,6000`,
    `o0002,r000002,${day},retail,formats,request,4500`, `o0003,r000003,${day},services,totals,problem,`].join("\n");
  try {
    fs.mkdirSync(source, { mode: 0o700 });
    fs.mkdirSync(dest, { mode: 0o700 });
    fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
    cli(source, ["--init", "--backend", "local"]);
    cli(source, [flag, "import"], csv + "\nprivate-fixture", 1);
    expect(inspected(source).observations).toEqual([]);
    expect(cli(source, [flag, "import"], csv)).toEqual({ inserted: 3, unchanged: 0 });
    const [lead, weak] = cli(source, [flag, "list"]) as ReturnType<typeof evaluate>[];
    expect(weak).toMatchObject({ id: "services:report", demand: "problem", canDraft: false });
    expect(lead).toMatchObject({ id: "retail:cleanup", demand: "repeated", requestOrigins: 2,
      ceilingCents: 4500, canDraft: false });
    const assessment = cli(source, [flag, "assess", lead.id, lead.revision, "fit=local", "scope=bounded",
      "competition=medium", "quote_cents=4000", "cost_cents=0", "minutes=90"]) as ReturnType<typeof evaluate>;
    expect(assessment).toMatchObject({ canDraft: true, review: { sequence: 1 }, surplusIfSoldCents: 4000 });
    cli(source, [flag, "plan", lead.id, lead.revision], "", 1);
    const before = inspected(source);
    expect(before.observations).toHaveLength(3);
    expect(before.reviews).toHaveLength(1);
    expect(cli(source, ["--snapshot", archive, "--key-file", key])).toMatchObject({ action: "snapshot", backend: "local" });
    fs.rmSync(source, { recursive: true });
    expect(cli(dest, ["--restore", archive, "--key-file", key])).toMatchObject({
      action: "restore", profile: "local-offline", retiredApprovals: 0,
    });
    expect(cli(dest, [flag, "import"], csv)).toEqual({ inserted: 0, unchanged: 3 });
    const [restored] = cli(dest, [flag]) as ReturnType<typeof evaluate>[];
    expect(restored).toMatchObject({ review: assessment.review, canDraft: true, evidenceVersion: lead.evidenceVersion });
    expect(cli(dest, [flag, "plan", restored.id, restored.revision])).toMatchObject({
      kind: "offline-draft", maxMinutes: 90, maxSpendCents: 0, advice: restored,
      deliverable: expect.stringContaining("CSV"), acceptance: expect.arrayContaining([expect.any(String)]),
    });
    expect(inspected(dest)).toEqual(before);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}, 90_000);
