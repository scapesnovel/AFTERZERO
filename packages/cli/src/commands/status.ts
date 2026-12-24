/**
 * afterzero-cli status
 *
 * Show the current status of an automaton.
 */

import chalk from "chalk";
import { loadProfileStatus, resolvePath } from "afterzero/config.js";
import { createDatabase, getLocalActivity } from "afterzero/state/database.js";

const accent = chalk.rgb(131, 127, 255);

const config = loadProfileStatus();
if (!config) {
  console.log(chalk.red("No automaton configuration found."));
  process.exit(1);
}

const dbPath = resolvePath(config.dbPath);
const db = createDatabase(dbPath, config.backend === "local" ? "all" : "signed");

const local = config.backend === "local" ? getLocalActivity(db) : undefined;
const state = local?.state ?? db.getAgentState();
const turnCount = local?.count ?? db.getTurnCount();
const recentTurns = local?.turns ?? db.getRecentTurns(5);

function stateColor(s: string): string {
  switch (s) {
    case "normal": return chalk.green.bold(s);
    case "low_compute": return chalk.yellow.bold(s);
    case "critical": return chalk.red.bold(s);
    case "dead": return chalk.gray.bold(s);
    default: return chalk.white.bold(s);
  }
}

const divider = chalk.dim("─".repeat(52));
const label = (s: string) => chalk.dim(s.padEnd(12));

console.log("\n" + accent.bold(`  ◈ ${config.name}`) + "\n" + divider);
console.log(label("Backend") + chalk.white(config.backend));
if (local) {
  console.log(label("Local ID") + chalk.white(local.id ?? "not initialized"));
  console.log(label("Last tick") + chalk.white(local.heartbeat ?? "none"));
  console.log(label("Last tier") + chalk.white(local.lastTier));
  console.log(label("Hosting") + chalk.white(local.hosting));
  console.log(label("Own wallet") + chalk.white(local.wallet));
  console.log(label("Proposals") + chalk.white(local.proposals));
} else {
  console.log(label("Address") + chalk.white(config.walletAddress ?? "not set"));
  console.log(label("Creator") + chalk.white(config.creatorAddress ?? "not set"));
  console.log(label("Sandbox") + chalk.white(config.sandboxId || "none"));
  console.log(label("Tools") + chalk.yellow(`${db.getInstalledTools().length} installed`));
  console.log(label("Heartbeat") + chalk.yellow(`${db.getHeartbeatEntries().filter((h) => h.enabled).length} active`));
}
console.log(label("State") + stateColor(state));
console.log(label("Turns") + chalk.yellow(String(turnCount)));
console.log(label("Model") + chalk.white(config.inferenceModel ?? "not set"));
console.log(divider);

if (recentTurns.length > 0) {
  console.log(chalk.bold("\nRecent activity"));
  for (const turn of recentTurns) {
    const toolNames = turn.toolCalls.map((t) => t.name).join(", ");
    console.log(
      "  " + chalk.dim(turn.timestamp) + "  " +
      chalk.white(turn.thinking.slice(0, 80)) + chalk.dim("...") +
      (toolNames ? chalk.magenta(`  [${toolNames}]`) : "")
    );
  }
}

console.log();
db.close();
