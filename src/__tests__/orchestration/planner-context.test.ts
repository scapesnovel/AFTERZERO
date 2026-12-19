/**
 * Planner context: the agent's own credit balance (K1, K5).
 *
 * The planner is told the balance from the first of these that exists: an
 * amount passed in by the caller, the cached balance, or nothing. With
 * nothing, the balance is unknown. It is never shown as "0 cents" and
 * "critical" unless zero is what was read.
 */

import type BetterSqlite3 from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPlannerContext } from "../../orchestration/planner-context.js";
import { buildPlannerPrompt, PLANNER_UNKNOWN_TIER } from "../../orchestration/planner.js";
import { createInMemoryDb } from "./test-db.js";

const ZERO_STATE_LINE = "Current financial state: 0 cents credits";
const CRITICAL_TIER_LINE = "Survival tier: critical";

/** Write the kv entry that the agent loop writes after a successful balance read. */
function setCachedBalance(db: BetterSqlite3.Database, value: unknown): void {
  db.prepare(
    "INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, datetime('now'))",
  ).run("last_known_balance", typeof value === "string" ? value : JSON.stringify(value));
}

describe("planner context with a known or unknown balance (financial state)", () => {
  let db: BetterSqlite3.Database;

  beforeEach(() => {
    db = createInMemoryDb();
  });

  afterEach(() => {
    db.close();
  });

  describe("buildPlannerContext", () => {
    it("uses an amount passed in by the caller", async () => {
      const context = await buildPlannerContext({ db, creditsCents: 2500 });

      expect(context.creditsCents).toBe(2500);
      expect(context.balanceSource).toBe("live");
      expect(context.survivalTier).toBe("stable");
    });

    it("prefers an amount passed in over the cached balance", async () => {
      setCachedBalance(db, { creditsCents: 10_000, usdcBalance: 0 });

      const context = await buildPlannerContext({ db, creditsCents: 50 });

      expect(context.creditsCents).toBe(50);
      expect(context.balanceSource).toBe("live");
      expect(context.survivalTier).toBe("low");
    });

    it("uses the cached balance when no amount is passed in", async () => {
      setCachedBalance(db, { creditsCents: 10_000, usdcBalance: 1.5, lastChecked: "2026-12-13T00:00:00Z" });

      const context = await buildPlannerContext({ db });

      expect(context.creditsCents).toBe(10_000);
      expect(context.balanceSource).toBe("cached");
      expect(context.survivalTier).toBe("comfortable");
      expect(context.usdcBalance).toBe(1.5);
    });

    it("reports the balance as unknown when nothing is passed in and nothing is cached", async () => {
      const context = await buildPlannerContext({ db });

      expect(context.balanceSource).toBe("unknown");
      expect(context.survivalTier).toBe(PLANNER_UNKNOWN_TIER);
      expect(context.survivalTier).not.toBe("critical");
    });

    it("keeps a zero that was passed in as a real zero", async () => {
      const context = await buildPlannerContext({ db, creditsCents: 0 });

      expect(context.creditsCents).toBe(0);
      expect(context.balanceSource).toBe("live");
      expect(context.survivalTier).toBe("critical");
    });

    it("keeps a cached zero as a real zero", async () => {
      setCachedBalance(db, { creditsCents: 0, usdcBalance: 0 });

      const context = await buildPlannerContext({ db });

      expect(context.creditsCents).toBe(0);
      expect(context.balanceSource).toBe("cached");
      expect(context.survivalTier).toBe("critical");
    });

    it("does not take an amount that is not a finite number as a reading", async () => {
      setCachedBalance(db, { creditsCents: 700, usdcBalance: 0 });

      for (const creditsCents of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const context = await buildPlannerContext({ db, creditsCents });

        expect(context.creditsCents).toBe(700);
        expect(context.balanceSource).toBe("cached");
      }
    });

    it("reports the balance as unknown when the cache entry has no finite amount", async () => {
      const entries: unknown[] = [
        { usdcBalance: 1.5 },
        { creditsCents: null, usdcBalance: 1.5 },
        { creditsCents: "10000", usdcBalance: 1.5 },
        "not json",
      ];

      for (const entry of entries) {
        setCachedBalance(db, entry);

        const context = await buildPlannerContext({ db });

        expect(context.balanceSource, JSON.stringify(entry)).toBe("unknown");
        expect(context.survivalTier, JSON.stringify(entry)).toBe(PLANNER_UNKNOWN_TIER);
      }
    });

    it("still reads the cached USDC amount when the credit amount is missing", async () => {
      setCachedBalance(db, { usdcBalance: 1.5 });

      const context = await buildPlannerContext({ db });

      expect(context.balanceSource).toBe("unknown");
      expect(context.usdcBalance).toBe(1.5);
    });
  });

  describe("planner prompt", () => {
    it("ignores expired entries for both amounts and keeps live precedence", async () => {
      setCachedBalance(db, { creditsCents: 9000, usdcBalance: 7 });
      db.exec("UPDATE kv SET updated_at = datetime('now', '-6 minutes') WHERE key = 'last_known_balance'");
      const context = await buildPlannerContext({ db });
      expect(context.balanceSource).toBe("unknown");
      expect(context.usdcBalance).toBe(0);
      expect(buildPlannerPrompt(context)).not.toContain("9000 cents");
      const live = await buildPlannerContext({ db, creditsCents: 0, usdcBalance: 1 });
      expect(live.balanceSource).toBe("live");
      expect(live.usdcBalance).toBe(1);
    });

    it("labels a cached wallet independently of supplied credits", async () => {
      setCachedBalance(db, { creditsCents: 800, usdcBalance: 7 });
      const prompt = buildPlannerPrompt(await buildPlannerContext({ db, creditsCents: 100 }));
      expect(prompt).toContain("100 cents credits, 7 USDC (cached USDC)");
      expect(prompt).not.toContain("(cached credits)");
    });

    it("labels a cached balance and keeps the tier", async () => {
      setCachedBalance(db, { creditsCents: 10_000, usdcBalance: 2 });

      const prompt = buildPlannerPrompt(await buildPlannerContext({ db }));

      expect(prompt).toContain("- Current financial state: 10000 cents credits, 2 USDC (cached credits) (cached USDC)");
      expect(prompt).toContain("- Survival tier: comfortable (critical/low/stable/comfortable)");
      expect(prompt).not.toContain("unknown");
    });

    it("shows a zero that was read as 0 cents and critical", async () => {
      const prompt = buildPlannerPrompt(await buildPlannerContext({ db, creditsCents: 0 }));

      expect(prompt).toContain("- Current financial state: 0 cents credits, 0 USDC");
      expect(prompt).toContain("- Survival tier: critical (critical/low/stable/comfortable)");
    });

    it("says that the balance and the tier are unknown, not 0 cents and critical", async () => {
      const prompt = buildPlannerPrompt(await buildPlannerContext({ db }));

      expect(prompt).toContain("- Current financial state: credit balance unknown");
      expect(prompt).toContain("do not treat it as zero");
      expect(prompt).toContain("- Survival tier: unknown");
      expect(prompt).toContain("do not assume critical");
      expect(prompt).not.toContain(ZERO_STATE_LINE);
      expect(prompt).not.toContain(CRITICAL_TIER_LINE);
    });

    it("still shows the USDC amount when the credit balance is unknown", async () => {
      const prompt = buildPlannerPrompt(await buildPlannerContext({ db, usdcBalance: 3 }));

      expect(prompt).toContain("- Current financial state: credit balance unknown");
      expect(prompt).toContain(", 3 USDC");
    });

    it("treats a context without a source as a known balance", () => {
      const prompt = buildPlannerPrompt({
        creditsCents: 300,
        usdcBalance: 0,
        survivalTier: "stable",
        availableRoles: ["generalist"],
        customRoles: [],
        activeGoals: [],
        recentOutcomes: [],
        marketIntel: "none",
        idleAgents: 0,
        busyAgents: 0,
        maxAgents: 1,
        workspaceFiles: [],
      });

      expect(prompt).toContain("- Current financial state: 300 cents credits, 0 USDC");
      expect(prompt).toContain("- Survival tier: stable (critical/low/stable/comfortable)");
    });
  });
});
