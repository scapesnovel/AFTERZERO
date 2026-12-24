/** Recorded transfers and readings: the upgrade, the guards, the arithmetic and what a checkpoint accepts. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { decimal, isRecorded, recordTransfers, saveReading, searchedThrough, startSearch, walletBalances } from "../own-wallet/history.js";
import { readOwnWallet, recordOwnWallet } from "../own-wallet/record.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { applyMigrations, createDatabase, requireWalletHistorySchema } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { installThrough } from "./schema-fixture.js";

const BASE = 8453;
const wallet = { address: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", createdMs: 1_000, testedMs: 2_000 };
const payer = "0x1111111111111111111111111111111111111111";
const transfer = { txHash: `0x${"a".repeat(64)}`, logIndex: 7, block: 150, blockMs: 3_000, direction: "in", counterparty: payer, units: 5_000_000 } as const;
const reading = { block: 200, blockMs: 4_000, units: 5_000_000, wei: "0", pendingIn: 0, pendingOut: 0 };
let home: string, file: string, copy: string, db: Database.Database;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-history-"));
  file = path.join(home, "state.db");
  copy = path.join(home, "copy.db");
  db = new Database(file);
});
afterEach(() => {
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
});
function reopen(from = file) {
  db.close();
  db = createDatabase(from).raw;
}
const all = (table: string) => db.prepare(`SELECT * FROM ${table}`).all();
/** One recorded transfer and a reading that it explains. */
function fill() {
  expect([startSearch(db, BASE, 100), recordTransfers(db, BASE, 100, 190, [transfer]), saveReading(db, BASE, 190, reading)]).toEqual([true, true, true]);
}

it("upgrades version 17 with its wallet, also from a checkpoint, and keeps the history in the next one", async () => {
  installThrough(db, 17);
  db.exec("INSERT INTO identity(key, value) VALUES ('localId', '01234567-1234-4567-8888-012345678901'), ('localCreatedAt', '2024-02-29T00:00:00.000Z')");
  recordOwnWallet(db, wallet);
  prepareRecoveredDatabase(copy, await checkpointDatabase(file, copy, { backend: "local" }));
  for (const each of [file, copy]) {
    reopen(each);
    expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
    expect([readOwnWallet(db), searchedThrough(db, BASE), walletBalances(db)]).toEqual([wallet, undefined, undefined]);
    fill();
  }
  const next = path.join(home, "next.db"), before = walletBalances(db);
  prepareRecoveredDatabase(next, await checkpointDatabase(copy, next, { backend: "local" }));
  reopen(next);
  expect([walletBalances(db), searchedThrough(db, BASE), isRecorded(db, BASE, transfer)]).toEqual([before, 190, true]);
});

it("rolls back a late collision without a partial table or a version bump", () => {
  installThrough(db, 17);
  db.exec("CREATE TABLE wallet_balances (id)");
  expect(() => applyMigrations(db)).toThrow();
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(17);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('wallet_transfers', 'wallet_search')").all()).toEqual([]);
});

it("never changes, replaces or deletes a recorded transfer", () => {
  reopen();
  fill();
  const before = all("wallet_transfers");
  const row = (id: number, log = 7) => `(${id}, ${BASE}, '${transfer.txHash}', ${log}, 150, 3000, 'in', '${payer}', 9)`;
  for (const sql of ["UPDATE wallet_transfers SET units = 9", "DELETE FROM wallet_transfers", `INSERT INTO wallet_transfers VALUES ${row(2)}`,
    `INSERT OR REPLACE INTO wallet_transfers VALUES ${row(2)}`, `INSERT OR REPLACE INTO wallet_transfers VALUES ${row(1, 8)}`,
    `INSERT OR IGNORE INTO wallet_transfers VALUES ${row(2)}`]) expect(() => db.exec(sql), sql).toThrow(/already recorded|immutable/);
  expect(all("wallet_transfers")).toEqual(before);
  // The same transaction can hold another transfer, and another network the same numbers.
  db.exec(`INSERT INTO wallet_transfers VALUES ${row(2, 8)}, ${row(3).replace(String(BASE), "84532")}`);
});

