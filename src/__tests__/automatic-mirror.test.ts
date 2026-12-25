/** AP1f.3: the agent's records are only a mirror. An older checkpoint, a taken mirror id, a busy database
 * or a forged row never ends the service or books a payment twice. Disposable wallets, pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { parsePayment, proposePayment, readPayment, voidOpenPayments } from "../own-wallet/payments.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));
let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const bill = (id: string, amountCents: number): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount: number) => store.register(bill(id, amount));
const expenses = () => state.raw.prepare<[], { reference: string; amount_cents: number }>(
  "SELECT reference, amount_cents FROM ledger_entries WHERE reference LIKE 'payment:%' ORDER BY amount_cents").all().map(each => each.amount_cents);
const outgoing = () => node.payments.filter(each => each.from === account.address).map(each => Number(each.units / 10_000n)).sort((a, b) => a - b);
function restart(): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)));
}
async function settle(): Promise<void> { node.head += 5; await node.mine(node.head, true); node.final = node.head; }
async function backupAgent(): Promise<string> {
  const file = path.join(root, `agent-${Date.now()}-${Math.random()}.db`); await state.raw.backup(file); return file;
}
/** The agent's checkpoint is restored, as its own recovery would do it. */
function restoreAgent(backup: string): void {
  releaser.close(); const file = state.raw.name; state.close();
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
  fs.copyFileSync(backup, file);
  state = createDatabase(file); voidOpenPayments(state.raw);
}
async function ticks(count: number): Promise<void> {
  for (let i = 0; i < count; i++) { await releaser.runOnce(); await settle(); }
  await releaser.runOnce();
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-mirror-"));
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

describe("the agent's records are a mirror", () => {
  it("carries on when an older checkpoint voided a paid bill's mirror row, with a fresh row and one expense", async () => {
    node.gas = 10_000_000_000n; register("one", 100);
    await releaser.runOnce(); // Held: the fee is too high now; its open mirror row is in the checkpoint.
    const backup = await backupAgent();
    node.gas = 60_000n;
    await ticks(1);
    expect(store.release(1).state).toBe("confirmed");
    restoreAgent(backup); restart();
    expect(readPayment(state.raw, 1)?.status).toBe("void");
    register("two", 200);
    await ticks(2);
    expect(store.releases().map(each => each.state)).toEqual(["confirmed", "confirmed"]);
    expect(outgoing()).toEqual([100, 200]);
    expect(expenses()).toEqual([100, 200]);
    expect(readPayment(state.raw, 1)?.status).toBe("void"); // The void row itself is never rewritten.
    expect(readPayment(state.raw, store.release(1).paymentId!)).toMatchObject({ status: "confirmed", amountCents: 100 });
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    await ticks(2);
    expect(expenses()).toEqual([100, 200]);
  });
  it("carries on when a new suggestion took a paid bill's mirror id after a restore, leaving the suggestion alone", async () => {
    const backup = await backupAgent();
    register("one", 100); await ticks(1);
    restoreAgent(backup);
    const suggestion = proposePayment(state.raw, { to: payee, amountCents: 9_000, category: "other", reason: "a new suggestion" });
    expect(suggestion.id).toBe(1);
    restart(); register("two", 200);
    await ticks(2);
    expect(store.releases().map(each => each.state)).toEqual(["confirmed", "confirmed"]);
    expect(expenses()).toEqual([100, 200]);
    expect(readPayment(state.raw, 1)).toMatchObject({ status: "open", amountCents: 9_000 });
    expect(store.release(1).paymentId).not.toBe(1);
    expect(outgoing()).toEqual([100, 200]);
  });
  it("waits for the next tick when the agent's database is busy", async () => {
    register("one", 100); await ticks(1);
    register("two", 200);
    const busy = new Database(state.raw.name, { timeout: 0 });
    state.raw.pragma("busy_timeout = 20"); busy.exec("BEGIN IMMEDIATE");
    expect(await releaser.runOnce()).toEqual([]);
    busy.exec("ROLLBACK"); busy.close();
    expect(await releaser.runOnce()).toEqual([2]);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
  });
  it("settles an interrupted signing from protected evidence alone, never from a forged row in the agent's records", async () => {
    register("one", 100); await ticks(1);
    const reason = (state.raw.prepare("SELECT reason FROM wallet_payments WHERE id=1").pluck().get() as string).replace(/:1$/, ":2");
    for (const { name } of state.raw.prepare<[], { name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='wallet_payments'").all()) {
      state.raw.exec(`DROP TRIGGER "${name}"`);
    }
    const two = register("two", 200), reserved = store.reserve(two);
    store.beginSigning(reserved.id, 2, 1); store.pauseSigning(reserved.id);
    state.raw.prepare(`INSERT INTO wallet_payments(id,recipient,amount_cents,category,settles,reason,created_ms,nonce,tx_hash,raw,signed_ms)
      VALUES(2,?,200,'infrastructure',NULL,?,?,1,?,?,?)`).run(payee, reason, reserved.createdMs, `0x${"ab".repeat(32)}`, "0x02ab", Date.now());
    const three = register("three", 300);
    await ticks(3);
    expect(store.release(reserved.id).state).not.toBe("signing");
    expect(store.pauses()).toEqual([]);
    expect(store.bills().find(each => each.id === two)).toMatchObject({ hold: "conflict", waitsForOwner: true });
    expect(store.bills().find(each => each.id === three)?.state).toBe("confirmed");
    store.cancel(two);
    expect(store.bills().find(each => each.id === two)?.state).toBe("cancelled");
    expect(outgoing()).toEqual([100, 300]);
  });
  it("refuses the automatic service's reserved text in the agent's suggestion tool", () => {
    for (const reason of ["Automatic canonical obligation abc:2", "automatic  CANONICAL obligation", "x Automatic canonical obligation"]) {
      expect(parsePayment({ to: payer, amount_cents: 5, category: "other", reason })).toBeUndefined();
    }
    expect(parsePayment({ to: payer, amount_cents: 5, category: "other", reason: "Automatic backup of the canonical list" })).toBeDefined();
  });
});
