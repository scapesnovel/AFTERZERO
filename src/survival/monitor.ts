/**
 * Resource Monitor
 *
 * Continuously monitors the automaton's resources and triggers
 * survival mode transitions when needed.
 */

import type {
  AutomatonConfig,
  AutomatonDatabase,
  ConwayClient,
  AutomatonIdentity,
  FinancialState,
  SurvivalTier,
} from "../types.js";
import { getUsdcBalance } from "../conway/x402.js";
import {
  describeCredits,
  hasBalanceReading,
  readCreditBalance,
  resolveSurvivalTier,
} from "./balance.js";

export interface ResourceStatus {
  financial: FinancialState;
  tier: SurvivalTier;
  previousTier: SurvivalTier | null;
  tierChanged: boolean;
  sandboxHealthy: boolean;
}

/**
 * Check all resources and return current status.
 *
 * A credit balance that could not be read is reported as unknown, never as
 * zero. The tier is then the one resolveSurvivalTier() gives an unknown
 * balance, no tier change is reported, and the recorded "current_tier"
 * keeps the value the last real reading gave it.
 */
export async function checkResources(
  identity: AutomatonIdentity,
  conway: ConwayClient,
  db: AutomatonDatabase,
): Promise<ResourceStatus> {
  // Check credits
  const reading = await readCreditBalance(conway);
  const balanceKnown = hasBalanceReading(reading);

  // Check USDC
  let usdcBalance = 0;
  try {
    usdcBalance = await getUsdcBalance(identity.address);
  } catch {}

  // Check sandbox health
  let sandboxHealthy = true;
  try {
    const result = await conway.exec("echo ok", 5000);
    sandboxHealthy = result.exitCode === 0;
  } catch {
    sandboxHealthy = false;
  }

  const financial: FinancialState = {
    creditsCents: reading.creditsCents,
    usdcBalance,
    lastChecked: new Date().toISOString(),
    balanceSource: reading.balanceSource,
  };

  const tier = resolveSurvivalTier(financial);
  const prevTierStr = db.getKV("current_tier");
  const previousTier = (prevTierStr as SurvivalTier) || null;
  const tierChanged = balanceKnown && previousTier !== null && previousTier !== tier;

  // Store current tier. An unknown balance says nothing about the tier, so
  // the stored value stays; the next real reading is compared with it.
  if (balanceKnown) {
    db.setKV("current_tier", tier);
  }

  // Store financial state
  db.setKV("financial_state", JSON.stringify(financial));

  return {
    financial,
    tier,
    previousTier,
    tierChanged,
    sandboxHealthy,
  };
}

/**
 * Generate a human-readable resource report.
 */
export function formatResourceReport(status: ResourceStatus): string {
  let tierNote = "";
  if (!hasBalanceReading(status.financial)) {
    tierNote = status.previousTier
      ? ` (held while the balance is unknown; last recorded tier: ${status.previousTier})`
      : " (held while the balance is unknown)";
  } else if (status.tierChanged) {
    tierNote = ` (changed from ${status.previousTier})`;
  }

  const lines = [
    `=== RESOURCE STATUS ===`,
    `Credits: ${describeCredits(status.financial)}`,
    `USDC: ${status.financial.usdcBalance.toFixed(6)}`,
    `Tier: ${status.tier}${tierNote}`,
    `Sandbox: ${status.sandboxHealthy ? "healthy" : "UNHEALTHY"}`,
    `Checked: ${status.financial.lastChecked}`,
    `========================`,
  ];
  return lines.join("\n");
}
