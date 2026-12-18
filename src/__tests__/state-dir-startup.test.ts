/** Exercise the actual runtime entry point. CI runs tests without a prior build. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { stateDirLocations } from "../state-dir.js";
import { createDatabase } from "../state/database.js";

const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
const marker = "inert-wallet-fixture";
let home: string;
let current: string;
let legacy: string;

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-start-")));
  ({ current, legacy } = stateDirLocations(home));
  fs.mkdirSync(legacy, { mode: 0o700 });
  fs.writeFileSync(path.join(legacy, "wallet.json"), marker, { mode: 0o600 });
});

afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function cli(...args: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", entry, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: home },
    timeout: 20_000,
  });
  if (result.error) throw result.error;
  expect(result.signal).toBeNull();
  expect(result.stdout + result.stderr).not.toContain(marker);
  return result;
}

it("moves state before status, keeping the wallet and stored DB path on their original files", () => {
  const wallet = path.join(legacy, "wallet.json");
  const dbPath = path.join(legacy, "state.db");
  createDatabase(dbPath).close();
  const config = JSON.stringify({ name: "Existing agent", dbPath: "~/.automaton/state.db" });
  fs.writeFileSync(path.join(legacy, "automaton.json"), config);
  const walletInode = fs.statSync(wallet).ino;
  const dbInode = fs.statSync(dbPath).ino;

  const result = cli("--status");

  expect(result.status).toBe(0);
  expect(result.stderr).toContain("was renamed");
  expect(JSON.parse(result.stdout).message).toContain("Existing agent");
  expect(fs.readlinkSync(legacy)).toBe(".afterzero");
  expect(fs.statSync(path.join(current, "wallet.json")).ino).toBe(walletInode);
  expect(fs.statSync(dbPath).ino).toBe(dbInode);
  expect(fs.statSync(path.join(current, "state.db")).ino).toBe(dbInode);
  expect(fs.readFileSync(path.join(current, "automaton.json"), "utf8")).toBe(config);
});

it("stops even a status check when a new directory would hide the existing wallet", () => {
  fs.mkdirSync(current);
  const result = cli("--status");
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(current);
  expect(result.stderr).toContain(legacy);
  expect(result.stdout).toBe("");
  expect(fs.readdirSync(current)).toEqual([]);
  expect(fs.readFileSync(path.join(legacy, "wallet.json"), "utf8")).toBe(marker);
});

it.each(["--help", "--version"])("%s takes priority over a state command without moving files", (flag) => {
  const result = cli("--status", flag);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("AFTERZERO");
  expect(result.stderr).not.toContain("was renamed");
  expect(fs.existsSync(current)).toBe(false);
  expect(fs.lstatSync(legacy).isDirectory()).toBe(true);
});
