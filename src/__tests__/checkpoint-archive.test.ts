import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readCheckpointKey, sealArchive, unpackArchive } from "../state/checkpoint-archive.js";

let dir: string, target: string, file: string, key: Buffer;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "private test-"));
  file = path.join(dir, "input");
  target = path.join(dir, "checkpoint");
  key = randomBytes(32);
  fs.writeFileSync(file, "private fixture");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
function seal() {
  sealArchive(target, key, { version: "private metadata" }, [{ name: "state/notes.md", file }]);
}

it("round-trips binary files, empty files, unicode paths and owner-only modes", () => {
  fs.writeFileSync(file, randomBytes(400_000));
  fs.chmodSync(file, 0o755);
  const empty = path.join(dir, "empty");
  fs.writeFileSync(empty, "");
  sealArchive(target, key, { n: 1 }, [{ name: "a/📓", file }, { name: "zero", file: empty }]);
  const result = unpackArchive(target, key, dir);
  expect(result.meta).toEqual({ n: 1 });
  expect(fs.readFileSync(path.join(result.dir, "a/📓")).equals(fs.readFileSync(file))).toBe(true);
  expect(fs.statSync(path.join(result.dir, "zero")).size).toBe(0);
  expect(fs.statSync(path.join(result.dir, "a/📓")).mode & 0o777).toBe(0o700);
  expect(fs.statSync(target).mode & 0o777).toBe(0o600);
});

it("never replaces a previous snapshot or leaves plaintext in the archive", () => {
  seal();
  const original = fs.readFileSync(target);
  for (const text of ["private fixture", "private metadata", "notes.md"]) expect(original.includes(text)).toBe(false);
  expect(() => seal()).toThrow();
  expect(fs.readFileSync(target)).toEqual(original);
  target += "2";
  seal();
  expect(fs.readFileSync(target)).not.toEqual(original);
});

it.each(["key", "version", "ciphertext", "tag", "truncated"])("rejects %s before extracting anything", kind => {
  seal();
  let bytes = fs.readFileSync(target);
  if (kind === "truncated") bytes = bytes.subarray(0, -1);
  else if (kind === "key") key = randomBytes(32);
  else bytes[kind === "version" ? 1 : kind === "tag" ? bytes.length - 1 : 48] ^= 1;
  fs.writeFileSync(target, bytes);
  expect(() => unpackArchive(target, key, dir)).toThrow();
  expect(fs.readdirSync(dir).sort()).toEqual(["checkpoint", "input"]);
});

it.each(["/root", "../notes", "a/../../notes", "a//b", "a/./b", "C:\\notes", ".git/hooks/post-commit",
  "a\0b", "a\nb", "a/.GiT/config", ""])('refuses path %j', name => {
  expect(() => sealArchive(target, key, null, [{ name, file }])).toThrow();
  expect(fs.existsSync(target)).toBe(false);
});

it("requires a private, fixed-size, single-link operator key", () => {
  fs.chmodSync(file, 0o600);
  expect(() => readCheckpointKey(file)).toThrow();
  fs.writeFileSync(file, key);
  expect(readCheckpointKey(file).equals(key)).toBe(true);
  fs.chmodSync(file, 0o644);
  expect(() => readCheckpointKey(file)).toThrow();
  fs.chmodSync(file, 0o600);
  fs.symlinkSync(file, target);
  expect(() => readCheckpointKey(target)).toThrow();
  fs.linkSync(file, target + "hard");
  expect(() => readCheckpointKey(file)).toThrow();
});
