/** AP1f.5: the owner's answers. `pay-now` pays exactly one bill held by the day's total, never above the
 * per-payment cap, and approve/cancel/pay-now are queued while the service runs. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { parseAutomaticControl, runAutomaticOwner } from "../own-wallet/auto-owner.js";
import { AutomaticStore, submitOwnerAnswer } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));
let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore, configFile: string;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const bill = (id: string, amountCents: number): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount: number) => store.register(bill(id, amount));
const outgoing = () => node.payments.filter(each => each.from === account.address).map(each => Number(each.units / 10_000n));
const holdOf = (id: number) => store.bills().find(each => each.id === id)?.hold;
async function settle(): Promise<void> { node.head += 5; await node.mine(node.head, true); node.final = node.head; }
async function pay(id: string, amount: number): Promise<number> {
  const bill = register(id, amount); expect(await releaser.runOnce()).toHaveLength(1); await settle(); await releaser.runOnce(); return bill;
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-answers-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  node = await startPaymentNode();
  node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable();
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)));
  configFile = path.join(root, "private-config");
  fs.writeFileSync(configFile, JSON.stringify({ version: 1, modelUid, protectedRoot, witness, stateDb: path.join(root, "unused-state.db"),
    sealedWallet: path.join(root, "unused.sealed"), keyFile: path.join(root, "unused.key") }), { mode: 0o600 });
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("pay-now for a bill held by the day's total", () => {
  it("pays exactly that bill sooner, lifts the day's total for it only, and leaves plain approve refusing", async () => {
    await pay("one", 5_000); await pay("two", 5_000);
    const three = register("three", 100), four = register("four", 200);
    expect(await releaser.runOnce()).toEqual([]);
    expect([holdOf(three), holdOf(four)]).toEqual(["daily-total", "daily-total"]);
    expect(() => store.approve(three, payee, 100)).toThrow();
    expect(() => store.payNow(three, payee, 101)).toThrow();
    expect(() => store.payNow(three, payer, 100)).toThrow();
    store.payNow(three, payee, 100);
    expect(await releaser.runOnce()).toHaveLength(1);
    await settle(); await releaser.runOnce();
    expect(outgoing()).toEqual([5_000, 5_000, 100]);
    expect(holdOf(four)).toBe("daily-total"); // Only that bill.
    expect(store.notices().filter(each => each.obligationId === three).map(each => each.state)).toContain("approved:pay-now");
  });
  it("never lifts the per-payment cap and answers only a day's-total hold", async () => {
    const big = register("big", 6_000), fresh = register("fresh", 100);
    expect(() => store.payNow(fresh, payee, 100)).toThrow(); // Not held at all.
    await releaser.runOnce(); await settle(); await releaser.runOnce();
    expect(holdOf(big)).toBe("above-payment-limit");
    expect(() => store.payNow(big, payee, 6_000)).toThrow();
    expect(outgoing()).toEqual([100]);
  });
});

describe("answers while the service runs", () => {
  it("queues approve, pay-now and cancel while the service holds the lock, and applies them at its next tick", async () => {
    await pay("one", 5_000); await pay("two", 4_000);
    const big = register("big", 6_000), late = register("late", 1_500), drop = register("drop", 1_200);
    await releaser.runOnce();
    expect([holdOf(big), holdOf(late), holdOf(drop)]).toEqual(["above-payment-limit", "daily-total", "daily-total"]);
    const control = (...options: string[]) => runAutomaticOwner(parseAutomaticControl(options)!);
    for (const answer of [["approve", configFile, String(big), payee, "6000"], ["pay-now", configFile, String(late), payee, "1500"],
      ["cancel", configFile, String(drop)]]) {
      expect(await control(...answer)).toMatchObject({ action: answer[0], queued: expect.any(String) });
    }
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(store.bills().find(each => each.id === drop)?.state).toBe("cancelled");
    await settle(); expect(await releaser.runOnce()).toHaveLength(1);
    await settle(); await releaser.runOnce();
    expect(outgoing().sort((a, b) => a - b)).toEqual([1_500, 4_000, 5_000, 6_000]); // Never the cancelled 12.00.
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
  });
  it("refuses a queued answer that does not match the bill exactly, with one notice naming it", async () => {
    const big = register("big", 6_000);
    await releaser.runOnce();
    const name = submitOwnerAnswer(protectedRoot, { kind: "approve", id: big, recipient: payee, amountCents: 5_999 });
    expect(() => submitOwnerAnswer(protectedRoot, { kind: "approve", id: big } as never)).toThrow();
    await releaser.runOnce();
    expect(holdOf(big)).toBe("above-payment-limit");
    expect(store.serviceNotices().map(each => [each.state, each.job])).toEqual([["owner-answer-refused", name]]);
    expect(outgoing()).toEqual([]);
  });
});
