/** Local state Git only. Never clone, check out a tree or run the source
 * repository's hooks, filters, helpers or configuration. */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { checkRelative, MAX_FILES, regularFile } from "./checkpoint-archive.js";
import { portablePath } from "./checkpoint-files.js";

function git(dir: string, args: string[], objects?: string): string {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never",
    "-c", "gc.auto=0", "-c", "pack.threads=1", ...args], {
    cwd: dir, encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, GIT_EXEC_PATH: process.env.GIT_EXEC_PATH,
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "", GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1",
      GIT_OBJECT_DIRECTORY: objects, LC_ALL: "C",
    },
  });
}

function exists(file: string) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function checkTree(dir: string, copyTo?: string): void {
  let count = 0;
  function walk(sub: string) {
    for (const part of fs.readdirSync(path.join(dir, sub))) {
      const name = sub ? `${sub}/${part}` : part;
      checkRelative(name);
      if (++count > MAX_FILES || name.endsWith(".lock")) throw new Error("Unsupported Git layout");
      const from = path.join(dir, name);
      if (fs.lstatSync(from).isDirectory()) {
        if (copyTo) fs.mkdirSync(path.join(copyTo, name), { recursive: true, mode: 0o700 });
        walk(name);
      } else {
        regularFile(from);
        if (copyTo) fs.copyFileSync(from, path.join(copyTo, name), fs.constants.COPYFILE_EXCL);
      }
    }
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("Expected a standalone Git repository");
  walk("");
}

/** Check every change in reachable history, including deleted names, merge
 * parents, file modes and branches other than HEAD. No raw diff contents. */
function validateHistory(dir: string, objects?: string): string {
  const refs = git(dir, ["for-each-ref", "--format=%(refname)"], objects).trim().split("\n");
  if (refs.length > 256 || refs.some(ref => !/^refs\/(heads|tags)\//.test(ref))) {
    throw new Error("Only local branches and tags are supported");
  }
  for (const ref of refs) git(dir, ["rev-parse", "--verify", `${ref}^{commit}`], objects);
  const head = git(dir, ["symbolic-ref", "HEAD"], objects).trim();
  if (!head.startsWith("refs/heads/") || !refs.includes(head)) throw new Error("Missing state branch");
  const changes = git(dir, ["log", "--all", "--format=", "--root", "-m", "--no-renames", "--no-ext-diff",
    "--no-textconv", "--raw", "-z", "--"], objects).split("\0");
  if (changes.pop() !== "" || changes.length % 2) throw new Error("Unreadable Git history");
  for (let i = 0; i < changes.length; i += 2) {
    if (!/^:(?:000000|100644|100755) (?:000000|100644|100755) /.test(changes[i]) ||
        !portablePath(changes[i + 1])) throw new Error("Unsupported or private state history");
  }
  return head;
}

/** Only the minimal ref metadata is copied into a temporary repository;
 * the original object store is read by Git without the original .git/config. */
export function bundleHistory(root: string, stage: string): string | null {
  const source = path.join(root, ".git");
  const info = exists(source);
  if (!info) return null;
  if (!info.isDirectory()) throw new Error("Linked state repositories are not supported");
  for (const item of ["objects/info/alternates", "objects/info/http-alternates", "shallow", "worktrees",
    "commondir", "rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "index.lock", "HEAD.lock"]) {
    if (exists(path.join(source, item))) throw new Error("Incomplete or shared Git repository");
  }
  const objects = path.join(source, "objects");
  checkTree(objects);
  const dir = path.join(stage, "git-view");
  fs.mkdirSync(dir, { mode: 0o700 });
  git(dir, ["init", "-q", "--template="]);
  const dst = path.join(dir, ".git");
  checkTree(path.join(source, "refs"), path.join(dst, "refs"));
  for (const item of ["HEAD", "index", "packed-refs"]) {
    const from = path.join(source, item);
    if (item === "packed-refs" && !exists(from)) continue;
    regularFile(from);
    fs.copyFileSync(from, path.join(dst, item));
  }
  const head = validateHistory(dir, objects);
  // Working copies may differ from HEAD, but the index is not a separate backup.
  git(dir, ["diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "HEAD", "--"], objects);
  git(dir, ["bundle", "create", path.join(stage, "history.bundle"), "--branches", "--tags"], objects);
  return head;
}

/** Rebuild refs and the index only. Working files are restored separately,
 * including unstaged changes, untracked notes and deletions. No remotes. */
export function recoverHistory(root: string, bundle: string, head: string): void {
  if (!head.startsWith("refs/heads/") || exists(path.join(root, ".git"))) throw new Error("Invalid recovery branch");
  regularFile(bundle);
  git(root, ["init", "-q", "--template="]);
  const refs = git(root, ["bundle", "unbundle", bundle]).trim().split("\n");
  if (refs.length > 256) throw new Error("Too many Git references");
  for (const ref of refs) {
    const match = /^([0-9a-f]{40}) (refs\/(?:heads|tags)\/[^\s]+)$/.exec(ref);
    if (!match) throw new Error("Invalid bundle reference");
    git(root, ["update-ref", match[2], match[1]]);
  }
  git(root, ["symbolic-ref", "HEAD", head]);
  if (validateHistory(root) !== head) throw new Error("Mismatched state branch");
  git(root, ["fsck", "--full", "--strict", "--no-dangling"]);
  git(root, ["read-tree", "HEAD"]);
}
