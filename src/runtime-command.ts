/** Validate intent before migration. Never infer signing authority from a file or option alone. */
import fs from "node:fs";
import path from "node:path";
import { commandHint } from "./branding.js";
import { parseCheckpoint, type CheckpointCommand } from "./state/checkpoint.js";
import { parseHostingCommand, type HostingCommand } from "./hosting/command.js";
import { parseEarnCommand, type EarnCommand } from "./economy/earn/command.js";
import { parseScoutCommand, type ScoutCommand } from "./economy/scout/command.js";
import { parseTrialCommand, type TrialCommand } from "./economy/trial-command.js";
import { parseOpportunityCommand, type OpportunityCommand } from "./economy/command.js";
import { parseLedgerCommand, type LedgerCommand } from "./ledger/command.js";
import { parseOwnWalletCommand, type OwnWalletCommand } from "./own-wallet/command.js";
import { parseProposalsCommand, type ProposalsCommand } from "./proposals/command.js";
import { parseAccountCommand, type AccountCommand } from "./accounts/owner.js";
import { loadRuntimeConfig, saveNewLocalConfig } from "./config.js";
import { clearWalletInitializationTemporaries, getWallet, isWalletInitializationTemporary, readStoredWallet } from "./identity/wallet.js";
import type { ChainType } from "./identity/chain.js";
import { WALLET_FILENAME, type StateDirMigration } from "./state-dir.js";
import type { ConwayConfig, RuntimeConfig } from "./types.js";

type Startup = { action: "--init" | "--setup" | "--run"; explicitLocal: boolean };
export type RuntimeCommand = Startup | LedgerCommand | OpportunityCommand | TrialCommand | HostingCommand | EarnCommand | ScoutCommand | CheckpointCommand | OwnWalletCommand | ProposalsCommand | AccountCommand | {
  action: "usage" | "--help" | "--version" | "--status" | "--configure" | "--pick-model"
    | "--provision" | "init-wallet" | "setup-conway";
};

/** Closed grammar: a second command or a stray modifier must not trigger side effects. */
export function parseRuntimeCommand(args: readonly string[]): RuntimeCommand {
  if (args.includes("--version") || args.includes("-v")) return { action: "--version" };
  if (args.includes("--help") || args.includes("-h")) return { action: "--help" };
  if (!args.length) return { action: "usage" };

  const [action, ...options] = args;
  if (action === "--hosting") return parseHostingCommand(options);
  if (action === "--earn") return parseEarnCommand(options);
  if (action === "--scout") return parseScoutCommand(options);
  if (action === "--trial") return parseTrialCommand(options);
  if (action === "--opportunities") return parseOpportunityCommand(options);
  if (action === "--ledger") return parseLedgerCommand(options);
  if (action === "--own-wallet") return parseOwnWalletCommand(options);
  if (action === "--proposals") return parseProposalsCommand(options);
  if (action === "--accounts") return parseAccountCommand(options);
  if (action === "--snapshot" || action === "--restore") return parseCheckpoint(action, options);
  if (action === "--init" && options.length === 1 && options[0] === "--wallet") {
    return { action: "init-wallet" };
  }
  if (action === "--setup" && options.length === 3 && options[0] === "--backend" &&
      options[1] === "conway" && options[2] === "--wallet") {
    return { action: "setup-conway" };
  }
  if (action === "--init" || action === "--setup" || action === "--run") {
    const explicitLocal = options.length === 2 && options[0] === "--backend" && options[1] === "local";
    if (!options.length || explicitLocal) return { action, explicitLocal };
  }
  if (!options.length && (action === "--status" || action === "--provision" ||
      action === "--pick-model" || action === "--configure")) return { action };
  throw new Error(`Invalid command or options. See ${commandHint("--help")}.`);
}

function entries(dir: string): string[] {
  return fs.lstatSync(dir, { throwIfNoEntry: false }) ? fs.readdirSync(dir) : [];
}

function ambiguous({ outcome }: StateDirMigration): boolean {
  return outcome === "both" || outcome === "legacy-in-place";
}

/** Never rewrite a saved profile, even on an explicit request for local mode. */
export function selectStartup(command: Startup, migration: StateDirMigration): RuntimeConfig {
  const localOnly = command.explicitLocal || command.action !== "--run";
  const config = loadRuntimeConfig(localOnly ? "local" : undefined);
  if (config) return config;
  if (!command.explicitLocal && (ambiguous(migration) || entries(migration.dir).length)) {
    throw new Error(
      "Existing state without automaton.json. Restore the profile or inspect the files first. " +
      `To choose local mode explicitly, use ${commandHint("--setup --backend local")}.`,
    );
  }
  return saveNewLocalConfig();
}

export function requireConwayProfile(): ConwayConfig {
  const config = loadRuntimeConfig("conway");
  if (config?.backend !== "conway") throw new Error("An explicit Conway profile is required.");
  return config;
}

export function requireFreshSetup(migration: StateDirMigration): void {
  if (ambiguous(migration) || entries(migration.dir).length) {
    throw new Error("Signed setup requires a fresh state directory. Restore or inspect the existing installation.");
  }
}

/** Wallet-only initialization is not recovery, provisioning or permission to use a backend. */
export async function initWalletOnly(migration: StateDirMigration) {
  const files = entries(migration.dir);
  if (ambiguous(migration) || files.some((name) => name !== WALLET_FILENAME && name !== "genesis.json" && !isWalletInitializationTemporary(name))) {
    throw new Error("Wallet-only initialization requires a separate installation without an existing profile or database.");
  }
  clearWalletInitializationTemporaries(migration.dir);
  if (files.includes(WALLET_FILENAME)) {
    const wallet = readStoredWallet();
    if (!wallet) throw new Error("Missing wallet. Restore the original file.");
    return { address: wallet.chainIdentity.address, isNew: false, configDir: migration.dir };
  }
  let chain: ChainType = "evm";
  if (files.includes("genesis.json")) {
    try {
      const genesis = JSON.parse(fs.readFileSync(path.join(migration.dir, "genesis.json"), "utf8"));
      if (!genesis || typeof genesis !== "object" || Array.isArray(genesis)) throw new Error();
      if (genesis.chainType !== undefined) {
        if (genesis.chainType !== "solana" && genesis.chainType !== "evm") throw new Error();
        chain = genesis.chainType;
      }
    } catch {
      throw new Error("Check genesis.json and its chain type before initializing a wallet.");
    }
  }
  const { chainIdentity, isNew } = await getWallet(chain);
  return { address: chainIdentity.address, isNew, configDir: migration.dir };
}
