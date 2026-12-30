import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encodeAbiParameters, encodeEventTopics, erc20Abi, toHex } from "viem";
import { cleanShopOrders } from "../economy/shop-orders.js";
import { verifyCleanup } from "../economy/verify.js";
import { packageOf } from "../economy/work/delivery.js";
import { PaymentNode } from "../economy/work/payment.js";
import { sha256 } from "../economy/work/store.js";
import { expect as checkFile } from "../economy/work/form/check.js";
import { FormStore } from "../economy/work/form/store.js";
import { lookForPayments } from "../economy/work/form/till.js";
import { KEEP } from "../economy/work/form/text.js";
import { inputOf, pageOf, WALLET as PAYER } from "./form-fixture.js";
import { paymentNode, WALLET } from "./work-payment-node.js";

let root: string, folder: string, store: FormStore;
let node: Awaited<ReturnType<typeof paymentNode>>, clock: number;
const later = (ms: number) => { clock += ms; node.follow(); };
const look = () => lookForPayments(store, node.income());
async function ready(n: number) {
  const input = inputOf(n), candidate = JSON.parse(cleanShopOrders(input));
  const parcel = packageOf(JSON.stringify({
    source: input, candidate, evidence: verifyCleanup(input, candidate, sha256(["work-input-1", input])),
  }), "synthetic");
  expect(store.add({
    page: pageOf(n), input, payer: PAYER, cents: 450 + n, connection: "test",
  }, `f-${n}`, checkFile(input, () => {}))).toBeNull();
  expect(store.receive({
    key: n.toString(16).padStart(64, "0"), number: `f-${n}`, sha256: parcel.sha256, archive: parcel.archive,
  }).state).toBe("received");
}
beforeEach(async () => {
  clock = Math.floor(Date.now() / 60_000) * 60_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.mkdtempSync(path.join(os.tmpdir(), "o2-review-"));
  folder = path.join(root, "form"); store = FormStore.open(folder);
  node = await paymentNode(); store.payInto(WALLET);
});
afterEach(async () => {
  vi.restoreAllMocks(); store.close(); await node.close();
  fs.rmSync(root, { recursive: true, force: true });
});

// Two orders are ready and both customers paid exactly. The receipt of the first payment cannot be read.
for (const [name, result] of [["is too large", "0x" + "0".repeat(9_000_000)], ["makes no sense", { odd: true }]] as const)
it(`one payment whose receipt ${name} holds up no other customer's payment`, async () => {
  await ready(1); await ready(2); await look(); later(60_000);
  node.pay({ from: PAYER as `0x${string}`, units: 4_510_000n }); later(60_000);
  node.pay({ from: PAYER as `0x${string}`, units: 4_520_000n }); later(1_800_000);
  const odd = node.node.hash(0);
  node.instead = question => question.method === "eth_getTransactionReceipt" && question.params[0] === odd ? { content: { result } } as never : null;
  let paid = 0; for (let i = 0; i < 4; i++) { paid += await look(); later(60_000); }
  expect(paid).toBe(1); // order 2
  node.instead = () => null; expect(await look()).toBe(1); // order 1, as soon as its receipt can be read
}, 60_000);

it("remembers the odd payment over a new start, asks for it in turn, and forgets it when its order ends", async () => {
  await ready(1); await ready(2); await look(); later(60_000); const start = store.block()!;
  node.pay({ from: PAYER as `0x${string}`, units: 4_510_000n }); later(1_800_000);
  node.instead = question => question.method === "eth_getTransactionReceipt" ? { content: { result: { odd: true } } } as never : null;
  expect(await look()).toBe(0); const front = store.front()!; expect(front).toBeGreaterThan(start); expect(store.block()).toBe(start); expect(store.again()).toEqual([{ after: start, upTo: start + 2_000 }]);
  node.pay({ from: PAYER as `0x${string}`, units: 4_520_000n }); later(1_800_000); expect(await look()).toBe(0); expect(store.again()).toHaveLength(2);
  const [next] = store.again(); expect(next.after).toBeGreaterThan(start); store.turn(next.after); expect(store.again()[0].after).toBe(start); // Whose turn is over goes to the end.
  store.close(); store = FormStore.open(folder); store.payInto(WALLET); expect(store.again()).toHaveLength(2);
  later(KEEP.unpaid); store.tidy(); expect(store.due(PAYER, 451)).not.toBeNull(); // Something is open, so the files wait their one day more.
  later(KEEP.grace); store.tidy(); expect(store.due(PAYER, 451)).toBeNull();
  for (let i = 0; i < 20 && store.again().length; i++) await look(); expect(store.again()).toEqual([]); expect(store.block()).toBe(store.front());
}, 60_000);
it("opens a listed payment also when the node now answers smaller searches only", async () => {
  await ready(1); await look(); later(60_000); node.pay({ from: PAYER as `0x${string}`, units: 4_510_000n }); later(1_800_000); let most = Infinity;
  node.instead = question => {
    if (question.method === "eth_getTransactionReceipt" && most === Infinity) return { content: { result: { odd: true } } } as never;
    if (question.method !== "eth_getLogs") return null;
    const { fromBlock, toBlock } = question.params[0] as { fromBlock: string; toBlock: string };
    return Number(toBlock) - Number(fromBlock) + 1 > most ? { content: { error: { code: -32005, message: "too many" } } } as never : null;
  };
  expect(await look()).toBe(0); most = 300; let paid = 0; for (let i = 0; i < 12; i++) paid += await look();
  expect(paid).toBe(1); expect(store.again()).toEqual([]);
}, 60_000);
