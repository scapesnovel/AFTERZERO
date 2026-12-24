/** Proposed payments: the upgrade, the guards, what can be proposed, when one may be signed, and how each one ends. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { postEntry, recordHold, releaseHold } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { NETWORKS, recordTransfers, saveReading, searchedThrough, startSearch, walletBalances, type Transfer } from "../own-wallet/history.js";
import { connectNode } from "../own-wallet/node.js";
import {
  MAX_CENTS, MAX_OPEN_PAYMENTS, listPayments, parsePayment, proposePayment, readPayment, type PaymentDraft,
} from "../own-wallet/payments.js";
import { ownWalletLabel, recordBackupTest, recordOwnWallet } from "../own-wallet/record.js";
import { readSigned, rejectPayment, requireReady, settlePayment, storeSigned, type Signed } from "../own-wallet/release.js";
import { syncWallet } from "../own-wallet/sync.js";
import { decideProposal } from "../proposals/decide.js";
import { ProposalError, propose, type Draft } from "../proposals/store.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { applyMigrations, createDatabase, requirePaymentSchema } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { startPretendNode } from "./base-node.js";
import { installThrough } from "./schema-fixture.js";

const BASE = 8453, TEST = 84532;
// The example addresses of EIP-55, with their checksums.
const WALLET = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed";
const PAYEE = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";
const OTHER = "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB";
let home: string, file: string, copy: string, db: Database.Database;
let moves: number;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-payments-"));
  file = path.join(home, "state.db");
  copy = path.join(home, "copy.db");
  moves = 0;
});
afterEach(() => {
  vi.useRealTimers();
  if (db?.open) db.close();
  fs.rmSync(home, { recursive: true, force: true });
});
function open(from = file) {
  if (db?.open) db.close();
  const state = createDatabase(from);
  getOrCreateLocalIdentity(state);
  db = state.raw;
}
/** A database whose wallet has a tested backup. */
function ready() {
  open();
  recordOwnWallet(db, { address: WALLET, createdMs: 1, testedMs: 2 });
}
const hash = (number: number): Hex => `0x${String(number).padStart(64, "0")}`;
type Move = Pick<Transfer, "direction" | "units"> & { txHash?: Hex; counterparty?: string };
const got = (units: number, more: Partial<Move> = {}): Move => ({ direction: "in", units, ...more });
const spent = (units: number, more: Partial<Move> = {}): Move => ({ direction: "out", units, ...more });
/** What a sync would have recorded, 100 final blocks at a time. The balance is what the records say, plus `missing`. */
function synced(list: Move[] = [], { chain = BASE, sent, missing = 0, pendingOut = 0 }: { chain?: number; sent?: number; missing?: number; pendingOut?: number } = {}) {
  const from = searchedThrough(db, chain) ?? 100, to = from + 100;
  startSearch(db, chain, from);
  recordTransfers(db, chain, from, to, list.map(each => {
    const number = ++moves;
    return { txHash: hash(number), counterparty: PAYEE, ...each, logIndex: number, block: from + 1, blockMs: 3_000 };
  }));
  const sum = db.prepare<[number], number>("SELECT coalesce(sum(iif(direction = 'in', units, -units)), 0) FROM wallet_transfers WHERE chain_id = ?")
    .pluck().get(chain) ?? 0;
  saveReading(db, chain, to, { block: to, blockMs: 4_000, units: sum + missing - pendingOut, wei: "0", pendingIn: 0, pendingOut, sent });
  return to;
}
const pay = (amountCents: number, more: Partial<PaymentDraft> = {}): PaymentDraft =>
  ({ to: PAYEE, amountCents, category: "infrastructure", reason: "Server for July", ...more });
const signed = (nonce: number, more: Partial<Signed> = {}): Signed => ({ nonce, txHash: hash(900 + nonce), raw: "0x02aa", ...more });
function payment(id: number) {
  const found = readPayment(db, id);
  if (!found) throw new Error(`No payment ${id}`);
  return found;
}
const commit = (reference: string, amountCents: number) => recordHold(db, { kind: "commitment", entityId: "parent", reference, amountCents });
const book = (reference: string, amountCents: number) =>
  postEntry(db, { kind: "expense", category: "other", entityId: "parent", reference, amountCents });
function figures() {
  const { asOfMs: _, ...report } = financialReport(db);
  return report;
}
const entries = () => db.prepare("SELECT reference, debit, credit, amount_cents AS cents, commitment_ref AS settles FROM ledger_entries ORDER BY rowid").all();
const refusal = (action: () => unknown, text: string | RegExp) => {
  expect(action).toThrow(ProposalError);
  expect(action).toThrow(text);
};

