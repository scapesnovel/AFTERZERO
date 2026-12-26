/** Strictly named unpublished lock notes can be retired only under both installation locks. */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountStore, restoreAccountStore } from "../accounts/store.js";
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, store: AccountStore | undefined;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-install-temp-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
});
afterEach(() => { vi.restoreAllMocks(); store?.close(); store = undefined; vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it("checks protection on a temporary before allowing init recovery and retires only the exact name pattern", () => {
  const registry = path.join(root, "registry"), witness = path.join(root, "witness");
  expect(() => new AccountStore(registry, witness, { modelUid, initialize: true,
    prepareInstallation: () => { throw new Error("crash"); } })).toThrow();
  const temporary = path.join(registry, `.replace-${randomUUID()}`);
  fs.writeFileSync(temporary, "partial", { mode: 0o640 });
  expect(() => new AccountStore(registry, witness, { modelUid, initialize: true })).toThrow();
  expect(fs.existsSync(temporary)).toBe(true);
  fs.chmodSync(temporary, 0o600);
  const unknown = path.join(registry, ".replace-not-a-uuid"); fs.writeFileSync(unknown, "keep", { mode: 0o600 });
  expect(() => new AccountStore(registry, witness, { modelUid, initialize: true })).toThrow();
  expect(fs.existsSync(temporary)).toBe(true); expect(fs.existsSync(unknown)).toBe(true);
  fs.unlinkSync(unknown);
  store = new AccountStore(registry, witness, { modelUid, initialize: true });
  expect(fs.existsSync(temporary)).toBe(false); expect(store.policy().enabled).toBe(false);
});
it("retries restore after a killed root lock-note publication without resetting the copied history", async () => {
  const original = path.join(root, "original"), witness = path.join(root, "witness"), backup = path.join(root, "backup.db");
  store = new AccountStore(original, witness, { modelUid, initialize: true }); await store.backup(backup); store.close(); store = undefined;
  const restored = path.join(root, "restored"), target = path.join(restored, "writer.lock");
  const rename = fs.renameSync.bind(fs), rm = fs.rmSync.bind(fs); let killed = false;
  vi.spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
    if (!killed && String(to) === target) { killed = true; throw new Error("crash"); } return rename(from, to);
  }) as typeof fs.renameSync);
  vi.spyOn(fs, "rmSync").mockImplementation(((file: fs.PathLike, options?: fs.RmOptions) => {
    if (killed && path.basename(String(file)).startsWith(".replace-")) return; return rm(file, options);
  }) as typeof fs.rmSync);
  expect(() => restoreAccountStore(restored, witness, backup, modelUid)).toThrow(); expect(killed).toBe(true);
  vi.restoreAllMocks();
  expect(fs.readdirSync(restored).some(name => name.startsWith(".replace-"))).toBe(true);
  store = restoreAccountStore(restored, witness, backup, modelUid);
  expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true });
  expect(store.accounts()).toEqual([]); expect(store.events()).toEqual([]);
  expect(fs.readdirSync(restored).some(name => name.startsWith(".replace-"))).toBe(false);
});
