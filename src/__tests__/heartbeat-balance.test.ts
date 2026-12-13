/**
 * Heartbeat and an unknown balance (K1)
 *
 * When the credit balance cannot be read, the heartbeat must not decide
 * anything on it: no dead state, no distress record, no automatic top-up and
 * no balance metric. A balance that was read behaves as it did before. The
 * tests below pin both sides, so that "nothing happened" on an unknown
 * balance is always compared with "it does happen" on a known one.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { bootstrapTopup } = vi.hoisted(() => ({ bootstrapTopup: vi.fn() }));

vi.mock("../conway/topup.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../conway/topup.js")>()),
  bootstrapTopup,
}));

import { BUILTIN_TASKS } from "../heartbeat/tasks.js";
import { buildTickContext } from "../heartbeat/tick-context.js";
import { getMetrics } from "../observability/metrics.js";
import { UNKNOWN_BALANCE_TIER } from "../survival/balance.js";
import {
  MockConwayClient,
  createTestDb,
  createTestIdentity,
  createTestConfig,
} from "./mocks.js";
import type {
  AutomatonDatabase,
  HeartbeatConfig,
  HeartbeatLegacyContext,
  TickContext,
} from "../types.js";

const HB_CONFIG: HeartbeatConfig = {
  entries: [],
  defaultIntervalMs: 60_000,
  lowComputeMultiplier: 4,
};

const MINUTE_MS = 60_000;
const START = new Date("2026-12-13T12:00:00.000Z");

interface PingRecord {
  creditsCents: number | null;
  balanceSource: string;
  tier: string;
}

interface CreditCheckRecord {
  credits: number | null;
  balanceSource: string;
  tier: string;
}

interface UsdcCheckRecord {
  balance: number;
  credits: number | null;
  balanceSource: string;
}

function readRecord<T>(db: AutomatonDatabase, key: string): T {
  const raw = db.getKV(key);
  if (raw === undefined) {
    throw new Error(`KV entry ${key} was not written`);
  }
  return JSON.parse(raw) as T;
}

function tickContext(db: AutomatonDatabase, overrides: Partial<TickContext>): TickContext {
  return {
    tickId: "test-tick",
    startedAt: new Date(),
    creditBalance: 10_000,
    usdcBalance: 0,
    survivalTier: "normal",
    lowComputeMultiplier: 4,
    config: HB_CONFIG,
    db: db.raw,
    ...overrides,
  };
}

/** The tick that buildTickContext() produces when the balance fetch fails. */
function unknownTick(db: AutomatonDatabase, overrides: Partial<TickContext> = {}): TickContext {
  return tickContext(db, {
    creditBalance: 0,
    survivalTier: UNKNOWN_BALANCE_TIER,
    balanceSource: "unknown",
    ...overrides,
  });
}

/** A tick with a balance of zero that was really read. */
function knownZeroTick(db: AutomatonDatabase, overrides: Partial<TickContext> = {}): TickContext {
  return tickContext(db, {
    creditBalance: 0,
    survivalTier: "critical",
    balanceSource: "live",
    ...overrides,
  });
}

function failBalanceFetch(conway: MockConwayClient): void {
  conway.getCreditsBalance = async () => {
    throw new Error("balance service down");
  };
}