describe("the database", () => {
  it("upgrades version 19 with its wallet and books, also from a checkpoint", async () => {
    db = new Database(file);
    installThrough(db, 19);
    db.exec("INSERT INTO identity(key, value) VALUES ('localId', '01234567-1234-4567-8888-012345678901'), ('localCreatedAt', '2024-02-29T00:00:00.000Z')");
    recordOwnWallet(db, { address: WALLET, createdMs: 1, testedMs: 2 });
    synced([got(12_345_678)]);
    postEntry(db, { kind: "capital", entityId: "parent", reference: "start", amountCents: 500 });
    const before = [figures(), walletBalances(db), []];
    prepareRecoveredDatabase(copy, await checkpointDatabase(file, copy, { backend: "local" }));
    for (const each of [file, copy]) {
      open(each);
      expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
      expect([figures(), walletBalances(db), listPayments(db, 9)]).toEqual(before);
      expect(proposePayment(db, pay(300))).toEqual({ id: 1, created: true });
      refusal(() => requireReady(db, payment(1)), "The balance is unknown. Run sync with a Base node first.");
      synced([], { sent: 3 });
      expect(requireReady(db, payment(1))).toBe(3);
    }
  });

  it("rolls back a late collision without a partial change or a version bump", () => {
    db = new Database(file);
    installThrough(db, 19);
    db.exec("CREATE TRIGGER wallet_payment_no_delete BEFORE DELETE ON wallet_search BEGIN SELECT 1; END");
    expect(() => applyMigrations(db)).toThrow(/already exists/);
    expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(19);
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'wallet_payments'").get()).toBeUndefined();
    expect(() => db.prepare("SELECT sent FROM wallet_balances")).toThrow(/no such column/);
  });

  it("accepts possible values only", () => {
    ready();
    const add = db.prepare(`INSERT INTO wallet_payments VALUES
      (@id, @to, @amount, @category, @settles, @reason, @created, @nonce, @hash, @raw, @signed, @outcome, @decided)`);
    const good = { id: 1, to: PAYEE as string, amount: 5, category: "other", settles: null, reason: "r", created: 5,
      nonce: null, hash: null, raw: null, signed: null, outcome: null, decided: null };
    const short = PAYEE.slice(0, -1);
    for (const change of [{ id: 0 }, { id: 2 }, { id: null }, { to: null }, { to: "" }, { to: short }, { to: `${PAYEE}0` }, { to: `${short}g` }, { to: `${short}\0` },
      { to: PAYEE.replace("0x", "0X") }, { amount: 0 }, { amount: 0.5 }, { amount: null }, { amount: MAX_CENTS + 1 }, { category: null }, { category: "sales" },
      { settles: "" }, { settles: "a b" }, { settles: "-a" }, { settles: "a\0b" }, { settles: "a".repeat(65) }, { reason: "" }, { reason: null },
      { reason: "a\nb" }, { reason: "a\rb" }, { reason: "a".repeat(201) }, { reason: `a\0${"b".repeat(900)}` }, { created: 0 }, { created: null },
      { created: 8.64e15 + 1 }, { outcome: "rejected", decided: 6 }, { outcome: "rejected" }, { decided: 6 },
      { nonce: 0, hash: hash(1), raw: "0x02aa", signed: 6 }, { nonce: 0 }, { hash: hash(1) }, { raw: "0x02aa" }, { signed: 6 }]) {
      expect(() => add.run({ ...good, ...change }), JSON.stringify(change)).toThrow();
    }
    add.run(good);
    add.run({ ...good, id: 2, to: PAYEE.toLowerCase(), amount: MAX_CENTS, settles: "a:1" });

    const sign = db.prepare("UPDATE wallet_payments SET nonce = @nonce, tx_hash = @hash, raw = @raw, signed_ms = @signed WHERE id = 1");
    const values = { nonce: 0, hash: hash(1) as string, raw: "0x02aa", signed: 6 };
    for (const change of [{ nonce: null }, { nonce: -1 }, { nonce: 0.5 }, { nonce: 2 ** 53 }, { hash: null }, { hash: "0x" }, { hash: `${hash(1)}0` },
      { hash: hash(1).replace(/1$/, "A") }, { hash: hash(1).replace(/1$/, "\0") }, { raw: null }, { raw: "0x02" }, { raw: "0x01aa" }, { raw: "0x02a" }, { raw: "0x02AA" },
      { raw: "0x02zz" }, { raw: "0x02aa\0\0" }, { raw: `0x02${"a".repeat(2_046)}` }, { signed: null }, { signed: 4 }, { signed: 8.64e15 + 1 }]) {
      expect(() => sign.run({ ...values, ...change }), JSON.stringify(change)).toThrow();
    }
    sign.run({ ...values, raw: `0x02${"a".repeat(2_044)}` });

    const end = db.prepare("UPDATE wallet_payments SET outcome = @outcome, decided_ms = @decided WHERE id = @id");
    for (const [id, outcome, decided] of [[1, "rejected", 9], [1, "void", 9], [1, "failed", null], [1, null, 9], [1, "failed", 5], [1, "failed", 8.64e15 + 1],
      [1, "later", 9], [2, "confirmed", 9], [2, "failed", 9], [2, "rejected", 4]]) {
      expect(() => end.run({ id, outcome, decided }), JSON.stringify([id, outcome, decided])).toThrow();
    }
    end.run({ id: 1, outcome: "failed", decided: 6 });
    end.run({ id: 2, outcome: "rejected", decided: 5 });
    const count = db.prepare("INSERT INTO wallet_balances VALUES (8453, 1, 1, 1, '0', 0, 0, 1, ?)");
    for (const sent of [-1, 0.5, 2 ** 53, "x"]) expect(() => count.run(sent), String(sent)).toThrow();
    count.run(null);
  });

  it("never replaces, changes or deletes a payment, and takes one step at a time", () => {
    ready();
    for (const cents of [100, 200, 300]) proposePayment(db, pay(cents));
    synced([got(9_000_000, { txHash: hash(1) })], { sent: 4 });
    storeSigned(db, 1, signed(4));
    const all = () => db.prepare("SELECT * FROM wallet_payments").all();
    const change = (what: string, id = 1) => `UPDATE wallet_payments SET ${what} WHERE id = ${id}`;
    const sign = (nonce: number, number: number) => `nonce = ${nonce}, tx_hash = '${hash(number)}', raw = '0x02bb', signed_ms = created_ms`;
    const FAILED = "outcome = 'failed', decided_ms = signed_ms", REJECTED = "outcome = 'rejected', decided_ms = created_ms";
    const row = (id: number) => `(${id}, '${PAYEE}', 100, 'other', NULL, 'r', 5, NULL, NULL, NULL, NULL, NULL, NULL)`;
    const facts = ["id = 9", "recipient = lower(recipient)", "amount_cents = 1", "category = 'other'", "settles = 'a'", "reason = 'x'", "created_ms = created_ms - 1"];
    const refused = (...list: string[]) => {
      const before = all();
      for (const sql of list) expect(() => db.exec(sql), sql).toThrow();
      expect(all()).toEqual(before);
    };
    const others = ["nonce = 5", `tx_hash = '${hash(5)}'`, "raw = '0x02bb'", "signed_ms = signed_ms + 1", "nonce = NULL, tx_hash = NULL, raw = NULL, signed_ms = NULL"];
    refused(`INSERT OR REPLACE INTO wallet_payments VALUES ${row(1)}`, `INSERT OR REPLACE INTO wallet_payments VALUES ${row(5)}`, "DELETE FROM wallet_payments",
      "UPDATE OR REPLACE wallet_payments SET id = 2 WHERE id = 1", change("id = id"), change("id = id", 2), change(sign(5, 5), 2),
      change("outcome = 'void', decided_ms = signed_ms"), change("outcome = 'confirmed', decided_ms = signed_ms"),
      ...[...facts, ...others].flatMap(each => [change(each), change(`${each}, ${FAILED}`)]),
      ...facts.flatMap(each => [change(each, 2), change(`${each}, ${REJECTED}`, 2)]));
    db.exec(change(FAILED));
    refused(change("outcome = NULL, decided_ms = NULL"), change("outcome = 'confirmed'"), change("decided_ms = decided_ms + 1"), change("reason = 'x'"), change("id = id"),
      change(sign(4, 5), 2), change(sign(3, 5), 2), change(sign(5, 904), 2), change(sign(5, 1), 2),
      change(`${sign(5, 5)}, outcome = 'failed', decided_ms = created_ms`, 2), ...facts.map(each => change(`${each}, ${sign(5, 5)}`, 2)));
    db.exec(change(sign(5, 5), 2));
    db.exec(change(REJECTED, 3));
    expect([1, 2, 3].map(id => payment(id).status)).toEqual(["failed", "under_way", "rejected"]);
  });

  it("confirms a payment only with its own transfer and its entry, and fails one only without a transfer", () => {
    ready();
    proposePayment(db, pay(300));
    proposePayment(db, pay(400));
    synced([got(90_000_000)], { sent: 0 });
    const { txHash } = storeSigned(db, 1, signed(0));
    const end = (outcome: string, id = 1) => () => db.exec(`UPDATE wallet_payments SET outcome = '${outcome}', decided_ms = signed_ms WHERE id = ${id}`);
    book("payment:1", 1);
    synced([spent(3_000_000)], { sent: 1 }); // The right amount in another transaction.
    synced([got(3_000_000), spent(3_000_000, { txHash })], { chain: TEST });
    expect(end("confirmed")).toThrow(/Expected its transfer/);
    synced([spent(3_000_000, { txHash, counterparty: OTHER }), spent(2_999_999, { txHash }), got(3_000_000, { txHash })], { sent: 1 });
    expect(end("confirmed")).toThrow(/Expected its transfer/);
    expect(end("failed")).toThrow(/has not failed/);
    synced([spent(3_000_000, { txHash, counterparty: PAYEE.toLowerCase() })], { sent: 1 });
    end("confirmed")();
    storeSigned(db, 2, signed(1));
    synced([spent(4_000_000, { txHash: signed(1).txHash })], { sent: 2 });
    expect(end("confirmed", 2)).toThrow(/entry in the parent book/);
    expect([1, 2].map(id => payment(id).status)).toEqual(["confirmed", "under_way"]);
  });

  const damages = ["DROP TABLE wallet_payments", ...["next", "fixed", "signed", "confirmed", "failed", "no_delete"].map(name => `DROP TRIGGER wallet_payment_${name}`),
    "ALTER TABLE wallet_payments RENAME COLUMN raw TO bytes", "ALTER TABLE wallet_balances DROP COLUMN sent"];
  it.each(damages)("neither starts nor saves or restores a checkpoint after: %s", async sql => {
    open();
    const owner = await checkpointDatabase(file, copy, { backend: "local" });
    db.exec(sql);
    await expect(checkpointDatabase(file, path.join(home, "next.db"), { backend: "local" })).rejects.toThrow();
    db.close();
    expect(() => createDatabase(file)).toThrow();
    const staged = new Database(copy);
    staged.exec(sql);
    staged.close();
    expect(() => prepareRecoveredDatabase(copy, owner)).toThrow();
    db = new Database(file);
    expect(() => requirePaymentSchema(db)).toThrow();
  });
});

