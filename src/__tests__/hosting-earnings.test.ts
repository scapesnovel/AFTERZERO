import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assessEarnings, type IncomeEvidence } from "../hosting/earnings.js";
import { acknowledgeHosting, hostingReview, recordEarnings, recordIncident } from "../hosting/review.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createBusiness, postEntry, recordHold, releaseHold } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { createDatabase } from "../state/database.js";

let db: ReturnType<typeof createDatabase>;
const day = 86_400_000, now = Date.UTC(2026, 10, 30);
const sale = { kind: "income", entityId: "parent", category: "services", reference: "work-1", amountCents: 500 } as const;
const hold = { entityId: "parent", reference: "tax", kind: "reserve", amountCents: 420 } as const;
function evidence(overrides: Partial<IncomeEvidence> = {}): IncomeEvidence {
  return {
    attestation: "settled_parent_usd", observedCashCents: 500, checkedAtMs: now,
    recurring: "confirmed", monthlyOtherCostCents: 5,
    receipts: [{ reference: "work-1", amountCents: 500, settledAtMs: now - day }], ...overrides,
  };
}
function time(days: number) { vi.mocked(Date.now).mockReturnValue(now - days * day); }

beforeEach(() => {
  db = createDatabase(":memory:");
  vi.spyOn(Date, "now").mockReturnValue(now);
  getOrCreateLocalIdentity(db);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("No requests")));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(db.raw.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.close();
});

it("does not use a verified-looking note, book income or a prior signal on its own", () => {
  postEntry(db.raw, sale);
  db.setKV("last_known_balance", "500");
  expect(assessEarnings(db.raw)).toEqual({ status: "unverified", reason: "no_evidence" });
  expect(hostingReview(db.raw).pending).toBeNull();
  const one = evidence();
  expect(assessEarnings(db.raw, one)).toMatchObject({
    status: "operator_verified_against_book", netByPeriodCents: [500, 0, 0],
    monthlySurplusCents: 0, earnedFreeCents: 500,
  });
  const original = financialReport(db.raw);
  const first = recordEarnings(db.raw, one);
  expect(first.changed).toBe(true);
  expect(first.review.pending?.reasons).toEqual([{ reason: "verified_income", observedAtMs: now - day }]);
  expect(recordEarnings(db.raw, one)).toEqual({ changed: false, review: first.review });
  acknowledgeHosting(db.raw, first.review.pending!.revision);
  expect(recordEarnings(db.raw, one)).toMatchObject({ changed: false, review: { pending: null } });
  expect(assessEarnings(db.raw)).toEqual({ status: "unverified", reason: "no_evidence" });
  expect(db.getKV("local_hosting_v1")).not.toMatch(/work-1|CashCents|receipt|attestation|Surplus/);
  expect(financialReport(db.raw)).toEqual(original);
});

it("adds new earnings to a preexisting pressure/incident state without duplicating the review", () => {
  const initial = recordIncident(db.raw, "outage", now - day).review.pending!;
  postEntry(db.raw, sale);
  const one = recordEarnings(db.raw, evidence()).review.pending!;
  expect(one.openedAtMs).toEqual(initial.openedAtMs);
  expect(one.reasons).toHaveLength(2);
  acknowledgeHosting(db.raw, one.revision);
  postEntry(db.raw, { ...sale, reference: "work-2" });
  const newer = evidence({ observedCashCents: 1000, receipts: [
    { reference: "work-2", amountCents: 500, settledAtMs: now }, ...evidence().receipts,
  ] });
  expect(recordEarnings(db.raw, newer)).toMatchObject({ changed: true,
    review: { pending: { reasons: [{ reason: "verified_income", observedAtMs: now }] } } });
  expect(recordEarnings(db.raw, evidence({ ...newer, receipts: [...newer.receipts].reverse() })).changed).toBe(false);
});

it("requires three disjoint periods and uses weak receipts against peak costs and the forecast", () => {
  const receipts = [500, 700, 600].map((amountCents, i) => {
    time(30 * i);
    const reference = `work-${i}`;
    postEntry(db.raw, { ...sale, reference, amountCents, category: i === 1 ? "sales" : "services" });
    postEntry(db.raw, { entityId: "parent", kind: "expense", reference: `cost-${i}`,
      category: "operations", amountCents: [30, 100, 20][i] });
    return { reference, amountCents, settledAtMs: Date.now() };
  });
  time(0);
  postEntry(db.raw, { entityId: "parent", kind: "capital", reference: "seed", amountCents: 1000 });
  postEntry(db.raw, { ...sale, reference: "not-verified", amountCents: 300 });
  recordHold(db.raw, hold);
  recordHold(db.raw, { ...hold, kind: "commitment", reference: "due", amountCents: 300 });
  const verified = evidence({ observedCashCents: 2950, receipts });
  db.raw.pragma("query_only = ON");
  expect(assessEarnings(db.raw, verified)).toMatchObject({
    status: "operator_verified_against_book", availableCents: 2230, netByPeriodCents: [470, 600, 580],
    committedCents: 300, reservedCents: 420, monthlySurplusCents: 400, earnedFreeCents: 930, shortfallCents: 0,
  });
  expect(assessEarnings(db.raw, { ...verified, monthlyOtherCostCents: 480 })).toMatchObject({ monthlySurplusCents: 20 });
  expect(assessEarnings(db.raw, { ...verified, monthlyOtherCostCents: null })).toMatchObject({ monthlySurplusCents: null });
  expect(assessEarnings(db.raw, { ...verified, recurring: "unconfirmed" })).toMatchObject({ monthlySurplusCents: null });
});

