/** AC1: the one reviewed account protocol, `account-http-v1`, over the shared guarded connection: exact
 * origin and fixed paths, no redirect, proxy or keep-alive, private network answers refused for https names,
 * 16 KB answers, 10 seconds, one call per second. It never throws and never passes on what a server
 * said beyond checked values. A real service gets an adapter only after its own review. */
import { GuardedOrigin, type Lookup } from "../net/guarded-call.js";
import { accountOrigin, reference } from "./policy.js";

export { privateAddress } from "../net/guarded-call.js";
export const ACCOUNT_HTTP = Object.freeze({ maxBytes: 16_384, timeoutMs: 10_000, spacingMs: 1_000, maxRetryAfterS: 3_600 });
export const ACCOUNT_REF = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** `not-sent`: it failed before a connection existed, so the server cannot have seen it. */
export type CreateOutcome =
  | { readonly kind: "created"; readonly accountRef: string; readonly token: Buffer | null }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "rate-limited"; readonly retryAfterMs: number }
  | { readonly kind: "not-sent"; readonly reason: string }
  | { readonly kind: "uncertain"; readonly reason: string };
export type StatusOutcome =
  | { readonly kind: "created"; readonly accountRef: string; readonly token: Buffer | null }
  | { readonly kind: "absent" }
  | { readonly kind: "not-sent"; readonly reason: string }
  | { readonly kind: "uncertain"; readonly reason: string };
export interface CreateCall {
  readonly service: string; readonly purpose: string; readonly idempotencyKey: string; readonly password: Buffer;
}
export interface AccountAdapter {
  create(call: CreateCall): Promise<CreateOutcome>;
  status(idempotencyKey: string): Promise<StatusOutcome>;
}
type Answer = { kind: "answer"; status: number; json: unknown; retryAfter: number } | { kind: "not-sent" | "uncertain"; reason: string };

export class HttpAccountAdapter implements AccountAdapter {
  readonly #origin: GuardedOrigin;
  readonly #authorize: (operation: "create" | "status") => boolean;
  /** `resolve` and a shorter `timeoutMs` exist for tests; the defaults are the system resolver and 10 seconds. */
  constructor(origin: string, options: { readonly resolve?: Lookup; readonly timeoutMs?: number;
    readonly authorize?: (operation: "create" | "status") => boolean; readonly spacing?: { lastMs: number } } = {}) {
    if (!accountOrigin(origin)) throw new Error("Not an account origin.");
    const { resolve, spacing } = options;
    this.#origin = new GuardedOrigin(new URL(origin), {
      ...ACCOUNT_HTTP, timeoutMs: Math.min(options.timeoutMs ?? ACCOUNT_HTTP.timeoutMs, ACCOUNT_HTTP.timeoutMs),
    }, { resolve, spacing });
    this.#authorize = options.authorize ?? (() => true);
  }
  async create(call: CreateCall): Promise<CreateOutcome> {
    if (!reference(call.service) || !reference(call.purpose) || !KEY.test(call.idempotencyKey) || !call.password.length) return { kind: "not-sent", reason: "invalid-call" };
    const body = Buffer.from(JSON.stringify({ service: call.service, purpose: call.purpose, password: call.password.toString("utf8") }));
    let answer: Answer;
    try { answer = await this.#call("POST", "/v1/accounts", call.idempotencyKey, body); }
    finally { body.fill(0); }
    if (answer.kind !== "answer") return answer;
    const { status, json, retryAfter } = answer;
    if (status === 200 || status === 201 || status === 409) return account(json) ?? { kind: "uncertain", reason: "broken-answer" };
    if (status === 429) return { kind: "rate-limited", retryAfterMs: retryAfter * 1_000 };
    if (status >= 400 && status < 500 && status !== 408) {
      const code = json && typeof json === "object" && !Array.isArray(json) && reference((json as { code?: unknown }).code) ? (json as { code: string }).code : `http-${status}`;
      return { kind: "refused", code };
    }
    return { kind: "uncertain", reason: status >= 300 && status < 400 ? "redirect" : status >= 500 ? "server-error" : `http-${status}` };
  }
  async status(idempotencyKey: string): Promise<StatusOutcome> {
    if (!KEY.test(idempotencyKey)) return { kind: "not-sent", reason: "invalid-call" };
    const answer = await this.#call("GET", `/v1/accounts/by-key/${idempotencyKey}`, null, null);
    if (answer.kind !== "answer") return answer;
    if (answer.status === 200) return account(answer.json, false) ?? { kind: "uncertain", reason: "broken-answer" };
    if (answer.status === 404) return { kind: "absent" };
    return { kind: "uncertain", reason: answer.status === 429 ? "rate-limited" : answer.status >= 300 && answer.status < 400 ? "redirect" : `http-${answer.status}` };
  }
  async #call(method: "GET" | "POST", pathname: string, key: string | null, body: Buffer | null): Promise<Answer> {
    const headers: Record<string, string> = {};
    if (key) headers["idempotency-key"] = key;
    if (body) { headers["content-type"] = "application/json"; headers["content-length"] = String(body.length); }
    const answer = await this.#origin.call({ method, path: pathname, headers, body,
      authorize: () => this.#authorize(method === "POST" ? "create" : "status") });
    if (answer.kind !== "answer") return answer;
    const { status } = answer, text = answer.body.toString("utf8");
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
    const raw = Number(answer.retryAfter);
    const retryAfter = Number.isSafeInteger(raw) && raw >= 1 ? Math.min(raw, ACCOUNT_HTTP.maxRetryAfterS) : 60;
    if (json === undefined && status >= 200 && status < 300) return { kind: "uncertain", reason: "broken-answer" };
    return { kind: "answer", status, json, retryAfter };
  }
}
function account(json: unknown, withToken = true): { kind: "created"; accountRef: string; token: Buffer | null } | null {
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const keys = Object.keys(json).sort().join(",");
  if (keys !== "accountRef" && (!withToken || keys !== "accountRef,token")) return null;
  const { accountRef, token } = json as { accountRef: unknown; token?: unknown };
  if (typeof accountRef !== "string" || !ACCOUNT_REF.test(accountRef)) return null;
  if (token !== undefined && (typeof token !== "string" || !token.length || Buffer.byteLength(token) > 4_096)) return null;
  return { kind: "created", accountRef, token: token === undefined ? null : Buffer.from(token) };
}
