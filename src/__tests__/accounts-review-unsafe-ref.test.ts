/** Review round 3 (see also mismatch-replay): once an authenticated replay names a DIFFERENT account, the provider has shown
 * that it does not honour the repeat key. Every further replay is a POST that can open yet another
 * account with the owner's password. After the first mismatch, no further create call may be sent. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import type { AccountAdapter } from "../accounts/http.js";
import type { AccountRequest } from "../accounts/policy.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore } from "../accounts/store.js";

it("a replay reply without a safe reference does not abort the tick for every other request", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "review-unsafe-ref-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const registry = path.join(root, "registry"), witness = path.join(root, "witness"), key = path.join(root, "key");
  const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "c".repeat(64);
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  const store = new AccountStore(registry, witness, { modelUid, initialize: true });
  const vault = new AccountVault(path.join(root, "vault"), key, { create: true });
  let posts = 0;
  const adapter: AccountAdapter = {
    create: async () => (++posts === 1 ? { kind: "uncertain", reason: "lost-reply" }
      : { kind: "created", accountRef: posts === 2 ? undefined as unknown as string : `pretend-account-${posts}`, token: null }),
    status: async () => ({ kind: "created", accountRef: "pretend-account-1", token: null }),
  };
  const tick = () => new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
  try {
    store.setScope({ version: 1, maxPerDay: 5, services: [
      { service: "pretend", origin: "http://127.0.0.1:9", purposes: ["work"], terms: [terms], maxAccounts: 1 },
      { service: "other", origin: "http://127.0.0.1:10", purposes: ["work"], terms: [terms], maxAccounts: 1 },
    ] }); store.enable();
    const need = (service: string, origin: string, k: string): AccountRequest => ({ version: 1, key: k, service, origin,
      purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
    store.register(need("pretend", "http://127.0.0.1:9", "first")); await tick(); await tick();
    expect(store.accounts()[0].state).toBe("created");
    store.register(need("other", "http://127.0.0.1:10", "second"));
    await expect(tick()).resolves.toBeUndefined();
    expect(store.accounts()[1].state).not.toBe("requested");
  } finally { store.close(); vault.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); }
});
