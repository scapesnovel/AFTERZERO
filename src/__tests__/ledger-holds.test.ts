import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { createBusiness, postEntry, recordHold, releaseHold, type Hold, type JournalEntry } from "../ledger/ledger.js";
import type { AutomatonDatabase } from "../types.js";

let db: AutomatonDatabase;
const due = { entityId: "parent", kind: "commitment", reference: "hosting", amountCents: 450 } as const;
const reserve = { ...due, kind: "reserve", reference: "safety" } as const;
const expense = {
  entityId: "parent", kind: "expense", category: "infrastructure", reference: "invoice-1", amountCents: 450,
} as const;
const settled = { ...expense, commitmentRef: due.reference };
const open = () => db.raw.prepare("SELECT reference FROM ledger_open_holds ORDER BY reference").pluck().all();
const entries = () => db.raw.prepare("SELECT reference FROM ledger_entries ORDER BY reference").pluck().all();

beforeEach(() => { db = createDatabase(":memory:"); });
afterEach(() => { vi.restoreAllMocks(); db.close(); });

it("tracks holds independently from posted amounts, including a matching journal reference", () => {
  const time = vi.spyOn(Date, "now").mockReturnValue(100);
  const first = recordHold(db.raw, due);
  expect(first).toEqual({ entityId: "parent", reference: "hosting", recordedAtMs: 100, created: true });
  time.mockReturnValue(200);
  expect(recordHold(db.raw, due)).toEqual({ ...first, created: false });
  recordHold(db.raw, reserve);
  expect(open()).toEqual(["hosting", "safety"]);
  expect(entries()).toEqual([]);
  postEntry(db.raw, { ...expense, reference: "hosting" });
  expect(open()).toEqual(["hosting", "safety"]);
  expect(entries()).toEqual(["hosting"]);
});

it.each([reserve, due])("releases $kind once and preserves its history", (hold) => {
  const time = vi.spyOn(Date, "now").mockReturnValue(100);
  recordHold(db.raw, hold);
  const release = releaseHold(db.raw, "parent", hold.reference);
  expect(release).toMatchObject({ changed: true, releasedAtMs: 100 });
  time.mockReturnValue(200);
  expect(releaseHold(db.raw, "parent", hold.reference)).toEqual({ ...release, changed: false });
  expect(recordHold(db.raw, hold).created).toBe(false);
  expect(open()).toEqual([]);
  expect(entries()).toEqual([]);
  expect(db.raw.prepare("SELECT count(*) FROM ledger_holds").pluck().get()).toBe(1);
});

it("settles an existing commitment only once; its expense is the posted amount", () => {
  recordHold(db.raw, due);
  recordHold(db.raw, reserve);
  const first = postEntry(db.raw, settled);
  expect(postEntry(db.raw, settled)).toEqual({ ...first, created: false });
  expect(() => postEntry(db.raw, expense)).toThrow(/conflicts/);
  expect(() => postEntry(db.raw, { ...settled, commitmentRef: "else" })).toThrow(/conflicts/);
  expect(() => postEntry(db.raw, { ...settled, reference: "again" })).toThrow(/open commitment/);
  expect(() => releaseHold(db.raw, "parent", "hosting")).toThrow(/open hold/);
  expect(recordHold(db.raw, due).created).toBe(false);
  expect(open()).toEqual(["safety"]);
  expect(entries()).toEqual(["invoice-1"]);
  expect(db.raw.prepare("SELECT sum(amount_cents) FROM ledger_postings WHERE side = 'credit'").pluck().get()).toBe(450);
});

it("rejects missing, partial, excessive, released and reserve settlements without changes", () => {
  expect(() => postEntry(db.raw, settled)).toThrow();
  recordHold(db.raw, due);
  recordHold(db.raw, reserve);
  for (const patch of [{ amountCents: 449 }, { amountCents: 451 }, { commitmentRef: "safety" },
    { commitmentRef: null }, { commitmentRef: "" }, { kind: "income", category: "sales" }]) {
    expect(() => postEntry(db.raw, { ...settled, ...patch } as JournalEntry)).toThrow();
  }
  expect(open()).toEqual(["hosting", "safety"]);
  releaseHold(db.raw, "parent", "hosting");
  expect(() => postEntry(db.raw, settled)).toThrow();
  expect(entries()).toEqual([]);
});

it("does not release or settle a different entity's commitment", () => {
  createBusiness(db.raw, "shop");
  recordHold(db.raw, due);
  expect(() => releaseHold(db.raw, "shop", due.reference)).toThrow(/Unknown/);
  expect(() => postEntry(db.raw, { ...settled, entityId: "shop" })).toThrow();
  recordHold(db.raw, { ...due, entityId: "shop" });
  postEntry(db.raw, { ...settled, entityId: "shop" });
  expect(db.raw.prepare("SELECT entity_id FROM ledger_open_holds").pluck().all()).toEqual(["parent"]);
});

it("rejects conflicting amounts and kinds even after cancellation", () => {
  recordHold(db.raw, due);
  expect(() => recordHold(db.raw, { ...due, amountCents: 2 })).toThrow(/conflicts/);
  releaseHold(db.raw, "parent", due.reference);
  expect(() => recordHold(db.raw, { ...due, kind: "reserve" })).toThrow(/conflicts/);
});

it("validates the request before writing", () => {
  for (const patch of [{ amountCents: 0 }, { amountCents: 2.5 }, { amountCents: "3" },
    { kind: "deposit" }, { entityId: "unknown" }, { reference: "bad input" }]) {
    expect(() => recordHold(db.raw, { ...due, ...patch } as Hold)).toThrow();
  }
  expect(() => releaseHold(db.raw, "parent", "bad input")).toThrow();
  expect(open()).toEqual([]);
});

it("restores a commitment when the expense would overflow gross postings", () => {
  postEntry(db.raw, { entityId: "parent", kind: "capital", reference: "cash", amountCents: Number.MAX_SAFE_INTEGER });
  recordHold(db.raw, due);
  expect(() => postEntry(db.raw, settled)).toThrow(/safe whole/);
  expect(open()).toEqual(["hosting"]);
  expect(entries()).toEqual(["cash"]);
});

it("rejects unsafe total holds and uncovered shortfall in either write order", () => {
  const big = { ...reserve, amountCents: Number.MAX_SAFE_INTEGER };
  recordHold(db.raw, big);
  expect(() => recordHold(db.raw, due)).toThrow(/safe whole/);
  expect(() => postEntry(db.raw, expense)).toThrow(/safe whole/);
  releaseHold(db.raw, "parent", "safety");
  postEntry(db.raw, expense);
  expect(() => recordHold(db.raw, { ...big, reference: "large" })).toThrow(/safe whole/);
  expect(open()).toEqual([]);
  expect(entries()).toEqual(["invoice-1"]);
});

it("never acknowledges ignored hold writes or releases", () => {
  db.raw.exec("CREATE TRIGGER skip BEFORE INSERT ON ledger_holds BEGIN SELECT RAISE(IGNORE); END");
  expect(() => recordHold(db.raw, due)).toThrow(/not stored/);
  db.raw.exec("DROP TRIGGER skip");
  recordHold(db.raw, due);
  db.raw.exec("CREATE TRIGGER skip BEFORE UPDATE ON ledger_holds BEGIN SELECT RAISE(IGNORE); END");
  expect(() => releaseHold(db.raw, "parent", "hosting")).toThrow(/not released/);
  expect(open()).toEqual(["hosting"]);
});
