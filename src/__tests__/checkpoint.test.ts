import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadProfileStatus, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { parseCheckpoint, runCheckpoint } from "../state/checkpoint.js";
import { stateDirLocations } from "../state-dir.js";

let root: string, home: string, next: string, current: string, legacy: string, archive: string, keyFile: string;
const marker = "inert-private-fixture";
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "two hosts-")));
  home = path.join(root, "VPS");
  next = path.join(root, "runner");
  for (const dir of [home, next]) fs.mkdirSync(dir, { mode: 0o700 });
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unexpected request")));
  ({ current, legacy } = stateDirLocations());
  archive = path.join(root, "portable.azsnap");
  keyFile = path.join(root, "private.key");
  fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
  expect(requests).toBe(0);
});
function snapshot() { return runCheckpoint({ action: "--snapshot", archive, keyFile }); }
function restore() { return runCheckpoint({ action: "--restore", archive, keyFile }); }
function init() {
  saveNewLocalConfig();
  const db = createDatabase(path.join(current, "state.db"));
  try { return getOrCreateLocalIdentity(db); } finally { db.close(); }
}

it("restores local data under a new HOME, not model settings, wallets or config secrets", async () => {
  const expected = init();
  for (const file of ["wallet.json", "config.json", ".env", "inference-providers.json"]) {
    fs.writeFileSync(path.join(current, file), marker);
  }
  fs.writeFileSync(path.join(current, "automaton.json"), JSON.stringify({
    backend: "local", inferenceModel: marker, ollamaBaseUrl: "http://localhost", conwayApiKey: marker,
  }));
  fs.writeFileSync(path.join(current, "notes.md"), "preserved");
  expect(await snapshot()).toMatchObject({ backend: "local", stateFiles: 1, git: false });
  expect(fs.readFileSync(path.join(current, "wallet.json"), "utf8")).toBe(marker);
  vi.stubEnv("HOME", next);
  expect(await restore()).toMatchObject({ profile: "local-offline", retiredApprovals: 0 });
  const state = stateDirLocations().current;
  expect(fs.readdirSync(state).sort()).toEqual(["automaton.json", "notes.md", "state.db"]);
  expect(fs.readFileSync(path.join(state, "notes.md"), "utf8")).toBe("preserved");
  expect(fs.readFileSync(path.join(state, "automaton.json"), "utf8")).not.toContain(marker);
  expect(loadProfileStatus()?.inferenceModel).toBeUndefined();
  const db = createDatabase(path.join(state, "state.db"), "all", "existing-local");
  try { expect(readLocalIdentity(db)).toEqual(expected); } finally { db.close(); }
});

it("leaves signed data dormant and excludes the signing profile", async () => {
  fs.mkdirSync(current);
  const address = "0x" + "1".repeat(40);
  fs.writeFileSync(path.join(current, "automaton.json"), JSON.stringify({ backend: "conway", walletEnabled: true,
    walletAddress: address, conwayApiKey: marker }));
  fs.writeFileSync(path.join(current, "wallet.json"), marker);
  const db = createDatabase(path.join(current, "state.db"));
  db.setIdentity("address", address);
  db.setIdentity("chainType", "evm");
  db.close();
  await snapshot();
  vi.stubEnv("HOME", next);
  expect(await restore()).toMatchObject({ backend: "conway", profile: "not-restored" });
  expect(fs.readdirSync(stateDirLocations().current)).toEqual(["state.db"]);
  expect(loadProfileStatus()).toBeNull();
});

it.each([".afterzero", ".automaton"])("never replaces %s or migrates a wallet", async name => {
  init();
  await snapshot();
  vi.stubEnv("HOME", next);
  const dir = path.join(next, name);
  fs.mkdirSync(dir);
  await expect(restore()).rejects.toThrow(/destination/);
  fs.writeFileSync(path.join(dir, "wallet.json"), marker);
  await expect(restore()).rejects.toThrow(/destination/);
  expect(fs.readdirSync(next)).toEqual([name]);
  expect(fs.readFileSync(path.join(dir, "wallet.json"), "utf8")).toBe(marker);
});

