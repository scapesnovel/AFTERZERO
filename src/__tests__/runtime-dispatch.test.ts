/** Run the real dispatcher against isolated state. Never enter the live signed loop. */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runCommand } from "../runtime.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { getConfigPath, resolvePath, saveNewLocalConfig } from "../config.js";
import { createDatabase, getLocalActivity } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { recordLocalSurvival } from "../survival/local.js";
import * as wallet from "../identity/wallet.js";
import * as provision from "../identity/provision.js";
import * as local from "../agent/local-runtime.js";
import { StructuredLogger } from "../observability/logger.js";
import type { SignedBackend } from "../backends/index.js";
import type { ConwayConfig } from "../types.js";

let home: string;
let root: string;
let messages: string[];
const signed = vi.fn<(_config: ConwayConfig, _backend: SignedBackend) => Promise<void>>();
const profile = {
  backend: "conway", walletEnabled: true, name: "Signed", genesisPrompt: "Fixture only.",
  creatorAddress: "fixture", walletAddress: "fixture", sandboxId: "", conwayApiKey: "saved-fixture",
};

function command(...args: string[]) {
  return runCommand(parseRuntimeCommand(args), signed);
}

function write(value: object) {
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(getConfigPath(), JSON.stringify(value));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-dispatch-"));
  vi.stubEnv("HOME", home);
  root = path.dirname(getConfigPath());
  for (const key of ["CONWAY_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OLLAMA_BASE_URL"]) {
    vi.stubEnv(key, "ignored-environment");
  }
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("unexpected transport")));
  vi.spyOn(wallet, "readStoredWallet");
  vi.spyOn(wallet, "getWallet");
  vi.spyOn(provision, "loadApiKeyFromConfig");
  signed.mockReset().mockResolvedValue(undefined);
  messages = [];
  StructuredLogger.setSink((entry) => messages.push(entry.message));
});

afterEach(() => {
  const calls = vi.mocked(fetch).mock.calls.length;
  StructuredLogger.resetSink();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(calls).toBe(0);
  expect(messages.join(" ")).not.toMatch(/saved-fixture|ignored-environment/);
});

it.each(["--init", "--setup"])("%s creates the local ID once without a tick or signer", async (flag) => {
  await command(flag);
  const first = JSON.parse(messages[0]);
  expect(first).toMatchObject({ backend: "local", configDir: root, localId: expect.any(String) });
  const previous = fs.readFileSync(getConfigPath(), "utf8");
  messages = [];
  await command("--init");
  expect(JSON.parse(messages[0])).toEqual(first);
  await command("--setup");
  expect(messages.join(" ")).toContain("loopback ollamaBaseUrl");
  expect(fs.readFileSync(getConfigPath(), "utf8")).toBe(previous);
  expect(fs.readdirSync(root).sort()).toEqual(["automaton.json", "state.db"]);
  const db = createDatabase(path.join(root, "state.db"));
  try {
    expect(getLocalActivity(db)).toMatchObject({ id: first.localId, state: "not started", count: 0, heartbeat: undefined });
  } finally { db.close(); }
  expect(signed).not.toHaveBeenCalled();
  expect(wallet.getWallet).not.toHaveBeenCalled();
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
});

it("routes a fresh --run locally and removes both signal handlers after a failed start", async () => {
  const listeners = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  const before = listeners();
  const driver = vi.spyOn(local, "runLocal").mockImplementation(async (_config, signal) => {
    expect(listeners()).toEqual(before.map((n) => n + 1));
    expect(signal.aborted).toBe(false);
    throw new Error("end fixture");
  });
  await expect(command("--run")).rejects.toThrow("end fixture");
  expect(driver.mock.calls[0][0]).toMatchObject({ backend: "local", walletEnabled: false });
  expect(listeners()).toEqual(before);
  expect(signed).not.toHaveBeenCalled();
  expect(wallet.getWallet).not.toHaveBeenCalled();
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
});

it("keeps local status distinct, even before initialization and beside old signed records", async () => {
  const config = saveNewLocalConfig();
  const db = createDatabase(resolvePath(config.dbPath));
  try {
    db.setAgentState("dead");
    db.setIdentity("address", "old-wallet");
    db.setKV("local_last_heartbeat", "offline-tick");
    await command("--status");
    expect(messages[0]).toContain("Backend: local");
    expect(messages[0]).toContain("Local ID: not initialized");
    expect(messages[0]).toContain("Last tick: offline-tick");
    expect(messages[0]).toContain("Last tier: not observed");
    expect(messages[0]).not.toMatch(/dead|old-wallet|Address|Sandbox/);
    expect(db.getIdentity("localId")).toBeUndefined();
  } finally { db.close(); }
});

