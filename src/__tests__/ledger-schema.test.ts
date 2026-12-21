import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import * as schema from "../state/schema.js";

let dir: string;
let file: string;
let db: Database.Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ledger-schema-"));
  file = join(dir, "state.db");
});
afterEach(() => {
  if (db?.open) db.close();
  rmSync(dir, { recursive: true, force: true });
});

// Construct the shipped schema rather than merely relabelling an upgraded database.
function previousVersion() {
  const old = new Database(file);
  try {
    old.exec(schema.CREATE_TABLES);
    for (const [i, migration] of [
      schema.MIGRATION_V2, schema.MIGRATION_V3,
      [schema.MIGRATION_V4, schema.MIGRATION_V4_ALTER, schema.MIGRATION_V4_ALTER2,
        schema.MIGRATION_V4_ALTER_INBOX_STATUS, schema.MIGRATION_V4_ALTER_INBOX_RETRY,
        schema.MIGRATION_V4_ALTER_INBOX_MAX_RETRIES].join("\n"),
      schema.MIGRATION_V5, schema.MIGRATION_V6, schema.MIGRATION_V7, schema.MIGRATION_V8,
      schema.MIGRATION_V9 + schema.MIGRATION_V9_ALTER_CHILDREN_ROLE,
      schema.MIGRATION_V10, schema.MIGRATION_V11,
    ].entries()) {
      old.exec(migration);
      old.prepare("INSERT INTO schema_version(version) VALUES (?)").run(i + 2);
    }
    old.exec(`
      INSERT INTO transactions (id, type, amount_cents) VALUES ('legacy', 'transfer', 500);
      INSERT INTO spend_tracking (id, tool_name, amount_cents, category, window_hour, window_day)
        VALUES ('existing', 'transfer_credits', 500, 'transfer', '2026-01-01T01', '2026-01-01');
      INSERT INTO identity (key, value) VALUES ('createdAt', 'preserved');
    `);
  } finally {
    old.close();
  }
}

