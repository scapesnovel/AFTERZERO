/**
 * Purpose: the reviewer's second look for E4f.4: the model's view, with its two findings.
 * Introduced: HANDOFF.md, session 39 (30.12.2026). Below this comment the test is as the reviewer wrote it, with paths of this repository.
 * Run from the repository root:
 *   cp scripts/debug/e4f-repairs-review.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * Three of its four tests failed on the first form of the view, which was never pushed; all pass now. Pretend services and temporary folders only.
 */
/** Independent second-look controls. Pretend services, no product writes. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { PaymentNode } from "../economy/work/payment.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { hash } from "./work-delivery-server.js";
import { paymentNode, PAYER } from "./work-payment-node.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({
  measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }),
}));
vi.mock("node:timers/promises", async original => {
  const { clock } = await import("./work-clock.js");
  return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } };
});

let base: Awaited<ReturnType<typeof paymentNode>>;
let s: Awaited<ReturnType<typeof sendingWorld>> | undefined;
beforeEach(async () => { base = await paymentNode(); });
afterEach(async () => { await base.close(); await s?.close(); s = undefined; vi.restoreAllMocks(); });

const due = () => ({ payer: PAYER, cents: 1, afterMs: Date.now() - 60_000 });
const paidInFinalBlock = () => { const payment = base.pay(); base.node.final = base.node.head; return payment; };

it.each([
  ["eth_chainId", null, 1],
  ["eth_chainId", {}, 1],
  ["eth_chainId", "not-a-quantity", 1],
  ["eth_getBlockByNumber", null, 2],
  ["eth_getBlockByNumber", {}, 2],
  ["eth_getBlockByNumber", { number: "0x1", hash: "0xa" }, 2],
] as const)("closes initialization after malformed %s result %j, but a fresh round recovers", async (method, result, calls) => {
  const payment = paidInFinalBlock(), node = new PaymentNode(base.income(), () => true);
  base.instead = asked => asked.method === method ? { content: { result } } : null;
  expect(await node.unpaid(payment, due())).toBe("no_node");
  base.instead = () => null;
  expect(await node.unpaid(payment, due())).toBe("no_node");
  expect(base.node.asked).toHaveLength(calls);
  expect(await new PaymentNode(base.income(), () => true).unpaid(payment, due())).toBeNull();
});

it("retains wrong-chain failure only for its round", async () => {
  const payment = paidInFinalBlock(), node = new PaymentNode(base.income(), () => true);
  base.instead = asked => asked.method === "eth_chainId" ? { content: { result: "0x1" } } : null;
  expect(await node.unpaid(payment, due())).toBe("wrong_chain");
  base.instead = () => null;
  expect(await node.unpaid(payment, due())).toBe("wrong_chain");
  expect(base.node.asked).toHaveLength(1);
  expect(await new PaymentNode(base.income(), () => true).unpaid(payment, due())).toBeNull();
});

it("does not turn malformed transaction-local topics into a node-wide outage", async () => {
  const bad = paidInFinalBlock(), good = paidInFinalBlock();
  base.change = receipt => receipt.transactionHash === bad.split(":")[0]
    ? { ...receipt, logs: (receipt.logs as object[]).map(log => ({ ...log, topics: { length: 3 } })) }
    : receipt;
  const node = new PaymentNode(base.income(), () => true);
  expect(await node.unpaid(bad, due())).toBe("no_node");
  expect(await node.unpaid(good, due())).toBeNull();
  expect(base.methods().filter(method => method === "eth_chainId")).toHaveLength(1);
});

it.each([false, undefined])("accepts valid transfer with removed=%s", async removed => {
  const payment = paidInFinalBlock();
  base.change = receipt => ({ ...receipt, logs: (receipt.logs as object[]).map(log => ({ ...log, removed })) });
  expect(await new PaymentNode(base.income(), () => true).unpaid(payment, due())).toBeNull();
});

it.each([[0, 1, 2], [1, 0, 2], [51, 51, 7], [175, 125, 14]])(
  "rotates %i open and %i arrived records without omitting either class in %i reads",
  async (openCount, arrivedCount, rounds) => {
    s = await sendingWorld();
    const { w, service } = s, after = new FollowUp(base.income());
    async function next(...ads: object[]) {
      w.later(15); w.page.ads = ads;
      const box = new Outbox(w.registry, w.place, nothingSent(), undefined, after);
      await executeRound(() => w.state.raw, w.registry, undefined, undefined, nothingDelivered(), box);
      await box.payments();
    }
    await next(ad(1)); await next(ad(1));
    const [way] = w.registry.ways(), [arrived] = w.registry.arrived();
    expect(way).toBeDefined(); expect(arrived).toBeDefined();
    const open = Array.from({ length: openCount }, (_, i) => ({
      ...way, state: "sending" as const, execution: 1000 + i,
      recipient: `o0001:${hash(`open-${i}`)}`, at_ms: w.now.ms,
    }));
    const there = Array.from({ length: arrivedCount }, (_, i) => ({
      ...arrived, execution: 2000 + i, recipient: `o0001:${hash(`arrived-${i}`)}`,
      at_ms: w.now.ms,
    }));
    const foreign = { ...way, state: "sending" as const, execution: 9999, recipient: `o0002:${hash("foreign")}`, at_ms: w.now.ms };
    vi.spyOn(w.registry, "ways").mockReturnValue([...open, foreign]);
    vi.spyOn(w.registry, "arrived").mockReturnValue(there);
    after.asked.set(foreign.execution, 42);
    service.word = key => ({
      key, state: "received", answer: null, payment: null,
      receipt: { id: "foreign-receipt", request: "wrong-request", sha256: hash("not ours"), bytes: 1,
        at: new Date(w.now.ms).toISOString().slice(0, 16) + "Z", payer: null, cents: null },
    });
    service.asked.length = 0;
    for (let n = 0; n < rounds; n++) await next();
    const keys = [...open, ...there].map(each => w.registry.key(each.recipient));
    expect(new Set(service.asked.flat())).toEqual(new Set(keys));
    expect(service.asked.every(keys => keys.length <= 50)).toBe(true);
    expect(after.asked.get(foreign.execution)).toBe(42);
  },
);
