import { expect, it } from "vitest";
import { CSV_HEADER, discover, parseObservations } from "../economy/discovery.js";
import { assess, draft, evaluate, rank, type Context, type Estimate } from "../economy/review.js";

const day = "2026-12-21";
const input: Estimate = { fit: "local", scope: "bounded", competition: "low",
  quoteCents: 500, costCents: 0, minutes: 60 };
function context(need = "totals", evidence = "request,700", repeated = false): Context {
  const line = `o0001,r000001,${day},services,${need},${evidence}`;
  const csv = [CSV_HEADER, line];
  if (repeated) csv.push(line.replace("o0001,r000001", "o0002,r000002"));
  const [opportunity] = discover(parseObservations(csv.join("\n"), day), day);
  return { opportunity, review: null, asOf: day, cash: { availableCents: 0, shortfallCents: 0 } };
}
function reviewed(changes: Partial<Estimate> = {}, c = context()): Context {
  return { ...c, review: assess(c, evaluate(c).revision, { ...input, ...changes }) };
}
function refused(c: Context, reason: string) {
  const row = evaluate(c);
  expect(row.canDraft).toBe(false);
  expect(row.reasons).toContain(reason);
  expect(() => draft(c, row.revision)).toThrow(reason);
}

it("requires an explicit operator review, actual request, and a stated budget", () => {
  refused(context(), "need_operator_review");
  for (const signal of ["idea,", "problem,"]) refused(reviewed({}, context("trends", signal)), "need_purchase_request");
  const unpriced = reviewed({}, context("trends", "request,"));
  refused(unpriced, "need_request_budget");
  expect(evaluate(unpriced)).toMatchObject({ quoteIfSoldCents: null, surplusIfSoldCents: null });
  refused(reviewed({}, context("trends", "request,0")), "no_positive_surplus");
});

const blocked: [Partial<Estimate>, string][] = [
  [{ fit: "blocked" }, "not_local"], [{ fit: "unknown" }, "need_feasibility"],
  [{ competition: "unknown" }, "need_competition_estimate"], [{ scope: "unclear" }, "need_bounded_scope"],
  [{ scope: "unknown" }, "need_bounded_scope"], [{ minutes: null }, "need_effort"],
  [{ minutes: 241 }, "prototype_too_large"], [{ quoteCents: null }, "need_quote"],
  [{ costCents: null }, "need_cash_cost"], [{ quoteCents: 0 }, "no_positive_surplus"],
  [{ quoteCents: 701 }, "quote_over_budget"], [{ costCents: 1 }, "cash_required"],
];
it.each(blocked)("blocks an unsuitable estimate %#", (patch, reason) => refused(reviewed(patch), reason));

it("never substitutes zero for unknown or sums budgets, and shows the conservative downside", () => {
  expect(evaluate(reviewed({ costCents: null })).surplusIfSoldCents).toBeNull();
  expect(evaluate(reviewed({ quoteCents: null })).surplusIfSoldCents).toBeNull();
  const c = reviewed({ quoteCents: 900, costCents: 800 }, context("trends", "request,700", true));
  expect(evaluate(c)).toMatchObject({ quoteIfSoldCents: 700, surplusIfSoldCents: -100 });
  refused(c, "no_positive_surplus");
  refused(c, "insufficient_available_cash");
  c.cash.availableCents = 900;
  expect(evaluate(c).reasons).not.toContain("insufficient_available_cash");
  refused(c, "cash_required");
  c.cash = { shortfallCents: 1, availableCents: 0 };
  refused(reviewed({}, c), "parent_shortfall");
});

