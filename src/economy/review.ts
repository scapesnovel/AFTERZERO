/** Operator advice only. No execution interfaces, durable jobs, or ledger writes. */
import { createHash } from "node:crypto";
import type { financialReport } from "../ledger/reports.js";
import { dayNumber, MAX_CENTS, type Opportunity, type OpportunityId, type Offer } from "./discovery.js";

export interface Estimate {
  fit: "local" | "blocked" | "unknown";
  scope: "bounded" | "unclear" | "unknown";
  competition: "low" | "medium" | "high" | "unknown";
  quoteCents: number | null;
  costCents: number | null;
  minutes: number | null;
}

export type ParentCash = Pick<ReturnType<typeof financialReport>, "availableCents" | "shortfallCents">;
export interface Review extends Estimate, ParentCash {
  id: OpportunityId;
  sequence: number;
  day: string;
  evidenceVersion: string;
  basedOn: string;
}

export interface Context {
  opportunity: Opportunity;
  review: Review | null;
  asOf: string;
  cash: ParentCash;
}

const MAX_DRAFT_MINUTES = 240;
const competitionOrder = { low: 0, medium: 1, high: 2, unknown: 3 };

function validAmount(n: number | null): boolean {
  return n === null || (Number.isInteger(n) && n >= 0 && n <= MAX_CENTS);
}

/** Select exactly the allowed fields, including when reading a persisted assessment. */
export function estimateFields(input: Estimate): Estimate {
  const { fit, scope, competition, quoteCents, costCents, minutes } = input;
  if (!["local", "blocked", "unknown"].includes(fit) || !["bounded", "unclear", "unknown"].includes(scope) ||
      !["low", "medium", "high", "unknown"].includes(competition) || !validAmount(quoteCents) ||
      !validAmount(costCents) || (minutes !== null && (!Number.isInteger(minutes) || minutes < 1 || minutes > 10_080))) {
    throw new Error("Invalid operator estimate.");
  }
  return { fit, scope, competition, quoteCents, costCents, minutes };
}

function checkCash({ availableCents, shortfallCents }: ParentCash): void {
  if (!Number.isSafeInteger(availableCents) || availableCents < 0 || !Number.isSafeInteger(shortfallCents) ||
      shortfallCents < 0 || (availableCents > 0 && shortfallCents > 0)) throw new Error("Invalid parent cash snapshot.");
}

