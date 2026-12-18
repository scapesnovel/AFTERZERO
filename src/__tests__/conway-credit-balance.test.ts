import { afterEach, describe, expect, it, vi } from "vitest";
import { createConwayClient } from "../conway/client.js";
import { bootstrapTopup } from "../conway/topup.js";
import { BUILTIN_TASKS } from "../heartbeat/tasks.js";
import { buildTickContext } from "../heartbeat/tick-context.js";
import { createDatabase } from "../state/database.js";
import { runStartupTopup } from "../survival/startup-topup.js";
import { createTestConfig, createTestIdentity } from "./mocks.js";

// Exercise the real HTTP decoder. No wallet, payment or live service is needed.
vi.mock("../conway/topup.js", () => ({ bootstrapTopup: vi.fn(async () => null) }));

const apiUrl = "https://balance.example.test";
const heartbeat = { entries: [], defaultIntervalMs: 60_000, lowComputeMultiplier: 4 };

function clientReturning(body: string) {
  vi.stubGlobal("fetch", async () => new Response(body, {
    headers: { "Content-Type": "application/json" },
  }));
  return createConwayClient({ apiUrl, apiKey: "", sandboxId: "" });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Conway credit balance (financial state)", () => {
  it.each([
    { body: '{"balance_cents":500}', expected: 500 },
    { body: '{"balance_cents":-1}', expected: -1 },
    { body: '{"balance_cents":0,"credits_cents":500}', expected: 0 },
    { body: '{"credits_cents":0}', expected: 0 },
    { body: '{"balance_cents":null,"credits_cents":25}', expected: 25 },
  ])("keeps the reported amount and field precedence for $body", async ({ body, expected }) => {
    await expect(clientReturning(body).getCreditsBalance()).resolves.toBe(expected);
  });

  it.each([
    "{}",
    "null",
    '{"balance_cents":null}',
    '{"credits_cents":null}',
    '{"balance_cents":"0","credits_cents":500}',
    '{"credits_cents":false}',
    '{"balance_cents":1e400}', // Valid JSON, but not a finite JavaScript number.
  ])("rejects an unusable amount in %s", async (body) => {
    await expect(clientReturning(body).getCreditsBalance()).rejects.toThrow(
      "Missing or invalid Conway credit balance",
    );
  });

  it("skips startup top-up on an empty response but checks an explicit zero", async () => {
    const options = { apiUrl, account: createTestIdentity().account };
    const missing = await runStartupTopup({ ...options, conway: clientReturning("{}") });
    expect(missing.status).toBe("skipped_balance_unknown");
    expect(bootstrapTopup).not.toHaveBeenCalled();

    const zero = await runStartupTopup({ ...options, conway: clientReturning('{"balance_cents":0}') });
    expect(zero.status).toBe("checked");
    expect(bootstrapTopup).toHaveBeenCalledWith(expect.objectContaining({ creditsCents: 0 }));
  });

  it("does not start or expire the zero timer, raise distress or buy on missing amounts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const db = createDatabase(":memory:");
    const conway = clientReturning("{}");
    const ctx = { db, conway, config: createTestConfig(), identity: createTestIdentity() };
    try {
      db.setAgentState("running");
      for (const minutes of [0, 61]) {
        vi.setSystemTime(start + minutes * 60_000);
        const tick = await buildTickContext(db.raw, conway, heartbeat);
        await BUILTIN_TASKS.check_credits(tick, ctx);
        await BUILTIN_TASKS.heartbeat_ping(tick, ctx);
        await BUILTIN_TASKS.check_usdc_balance({ ...tick, usdcBalance: 25 }, ctx);
      }
      expect(db.getAgentState()).toBe("running");
      expect(db.getKV("zero_credits_since")).toBeUndefined();
      expect(db.getKV("last_distress")).toBeUndefined();
      expect(bootstrapTopup).not.toHaveBeenCalled();

      // A prior, genuine zero must survive the outage without triggering death.
      const since = new Date(start).toISOString();
      db.setKV("zero_credits_since", since);
      const next = await buildTickContext(db.raw, conway, heartbeat);
      expect(next).toMatchObject({ balanceSource: "unknown", survivalTier: "low_compute" });
      await BUILTIN_TASKS.check_credits(next, ctx);
      expect(db.getKV("zero_credits_since")).toBe(since);
      expect(db.getAgentState()).toBe("running");
    } finally {
      db.close();
    }
  });
});
