import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { createBusiness, postEntry, recordHold, releaseHold } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import type { AutomatonDatabase } from "../types.js";

let db: AutomatonDatabase;
const now = Date.UTC(2026, 3, 1);
const thirtyDays = 30 * 86_400_000;
const sale = { kind: "income", entityId: "parent", category: "sales", amountCents: 5_000, reference: "sale1" } as const;
const bill = { ...sale, kind: "expense", category: "inference", amountCents: 300, reference: "cost1" } as const;
const due = { entityId: "parent", kind: "commitment", reference: "due", amountCents: 300 } as const;
const reserve = { ...due, kind: "reserve", reference: "reserve", amountCents: 500 } as const;
const capital = { entityId: "parent", kind: "capital", reference: "opening", amountCents: 1_000 } as const;

beforeEach(() => {
  db = createDatabase(":memory:");
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => { vi.restoreAllMocks(); db.close(); });

it("reads zero without inventing funding, verification or burn from old operational data", () => {
  db.raw.exec(`
    INSERT INTO transactions (id, type, amount_cents, balance_after_cents) VALUES ('legacy', 'transfer', 120, 4000);
    INSERT INTO spend_tracking (id, tool_name, amount_cents, category, window_hour, window_day)
      VALUES ('expense', 'transfer_credits', 120, 'transfer', 'fixture', 'fixture');
    INSERT INTO inference_costs (id, session_id, model, provider, cost_cents, tier, task_type)
      VALUES ('inference', 'session', 'test', 'mock', 10, 'high', 'agent_turn');
  `);
  db.setKV("credit_balance", "900");
  db.raw.pragma("query_only = ON");
  const report = financialReport(db.raw);
  expect(report).toMatchObject({
    entityId: "parent", currency: "USD", basis: "cash", asOfMs: now,
    bookCashCents: 0, capitalCents: 0, revenueCents: 0, expenseCents: 0, profitCents: 0,
    committedCents: 0, reservedCents: 0, availableCents: 0, shortfallCents: 0,
    reconciliation: { balanced: true, debitCents: 0, creditCents: 0, entryCount: 0, cash: { status: "unchecked" } },
    runway: { status: "no_recorded_burn", days: null },
  });
  expect(financialReport(db.raw, "parent", 0).reconciliation.cash.status).toBe("match");
});

it("reconciles a worked example and distinguishes capital, revenue, profit and spendable cash", () => {
  postEntry(db.raw, capital);
  postEntry(db.raw, sale);
  postEntry(db.raw, { ...sale, category: "services", amountCents: 100, reference: "service" });
  postEntry(db.raw, bill);
  postEntry(db.raw, { ...bill, category: "infrastructure", amountCents: 301, reference: "hosting" });
  recordHold(db.raw, reserve);
  recordHold(db.raw, due);
  const r = financialReport(db.raw, "parent", 5_499);
  expect(r).toMatchObject({
    revenueCents: 5_100, expenseCents: 601, profitCents: 4_499, capitalCents: 1_000, bookCashCents: 5_499,
    committedCents: 300, reservedCents: 500, availableCents: 4_699, shortfallCents: 0,
    reconciliation: { balanced: true, debitCents: 6_701, creditCents: 6_701, entryCount: 5,
      cash: { status: "match", differenceCents: 0, observedCents: 5_499 } },
    runway: { windowDays: 30, windowExpenseCents: 601, dailyBurnCents: 601 / 30, status: "estimated", days: 234 },
  });
  expect(r.incomeByCategoryCents).toEqual({ sales: 5_000, services: 100, other: 0 });
  expect(r.expenseByCategoryCents).toEqual({ operations: 0, inference: 300, infrastructure: 301, other: 0 });
  expect(JSON.stringify(r)).not.toMatch(/sale1|cost1|opening|due/);
});

it("compares independently observed book cash, not spendable cash, without changing the journal", () => {
  postEntry(db.raw, sale);
  recordHold(db.raw, reserve);
  const mismatch = financialReport(db.raw, "parent", 4_500);
  expect(mismatch.reconciliation.balanced).toBe(true);
  expect(mismatch.reconciliation.cash).toEqual({ status: "mismatch", observedCents: 4_500, differenceCents: -500 });
  expect(financialReport(db.raw, "parent", 5_100).reconciliation.cash).toMatchObject({ differenceCents: 100 });
  expect(financialReport(db.raw).reconciliation.cash).toEqual({ status: "unchecked" });
  expect(financialReport(db.raw).bookCashCents).toBe(5_000);
  expect(() => financialReport(db.raw, "parent", 1.5)).toThrow();
  expect(() => financialReport(db.raw, "parent", -Number.MAX_SAFE_INTEGER)).toThrow();
});

it("does not count a settled obligation twice or a released reserve as income", () => {
  postEntry(db.raw, capital);
  recordHold(db.raw, due);
  recordHold(db.raw, reserve);
  expect(financialReport(db.raw)).toMatchObject({ profitCents: 0, availableCents: 200, runway: { days: null } });
  postEntry(db.raw, { ...bill, commitmentRef: due.reference });
  expect(financialReport(db.raw)).toMatchObject({
    profitCents: -300, bookCashCents: 700, availableCents: 200, committedCents: 0, runway: { days: 20 },
  });
  releaseHold(db.raw, "parent", "reserve");
  expect(financialReport(db.raw)).toMatchObject({ revenueCents: 0, availableCents: 700, runway: { days: 70 } });
});

it("preserves deficits even with zero capital and isolates each business", () => {
  createBusiness(db.raw, "shop");
  postEntry(db.raw, { ...sale, entityId: "shop" });
  recordHold(db.raw, { ...reserve, entityId: "shop" });
  postEntry(db.raw, bill);
  recordHold(db.raw, due);
  expect(financialReport(db.raw, "parent", -300)).toMatchObject({
    bookCashCents: -300, profitCents: -300, shortfallCents: 600, availableCents: 0,
    runway: { days: 0 }, reconciliation: { cash: { status: "match" } },
  });
  expect(financialReport(db.raw, "shop")).toMatchObject({
    bookCashCents: 5_000, profitCents: 5_000, committedCents: 0, availableCents: 4_500,
    shortfallCents: 0, runway: { status: "no_recorded_burn" },
  });
  expect(() => financialReport(db.raw, "missing")).toThrow(/Unknown/);
});

it("uses exactly the semi-open trailing 30-day expense window and keeps lifetime P&L", () => {
  vi.mocked(Date.now).mockReturnValue(now - thirtyDays);
  postEntry(db.raw, sale);
  postEntry(db.raw, { ...bill, reference: "boundary" });
  vi.mocked(Date.now).mockReturnValue(now - thirtyDays + 1);
  postEntry(db.raw, { ...bill, reference: "inside" });
  vi.mocked(Date.now).mockReturnValue(now);
  postEntry(db.raw, bill);
  expect(financialReport(db.raw)).toMatchObject({
    revenueCents: 5_000, expenseCents: 900, profitCents: 4_100, runway: { windowExpenseCents: 600, days: 205 },
  });
  vi.mocked(Date.now).mockReturnValue(now + thirtyDays);
  expect(financialReport(db.raw)).toMatchObject({ expenseCents: 900, runway: { windowExpenseCents: 0, days: null } });
});

describe("refuse misleading financial reports", () => {
  it("flags clock regression on an expense or a hold release", () => {
    postEntry(db.raw, bill);
    vi.mocked(Date.now).mockReturnValue(now - 1);
    expect(() => financialReport(db.raw)).toThrow(/reconcile/);
    vi.mocked(Date.now).mockReturnValue(now);
    recordHold(db.raw, due);
    vi.mocked(Date.now).mockReturnValue(now + 1);
    releaseHold(db.raw, "parent", due.reference);
    vi.mocked(Date.now).mockReturnValue(now);
    expect(() => financialReport(db.raw)).toThrow(/reconcile/);
  });

  it("detects a damaged chart rather than reporting zero", () => {
    db.raw.exec("DELETE FROM ledger_accounts WHERE code = 'cash'");
    expect(() => financialReport(db.raw)).toThrow(/chart/);
  });

  it.each(["WHERE side = 'debit'", "WHERE 0"])("detects missing projected legs: %s", (filter) => {
    postEntry(db.raw, sale);
    db.raw.exec(`DROP VIEW ledger_postings;
      CREATE VIEW ledger_postings AS SELECT entity_id, reference, debit AS account, 'debit' AS side, amount_cents
      FROM ledger_entries ${filter}`);
    expect(() => financialReport(db.raw)).toThrow(/reconcile/);
  });

  it("refuses unsafe gross database sums even when net cash is small", () => {
    db.raw.exec(`INSERT INTO ledger_entries VALUES
      ('parent', 'a', 'cash', 'capital', 9007199254740991, 100, NULL),
      ('parent', 'b', 'expense:other', 'cash', 9007199254740991, 100, NULL)`);
    expect(() => financialReport(db.raw)).toThrow(/safe whole/);
  });
});
