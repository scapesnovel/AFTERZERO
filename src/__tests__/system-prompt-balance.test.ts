/**
 * System prompt and wake-up prompt: what the agent is told about its balance.
 *
 * K1 (HANDOFF.md section 7): an unknown balance is shown as unknown, never as
 * $0.00 and never as the "dead" tier. A known balance gets the tier name
 * that the agent loop routes with.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { buildSystemPrompt, buildWakeupPrompt } from "../agent/system-prompt.js";
import { getSurvivalTier } from "../conway/credits.js";
import { UNKNOWN_BALANCE_LABEL, unknownFinancialState } from "../survival/balance.js";
import type { AgentTurn, AutomatonDatabase, BalanceSource, FinancialState } from "../types.js";
import { createTestConfig, createTestDb, createTestIdentity } from "./mocks.js";

function known(
  creditsCents: number,
  usdcBalance = 0,
  balanceSource?: BalanceSource,
): FinancialState {
  return {
    creditsCents,
    usdcBalance,
    lastChecked: "2026-12-13T00:00:00.000Z",
    ...(balanceSource ? { balanceSource } : {}),
  };
}

function lineOf(text: string, label: string): string {
  const found = text.split("\n").find((l) => l.startsWith(label));
  if (found === undefined) {
    throw new Error(`no line starting with "${label}"`);
  }
  return found;
}

function makeTurn(): AgentTurn {
  return {
    id: "turn_balance_test",
    timestamp: "2026-12-13T00:00:00.000Z",
    state: "running",
    input: "test input",
    inputSource: "system",
    thinking: "test thinking",
    toolCalls: [],
    tokenUsage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    costCents: 1,
  };
}

describe("financial balance in the system prompt status block", () => {
  let db: AutomatonDatabase;

  beforeEach(() => {
    db = createTestDb();
  });

  function statusBlock(financial: FinancialState): string {
    const prompt = buildSystemPrompt({
      identity: createTestIdentity(),
      config: createTestConfig(),
      financial,
      state: "running",
      db,
      tools: [],
      isFirstRun: false,
    });
    const start = prompt.indexOf("--- CURRENT STATUS ---");
    const end = prompt.indexOf("--- END STATUS ---");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return prompt.slice(start, end);
  }

  it("says an unknown balance is unknown and names no amount", () => {
    const block = statusBlock(unknownFinancialState());
    expect(lineOf(block, "Credits:")).toBe(`Credits: ${UNKNOWN_BALANCE_LABEL}`);
    expect(block).not.toContain("$0.00");
  });

  it("puts an unknown balance in low_compute and says the tier is assumed", () => {
    const tierLine = lineOf(statusBlock(unknownFinancialState()), "Survival tier:");
    expect(tierLine).toBe("Survival tier: low_compute (assumed while the balance is unknown)");
    expect(tierLine).not.toContain("dead");
    expect(tierLine).not.toContain("critical");
  });

  it("treats an amount that is not a finite number as unknown", () => {
    const block = statusBlock(known(Number.NaN));
    expect(lineOf(block, "Credits:")).toBe(`Credits: ${UNKNOWN_BALANCE_LABEL}`);
    expect(lineOf(block, "Survival tier:")).toContain("low_compute");
    expect(block).not.toContain("NaN");
  });

  it("shows a known zero balance as $0.00 and critical, not dead", () => {
    const block = statusBlock(known(0));
    expect(lineOf(block, "Credits:")).toBe("Credits: $0.00");
    expect(lineOf(block, "Survival tier:")).toBe("Survival tier: critical");
  });

  it("shows a normal balance as its amount and tier", () => {
    const block = statusBlock(known(100));
    expect(lineOf(block, "Credits:")).toBe("Credits: $1.00");
    expect(lineOf(block, "Survival tier:")).toBe("Survival tier: normal");
  });

  it("names the same tier as getSurvivalTier on both sides of every threshold", () => {
    for (const cents of [-1, 0, 1, 10, 11, 50, 51, 500, 501]) {
      expect(lineOf(statusBlock(known(cents)), "Survival tier:")).toBe(
        `Survival tier: ${getSurvivalTier(cents)}`,
      );
    }
  });

  it("labels cached balances without changing the tier", () => {
    const block = statusBlock(known(5000, 10, "cached"));
    expect(lineOf(block, "Credits:")).toBe("Credits: $50.00 (cached)");
    expect(lineOf(block, "Survival tier:")).toBe("Survival tier: high");
  });
});

describe("financial balance in the wake-up prompt", () => {
  let db: AutomatonDatabase;

  beforeEach(() => {
    db = createTestDb();
  });

  function wakeup(financial: FinancialState): string {
    return buildWakeupPrompt({
      identity: createTestIdentity(),
      config: createTestConfig(),
      financial,
      db,
    });
  }

  it("labels cached readings on first and later wakes, including an unavailable wallet", () => {
    const financial = known(5000, 10, "cached");
    expect(wakeup(financial)).toContain("Cached balances: $50.00 in compute credits and 10.0000 USDC");
    db.insertTurn(makeTurn());
    expect(wakeup({ ...financial, usdcSource: "unknown" })).toContain("Cached balances: $50.00 | USDC: unknown");
  });

  it("first run: states the known balances", () => {
    expect(db.getTurnCount()).toBe(0);
    expect(wakeup(known(5000, 10))).toContain(
      "You have $50.00 in compute credits and 10.0000 USDC on Base.",
    );
  });

  it("first run: says the balances are unknown and names no amount", () => {
    const prompt = wakeup(unknownFinancialState());
    expect(prompt).toContain("Your compute credit and USDC balances are unknown");
    expect(prompt).toContain("Do not treat them as zero");
    expect(prompt).not.toContain("$0.00");
    expect(prompt).not.toContain("0.0000");
  });

  it("later wake-up: states the known balances", () => {
    db.insertTurn(makeTurn());
    expect(db.getTurnCount()).toBe(1);
    expect(wakeup(known(5000, 10))).toContain("Your credits: $50.00 | USDC: 10.0000");
  });

  it("later wake-up: says the balances are unknown and names no amount", () => {
    db.insertTurn(makeTurn());
    const prompt = wakeup(unknownFinancialState());
    expect(prompt).toContain("Your credits and USDC balance are unknown");
    expect(prompt).toContain("Do not treat them as zero");
    expect(prompt).not.toContain("$0.00");
    expect(prompt).not.toContain("0.0000");
  });

  it("a known zero balance is still stated as zero", () => {
    expect(wakeup(known(0, 0))).toContain(
      "You have $0.00 in compute credits and 0.0000 USDC on Base.",
    );
  });
});
