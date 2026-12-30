/** What the owner settled about one source of paid requests (E4b), and what a request found there means under it. A source can make
 * a request look worse, never better: only its price and deadline count as it states them. Its words become digests here and go
 * no further. Only tests hand in rules; where the owner keeps them, out of the model's reach, is settled in E4c. */
import { nothingKnown, parseRequest, type WorkFacts } from "./request.js";
import { minute, sourceOrigin, type Listed } from "./source.js";
import { sha256 } from "./store.js";

const MINUTE = 60_000, REVIEW = 90 * 1_440 * MINUTE;
export const RULE_LIMITS = Object.freeze({ minMinutes: 15, maxMinutes: 10_080, pages: 10, newPerDay: 200, entries: 50 });

/** Deductions, withdrawal minimum and waiting time. Null says that we do not know. */
interface Costs {
  readonly feeBps: number | null; readonly feesCents: number | null; readonly minimumCents: number | null; readonly delayMinutes: number | null;
}
export interface SourceRules extends Costs {
  /** Our code for the source, for good. */
  readonly source: string;
  readonly protocol: "work-http-v1";
  readonly origin: string;
  /** The source's own terms as the owner reviewed them, when, and until when that counts: 2026-12-26T10:20Z. */
  readonly termsSha256: string;
  readonly reviewed: string;
  readonly validUntil: string;
  readonly automatic: "allowed" | "denied" | "unknown";
  readonly reading: "free" | "paid" | "unknown";
  readonly everyMinutes: number;
  readonly pages: number;
  readonly newPerDay: number;
  readonly rights: "clear" | "denied" | "unknown";
  readonly ai: "allowed" | "denied" | "unknown";
  readonly access: "ready" | "blocked" | "unknown";
  readonly payout: "verified" | "blocked" | "unknown";
  readonly holdsMoney: "yes" | "no" | "unknown";
  readonly upfrontCents: number | null;
  readonly depositCents: number | null;
  /** The source's kinds of work, each with our skill for it. */
  readonly kinds: readonly { readonly kind: string; readonly skill: string }[];
  /** Task texts the owner reviewed: `taskText` of title and task, and the minutes one takes. */
  readonly tasks: readonly { readonly sha256: string; readonly minutes: number }[];
  /** Request terms the owner reviewed: `termsText`, and the costs that follow from them. */
  readonly terms: readonly ({ readonly sha256: string } & Costs)[];
  /** The most minutes for one job. */
  readonly maxMinutes: number | null;
}

export type Check = (value: unknown) => boolean;
export const oneOf = (...values: unknown[]): Check => value => values.includes(value);
export const between = (min: number, max: number): Check => value => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
export const orNull = (check: Check): Check => value => value === null || check(value);
const digest: Check = value => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const cents = orNull(between(0, 999_999_999)), minutes = between(1, 525_600);
const costs: Record<keyof Costs, Check> = {
  feeBps: orNull(between(0, 10_000)), feesCents: cents, minimumCents: cents, delayMinutes: orNull(between(0, 525_600)),
};
/** Exactly these fields, each of them right. */
export function exact(value: unknown, checks: Record<string, Check>): value is Record<string, unknown> {
  const names = Object.keys(checks);
  return typeof value === "object" && value !== null && !Array.isArray(value) && Reflect.ownKeys(value).length === names.length &&
    names.every(name => Object.hasOwn(value, name) && checks[name]((value as Record<string, unknown>)[name]));
}
/** At most fifty entries of exactly these fields, none of them twice. */
const entries = (key: string, checks: Record<string, Check>): Check => value => Array.isArray(value) && value.length <= RULE_LIMITS.entries &&
  value.every(each => exact(each, checks)) && new Set(value.map(each => (each as Record<string, unknown>)[key])).size === value.length;
/** E3 alone knows which skills there are. */
const skill: Check = value => {
  try { return Boolean(parseRequest({ ...nothingKnown("o0000", "0".repeat(64)), skill: value })); } catch { return false; }
};
const shapes: Record<keyof SourceRules, Check> = {
  source: value => typeof value === "string" && /^o[0-9]{4}$/.test(value), protocol: oneOf("work-http-v1"), origin: sourceOrigin,
  termsSha256: digest, reviewed: minute, validUntil: minute, automatic: oneOf("allowed", "denied", "unknown"),
  reading: oneOf("free", "paid", "unknown"), everyMinutes: between(RULE_LIMITS.minMinutes, RULE_LIMITS.maxMinutes),
  pages: between(1, RULE_LIMITS.pages), newPerDay: between(1, RULE_LIMITS.newPerDay), rights: oneOf("clear", "denied", "unknown"),
  ai: oneOf("allowed", "denied", "unknown"), access: oneOf("ready", "blocked", "unknown"), payout: oneOf("verified", "blocked", "unknown"),
  holdsMoney: oneOf("yes", "no", "unknown"), upfrontCents: cents, depositCents: cents, ...costs,
  kinds: entries("kind", { kind: value => typeof value === "string" && value.length <= 200, skill }),
  tasks: entries("sha256", { sha256: digest, minutes }), terms: entries("sha256", { sha256: digest, ...costs }), maxMinutes: orNull(minutes),
};
const RULES = Object.keys(shapes) as (keyof SourceRules)[];

