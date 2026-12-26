/** One guarded call to one exact origin, shared by account services (AC1) and sources of paid requests (E4b). Node's own client:
 * no redirect, proxy or keep-alive, private network answers refused for https names, limits on size, time and pace. It never
 * throws for what a server does, and passes on only the status, the bytes and the wait it asked for. */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { setTimeout as pause } from "node:timers/promises";

export interface CallLimits { readonly maxBytes: number; readonly timeoutMs: number; readonly spacingMs: number }
export interface Call {
  readonly method: "GET" | "POST"; readonly path: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: Buffer | null;
  /** Asked last, when nothing but the request itself is left to do. False withholds the call. */
  readonly authorize: () => boolean;
  readonly signal?: AbortSignal;
}
/** `not-sent`: it failed before a connection existed, so the server cannot have seen it. */
export type CallAnswer =
  | { readonly kind: "answer"; readonly status: number; readonly body: Buffer; readonly retryAfter: string | undefined }
  | { readonly kind: "not-sent" | "uncertain"; readonly reason: string };
export type Lookup = (hostname: string, options: dns.LookupAllOptions, callback: (error: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void) => void;

/** Addresses an https name may never resolve to. Separate lists: Node matches IPv4 against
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

export class GuardedOrigin {
  readonly #origin: URL;
  readonly #limits: CallLimits;
  readonly #lookup: Lookup;
  readonly #spacing: { lastMs: number };
  /** The caller has checked the origin. Calls that share `spacing` keep their distance together; `resolve` exists for tests. */
  constructor(origin: URL, limits: CallLimits, options: { readonly resolve?: Lookup; readonly spacing?: { lastMs: number } } = {}) {
    this.#origin = origin;
    this.#limits = limits;
    this.#spacing = options.spacing ?? { lastMs: 0 };
    this.#lookup = options.resolve ?? ((host, opts, done) => dns.lookup(host, opts, done));
  }
  async call({ method, path, headers: own, body, authorize, signal }: Call): Promise<CallAnswer> {
    const at = Math.max(Date.now(), this.#spacing.lastMs + this.#limits.spacingMs);
    this.#spacing.lastMs = at;
    const wait = at - Date.now();
    if (wait > 0) { try { await pause(wait, undefined, { signal }); } catch { return { kind: "not-sent", reason: "stopped" }; } }
    if (signal?.aborted) return { kind: "not-sent", reason: "stopped" };
    const secure = this.#origin.protocol === "https:";
    const name = this.#origin.hostname.replace(/^\[|\]$/g, "");
    // Resolve once, check every answer, and connect to that checked address (no second lookup to rebind).
    let address = name;
    if (secure && net.isIP(name)) { if (privateAddress(name)) return { kind: "not-sent", reason: "private-address" }; }
    else if (secure) {
      const found = await new Promise<dns.LookupAddress[] | null>(resolve => {
        const quit = () => done(null);
        const done = (answer: dns.LookupAddress[] | null) => { signal?.removeEventListener("abort", quit); resolve(answer); };
        signal?.addEventListener("abort", quit, { once: true });
        try { this.#lookup(name, { all: true }, (error, addresses) => done(error || !addresses?.length ? null : addresses)); } catch { done(null); }
      });
      if (signal?.aborted) return { kind: "not-sent", reason: "stopped" };
      if (!found) return { kind: "not-sent", reason: "unreachable" };
      if (found.some(each => privateAddress(each.address))) return { kind: "not-sent", reason: "private-address" };
      address = found[0].address;
    }
    // Last synchronous action before constructing/ending a request: stop/scope changes during
    // rate spacing or DNS resolution cannot leak a delayed call.
    if (!authorize()) return { kind: "not-sent", reason: "dispatch-withheld" };
    return new Promise(resolve => {
      let connected = false, settled = false, timer: NodeJS.Timeout | undefined;
      const finish = (value: CallAnswer) => {
        if (settled) return;
        settled = true; clearTimeout(timer); signal?.removeEventListener("abort", stop); resolve(value);
      };
      const cut = (reason: string) => { finish({ kind: connected ? "uncertain" : "not-sent", reason }); request.destroy(); };
      const stop = () => cut("stopped");
      const headers: Record<string, string> = { accept: "application/json", ...own, host: this.#origin.host };
      const options = { method, host: address, port: this.#origin.port || (secure ? 443 : 80), path, headers, agent: false as const,
        servername: secure && !net.isIP(name) ? name : undefined };
      let request: http.ClientRequest;
      try { request = (secure ? https : http).request(options, response => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > this.#limits.maxBytes) { request.destroy(); return finish({ kind: "uncertain", reason: "oversized-answer" }); }
          chunks.push(chunk);
        });
        response.on("error", () => finish({ kind: "uncertain", reason: "broken-answer" }));
        response.on("end", () => finish({
          kind: "answer", status: response.statusCode ?? 0, body: Buffer.concat(chunks), retryAfter: response.headers["retry-after"],
        }));
      }); } catch { return finish({ kind: "not-sent", reason: "unreachable" }); }
      request.on("socket", socket => {
        socket.once(secure ? "secureConnect" : "connect", () => { connected = true; });
      });
      request.on("error", () => finish(connected ? { kind: "uncertain", reason: "lost-reply" } : { kind: "not-sent", reason: "unreachable" }));
      timer = setTimeout(() => cut("timeout"), this.#limits.timeoutMs);
      signal?.addEventListener("abort", stop, { once: true });
      request.end(body ?? undefined);
    });
  }
}
