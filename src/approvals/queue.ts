import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

type Db = Database.Database;
interface Pending {
  id: string;
  tool: string;
  fingerprint: string;
  expires: number;
}

/** Only for the private, unpublished copy during recovery. Never mark an
 * unspent grant as used, reverse a denial or change a past decision. */
export function retireRestoredApprovals(db: Db): number {
  return db.prepare(`UPDATE approvals SET invalidated_by_restore_ms = ?
    WHERE invalidated_by_restore_ms IS NULL AND consumed IS NULL
    AND (decision IS NULL OR decision = 'approve')`).run(Date.now()).changes;
}

// The offline creator CLI also opens v13 databases directly, without running
// migrations. These pre-recovery databases cannot contain retired rows.
function activeRows(db: Db): string {
  const version = db.prepare<[], number>("SELECT max(version) FROM schema_version").pluck().get();
  return version === 13 ? "1" : "invalidated_by_restore_ms IS NULL";
}

export function pending(db: Db): Pending[] {
  const now = Date.now();
  return db.prepare<[number, number], Pending>(`
    SELECT id, tool, fingerprint, expires FROM approvals
    WHERE ${activeRows(db)} AND decision IS NULL AND created <= ? AND expires > ? ORDER BY created, id
  `).all(now, now);
}

export function decide(db: Db, id: string, decision: "approve" | "deny"): boolean {
  const now = Date.now();
  return db.prepare(`UPDATE approvals SET decision = ?, decided = ?
    WHERE ${activeRows(db)} AND id = ? AND decision IS NULL AND created <= ? AND expires > ?`)
    .run(decision, now, id, now, now).changes === 1;
}

// Exact JSON, including key order. Acquire the writer lock before lookup
// so two processes cannot claim the same authorization.
export function claim(db: Db, tool: string, scope: string, payload: string) {
  if (!/^[a-zA-Z0-9_.:-]{1,100}$/.test(tool) || db.inTransaction) {
    throw new Error("Invalid approval context");
  }
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([tool, scope, payload])).digest("hex");
  return db.transaction(() => {
    const now = Date.now();
    const row = db.prepare<[string, number, number], { id: string; decision: string | null }>(`
      SELECT id, decision FROM approvals WHERE fingerprint = ? AND created <= ?
      AND expires > ? AND consumed IS NULL AND invalidated_by_restore_ms IS NULL LIMIT 1
    `).get(fingerprint, now, now);
    if (!row) {
      const id = randomUUID();
      db.prepare(`INSERT INTO approvals (id, tool, fingerprint, created, expires)
        VALUES (?, ?, ?, ?, ?)`).run(id, tool, fingerprint, now, now + 900_000);
      return { id, status: "pending" } as const;
    }
    const { id, decision } = row;
    if (decision !== "approve") {
      return { id, status: decision === null ? "pending" : "denied" } as const;
    }
    const result = db.prepare(`UPDATE approvals SET consumed = ? WHERE id = ?
      AND decision = 'approve' AND consumed IS NULL AND invalidated_by_restore_ms IS NULL AND decided <= ?`).run(now, id, now);
    if (result.changes !== 1) throw new Error("Approval unavailable");
    return { id, status: "allowed" } as const;
  }).immediate();
}
