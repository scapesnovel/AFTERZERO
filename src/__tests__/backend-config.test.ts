/** The signed loader and local profile must never choose one another implicitly. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConfigPath, loadConfig, loadProfileStatus, loadRuntimeConfig, saveNewLocalConfig,
} from "../config.js";
import * as provision from "../identity/provision.js";
import { DEFAULT_CONFIG, DEFAULT_TREASURY_POLICY } from "../types.js";

let home: string;
let file: string;
let dir: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-profile-"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("CONWAY_API_KEY", "ignored-environment");
  vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:1111");
  vi.spyOn(provision, "loadApiKeyFromConfig");
  file = getConfigPath();
  dir = path.dirname(file);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

function write(value: unknown) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

const signed = {
  backend: "conway", walletEnabled: true, name: "Existing",
  genesisPrompt: "Test local fixtures only.", walletAddress: "fixture-wallet",
  creatorAddress: "fixture-creator", sandboxId: " cloud ",
};

describe("local defaults and exclusive creation", () => {
  it("leaves a fresh home alone on inspection", () => {
    expect(loadRuntimeConfig()).toBeNull();
    expect(loadProfileStatus()).toBeNull();
    expect(fs.readdirSync(home)).toEqual([]);
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("saves only the local profile, with private permissions, and reads it back", () => {
    const config = saveNewLocalConfig();
    expect(config).toMatchObject({ backend: "local", walletEnabled: false, dbPath: "~/.afterzero/state.db" });
    expect(config.ollamaBaseUrl).toBeUndefined();
    expect(config.inferenceModel).toBeUndefined();
    expect(loadRuntimeConfig()).toStrictEqual(config);
    expect(fs.readdirSync(dir)).toEqual(["automaton.json"]);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, "utf8")).not.toMatch(/conway|ApiKey|walletAddress|sandboxId|creatorAddress|gpt-|RelayUrl/i);
    expect(loadProfileStatus()?.backend).toBe("local");
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("uses the active old home without renaming it or touching existing state", () => {
    const old = path.join(home, ".automaton");
    fs.mkdirSync(old);
    fs.writeFileSync(path.join(old, "wallet.json"), "untouched");
    expect(saveNewLocalConfig().dbPath).toBe("~/.automaton/state.db");
    expect(fs.readdirSync(home)).toEqual([".automaton"]);
    expect(fs.readFileSync(path.join(old, "wallet.json"), "utf8")).toBe("untouched");
  });

  it("cannot replace a competing creator's file", () => {
    expect(loadRuntimeConfig()).toBeNull();
    write(signed);
    expect(saveNewLocalConfig).toThrow(/EEXIST/);
    expect(fs.readFileSync(file, "utf8")).toEqual(JSON.stringify(signed));
  });

  it("projects local fields without importing stored capabilities or looking up a key", () => {
    const kept = {
      dbPath: "~/.automaton/stored.db", skillsDir: "~/custom", heartbeatConfigPath: "/old/job.yml",
      ollamaBaseUrl: "http://127.0.0.1:11434", inferenceModel: "fixture", maxTokensPerTurn: 512,
    };
    const data = {
      ...signed, ...kept, backend: "local", walletEnabled: false,
      openaiApiKey: "ignored", socialRelayUrl: "ignored", registeredWithConway: true,
    };
    write(data);
    const config = loadRuntimeConfig();
    expect(config).toMatchObject({ ...kept, backend: "local", walletEnabled: false });
    for (const key of ["creatorAddress", "walletAddress", "sandboxId", "openaiApiKey", "socialRelayUrl", "registeredWithConway", "conwayApiKey"]) {
      expect(config).not.toHaveProperty(key);
      expect(loadProfileStatus()).not.toHaveProperty(key);
    }
    expect(loadConfig).toThrow(/local profile/);
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toEqual(JSON.stringify(data));
  });

  it("defaults an omitted wallet flag to off for a stored local profile", () => {
    write({ backend: "local", sandboxId: "remote" });
    expect(loadRuntimeConfig()).toMatchObject({ backend: "local", walletEnabled: false });
  });
});

describe("saved profiles", () => {
  it.each(["", "sandbox"])('requires a choice for legacy sandboxId "%s", keeping status available', (sandboxId) => {
    const old = { name: "Legacy", dbPath: "~/old.db", sandboxId, conwayApiKey: "inert" };
    write(old);
    expect(loadRuntimeConfig).toThrow(/Choose a backend/);
    const status = loadProfileStatus();
    expect(status).toMatchObject({ backend: "legacy", name: old.name, dbPath: old.dbPath, sandboxId });
    expect(status).not.toHaveProperty("conwayApiKey");
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toBe(JSON.stringify(old));
  });

  it("uses the saved key and merges signed defaults only after explicit opt-in", () => {
    write({ ...signed, conwayApiKey: "saved-fixture", dbPath: "/kept/db", treasuryPolicy: {} });
    expect(loadRuntimeConfig()).toMatchObject({
      ...signed, conwayApiKey: "saved-fixture", dbPath: "/kept/db", sandboxId: "cloud",
      inferenceModel: DEFAULT_CONFIG.inferenceModel, treasuryPolicy: DEFAULT_TREASURY_POLICY,
    });
    expect(loadProfileStatus()).not.toHaveProperty("conwayApiKey");
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("inspects without provisioning, then uses the provisioning fallback for a signed run", () => {
    write({ ...signed, sandboxId: "" });
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ apiKey: "provisioned-fixture" }));
    expect(loadProfileStatus()?.backend).toBe("conway");
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
    expect(loadRuntimeConfig()).toMatchObject({ backend: "conway", conwayApiKey: "provisioned-fixture" });
    expect(provision.loadApiKeyFromConfig).toHaveBeenCalledOnce();
  });

  it("does not take a Conway key from the environment", () => {
    write(signed);
    expect(loadRuntimeConfig()).toMatchObject({ conwayApiKey: "" });
  });
});

describe("failed reads are not permission to start setup", () => {
  it.each([
    null, [], false, "not an object", { backend: null }, { backend: "legacy" }, { backend: 0 },
    { backend: "cloud" }, { ...signed, backend: "local" }, { ...signed, walletEnabled: false },
    { ...signed, walletEnabled: "true" }, { ...signed, walletEnabled: undefined },
    { ...signed, dbPath: null }, { ...signed, walletAddress: "" }, { ...signed, conwayApiUrl: false },
    { ...signed, sandboxId: 123 }, { ...signed, chainType: "invalid" }, { ...signed, conwayApiKey: [] },
    { backend: "local", dbPath: "" }, { backend: "local", dbPath: ":memory:" },
    { backend: "local", inferenceModel: 42 }, { backend: "local", logLevel: "all" },
    { backend: "local", maxTokensPerTurn: 0 }, { backend: "local", maxTokensPerTurn: 1.1 },
  ])("refuses invalid profile #%# without probing the provisioning file", (bad) => {
    write(bad);
    expect(loadRuntimeConfig).toThrow();
    expect(loadConfig).toThrow();
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
    expect(fs.readFileSync(file, "utf8")).toEqual(JSON.stringify(bad));
  });

  it("does not leak malformed JSON in diagnostics or replace it", () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(file, "private-text not JSON");
    for (const load of [loadRuntimeConfig, loadConfig, loadProfileStatus]) {
      expect(load).toThrow(/^Cannot read automaton.json\. Check permissions and JSON before starting\.$/);
    }
    expect(saveNewLocalConfig).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe("private-text not JSON");
    expect(provision.loadApiKeyFromConfig).not.toHaveBeenCalled();
  });

  it("distinguishes a dangling link from absence", () => {
    fs.mkdirSync(dir);
    const target = path.join(dir, "missing");
    fs.symlinkSync(target, file);
    expect(loadRuntimeConfig).toThrow(/Cannot read/);
    expect(saveNewLocalConfig).toThrow();
    expect(fs.readlinkSync(file)).toBe(target);
    expect(fs.existsSync(target)).toBe(false);
  });

  it("rejects a directory at the file name", () => {
    fs.mkdirSync(file, { recursive: true });
    expect(loadRuntimeConfig).toThrow(/Cannot read/);
  });
});
