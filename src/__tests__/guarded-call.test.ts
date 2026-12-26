import http from "node:http";
import https from "node:https";
import { getEventListeners } from "node:events";
import type { AddressInfo, Socket } from "node:net";
import * as timers from "node:timers/promises";
import realTimers from "node:timers/promises";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GuardedOrigin, privateAddress, type Lookup } from "../net/guarded-call.js";

vi.mock("node:timers/promises", async original => {
  const actual = await original<typeof import("node:timers/promises")>();
  return { ...actual, setTimeout: vi.fn(actual.setTimeout) };
});

let close: (() => Promise<void>) | undefined;
let clock = 0;
beforeEach(() => {
  clock = 1800000000000; vi.spyOn(Date, "now").mockImplementation(() => clock);
  vi.mocked(timers.setTimeout).mockImplementation(realTimers.setTimeout);
});
afterEach(async () => { await close?.(); close = undefined; vi.restoreAllMocks(); vi.useRealTimers(); });
async function serve(handle: http.RequestListener) {
  const sockets = new Set<Socket>();
  const server = http.createServer(handle);
  server.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); });
  return { origin, sockets, server };
}
const drained = (sockets: Set<Socket>) => Promise.all([...sockets].map(socket => new Promise<void>(done => socket.once("close", () => done()))));
const limits = { maxBytes: 32, timeoutMs: 100, spacingMs: 1000 };
const get = { method: "GET", path: "/v1/requests", authorize: () => true } as const;
it("pins exact host, method, path, headers and body; ignores redirect and proxy environment", async () => {
  const seen: unknown[] = [];
  const server = await serve((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({ method: request.method, path: request.url, host: request.headers.host,
        accept: request.headers.accept, custom: request.headers["x-checked"], body: Buffer.concat(chunks).toString(), connection: request.headers.connection });
      response.writeHead(302, { location: "/must-not-be-followed", "retry-after": "60" }); response.end("redirect");
    });
  });
  vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:1"); vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:1");
  try {
    const result = await new GuardedOrigin(new URL(server.origin), limits).call({
      ...get, method: "POST", path: "/exact?q=1", headers: { host: "evil.invalid", "x-checked": "yes" }, body: Buffer.from("safe"),
    });
    expect(result).toEqual({ kind: "answer", status: 302, body: Buffer.from("redirect"), retryAfter: "60" });
    expect(seen).toEqual([{ method: "POST", path: "/exact?q=1", host: new URL(server.origin).host,
      accept: "application/json", custom: "yes", body: "safe", connection: "close" }]);
  } finally { vi.unstubAllEnvs(); }
});
it.each([
  "0.1.2.3", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.1.1", "172.16.0.1", "192.0.0.1",
  "192.0.2.1", "192.168.1.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "255.255.255.255",
  "::", "::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1", "64:ff9b:1::1", "100::1", "2001::1", "2002::1",
  "fc00::1", "fe80::1", "ff02::1", "2001:db8::1", "not-an-address",
])("rejects an HTTPS name when any DNS answer is private: %s", async address => {
  const dispatch = vi.spyOn(https, "request"), authorize = vi.fn(() => true);
  const resolve: Lookup = (hostname, options, done) => {
    expect(hostname).toBe("source.invalid"); expect(options).toEqual({ all: true });
    done(null, [{ address: "8.8.8.8", family: 4 }, { address, family: address.includes(":") ? 6 : 4 }]);
  };
  expect(privateAddress(address)).toBe(true);
  expect(await new GuardedOrigin(new URL("https://source.invalid"), limits, { resolve }).call({ ...get, authorize }))
    .toEqual({ kind: "not-sent", reason: "private-address" });
  expect(dispatch).not.toHaveBeenCalled(); expect(authorize).not.toHaveBeenCalled();
});
it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])("does not misclassify public address %s", address => {
  expect(privateAddress(address)).toBe(false);
});
it.each(["https://127.0.0.1:444", "https://[::1]:444"])("refuses a private HTTPS literal without lookup: %s", async origin => {
  const resolve = vi.fn<Lookup>(), authorize = vi.fn(() => true), dispatch = vi.spyOn(https, "request");
  expect(await new GuardedOrigin(new URL(origin), limits, { resolve }).call({ ...get, authorize }))
    .toEqual({ kind: "not-sent", reason: "private-address" });
  expect(resolve).not.toHaveBeenCalled(); expect(authorize).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
});
it("authorizes last and once after resolution, and pins the checked IP, SNI and Host without connecting", async () => {
  const events: string[] = [], authorize = vi.fn(() => { events.push("authorize"); return true; });
  const resolve: Lookup = (_host, _options, done) => { events.push("resolve"); done(null, [{ address: "8.8.8.8", family: 4 }]); };
  const dispatch = vi.spyOn(https, "request").mockImplementation(() => { events.push("dispatch"); throw new Error("test stop"); });
  expect(await new GuardedOrigin(new URL("https://source.invalid:444"), limits, { resolve }).call({ ...get, authorize }))
    .toEqual({ kind: "not-sent", reason: "unreachable" });
  expect(events).toEqual(["resolve", "authorize", "dispatch"]); expect(authorize).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ host: "8.8.8.8", port: "444", servername: "source.invalid",
    headers: { host: "source.invalid:444", accept: "application/json" }, agent: false });
});
it("a refused dispatch or failed lookup never asks again or sends", async () => {
  const server = await serve(() => { throw new Error("must not call"); });
  const authorize = vi.fn(() => false);
  expect(await new GuardedOrigin(new URL(server.origin), limits).call({ ...get, authorize }))
    .toEqual({ kind: "not-sent", reason: "dispatch-withheld" });
  expect(authorize).toHaveBeenCalledTimes(1);
  const resolve: Lookup = (_host, _options, done) => done(new Error("unreachable"), []);
  expect(await new GuardedOrigin(new URL("https://source.invalid"), limits, { resolve }).call({ ...get, authorize }))
    .toEqual({ kind: "not-sent", reason: "unreachable" });
  expect(authorize).toHaveBeenCalledTimes(1);
});
it("a stop already in effect performs no lookup", async () => {
  const stopped = new AbortController(); stopped.abort();
  const resolve = vi.fn<Lookup>(), authorize = vi.fn(() => true);
  expect(await new GuardedOrigin(new URL("https://source.invalid"), limits, { resolve })
    .call({ ...get, authorize, signal: stopped.signal })).toEqual({ kind: "not-sent", reason: "stopped" });
  expect(resolve).not.toHaveBeenCalled(); expect(authorize).not.toHaveBeenCalled();
  expect(getEventListeners(stopped.signal, "abort")).toEqual([]);
});
it("stopping a hung lookup settles immediately; a late answer cannot send and leaves no abort listener", async () => {
  const stopped = new AbortController(), authorize = vi.fn(() => true), dispatch = vi.spyOn(https, "request");
  let complete: Parameters<Lookup>[2] | undefined;
  const resolve: Lookup = (_host, _options, done) => { complete = done; };
  const call = new GuardedOrigin(new URL("https://source.invalid"), limits, { resolve })
    .call({ ...get, authorize, signal: stopped.signal });
  expect(complete).toBeTypeOf("function"); stopped.abort();
  expect(await Promise.race([call, new Promise<string>(done => setImmediate(() => done("still pending")))]))
    .toEqual({ kind: "not-sent", reason: "stopped" });
  complete!(null, [{ address: "8.8.8.8", family: 4 }]);
  await Promise.resolve();
  expect(authorize).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled();
  expect(getEventListeners(stopped.signal, "abort")).toEqual([]);
});
it("spaces shared calls at one second and authorizes only after the pace wait", async () => {
  const seen: number[] = [];
  const server = await serve((_request, response) => { seen.push(clock); response.end("ok"); });
  const spacing = { lastMs: clock }, authorize = vi.fn(() => true);
  const pending: (() => void)[] = [];
  const pause = vi.spyOn(timers, "setTimeout").mockImplementation(<T = void>(delay?: number, value?: T) => {
    expect(delay).toBe(1000);
    return new Promise<T>(done => pending.push(() => { clock += 1000; done(value as T); }));
  });
  const first = new GuardedOrigin(new URL(server.origin), limits, { spacing }).call({ ...get, authorize });
  expect(authorize).not.toHaveBeenCalled();
  expect(pending).toHaveLength(1); pending.shift()!(); await first;
  const second = new GuardedOrigin(new URL(server.origin), limits, { spacing }).call({ ...get, authorize });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(pending).toHaveLength(1); pending.shift()!(); await second;
  expect(seen).toEqual([1800000001000, 1800000002000]); expect(authorize).toHaveBeenCalledTimes(2);
  expect(pause).toHaveBeenCalledTimes(2);
});
it.each([31, 32, 33])("enforces response bytes from both sides at %i", async size => {
  const server = await serve((_request, response) => response.end(Buffer.alloc(size, 120)));
  const stopped = new AbortController();
  expect(await new GuardedOrigin(new URL(server.origin), limits).call({ ...get, signal: stopped.signal })).toEqual(size > 32 ?
    { kind: "uncertain", reason: "oversized-answer" } : { kind: "answer", status: 200, body: Buffer.alloc(size, 120), retryAfter: undefined });
  expect(getEventListeners(stopped.signal, "abort")).toEqual([]);
  await drained(server.sockets); expect(server.sockets.size).toBe(0);
});
it("times out a silent connected server, closes its socket and removes the stop listener", async () => {
  const server = await serve(() => undefined), stopped = new AbortController();
  const result = await new GuardedOrigin(new URL(server.origin), { ...limits, timeoutMs: 10 }).call({ ...get, signal: stopped.signal });
  expect(result).toEqual({ kind: "uncertain", reason: "timeout" });
  expect(getEventListeners(stopped.signal, "abort")).toEqual([]);
  await drained(server.sockets);
  expect(server.sockets.size).toBe(0);
});
it("a cut-off body is broken, never a complete answer", async () => {
  const server = await serve((_request, response) => {
    response.writeHead(200, { "content-length": "100" }); response.write("partial");
    setImmediate(() => response.destroy());
  });
  expect(await new GuardedOrigin(new URL(server.origin), limits).call(get)).toEqual({ kind: "uncertain", reason: "broken-answer" });
});
it("a refused TCP connection is not sent", async () => {
  const server = await serve(() => undefined); await close?.(); close = undefined;
  expect(await new GuardedOrigin(new URL(server.origin), limits).call(get)).toEqual({ kind: "not-sent", reason: "unreachable" });
});
it.each(["before", "pace", "lookup", "answer", "body"] as const)("stopping at %s prevents further sends and leaves no stop listener", async phase => {
  const stopped = new AbortController(), authorize = vi.fn(() => true);
  let count = 0;
  const server = await serve((_request, response) => {
    count++;
    if (phase === "body") { response.writeHead(200); response.write("partial"); }
    if (phase !== "body") stopped.abort();
  });
  if (phase === "body") {
    const original = http.request;
    vi.spyOn(http, "request").mockImplementation((...args: Parameters<typeof http.request>) => {
      const request = Reflect.apply(original, http, args) as http.ClientRequest;
      request.on("response", response => response.once("data", () => stopped.abort()));
      return request;
    });
  }
  let origin = server.origin;
  let resolve: Lookup | undefined;
  if (phase === "lookup") {
    origin = "https://source.invalid";
    resolve = (_host, _options, done) => { stopped.abort(); done(null, [{ address: "8.8.8.8", family: 4 }]); };
  }
  if (phase === "before") stopped.abort();
  const call = new GuardedOrigin(new URL(origin), limits, { resolve, spacing: { lastMs: phase === "pace" ? clock : 0 } })
    .call({ ...get, authorize, signal: stopped.signal });
  if (phase === "pace") stopped.abort();
  expect(await call).toEqual({ kind: phase === "answer" || phase === "body" ? "uncertain" : "not-sent", reason: "stopped" });
  expect(count).toBe(phase === "answer" || phase === "body" ? 1 : 0);
  expect(authorize).toHaveBeenCalledTimes(count);
  expect(getEventListeners(stopped.signal, "abort")).toEqual([]);
  await drained(server.sockets);
  expect(server.sockets.size).toBe(0);
});
