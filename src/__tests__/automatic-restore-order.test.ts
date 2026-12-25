/** AP1f.6 findings F10 and F11, found by the payment soak (soak-world.ts). F10: the agent's records take signed
 * payments in nonce order only, so the tick rebuilds and writes mirrors in nonce order, a mirror id is only a
 * pointer, and no bill waits for the owner because of one. F11: a recovered interrupted signing is no longer bound
 * to its recorded nonce once another protected payment used that nonce in a final block. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { parseTransaction, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { proposePayment, readPayment, voidOpenPayments } from "../own-wallet/payments.js";
import { readOwnWallet, recordOwnWallet } from "../own-wallet/record.js";
import { rejectPayment } from "../own-wallet/release.js";
import { FEE_LIMIT_WEI, authorizePayment, sendPayment } from "../own-wallet/send.js";
import { syncWallet } from "../own-wallet/sync.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));
let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
type Hook = NonNullable<ConstructorParameters<typeof AutomaticReleaser>[4]>;
const bill = (id: string, amountCents: number): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount: number) => store.register(bill(id, amount));
const expenses = () => state.raw.prepare<[], number>(
  "SELECT amount_cents FROM ledger_entries WHERE reference LIKE 'payment:%' ORDER BY amount_cents").pluck().all();
const outgoing = () => node.payments.filter(each => each.from === account.address).map(each => Number(each.units / 10_000n)).sort((a, b) => a - b);
const mirrorOf = (amount: number) => state.raw.prepare<[number], { id: number; nonce: number | null }>(
  "SELECT id, nonce FROM wallet_payments WHERE amount_cents=? AND reason LIKE 'Automatic canonical obligation %' AND signed_ms IS NOT NULL").all(amount);
function restart(hook?: Hook): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)), hook);
}
async function settle(success = true): Promise<void> { node.head += 5; await node.mine(node.head, success); node.final = node.head; }
async function ticks(count: number): Promise<void> {
  for (let i = 0; i < count; i++) { await releaser.runOnce(); await settle(); }
  await releaser.runOnce();
}
async function backupAgent(): Promise<string> {
  const file = path.join(root, `agent-${Math.random()}.db`); await state.raw.backup(file); return file;
}
function restoreAgent(backup: string): void {
  releaser.close(); const file = state.raw.name; state.close();
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
  fs.copyFileSync(backup, file);
  state = createDatabase(file); voidOpenPayments(state.raw);
  restart();
}
/** Bill "late" gets its release first but is signed after bill "early": release order is not nonce order. */
async function releaseOrderNotNonceOrder(): Promise<{ late: number; early: number }> {
  node.gas = 10_000_000_000n;
  const late = register("late", 300);
  await releaser.runOnce(); // Reserved, then held: the fee is too high now. Its open mirror row exists.
  rejectPayment(state.raw, readPayment(state.raw, 1)!.id); // The agent closes it: held for the owner.
  node.gas = 60_000n;
  const early = register("early", 200);
  await ticks(1); // "late" waits for the owner; "early" is paid with nonce 0.
  store.approve(late, payee, 300);
  await ticks(1); // "late" is paid with nonce 1 under a fresh mirror row.
  expect(store.releaseFor(late)!.signed!.nonce).toBe(1);
  expect(store.releaseFor(early)!.signed!.nonce).toBe(0);
  expect(store.releaseFor(late)!.id).toBeLessThan(store.releaseFor(early)!.id);
  return { late, early };
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-restore-order-"));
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
  restart();
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("F10: the agent's records take signed payments in nonce order", () => {
  it("books both payments again after an older checkpoint, although the later nonce has the older release", async () => {
    const backup = await backupAgent();
    await releaseOrderNotNonceOrder();
    restoreAgent(backup);
    const next = register("next", 100);
    await ticks(2);
    expect(store.bills().find(each => each.id === next)?.state).toBe("confirmed"); // No conflict hold for the owner.
    expect(outgoing()).toEqual([100, 200, 300]);
    expect(expenses()).toEqual([100, 200, 300]);
    expect(store.serviceNotices().map(each => each.state)).toEqual([]);
    expect(store.notices().some(each => each.state === "mirror-trouble")).toBe(false);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
  });
  it("treats a mirror id as a pointer: with two lost rows whose ids are swapped, each takes the next id in turn", async () => {
    const backup = await backupAgent();
    const { late, early } = await releaseOrderNotNonceOrder();
    // A history in which the earlier nonce points at the higher id (nonce 0 at id 2, nonce 1 at id 1), then both are lost.
    store.remapMirror(store.releaseFor(late)!.id, 1);
    expect([store.releaseFor(early)!.paymentId, store.releaseFor(late)!.paymentId]).toEqual([2, 1]);
    restoreAgent(backup);
    const next = register("next", 100);
    await ticks(2);
    expect(store.bills().find(each => each.id === next)?.state).toBe("confirmed");
    expect(expenses()).toEqual([100, 200, 300]);
    const [first] = mirrorOf(200), [second] = mirrorOf(300);
    expect(first.nonce).toBe(0); expect(second.nonce).toBe(1);
    expect(first.id).toBeLessThan(second.id);
    expect(new Set(store.releases().map(each => each.paymentId)).size).toBe(3);
    expect(store.bills().filter(each => each.waitsForOwner)).toEqual([]);
    expect(store.notices().some(each => each.state === "mirror-trouble")).toBe(false);
  });
  it("lets no later payment into the agent's records while an earlier one is not in, also without a restore", async () => {
    let blocked: number | undefined;
    const prepare = state.raw.prepare.bind(state.raw);
    // The agent's database is busy exactly when the first payment's signed bytes are mirrored (its turn fails).
    vi.spyOn(state.raw, "prepare").mockImplementation(((sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith("UPDATE wallet_payments SET nonce=?")) return statement;
      return new Proxy(statement, { get(target, key) {
        if (key !== "run") { const value = Reflect.get(target, key) as unknown; return typeof value === "function" ? value.bind(target) : value; }
        return (...args: unknown[]) => {
          if (args[4] === blocked) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
          return (target.run as (...a: unknown[]) => Database.RunResult)(...args);
        };
      } });
    }) as typeof state.raw.prepare);
    const first = register("first", 200);
    blocked = 1; // The first bill's mirror row will be row 1.
    await ticks(2); // Signed and sent by the re-send; final; its mirror never got its bytes.
    expect(store.releaseFor(first)!.state).toBe("confirmed");
    const second = register("second", 300);
    await ticks(2);
    expect(store.releaseFor(second)!.state).toBe("confirmed"); // Payments go on...
    expect(mirrorOf(300)).toEqual([]); // ...but the later one waits for the earlier one in the agent's records.
    blocked = undefined;
    await ticks(1);
    expect(expenses()).toEqual([200, 300]);
    expect(mirrorOf(200)[0].nonce).toBe(0); expect(mirrorOf(300)[0].nonce).toBe(1);
  });
});