function assertChart() {
  expect(db.prepare("SELECT max(version) AS v FROM schema_version").get()).toEqual({ v: schema.SCHEMA_VERSION });
  expect(db.prepare("SELECT * FROM ledger_entities").all()).toEqual([{ id: "parent", parent_id: null }]);
  expect(db.prepare("SELECT code FROM ledger_accounts ORDER BY code").pluck().all()).toEqual([
    "capital", "cash", "expense:inference", "expense:infrastructure", "expense:operations",
    "expense:other", "income:other", "income:sales", "income:services",
  ]);
  expect(db.prepare("SELECT * FROM ledger_entries").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM ledger_holds").all()).toEqual([]);
  expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(db.pragma("foreign_key_check")).toEqual([]);
}

it("initializes zero books on first open and does not reseed on restart", () => {
  db = createDatabase(file).raw;
  assertChart();
  db.close();
  db = createDatabase(file).raw;
  assertChart();
});

it("upgrades real v11 tables exactly once without treating earlier records as business cash", () => {
  previousVersion();
  db = createDatabase(file).raw;
  assertChart();
  db.close();
  db = createDatabase(file).raw;
  assertChart();
  for (const table of ["transactions", "spend_tracking"]) {
    expect(db.prepare(`SELECT amount_cents FROM ${table}`).pluck().all()).toEqual([500]);
  }
  expect(db.prepare("SELECT value FROM identity WHERE key = 'createdAt'").pluck().get()).toBe("preserved");
});

it("does not stamp v12 or leave partial tables behind when a later statement fails", () => {
  previousVersion();
  db = new Database(file);
  db.exec("CREATE TABLE ledger_entries (unrelated TEXT); INSERT INTO ledger_entries VALUES ('keep');");
  db.close();
  expect(() => createDatabase(file)).toThrow(/ledger_entries/);
  db = new Database(file);
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(11);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'ledger_*'").pluck().all())
    .toEqual(["ledger_entries"]);
  expect(db.prepare("SELECT unrelated FROM ledger_entries").pluck().get()).toBe("keep");
});

describe("journal invariants", () => {
  beforeEach(() => {
    db = createDatabase(":memory:").raw;
    db.exec("INSERT INTO ledger_entities VALUES ('studio', 'parent')");
  });

  function post(ref: string, amount: number, debit = "cash", credit = "income:services", entity = "studio") {
    return db.prepare(`INSERT INTO ledger_entries
      (entity_id, reference, debit, credit, amount_cents, recorded_at_ms) VALUES (?, ?, ?, ?, ?, 100)`)
      .run(entity, ref, debit, credit, amount);
  }

  it("allows only direct businesses and requires both accounts on the selected entity", () => {
    for (const id of ["", "é", "two words", "x\0y", "-start", "a".repeat(41)]) {
      expect(() => db.prepare("INSERT INTO ledger_entities VALUES (?, 'parent')").run(id)).toThrow();
    }
    expect(() => db.exec("INSERT INTO ledger_entities VALUES ('no_parent', NULL)")).toThrow();
    expect(() => db.exec("INSERT INTO ledger_entities VALUES ('nested', 'studio')")).toThrow();
    db.exec("DELETE FROM ledger_accounts WHERE entity_id = 'studio' AND code = 'cash'");
    expect(() => post("id1", 10)).toThrow(/FOREIGN KEY/);
    expect(() => post("id1", 10, "cash", "income:sales", "parent")).not.toThrow();
  });

  it("projects two equal legs, preserving the journal across updates, deletions and replacements", () => {
    post("sale", 500);
    expect(db.prepare("SELECT account, side, amount_cents FROM ledger_postings ORDER BY side").all()).toEqual([
      { account: "income:services", side: "credit", amount_cents: 500 },
      { account: "cash", side: "debit", amount_cents: 500 },
    ]);
    expect(() => db.exec("UPDATE ledger_entries SET amount_cents = 1")).toThrow();
    expect(() => db.exec("DELETE FROM ledger_entries")).toThrow();
    expect(() => db.exec("INSERT OR REPLACE INTO ledger_entries SELECT * FROM ledger_entries")).toThrow();
    expect(db.prepare("SELECT amount_cents FROM ledger_entries").pluck().all()).toEqual([500]);
  });

  it("refuses malformed references, non-cent amounts and unsupported pairs even through raw SQL", () => {
    for (const ref of ["", " ", "a\0b", "a".repeat(65), "a/b", "€"]) expect(() => post(ref, 100)).toThrow();
    for (const bad of [0, -1, 2.5, Number.NaN, Infinity, 2 ** 53]) expect(() => post("x", bad)).toThrow();
    for (const pair of [["cash", "cash"], ["cash", "income:unknown"], ["income:sales", "cash"],
      ["expense:other", "capital"], ["cash", "expense:inference"]]) {
      expect(() => post("x", 1, pair[0], pair[1])).toThrow();
    }
    expect(db.prepare("SELECT * FROM ledger_postings").all()).toEqual([]);
  });

  it("accepts one matching expense and bars rewrites, wrong amounts, release and double settlement", () => {
    db.exec("INSERT INTO ledger_holds VALUES ('studio', 'due', 'commitment', 20, 50, NULL)");
    const pay = db.prepare(`INSERT INTO ledger_entries VALUES
      ('studio', ?, 'expense:infrastructure', 'cash', ?, 60, 'due')`);
    expect(() => pay.run("under", 19)).toThrow();
    expect(() => db.exec("UPDATE ledger_holds SET amount_cents = 10")).toThrow();
    expect(db.prepare("SELECT reference FROM ledger_open_holds").pluck().get()).toBe("due");
    pay.run("paid", 20);
    expect(() => pay.run("twice", 20)).toThrow();
    expect(() => db.exec("UPDATE ledger_holds SET released_at_ms = 80")).toThrow();
    expect(() => db.exec("DELETE FROM ledger_holds")).toThrow();
    expect(() => db.exec("INSERT OR REPLACE INTO ledger_holds SELECT * FROM ledger_holds")).toThrow();
    expect(db.prepare("SELECT * FROM ledger_open_holds").all()).toEqual([]);
  });
});
