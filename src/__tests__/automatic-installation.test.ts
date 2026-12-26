/** Payment installation recovery: disposable histories only, no signer/node/funds. */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomaticPaymentError } from "../own-wallet/auto-policy.js";
import {
  AutomaticStore, requestAutomaticStop, restoreAutomaticStore, submitObligation, submitOwnerAnswer,
} from "../own-wallet/auto-store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const initialize = { wallet: `0x${"1".repeat(40)}`, walletCreatedMs: 1_000 };
let base: string, root: string, witness: string, store: AutomaticStore | undefined;
const init = () => store = new AutomaticStore(root, witness, { modelUid, initialize });
const close = () => { store?.close(); store = undefined; };
const marker = () => root + ".installing";
function raw(change: (db: Database.Database) => void): void {
  const db = new Database(path.join(root, "releaser.db"));
  try { change(db); } finally { db.close(); }
}
function unfinished(): void {
  const remove = fs.rmdirSync.bind(fs);
  const spy = vi.spyOn(fs, "rmdirSync").mockImplementation((...args) => {
    if (String(args[0]) === marker()) throw new Error("pretend loss before marker retirement");
    return remove(...args);
  });
  expect(() => init()).toThrow(AutomaticPaymentError); spy.mockRestore();
  expect(fs.existsSync(marker())).toBe(true);
}
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-installation-"));
  const home = path.join(base, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  root = path.join(base, "protected"); witness = path.join(base, "witness");
});
afterEach(() => {
  vi.restoreAllMocks();
  try { close(); } catch { /* Negative tests may remove witness/history. */ }
  vi.unstubAllEnvs(); fs.rmSync(base, { recursive: true, force: true });
});
describe("marked pristine payment init only", () => {
  it("makes the marker durable before root creation and retries a root-creation interruption", () => {
    const mkdir = fs.mkdirSync.bind(fs);
    const spy = vi.spyOn(fs, "mkdirSync").mockImplementation((...args) => {
      if (String(args[0]) === root) {
        expect(fs.statSync(marker()).isDirectory()).toBe(true);
        throw new Error("pretend crash before root");
      }
      return mkdir(...args);
    });
    expect(() => init()).toThrow(); spy.mockRestore();
    expect(fs.existsSync(root)).toBe(false); init();
    expect(fs.existsSync(marker())).toBe(false);
  });
  it("retries completed witness publication without changing its history or persistent lock inode", () => {
    unfinished();
    const head = fs.readFileSync(witness, "utf8"), inode = fs.statSync(path.join(root, "writer.lock.db")).ino;
    init(); expect(fs.readFileSync(witness, "utf8")).toBe(head);
    expect(fs.statSync(path.join(root, "writer.lock.db")).ino).toBe(inode);
    expect(store!.policy()).toMatchObject({ enabled: false, stopped: true });
  });
  it("withholds every normal open and intake while the marker exists", () => {
    unfinished();
    expect(() => new AutomaticStore(root, witness, { modelUid, repairWitness: true })).toThrow();
    expect(() => AutomaticStore.readOnly(root, witness, modelUid)).toThrow();
    expect(() => requestAutomaticStop(root)).toThrow();
    expect(() => submitOwnerAnswer(root, { kind: "cancel", id: 1 })).toThrow();
    expect(() => submitObligation(root, { source: "trusted", externalRef: "one", groupRef: "one", job: "job",
      to: `0x${"2".repeat(40)}`, amountCents: 1, category: "operations", purpose: "service" })).toThrow();
    expect(fs.existsSync(path.join(root, "inbox"))).toBe(false);
    expect(fs.existsSync(path.join(root, "owner-answers"))).toBe(false);
    init();
  });
  it("never initializes unmarked history whose witness disappeared", () => {
    init(); close(); fs.unlinkSync(witness);
    expect(() => init()).toThrow(); expect(fs.existsSync(marker())).toBe(false);
    expect(fs.existsSync(witness)).toBe(false);
  });
  it.each([
    ["generation", "UPDATE meta SET generation=generation+1"],
    ["revision", "UPDATE meta SET revision=revision+1"],
    ["enabled", "UPDATE meta SET enabled=1"],
    ["stop", "UPDATE meta SET stopped=0"],
    ["fault", "UPDATE meta SET fault=1"],
    ["budget", "UPDATE meta SET feeBudgetWei='1',attemptLimit=1"],
    ["limits", "UPDATE meta SET paymentCents=1"],
    ["wallet", `UPDATE meta SET wallet='0x${"2".repeat(40)}'`],
    ["created", "UPDATE meta SET walletCreatedMs=2"],
    ["history", "INSERT INTO trusted_jobs VALUES ('job',1)"],
    ["unknown schema", "CREATE TABLE unknown (id INTEGER)"],
  ])("never takes %s as pristine even with a forged marker and missing witness", (_name, sql) => {
    init(); close(); fs.mkdirSync(marker(), { mode: 0o700 }); fs.unlinkSync(witness); raw(db => db.exec(sql));
    const before = fs.readFileSync(path.join(root, "releaser.db"));
    expect(() => init()).toThrow(AutomaticPaymentError);
    expect(fs.readFileSync(path.join(root, "releaser.db"))).toEqual(before);
    expect(fs.existsSync(witness)).toBe(false);
  });
  it("does not erase unknown files or accept different wallet/UID on retry", () => {
    unfinished();
    expect(() => new AutomaticStore(root, witness, { modelUid, initialize: { ...initialize, walletCreatedMs: 2 } })).toThrow();
    const unknown = path.join(root, "unknown"); fs.writeFileSync(unknown, "", { mode: 0o600 });
    expect(() => init()).toThrow(); expect(fs.existsSync(unknown)).toBe(true);
    fs.unlinkSync(unknown); init();
  });
  it("sweeps only valid lock-note temporaries under both persistent locks", () => {
    unfinished();
    const temporary = path.join(root, `.witness-${randomUUID()}`); fs.writeFileSync(temporary, "partial", { mode: 0o600 });
    const lock = new Database(witness + ".writer-lock.db"); lock.pragma("locking_mode=EXCLUSIVE"); lock.exec("BEGIN EXCLUSIVE");
    try { expect(() => init()).toThrow(); expect(fs.existsSync(temporary)).toBe(true); } finally { lock.close(); }
    init(); expect(fs.existsSync(temporary)).toBe(false);
  });
  it.each(["linked", "permissive", "malformed"])("never sweeps %s temporary material", kind => {
    unfinished();
    const temporary = path.join(root, kind === "malformed" ? ".witness-not-a-uuid" : `.witness-${randomUUID()}`);
    fs.writeFileSync(temporary, "partial", { mode: 0o600 });
    if (kind === "linked") fs.linkSync(temporary, path.join(base, "linked"));
    if (kind === "permissive") fs.chmodSync(temporary, 0o644);
    expect(() => init()).toThrow(); expect(fs.existsSync(temporary)).toBe(true);
  });
  it.each(["marker", "root", "witness", "retire"])("survives actual SIGKILL after %s publication", boundary => {
    const module = fileURLToPath(new URL("../own-wallet/auto-store.ts", import.meta.url));
    const script = path.join(base, "kill-init.mjs");
    fs.writeFileSync(script, `
      import fs from "node:fs";
      import { AutomaticStore } from ${JSON.stringify(module)};
      const root=${JSON.stringify(root)}, witness=${JSON.stringify(witness)}, boundary=${JSON.stringify(boundary)};
      const kill=()=>process.kill(process.pid,"SIGKILL");
      const mkdir=fs.mkdirSync.bind(fs), rename=fs.renameSync.bind(fs), rmdir=fs.rmdirSync.bind(fs);
      fs.mkdirSync=(...a)=>{const r=mkdir(...a); if((boundary==="marker"&&a[0]===root+".installing")||(boundary==="root"&&a[0]===root))kill();return r;};
      fs.renameSync=(...a)=>{const r=rename(...a);if(boundary==="witness"&&a[1]===witness)kill();return r;};
      fs.rmdirSync=(...a)=>{if(boundary==="retire"&&a[0]===root+".installing")kill();return rmdir(...a);};
      new AutomaticStore(root,witness,{modelUid:${modelUid},initialize:${JSON.stringify(initialize)}}).close();
    `, { mode: 0o600 });
    const child = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: process.cwd(), encoding: "utf8" });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    expect(fs.existsSync(marker())).toBe(true); init();
    expect(store!.policy()).toMatchObject({ enabled: false, stopped: true });
  });
});
describe("source-bound interrupted automatic restore", () => {
  async function backup(): Promise<string> {
    init(); store!.trust("job", true);
    const file = path.join(base, "backup.db"); await store!.backup(file); close();
    root = path.join(base, "restored"); return file;
  }
  it("retries a forced partial copy, retains trusted history and is stopped", async () => {
    const file = await backup(), copy = fs.copyFileSync.bind(fs);
    const spy = vi.spyOn(fs, "copyFileSync").mockImplementation((...args) => {
      if (String(args[0]) === file) {
        fs.writeFileSync(args[1], fs.readFileSync(file).subarray(0, 1024), { mode: 0o600 });
        throw new Error("pretend crash during copy");
      }
      return copy(...args);
    });
    expect(() => restoreAutomaticStore(root, witness, file, modelUid)).toThrow(); spy.mockRestore();
    store = restoreAutomaticStore(root, witness, file, modelUid);
    expect(store.policy()).toMatchObject({ stopped: true, enabled: false });
    raw(db => expect(db.prepare("SELECT trusted FROM trusted_jobs WHERE job='job'").pluck().get()).toBe(1));
  });
  it("blocks opens while marked, refuses a different source, and retries before marker retirement", async () => {
    const file = await backup(), rmdir = fs.rmdirSync.bind(fs);
    const spy = vi.spyOn(fs, "rmdirSync").mockImplementation((...args) => {
      if (String(args[0]).startsWith(root + ".restoring-")) throw new Error("pretend crash");
      return rmdir(...args);
    });
    expect(() => restoreAutomaticStore(root, witness, file, modelUid)).toThrow(); spy.mockRestore();
    expect(() => AutomaticStore.readOnly(root, witness, modelUid)).toThrow();
    expect(() => new AutomaticStore(root, witness, { modelUid })).toThrow();
    expect(() => requestAutomaticStop(root)).toThrow();
    const other = path.join(base, "other.db"); fs.copyFileSync(file, other); fs.chmodSync(other, 0o600);
    fs.copyFileSync(file + ".manifest", other + ".manifest"); fs.chmodSync(other + ".manifest", 0o600);
    expect(() => restoreAutomaticStore(root, witness, other, modelUid)).toThrow();
    store = restoreAutomaticStore(root, witness, file, modelUid);
  });
  it("never replaces modified destination history, even if its source marker is forged back", async () => {
    const file = await backup(), rmdir = fs.rmdirSync.bind(fs);
    let retired = "";
    const spy = vi.spyOn(fs, "rmdirSync").mockImplementation((...args) => {
      if (String(args[0]).startsWith(root + ".restoring-")) retired = String(args[0]);
      return rmdir(...args);
    });
    store = restoreAutomaticStore(root, witness, file, modelUid); spy.mockRestore();
    store.trust("used", true); close(); fs.mkdirSync(retired, { mode: 0o700 });
    expect(() => restoreAutomaticStore(root, witness, file, modelUid)).toThrow();
    raw(db => expect(db.prepare("SELECT trusted FROM trusted_jobs WHERE job='used'").pluck().get()).toBe(1));
  });
  it.each(["marker", "root", "copy", "rename", "stop", "retire", "retired"])(
    "survives actual SIGKILL at restore %s without losing protected history", async boundary => {
      const file = await backup(), module = fileURLToPath(new URL("../own-wallet/auto-store.ts", import.meta.url));
      const script = path.join(base, "kill-restore.mjs");
      fs.writeFileSync(script, `
        import fs from "node:fs";
        import { restoreAutomaticStore } from ${JSON.stringify(module)};
        const root=${JSON.stringify(root)}, backup=${JSON.stringify(file)}, boundary=${JSON.stringify(boundary)};
        const kill=()=>process.kill(process.pid,"SIGKILL");
        const mkdir=fs.mkdirSync.bind(fs), copy=fs.copyFileSync.bind(fs), rename=fs.renameSync.bind(fs);
        const write=fs.writeSync.bind(fs), rmdir=fs.rmdirSync.bind(fs);
        fs.mkdirSync=(...a)=>{const r=mkdir(...a);if((boundary==="marker"&&String(a[0]).startsWith(root+".restoring-"))||(boundary==="root"&&a[0]===root))kill();return r;};
        fs.copyFileSync=(...a)=>{if(boundary==="copy"&&a[0]===backup){fs.writeFileSync(a[1],fs.readFileSync(backup).subarray(0,1024),{mode:0o600});kill();}return copy(...a);};
        fs.renameSync=(...a)=>{const r=rename(...a);if(boundary==="rename"&&a[1]===root+"/releaser.db")kill();return r;};
        fs.writeSync=(...a)=>{const r=write(...a);if(boundary==="stop"&&Buffer.isBuffer(a[1])&&a[1].toString()==="stop\\n")kill();return r;};
        fs.rmdirSync=(...a)=>{if(String(a[0]).startsWith(root+".restoring-")){if(boundary==="retire")kill();const r=rmdir(...a);if(boundary==="retired")kill();return r;}return rmdir(...a);};
        restoreAutomaticStore(root,${JSON.stringify(witness)},backup,${modelUid}).close();
      `, { mode: 0o600 });
      const child = spawnSync(process.execPath, ["--import", "tsx", script], { cwd: process.cwd(), encoding: "utf8" });
      expect(child.signal, child.stderr).toBe("SIGKILL");
      store = boundary === "retired" ? new AutomaticStore(root, witness, { modelUid })
        : restoreAutomaticStore(root, witness, file, modelUid);
      expect(store.policy()).toMatchObject({ enabled: false, stopped: true });
      raw(db => expect(db.prepare("SELECT trusted FROM trusted_jobs WHERE job='job'").pluck().get()).toBe(1));
    },
  );
});