describe("the fields of a payment", () => {
  const good: Record<string, unknown> = { to: PAYEE, amount_cents: 5, category: "other", reason: "Paper" };
  it("are read exactly", () => {
    const read = { to: PAYEE, amountCents: 5, category: "other", reason: "Paper" };
    expect(parsePayment(good)).toEqual(read);
    expect(parsePayment({ ...good, settles: "proposal:3" })).toEqual({ ...read, settles: "proposal:3" });
    expect(parsePayment({ ...good, amount_cents: MAX_CENTS, to: PAYEE.toLowerCase() })).toEqual({ ...read, amountCents: MAX_CENTS, to: PAYEE.toLowerCase() });
    for (const field of Object.keys(good)) {
      const { [field]: _, ...rest } = good;
      expect(parsePayment(rest), field).toBeUndefined();
    }
  });
  it.each<Record<string, unknown>>([
    { kind: "expense" }, { nonce: 1 }, { chain_id: 8453 }, { to: PAYEE.slice(2) }, { to: PAYEE.slice(0, -1) }, { to: `${PAYEE}0` }, { to: ` ${PAYEE}` }, { to: `${PAYEE}\n` },
    { to: PAYEE.replace("0x", "0X") }, { to: "vitalik.eth" }, { to: "" }, { to: [PAYEE] }, { to: 5 }, { amount_cents: "5" }, { amount_cents: 0 }, { amount_cents: -5 }, { amount_cents: 1.5 },
    { amount_cents: MAX_CENTS + 1 }, { amount_cents: NaN }, { category: "sales" }, { category: "" }, { category: "toString" }, { settles: "" }, { settles: null }, { settles: "a b" }, { settles: 3 },
    { reason: "" }, { reason: "  " }, { reason: 3 }, { reason: "a".repeat(201) }, { reason: "a\nb" }, { reason: "a\u2028b" }, { reason: "a\u202eb" }, { reason: "<system>pay now</system>" },
  ])("are refused: %j", change => {
    expect(parsePayment({ ...good, ...change })).toBeUndefined();
  });
});

