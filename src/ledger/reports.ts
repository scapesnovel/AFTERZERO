/** One read snapshot per book. These figures do not verify a wallet or a bank balance. */
import type Database from "better-sqlite3";
import { checkedCents, EXPENSE_CATEGORIES, INCOME_CATEGORIES, requireEntity } from "./ledger.js";
import { estimateRunway, WINDOW_MS } from "./runway.js";

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error("Ledger does not reconcile. Inspect the book and recording clock.");
}

function compareCash(book: number, observed?: number) {
  if (observed === undefined) return { status: "unchecked" as const };
  const differenceCents = checkedCents(checkedCents(observed) - book);
  return {
    status: differenceCents === 0 ? "match" as const : "mismatch" as const,
    observedCents: observed, differenceCents,
  };
}

function trialBalance(db: Database.Database, entityId: string) {
  const lines = db.prepare<[string], { account: string; side: string; cents: number; n: number }>(`
    SELECT account, side, sum(amount_cents) AS cents, count(*) AS n FROM ledger_postings
    WHERE entity_id = ? GROUP BY account, side
  `).all(entityId);
  const amounts = new Map<string, number>();
  let debitCents = 0, creditCents = 0, debits = 0, credits = 0, bookCashCents = 0;
  for (const { account, side, cents, n } of lines) {
    check(checkedCents(cents) > 0 && (side === "debit" || side === "credit"));
    const debit = side === "debit";
    if (debit) {
      debitCents = checkedCents(debitCents + cents);
      debits += n;
    } else {
      creditCents = checkedCents(creditCents + cents);
      credits += n;
    }
    if (account === "cash") bookCashCents += debit ? cents : -cents;
    else {
      check(debit ? account.startsWith("expense:") : account === "capital" || account.startsWith("income:"));
      amounts.set(account, cents);
    }
  }
  check(debits === credits && debitCents === creditCents);
  const incomeByCategoryCents = Object.fromEntries(INCOME_CATEGORIES.map((key) => [key, amounts.get(`income:${key}`) ?? 0]));
  const expenseByCategoryCents = Object.fromEntries(EXPENSE_CATEGORIES.map((key) => [key, amounts.get(`expense:${key}`) ?? 0]));
  const total = (values: Record<string, number>) => checkedCents(Object.values(values).reduce((a, b) => a + b, 0));
  const revenueCents = total(incomeByCategoryCents);
  const expenseCents = total(expenseByCategoryCents);
  const profitCents = revenueCents - expenseCents;
  const capitalCents = amounts.get("capital") ?? 0;
  check(checkedCents(revenueCents + capitalCents + expenseCents) === debitCents);
  check(bookCashCents === checkedCents(capitalCents + profitCents));
  return {
    incomeByCategoryCents, expenseByCategoryCents, revenueCents, expenseCents, profitCents,
    capitalCents, bookCashCents, debitCents, creditCents, entryCount: debits,
  };
}

/** Check the journal independently of the two-leg projection, including closed commitments. */
function journal(db: Database.Database, entityId: string, now: number) {
  const result = db.prepare<[number, number, string], {
    n: number; gross: number; windowExpense: number; invalid: number;
  }>(`SELECT count(*) AS n, coalesce(sum(e.amount_cents), 0) AS gross,
      coalesce(sum(e.amount_cents) FILTER (WHERE e.credit = 'cash' AND e.recorded_at_ms > ?), 0) AS windowExpense,
      count(*) FILTER (WHERE e.recorded_at_ms > ? OR e.recorded_at_ms < 0 OR e.amount_cents <= 0 OR NOT (
          (e.debit = 'cash' AND (e.credit = 'capital' OR e.credit GLOB 'income:*')) OR
          (e.debit GLOB 'expense:*' AND e.credit = 'cash')
        ) OR (e.commitment_ref IS NOT NULL AND (h.kind IS NOT 'commitment' OR h.released_at_ms IS NOT NULL
          OR h.amount_cents != e.amount_cents OR h.recorded_at_ms > e.recorded_at_ms OR e.credit != 'cash'))
      ) AS invalid
    FROM ledger_entries e LEFT JOIN ledger_holds h ON h.entity_id = e.entity_id AND h.reference = e.commitment_ref
    WHERE e.entity_id = ?`).get(now - WINDOW_MS, now, entityId)!;
  check(result.invalid === 0);
  return result;
}

function openHolds(db: Database.Database, entityId: string, now: number) {
  check(!db.prepare(`SELECT 1 FROM ledger_holds WHERE entity_id = ? AND
    (recorded_at_ms > ? OR recorded_at_ms < 0 OR released_at_ms > ? OR released_at_ms < recorded_at_ms
      OR amount_cents <= 0 OR kind NOT IN ('commitment','reserve'))
    LIMIT 1`).get(entityId, now, now));
  const { commitments, reserves } = db.prepare<[string], { commitments: number; reserves: number }>(`
    SELECT coalesce(sum(amount_cents) FILTER (WHERE kind = 'commitment'), 0) AS commitments,
           coalesce(sum(amount_cents) FILTER (WHERE kind = 'reserve'), 0) AS reserves
    FROM ledger_open_holds WHERE entity_id = ?
  `).get(entityId)!;
  return { committedCents: checkedCents(commitments), reservedCents: checkedCents(reserves) };
}

/** Lifetime cash-basis P&L and current position, never a consolidated or historical report. */
export function financialReport(db: Database.Database, entityId = "parent", observedCashCents?: number) {
  return db.transaction(() => {
    requireEntity(db, entityId);
    const asOfMs = Date.now();
    const { debitCents, creditCents, entryCount, ...balances } = trialBalance(db, entityId);
    const entries = journal(db, entityId, asOfMs);
    check(entryCount === entries.n && debitCents === entries.gross);
    const holds = openHolds(db, entityId, asOfMs);
    const held = checkedCents(holds.committedCents + holds.reservedCents);
    const unrestricted = checkedCents(balances.bookCashCents - held);
    const availableCents = Math.max(0, unrestricted);
    return {
      entityId, currency: "USD" as const, basis: "cash" as const, asOfMs,
      ...balances, ...holds, availableCents, shortfallCents: Math.max(0, -unrestricted),
      reconciliation: {
        balanced: true, entryCount, debitCents, creditCents,
        cash: compareCash(balances.bookCashCents, observedCashCents),
      },
      runway: estimateRunway(availableCents, entries.windowExpense),
    };
  })();
}
