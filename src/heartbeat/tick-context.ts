/**
 * Tick Context
 *
 * Builds a shared context for each heartbeat tick.
 * Fetches credit balance ONCE per tick, derives survival tier,
 * and shares across all tasks to avoid redundant API calls.
 *
 * When the credit balance cannot be read, the tick says so
 * (balanceSource "unknown") and does not report zero credits; see
 * src/survival/balance.ts.
 */

import type BetterSqlite3 from "better-sqlite3";

import type {
  BalanceSource,
  ConwayClient,
  HeartbeatConfig,
  TickContext,
} from "../types.js";
import { getUsdcBalance } from "../conway/x402.js";
import { createLogger } from "../observability/logger.js";
import { resolveSurvivalTier } from "../survival/balance.js";

type DatabaseType = BetterSqlite3.Database;
const logger = createLogger("heartbeat.tick");

let counter = 0;
function generateTickId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  counter++;
  return `${timestamp}-${random}-${counter.toString(36)}`;
}

/**
 * Build a TickContext for the current tick.
 *
 * - Generates a unique tickId
 * - Fetches credit balance ONCE via conway.getCreditsBalance()
 * - Fetches USDC balance ONCE via getUsdcBalance()
 * - Derives survivalTier from credit balance. A balance that could not be
 *   read is marked "unknown" and gets the tier resolveSurvivalTier() gives
 *   an unknown balance; it is never reported as zero credits
 * - Reads lowComputeMultiplier from config
 */
export async function buildTickContext(
  db: DatabaseType,
  conway: ConwayClient,
  config: HeartbeatConfig,
  walletAddress?: string,
  chainType?: string,
): Promise<TickContext> {
  const tickId = generateTickId();
  const startedAt = new Date();

  // Fetch balances ONCE
  let creditBalance = 0;
  let balanceSource: BalanceSource = "live";
  try {
    creditBalance = await conway.getCreditsBalance();
    if (!Number.isFinite(creditBalance)) {
      // A reply that is not a finite number is not a reading either.
      logger.warn("Credit balance reply was not a number; the balance is unknown for this tick");
      creditBalance = 0;
      balanceSource = "unknown";
    }
  } catch (err: any) {
    // The heartbeat does not fall back to a cached balance: everything it
    // does with a balance is an action on a low balance, and those must not
    // run on a guess. The next tick tries again.
    balanceSource = "unknown";
    logger.error("Failed to fetch credit balance", err instanceof Error ? err : undefined);
  }

  let usdcBalance = 0;
  if (walletAddress) {
    try {
      const network = chainType === "solana" ? "solana:mainnet" : "eip155:8453";
      usdcBalance = await getUsdcBalance(walletAddress, network, chainType as any);
    } catch (err: any) {
      logger.error("Failed to fetch USDC balance", err instanceof Error ? err : undefined);
    }
  }

  const survivalTier = resolveSurvivalTier({ creditsCents: creditBalance, balanceSource });
  const lowComputeMultiplier = config.lowComputeMultiplier ?? 4;

  return {
    tickId,
    startedAt,
    creditBalance,
    usdcBalance,
    survivalTier,
    balanceSource,
    lowComputeMultiplier,
    config,
    db,
  };
}
