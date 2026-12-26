/** Deterministic inode-replacement boundaries; disposable state, no live wallet. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutomaticStore } from "../own-wallet/auto-store.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
let root: string, witness: string, writer: AutomaticStore, reader: AutomaticStore;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-private-read-"));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const store = path.join(root, "store"); witness = path.join(root, "witness");
  writer = new AutomaticStore(store, witness, { modelUid,
    initialize: { wallet: "0x1111111111111111111111111111111111111111", walletCreatedMs: Date.now() - 1_000 } });
  reader = AutomaticStore.readOnly(store, witness, modelUid);
});
afterEach(() => {
  vi.restoreAllMocks(); reader?.close(); writer?.close(); vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

type Defect = "unlinked" | "linked" | "owner" | "mode" | "type" | "large";
function changed(stat: fs.Stats, defects: readonly Defect[]): fs.Stats {
  const copy = Object.assign(Object.create(Object.getPrototypeOf(stat)), stat) as fs.Stats;
  for (const defect of defects) {
    if (defect === "unlinked") copy.nlink = 0;
    if (defect === "linked") copy.nlink = 2;
    if (defect === "owner") copy.uid = modelUid;
    if (defect === "mode") copy.mode |= 0o004;
    if (defect === "type") copy.isFile = () => false;
    if (defect === "large") copy.size = 4_097;
  }
  return copy;
}
/** Only the witness is affected; the real store and SQLite remain operational. */
function intercept(where: "named" | "opened", defects: (attempt: number) => readonly Defect[]) {
  const lstat = fs.lstatSync.bind(fs), open = fs.openSync.bind(fs), fstat = fs.fstatSync.bind(fs), close = fs.closeSync.bind(fs);
  const witnessFds = new Set<number>();
  let attempts = 0, opens = 0, closes = 0;
  const wait = vi.spyOn(Atomics, "wait").mockReturnValue("timed-out");
  vi.spyOn(fs, "openSync").mockImplementation((file, flags, mode) => {
    const fd = open(file, flags, mode);
    if (String(file) === witness) { witnessFds.add(fd); opens++; }
    return fd;
  });
  vi.spyOn(fs, "closeSync").mockImplementation(fd => {
    if (witnessFds.delete(fd)) closes++;
    return close(fd);
  });
  vi.spyOn(fs, "lstatSync").mockImplementation(((file: fs.PathLike) => {
    const stat = lstat(file);
    return where === "named" && String(file) === witness ? changed(stat, defects(++attempts)) : stat;
  }) as typeof fs.lstatSync);
  vi.spyOn(fs, "fstatSync").mockImplementation(((fd: number) => {
    const stat = fstat(fd);
    return where === "opened" && witnessFds.has(fd) ? changed(stat, defects(++attempts)) : stat;
  }) as typeof fs.fstatSync);
  return { wait, counts: () => ({ attempts, opens, closes, outstanding: witnessFds.size }) };
}

describe.each(["named", "opened"] as const)("%s witness inode", where => {
  it("retries one unlinked inode, then rechecks and reads the current name", () => {
    const hooks = intercept(where, n => n === 1 ? ["unlinked"] : []);
    expect(() => reader.policy()).not.toThrow();
    expect(hooks.counts().attempts).toBe(2);
    expect(hooks.wait).toHaveBeenCalledTimes(1);
    expect(hooks.wait.mock.calls[0].slice(1)).toEqual([0, 0, 2]);
    expect(hooks.counts().outstanding).toBe(0);
    expect(hooks.counts().closes).toBe(hooks.counts().opens);
  });
  it("accepts a good inode on the fourth and final attempt", () => {
    const hooks = intercept(where, n => n < 4 ? ["unlinked"] : []);
    expect(() => reader.policy()).not.toThrow();
    expect(hooks.counts().attempts).toBe(4);
    expect(hooks.wait).toHaveBeenCalledTimes(3);
  });
  it("refuses after four unlinked observations without a fifth open or wait", () => {
    const hooks = intercept(where, () => ["unlinked"]);
    expect(() => reader.policy()).toThrow();
    expect(hooks.counts().attempts).toBe(4);
    expect(hooks.wait).toHaveBeenCalledTimes(3);
    expect(hooks.counts().outstanding).toBe(0);
    expect(hooks.counts().opens).toBe(where === "named" ? 0 : 4);
  });
  it.each(["linked", "owner", "mode", "type", "large"] as const)("refuses %s immediately", defect => {
    const hooks = intercept(where, () => [defect]);
    expect(() => reader.policy()).toThrow();
    expect(hooks.counts().attempts).toBe(1);
    expect(hooks.wait).not.toHaveBeenCalled();
    expect(hooks.counts().outstanding).toBe(0);
  });
  it.each(["owner", "mode", "type", "large"] as const)("never retries zero links with invalid %s", defect => {
    const hooks = intercept(where, () => ["unlinked", defect]);
    expect(() => reader.policy()).toThrow();
    expect(hooks.counts().attempts).toBe(1);
    expect(hooks.wait).not.toHaveBeenCalled();
  });
  it("reruns every safety check after an unlink rather than trusting the old inode", () => {
    const hooks = intercept(where, n => n === 1 ? ["unlinked"] : ["mode"]);
    expect(() => reader.policy()).toThrow();
    expect(hooks.counts().attempts).toBe(2);
    expect(hooks.wait).toHaveBeenCalledTimes(1);
    expect(hooks.counts().outstanding).toBe(0);
  });
});
