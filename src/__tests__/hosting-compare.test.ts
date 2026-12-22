import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { compareHosting, type Needs, type Offer } from "../hosting/compare.js";
import type { IncomeEvidence } from "../hosting/earnings.js";
import { acknowledgeHosting, hostingReview, recordEarnings, recordIncident } from "../hosting/review.js";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { postEntry, recordHold } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";

const now = Date.UTC(2026, 11, 1), day = 86_400_000;
const needs: Needs = { checkedAtMs: now, memoryMiB: 1024, diskMiB: 4096, maxOutageMinutes: 60,
  monthlyLossCents: 400, freeSearchComplete: true };
const free: Offer = {
  id: "free", checkedAtMs: now, coveredThroughMs: now + 90 * day, access: "none", eligible: true,
  permitted: true, continuous: true, privateLocalStorage: true, independentRestore: true,
  memoryMiB: 1024, diskMiB: 4096, outageMinutes: 60, hostCents: 0, backupCents: 0,
  transferCents: 0, moveCents: 0, monthlyBenefitCents: null,
};
const current: Offer = { ...free, id: "current", memoryMiB: 512, monthlyBenefitCents: 0 };
const small: Offer = { ...free, id: "small", diskMiB: 4095 };
const paid: Offer = { ...free, id: "paid", hostCents: 150, backupCents: 40, transferCents: 10,
  moveCents: 30, monthlyBenefitCents: 300 };
let db: ReturnType<typeof createDatabase>;
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Must remain offline")));
  db = createDatabase(":memory:");
  getOrCreateLocalIdentity(db);
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  expect(db.raw.prepare("SELECT 1 FROM approvals").get()).toBeUndefined();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  db.close();
});

function book(): IncomeEvidence {
  const receipts = [2, 34, 74].map(age => {
    const reference = `deposit-${age}`, amountCents = 500, settledAtMs = now - age * day;
    vi.mocked(Date.now).mockReturnValue(settledAtMs);
    postEntry(db.raw, { kind: "income", category: "services", entityId: "parent", reference, amountCents });
    return { reference, amountCents, settledAtMs };
  });
  vi.mocked(Date.now).mockReturnValue(now);
  return { attestation: "settled_parent_usd", checkedAtMs: now, observedCashCents: 1500, monthlyOtherCostCents: 50,
    recurring: "confirmed", receipts };
}

function compare(alternatives: Offer[], income?: IncomeEvidence, host: Offer = current, workload: Needs = needs) {
  return compareHosting(db.raw, { needs: workload, current: host, alternatives, income });
}

it("keeps an adequate free host even with money and a larger alternative", () => {
  expect(compare([{ ...free, memoryMiB: 8192 }, paid], book(), { ...current, memoryMiB: 1024 })).toMatchObject({
    decision: "stay", proposedId: "current", reasons: ["adequate_free_host"],
  });
});

it("picks a fitting free option over larger paid or card offers with no income or setup", () => {
  expect(compare([paid, { ...free, id: "card", access: "card", outageMinutes: 1 }, free])).toMatchObject({
    decision: "review_free", proposedId: "free", verificationOnly: ["card"], current: { gaps: ["memory"] },
    review: { policy: { migrationAuthorized: false, spendLimitCents: 0 } }, earnings: { reason: "no_evidence" },
  });
});

it("recognizes known expiring terms and demands a complete current comparison", () => {
  const good = { ...current, memoryMiB: 1024 };
  expect(compare([free], undefined, { ...good, coveredThroughMs: now + day }).decision).toBe("review_free");
  expect(compare([free], undefined, { ...good, coveredThroughMs: null }).decision).toBe("defer");
  expect(compare([free], undefined, { ...good, outageMinutes: 61 }).decision).toBe("review_free");
  expect(compare([free], undefined, { ...good, backupCents: 1 }).decision).toBe("review_free");
  expect(compare([free], undefined, { ...good, checkedAtMs: now - 7 * day }).decision).toBe("stay");
});

it.each(["card", "hold"] as const)("lists a free %s check separately, neither selects it nor jumps to paid", access => {
  const result = compare([{ ...free, access }, small, paid], book());
  expect(result).toMatchObject({ decision: "defer", proposedId: null, verificationOnly: ["free"] });
  expect(result.reasons).toContain("review_card_or_hold_separately");
});

it.each(["card", "hold", "deposit", "unknown"] as const)("refuses %s access for a paid move", access => {
  expect(compare([small, { ...paid, access }], book()).decision).toBe("defer");
});

it("rejects a deposit even if the advertised plan is otherwise free", () => {
  const result = compare([{ ...free, access: "deposit" }]);
  expect(result).toMatchObject({ decision: "defer", verificationOnly: [], alternatives: [{ category: "excluded" }] });
});

it.each(["eligible", "permitted", "continuous", "privateLocalStorage", "independentRestore"] as const)(
  "requires known and true %s", key => {
    for (const value of [null, false]) expect(compare([{ ...free, [key]: value }]).decision).toBe("defer");
  });

it.each(["hostCents", "backupCents", "transferCents", "moveCents"] as const)(
  "never treats unknown %s as zero or bypasses free checks", key => {
    const uncertain = { ...free, [key]: null };
    expect(compare([uncertain, small, paid], book())).toMatchObject({ decision: "defer", proposedId: null });
    expect(compare([{ ...free, [key]: 1 }])).toMatchObject({ decision: "defer", alternatives: [{ category: "paid" }] });
    expect(compare([free], undefined, { ...current, [key]: key === "moveCents" ? 0 : null }).decision)
      .toBe(key === "moveCents" ? "review_free" : "defer");
  });

