/** The state worktree is private data, not a checkout of the program. */
import fs from "node:fs";
import path from "node:path";
import { checkRelative, MAX_FILES, regularFile, type SourceFile } from "./checkpoint-archive.js";

// Apply the same exclusions to every historical path, not just the current tip.
const reserved = new Set([
  "wallet.json", "config.json", "automaton.json", "inference-providers.json", "genesis.json",
  "credentials", "credentials.json", "secrets", "secrets.json", ".env", ".ssh", ".aws", ".gnupg",
  ".npmrc", ".netrc", ".git-credentials", "logs", ".gitmodules", ".gitconfig", "id_rsa", "id_ed25519",
]);

export function portablePath(relative: string): boolean {
  checkRelative(relative);
  return relative.toLowerCase().split("/").every(part => !reserved.has(part) &&
    !/^(?:\.env\.|private-key|\.afterzero-(?:publish|restore|stage)-)/.test(part) &&
    !/\.(?:pem|key|p12|pfx|log|err|azsnap|db|sqlite3?)(?:$|[-.])/.test(part) &&
    !/^(?:wallet|config|automaton|inference-providers|genesis|secrets|credentials)\.json[.~]/.test(part));
}

/** No symlinks, multi-linked files, nested repositories or devices. Explicit
 * exceptions are intentionally not read (credentials, logs and SQLite files). */
export function stateFiles(root: string): SourceFile[] {
  const files: SourceFile[] = [];
  let visited = 0;
  function walk(relative: string) {
    for (const part of fs.readdirSync(path.join(root, relative)).sort()) {
      if (!relative && part === ".git") continue; // handled by the history adapter
      if (++visited > MAX_FILES) throw new Error("Too many state paths");
      const name = relative ? `${relative}/${part}` : part;
      if (!portablePath(name)) continue;
      const file = path.join(root, name);
      if (fs.lstatSync(file).isDirectory()) walk(name);
      else {
        regularFile(file);
        files.push({ name: `state/${name}`, file });
      }
    }
  }
  walk("");
  return files;
}

/** Reject unexpected members even in an authenticated archive. The temporary
 * database and bundle live outside the worktree until separately validated. */
export function checkInventory(names: string[], bundle: boolean): void {
  if (!names.includes("database") || names.includes("history.bundle") !== bundle ||
      names.some(name => name !== "database" && name !== "history.bundle" &&
        (!name.startsWith("state/") || !portablePath(name.slice("state/".length))))) {
    throw new Error("Unexpected state checkpoint inventory");
  }
}