describe("heartbeat with an unknown balance (financial state)", () => {
  let db: AutomatonDatabase;
  let conway: MockConwayClient;
  let taskCtx: HeartbeatLegacyContext;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    bootstrapTopup.mockReset();
    bootstrapTopup.mockResolvedValue(null);
    getMetrics().reset();

    db = createTestDb();
    db.setAgentState("running");
    conway = new MockConwayClient();
    taskCtx = {
      identity: createTestIdentity(),
      config: createTestConfig(),
      db,
      conway,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    db.close();
  });

  function at(minutes: number): void {
    vi.setSystemTime(new Date(START.getTime() + minutes * MINUTE_MS));
  }

  describe("buildTickContext", () => {
    it("marks the balance unknown when the fetch fails, and does not report zero credits as read", async () => {
      failBalanceFetch(conway);

      const ctx = await buildTickContext(db.raw, conway, HB_CONFIG);

      expect(ctx.balanceSource).toBe("unknown");
      expect(ctx.survivalTier).toBe("low_compute");
      expect(ctx.creditBalance).toBe(0);
    });

    it("treats a reply that is not a number as unknown", async () => {
      conway.getCreditsBalance = async () => Number.NaN;

      const ctx = await buildTickContext(db.raw, conway, HB_CONFIG);

      expect(ctx.balanceSource).toBe("unknown");
      expect(ctx.survivalTier).toBe("low_compute");
      expect(ctx.creditBalance).toBe(0);
    });

    it("keeps a zero that was really read as a live reading in the critical tier", async () => {
      conway.creditsCents = 0;

      const ctx = await buildTickContext(db.raw, conway, HB_CONFIG);

      expect(ctx.balanceSource).toBe("live");
      expect(ctx.survivalTier).toBe("critical");
      expect(ctx.creditBalance).toBe(0);
    });

    it("marks a balance that was read as live", async () => {
      conway.creditsCents = 5_000;

      const ctx = await buildTickContext(db.raw, conway, HB_CONFIG);

      expect(ctx.balanceSource).toBe("live");
      expect(ctx.survivalTier).toBe("high");
      expect(ctx.creditBalance).toBe(5_000);
    });
  });

  describe("heartbeat_ping", () => {
    it("records the source and sends no distress on an unknown balance", async () => {
      const result = await BUILTIN_TASKS.heartbeat_ping(unknownTick(db), taskCtx);

      expect(result.shouldWake).toBe(false);
      expect(db.getKV("last_distress")).toBeUndefined();

      const ping = readRecord<PingRecord>(db, "last_heartbeat_ping");
      expect(ping.balanceSource).toBe("unknown");
      expect(ping.creditsCents).toBeNull();
      expect(ping.tier).toBe("low_compute");
    });

    it("sends no distress on an unknown balance even if the tick carries a critical tier", async () => {
      const result = await BUILTIN_TASKS.heartbeat_ping(
        unknownTick(db, { survivalTier: "critical" }),
        taskCtx,
      );

      expect(result.shouldWake).toBe(false);
      expect(db.getKV("last_distress")).toBeUndefined();
    });

    it("still sends distress on a zero balance that was read", async () => {
      const result = await BUILTIN_TASKS.heartbeat_ping(knownZeroTick(db), taskCtx);

      expect(result.shouldWake).toBe(true);
      expect(result.message).toContain("Distress");
      expect(db.getKV("last_distress")).toBeDefined();

      const ping = readRecord<PingRecord>(db, "last_heartbeat_ping");
      expect(ping.balanceSource).toBe("live");
      expect(ping.creditsCents).toBe(0);
    });
  });

  describe("check_credits", () => {
    it("never marks the agent dead while the balance is unknown, however long that lasts", async () => {
      for (const minutes of [0, 30, 61, 180]) {
        at(minutes);
        const result = await BUILTIN_TASKS.check_credits(unknownTick(db), taskCtx);
        expect(result.shouldWake).toBe(false);
        expect(db.getAgentState()).toBe("running");
      }

      expect(db.getKV("zero_credits_since")).toBeUndefined();
      expect(db.getKV("prev_credit_tier")).toBeUndefined();

      const check = readRecord<CreditCheckRecord>(db, "last_credit_check");
      expect(check.balanceSource).toBe("unknown");
      expect(check.credits).toBeNull();
    });

    it("still marks the agent dead after one hour at a zero balance that was read", async () => {
      const first = await BUILTIN_TASKS.check_credits(knownZeroTick(db), taskCtx);
      expect(first.shouldWake).toBe(false);
      expect(db.getKV("zero_credits_since")).toBe(START.toISOString());
      expect(db.getAgentState()).toBe("running");

      at(61);
      const second = await BUILTIN_TASKS.check_credits(knownZeroTick(db), taskCtx);

      expect(second.shouldWake).toBe(true);
      expect(second.message).toContain("Dead");
      expect(db.getAgentState()).toBe("dead");
    });

    it("leaves a running grace timer and the previous tier unchanged on an unknown tick", async () => {
      await BUILTIN_TASKS.check_credits(knownZeroTick(db), taskCtx);
      expect(db.getKV("zero_credits_since")).toBe(START.toISOString());
      expect(db.getKV("prev_credit_tier")).toBe("critical");

      at(30);
      const result = await BUILTIN_TASKS.check_credits(unknownTick(db), taskCtx);

      expect(result.shouldWake).toBe(false);
      expect(db.getKV("zero_credits_since")).toBe(START.toISOString());
      expect(db.getKV("prev_credit_tier")).toBe("critical");
      expect(db.getAgentState()).toBe("running");
    });

    it("does not take the dead decision on an unknown tick, and takes it on the next zero that is read", async () => {
      await BUILTIN_TASKS.check_credits(knownZeroTick(db), taskCtx);

      // The grace hour has passed, but this tick could not read the balance.
      at(120);
      const unknown = await BUILTIN_TASKS.check_credits(unknownTick(db), taskCtx);
      expect(unknown.shouldWake).toBe(false);
      expect(db.getAgentState()).toBe("running");
      expect(db.getKV("zero_credits_since")).toBe(START.toISOString());

      // The balance service is back and the balance is still zero.
      at(121);
      const known = await BUILTIN_TASKS.check_credits(knownZeroTick(db), taskCtx);
      expect(known.shouldWake).toBe(true);
      expect(db.getAgentState()).toBe("dead");
    });

    it("clears the grace timer when a balance above zero is read after an outage", async () => {
      await BUILTIN_TASKS.check_credits(knownZeroTick(db), taskCtx);

      at(120);
      await BUILTIN_TASKS.check_credits(unknownTick(db), taskCtx);

      at(121);
      const result = await BUILTIN_TASKS.check_credits(
        tickContext(db, { creditBalance: 5_000, survivalTier: "high", balanceSource: "live" }),
        taskCtx,
      );

      expect(result.shouldWake).toBe(false);
      expect(db.getKV("zero_credits_since")).toBeUndefined();
      expect(db.getAgentState()).toBe("running");
    });
  });

  describe("check_usdc_balance", () => {
    it("does not top up on an unknown balance", async () => {
      const result = await BUILTIN_TASKS.check_usdc_balance(
        unknownTick(db, { usdcBalance: 10 }),
        taskCtx,
      );

      expect(result.shouldWake).toBe(false);
      expect(bootstrapTopup).not.toHaveBeenCalled();
      expect(db.getKV("last_auto_topup_attempt")).toBeUndefined();

      const check = readRecord<UsdcCheckRecord>(db, "last_usdc_check");
      expect(check.balance).toBe(10);
      expect(check.balanceSource).toBe("unknown");
      expect(check.credits).toBeNull();
    });

    it("does not top up on an unknown balance even if the tick carries a critical tier", async () => {
      const result = await BUILTIN_TASKS.check_usdc_balance(
        unknownTick(db, { usdcBalance: 10, survivalTier: "critical" }),
        taskCtx,
      );

      expect(result.shouldWake).toBe(false);
      expect(bootstrapTopup).not.toHaveBeenCalled();
    });

    it("still tries a top-up on a zero balance that was read", async () => {
      const result = await BUILTIN_TASKS.check_usdc_balance(
        knownZeroTick(db, { usdcBalance: 10 }),
        taskCtx,
      );

      expect(bootstrapTopup).toHaveBeenCalledTimes(1);
      expect(bootstrapTopup).toHaveBeenCalledWith(expect.objectContaining({ creditsCents: 0 }));
      expect(db.getKV("last_auto_topup_attempt")).toBeDefined();
      expect(result.shouldWake).toBe(true);
    });
  });

  describe("report_metrics", () => {
    it("records no balance and fires no balance alert on an unknown balance", async () => {
      const result = await BUILTIN_TASKS.report_metrics(unknownTick(db), taskCtx);

      const gauges = getMetrics().getSnapshot().gauges;
      expect(gauges.has("balance_cents")).toBe(false);
      expect(gauges.get("survival_tier")).toBe(2);
      expect(result.shouldWake).toBe(false);
    });

    it("keeps the last balance that was read when a later tick is unknown", async () => {
      await BUILTIN_TASKS.report_metrics(
        tickContext(db, { creditBalance: 5_000, survivalTier: "high", balanceSource: "live" }),
        taskCtx,
      );
      expect(getMetrics().getSnapshot().gauges.get("balance_cents")).toBe(5_000);

      const result = await BUILTIN_TASKS.report_metrics(unknownTick(db), taskCtx);

      expect(getMetrics().getSnapshot().gauges.get("balance_cents")).toBe(5_000);
      expect(result.shouldWake).toBe(false);
    });

    // Keep this test last in the block: the alert it fires starts a cooldown
    // in the alert engine that tasks.ts keeps for the life of the module.
    it("still records a zero balance that was read and fires the reserve alert", async () => {
      const result = await BUILTIN_TASKS.report_metrics(knownZeroTick(db), taskCtx);

      expect(getMetrics().getSnapshot().gauges.get("balance_cents")).toBe(0);
      expect(result.shouldWake).toBe(true);
    });
  });

  describe("a balance service that is down for three hours", () => {
    it("does not kill, alarm or spend for an agent with 25 USDC in its wallet", async () => {
      failBalanceFetch(conway);

      for (let minutes = 0; minutes <= 180; minutes += 20) {
        at(minutes);
        const built = await buildTickContext(db.raw, conway, HB_CONFIG);
        const ctx: TickContext = { ...built, usdcBalance: 25 };

        for (const task of ["heartbeat_ping", "check_credits", "check_usdc_balance", "report_metrics"]) {
          const result = await BUILTIN_TASKS[task](ctx, taskCtx);
          expect(result.shouldWake, `${task} at minute ${minutes}`).toBe(false);
        }
        expect(db.getAgentState(), `state at minute ${minutes}`).toBe("running");
      }

      expect(db.getKV("last_distress")).toBeUndefined();
      expect(db.getKV("zero_credits_since")).toBeUndefined();
      expect(db.getKV("last_auto_topup_attempt")).toBeUndefined();
      expect(bootstrapTopup).not.toHaveBeenCalled();
      expect(getMetrics().getSnapshot().gauges.has("balance_cents")).toBe(false);
    });
  });
});
