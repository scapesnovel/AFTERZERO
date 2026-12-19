import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import {
  createBusiness, EXPENSE_CATEGORIES, INCOME_CATEGORIES, postEntry, type JournalEntry,
} from "../ledger/ledger.js";
import type { AutomatonDatabase } from "../types.js";

let db: AutomatonDatabase;
const sale = { entityId: "parent", kind: "income", reference: "receipt-1", category: "sales", amountCents: 101 } as const;
const expense = { ...sale, kind: "expense", category: "operations" } as const;
const count = () => db.raw.prepare("SELECT count(*) FROM ledger_entries").pluck().get();

beforeEach(() => { db = createDatabase(":memory:"); });
afterEach(() => { vi.restoreAllMocks(); db.close(); });

describe("entity accounting", () => {
  it("separates the parent's books, business accounts and references", () => {
    expect(createBusiness(db.raw, "studio_1")).toEqual({ entityId: "studio_1", created: true });
    expect(createBusiness(db.raw, "studio_1").created).toBe(false);
    expect(db.raw.prepare("SELECT parent_id FROM ledger_entities WHERE id = 'studio_1'").pluck().get()).toBe("parent");
    const chart = db.raw.prepare("SELECT code FROM ledger_accounts WHERE entity_id = ? ORDER BY code").pluck();
    expect(chart.all("studio_1")).toEqual(chart.all("parent"));
    postEntry(db.raw, sale);
    postEntry(db.raw, { ...expense, entityId: "studio_1" });
    expect(count()).toBe(2);
    expect(db.raw.prepare("SELECT entity_id, side FROM ledger_postings WHERE account = 'cash' ORDER BY entity_id").all())
      .toEqual([{ entity_id: "parent", side: "debit" }, { entity_id: "studio_1", side: "credit" }]);
  });

  it("does not create an entity implicitly, or permit a second parent", () => {
    expect(() => createBusiness(db.raw, "parent")).toThrow();
    expect(() => postEntry(db.raw, { ...sale, entityId: "new" })).toThrow(/Unknown/);
    expect(db.raw.prepare("SELECT id FROM ledger_entities").pluck().all()).toEqual(["parent"]);
    for (const id of ["  ", "studio\n", "#", "CAPS", "a".repeat(41)]) {
      expect(() => createBusiness(db.raw, id)).toThrow(/Invalid/);
    }
  });

  it("rolls back incomplete creation and refuses to repair an existing broken chart", () => {
    db.raw.exec(`CREATE TRIGGER skip_account BEFORE INSERT ON ledger_accounts WHEN NEW.code = 'cash'
      BEGIN SELECT RAISE(IGNORE); END`);
    expect(() => createBusiness(db.raw, "studio")).toThrow(/Incomplete/);
    expect(db.raw.prepare("SELECT id FROM ledger_entities").pluck().all()).toEqual(["parent"]);
    db.raw.exec("DELETE FROM ledger_accounts WHERE code = 'expense:other'");
    expect(() => postEntry(db.raw, sale)).toThrow(/Incomplete/);
    expect(count()).toBe(0);
  });
});

describe("balanced journal", () => {
  it("constructs every supported pair, including capital distinct from earnings", () => {
    const { entityId, amountCents } = sale;
    postEntry(db.raw, { entityId, reference: "opening", kind: "capital", amountCents });
    for (const category of INCOME_CATEGORIES) postEntry(db.raw, { ...sale, category, reference: `in.${category}` });
    for (const category of EXPENSE_CATEGORIES) postEntry(db.raw, { ...expense, category, reference: `out.${category}` });
    expect(db.raw.prepare("SELECT debit, credit FROM ledger_entries ORDER BY rowid").all()).toEqual([
      { debit: "cash", credit: "capital" },
      ...INCOME_CATEGORIES.map((name) => ({ debit: "cash", credit: `income:${name}` })),
      ...EXPENSE_CATEGORIES.map((name) => ({ debit: `expense:${name}`, credit: "cash" })),
    ]);
    expect(db.raw.prepare("SELECT side, sum(amount_cents) AS cents FROM ledger_postings GROUP BY side ORDER BY side").all())
      .toEqual([{ side: "credit", cents: 808 }, { side: "debit", cents: 808 }]);
    for (const table of ["transactions", "spend_tracking", "inference_costs"]) {
      expect(db.raw.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  });

  it("returns the original timestamp on retry and rejects altered facts", () => {
    const time = vi.spyOn(Date, "now").mockReturnValue(100);
    const first = postEntry(db.raw, sale);
    expect(first).toEqual({ entityId: "parent", reference: "receipt-1", created: true, recordedAtMs: 100 });
    time.mockReturnValue(500);
    expect(postEntry(db.raw, sale)).toEqual({ ...first, created: false });
    for (const change of [expense, { ...sale, category: "services" as const }, { ...sale, amountCents: 102 }]) {
      expect(() => postEntry(db.raw, change)).toThrow(/conflicts/);
    }
    expect(count()).toBe(1);
  });

  it.each([0, -1, 2.4, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, "1", true, null])(
    "rejects bad money %# without coercion", (amountCents) => {
      expect(() => postEntry(db.raw, { ...sale, amountCents } as JournalEntry)).toThrow();
      expect(count()).toBe(0);
    },
  );

  it("rejects invalid categories, kinds and malformed identifiers", () => {
    for (const patch of [{ category: "inference" }, { category: undefined }, { kind: "interest" },
      { kind: "capital" }, { reference: "one two" }, { reference: ["fake"] }, { reference: "a".repeat(65) },
      { entityId: ["parent"] }]) {
      expect(() => postEntry(db.raw, { ...sale, ...patch } as JournalEntry)).toThrow(/Invalid/);
    }
    expect(count()).toBe(0);
  });

  it("rolls back a posting that makes gross totals unsafe, without affecting another business", () => {
    createBusiness(db.raw, "shop");
    postEntry(db.raw, { ...sale, amountCents: Number.MAX_SAFE_INTEGER });
    expect(() => postEntry(db.raw, { ...expense, reference: "next", amountCents: 1 })).toThrow(/safe whole/);
    expect(count()).toBe(1);
    expect(postEntry(db.raw, { ...sale, entityId: "shop" }).created).toBe(true);
  });

  it("never acknowledges an ignored insertion and participates in an outer rollback", () => {
    db.raw.exec("CREATE TRIGGER ignore_entry BEFORE INSERT ON ledger_entries BEGIN SELECT RAISE(IGNORE); END");
    expect(() => postEntry(db.raw, sale)).toThrow(/not stored/);
    db.raw.exec("DROP TRIGGER ignore_entry");
    expect(() => db.raw.transaction(() => {
      postEntry(db.raw, sale);
      throw new Error("fixture rollback");
    })()).toThrow(/fixture rollback/);
    expect(count()).toBe(0);
  });

  it("shares retry protection across independent connections and a database reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "journal-"));
    const file = join(dir, "books.db");
    const first = createDatabase(file);
    const second = createDatabase(file);
    try {
      expect(postEntry(first.raw, sale).created).toBe(true);
      expect(postEntry(second.raw, sale).created).toBe(false);
      expect(() => postEntry(second.raw, expense)).toThrow(/conflicts/);
      first.close();
      second.close();
      const reopened = createDatabase(file);
      try {
        expect(postEntry(reopened.raw, sale).created).toBe(false);
        expect(reopened.raw.prepare("SELECT count(*) FROM ledger_entries").pluck().get()).toBe(1);
      } finally {
        reopened.close();
      }
    } finally {
      if (first.raw.open) first.close();
      if (second.raw.open) second.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
