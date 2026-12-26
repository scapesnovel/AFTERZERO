/** Review round 2 (AC1c owner controls): each test fails at 3714e07. Loopback pretend service only; no real account. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccountCommand, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
import { AccountStore } from "../accounts/store.js";
import { AccountError } from "../accounts/policy.js";

const terms = "e".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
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
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-review-owner-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  config = { version: 1, modelUid, accountsRoot: path.join(root, "registry"), witness: path.join(root, "witness"),
    vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); configFile = privateFile("config.json", config);
  posts = 0;
  const remote = new Map<string, string>();
  server = http.createServer((incoming, outgoing) => {
    outgoing.setHeader("content-type", "application/json");
    if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
      incoming.resume(); incoming.on("end", () => {
        posts++; const key = String(incoming.headers["idempotency-key"]);
        if (!remote.has(key)) remote.set(key, `pretend-account-${remote.size + 1}`);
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

describe("an interrupted init must not lock the owner out for good", () => {
  it("init can be run again after it failed between creating the registry and writing the witness", async () => {
    // The witness write fails once (a full disk, or the process killed at that point).
    const open = fs.openSync.bind(fs);
    let failed = false;
    vi.spyOn(fs, "openSync").mockImplementation(((name: fs.PathLike, flags: string | number, mode?: fs.Mode) => {
      if (!failed && String(name) === config.witness) { failed = true; throw Object.assign(new Error("no space"), { code: "ENOSPC" }); }
      return open(name, flags, mode);
    }) as typeof fs.openSync);
    await expect(run("init")).rejects.toThrow();
    expect(failed).toBe(true);
    vi.restoreAllMocks();
    // Nothing was ever requested or sent. The owner retries the documented first step and continues.
    await expect(run("init")).resolves.toMatchObject({ action: "init" });
    await run("scope", privateFile("scope.json", scope())); await run("enable");
    await run("add", privateFile("request.json", request("after-retried-init"))); await run("once");
    expect(posts).toBe(1);
  });
  it("init can be run again after a stale lock beside the witness made the first attempt fail", async () => {
    // A leftover lock file with a loose mode (another umask) makes the first init refuse after it made the registry directory.
    fs.writeFileSync(`${config.witness}.writer-lock`, "{}", { mode: 0o644 });
    fs.chmodSync(`${config.witness}.writer-lock`, 0o644);
    await expect(run("init")).rejects.toThrow();
    fs.rmSync(`${config.witness}.writer-lock`);
    await expect(run("init")).resolves.toMatchObject({ action: "init" });
  });
});

describe("revoke shreds every handle it can, as the guide says", () => {
  async function createdAccount(): Promise<{ secret: string; token: string }> {
    await run("init"); await run("scope", privateFile("scope.json", scope())); await run("enable");
    await run("add", privateFile("request.json", request("to-revoke"))); await run("once");
    await run("stop");
    const reader = AccountStore.readOnly(config.accountsRoot, config.witness, modelUid);
    try {
      const { secret, token } = reader.handles(1);
      expect(reader.accounts()[0]).toMatchObject({ state: "created" });
      return { secret: secret!, token: token! };
    } finally { reader.close(); }
  }
  it("a password file that cannot be shredded does not keep the token", async () => {
    const { secret, token } = await createdAccount();
    expect(fs.existsSync(sealed(secret)) && fs.existsSync(sealed(token))).toBe(true);
    fs.chmodSync(sealed(secret), 0o640); // e.g. copied back from a backup under another umask
    await run("revoke", "1");
    expect(fs.existsSync(sealed(token))).toBe(false);
    // Revoking again (the documented retry) must not be needed to remove a handle that could be removed.
  });
  it("one unshreddable revoked handle does not stop every later tick", async () => {
    const { secret } = await createdAccount();
    fs.chmodSync(sealed(secret), 0o640);
    await run("revoke", "1");
    await run("enable");
    await run("add", privateFile("request-2.json", request("other-work")));
    await expect(run("once")).resolves.toBeDefined();
    expect(posts).toBe(2);
  });
});

describe("protected-files promises a fixed refusal, never a system error with a private path", () => {
  it("a store whose witness disappears after opening refuses with the fixed account error", async () => {
    await run("init");
    const reader = AccountStore.readOnly(config.accountsRoot, config.witness, modelUid);
    try {
      fs.rmSync(config.witness);
      let thrown: unknown;
      try { reader.events(); } catch (error) { thrown = error; }
      expect(thrown).toBeInstanceOf(AccountError);
      expect(String((thrown as Error).message)).not.toContain(root);
    } finally { try { reader.close(); } catch { /* closing is not what this test checks */ } }
  });
});
