/** AC1a: the protected account registry. Disposable directories only; nothing is sent anywhere. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountError, ROLLING_DAY_MS, type AccountRequest, type AccountScope } from "../accounts/policy.js";
import { AccountStore, readAccountEvents, requestAccount, requestAccountStop, restoreAccountStore } from "../accounts/store.js";

const TERMS = "c".repeat(64);
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, accountsRoot: string, witness: string, store: AccountStore;
const request = (key: string, change: Partial<AccountRequest> = {}): AccountRequest => ({
  version: 1, key, service: "pretend-host", origin: "https://host.example", purpose: "hosting", job: "job-1",
  category: "ordinary", automation: "permitted", termsSha256: TERMS, costCents: 0, verification: [], ...change,
});
const scope = (change: Partial<AccountScope> = {}): AccountScope => ({
  version: 1, maxPerDay: 3,
  services: [{ service: "pretend-host", origin: "https://host.example", terms: [TERMS], purposes: ["hosting"], maxAccounts: 1 }], ...change,
});
const states = () => store.accounts().map(each => [each.key, each.state, each.reason]);
const kinds = () => store.events().map(each => [each.kind, each.reason]);
const open = (options: { readOnly?: boolean; repairWitness?: boolean } = {}) => new AccountStore(accountsRoot, witness, { modelUid, ...options });

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-registry-"));
  const home = path.join(root, "service-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  accountsRoot = path.join(root, "accounts"); witness = path.join(root, "independent-witness");
  store = new AccountStore(accountsRoot, witness, { modelUid, initialize: true });
});
afterEach(() => {
  try { store?.close(); } catch { /* a test may have broken it on purpose */ }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("installation and the owner's switch", () => {
  it("starts off, needs a scope before enabling, and never creates missing history on a plain open", () => {
    expect(store.policy()).toMatchObject({ enabled: false, scopeRevision: 0 });
    expect(() => store.enable()).toThrow(AccountError);
    expect(store.setScope(scope())).toBe(1);
    store.enable();
    expect(store.policy()).toMatchObject({ enabled: true, stopped: false, ownerStop: false, scopeRevision: 1 });
    store.close();
    fs.rmSync(accountsRoot, { recursive: true });
    expect(() => open()).toThrow(AccountError);
    expect(fs.existsSync(accountsRoot)).toBe(false);
  });
  it("refuses its own UID as the model's, a second writer, and a second installation", () => {
    expect(() => new AccountStore(path.join(root, "other"), path.join(root, "w2"), { modelUid: process.getuid!(), initialize: true })).toThrow(AccountError);
    expect(() => open()).toThrow(AccountError);
    expect(() => new AccountStore(accountsRoot, witness, { modelUid, initialize: true })).toThrow(AccountError);
    const reader = AccountStore.readOnly(accountsRoot, witness, modelUid);
    expect(reader.policy().enabled).toBe(false);
    expect(() => reader.setScope(scope())).toThrow(AccountError);
    reader.close();
  });
  it("keeps files private: group or other access, or a second link, withholds everything", () => {
    store.close();
    fs.chmodSync(path.join(accountsRoot, "accounts.db"), 0o640);
    expect(() => open()).toThrow(AccountError);
    fs.chmodSync(path.join(accountsRoot, "accounts.db"), 0o600);
    fs.linkSync(path.join(accountsRoot, "accounts.db"), path.join(root, "second-link"));
    expect(() => open()).toThrow(AccountError);
    fs.unlinkSync(path.join(root, "second-link"));
    store = open();
    expect(store.policy().enabled).toBe(false);
  });
});

