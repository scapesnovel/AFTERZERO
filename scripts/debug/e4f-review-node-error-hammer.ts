/**
 * Purpose: finding 4 of the separate E4f review: a node that answers with an error is asked again for every payment.
 * Introduced: HANDOFF.md, note 38.23 (30.12.2026). Below this comment the test is as the reviewer wrote it.
 * Run from the repository root:
 *   cp scripts/debug/e4f-review-node-error-hammer.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * It fails on b4e996c and passes on 09312c0. Pretend services and temporary folders only; it prints no secrets.
 */
/**
 * Independent E4f review, pinned to b4e996c.
 * Run after copying this NEW file into src/__tests__/:
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/e4f-review-node-error-hammer.test.ts
 *
 * Finding 4 (broken/rate-limited node hammered on node-wide setup calls):
 * PaymentNode.#ask() only sets `#closed = "no_node"` when HTTP status !== 200
 * or transport fails. When a node returns HTTP 200 with a JSON-RPC error
 * (e.g. -32029 rate-limited, which src/own-wallet/node.ts explicitly handles)
 * or broken JSON on the node-wide `eth_chainId` / `eth_getBlockByNumber("finalized")`
 * calls, `#closed` stays null and PaymentNode repeats those setup calls for every
 * single named payment in the round instead of stopping after one failure.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PaymentNode } from "../economy/work/payment.js";
import { PAYER, paymentNode } from "./work-payment-node.js";

vi.mock("node:timers/promises", async original => {
  const { clock } = await import("./work-clock.js");
  return {
    ...await original<object>(),
    setTimeout: async (ms: number) => { clock.pass(ms); },
  };
});

let base: Awaited<ReturnType<typeof paymentNode>>;
beforeEach(async () => { base = await paymentNode(); });
afterEach(async () => { await base.close(); });

it("stops asking a node for the rest of the round when eth_chainId fails with a JSON-RPC error", async () => {
  const payments = Array.from({ length: 10 }, () => base.pay());
  base.instead = () => ({ status: 200, content: { error: { code: -32029, message: "rate limited" } } });

  const node = new PaymentNode(base.income(), () => true);
  const results: (string | null)[] = [];
  for (const payment of payments) {
    results.push(await node.unpaid(payment, { payer: PAYER, cents: 1, afterMs: Date.now() - 60_000 }));
  }

  expect(results).toEqual(Array(10).fill("no_node"));
  // b4e996c FAILS here: sends 10 eth_chainId RPC calls instead of stopping after 1.
  expect(base.node.asked).toHaveLength(1);
});
