/** Independent narrow review of 4a9165c, 5dd191f and 068cbce (33.30 to 33.32), round 4. Pretend services only.
 * R4-1: a faulty adapter answer without a reply, or with a token that is not a buffer, still ended the tick for
 * every other request; on first creation it did so at every tick, and a missing reference was recorded as created. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import type { AccountAdapter, CreateOutcome, StatusOutcome } from "../accounts/http.js";
import type { AccountRequest } from "../accounts/policy.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore, requestAccountStop } from "../accounts/store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "d".repeat(64);
const FIRST = "http://127.0.0.1:9", OTHER = "http://127.0.0.1:10";
let root: string, registry: string, witness: string, key: string, store: AccountStore, vault: AccountVault, clock: number;
const need = (service = "pretend", origin = FIRST, id = "need"): AccountRequest => ({ version: 1, key: id, service, origin,
  purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope = (first = FIRST) => ({ version: 1 as const, maxPerDay: 5, services: [
  { service: "pretend", origin: first, purposes: ["work"], terms: [terms], maxAccounts: 1 },
  { service: "other", origin: OTHER, purposes: ["work"], terms: [terms], maxAccounts: 1 },
] });
const open = (initialize = false) => { store = new AccountStore(registry, witness, { modelUid, ...(initialize ? { initialize } : {}) }); };
const mismatches = () => store.events().filter(event => event.kind === "recovery-reference-mismatch");
const freeze = () => { clock = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => clock); };
const created = (accountRef: string, token: Buffer | null = null): CreateOutcome & StatusOutcome => ({ kind: "created", accountRef, token });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "review-round4-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); witness = path.join(root, "witness"); key = path.join(root, "key");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  open(true); vault = new AccountVault(path.join(root, "vault"), key, { create: true });
  store.setScope(scope()); store.enable();
});
afterEach(() => { vi.restoreAllMocks(); store.close(); vault.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

/** Lost first reply, then reconciliation: one account recorded, its token still missing. */
async function lostToken(adapter: AccountAdapter): Promise<void> {
  store.register(need());
  await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
  await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
  expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "first" });
}

describe("R3-1: the first different account ends credential repeats for good", () => {
  it.each(["repeat", "status"] as const)("found by the %s: a restart, stop and enable, a new scope and a week change nothing", async where => {
    let posts = 0, statuses = 0; const tokens: Buffer[] = [];
    const adapter: AccountAdapter = {
      create: async () => {
        if (++posts === 1) return { kind: "uncertain", reason: "lost-reply" };
        const token = Buffer.from("token-of-another-account"); tokens.push(token); return created(`extra-${posts}`, token);
      },
      status: async () => created(where === "status" && ++statuses > 1 ? "elsewhere" : "first"),
    };
    await lostToken(adapter); freeze(); const before = store.accounts()[0], handles = store.handles(1);
    const tick = () => new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
    clock += 60_001; await tick();
    const sent = posts; expect(sent).toBe(where === "repeat" ? 2 : 1); expect(mismatches()).toHaveLength(1);
    clock += 60_001; await tick();
    store.close(); open(); clock += 60_001; await tick();                       // restart
    store.stop(); store.enable(); clock += 60_001; await tick();                // owner stop, then enable
    store.setScope({ ...scope(), maxPerDay: 4 }); store.enable(); clock += 60_001; await tick(); // reviewed again
    for (let day = 0; day < 7; day++) { clock += 86_400_000; await tick(); }
    expect(posts).toBe(sent); expect(mismatches()).toHaveLength(1); expect(store.pendingTokens()).toEqual([]);
    expect(store.accounts()[0]).toEqual(before); expect(store.handles(1)).toEqual(handles);
    expect(tokens.every(token => token.every(byte => byte === 0))).toBe(true);
    for (const file of fs.readdirSync(registry)) expect(fs.readFileSync(path.join(registry, file)).includes("token-of-another-account")).toBe(false);
  });
  it("records the warning and spends the budget together: if one cannot be written, neither is", async () => {
    let posts = 0;
    const adapter: AccountAdapter = { status: async () => created("first"),
      create: async () => (++posts === 1 ? { kind: "uncertain", reason: "lost-reply" } : created("extra")) };
    await lostToken(adapter); freeze(); clock += 60_001;
    const prepare = Database.prototype.prepare;
    vi.spyOn(Database.prototype, "prepare").mockImplementation(function (this: Database.Database, sql: string) {
      if (/tokenAttempts=3 WHERE/.test(sql)) throw new Error("disk full");
      return prepare.call(this, sql);
    } as typeof prepare);
    await expect(new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce()).rejects.toThrow("disk full");
    expect(mismatches()).toEqual([]);
  });
  it("a mismatch that names an account held for another service leaves that account alone", async () => {
    let posts = 0;
    const adapter: AccountAdapter = { status: async () => created("first"),
      create: async call => call.service === "other" ? created("second", Buffer.from("second-token"))
        : ++posts === 1 ? { kind: "uncertain", reason: "lost-reply" } : created("second", Buffer.from("wrong-token")) };
    await lostToken(adapter); store.register(need("other", OTHER, "two")); freeze(); clock += 60_001;
    await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
    expect(store.accounts().map(each => [each.state, each.accountRef])).toEqual([["created", "first"], ["created", "second"]]);
    const saved = vault.get(store.handles(2).token!, "token"); expect(saved.toString()).toBe("second-token"); saved.fill(0);
  });
});