it("preserves capital, losses, commitments and reserves, including a shortfall", () => {
  time(100);
  postEntry(db.raw, { entityId: "parent", kind: "capital", reference: "seed", amountCents: 1000 });
  postEntry(db.raw, { entityId: "parent", kind: "expense", category: "other", reference: "old", amountCents: 100 });
  time(0);
  postEntry(db.raw, sale);
  recordHold(db.raw, hold);
  const check = () => assessEarnings(db.raw, evidence({ observedCashCents: 1400 }));
  expect(check()).toMatchObject({ earnedFreeCents: 0, availableCents: 980 });
  recordHold(db.raw, { ...hold, kind: "commitment", reference: "due", amountCents: 981 });
  expect(check()).toMatchObject({ earnedFreeCents: 0, availableCents: 0, shortfallCents: 1 });
});

it.each(["capital", "other", "child", "missing", "wrong_amount", "wrong_reference", "not_yet_recorded"])(
  "refuses %s as settled parent income", variant => {
    if (variant === "capital") postEntry(db.raw, { entityId: "parent", kind: "capital", reference: "work-1", amountCents: 500 });
    else if (variant === "other") postEntry(db.raw, { ...sale, category: "other" });
    else if (variant === "child") {
      createBusiness(db.raw, "shop");
      postEntry(db.raw, { ...sale, entityId: "shop" });
    } else if (variant !== "missing") {
      if (variant === "not_yet_recorded") time(2);
      postEntry(db.raw, { ...sale, amountCents: variant === "wrong_amount" ? 501 : 500,
        reference: variant === "wrong_reference" ? "other-sale" : sale.reference });
      time(0);
    }
    const input = evidence({ observedCashCents: financialReport(db.raw).bookCashCents });
    expect(assessEarnings(db.raw, input)).toEqual({ status: "unverified", reason: "receipt_mismatch" });
    expect(() => recordEarnings(db.raw, input)).toThrow();
    expect(hostingReview(db.raw).pending).toBeNull();
  });

it("ignores stale observations and checks holds changed since cash verification even with identical balances", () => {
  time(1);
  postEntry(db.raw, sale);
  time(0);
  const check = (checkedAtMs: number) => assessEarnings(db.raw, evidence({ checkedAtMs }));
  expect(check(now - day).status).toBe("operator_verified_against_book");
  expect(check(now + 1)).toMatchObject({ reason: "stale_or_future_evidence" });
  expect(assessEarnings(db.raw, evidence({ checkedAtMs: now - day - 1,
    receipts: [{ ...evidence().receipts[0], settledAtMs: now - day * 2 }] }))).toMatchObject({ reason: "stale_or_future_evidence" });
  recordHold(db.raw, hold);
  expect(check(now - 1)).toMatchObject({ reason: "book_changed" });
  releaseHold(db.raw, "parent", hold.reference);
  expect(check(now - 1)).toMatchObject({ reason: "book_changed" });
});

it("blocks malformed, old, inflated and double-counted evidence, including overlarge batches", () => {
  postEntry(db.raw, sale);
  const row = evidence().receipts[0];
  for (const patch of [
    { observedCashCents: 501 }, { observedCashCents: NaN }, { observedCashCents: -1 },
    { monthlyOtherCostCents: -1 }, { monthlyOtherCostCents: 0.1 }, { monthlyOtherCostCents: 2 ** 53 },
    { checkedAtMs: now + 1 }, { receipts: [row, row] }, { receipts: [] }, { receipts: Array(257).fill(row) },
    { receipts: [{ ...row, settledAtMs: now - 30 * day }] }, { receipts: [{ ...row, settledAtMs: now - 90 * day }] },
    { receipts: [{ ...row, amountCents: 501 }] }, { receipts: [{ ...row, settledAtMs: now + 1 }] },
  ]) {
    expect(assessEarnings(db.raw, evidence(patch)).status).toBe("unverified");
    expect(() => recordEarnings(db.raw, evidence(patch))).toThrow();
  }
  expect(hostingReview(db.raw).pending).toBeNull();
});

it("does not guess when the journal is inconsistent or absent", () => {
  postEntry(db.raw, sale);
  time(1);
  expect(assessEarnings(db.raw, evidence())).toMatchObject({ reason: "parent_unavailable" });
  time(0);
  db.raw.exec("DROP VIEW ledger_postings");
  expect(assessEarnings(db.raw, evidence())).toMatchObject({ reason: "parent_unavailable" });
  expect(() => recordEarnings(db.raw, evidence())).toThrow();
});
