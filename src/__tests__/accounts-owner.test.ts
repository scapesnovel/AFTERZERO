/** AC1c protected owner controls. Actual loopback pretend service; no real account or profile. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNTS_USAGE, parseAccountCommand, readAccountOwnerConfig, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import { AccountError, type AccountRequest, type AccountScope } from "../accounts/policy.js";
import { AccountStore } from "../accounts/store.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { helpText } from "../branding.js";

const terms = "d".repeat(64), modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, configFile: string, config: AccountOwnerConfig, origin: string, server: http.Server;
let posts: number, gets: number, remote: Map<string, string>;
const privateFile = (name: string, value: unknown) => {
  const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file;
};
const run = (kind: string, ...args: string[]) => runAccountCommand(parseAccountCommand([kind, configFile, ...args]));
const request = (key: string): AccountRequest => ({ version: 1, key, service: "pretend", origin, purpose: "work", job: "job",
  category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] });
const scope = (): AccountScope => ({ version: 1, maxPerDay: 3,
  services: [{ service: "pretend", origin, terms: [terms], purposes: ["work"], maxAccounts: 1 }] });
const configured = async () => {
  await run("init"); await run("scope", privateFile("scope.json", scope())); await run("enable");
};
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-owner-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  config = { version: 1, modelUid, accountsRoot: path.join(root, "registry"), witness: path.join(root, "witness"),
    vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); configFile = privateFile("config.json", config);
  posts = 0; gets = 0; remote = new Map();
  server = http.createServer((incoming, outgoing) => {
    outgoing.setHeader("content-type", "application/json");
    if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
      incoming.resume(); incoming.on("end", () => {
        posts++; const key = String(incoming.headers["idempotency-key"]);
        if (!remote.has(key)) remote.set(key, `pretend-account-${remote.size + 1}`);
        outgoing.writeHead(201); outgoing.end(JSON.stringify({ accountRef: remote.get(key), token: "pretend-session-token" }));
      });
    } else if (incoming.method === "GET" && incoming.url?.startsWith("/v1/accounts/by-key/")) {
      gets++; const accountRef = remote.get(incoming.url.slice("/v1/accounts/by-key/".length));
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
describe("closed accounts grammar", () => {
  it("advertises every owner operation and never touches state for --accounts alone", async () => {
    const before = fs.readdirSync(root).sort();
    const command = parseRuntimeCommand(["--accounts"]); expect(command).toEqual({ action: "--accounts" });
    expect(await runAccountCommand(parseAccountCommand([]))).toEqual({ usage: ACCOUNTS_USAGE });
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true), signed = vi.fn();
    await runCommand(command, signed);
    expect(output.mock.calls).toHaveLength(1); expect(signed).not.toHaveBeenCalled();
    expect(fs.readdirSync(root).sort()).toEqual(before);
    expect(helpText()).toContain("--accounts");
    for (const kind of ["status", "events", "init", "enable", "stop", "once", "run"]) {
      expect(parseAccountCommand([kind, configFile])).toMatchObject({ control: { kind, config: configFile } });
    }
    for (const kind of ["scope", "add", "backup"]) expect(parseAccountCommand([kind, configFile, path.join(root, "input")])).toMatchObject({ control: { kind } });
    expect(parseAccountCommand(["restore", configFile, path.join(root, "backup"), "--latest-exclusive"])).toMatchObject({ control: { kind: "restore" } });
    for (const kind of ["cancel", "revoke"]) expect(parseAccountCommand([kind, configFile, "1"])).toMatchObject({ control: { kind, id: 1 } });
  });
  it("rejects extra, malformed, noncanonical and approval-free restore arguments without echoing them", () => {
    for (const args of [
      ["status", "relative"], ["status", configFile, "extra-private-text"], ["scope", configFile], ["add", configFile, "../private"],
      ["cancel", configFile, "0"], ["revoke", configFile, "01"], ["cancel", configFile, "9007199254740992"],
      ["restore", configFile, "/private/backup"], ["restore", configFile, "/private/backup", "--force"],
      ["run", configFile, "--enable"], ["create_account", configFile],
    ]) {
      expect(() => parseAccountCommand(args)).toThrow(ACCOUNTS_USAGE);
      expect(() => parseRuntimeCommand(["--accounts", ...args])).toThrow(AccountError);
    }
  });
});
describe("protected owner execution", () => {
  it("starts off, queues while a writer runs, creates once after enable and reports only safe references", async () => {
    expect(await run("init")).toMatchObject({ policy: { enabled: false }, accounts: [] });
    await run("add", privateFile("request.json", request("one"))); await run("once");
    expect(posts).toBe(0);
    await run("scope", privateFile("scope.json", scope())); await run("enable");
    const active = new AccountStore(config.accountsRoot, config.witness, { modelUid });
    try {
      await run("add", privateFile("same.json", request("one")));
      expect(await run("status")).toMatchObject({ policy: { enabled: true } });
      await expect(run("once")).rejects.toThrow(AccountError);
    } finally { active.close(); }
    const result = await run("once"); await run("once");
    expect(posts).toBe(1); expect(gets).toBe(0);
    expect(result).toMatchObject({ accounts: [{ state: "created", accountRef: "pretend-account-1", credentials: "available" }] });
    const output = JSON.stringify([result, await run("events"), await run("status")]);
    expect(output).not.toContain("pretend-session-token"); expect(output).not.toContain(".sealed");
    const events = await run("events") as { events: { kind: string }[] };
    expect(events.events.filter(each => each.kind === "created")).toHaveLength(1);
  });
  it("keeps read-only status/events usable with no file writes and holds all calls after stop", async () => {
    await configured(); await run("add", privateFile("request.json", request("one")));
    const stat = () => [fs.statSync(path.join(config.accountsRoot, "accounts.db")).mtimeMs, fs.statSync(config.witness).mtimeMs];
    const before = stat(); await run("status"); await run("events"); expect(stat()).toEqual(before);
    await run("stop"); expect(await run("once")).toMatchObject({ calls: "withheld" }); expect(posts + gets).toBe(0);
    await run("enable"); await run("once"); expect(posts).toBe(1);
  });
  it("cancels waiting requests and revokes locally without claiming deletion or opening a replacement", async () => {
    await configured(); await run("add", privateFile("cancel.json", request("cancelled")));
    // Ingest/classify a human-required request, which remains available to cancel.
    await run("add", privateFile("human.json", { ...request("human"), verification: ["captcha"] })); await run("once");
    await run("cancel", "2"); await run("revoke", "1");
    expect(await run("status")).toMatchObject({ accounts: [{ state: "revoked", credentials: "revoked" }, { state: "cancelled" }] });
    await run("add", privateFile("different.json", request("another"))); await run("once");
    expect(posts).toBe(1); expect(remote.size).toBe(1);
    const events = JSON.stringify(await run("events")); expect(events).toContain("still-exists-at-provider");
  });
  it("restores registry-only into a new root stopped, reports missing vault credentials, and refuses an old checkpoint", async () => {
    await configured(); await run("add", privateFile("request.json", request("one"))); await run("once"); await run("stop");
    const backup = path.join(root, "backup.db"); await run("backup", backup);
    fs.rmSync(config.vault, { recursive: true }); fs.unlinkSync(config.keyFile);
    config = { ...config, accountsRoot: path.join(root, "restored") }; privateFile("config.json", config);
    expect(await run("restore", backup, "--latest-exclusive")).toMatchObject({
      policy: { enabled: false, ownerStop: true }, accounts: [{ state: "created", credentials: "missing-or-unavailable" }],
    });
    expect(posts).toBe(1); expect(await run("events")).toMatchObject({ events: [{ kind: "created" }] });
    await run("enable");
    config = { ...config, accountsRoot: path.join(root, "old-again") }; privateFile("config.json", config);
    await expect(run("restore", backup, "--latest-exclusive")).rejects.toThrow(AccountError);
    expect(fs.existsSync(config.accountsRoot)).toBe(false);
  });
  it("withholds a config owned by the model, loose or linked inputs, nested secret paths and unknown fields", async () => {
    fs.chmodSync(configFile, 0o644); await expect(run("init")).rejects.toThrow(AccountError); fs.chmodSync(configFile, 0o600);
    for (const change of [
      { modelUid: process.getuid!() }, { extra: "private-value" }, { vault: path.join(config.accountsRoot, "vault") },
      { keyFile: config.witness }, { accountsRoot: 42 }, { vault: null },
    ]) {
      privateFile("config.json", { ...config, ...change }); await expect(run("init")).rejects.toThrow(AccountError);
      expect(fs.existsSync(config.accountsRoot)).toBe(false);
    }
    privateFile("config.json", config); expect(readAccountOwnerConfig(configFile)).toEqual(config);
    await configured(); const requestFile = privateFile("request.json", request("one"));
    fs.linkSync(requestFile, path.join(root, "alias"));
    await expect(run("add", requestFile)).rejects.toThrow(AccountError);
    const text = await run("status"); expect(JSON.stringify(text)).not.toContain("private-value"); expect(posts).toBe(0);
  });
});