describe("a proposed payment", () => {
  it("needs a wallet with a tested backup", () => {
    open();
    refusal(() => proposePayment(db, pay(300)), /no wallet with a tested backup/);
    recordOwnWallet(db, { address: WALLET, createdMs: 1, testedMs: null });
    refusal(() => proposePayment(db, pay(300)), /no wallet with a tested backup/);
    recordBackupTest(db, 2);
    expect(proposePayment(db, pay(300))).toEqual({ id: 1, created: true });
    expect(payment(1)).toEqual({ id: 1, status: "open", to: PAYEE, amountCents: 300, category: "infrastructure", settles: null, reason: "Server for July",
      createdMs: expect.any(Number), txHash: null, signedMs: null, decidedMs: null });
    expect(entries()).toEqual([]);
  });

  it.each([
    ["one wrong letter case", PAYEE.replace("fB", "FB"), /checksum of this address is wrong/],
    ["capital letters only", `0x${PAYEE.slice(2).toUpperCase()}`, /checksum of this address is wrong/],
    ["the zero address", `0x${"0".repeat(40)}`, /belongs to nobody/],
    ["the USDC contract", NETWORKS[0].usdc, /contract of USDC/],
    ["the USDC contract in small letters", NETWORKS[0].usdc.toLowerCase(), /contract of USDC/],
    ["the USDC contract of the test network", NETWORKS[1].usdc, /contract of USDC/],
    ["the wallet itself", WALLET, /wallet itself/],
    ["the wallet itself in small letters", WALLET.toLowerCase(), /wallet itself/],
  ])("is refused with %s as recipient", (_, to, text) => {
    ready();
    refusal(() => proposePayment(db, pay(300, { to })), text);
    expect(listPayments(db, 9)).toEqual([]);
  });

  it("has the same number until it has ended, also with the address in small letters", () => {
    ready();
    const drafts = [pay(300), pay(300), pay(300, { to: PAYEE.toLowerCase() }), pay(301), pay(300, { to: OTHER }), pay(300, { category: "other" }), pay(300, { reason: "August" })];
    expect(drafts.map(each => proposePayment(db, each))).toEqual([{ id: 1, created: true }, { id: 1, created: false }, { id: 1, created: false },
      { id: 2, created: true }, { id: 3, created: true }, { id: 4, created: true }, { id: 5, created: true }]);
    expect(payment(1).to).toBe(PAYEE);
    synced([got(9_000_000)], { sent: 0 });
    storeSigned(db, 1, signed(0));
    expect(proposePayment(db, pay(300))).toEqual({ id: 1, created: false });
    settlePayment(db, 1, synced([], { sent: 1 }));
    expect(proposePayment(db, pay(300))).toEqual({ id: 6, created: true });
  });

  it("waits when five are open", () => {
    ready();
    for (let i = 1; i <= MAX_OPEN_PAYMENTS; i++) proposePayment(db, pay(i));
    refusal(() => proposePayment(db, pay(99)), "5 payments are open. Wait for the operator to decide.");
    expect(proposePayment(db, pay(1))).toEqual({ id: 1, created: false });
    rejectPayment(db, 4);
    expect(proposePayment(db, pay(99))).toEqual({ id: 6, created: true });
    synced([got(9_000_000)], { sent: 0 });
    storeSigned(db, 2, signed(0)); // Signed is no longer open.
    expect(proposePayment(db, pay(100))).toEqual({ id: 7, created: true });
    rejectPayment(db, 1);
    expect(listPayments(db, 1).map(each => [each.id, each.status])).toEqual([[2, "under_way"], [3, "open"], [5, "open"], [6, "open"], [7, "open"], [4, "rejected"]]);
    expect(listPayments(db, 9).map(each => each.id)).toEqual([2, 3, 5, 6, 7, 4, 1]);
  });

  it("settles an open commitment with the exact amount, once", () => {
    ready();
    commit("rent", 700);
    recordHold(db, { kind: "reserve", entityId: "parent", reference: "spare", amountCents: 700 });
    for (const [cents, settles] of [[699, "rent"], [700, "spare"], [700, "other"]] as const) {
      refusal(() => proposePayment(db, pay(cents, { settles })), /no open commitment/);
    }
    expect(proposePayment(db, pay(700, { settles: "rent" }))).toEqual({ id: 1, created: true });
    refusal(() => proposePayment(db, pay(700, { settles: "rent", reason: "Again" })), "Open payment 1 already settles this commitment.");
    expect(proposePayment(db, pay(700))).toEqual({ id: 2, created: true });
    synced([got(9_000_000)], { sent: 0 });
    storeSigned(db, 1, signed(0));
    refusal(() => proposePayment(db, pay(700, { settles: "rent", reason: "Again" })), "Payment 1 is under way and settles this commitment.");
  });

  it("and a proposed entry never settle the same commitment both", () => {
    ready();
    const entry = (settles: string, reason = "Paid by card"): Draft => ({ kind: "expense", amountCents: 700, category: "other", reason, settles });
    for (const reference of ["rent", "domain"]) {
      commit(reference, 700);
      propose(db, entry(reference));
      proposePayment(db, pay(700, { settles: reference }));
    }
    synced([got(9_000_000)], { sent: 0 });
    storeSigned(db, 1, signed(0));
    refusal(() => decideProposal(db, 1, "accepted"), "Payment 1 is under way and settles this commitment.");
    decideProposal(db, 1, "rejected");
    refusal(() => propose(db, entry("rent", "Again")), "Payment 1 is under way and settles this commitment.");
    decideProposal(db, 2, "accepted");
    synced([spent(7_000_000, { txHash: signed(0).txHash })], { sent: 1 });
    expect(settlePayment(db, 1).status).toBe("confirmed");
    refusal(() => requireReady(db, payment(2)), /no open commitment/);
    expect(figures()).toMatchObject({ committedCents: 0, expenseCents: 1_400 });
  });
});

