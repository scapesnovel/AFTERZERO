/** Round-one integration B/C/D and legacy migration: no existing test is edited. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACCOUNT_BASE_SCHEMA, ACCOUNT_SCHEMA_VERSION, AccountStore } from "../accounts/store.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "a".repeat(64);
let root: string, registry: string, witness: string, store: AccountStore;
const request = (key: string): AccountRequest => ({ version: 1, key, service: "pretend", origin: "http://127.0.0.1:9",
  purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope: AccountScope = { version: 1, maxPerDay: 5,
  services: [{ service: "pretend", origin: "http://127.0.0.1:9", terms: [terms], purposes: ["work"], maxAccounts: 2 }] };
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-round1-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); witness = path.join(root, "witness");
  store = new AccountStore(registry, witness, { modelUid, initialize: true }); store.setScope(scope); store.enable();
});
afterEach(() => { try { store.close(); } finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); } });
it("B: never reclassifies a provider-final duplicate or allocates a fresh intent after its credentials were retired", () => {
  const first = store.register(request("first")); store.classify(); store.beginCreate(first); store.created(first, "same-account", null);
  const second = store.register(request("second")); store.classify(); store.beginCreate(second); store.created(second, "same-account", null);
  for (let tick = 0; tick < 4; tick++) {
    expect(store.classify()).toEqual([]); expect(store.beginCreate(second)).toBeNull();
  }
  expect(store.accounts()[1]).toMatchObject({ state: "duplicate", duplicateOf: first });
  expect(store.events().filter(each => each.kind === "created")).toHaveLength(1);
});
it("C: NULL reasons remain unique after the reason-history migration", () => {
  const id = store.register(request("one")); store.classify(); store.beginCreate(id); store.created(id, "one-account", null);
  const raw = new Database(path.join(registry, "accounts.db"));
  try {
    expect(() => raw.prepare(`INSERT INTO events(requestId,kind,reason,scopeRevision,atMs)
      VALUES (?,'created',NULL,1,1)`).run(id)).toThrow(/UNIQUE/);
    expect(raw.pragma("user_version", { simple: true })).toBe(ACCOUNT_SCHEMA_VERSION);
  } finally { raw.close(); }
});
it("D: repeated local revoke/shred retries never add a contradictory provider-existence event", () => {
  const id = store.register(request("one")); store.classify(); store.beginCreate(id); store.created(id, "one-account", null);
  const handles = store.revoke(id); expect(store.revoke(id)).toEqual(handles);
  expect(store.events().filter(each => each.kind === "revoked").map(each => each.reason)).toEqual(["still-exists-at-provider"]);
});
it("never reports another request's definite refusal as the pending duplicate's own outcome", () => {
  store.setScope({ ...scope, services: [{ ...scope.services[0], maxAccounts: 1 }] });
  const first = store.register(request("first")), second = store.register(request("second"));
  store.classify(); store.beginCreate(first); store.beginCreate(second); store.refused(first, "name-taken");
  expect(store.reference("second")).toMatchObject({ state: "duplicate", reason: null });
  expect(store.classify()).toEqual([second]); expect(store.reference("second")?.state).toBe("eligible");
});
it("upgrades v0 history without rewriting the base schema or rejecting legacy field order", () => {
  store.close(); fs.rmSync(registry, { recursive: true }); fs.unlinkSync(witness); fs.mkdirSync(registry, { mode: 0o700 });
  const raw = new Database(path.join(registry, "accounts.db")), ref = randomUUID();
  raw.exec(ACCOUNT_BASE_SCHEMA);
  raw.prepare("INSERT INTO meta VALUES(1,?,?,1,0,1,?,0)").run(ref, modelUid, Date.now());
  raw.prepare("INSERT INTO requests(key,facts,origin,state,scopeRevision,receivedMs,updatedMs) VALUES (?,?,?,'requested',0,1,1)")
    .run("legacy", JSON.stringify(request("legacy")), request("legacy").origin);
  raw.close(); fs.chmodSync(path.join(registry, "accounts.db"), 0o600);
  fs.writeFileSync(witness, JSON.stringify({ store: ref, generation: 1 }), { mode: 0o600 });
  store = new AccountStore(registry, witness, { modelUid });
  expect(store.register(Object.fromEntries(Object.entries(request("legacy")).reverse()) as unknown as AccountRequest)).toBe(1);
  expect(store.accounts()).toHaveLength(1); expect(store.binding().generation).toBeGreaterThan(1);
});
it("records every distinct owner-hold reason while keeping repeated scans idempotent", () => {
  store.register({ ...request("one"), termsSha256: "b".repeat(64), costCents: 10 });
  store.classify();
  store.setScope({ ...scope, services: [{ ...scope.services[0], terms: [terms, "b".repeat(64)] }] });
  store.classify(); store.classify();
  expect(store.events().filter(each => each.kind === "held").map(each => each.reason)).toEqual(["terms-unreviewed", "paid-plan"]);
});
it("lets explicit enable accept the returned clock after a forward jump, without an endless pause", () => {
  store.register(request("one")); const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 31_536_000_000); store.clockCheck(); vi.restoreAllMocks();
  expect(store.classify()).toEqual([]); expect(store.policy().pauses).toEqual(["clock-backward"]);
  store.enable(); expect(store.classify()).toEqual([1]); expect(store.policy().enabled).toBe(true);
});
