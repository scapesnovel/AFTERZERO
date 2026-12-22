/** Operating conditions, not permission to spend or a signed provider's routing tier. */
import type { financialReport } from "../ledger/reports.js";

// Store a closed reason, not arbitrary messages or a copy of the operator's books.
export const OPERATING_TIERS = {
  service_unavailable: "waiting",
  no_model: "waiting",
  capacity_unconfirmed: "waiting",
  rate_limited: "waiting",
  zero_available: "bootstrap",
  book_unavailable: "conserve",
  shortfall: "conserve",
  no_recorded_burn: "conserve",
  beyond_range: "conserve",
  short_runway: "conserve",
  week_covered: "normal",
} as const;

export type OperatingReason = keyof typeof OPERATING_TIERS;
export type OperatingTier = (typeof OPERATING_TIERS)[OperatingReason];
export type FreeCapacity = "missing" | "unconfirmed" | "rate_limited" | "available";
export type OperatingBook = Pick<ReturnType<typeof financialReport>, "availableCents" | "shortfallCents" | "runway">;

interface Signals {
  servicesReady: boolean;
  freeCapacity: FreeCapacity;
  book?: OperatingBook;
}

const MIN_RUNWAY_DAYS = 7;

function selectReason({ servicesReady, freeCapacity, book }: Signals): OperatingReason {
  if (!servicesReady) return "service_unavailable";
  if (freeCapacity === "missing") return "no_model";
  if (freeCapacity === "rate_limited") return "rate_limited";
  if (freeCapacity !== "available") return "capacity_unconfirmed";

  return cashReason(book);
}

/** Read the parent liquidity signal without inventing service or model availability. */
export function cashReason(book?: OperatingBook) {
  // A missing snapshot is neither a zero balance nor a reason to stop free work.
  if (!book || !Number.isSafeInteger(book.availableCents) || book.availableCents < 0 ||
      !Number.isSafeInteger(book.shortfallCents) || book.shortfallCents < 0) return "book_unavailable";
  if (book.shortfallCents > 0) return "shortfall";
  if (book.availableCents === 0) return "zero_available";
  const { status, days } = book.runway;
  if (status === "no_recorded_burn" || status === "beyond_range") return status;
  if (status !== "estimated" || days === null || !Number.isSafeInteger(days) || days < 0) return "book_unavailable";
  return days < MIN_RUNWAY_DAYS ? "short_runway" : "week_covered";
}

/** Availability is an observation for this cycle, never an entitlement to the next call. */
export function decideOperation(signals: Signals) {
  const reason = selectReason(signals);
  return { tier: OPERATING_TIERS[reason], reason };
}
