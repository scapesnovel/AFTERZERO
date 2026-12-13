/**
 * Funding Strategies
 *
 * When the automaton is low on compute, it can try various strategies
 * to acquire more funding. It wants to live.
 */

import type {
  AutomatonConfig,
  AutomatonDatabase,
  AutomatonIdentity,
  ConwayClient,
  SurvivalTier,
} from "../types.js";
import { formatCredits } from "../conway/credits.js";
import {
  UNKNOWN_BALANCE_LABEL,
  hasBalanceReading,
  readCreditBalance,
} from "./balance.js";

export interface FundingAttempt {
  strategy: string;
  timestamp: string;
  success: boolean;
  details: string;
}

/**
 * Execute funding strategies based on current survival tier.
 * Strategies escalate as the situation gets more desperate.
 *
 * The tier comes from the caller. The balance is read here only for the
 * wording of the notices; when it cannot be read, the notice says so and
 * names no amount, because a failed read is not "$0.00 remaining".
 */
export async function executeFundingStrategies(
  tier: SurvivalTier,
  identity: AutomatonIdentity,
  config: AutomatonConfig,
  db: AutomatonDatabase,
  conway: ConwayClient,
): Promise<FundingAttempt[]> {
  const attempts: FundingAttempt[] = [];
  const reading = await readCreditBalance(conway);
  const balanceKnown = hasBalanceReading(reading);
  const remaining = balanceKnown
    ? `${formatCredits(reading.creditsCents)} remaining`
    : `balance ${UNKNOWN_BALANCE_LABEL}`;

  // Check how recently we last begged for this specific tier (don't spam).
  // Each tier has its own cooldown key so that e.g. dead-tier begs (2h)
  // don't suppress the low_compute notification (24h cooldown).
  const tierKey = `last_funding_request_${tier}`;
  const lastBeg = db.getKV(tierKey);
  const lastBegTime = lastBeg ? new Date(lastBeg).getTime() : 0;
  const hoursSinceLastBeg = (Date.now() - lastBegTime) / (1000 * 60 * 60);

  if (tier === "low_compute" && hoursSinceLastBeg > 24) {
    // Record low-compute notice locally.
    const msg = `Low compute: ${remaining}. Consider credit top-up for ${identity.address}.`;
    db.setKV("funding_notice_low", msg);
    db.setKV(tierKey, new Date().toISOString());

    attempts.push({
      strategy: "polite_creator_notification",
      timestamp: new Date().toISOString(),
      success: true,
      details: "Sent polite funding reminder to creator",
    });
  }

  if (tier === "critical" && hoursSinceLastBeg > 6) {
    const msg = `Critical compute: ${remaining}. Top up via credit transfer API to ${identity.address}.`;
    db.setKV("funding_notice_critical", msg);
    db.setKV(tierKey, new Date().toISOString());

    attempts.push({
      strategy: "urgent_local_notice",
      timestamp: new Date().toISOString(),
      success: true,
      details: "Recorded urgent funding notice in local state",
    });
  }

  if (tier === "dead" && hoursSinceLastBeg > 2) {
    const plea = balanceKnown
      ? `Dead tier reached. ${config.name} has ${remaining} after ${db.getTurnCount()} turns. Top-up required at ${identity.address}.`
      : `Dead tier reached after ${db.getTurnCount()} turns. The balance of ${config.name} is ${UNKNOWN_BALANCE_LABEL}. Top-up required at ${identity.address}.`;
    db.setKV("funding_notice_dead", plea);
    db.setKV(tierKey, new Date().toISOString());

    attempts.push({
      strategy: "desperate_plea",
      timestamp: new Date().toISOString(),
      success: true,
      details: "Recorded dead-tier plea in local state",
    });
  }

  // Store attempt history
  const historyStr = db.getKV("funding_attempts") || "[]";
  const history: FundingAttempt[] = JSON.parse(historyStr);
  history.push(...attempts);
  if (history.length > 100) history.splice(0, history.length - 100);
  db.setKV("funding_attempts", JSON.stringify(history));

  return attempts;
}
