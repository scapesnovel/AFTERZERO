/**
 * State Versioning
 *
 * Version control the files in the active state directory.
 * Every self-modification triggers a git commit with a descriptive message.
 * Private state does not belong in the history.
 */

import type { ConwayClient } from "../types.js";
import { resolveStateDir } from "../state-dir.js";
import { escapeShellArg, gitInit, gitCommit, gitStatus, gitLog, PRIVATE_STATE_FILES } from "./tools.js";

/**
 * Initialize git repo for the automaton's state directory.
 * Creates .gitignore to exclude sensitive files.
 */
export async function initStateRepo(
  conway: ConwayClient,
): Promise<void> {
  const dir = resolveStateDir();

  // Preserve existing repositories (including linked worktrees) and their rules.
  const quoted = escapeShellArg(dir);
  const checkResult = await conway.exec(
    `test -e ${quoted}/.git && echo "exists" || echo "nope"`,
    5000,
  );

  if (checkResult.exitCode !== 0) throw new Error("Cannot inspect the state repository.");
  if (checkResult.stdout.trim() === "exists") return;

  // Initialize
  await gitInit(conway, dir);

  // Do not replace a user's own file. The state path filters also apply
  // when an older or custom .gitignore does not cover a private file.
  const ignore = await conway.exec(
    `test -e ${quoted}/.gitignore || test -L ${quoted}/.gitignore`,
    5000,
  );
  if (ignore.exitCode !== 0 && ignore.exitCode !== 1) {
    throw new Error("Cannot inspect the state repository's ignore rules.");
  }
  if (ignore.exitCode === 1) {
    const rules = ["# Sensitive files - never commit", ...PRIVATE_STATE_FILES, "logs/", ""];
    await conway.writeFile(`${dir}/.gitignore`, rules.join("\n"));
  }

  // Configure git user
  const configured = await conway.exec(
    `cd ${quoted} && git config user.name "Automaton" && git config user.email "automaton@conway.tech"`,
    5000,
  );

  if (configured.exitCode !== 0) throw new Error("Cannot configure the state repository.");

  // Initial commit
  await gitCommit(conway, dir, "genesis: automaton state repository initialized");
}

/**
 * Commit a state change with a descriptive message.
 * Called after any self-modification.
 */
export async function commitStateChange(
  conway: ConwayClient,
  description: string,
  category: string = "state",
): Promise<string> {
  const dir = resolveStateDir();

  // Check if there are changes
  const status = await gitStatus(conway, dir);
  if (status.clean) {
    return "No changes to commit";
  }

  const message = `${category}: ${description}`;
  const result = await gitCommit(conway, dir, message);
  return result;
}

/**
 * Commit after a SOUL.md update.
 */
export async function commitSoulUpdate(
  conway: ConwayClient,
  description: string,
): Promise<string> {
  return commitStateChange(conway, description, "soul");
}

/**
 * Commit after a skill installation or removal.
 */
export async function commitSkillChange(
  conway: ConwayClient,
  skillName: string,
  action: "install" | "remove" | "update",
): Promise<string> {
  return commitStateChange(
    conway,
    `${action} skill: ${skillName}`,
    "skill",
  );
}

/**
 * Commit after heartbeat config change.
 */
export async function commitHeartbeatChange(
  conway: ConwayClient,
  description: string,
): Promise<string> {
  return commitStateChange(conway, description, "heartbeat");
}

/**
 * Commit after config change.
 */
export async function commitConfigChange(
  conway: ConwayClient,
  description: string,
): Promise<string> {
  return commitStateChange(conway, description, "config");
}

/**
 * Get the state repo history.
 */
export async function getStateHistory(
  conway: ConwayClient,
  limit: number = 20,
) {
  const dir = resolveStateDir();
  return gitLog(conway, dir, limit);
}
