/** AP1g.1/AC1: reproduce a real atomic witness replacement between open and descriptor checks. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountStore } from "../accounts/store.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
import { protectedFiles } from "../state/protected-files.js";

const uid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "private-read-races-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
function replaceWhenChecked(file: string, always = false) {
  const open = fs.openSync.bind(fs), fstat = fs.fstatSync.bind(fs);
  let target = -1, replacements = 0;
  vi.spyOn(fs, "openSync").mockImplementation(((name: fs.PathLike, flags: string | number, mode?: fs.Mode) => {
    const fd = open(name, flags, mode);
    if (String(name) === file) target = fd;
    return fd;
  }) as typeof fs.openSync);
  vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number, options?: fs.StatOptions) => {
    if (fd === target && (always || replacements === 0)) {
      target = -1;
      const next = path.join(root, `replacement-${++replacements}`);
      fs.copyFileSync(file, next); fs.chmodSync(next, 0o600); fs.renameSync(next, file);
    }
    return fstat(fd, options);
  }) as typeof fs.fstatSync);
  return () => replacements;
}
it("account status reopens a witness unlinked after open without accepting an unchecked inode", () => {
  const registry = path.join(root, "accounts"), witness = path.join(root, "account-witness");
  const writer = new AccountStore(registry, witness, { modelUid: uid, initialize: true });
  try {
    const replaced = replaceWhenChecked(witness);
    const reader = AccountStore.readOnly(registry, witness, uid);
    try { expect(reader.policy().enabled).toBe(false); expect(replaced()).toBe(1); } finally { reader.close(); }
  } finally { writer.close(); }
});
it("wallet status reopens the same race instead of failing a healthy running service", () => {
  const registry = path.join(root, "wallet"), witness = path.join(root, "wallet-witness");
  const writer = new AutomaticStore(registry, witness, { modelUid: uid,
    initialize: { wallet: `0x${"1".repeat(40)}`, walletCreatedMs: 1_000 } });
  try {
    const replaced = replaceWhenChecked(witness);
    const reader = AutomaticStore.readOnly(registry, witness, uid);
    try { expect(reader.binding().walletCreatedMs).toBe(1_000); expect(replaced()).toBe(1); } finally { reader.close(); }
  } finally { writer.close(); }
});
it("retries no more than four replacements and never treats a hard link as a replacement", () => {
  const file = path.join(root, "private"); fs.writeFileSync(file, "safe", { mode: 0o600 });
  const files = protectedFiles(() => { throw new Error("fixed refusal"); });
  const replaced = replaceWhenChecked(file, true);
  expect(() => files.readText(file)).toThrow("fixed refusal"); expect(replaced()).toBe(4);
  vi.restoreAllMocks();
  fs.linkSync(file, path.join(root, "second-name"));
  expect(() => files.readText(file)).toThrow("fixed refusal");
});
it("wallet status still refuses a multiply-linked witness", () => {
  const registry = path.join(root, "wallet"), witness = path.join(root, "wallet-witness");
  const writer = new AutomaticStore(registry, witness, { modelUid: uid,
    initialize: { wallet: `0x${"1".repeat(40)}`, walletCreatedMs: 1_000 } });
  try {
    fs.linkSync(witness, path.join(root, "alias"));
    expect(() => AutomaticStore.readOnly(registry, witness, uid)).toThrow();
  } finally { writer.close(); }
});
