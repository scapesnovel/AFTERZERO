import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runAgentLoop } from "../agent/loop.js";
import { InferenceRouter } from "../inference/router.js";
import { bootstrapTopup } from "../conway/topup.js";
import { getUsdcBalanceDetailed } from "../conway/x402.js";
import {
  createTestConfig, createTestDb, createTestIdentity,
  MockConwayClient, MockInferenceClient, noToolResponse,
} from "./mocks.js";

vi.mock("../conway/topup.js", () => ({ bootstrapTopup: vi.fn(async () => null) }));
vi.mock("../conway/x402.js", async (original) => ({
  ...await original<typeof import("../conway/x402.js")>(),
  getUsdcBalanceDetailed: vi.fn(),
}));

const wallet = vi.mocked(getUsdcBalanceDetailed);
const funded = { balance: 9, network: "eip155:8453", ok: true };
let db: ReturnType<typeof createTestDb>;
let conway: MockConwayClient;

beforeEach(() => {
  db = createTestDb();
  conway = new MockConwayClient();
  wallet.mockReset().mockResolvedValue(funded);
  vi.mocked(bootstrapTopup).mockClear();
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

async function run() {
  const route = vi.spyOn(InferenceRouter.prototype, "route");
  const inference = new MockInferenceClient([noToolResponse("Done.")]);
  await runAgentLoop({ db, conway, config: createTestConfig(), identity: createTestIdentity(), inference });
  expect(route).toHaveBeenCalledTimes(1);
  return route.mock.calls[0][0].tier;
}

it.each([
  [0, 1, "critical"],
  [20, 1, "low_compute"],
  [-1, 1, "low_compute"],
  [5000, 6, "low_compute"],
  [5000, 1, "high"],
] as const)("routes %i cached cents at age %i minutes without buying or renewing", async (creditsCents, age, tier) => {
  db.setKV("last_known_balance", JSON.stringify({ creditsCents, usdcBalance: 9 }));
  db.raw.prepare("UPDATE kv SET updated_at = datetime('now', ?) WHERE key = 'last_known_balance'").run(`-${age} minutes`);
  const row = db.raw.prepare("SELECT * FROM kv WHERE key = 'last_known_balance'");
  const before = row.get();
  conway.getCreditsBalance = async () => { throw new Error("offline"); };
  expect(await run()).toBe(tier);
  expect(row.get()).toEqual(before);
  expect(wallet).not.toHaveBeenCalled();
  expect(bootstrapTopup).not.toHaveBeenCalled();
  expect(db.getKV("last_inline_topup_attempt")).toBeUndefined();
});

it("does not write or buy on a non-finite credit response", async () => {
  conway.getCreditsBalance = async () => Number.NaN;
  expect(await run()).toBe("low_compute");
  expect(db.getKV("last_known_balance")).toBeUndefined();
  expect(bootstrapTopup).not.toHaveBeenCalled();
});

it.each(["throw", "failed", "infinite"])("drops the wake wallet on turn error: %s", async (kind) => {
  conway.creditsCents = 20;
  wallet.mockResolvedValueOnce(funded);
  if (kind === "throw") wallet.mockRejectedValue(new Error("offline"));
  else wallet.mockResolvedValue({ ...funded, ok: kind !== "failed", balance: kind === "failed" ? 9 : Infinity });
  expect(await run()).toBe("low_compute");
  expect(wallet).toHaveBeenCalledTimes(2);
  expect(JSON.parse(db.getKV("last_known_balance")!)).toEqual({ creditsCents: 20 });
  expect(bootstrapTopup).not.toHaveBeenCalled();
});

it("keeps the existing live threshold and cooldown with a stubbed purchase", async () => {
  conway.creditsCents = 20;
  wallet.mockResolvedValue({ ...funded, balance: 5 });
  await run();
  expect(bootstrapTopup).toHaveBeenCalledTimes(1);
  expect(db.getKV("last_inline_topup_attempt")).toBeDefined();
});
