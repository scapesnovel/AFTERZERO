/** The wallet record in the database: every upgrade to it, its guards and what a checkpoint accepts. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { postEntry } from "../ledger/ledger.js";
import { ownWalletLabel, readOwnWallet, recordBackupTest, recordOwnWallet } from "../own-wallet/record.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { applyMigrations, createDatabase, requireWalletSchema } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { installThrough } from "./schema-fixture.js";

const address = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed"; // An example from EIP-55, nobody's wallet here.
const wallet = { address, createdMs: 1_000, testedMs: null };
const id = "01234567-1234-4567-8888-012345678901";
let home: string, file: string, copy: string, db: Database.Database;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-record-"));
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
const version = () => db.prepare("SELECT max(version) FROM schema_version").pluck().get();

it.each([13, 14, 15, 16] as const)("upgrades version %s, also from a checkpoint, with its books and without a wallet", async old => {
  installThrough(db, old);
  db.prepare("INSERT INTO identity(key, value) VALUES ('localId', ?), ('localCreatedAt', '2024-02-29T00:00:00.000Z')").run(id);
  postEntry(db, { kind: "income", entityId: "parent", reference: "job1", amountCents: 500, category: "services" });
  const entries = () => db.prepare("SELECT * FROM ledger_entries").all();
  const before = entries();
  const owner = await checkpointDatabase(file, copy, { backend: "local" });
  prepareRecoveredDatabase(copy, owner);
  for (const each of [file, copy]) {
    reopen(each);
    expect([version(), entries(), readOwnWallet(db), ownWalletLabel(db)]).toEqual([SCHEMA_VERSION, before, undefined, "none"]);
    recordOwnWallet(db, wallet);
    reopen(each);
    expect([readOwnWallet(db), ownWalletLabel(db)]).toEqual([wallet, "created, backup not tested"]);
  }
});

it("rolls back a late collision without a partial table or a version bump", () => {
  installThrough(db, 16);
  db.exec("CREATE TRIGGER own_wallet_no_delete BEFORE DELETE ON kv BEGIN SELECT 1; END");
  expect(() => applyMigrations(db)).toThrow();
  expect(version()).toBe(16);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'own_wallet'").get()).toBeUndefined();
});

it("never replaces, changes or deletes the record, and dates the backup test only once", () => {
  reopen();
  recordOwnWallet(db, wallet);
  const row = `VALUES (1, '0x${"1".repeat(40)}', 1, NULL)`;
  const refused = () => {
    const before = readOwnWallet(db);
    for (const sql of [`INSERT INTO own_wallet ${row}`, `INSERT OR REPLACE INTO own_wallet ${row}`, `INSERT OR IGNORE INTO own_wallet ${row}`,
      "UPDATE own_wallet SET address = lower(address), tested_ms = 5000", "UPDATE own_wallet SET created_ms = 2, tested_ms = 5000",
      "UPDATE own_wallet SET id = 2, tested_ms = 5000", "UPDATE own_wallet SET tested_ms = NULL", "DELETE FROM own_wallet"]) {
      expect(() => db.exec(sql), sql).toThrow();
    }
    expect(readOwnWallet(db)).toEqual(before);
  };
  refused();
  recordBackupTest(db, 2_000);
  expect([readOwnWallet(db), ownWalletLabel(db)]).toEqual([{ ...wallet, testedMs: 2_000 }, "created, backup tested"]);
  expect(() => recordBackupTest(db, 3_000)).toThrow(/immutable/);
  refused();
});

it("accepts one whole address and possible times only", () => {
  reopen();
  const last = 8_640_000_000_000_000;
  const add = db.prepare("INSERT INTO own_wallet VALUES (@id, @address, @created, @tested)");
  const good = { id: 1, address, created: 1_000, tested: null };
  for (const wrong of [{ id: 2 }, { address: address.slice(0, 41) }, { address: `${address}0` }, { address: `${address.slice(0, 41)}g` },
    { address: address.replace("0x", "0X") }, { address: `${address}\0` }, { address: Buffer.from(address) }, { address: null },
    { created: 0 }, { created: 1.5 }, { created: "soon" }, { created: null }, { created: last + 1 }, { tested: 999 }, { tested: last + 1 }]) {
    expect(() => add.run({ ...good, ...wrong }), JSON.stringify(wrong)).toThrow();
  }
  add.run({ ...good, created: last, tested: last });
  expect(readOwnWallet(db)).toEqual({ address, createdMs: last, testedMs: last });
});

it.each(["DROP TRIGGER own_wallet_once", "DROP TRIGGER own_wallet_fixed", "DROP TRIGGER own_wallet_no_delete", "DROP TABLE own_wallet"])(
  "does not start again with an empty or unprotected record: %s", sql => {
    reopen();
    db.exec(sql);
    expect(() => requireWalletSchema(db)).toThrow(/wallet record/);
    expect(() => reopen()).toThrow(/wallet record/);
  });

/** The same table and guards without the checks, as only a changed file could have them. */
function rewrite(target: Database.Database, values: string) {
  const guards = target.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'own_wallet'").pluck().all();
  target.exec(`DROP TABLE own_wallet; CREATE TABLE own_wallet (id, address, created_ms, tested_ms);
    INSERT INTO own_wallet VALUES ${values}; ${guards.join(";")}`);
}

it("reads a damaged record as an error, never as no wallet", () => {
  reopen();
  for (const values of ["(1, '0x12', 1000, NULL)", `(1, '${address}', 0, NULL)`, `(1, '${address}', 1000, 999)`,
    `(1, '${address}', 'soon', NULL)`, `(1, '${address}', 1000, NULL), (2, '${address}', 1000, NULL)`]) {
    rewrite(db, values);
    expect(() => readOwnWallet(db), values).toThrow("Invalid wallet record.");
    expect(ownWalletLabel(db)).toBe("unavailable; check local state");
  }
});

it.each(["capture", "recovery"])("a checkpoint refuses a missing guard and a damaged record at %s", async when => {
  for (const [damage, refusal] of [
    [(target: Database.Database) => { target.exec("DROP TRIGGER own_wallet_fixed"); }, /missing protections/],
    [(target: Database.Database) => rewrite(target, "(1, '0x12', 1000, NULL)"), /Invalid wallet record/],
  ] as const) {
    for (const old of [file, `${file}-wal`, `${file}-shm`, copy]) fs.rmSync(old, { force: true });
    const state = createDatabase(file);
    getOrCreateLocalIdentity(state);
    recordOwnWallet(state.raw, wallet);
    if (when === "capture") damage(state.raw);
    state.close();
    const captured = checkpointDatabase(file, copy, { backend: "local" });
    if (when === "capture") await expect(captured).rejects.toThrow(refusal);
    else {
      const owner = await captured;
      const staged = new Database(copy);
      damage(staged);
      staged.close();
      expect(() => prepareRecoveredDatabase(copy, owner)).toThrow(refusal);
    }
  }
});
