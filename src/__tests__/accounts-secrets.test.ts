/** AC1b: the sealed credential vault. Disposable keys and directories only. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountError } from "../accounts/policy.js";
import { AccountVault, newPassword } from "../accounts/secrets.js";

let root: string, dir: string, keyFile: string, vault: AccountVault;
const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
const writeKey = (file: string) => fs.writeFileSync(file, randomBytes(32), { mode: 0o600 });
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-vault-"));
  const home = path.join(root, "service-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  dir = path.join(root, "vault"); keyFile = path.join(root, "vault.key"); writeKey(keyFile);
  vault = new AccountVault(dir, keyFile, { create: true });
});
afterEach(() => { vault?.close(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("sealed account secrets", () => {
  it("keeps each secret sealed in its own private file and returns it only for the same handle and kind", () => {
    const password = newPassword();
    vault.put(A, "password", password);
    const file = path.join(dir, `${A}.sealed`);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.readFileSync(file).includes(password)).toBe(false);
    expect(vault.get(A, "password").equals(password)).toBe(true);
    expect(() => vault.get(A, "token")).toThrow(AccountError);
    fs.copyFileSync(file, path.join(dir, `${B}.sealed`));
    expect(() => vault.get(B, "password")).toThrow(AccountError);
    expect(vault.handles()).toEqual([A, B]);
  });
  it("refuses tampering, a different key, a second write to a handle and malformed handles", () => {
    vault.put(A, "token", Buffer.from("provider-token"));
    expect(() => vault.put(A, "token", Buffer.from("again"))).toThrow(AccountError);
    const file = path.join(dir, `${A}.sealed`);
    const data = fs.readFileSync(file); data[data.length - 1] ^= 1; fs.writeFileSync(file, data);
    expect(() => vault.get(A, "token")).toThrow(AccountError);
    vault.put(B, "token", Buffer.from("provider-token"));
    const other = path.join(root, "other.key"); writeKey(other);
    const stranger = new AccountVault(dir, other);
    expect(() => stranger.get(B, "token")).toThrow(AccountError);
    stranger.close();
    for (const handle of ["../escape", "", "AAAAAAAA-1111-4111-8111-111111111111"]) expect(() => vault.has(handle)).toThrow(AccountError);
    expect(() => vault.put("33333333-3333-4333-8333-333333333333", "password", Buffer.alloc(0))).toThrow(AccountError);
  });
  it("shreds secrets and refuses loose permissions on the vault, its files or the key", () => {
    vault.put(A, "password", newPassword());
    vault.shred(A); vault.shred(A);
    expect(vault.handles()).toEqual([]);
    vault.put(B, "password", newPassword());
    fs.chmodSync(path.join(dir, `${B}.sealed`), 0o644);
    expect(() => vault.get(B, "password")).toThrow(AccountError);
    vault.close();
    fs.chmodSync(dir, 0o750);
    expect(() => new AccountVault(dir, keyFile)).toThrow(AccountError);
    fs.chmodSync(dir, 0o700); fs.chmodSync(keyFile, 0o640);
    expect(() => new AccountVault(dir, keyFile)).toThrow(AccountError);
    fs.chmodSync(keyFile, 0o600);
    expect(() => new AccountVault(path.join(root, "missing"), keyFile)).toThrow(AccountError);
    vault = new AccountVault(dir, keyFile);
  });
  it("never puts a path, key or value in its errors, and generates random passwords only", () => {
    const password = newPassword();
    vault.put(A, "password", password);
    let text = "";
    try { vault.get(A, "token"); } catch (error) { text = String((error as Error).message); }
    expect(text).toBe("Account creation is withheld. Check the protected owner status; nothing was sent.");
    expect(text).not.toContain(root);
    expect(password.length).toBe(32);
    expect(newPassword().equals(password)).toBe(false);
  });
});
