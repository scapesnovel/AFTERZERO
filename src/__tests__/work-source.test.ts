import dns from "node:dns";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SOURCE_HTTP, WorkSource, sourceOrigin } from "../economy/work/source.js";
import { listed, pretendSource } from "./work-source-server.js";

let close: (() => Promise<void>) | undefined;
let clock: number;
beforeEach(() => {
  clock = Date.parse("2026-12-26T10:20:00Z");
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(async () => { await close?.(); close = undefined; vi.restoreAllMocks(); });
async function page(body: unknown, status = 200, headers: Record<string, string> = {}) {
  const server = await pretendSource(() => {
    clock += 1000;
    return { status, headers, body: Buffer.isBuffer(body) ? body : JSON.stringify(body) };
  });
  close = server.close;
  const result = await new WorkSource(server.origin).page(null, () => true);
  return { result, server };
}
const broken = { kind: "failed", reason: "broken", waitMs: 0 };
const good = () => listed("request-1");
it("fixes the protocol limits and sends exactly GET, path, cursor, host and accept", async () => {
  expect(SOURCE_HTTP).toEqual({ maxBytes: 262144, timeoutMs: 10000, spacingMs: 1000 });
  const server = await pretendSource(() => { clock += 1000; return { requests: [], next: null }; });
  close = server.close;
  const received: unknown[] = [];
  server.server.on("request", request => received.push({ host: request.headers.host, accept: request.headers.accept }));
  const source = new WorkSource(server.origin);
  expect(await source.page(null, () => true)).toEqual({ kind: "page", requests: [], next: null });
  expect(await source.page("a._~-09", () => true)).toEqual({ kind: "page", requests: [], next: null });
  expect(server.calls).toEqual(["GET /v1/requests", "GET /v1/requests?cursor=a._~-09"]);
  expect(received).toEqual(Array.from({ length: 2 }, () => ({ host: new URL(server.origin).host, accept: "application/json" })));
});
it.each([0, 50, 51])("checks the page count at %i", async count => {
  const requests = Array.from({ length: count }, (_, index) => listed(`job-${index}`));
  const { result } = await page({ requests, next: null });
  expect(result).toEqual(count > 50 ? broken : {
    kind: "page", requests: requests.map(({ id, ...request }) => ({ id, request })), next: null,
  });
});
it.each([
  null, [], {}, { requests: [] }, { next: null }, { requests: [], next: null, extra: false },
  { requests: null, next: null }, { requests: {}, next: null },
])("refuses a page of the wrong exact form: %j", async body => {
  expect((await page(body)).result).toEqual(broken);
});
const keys = Object.keys(good()).filter(key => key !== "id");
it.each(keys)("a missing %s spoils the request, not the page", async key => {
  const request: Record<string, unknown> = good(); delete request[key];
  expect((await page({ requests: [request, listed("other")], next: null })).result).toEqual({
    kind: "page", requests: [{ id: "request-1", request: null }, { id: "other", request: (() => { const { id: _, ...rest } = listed("other"); return rest; })() }], next: null,
  });
});
it.each(keys)("a wrong type for %s spoils the request, not the page", async key => {
  const request: Record<string, unknown> = { ...good(), [key]: {} };
  expect((await page({ requests: [request], next: null })).result).toEqual({
    kind: "page", requests: [{ id: "request-1", request: null }], next: null,
  });
});
it("an extra field is unreadable, including a condition that looks harmless", async () => {
  expect((await page({ requests: [{ ...good(), extra: "pay first" }], next: null })).result)
    .toEqual({ kind: "page", requests: [{ id: "request-1", request: null }], next: null });
});
const numeric = [
  ["priceCents", 999999999], ["upfrontCents", 999999999], ["depositCents", 999999999],
  ["feesCents", 999999999], ["minimumCents", 999999999], ["feeBps", 10000], ["delayMinutes", 525600],
] as const;
it.each(numeric)("%s accepts both limits and null, rejects outside and fractions", async (key, max) => {
  const values = [null, 0, max, -1, max + 1, 0.5];
  const requests = values.map((value, index) => ({ ...good(), id: `n${index}`, [key]: value }));
  const { result } = await page({ requests, next: null });
  expect(result).toEqual({ kind: "page", requests: requests.map(({ id, ...request }, index) => ({
    id, request: index < 3 ? request : null,
  })), next: null });
});
it.each([
  ["status", ["open", "closed"], ["unknown", null, "OPEN"]],
  ["currency", ["USD", "XYZ"], ["US", "USDD", "usd", null]],
  ["rights", ["clear", "denied", null], ["allowed", "unknown"]],
  ["ai", ["allowed", "denied", null], ["clear", "unknown"]],
  ["access", ["ready", "blocked", null], ["verified", "unknown"]],
  ["payout", ["ready", "blocked", null], ["verified", "unknown"]],
  ["reserved", [true, false, null], [0, 1, "true"]],
  ["due", [null, "open", "1000-01-01T00:00Z", "9999-12-31T23:59Z", "2028-02-29T00:00Z"],
    ["2026-02-29T00:00Z", "2026-12-26T24:00Z", "2026-12-26T10:20:00Z", "0000-01-01T00:00Z", "unknown"]],
] satisfies [string, unknown[], unknown[]][])("%s has only the protocol values", async (key, allowed, denied) => {
  const requests = [...allowed, ...denied].map((value, index) => ({ ...good(), id: `e${index}`, [key]: value }));
  expect((await page({ requests, next: null })).result).toEqual({
    kind: "page", requests: requests.map(({ id, ...request }, index) => ({ id, request: index < allowed.length ? request : null })), next: null,
  });
});
it.each(["kind", "title", "task", "input", "terms"])("%s accepts empty and complete Unicode, refuses half surrogates", async key => {
  const values = ["", "🙂", "\ud800", "\udfff"];
  const requests = values.map((value, index) => ({ ...good(), id: `t${index}`, [key]: value }));
  expect((await page({ requests, next: null })).result).toEqual({
    kind: "page", requests: requests.map(({ id, ...request }, index) => ({ id, request: index < 2 ? request : null })), next: null,
  });
});
it.each([undefined, null, 1, {}, "", "x".repeat(201), "\ud800"])("an unreadable number %j spoils the whole page", async id => {
  expect((await page({ requests: [good(), { ...good(), id }], next: null })).result).toEqual(broken);
});
it.each(["x", "x".repeat(200), "🙂".repeat(200)])("accepts a readable request number at the boundary", async id => {
  const { id: _, ...request } = good();
  expect((await page({ requests: [{ id, ...request }], next: null })).result)
    .toEqual({ kind: "page", requests: [{ id, request }], next: null });
});
it.each([
  [null, true], ["a", true], ["a".repeat(200), true], ["A09._~-", true],
  ["", false], ["a".repeat(201), false], ["a b", false], ["a/b", false], ["🙂", false], ["\ud800", false], [0, false], [{}, false],
] as const)(
  "checks cursor syntax and both limits: %j", async (next, valid) => {
    expect((await page({ requests: [], next })).result).toEqual(valid ? { kind: "page", requests: [], next } : broken);
  });
it.each([262143, 262144, 262145])("checks the byte boundary at %i, not a character count", async bytes => {
  const base = JSON.stringify({ requests: [good()], next: null });
  const body = Buffer.from(base + " ".repeat(bytes - Buffer.byteLength(base)));
  expect((await page(body)).result).toEqual(bytes > 262144 ? { kind: "failed", reason: "too_large", waitMs: 0 } : {
    kind: "page", requests: [{ id: "request-1", request: (() => { const { id: _, ...request } = good(); return request; })() }], next: null,
  });
});
it.each([
  Buffer.from('{"requests":[],"next":null'), Buffer.from("not json"),
  Buffer.concat([Buffer.from('{"requests":[],"next":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')]),
  Buffer.from([0xff]),
])("refuses malformed JSON and broken UTF-8", async body => { expect((await page(body)).result).toEqual(broken); });
it("refuses invalid UTF-8 even inside an otherwise readable request text", async () => {
  const json = JSON.stringify({ requests: [{ ...good(), title: "bad-marker" }], next: null });
  const at = json.indexOf("bad-marker");
  const body = Buffer.concat([Buffer.from(json.slice(0, at)), Buffer.from([0xff]), Buffer.from(json.slice(at + "bad-marker".length))]);
  expect((await page(body)).result).toEqual(broken);
});
it.each(Array.from({ length: 399 }, (_, index) => index + 201))(
  "maps HTTP %i to its precise reason without using its body", async status => {
    expect((await page({ requests: [], next: null }, status)).result).toEqual({
      kind: "failed", reason: status === 429 || status === 503 ? "wait" : status >= 300 && status < 400 ? "redirect" : "refused", waitMs: 0,
    });
  });
it.each([429, 503])("HTTP %i honors seconds, date, past and unreadable Retry-After", async status => {
  const headers = [undefined, "120", "0", "Sat, 26 Dec 2026 10:22:00 GMT", "Sat, 26 Dec 2026 10:19:00 GMT", "unreadable"];
  const waits = [0, 120000, 0, 116000, 0, 0];
  const server = await pretendSource((_cursor, call) => {
    clock = Date.parse("2026-12-26T10:20:00Z") + call * 1000;
    return { status, headers: headers[call - 1] === undefined ? {} : { "retry-after": headers[call - 1]! }, body: "" };
  });
  close = server.close;
  for (let index = 0; index < headers.length; index++) {
    clock = Date.parse("2026-12-26T10:20:00Z") + index * 2000;
    const result = await new WorkSource(server.origin).page(null, () => true);
    expect(result).toEqual({ kind: "failed", reason: "wait", waitMs: waits[index] });
  }
});
it.each([
  "https://127.0.0.1:1234", "http://localhost:1234", "https://example.com:443", "http://example.com:80",
  "http://192.168.1.1:1234", "http://127.0.0.2:1234", "http://0.0.0.0:1234", "http://127.0.0.1",
  "http://127.0.0.1:65536", "http://127.0.0.1:80", "http://127.0.0.1:1234/",
  "http://user@127.0.0.1:1234", "http://127.0.0.1:1234?x", "http://127.0.0.1:1234#x",
])("refuses non-exact loopback origin %s before lookup", origin => {
  const lookup = vi.spyOn(dns, "lookup");
  expect(sourceOrigin(origin)).toBe(false); expect(() => new WorkSource(origin)).toThrow();
  expect(lookup).not.toHaveBeenCalled();
});
it("accepts only canonical IPv4 and IPv6 loopback origins with a port", () => {
  for (const origin of ["http://127.0.0.1:1", "http://127.0.0.1:65535", "http://[::1]:1234"]) {
    expect(sourceOrigin(origin)).toBe(true); expect(() => new WorkSource(origin)).not.toThrow();
  }
});
it("withholding and an already stopped call send nothing", async () => {
  const server = await pretendSource(() => ({ requests: [], next: null })); close = server.close;
  const authorize = vi.fn(() => false), stopped = new AbortController(); stopped.abort();
  expect(await new WorkSource(server.origin).page(null, authorize)).toEqual({ kind: "withheld" });
  expect(authorize).toHaveBeenCalledTimes(1);
  expect(await new WorkSource(server.origin).page(null, authorize, stopped.signal)).toEqual({ kind: "stopped" });
  expect(server.calls).toEqual([]);
});
it.each(["timeout", "lost_reply", "broken", "unreachable"] as const)("maps network failure to %s without server text", async reason => {
  const server = await pretendSource(() => null); close = server.close;
  if (reason === "unreachable") { await server.close(); close = undefined; }
  if (reason === "lost_reply") server.server.on("request", request => request.socket.destroy());
  if (reason === "broken") server.server.on("request", (_request, response) => {
    response.writeHead(200, { "content-length": "100" }); response.write("partial");
    setImmediate(() => response.destroy());
  });
  expect(await new WorkSource(server.origin, reason === "timeout" ? 10 : 5_000).page(null, () => true)).toEqual({ kind: "failed", reason, waitMs: 0 });
});
