/** F12, agent schema 21: a mirror row of the automatic service may be written late or out of order (refused only for a
 * hash another signed row already has), so a restored checkpoint, the owner's sync or a payment by hand never keeps an
 * automatic payment out of the agent's books. Every other row keeps the V20 guard. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AUTOMATIC_REASON, AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { RESERVED_REASON, proposePayment, readPayment, voidOpenPayments } from "../own-wallet/payments.js";
import { readOwnWallet, recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI, authorizePayment, sendPayment } from "../own-wallet/send.js";
import { syncWallet } from "../own-wallet/sync.js";
import { createDatabase } from "../state/database.js";
import * as schema from "../state/schema.js";
import { MIGRATION_V20, MIGRATION_V21 } from "../state/schema.js";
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
const expenses = () => state.raw.prepare<[], number>(
  "SELECT amount_cents FROM ledger_entries WHERE reference LIKE 'payment:%' ORDER BY amount_cents").pluck().all();
const troubles = () => store.notices().filter(each => each.state === "mirror-trouble").length;
const client = () => connectNode(new URL(node.url));
function restart(): void { releaser?.close(); releaser = new AutomaticReleaser(store, state.raw, account, client()); }
/** Five blocks, one second: block times stay fixed, as on a real chain, so two readings of one transfer agree. */
async function settle(success = true): Promise<void> { node.head += 5; node.headMs += 1_000; await node.mine(node.head, success); node.final = node.head; }
async function pay(id: string, amount: number, success = true): Promise<void> {
  store.register(bill(id, amount)); await releaser.runOnce(); await settle(success); await releaser.runOnce();
}
async function backupAgent(): Promise<string> { const file = path.join(root, `agent-${Math.random()}.db`); await state.raw.backup(file); return file; }
function restoreAgent(backup: string): void {
  releaser.close(); const file = state.raw.name; state.close();
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
  fs.copyFileSync(backup, file);
  state = createDatabase(file); voidOpenPayments(state.raw);
}
const ownerSync = () => syncWallet(state.raw, readOwnWallet(state.raw)!, client());
async function payByHand(amount: number): Promise<number> {
  await ownerSync();
  const { id } = proposePayment(state.raw, { to: payer, amountCents: amount, category: "other", reason: "paid by hand" });
  await sendPayment(state.raw, authorizePayment(state.raw, id, payer, amount), account, client());
  return id;
}
/** The agent's database as it stood on schema 20: the V20 guard back, version 21 and anything newer not applied. */
function toSchema20(): void {
  const guard = /CREATE TRIGGER wallet_payment_signed[\s\S]*?END;/.exec(MIGRATION_V20)![0];
  const newer = Object.entries(schema).filter(([name]) => Number(/^MIGRATION_V(\d+)$/.exec(name)?.[1]) > 21).map(([, sql]) => sql).join("");
  const drops = [...newer.matchAll(/CREATE TABLE (\w+)/g)].reverse().map(([, table]) => `DROP TABLE ${table};`).join(" ");
  state.raw.exec(`DROP TRIGGER wallet_payment_signed; ${guard} ${drops} DELETE FROM schema_version WHERE version >= 21;`);
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-schema21-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  node = await startPaymentNode();
  node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
  node.wei = 1_000_000_000_000_000n;
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable();
  restart();
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("F12: the agent's records take a late automatic mirror row", () => {
  it("pins the migration's literal text to the service's reserved reason", () => {
    expect(AUTOMATIC_REASON).toBe(`${RESERVED_REASON} `);
    expect(MIGRATION_V21).toContain(`substr(NEW.reason, 1, ${AUTOMATIC_REASON.length}) = '${AUTOMATIC_REASON}'`);
  });
  it("books every payment once after a restored checkpoint and the owner's sync before the next tick", async () => {
    const backup = await backupAgent();
    await pay("one", 100); await pay("two", 200);
    restoreAgent(backup); await ownerSync(); restart();
    await releaser.runOnce();
    expect(expenses()).toEqual([100, 200]);
    expect(troubles()).toBe(0);
    await pay("three", 300);
    expect(expenses()).toEqual([100, 200, 300]);
  });
  it("books them while a payment by hand is still under way, and after it is final", async () => {
    const backup = await backupAgent();
    await pay("one", 100);
    restoreAgent(backup); store.stop();
    const hand = await payByHand(700); // Signed and sent, not mined: under way in her records.
    store.enable(); restart();
    await releaser.runOnce();
    expect(expenses()).toEqual([100]);
    await settle(); await ownerSync();
    expect(readPayment(state.raw, hand)?.status).toBe("confirmed");
    await pay("two", 200);
    expect(expenses()).toEqual([100, 200, 700]);
    expect(troubles()).toBe(0);
  });
  it("books them after a payment by hand that is already final", async () => {
    const backup = await backupAgent();
    await pay("one", 100);
    restoreAgent(backup); store.stop();
    await payByHand(700); await settle(); await ownerSync();
    store.enable(); restart();
    await releaser.runOnce();
    await pay("two", 200);
    expect(expenses()).toEqual([100, 200, 700]);
    expect(troubles()).toBe(0);
  });
  it("records an automatic payment that failed, without an expense, after a restore and the owner's sync", async () => {
    const backup = await backupAgent();
    await pay("one", 100, false);
    expect(store.pauses()).toEqual(["failed:1"]);
    restoreAgent(backup); await ownerSync(); restart();
    await releaser.runOnce();
    expect(state.raw.prepare("SELECT outcome FROM wallet_payments WHERE reason LIKE 'Automatic canonical obligation %' AND signed_ms IS NOT NULL").pluck().all()).toEqual(["failed"]);
    store.enable(); await pay("two", 200);
    expect(expenses()).toEqual([200]);
    expect(troubles()).toBe(0);
  });
  for (const nonce of [999, 1]) {
    it(`keeps no real payment out of the books for a forged signed row with nonce ${nonce}`, async () => {
      await pay("one", 100);
      const triggers = state.raw.prepare<[], { name: string; sql: string }>("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND tbl_name='wallet_payments'").all();
      for (const each of triggers) state.raw.exec(`DROP TRIGGER "${each.name}"`);
      state.raw.prepare(`INSERT INTO wallet_payments(id, recipient, amount_cents, category, settles, reason, created_ms, nonce, tx_hash, raw, signed_ms)
        SELECT max(id) + 1, ?, 1234, 'other', NULL, 'forged', ?, ?, ?, '0x02ab', ? FROM wallet_payments`)
        .run(payer, Date.now(), nonce, `0x${"ab".repeat(32)}`, Date.now());
      for (const each of triggers) state.raw.exec(each.sql);
      await pay("two", 200); await pay("three", 300);
      expect(expenses()).toEqual([100, 200, 300]);
      expect(troubles()).toBe(0);
    });
  }
  it("puts right a schema 20 database with an unbooked payment once it is upgraded, also from an older-schema checkpoint", async () => {
    toSchema20();
    const backup = await backupAgent(); // A checkpoint of the schema 20 database.
    await pay("one", 100); await pay("two", 200);
    restoreAgent(backup); toSchema20(); await ownerSync(); restart();
    await releaser.runOnce();
    expect(expenses()).toEqual([]); // Schema 20 refuses the late rows: one notice each, retried every tick.
    expect(troubles()).toBe(2);
    releaser.close(); const file = state.raw.name; state.close();
    state = createDatabase(file); // Opening upgrades it to schema 21.
    expect(state.raw.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(schema.SCHEMA_VERSION);
    restart(); await releaser.runOnce();
    expect(expenses()).toEqual([100, 200]);
    expect(troubles()).toBe(2); // No further notice.
  });
  it("keeps the V20 guard for every other row: an old nonce, a known hash or another payment under way is refused", async () => {
    await pay("one", 100);
    const known = state.raw.prepare<[], { nonce: number; tx: string }>("SELECT nonce, tx_hash AS tx FROM wallet_payments WHERE signed_ms IS NOT NULL").get()!;
    const sign = (id: number, nonce: number, tx: string) =>
      state.raw.prepare("UPDATE wallet_payments SET nonce=?, tx_hash=?, raw='0x02ab', signed_ms=? WHERE id=?").run(nonce, tx, Date.now(), id);
    const { id } = proposePayment(state.raw, { to: payer, amountCents: 500, category: "other", reason: "paid by hand" });
    expect(() => sign(id, known.nonce, `0x${"cd".repeat(32)}`)).toThrow(/new number and hash/);
    expect(() => sign(id, known.nonce + 1, known.tx)).toThrow(/new number and hash/);
    sign(id, known.nonce + 1, `0x${"cd".repeat(32)}`); // Under way now.
    const other = proposePayment(state.raw, { to: payer, amountCents: 600, category: "other", reason: "paid by hand" });
    expect(() => sign(other.id, known.nonce + 2, `0x${"ef".repeat(32)}`)).toThrow(/new number and hash/);
    // A mirror row of the automatic service is refused only for a hash another signed row has.
    const mirror = state.raw.prepare(`INSERT INTO wallet_payments(id, recipient, amount_cents, category, settles, reason, created_ms)
      SELECT max(id) + 1, ?, 700, 'other', NULL, ?, ? FROM wallet_payments RETURNING id`).pluck().get(payer, `${AUTOMATIC_REASON}x:9`, Date.now()) as number;
    expect(() => sign(mirror, 0, known.tx)).toThrow(/new number and hash/);
    sign(mirror, 0, `0x${"12".repeat(32)}`);
  });
});