/** Optimistic concurrency marker, not a permission. Include prior terms, even on divergent restored copies. */
function revision({ opportunity: o, review, asOf, cash }: Context): string {
  checkCash(cash);
  const today = dayNumber(asOf);
  if (review) {
    checkCash(review);
    if (review.id !== o.id || !Number.isSafeInteger(review.sequence) || review.sequence < 1 ||
        dayNumber(review.day) > today || !/^[a-f0-9]{64}$/.test(review.evidenceVersion) ||
        !/^[a-f0-9]{64}$/.test(review.basedOn)) throw new Error("Invalid prior review.");
  }
  const prior = review && [review.basedOn, review.sequence, review.day, review.evidenceVersion,
    review.availableCents, review.shortfallCents, estimateFields(review)];
  const snapshot = [o.id, o.evidenceVersion, asOf, cash.availableCents, cash.shortfallCents, prior];
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

export function assess(context: Context, basedOn: string, input: Estimate): Review {
  if (revision(context) !== basedOn) throw new Error("Stale revision. List again before reviewing.");
  const { opportunity, review, asOf, cash } = context;
  return {
    ...estimateFields(input), id: opportunity.id, day: asOf, sequence: (review?.sequence ?? 0) + 1,
    evidenceVersion: opportunity.evidenceVersion, basedOn,
    availableCents: cash.availableCents, shortfallCents: cash.shortfallCents,
  };
}

/** A quote is a scenario, not expected income. Invalidate it when evidence changes or the review ages. */
export function evaluate(context: Context) {
  const { opportunity: o, review: r, asOf, cash } = context;
  const version = revision(context);
  const reasons: string[] = [];
  if (o.demand === "stale") reasons.push("need_recent_evidence");
  if (!o.requestOrigins) reasons.push("need_purchase_request");
  if (o.ceilingCents === null) reasons.push("need_request_budget");
  if (cash.shortfallCents) reasons.push("parent_shortfall");
  let quoteIfSoldCents: number | null = null;
  let surplusIfSoldCents: number | null = null;
  if (!r) reasons.push("need_operator_review");
  else if (r.evidenceVersion !== o.evidenceVersion) reasons.push("evidence_changed");
  else if (dayNumber(asOf) - dayNumber(r.day) >= 7) reasons.push("review_expired");
  else {
    if (r.fit !== "local") reasons.push(r.fit === "blocked" ? "not_local" : "need_feasibility");
    if (r.scope !== "bounded") reasons.push("need_bounded_scope");
    if (r.competition === "unknown") reasons.push("need_competition_estimate");
    if (r.minutes === null) reasons.push("need_effort");
    else if (r.minutes > MAX_DRAFT_MINUTES) reasons.push("prototype_too_large");
    if (r.quoteCents === null) reasons.push("need_quote");
    else if (o.ceilingCents !== null) {
      quoteIfSoldCents = Math.min(r.quoteCents, o.ceilingCents);
      if (r.quoteCents > o.ceilingCents) reasons.push("quote_over_budget");
    }
    if (r.costCents === null) reasons.push("need_cash_cost");
    else {
      if (r.costCents > 0) reasons.push("cash_required");
      if (r.costCents > cash.availableCents) reasons.push("insufficient_available_cash");
      if (quoteIfSoldCents !== null) {
        surplusIfSoldCents = quoteIfSoldCents - r.costCents;
        if (surplusIfSoldCents <= 0) reasons.push("no_positive_surplus");
      }
    }
  }
  return { ...o, asOf, cash, review: r, revision: version, quoteIfSoldCents, surplusIfSoldCents,
    canDraft: reasons.length === 0, reasons };
}

type Evaluation = ReturnType<typeof evaluate>;
const strength = { repeated: 4, single: 3, problem: 2, idea: 1, stale: 0 };

/** Eligibility, demand, competition, then conditional cents per minute. No conversion assumptions. */
export function rank(rows: readonly Evaluation[]): Evaluation[] {
  return [...rows].sort((a, b) => {
    const demand = Number(b.canDraft) - Number(a.canDraft) || strength[b.demand] - strength[a.demand] ||
      b.requestOrigins - a.requestOrigins || b.pricedOrigins - a.pricedOrigins;
    if (demand) return demand;
    if (a.canDraft && b.canDraft) {
      const left = a.review!, right = b.review!;
      // Valid drafts cap amounts at nine digits and effort at 240, so products remain exact.
      const economics = competitionOrder[left.competition] - competitionOrder[right.competition] ||
        b.surplusIfSoldCents! * left.minutes! - a.surplusIfSoldCents! * right.minutes!;
      if (economics) return economics;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

const prototypes: Record<Offer, { deliverable: string; milestones: string[]; acceptance: string[] }> = {
  cleanup: {
    deliverable: "Normalized synthetic CSV and a duplicate exception report",
    milestones: ["Define a row key and date format", "Normalize a copy and separate duplicates", "Reconcile row counts"],
    acceptance: ["Every input row is retained or accounted for once", "A second pass changes no normalized row"],
  },
  report: {
    deliverable: "Offline table of monthly totals and changes for synthetic transactions",
    milestones: ["Define two fixture periods", "Group amounts by month", "Compare totals and differences by hand"],
    acceptance: ["Column totals match the fixture sum", "An empty period is identified and no rate divides by zero"],
  },
  form: {
    deliverable: "Local-only intake form mockup with validation on fictional records",
    milestones: ["Specify required fields", "Sketch valid and invalid states", "Check keyboard and offline behavior"],
    acceptance: ["Missing fields have visible labels and errors", "No submission, network requests or storage"],
  },
};

/** Re-evaluate, even if the caller previously saw a positive recommendation. */
export function draft(context: Context, expected: string) {
  const advice = evaluate(context);
  if (advice.revision !== expected) throw new Error("Stale revision. List again before planning.");
  if (!advice.canDraft) throw new Error(`No draft: ${advice.reasons.join(", ")}.`);
  return {
    kind: "offline-draft" as const, advice, maxMinutes: advice.review!.minutes!, maxSpendCents: 0,
    limits: "Synthetic inputs only. Stop at the time limit or any external dependency. Operator review only.",
    ...structuredClone(prototypes[advice.offer]),
  };
}
