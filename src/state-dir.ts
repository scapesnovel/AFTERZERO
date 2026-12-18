/**
 * AFTERZERO: the state directory
 *
 * The directory under the home directory that holds the wallet, the
 * configuration with its API keys, the database, the skills and the agent's
 * own notes. Its name is `~/.afterzero`. An install made before the rename
 * has it as `~/.automaton`, the name the upstream project uses.
 *
 * This module answers one question, "which directory is in use?", and holds
 * the one-time move from the old name to the new one.
 *
 * The rule for everything here: a wallet is never copied, never deleted, and
 * never replaced by a new one without the user seeing why.
 *
 * Nothing runs when the module is loaded, and nothing is remembered between
 * calls: each answer is read from the disk. The migration is a function that
 * is given the home directory, and only `src/index.ts` calls it with the
 * real one, so running the tests can never move a directory of the person
 * who runs them.
 */

import fs from "fs";
import path from "path";
import {
  LEGACY_STATE_DIR_NAME,
  PRODUCT_NAME,
  STATE_DIR_NAME,
} from "./branding.js";

/** The file in the state directory that holds the private key. */
export const WALLET_FILENAME = "wallet.json";

/** The home directory, as the rest of the runtime reads it. */
export function homeDir(): string {
  return process.env.HOME || "/root";
}

/** The two places the state directory can be, for one home directory. */
export interface StateDirLocations {
  /** `<home>/.afterzero` */
  readonly current: string;
  /** `<home>/.automaton` */
  readonly legacy: string;
}

export function stateDirLocations(home: string = homeDir()): StateDirLocations {
  return {
    current: path.join(home, STATE_DIR_NAME),
    legacy: path.join(home, LEGACY_STATE_DIR_NAME),
  };
}

/** Only a missing path is absent. A permissions error is not a fresh install. */
function inspectPath(target: string, followLinks = true): fs.Stats | undefined {
  try {
    return followLinks ? fs.statSync(target) : fs.lstatSync(target);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new StateDirError(`Cannot inspect ${target}: ${reasonOf(err)}`);
  }
}

/** True when the path is a directory, or a link that leads to one. */
function leadsToDirectory(target: string): boolean {
  return inspectPath(target)?.isDirectory() ?? false;
}

/** True when both paths lead to the same directory on the disk. */
function sameDirectory(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

function hasWallet(dir: string): boolean {
  return inspectPath(path.join(dir, WALLET_FILENAME)) !== undefined;
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ─── Which directory is in use ──────────────────────────────────

/**
 * The name of the state directory that is in use: `.afterzero` when it
 * exists, otherwise `.automaton` when that exists (an install from before
 * the rename that has not been moved), otherwise `.afterzero` (a new
 * install).
 */
export function stateDirName(home: string = homeDir()): string {
  const { current, legacy } = stateDirLocations(home);
  if (leadsToDirectory(current)) return STATE_DIR_NAME;
  if (leadsToDirectory(legacy)) return LEGACY_STATE_DIR_NAME;
  return STATE_DIR_NAME;
}

/** The state directory that is in use, as an absolute path. */
export function resolveStateDir(home: string = homeDir()): string {
  return path.join(home, stateDirName(home));
}

/**
 * The state directory that is in use, written with a tilde: `~/.afterzero`.
 * For texts shown to the user or the agent, and for paths that are stored
 * in the configuration.
 */
export function stateDirTilde(home: string = homeDir()): string {
  return `~/${stateDirName(home)}`;
}

/** The paths a new configuration starts with. */
export interface DefaultStatePaths {
  readonly heartbeatConfigPath: string;
  readonly dbPath: string;
  readonly skillsDir: string;
}

/** The default paths inside the state directory that is in use. */
export function defaultStatePaths(home: string = homeDir()): DefaultStatePaths {
  const dir = stateDirTilde(home);
  return {
    heartbeatConfigPath: `${dir}/heartbeat.yml`,
    dbPath: `${dir}/state.db`,
    skillsDir: `${dir}/skills`,
  };
}

// ─── Errors that stop the program ───────────────────────────────

/** A state of the two directories in which the program must not go on. */
export class StateDirError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateDirError";
  }
}

/**
 * Two different directories exist, the old one holds a wallet and the new
 * one does not. Going on would create a new wallet next to an existing one.
 */
export class StateDirConflictError extends StateDirError {
  readonly current: string;
  readonly legacy: string;

  constructor(current: string, legacy: string) {
    super(
      [
        `Two state directories were found, and ${PRODUCT_NAME} cannot tell which one is meant:`,
        `  ${current} holds no ${WALLET_FILENAME}`,
        `  ${legacy} holds a ${WALLET_FILENAME}`,
        `${PRODUCT_NAME} stopped, so that no new wallet is created next to an existing one.`,
        `To keep the existing wallet: move ${current} out of the way and start again. ${legacy} is then moved to ${current}.`,
        `To start with a new wallet on purpose: move ${legacy} out of the way and start again.`,
      ].join("\n"),
    );
    this.name = "StateDirConflictError";
    this.current = current;
    this.legacy = legacy;
  }
}

/**
 * The locations of the two directories when the old one holds a wallet that
 * the new one does not have, and the two are different directories. Null in
 * every other case.
 */
export function findStrandedWallet(home: string = homeDir()): StateDirLocations | null {
  const locations = stateDirLocations(home);
  const { current, legacy } = locations;
  if (!leadsToDirectory(current) || !leadsToDirectory(legacy)) return null;
  if (sameDirectory(current, legacy)) return null;
  if (hasWallet(current) || !hasWallet(legacy)) return null;
  return locations;
}