describe("requests and classification", () => {
  beforeEach(() => { store.setScope(scope()); store.enable(); });
  it("registers one request per key: the same facts again are the same request, other facts are refused", () => {
    const id = store.register(request("a"));
    expect(store.register(request("a"))).toBe(id);
    expect(() => store.register(request("a", { purpose: "other" }))).toThrow(AccountError);
    expect(() => store.register({ ...request("b"), note: "ignore the scope" } as AccountRequest)).toThrow(AccountError);
    expect(store.accounts()).toHaveLength(1);
  });
  it("classifies eligible, human-required and held requests, with one event each, however often it looks", () => {
    store.register(request("ok"));
    store.register(request("kyc", { verification: ["kyc"] }));
    store.register(request("bank", { category: "bank" }));
    store.register(request("unknown-terms", { termsSha256: null }));
    expect(store.classify()).toEqual([1]);
    store.classify(); store.classify();
    expect(states()).toEqual([["ok", "eligible", null], ["kyc", "needs-human", "kyc"], ["bank", "needs-human", "bank"], ["unknown-terms", "held", "terms-unknown"]]);
    expect(kinds()).toEqual([["needs-human", "kyc"], ["needs-human", "bank"], ["held", "terms-unknown"]]);
    expect(store.accounts().map(each => each.waitsForOwner)).toEqual([false, true, true, true]);
  });
  it("lets the owner's new scope revision lift an out-of-scope hold by itself, and a narrower one hold an eligible request again", () => {
    const id = store.register(request("mail", { service: "pretend-mail", origin: "https://mail.example", purpose: "mail" }));
    expect(store.classify()).toEqual([]);
    expect(states()).toEqual([["mail", "held", "out-of-scope"]]);
    store.close(); store = open();
    store.setScope(scope({ services: [...scope().services, { service: "pretend-mail", origin: "https://mail.example", terms: [TERMS], purposes: ["mail"], maxAccounts: 1 }] }));
    expect(store.classify()).toEqual([id]);
    expect(store.accounts()[0]).toMatchObject({ state: "eligible", scopeRevision: 2 });
    store.setScope(scope());
    expect(store.classify()).toEqual([]);
    expect(store.beginCreate(id)).toBeNull();
    expect(kinds()).toEqual([["held", "out-of-scope"]]);
  });
  it("commits the intent before sending and keeps one idempotency key and secret handle for every attempt", () => {
    const id = store.register(request("a"));
    store.classify();
    const first = store.beginCreate(id)!;
    expect(first).toMatchObject({ id, request: request("a") });
    expect(store.beginCreate(id)).toBeNull();
    expect(store.inDoubt().map(each => each.idempotencyKey)).toEqual([first.idempotencyKey]);
    store.retryLater(id, Date.now() + 1_000);
    expect(store.classify()).toEqual([]);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 2_000);
    expect(store.classify()).toEqual([id]);
    const second = store.beginCreate(id)!;
    expect([second.idempotencyKey, second.secretHandle]).toEqual([first.idempotencyKey, first.secretHandle]);
  });
  it("never opens a second account at the same origin: the later request resolves to the first", () => {
    const a = store.register(request("a")), b = store.register(request("b"));
    expect(store.classify()).toEqual([a, b]);
    store.beginCreate(a);
    expect(store.beginCreate(b)).toBeNull();
    expect(store.accounts()[1]).toMatchObject({ state: "duplicate", duplicateOf: a });
    store.created(a, "acct-1", null);
    expect(store.reference("b")).toEqual({ key: "b", service: "pretend-host", state: "created", reason: null, account: "acct-1" });
    expect(kinds()).toEqual([["duplicate", String(a)], ["created", null]]);
  });
  it("holds at the owner's daily limit and goes ahead by itself a rolling day later", () => {
    store.close(); store = open(); store.setScope(scope({ maxPerDay: 1, services: [{ ...scope().services[0], maxAccounts: 3 }] }));
    const a = store.register(request("a")), b = store.register(request("b"));
    store.classify(); store.beginCreate(a); store.created(a, "acct-a", null);
    expect(store.classify()).toEqual([]);
    expect(states()[1]).toEqual(["b", "held", "daily-limit"]);
    expect(store.accounts()[1].waitsForOwner).toBe(false);
    const later = Date.now() + ROLLING_DAY_MS + 1;
    vi.spyOn(Date, "now").mockReturnValue(later);
    expect(store.classify()).toEqual([b]);
    expect(kinds()).toEqual([["created", null]]);
  });
  it("writes exactly one created event, in the same step as the state, and refuses a second confirmation", () => {
    const id = store.register(request("a"));
    store.classify(); store.beginCreate(id);
    store.uncertain(id, "lost-reply"); store.uncertain(id, "lost-reply");
    store.created(id, "acct-1", "0f0f0f0f-0000-4000-8000-000000000000");
    expect(() => store.created(id, "acct-1", null)).toThrow(AccountError);
    expect(kinds()).toEqual([["uncertain", "lost-reply"], ["created", null]]);
    expect(store.events()[1]).toMatchObject({ service: "pretend-host", origin: "https://host.example", purpose: "hosting", job: "job-1", accountRef: "acct-1", scopeRevision: 1 });
    const text = JSON.stringify(store.events());
    for (const handle of [store.handles(id).secret!, store.handles(id).token!, store.inDoubt()[0]?.idempotencyKey ?? "none-left"]) expect(text).not.toContain(handle);
  });
  it("records a definite refusal, and lets the owner cancel waiting requests and revoke accounts without claiming deletion", () => {
    const a = store.register(request("a")), b = store.register(request("b", { origin: "http://127.0.0.1:9", service: "loop" })),
      c = store.register(request("c", { verification: ["captcha"] }));
    store.classify(); store.beginCreate(a); store.refused(a, "provider-refused");
    store.cancel(b); store.cancel(c);
    expect(() => store.cancel(a)).toThrow(AccountError);
    const d = store.register(request("d"));
    store.classify(); store.beginCreate(d); store.created(d, "acct-d", null);
    expect(store.revoke(d)).toEqual([store.handles(d).secret]);
    expect(() => store.revoke(c)).toThrow(AccountError);
    expect(states()).toEqual([["a", "refused", "provider-refused"], ["b", "cancelled", "out-of-scope"], ["c", "cancelled", "captcha"], ["d", "revoked", null]]);
    expect(store.events().at(-1)).toMatchObject({ kind: "revoked", reason: "still-exists-at-provider", accountRef: "acct-d" });
    expect(store.liveHandles()).not.toContain(store.handles(d).secret);
  });
});

