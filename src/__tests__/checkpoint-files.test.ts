import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { stateFiles, portablePath, checkInventory } from "../state/checkpoint-files.js";
import { PRIVATE_STATE_FILES } from "../git/tools.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpoint-files-")); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("keeps ordinary working files and omits private state at any depth", () => {
  for (const name of [...PRIVATE_STATE_FILES.map(pattern => pattern.replace("*", "test")),
    "inference-providers.json", "WALLET.JSON", "genesis.json", "state.db.bak", "automaton.json~",
    ".env.production", ".git/config", "logs/trace", ".ssh/known_hosts", "other.sqlite3-wal", "old.azsnap"]) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "excluded");
    if (!name.startsWith(".git/")) expect(portablePath(`deep/${name}`), name).toBe(false);
  }
  fs.writeFileSync(path.join(dir, "SOUL.md"), "fixture");
  fs.mkdirSync(path.join(dir, "workspace"));
  fs.writeFileSync(path.join(dir, "workspace/plan.json"), "{}");
  expect(stateFiles(dir).map(f => f.name)).toEqual(["state/SOUL.md", "state/workspace/plan.json"]);
});

it.each(["symlink", "hard link", "nested repository"])("rejects %s rather than following it", kind => {
  const file = path.join(dir, "wallet.json");
  fs.writeFileSync(file, "excluded");
  if (kind === "symlink") fs.symlinkSync(dir, path.join(dir, "loop"));
  if (kind === "hard link") fs.linkSync(file, path.join(dir, "note"));
  if (kind === "nested repository") fs.mkdirSync(path.join(dir, "project/.git"), { recursive: true });
  expect(() => stateFiles(dir)).toThrow();
});

it("checks member roles and reserved paths before publication", () => {
  checkInventory(["database"], false);
  checkInventory(["database", "history.bundle", "state/notes"], true);
  expect(() => checkInventory(["database"], true)).toThrow();
  expect(() => checkInventory(["state/notes"], false)).toThrow();
  for (const name of ["state/state.db-wal", "state/automaton.json", "state/sub/.env", "unknown", "history.bundle"]) {
    expect(() => checkInventory(["database", name], false)).toThrow();
  }
});