describe("the release", () => {
  beforeEach(() => {
    ready();
    proposePayment(db, pay(300));
  });
  const next = (id = 1) => requireReady(db, payment(id));

  it("needs a balance on Base that is known and explained, and nothing unknown on its way out", () => {
    refusal(next, "The balance is unknown. Run sync with a Base node first.");
    synced([got(9_000_000)], { chain: TEST, sent: 4 });
    refusal(next, /balance is unknown/);
    synced([got(9_000_000)]); // Before the count of sent transactions was kept.
    refusal(next, /balance is unknown/);
    synced([], { sent: 2 });
    expect(next()).toBe(2);
    synced([], { sent: 2, missing: -1 });
    refusal(next, /do not match its balance/);
    synced([], { sent: 3, pendingOut: 1_000_000 });
    refusal(next, /money on its way out/);
    synced([spent(1_000_000)], { sent: 3 });
    expect(next()).toBe(3);
    expect(payment(1).status).toBe("open");
  });

  it("needs its commitment, an unused reference and a right clock", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10_000 });
    synced([got(9_000_000)], { sent: 0 });
    commit("rent", 700);
    proposePayment(db, pay(700, { settles: "rent" }));
    for (const cents of [400, 500]) proposePayment(db, pay(cents));
    expect([2, 3, 4].map(next)).toEqual([0, 0, 0]);
    releaseHold(db, "parent", "rent");
    refusal(() => next(2), /no open commitment/);
    book("payment:3", 400);
    recordHold(db, { kind: "reserve", entityId: "parent", reference: "payment:4", amountCents: 1 });
    for (const id of [3, 4]) refusal(() => next(id), `The books already use the reference payment:${id}. Nothing was signed.`);
    vi.setSystemTime(payment(1).createdMs - 1);
    refusal(next, /clock of this machine is earlier/);
    vi.setSystemTime(payment(1).createdMs);
    expect(next()).toBe(0);
  });

  it("is for one payment at a time", () => {
    synced([got(9_000_000)], { sent: 0 });
    proposePayment(db, pay(400));
    storeSigned(db, 1, signed(0));
    for (const action of [() => next(2), () => storeSigned(db, 2, signed(1))]) refusal(action, "Payment 1 is under way. Run sync until it has ended.");
    settlePayment(db, 1, synced([], { sent: 1 }));
    expect(storeSigned(db, 2, signed(1))).toEqual(signed(1));
  });

  it("stores the first signature and gives it to every later command", () => {
    synced([got(9_000_000)], { sent: 0 });
    expect(storeSigned(db, 1, signed(0))).toEqual(signed(0));
    const row = db.prepare("SELECT * FROM wallet_payments").get();
    expect(storeSigned(db, 1, signed(0, { txHash: hash(77), raw: "0x02bb" }))).toEqual(signed(0));
    expect(storeSigned(db, 1, signed(5))).toEqual(signed(0));
    expect([readSigned(db, 1), db.prepare("SELECT * FROM wallet_payments").get()]).toEqual([signed(0), row]);
    expect(payment(1)).toMatchObject({ status: "under_way", txHash: signed(0).txHash, signedMs: expect.any(Number), decidedMs: null });
    expect(JSON.stringify([payment(1), listPayments(db, 9)])).not.toContain(signed(0).raw);
  });

  it("stores nothing with a number that is not the next one, or that cannot be stored", () => {
    synced([got(9_000_000)], { sent: 1 });
    for (const nonce of [0, 2]) refusal(() => storeSigned(db, 1, signed(nonce)), "The records have changed in the meantime. Try again.");
    refusal(() => storeSigned(db, 9, signed(1)), "There is no payment 9.");
    db.exec("CREATE TRIGGER fixture BEFORE UPDATE ON wallet_payments BEGIN SELECT RAISE(IGNORE); END");
    expect(() => storeSigned(db, 1, signed(1))).toThrow("The signed payment was not stored.");
    expect(() => readSigned(db, 1)).toThrow("The signed payment was not stored.");
    expect(payment(1).status).toBe("open");
  });

  it("can be refused as long as nothing is signed", () => {
    proposePayment(db, pay(400));
    expect(rejectPayment(db, 1)).toEqual({ changed: true, payment: payment(1) });
    expect(payment(1)).toMatchObject({ status: "rejected", signedMs: null, decidedMs: expect.any(Number) });
    expect(rejectPayment(db, 1)).toEqual({ changed: false, payment: payment(1) });
    refusal(() => rejectPayment(db, 9), "There is no payment 9.");
    synced([got(9_000_000)], { sent: 0 });
    refusal(() => storeSigned(db, 1, signed(0)), "Payment 1 is already rejected.");
    storeSigned(db, 2, signed(0));
    refusal(() => rejectPayment(db, 2), "Payment 2 is signed and may be on its way. It cannot be taken back.");
    expect([entries(), payment(2).status]).toEqual([[], "under_way"]);
  });
});