it("orders acceptable free improvements deterministically without inventing a benefit", () => {
  const offers = [free, { ...free, id: "low", outageMinutes: 3 }, { ...free, id: "larger", memoryMiB: 4000 },
    { ...free, id: "a", outageMinutes: 3 }];
  expect(compare(offers).proposedId).toBe("a");
  expect(compare(offers)).toEqual(compare([...offers].reverse()));
});

it("does not accept a book balance, one receipt, stale cash or a past verified reminder as ongoing funds", () => {
  const money = book();
  recordEarnings(db.raw, money);
  for (const income of [undefined, { ...money, receipts: money.receipts.slice(0, 1) },
    { ...money, observedCashCents: 1600 }, { ...money, checkedAtMs: now - day - 1 },
    { ...money, monthlyOtherCostCents: null }, { ...money, recurring: "unconfirmed" as const }]) {
    expect(compare([small, paid], income)).toMatchObject({ decision: "defer", proposedId: null });
  }
});

it("requires a measured gap, explicit review of free alternatives, current prices, net gain and repeatable surplus", () => {
  const income = book();
  for (const alternatives of [[paid], [small, { ...paid, coveredThroughMs: now + 90 * day - 1 }],
    [small, { ...paid, monthlyBenefitCents: 210 }], [small, { ...paid, monthlyBenefitCents: null }],
    [small, { ...paid, monthlyBenefitCents: 401 }], [small, { ...paid, checkedAtMs: now + 1 }],
    [small, { ...paid, checkedAtMs: now - 7 * day - 1 }], [small, { ...paid, memoryMiB: 1023 }]]) {
    expect(compare(alternatives, income).decision).toBe("defer");
  }
  for (const patch of [{ freeSearchComplete: false }, { monthlyLossCents: null }, { checkedAtMs: now + 1 },
    { checkedAtMs: now - 7 * day - 1 }, { diskMiB: null }]) {
    expect(compare([small, paid], income, current, { ...needs, ...patch }).decision).toBe("defer");
  }
  expect(compare([small, paid], { ...income, monthlyOtherCostCents: 301 }).reasons)
    .toContain("insufficient_recurring_surplus");
  expect(compare([small, paid], { ...income, monthlyOtherCostCents: 300 }).decision).toBe("review_paid");
});

it("requires measurements after the latest operational signal, including after acknowledgment", () => {
  const money = book();
  const incident = recordIncident(db.raw, "terms_changed", now);
  const old = { ...current, checkedAtMs: now - 1 };
  expect(compare([small, paid], money, old).reasons).toContain("recheck_after_signal");
  acknowledgeHosting(db.raw, incident.review.pending!.revision);
  expect(compare([small, paid], money, old).decision).toBe("defer");
  expect(compare([small, { ...paid, checkedAtMs: now - 1 }], money).decision).toBe("defer");
  expect(compare([small, paid], money).decision).toBe("review_paid");
});

it("covers the exact 90-day total plus an operating month, never the next protected cent", () => {
  const money = book();
  const hold = { kind: "reserve", entityId: "parent", reference: "safety", amountCents: 320 } as const;
  recordHold(db.raw, hold);
  recordHold(db.raw, { ...hold, kind: "commitment", reference: "due", amountCents: 500 });
  expect(compare([paid, small], money)).toMatchObject({
    decision: "review_paid", proposedId: "paid", earnings: { earnedFreeCents: 680, monthlySurplusCents: 450 },
    alternatives: [{ id: "paid", paidBlockers: [], marginCents: 270, cost: { monthlyCents: 200, horizonCents: 630 } },
      { id: "small", gaps: ["disk"] }],
  });
  recordHold(db.raw, { ...hold, reference: "one-more", amountCents: 1 });
  expect(compare([paid, small], money).reasons).toContain("insufficient_free_earnings");
  recordHold(db.raw, { ...hold, reference: "short", amountCents: 680 });
  expect(compare([paid, small], money).reasons).toContain("uncovered_obligations");
});

it("requires coverage to recommend keeping an existing paid host and avoids an unnecessary move", () => {
  const host = { ...current, memoryMiB: 1024, hostCents: 90 };
  expect(compare([small, paid], undefined, host).decision).toBe("defer");
  expect(compare([small, paid], book(), host)).toMatchObject({ decision: "stay", proposedId: "current" });
});

it("ranks paid options by checked gain, with no model call, book change or acknowledgment", () => {
  const money = book();
  recordIncident(db.raw, "outage", now);
  const before = hostingReview(db.raw), balances = financialReport(db.raw);
  db.raw.pragma("query_only = ON");
  const options = [paid, { ...paid, id: "winner", hostCents: 160, monthlyBenefitCents: 330 }, small];
  const result = compare(options, money);
  expect(result.proposedId).toBe("winner");
  expect(result).toEqual(compare(options.reverse(), money));
  expect(JSON.stringify(result)).not.toMatch(/deposit-2|deposit-34|deposit-74/);
  expect(hostingReview(db.raw)).toEqual(before);
  expect(financialReport(db.raw)).toEqual(balances);
});

it("refuses duplicates, injected IDs, negative, fractional and oversized cost fields or batches", () => {
  for (const alternatives of [[current], [free, free], [{ ...free, id: "check now" }], [{ ...free, backupCents: -1 }],
    [{ ...free, moveCents: 0.1 }], [{ ...free, hostCents: Number.MAX_SAFE_INTEGER }],
    Array.from({ length: 33 }, (_, i) => ({ ...free, id: `candidate${i}` }))]) {
    expect(() => compare(alternatives)).toThrow();
  }
});
