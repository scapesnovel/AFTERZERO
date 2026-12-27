/** The owner's outer limits for accepting paid requests (E4c.2). Inside them AFTERZERO decides on each job by itself (R44): nothing
 * here lists approved jobs or wording. Pure: the limits are kept and enforced in protected-store.ts, out of the model's reach. */
import { isDeepStrictEqual } from "node:util";
import { MAX_ROWS } from "../discovery.js";
import { MAX_BOX } from "../earn/select.js";
import { parseRules, whyNot, type SourceRules } from "./rules.js";
import { sourceOrigin } from "./source.js";
import { sha256 } from "./store.js";

/** Names the field that was not accepted, never its value. */
export class WorkPolicyError extends Error {}
export const POLICY_LIMITS = Object.freeze({ bytes: 1_048_576, sources: 50, windowMinutes: MAX_BOX, outstanding: MAX_ROWS, percent: 89 });
const MINUTE = 60_000, DAY = 86_400_000;

/** What AFTERZERO leaves alone by itself, and what waits for the owner (docs/VISION.md §11, R30, R44). Neither is ever accepted. */
export const LEFT_ALONE = Object.freeze(["unlawful", "harmful", "hiring", "personal-data", "regulated"] as const);
export const FOR_OWNER = Object.freeze(["contract", "bank-account", "payment-account", "legal-entity"] as const);
export type Special = typeof LEFT_ALONE[number] | typeof FOR_OWNER[number];

export interface WorkPolicy {
  readonly version: 1;
  /** Where it may look, each with E4b's own limits. */
  readonly sources: readonly SourceRules[];
  /** The same hours every day, in UTC. They may pass midnight. */
  readonly window: { readonly startMinuteUtc: number; readonly minutes: number };
  /** Accepted jobs that are not over yet. They are done one after the other. */
  readonly maxOutstanding: number;
  /** The least a job must leave after all fees. */
  readonly minNetCents: number;
  /** No new job above this use of the machine, or below this much money that is not spoken for. */
  readonly maxMemoryPercent: number;
  readonly maxDiskPercent: number;
  readonly minCashCents: number;
  /** What getting or doing a job may cost. Only zero exists. */
  readonly ceilings: { readonly readingCents: 0; readonly inferenceCents: 0; readonly workCents: 0; readonly upfrontCents: 0; readonly depositCents: 0 };
  /** The one local model that reads jobs. There is no other to fall back on. */
  readonly model: { readonly origin: string; readonly name: string };
}

type Check = (value: unknown) => boolean;
const whole = (min: number, max: number): Check => value => Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const only = (expected: unknown): Check => value => value === expected;
const percent = whole(1, POLICY_LIMITS.percent), nothing = only(0);
function refuse(where: string): never { throw new WorkPolicyError(`The rules were not accepted. Check ${where}. Nothing was changed.`); }
/** Exactly these fields. The first one in the way is named. */
function exact(value: unknown, checks: Record<string, Check>, where = ""): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return refuse(where || "that they are one JSON object");
  const wrong = Object.keys(checks).find(name => !Object.hasOwn(value, name) || !checks[name]((value as Record<string, unknown>)[name]));
  if (wrong !== undefined) refuse(where ? `${where}.${wrong}` : wrong);
  if (Object.keys(value).length !== Object.keys(checks).length) refuse(`${where || "the rules"} for a field that does not belong there`);
}
const inner: Check = value => typeof value === "object" && value !== null;
function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) Object.values(Object.freeze(value)).forEach(freeze);
  return value;
}

/** The exact limits and nothing else, as a copy that nobody can change. */
export function parseWorkPolicy(input: unknown): WorkPolicy {
  let text: string | undefined, given: unknown;
  try {
    text = JSON.stringify(input); given = JSON.parse(text);
    // What is checked below is exactly what came in: no hidden key, no undefined, no -0.
    if (!isDeepStrictEqual(given, input)) throw new Error();
  } catch { return refuse("that they are plain JSON"); }
  if (Buffer.byteLength(text) > POLICY_LIMITS.bytes) refuse("their size: at most 1 MiB");
  exact(given, {
    version: only(1), sources: value => Array.isArray(value) && value.length <= POLICY_LIMITS.sources, window: inner,
    maxOutstanding: whole(1, POLICY_LIMITS.outstanding), minNetCents: whole(1, 999_999_999), maxMemoryPercent: percent, maxDiskPercent: percent,
    minCashCents: whole(0, 999_999_999), ceilings: inner, model: inner,
  });
  const policy = given as WorkPolicy;
  exact(policy.window, { startMinuteUtc: whole(0, 1_439), minutes: whole(1, POLICY_LIMITS.windowMinutes) }, "window");
  exact(policy.ceilings, { readingCents: nothing, inferenceCents: nothing, workCents: nothing, upfrontCents: nothing, depositCents: nothing }, "ceilings");
  exact(policy.model, {
    origin: value => sourceOrigin(value) && !value.endsWith(":0"),
    name: value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value) && !/[-:]cloud$/i.test(value),
  }, "model");
  const sources = policy.sources.map((each, i) => {
    let rules: SourceRules;
    try { rules = parseRules(each); } catch { return refuse(`sources[${i}]`); }
    // Unknown stays unknown and holds its requests later. A known cost contradicts the zero above.
    if (rules.reading === "paid" || rules.upfrontCents || rules.depositCents) refuse(`sources[${i}]: it names a cost`);
    if (rules.origin === policy.model.origin) refuse(`sources[${i}].origin: it is the model's address`);
    return rules;
  });
  for (const key of ["source", "origin"] as const) {
    if (new Set(sources.map(each => each[key])).size !== sources.length) refuse(`sources: two have the same ${key}`);
  }
  return freeze({ ...policy, sources });
}

