/** Deterministic named-inode side of atomic witness replacement; no timing-dependent soak. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { protectedFiles } from "../state/protected-files.js";
let root: string, file: string;
const files = protectedFiles(() => { throw new Error("fixed refusal"); });
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "account-named-race-")); file = path.join(root, "witness");
  fs.writeFileSync(file, "safe", { mode: 0o600 });
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
function namedRace(always = false, unsafeNext = false) {
  const lstat = fs.lstatSync.bind(fs); let checks = 0;
  vi.spyOn(fs, "lstatSync").mockImplementation(((name: fs.PathLike, options?: fs.StatOptions) => {
    const stat = lstat(name, options) as fs.Stats;
    if (String(name) !== file) return stat;
    checks++;
    if (always || checks === 1) return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { nlink: 0 }) as fs.Stats;
    if (unsafeNext) return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { mode: stat.mode | 0o040 }) as fs.Stats;
    return stat;
  }) as typeof fs.lstatSync);
  return () => checks;
}
it("retries a replaced named inode and checks the replacement before reading", () => {
  const count = namedRace(); const wait = vi.spyOn(Atomics, "wait");
  expect(files.readText(file)).toBe("safe"); expect(count()).toBe(2);
  expect(wait).toHaveBeenCalledTimes(1); expect(wait.mock.calls[0][3]).toBe(2);
});
it("stops at four named-inode attempts, spaced by three bounded waits", () => {
  const count = namedRace(true); const wait = vi.spyOn(Atomics, "wait");
  expect(() => files.readText(file)).toThrow("fixed refusal"); expect(count()).toBe(4);
  expect(wait).toHaveBeenCalledTimes(3);
  expect(wait.mock.calls.every(call => call[3] === 2)).toBe(true);
});
it("an unsafe replacement is refused immediately rather than retried or opened", () => {
  const count = namedRace(false, true), open = vi.spyOn(fs, "openSync");
  expect(() => files.readText(file)).toThrow("fixed refusal"); expect(count()).toBe(2); expect(open).not.toHaveBeenCalled();
});
it("a hard link remains an immediate refusal without any retry", () => {
  fs.linkSync(file, path.join(root, "alias")); const wait = vi.spyOn(Atomics, "wait");
  expect(() => files.readText(file)).toThrow("fixed refusal"); expect(wait).not.toHaveBeenCalled();
});
for (const where of ["named", "opened"] as const) {
  it.each(["owner", "mode", "type", "large"] as const)(`never retries ${where} zero links with invalid %s`, defect => {
    const method = where === "named" ? "lstatSync" : "fstatSync", original = fs[method].bind(fs);
    vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
      const stat = Reflect.apply(original, fs, args) as fs.Stats;
      const bad = Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { nlink: 0 }) as fs.Stats;
      if (defect === "owner") bad.uid = (process.getuid?.() ?? 0) + 1;
      if (defect === "mode") bad.mode |= 0o004;
      if (defect === "type") bad.isFile = () => false;
      if (defect === "large") bad.size = 4_097;
      return bad;
    }) as typeof fs.lstatSync);
    const wait = vi.spyOn(Atomics, "wait");
    expect(() => files.readText(file)).toThrow("fixed refusal"); expect(wait).not.toHaveBeenCalled();
  });
}
