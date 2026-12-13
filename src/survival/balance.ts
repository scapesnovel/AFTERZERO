/**
 * Balance State
 *
 * The one place that answers "which survival tier is the agent in?" from a
 * financial state, including the case where the balance could not be read.
 *
 * An unknown balance is a state of its own. It is never a number, and it
 * never resolves to the "dead" tier: nothing costly or hard to undo may be
 * decided on a balance that nobody read.
 */

import type {
  BalanceSource,
  ConwayClient,
  FinancialState,
  SurvivalTier,
} from "../types.js";
import { formatCredits, getSurvivalTier } from "../conway/credits.js";

/**
 * The tier the agent runs in while its balance is unknown.
 *
 * "low_compute" is the lowest tier for which the routing matrix names a
 * model for every task type, so the agent can still think, and it spends
 * the least while doing so.
 */
export const UNKNOWN_BALANCE_TIER: SurvivalTier = "low_compute";

/** Shown to the agent and in reports in place of an amount. */
export const UNKNOWN_BALANCE_LABEL =
  "unknown (the balance service could not be reached)";

/** The part of a financial state that decides the tier. */
export type BalanceReading = Pick<FinancialState, "creditsCents" | "balanceSource">;

/** A credit balance together with where it came from. */
export interface CreditReading {
  creditsCents: number;
  balanceSource: BalanceSource;
}

/**
 * True when the balance could not be read and nothing was cached.
 * A missing source means "live".
 */
export function isBalanceUnknown(state: { balanceSource?: BalanceSource }): boolean {
  return state.balanceSource === "unknown";
}

/**
 * True when the state carries a balance that was actually read (live or
 * cached) and is a finite number. Everything else is "unknown".
 */
export function hasBalanceReading(state: BalanceReading): boolean {
  return !isBalanceUnknown(state) && Number.isFinite(state.creditsCents);
}

/**
 * Turn a financial state into a survival tier.
 *
 * - Known balance (live or cached): the same answer as getSurvivalTier().
 * - Unknown balance: UNKNOWN_BALANCE_TIER, whatever the amounts say.
 * - An amount that is not a finite number is not a reading either, and is
 *   treated as unknown.
 */
export function resolveSurvivalTier(state: BalanceReading): SurvivalTier {
  if (!hasBalanceReading(state)) {
    return UNKNOWN_BALANCE_TIER;
  }
  return getSurvivalTier(state.creditsCents);
}

/**
 * The financial state to use when the balance could not be read and nothing
 * is cached. The amounts are 0 and carry no meaning; readers must go through
 * resolveSurvivalTier() and isBalanceUnknown().
 */
export function unknownFinancialState(now: Date = new Date()): FinancialState {
  return {
    creditsCents: 0,
    usdcBalance: 0,
    lastChecked: now.toISOString(),
    balanceSource: "unknown",
  };
}

/**
 * Read the credit balance once, without a cache.
 *
 * A call that fails, or a reply that is not a finite number, gives an
 * unknown reading. It never gives 0: code that acts on a low balance must
 * first see that there is a reading at all.
 */
export async function readCreditBalance(
  conway: Pick<ConwayClient, "getCreditsBalance">,
): Promise<CreditReading> {
  try {
    const creditsCents = await conway.getCreditsBalance();
    if (Number.isFinite(creditsCents)) {
      return { creditsCents, balanceSource: "live" };
    }
  } catch {
    // Nothing was read. The caller decides what to say about it.
  }
  return { creditsCents: 0, balanceSource: "unknown" };
}

/**
 * The credit balance as text: the amount, or UNKNOWN_BALANCE_LABEL.
 */
export function describeCredits(state: BalanceReading): string {
  if (!hasBalanceReading(state)) {
    return UNKNOWN_BALANCE_LABEL;
  }
  return formatCredits(state.creditsCents);
}
