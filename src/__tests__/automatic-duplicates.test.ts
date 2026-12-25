/** AP1d.2: never the same bill twice, by hand and automatically, in either order. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Hex, PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { postEntry, recordHold, releaseHold } from "../ledger/ledger.js";
import { connectNode } from "../own-wallet/node.js";
import { proposePayment, readPayment } from "../own-wallet/payments.js";
import { readOwnWallet, recordOwnWallet } from "../own-wallet/record.js";
import { authorizePayment, FEE_LIMIT_WEI, sendPayment } from "../own-wallet/send.js";
import { syncWallet } from "../own-wallet/sync.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { say } from "./base-node.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

let root: string, state: AutomatonDatabase, store: AutomaticStore, releaser: AutomaticReleaser;
let node: PaymentNode, account: PrivateKeyAccount, protectedRoot: string;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const DAY = 86_400_000;
const bill = (id: string, amountCents: number): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount: number) => store.register(bill(id, amount));
const held = () => store.bills().filter(each => each.hold).map(each => [each.id, each.hold]);
const client = () => connectNode(new URL(node.url));
function restart(): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, client());
}
async function settle(): Promise<void> {
  node.head += 5; await node.mine(node.head, true); node.final = node.head; await releaser.sync();
}
async function drain(): Promise<number> {
  let sent = 0;
  for (let i = 0; i < 10; i++) { const done = await releaser.runOnce(); if (!done.length) break; sent += done.length; await settle(); }
  return sent;
}
/** The owner's manual W1 pay, exactly as the operator command runs it. */
async function payByHand(amountCents: number, broadcast = true): Promise<number> {
  await syncWallet(state.raw, readOwnWallet(state.raw)!, client());
  const { id } = proposePayment(state.raw, { to: payee, amountCents, category: "infrastructure", reason: "Paid by hand" });
  if (!broadcast) node.fault = (q, reply) => q.method === "eth_sendRawTransaction" ? say(reply, q, { error: { code: -32000, message: "down" } }) : false;
  await sendPayment(state.raw, authorizePayment(state.raw, id, payee, amountCents), account, client()).catch(() => undefined);
  node.fault = undefined;
  return id;
}
async function finalByHand(): Promise<void> {
  node.head += 5; await node.mine(node.head, true); node.final = node.head;
  await syncWallet(state.raw, readOwnWallet(state.raw)!, client()); await releaser.sync();
}
async function setUp(createdMs: number): Promise<void> {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-duplicates-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, path.join(root, "independent-witness"), { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: createdMs } });
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable();
}
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("by hand first, then automatically", () => {
  beforeEach(async () => {
    await setUp(Date.now() - 1_000);
    node = await startPaymentNode();
    node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
    restart();
  });
  it("holds a bill already paid by hand for the owner and pays the different one behind it", async () => {
    await payByHand(123); await finalByHand();
    const same = register("invoice", 123), other = register("other", 124);
    expect(await drain()).toBe(1);
    expect(held()).toEqual([[same, "possible-duplicate"]]);
    expect(store.releaseFor(other)?.state).toBe("confirmed");
    expect(node.raws).toHaveLength(2); // The payment by hand and the other bill, never a second 1.23.
  });
  it("holds while the payment by hand is signed but not yet final", async () => {
    await payByHand(123, false);
    const same = register("invoice", 123);
    expect(await releaser.runOnce()).toEqual([]);
    expect(held()).toEqual([[same, "possible-duplicate"]]);
    expect(node.raws).toEqual([]);
  });
  it("still holds when the model deletes the record of the payment by hand: the private chain view decides", async () => {
    await payByHand(123); await finalByHand();
    for (const { name } of state.raw.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='wallet_payments'").all()) {
      state.raw.exec(`DROP TRIGGER "${name}"`);
    }
    state.raw.prepare("DELETE FROM wallet_payments").run();
    const same = register("invoice", 123);
    await releaser.runOnce();
    expect(held()).toEqual([[same, "possible-duplicate"]]);
    expect(node.raws).toHaveLength(1);
  });
  it("is not fooled by a manual row whose reason imitates an automatic mirror row", async () => {
    await syncWallet(state.raw, readOwnWallet(state.raw)!, client());
    const { id } = proposePayment(state.raw, { to: payee, amountCents: 123, category: "infrastructure",
      reason: `Automatic canonical obligation ${store.binding().storeRef}:99` });
    await sendPayment(state.raw, authorizePayment(state.raw, id, payee, 123), account, client());
    const same = register("invoice", 123);
    await releaser.runOnce();
    expect(held()).toEqual([[same, "possible-duplicate"]]);
  });
  it("holds as a conflict, never pays, when a forged row takes the mirror row's identity", async () => {
    await syncWallet(state.raw, readOwnWallet(state.raw)!, client());
    proposePayment(state.raw, { to: payee, amountCents: 125, category: "infrastructure",
      reason: `Automatic canonical obligation ${store.binding().storeRef}:1` });
    const forged = register("forged", 125), other = register("other", 126);
    expect(await drain()).toBe(1);
    expect(held()).toEqual([[forged, "conflict"]]);
    expect(store.releaseFor(other)?.state).toBe("confirmed");
    expect(() => store.approve(forged, payee, 125)).toThrow();
  });
  it("pays exactly that bill after the owner approves it, once", async () => {
    await payByHand(123); await finalByHand();
    const same = register("invoice", 123);
    await releaser.runOnce();
    store.approve(same, payee, 123);
    expect(await drain()).toBe(1);
    expect(store.releaseFor(same)?.state).toBe("confirmed");
    expect(await drain()).toBe(0);
  });
});
describe("automatically first, then by hand", () => {
  beforeEach(async () => {
    await setUp(Date.now() - 1_000);
    node = await startPaymentNode();
    node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
    restart();
  });
  async function proposal(amountCents = 123): Promise<number> {
    await syncWallet(state.raw, readOwnWallet(state.raw)!, client());
    return proposePayment(state.raw, { to: payee, amountCents, category: "infrastructure", reason: "The same invoice?" }).id;
  }
  it("refuses manual pay while the automatic payment is under way, and after it is confirmed", async () => {
    register("invoice", 123);
    await releaser.runOnce();
    const id = await proposal();
    expect(() => authorizePayment(state.raw, id, payee, 123)).toThrow(/same bill/);
    await settle();
    expect(() => authorizePayment(state.raw, id, payee, 123)).toThrow(/same bill/);
    expect(readPayment(state.raw, id)?.status).toBe("open");
    const different = await proposal(124);
    expect(() => authorizePayment(state.raw, different, payee, 124)).not.toThrow();
  });
  it("refuses manual pay while the automatic bill is held, until the owner cancels it", async () => {
    node.wei = 1n; // A preflight hold leaves an open, unsigned mirror row.
    const automatic = register("invoice", 123);
    await releaser.runOnce();
    expect(held()).toEqual([[automatic, "preflight"]]);
    const id = await proposal();
    expect(() => authorizePayment(state.raw, id, payee, 123)).toThrow(/same bill/);
    store.cancel(automatic); await releaser.sync();
    expect(() => authorizePayment(state.raw, id, payee, 123)).not.toThrow();
  });
});
describe("the 30-day window", () => {
  it("does not hold a same-amount bill when the payment by hand is older than 30 days", async () => {
    await setUp(Date.now() - 40 * DAY);
    node = await startPaymentNode();
    node.range = 5_000_000;
    node.head = 20_000_000; node.final = node.head - 100;
    const blocksAgo = (days: number) => node.head - Math.ceil(days * DAY / 200);
    node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: blocksAgo(35) });
    node.payments.push({ from: account.address, to: payee, units: 1_230_000n, block: blocksAgo(31) });
    node.externalNonce = 1; node.externalAt = blocksAgo(31);
    restart();
    const old = register("old-month", 123);
    expect(await drain()).toBe(1);
    expect(store.releaseFor(old)?.state).toBe("confirmed");
    node.payments.push({ from: account.address, to: payee, units: 1_240_000n, block: node.head + 1 });
    node.externalNonce = 2; node.externalAt = node.head + 1; // Plus the one automatic payment mined.
    node.head += 6; node.final = node.head; await releaser.sync();
    const recent = register("recent", 124);
    await releaser.runOnce();
    expect(held()).toEqual([[recent, "possible-duplicate"]]);
  });
});
describe("funds count protected commitments, reserves and payments by hand under way", () => {
  beforeEach(async () => {
    await setUp(Date.now() - 1_000);
    node = await startPaymentNode();
    node.payments.push({ from: payer, to: account.address, units: 100_000_000n, block: 20_000 });
    restart();
  });
  it("holds a bill the books have already earmarked money against, then pays it once the earmark ends", async () => {
    postEntry(state.raw, { kind: "capital", entityId: "parent", reference: "owner-capital", amountCents: 100_00 });
    recordHold(state.raw, { kind: "commitment", entityId: "parent", reference: "hosting", amountCents: 40_00 });
    recordHold(state.raw, { kind: "reserve", entityId: "parent", reference: "runway", amountCents: 20_00 });
    const a = register("a", 50_00), b = register("b", 30_00);
    expect(await drain()).toBe(1);
    expect(held()).toEqual([[a, "funds"]]);
    expect(store.releaseFor(b)?.state).toBe("confirmed");
    releaseHold(state.raw, "parent", "hosting"); releaseHold(state.raw, "parent", "runway");
    expect(await drain()).toBe(1); // 70.00 left on chain after b: 50.00 fits now.
    expect(store.releaseFor(a)?.state).toBe("confirmed");
  });
  it("holds when a payment by hand under way leaves too little", async () => {
    await payByHand(80_00, false);
    const a = register("a", 30_00);
    expect(await releaser.runOnce()).toEqual([]);
    expect(held()).toEqual([[a, "funds"]]);
    expect(node.raws).toEqual([] as Hex[]);
  });
});
