/** Gross outflows, not net profit. No assumption that recent income will recur. */
import { checkedCents } from "./ledger.js";

export const WINDOW_DAYS = 30;
export const WINDOW_MS = WINDOW_DAYS * 86_400_000;

export function estimateRunway(availableCents: number, windowExpenseCents: number) {
  if (checkedCents(availableCents) < 0 || checkedCents(windowExpenseCents) < 0) {
    throw new RangeError("Runway requires nonnegative cash and expense amounts.");
  }
  const burn = {
    windowDays: WINDOW_DAYS,
    windowExpenseCents,
    dailyBurnCents: windowExpenseCents / WINDOW_DAYS,
  };
  if (windowExpenseCents === 0) return { ...burn, status: "no_recorded_burn" as const, days: null };

  // Use the exact ratio even for a fraction of a cent per day or a very large numerator.
  const days = BigInt(availableCents) * BigInt(WINDOW_DAYS) / BigInt(windowExpenseCents);
  if (days > BigInt(Number.MAX_SAFE_INTEGER)) return { ...burn, status: "beyond_range" as const, days: null };
  return { ...burn, status: "estimated" as const, days: Number(days) };
}
