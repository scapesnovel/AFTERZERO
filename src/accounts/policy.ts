/** AC1: what an account request is, the owner's standing scope, and the pure decision between them.
 * Trusted service and owner only, never a model tool. Requests carry fixed values, never source prose. */
export class AccountError extends Error {}
export function accountRefusal(): never {
  throw new AccountError("Account creation is withheld. Check the protected owner status; nothing was sent.");
}
export const ACCOUNT_REFERENCE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
export const ACCOUNT_CATEGORIES = Object.freeze(["ordinary", "financial", "payment", "bank", "identity", "legal-entity", "regulated", "hiring", "sensitive-data"] as const);
/** Steps that need a human or a capability AFTERZERO does not have. `email` stays here until a reviewed mailbox exists. */
export const VERIFICATION_STEPS = Object.freeze(["email", "phone", "captcha", "kyc", "payment-card", "legal-name", "signature", "manual-review"] as const);
export const AUTOMATION = Object.freeze(["permitted", "forbidden", "unknown"] as const);
export const ROLLING_DAY_MS = 86_400_000;
export const SCOPE_LIMITS = Object.freeze({ services: 50, terms: 20, purposes: 20, maxAccounts: 10, maxPerDay: 20 });
const MAX_COST_CENTS = 1_000_000_000;

export type AccountCategory = typeof ACCOUNT_CATEGORIES[number];
export type VerificationStep = typeof VERIFICATION_STEPS[number];
export interface AccountRequest {
  readonly version: 1;
  /** The requester's own reference; one request per key, ever. */
  readonly key: string;
  readonly service: string;
  readonly origin: string;
  readonly purpose: string;
  readonly job: string;
  readonly category: AccountCategory;
  readonly automation: typeof AUTOMATION[number];
  /** SHA-256 of the terms the requester actually read; null when unknown. */
  readonly termsSha256: string | null;
  /** Whole cents the account costs; null when unknown. */
  readonly costCents: number | null;
  readonly verification: readonly VerificationStep[];
}
export interface ScopeService {
  readonly service: string; readonly origin: string; readonly terms: readonly string[];
  readonly purposes: readonly string[]; readonly maxAccounts: number;
}
export interface AccountScope { readonly version: 1; readonly maxPerDay: number; readonly services: readonly ScopeService[] }

/** Why a request waits. `owner` reasons need the owner (a scope change or a cancel); the others lift by themselves. */
export const HELD_REASONS = Object.freeze({
  "automation-unknown": "owner", "out-of-scope": "owner", "terms-unknown": "owner", "terms-unreviewed": "owner",
  "cost-unknown": "owner", "paid-plan": "owner", "daily-limit": "automatic",
} as const);
export type HeldReason = keyof typeof HELD_REASONS;
export type Classification =
  | { readonly state: "eligible" }
  | { readonly state: "needs-human"; readonly reason: string }
  | { readonly state: "held"; readonly reason: HeldReason }
  | { readonly state: "duplicate" };
/** What the registry knows that the request alone does not. */
export interface ClassificationContext {
  /** Accounts at this origin that exist or may exist (created, creating, uncertain). */
  readonly liveAtOrigin: number;
  /** Creation attempts begun in the last rolling 24 hours. */
  readonly startedToday: number;
}

export const reference = (value: unknown): value is string => typeof value === "string" && ACCOUNT_REFERENCE.test(value);
const sha256 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const count = (value: unknown, max: number): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max;
const exactKeys = (value: unknown, keys: string): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join(",") === keys;
const list = <T>(value: unknown, max: number, each: (item: unknown) => item is T): value is T[] =>
  Array.isArray(value) && value.length <= max && value.every(each) && new Set(value).size === value.length;

/** An exact origin: `https://host[:port]`, or plain http to a literal loopback address (pretend services). */
export function accountOrigin(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 200) return false;
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  if (url.origin !== value || url.username || url.password) return false;
  if (url.protocol === "https:") return /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/.test(url.hostname) && !url.hostname.endsWith(".");
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "[::1]") && url.port !== "";
}
export function validateAccountRequest(value: unknown): asserts value is AccountRequest {
  if (!exactKeys(value, "automation,category,costCents,job,key,origin,purpose,service,termsSha256,verification,version") ||
      value.version !== 1 || ![value.key, value.service, value.purpose, value.job].every(reference) || !accountOrigin(value.origin) ||
      !ACCOUNT_CATEGORIES.some(each => each === value.category) || !AUTOMATION.some(each => each === value.automation) ||
      !(value.termsSha256 === null || sha256(value.termsSha256)) ||
      !(value.costCents === null || (typeof value.costCents === "number" && Number.isSafeInteger(value.costCents) && value.costCents >= 0 && value.costCents <= MAX_COST_CENTS)) ||
      !list(value.verification, VERIFICATION_STEPS.length, (each): each is VerificationStep => VERIFICATION_STEPS.some(step => step === each)) ||
      Buffer.byteLength(JSON.stringify(value)) > 4_096) accountRefusal();
}
export function validateAccountScope(value: unknown): asserts value is AccountScope {
  if (!exactKeys(value, "maxPerDay,services,version") || value.version !== 1 || !count(value.maxPerDay, SCOPE_LIMITS.maxPerDay) ||
      !Array.isArray(value.services) || value.services.length > SCOPE_LIMITS.services) accountRefusal();
  for (const entry of value.services as unknown[]) {
    if (!exactKeys(entry, "maxAccounts,origin,purposes,service,terms") || !reference(entry.service) || !accountOrigin(entry.origin) ||
        !list(entry.terms, SCOPE_LIMITS.terms, sha256) || !list(entry.purposes, SCOPE_LIMITS.purposes, reference) ||
        !count(entry.maxAccounts, SCOPE_LIMITS.maxAccounts)) accountRefusal();
  }
  const services = value.services as ScopeService[];
  // No aliases: one entry per service and one per origin.
  if (new Set(services.map(each => each.service)).size !== services.length ||
      new Set(services.map(each => each.origin)).size !== services.length) accountRefusal();
  if (Buffer.byteLength(JSON.stringify(value)) > 65_536) accountRefusal();
}
/** The fixed order of AC1: human hands first, then scope, terms, cost, duplicates and the daily limit. */
export function classifyAccount(request: AccountRequest, scope: AccountScope | null, context: ClassificationContext): Classification {
  if (request.category !== "ordinary") return { state: "needs-human", reason: request.category };
  const step = VERIFICATION_STEPS.find(each => request.verification.includes(each));
  if (step) return { state: "needs-human", reason: step };
  if (request.automation === "forbidden") return { state: "needs-human", reason: "automation-forbidden" };
  if (request.automation !== "permitted") return { state: "held", reason: "automation-unknown" };
  const entry = scope?.services.find(each => each.service === request.service && each.origin === request.origin);
  if (!scope || !entry || !entry.purposes.includes(request.purpose)) return { state: "held", reason: "out-of-scope" };
  if (request.termsSha256 === null) return { state: "held", reason: "terms-unknown" };
  if (!entry.terms.includes(request.termsSha256)) return { state: "held", reason: "terms-unreviewed" };
  if (request.costCents === null) return { state: "held", reason: "cost-unknown" };
  if (request.costCents > 0) return { state: "held", reason: "paid-plan" };
  if (context.liveAtOrigin >= entry.maxAccounts) return { state: "duplicate" };
  if (context.startedToday >= scope.maxPerDay) return { state: "held", reason: "daily-limit" };
  return { state: "eligible" };
}
