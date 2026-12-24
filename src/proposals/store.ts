/** Entries that the agent proposes for the parent book. Nothing in this module writes to the books. */
import type Database from "better-sqlite3";
import { sanitizeToolResult } from "../agent/injection-defense.js";
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, REFERENCE } from "../ledger/ledger.js";

/** Every message is a fixed text that the agent or the operator may see. */
export class ProposalError extends Error {}
export function refuse(text: string): never { throw new ProposalError(text); }

export const MAX_OPEN = 10;
export const MAX_REASON = 200;
// One visible line: no control, invisible or unassigned character and no other line separator.
const REASON = /^[^\p{C}\p{Zl}\p{Zp}]+$/u;

export type Draft = { reason: string } & (
  | { kind: "income"; transferId: number; category: typeof INCOME_CATEGORIES[number] }
  | { kind: "expense"; amountCents: number; category: typeof EXPENSE_CATEGORIES[number]; settles?: string }
  | { kind: "commitment"; amountCents: number }
);

export interface Proposal {
  readonly id: number;
  readonly kind: Draft["kind"];
  readonly category: string | null;
  readonly amountCents: number;
  readonly transferId: number | null;
  readonly settles: string | null;
  readonly reason: string;
  readonly createdMs: number;
  readonly decision: "accepted" | "rejected" | "void" | null;
  readonly decidedMs: number | null;
}
const PROPOSAL = `SELECT id, kind, category, amount_cents AS amountCents, transfer_id AS transferId, settles, reason,
  created_ms AS createdMs, decision, decided_ms AS decidedMs FROM entry_proposals`;

/** A payment is usable once it is final, on the main network, worth a cent, and part of records that add up. */
const USABLE = `FROM wallet_transfers t JOIN wallet_search s ON s.chain_id = t.chain_id
  JOIN wallet_balances b ON b.chain_id = t.chain_id
  WHERE t.chain_id = 8453 AND t.direction = 'in' AND t.units >= 10000 AND t.block <= s.matched_block AND b.matches = 1`;

const FIELDS: Record<Draft["kind"], readonly string[]> = {
  income: ["kind", "transfer_id", "category", "reason"],
  expense: ["kind", "amount_cents", "category", "reason", "settles"],
  commitment: ["kind", "amount_cents", "reason"],
};

/** One line of the agent's own words, without anything that a model could take for an instruction. */
export function isReason(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_REASON && REASON.test(value) && value.trim() !== "" &&
    sanitizeToolResult(value) === value;
}

/** The exact fields of one kind and nothing else, or undefined. */
export function parseDraft(args: Record<string, unknown>): Draft | undefined {
  const { kind, transfer_id: transferId, amount_cents: amountCents, category, settles, reason } = args;
  if (kind !== "income" && kind !== "expense" && kind !== "commitment") return undefined;
  if (Object.keys(args).some(key => !FIELDS[kind].includes(key))) return undefined;
  if (!isReason(reason)) return undefined;
  const whole = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 1;
  if (kind === "income") {
    const known = INCOME_CATEGORIES.find(each => each === category);
    return known && whole(transferId) ? { kind, transferId, category: known, reason } : undefined;
  }
  if (!whole(amountCents)) return undefined;
  if (kind === "commitment") return { kind, amountCents, reason };
  const known = EXPENSE_CATEGORIES.find(each => each === category);
  if (!known) return undefined;
  if (settles === undefined) return { kind, amountCents, category: known, reason };
  return typeof settles === "string" && REFERENCE.test(settles) ? { kind, amountCents, category: known, reason, settles } : undefined;
}

export function readProposal(db: Database.Database, id: number): Proposal | undefined {
  return db.prepare<[number], Proposal>(`${PROPOSAL} WHERE id = ?`).get(id);
}

export function countOpen(db: Database.Database): number {
  return db.prepare<[], number>("SELECT count(*) FROM entry_proposals WHERE decision IS NULL").pluck().get() ?? 0;
}

/** One line for both status views. */
export function proposalsLabel(db: Database.Database): string {
  try { return `${countOpen(db) || "none"} open`; }
  catch { return "unavailable; check local state"; }
}

/** All open ones, then the latest decided ones. */
export function listProposals(db: Database.Database, decided: number): Proposal[] {
  return [
    ...db.prepare<[], Proposal>(`${PROPOSAL} WHERE decision IS NULL ORDER BY id`).all(),
    ...db.prepare<[number], Proposal>(`${PROPOSAL} WHERE decision IS NOT NULL ORDER BY id DESC LIMIT ?`).all(decided),
  ];
}

export interface Payment { readonly id: number; readonly units: number; readonly blockMs: number; readonly counterparty: string }

