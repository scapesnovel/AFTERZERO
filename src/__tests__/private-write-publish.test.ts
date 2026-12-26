/** AP1g.2 and AC1 round-one A: partial writes never become authoritative final names. */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { protectedFiles } from "../state/protected-files.js";
import { AccountVault } from "../accounts/secrets.js";
import { AccountStore, requestAccountStop } from "../accounts/store.js";
import { AutomaticStore, requestAutomaticStop } from "../own-wallet/auto-store.js";
const uid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "private-publish-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
function halfWrite() {
  vi.spyOn(fs, "writeFileSync").mockImplementationOnce(((fd: number, value: string | Buffer) => {
    const data = Buffer.from(value); fs.writeSync(fd, data, 0, Math.ceil(data.length / 2));
    throw new Error("pretend full disk");
  }) as unknown as typeof fs.writeFileSync);
}
it("account and wallet stop publication survive a half write without locking owner controls", () => {
  const accounts = path.join(root, "accounts"), aw = path.join(root, "aw");
  const payments = path.join(root, "payments"), pw = path.join(root, "pw");
  const a = new AccountStore(accounts, aw, { modelUid: uid, initialize: true });
  const p = new AutomaticStore(payments, pw, { modelUid: uid, initialize: { wallet: `0x${"1".repeat(40)}`, walletCreatedMs: 1_000 } });
  try {
    halfWrite(); expect(() => requestAccountStop(accounts)).toThrow(); expect(() => a.policy()).not.toThrow(); vi.restoreAllMocks();
    halfWrite(); expect(() => requestAutomaticStop(payments)).toThrow(); expect(() => p.policy()).not.toThrow(); vi.restoreAllMocks();
    requestAccountStop(accounts); requestAutomaticStop(payments);
    expect(a.policy().ownerStop).toBe(true); expect(p.policy().ownerStop).toBe(true);
  } finally { a.close(); p.close(); }
});
it("A: publishes by rename with one link and never calls link/unlink or overwrites an exclusive final name", () => {
  const files = protectedFiles(() => { throw new Error("fixed refusal"); });
  const final = path.join(root, "final"), rename = fs.renameSync.bind(fs);
  const links = vi.spyOn(fs, "linkSync");
  vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    expect(fs.existsSync(final)).toBe(false); expect(fs.statSync(from).nlink).toBe(1); rename(from, to);
    expect(fs.statSync(to).nlink).toBe(1);
  });
  files.privateWrite(final, "complete"); expect(links).not.toHaveBeenCalled();
  vi.restoreAllMocks(); expect(() => files.privateWrite(final, "replacement")).toThrow("fixed refusal");
  expect(fs.readFileSync(final, "utf8")).toBe("complete");
  expect(fs.readdirSync(root).filter(each => each.startsWith(".replace-"))).toEqual([]);
});
it("vault retry succeeds after partial write; opening as writer sweeps unpublished leftovers but status never sweeps", () => {
  const dir = path.join(root, "vault"), key = path.join(root, "key");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  let vault = new AccountVault(dir, key, { create: true }); const handle = randomUUID();
  halfWrite(); expect(() => vault.put(handle, "password", Buffer.from("pretend-password"))).toThrow(); vi.restoreAllMocks();
  expect(vault.has(handle)).toBe(false); vault.put(handle, "password", Buffer.from("pretend-password")); vault.close();
  const leftover = path.join(dir, `.replace-${randomUUID()}`); fs.writeFileSync(leftover, "partial", { mode: 0o600 });
  const reader = new AccountVault(dir, key, { readOnly: true }); expect(fs.existsSync(leftover)).toBe(true);
  expect(() => reader.shred(handle)).toThrow(); reader.close();
  vault = new AccountVault(dir, key); expect(fs.existsSync(leftover)).toBe(false);
  const value = vault.get(handle, "password"); expect(value.toString()).toBe("pretend-password"); value.fill(0); vault.close();
});