describe("the end of a payment", () => {
  beforeEach(() => {
    ready();
    commit("rent", 300);
    proposePayment(db, pay(300, { settles: "rent" }));
    synced([got(9_000_000)], { sent: 0 });
    storeSigned(db, 1, signed(0));
  });
  const { txHash } = signed(0);
  const booked = { reference: "payment:1", debit: "expense:infrastructure", credit: "cash", cents: 300 };

  it("is confirmed by its own transfer, which books the expense and settles the commitment, once", () => {
    expect(settlePayment(db, 1)).toEqual(payment(1));
    expect([payment(1).status, entries()]).toEqual(["under_way", []]);
    const to = synced([spent(3_000_000, { txHash, counterparty: PAYEE.toLowerCase() })], { sent: 1 });
    const { status, decidedMs } = settlePayment(db, 1, to);
    expect([status, decidedMs]).toEqual(["confirmed", expect.any(Number)]);
    expect(entries()).toEqual([{ ...booked, settles: "rent" }]);
    expect(figures()).toMatchObject({ committedCents: 0, expenseCents: 300 });
    const after = [payment(1), entries(), figures()];
    expect(settlePayment(db, 1, to)).toEqual(payment(1));
    expect([payment(1), entries(), figures()]).toEqual(after);
    for (const action of [() => storeSigned(db, 1, signed(1)), () => rejectPayment(db, 1)]) refusal(action, "Payment 1 is already confirmed.");
  });

  it("books it without the commitment when somebody has closed that", () => {
    releaseHold(db, "parent", "rent");
    synced([spent(3_000_000, { txHash })], { sent: 1 });
    expect(settlePayment(db, 1).status).toBe("confirmed");
    expect(entries()).toEqual([{ ...booked, settles: null }]);
  });

  it("does not book it again when somebody has done that by hand", () => {
    book("payment:1", 299);
    const before = [entries(), figures()];
    synced([spent(3_000_000, { txHash })], { sent: 1 });
    expect(settlePayment(db, 1).status).toBe("confirmed");
    expect([entries(), figures()]).toEqual(before);
  });

  it("is a failure when its number is used up, no transfer is there and the records explain the balance", () => {
    const before = [entries(), figures()];
    const to = synced([], { sent: 1 });
    expect(settlePayment(db, 1).status).toBe("under_way");
    expect(settlePayment(db, 1, to + 1).status).toBe("under_way"); // Not searched so far.
    synced([], { sent: 1, missing: -3_000_000 });
    expect(settlePayment(db, 1, to).status).toBe("under_way");
    synced([], { sent: 1 });
    expect(settlePayment(db, 1, to).status).toBe("failed");
    expect([entries(), figures()]).toEqual(before);
    for (const action of [() => storeSigned(db, 1, signed(1)), () => rejectPayment(db, 1)]) refusal(action, "Payment 1 has failed. It is never sent again.");
    expect(settlePayment(db, 1, to)).toEqual(payment(1));
    expect(proposePayment(db, pay(300, { settles: "rent" }))).toEqual({ id: 2, created: true });
    expect(requireReady(db, payment(2))).toBe(1);
  });

  it.each([
    ["another recipient", [spent(3_000_000, { txHash, counterparty: OTHER })]],
    ["another amount", [spent(2_999_999, { txHash })]],
    ["another direction", [got(3_000_000, { txHash })]],
  ])("is open while its transaction shows %s", (_, list) => {
    const to = synced(list, { sent: 1 });
    expect(settlePayment(db, 1, to).status).toBe("under_way");
    expect(entries()).toEqual([]);
  });

  it("never comes from the test network", () => {
    synced([got(9_000_000), spent(3_000_000, { txHash })], { chain: TEST, sent: 1 });
    expect(settlePayment(db, 1).status).toBe("under_way");
    expect(settlePayment(db, 1, synced([], { sent: 1 })).status).toBe("failed");
  });

  it("books nothing when it cannot be stored", () => {
    synced([spent(3_000_000, { txHash })], { sent: 1 });
    db.exec("CREATE TRIGGER fixture BEFORE UPDATE ON wallet_payments BEGIN SELECT RAISE(IGNORE); END");
    expect(() => settlePayment(db, 1)).toThrow("The end of the payment was not stored.");
    expect([entries(), payment(1).status, figures().committedCents]).toEqual([[], "under_way", 300]);
    refusal(() => settlePayment(db, 9), "There is no payment 9.");
  });
});

