/** Status must still name the recorded account immediately before credential replay. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import type { AccountAdapter, StatusOutcome } from "../accounts/http.js";
import type { AccountRequest } from "../accounts/policy.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore, requestAccountStop } from "../accounts/store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "f".repeat(64);
let root: string, registry: string, witness: string, key: string, vaultRoot: string, store: AccountStore, vault: AccountVault;
let posts: number, statuses: number, status: "known" | "absent" | "uncertain" | "error" | "other" | "unsafe";
let mode: "token" | "lost-extra" | "outage", duringStatus: (() => void) | undefined;
let statusTokens: Buffer[], responseTokens: Buffer[], clock: number;
const need = (origin = "http://127.0.0.1:9"): AccountRequest => ({ version: 1, key: "need", service: "pretend", origin,
  purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const adapter: AccountAdapter = {
  create: async () => {
    if (++posts === 1) return { kind: "uncertain", reason: "lost-reply" };
    if (mode === "outage") return { kind: "uncertain", reason: "server-error" };
    if (mode === "lost-extra") { status = "other"; return { kind: "uncertain", reason: "lost-reply" }; }
    const token = Buffer.from("private-recovery-token"); responseTokens.push(token);
    return { kind: "created", accountRef: "known-account", token };
  },
  status: async (): Promise<StatusOutcome> => {
    statuses++; duringStatus?.();
    if (status === "error") throw new Error("untrusted private details");
    if (status === "absent") return { kind: "absent" };
    if (status === "uncertain") return { kind: "uncertain", reason: "server-error" };
    const token = Buffer.from("private-status-token"); statusTokens.push(token);
    return { kind: "created", accountRef: status === "other" ? "extra-account" : status === "unsafe" ? "../private" : "known-account", token };
  },
};
const tick = () => new AccountCoordinator(store, vault, { adapter: () => adapter }).runOnce();
const later = async (count = 6) => {
  clock = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => clock);
  for (let i = 0; i < count; i++) { clock += 60_001; await tick(); }
};
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-preflight-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); witness = path.join(root, "witness"); key = path.join(root, "key"); vaultRoot = path.join(root, "vault");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  store = new AccountStore(registry, witness, { modelUid, initialize: true }); vault = new AccountVault(vaultRoot, key, { create: true });
  store.setScope({ version: 1, maxPerDay: 5, services: [
    { service: "pretend", origin: need().origin, purposes: ["work"], terms: [terms], maxAccounts: 1 },
  ] }); store.enable(); posts = 0; statuses = 0; status = "known"; mode = "token"; duringStatus = undefined;
  statusTokens = []; responseTokens = []; store.register(need()); await tick(); await tick();
  expect(posts).toBe(1); expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "known-account" });
});
afterEach(() => { vi.restoreAllMocks(); store.close(); vault.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it.each(["absent", "uncertain", "error", "unsafe"] as const)("status %s over six later ticks sends no credential POST", async value => {
  status = value; await later();
  expect(posts).toBe(1); expect(statuses).toBe(4); // Existence reconciliation plus three bounded checks.
  expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "known-account", reason: "credential-unavailable" });
  expect(statusTokens.every(token => token.every(byte => byte === 0))).toBe(true);
});
it("status naming another account records one warning and sends no credential POST", async () => {
  status = "other"; const original = store.accounts()[0]; await later();
  expect(posts).toBe(1); expect(store.accounts()[0]).toEqual(original);
  expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toMatchObject([{ accountRef: "extra-account" }]);
  expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toHaveLength(1);
  expect(statusTokens.every(token => token.every(byte => byte === 0))).toBe(true);
});
it("a mismatching repeat whose reply is lost is caught by the next status, allowing at most one extra POST", async () => {
  mode = "lost-extra"; await later();
  expect(posts).toBe(2);
  expect(store.accounts()[0].accountRef).toBe("known-account");
  expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toMatchObject([{ accountRef: "extra-account" }]);
  expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toHaveLength(1);
});
it("an owner stop during the awaited status check prevents the POST", async () => {
  duringStatus = () => requestAccountStop(registry); await tick();
  expect(posts).toBe(1); expect(statuses).toBe(2);
  expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true });
  expect(statusTokens.every(token => token.every(byte => byte === 0))).toBe(true);
});
it("matching status still recovers and erases returned buffers without a new account or password", async () => {
  const handles = store.handles(1), original = store.accounts()[0]; await tick();
  expect(posts).toBe(2); expect(statuses).toBe(2); expect(store.handles(1)).toEqual(handles);
  const token = vault.get(handles.token!, "token"); expect(token.toString()).toBe("private-recovery-token"); token.fill(0);
  expect(statusTokens.every(value => value.every(byte => byte === 0))).toBe(true);
  expect(responseTokens.every(value => value.every(byte => byte === 0))).toBe(true);
  expect(store.accounts()[0]).toMatchObject({ state: original.state, accountRef: original.accountRef, reason: null });
});
it("ordinary POST outages still get exactly three recovery tries, never an unbounded retry", async () => {
  mode = "outage"; await later(8);
  expect(posts).toBe(4); expect(statuses).toBe(4);
  expect(store.accounts()[0]).toMatchObject({ state: "created", accountRef: "known-account", reason: "credential-unavailable" });
  expect(store.events().filter(event => event.kind === "recovery-reference-mismatch")).toEqual([]);
});
it("the real HTTP adapter permits a checked status for a created row and returns the authenticated token", async () => {
  store.close(); vault.close();
  let httpPosts = 0, httpGets = 0;
  const server = http.createServer((incoming, outgoing) => {
    incoming.resume(); incoming.on("end", () => {
      if (incoming.method === "POST" && ++httpPosts === 1) { outgoing.destroy(); return; }
      if (incoming.method === "GET") httpGets++;
      outgoing.setHeader("content-type", "application/json");
      outgoing.writeHead(incoming.method === "POST" ? 201 : 200);
      outgoing.end(JSON.stringify({ accountRef: "http-account", ...(incoming.method === "POST" ? { token: "private-http-token" } : {}) }));
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  registry = path.join(root, "http-registry"); witness = path.join(root, "http-witness"); vaultRoot = path.join(root, "http-vault");
  store = new AccountStore(registry, witness, { modelUid, initialize: true }); vault = new AccountVault(vaultRoot, key, { create: true });
  try {
    store.setScope({ version: 1, maxPerDay: 5, services: [
      { service: "pretend", origin, purposes: ["work"], terms: [terms], maxAccounts: 1 },
    ] }); store.enable(); store.register(need(origin));
    const coordinator = new AccountCoordinator(store, vault);
    await coordinator.runOnce(); await coordinator.runOnce(); await coordinator.runOnce();
    expect(httpPosts).toBe(2); expect(httpGets).toBe(2);
    const token = vault.get(store.handles(1).token!, "token"); expect(token.toString()).toBe("private-http-token"); token.fill(0);
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
}, 120_000);
