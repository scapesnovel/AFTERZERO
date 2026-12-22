/** Read-only, human-reviewed comparison of coded observations. No provider catalog or execution. */
import type Database from "better-sqlite3";
import { assessEarnings, type IncomeEvidence } from "./earnings.js";
import { hostingReview } from "./review.js";

const DAY = 86_400_000;
const PERIODS = 3;
export const MAX_OFFERS = 32;
export const ACCESS = ["none", "card", "hold", "deposit", "unknown"] as const;
type Amount = number | null;
type Fact = boolean | null;
export interface Needs {
  checkedAtMs: Amount;
  memoryMiB: Amount;
  diskMiB: Amount;
  maxOutageMinutes: Amount;
  monthlyLossCents: Amount;
  freeSearchComplete: boolean;
}
export interface Offer {
  id: string;
  checkedAtMs: Amount;
  coveredThroughMs: Amount;
  access: typeof ACCESS[number];
  eligible: Fact;
  permitted: Fact;
  continuous: Fact;
  privateLocalStorage: Fact;
  independentRestore: Fact;
  memoryMiB: Amount;
  diskMiB: Amount;
  outageMinutes: Amount;
  hostCents: Amount;
  backupCents: Amount;
  transferCents: Amount;
  moveCents: Amount;
  monthlyBenefitCents: Amount;
}
export interface Comparison {
  needs: Needs;
  current: Offer;
  alternatives: readonly Offer[];
  income?: IncomeEvidence;
}

function requireValid(ok: boolean): asserts ok {
  if (!ok) throw new Error("Invalid hosting comparison. Check coded fields and unique plan IDs.");
}
function number(value: Amount, max = 999_999_999, min = 0) {
  requireValid(value === null || (Number.isSafeInteger(value) && value >= min && value <= max));
}
function validate({ needs, current, alternatives }: Comparison) {
  requireValid(Array.isArray(alternatives) && alternatives.length <= MAX_OFFERS);
  number(needs.checkedAtMs, Number.MAX_SAFE_INTEGER);
  number(needs.memoryMiB, 999_999_999, 1);
  number(needs.diskMiB, 999_999_999, 1);
  number(needs.maxOutageMinutes, 43_200);
  number(needs.monthlyLossCents);
  requireValid(typeof needs.freeSearchComplete === "boolean");
  const ids = new Set<string>();
  for (const o of [current, ...alternatives]) {
    requireValid(typeof o.id === "string" && /^[a-z][a-z0-9_-]{0,23}$/.test(o.id) && !ids.has(o.id));
    ids.add(o.id);
    requireValid(ACCESS.includes(o.access));
    for (const fact of [o.eligible, o.permitted, o.continuous, o.privateLocalStorage, o.independentRestore]) {
      requireValid(fact === null || typeof fact === "boolean");
    }
    number(o.checkedAtMs, Number.MAX_SAFE_INTEGER);
    number(o.coveredThroughMs, Number.MAX_SAFE_INTEGER);
    number(o.outageMinutes, 43_200);
    for (const n of [o.memoryMiB, o.diskMiB, o.hostCents, o.backupCents, o.transferCents,
      o.moveCents, o.monthlyBenefitCents]) number(n);
  }
  requireValid(current.moveCents === 0 && current.monthlyBenefitCents === 0);
}

function costs(o: Offer) {
  const { hostCents, backupCents, transferCents, moveCents } = o;
  if (hostCents === null || backupCents === null || transferCents === null || moveCents === null) return null;
  // Inputs limited to nine digits, including benefit. All derived cents fit exactly.
  const monthlyCents = hostCents + backupCents + transferCents;
  return { hostCents, backupCents, transferCents, monthlyCents, moveCents, horizonCents: PERIODS * monthlyCents + moveCents };
}
function recent(at: Amount, now: number) {
  return at !== null && at <= now && now - at <= 7 * DAY;
}
function inspect(o: Offer, needs: Needs, now: number, lastSignal: number | null) {
  const missing: string[] = [], gaps: string[] = [];
  if (!recent(o.checkedAtMs, now) || (lastSignal !== null && (o.checkedAtMs === null || o.checkedAtMs < lastSignal))) {
    missing.push("refresh_offer");
  }
  if (o.coveredThroughMs === null) missing.push("unknown_coverage");
  else if (o.coveredThroughMs < now + PERIODS * 30 * DAY) gaps.push("coverage_under_90_days");
  if (o.access === "unknown") missing.push("unknown_access");
  function test(value: Fact, name: string) {
    if (value === null) missing.push(`unknown_${name}`);
    else if (!value) gaps.push(name);
  }
  test(o.eligible, "eligibility");
  test(o.permitted, "permission");
  test(o.continuous, "always_on");
  test(o.privateLocalStorage, "private_local_storage");
  test(o.independentRestore, "independent_restore");
  test(o.memoryMiB === null || needs.memoryMiB === null ? null : o.memoryMiB >= needs.memoryMiB, "memory");
  test(o.diskMiB === null || needs.diskMiB === null ? null : o.diskMiB >= needs.diskMiB, "disk");
  test(o.outageMinutes === null || needs.maxOutageMinutes === null ? null :
    o.outageMinutes <= needs.maxOutageMinutes, "reliability");
  const cost = costs(o);
  if (!cost) missing.push("unknown_total_cost");
  const free = cost?.horizonCents === 0;
  const category = !cost || o.access === "unknown" ? "unknown" : o.access === "none" ? (free ? "free" : "paid") :
    free && (o.access === "card" || o.access === "hold") ? "verification_only" : "excluded";
  const fits = missing.length === 0 && gaps.length === 0;
  return { id: o.id, category, access: o.access, cost, gaps, missing, fits, outageMinutes: o.outageMinutes,
    memoryMiB: o.memoryMiB, diskMiB: o.diskMiB, monthlyBenefitCents: o.monthlyBenefitCents };
}

