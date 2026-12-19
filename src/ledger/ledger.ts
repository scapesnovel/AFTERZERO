/** Cash-basis USD books. These functions record operator observations, never payments. */
import type Database from "better-sqlite3";

export const INCOME_CATEGORIES = ["sales", "services", "other"] as const;
export const EXPENSE_CATEGORIES = ["operations", "infrastructure", "inference", "other"] as const;
const ACCOUNTS = [
  "cash", "capital",
  ...INCOME_CATEGORIES.map((name) => `income:${name}`),
  ...EXPENSE_CATEGORIES.map((name) => `expense:${name}`),
];

interface Amount {
  entityId: string;
  reference: string;
  amountCents: number;
}

export type JournalEntry = Amount & (
  | { kind: "income"; category: typeof INCOME_CATEGORIES[number] }
  | { kind: "expense"; category: typeof EXPENSE_CATEGORIES[number]; commitmentRef?: string }
  | { kind: "capital" }
);

export interface Receipt {
  entityId: string;
  reference: string;
  created: boolean;
  recordedAtMs: number;
}

export function checkedCents(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Expected a safe whole number of USD cents.");
  return value;
}

export const ENTITY_ID = /^[a-z][a-z0-9_-]{0,39}$/;
export const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

function checkId(id: string) {
  if (typeof id !== "string" || !ENTITY_ID.test(id)) throw new Error("Invalid entity ID.");
}

function checkReference(ref: string) {
  if (typeof ref !== "string" || !REFERENCE.test(ref)) {
    throw new Error("Invalid ledger reference.");
  }
}

function checkAmount(input: Amount) {
  checkReference(input.reference);
  if (checkedCents(input.amountCents) <= 0) throw new RangeError("Amount must be positive.");
}

/** Verify the complete chart, including unused accounts. Never silently recreate missing state. */
export function requireEntity(db: Database.Database, entityId: string): void {
  checkId(entityId);
  const rows = db.prepare<[string], { code: string }>(`
    SELECT a.code FROM ledger_entities e LEFT JOIN ledger_accounts a ON a.entity_id = e.id
    WHERE e.id = ?
  `).all(entityId);
  if (!rows.length) throw new Error("Unknown ledger entity.");
  const found = new Set(rows.map((row) => row.code));
  if (rows.length !== ACCOUNTS.length || !ACCOUNTS.every((code) => found.has(code))) {
    throw new Error("Incomplete ledger chart. Inspect the database.");
  }
}

/** A logical business under the parent, not a legal entity or an external account. */
export function createBusiness(db: Database.Database, entityId: string) {
  checkId(entityId);
  if (entityId === "parent") throw new Error("The parent is not a business.");
  return db.transaction(() => {
    requireEntity(db, "parent");
    const existing = db.prepare("SELECT 1 FROM ledger_entities WHERE id = ?").get(entityId);
    if (!existing) {
      db.prepare("INSERT INTO ledger_entities (id, parent_id) VALUES (?, 'parent')").run(entityId);
    }
    requireEntity(db, entityId);
    return { entityId, created: !existing };
  }).immediate();
}

function accounts(entry: JournalEntry): [string, string] {
  switch (entry.kind) {
    case "capital":
      if (!("category" in entry)) return ["cash", "capital"];
      break;
    case "income":
      if (INCOME_CATEGORIES.includes(entry.category)) return ["cash", `income:${entry.category}`];
      break;
    case "expense":
      if (EXPENSE_CATEGORIES.includes(entry.category)) return [`expense:${entry.category}`, "cash"];
      break;
  }
  throw new Error("Invalid entry kind or category.");
}

function checkTotals(db: Database.Database, entityId: string) {
  const { gross, cash } = db.prepare<[string], { gross: number; cash: number }>(`
    SELECT coalesce(sum(amount_cents), 0) AS gross,
           coalesce(sum(CASE WHEN debit = 'cash' THEN amount_cents ELSE -amount_cents END), 0) AS cash
    FROM ledger_entries WHERE entity_id = ?
  `).get(entityId)!;
  const { held } = db.prepare<[string], { held: number }>(`
    SELECT coalesce(sum(amount_cents), 0) AS held FROM ledger_open_holds WHERE entity_id = ?
  `).get(entityId)!;
  checkedCents(gross);
  checkedCents(cash - checkedCents(held));
}

