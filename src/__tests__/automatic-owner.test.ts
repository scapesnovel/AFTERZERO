import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAutomaticControl, readAutomaticOwnerConfig, runAutomaticOwner, type AutomaticOwnerConfig } from "../own-wallet/auto-owner.js";
import { AUTOMATIC_LIMITS } from "../own-wallet/auto-policy.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { parseOwnWalletCommand, runOwnWalletCommand } from "../own-wallet/command.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";

const own = "0x1111111111111111111111111111111111111111";
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, configFile: string, config: AutomaticOwnerConfig, store: AutomaticStore | undefined;
function open(): AutomaticStore { return store = new AutomaticStore(config.protectedRoot, config.witness, { modelUid }); }
function close(): void { store?.close(); store = undefined; }
function save(value: unknown = config): void { fs.writeFileSync(configFile, JSON.stringify(value), { mode: 0o600 }); }
const control = async (...options: string[]) => {
  const parsed = parseAutomaticControl(options);
  if (!parsed) throw new Error("Bad test fixture");
  return runAutomaticOwner(parsed);
};
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-owner-"));
  const home = path.join(root, "owner-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  configFile = path.join(root, "private-config");
  config = { version: 1, modelUid, protectedRoot: path.join(root, "protected"), witness: path.join(root, "independent-witness"),
    stateDb: path.join(root, "model-state.db"), sealedWallet: path.join(root, "wallet.sealed"), keyFile: path.join(root, "operator.key") };
  save();
  store = new AutomaticStore(config.protectedRoot, config.witness, { modelUid, initialize: { wallet: own, walletCreatedMs: Date.now() - 1_000 } });
});
afterEach(() => {
  close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("strict owner-only automatic wallet grammar", () => {
  it.each(["status", "init", "enable", "stop", "run", "once", "sync", "notices"])("parses bounded %s form", kind => {
    expect(parseAutomaticControl([kind, configFile])).toEqual({ kind, config: configFile });
    expect(parseOwnWalletCommand(["auto", kind, configFile])).toEqual({ action: "--own-wallet", operation: "auto", control: { kind, config: configFile } });
  });
  it.each(["trust", "untrust"])("parses %s on a canonical job reference", kind => {
    expect(parseAutomaticControl([kind, configFile, "job:123"])).toEqual({ kind, config: configFile, job: "job:123" });
  });
  it("parses limits only as exact positive integer cents/wei/attempts", () => {
    expect(parseAutomaticControl(["limits", configFile, "5000", "10000", "20000", "123456", "5"])).toEqual({
      kind: "limits", config: configFile, paymentCents: 5000, ordinaryCents: 10000, trustedCents: 20000, feeBudgetWei: "123456", attemptLimit: 5,
    });
    expect(parseAutomaticControl(["notice-ack", configFile, "1"])).toEqual({ kind: "notice-ack", config: configFile, id: 1 });
    expect(parseAutomaticControl(["backup", configFile, "/private/backup"])).toEqual({ kind: "backup", config: configFile, file: "/private/backup" });
    expect(parseAutomaticControl(["restore", configFile, "/private/backup", "--latest-exclusive"])).toEqual({ kind: "restore", config: configFile, file: "/private/backup" });
  });
  it.each([
    [], ["status"], ["status", "relative"], ["status", "/a/../b"], ["status", "/"], ["status", "/a", "extra"],
    ["sign", "/a"], ["pay", "/a", "1"], ["enable", "/a", "--force"], ["trust", "/a"], ["trust", "/a", "job text"],
    ["untrust", "/a", "job\nname"], ["notice-ack", "/a", "0"], ["notice-ack", "/a", "1.1"], ["notice-ack", "/a", "1e2"],
    ["limits", "/a", "50.00", "10000", "20000", "1", "2"], ["limits", "/a", "5000", "10000", "20000", "1e8", "2"],
    ["limits", "/a", "5000", "10000", "20000", "1", "-1"], ["limits", "/a", "5000", "10000", "20000", "1"],
    ["backup", "/a", "relative"], ["restore", "/a", "/b"], ["restore", "/a", "/b", "--force"],
    ["restore", "/a", "/b", "--latest-exclusive", "extra"],
  ])("refuses malformed or authority-expanding input %#", (...options) => {
    expect(parseAutomaticControl(options)).toBeUndefined();
    expect(() => parseOwnWalletCommand(["auto", ...options])).toThrow(/Invalid wallet command/);
  });
});
describe("private config and safe control boundary", () => {
  it("reads only strict path metadata, never arbitrary signer settings", () => {
    expect(readAutomaticOwnerConfig(configFile)).toEqual(config);
    save({ ...config, trusted: true }); expect(() => readAutomaticOwnerConfig(configFile)).toThrow();
  });
  it.each(["relative", "/tmp/../secret", "/"])("refuses noncanonical config path %s", file => {
    expect(() => readAutomaticOwnerConfig(file)).toThrow();
  });
  it("refuses the model's own UID even if it owns a lookalike config", () => {
    save({ ...config, modelUid: process.getuid!() }); expect(() => readAutomaticOwnerConfig(configFile)).toThrow();
  });
  it("refuses permissive, symlinked or hard-linked config files", () => {
    fs.chmodSync(configFile, 0o644); expect(() => readAutomaticOwnerConfig(configFile)).toThrow(); fs.chmodSync(configFile, 0o600);
    const link = path.join(root, "config-link"); fs.symlinkSync(configFile, link); expect(() => readAutomaticOwnerConfig(link)).toThrow();
    fs.unlinkSync(link); fs.linkSync(configFile, link); expect(() => readAutomaticOwnerConfig(configFile)).toThrow();
  });
  it("reads status without a key, node or implicit model-state creation", async () => {
    close();
    const status = await control("status", configFile) as { automatic: { enabled: boolean }; releases: unknown[] };
    expect(status.automatic.enabled).toBe(false); expect(status.releases).toEqual([]);
    expect(fs.existsSync(config.stateDb)).toBe(false); expect(fs.existsSync(config.keyFile)).toBe(false);
  });
  it("sets owner-only lower limits and owner trust/revocation without model tools", async () => {
    close();
    await control("limits", configFile, "100", "200", "300", FEE_LIMIT_WEI.toString(), "1");
    await control("trust", configFile, "job");
    await control("enable", configFile);
    open();
    expect(store!.policy()).toMatchObject({ paymentCents: 100, ordinaryCents: 200, trustedCents: 300, enabled: true });
    close(); await control("stop", configFile); await control("untrust", configFile, "job");
    expect((await control("status", configFile) as { automatic: { stopped: boolean } }).automatic.stopped).toBe(true);
  });
  it("refuses raising the agreed maxima and still defaults off", async () => {
    close();
    await expect(control("limits", configFile, "5001", "10000", "20000", "1", "1")).rejects.toThrow(/stopped/);
    open(); expect(store!.policy()).toMatchObject({ enabled: false, ...AUTOMATIC_LIMITS });
  });
  it("lets an owner stop a busy writer but refuses concurrent control writes", async () => {
    store!.configure(AUTOMATIC_LIMITS, FEE_LIMIT_WEI.toString(), 1); store!.enable();
    await control("stop", configFile);
    expect(store!.policy()).toMatchObject({ enabled: false, stopped: true });
    await expect(control("enable", configFile)).rejects.toThrow(/stopped/);
  });
  it("redacts hostile config, path and low-level failure text through both command boundaries", async () => {
    close(); fs.writeFileSync(configFile, '{"password":"SECRET-DO-NOT-ECHO"');
    const results = await Promise.allSettled([control("status", configFile),
      runOwnWalletCommand(parseOwnWalletCommand(["auto", "status", configFile]))]);
    for (const result of results) {
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") {
        expect(result.reason.message).not.toContain("SECRET");
        expect(result.reason.message).not.toContain(configFile);
        expect(result.reason.message).not.toContain(root);
      }
    }
  });
  it("does not invent a node or use a key for missing/uninitialized history", async () => {
    close(); fs.unlinkSync(config.witness);
    await expect(control("once", configFile)).rejects.toThrow(/stopped/);
    expect(fs.existsSync(config.keyFile)).toBe(false); expect(fs.existsSync(config.stateDb)).toBe(false);
  });
});