describe("R3-B over real loopback HTTP", () => {
  type Reply = (incoming: http.IncomingMessage, outgoing: http.ServerResponse, count: number) => void;
  async function provider(get: Reply, post: Reply, run: (count: { gets: number; posts: number }, tick: () => Promise<void>) => Promise<void>): Promise<void> {
    const count = { gets: 0, posts: 0 };
    const server = http.createServer((incoming, outgoing) => { incoming.resume(); incoming.on("end", () => {
      if (incoming.method === "POST") post(incoming, outgoing, ++count.posts); else get(incoming, outgoing, ++count.gets);
    }); });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      store.setScope(scope(origin)); store.enable(); store.register(need("pretend", origin));
      const coordinator = new AccountCoordinator(store, vault);
      await coordinator.runOnce(); await coordinator.runOnce();
      expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "first" });
      await run(count, () => coordinator.runOnce());
    } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  }
  const json = (outgoing: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}) => {
    outgoing.writeHead(status, { "content-type": "application/json", ...headers }); outgoing.end(body);
  };
  const lost: Reply = (_incoming, outgoing, count) => count === 1 ? outgoing.destroy() : json(outgoing, 201, '{"accountRef":"first","token":"t"}');
  it.each([
    ["404", 404, "{}", {}], ["500", 500, "{}", {}], ["a redirect", 302, "", { location: "/elsewhere" }], ["broken JSON", 200, "{", {}],
    ["an extra field", 200, '{"accountRef":"first","token":"t"}', {}], ["an unsafe reference", 200, '{"accountRef":"first\\n"}', {}],
  ] as const)("status answering %s never leads to a credential POST", async (_name, status, body, headers) => {
    await provider((_i, outgoing, count) => count === 1 ? json(outgoing, 200, '{"accountRef":"first"}') : json(outgoing, status, body, headers), lost, async (count, tick) => {
      await tick();
      expect(count).toEqual({ gets: 2, posts: 1 });
      expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "first", reason: "credential-unavailable" });
    });
  }, 120_000);
  it("an owner stop while the POST waits for its turn keeps it off the wire", async () => {
    await provider((_i, outgoing, count) => { json(outgoing, 200, '{"accountRef":"first"}'); if (count === 2) setTimeout(() => requestAccountStop(registry), 50); },
      lost, async (count, tick) => {
        await tick();
        expect(count).toEqual({ gets: 2, posts: 1 }); expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true });
      });
  }, 120_000);
});

