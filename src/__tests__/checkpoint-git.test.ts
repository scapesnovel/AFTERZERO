import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bundleHistory, recoverHistory } from "../state/checkpoint-git.js";

let dir: string, root: string, restored: string, bundle: string;
function git(where: string, ...args: string[]) {
  // The Git commands must have stopped writing before we snapshot the fixture.
  return execFileSync("git", ["-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args],
    { cwd: where, encoding: "utf8" }).trim();
}
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "state git's test-"));
  root = path.join(dir, "state");
  restored = path.join(dir, "restored");
  bundle = path.join(dir, "history.bundle");
  for (const sub of [root, restored]) fs.mkdirSync(sub);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function commit(file = "SOUL.md") {
  fs.writeFileSync(path.join(root, file), "initial");
  git(root, "add", file);
  git(root, "commit", "-q", "-m", "test");
}
function init() {
  git(root, "init", "--template=", "-q", "-b", "notes");
  git(root, "config", "user.name", "Test");
  git(root, "config", "user.email", "test@example.invalid");
  commit();
}

it("works without Git for an ordinary local profile", () => {
  expect(bundleHistory(root, dir)).toBeNull();
});

it("keeps history, active branch, tags and dirty files without copying Git configuration", () => {
  init();
  git(root, "branch", "archive");
  git(root, "tag", "-a", "start", "-m", "test");
  commit("second.md");
  git(root, "pack-refs", "--all");
  git(root, "config", "private.fixture", "not part of history");
  fs.writeFileSync(path.join(restored, "SOUL.md"), "unstaged");
  const branch = bundleHistory(root, dir);
  expect(branch).toBe("refs/heads/notes");
  recoverHistory(restored, bundle, branch!);
  expect(git(restored, "show-ref")).toBe(git(root, "show-ref"));
  expect(git(restored, "symbolic-ref", "HEAD")).toBe(branch);
  expect(git(restored, "config", "--local", "--list")).not.toContain("private.fixture");
  expect(fs.readFileSync(path.join(restored, "SOUL.md"), "utf8")).toBe("unstaged");
  expect(git(restored, "diff", "--name-only")).toBe("SOUL.md\nsecond.md");
  expect(git(restored, "diff", "--cached", "--name-only")).toBe("");
});

it("refuses private history even when deleted on a different branch", () => {
  init();
  git(root, "checkout", "-qb", "other");
  commit("inference-providers.json");
  git(root, "rm", "-q", "inference-providers.json");
  git(root, "commit", "-qm", "remove");
  git(root, "checkout", "-q", "notes");
  expect(() => bundleHistory(root, dir)).toThrow(/private/);
  expect(fs.existsSync(bundle)).toBe(false);
});

it.each(["index", "symlink", "linked", "corrupt"])("fails closed on %s", kind => {
  if (kind === "linked") fs.writeFileSync(path.join(root, ".git"), "gitdir: elsewhere");
  else init();
  if (kind === "index") {
    fs.writeFileSync(path.join(root, "SOUL.md"), "staged");
    git(root, "add", "SOUL.md");
  }
  if (kind === "symlink") {
    fs.symlinkSync("elsewhere", path.join(root, "link"));
    git(root, "add", "link");
    git(root, "commit", "-qm", "link");
  }
  if (kind === "corrupt") {
    const branch = bundleHistory(root, dir);
    fs.truncateSync(bundle, 8);
    expect(() => recoverHistory(restored, bundle, branch!)).toThrow();
  } else expect(() => bundleHistory(root, dir)).toThrow();
});

it("stops for a Git maintenance lock and leaves it alone", () => {
  init();
  const lock = path.join(root, ".git/objects/maintenance.lock");
  fs.writeFileSync(lock, "busy");
  expect(() => bundleHistory(root, dir)).toThrow(/Unsupported Git layout/);
  expect(fs.readFileSync(lock, "utf8")).toBe("busy");
  expect(fs.existsSync(bundle)).toBe(false);
});