it("invalidates outdated assumptions, including evidence edits invisible to the counts", () => {
  const c = reviewed();
  expect(evaluate({ ...c, asOf: "2026-12-27" }).canDraft).toBe(true);
  const old = { ...c, asOf: "2026-12-28" };
  refused(old, "review_expired");
  expect(evaluate(old).surplusIfSoldCents).toBeNull();
  const changed = { ...c, opportunity: context("trends").opportunity };
  refused(changed, "evidence_changed");
  expect(evaluate(reviewed({}, changed)).canDraft).toBe(true);
  const stale = discover(parseObservations(CSV_HEADER + "\no0001,r000001,2026-11-21,services,totals,request,700", day), day)[0];
  refused(reviewed({}, { ...c, opportunity: stale }), "need_recent_evidence");
});

it("rejects a stale list or plan after another decision, a new day, changed cash or changed evidence", () => {
  const c = reviewed();
  const version = evaluate(c).revision;
  const next = reviewed({}, c);
  expect(next.review).toMatchObject({ sequence: 2, basedOn: version });
  for (const latest of [next, { ...c, asOf: "2026-12-22" }, { ...c, cash: { ...c.cash, availableCents: 1 } },
    { ...c, opportunity: context("trends").opportunity }, reviewed({ minutes: 45 })]) {
    expect(() => assess(latest, version, input)).toThrow(/stale/i);
    expect(() => draft(latest, version)).toThrow(/stale/i);
  }
});

it("refuses invalid clocks, mismatched IDs and impossible book snapshots", () => {
  const c = reviewed();
  expect(() => evaluate({ ...c, asOf: "2026-12-20" })).toThrow();
  expect(() => evaluate({ ...c, opportunity: context("intake").opportunity })).toThrow();
  for (const value of [-1, 0.1, NaN, Infinity, 1e18]) {
    expect(() => evaluate({ ...c, cash: { availableCents: value, shortfallCents: 0 } })).toThrow();
  }
  expect(() => evaluate({ ...c, cash: { availableCents: 1, shortfallCents: 1 } })).toThrow();
});

it("rejects malformed estimates even before storage", () => {
  for (const patch of [{ fit: "external" }, { scope: "open" }, { competition: "guess" },
    { quoteCents: -1 }, { quoteCents: 1.1 }, { quoteCents: 1e9 }, { costCents: NaN },
    { costCents: -1 }, { minutes: 0 }, { minutes: 10081 }, { minutes: 6.5 }]) {
    expect(() => reviewed(patch as Partial<Estimate>)).toThrow(/estimate/);
  }
});

it.each(["duplicates", "intake", "totals"])("keeps the %s prototype local, bounded and non-executable", need => {
  const c = reviewed({ minutes: 240 }, context(need));
  const plan = draft(c, evaluate(c).revision);
  expect(plan).toMatchObject({ kind: "offline-draft", maxSpendCents: 0, maxMinutes: 240,
    advice: { surplusIfSoldCents: 500, reasons: [], canDraft: true } });
  expect(plan.deliverable.length).toBeGreaterThan(10);
  expect(plan.acceptance.length).toBeGreaterThan(1);
  expect(plan.milestones.length).toBeGreaterThan(1);
  expect(plan.limits).toContain("Synthetic");
  plan.milestones.length = 0;
  expect(draft(c, evaluate(c).revision).milestones).not.toHaveLength(0);
});

it("ranks eligible leads first, then evidence, competition, conditional return per minute and stable ID", () => {
  const a = evaluate(reviewed({}, context("duplicates")));
  const b = evaluate(reviewed({}, context("intake")));
  const preferred = evaluate(reviewed({ minutes: 30, quoteCents: 300 }, context("totals")));
  const contested = evaluate(reviewed({ competition: "high", minutes: 1 }, context("totals")));
  const repeated = evaluate(reviewed({ competition: "high" }, context("intake", "request,700", true)));
  const blocked = evaluate(context("totals", "request,700", true));
  const ordered = [repeated, preferred, a, b, contested, blocked];
  const reversed = [...ordered].reverse();
  expect(rank(reversed)).toEqual(ordered);
  expect(reversed[0]).toBe(blocked);
});
