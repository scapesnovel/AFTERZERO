/** AC1c through the coordinator seam. Every provider is pretend; protected state is disposable. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountCoordinator, type AccountCoordinatorOptions, type CreationBoundary } from "../accounts/create.js";
import type { AccountAdapter, CreateCall, CreateOutcome, StatusOutcome } from "../accounts/http.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore, requestAccount, requestAccountStop, restoreAccountStore } from "../accounts/store.js";

const terms = "b".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, registry: string, witness: string, vaultDir: string, keyFile: string, store: AccountStore, vault: AccountVault;
const request = (key: string, changes: Partial<AccountRequest> = {}): AccountRequest => ({ version: 1, key, service: "pretend",
  origin: "http://127.0.0.1:9", purpose: "work", job: "job-1", category: "ordinary", automation: "permitted",
  termsSha256: terms, costCents: 0, verification: [], ...changes });
const scope = (maxAccounts = 1): AccountScope => ({ version: 1, maxPerDay: 20, services: [
  { service: "pretend", origin: "http://127.0.0.1:9", purposes: ["work"], terms: [terms], maxAccounts },
  { service: "other", origin: "http://127.0.0.1:8", purposes: ["work"], terms: [terms], maxAccounts },
] });
class Pretend implements AccountAdapter {
  readonly remote = new Map<string, { accountRef: string; password: string }>();
  readonly calls: { kind: "create" | "status"; key: string }[] = [];
  next: "ok" | "lost" | "429" | "refused" | "throw" = "ok";
  statusFails = false;
  async create(call: CreateCall): Promise<CreateOutcome> {
    this.calls.push({ kind: "create", key: call.idempotencyKey });
    const mode = this.next; this.next = "ok";
    if (mode === "429") return { kind: "rate-limited", retryAfterMs: 1_000 };
    if (mode === "refused") return { kind: "refused", code: "provider-refused" };
    if (mode === "throw") throw new Error("untrusted body with a private token");
    if (!this.remote.has(call.idempotencyKey)) this.remote.set(call.idempotencyKey,
      { accountRef: `account-${this.remote.size + 1}`, password: call.password.toString() });
    if (mode === "lost") return { kind: "uncertain", reason: "lost-reply" };
    return { kind: "created", accountRef: this.remote.get(call.idempotencyKey)!.accountRef, token: Buffer.from("pretend-token") };
  }
  async status(key: string): Promise<StatusOutcome> {
    this.calls.push({ kind: "status", key });
    if (this.statusFails) return { kind: "uncertain", reason: "server-error" };
    const account = this.remote.get(key);
    return account ? { kind: "created", accountRef: account.accountRef, token: Buffer.from("pretend-token") } : { kind: "absent" };
  }
}
const engine = (provider: Pretend, options: AccountCoordinatorOptions = {}) => new AccountCoordinator(store, vault,
  { adapter: () => provider, ...options });
const reopen = () => {
  store.close(); vault.close();
  store = new AccountStore(registry, witness, { modelUid, repairWitness: true });
  vault = new AccountVault(vaultDir, keyFile);
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-create-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); witness = path.join(root, "witness"); vaultDir = path.join(root, "vault"); keyFile = path.join(root, "key");
  fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  store = new AccountStore(registry, witness, { modelUid, initialize: true });
  vault = new AccountVault(vaultDir, keyFile, { create: true }); store.setScope(scope()); store.enable();
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  try { store.close(); } finally { vault.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
describe("durable automatic creation", () => {
  it("ingests a trusted need without a per-account ask and leaves human/held requests visible", async () => {
    const provider = new Pretend();
    requestAccount(registry, request("ordinary")); requestAccount(registry, request("human", { verification: ["captcha"] }));
    requestAccount(registry, request("held", { termsSha256: null }));
    await engine(provider).runOnce(); await engine(provider).runOnce();
    expect(store.accounts().map(each => each.state)).toEqual(["created", "needs-human", "held"]);
    expect(provider.remote.size).toBe(1);
    expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
    const status = JSON.stringify({ accounts: store.accounts(), events: store.events(), reference: store.reference("ordinary") });
    expect(status).not.toContain("pretend-token"); expect(status).not.toContain(store.handles(1).secret);
    expect(status).not.toContain(store.handles(1).token);
  });
  for (const boundary of ["before-intent", "after-intent", "after-vault", "before-send", "after-send", "after-token"] satisfies CreationBoundary[]) {
    it(`survives a crash ${boundary}, then reconciles the same key and records one external account/event`, async () => {
      const provider = new Pretend(); store.register(request("one"));
      await expect(engine(provider, { boundary: point => { if (point === boundary) throw new Error("process lost"); } }).runOnce()).rejects.toThrow("process lost");
      const intentKey = store.inDoubt()[0]?.idempotencyKey, oldHandles = store.handles(1);
      reopen(); await engine(provider).runOnce(); await engine(provider).runOnce();
      expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "account-1" });
      expect(provider.remote.size).toBe(1);
      expect(new Set(provider.calls.map(each => each.key)).size).toBe(1);
      if (intentKey) expect(provider.calls.every(each => each.key === intentKey)).toBe(true);
      if (oldHandles.secret) expect(store.handles(1).secret).toBe(oldHandles.secret);
      if (oldHandles.token) expect(store.handles(1).token).toBe(oldHandles.token);
      expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
      expect(vault.handles()).toHaveLength(2);
    });
  }
  it("reconciles a remotely accepted lost reply and repeated status outages without another POST", async () => {
    const provider = new Pretend(); provider.next = "lost"; store.register(request("one"));
    await engine(provider).runOnce(); provider.statusFails = true;
    for (let i = 0; i < 3; i++) await engine(provider).runOnce();
    expect(store.accounts()[0].state).toBe("uncertain");
    expect(store.events().filter(each => each.kind === "uncertain")).toHaveLength(1);
    reopen(); provider.statusFails = false; await engine(provider).runOnce();
    expect(provider.calls.filter(each => each.kind === "create")).toHaveLength(1);
    expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
  });
  it("keeps its key and password over a durable 429 deadline and never retries early", async () => {
    const provider = new Pretend(); provider.next = "429"; store.register(request("one"));
    await engine(provider).runOnce(); const intent = store.handles(1), key = provider.calls[0].key;
    const saved = vault.get(intent.secret!, "password").toString();
    reopen(); await engine(provider).runOnce(); expect(provider.calls).toHaveLength(1);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2_000); await engine(provider).runOnce();
    expect(provider.calls.map(each => each.key)).toEqual([key, key]);
    expect(provider.remote.get(key)?.password).toBe(saved); expect(store.accounts()[0].state).toBe("created");
  });
  it("shreds a definite refusal and continues other requests after an individual adapter failure", async () => {
    const bad = new Pretend(), good = new Pretend(); bad.next = "throw";
    store.register(request("bad")); store.register(request("good", { service: "other", origin: "http://127.0.0.1:8" }));
    await engine(good, { adapter: intent => intent.request.service === "pretend" ? bad : good }).runOnce();
    expect(store.accounts().map(each => each.state)).toEqual(["uncertain", "created"]);
    expect(JSON.stringify(store.events())).not.toContain("private token");
    bad.next = "refused"; await engine(bad, { adapter: intent => intent.request.service === "pretend" ? bad : good }).runOnce();
    expect(store.accounts()[0].state).toBe("refused"); expect(vault.has(store.handles(1).secret!)).toBe(false);
  });
  it("resolves a repeated provider account reference once even when the owner's cap permits two", async () => {
    store.setScope(scope(2));
    const provider = new Pretend(); provider.create = async call => {
      provider.calls.push({ kind: "create", key: call.idempotencyKey });
      return { kind: "created", accountRef: "one-provider-account", token: null };
    };
    store.register(request("a")); store.register(request("b")); await engine(provider).runOnce();
    expect(store.accounts().map(each => each.state)).toEqual(["created", "duplicate"]);
    expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
    expect(store.reference("b")?.account).toBe("one-provider-account");
  });
});
describe("dispatch and owner safety", () => {
  it("checks stop after intent/vault persistence, sends nothing including status while stopped, and resumes the same intent", async () => {
    const provider = new Pretend(); store.register(request("one"));
    await engine(provider, { boundary: point => { if (point === "after-vault") requestAccountStop(registry); } }).runOnce();
    expect(provider.calls).toEqual([]); expect(store.accounts()[0].state).toBe("creating");
    await engine(provider).runOnce(); expect(provider.calls).toEqual([]);
    store.enable(); await engine(provider).runOnce();
    expect(provider.calls.map(each => each.kind)).toEqual(["status", "create"]);
  });
  it("revalidates narrowed terms before retrying an absent account, then lifts the hold under a new scope", async () => {
    const provider = new Pretend(); store.register(request("one"));
    await expect(engine(provider, { boundary: point => { if (point === "after-intent") throw new Error("crash"); } }).runOnce()).rejects.toThrow();
    const key = store.inDoubt()[0].idempotencyKey;
    const narrowed = scope(); store.setScope({ ...narrowed, services: narrowed.services.map(each => ({ ...each, terms: [] })) });
    await engine(provider).runOnce(); expect(provider.calls.map(each => each.kind)).toEqual(["status"]);
    expect(store.accounts()[0]).toMatchObject({ state: "uncertain", reason: "terms-unreviewed" });
    store.setScope(scope()); await engine(provider).runOnce();
    expect(provider.calls.at(-1)).toEqual({ kind: "create", key });
  });
  it("never treats an owner revoke as external deletion and retries interrupted local shredding", async () => {
    const provider = new Pretend(); store.register(request("one")); await engine(provider).runOnce();
    const handles = store.revoke(1); reopen(); await engine(provider).runOnce();
    expect(handles.every(each => !vault.has(each))).toBe(true);
    store.register(request("new-key")); await engine(provider).runOnce();
    expect(provider.remote.size).toBe(1); expect(store.accounts()[1].state).toBe("duplicate");
    expect(store.events().find(each => each.kind === "revoked")?.reason).toBe("still-exists-at-provider");
  });
  it("refuses a concurrent tick/writer and withholds a clock rollback until explicit enable", async () => {
    const provider = new Pretend(); store.register(request("one"));
    expect(() => new AccountStore(registry, witness, { modelUid })).toThrow();
    let finish!: () => void; const pending = new Promise<void>(done => { finish = done; });
    const coordinator = engine(provider, { boundary: async point => { if (point === "after-intent") await pending; } });
    const first = coordinator.runOnce(); await Promise.resolve(); await Promise.resolve();
    await expect(coordinator.runOnce()).rejects.toThrow("already running"); finish(); await first;
    store.register(request("second", { service: "other", origin: "http://127.0.0.1:8" }));
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now - 10_000); await engine(provider).runOnce();
    expect(store.policy().pauses).toEqual(["clock-backward"]);
    vi.restoreAllMocks(); await engine(provider).runOnce(); expect(provider.remote.size).toBe(1);
    store.enable(); await engine(provider).runOnce(); expect(provider.remote.size).toBe(2);
  });
  it("withholds real origins without constructing a live adapter", async () => {
    const live = request("not-live", { origin: "https://not-approved.example" });
    store.setScope({ version: 1, maxPerDay: 1, services: [{ service: live.service, origin: live.origin, purposes: ["work"], terms: [terms], maxAccounts: 1 }] });
    store.register(live); await new AccountCoordinator(store, vault).runOnce();
    expect(store.accounts()[0]).toMatchObject({ state: "uncertain", reason: "adapter-unavailable" });
    expect(vault.handles()).toEqual([]);
  });
});
describe("registry transaction and host loss", () => {
  it("rolls back state when its created event cannot be written; status later records it once, with no new POST", async () => {
    const provider = new Pretend(); store.register(request("one"));
    const raw = new Database(path.join(registry, "accounts.db"));
    raw.exec("CREATE TRIGGER fail_event BEFORE INSERT ON events WHEN NEW.kind='created' BEGIN SELECT RAISE(ABORT, 'pretend disk failure'); END");
    await expect(engine(provider).runOnce()).rejects.toThrow();
    expect(store.accounts()[0].state).toBe("creating"); expect(store.events().filter(each => each.kind === "created")).toEqual([]);
    raw.exec("DROP TRIGGER fail_event"); raw.close(); reopen(); await engine(provider).runOnce();
    expect(provider.calls.map(each => each.kind)).toEqual(["create", "status"]);
    expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
  });
  it("restores registry-only on a new host without replaying an existing account or inventing missing credentials", async () => {
    const provider = new Pretend(); store.register(request("one")); await engine(provider).runOnce(); store.stop();
    const backup = path.join(root, "backup.db"); await store.backup(backup); store.close(); vault.close();
    registry = path.join(root, "restored"); store = restoreAccountStore(registry, witness, backup, modelUid);
    fs.rmSync(vaultDir, { recursive: true }); fs.mkdirSync(vaultDir, { mode: 0o700 }); vault = new AccountVault(vaultDir, keyFile);
    store.enable(); await engine(provider).runOnce();
    expect(provider.calls.filter(each => each.kind === "create")).toHaveLength(1);
    expect(store.accounts()[0].state).toBe("created"); expect(vault.handles()).toEqual([]);
    expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
    expect(() => restoreAccountStore(path.join(root, "old"), witness, backup, modelUid)).toThrow();
  });
  it("holds a broken credential for one request without blocking a different eligible service", async () => {
    const provider = new Pretend(); store.register(request("bad")); store.classify(); const intent = store.beginCreate(1)!;
    fs.writeFileSync(path.join(vaultDir, `${intent.secretHandle}.sealed`), "broken", { mode: 0o600 });
    store.register(request("good", { service: "other", origin: "http://127.0.0.1:8" }));
    await engine(provider).runOnce();
    expect(store.accounts().map(each => each.state)).toEqual(["uncertain", "created"]);
    expect(store.accounts()[0].reason).toBe("credential-unavailable");
  });
});
