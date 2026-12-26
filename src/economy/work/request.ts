/** One independent request for paid work as closed codes, numbers, times and digests (E4a). Never customer text: what was asked
 * and agreed stays outside, and only its SHA-256 comes here. E3 alone knows the codes it shares and works out what is paid. */
import { EARN_HEADER, register } from "../earn/register.js";

export type State = "received" | "ready" | "held" | "excluded";

/** Null or "unknown" says that a fact is not known. Neither ever counts as zero, allowed or fine. */
export interface WorkFacts {
  readonly kind: "synthetic" | "real";
  /** Our code for the place it came from, and the digest of that place's own number for the request. */
  readonly source: string;
  readonly sourceRefSha256: string;
  readonly evidence: "funded" | "terms" | "request" | "lead" | "closed" | "unknown";
  readonly termsSha256: string | null;
  /** When the request and its terms were last seen there: 2026-12-26T10:20Z, or "unknown". */
  readonly observed: string;
  readonly skill: string;
  readonly scope: "match" | "broader" | "unclear" | "unknown";
  readonly taskSha256: string | null;
  /** Null until there is an input. That blocks nothing here; the revision that brings it is checked from the start. */
  readonly inputSha256: string | null;
  readonly rights: "clear" | "denied" | "unknown";
  readonly ai: "allowed" | "denied" | "unknown";
  readonly access: "ready" | "blocked" | "unknown";
  /** A time as above, "open" for no deadline, or "unknown". */
  readonly due: string;
  readonly minutes: number | null;
  readonly maxMinutes: number | null;
  readonly grossCents: number | null;
  readonly feeBps: number | null;
  readonly feesCents: number | null;
  readonly minimumCents: number | null;
  readonly delayMinutes: number | null;
  readonly payout: "verified" | "blocked" | "unknown";
  readonly upfrontCents: number | null;
  readonly balanceCents: number | null;
}

type Rule = (value: unknown) => boolean;
const text = (pattern: RegExp): Rule => value => typeof value === "string" && pattern.test(value);
const orNull = (rule: Rule): Rule => value => value === null || rule(value);
const word = text(/^[a-z]{1,16}$/), sha256 = text(/^[0-9a-f]{64}$/);
const number: Rule = value => value === null || (Number.isSafeInteger(value) && Number(value) >= 0);

// Shapes only, so that no value can pass for two. Which of E3's codes, amounts and times exist is decided by E3 below.
const shapes: Record<keyof WorkFacts, Rule> = {
  kind: text(/^(synthetic|real)$/), source: text(/^o[0-9]{4}$/), sourceRefSha256: sha256, evidence: word,
  termsSha256: orNull(sha256), observed: text(/^[A-Za-z0-9:-]{1,17}$/), skill: text(/^[a-z0-9]{1,16}$/), scope: word,
  taskSha256: orNull(sha256), inputSha256: orNull(sha256), rights: word, ai: text(/^(allowed|denied|unknown)$/), access: word,
  due: text(/^[A-Za-z0-9:-]{1,17}$/), minutes: number,
  maxMinutes: value => number(value) && value !== 0 && Number(value) <= 525_600,
  grossCents: number, feeBps: number, feesCents: number, minimumCents: number, delayMinutes: number, payout: word,
  upfrontCents: number, balanceCents: number,
};
export const FACTS = Object.keys(shapes) as (keyof WorkFacts)[];

/** A request whose source says nothing that can be read. E3's own check holds it, so no later decision can make it ready. */
export const nothingKnown = (source: string, sourceRefSha256: string): WorkFacts => ({
  kind: "synthetic", source, sourceRefSha256, evidence: "unknown", termsSha256: null, observed: "unknown", skill: "unknown",
  scope: "unknown", taskSha256: null, inputSha256: null, rights: "unknown", ai: "unknown", access: "unknown", due: "unknown",
  minutes: null, maxMinutes: null, grossCents: null, feeBps: null, feesCents: null, minimumCents: null, delayMinutes: null,
  payout: "unknown", upfrontCents: null, balanceCents: null,
});

function invalid(): never { throw new Error("Invalid paid request. Check its fields, codes and limits."); }

/** The request as one line of E3's batch, so that E3 checks and compares it as it does every other request. */
export function earnLine(ref: string, facts: WorkFacts): string {
  return [facts.source, ref, facts.observed, facts.skill, facts.evidence, facts.scope, facts.rights, facts.access, facts.payout,
    facts.grossCents, facts.upfrontCents, facts.balanceCents, facts.feeBps, facts.feesCents, facts.minimumCents, facts.minutes,
    facts.delayMinutes, facts.due].map(value => value ?? "unknown").join(",");
}
function economics(ref: string, facts: WorkFacts, now: number) {
  return register(`${EARN_HEADER}\n${earnLine(ref, facts)}`, now).entries[0];
}

/** The exact fields and nothing else, copied before they are checked. A second name of a skill becomes its first. */
export function parseRequest(input: unknown): WorkFacts {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return invalid();
  const given = { ...input } as Record<string, unknown>;
  if (Reflect.ownKeys(input).length !== FACTS.length ||
      FACTS.some(name => !Object.hasOwn(given, name) || !shapes[name](given[name]))) return invalid();
  const facts = given as unknown as WorkFacts;
  if (facts.kind === "real") throw new Error("Real paid requests are not open yet. The owner opens them.");
  try { return { ...facts, skill: economics("r000001", facts, 0).skill }; } catch { return invalid(); }
}

/** What stands in the way at this moment, always in the same order. `ready` says that nothing does; it accepts nothing. */
export function assess(ref: string, facts: WorkFacts, now: number, duplicate: boolean) {
  const earn = economics(ref, facts, now);
  const { ageMs, deadlineMinutes, percentageCents, afterFeesCents, netIfPaidCents, ifFirstMinutes } = earn;
  const { ai, minutes, maxMinutes } = facts;
  const reasons: string[] = [...ai === "denied" ? ["ai_denied"] : [], ...earn.reasons];
  if (ai === "unknown") reasons.push("need_ai");
  if (facts.termsSha256 === null) reasons.push("need_exact_terms");
  if (facts.taskSha256 === null) reasons.push("need_exact_task");
  if (maxMinutes === null) reasons.push("need_time_limit");
  else if (minutes !== null && minutes > maxMinutes) reasons.push("over_time_limit");
  if (duplicate) reasons.push("duplicate");
  const state: Exclude<State, "received"> = earn.excluded || ai === "denied" ? "excluded" : reasons.length ? "held" : "ready";
  return { state, reasons, ageMs, deadlineMinutes, percentageCents, afterFeesCents, netIfPaidCents, ifFirstMinutes };
}
