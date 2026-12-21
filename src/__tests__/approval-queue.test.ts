import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "../state/database.js";
import Database from "better-sqlite3";
import { MIGRATION_V13, MIGRATION_V14 } from "../state/schema.js";
import { claim, decide, pending, retireRestoredApprovals } from "../approvals/queue.js";

it("persists exact one-shot grants across restart and competing connections", () => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  const path = join(dir, "db");
  const first = createDatabase(path);
  const req = (db: typeof first, scope = "owner", body = "private") =>
    claim(db.raw, "pay", scope, body);
  const { id } = req(first);
  expect(req(first).id).toBe(id);
  expect(JSON.stringify(first.raw.prepare("SELECT * FROM approvals").all())).not.toContain("private");
  first.close();
  const a = createDatabase(path), b = createDatabase(path);
  try {
    expect(decide(a.raw, id, "approve")).toBe(true);
    expect(decide(b.raw, id, "deny")).toBe(false);
    expect(req(a, "other").status).toBe("pending");
    expect(req(a, "owner", "changed").status).toBe("pending");
    expect(req(b).status).toBe("allowed");
    expect(req(a).status).toBe("pending");
    expect(pending(a.raw)).toHaveLength(3);
  } finally { a.close(); b.close(); rmSync(dir, { recursive: true }); }
});

it("keeps refusals and expires unresolved or approved requests", () => {
  const db = createDatabase(":memory:");
  vi.useFakeTimers();
  try {
    const request = (name: string) => claim(db.raw, name, "scope", "{}");
    decide(db.raw, request("pay").id, "deny");
    expect(request("pay").status).toBe("denied");
    const id = request("hire").id;
    decide(db.raw, request("sign").id, "approve");
    vi.advanceTimersByTime(900_000);
    expect(decide(db.raw, id, "approve")).toBe(false);
    expect(pending(db.raw)).toEqual([]);
    expect(request("sign").status).toBe("pending");
  } finally { vi.useRealTimers(); db.close(); }
});

it("upgrades v13 decisions without retiring them on ordinary startup", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version VALUES (13); ${MIGRATION_V13}`);
    const now = Date.now();
    db.prepare("INSERT INTO approvals (id,tool,fingerprint,created,expires) VALUES ('a','hire','fixture',?,?)")
      .run(now, now + 900_000);
    expect(pending(db)).toHaveLength(1);
    expect(decide(db, "a", "approve")).toBe(true);
    db.exec(`${MIGRATION_V14} INSERT INTO schema_version VALUES (14)`);
    expect(db.prepare("SELECT decision, invalidated_by_restore_ms FROM approvals").get())
      .toEqual({ decision: "approve", invalidated_by_restore_ms: null });
  } finally { db.close(); }
});

it("retires pending and unspent grants only, preserving denials and prior consumption", () => {
  const db = createDatabase(":memory:");
  try {
    const raw = db.raw;
    const request = (tool: string) => claim(raw, tool, "fixture", "{}");
    const grant = request("pay").id;
    const undecided = request("sign").id;
    decide(raw, grant, "approve");
    decide(raw, request("hire").id, "deny");
    decide(raw, request("read").id, "approve");
    expect(request("read").status).toBe("allowed");
    expect(retireRestoredApprovals(raw)).toBe(2);
    expect(retireRestoredApprovals(raw)).toBe(0);
    expect(pending(raw)).toEqual([]);
    expect(decide(raw, undecided, "approve")).toBe(false);
    expect(request("pay")).toMatchObject({ status: "pending", id: expect.not.stringMatching(grant) });
    expect(request("sign").id).not.toBe(undecided);
    expect(request("hire").status).toBe("denied");
    expect(raw.prepare("SELECT decision,consumed FROM approvals WHERE id=?").get(grant))
      .toEqual({ decision: "approve", consumed: null });
    expect(raw.prepare("SELECT consumed FROM approvals WHERE tool='read'").pluck().get()).toEqual(expect.any(Number));
    expect(() => raw.prepare("UPDATE approvals SET consumed=1 WHERE id=?").run(grant)).toThrow(/retired/);
  } finally { db.close(); }
});