it("accepts possible values only", () => {
  reopen();
  const last = Number.MAX_SAFE_INTEGER;
  const check = (table: string, good: Record<string, unknown>, wrong: Record<string, unknown>[]) => {
    const add = db.prepare(`INSERT INTO ${table}(${Object.keys(good)}) VALUES (${Object.keys(good).map(key => `@${key}`)})`);
    for (const change of wrong) expect(() => add.run({ ...good, ...change }), `${table} ${Object.entries(change)}`).toThrow();
    add.run(good);
  };
  const hash = transfer.txHash;
  check("wallet_transfers", { id: 1, chain_id: BASE, tx_hash: hash, log_index: 0, block: 1, block_ms: 1, direction: "out", counterparty: payer, units: 1 }, [
    { id: 0 }, { chain_id: 1 }, { chain_id: null }, { tx_hash: hash.slice(0, 65) }, { tx_hash: `${hash}0` }, { tx_hash: hash.toUpperCase() },
    { tx_hash: `${hash.slice(0, 65)}\0` }, { log_index: -1 }, { log_index: 0.5 }, { block: 0 }, { block_ms: 0 }, { block_ms: 8.64e15 + 1 },
    { direction: "to" }, { direction: null }, { counterparty: payer.slice(0, 41) }, { counterparty: `${payer.slice(0, 41)}g` },
    { counterparty: Buffer.from(payer) }, { units: 0 }, { units: -1 }, { units: BigInt(last) + 1n }, { units: null }]);
  check("wallet_search", { chain_id: BASE, matched_block: 0, searched_block: 0 },
    [{ chain_id: 1 }, { matched_block: 1 }, { matched_block: -1 }, { searched_block: -1 }, { searched_block: BigInt(last) + 1n }, { matched_block: null }]);
  check("wallet_balances", { chain_id: BASE, block: 0, block_ms: 1, units: last, wei: "9".repeat(78), pending_in: 0, pending_out: 0, matches: 1 }, [
    { chain_id: 1 }, { block: -1 }, { block_ms: 0 }, { units: -1 }, { units: null }, { wei: "" }, { wei: "-1" }, { wei: "1.5" }, { wei: "9".repeat(79) },
    { pending_in: -1 }, { pending_out: -1 }, { pending_out: null }, { matches: 2 }, { matches: null }]);
});

it("moves the search only from where it stands, and never back to an older reading", () => {
  reopen();
  fill();
  expect(startSearch(db, BASE, 5)).toBe(false);
  const other = { ...transfer, logIndex: 8 };
  expect(recordTransfers(db, BASE, 100, 300, [other])).toBe(false);
  expect([searchedThrough(db, BASE), isRecorded(db, BASE, other)]).toEqual([190, false]);
  const before = walletBalances(db);
  expect(saveReading(db, BASE, 100, { ...reading, block: 300 })).toBe(false);
  expect(saveReading(db, BASE, 190, { ...reading, block: 199 })).toBe(false);
  expect(walletBalances(db)).toEqual(before);
  // Known transfers stay as they are when the same blocks are searched again.
  expect(recordTransfers(db, BASE, 190, 400, [{ ...transfer, units: 1 }, other])).toBe(true);
  expect(all("wallet_transfers")).toMatchObject([{ units: 5_000_000 }, { log_index: 8 }]);
  // Both are worth 10 USDC. Anything else sends the search back to the last block that was right.
  expect(saveReading(db, BASE, 400, { ...reading, block: 401 })).toBe(true);
  expect([searchedThrough(db, BASE), walletBalances(db)?.[0].records]).toEqual([190, expect.stringContaining("do not match")]);
  expect(recordTransfers(db, BASE, 190, 400, [])).toBe(true);
  expect(saveReading(db, BASE, 400, { ...reading, block: 402, units: 9_000_000, pendingIn: 1, pendingOut: 1_000_001 })).toBe(true);
  expect([searchedThrough(db, BASE), walletBalances(db)]).toMatchObject([400, [{ usdc: "9.00", records: "match the balance", notFinal: { in: "0.000001", out: "1.000001" } }]]);
});

it("shows the ten latest transfers", () => {
  reopen();
  startSearch(db, BASE, 0);
  const many = Array.from({ length: 12 }, (_, i) => ({ ...transfer, logIndex: i, block: 100 + i % 6, units: i + 1 }));
  recordTransfers(db, BASE, 0, 200, many);
  saveReading(db, BASE, 200, { ...reading, units: 78 });
  expect(walletBalances(db)?.[0].latestTransfers.map(each => each.id)).toEqual([12, 6, 11, 5, 10, 4, 9, 3, 8, 2]);
});

it("writes amounts exactly", () => {
  for (const [amount, places, text] of [[0, 6, "0.00"], [1, 6, "0.000001"], [10_000, 6, "0.01"], [12_500_000, 6, "12.50"], [1_234_567, 6, "1.234567"],
    [Number.MAX_SAFE_INTEGER, 6, "9007199254.740991"], ["1000000000000000000", 18, "1.00"], ["1", 18, "0.000000000000000001"]] as const) {
    expect(decimal(amount, places)).toBe(text);
  }
});

const damages = ["DROP TRIGGER wallet_transfer_once", "DROP TRIGGER wallet_transfer_no_update", "DROP TRIGGER wallet_transfer_no_delete",
  "DROP TABLE wallet_transfers", "DROP TABLE wallet_search", "DROP TABLE wallet_balances"];
it.each(damages)("neither starts nor saves or restores a checkpoint after: %s", async sql => {
  const state = createDatabase(file);
  getOrCreateLocalIdentity(state);
  state.close();
  const owner = await checkpointDatabase(file, copy, { backend: "local" });
  for (const each of [file, copy]) {
    const damaged = new Database(each);
    damaged.exec(sql);
    expect(() => requireWalletHistorySchema(damaged)).toThrow();
    damaged.close();
  }
  expect(() => reopen()).toThrow();
  await expect(checkpointDatabase(file, path.join(home, "next.db"), { backend: "local" })).rejects.toThrow();
  expect(() => prepareRecoveredDatabase(copy, owner)).toThrow();
});