describe("F11: a recovered signing may take a new nonce once its own was used in a final block", () => {
  /** Bill "a" is interrupted while signing nonce 0, recovered, then waits for the owner; bill "b" takes nonce 0. */
  async function recoveredAndPassed(success: boolean): Promise<{ a: number; b: number }> {
    restart(at => { if (at === "after_signature") throw new Error("pretend process loss"); });
    const a = register("a", 300);
    await releaser.runOnce();
    expect(store.releaseFor(a)).toMatchObject({ state: "signing", signingNonce: 0 });
    restart();
    rejectPayment(state.raw, 1); // The agent closes a's mirror row: after recovery a waits for the owner.
    const b = register("b", 200);
    await releaser.runOnce();
    expect(store.releaseFor(a)).toMatchObject({ state: "held", recovered: true, signingNonce: 0 });
    expect(store.releaseFor(b)!.signed!.nonce).toBe(0);
    await settle(success); await releaser.runOnce();
    expect(store.releaseFor(b)!.state).toBe(success ? "confirmed" : "failed");
    return { a, b };
  }
  it("pays the recovered bill with the next nonce after another payment with its nonce is confirmed", async () => {
    const { a } = await recoveredAndPassed(true);
    expect(store.releaseFor(a)!.recovered).toBe(false);
    store.approve(a, payee, 300);
    await ticks(1);
    expect(store.releaseFor(a)).toMatchObject({ state: "confirmed" });
    expect(store.releaseFor(a)!.signed!.nonce).toBe(1);
    expect(store.bills().filter(each => each.waitsForOwner)).toEqual([]);
    expect(outgoing()).toEqual([200, 300]);
  });
  it("does the same after the payment with its nonce was mined and reverted (failed)", async () => {
    const { a } = await recoveredAndPassed(false);
    expect(store.releaseFor(a)!.recovered).toBe(false);
    expect(store.pauses()).toEqual(["failed:2"]); // A failed payment still waits for the owner's enable.
    store.enable(); store.approve(a, payee, 300);
    await ticks(1);
    expect(store.releaseFor(a)!.signed!.nonce).toBe(1);
    expect(store.releaseFor(a)!.state).toBe("confirmed");
  });
  it("keeps the conflict when a payment by hand used the nonce: the service cannot tell it was not this bill", async () => {
    restart(at => { if (at === "after_signature") throw new Error("pretend process loss"); });
    const a = register("a", 300);
    await releaser.runOnce();
    restart(); rejectPayment(state.raw, 1);
    await releaser.runOnce();
    expect(store.releaseFor(a)).toMatchObject({ state: "held", recovered: true, signingNonce: 0 });
    store.stop(); // The owner stops the service and pays something else by hand with nonce 0.
    await syncWallet(state.raw, readOwnWallet(state.raw)!, connectNode(new URL(node.url)));
    const hand = proposePayment(state.raw, { to: payer, amountCents: 700, category: "other", reason: "paid by hand" });
    await sendPayment(state.raw, authorizePayment(state.raw, hand.id, payer, 700), account, connectNode(new URL(node.url)));
    await settle();
    store.enable(); store.approve(a, payee, 300);
    await releaser.runOnce();
    // The recorded nonce is used by a transaction the service did not sign: never a new signature, the owner decides.
    expect(store.bills().find(each => each.id === a)).toMatchObject({ state: "held", hold: "conflict", waitsForOwner: true });
    expect(node.raws.map(raw => parseTransaction(raw).nonce)).toEqual([0]);
    expect(outgoing()).toEqual([700]);
  });
});
