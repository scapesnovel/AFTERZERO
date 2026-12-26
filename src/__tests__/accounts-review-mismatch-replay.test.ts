/** Review round 3: once an authenticated replay names a DIFFERENT account, the provider has shown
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

it("stops replaying after the first reference mismatch, so a forgetful provider opens at most one extra account", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "review-mismatch-replay-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const registry = path.join(root, "registry"), witness = path.join(root, "witness"), key = path.join(root, "key");
  const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "b".repeat(64);
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  const store = new AccountStore(registry, witness, { modelUid, initialize: true });
  const vault = new AccountVault(path.join(root, "vault"), key, { create: true });
  // A pretend provider that forgets every repeat key: each create after the lost first reply
  // opens a brand-new account and says so.
  const opened: string[] = [];
  let posts = 0, now = Date.now();
  const adapter: AccountAdapter = {
    create: async () => {
      if (++posts === 1) return { kind: "uncertain", reason: "lost-reply" };
      const ref = `pretend-account-${posts}`; opened.push(ref);
      return { kind: "created", accountRef: ref, token: Buffer.from("pretend-token") };
    },
    status: async () => ({ kind: "created", accountRef: "pretend-account-1", token: null }),
  };
  const tick = () => new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
  try {
    store.setScope({ version: 1, maxPerDay: 5, services: [
      { service: "pretend", origin: "http://127.0.0.1:9", purposes: ["work"], terms: [terms], maxAccounts: 1 },
    ] }); store.enable();
    const need: AccountRequest = { version: 1, key: "need", service: "pretend", origin: "http://127.0.0.1:9",
      purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] };
    store.register(need); await tick(); await tick();
    expect(store.accounts()[0].state).toBe("created");
    now = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => now);
    for (let i = 0; i < 6; i++) { await tick(); now += 60_001; }
    const mismatches = store.events().filter(event => event.kind === "recovery-reference-mismatch");
    expect(mismatches.length).toBeGreaterThan(0);
    // Fault at 0373bd9: three replays, three extra accounts (pretend-account-2, -3, -4).
    expect(opened).toEqual(["pretend-account-2"]);
    expect(posts).toBe(2);
  } finally { vi.restoreAllMocks(); store.close(); vault.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); }
});
