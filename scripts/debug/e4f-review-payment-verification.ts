/**
 * Purpose: finding 3 of the separate E4f review: four gaps in the look at a payment.
 * Introduced: HANDOFF.md, note 38.23 (30.12.2026). Below this comment the test is as the reviewer wrote it.
 * Run from the repository root:
 *   cp scripts/debug/e4f-review-payment-verification.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * It fails on b4e996c and passes on 09312c0. Pretend services and temporary folders only; it prints no secrets.
 */
/**
 * Independent E4f review, pinned to b4e996c.
 * Run after copying this NEW file into src/__tests__/:
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/e4f-review-payment-verification.test.ts
 *
 * Finding 3 (false-positive `paid` in payment.ts):
 *   3a. Unchecked `block.number`: PaymentNode.#block(number) parses block.number
 *       and never checks `block.number === number` (removed in HANDOFF 38.17 under
 *       the mistaken claim that comparing block.hash catches it). When a receipt
 *       claims a finalized blockNumber (<= #final) paired with an unfinalized
 *       block's hash, and eth_getBlockByNumber returns that unfinalized block
 *       (with block.number > #final and != requested height), PaymentNode counts
 *       the unfinalized transfer as `paid`.
 *   3b. Unchecked `log.removed`: a log marked `removed: true` (reorged out) is
 *       accepted as `paid`.
 *   3c. Unchecked `Array.isArray(log.topics)`: a non-array JSON object with
 *       `{ length: 3, "0": ..., "1": ..., "2": ... }` is accepted as `paid`
 *       (also removed in HANDOFF 38.17).
 *   3d. `incomeOf` accepts the zero address `0x000...000` (NOBODY) as `wallet`,
 *       allowing a USDC burn transfer to 0x0 to count as `paid`.
 */
import { keccak256, toHex } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { incomeOf, PaymentNode } from "../economy/work/payment.js";
import { PAYER, paymentNode, WALLET } from "./work-payment-node.js";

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

/** Pay in a block that is already finalized and newer than afterMs. */
function finalPayment() {
  const afterMs = Date.now() - 60_000;
  const payment = base.pay();
  base.node.final = base.node.head;
  return { payment, afterMs };
}

it("3a: refuses a payment when eth_getBlockByNumber returns a different (unfinalized) block.number", async () => {
  const afterMs = Date.now() - 60_000;
  const payment = base.pay();
  // Make the transfer's real block unfinalized (head > final).
  base.node.final = base.node.head - 10;
  const unfinalizedHeight = base.node.head;
  const unfinalizedHash = keccak256(toHex(unfinalizedHeight));
  const finalizedHeight = base.node.final - 1;

  // Receipt lies about blockNumber (claims finalizedHeight <= final) while carrying unfinalizedHash,
  // and eth_getBlockByNumber(finalizedHeight) returns the unfinalized block object (whose own `number` is unfinalizedHeight!).
  base.change = receipt => ({ ...receipt, blockNumber: toHex(finalizedHeight), blockHash: unfinalizedHash });
  base.instead = q => {
    if (q.method === "eth_getBlockByNumber" && q.params[0] === toHex(finalizedHeight)) {
      return {
        content: {
          result: {
            number: toHex(unfinalizedHeight),
            hash: unfinalizedHash,
            timestamp: toHex(Math.floor(Date.now() / 1_000)),
          },
        },
      };
    }
    return null;
  };

  const node = new PaymentNode(base.income(), () => true);
  const code = await node.unpaid(payment, { payer: PAYER, cents: 1, afterMs });
  // b4e996c FAILS here: returns null (counts as paid!) despite block.number !== requested height and > finalized.
  expect(code).not.toBeNull();
});

it("3b: refuses a payment whose Transfer log has removed: true", async () => {
  const { payment, afterMs } = finalPayment();
  // Control check: an unmodified finalized payment counts as paid.
  expect(await new PaymentNode(base.income(), () => true).unpaid(payment, { payer: PAYER, cents: 1, afterMs })).toBeNull();

  base.change = receipt => {
    const [first] = receipt.logs as Record<string, unknown>[];
    return { ...receipt, logs: [{ ...first, removed: true }] };
  };

  const node = new PaymentNode(base.income(), () => true);
  const code = await node.unpaid(payment, { payer: PAYER, cents: 1, afterMs });
  // b4e996c FAILS here: returns null (counts as paid!) for a removed/reorged log.
  expect(code).not.toBeNull();
});

it("3c: refuses a payment when log.topics is a non-array JSON object", async () => {
  const { payment, afterMs } = finalPayment();
  expect(await new PaymentNode(base.income(), () => true).unpaid(payment, { payer: PAYER, cents: 1, afterMs })).toBeNull();

  base.change = receipt => {
    const [first] = receipt.logs as { topics: string[] }[];
    const fakeTopics = { length: 3, 0: first.topics[0], 1: first.topics[1], 2: first.topics[2] };
    return { ...receipt, logs: [{ ...first, topics: fakeTopics }] };
  };

  const node = new PaymentNode(base.income(), () => true);
  const code = await node.unpaid(payment, { payer: PAYER, cents: 1, afterMs });
  // b4e996c FAILS here: returns null (counts as paid!) for a non-array topics object.
  expect(code).not.toBeNull();
});

it("3d: refuses the zero address as the owner's income wallet", () => {
  const zero = `0x${"0".repeat(40)}`;
  // b4e996c FAILS here: accepts 0x000...000 as a valid wallet address.
  expect(incomeOf({ wallet: zero, node: base.income().node })).toBeNull();
  expect(incomeOf({ wallet: WALLET, node: base.income().node })).not.toBeNull();
});
