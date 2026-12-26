/** AC1c regressions: revocation is not provider deletion or permission for quota rotation. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountStore } from "../accounts/store.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";

const terms = "a".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, store: AccountStore;
const request = (key: string): AccountRequest => ({ version: 1, key, service: "pretend", origin: "http://127.0.0.1:9",
  purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope = (maxAccounts = 1): AccountScope => ({ version: 1, maxPerDay: 4,
  services: [{ service: "pretend", origin: "http://127.0.0.1:9", purposes: ["work"], terms: [terms], maxAccounts }] });
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-revoked-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  store = new AccountStore(path.join(root, "registry"), path.join(root, "witness"), { modelUid, initialize: true });
  store.setScope(scope()); store.enable();
});
afterEach(() => { store.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it("continues to count a revoked external account and never creates another by changing the request key", () => {
  const first = store.register(request("first")); store.classify(); store.beginCreate(first); store.created(first, "account-1", null);
  store.revoke(first);
  const next = store.register(request("different-key"));
  expect(store.classify()).toEqual([]);
  expect(store.beginCreate(next)).toBeNull();
  expect(store.accounts()[1]).toMatchObject({ state: "duplicate", duplicateOf: first });
  expect(store.reference("different-key")).toMatchObject({ state: "revoked", account: "account-1" });
});
it("allows a further account only after the owner explicitly raises maxAccounts", () => {
  const first = store.register(request("first")); store.classify(); store.beginCreate(first); store.created(first, "account-1", null);
  store.revoke(first); store.setScope(scope(2));
  const next = store.register(request("next")); expect(store.classify()).toEqual([next]); expect(store.beginCreate(next)).not.toBeNull();
});
