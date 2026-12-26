/** Route an already validated command. Only one branch can start a signed service. */
import { runLocal } from "./agent/local-runtime.js";
import { LOCAL_WAIT_HINT } from "./agent/local-cycle.js";
import { selectBackend, requireSignedWallet, type SignedBackend } from "./backends/index.js";
import { commandHint, helpText, PRODUCT_NAME, versionLine } from "./branding.js";
import { loadProfileStatus, resolvePath } from "./config.js";
import { getOrCreateLocalIdentity } from "./identity/local.js";
import { runHostingCommand } from "./hosting/command.js";
import { runEarnCommand } from "./economy/earn/command.js";
import { runScoutCommand } from "./economy/scout/command.js";
import { runTrialCommand } from "./economy/trial-command.js";
import { runOpportunityCommand } from "./economy/command.js";
import { runLedgerCommand } from "./ledger/command.js";
import { runOwnWalletCommand } from "./own-wallet/command.js";
import { runProposalsCommand } from "./proposals/command.js";
import { runAccountCommand } from "./accounts/owner.js";
import { provision, saveProvisioning } from "./identity/provision.js";
import { createLogger } from "./observability/logger.js";
import {
  initWalletOnly, requireConwayProfile, selectStartup, type RuntimeCommand,
} from "./runtime-command.js";
import { homeDir, migrateStateDir } from "./state-dir.js";
import { runCheckpoint } from "./state/checkpoint.js";
import { createDatabase, getLocalActivity } from "./state/database.js";
import type { ConwayConfig, LocalConfig } from "./types.js";

const logger = createLogger("main");

type RunSigned = (config: ConwayConfig, backend: SignedBackend) => Promise<void>;

export async function runCommand(command: RuntimeCommand, runSigned: RunSigned): Promise<void> {
  switch (command.action) {
    case "--version": return logger.info(versionLine());
    case "--help": return logger.info(helpText());
    case "--snapshot":
    case "--restore": {
      const result = await runCheckpoint(command);
      process.stdout.write(JSON.stringify(result) + "\n");
      return;
    }
    case "--hosting":
      process.stdout.write(await runHostingCommand(command));
      return;
    case "--earn":
      process.stdout.write(await runEarnCommand(command));
      return;
    case "--scout":
      process.stdout.write(runScoutCommand(command));
      return;
    case "--trial": {
      const { ok, output } = runTrialCommand(command);
      process.stdout.write(JSON.stringify(output) + "\n");
      if (!ok) process.exitCode = 1;
      return;
    }
    case "--opportunities": {
      const result = await runOpportunityCommand(command);
      process.stdout.write(JSON.stringify(result) + "\n");
      return;
    }
    case "--ledger": {
      const result = await runLedgerCommand(command);
      process.stdout.write(result + "\n");
      return;
    }
    case "--own-wallet": {
      const result = await runOwnWalletCommand(command);
      process.stdout.write(JSON.stringify(result) + "\n");
      return;
    }
    case "--proposals":
      process.stdout.write(JSON.stringify(runProposalsCommand(command)) + "\n");
      return;
    case "--accounts":
      process.stdout.write(JSON.stringify(await runAccountCommand(command)) + "\n");
      return;
    case "usage":
      logger.info(`Run "${commandHint("--help")}" for usage information.`);
      logger.info(`Run "${commandHint("--run")}" to start the selected backend (local on a fresh install).`);
      return;
  }

  const migration = migrateStateDir(homeDir());
  if (migration.notice) console.error(migration.notice);
  if (migration.warning) console.error(`Warning: ${migration.warning}`);

  switch (command.action) {
    case "--status": return showStatus();
    case "init-wallet":
      logger.info(JSON.stringify(await initWalletOnly(migration)));
      return;
    case "setup-conway": {
      const { runSetupWizard } = await import("./setup/wizard.js");
      try {
        await runSetupWizard(migration);
      } finally {
        const { closePrompts } = await import("./setup/prompts.js");
        closePrompts();
      }
      return;
    }
    case "--provision": {
      const config = requireConwayProfile();
      const { chainIdentity } = requireSignedWallet(config);
      try {
        const result = await provision(chainIdentity, config.conwayApiUrl);
        saveProvisioning(result.apiKey, result.walletAddress, "w");
      } catch {
        throw new Error("Conway provisioning failed. Check the endpoint and installation before retrying.");
      }
      logger.info("Conway key saved in config.json. A key in automaton.json still takes precedence.");
      return;
    }
    case "--pick-model": {
      const config = requireConwayProfile();
      const { runModelPicker } = await import("./setup/model-picker.js");
      return runModelPicker(config);
    }
    case "--configure": {
      const config = requireConwayProfile();
      const { runConfigure } = await import("./setup/configure.js");
      return runConfigure(config);
    }
    case "--init":
    case "--setup":
    case "--run": {
      const config = selectStartup(command, migration);
      if (config.backend === "conway") {
        if (command.action !== "--run") throw new Error("Signed setup requires a fresh installation.");
        return runSigned(config, selectBackend(config));
      }
      if (command.action === "--run") return startLocal(config);
      const db = createDatabase(resolvePath(config.dbPath));
      try {
        const identity = getOrCreateLocalIdentity(db);
        logger.info(JSON.stringify({
          backend: config.backend, localId: identity.id, createdAt: identity.createdAt, configDir: migration.dir,
        }));
        if (command.action === "--setup") {
          logger.info(`Start with ${commandHint("--run")}. The model can keep notes, read its books and wallet and propose entries.`);
          if (!config.inferenceModel || !config.ollamaBaseUrl) logger.info(LOCAL_WAIT_HINT);
        }
      } finally {
        db.close();
      }
    }
  }
}