const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : typeof value === "object" && value !== null
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, each]) => [key, sorted(each)])) : value;
/** One text for the same limits, whatever the order of their fields. */
export const policyText = (policy: WorkPolicy): string => JSON.stringify(sorted(policy));
export const policySha256 = (text: string): string => sha256(["work-policy-1", text]);

export interface Hours { readonly startMs: number; readonly endMs: number }
/** The hours that are open at this moment, or null. Those that began yesterday may still be open after midnight. */
export function openHours({ window }: WorkPolicy, now: number): Hours | null {
  const today = Math.floor(now / DAY) * DAY + window.startMinuteUtc * MINUTE;
  for (const startMs of [today, today - DAY]) {
    const endMs = startMs + window.minutes * MINUTE;
    if (startMs <= now && now < endMs) return { startMs, endMs };
  }
  return null;
}
export function nextHours(policy: WorkPolicy, now: number): Hours {
  const startMs = Math.floor(now / DAY) * DAY + policy.window.startMinuteUtc * MINUTE, next = startMs > now ? startMs : startMs + DAY;
  return { startMs: next, endMs: next + policy.window.minutes * MINUTE };
}

/** One job that AFTERZERO decided to take. */
export interface Decided {
  readonly ref: string;
  readonly revision: number;
  readonly source: string;
  /** All the minutes it takes. */
  readonly minutes: number;
  /** What it leaves after all fees if it is paid. */
  readonly netCents: number;
  /** What getting and doing it costs. */
  readonly costCents: number;
  /** When it must be done, or null when there is no deadline. */
  readonly dueMs: number | null;
  /** What it needs of the cases above. */
  readonly special: readonly Special[];
  /** Digest of what the job rests on: its request, the rules of its source, the model and its questions. A job holds only while this is the same. */
  readonly basisSha256: string;
}
const SPECIAL: readonly unknown[] = [...LEFT_ALONE, ...FOR_OWNER];
/** The form only. A malformed one is a mistake in the program, not a job that waits. */
export function isDecided(value: unknown): value is Decided {
  try {
    exact(value, {
      ref: each => typeof each === "string" && /^r[0-9]{6}$/.test(each), revision: whole(1, 256), source: each => typeof each === "string" && /^o[0-9]{4}$/.test(each),
      minutes: whole(1, 525_600), netCents: whole(-999_999_999, 999_999_999), costCents: whole(0, 999_999_999),
      dueMs: each => each === null || whole(0, 8_640_000_000_000_000)(each), special: each => Array.isArray(each) && each.every(one => SPECIAL.includes(one)),
      basisSha256: each => typeof each === "string" && /^[0-9a-f]{64}$/.test(each),
    });
    return true;
  } catch { return false; }
}
export type PastLimit = "no_source" | "source_not_open" | "left_alone" | "for_owner" | "costs" | "pays_too_little" | "takes_too_long" | "too_late";
/** The first limit in the way of one job that would be finished at `doneMs`, or null. */
export function pastLimit(policy: WorkPolicy, job: Decided, now: number, doneMs: number): PastLimit | null {
  const rules = policy.sources.find(each => each.source === job.source);
  if (!rules) return "no_source";
  if (whyNot(rules, now)) return "source_not_open";
  if (job.special.some(each => (LEFT_ALONE as readonly Special[]).includes(each))) return "left_alone";
  if (job.special.length) return "for_owner";
  if (job.costCents > 0) return "costs";
  if (job.netCents < policy.minNetCents) return "pays_too_little";
  if (job.minutes > (rules.maxMinutes ?? 0)) return "takes_too_long"; // Not known is not unlimited.
  if (job.dueMs !== null && doneMs > job.dueMs) return "too_late";
  return null;
}
