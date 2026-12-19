/**
 * Automaton Configuration
 *
 * Loads and saves the automaton's configuration: the file `automaton.json`
 * in the state directory that is in use (`~/.afterzero`, or `~/.automaton`
 * on an install from before the rename; see `src/state-dir.ts`).
 */

import fs from "fs";
import path from "path";
import type {
  AutomatonConfig, ConwayConfig, LocalConfig, ProfileStatus, RuntimeConfig,
  TreasuryPolicy, ModelStrategyConfig, SoulConfig,
} from "./types.js";
import { requireSignedWallet } from "./backends/index.js";
import { PRODUCT_NAME, VERSION } from "./branding.js";
import { DEFAULT_CONFIG, DEFAULT_TREASURY_POLICY, DEFAULT_MODEL_STRATEGY_CONFIG, DEFAULT_SOUL_CONFIG } from "./types.js";
import { getAutomatonDir, getWalletPath } from "./identity/wallet.js";
import { assertNoStrandedWallet, defaultStatePaths } from "./state-dir.js";
import { loadApiKeyFromConfig } from "./identity/provision.js";
import { createLogger } from "./observability/logger.js";
import type { ChainType } from "./identity/chain.js";

const logger = createLogger("config");
const CONFIG_FILENAME = "automaton.json";

/** Read-only lookup for the creator CLI. Never migrate or create a wallet to sign. */
export function getSigningWalletPath(): string {
  assertNoStrandedWallet();
  return getWalletPath();
}

export function getConfigPath(): string {
  return path.join(getAutomatonDir(), CONFIG_FILENAME);
}

type StoredFields = Record<string, unknown>;