describe("R3-A and R4-1: one faulty adapter answer stays one account's problem", () => {
  const shapes: Array<[string, unknown]> = [
    ["no reference", { kind: "created", token: null }], ["a null reference", { kind: "created", accountRef: null, token: null }],
    ["a reference too long", created("a".repeat(129))], ["a reference with a path", created("../first")],
    ["no reply at all", undefined], ["a null reply", null], ["a text reply", "created"], ["an unknown kind", { kind: "maybe" }],
    ["a token as text", { kind: "created", accountRef: "first", token: "private text" }], ["a token as a number", { kind: "created", accountRef: "first", token: 7 }],
    ["a reason in free text", { kind: "uncertain", reason: "private text" }], ["a refusal in free text", { kind: "refused", code: "private text" }],
    ["a rate limit without a time", { kind: "rate-limited" }], ["a rate limit in fractions", { kind: "rate-limited", retryAfterMs: 1_500.5 }],
  ];
  const second = created("second", Buffer.from("second-token"));
  const clean = () => { for (const file of fs.readdirSync(registry)) expect(fs.readFileSync(path.join(registry, file)).includes("private text")).toBe(false); };
  it.each(shapes.flatMap(([name, reply]) => [["repeat", name, reply], ["status", name, reply]] as Array<["repeat" | "status", string, unknown]>))(
    "credential recovery, %s answered with %s", async (where, _name, reply) => {
      let posts = 0, statuses = 0;
      const adapter: AccountAdapter = {
        create: async call => call.service === "other" ? second
          : ++posts === 1 ? { kind: "uncertain", reason: "lost-reply" } : (where === "repeat" ? reply : created("first", Buffer.from("t"))) as CreateOutcome,
        status: async () => (where === "status" && ++statuses > 1 ? reply : created("first")) as StatusOutcome,
      };
      await lostToken(adapter); store.register(need("other", OTHER, "two")); freeze(); clock += 60_001;
      await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
      expect(posts).toBe(where === "repeat" ? 2 : 1); clean();
      expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "first", reason: "credential-unavailable" });
      expect(store.accounts()[1]).toMatchObject({ state: "created", accountRef: "second" });
    });
  it.each(shapes)("first creation and every later status answered with %s", async (_name, reply) => {
    const adapter: AccountAdapter = { create: async call => call.service === "other" ? second : reply as CreateOutcome, status: async () => reply as StatusOutcome };
    store.register(need()); store.register(need("other", OTHER, "two"));
    for (let i = 0; i < 3; i++) await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
    expect(store.accounts()[1]).toMatchObject({ state: "created", accountRef: "second" }); clean();
    expect(store.accounts()[0]).toMatchObject({ state: "uncertain", accountRef: null, reason: "broken-answer" });
  });
  it.each([["a refusal", { kind: "refused", code: "no" }], ["a rate limit", { kind: "rate-limited", retryAfterMs: 1_000 }]] as Array<[string, unknown]>)(
    "a status that answers with %s, which only a creation may say, is uncertain", async (_name, reply) => {
      const adapter: AccountAdapter = { status: async () => reply as StatusOutcome,
        create: async call => call.service === "other" ? second : { kind: "uncertain", reason: "lost-reply" } };
      store.register(need()); store.register(need("other", OTHER, "two"));
      for (let i = 0; i < 3; i++) await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
      expect(store.accounts()[0]).toMatchObject({ state: "uncertain", reason: "broken-answer" });
      expect(store.accounts()[1]).toMatchObject({ state: "created", accountRef: "second" });
    });
  it("a creation that answers absent, which only a status may say, is uncertain", async () => {
    const adapter: AccountAdapter = { create: async () => ({ kind: "absent" }) as unknown as CreateOutcome, status: async () => ({ kind: "uncertain", reason: "server-error" }) };
    store.register(need()); await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
    expect(store.accounts()[0]).toMatchObject({ state: "uncertain", reason: "broken-answer" });
  });
  it("wipes the token of an answer it discards", async () => {
    let posts = 0; const token = Buffer.from("discarded-token");
    const adapter: AccountAdapter = { status: async () => created("first"),
      create: async () => ++posts === 1 ? { kind: "uncertain", reason: "lost-reply" } : created("../first", token) };
    await lostToken(adapter); freeze(); clock += 60_001; await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
    expect(posts).toBe(2); expect(token.every(byte => byte === 0)).toBe(true);
  });
  it.each([["uncertain", { kind: "uncertain", reason: "lost-reply" }], ["not sent", { kind: "not-sent", reason: "unreachable" }],
    ["refused", { kind: "refused", code: "no" }], ["rate-limited", { kind: "rate-limited", retryAfterMs: 1_000 }]] as Array<[string, object]>)(
    "wipes a token that arrives with a creation answered %s", async (_name, reply) => {
      const token = Buffer.from("stray-token");
      const adapter: AccountAdapter = { create: async () => ({ ...reply, token }) as unknown as CreateOutcome, status: async () => ({ kind: "absent" }) };
      store.register(need()); await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
      expect(token.every(byte => byte === 0)).toBe(true);
    });
  it("wipes a token that arrives with a status answered absent", async () => {
    const token = Buffer.from("stray-token");
    const adapter: AccountAdapter = { create: async () => ({ kind: "uncertain", reason: "lost-reply" }), status: async () => ({ kind: "absent", token }) as unknown as StatusOutcome };
    store.register(need());
    for (let i = 0; i < 2; i++) await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
    expect(token.every(byte => byte === 0)).toBe(true);
  });
  it("the registry itself never records an account without a reference", async () => {
    store.register(need()); store.classify(); store.beginCreate(1);
    for (const value of [undefined, null, 7]) expect(() => store.created(1, value as unknown as string, null)).toThrow();
    expect(store.accounts()[0]).toMatchObject({ state: "creating", accountRef: null });
  });
  it("a protected-store failure still stops the tick", async () => {
    const adapter: AccountAdapter = { create: async () => created("first"), status: async () => ({ kind: "absent" }) };
    store.register(need()); vi.spyOn(store, "created").mockImplementation(() => { throw new Error("registry unavailable"); });
    await expect(new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce()).rejects.toThrow("registry unavailable");
  });
});

describe("known bound, for the pre-live provider review", () => {
  it("a provider that ignores the repeat key, loses every reply and keeps naming the first account gets three repeats, then none", async () => {
    let posts = 0;
    const adapter: AccountAdapter = { status: async () => created("first"), create: async () => { posts++; return { kind: "uncertain", reason: "lost-reply" }; } };
    await lostToken(adapter); freeze();
    for (let i = 0; i < 8; i++) { clock += 60_001; await new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce(); }
    expect(posts).toBe(4); expect(mismatches()).toEqual([]);
  });
});
