/** Validate a single parent snapshot. A forecast never modifies it. */
import type { financialReport } from "../../ledger/reports.js";
import { checkedCents } from "../../ledger/ledger.js";
import { estimateRunway } from "../../ledger/runway.js";
import { cashReason } from "../../survival/operating.js";

export type ParentBook = Pick<ReturnType<typeof financialReport>,
  "entityId" | "currency" | "basis" | "asOfMs" | "bookCashCents" | "committedCents" |
  "reservedCents" | "availableCents" | "shortfallCents" | "runway">;

export function liquidity(book: ParentBook) {
  const { asOfMs, bookCashCents, committedCents, reservedCents, availableCents, shortfallCents, runway } = book;
  const held = checkedCents(checkedCents(committedCents) + checkedCents(reservedCents));
  const free = checkedCents(checkedCents(bookCashCents) - held);
  const computed = estimateRunway(availableCents, runway.windowExpenseCents);
  if (book.entityId !== "parent" || book.basis !== "cash" || book.currency !== "USD" ||
      !Number.isSafeInteger(asOfMs) || asOfMs < 0 || asOfMs >= Date.UTC(10000, 0, 1) ||
      committedCents < 0 || reservedCents < 0 || availableCents !== Math.max(0, free) ||
      shortfallCents !== Math.max(0, -free) || computed.days !== runway.days ||
      computed.status !== runway.status || computed.windowDays !== runway.windowDays ||
      computed.dailyBurnCents !== runway.dailyBurnCents) throw new Error("Need a consistent parent USD book.");
  const reason = cashReason(book);
  return {
    asOf: new Date(asOfMs).toISOString(), bookCashCents, committedCents, reservedCents,
    availableCents, shortfallCents, runwayDays: computed.days, reason,
    priority: reason === "week_covered" ? "total_net" as const : "first_payment" as const,
    protectCommitmentsFirst: true, resolveShortfallFirst: shortfallCents > 0, spendLimitCents: 0 as const,
  };
}
