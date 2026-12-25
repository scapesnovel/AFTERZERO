/** AP1d.1: held bills never block the ones behind them. Disposable wallets and a loopback pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { decodeFunctionData, erc20Abi, parseTransaction, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, ROLLING_DAY_MS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore, PROTECTED_BASE_SCHEMA, PROTECTED_SCHEMA_VERSION } from "../own-wallet/auto-store.js";
import { parseAutomaticControl } from "../own-wallet/auto-owner.js";
import { connectNode } from "../own-wallet/node.js";
import { proposePayment, voidOpenPayments } from "../own-wallet/payments.js";
import { rejectPayment } from "../own-wallet/release.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const bill = (id: string, amountCents: number, job = "job"): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job, to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount: number, job = "job") => store.register(bill(id, amount, job));
const held = () => store.bills().filter(each => each.hold).map(each => [each.id, each.hold, each.waitsForOwner]);
const noticeStates = (obligationId: number) => store.notices().filter(each => each.obligationId === obligationId).map(each => each.state);
const sentAmounts = () => node.raws.map(raw => (decodeFunctionData({ abi: erc20Abi, data: parseTransaction(raw).data! }).args[1] as bigint));
function restart(): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)));
}
function funds(units: bigint): void {
  node.payments.length = 0;
  node.payments.push({ from: payer, to: account.address, units, block: 20_000 });
}
async function settle(): Promise<void> {
  node.head += 5; await node.mine(node.head, true); node.final = node.head; await releaser.sync();
}
/** Ticks until nothing more is sent, settling each payment, and returns how many were sent. */
async function drain(limit = 10): Promise<number> {
  let sent = 0;
  for (let i = 0; i < limit; i++) {
    const done = await releaser.runOnce();
    if (!done.length) break;
    sent += done.length; await settle();
  }
  return sent;
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-queue-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  node = await startPaymentNode();
  funds(1_000_000_000n);
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable();
  restart();
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("held bills never block the ones behind them", () => {
  it("holds a 60.00 bill for the owner and pays the 20.00 bill behind it", async () => {
    const big = register("big", 6_000), small = register("small", 2_000);
    expect(await drain()).toBe(1);
    expect(sentAmounts()).toEqual([20_000_000n]);
    expect(held()).toEqual([[big, "above-payment-limit", true]]);
    expect(store.releaseFor(big)).toBeUndefined(); // No reservation for a bill that waits.
    expect(store.releaseFor(small)?.state).toBe("confirmed");
    expect(store.policy()).toMatchObject({ enabled: true, stopped: false });
  });
  it("holds an unaffordable bill without a reservation, pays the next, and pays it by itself once funds arrive", async () => {
    funds(30_000_000n);
    const a = register("a", 5_000), b = register("b", 2_000);
    expect(await drain()).toBe(1);
    expect(sentAmounts()).toEqual([20_000_000n]);
    expect(held()).toEqual([[a, "funds", false]]);
    node.head += 1; // A new block: already-searched blocks never gain transfers.
    node.payments.push({ from: payer, to: account.address, units: 100_000_000n, block: node.head });
    node.final = node.head; await releaser.sync();
    expect(await drain()).toBe(1);
    expect(sentAmounts()).toEqual([20_000_000n, 50_000_000n]);
    expect(held()).toEqual([]);
    expect(noticeStates(a)).toEqual(["held:funds", "reserved", "signed", "confirmed"]);
    expect(store.releaseFor(b)?.state).toBe("confirmed");
  });
  it("holds at exactly the day's total, keeps the service running, and pays once the rolling day frees room", async () => {
    let now = Date.now(), mono = performance.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.spyOn(performance, "now").mockImplementation(() => mono);
    register("one", 5_000); register("two", 5_000);
    const three = register("three", 1);
    expect(await drain()).toBe(2);
    expect(held()).toEqual([[three, "daily-total", false]]);
    for (let i = 0; i < 3; i++) expect(await releaser.runOnce()).toEqual([]);
    expect(noticeStates(three)).toEqual(["held:daily-total"]);
    for (let elapsed = 0; elapsed <= ROLLING_DAY_MS; elapsed += 290_000) { now += 290_000; mono += 290_000; store.heartbeat(); }
    node.headMs = now; node.head += 1; node.final = node.head;
    expect(await drain()).toBe(1);
    expect(sentAmounts()).toEqual([50_000_000n, 50_000_000n, 10_000n]);
  });
  it("holds 0.01 after exactly 200.00 of trusted payments instead of ending the service", async () => {
    store.trust("trusted", true);
    for (const id of ["1", "2", "3", "4"]) register(id, 5_000, "trusted");
    const fifth = register("5", 1, "trusted");
    expect(await drain()).toBe(4);
    await expect(releaser.runOnce()).resolves.toEqual([]);
    expect(held()).toEqual([[fifth, "daily-total", false]]);
  });
  it("records one notice per hold, however many ticks pass", async () => {
    const big = register("big", 6_000);
    for (let i = 0; i < 4; i++) await releaser.runOnce();
    expect(noticeStates(big)).toEqual(["held:above-payment-limit"]);
  });
  it("lets five open suggestions from the agent coexist with automatic bills", async () => {
    for (let i = 0; i < 5; i++) proposePayment(state.raw, { to: payee, amountCents: 9_000 + i, category: "other", reason: `needs the owner ${i}` });
    register("bill", 100);
    expect(await drain()).toBe(1);
  });
});
describe("owner decisions on exactly one bill", () => {
  it("approves only the exact held bill, which then counts in the shared total", async () => {
    const big = register("big", 6_000);
    await releaser.runOnce();
    for (const [id, to, amount] of [[big, payee, 6_001], [big, payer, 6_000], [big + 1, payee, 6_000]] as const) {
      expect(() => store.approve(id, to, amount)).toThrow();
    }
    store.approve(big, payee.toLowerCase(), 6_000);
    expect(held()).toEqual([]);
    expect(await drain()).toBe(1);
    expect(sentAmounts()).toEqual([60_000_000n]);
    const after = register("after", 5_000);
    await releaser.runOnce();
    expect(held()).toEqual([[after, "daily-total", false]]); // 60.00 + 50.00 > 100.00.
    expect(noticeStates(big)).toEqual(["held:above-payment-limit", "approved:above-payment-limit", "reserved", "signed", "confirmed"]);
  });
  it("never approves a bill that waits only for room, or a signed one", async () => {
    register("one", 5_000); register("two", 5_000);
    const three = register("three", 1);
    await drain();
    expect(() => store.approve(three, payee, 1)).toThrow();
    expect(() => store.approve(1, payee, 5_000)).toThrow();
  });
  it("cancels a held or reserved bill, never a signed one, and frees its budget", async () => {
    const big = register("big", 6_000);
    await releaser.runOnce();
    store.cancel(big); store.cancel(big);
    expect(store.bills().find(each => each.id === big)).toMatchObject({ state: "cancelled", hold: null });
    const reserved = register("reserved", 5_000);
    store.reserve(reserved);
    store.cancel(reserved);
    store.reserve(register("x", 5_000)); store.reserve(register("y", 5_000)); // 100.00 again: both cancelled freed it.
    await releaser.runOnce();
    const signed = store.releases().find(each => each.state === "signed")!;
    expect(() => store.cancel(signed.obligationId)).toThrow();
    expect(noticeStates(big)).toEqual(["held:above-payment-limit", "cancelled"]);
  });
  it("releases the reservation of a bill held after its preflight, then retries it by itself", async () => {
    node.wei = 1n; // Not enough ETH for the fee: a preflight refusal, nothing signed.
    const a = register("a", 5_000), b = register("b", 5_000);
    expect(await releaser.runOnce()).toEqual([]);
    expect(held()).toEqual([[a, "preflight", false], [b, "preflight", false]]);
    expect(store.releases().map(each => each.state)).toEqual(["held", "held"]);
    store.reserve(register("c", 5_000)); store.reserve(register("d", 5_000)); // Held bills hold no budget.
    store.cancel(3); store.cancel(4);
    node.wei = 1_000_000_000_000_000n;
    expect(await drain()).toBe(2);
    expect(held()).toEqual([]);
  });
  it("parses approve and cancel only with exact whole numbers and an address", () => {
    expect(parseAutomaticControl(["approve", "/c", "3", payee, "6000"])).toEqual({ kind: "approve", config: "/c", id: 3, recipient: payee, amountCents: 6000 });
    expect(parseAutomaticControl(["cancel", "/c", "3"])).toEqual({ kind: "cancel", config: "/c", id: 3 });
    for (const bad of [["approve", "/c", "3", payee], ["approve", "/c", "3", "payee", "6000"], ["approve", "/c", "3", payee, "60.00"],
      ["approve", "/c", "0", payee, "6000"], ["cancel", "/c"], ["cancel", "/c", "1", "extra"], ["cancel", "/c", "-1"]]) {
      expect(parseAutomaticControl(bad)).toBeUndefined();
    }
  });
});
describe("mirror rows closed in the model-owned records", () => {
  async function openMirror(): Promise<number> {
    node.wei = 1n;
    const id = register("bill", 1_000);
    await releaser.runOnce();
    node.wei = 1_000_000_000_000_000n;
    return id;
  }
  it("replaces a void mirror row with a fresh one and pays once", async () => {
    const id = await openMirror();
    expect(voidOpenPayments(state.raw)).toBe(1); // The model's checkpoint was restored.
    expect(await drain()).toBe(1);
    const rows = state.raw.prepare("SELECT reason, coalesce(outcome, 'open') AS outcome FROM wallet_payments ORDER BY id").all() as { reason: string; outcome: string }[];
    expect(rows.map(each => each.outcome)).toEqual(["void", "confirmed"]);
    expect(rows[1].reason.endsWith("/1")).toBe(true);
    expect(store.releaseFor(id)?.state).toBe("confirmed");
    expect(node.raws).toHaveLength(1);
  });
  it("holds a rejected mirror row for the owner, pays the others, and uses a fresh row after approval", async () => {
    const id = await openMirror();
    rejectPayment(state.raw, 1);
    const other = register("other", 500);
    expect(await drain()).toBe(1);
    expect(held()).toEqual([[id, "records-closed", true]]);
    expect(store.releaseFor(other)?.state).toBe("confirmed");
    store.approve(id, payee, 1_000);
    expect(await drain()).toBe(1);
    expect(store.releaseFor(id)?.state).toBe("confirmed");
    expect(sentAmounts()).toEqual([5_000_000n, 10_000_000n]);
  });
});
describe("protected history upgrade", () => {
  it("upgrades a version 0 history in place, keeping its spend and notices", () => {
    store.close();
    const file = path.join(protectedRoot, "releaser.db");
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
    const old = new Database(file);
    old.pragma("journal_mode = WAL");
    old.exec(PROTECTED_BASE_SCHEMA);
    const meta = { store: "old-store", wallet: account.address, walletCreatedMs: Date.now() - 1_000, generation: 7 };
    old.prepare(`INSERT INTO meta VALUES (1, @store, @wallet, @walletCreatedMs, ${modelUid}, @generation, 3, 1, 0, ${Date.now()}, 0,
      5000, 10000, 20000, '${(FEE_LIMIT_WEI * 100n).toString()}', 100)`).run(meta);
    old.prepare("INSERT INTO obligations(source, externalRef, groupRef, facts) VALUES ('s', 'e', 'e', ?)").run(JSON.stringify(bill("e", 5_000)));
    old.prepare(`INSERT INTO releases(obligationId, facts, policyRevision, trusted, state, createdMs) VALUES (1, ?, 3, 0, 'reserved', ?)`)
      .run(JSON.stringify(bill("e", 5_000)), Date.now());
    old.prepare("INSERT INTO notices(releaseId, state, amountCents, job, createdMs) VALUES (1, 'reserved', 5000, 'job', ?)").run(Date.now());
    old.close();
    fs.chmodSync(file, 0o600);
    fs.writeFileSync(witness, JSON.stringify(meta), { mode: 0o600 });
    store = new AutomaticStore(protectedRoot, witness, { modelUid });
    expect(store.notices()).toMatchObject([{ releaseId: 1, obligationId: 1, state: "reserved" }]);
    expect(store.releases().map(each => each.state)).toEqual(["reserved"]);
    store.reserve(register("second", 5_000));
    expect(() => store.reserve(register("third", 1))).toThrow(); // The upgraded reservation still counts.
    const check = new Database(file, { readonly: true });
    try { expect(check.pragma("user_version", { simple: true })).toBe(PROTECTED_SCHEMA_VERSION); } finally { check.close(); }
  });
});
