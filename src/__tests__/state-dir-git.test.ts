/** Integration tests: only disposable local Git repositories, no remotes. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBuiltinTools } from "../agent/tools.js";
import { createConwayClient } from "../conway/client.js";
import { commitStateChange, getStateHistory, initStateRepo } from "../git/state-versioning.js";
import { migrateStateDir } from "../state-dir.js";
import { createDatabase } from "../state/database.js";
import type { ToolContext } from "../types.js";
import { createTestConfig, createTestIdentity, MockInferenceClient } from "./mocks.js";

let home: string;
let ctx: ToolContext;
const privateFiles = [
  "automaton.json", "config.json", "wallet.json", ".env", "state.db", "state.db-wal", "state.db-shm",
];

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function makeRepo(dir: string): void {
  fs.mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero user's home-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", os.devNull);
  ctx = {
    db: createDatabase(":memory:"),
    identity: createTestIdentity(),
    config: createTestConfig(),
    conway: createConwayClient({ sandboxId: "", apiUrl: "https://unused.invalid", apiKey: "" }),
    inference: new MockInferenceClient(),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  ctx.db.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.each([".afterzero", ".automaton"])("Git with %s active", (name) => {
  it("initializes the right repo and versions notes without private files", async () => {
    const dir = path.join(home, name);
    fs.mkdirSync(dir);
    for (const file of [...privateFiles, "SOUL.md"]) fs.writeFileSync(path.join(dir, file), "fixture");
    await initStateRepo(ctx.conway);
    expect(git(dir, "ls-files").split("\n")).toEqual([".gitignore", "SOUL.md"]);
    for (const file of privateFiles) expect(git(dir, "check-ignore", file)).toBe(file);
    fs.writeFileSync(path.join(dir, "SOUL.md"), "updated");
    await commitStateChange(ctx.conway, "notes");
    const history = await getStateHistory(ctx.conway);
    expect(history).toHaveLength(2);
    expect(history[0].message).toBe("state: notes");
  });

  it("describes the active directory, executes there and respects an explicit path", async () => {
    const dir = path.join(home, name);
    makeRepo(dir);
    fs.writeFileSync(path.join(dir, "WORKLOG.md"), "hello\n");
    const tools = createBuiltinTools(ctx.identity.sandboxId);
    const tool = (id: string) => tools.find(t => t.name === id)!;
    for (const id of ["git_status", "git_diff", "git_commit", "git_log"]) {
      expect(tool(id).parameters).toMatchObject({
        properties: { path: { description: `Repository path (default: ~/${name})` } },
      });
    }
    expect(await tool("git_status").execute({}, ctx)).toContain("Clean: false");
    await tool("git_commit").execute({ message: "first" }, ctx);
    expect(await tool("git_log").execute({}, ctx)).toContain("first");
    fs.appendFileSync(path.join(dir, "WORKLOG.md"), "update\n");
    expect(await tool("git_diff").execute({}, ctx)).toContain("+update");
    const other = path.join(home, "project");
    makeRepo(other);
    fs.writeFileSync(path.join(other, "config.json"), "ordinary project config");
    await tool("git_commit").execute({ path: other, message: "other" }, ctx);
    expect(git(other, "ls-files")).toBe("config.json");
    expect(git(dir, "log", "-1", "--format=%s")).toBe("first");
  });
});

it("respects an existing repo and keeps private changes out of automatic commits and diffs", async () => {
  const dir = path.join(home, ".afterzero");
  makeRepo(dir);
  fs.writeFileSync(path.join(dir, ".gitignore"), "my-rule\n");
  // An older installation may already track its config. Never rewrite its history.
  fs.writeFileSync(path.join(dir, "automaton.json"), "old fixture");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "previous");
  await initStateRepo(ctx.conway);
  for (const file of privateFiles) fs.writeFileSync(path.join(dir, file), "private fixture");
  fs.writeFileSync(path.join(dir, "WORKLOG.md"), "public");
  const tools = createBuiltinTools(ctx.identity.sandboxId);
  const diff = tools.find(t => t.name === "git_diff")!;
  expect(await diff.execute({}, ctx)).not.toContain("private fixture");
  await tools.find(t => t.name === "git_commit")!.execute({ message: "notes" }, ctx);
  expect(git(dir, "diff", "--name-only", "HEAD~1", "HEAD")).toBe("WORKLOG.md");
  expect(git(dir, "show", "HEAD:automaton.json")).toBe("old fixture");
  expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("my-rule\n");
});

it("refuses a state commit with an already staged private file and preserves the index", async () => {
  const dir = path.join(home, ".afterzero");
  makeRepo(dir);
  fs.writeFileSync(path.join(dir, "automaton.json"), "staged fixture");
  git(dir, "add", "automaton.json");
  const commit = createBuiltinTools(ctx.identity.sandboxId).find(t => t.name === "git_commit")!;
  await expect(commit.execute({ message: "no", add_all: false }, ctx)).rejects.toThrow(/private/i);
  expect(git(dir, "diff", "--cached", "--name-only")).toBe("automaton.json");
});

it("keeps a custom ignore file and follows the move with a previously created tool", async () => {
  const legacy = path.join(home, ".automaton");
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, ".gitignore"), "local-rule\n");
  fs.writeFileSync(path.join(legacy, "config.json"), "fixture");
  await initStateRepo(ctx.conway);
  const log = createBuiltinTools(ctx.identity.sandboxId).find(t => t.name === "git_log")!;
  const { dir } = migrateStateDir(home);
  expect(git(dir, "ls-files")).toBe(".gitignore");
  expect(fs.readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("local-rule\n");
  expect(await log.execute({}, ctx)).toContain("genesis:");
});

it("stops before configuring or staging if Git cannot initialize the state repo", async () => {
  const exec = vi.spyOn(ctx.conway, "exec")
    .mockResolvedValueOnce({ exitCode: 0, stdout: "nope", stderr: "" })
    .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "init failed" });
  await expect(initStateRepo(ctx.conway)).rejects.toThrow(/initialization failed/);
  expect(exec).toHaveBeenCalledTimes(2);
  expect(fs.readdirSync(home)).toEqual([]);
});
