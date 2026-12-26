/** AC1: the one reviewed account protocol, `account-http-v1`, over Node's own client: exact origin and
 * fixed paths, no redirect, proxy or keep-alive, private network answers refused for https names,
 * 16 KB answers, 10 seconds, one call per second. It never throws and never passes on what a server
 * said beyond checked values. A real service gets an adapter only after its own review. */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { accountOrigin, reference } from "./policy.js";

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
type Lookup = (hostname: string, options: dns.LookupAllOptions, callback: (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void) => void;

/** Addresses an https account service may never resolve to. Separate lists: Node matches IPv4 against
 * IPv4-mapped IPv6 rules, and every mapped or translated IPv6 form is refused outright. */
const PRIVATE4 = new net.BlockList(), PRIVATE6 = new net.BlockList();
for (const [address, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4],
  ["240.0.0.0", 4]] as const) PRIVATE4.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [["::", 96], ["::ffff:0:0", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32],
  ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["2001:db8::", 32]] as const) PRIVATE6.addSubnet(address, prefix, "ipv6");
export function privateAddress(address: string): boolean {
  const family = net.isIP(address);
  return family === 4 ? PRIVATE4.check(address, "ipv4") : family === 6 ? PRIVATE6.check(address, "ipv6") : true;
}

export class HttpAccountAdapter implements AccountAdapter {
  readonly #origin: URL;
  readonly #lookup: Lookup;
  readonly #timeoutMs: number;
  readonly #spacing: { lastMs: number };
  readonly #authorize: (operation: "create" | "status") => boolean;
  /** `resolve` and a shorter `timeoutMs` exist for tests; the defaults are the system resolver and 10 seconds. */
  constructor(origin: string, options: { readonly resolve?: Lookup; readonly timeoutMs?: number;
    readonly authorize?: (operation: "create" | "status") => boolean; readonly spacing?: { lastMs: number } } = {}) {
    if (!accountOrigin(origin)) throw new Error("Not an account origin.");
    this.#origin = new URL(origin);
    this.#timeoutMs = Math.min(options.timeoutMs ?? ACCOUNT_HTTP.timeoutMs, ACCOUNT_HTTP.timeoutMs);
    this.#authorize = options.authorize ?? (() => true);
    this.#spacing = options.spacing ?? { lastMs: 0 };
    this.#lookup = options.resolve ?? ((host, opts, done) => dns.lookup(host, opts, done));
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
    const at = Math.max(Date.now(), this.#spacing.lastMs + ACCOUNT_HTTP.spacingMs);
    this.#spacing.lastMs = at;
    const wait = at - Date.now();
    if (wait > 0) await pause(wait);
    const secure = this.#origin.protocol === "https:";
    const name = this.#origin.hostname.replace(/^\[|\]$/g, "");
    // Resolve once, check every answer, and connect to that checked address (no second lookup to rebind).
    let address = name;
    if (secure && net.isIP(name)) { if (privateAddress(name)) return { kind: "not-sent", reason: "private-address" }; }
    else if (secure) {
      const found = await new Promise<dns.LookupAddress[] | null>(done => {
        try { this.#lookup(name, { all: true }, (error, addresses) => done(error || !addresses?.length ? null : addresses)); } catch { done(null); }
      });
      if (!found) return { kind: "not-sent", reason: "unreachable" };
      if (found.some(each => privateAddress(each.address))) return { kind: "not-sent", reason: "private-address" };
      address = found[0].address;
    }
    // Last synchronous action before constructing/ending a request: stop/scope changes during
    // rate spacing or DNS resolution cannot leak a delayed POST or status call.
    if (!this.#authorize(method === "POST" ? "create" : "status")) return { kind: "not-sent", reason: "dispatch-withheld" };
    return new Promise(resolve => {
      let connected = false, settled = false, timer: NodeJS.Timeout | undefined;
      const finish = (value: Answer) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      const headers: Record<string, string> = { accept: "application/json" };
      if (key) headers["idempotency-key"] = key;
      if (body) { headers["content-type"] = "application/json"; headers["content-length"] = String(body.length); }
      headers.host = this.#origin.host;
      const options = { method, host: address, port: this.#origin.port || (secure ? 443 : 80), path: pathname, headers, agent: false as const,
        servername: secure && !net.isIP(name) ? name : undefined };
      let request: http.ClientRequest;
      try { request = (secure ? https : http).request(options, response => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > ACCOUNT_HTTP.maxBytes) { request.destroy(); return finish({ kind: "uncertain", reason: "oversized-answer" }); }
          chunks.push(chunk);
        });
        response.on("error", () => finish({ kind: "uncertain", reason: "broken-answer" }));
        response.on("end", () => {
          const status = response.statusCode ?? 0;
          const text = Buffer.concat(chunks).toString("utf8");
          let json: unknown = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = undefined; }
          const raw = Number(response.headers["retry-after"]);
          const retryAfter = Number.isSafeInteger(raw) && raw >= 1 ? Math.min(raw, ACCOUNT_HTTP.maxRetryAfterS) : 60;
          if (json === undefined && status >= 200 && status < 300) return finish({ kind: "uncertain", reason: "broken-answer" });
          finish({ kind: "answer", status, json, retryAfter });
        });
      }); } catch { return finish({ kind: "not-sent", reason: "unreachable" }); }
      request.on("socket", socket => {
        socket.once(secure ? "secureConnect" : "connect", () => { connected = true; });
      });
      request.on("error", () => finish(connected ? { kind: "uncertain", reason: "lost-reply" } : { kind: "not-sent", reason: "unreachable" }));
      timer = setTimeout(() => { finish(connected ? { kind: "uncertain", reason: "timeout" } : { kind: "not-sent", reason: "timeout" }); request.destroy(); },
        this.#timeoutMs);
      request.end(body ?? undefined);
    });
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