it("shows the same historical label in runtime and creator activity without rechecking the book", async () => {
  const config = saveNewLocalConfig();
  const db = createDatabase(resolvePath(config.dbPath));
  try {
    const { id } = getOrCreateLocalIdentity(db);
    db.setKV("local_state", "stopped");
    const observation = recordLocalSurvival(db, id, { servicesReady: true, freeCapacity: "available" });
    const label = `bootstrap (zero available) at ${new Date(observation.observedAtMs).toISOString()}`;
    db.raw.exec("DROP VIEW ledger_postings");
    expect(getLocalActivity(db, 0).lastTier).toBe(label);
    await command("--status");
    expect(messages[0]).toContain(`Last tier: ${label}`);
    expect(messages[0]).toContain("State: stopped");
    expect(db.getKV("local_last_heartbeat")).toBeUndefined();
    expect(db.getTurnCount()).toBe(0);
  } finally { db.close(); }
});

it("shows legacy and Conway status without a wallet or provisioning lookup", async () => {
  await command("--status");
  expect(fs.readdirSync(home)).toEqual([]);
  write({ name: "Old" });
  await command("--status");
  write({ ...profile, conwayApiKey: "" });
  await command("--status");
  expect(messages[1]).toContain("Backend: legacy");
  expect(messages[2]).toContain("Backend: conway");
  expect(messages.join(" ")).not.toContain("Last tier");
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
});

it.each(["--provision", "--configure", "--pick-model"])("gates %s without setup or wallet access", async (flag) => {
  await expect(command(flag)).rejects.toThrow(/Conway/);
  expect(fs.readdirSync(home)).toEqual([]);
  for (const raw of [{}, { backend: "local" }, { ...profile, walletEnabled: false }]) {
    write(raw);
    await expect(command(flag)).rejects.toThrow();
    expect(fs.readFileSync(getConfigPath(), "utf8")).toBe(JSON.stringify(raw));
    expect(fs.readdirSync(root)).toEqual(["automaton.json"]);
  }
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  expect(wallet.getWallet).not.toHaveBeenCalled();
  expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
});

it("never treats a missing signer or wrong address as an invitation to create one", async () => {
  write(profile);
  for (const action of ["--run", "--provision"]) await expect(command(action)).rejects.toThrow(/Missing signing wallet/);
  expect(fs.existsSync(wallet.getWalletPath())).toBe(false);
  expect(wallet.getWallet).not.toHaveBeenCalled();
  await wallet.getWallet(); // Disposable mismatched fixture, not created by a command.
  for (const action of ["--run", "--provision"]) await expect(command(action)).rejects.toThrow(/does not match/);
  expect(signed).not.toHaveBeenCalled();
});

it("rejects a missing saved key before opening the wallet, despite environment settings", async () => {
  write({ ...profile, conwayApiKey: "" });
  await expect(command("--run")).rejects.toThrow(/saved Conway key/);
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
  expect(fs.readdirSync(root)).toEqual(["automaton.json"]);
  expect(signed).not.toHaveBeenCalled();
});

it("passes the checked adapter to the signed loop only, with saved key precedence", async () => {
  const fixture = await wallet.getWallet();
  write({ ...profile, walletAddress: fixture.chainIdentity.address });
  fs.writeFileSync(path.join(root, "config.json"), JSON.stringify({ apiKey: "secondary-fixture" }));
  await command("--run");
  expect(signed).toHaveBeenCalledOnce();
  const [config, backend] = signed.mock.calls[0];
  expect(config.conwayApiKey).toBe(profile.conwayApiKey);
  expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  expect(backend.backend).toBe("conway");
  expect(backend.compute).toBeNull();
  expect(backend.wallet.chainIdentity.address).toBe(fixture.chainIdentity.address);
  expect(fs.existsSync(path.join(root, "state.db"))).toBe(false);
});

it("routes only opted-in signed profiles to the model picker and editor", async () => {
  const edit = vi.spyOn(await import("../setup/configure.js"), "runConfigure").mockResolvedValue(undefined);
  const pick = vi.spyOn(await import("../setup/model-picker.js"), "runModelPicker").mockResolvedValue(undefined);
  write(profile);
  await command("--configure");
  await command("--pick-model");
  for (const entry of [edit, pick]) {
    expect(entry).toHaveBeenCalledOnce();
    expect(entry.mock.calls[0][0].backend).toBe("conway");
  }
  expect(wallet.readStoredWallet).not.toHaveBeenCalled();
});
