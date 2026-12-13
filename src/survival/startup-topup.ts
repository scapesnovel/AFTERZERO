/**
 * Start-up Top-up
 *
 * The one credit purchase the runtime makes without the agent asking for
 * it: at start-up, when credits are below the bootstrap threshold and the
 * wallet holds enough USDC, the smallest tier is bought so the agent can
 * run.
 *
 * It spends real money, so it runs only on a balance that was actually
 * read. A balance that could not be read is not "zero credits": nothing is
 * bought and the caller is told why.
 */

import type { ConwayClient } from "../types.js";
import { bootstrapTopup, type TopupResult } from "../conway/topup.js";
import { hasBalanceReading, readCreditBalance } from "./balance.js";

type BootstrapTopupParams = Parameters<typeof bootstrapTopup>[0];

export type StartupTopupOutcome =
  /** The balance could not be read. Nothing was checked or bought. */
  | { status: "skipped_balance_unknown" }
  /**
   * The balance was read and the top-up rules were applied to it.
   * `result` is null when no purchase was needed or possible.
   */
  | { status: "checked"; creditsCents: number; result: TopupResult | null };

export async function runStartupTopup(params: {
  conway: Pick<ConwayClient, "getCreditsBalance">;
  apiUrl: BootstrapTopupParams["apiUrl"];
  account: BootstrapTopupParams["account"];
  chainType?: BootstrapTopupParams["chainType"];
}): Promise<StartupTopupOutcome> {
  const reading = await readCreditBalance(params.conway);
  if (!hasBalanceReading(reading)) {
    return { status: "skipped_balance_unknown" };
  }

  const result = await bootstrapTopup({
    apiUrl: params.apiUrl,
    account: params.account,
    creditsCents: reading.creditsCents,
    chainType: params.chainType,
  });

  return { status: "checked", creditsCents: reading.creditsCents, result };
}
