/** Sync and operator decisions on disposable state, through a loopback node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { recordHold } from "../ledger/ledger.js";
import { parseOwnWalletCommand, runOwnWalletCommand } from "../own-wallet/command.js";
import { connectNode } from "../own-wallet/node.js";
import { proposePayment, readPayment } from "../own-wallet/payments.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { storeSigned } from "../own-wallet/release.js";
import { syncWallet } from "../own-wallet/sync.js";
import { createDatabase } from "../state/database.js";
import { say } from "./base-node.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

const wallet = { address: payer, createdMs: 1, testedMs: 2 };
let root: string, db: Database.Database, node: PaymentNode;
const draft = { to: payee, amountCents: 123, category: "operations", reason: "Test service" } as const;
const rows = () => db.prepare("SELECT reference, amount_cents, commitment_ref FROM ledger_entries").all();
const sync = () => syncWallet(db, wallet, connectNode(new URL(node.url)));
function sign() {
  const { id } = proposePayment(db, draft);
  storeSigned(db, id, { nonce: 0, txHash: node.hash(1), raw: "0x02aa" });
  return id;
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-settlement-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home);
  saveNewLocalConfig();
  const state = createDatabase(path.join(home, ".afterzero", "state.db"));
  getOrCreateLocalIdentity(state);
  db = state.raw;
  recordOwnWallet(db, wallet);
  node = await startPaymentNode();
  node.payments.push({ from: payee, to: payer, units: 10_000_000n, block: 20_000 });
  await sync();
});
afterEach(async () => {
  await node.stop();
  if (db.open) db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
it("lists proposed facts apart from the agent's words, and rejects offline exactly once", async () => {
  const { id } = proposePayment(db, draft);
  const shown = await runOwnWalletCommand(parseOwnWalletCommand([]));
  expect(shown).toMatchObject({ payments: [{ id, status: "open", recipient: payee, usdc: "1.23", agentSays: draft.reason }] });
  const before = node.asked.length;
  for (const changed of [true, false]) expect(await runOwnWalletCommand(parseOwnWalletCommand(["reject", String(id)])))
    .toMatchObject({ action: "reject", changed, payment: { status: "rejected" } });
  expect(node.asked).toHaveLength(before);
  expect(rows()).toEqual([]);
  expect(JSON.stringify(shown)).not.toMatch(/raw|nonce|0x02aa/);
});
it.each([["reject"], ["reject", "0"], ["reject", "01"], ["reject", "1", "extra"], ["reject", "1e2"], ["reject", "9007199254740992"]])(
  "refuses malformed decision %j", (...args) => expect(() => parseOwnWalletCommand(args)).toThrow(/Invalid wallet command/));
it("never rejects a signed payment", async () => {
  const id = sign();
  await expect(runOwnWalletCommand(parseOwnWalletCommand(["reject", String(id)]))).rejects.toThrow(/cannot be taken back/);
  expect(readPayment(db, id)?.status).toBe("under_way");
});
it("books only a final matching transfer, once, and closes its commitment in the same write", async () => {
  recordHold(db, { entityId: "parent", kind: "commitment", reference: "service", amountCents: 123 });
  proposePayment(db, { ...draft, settles: "service" });
  storeSigned(db, 1, { nonce: 0, txHash: node.hash(1), raw: "0x02aa" });
  node.payments.push({ from: payer, to: payee, units: 1_230_000n, block: node.head });
  node.externalNonce = 1;
  node.externalAt = node.head;
  await sync();
  expect([readPayment(db, 1)?.status, rows()]).toEqual(["under_way", []]);
  node.final = node.head;
  await sync();
  expect(readPayment(db, 1)?.status).toBe("confirmed");
  expect(rows()).toEqual([{ reference: "payment:1", amount_cents: 123, commitment_ref: "service" }]);
  const before = rows();
  await sync();
  expect(rows()).toEqual(before);
});
it("records failure only after a final nonce is used and the records explain the balance", async () => {
  sign();
  node.pendingNonce = 1;
  await sync();
  expect(readPayment(db, 1)?.status).toBe("under_way");
  node.externalNonce = 1;
  node.fault = (q, reply) => q.method === "eth_getTransactionCount" && q.params[1] === `0x${node.final.toString(16)}`
    ? say(reply, q, { result: "0x0" }) : false;
  await sync();
  expect(readPayment(db, 1)?.status).toBe("under_way");
  node.fault = undefined;
  await sync();
  expect([readPayment(db, 1)?.status, rows()]).toEqual(["failed", []]);
});
it("does not turn a broken final nonce into a failure", async () => {
  sign();
  const before = db.prepare("SELECT * FROM wallet_balances").all();
  node.fault = (q, reply) => q.method === "eth_getTransactionCount" && q.params[1] === `0x${node.final.toString(16)}`
    ? say(reply, q, { result: null }) : false;
  await expect(sync()).rejects.toThrow();
  expect(readPayment(db, 1)?.status).toBe("under_way");
  expect(db.prepare("SELECT * FROM wallet_balances").all()).toEqual(before);
});
it("keeps settlement and the complete reading atomic on a refused journal write, then resumes", async () => {
  sign();
  node.final++;
  node.payments.push({ from: payer, to: payee, units: 1_230_000n, block: node.final });
  node.externalNonce = 1;
  const before = db.prepare("SELECT * FROM wallet_balances").all();
  db.exec("CREATE TRIGGER stop_test BEFORE INSERT ON ledger_entries BEGIN SELECT RAISE(ABORT, 'test disk failure'); END");
  await expect(sync()).rejects.toThrow("test disk failure");
  expect([readPayment(db, 1)?.status, rows()]).toEqual(["under_way", []]);
  expect(db.prepare("SELECT * FROM wallet_balances").all()).toEqual(before);
  db.exec("DROP TRIGGER stop_test");
  await sync();
  expect(readPayment(db, 1)?.status).toBe("confirmed");
  expect(rows()).toHaveLength(1);
});
it("leaves a nonce-used transaction under way while a transfer was missed", async () => {
  sign();
  node.externalNonce = 1;
  node.final++;
  node.payments.push({ from: payer, to: payee, units: 1_230_000n, block: node.final });
  node.fault = (q, reply) => q.method === "eth_getLogs" ? say(reply, q, { result: [] }) : false;
  await sync();
  expect(readPayment(db, 1)?.status).toBe("under_way");
  expect(rows()).toEqual([]);
  node.fault = undefined;
  await sync();
  expect(readPayment(db, 1)?.status).toBe("confirmed");
});
