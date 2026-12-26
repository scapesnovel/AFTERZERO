/** R2-1: disposable installations, crash/retry and lost-history refusal. No real provider. */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccountCommand, runAccountCommand, type AccountOwnerConfig } from "../accounts/owner.js";
import { AccountError, type AccountRequest, type AccountScope } from "../accounts/policy.js";
import { ACCOUNT_BASE_SCHEMA, ACCOUNT_SCHEMA_VERSION, AccountStore, requestAccount, requestAccountStop, restoreAccountStore } from "../accounts/store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534, terms = "a".repeat(64);
let root: string, registry: string, witness: string, marker: string, config: AccountOwnerConfig, configFile: string;
let store: AccountStore | undefined;
const request: AccountRequest = { version: 1, key: "one", service: "pretend", origin: "http://127.0.0.1:9",
  purpose: "work", job: "job", category: "ordinary", automation: "permitted", termsSha256: terms, costCents: 0, verification: [] };
const scope: AccountScope = { version: 1, maxPerDay: 3,
  services: [{ service: "pretend", origin: request.origin, terms: [terms], purposes: ["work"], maxAccounts: 2 }] };
const init = (prepareInstallation?: () => void) => {
  store = new AccountStore(registry, witness, { modelUid, initialize: true, prepareInstallation });
  return store;
};
const run = (kind: string, ...args: string[]) => runAccountCommand(parseAccountCommand([kind, configFile, ...args]));
function incomplete(): void {
  expect(() => init(() => { throw new Error("pretend crash before publication"); })).toThrow(AccountError);
  expect(fs.existsSync(marker)).toBe(true);
}
function raw(change: (db: Database.Database) => void): void {
  const db = new Database(path.join(registry, "accounts.db"));
  try { change(db); } finally { db.close(); }
}
function snapshot(): string {
  return fs.readFileSync(path.join(registry, "accounts.db")).toString("hex");
}
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-installation-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  registry = path.join(root, "registry"); witness = path.join(root, "witness"); marker = registry + ".installing";
  config = { version: 1, modelUid, accountsRoot: registry, witness, vault: path.join(root, "vault"), keyFile: path.join(root, "key") };
  fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 });
  configFile = path.join(root, "config.json"); fs.writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
});
afterEach(() => {
  try { store?.close(); } catch { /* A negative test may remove the witness deliberately. */ }
  store = undefined; vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("only init can finish a marked pristine installation", () => {
  it("retries a literally empty root but never an unmarked database or unknown file", () => {
    fs.mkdirSync(registry, { mode: 0o700 });
    fs.writeFileSync(path.join(registry, "unknown"), "", { mode: 0o600 });
    expect(() => init()).toThrow(AccountError);
    expect(fs.existsSync(marker)).toBe(false);
    fs.unlinkSync(path.join(registry, "unknown"));
    expect(init().policy()).toMatchObject({ enabled: false, ownerStop: true, scopeRevision: 0 });
    expect(fs.existsSync(marker)).toBe(false);
  });
  it("keeps completed witness publication retryable, and blocks writer/read-only/status opens meanwhile", async () => {
    incomplete();
    const head = fs.readFileSync(witness, "utf8"), before = snapshot();
    expect(() => new AccountStore(registry, witness, { modelUid, repairWitness: true })).toThrow(AccountError);
    expect(() => AccountStore.readOnly(registry, witness, modelUid)).toThrow(AccountError);
    await expect(run("status")).rejects.toThrow(AccountError); await expect(run("events")).rejects.toThrow(AccountError);
    const requestFile = path.join(root, "request.json"); fs.writeFileSync(requestFile, JSON.stringify(request), { mode: 0o600 });
    await expect(run("add", requestFile)).rejects.toThrow(AccountError); await expect(run("stop")).rejects.toThrow(AccountError);
    expect(() => requestAccount(registry, request)).toThrow(AccountError); expect(() => requestAccountStop(registry)).toThrow(AccountError);
    expect(fs.existsSync(path.join(registry, "inbox"))).toBe(false);
    expect(snapshot()).toBe(before);
    expect(init().binding().generation).toBe(1);
    expect(fs.readFileSync(witness, "utf8")).toBe(head);
    expect(fs.existsSync(marker)).toBe(false);
    raw(db => expect(db.pragma("user_version", { simple: true })).toBe(ACCOUNT_SCHEMA_VERSION));
  });
  it("retries after vault preparation failed without publishing an accessible registry", async () => {
    fs.unlinkSync(config.keyFile);
    await expect(run("init")).rejects.toThrow(AccountError);
    expect(fs.existsSync(marker)).toBe(true);
    expect(() => AccountStore.readOnly(registry, witness, modelUid)).toThrow(AccountError);
    fs.writeFileSync(config.keyFile, randomBytes(32), { mode: 0o600 });
    await expect(run("init")).resolves.toMatchObject({ action: "init", policy: { enabled: false } });
  });
  it("never unlinks the persistent root lock database while recovering", () => {
    incomplete();
    const file = path.join(registry, "writer.lock.db"), inode = fs.statSync(file).ino;
    const unlink = vi.spyOn(fs, "unlinkSync");
    init();
    expect(fs.statSync(file).ino).toBe(inode);
    expect(unlink.mock.calls.some(([name]) => String(name) === file)).toBe(false);
  });
  it("holds the witness lock too, without displacing another root using that witness", () => {
    incomplete();
    const other = path.join(root, "other");
    const active = new AccountStore(other, path.join(root, "other-witness"), { modelUid, initialize: true });
    active.close();
    // A live lock holder is authoritative even if its recorded PID metadata is stale.
    const lock = new Database(witness + ".writer-lock.db");
    lock.pragma("locking_mode=EXCLUSIVE"); lock.exec("BEGIN EXCLUSIVE");
    try { expect(() => init()).toThrow(AccountError); } finally { lock.close(); }
    expect(init().policy().enabled).toBe(false);
  });
  it.each(["unknown", "inbox"])("refuses marked root containing %s without deleting anything", name => {
    incomplete();
    const file = path.join(registry, name);
    if (name === "inbox") {
      fs.mkdirSync(file, { mode: 0o700 }); fs.writeFileSync(path.join(file, "unknown.json"), JSON.stringify(request), { mode: 0o600 });
    } else fs.writeFileSync(file, "keep", { mode: 0o600 });
    const before = snapshot();
    expect(() => init()).toThrow(AccountError);
    expect(snapshot()).toBe(before); expect(fs.existsSync(file)).toBe(true);
    expect(fs.existsSync(marker)).toBe(true);
  });
  it.each([
    "INSERT INTO scopes VALUES(1,'{}',1)",
    "INSERT INTO pauses VALUES('clock-backward',1)",
    "INSERT INTO events(kind,scopeRevision,atMs) VALUES('held',0,1)",
    "INSERT INTO requests(key,facts,origin,state,scopeRevision,receivedMs,updatedMs) VALUES('one','{}','x','created',0,1,1)",
    "UPDATE meta SET enabled=1",
    "UPDATE meta SET stopped=0",
    "UPDATE meta SET generation=2",
    "UPDATE meta SET scopeRevision=1",
    "CREATE TABLE unknown_history(id INTEGER)",
    "CREATE TRIGGER unknown_action AFTER UPDATE ON meta BEGIN SELECT 1; END",
  ])("refuses any used or unknown marked history, even with missing witness: %s", sql => {
    incomplete(); fs.unlinkSync(witness); raw(db => db.exec(sql));
    const before = snapshot();
    expect(() => init()).toThrow(AccountError);
    expect(snapshot()).toBe(before);
    expect(fs.existsSync(witness)).toBe(false); expect(fs.existsSync(marker)).toBe(true);
  });
  it("refuses a mismatching witness rather than replacing it", () => {
    incomplete(); fs.writeFileSync(witness, '{"store":"elsewhere","generation":1}');
    expect(() => init()).toThrow(AccountError);
    expect(fs.readFileSync(witness, "utf8")).toBe('{"store":"elsewhere","generation":1}');
  });
  it("LOST witness after a created account never lets init erase dedup, even with a forged marker", () => {
    const active = init(); active.setScope(scope); active.enable();
    const id = active.register(request); active.classify(); active.beginCreate(id); active.created(id, "pretend-account", null);
    active.close(); store = undefined; fs.unlinkSync(witness);
    const before = snapshot();
    expect(() => init()).toThrow(AccountError);
    fs.mkdirSync(marker, { mode: 0o700 });
    expect(() => init()).toThrow(AccountError);
    expect(snapshot()).toBe(before);
    raw(db => {
      expect(db.prepare("SELECT accountRef FROM requests").pluck().get()).toBe("pretend-account");
      expect(db.prepare("SELECT count(*) FROM events WHERE kind='created'").pluck().get()).toBe(1);
    });
  });
  it("refuses an existing sealed vault before creating root/marker or sweeping files", async () => {
    fs.mkdirSync(config.vault, { mode: 0o700 });
    const sealed = path.join(config.vault, "unknown.sealed"), interrupted = path.join(config.vault, ".replace-keep");
    fs.writeFileSync(sealed, "existing", { mode: 0o600 }); fs.writeFileSync(interrupted, "keep", { mode: 0o600 });
    await expect(run("init")).rejects.toThrow(AccountError);
    expect(fs.existsSync(registry)).toBe(false); expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readFileSync(sealed, "utf8")).toBe("existing"); expect(fs.existsSync(interrupted)).toBe(true);
  });
});

describe("real SIGKILL installation boundaries", () => {
  it.each(["before-root", "after-root", "uncommitted-schema", "before-witness", "after-witness", "before-retirement"])(
    "retries after SIGKILL %s and keeps incomplete status inaccessible", stage => {
      const script = `
        import fs from "node:fs";
        import Database from "better-sqlite3";
        import { AccountStore } from ${JSON.stringify(fileURLToPath(new URL("../accounts/store.ts", import.meta.url)))};
        const root = ${JSON.stringify(registry)}, witness = ${JSON.stringify(witness)}, marker = root + ".installing";
        const stage = ${JSON.stringify(stage)}, kill = () => process.kill(process.pid, "SIGKILL");
        const mkdir = fs.mkdirSync.bind(fs);
        fs.mkdirSync = (...args) => {
          if (String(args[0]) === root && stage === "before-root") kill();
          const value = mkdir(...args);
          if (String(args[0]) === root && stage === "after-root") kill();
          return value;
        };
        const exec = Database.prototype.exec;
        Database.prototype.exec = function(sql) {
          const value = exec.call(this, sql);
          if (stage === "uncommitted-schema" && sql.includes("CREATE TABLE meta")) kill();
          return value;
        };
        const open = fs.openSync.bind(fs), rename = fs.renameSync.bind(fs);
        fs.openSync = (...args) => {
          if (stage === "before-witness" && String(args[0]) === witness && !fs.existsSync(witness)) kill();
          return open(...args);
        };
        fs.renameSync = (...args) => {
          if (stage === "before-witness" && String(args[1]) === witness) kill();
          return rename(...args);
        };
        const rmdir = fs.rmdirSync.bind(fs);
        fs.rmdirSync = (...args) => {
          if (stage === "before-retirement" && String(args[0]) === marker) kill();
          return rmdir(...args);
        };
        new AccountStore(root, witness, { modelUid: ${modelUid}, initialize: true,
          prepareInstallation: () => { if (stage === "after-witness") kill(); } });
        process.exit(99);
      `;
      const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
        cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: 15_000,
      });
      expect(child.signal, child.stderr).toBe("SIGKILL"); expect(fs.existsSync(marker)).toBe(true);
      expect(() => AccountStore.readOnly(registry, witness, modelUid)).toThrow(AccountError);
      expect(init().policy()).toMatchObject({ enabled: false, ownerStop: true, scopeRevision: 0 });
      expect(store!.accounts()).toEqual([]); expect(store!.events()).toEqual([]);
      expect(fs.existsSync(marker)).toBe(false);
    },
  );
});