/** Serialize retries and totals with the insert. The reference identifies a fact, not a request. */
export function postEntry(db: Database.Database, entry: JournalEntry): Receipt {
  checkAmount(entry);
  const [debit, credit] = accounts(entry);
  if ("commitmentRef" in entry && entry.kind !== "expense") {
    throw new Error("Only an expense can settle a commitment.");
  }
  const settlement = entry.kind === "expense" ? entry.commitmentRef : undefined;
  if (settlement !== undefined) checkReference(settlement);
  const commitment = settlement ?? null;
  const { entityId, reference, amountCents } = entry;
  return db.transaction(() => {
    requireEntity(db, entityId);
    const old = db.prepare<[string, string], {
      debit: string; credit: string; amount_cents: number; recorded_at_ms: number; commitment_ref: string | null;
    }>(`SELECT debit, credit, amount_cents, recorded_at_ms, commitment_ref FROM ledger_entries
        WHERE entity_id = ? AND reference = ?`).get(entityId, reference);
    if (old) {
      if (old.debit !== debit || old.credit !== credit || old.amount_cents !== amountCents ||
          old.commitment_ref !== commitment) {
        throw new Error("Journal reference conflicts with a different entry.");
      }
      return { entityId, reference, created: false, recordedAtMs: old.recorded_at_ms };
    }
    const recordedAtMs = Date.now();
    // v12 checks the open commitment and closes it via the expense in this same write.
    const result = db.prepare(`INSERT INTO ledger_entries
      (entity_id, reference, debit, credit, amount_cents, recorded_at_ms, commitment_ref)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(entityId, reference, debit, credit, amountCents, recordedAtMs, commitment);
    if (result.changes !== 1) throw new Error("Journal entry was not stored.");
    checkTotals(db, entityId);
    return { entityId, reference, created: true, recordedAtMs };
  }).immediate();
}

export type Hold = Amount & { kind: "reserve" | "commitment" };

/** Earmark only. An exact replay after release or settlement must never reopen the hold. */
export function recordHold(db: Database.Database, hold: Hold): Receipt {
  checkAmount(hold);
  const { entityId, reference, amountCents, kind } = hold;
  if (kind !== "reserve" && kind !== "commitment") throw new Error("Invalid hold kind.");
  return db.transaction(() => {
    requireEntity(db, entityId);
    const old = db.prepare<[string, string], { kind: string; amount_cents: number; recorded_at_ms: number }>(`
      SELECT kind, amount_cents, recorded_at_ms FROM ledger_holds WHERE entity_id = ? AND reference = ?
    `).get(entityId, reference);
    if (old) {
      if (old.amount_cents !== amountCents || old.kind !== kind) {
        throw new Error("Hold reference conflicts with a different hold.");
      }
      return { entityId, reference, created: false, recordedAtMs: old.recorded_at_ms };
    }
    const recordedAtMs = Date.now();
    const result = db.prepare(`INSERT INTO ledger_holds
      (entity_id, reference, kind, amount_cents, recorded_at_ms) VALUES (?, ?, ?, ?, ?)`)
      .run(entityId, reference, kind, amountCents, recordedAtMs);
    if (result.changes !== 1) throw new Error("Hold was not stored.");
    checkTotals(db, entityId);
    return { entityId, reference, created: true, recordedAtMs };
  }).immediate();
}

/** Cancel an open earmark. Settlement instead requires postEntry with commitmentRef. */
export function releaseHold(db: Database.Database, entityId: string, reference: string) {
  checkReference(reference);
  return db.transaction(() => {
    requireEntity(db, entityId);
    const old = db.prepare<[string, string], { released_at_ms: number | null }>(`
      SELECT released_at_ms FROM ledger_holds WHERE entity_id = ? AND reference = ?
    `).get(entityId, reference);
    if (!old) throw new Error("Unknown hold.");
    if (old.released_at_ms !== null) {
      return { entityId, reference, changed: false, releasedAtMs: old.released_at_ms };
    }
    const releasedAtMs = Date.now();
    const result = db.prepare(`UPDATE ledger_holds SET released_at_ms = ? WHERE entity_id = ? AND reference = ?`)
      .run(releasedAtMs, entityId, reference);
    if (result.changes !== 1) throw new Error("Hold was not released.");
    return { entityId, reference, changed: true, releasedAtMs };
  }).immediate();
}
