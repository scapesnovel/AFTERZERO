/** Actual service signals and durable restart, using private disposable state and loopback only. */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountCoordinator } from "../accounts/create.js";
import { parseAccountCommand, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import type { AccountRequest, AccountScope } from "../accounts/policy.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore } from "../accounts/store.js";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const terms = "d".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, home: string, configFile: string, config: AccountOwnerConfig, server: http.Server, origin: string;
let posts: number, gets: number, remote: Map<string, string>, holdReply: boolean;
let accepted: Promise<void>, accept: () => void, release: (() => void) | undefined;
const children = new Set<ChildProcess>();
const privateFile = (name: string, value: unknown) => {
  const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file;
};
const run = (kind: string, ...args: string[]) => runAccountCommand(parseAccountCommand([kind, configFile, ...args]));
const request = (key: string): AccountRequest => ({ version: 1, key, service: "pretend", origin, purpose: "work", job: "job",
  category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
function start(kind = "run") {
  // Observe completed ticks and delivered signals without replacing coordinator/owner behavior.
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
    import { AccountCoordinator } from "./src/accounts/create.ts";
    import { parseAccountCommand, runAccountCommand } from "./src/accounts/owner.ts";
    for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.send({ signal }));
    const original = AccountCoordinator.prototype.runOnce;
    AccountCoordinator.prototype.runOnce = async function (...args) {
      await original.apply(this, args); process.send({ tick: true });
    };
    try {
      const result = await runAccountCommand(parseAccountCommand(${JSON.stringify([kind, configFile])}));
      process.send({ result }, () => process.disconnect());
    } catch { process.exitCode = 1; process.disconnect(); }
  `], { cwd: repo, env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  children.add(child);
  let output = "";
  child.stdout!.on("data", value => { output += String(value); });
  child.stderr!.on("data", value => { output += String(value); });
  const messages: Record<string, unknown>[] = [];
  child.on("message", value => { messages.push(value as Record<string, unknown>); });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const wait = async (key: string) => {
    await vi.waitFor(() => {
      expect(child.exitCode, output).not.toBe(1);
      expect(messages.some(message => key in message), output).toBe(true);
    }, { timeout: 5_000, interval: 10 });
    return messages.find(message => key in message)![key];
  };
  return { child, done, wait, messages };
}
async function cleanExit(service: ReturnType<typeof start>) {
  await vi.waitFor(() => expect(service.child.exitCode).not.toBeNull(), { timeout: 5_000, interval: 10 });
  expect(await service.done).toEqual({ code: 0, signal: null });
  return await service.wait("result") as { policy: { enabled: boolean; ownerStop: boolean }; accounts: { state: string }[] };
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-signals-"));
  home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  config = { version: 1, modelUid, accountsRoot: path.join(root, "registry"), witness: path.join(root, "witness"),
    vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); configFile = privateFile("config.json", config);
  posts = 0; gets = 0; remote = new Map(); holdReply = false; release = undefined;
  accepted = new Promise<void>(resolve => { accept = resolve; });
  server = http.createServer((incoming, outgoing) => {
    outgoing.setHeader("content-type", "application/json");
    if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
      incoming.resume(); incoming.on("end", () => {
        posts++; const key = String(incoming.headers["idempotency-key"]);
        if (!remote.has(key)) remote.set(key, `pretend-account-${remote.size + 1}`);
        const reply = () => { release = undefined; outgoing.writeHead(201); outgoing.end(JSON.stringify({ accountRef: remote.get(key), token: "pretend-token" })); };
        if (holdReply) release = reply; else reply();
        accept();
      });
    } else if (incoming.method === "GET" && incoming.url?.startsWith("/v1/accounts/by-key/")) {
      gets++; const accountRef = remote.get(incoming.url.slice("/v1/accounts/by-key/".length));
      outgoing.writeHead(accountRef ? 200 : 404); outgoing.end(JSON.stringify(accountRef ? { accountRef } : {}));
    } else { outgoing.writeHead(400); outgoing.end("{}"); }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const scope: AccountScope = { version: 1, maxPerDay: 3,
    services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts: 1 }] };
  await run("init"); await run("scope", privateFile("scope.json", scope)); await run("enable");
});
afterEach(async () => {
  release?.();
  await Promise.all([...children].map(child => new Promise<void>(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve()); child.kill("SIGKILL");
  })));
  children.clear(); server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("account service lifecycle signals are not persistent owner stop", () => {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    it(`${signal} interrupts cadence wait and restarts without enable`, async () => {
      const service = start(); await service.wait("tick");
      expect(service.child.kill(signal)).toBe(true); await service.wait("signal");
      expect((await cleanExit(service)).policy).toMatchObject({ enabled: true, ownerStop: false });
      await run("add", privateFile("request.json", request("after-idle-restart")));
      const restarted = start(); await restarted.wait("tick");
      expect(restarted.child.kill(signal)).toBe(true);
      expect((await cleanExit(restarted)).accounts).toMatchObject([{ state: "created" }]);
      expect(posts).toBe(1); expect(gets).toBe(0); expect(remote.size).toBe(1);
      const events = await run("events") as { events: { kind: string }[] };
      expect(events.events.filter(event => event.kind === "created")).toHaveLength(1);
    }, 20_000);
    it(`${signal} drains an in-flight request before clean exit and never duplicates on restart`, async () => {
      holdReply = true; await run("add", privateFile("request.json", request("in-flight")));
      const service = start(); await accepted;
      expect(service.child.kill(signal)).toBe(true); await service.wait("signal");
      expect(service.child.exitCode).toBeNull(); expect(service.messages.some(message => "result" in message)).toBe(false);
      release!();
      const result = await cleanExit(service);
      expect(result.policy).toMatchObject({ enabled: true, ownerStop: false });
      expect(result.accounts).toMatchObject([{ state: "created" }]);
      const restarted = start(); await restarted.wait("tick");
      expect(restarted.child.kill(signal)).toBe(true); await cleanExit(restarted);
      expect(posts).toBe(1); expect(gets).toBe(0); expect(remote.size).toBe(1);
      const events = await run("events") as { events: { kind: string }[] };
      expect(events.events.filter(event => event.kind === "created")).toHaveLength(1);
    }, 20_000);
  }
  it("keeps an explicit owner stop latched before restart without sending", async () => {
    const service = start(); await service.wait("tick");
    service.child.kill("SIGTERM"); await cleanExit(service);
    await run("add", privateFile("request.json", request("explicit-stop")));
    await run("stop");
    const restarted = await cleanExit(start());
    expect(restarted.policy).toMatchObject({ enabled: false, ownerStop: true });
    expect(posts + gets).toBe(0); expect(remote.size).toBe(0);
  }, 20_000);
  it("drains only the current durable request, leaving the next request unsent", async () => {
    const scope: AccountScope = { version: 1, maxPerDay: 3,
      services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts: 2 }] };
    await run("scope", privateFile("two-scope.json", scope)); await run("enable");
    await run("add", privateFile("first.json", request("first")));
    await run("add", privateFile("second.json", request("second")));
    holdReply = true;
    const service = start(); await accepted;
    service.child.kill("SIGTERM"); await service.wait("signal"); release!();
    const result = await cleanExit(service);
    expect(result.policy).toMatchObject({ enabled: true, ownerStop: false });
    expect(result.accounts.filter(account => account.state === "created")).toHaveLength(1);
    expect(result.accounts.filter(account => account.state === "eligible")).toHaveLength(1);
    expect(posts).toBe(1); expect(gets).toBe(0); expect(remote.size).toBe(1);
  }, 20_000);
  it("does no tick or dispatch with an already-aborted lifecycle signal", async () => {
    await run("add", privateFile("request.json", request("pre-aborted")));
    const store = new AccountStore(config.accountsRoot, config.witness, { modelUid });
    const vault = new AccountVault(config.vault, config.keyFile);
    try {
      const lifecycle = new AbortController(); lifecycle.abort();
      const coordinator = new AccountCoordinator(store, vault);
      await coordinator.run(lifecycle.signal); await coordinator.runOnce(lifecycle.signal);
      expect(store.accounts()).toHaveLength(0);
      expect(store.policy()).toMatchObject({ enabled: true, ownerStop: false });
      expect(posts + gets).toBe(0);
    } finally { vault.close(); store.close(); }
  });
});
