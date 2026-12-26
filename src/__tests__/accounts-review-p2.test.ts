/** Review round 2 (AC1c owner controls): part-two probes at b2deb94. Loopback pretend service only; no real account. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccountCommand, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
import { ACCOUNT_BASE_SCHEMA, AccountStore } from "../accounts/store.js";
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";

const terms = "e".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let delayMs = 0, sameRef = false, failPosts = 0, refuseNext = false;
let root: string, configFile: string, config: AccountOwnerConfig, origin: string, server: http.Server, posts: number;
const privateFile = (name: string, value: unknown) => {
  const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file;
};
const run = (kind: string, ...args: string[]) => runAccountCommand(parseAccountCommand([kind, configFile, ...args]));
const request = (key: string): AccountRequest => ({ version: 1, key, service: "pretend", origin, purpose: "work", job: "job",
  category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope = (): AccountScope => ({ version: 1, maxPerDay: 3,
  services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts: 2 }] });
const sealed = (handle: string) => path.join(config.vault, `${handle}.sealed`);

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-review-p2-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  config = { version: 1, modelUid, accountsRoot: path.join(root, "registry"), witness: path.join(root, "witness"),
    vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); configFile = privateFile("config.json", config);
  posts = 0; delayMs = 0; sameRef = false; failPosts = 0; refuseNext = false;
  const remote = new Map<string, string>();
  server = http.createServer((incoming, outgoing) => {
    outgoing.setHeader("content-type", "application/json");
    if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
      incoming.resume(); incoming.on("end", async () => {
        posts++; await new Promise(done => setTimeout(done, delayMs)); const key = String(incoming.headers["idempotency-key"]);
        if (failPosts > 0) { failPosts--; outgoing.writeHead(500); outgoing.end("{}"); return; }
        if (refuseNext) { refuseNext = false; outgoing.writeHead(400); outgoing.end(JSON.stringify({ code: "refused-here" })); return; }
        if (!remote.has(key)) remote.set(key, sameRef ? "pretend-account-1" : `pretend-account-${remote.size + 1}`);
        outgoing.writeHead(201); outgoing.end(JSON.stringify({ accountRef: remote.get(key), token: "pretend-session-token" }));
      });
    } else if (incoming.method === "GET" && incoming.url?.startsWith("/v1/accounts/by-key/")) {
      const accountRef = remote.get(incoming.url.slice("/v1/accounts/by-key/".length));
      outgoing.writeHead(accountRef ? 200 : 404); outgoing.end(JSON.stringify(accountRef ? { accountRef } : {}));
    } else { outgoing.writeHead(400); outgoing.end("{}"); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  await new Promise<void>(done => server.close(() => done())); fs.rmSync(root, { recursive: true, force: true });
});


const scopeWith = (maxAccounts: number, maxPerDay = 3): AccountScope => ({ version: 1, maxPerDay,
  services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts }] });
const setup = async (s: AccountScope) => { await run("init"); await run("scope", privateFile(`s-${randomUUID()}.json`, s)); await run("enable"); };
const add = (key: string) => run("add", privateFile(`${key}.json`, request(key)));
const states = () => { const r = AccountStore.readOnly(config.accountsRoot, config.witness, modelUid); try { return r.accounts().map(a => a.state); } finally { r.close(); } };
function legacyRegistry(): void {
  // A registry exactly as 3714e07 left it: base schema, user_version 0.
  fs.mkdirSync(config.accountsRoot, { mode: 0o700 });
  const file = path.join(config.accountsRoot, "accounts.db"), db = new Database(file);
  db.pragma("journal_mode = WAL"); db.exec(ACCOUNT_BASE_SCHEMA);
  const store = randomUUID();
  db.prepare("INSERT INTO meta VALUES (1, ?, ?, 1, 0, 1, ?, 0)").run(store, modelUid, Date.now());
  db.close(); fs.chmodSync(file, 0o600);
  fs.writeFileSync(config.witness, JSON.stringify({ store, generation: 1 }), { mode: 0o600 });
  fs.mkdirSync(config.vault, { mode: 0o700 });
}
describe("b2deb94", () => {
  it("daily limit still counts a signup dated in the future after enable resets the clock mark", async () => {
    await setup(scopeWith(5, 1));
    const real = Date.now.bind(Date), year = 365 * 24 * 3_600_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => real() + year);
    await add("future"); await run("once"); expect(posts).toBe(1);
    spy.mockRestore();
    await run("once"); // the clock went back: paused
    await run("enable");
    await add("now"); await run("once"); await run("once");
    expect(posts).toBe(1);
    // Only the daily limit held it back: one more per day lets it go.
    await run("stop"); await run("scope", privateFile("wider.json", scopeWith(5, 2))); await run("enable"); await run("once");
    expect(posts).toBe(2);
  });
  it("a waiting duplicate stays duplicate while the first account is in doubt, created or revoked", async () => {
    await setup(scopeWith(1));
    failPosts = 1; await add("first"); await run("once");
    await add("second"); failPosts = 1000; await run("once"); await run("once");
    expect(states()).toEqual(["uncertain", "duplicate"]);
    failPosts = 0; await run("once"); await run("once");
    expect(states()).toEqual(["created", "duplicate"]);
    await run("stop"); await run("revoke", "1"); await run("enable"); await run("once"); await run("once");
    expect(states()).toEqual(["revoked", "duplicate"]);
  });
  it("a duplicate resumes after the first was refused, and a provider duplicate is final", async () => {
    await setup(scopeWith(2));
    refuseNext = true; await add("a"); await run("once"); expect(states()).toEqual(["refused"]);
    sameRef = true; await add("b"); await run("once"); await add("c"); await run("once");
    expect(states()).toEqual(["refused", "created", "duplicate"]);
    const before = posts; await run("once"); await run("once");
    expect(posts).toBe(before);
  });
  it("status works on a registry made before the migration", async () => {
    legacyRegistry();
    let statusError: unknown; try { await run("status"); } catch (e) { statusError = e; }
    await run("scope", privateFile("s.json", scopeWith(1)));
    const after = await run("status") as { policy: { scopeRevision: number } };
    expect(after.policy.scopeRevision).toBe(1);
    expect(statusError).toBeUndefined();
  });
  it("killed after the migration commits but before its witness write: status and the next command recover", async () => {
    legacyRegistry();
    const rename = fs.renameSync.bind(fs); let failed = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((a: fs.PathLike, b: fs.PathLike) => {
      if (!failed && String(b) === config.witness) { failed = true; throw new Error("killed"); }
      return rename(a, b);
    }) as typeof fs.renameSync);
    await expect(run("scope", privateFile("s.json", scopeWith(1)))).rejects.toThrow();
    vi.restoreAllMocks(); expect(failed).toBe(true);
    await expect(run("status")).resolves.toBeDefined();
    await run("scope", privateFile("s2.json", scopeWith(1))); await run("enable");
    await add("x"); await run("once"); expect(posts).toBe(1);
  });
});
