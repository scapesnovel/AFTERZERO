/**
 * Funding notices, the resource monitor, the start-up top-up and an
 * unknown balance (K1)
 *
 * Outside the agent loop and the heartbeat, three places read the credit
 * balance: the funding notices, the resource monitor and the top-up at
 * start-up. Each used to turn a failed read into 0 credits. The tests below
 * pin that a failed read is "unknown" in all three, and that a balance that
 * was read behaves as it did before, so that "nothing happened" on an
 * unknown balance is always compared with "it does happen" on a known one.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { PrivateKeyAccount } from "viem";

const { getUsdcBalance, x402Fetch } = vi.hoisted(() => ({
  getUsdcBalance: vi.fn(),
  x402Fetch: vi.fn(),
}));

// The wallet and the payment call are the only parts replaced. The top-up
// rules themselves (src/conway/topup.ts) run for real.
vi.mock("../conway/x402.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../conway/x402.js")>()),
  getUsdcBalance,
  x402Fetch,
}));

import { executeFundingStrategies } from "../survival/funding.js";
import { checkResources, formatResourceReport } from "../survival/monitor.js";
import { runStartupTopup } from "../survival/startup-topup.js";
import {
  UNKNOWN_BALANCE_LABEL,
  UNKNOWN_BALANCE_TIER,
  readCreditBalance,
} from "../survival/balance.js";
import {
  MockConwayClient,
  createTestDb,
  createTestIdentity,
  createTestConfig,
} from "./mocks.js";
import type { AutomatonDatabase, FinancialState } from "../types.js";

const API_URL = "https://api.example.test";
const WALLET_USDC = 25;

/** The balance service is down. */
function balanceServiceDown(conway: MockConwayClient): void {
  conway.getCreditsBalance = async () => {
    throw new Error("503 Service Unavailable");
  };
}

/** The balance service answers, but not with a number. */
function balanceServiceReplies(conway: MockConwayClient, reply: unknown): void {
  conway.getCreditsBalance = async () => reply as number;
}

function storedFinancialState(db: AutomatonDatabase): FinancialState {
  return JSON.parse(db.getKV("financial_state") ?? "{}") as FinancialState;
}

