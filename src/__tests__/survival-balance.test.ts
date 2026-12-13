/**
 * Balance State Tests (K1)
 *
 * An unknown balance is a state of its own: it never becomes a number that
 * other code can mistake for zero or for debt, and it never resolves to the
 * "dead" tier.
 */

import { describe, it, expect } from "vitest";
import {
  UNKNOWN_BALANCE_LABEL,
  UNKNOWN_BALANCE_TIER,
  describeCredits,
  hasBalanceReading,
  isBalanceUnknown,
  resolveSurvivalTier,
  unknownFinancialState,
} from "../survival/balance.js";
import { getSurvivalTier } from "../conway/credits.js";
import { DEFAULT_ROUTING_MATRIX } from "../inference/types.js";
import type { BalanceSource, FinancialState, SurvivalTier } from "../types.js";

// Both sides of every threshold in SURVIVAL_THRESHOLDS, and a debt.
const AMOUNTS = [-500, -1, 0, 1, 10, 11, 50, 51, 500, 501, 1_000_000];

describe("financial balance state", () => {
  describe("resolveSurvivalTier with a known balance", () => {
    const knownSources: (BalanceSource | undefined)[] = [undefined, "live", "cached"];

    for (const balanceSource of knownSources) {
      it(`matches getSurvivalTier at every threshold (source: ${balanceSource ?? "missing"})`, () => {
        for (const creditsCents of AMOUNTS) {
          expect(resolveSurvivalTier({ creditsCents, balanceSource })).toBe(
            getSurvivalTier(creditsCents),
          );
        }
      });
    }

    it("keeps the upstream tiers: zero is critical and a known debt is dead", () => {
      expect(resolveSurvivalTier({ creditsCents: 0, balanceSource: "live" })).toBe("critical");
      expect(resolveSurvivalTier({ creditsCents: -1, balanceSource: "live" })).toBe("dead");
      expect(resolveSurvivalTier({ creditsCents: 501 })).toBe("high");
    });
  });

  describe("resolveSurvivalTier with an unknown balance", () => {
    it("returns the unknown-balance tier whatever the amounts say", () => {
      for (const creditsCents of AMOUNTS) {
        expect(resolveSurvivalTier({ creditsCents, balanceSource: "unknown" })).toBe(
          UNKNOWN_BALANCE_TIER,
        );
      }
    });

    it("never returns dead", () => {
      for (const creditsCents of [...AMOUNTS, Number.NaN, Number.NEGATIVE_INFINITY]) {
        expect(resolveSurvivalTier({ creditsCents, balanceSource: "unknown" })).not.toBe("dead");
      }
    });

    it("treats an amount that is not a finite number as unknown, not as debt", () => {
      for (const creditsCents of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(resolveSurvivalTier({ creditsCents, balanceSource: "live" })).toBe(
          UNKNOWN_BALANCE_TIER,
        );
        expect(resolveSurvivalTier({ creditsCents })).toBe(UNKNOWN_BALANCE_TIER);
      }
      // The function it replaces would have answered "dead" here.
      expect(getSurvivalTier(Number.NaN)).toBe("dead");
    });

    it("resolves the state built by unknownFinancialState", () => {
      expect(resolveSurvivalTier(unknownFinancialState())).toBe(UNKNOWN_BALANCE_TIER);
    });
  });

  describe("UNKNOWN_BALANCE_TIER", () => {
    it("is low_compute", () => {
      expect(UNKNOWN_BALANCE_TIER).toBe("low_compute");
    });

    it("is not dead and not critical", () => {
      const mustNotBe: SurvivalTier[] = ["dead", "critical"];
      expect(mustNotBe).not.toContain(UNKNOWN_BALANCE_TIER);
    });

    it("has a model in the routing matrix for every task type, so the agent can think", () => {
      const row = DEFAULT_ROUTING_MATRIX[UNKNOWN_BALANCE_TIER];
      const taskTypes = Object.keys(row) as (keyof typeof row)[];
      expect(taskTypes.length).toBeGreaterThan(0);
      for (const taskType of taskTypes) {
        expect(row[taskType].candidates.length, `no model for ${taskType}`).toBeGreaterThan(0);
        expect(row[taskType].maxTokens, `no tokens for ${taskType}`).toBeGreaterThan(0);
      }
    });
  });

  describe("isBalanceUnknown", () => {
    it("is true only for the unknown source", () => {
      expect(isBalanceUnknown({ balanceSource: "unknown" })).toBe(true);
      expect(isBalanceUnknown({ balanceSource: "live" })).toBe(false);
      expect(isBalanceUnknown({ balanceSource: "cached" })).toBe(false);
    });

    it("counts a missing source as live", () => {
      expect(isBalanceUnknown({})).toBe(false);
      // A state written before the field existed.
      const older: FinancialState = {
        creditsCents: 0,
        usdcBalance: 0,
        lastChecked: "2026-01-01T00:00:00.000Z",
      };
      expect(isBalanceUnknown(older)).toBe(false);
    });
  });

  describe("hasBalanceReading", () => {
    it("is true for a finite amount that was read live, from the cache or before the field existed", () => {
      expect(hasBalanceReading({ creditsCents: 0 })).toBe(true);
      expect(hasBalanceReading({ creditsCents: -1, balanceSource: "live" })).toBe(true);
      expect(hasBalanceReading({ creditsCents: 5000, balanceSource: "cached" })).toBe(true);
    });

    it("is false for the unknown source and for an amount that is not a finite number", () => {
      expect(hasBalanceReading(unknownFinancialState())).toBe(false);
      expect(hasBalanceReading({ creditsCents: 5000, balanceSource: "unknown" })).toBe(false);
      expect(hasBalanceReading({ creditsCents: Number.NaN })).toBe(false);
      expect(hasBalanceReading({ creditsCents: Number.POSITIVE_INFINITY, balanceSource: "live" })).toBe(false);
    });

    it("agrees with resolveSurvivalTier and describeCredits about what is unknown", () => {
      for (const state of [
        { creditsCents: 0 },
        { creditsCents: 5000, balanceSource: "cached" as const },
        { creditsCents: 5000, balanceSource: "unknown" as const },
        { creditsCents: Number.NaN },
      ]) {
        const known = hasBalanceReading(state);
        expect(describeCredits(state) === UNKNOWN_BALANCE_LABEL).toBe(!known);
        if (!known) expect(resolveSurvivalTier(state)).toBe(UNKNOWN_BALANCE_TIER);
      }
    });
  });

  describe("unknownFinancialState", () => {
    it("carries the unknown source and no sentinel amounts", () => {
      const at = new Date("2026-12-13T14:00:00.000Z");
      const state = unknownFinancialState(at);

      expect(state).toEqual({
        creditsCents: 0,
        usdcBalance: 0,
        lastChecked: "2026-12-13T14:00:00.000Z",
        balanceSource: "unknown",
      });
      expect(isBalanceUnknown(state)).toBe(true);
    });

    it("uses the current time by default", () => {
      const before = Date.now();
      const checked = new Date(unknownFinancialState().lastChecked).getTime();
      expect(checked).toBeGreaterThanOrEqual(before);
      expect(checked).toBeLessThanOrEqual(Date.now());
    });
  });

  describe("describeCredits", () => {
    it("prints a known amount in dollars", () => {
      expect(describeCredits({ creditsCents: 1234 })).toBe("$12.34");
      expect(describeCredits({ creditsCents: 0, balanceSource: "live" })).toBe("$0.00");
      expect(describeCredits({ creditsCents: 5000, balanceSource: "cached" })).toBe("$50.00");
    });

    it("prints no amount for an unknown balance", () => {
      const text = describeCredits(unknownFinancialState());
      expect(text).toBe(UNKNOWN_BALANCE_LABEL);
      expect(text).toContain("unknown");
      expect(text).not.toContain("$");
      expect(describeCredits({ creditsCents: Number.NaN })).toBe(UNKNOWN_BALANCE_LABEL);
    });
  });
});