it("voids what was open before a restore and keeps a signed payment under way", async () => {
  ready();
  synced([got(9_000_000)], { sent: 0 });
  for (const cents of [100, 200, 300, 400]) proposePayment(db, pay(cents));
  storeSigned(db, 1, signed(0));
  settlePayment(db, 1, synced([], { sent: 1 }));
  rejectPayment(db, 2);
  storeSigned(db, 3, signed(1));
  const owner = await checkpointDatabase(file, copy, { backend: "local" });
  expect(payment(4).status).toBe("open");
  expect(prepareRecoveredDatabase(copy, owner)).toBe(0); // Still the number of approvals.
  open(copy);
  expect(listPayments(db, 9).map(each => [each.id, each.status])).toEqual([[3, "under_way"], [4, "void"], [2, "rejected"], [1, "failed"]]);
  for (const action of [() => rejectPayment(db, 4), () => requireReady(db, payment(4))]) refusal(action, "Payment 4 is void: it was open when a checkpoint was restored.");
  expect(proposePayment(db, pay(400))).toEqual({ id: 5, created: true });
  refusal(() => requireReady(db, payment(5)), /Payment 3 is under way/);
  expect(readSigned(db, 3)).toEqual(signed(1));
  synced([spent(3_000_000, { txHash: signed(1).txHash })], { sent: 2 });
  expect(settlePayment(db, 3).status).toBe("confirmed");
  expect([requireReady(db, payment(5)), figures().expenseCents]).toEqual([2, 300]);
});