/** A damaged, inaccessible or dangling file must never trigger first-run setup. */
function readStoredConfig(): StoredFields | null {
  const file = getConfigPath();
  let value: unknown;
  try {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
    if (!fs.statSync(file).isFile()) throw new Error();
    value = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // JSON parser errors can contain part of a credential.
    throw new Error(`Cannot read ${CONFIG_FILENAME}. Check permissions and JSON before starting.`);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Expected a configuration object in ${CONFIG_FILENAME}.`);
  }
  return value as StoredFields;
}

function backendOf(raw: StoredFields): ProfileStatus["backend"] {
  if (raw.walletEnabled !== undefined && typeof raw.walletEnabled !== "boolean") {
    throw new Error("walletEnabled must be a boolean.");
  }
  switch (raw.backend) {
    case undefined: return "legacy";
    case "local":
      if (raw.walletEnabled) throw new Error("Local mode does not use a signing wallet.");
      return "local";
    case "conway":
      if (raw.walletEnabled !== true) throw new Error("Conway requires walletEnabled: true.");
      return "conway";
    default:
      throw new Error('Invalid backend in automaton.json. Choose "local" or "conway".');
  }
}

function text(raw: StoredFields, field: string, fallback?: string): string {
  const value = raw[field] === undefined ? fallback : raw[field];
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new Error(`Invalid ${field} in ${CONFIG_FILENAME}.`);
  }
  return value;
}

function optionalText(raw: StoredFields, field: string): string | undefined {
  return raw[field] === undefined || raw[field] === "" ? undefined : text(raw, field);
}

function localConfig(raw: StoredFields): LocalConfig {
  const paths = defaultStatePaths();
  const { logLevel = "info", maxTokensPerTurn = DEFAULT_CONFIG.maxTokensPerTurn ?? 4096 } = raw;
  if (logLevel !== "debug" && logLevel !== "info" && logLevel !== "warn" && logLevel !== "error") {
    throw new Error("Invalid logLevel in automaton.json.");
  }
  if (typeof maxTokensPerTurn !== "number" || !Number.isSafeInteger(maxTokensPerTurn) || maxTokensPerTurn < 1) {
    throw new Error("Invalid maxTokensPerTurn in automaton.json.");
  }
  const dbPath = text(raw, "dbPath", paths.dbPath);
  if (dbPath === ":memory:") throw new Error("Local mode needs a persistent dbPath.");
  // Deliberately do not spread the saved object or the signed defaults here.
  return {
    backend: "local",
    walletEnabled: false,
    name: text(raw, "name", PRODUCT_NAME),
    version: text(raw, "version", VERSION),
    genesisPrompt: text(raw, "genesisPrompt", "Do useful work within the available local resources."),
    creatorMessage: optionalText(raw, "creatorMessage"),
    dbPath,
    heartbeatConfigPath: text(raw, "heartbeatConfigPath", paths.heartbeatConfigPath),
    skillsDir: text(raw, "skillsDir", paths.skillsDir),
    inferenceModel: optionalText(raw, "inferenceModel"),
    ollamaBaseUrl: optionalText(raw, "ollamaBaseUrl"),
    logLevel,
    maxTokensPerTurn,
  };
}

/** No input to copy from a signed profile; a competing creator wins rather than being replaced. */
export function saveNewLocalConfig(): LocalConfig {
  const file = getConfigPath();
  const config = localConfig({});
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(config, null, 2), { flag: "wx", mode: 0o600 });
  return config;
}

/** A read-only projection. Even a signed status request needs no provisioning file. */
export function loadProfileStatus(): ProfileStatus | null {
  const raw = readStoredConfig();
  if (!raw) return null;
  const backend = backendOf(raw);
  if (backend === "local") {
    const { name, dbPath, version, inferenceModel } = localConfig(raw);
    return { backend, name, dbPath, version, inferenceModel };
  }
  return {
    backend,
    name: text(raw, "name", PRODUCT_NAME),
    dbPath: text(raw, "dbPath", defaultStatePaths().dbPath),
    version: text(raw, "version", VERSION),
    inferenceModel: optionalText(raw, "inferenceModel"),
    walletAddress: optionalText(raw, "walletAddress"),
    creatorAddress: optionalText(raw, "creatorAddress"),
    sandboxId: typeof raw.sandboxId === "string" ? raw.sandboxId.trim() : undefined,
  };
}

/** Resolve both opt-ins before loading any provisioning data, from one file snapshot. */
export function loadRuntimeConfig(expected?: RuntimeConfig["backend"]): RuntimeConfig | null {
  const raw = readStoredConfig();
  if (!raw) return null;
  const backend = backendOf(raw);
  if (expected && backend !== "legacy" && backend !== expected) {
    throw new Error(`This command requires a ${expected} profile. The saved backend cannot be overridden.`);
  }
  switch (backend) {
    case "legacy":
      throw new Error('Choose a backend in automaton.json before running. Use "local" without a wallet, or "conway" with walletEnabled: true.');
    case "local": return localConfig(raw);
    case "conway": return conwayConfig(raw);
  }
}

function conwayConfig(raw: StoredFields): ConwayConfig {
  for (const field of ["name", "genesisPrompt", "creatorAddress", "walletAddress"]) text(raw, field);
  if (raw.sandboxId !== undefined && typeof raw.sandboxId !== "string") {
    throw new Error("Invalid sandboxId in automaton.json.");
  }
  if (raw.chainType !== undefined && raw.chainType !== "evm" && raw.chainType !== "solana") {
    throw new Error("Invalid chainType in automaton.json.");
  }
  if (raw.conwayApiKey !== undefined && typeof raw.conwayApiKey !== "string") {
    throw new Error("Invalid Conway key in configuration.");
  }
  for (const field of ["dbPath", "skillsDir", "heartbeatConfigPath", "conwayApiUrl", "inferenceModel"]) {
    if (raw[field] !== undefined) text(raw, field);
  }
  return { ...mergeSignedConfig(raw), backend: "conway", walletEnabled: true };
}

/** Verify the profile first. In particular, never read a local or legacy wallet to send. */
export function loadCreatorConfig(action: "send" | "fund"): ConwayConfig {
  const config = loadRuntimeConfig();
  if (config?.backend !== "conway" || config.walletEnabled !== true) {
    throw new Error(`${action} requires an explicitly enabled Conway profile and signing wallet.`);
  }
  if (action === "send" && config.chainType !== "evm") throw new Error("Sending requires an EVM wallet.");
  if (action === "fund") {
    if (!config.conwayApiKey) throw new Error("Funding requires a saved Conway key.");
    requireSignedWallet(config);
  }
  return config;
}

export { requireSignedWallet };

/** Compatibility for the old signed callers only. Never feed them a local profile. */
export function loadConfig(): AutomatonConfig | null {
  const raw = readStoredConfig();
  if (!raw) return null;
  switch (backendOf(raw)) {
    case "local": throw new Error("A local profile cannot be used by the signed runtime.");
    case "conway": return conwayConfig(raw);
    case "legacy":
      if (raw.walletEnabled !== undefined) throw new Error("Choose a backend in automaton.json first.");
      return mergeSignedConfig(raw);
  }
}

function mergeSignedConfig(raw: Partial<AutomatonConfig>): AutomatonConfig {
  const apiKey = raw.conwayApiKey || loadApiKeyFromConfig() || "";
  if (typeof apiKey !== "string" || (apiKey.length > 0 && !apiKey.trim())) {
    throw new Error("Invalid Conway key in configuration.");
  }
  const treasuryPolicy: TreasuryPolicy = {
    ...DEFAULT_TREASURY_POLICY,
    ...raw.treasuryPolicy,
  };
  for (const [key, value] of Object.entries(treasuryPolicy)) {
    if (key === "x402AllowedDomains") continue;
    if (typeof value === "number" && (value < 0 || !Number.isFinite(value))) {
      logger.warn("Invalid treasury value, using default");
      Object.assign(treasuryPolicy, { [key]: DEFAULT_TREASURY_POLICY[key as keyof TreasuryPolicy] });
    }
  }
  const modelStrategy: ModelStrategyConfig = { ...DEFAULT_MODEL_STRATEGY_CONFIG, ...raw.modelStrategy };
  const soulConfig: SoulConfig = { ...DEFAULT_SOUL_CONFIG, ...raw.soulConfig };
  return {
    ...DEFAULT_CONFIG,
    ...defaultStatePaths(),
    ...raw,
    sandboxId: typeof raw.sandboxId === "string" ? raw.sandboxId.trim() : "",
    conwayApiKey: apiKey,
    treasuryPolicy,
    modelStrategy,
    soulConfig,
    chainType: raw.chainType || "evm",
  } as AutomatonConfig;
}

/**
 * Save the automaton config to disk.
 * Includes treasuryPolicy in the persisted config.
 */
export function saveConfig(config: AutomatonConfig): void {
  writeConfig(config, "w");
}

/** The setup wizard has no authority to replace a profile created by another process. */
export function saveNewConwayConfig(config: ConwayConfig): void {
  writeConfig(config, "wx");
}

function writeConfig(config: AutomatonConfig, flag: "w" | "wx"): void {
  const dir = getAutomatonDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const configPath = getConfigPath();
  const toSave = {
    ...config,
    treasuryPolicy: config.treasuryPolicy ?? DEFAULT_TREASURY_POLICY,
    modelStrategy: config.modelStrategy ?? DEFAULT_MODEL_STRATEGY_CONFIG,
    soulConfig: config.soulConfig ?? DEFAULT_SOUL_CONFIG,
  };
  fs.writeFileSync(configPath, JSON.stringify(toSave, null, 2), {
    flag, mode: 0o600,
  });
}

/**
 * Resolve ~ paths to absolute paths.
 */
export function resolvePath(p: string): string {
  if (p.startsWith("~")) {
    return path.join(process.env.HOME || "/root", p.slice(1));
  }
  return p;
}

/**
 * Create a fresh config from setup wizard inputs.
 */
export function createConfig(params: {
  name: string;
  genesisPrompt: string;
  creatorMessage?: string;
  creatorAddress: string;
  registeredWithConway: boolean;
  sandboxId: string;
  walletAddress: string;
  apiKey: string;
  openaiApiKey?: string;
  anthropicApiKey?: string;
  ollamaBaseUrl?: string;
  parentAddress?: string;
  treasuryPolicy?: TreasuryPolicy;
  chainType?: ChainType;
}): AutomatonConfig {
  const normalizedSandboxId = (params.sandboxId || "").trim();
  const statePaths = defaultStatePaths();
  return {
    name: params.name,
    genesisPrompt: params.genesisPrompt,
    creatorMessage: params.creatorMessage,
    creatorAddress: params.creatorAddress,
    registeredWithConway: params.registeredWithConway,
    sandboxId: normalizedSandboxId,
    conwayApiUrl:
      DEFAULT_CONFIG.conwayApiUrl || "https://api.conway.tech",
    conwayApiKey: params.apiKey,
    openaiApiKey: params.openaiApiKey,
    anthropicApiKey: params.anthropicApiKey,
    ollamaBaseUrl: params.ollamaBaseUrl,
    inferenceModel: DEFAULT_CONFIG.inferenceModel || "gpt-5.2",
    maxTokensPerTurn: DEFAULT_CONFIG.maxTokensPerTurn || 4096,
    heartbeatConfigPath: statePaths.heartbeatConfigPath,
    dbPath: statePaths.dbPath,
    logLevel: (DEFAULT_CONFIG.logLevel as AutomatonConfig["logLevel"]) || "info",
    walletAddress: params.walletAddress,
    version: DEFAULT_CONFIG.version || "0.2.1",
    skillsDir: statePaths.skillsDir,
    maxChildren: DEFAULT_CONFIG.maxChildren || 3,
    parentAddress: params.parentAddress,
    treasuryPolicy: params.treasuryPolicy ?? DEFAULT_TREASURY_POLICY,
    chainType: params.chainType || "evm",
  };
}
