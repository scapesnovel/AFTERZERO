/** Review round 2: the unfinished-install marker (e3468ee) against a kill inside privateWrite. Loopback pretend service only. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseAccountCommand, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
import { AccountStore } from "../accounts/store.js";
import { randomUUID } from "node:crypto";

const terms = "a".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, configFile: string, config: AccountOwnerConfig, origin: string, server: http.Server, posts: number, delayMs: number;
let onPost: (() => void) | undefined;
const privateFile = (name: string, value: unknown) => {
  const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file;
};
const run = (kind: string, ...args: string[]) => runAccountCommand(parseAccountCommand([kind, configFile, ...args]));
const request = (key: string): AccountRequest => ({ version: 1, key, service: "pretend", origin, purpose: "work", job: "job",
  category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope = (): AccountScope => ({ version: 1, maxPerDay: 5,
  services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts: 5 }] });
const states = () => { const r = AccountStore.readOnly(config.accountsRoot, config.witness, modelUid); try { return r.accounts().map(a => a.state); } finally { r.close(); } };
const policy = () => { const r = AccountStore.readOnly(config.accountsRoot, config.witness, modelUid); try { return r.policy(); } finally { r.close(); } };
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-review-marker-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  config = { version: 1, modelUid, accountsRoot: path.join(root, "registry"), witness: path.join(root, "witness"),
    vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); configFile = privateFile("config.json", config);
  posts = 0; delayMs = 0; onPost = undefined;
  const remote = new Map<string, string>();
  server = http.createServer((incoming, outgoing) => {
    outgoing.setHeader("content-type", "application/json");
    if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
      incoming.resume(); incoming.on("end", async () => {
        posts++; onPost?.(); await new Promise(done => setTimeout(done, delayMs));
        const key = String(incoming.headers["idempotency-key"]);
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


/** A kill between privateWrite's temporary file and its rename: the rename never happens, the temporary stays. */
function killDuringPublish(target: string) {
  const rename = fs.renameSync.bind(fs), rm = fs.rmSync.bind(fs);
  let killed = false;
  vi.spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
    if (!killed && String(to) === target) { killed = true; throw new Error("killed"); }
    return rename(from, to);
  }) as typeof fs.renameSync);
  vi.spyOn(fs, "rmSync").mockImplementation(((file: fs.PathLike, options?: fs.RmOptions) => {
    if (killed && path.basename(String(file)).startsWith(".replace-")) return; // a killed process cleans up nothing
    return rm(file, options);
  }) as typeof fs.rmSync);
  return () => killed;
}
it("init can be retried after a kill while it published the registry's writer.lock note", async () => {
  const killed = killDuringPublish(path.join(config.accountsRoot, "writer.lock"));
  await expect(run("init")).rejects.toThrow();
  expect(killed()).toBe(true);
  vi.restoreAllMocks();
  expect(fs.readdirSync(config.accountsRoot).some(name => name.startsWith(".replace-"))).toBe(true);
  await expect(run("init")).resolves.toMatchObject({ action: "init" });
  await run("scope", privateFile("scope.json", scope())); await run("enable");
  await run("add", privateFile("one.json", request("one"))); await run("once");
  expect(states()).toEqual(["created"]);
});
it("init can be retried after a kill while it published the witness", async () => {
  const killed = killDuringPublish(config.witness);
  await expect(run("init")).rejects.toThrow();
  expect(killed()).toBe(true);
  vi.restoreAllMocks();
  await expect(run("init")).resolves.toMatchObject({ action: "init" });
});
it("while the marker is there, no other command writes and status refuses", async () => {
  const killed = killDuringPublish(config.witness);
  await expect(run("init")).rejects.toThrow(); expect(killed()).toBe(true); vi.restoreAllMocks();
  for (const args of [["status"], ["enable"], ["once"], ["stop"], ["add", privateFile("r.json", request("r"))], ["scope", privateFile("s.json", scope())]]) {
    await expect(run(args[0], ...args.slice(1))).rejects.toThrow();
  }
  expect(fs.existsSync(path.join(config.accountsRoot, "inbox"))).toBe(false);
});
it("init refuses a vault that already holds a sealed handle", async () => {
  fs.mkdirSync(config.vault, { mode: 0o700 });
  fs.writeFileSync(path.join(config.vault, `${randomUUID()}.sealed`), randomBytes(48), { mode: 0o600 });
  await expect(run("init")).rejects.toThrow();
  expect(fs.existsSync(config.accountsRoot)).toBe(false);
});
