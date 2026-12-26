/** AC1d: authenticated replay disagreement is owner-visible, never a replacement account. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import type { AccountAdapter } from "../accounts/http.js";
import type { AccountRequest } from "../accounts/policy.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore, readAccountEvents, restoreAccountStore } from "../accounts/store.js";

it("retains original state/reason/reference and persists each different safe replay reference once through restart/restore", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ac1d-mismatch-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const registry = path.join(root, "registry"), witness = path.join(root, "witness"), key = path.join(root, "key");
  const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "a".repeat(64);
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  let store = new AccountStore(registry, witness, { modelUid, initialize: true });
  const vault = new AccountVault(path.join(root, "vault"), key, { create: true });
  let reply = "other-account", posts = 0, now = Date.now();
  const tokens: Buffer[] = [];
  const adapter: AccountAdapter = {
    create: async () => {
      if (++posts === 1) return { kind: "uncertain", reason: "lost-reply" };
      const token = Buffer.from("private-replay-token"); tokens.push(token);
      return { kind: "created", accountRef: reply, token };
    },
    status: async () => ({ kind: "created", accountRef: "original-account", token: null }),
  };
  const tick = () => new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
  try {
    store.setScope({ version: 1, maxPerDay: 5, services: [
      { service: "pretend", origin: "http://127.0.0.1:9", purposes: ["work"], terms: [terms], maxAccounts: 1 },
    ] }); store.enable();
    const need: AccountRequest = { version: 1, key: "need", service: "pretend", origin: "http://127.0.0.1:9",
      purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] };
    store.register(need); await tick(); await tick();
    const original = store.accounts()[0], handles = store.handles(1);
    now = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => now);
    await tick(); now += 60_001; await tick(); reply = "third-account"; now += 60_001; await tick();
    expect(store.accounts()[0]).toEqual(original);
    expect(store.handles(1)).toEqual(handles); expect(vault.has(handles.token!)).toBe(false);
    expect(tokens.every(token => token.every(byte => byte === 0))).toBe(true);
    const events = store.events().filter(event => event.kind === "recovery-reference-mismatch");
    expect(events.map(event => event.accountRef)).toEqual(["other-account"]);
    expect(events.every(event => event.service === "pretend" && event.purpose === "work" && event.atMs > 0)).toBe(true);
    expect(store.events().filter(event => event.kind === "created")).toHaveLength(1);
    store.close(); store = new AccountStore(registry, witness, { modelUid, repairWitness: true });
    expect(readAccountEvents(registry, witness, modelUid).filter(event => event.kind === "recovery-reference-mismatch")).toEqual(events);
    store.stop(); const backup = path.join(root, "backup.db"); await store.backup(backup); store.close();
    store = restoreAccountStore(path.join(root, "restored"), witness, backup, modelUid);
    expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toEqual(events);
    expect(JSON.stringify(store.events())).not.toContain("private-replay-token");
    expect(JSON.stringify(store.events())).not.toContain(handles.secret);
    expect(JSON.stringify(store.events())).not.toContain(handles.token);
    expect(posts).toBe(2);
  } finally { vi.restoreAllMocks(); store.close(); vault.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); }
});