it("rejects a dangling legacy link, and corruption leaves no visible or temporary state", async () => {
  init();
  await snapshot();
  vi.stubEnv("HOME", next);
  fs.symlinkSync("missing", stateDirLocations().legacy);
  await expect(restore()).rejects.toThrow(/destination/);
  fs.unlinkSync(stateDirLocations().legacy);
  fs.truncateSync(archive, 120);
  await expect(restore()).rejects.toThrow(/authenticating/);
  expect(fs.readdirSync(next)).toEqual([]);
});

it("neither bootstraps nor silently follows alternate database locations", async () => {
  await expect(snapshot()).rejects.toThrow(/profile/);
  expect(fs.readdirSync(home)).toEqual([]);
  init();
  fs.writeFileSync(path.join(current, "automaton.json"), JSON.stringify({ backend: "local", dbPath: archive }));
  await expect(snapshot()).rejects.toThrow(/profile/);
  expect(fs.existsSync(archive)).toBe(false);
});

it("refuses ambiguous installations but accepts a normal compatibility link", async () => {
  init();
  fs.mkdirSync(legacy);
  await expect(snapshot()).rejects.toThrow(/profile/);
  fs.rmdirSync(legacy);
  fs.symlinkSync(".afterzero", legacy);
  fs.writeFileSync(path.join(current, "automaton.json"), JSON.stringify({ backend: "local", dbPath: "~/.automaton/state.db" }));
  expect(await snapshot()).toMatchObject({ action: "snapshot" });
  expect(fs.readlinkSync(legacy)).toBe(".afterzero");
});

it("rejects key or destination in state, linked paths and archives under a checkout", async () => {
  init();
  const localKey = path.join(current, "key");
  fs.copyFileSync(keyFile, localKey);
  await expect(runCheckpoint({ action: "--snapshot", archive, keyFile: localKey })).rejects.toThrow(/external/);
  fs.unlinkSync(localKey);
  archive = path.join(current, "nested");
  await expect(snapshot()).rejects.toThrow(/external/);
  fs.symlinkSync(current, path.join(root, "elsewhere"));
  archive = path.join(root, "elsewhere/out");
  await expect(snapshot()).rejects.toThrow(/external/);
  fs.mkdirSync(path.join(root, "checkout/.git"), { recursive: true });
  archive = path.join(root, "checkout/out");
  await expect(snapshot()).rejects.toThrow(/external/);
});

it("stops if the profile is corrupt, without echoing its contents", async () => {
  init();
  fs.writeFileSync(path.join(current, "automaton.json"), marker);
  await expect(snapshot()).rejects.toThrow(/^Checkpoint failed while checking the selected profile/);
  expect(fs.existsSync(archive)).toBe(false);
  expect(fs.readdirSync(home)).toEqual([".afterzero"]);
});

it.each([[], ["file", "--key-file", "/key"], ["/file", "--key-file", "/file"],
  ["/file", "--key", "/key"], ["/file", "--key-file", "/key", "--run"], ["/x/../file", "--key-file", "/key"]])(
  "requires explicit absolute paths and no extra operations: %s", (...options) => {
    expect(() => parseCheckpoint("--snapshot", options)).toThrow();
  });

it("cannot stage or restore a database in a source checkout", async () => {
  init();
  await snapshot();
  vi.stubEnv("HOME", next);
  fs.mkdirSync(path.join(next, ".git"));
  await expect(restore()).rejects.toThrow(/external/);
  expect(fs.readdirSync(next)).toEqual([".git"]);
});

it("uses a legacy source without moving it, and refuses replay over a recovered installation", async () => {
  fs.mkdirSync(legacy);
  saveNewLocalConfig();
  const db = createDatabase(path.join(legacy, "state.db"));
  const id = getOrCreateLocalIdentity(db);
  db.close();
  await snapshot();
  expect(fs.readdirSync(home)).toEqual([".automaton"]);
  vi.stubEnv("HOME", next);
  await restore();
  await expect(restore()).rejects.toThrow(/destination/);
  const restored = createDatabase(path.join(stateDirLocations().current, "state.db"), "all", "existing-local");
  try { expect(readLocalIdentity(restored)).toEqual(id); } finally { restored.close(); }
});