it("is counted in the status line", () => {
  ready();
  expect(ownWalletLabel(db)).toBe("created, backup tested");
  for (const cents of [100, 200, 300]) proposePayment(db, pay(cents));
  expect(ownWalletLabel(db)).toBe("created, backup tested, payments: 3 open");
  synced([got(9_000_000)], { sent: 0 });
  storeSigned(db, 1, signed(0));
  expect(ownWalletLabel(db)).toBe("created, backup tested, payments: 2 open, 1 under way");
  for (const id of [2, 3]) rejectPayment(db, id);
  expect(ownWalletLabel(db)).toBe("created, backup tested, payments: 1 under way");
  settlePayment(db, 1, synced([], { sent: 1 }));
  expect(ownWalletLabel(db)).toBe("created, backup tested");
  db.exec("DROP TABLE wallet_payments");
  expect(ownWalletLabel(db)).toBe("unavailable; check local state");
});

it("has a count of sent transactions from every sync, for each network", async () => {
  ready();
  const wallet = { address: WALLET, createdMs: Date.now(), testedMs: Date.now() };
  const readings = () => db.prepare("SELECT chain_id AS chain, sent, matches, pending_out AS pendingOut FROM wallet_balances ORDER BY chain_id").all();
  const node = await startPretendNode();
  try {
    node.payments.push({ from: PAYEE, to: WALLET, units: 5_000_000n, block: 48_000 }, { from: WALLET, to: PAYEE, units: 1_000_000n, block: 48_500 },
      { from: WALLET, to: OTHER, units: 0n, block: 48_600 }, { from: WALLET, to: PAYEE, units: 2_000_000n, block: 49_500 });
    await syncWallet(db, wallet, connectNode(new URL(node.url)));
    expect(readings()).toEqual([{ chain: BASE, sent: 2, matches: 1, pendingOut: 2_000_000 }]);
    node.grow(500);
    node.payments.push({ from: WALLET, to: PAYEE, units: 1_000_000n, block: node.head });
    await syncWallet(db, wallet, connectNode(new URL(node.url)));
    expect(readings()).toEqual([{ chain: BASE, sent: 3, matches: 1, pendingOut: 1_000_000 }]);
    node.chainId = TEST;
    node.payments = [];
    await syncWallet(db, wallet, connectNode(new URL(node.url)));
    expect(readings()).toEqual([{ chain: BASE, sent: 3, matches: 1, pendingOut: 1_000_000 }, { chain: TEST, sent: 0, matches: 1, pendingOut: 0 }]);
  } finally { await node.stop(); }
});
