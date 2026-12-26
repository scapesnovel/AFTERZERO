/** AC1d genuine process-loss gaps, not simulated exceptions. All endpoints/state are disposable.
 * AFTERZERO_TEST_COMPILED=1 repeats against built account modules; normal CI uses source modules. */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountStore, requestAccount, readAccountEvents, restoreAccountStore } from "../accounts/store.js";
import type { AccountRequest } from "../accounts/policy.js";

const compiled = process.env.AFTERZERO_TEST_COMPILED === "1";
const base = compiled ? "./dist/accounts/" : "./src/accounts/";
const suffix = compiled ? ".js" : ".ts";
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "a".repeat(64);
let root: string, home: string, registry: string, witness: string, vault: string, key: string, origin: string, server: http.Server;
let posts: string[], gets: string[], remote: Map<string, string>;
const children = new Set<ChildProcess>();
function child(stage = "", restore = "") {
  const script = `
    import fs from "node:fs";
    import Database from "better-sqlite3";
    import { AccountCoordinator } from ${JSON.stringify(base + "create" + suffix)};
    import { AccountStore, restoreAccountStore } from ${JSON.stringify(base + "store" + suffix)};
    import { AccountVault } from ${JSON.stringify(base + "secrets" + suffix)};
    const stage = ${JSON.stringify(stage)}, root = ${JSON.stringify(registry)}, witness = ${JSON.stringify(witness)};
    const kill = () => process.kill(process.pid, "SIGKILL");
    // Kill on the actual event insert, inside its transaction, or its post-commit witness.
    let confirming = false;
    const created = AccountStore.prototype.created;
    AccountStore.prototype.created = function (...args) {
      confirming = true; try { return created.apply(this, args); } finally { confirming = false; }
    };
    const prepare = Database.prototype.prepare;
    Database.prototype.prepare = function (sql) {
      const statement = prepare.call(this, sql);
      if (!sql.includes("INSERT OR IGNORE INTO events")) return statement;
      return new Proxy(statement, { get(target, property) {
        const value = Reflect.get(target, property);
        if (property === "run") return (...args) => {
          if (args[1] === "created" && stage === "before-event") kill();
          const result = value.apply(target, args);
          if (args[1] === "created" && stage === "after-event") kill();
          return result;
        };
        return typeof value === "function" ? value.bind(target) : value;
      } });
    };
    const rename = fs.renameSync.bind(fs);
    fs.renameSync = (...args) => {
      if (confirming && String(args[1]) === witness && stage === "before-witness") kill();
      const result = rename(...args);
      if (confirming && String(args[1]) === witness && stage === "after-witness") kill();
      return result;
    };
    if (stage === "mid-copy") {
      const copy = fs.copyFileSync.bind(fs);
      fs.copyFileSync = (...args) => {
        if (!String(args[1]).endsWith("/restore-copy.db")) return copy(...args);
        const source = fs.readFileSync(args[0]), fd = fs.openSync(args[1], "wx", 0o600);
        fs.writeSync(fd, source.subarray(0, Math.floor(source.length / 2)));
        fs.fsyncSync(fd); fs.closeSync(fd); kill();
      };
      restoreAccountStore(root, witness, ${JSON.stringify(restore)}, ${modelUid});
      process.exit(99);
    }
    const store = new AccountStore(root, witness, { modelUid: ${modelUid}, repairWitness: true });
    const vault = new AccountVault(${JSON.stringify(vault)}, ${JSON.stringify(key)}, { create: true });
    try {
      await new AccountCoordinator(store, vault, {
        boundary(point) { if (point === stage) kill(); },
      }).runOnce();
    } finally { vault.close(); store.close(); }
  `;
  const proc = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script],
    { cwd: process.cwd(), env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
  children.add(proc); let stderr = "";
  proc.stderr!.on("data", chunk => { stderr += String(chunk); }); proc.stdout!.resume();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; proc.kill("SIGKILL"); }, 20_000);
  return new Promise<{ code: number | null; signal: NodeJS.Signals | null; stderr: string }>((resolve, reject) => {
    proc.once("error", reject); proc.once("close", (code, signal) => {
      clearTimeout(timer); children.delete(proc);
      if (timedOut) { reject(new Error(`Account child watchdog expired at ${stage || "resume"}; not boundary evidence.`)); return; }
      resolve({ code, signal, stderr });
    });
  });
}
const view = () => {
  const store = AccountStore.readOnly(registry, witness, modelUid);
  try { return { accounts: store.accounts(), events: store.events(), handles: store.handles(1), intents: store.inDoubt() }; }
  finally { store.close(); }
};
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ac1d-process-")); home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); witness = path.join(root, "witness"); vault = path.join(root, "vault"); key = path.join(root, "key");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 }); posts = []; gets = []; remote = new Map();
  server = http.createServer((incoming, outgoing) => {
    incoming.resume(); incoming.on("end", () => {
      outgoing.setHeader("content-type", "application/json");
      if (incoming.method === "POST" && incoming.url === "/v1/accounts") {
        const id = String(incoming.headers["idempotency-key"]); posts.push(id);
        if (!remote.has(id)) remote.set(id, `pretend-${remote.size + 1}`);
        outgoing.writeHead(201); outgoing.end(JSON.stringify({ accountRef: remote.get(id), token: "private-process-token" }));
      } else if (incoming.method === "GET" && incoming.url?.startsWith("/v1/accounts/by-key/")) {
        const id = incoming.url.slice("/v1/accounts/by-key/".length); gets.push(id);
        outgoing.writeHead(remote.has(id) ? 200 : 404); outgoing.end(JSON.stringify(remote.has(id) ? { accountRef: remote.get(id) } : {}));
      } else { outgoing.writeHead(400); outgoing.end("{}"); }
    });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const store = new AccountStore(registry, witness, { modelUid, initialize: true });
  store.setScope({ version: 1, maxPerDay: 5, services: [{ service: "pretend", origin, purposes: ["work"], terms: [terms], maxAccounts: 1 }] });
  store.enable(); store.close();
  const need: AccountRequest = { version: 1, key: "trusted-need", service: "pretend", origin, purpose: "work", job: "job",
    category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] };
  requestAccount(registry, need);
});
afterEach(async () => {
  await Promise.all([...children].map(proc => new Promise<void>(done => { proc.once("close", () => done()); proc.kill("SIGKILL"); })));
  server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
  vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
for (const stage of ["before-intent", "after-intent", "after-vault", "before-send", "after-send", "after-token"]) {
  it(`SIGKILL ${stage} resumes with one external account and one created event`, async () => {
    const killed = await child(stage); expect(killed.signal, killed.stderr).toBe("SIGKILL");
    const previous = view(), oldKey = previous.intents[0]?.idempotencyKey;
    for (let tick = 0; tick < 2; tick++) { const resumed = await child(); expect(resumed.code, resumed.stderr).toBe(0); }
    const current = view();
    expect(current.accounts[0]).toMatchObject({ state: "created", accountRef: "pretend-1" });
    expect(current.events.filter(event => event.kind === "created")).toHaveLength(1);
    expect(remote.size).toBe(1); expect(new Set([...posts, ...gets]).size).toBe(1);
    if (oldKey) expect([...posts, ...gets].every(value => value === oldKey)).toBe(true);
    if (previous.handles.secret) expect(current.handles.secret).toBe(previous.handles.secret);
    if (previous.handles.token) expect(current.handles.token).toBe(previous.handles.token);
    expect(JSON.stringify(current)).not.toContain("private-process-token");
    expect(readAccountEvents(registry, witness, modelUid)).toEqual(current.events);
  });
}
for (const stage of ["before-event", "after-event", "before-witness", "after-witness"]) {
  it(`SIGKILL reconciliation ${stage} preserves transaction/event atomicity and repairs only its witness`, async () => {
    expect((await child("after-send")).signal).toBe("SIGKILL");
    const killed = await child(stage); expect(killed.signal, killed.stderr).toBe("SIGKILL");
    const resumed = await child(); expect(resumed.code, resumed.stderr).toBe(0);
    expect(view().accounts[0]).toMatchObject({ state: "created", accountRef: "pretend-1" });
    expect(view().events.filter(event => event.kind === "created")).toHaveLength(1);
    // Post-commit loss left a created row with no token: the next tick may perform the
    // existing password-authenticated recovery POST, never a new account/key.
    expect(remote.size).toBe(1); expect(posts).toHaveLength(stage.includes("witness") ? 2 : 1);
    expect(new Set([...posts, ...gets]).size).toBe(1);
  });
}
it("SIGKILL during a real partial restore copy resumes only its verified prefix, with events intact and owner stop retained", async () => {
  const completed = await child(); expect(completed.code, completed.stderr).toBe(0);
  const events = view().events;
  const store = new AccountStore(registry, witness, { modelUid }); store.stop();
  const backup = path.join(root, "backup.db"); await store.backup(backup); store.close();
  registry = path.join(root, "restored");
  const killed = await child("mid-copy", backup); expect(killed.signal, killed.stderr).toBe("SIGKILL");
  const bytes = fs.readFileSync(path.join(registry, "restore-copy.db")), source = fs.readFileSync(backup);
  expect(bytes.length).toBeGreaterThan(0); expect(bytes.length).toBeLessThan(source.length);
  expect(bytes.equals(source.subarray(0, bytes.length))).toBe(true);
  expect(() => AccountStore.readOnly(registry, witness, modelUid)).toThrow();
  const restored = restoreAccountStore(registry, witness, backup, modelUid);
  expect(restored.policy()).toMatchObject({ enabled: false, ownerStop: true });
  expect(restored.events()).toEqual(events); expect(restored.accounts()[0].accountRef).toBe("pretend-1");
  restored.close();
  expect(readAccountEvents(registry, witness, modelUid)).toEqual(events);
  expect(posts).toHaveLength(1); expect(remote.size).toBe(1);
});
