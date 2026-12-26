/** AC1d: real owner entry point, repeated disposable homes/processes. No installed/live service.
 * AFTERZERO_TEST_COMPILED=1 exercises dist/index.js after a build; CI defaults to source entry. */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { AccountEvent, AccountRecord } from "../accounts/store.js";
import type { AccountOwnerConfig } from "../accounts/owner.js";

const start = process.env.AFTERZERO_TEST_COMPILED === "1" ? ["dist/index.js"] : ["--import", "tsx", "src/index.ts"];
interface View { accounts: (AccountRecord & { credentials: string })[]; policy: { enabled: boolean; ownerStop: boolean } }
it("owner commands automatically fulfill a trusted eligible need, bound a human need, and preserve redacted events through restart/restore", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ac1d-command-")), home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, configFile = path.join(root, "config.json"), terms = "b".repeat(64);
  const config: AccountOwnerConfig = { version: 1, modelUid, accountsRoot: path.join(root, "registry"),
    witness: path.join(root, "witness"), vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  const privateJson = (name: string, data: unknown) => {
    const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 }); return file;
  };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 }); privateJson("config.json", config);
  let posts = 0, gets = 0;
  const server = http.createServer((incoming, outgoing) => {
    incoming.resume(); incoming.on("end", () => {
      outgoing.setHeader("content-type", "application/json");
      if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
        posts++; outgoing.writeHead(201); outgoing.end('{"accountRef":"pretend-account","token":"private-command-token"}');
      } else { gets++; outgoing.writeHead(404); outgoing.end("{}"); }
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cli = async <T>(...args: string[]): Promise<T> => {
    const proc = spawn(process.execPath, [...start, "--accounts", ...args],
      { cwd: process.cwd(), env: { PATH: process.env.PATH, HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = ""; proc.stdout.on("data", value => { stdout += String(value); }); proc.stderr.on("data", value => { stderr += String(value); });
    const timer = setTimeout(() => proc.kill("SIGKILL"), 15_000);
    const code = await new Promise<number | null>((resolve, reject) => {
      proc.once("error", reject); proc.once("close", result => { clearTimeout(timer); resolve(result); });
    });
    expect(code, stderr).toBe(0); expect(stdout).not.toContain("private-command-token");
    return JSON.parse(stdout) as T;
  };
  try {
    expect(await cli<{ usage: string }>()).toHaveProperty("usage"); expect(fs.existsSync(config.accountsRoot)).toBe(false);
    expect(await cli<View>("init", configFile)).toMatchObject({ policy: { enabled: false }, accounts: [] });
    await cli("scope", configFile, privateJson("scope.json", { version: 1, maxPerDay: 5,
      services: [{ service: "pretend", origin, purposes: ["work"], terms: [terms], maxAccounts: 1 }] }));
    await cli("enable", configFile);
    const need = { version: 1, key: "eligible", service: "pretend", origin, purpose: "work", job: "job",
      category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] };
    await cli("add", configFile, privateJson("eligible.json", need));
    await cli("add", configFile, privateJson("human.json", { ...need, key: "human", verification: ["captcha"] }));
    // No intervening per-account approval/enable command.
    const completed = await cli<View>("once", configFile);
    expect(completed.accounts).toMatchObject([
      { state: "created", accountRef: "pretend-account", credentials: "available" },
      { state: "needs-human", reason: "captcha", waitsForOwner: true },
    ]);
    expect((await cli<View>("status", configFile)).accounts).toEqual(completed.accounts);
    const events = (await cli<{ events: AccountEvent[] }>("events", configFile)).events;
    expect(events.filter(event => event.kind === "created")).toMatchObject([{ service: "pretend", purpose: "work", accountRef: "pretend-account" }]);
    expect(events.filter(event => event.kind === "needs-human")).toMatchObject([{ reason: "captcha" }]);
    await cli("once", configFile); expect(posts).toBe(1); expect(gets).toBe(0);
    await cli("stop", configFile); const backup = path.join(root, "backup.db"); await cli("backup", configFile, backup);
    // Registry-only new-host exercise: no key/vault in the backup; credentials cannot be invented.
    fs.rmSync(config.vault, { recursive: true });
    privateJson("config.json", { ...config, accountsRoot: path.join(root, "restored") });
    expect(await cli<View>("restore", configFile, backup, "--latest-exclusive")).toMatchObject({
      policy: { enabled: false, ownerStop: true }, accounts: [{ state: "created", credentials: "missing-or-unavailable" }, { state: "needs-human" }],
    });
    expect((await cli<{ events: AccountEvent[] }>("events", configFile)).events).toEqual(events);
    expect(posts).toBe(1); expect(gets).toBe(0);
    for (const name of ["wallet.json", "automaton.json", "state.db"]) expect(fs.existsSync(path.join(home, ".afterzero", name))).toBe(false);
  } finally {
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
