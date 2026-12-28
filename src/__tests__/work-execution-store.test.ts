import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { WorkRegistry, requestWorkStop, type Place } from "../economy/work/protected-store.js";
import { resultDigest, executionDigest, EXECUTION_FIELDS, type ExecutionBinding } from "../economy/work/execution-records.js";
import { sha256 } from "../economy/work/store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

let root: string, place: Place, registry: WorkRegistry;
const now = Date.parse("2026-12-28T05:00Z");
const source = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\nORD-000001,1,2024-02-29,ABC-001,Widget,1,0.10,East\r\n";
const payload = JSON.stringify({ source, candidate: { cleaned: source, accounting: "", exceptions: "" }, evidence: { kept: 1 } });
const binding = (n = 1): ExecutionBinding => ({ taken_id: n, owner: "local-test", epoch: "e".repeat(64),
  revision: 1, last_step: 2, basis_sha256: "b".repeat(64), capability_sha256: "c".repeat(64), input_sha256: sha256(["work-input-1", source]) });
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-execution-store-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable();
  registry.take([decided()]);
});
afterEach(() => { try { registry.close(); } catch {} vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it("claims once and commits verified history and released minutes together", () => {
  const claim = registry.claimExecution(binding(), 0);
  expect(registry.status().taken[0].counts).toBe(true);
  expect(() => registry.claimExecution(binding(), 0)).toThrow();
  expect(() => registry.finishExecution(claim, 0, "verified", null, payload, resultDigest(payload))).toThrow();
  const done = registry.finishExecution(claim, 1, "verified", null, payload, resultDigest(payload));
  expect(done).toMatchObject({ sequence: 2, state: "verified", previous_sha256: claim.sha256 });
  expect(registry.status().taken[0]).toMatchObject({ state: "completed", counts: false });
  expect(() => registry.finishExecution(claim, 2, "verified", null, payload, resultDigest(payload))).toThrow();
  expect(registry.take([decided(2)])).toMatchObject({ withheld: "active" });
  registry.close(); registry = WorkRegistry.open(place);
  expect(registry.executions()).toHaveLength(2);
});
it("ends a deterministic failure without a payload and without retry", () => {
  const claim = registry.claimExecution(binding(), 0);
  registry.finishExecution(claim, 1, "failed", "producer_failed");
  expect(registry.status().taken[0]).toMatchObject({ state: "failed", counts: false });
  expect(() => registry.claimExecution(binding(), 2)).toThrow();
  expect(registry.executions().at(-1)?.payload).toBeNull();
});
it("records loss, allows a fresh retry and caps starts in this window", () => {
  const first = registry.claimExecution(binding(), 0);
  registry.finishExecution(first, 1, "interrupted", "process_lost");
  const second = registry.claimExecution(binding(), 2);
  expect(second.attempt).toBe(2);
  registry.finishExecution(second, 3, "interrupted", "stage_away");
  expect(() => registry.claimExecution(binding(), 4)).toThrow();
});
it.each(["stop", "cancel", "limits", "hours", "deadline"] as const)("withholds a finish after %s", why => {
  if (why === "deadline") {
    registry.release([1]); registry.take([decided(2, { dueMs: now + 30 * 60_000, basisSha256: "d".repeat(64) })]);
  }
  const b = why === "deadline" ? { ...binding(2), basis_sha256: "d".repeat(64) } : binding();
  const claim = registry.claimExecution(b, 0);
  if (why === "stop") requestWorkStop(place);
  if (why === "cancel") registry.cancel(1);
  if (why === "limits") registry.setLimits(policyFor());
  if (why === "hours") vi.mocked(Date.now).mockReturnValue(now + 481 * 60_000);
  if (why === "deadline") vi.mocked(Date.now).mockReturnValue(now + 31 * 60_000);
  expect(() => registry.finishExecution(claim, 1, "verified", null, payload, resultDigest(payload))).toThrow();
  registry.finishExecution(claim, 1, "interrupted", why === "stop" ? "stopped" : "binding_changed");
  expect(registry.executions().at(-1)?.result_sha256).toBeNull();
});
it("rejects a stale binding, forged payload hash and second writer", () => {
  expect(() => registry.claimExecution({ ...binding(), revision: 2 }, 0)).toThrow();
  expect(() => WorkRegistry.open(place)).toThrow();
  const claim = registry.claimExecution(binding(), 0);
  expect(() => registry.finishExecution(claim, 1, "verified", null, payload, "a".repeat(64))).toThrow();
  expect(registry.executions()).toHaveLength(1);
});
it("keeps append-only SQL protections and notices a removed guard when opening", () => {
  const db = new Database(path.join(place.root, "work.db"));
  try {
    registry.claimExecution(binding(), 0);
    expect(() => db.exec("DELETE FROM executions")).toThrow();
    expect(() => db.exec("UPDATE executions SET reason = 'producer_failed'")).toThrow();
    db.exec("DROP TRIGGER execution_fixed");
    registry.close();
    expect(() => WorkRegistry.open(place)).toThrow();
  } finally { db.close(); }
});
it("preserves verified results on private restore and remains off", () => {
  const claim = registry.claimExecution(binding(), 0);
  registry.finishExecution(claim, 1, "verified", null, payload, resultDigest(payload));
  requestWorkStop(place);
  const backup = path.join(root, "copy.db"); registry.backup(backup); registry.close();
  registry = WorkRegistry.restore({ ...place, root: path.join(root, "restored") }, backup);
  expect(registry.off()).toBe("restored");
  expect(registry.executions().at(-1)).toMatchObject({ state: "verified", payload });
});
it("retires unfinished attempts when restoring the registry", () => {
  registry.claimExecution(binding(), 0); requestWorkStop(place);
  const backup = path.join(root, "copy.db"); registry.backup(backup); registry.close();
  registry = WorkRegistry.restore({ ...place, root: path.join(root, "restored") }, backup);
  expect(registry.executions().at(-1)).toMatchObject({ state: "interrupted", reason: "restored" });
  expect(registry.status().taken[0].state).toBe("restored");
});

it("checks the global expected sequence even when claiming a different job", () => {
  registry.take([decided(2, { basisSha256: "d".repeat(64) })]);
  registry.claimExecution(binding(), 0);
  expect(() => registry.claimExecution({ ...binding(2), basis_sha256: "d".repeat(64) }, 0)).toThrow();
  expect(registry.executions()).toHaveLength(1);
});

it("rejects a terminal SQL event with no prior running claim", () => {
  const db = new Database(path.join(place.root, "work.db"));
  try {
    db.pragma("foreign_keys = ON");
    const row = { ...binding(), sequence: 1, attempt: 1, state: "failed" as const, reason: "producer_failed" as const,
      result_sha256: null, payload: null, at_ms: now, previous_sha256: null };
    const stored = { ...row, sha256: executionDigest(row) };
    expect(() => db.prepare(`INSERT INTO executions (${[...EXECUTION_FIELDS, "sha256"].join(",")})
      VALUES (${[...EXECUTION_FIELDS, "sha256"].map(k => "@" + k).join(",")})`).run(stored)).toThrow();
  } finally { db.close(); }
});
it("detects tampered protected history even after its update guard is restored", () => {
  const claim = registry.claimExecution(binding(), 0);
  registry.finishExecution(claim, 1, "failed", "producer_failed");
  const db = new Database(path.join(place.root, "work.db"));
  try {
    const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name = 'execution_fixed'").pluck().get()!;
    db.exec("DROP TRIGGER execution_fixed; UPDATE executions SET sha256 = '" + "f".repeat(64) + "' WHERE sequence = 2;");
    db.exec(sql); registry.close();
    expect(() => WorkRegistry.open(place)).toThrow();
  } finally { db.close(); }
});
