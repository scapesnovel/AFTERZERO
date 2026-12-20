import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabase } from "../state/database.js";
import { claim, decide, pending } from "../approvals/queue.js";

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
