/** Independent protected history recovery, no chain connection/funds/secrets. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS } from "../own-wallet/auto-policy.js";
import { AutomaticStore, requestAutomaticStop, restoreAutomaticStore } from "../own-wallet/auto-store.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";

let root: string, home: string, source: string, witness: string, backup: string, store: AutomaticStore | undefined;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const own = "0x1111111111111111111111111111111111111111";
function reserve(name: string, amountCents = 5_000): number {
  return store!.reserve(store!.register({ source: "trusted", externalRef: name, groupRef: name, job: "job",
    to: "0x2222222222222222222222222222222222222222", amountCents, category: "operations", purpose: "service" })).id;
}
function close(): void { store?.close(); store = undefined; }
function open(): void { store = new AutomaticStore(source, witness, { modelUid }); }
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-recovery-"));
  home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  source = path.join(root, "protected"); witness = path.join(root, "current-witness"); backup = path.join(root, "protected-backup.db");
  store = new AutomaticStore(source, witness, { modelUid, initialize: { wallet: own, walletCreatedMs: Date.now() - 1_000 } });
});
afterEach(() => { close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
describe("automatic payment independent backup and exclusive restore", () => {
  it("backs up only while stopped, durably and privately with an integrity manifest", async () => {
    store!.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 10n).toString(), 10); store!.enable();
    await expect(store!.backup(backup)).rejects.toThrow();
    store!.stop(); await store!.backup(backup);
    expect(fs.statSync(backup).mode & 0o077).toBe(0);
    expect(fs.statSync(backup + ".manifest").mode & 0o077).toBe(0);
    expect(JSON.parse(fs.readFileSync(backup + ".manifest", "utf8"))).toMatchObject({ format: 1 });
  });
  it("restores current protected state stopped into a new directory, retaining spend and notices", async () => {
    store!.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 10n).toString(), 10); store!.enable(); store!.trust("job", true);
    const id = reserve("one"); store!.beginSigning(id, 1);
    store!.commitSigned(id, { nonce: 0, txHash: `0x${"1".repeat(64)}`, raw: "0x0200" });
    store!.stop(); const notices = store!.notices(); await store!.backup(backup); close();
    source = path.join(root, "restored");
    store = restoreAutomaticStore(source, witness, backup, modelUid);
    expect(store.policy()).toMatchObject({ enabled: false, stopped: true });
    expect(store.release(id).signed?.raw).toBe("0x0200"); expect(store.notices()).toEqual(notices);
    store.trust("job", false); store.enable(); reserve("two"); expect(() => reserve("three", 1)).toThrow();
  });
  it("refuses a stale backup against a separately retained newer witness", async () => {
    await store!.backup(backup);
    store!.trust("new-job", true); close();
    expect(() => restoreAutomaticStore(path.join(root, "stale"), witness, backup, modelUid)).toThrow();
    expect(fs.existsSync(path.join(root, "stale"))).toBe(false);
  });
  it("includes a busy-service stop latch in the backed-up policy, not only its old DB flags", async () => {
    store!.configure(AUTOMATIC_LIMITS, FEE_LIMIT_WEI.toString(), 1); store!.enable();
    requestAutomaticStop(source); await store!.backup(backup); close();
    source = path.join(root, "restored-latch"); store = restoreAutomaticStore(source, witness, backup, modelUid);
    expect(store.policy()).toMatchObject({ enabled: false, stopped: true });
  });
  it("never creates missing witness/history as part of restore", async () => {
    await store!.backup(backup); close(); fs.unlinkSync(witness);
    expect(() => restoreAutomaticStore(path.join(root, "missing"), witness, backup, modelUid)).toThrow();
    expect(fs.existsSync(witness)).toBe(false);
  });
  it("never overwrites an existing directory, backup or manifest", async () => {
    await store!.backup(backup);
    await expect(store!.backup(backup)).rejects.toThrow();
    close(); expect(() => restoreAutomaticStore(source, witness, backup, modelUid)).toThrow();
  });
  it("refuses changed backup bytes even if SQLite might still open", async () => {
    await store!.backup(backup); close();
    fs.appendFileSync(backup, Buffer.from("changed"));
    expect(() => restoreAutomaticStore(path.join(root, "changed"), witness, backup, modelUid)).toThrow();
  });
  it("refuses a changed or missing manifest", async () => {
    await store!.backup(backup); close();
    fs.writeFileSync(backup + ".manifest", "{}");
    expect(() => restoreAutomaticStore(path.join(root, "changed"), witness, backup, modelUid)).toThrow();
    fs.unlinkSync(backup + ".manifest");
    expect(() => restoreAutomaticStore(path.join(root, "missing"), witness, backup, modelUid)).toThrow();
  });
  it("refuses permissive or linked backup material", async () => {
    await store!.backup(backup); close();
    fs.chmodSync(backup, 0o644);
    expect(() => restoreAutomaticStore(path.join(root, "open"), witness, backup, modelUid)).toThrow();
    fs.chmodSync(backup, 0o600); const link = path.join(root, "backup-link"); fs.linkSync(backup, link);
    expect(() => restoreAutomaticStore(path.join(root, "linked"), witness, backup, modelUid)).toThrow();
  });
  it("refuses a second live writer even through another restored directory with the same witness", async () => {
    await store!.backup(backup);
    expect(() => restoreAutomaticStore(path.join(root, "fork"), witness, backup, modelUid)).toThrow();
    expect(store!.policy().enabled).toBe(false);
  });
  it("refuses an existing protected store that conflicts with the independently current witness", async () => {
    await store!.backup(backup); close();
    fs.writeFileSync(witness, "{}");
    expect(() => new AutomaticStore(source, witness, { modelUid })).toThrow();
    expect(() => restoreAutomaticStore(path.join(root, "restored"), witness, backup, modelUid)).toThrow();
  });
  it("does not include a key, model checkpoint, or derived chain view in the protected snapshot", async () => {
    await store!.backup(backup);
    const content = fs.readFileSync(backup);
    expect(content.includes(Buffer.from("privateKey"))).toBe(false);
    expect(content.includes(Buffer.from("local_turns"))).toBe(false);
    expect(content.includes(Buffer.from("wallet_transfers"))).toBe(false);
    expect(fs.readdirSync(root).filter(each => each.startsWith("protected-backup"))).toEqual(["protected-backup.db", "protected-backup.db.manifest"]);
  });
  it("withholds if a DB commit survived but the independent witness write did not", () => {
    const before = fs.readFileSync(witness); store!.trust("job", true);
    fs.writeFileSync(witness, before); // Power-loss boundary between DB and witness commit.
    expect(() => store!.policy()).toThrow(); close();
    expect(() => new AutomaticStore(source, witness, { modelUid })).toThrow();
  });
  it("rejects backing up into model state, a checkout or the authoritative directory", async () => {
    fs.mkdirSync(path.join(home, ".afterzero"), { mode: 0o700 });
    await expect(store!.backup(path.join(home, ".afterzero", "backup"))).rejects.toThrow();
    await expect(store!.backup(path.join(source, "backup"))).rejects.toThrow();
    const git = path.join(root, "checkout"); fs.mkdirSync(git, { mode: 0o700 }); fs.mkdirSync(path.join(git, ".git"));
    await expect(store!.backup(path.join(git, "backup"))).rejects.toThrow();
  });
  it("preserves unsigned eligibility and owner stop across backup/restart without refilling", async () => {
    store!.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 10n).toString(), 10); store!.enable();
    reserve("one"); reserve("two"); store!.stop(); await store!.backup(backup); close();
    source = path.join(root, "restored"); store = restoreAutomaticStore(source, witness, backup, modelUid);
    expect(() => reserve("three", 1)).toThrow(); store.enable(); expect(() => reserve("three", 1)).toThrow();
    close(); open(); expect(() => reserve("three", 1)).toThrow();
  });
});
