/** Runtime setting aliases. Never use a real chain endpoint or account. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helpText } from "../branding.js";
import { runtimeEnv } from "../runtime-env.js";
import { getUsdcBalanceDetailed } from "../conway/x402.js";
import { getTotalAgents } from "../registry/erc8004.js";

const transport = vi.hoisted(() => vi.fn());
vi.mock("viem", async (original) => ({
  ...await original<typeof import("viem")>(),
  http: transport,
  createPublicClient: () => ({ readContract: async () => 1n }),
}));

const settings = ["RPC_URL", "CREDITS_BALANCE", "INFERENCE_TASK_TYPE"] as const;

beforeEach(() => {
  transport.mockClear();
  for (const setting of settings) {
    vi.stubEnv(`AFTERZERO_${setting}`, undefined);
    vi.stubEnv(`AUTOMATON_${setting}`, undefined);
  }
});

afterEach(() => vi.unstubAllEnvs());

it("documents all three current names in the runtime help", () => {
  for (const key of settings) expect(helpText()).toContain(`AFTERZERO_${key}`);
});

it.each(settings)("reads %s at call time, without modifying either setting", (setting) => {
  const primary = `AFTERZERO_${setting}`;
  const fallback = `AUTOMATON_${setting}`;
  expect(runtimeEnv(setting)).toBeUndefined();
  vi.stubEnv(fallback, "old");
  expect(runtimeEnv(setting)).toBe("old");
  vi.stubEnv(primary, "0");
  expect(runtimeEnv(setting)).toBe("0");
  expect(process.env[fallback]).toBe("old");
  vi.stubEnv(primary, "");
  expect(runtimeEnv(setting)).toBe("old");
  vi.stubEnv(fallback, "");
  expect(runtimeEnv(setting)).toBeUndefined();
  expect(process.env[primary]).toBe("");
});

describe("RPC transport selection", () => {
  const old = "https://old.invalid";
  const current = "https://current.invalid";
  it.each([
    [undefined, undefined, undefined],
    [undefined, old, old],
    ["", old, old],
    [current, undefined, current],
    [current, old, current],
  ])("uses %s over %s for the EVM balance read and the registry", async (primary, legacy, expected) => {
    vi.stubEnv("AFTERZERO_RPC_URL", primary);
    vi.stubEnv("AUTOMATON_RPC_URL", legacy);
    const result = await getUsdcBalanceDetailed("0x0000000000000000000000000000000000000001");
    expect(result.ok).toBe(true);
    expect(transport).toHaveBeenCalledWith(expected, { timeout: 10_000 });
    expect(await getTotalAgents()).toBe(1);
    expect(transport).toHaveBeenLastCalledWith(expected);
  });

  it("keeps an explicit registry RPC argument ahead of both environment values", async () => {
    vi.stubEnv("AFTERZERO_RPC_URL", current);
    vi.stubEnv("AUTOMATON_RPC_URL", old);
    await getTotalAgents("testnet", "https://explicit.invalid");
    expect(transport).toHaveBeenCalledWith("https://explicit.invalid");
  });
});
