/** Closed codes for economic comparison, not listings, jobs, permissions or execution. */
import { MAX_CENTS, MAX_ROWS } from "../discovery.js";

export const EARN_HEADER = "origin,ref,observed,skill,evidence,scope,rights,access,payout,gross_cents,upfront_cents,balance_cents,fee_bps,fees_cents,minimum_cents,minutes,delay_minutes,due";
export const EARN_BYTES = 65_536;
const MINUTE = 60_000;
const MAX_AGE = 7 * 1440 * MINUTE;

// A match must be to the specific narrow exercise, not to a generic profession.
const exercises = {
  cleanup: "E2 retail CSV normalization and duplicate exceptions",
  conversion: "Fixed-schema tabular catalog to JSON",
  comparison: "Keyed price list additions, removals and changes",
  inventory: "Stock position, reorder and shortage exceptions",
  report: "Monthly sales and returns reconciliation",
  automation: "Local rule-based ticket routing and duplicate handling",
  page: "Single static catalog page without scripts or external assets",
} as const;
const aliases = {
  dedupe: "cleanup", convert: "conversion", diff: "comparison", stock: "inventory",
  reporting: "report", routing: "automation", static: "page",
} as const satisfies Record<string, keyof typeof exercises>;
const gaps = new Set([
  "form", "spreadsheet", "dashboard", "research", "documentation", "editing", "translation",
  "transcription", "design", "accessibility", "testing", "coding", "integration", "support",
  "bookkeeping", "extraction", "presentation", "other", "unknown",
]);

function invalid(): never { throw new Error("Invalid coded earning batch. Check the header, limits and fields."); }

function profile(code: string) {
  const skill = Object.hasOwn(aliases, code) ? aliases[code as keyof typeof aliases] : code;
  if (Object.hasOwn(exercises, skill)) return { skill, exercise: exercises[skill as keyof typeof exercises] };
  // Stable opaque codes preserve distinct unnamed skills without admitting arbitrary text.
  if (!gaps.has(skill) && !/^k[0-9]{4}$/.test(skill)) invalid();
  return { skill, exercise: null };
}

function choice<T extends string>(field: string, ...values: T[]) {
  return field === "unknown" ? field : values.find(v => v === field) ?? invalid();
}

function amount(field: string, max = MAX_CENTS, min = 0) {
  if (field === "unknown") return null;
  if (!/^(0|[1-9][0-9]{0,8})$/.test(field)) invalid();
  const n = Number(field);
  if (n < min || n > max) invalid();
  return n;
}

function instant(field: string) {
  if (!/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z$/.test(field)) invalid();
  const time = Date.parse(field);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== field.slice(0, -1) + ":00.000Z") invalid();
  return time;
}

function decode(line: string) {
  const fields = line.split(",");
  if (fields.length !== 18) invalid();
  const [origin, ref, observed, code, evidence, scope, rights, access, payout, gross, upfront,
    balance, bps, fees, minimum, minutes, delay, due] = fields;
  if (!/^o[0-9]{4}$/.test(origin) || !/^r[0-9]{6}$/.test(ref)) invalid();
  if (observed !== "unknown") instant(observed);
  if (due !== "open" && due !== "unknown") instant(due);
  return {
    origin, ref, observed, code, ...profile(code),
    evidence: choice(evidence, "funded", "terms", "request", "lead", "closed"),
    scope: choice(scope, "match", "broader", "unclear"), rights: choice(rights, "clear", "denied"),
    access: choice(access, "ready", "blocked"), payout: choice(payout, "verified", "blocked"),
    grossCents: amount(gross), upfrontCents: amount(upfront), balanceCents: amount(balance),
    feeBps: amount(bps, 10_000), feesCents: amount(fees), minimumCents: amount(minimum),
    minutes: amount(minutes, 525_600, 1), delayMinutes: amount(delay, 525_600), due,
  };
}

type Request = ReturnType<typeof decode>;

// Blockers double as an operator checklist. No missing amount or waiting time defaults to zero.
const checks = {
  prohibited: "Do not pursue prohibited work or use denied material.",
  closed: "Do not pursue a closed request.",
  past_due: "Do not pursue an expired request.",
  need_observation: "Check when the request and terms were observed.",
  future: "Check the observation clock.",
  stale: "Reconfirm the request and terms before comparing it.",
  need_terms: "Require an actual request with written amount and acceptance terms.",
  need_rights: "Verify lawful source, use, client, AI and data rights.",
  need_access: "Check permitted access and prerequisites without creating an account.",
  need_payout: "Verify an eligible payment route and usable withdrawal.",
  need_scope: "Bound the deliverable and match the exact exercise, including acceptance tests.",
  skill_gap: "Define and independently check an offline example before claiming this skill.",
  need_price: "Verify the gross amount, not a budget ceiling.",
  need_cash_terms: "Check upfront costs and required balances separately.",
  cash_required: "Keep for review; only a genuine no-upfront-cost route qualifies.",
  balance_required: "Check for a route with no required balance or deposit.",
  need_fees: "Establish all deductions including withdrawal, FX and processing.",
  no_surplus: "Check for a smaller scope or positive net terms.",
  need_minimum: "Verify the withdrawal floor after deductions.",
  below_minimum: "Do not rely on a second win to unlock the payout.",
  need_effort: "Estimate all work including review, overhead and verification.",
  need_delay: "Establish time to usable funds including approval, holds and transfer.",
  need_deadline: "Verify the completion cutoff or confirm no deadline.",
  too_late: "The work cannot finish by the cutoff even if started first.",
} as const;