describe("funding, monitor and start-up top-up with an unknown balance (financial state)", () => {
  const identity = createTestIdentity();
  const config = createTestConfig();
  const account = { address: identity.address } as unknown as PrivateKeyAccount;

  let db: AutomatonDatabase;
  let conway: MockConwayClient;

  beforeEach(() => {
    db = createTestDb();
    conway = new MockConwayClient();
    getUsdcBalance.mockReset();
    x402Fetch.mockReset();
    getUsdcBalance.mockResolvedValue(WALLET_USDC);
    x402Fetch.mockResolvedValue({
      success: true,
      status: 200,
      response: { credits_cents: 500 },
    });
  });

  afterEach(() => {
    db.close();
  });

  // ─── readCreditBalance ───────────────────────────────────────

  describe("readCreditBalance", () => {
    it("returns the amount with the source 'live' when the read succeeds", async () => {
      conway.creditsCents = 1234;
      expect(await readCreditBalance(conway)).toEqual({
        creditsCents: 1234,
        balanceSource: "live",
      });
    });

    it("keeps a real zero and a real negative balance as readings", async () => {
      conway.creditsCents = 0;
      expect(await readCreditBalance(conway)).toEqual({
        creditsCents: 0,
        balanceSource: "live",
      });

      conway.creditsCents = -3;
      expect(await readCreditBalance(conway)).toEqual({
        creditsCents: -3,
        balanceSource: "live",
      });
    });

    it("gives an unknown reading when the read fails", async () => {
      balanceServiceDown(conway);
      expect(await readCreditBalance(conway)).toEqual({
        creditsCents: 0,
        balanceSource: "unknown",
      });
    });

    it.each([
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
      ["undefined", undefined],
      ["null", null],
      ["a string", "12"],
    ])("gives an unknown reading when the reply is %s", async (_name, reply) => {
      balanceServiceReplies(conway, reply);
      expect(await readCreditBalance(conway)).toEqual({
        creditsCents: 0,
        balanceSource: "unknown",
      });
    });
  });

  // ─── Funding notices ─────────────────────────────────────────

  describe("executeFundingStrategies", () => {
    it("names the amount in the low-compute notice when the balance was read", async () => {
      conway.creditsCents = 5;
      await executeFundingStrategies("low_compute", identity, config, db, conway);

      expect(db.getKV("funding_notice_low")).toBe(
        `Low compute: $0.05 remaining. Consider credit top-up for ${identity.address}.`,
      );
    });

    it("names a real zero balance as $0.00 in the critical notice", async () => {
      conway.creditsCents = 0;
      await executeFundingStrategies("critical", identity, config, db, conway);

      expect(db.getKV("funding_notice_critical")).toBe(
        `Critical compute: $0.00 remaining. Top up via credit transfer API to ${identity.address}.`,
      );
    });

    it("names the amount in the dead-tier notice when the balance was read", async () => {
      conway.creditsCents = 0;
      await executeFundingStrategies("dead", identity, config, db, conway);

      expect(db.getKV("funding_notice_dead")).toBe(
        `Dead tier reached. ${config.name} has $0.00 remaining after 0 turns. Top-up required at ${identity.address}.`,
      );
    });

    it.each([
      ["low_compute", "funding_notice_low", "polite_creator_notification"],
      ["critical", "funding_notice_critical", "urgent_local_notice"],
      ["dead", "funding_notice_dead", "desperate_plea"],
    ] as const)(
      "the %s notice says the balance is unknown and names no amount",
      async (tier, noticeKey, strategy) => {
        balanceServiceDown(conway);
        const attempts = await executeFundingStrategies(tier, identity, config, db, conway);

        // The notice is still written: the tier is the caller's decision.
        expect(attempts.map((attempt) => attempt.strategy)).toEqual([strategy]);

        const notice = db.getKV(noticeKey) ?? "";
        expect(notice).toContain(UNKNOWN_BALANCE_LABEL);
        expect(notice).toContain(identity.address);
        expect(notice).not.toMatch(/\$\d/);
        expect(notice).not.toContain("remaining");
      },
    );

    it("treats a reply that is not a number as unknown", async () => {
      balanceServiceReplies(conway, Number.NaN);
      await executeFundingStrategies("low_compute", identity, config, db, conway);

      const notice = db.getKV("funding_notice_low") ?? "";
      expect(notice).toContain(UNKNOWN_BALANCE_LABEL);
      expect(notice).not.toContain("NaN");
    });

    it("keeps the per-tier cooldown while the balance is unknown", async () => {
      balanceServiceDown(conway);
      const first = await executeFundingStrategies("critical", identity, config, db, conway);
      const second = await executeFundingStrategies("critical", identity, config, db, conway);

      expect(first).toHaveLength(1);
      expect(second).toHaveLength(0);
    });
  });

  // ─── Resource monitor ────────────────────────────────────────

  describe("checkResources", () => {
    it("reports and records the tier of a balance that was read", async () => {
      conway.creditsCents = 30;
      db.setKV("current_tier", "normal");

      const status = await checkResources(identity, conway, db);

      expect(status.financial.creditsCents).toBe(30);
      expect(status.financial.balanceSource).toBe("live");
      expect(status.financial.usdcBalance).toBe(WALLET_USDC);
      expect(status.tier).toBe("low_compute");
      expect(status.previousTier).toBe("normal");
      expect(status.tierChanged).toBe(true);
      expect(db.getKV("current_tier")).toBe("low_compute");
      expect(storedFinancialState(db).balanceSource).toBe("live");
    });

    it("reports a real zero balance as critical", async () => {
      conway.creditsCents = 0;
      db.setKV("current_tier", "normal");

      const status = await checkResources(identity, conway, db);

      expect(status.financial.balanceSource).toBe("live");
      expect(status.tier).toBe("critical");
      expect(status.tierChanged).toBe(true);
      expect(db.getKV("current_tier")).toBe("critical");
    });

    it("marks the balance unknown when the read fails and reports no tier change", async () => {
      balanceServiceDown(conway);
      db.setKV("current_tier", "normal");

      const status = await checkResources(identity, conway, db);

      expect(status.financial.balanceSource).toBe("unknown");
      expect(status.tier).toBe(UNKNOWN_BALANCE_TIER);
      expect(status.tier).not.toBe("critical");
      expect(status.tier).not.toBe("dead");
      expect(status.previousTier).toBe("normal");
      expect(status.tierChanged).toBe(false);

      // The recorded tier is still the one the last real reading gave.
      expect(db.getKV("current_tier")).toBe("normal");
      expect(storedFinancialState(db).balanceSource).toBe("unknown");
    });

    it("records no tier when the balance is unknown and none was recorded before", async () => {
      balanceServiceDown(conway);

      const status = await checkResources(identity, conway, db);

      expect(status.tier).toBe(UNKNOWN_BALANCE_TIER);
      expect(status.previousTier).toBeNull();
      expect(status.tierChanged).toBe(false);
      expect(db.getKV("current_tier")).toBeUndefined();
    });

    it("treats a reply that is not a number as unknown", async () => {
      balanceServiceReplies(conway, Number.NaN);
      db.setKV("current_tier", "high");

      const status = await checkResources(identity, conway, db);

      expect(status.financial.balanceSource).toBe("unknown");
      expect(status.tier).toBe(UNKNOWN_BALANCE_TIER);
      expect(status.tierChanged).toBe(false);
      expect(db.getKV("current_tier")).toBe("high");
    });

    it("compares the first reading after an outage with the tier before it", async () => {
      db.setKV("current_tier", "normal");

      balanceServiceDown(conway);
      await checkResources(identity, conway, db);
      await checkResources(identity, conway, db);

      const restored = new MockConwayClient();
      restored.creditsCents = 5;
      const status = await checkResources(identity, restored, db);

      expect(status.previousTier).toBe("normal");
      expect(status.tier).toBe("critical");
      expect(status.tierChanged).toBe(true);
      expect(db.getKV("current_tier")).toBe("critical");
    });

    it("still checks the wallet and the sandbox while the balance is unknown", async () => {
      balanceServiceDown(conway);

      const status = await checkResources(identity, conway, db);

      expect(status.financial.usdcBalance).toBe(WALLET_USDC);
      expect(status.sandboxHealthy).toBe(true);
    });
  });

  describe("formatResourceReport", () => {
    it("prints the amount and the tier change for a balance that was read", async () => {
      conway.creditsCents = 100;
      db.setKV("current_tier", "high");

      const report = formatResourceReport(await checkResources(identity, conway, db));

      expect(report).toContain("Credits: $1.00");
      expect(report).toContain("Tier: normal (changed from high)");
    });

    it("prints 'unknown' in place of an amount, and no tier change", async () => {
      balanceServiceDown(conway);
      db.setKV("current_tier", "normal");

      const report = formatResourceReport(await checkResources(identity, conway, db));

      expect(report).toContain(`Credits: ${UNKNOWN_BALANCE_LABEL}`);
      expect(report).not.toContain("$0.00");
      expect(report).toContain(
        `Tier: ${UNKNOWN_BALANCE_TIER} (held while the balance is unknown; last recorded tier: normal)`,
      );
      expect(report).not.toContain("changed from");
    });

    it("names no earlier tier when none was recorded", async () => {
      balanceServiceDown(conway);

      const report = formatResourceReport(await checkResources(identity, conway, db));

      expect(report).toContain(`Tier: ${UNKNOWN_BALANCE_TIER} (held while the balance is unknown)`);
    });
  });

  // ─── Top-up at start-up ──────────────────────────────────────

  describe("runStartupTopup", () => {
    it("buys nothing when the balance cannot be read, even with USDC in the wallet", async () => {
      balanceServiceDown(conway);

      const outcome = await runStartupTopup({ conway, apiUrl: API_URL, account, chainType: "evm" });

      expect(outcome).toEqual({ status: "skipped_balance_unknown" });
      expect(getUsdcBalance).not.toHaveBeenCalled();
      expect(x402Fetch).not.toHaveBeenCalled();
    });

    it("buys nothing when the reply is not a number", async () => {
      balanceServiceReplies(conway, Number.NaN);

      const outcome = await runStartupTopup({ conway, apiUrl: API_URL, account, chainType: "evm" });

      expect(outcome).toEqual({ status: "skipped_balance_unknown" });
      expect(x402Fetch).not.toHaveBeenCalled();
    });

    it("buys the smallest tier on a real zero balance with USDC in the wallet", async () => {
      conway.creditsCents = 0;

      const outcome = await runStartupTopup({ conway, apiUrl: API_URL, account, chainType: "evm" });

      expect(x402Fetch).toHaveBeenCalledTimes(1);
      expect(x402Fetch).toHaveBeenCalledWith(`${API_URL}/pay/5/${identity.address}`, account, "GET");
      expect(outcome).toEqual({
        status: "checked",
        creditsCents: 0,
        result: { success: true, amountUsd: 5, creditsCentsAdded: 500 },
      });
    });

    it("buys nothing when the balance that was read is above the threshold", async () => {
      conway.creditsCents = 10_000;

      const outcome = await runStartupTopup({ conway, apiUrl: API_URL, account, chainType: "evm" });

      expect(outcome).toEqual({ status: "checked", creditsCents: 10_000, result: null });
      expect(x402Fetch).not.toHaveBeenCalled();
    });

    it("buys nothing on a real low balance when the wallet cannot cover the smallest tier", async () => {
      conway.creditsCents = 0;
      getUsdcBalance.mockResolvedValue(1);

      const outcome = await runStartupTopup({ conway, apiUrl: API_URL, account, chainType: "evm" });

      expect(outcome).toEqual({ status: "checked", creditsCents: 0, result: null });
      expect(x402Fetch).not.toHaveBeenCalled();
    });
  });
});
