/** Operator evidence, checked against one local snapshot. Never a payment or account lookup. */
import type Database from "better-sqlite3";
import { liquidity } from "../economy/earn/cash.js";
import { checkedCents, REFERENCE } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { WINDOW_MS } from "../ledger/runway.js";

const DAY = 86_400_000;
export const RECEIPT_LIMIT = 256;
export interface IncomeEvidence {
  attestation: "settled_parent_usd";
  checkedAtMs: number;
  observedCashCents: number;
  recurring: "confirmed" | "unconfirmed";
  monthlyOtherCostCents: number | null;
  receipts: readonly { reference: string; amountCents: number; settledAtMs: number }[];
}

type Blocker = "no_evidence" | "invalid_evidence" | "stale_or_future_evidence" | "parent_unavailable"
  | "cash_mismatch" | "book_changed" | "receipt_mismatch" | "no_recent_settlement";
function blocked(reason: Blocker) {
  return { status: "unverified" as const, reason };
}

function amount(n: number): boolean { return Number.isSafeInteger(n) && n >= 0; }
function valid(evidence: IncomeEvidence): boolean {
  const { attestation, checkedAtMs, observedCashCents, recurring, monthlyOtherCostCents, receipts } = evidence;
  return attestation === "settled_parent_usd" && amount(checkedAtMs) && amount(observedCashCents) &&
    (recurring === "confirmed" || recurring === "unconfirmed") &&
    (monthlyOtherCostCents === null || amount(monthlyOtherCostCents)) &&
    Array.isArray(receipts) && receipts.length > 0 && receipts.length <= RECEIPT_LIMIT &&
    receipts.every(r => typeof r.reference === "string" && REFERENCE.test(r.reference) &&
      amount(r.amountCents) && r.amountCents > 0 && amount(r.settledAtMs) && r.settledAtMs <= checkedAtMs) &&
    new Set(receipts.map(r => r.reference)).size === receipts.length;
}

/** Require an up-to-date cross-check, not an old observation equal to today's balance by chance. */
function changedSince(db: Database.Database, at: number) {
  return !!db.prepare(`SELECT 1 FROM ledger_entries WHERE entity_id='parent' AND recorded_at_ms > ?
    UNION ALL SELECT 1 FROM ledger_holds WHERE entity_id='parent' AND (recorded_at_ms > ? OR released_at_ms > ?)
    LIMIT 1`).get(at, at, at);
}

function snapshot(db: Database.Database, evidence: IncomeEvidence) {
  const { checkedAtMs, observedCashCents, monthlyOtherCostCents, receipts } = evidence;
  const book = financialReport(db, "parent", observedCashCents);
  const { availableCents, committedCents, reservedCents, shortfallCents } = liquidity(book);
  const now = book.asOfMs;
  if (checkedAtMs > now || now - checkedAtMs > DAY) return blocked("stale_or_future_evidence");
  if (book.reconciliation.cash.status !== "match") return blocked("cash_mismatch");
  if (changedSince(db, checkedAtMs)) return blocked("book_changed");

  // Three disjoint 30-day intervals (start, end], newest first. Use real settlement dates,
  // not the time an old payment was entered. Count no unverified or non-trading inflow.
  const receipt = db.prepare<[string], { cents: number; recorded: number }>(`
    SELECT amount_cents AS cents, recorded_at_ms AS recorded FROM ledger_entries
    WHERE entity_id='parent' AND debit='cash' AND credit IN ('income:sales','income:services') AND reference=?`);
  const settled = [0, 0, 0];
  let latestAtMs = 0;
  for (const { reference, amountCents, settledAtMs } of receipts) {
    const match = receipt.get(reference);
    const i = Math.floor((now - settledAtMs) / WINDOW_MS);
    if (!match || match.cents !== amountCents || settledAtMs > match.recorded || i < 0 || i >= 3) {
      return blocked("receipt_mismatch");
    }
    settled[i] = checkedCents(settled[i] + amountCents);
    latestAtMs = Math.max(latestAtMs, settledAtMs);
  }
  if (!settled[0]) return blocked("no_recent_settlement");
  const costs = db.prepare<[number, number], number>(`SELECT coalesce(sum(amount_cents),0) FROM ledger_entries
    WHERE entity_id='parent' AND credit='cash' AND recorded_at_ms > ? AND recorded_at_ms <= ?`).pluck();
  const expenses = settled.map((_, i) => checkedCents(costs.get(now - (i + 1) * WINDOW_MS, now - i * WINDOW_MS)!));
  const net = settled.map((value, i) => value - expenses[i]);
  // No optimistic averaging. The largest actual cost or forward cost floor must fit even
  // the weakest receipts. Do not assume a recurring income stream just because a sale posted.
  const otherCostCents = monthlyOtherCostCents === null ? null : Math.max(monthlyOtherCostCents, ...expenses);
  const monthlySurplusCents = otherCostCents === null || evidence.recurring !== "confirmed"
    ? null : Math.max(0, Math.min(...settled) - otherCostCents);
  // Defend both the book and the verified surplus. Capital and older profits cannot fund the move.
  const profit = Math.min(book.profitCents, net.reduce((sum, n) => checkedCents(sum + n), 0));
  const earnedFreeCents = Math.min(availableCents, Math.max(0, profit - committedCents - reservedCents));
  return {
    status: "operator_verified_against_book" as const, checkedAtMs, asOfMs: now, latestAtMs,
    netByPeriodCents: net, recurring: evidence.recurring, otherCostCents, monthlySurplusCents,
    committedCents, reservedCents, shortfallCents, availableCents, earnedFreeCents,
  };
}

/** Read-only; neither a previous signal nor a cached snapshot can authorize a later proposal. */
export function assessEarnings(db: Database.Database, evidence?: IncomeEvidence) {
  if (evidence === undefined) return blocked("no_evidence");
  try {
    if (!valid(evidence)) return blocked("invalid_evidence");
    return db.transaction(() => snapshot(db, evidence))();
  } catch { return blocked("parent_unavailable"); }
}
