/** `work-http-v1` (E4b): one page of paid requests from a pretend source on this machine, over the shared guarded connection. Only
 * the form is checked here. What a request means, and what of it is kept, is decided in rules.ts; its text is data and nothing else. */
import { GuardedOrigin, type Call, type CallAnswer } from "../../net/guarded-call.js";
import type { EarlyEnd } from "./reads.js";

export const SOURCE_HTTP = Object.freeze({ maxBytes: 262_144, timeoutMs: 10_000, spacingMs: 1_000 });
export const PER_PAGE = 50;
const PATH = "/v1/requests";

/** A request as its source words it. Null says that the source is silent; it never stands for zero or allowed. */
export interface SourceRequest {
  readonly kind: string; readonly title: string; readonly task: string; readonly input: string | null; readonly terms: string;
  readonly status: "open" | "closed";
  readonly currency: string;
  readonly priceCents: number | null;
  /** 2026-12-26T10:20Z, or "open" when there is no deadline. */
  readonly due: string | null;
  readonly rights: "clear" | "denied" | null;
  readonly ai: "allowed" | "denied" | null;
  readonly access: "ready" | "blocked" | null;
  readonly payout: "ready" | "blocked" | null;
  /** The source says that it already holds the money for this request. */
  readonly reserved: boolean | null;
  readonly upfrontCents: number | null; readonly depositCents: number | null;
  readonly feeBps: number | null; readonly feesCents: number | null; readonly minimumCents: number | null; readonly delayMinutes: number | null;
}
/** `request` is null when a field is missing, extra or wrong: a field we do not know may hold a condition. */
export interface Listed { readonly id: string; readonly request: SourceRequest | null }
export type PageAnswer =
  | { readonly kind: "page"; readonly requests: readonly Listed[]; readonly next: string | null }
  | { readonly kind: "failed"; readonly reason: EarlyEnd; readonly waitMs: number }
  | { readonly kind: "withheld" }
  | { readonly kind: "stopped" };

type Check = (value: unknown) => boolean;
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
// Half of a surrogate pair is replaced when it is hashed, so two different texts could get one digest.
const text: Check = value => typeof value === "string" && !/\p{Surrogate}/u.test(value);
const whole = (max: number): Check => value => value === null || (Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= max);
const oneOf = (...values: unknown[]): Check => value => values.includes(value);
const cents = whole(999_999_999);
/** A minute as the project writes it, and one that exists. */
export function minute(value: unknown): value is string {
  if (typeof value !== "string" || !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value.slice(0, -1) + ":00.000Z";
}
const fields: Record<keyof SourceRequest, Check> = {
  kind: text, title: text, task: text, input: value => value === null || text(value), terms: text, status: oneOf("open", "closed"),
  currency: value => typeof value === "string" && /^[A-Z]{3}$/.test(value), priceCents: cents,
  due: value => value === null || value === "open" || minute(value), rights: oneOf("clear", "denied", null), ai: oneOf("allowed", "denied", null),
  access: oneOf("ready", "blocked", null), payout: oneOf("ready", "blocked", null), reserved: oneOf(true, false, null),
  upfrontCents: cents, depositCents: cents, feeBps: whole(10_000), feesCents: cents, minimumCents: cents, delayMinutes: whole(525_600),
};
const NAMES = Object.keys(fields) as (keyof SourceRequest)[];

/** A place E4b may read: plain http to this machine, by address and with a port. Everything else is refused before a lookup. */
export function sourceOrigin(value: unknown): value is string {
  if (typeof value !== "string" || !/^http:\/\/(127\.0\.0\.1|\[::1\]):[0-9]{1,5}$/.test(value)) return false;
  try { return new URL(value).origin === value; } catch { return false; }
}

function listed(value: unknown): Listed | null {
  if (!object(value)) return null;
  const { id, ...rest } = value;
  if (!text(id) || !/^[^]{1,200}$/u.test(String(id))) return null;
  const readable = Object.keys(rest).length === NAMES.length && NAMES.every(name => Object.hasOwn(rest, name) && fields[name](rest[name]));
  return { id: String(id), request: readable ? rest as unknown as SourceRequest : null };
}
/** The whole answer or nothing. One request without a readable number spoils it, because it could be any request we know. */
function pageOf(body: Buffer): { requests: Listed[]; next: string | null } | null {
  let json: unknown;
  try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); } catch { return null; }
  if (!object(json) || Object.keys(json).sort().join() !== "next,requests") return null;
  const { requests, next } = json;
  if (!Array.isArray(requests) || requests.length > PER_PAGE ||
      !(next === null || (typeof next === "string" && /^[A-Za-z0-9._~-]{1,200}$/.test(next)))) return null;
  const found = requests.map(listed);
  return found.every(each => each !== null) ? { requests: found, next } : null;
}
/** `Retry-After` in seconds or as a date. Without a readable one the wait is ours to choose. */
export function waitOf(header: string | undefined): number {
  if (header === undefined) return 0;
  if (/^[0-9]{1,12}$/.test(header)) return Number(header) * 1_000;
  const until = Date.parse(header);
  return Number.isFinite(until) ? Math.max(0, until - Date.now()) : 0;
}
const failures: Readonly<Record<string, EarlyEnd>> = {
  unreachable: "unreachable", "private-address": "unreachable", timeout: "timeout", "lost-reply": "lost_reply",
  "oversized-answer": "too_large", "broken-answer": "broken",
};

export class WorkSource {
  readonly #origin: GuardedOrigin;
  /** A shorter `timeoutMs` exists for tests. */
  constructor(origin: string, timeoutMs: number = SOURCE_HTTP.timeoutMs) {
    if (!sourceOrigin(origin)) throw new Error("Not a source on this machine. Live intake is not open.");
    this.#origin = new GuardedOrigin(new URL(origin), { ...SOURCE_HTTP, timeoutMs: Math.min(timeoutMs, SOURCE_HTTP.timeoutMs) });
  }
  /** What goes back to this source takes the same guarded connection to the same origin and keeps the same pace (deliveries-http.ts). */
  call(call: Call): Promise<CallAnswer> { return this.#origin.call(call); }
  /** `authorize` is asked right before the call. It never throws for what the source does, and never repeats what it said. */
  async page(cursor: string | null, authorize: () => boolean, signal?: AbortSignal): Promise<PageAnswer> {
    const answer = await this.#origin.call({
      method: "GET", path: cursor === null ? PATH : `${PATH}?cursor=${encodeURIComponent(cursor)}`, authorize, signal,
    });
    if (answer.kind !== "answer") {
      if (answer.reason === "stopped") return { kind: "stopped" };
      if (answer.reason === "dispatch-withheld") return { kind: "withheld" };
      return { kind: "failed", reason: failures[answer.reason] ?? "broken", waitMs: 0 };
    }
    const { status, body, retryAfter } = answer;
    if (status === 429 || status === 503) return { kind: "failed", reason: "wait", waitMs: waitOf(retryAfter) };
    if (status !== 200) return { kind: "failed", reason: status >= 300 && status < 400 ? "redirect" : "refused", waitMs: 0 };
    const page = pageOf(body);
    return page ? { kind: "page", ...page } : { kind: "failed", reason: "broken", waitMs: 0 };
  }
}