async function startLocal(config: LocalConfig): Promise<void> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    await runLocal(config, controller.signal);
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

function showStatus(): void {
  const config = loadProfileStatus();
  if (!config) {
    logger.info(`No profile found. On a fresh installation use ${commandHint("--init")} for local mode.`);
    return;
  }
  const local = config.backend === "local";
  const db = createDatabase(resolvePath(config.dbPath), local ? "all" : "signed");
  try {
    const lines = [`=== ${PRODUCT_NAME} STATUS ===`, `Name: ${config.name}`, `Backend: ${config.backend}`];
    if (local) {
      const activity = getLocalActivity(db, 0);
      lines.push(`Local ID: ${activity.id ?? "not initialized"}`, `Last tick: ${activity.heartbeat ?? "none"}`,
        `State: ${activity.state}`, `Last tier: ${activity.lastTier}`, `Turns: ${activity.count}`,
        `Hosting: ${activity.hosting} (${commandHint("--hosting")})`,
        `Own wallet: ${activity.wallet} (${commandHint("--own-wallet")})`,
        `Proposals: ${activity.proposals} (${commandHint("--proposals")})`);
    } else {
      const children = db.getChildren();
      lines.push(
        `Address: ${config.walletAddress ?? "not set"}`, `Creator: ${config.creatorAddress ?? "not set"}`,
        `Sandbox: ${config.sandboxId || "none"}`, `State: ${db.getAgentState()}`, `Turns: ${db.getTurnCount()}`,
        `Tools: ${db.getInstalledTools().length} installed`, `Skills: ${db.getSkills(true).length} active`,
        `Heartbeats: ${db.getHeartbeatEntries().filter((h) => h.enabled).length} active`,
        `Children: ${children.filter((c) => c.status !== "dead").length} alive / ${children.length} total`,
        `Agent ID: ${db.getRegistryEntry()?.agentId || "not registered"}`,
      );
    }
    lines.push(`Model: ${config.inferenceModel ?? "not set"}`, `Version: ${config.version}`);
    logger.info(lines.join("\n"));
  } finally {
    db.close();
  }
}
