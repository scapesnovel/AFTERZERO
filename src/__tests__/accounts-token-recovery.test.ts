/** Round-one E/F: existence is not a credential; recovery uses the original password, boundedly. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import { HttpAccountAdapter, type AccountAdapter, type CreateCall, type CreateOutcome, type StatusOutcome } from "../accounts/http.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore, requestAccountStop } from "../accounts/store.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
const terms = "e".repeat(64), uid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, registry: string, store: AccountStore, vault: AccountVault;
const request = (key: string, origin = "http://127.0.0.1:9", service = "pretend"): AccountRequest => ({ version: 1, key, service, origin,
  purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope = (origin = "http://127.0.0.1:9", maxPerDay = 20): AccountScope => ({ version: 1, maxPerDay,
  services: [{ service: "pretend", origin, purposes: ["work"], terms: [terms], maxAccounts: 3 },
    { service: "other", origin: "http://127.0.0.1:8", purposes: ["work"], terms: [terms], maxAccounts: 2 }] });
class Provider implements AccountAdapter {
  posts = 0; password: string | null = null; mode: "lost" | "ok" | "outage" | "different" | "no-token" = "lost";
  legacyToken: Buffer | null = null;
  async create(call: CreateCall): Promise<CreateOutcome> {
    this.posts++;
    if (this.password !== null && this.password !== call.password.toString()) return { kind: "refused", code: "password-mismatch" };
    this.password ??= call.password.toString();
    if (this.mode === "lost" || this.mode === "outage") { this.mode = "outage"; return { kind: "uncertain", reason: "lost-reply" }; }
    return { kind: "created", accountRef: this.mode === "different" ? "wrong-reference" : "known-account",
      token: this.mode === "no-token" ? null : Buffer.from("authenticated-token") };
  }
  async status(_key: string): Promise<StatusOutcome> { return { kind: "created", accountRef: "known-account", token: this.legacyToken }; }
}
const engine = (provider: Provider) => new AccountCoordinator(store, vault, { adapter: () => provider });
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-token-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); const key = path.join(root, "key"); fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  store = new AccountStore(registry, path.join(root, "witness"), { modelUid: uid, initialize: true });
  vault = new AccountVault(path.join(root, "vault"), key, { create: true }); store.setScope(scope()); store.enable();
});
afterEach(() => { vi.restoreAllMocks(); store.close(); vault.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it("records existence and wipes legacy status tokens immediately, then authenticates recovery on a later tick without caps", async () => {
  const provider = new Provider(); store.register(request("one")); const coordinator = engine(provider);
  await coordinator.runOnce(); provider.legacyToken = Buffer.from("must-not-be-used"); await coordinator.runOnce();
  expect(provider.legacyToken.every(byte => byte === 0)).toBe(true);
  expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "known-account" });
  expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
  expect(provider.posts).toBe(1); expect(vault.has(store.handles(1).token!)).toBe(false);
  // An already-existing account may recover its token even after other work consumes today's cap.
  const other = store.register(request("other", "http://127.0.0.1:8", "other")); store.classify(); store.beginCreate(other); store.created(other, "other-account", null);
  store.setScope(scope(undefined, 1)); provider.mode = "ok"; await coordinator.runOnce();
  expect(provider.posts).toBe(2);
  const token = vault.get(store.handles(1).token!, "token"); expect(token.toString()).toBe("authenticated-token"); token.fill(0);
  expect(store.events().filter(each => each.kind === "created")).toHaveLength(2);
});
it("records a known created account even when token storage fails, rather than staying uncertain forever", async () => {
  const provider = new Provider(); provider.mode = "ok"; store.register(request("one"));
  const put = vault.put.bind(vault);
  vi.spyOn(vault, "put").mockImplementation((handle, kind, value) => { if (kind === "token") throw new Error("pretend disk failure"); put(handle, kind, value); });
  await engine(provider).runOnce();
  expect(store.accounts()[0]).toMatchObject({ state: "created", reason: "credential-unavailable" });
  expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
  vi.restoreAllMocks(); await engine(provider).runOnce();
  expect(vault.has(store.handles(1).token!)).toBe(true);
  expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
});
it("bounds authenticated replay attempts to three, preserving the existing reference on outage or mismatch", async () => {
  const provider = new Provider(); store.register(request("one")); await engine(provider).runOnce(); await engine(provider).runOnce();
  const now = Date.now(); let clock = now; vi.spyOn(Date, "now").mockImplementation(() => clock);
  provider.mode = "different";
  for (let tick = 0; tick < 8; tick++) { clock += 60_001; await engine(provider).runOnce(); }
  expect(provider.posts).toBe(2); // Original send plus one replay; the first reference mismatch stops further attempts.
  expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "known-account", reason: "credential-unavailable" });
  expect(vault.has(store.handles(1).token!)).toBe(false);
  expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
});
it("clears a no-token placeholder and never replays for it again", async () => {
  const provider = new Provider(); store.register(request("one")); await engine(provider).runOnce(); await engine(provider).runOnce();
  provider.mode = "no-token"; await engine(provider).runOnce(); await engine(provider).runOnce();
  expect(store.handles(1).token).toBeNull(); expect(provider.posts).toBe(2);
});
it("honors owner stop and narrowed terms for credential recovery; a missing password never causes a replacement", async () => {
  const provider = new Provider(); store.register(request("one")); await engine(provider).runOnce(); await engine(provider).runOnce(); provider.mode = "ok";
  requestAccountStop(registry); await engine(provider).runOnce(); expect(provider.posts).toBe(1);
  store.enable(); store.setScope({ ...scope(), services: scope().services.map(each => ({ ...each, terms: [] })) });
  await engine(provider).runOnce(); expect(provider.posts).toBe(1);
  store.setScope(scope()); vault.shred(store.handles(1).secret!); await engine(provider).runOnce();
  expect(provider.posts).toBe(1); expect(store.accounts()[0].state).toBe("created");
});
it("learns a revoked in-doubt account reference by status only, without ever replaying or restoring its credentials", async () => {
  const provider = new Provider(); store.register(request("one")); await engine(provider).runOnce(); store.revoke(1);
  await engine(provider).runOnce(); await engine(provider).runOnce();
  expect(provider.posts).toBe(1); expect(store.accounts()[0]).toMatchObject({ state: "revoked", accountRef: "known-account" });
  expect(vault.handles()).toEqual([]); expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
});
it("F: cleans credentials after interrupted refusal, cancellation after 429, and provider-final duplication", async () => {
  const start = (key: string) => {
    const id = store.register(request(key)); store.classify(); const intent = store.beginCreate(id)!;
    vault.put(intent.secretHandle, "password", Buffer.from("pretend-password")); return { id, intent };
  };
  const a = start("refused"); store.refused(a.id, "provider-refused");
  const b = start("cancelled"); store.retryLater(b.id, Date.now() + 60_000); store.cancel(b.id);
  const c = start("live"); store.created(c.id, "shared-account", null);
  const d = start("duplicate"); store.created(d.id, "shared-account", null);
  expect(store.liveHandles()).toEqual([c.intent.secretHandle]);
  await engine(new Provider()).runOnce();
  expect(vault.handles()).toEqual([c.intent.secretHandle]);
  expect(store.accounts().map(each => each.state)).toEqual(["refused", "cancelled", "created", "duplicate"]);
});
it("E: the pretend protocol never returns a token for GET or for a same-key POST with the wrong password", async () => {
  let stored: { key: string; password: string } | undefined;
  const server = http.createServer((incoming, outgoing) => {
    let text = ""; incoming.on("data", data => { text += data; }); incoming.on("end", () => {
      outgoing.setHeader("content-type", "application/json");
      if (incoming.method === "GET") { outgoing.end('{"accountRef":"pretend-account"}'); return; }
      const body = JSON.parse(text) as { password: string }, key = String(incoming.headers["idempotency-key"]);
      if (stored && (stored.key !== key || stored.password !== body.password)) {
        outgoing.writeHead(403); outgoing.end('{"code":"password-mismatch"}'); return;
      }
      stored = { key, password: body.password }; outgoing.writeHead(201); outgoing.end('{"accountRef":"pretend-account","token":"private-token"}');
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, adapter = new HttpAccountAdapter(origin);
  const key = "00000000-0000-4000-8000-000000000001";
  try {
    const one = await adapter.create({ service: "pretend", purpose: "work", idempotencyKey: key, password: Buffer.from("correct") });
    expect(one.kind).toBe("created"); if (one.kind === "created") one.token?.fill(0);
    expect(await adapter.status(key)).toMatchObject({ kind: "created", token: null });
    expect(await adapter.create({ service: "pretend", purpose: "work", idempotencyKey: key, password: Buffer.from("wrong") }))
      .toEqual({ kind: "refused", code: "password-mismatch" });
  } finally { await new Promise<void>(done => server.close(() => done())); }
});
