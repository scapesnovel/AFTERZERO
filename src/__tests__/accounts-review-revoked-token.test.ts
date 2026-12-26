/** Review round 2 at 18ac8f7: a revoked in-doubt account confirmed by status keeps its token handle for cleanup. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import type { AccountAdapter, CreateOutcome, StatusOutcome } from "../accounts/http.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore } from "../accounts/store.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";

const terms = "e".repeat(64), uid = process.getuid?.() === 65534 ? 65533 : 65534, origin = "http://127.0.0.1:9";
let root: string, store: AccountStore, vault: AccountVault, vaultDir: string;
const request: AccountRequest = { version: 1, key: "revoked-in-doubt", service: "pretend", origin, purpose: "work", job: "job",
  category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] };
const scope: AccountScope = { version: 1, maxPerDay: 5, services: [{ service: "pretend", origin, purposes: ["work"], terms: [terms], maxAccounts: 3 }] };
class StatusOnly implements AccountAdapter {
  async create(): Promise<CreateOutcome> { throw new Error("no POST expected for a revoked account"); }
  async status(): Promise<StatusOutcome> { return { kind: "created", accountRef: "known-account", token: null }; }
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-review-revoked-token-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const key = path.join(root, "key"); fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  vaultDir = path.join(root, "vault");
  store = new AccountStore(path.join(root, "registry"), path.join(root, "witness"), { modelUid: uid, initialize: true });
  vault = new AccountVault(vaultDir, key, { create: true }); store.setScope(scope); store.enable();
});
afterEach(() => { vault.close(); store.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it("status confirming a revoked account does not drop the token handle whose sealed file is still there", async () => {
  const id = store.register(request); store.classify();
  const intent = store.beginCreate(id)!;
  // The token arrived and was sealed; the process died before created(). Then the owner revoked.
  const token = store.reserveToken(id); vault.put(token, "token", Buffer.from("pretend-session-token"));
  store.revoke(id);
  // Shredding that file keeps failing (e.g. it came back from a copy with a looser mode).
  fs.chmodSync(path.join(vaultDir, `${token}.sealed`), 0o640);
  await new AccountCoordinator(store, vault, { adapter: () => new StatusOnly() }).runOnce();
  expect(store.accounts()[0]).toMatchObject({ state: "revoked", accountRef: "known-account" });
  expect(intent.id).toBe(id);
  // The sealed token still exists, so the registry must still point at it for cleanup and an honest status.
  expect(fs.existsSync(path.join(vaultDir, `${token}.sealed`))).toBe(true);
  expect(store.handles(id).token).toBe(token);
  expect(store.revokedHandles()).toContain(token);
});