type Checked = ReturnType<typeof inspect>;
type Earnings = ReturnType<typeof assessEarnings>;
function affordability(row: Checked, money: Earnings): string[] {
  if (!row.cost) return ["unknown_total_cost"];
  if (money.status === "unverified") return [money.reason];
  const blockers: string[] = [];
  if (money.shortfallCents) blockers.push("uncovered_obligations");
  if (money.monthlySurplusCents === null) blockers.push("unconfirmed_surplus");
  else if (!money.monthlySurplusCents || money.monthlySurplusCents < row.cost.monthlyCents) {
    blockers.push("insufficient_recurring_surplus");
  }
  // Leave a full month of other operations available even after the full horizon and move.
  if (money.otherCostCents === null || money.earnedFreeCents - money.otherCostCents < row.cost.horizonCents) {
    blockers.push("insufficient_free_earnings");
  }
  return blockers;
}

function byId(a: Checked, b: Checked) { return a.id < b.id ? -1 : a.id > b.id ? 1 : 0; }
function freeOrder(a: Checked, b: Checked) {
  // Only for fully measured, fitting options. Never let an unknown win a tie.
  return a.outageMinutes! - b.outageMinutes! || b.memoryMiB! - a.memoryMiB! || b.diskMiB! - a.diskMiB! || byId(a, b);
}

/** Read the review and all financial history in one snapshot. Comparisons never acknowledge it. */
export function compareHosting(db: Database.Database, input: Comparison) {
  validate(input);
  return db.transaction(() => {
    const review = hostingReview(db);
    const earnings = assessEarnings(db, input.income);
    const now = Date.now();
    const { needs } = input;
    const current = inspect(input.current, needs, now, review.lastOperationalSignalMs);
    const rows = input.alternatives.map(o => inspect(o, needs, now, review.lastOperationalSignalMs)).sort(byId);
    const free = rows.filter(row => row.fits && row.category === "free").sort(freeOrder);
    const verificationOnly = rows.filter(row => row.fits && row.category === "verification_only").map(row => row.id);
    const blockers: string[] = [];
    if (!recent(needs.checkedAtMs, now) || needs.memoryMiB === null || needs.diskMiB === null ||
        needs.maxOutageMinutes === null) blockers.push("refresh_workload");
    if (current.missing.length) blockers.push("incomplete_current_host");
    if (review.lastOperationalSignalMs !== null && (needs.checkedAtMs === null ||
        input.current.checkedAtMs === null || Math.min(needs.checkedAtMs, input.current.checkedAtMs) < review.lastOperationalSignalMs)) {
      blockers.push("recheck_after_signal");
    }
    // Partial coverage can justify a free improvement, never an assumption of future income.
    const paidBarriers = [...blockers];
    if (!needs.freeSearchComplete || !rows.some(r => r.category === "free" && !r.missing.length) ||
        rows.some(r => r.missing.length)) paidBarriers.push("incomplete_free_comparison");
    if (free.length) paidBarriers.push("eligible_free_alternative");
    if (verificationOnly.length) paidBarriers.push("review_card_or_hold_separately");
    if (current.fits && current.category === "free") paidBarriers.push("adequate_free_host");

    const alternatives = rows.map(row => {
      if (row.category !== "paid") return { ...row, paidBlockers: [], marginCents: null };
      const paidBlockers = [...paidBarriers, ...affordability(row, earnings)];
      if (!row.fits) paidBlockers.push("unproven_fit");
      if (!current.gaps.length) paidBlockers.push("no_measured_need");
      const benefit = row.monthlyBenefitCents;
      const marginCents = benefit === null || needs.monthlyLossCents === null || benefit > needs.monthlyLossCents
        ? null : PERIODS * benefit - row.cost!.horizonCents;
      if (marginCents === null || marginCents <= 0) paidBlockers.push("unproven_net_benefit");
      return { ...row, paidBlockers, marginCents };
    });
    const paid = alternatives.filter(r => r.category === "paid" && r.paidBlockers.length === 0)
      .sort((a, b) => b.marginCents! - a.marginCents! || a.cost!.horizonCents - b.cost!.horizonCents || byId(a, b));
    const result = (decision: "stay" | "review_free" | "review_paid" | "defer", id: string | null, reasons: string[]) => ({
      kind: "offline-hosting-comparison" as const, asOfMs: now, horizonDays: PERIODS * 30,
      decision, proposedId: id, reasons, review, current, alternatives, verificationOnly, earnings,
      limit: "Operator-supplied evidence, not provider or bank verification. No renewal, signup, card use, payment or move authorized.",
    });
    if (blockers.length) return result("defer", null, blockers);
    if (current.fits && current.category === "free") return result("stay", current.id, ["adequate_free_host"]);
    if (free.length) return result("review_free", free[0].id, ["eligible_free_improvement"]);
    if (current.fits && current.category === "paid") {
      const hold = [...paidBarriers, ...affordability(current, earnings)];
      return hold.length ? result("defer", null, hold) : result("stay", current.id, ["adequate_covered_host"]);
    }
    if (paid.length) return result("review_paid", paid[0].id, ["measured_gain_and_verified_surplus"]);
    return result("defer", null, [...new Set(["no_justified_move", ...paidBarriers, ...alternatives.flatMap(r => r.paidBlockers)])]);
  })();
}