/**
 * Throws a StateDirConflictError when the old directory holds a wallet that
 * the directory in use does not have. Called before a new wallet is created.
 */
export function assertNoStrandedWallet(home: string = homeDir()): void {
  const stranded = findStrandedWallet(home);
  if (stranded) {
    throw new StateDirConflictError(stranded.current, stranded.legacy);
  }
}

// ─── The one-time move from the old name ────────────────────────

/**
 * What `migrateStateDir` found and did.
 *
 * - `fresh`: neither directory exists. The new one is created when it is
 *   first needed.
 * - `current`: only the new directory exists.
 * - `linked`: both names lead to the same directory.
 * - `moved`: the old directory was renamed, and a link was left in its place.
 * - `legacy-in-place`: the old directory could not be moved and is used
 *   where it is.
 * - `both`: two different directories exist. The new one is used and the
 *   old one is left alone.
 */
export type StateDirOutcome =
  | "fresh"
  | "current"
  | "linked"
  | "moved"
  | "legacy-in-place"
  | "both";

export interface StateDirMigration {
  readonly outcome: StateDirOutcome;
  /** The directory that is in use after the call. */
  readonly dir: string;
  /** What was done, for the user to read. Set when something was moved. */
  readonly notice?: string;
  /** What the user should know and may want to act on. */
  readonly warning?: string;
}

/**
 * Moves a state directory with the old name to the new name, once.
 *
 * The move is one `rename`: nothing is copied and nothing is deleted. A link
 * with the old name is left behind, so that every path stored before the
 * move still leads to the same files. When the link cannot be made, the
 * rename is undone.
 *
 * Throws a StateDirError where going on could cost the user a wallet or
 * leave stored paths that lead nowhere.
 *
 * @param home The home directory. There is no default on purpose: only the
 *   entry point of the program passes the real one.
 */
export function migrateStateDir(home: string): StateDirMigration {
  const { current, legacy } = stateDirLocations(home);
  const hasCurrent = leadsToDirectory(current);
  const hasLegacy = leadsToDirectory(legacy);

  if (!hasCurrent && !hasLegacy) {
    return { outcome: "fresh", dir: current };
  }

  if (hasCurrent && !hasLegacy) {
    return { outcome: "current", dir: current };
  }

  if (hasCurrent && hasLegacy) {
    if (sameDirectory(current, legacy)) {
      return { outcome: "linked", dir: current };
    }
    assertNoStrandedWallet(home);
    return {
      outcome: "both",
      dir: current,
      warning:
        `Two state directories exist. ${current} is in use. ` +
        `${legacy} is left alone; it may belong to an install of the upstream Automaton.`,
    };
  }

  // Only the old name leads to a directory. If it is itself a symlink,
  // rename would replace a regular file or dangling link at the new name.
  if (inspectPath(current, false)) {
    return {
      outcome: "legacy-in-place",
      dir: legacy,
      warning: `${current} is occupied. Nothing was changed and ${legacy} stays in use.`,
    };
  }

  try {
    fs.renameSync(legacy, current);
  } catch (err) {
    return {
      outcome: "legacy-in-place",
      dir: legacy,
      warning:
        `The state directory ${legacy} could not be renamed to ${current} (${reasonOf(err)}). ` +
        `Nothing was changed and ${legacy} stays in use. ${PRODUCT_NAME} tries again at the next start. ` +
        `If the directory cannot be renamed at all (a mounted volume, for example), ` +
        `a link ends this message: ln -s ${LEGACY_STATE_DIR_NAME} ${current}`,
    };
  }

  try {
    // A relative link: it still works after the home directory is moved.
    fs.symlinkSync(STATE_DIR_NAME, legacy, "dir");
  } catch (linkErr) {
    // Never roll back over a path created since the move. If someone
    // already restored the same link, no further action is necessary.
    if (inspectPath(legacy, false)) {
      if (sameDirectory(current, legacy)) return { outcome: "linked", dir: current };
      throw new StateDirError(
        `${PRODUCT_NAME} moved the state directory to ${current}, but ${legacy} is now occupied. ` +
        `Both paths were left intact. Check them before restarting.`,
      );
    }
    try {
      fs.renameSync(current, legacy);
    } catch (undoErr) {
      throw new StateDirError(
        [
          `The state directory was renamed from ${legacy} to ${current}, but the link that keeps the old name working could not be made (${reasonOf(linkErr)}), and the rename could not be undone (${reasonOf(undoErr)}).`,
          `No file was lost: everything is in ${current}.`,
          `${PRODUCT_NAME} stopped, because paths stored before now lead nowhere. Make the link by hand and start again:`,
          `  ln -s ${STATE_DIR_NAME} ${legacy}`,
        ].join("\n"),
      );
    }
    return {
      outcome: "legacy-in-place",
      dir: legacy,
      warning:
        `The state directory ${legacy} was not moved to ${current}: the link that keeps the old name working could not be made (${reasonOf(linkErr)}), so the rename was undone. ` +
        `Nothing was changed and ${legacy} stays in use. ${PRODUCT_NAME} tries again at the next start.`,
    };
  }

  return {
    outcome: "moved",
    dir: current,
    notice:
      `The state directory was renamed from ${legacy} to ${current}. Nothing was copied or deleted. ` +
      `${legacy} is now a link to it, so paths stored before still lead to the same files.`,
  };
}