function inspect(row: Request, now: number) {
  const { observed, grossCents: gross, feeBps, feesCents, upfrontCents, minutes, delayMinutes, due } = row;
  const ageMs = observed === "unknown" ? null : now - instant(observed);
  const deadlineMinutes = due === "open" || due === "unknown" ? null : Math.floor((instant(due) - now) / MINUTE);
  // Nine-digit cents * 10,000 is safe. Round a fractional fee cent against us.
  const percentageCents = gross === null || feeBps === null ? null : Math.ceil(gross * feeBps / 10_000);
  const afterFeesCents = percentageCents === null || feesCents === null ? null : gross! - percentageCents - feesCents;
  const netIfPaidCents = afterFeesCents === null || upfrontCents === null ? null : afterFeesCents - upfrontCents;
  const ifFirstMinutes = minutes === null || delayMinutes === null ? null : minutes + delayMinutes;
  const reasons: (keyof typeof checks)[] = [];
  if (row.rights === "denied") reasons.push("prohibited");
  if (row.evidence === "closed") reasons.push("closed");
  if (deadlineMinutes !== null && deadlineMinutes <= 0) reasons.push("past_due");
  if (ageMs === null) reasons.push("need_observation");
  else if (ageMs < 0) reasons.push("future");
  else if (ageMs >= MAX_AGE) reasons.push("stale");
  if (!["funded", "terms", "closed"].includes(row.evidence)) reasons.push("need_terms");
  if (row.rights === "unknown") reasons.push("need_rights");
  if (row.access !== "ready") reasons.push("need_access");
  if (row.payout !== "verified") reasons.push("need_payout");
  if (row.scope !== "match") reasons.push("need_scope");
  if (!row.exercise) reasons.push("skill_gap");
  if (gross === null) reasons.push("need_price");
  if (upfrontCents === null || row.balanceCents === null) reasons.push("need_cash_terms");
  if (upfrontCents) reasons.push("cash_required");
  if (row.balanceCents) reasons.push("balance_required");
  if (feeBps === null || feesCents === null) reasons.push("need_fees");
  if (netIfPaidCents !== null && netIfPaidCents <= 0) reasons.push("no_surplus");
  if (row.minimumCents === null) reasons.push("need_minimum");
  else if (afterFeesCents !== null && afterFeesCents < row.minimumCents) reasons.push("below_minimum");
  if (minutes === null) reasons.push("need_effort");
  if (delayMinutes === null) reasons.push("need_delay");
  if (due === "unknown") reasons.push("need_deadline");
  if (deadlineMinutes !== null && deadlineMinutes > 0 && minutes !== null && minutes > deadlineMinutes) reasons.push("too_late");
  const excluded = reasons.some(r => r === "prohibited" || r === "closed" || r === "past_due");
  return {
    ...row, ageMs, deadlineMinutes, percentageCents, afterFeesCents, netIfPaidCents, ifFirstMinutes,
    reasons, excluded, nextChecks: reasons.map(reason => checks[reason]),
  };
}

export type Assessment = ReturnType<typeof inspect>;

/** All or nothing. Identity is the canonical request reference, not skill, source or segment. */
export function register(csv: string, asOfMs: number) {
  if (!Number.isSafeInteger(asOfMs) || asOfMs < 0 || asOfMs >= Date.UTC(10000, 0, 1) ||
      typeof csv !== "string" || csv.length > EARN_BYTES || /[^a-z0-9TZ,:_\r\n-]/.test(csv)) invalid();
  const separator = csv.includes("\r") ? "\r\n" : "\n";
  const [header, ...lines] = csv.split(separator);
  if (lines.at(-1) === "") lines.pop();
  if (header !== EARN_HEADER || !lines.length || lines.length > MAX_ROWS) invalid();
  const seen = new Map<string, string>();
  const entries: Assessment[] = [];
  for (const line of lines) {
    if (/[\r\n]/.test(line)) invalid();
    const row = decode(line);
    const prior = seen.get(row.ref);
    if (prior === line) continue;
    if (prior !== undefined) throw new Error("Conflicting earning reference. Resolve before comparison.");
    seen.set(row.ref, line);
    entries.push(inspect(row, asOfMs));
  }
  entries.sort((a, b) => a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);
  return { received: lines.length, retries: lines.length - seen.size, distinct: seen.size, entries };
}