/** The exact rules and nothing else, as a copy that nobody can change. */
export function parseRules(input: unknown): SourceRules {
  let given: unknown;
  try { given = structuredClone(input); } catch { given = null; }
  if (!exact(given, shapes) || Reflect.ownKeys(input as object).length !== RULES.length) throw new Error("Invalid rules for a source of paid requests. Check the fields, codes and limits.");
  const rules = given as unknown as SourceRules, length = Date.parse(rules.validUntil) - Date.parse(rules.reviewed);
  if (length <= 0 || length > REVIEW) throw new Error("A review of a source counts for at most 90 days.");
  for (const list of [rules.kinds, rules.tasks, rules.terms]) { list.forEach(each => Object.freeze(each)); Object.freeze(list); }
  return Object.freeze(rules);
}

/** Null when the source may be read at this moment, otherwise the first thing in the way. */
export function whyNot(rules: SourceRules, now: number): "not_yet" | "run_out" | "not_permitted" | "not_free" | null {
  return rules.automatic !== "allowed" ? "not_permitted" : rules.reading !== "free" ? "not_free" :
    now < Date.parse(rules.reviewed) ? "not_yet" : now >= Date.parse(rules.validUntil) ? "run_out" : null;
}

/** Every rule in one order, so that a changed one always changes the digest. */
export const rulesSha256 = (rules: SourceRules): string => sha256(["work-rules-1", ...RULES.map(name => {
  const value: unknown = rules[name];
  return Array.isArray(value) ? value.map((each: Record<string, unknown>) => Object.keys(each).sort().map(key => [key, each[key]])) : value;
})]);
export const placeSha256 = ({ protocol, origin }: SourceRules): string => sha256(["work-place-1", protocol, origin]);
/** What the owner reviews of a task: its title and text, because a condition can stand in either. */
export const taskText = (title: string, task: string): string => sha256(["work-task-text-1", title, task]);
export const termsText = (terms: string): string => sha256(["work-terms-text-1", terms]);

/** Refused by one side is refused, and allowed needs both. */
function stricter<T extends string>(ours: T | "denied" | "unknown", said: T | "denied" | null): T | "denied" | "unknown" {
  return ours === "denied" || said === "denied" ? "denied" : said === null ? "unknown" : ours;
}
const larger = (ours: number | null, said: number | null): number | null => ours === null || said === null ? null : Math.max(ours, said);

/** Our digest of a source's own number for a request. The number itself is kept nowhere. */
export const refSha256 = (id: string): string => sha256(["work-source-ref-1", id]);
/** What the request comes to under the rules. Its kind comes from AFTERZERO's side, never from the request. Null facts say that it could not be read. Its words end here as digests. "No input"
 * has a digest too, because the source said so: two orders with the same text and no input are one job. */
export function factsFor(rules: SourceRules, { id, request }: Listed, now: number, kind: WorkFacts["kind"] = "synthetic"): { sourceRefSha256: string; facts: WorkFacts | null } {
  const sourceRefSha256 = refSha256(id);
  if (!request) return { sourceRefSha256, facts: null };
  const { title, task, input, terms } = request, inDollars = request.currency === "USD", money = (value: number | null) => inDollars ? value : null;
  const text = taskText(title, task), termsSha256 = termsText(terms);
  const known = rules.tasks.find(each => each.sha256 === text), agreed = rules.terms.find(each => each.sha256 === termsSha256);
  /** The rules, or whatever is worse in the reviewed terms or the request. What the first two do not know stays unknown. */
  const worst = (name: keyof Costs, said: number | null) => rules[name] === null || agreed?.[name] === null
    ? null : Math.max(rules[name], agreed?.[name] ?? 0, said ?? 0);
  return { sourceRefSha256, facts: {
    kind, source: rules.source, sourceRefSha256, termsSha256,
    evidence: request.status === "closed" ? "closed" : !agreed ? "request" : rules.holdsMoney === "yes" && request.reserved === true ? "funded" : "terms",
    observed: new Date(now).toISOString().slice(0, 16) + "Z",
    skill: rules.kinds.find(each => each.kind === request.kind)?.skill ?? "unknown", scope: known ? "match" : "unclear",
    taskSha256: sha256(["work-task-1", text, input]), inputSha256: sha256(["work-input-1", input]),
    rights: stricter(rules.rights, request.rights), ai: stricter(rules.ai, request.ai),
    access: request.access === "blocked" ? "blocked" : rules.access, payout: request.payout === "blocked" ? "blocked" : rules.payout,
    due: request.due ?? "unknown", minutes: known?.minutes ?? null, maxMinutes: rules.maxMinutes, grossCents: money(request.priceCents),
    feeBps: worst("feeBps", request.feeBps), feesCents: worst("feesCents", money(request.feesCents)),
    minimumCents: worst("minimumCents", money(request.minimumCents)), delayMinutes: worst("delayMinutes", request.delayMinutes),
    upfrontCents: larger(rules.upfrontCents, money(request.upfrontCents)), balanceCents: larger(rules.depositCents, money(request.depositCents)),
  } };
}
