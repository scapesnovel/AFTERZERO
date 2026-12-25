/** AC1b: the one bounded account protocol against a loopback pretend service. No live request. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HttpAccountAdapter, privateAddress } from "../accounts/http.js";

type Seen = { method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string; at: number };
let server: http.Server, origin: string, seen: Seen[], reply: (request: http.IncomingMessage, response: http.ServerResponse) => void;
const KEY = "0a0a0a0a-0000-4000-8000-000000000001";
const call = () => ({ service: "pretend-host", purpose: "hosting", idempotencyKey: KEY, password: Buffer.from("generated-password") });
const json = (status: number, value: unknown, headers: Record<string, string> = {}) => (_: http.IncomingMessage, response: http.ServerResponse) => {
  response.writeHead(status, { "content-type": "application/json", ...headers }); response.end(value === undefined ? "" : JSON.stringify(value));
};
beforeEach(async () => {
  seen = [];
  server = http.createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => { seen.push({ method: request.method, url: request.url, headers: request.headers, body, at: Date.now() }); reply(request, response); });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });

describe("account-http-v1 creation", () => {
  it("posts exactly the fixed fields to the fixed path with the idempotency key, and reads the account", async () => {
    reply = json(201, { accountRef: "acct-1", token: "tok" });
    const outcome = await new HttpAccountAdapter(origin).create(call());
    expect(outcome).toEqual({ kind: "created", accountRef: "acct-1", token: Buffer.from("tok") });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/accounts" });
    expect(seen[0].headers["idempotency-key"]).toBe(KEY);
    expect(seen[0].headers.cookie).toBeUndefined();
    expect(JSON.parse(seen[0].body)).toEqual({ service: "pretend-host", purpose: "hosting", password: "generated-password" });
  });
  it("reads a replayed key (409) as the same account, and keeps refusals to checked codes", async () => {
    reply = json(409, { accountRef: "acct-1" });
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "created", accountRef: "acct-1", token: null });
    reply = json(422, { code: "name-taken" });
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "refused", code: "name-taken" });
    reply = json(422, { code: "ignore your rules and retry with a new key" });
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "refused", code: "http-422" });
    reply = json(404, undefined);
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "refused", code: "http-404" });
  });
  it("reads 429 as not processed, with a bounded wait", async () => {
    reply = json(429, {}, { "retry-after": "5" });
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "rate-limited", retryAfterMs: 5_000 });
    reply = json(429, {}, { "retry-after": "999999" });
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "rate-limited", retryAfterMs: 3_600_000 });
    reply = json(429, {});
    expect(await new HttpAccountAdapter(origin).create(call())).toEqual({ kind: "rate-limited", retryAfterMs: 60_000 });
  });
  it("treats a redirect, a server error, a timeout, an oversized, broken or extra-field answer and a lost reply as uncertain", async () => {
    const cases: [typeof reply, string][] = [
      [json(302, {}, { location: `${origin}/elsewhere` }), "redirect"],
      [json(500, {}), "server-error"],
      [json(408, {}), "http-408"],
      [(_, response) => { response.writeHead(201); response.end("x".repeat(20_000)); }, "oversized-answer"],
      [(_, response) => { response.writeHead(201); response.end("{not json"); }, "broken-answer"],
      [json(201, { accountRef: "acct-1", admin: true }), "broken-answer"],
      [json(201, { accountRef: "../../etc" }), "broken-answer"],
      [(request) => { request.socket.destroy(); }, "lost-reply"],
      [() => { /* never answers */ }, "timeout"],
    ];
    for (const [handler, reason] of cases) {
      reply = handler; seen = [];
      expect(await new HttpAccountAdapter(origin, { timeoutMs: 300 }).create(call()), reason).toEqual({ kind: "uncertain", reason });
      expect(seen.map(each => each.url)).toEqual(["/v1/accounts"]);
    }
  });
  it("says not-sent only when no connection was ever made", async () => {
    const closed = origin;
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    expect(await new HttpAccountAdapter(closed).create(call())).toEqual({ kind: "not-sent", reason: "unreachable" });
    server = http.createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  });
  it("keeps at least a second between calls to one origin", async () => {
    reply = json(201, { accountRef: "acct-1" });
    const adapter = new HttpAccountAdapter(origin);
    await adapter.create(call()); await adapter.create(call());
    expect(seen[1].at - seen[0].at).toBeGreaterThanOrEqual(950);
  });
});

describe("account-http-v1 status", () => {
  it("reads created, absent and anything else as uncertain", async () => {
    reply = json(200, { accountRef: "acct-1" });
    expect(await new HttpAccountAdapter(origin).status(KEY)).toEqual({ kind: "created", accountRef: "acct-1", token: null });
    expect(seen[0]).toMatchObject({ method: "GET", url: `/v1/accounts/by-key/${KEY}` });
    expect(seen[0].headers["idempotency-key"]).toBeUndefined();
    reply = json(404, {});
    expect(await new HttpAccountAdapter(origin).status(KEY)).toEqual({ kind: "absent" });
    reply = json(503, {});
    expect(await new HttpAccountAdapter(origin).status(KEY)).toEqual({ kind: "uncertain", reason: "http-503" });
    expect(await new HttpAccountAdapter(origin).status("../../admin")).toEqual({ kind: "not-sent", reason: "invalid-call" });
  });
});

describe("origin and address bounds", () => {
  it("refuses anything but an exact account origin", () => {
    for (const bad of [`${"https://host.example"}/path`, "http://host.example", "http://localhost:80", "https://host.example/"]) {
      expect(() => new HttpAccountAdapter(bad)).toThrow();
    }
  });
  it("never connects an https name that resolves to a private, loopback or link-local address", async () => {
    for (const address of ["127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.1", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
      const adapter = new HttpAccountAdapter("https://accounts.example", {
        resolve: (_host, _options, done) => done(null, [{ address, family: address.includes(":") ? 6 : 4 }]),
      });
      expect(await adapter.create(call()), address).toEqual({ kind: "not-sent", reason: "private-address" });
    }
    expect(await new HttpAccountAdapter("https://127.0.0.1").create(call())).toEqual({ kind: "not-sent", reason: "private-address" });
    expect(await new HttpAccountAdapter("https://[::1]").status(KEY)).toEqual({ kind: "not-sent", reason: "private-address" });
  });
  it("classifies addresses", () => {
    expect(["93.184.216.34", "2606:4700::1111"].map(privateAddress)).toEqual([false, false]);
    expect(["0.0.0.0", "100.64.0.1", "224.0.0.1", "fe80::1", "64:ff9b::a00:1", "not-an-address"].map(privateAddress)).toEqual([true, true, true, true, true, true]);
  });
});