/** The oldest usable payments without a proposal, and how many there are in all. */
export function paymentsWithoutProposal(db: Database.Database, limit: number): { total: number; oldest: Payment[] } {
  const waiting = `${USABLE} AND NOT EXISTS (SELECT 1 FROM entry_proposals p WHERE p.transfer_id = t.id AND p.decision IS NOT 'void')`;
  return {
    total: db.prepare<[], number>(`SELECT count(*) ${waiting}`).pluck().get() ?? 0,
    oldest: db.prepare<[number], Payment>(`SELECT t.id, t.units, t.block_ms AS blockMs, t.counterparty ${waiting} ORDER BY t.id LIMIT ?`).all(limit),
  };
}

/** The whole cents of a usable payment. The rest of a cent is not booked. */
export function usableCents(db: Database.Database, transferId: number): number {
  const units = db.prepare<[number], number>(`SELECT t.units ${USABLE} AND t.id = ?`).pluck().get(transferId);
  return units === undefined ? refuse("This is not a confirmed payment of at least one cent, or the wallet records do not " +
    "match its balance.") : Math.floor(units / 10_000);
}

/** Every open commitment of the parent book, oldest first. */
export function openCommitments(db: Database.Database): { reference: string; amountCents: number }[] {
  return db.prepare<[], { reference: string; amountCents: number }>(`SELECT reference, amount_cents AS amountCents FROM ledger_open_holds
    WHERE entity_id = 'parent' AND kind = 'commitment' ORDER BY recorded_at_ms, reference`).all();
}

/** One with a signed payment is as good as settled, so no entry may settle it too. */
export function requireCommitment(db: Database.Database, reference: string, amountCents: number): void {
  if (!openCommitments(db).some(each => each.reference === reference && each.amountCents === amountCents)) {
    refuse("There is no open commitment with this reference and this exact amount.");
  }
  const payment = db.prepare<[string], number>(
    "SELECT id FROM wallet_payments WHERE outcome IS NULL AND signed_ms IS NOT NULL AND settles = ?").pluck().get(reference);
  if (payment !== undefined) refuse(`Payment ${payment} is under way and settles this commitment.`);
}

/** `created` is false when the same expense or commitment is already open. */
export function propose(db: Database.Database, draft: Draft): { id: number; created: boolean } {
  return db.transaction(() => {
    const row = { kind: draft.kind, reason: draft.reason, category: "category" in draft ? draft.category : null,
      settles: draft.kind === "expense" ? draft.settles ?? null : null,
      transferId: draft.kind === "income" ? draft.transferId : null,
      amountCents: draft.kind === "income" ? usableCents(db, draft.transferId) : draft.amountCents };
    if (row.transferId !== null) {
      const known = db.prepare<[number], { id: number; decision: string | null }>(
        "SELECT id, decision FROM entry_proposals WHERE transfer_id = ? AND decision IS NOT 'void'").get(row.transferId);
      if (known) refuse(`This payment already has proposal ${known.id}, which is ${known.decision ?? "open"}.`);
    } else {
      const same = db.prepare<[typeof row], number>(`SELECT id FROM entry_proposals WHERE decision IS NULL AND kind = @kind AND
        category IS @category AND amount_cents = @amountCents AND settles IS @settles AND reason = @reason`).pluck().get(row);
      if (same !== undefined) return { id: same, created: false };
    }
    if (row.settles !== null) {
      requireCommitment(db, row.settles, row.amountCents);
      const other = db.prepare<[string], number>("SELECT id FROM entry_proposals WHERE decision IS NULL AND settles = ?").pluck().get(row.settles);
      if (other !== undefined) refuse(`Open proposal ${other} already settles this commitment.`);
    }
    if (countOpen(db) >= MAX_OPEN) refuse(`${MAX_OPEN} proposals are open. Wait for the operator to decide.`);
    const id = db.prepare<[typeof row & { now: number }], number>(`INSERT INTO entry_proposals
      (id, kind, category, amount_cents, transfer_id, settles, reason, created_ms)
      SELECT coalesce(max(id), 0) + 1, @kind, @category, @amountCents, @transferId, @settles, @reason, @now FROM entry_proposals
      RETURNING id`).pluck().get({ ...row, now: Date.now() });
    if (id === undefined) throw new Error("The proposal was not stored.");
    return { id, created: true };
  }).immediate();
}

/** Only for the private copy during recovery. What was open then may be decided or booked elsewhere by now. */
export function voidOpenProposals(db: Database.Database): number {
  return db.prepare("UPDATE entry_proposals SET decision = 'void', decided_ms = max(?, created_ms) WHERE decision IS NULL")
    .run(Date.now()).changes;
}