describe("source-bound unfinished restore", () => {
  async function backup(): Promise<string> {
    const active = init(); active.setScope(scope); active.enable();
    const id = active.register(request); active.classify(); active.beginCreate(id); active.created(id, "pretend-account", null);
    active.stop();
    const source = path.join(root, "backup.db"); await active.backup(source);
    active.close(); store = undefined;
    registry = path.join(root, "restored"); marker = registry + ".installing";
    return source;
  }
  function restore(source: string): AccountStore {
    store = restoreAccountStore(registry, witness, source, modelUid); return store;
  }
  function failCopy(source: string): void {
    const copy = fs.copyFileSync.bind(fs);
    vi.spyOn(fs, "copyFileSync").mockImplementation((...args) => {
      copy(...args); throw Object.assign(new Error("pretend ENOSPC after copy"), { code: "ENOSPC" });
    });
    expect(() => restore(source)).toThrow(AccountError); vi.restoreAllMocks();
  }
  function restoreMarkers(): string[] {
    return fs.readdirSync(root).filter(name => name.startsWith(path.basename(registry) + ".restoring-"));
  }
  it("retries identical verified backup after failed copy, keeping readers and init out", async () => {
    const source = await backup(); failCopy(source);
    expect(restoreMarkers()).toHaveLength(1);
    expect(() => init()).toThrow(AccountError);
    expect(() => AccountStore.readOnly(registry, witness, modelUid)).toThrow(AccountError);
    fs.writeFileSync(configFile, JSON.stringify({ ...config, accountsRoot: registry }));
    const requestFile = path.join(root, "request.json"); fs.writeFileSync(requestFile, JSON.stringify(request), { mode: 0o600 });
    await expect(run("add", requestFile)).rejects.toThrow(AccountError); await expect(run("stop")).rejects.toThrow(AccountError);
    expect(() => requestAccount(registry, request)).toThrow(AccountError); expect(() => requestAccountStop(registry)).toThrow(AccountError);
    expect(restore(source).policy()).toMatchObject({ enabled: false, ownerStop: true });
    expect(store!.accounts()).toMatchObject([{ accountRef: "pretend-account", state: "created" }]);
    expect(store!.events().filter(each => each.kind === "created")).toHaveLength(1);
    expect(restoreMarkers()).toHaveLength(0);
  });
  it("resumes a partial source prefix without truncating or replacing destination history", async () => {
    const source = await backup(); failCopy(source);
    const temporary = path.join(registry, "restore-copy.db"), bytes = fs.readFileSync(temporary);
    fs.truncateSync(temporary, Math.floor(bytes.length / 2));
    expect(restore(source).accounts()).toMatchObject([{ accountRef: "pretend-account" }]);
  });
  it("binds retry to the same source path, manifest, current witness and history", async () => {
    const source = await backup(); failCopy(source);
    const another = path.join(root, "another.db");
    fs.copyFileSync(source, another); fs.copyFileSync(source + ".manifest", another + ".manifest");
    fs.chmodSync(another, 0o600); fs.chmodSync(another + ".manifest", 0o600);
    expect(() => restore(another)).toThrow(AccountError);
    fs.writeFileSync(path.join(registry, "unknown"), "keep", { mode: 0o600 });
    expect(() => restore(source)).toThrow(AccountError);
    expect(fs.readFileSync(path.join(registry, "unknown"), "utf8")).toBe("keep");
    expect(restoreMarkers()).toHaveLength(1);
  });
  it("does not reset a divergent/used destination even when the restoration marker survives", async () => {
    const source = await backup(); failCopy(source);
    fs.renameSync(path.join(registry, "restore-copy.db"), path.join(registry, "accounts.db"));
    raw(db => db.prepare("UPDATE requests SET accountRef='used-other-account'").run());
    const before = snapshot();
    expect(() => restore(source)).toThrow(AccountError);
    expect(snapshot()).toBe(before);
  });
  it("retains known legacy-backup restore and migrates only after the stopped copy is complete", () => {
    const source = path.join(root, "legacy.db"), ref = randomUUID(), db = new Database(source);
    db.exec(ACCOUNT_BASE_SCHEMA);
    db.prepare("INSERT INTO meta VALUES(1,?,?,1,0,1,1,0)").run(ref, modelUid);
    db.prepare(`INSERT INTO requests(key,facts,origin,state,scopeRevision,receivedMs,updatedMs,accountRef)
      VALUES(?,?,?,'created',0,1,1,'legacy-account')`).run(request.key, JSON.stringify(request), request.origin);
    db.prepare("INSERT INTO events(requestId,kind,accountRef,scopeRevision,atMs) VALUES(1,'created','legacy-account',0,1)").run();
    db.close(); fs.chmodSync(source, 0o600);
    const head = JSON.stringify({ store: ref, generation: 1 });
    fs.writeFileSync(witness, head, { mode: 0o600 });
    fs.writeFileSync(source + ".manifest", JSON.stringify({ format: 1, head,
      sha256: createHash("sha256").update(fs.readFileSync(source)).digest("hex") }), { mode: 0o600 });
    expect(restore(source).policy()).toMatchObject({ enabled: false, ownerStop: true });
    expect(store!.accounts()).toMatchObject([{ state: "created", accountRef: "legacy-account" }]);
    expect(store!.events().filter(each => each.kind === "created")).toHaveLength(1);
    expect(restoreMarkers()).toHaveLength(0);
    raw(current => expect(current.pragma("user_version", { simple: true })).toBe(ACCOUNT_SCHEMA_VERSION));
  });
  it.each(["before-retirement", "after-retirement"])("survives SIGKILL %s without duplicating restored accounts", async stage => {
    const source = await backup();
    const script = `
      import fs from "node:fs";
      import { restoreAccountStore } from ${JSON.stringify(fileURLToPath(new URL("../accounts/store.ts", import.meta.url)))};
      const rmdir = fs.rmdirSync.bind(fs), stage = ${JSON.stringify(stage)};
      fs.rmdirSync = (...args) => {
        const marker = String(args[0]).includes(".restoring-");
        if (marker && stage === "before-retirement") process.kill(process.pid, "SIGKILL");
        const value = rmdir(...args);
        if (marker && stage === "after-retirement") process.kill(process.pid, "SIGKILL");
        return value;
      };
      restoreAccountStore(${JSON.stringify(registry)}, ${JSON.stringify(witness)}, ${JSON.stringify(source)}, ${modelUid});
      process.exit(99);
    `;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      cwd: process.cwd(), env: process.env, encoding: "utf8", timeout: 15_000,
    });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    if (stage === "before-retirement") {
      expect(restoreMarkers()).toHaveLength(1);
      expect(() => AccountStore.readOnly(registry, witness, modelUid)).toThrow(AccountError);
      restore(source);
    } else {
      expect(restoreMarkers()).toHaveLength(0);
      store = new AccountStore(registry, witness, { modelUid });
    }
    expect(store!.policy()).toMatchObject({ enabled: false, ownerStop: true });
    expect(store!.accounts()).toMatchObject([{ state: "created", accountRef: "pretend-account" }]);
    expect(store!.events().filter(each => each.kind === "created")).toHaveLength(1);
  });
});