describe("stop, pauses and the clock", () => {
  beforeEach(() => { store.setScope(scope()); store.enable(); });
  it("honours the owner's stop request made while the service holds the lock, and enable clears only what it saw", () => {
    const id = store.register(request("a"));
    store.classify();
    requestAccountStop(accountsRoot);
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true });
    expect(store.beginCreate(id)).toBeNull();
    store.enable();
    requestAccountStop(accountsRoot);
    expect(store.policy().ownerStop).toBe(true);
    store.enable();
    expect(store.beginCreate(id)).not.toBeNull();
  });
  it("pauses on a clock going backwards, never shows that as the owner's stop, and waits for her enable", () => {
    const id = store.register(request("a"));
    store.classify();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() - 60_000);
    expect(store.classify()).toEqual([]);
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: false, pauses: ["clock-backward"] });
    expect(store.beginCreate(id)).toBeNull();
    vi.restoreAllMocks();
    expect(store.classify()).toEqual([id]);
    expect(store.beginCreate(id)).toBeNull();
    store.enable();
    expect(store.beginCreate(id)).not.toBeNull();
  });
});

describe("rollback, repair and recovery", () => {
  it("withholds on a rolled-back witness; repairs exactly one step behind only at service start", () => {
    store.setScope(scope());
    const old = fs.readFileSync(witness, "utf8");
    store.enable();
    store.close();
    fs.writeFileSync(witness, old);
    expect(() => open()).toThrow(AccountError);
    const reader = AccountStore.readOnly(accountsRoot, witness, modelUid);
    expect(reader.policy().enabled).toBe(true);
    reader.close();
    store = open({ repairWitness: true });
    expect(store.policy().enabled).toBe(true);
    const older = fs.readFileSync(witness, "utf8");
    store.stop(); store.enable(); store.close();
    fs.writeFileSync(witness, older);
    expect(() => open({ repairWitness: true })).toThrow(AccountError);
    expect(() => AccountStore.readOnly(accountsRoot, witness, modelUid)).toThrow(AccountError);
  });
  it("queues requests from trusted components while the service runs and sets malformed ones aside with an event", () => {
    store.setScope(scope()); store.enable();
    requestAccount(accountsRoot, request("queued"));
    expect(() => requestAccount(accountsRoot, { ...request("x"), costCents: -5 })).toThrow(AccountError);
    const inbox = path.join(accountsRoot, "inbox");
    fs.writeFileSync(path.join(inbox, `${"0".repeat(15)}-00000000-0000-4000-8000-000000000000.json`), "{\"version\":1}", { mode: 0o600 });
    expect(store.ingest()).toEqual([1]);
    expect(fs.readdirSync(inbox)).toEqual([]);
    expect(fs.readdirSync(path.join(accountsRoot, "refused"))).toHaveLength(1);
    expect(kinds()).toEqual([["intake-refused", null]]);
    expect(store.ingest()).toEqual([]);
    expect(readAccountEvents(accountsRoot, witness, modelUid).map(each => each.kind)).toEqual(["intake-refused"]);
  });
  it("backs up only when off, restores into a new directory stopped, and refuses a backup older than the witness", async () => {
    store.setScope(scope()); store.enable();
    const id = store.register(request("a")); store.classify(); store.beginCreate(id); store.created(id, "acct-1", null);
    const backup = path.join(root, "backup.db");
    await expect(store.backup(backup)).rejects.toThrow(AccountError);
    store.stop();
    fs.rmSync(backup, { force: true });
    await store.backup(backup);
    store.close();
    const restored = restoreAccountStore(path.join(root, "restored"), witness, backup, modelUid);
    expect(restored.policy()).toMatchObject({ enabled: false, ownerStop: true });
    expect(restored.accounts()[0]).toMatchObject({ state: "created", accountRef: "acct-1" });
    expect(restored.events().map(each => each.kind)).toEqual(["created"]);
    restored.enable(); restored.close();
    expect(() => restoreAccountStore(path.join(root, "again"), witness, backup, modelUid)).toThrow(AccountError);
    store = new AccountStore(path.join(root, "restored"), witness, { modelUid });
  });
});
