/**
 * The state directory: which one is in use, and the one-time move from the
 * old name (`~/.automaton`) to the new one (`~/.afterzero`).
 *
 * Every test works in its own temporary home directory. The home directory
 * of the person who runs the tests is never read and never written.
 *
 * The rule these tests hold the module to: a wallet is never copied, never
 * deleted, and never replaced by a new one without the user seeing why.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { LEGACY_STATE_DIR_NAME, STATE_DIR_NAME } from "../branding.js";
import {
  StateDirConflictError,
  StateDirError,
  WALLET_FILENAME,
  assertNoStrandedWallet,
  defaultStatePaths,
  findStrandedWallet,
  homeDir,
  migrateStateDir,
  resolveStateDir,
  stateDirLocations,
  stateDirName,
  stateDirTilde,
} from "../state-dir.js";

const WALLET_BYTES = JSON.stringify({
  privateKey: "0x" + "ab".repeat(32),
  createdAt: "2026-01-01T00:00:00.000Z",
});

let home: string;
let current: string;
let legacy: string;
let savedHome: string | undefined;

function makeHome(): string {
  // realpath: the temporary directory is itself a link on some systems.
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-state-dir-")));
}

/** Makes a state directory the way the runtime does, with or without a wallet. */
function makeStateDir(dir: string, options: { wallet?: boolean } = {}): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, "automaton.json"), JSON.stringify({ name: "test" }), {
    mode: 0o600,
  });
  fs.mkdirSync(path.join(dir, "skills", "example"), { recursive: true });
  fs.writeFileSync(path.join(dir, "skills", "example", "SKILL.md"), "# Example\n");
  if (options.wallet) {
    fs.writeFileSync(path.join(dir, WALLET_FILENAME), WALLET_BYTES, { mode: 0o600 });
  }
}

function isLink(target: string): boolean {
  try {
    return fs.lstatSync(target).isSymbolicLink();
  } catch {
    return false;
  }
}

function isRealDirectory(target: string): boolean {
  try {
    return fs.lstatSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** True when anything has this name: a file, a directory, or a link that leads nowhere. */
function nameExists(target: string): boolean {
  try {
    fs.lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function readWallet(dir: string): string {
  return fs.readFileSync(path.join(dir, WALLET_FILENAME), "utf-8");
}

function walletInode(dir: string): number {
  return fs.statSync(path.join(dir, WALLET_FILENAME)).ino;
}

/** Every name under a directory, sorted, with links marked. Links are not followed. */
function listing(root: string): string[] {
  const names: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        names.push(`${relative} -> ${fs.readlinkSync(path.join(dir, entry.name))}`);
      } else if (entry.isDirectory()) {
        names.push(`${relative}/`);
        walk(path.join(dir, entry.name), relative);
      } else {
        names.push(relative);
      }
    }
  };
  walk(root, "");
  return names.sort();
}

function failure(code: string, text: string): NodeJS.ErrnoException {
  const err: NodeJS.ErrnoException = new Error(`${code}: ${text}`);
  err.code = code;
  return err;
}

beforeEach(() => {
  savedHome = process.env.HOME;
  home = makeHome();
  ({ current, legacy } = stateDirLocations(home));
});

afterEach(() => {
  vi.restoreAllMocks();
  if (savedHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = savedHome;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

describe("the two places the state directory can be", () => {
  it("names both under the home directory it is given", () => {
    expect(STATE_DIR_NAME).toBe(".afterzero");
    expect(LEGACY_STATE_DIR_NAME).toBe(".automaton");
    expect(stateDirLocations(home)).toEqual({
      current: path.join(home, ".afterzero"),
      legacy: path.join(home, ".automaton"),
    });
  });

  it("reads the home directory from HOME, and falls back to /root", () => {
    process.env.HOME = home;
    expect(homeDir()).toBe(home);
    expect(stateDirLocations().current).toBe(path.join(home, ".afterzero"));

    delete process.env.HOME;
    expect(homeDir()).toBe("/root");
  });

  it("keeps the wallet file name the runtime has always used", () => {
    expect(WALLET_FILENAME).toBe("wallet.json");
  });
});

describe("which state directory is in use", () => {
  it("is the new name on a new install", () => {
    expect(stateDirName(home)).toBe(".afterzero");
    expect(resolveStateDir(home)).toBe(current);
    expect(stateDirTilde(home)).toBe("~/.afterzero");
    expect(defaultStatePaths(home)).toEqual({
      heartbeatConfigPath: "~/.afterzero/heartbeat.yml",
      dbPath: "~/.afterzero/state.db",
      skillsDir: "~/.afterzero/skills",
    });
  });

  it("creates nothing when it is asked", () => {
    resolveStateDir(home);
    stateDirTilde(home);
    defaultStatePaths(home);
    findStrandedWallet(home);
    expect(listing(home)).toEqual([]);
  });

  it("is the old name while only the old directory exists", () => {
    makeStateDir(legacy, { wallet: true });
    expect(stateDirName(home)).toBe(".automaton");
    expect(resolveStateDir(home)).toBe(legacy);
    expect(stateDirTilde(home)).toBe("~/.automaton");
    expect(defaultStatePaths(home)).toEqual({
      heartbeatConfigPath: "~/.automaton/heartbeat.yml",
      dbPath: "~/.automaton/state.db",
      skillsDir: "~/.automaton/skills",
    });
  });

  it("is the new name when only the new directory exists", () => {
    makeStateDir(current, { wallet: true });
    expect(resolveStateDir(home)).toBe(current);
    expect(stateDirTilde(home)).toBe("~/.afterzero");
  });

  it("is the new name when both exist", () => {
    makeStateDir(current, { wallet: true });
    makeStateDir(legacy, { wallet: true });
    expect(resolveStateDir(home)).toBe(current);
  });

  it("does not take a plain file for a directory", () => {
    fs.writeFileSync(current, "not a directory");
    makeStateDir(legacy);
    expect(resolveStateDir(home)).toBe(legacy);
  });

  it("does not take a link that leads nowhere for a directory", () => {
    fs.symlinkSync(STATE_DIR_NAME, legacy, "dir");
    expect(resolveStateDir(home)).toBe(current);
  });

  it("reads the disk at every call and remembers nothing", () => {
    expect(resolveStateDir(home)).toBe(current);
    makeStateDir(legacy);
    expect(resolveStateDir(home)).toBe(legacy);
    makeStateDir(current);
    expect(resolveStateDir(home)).toBe(current);
  });

  it("uses HOME when no home directory is given", () => {
    process.env.HOME = home;
    makeStateDir(legacy);
    expect(resolveStateDir()).toBe(legacy);
    expect(stateDirTilde()).toBe("~/.automaton");
    expect(defaultStatePaths().dbPath).toBe("~/.automaton/state.db");
  });
});

describe("a wallet left behind in the old directory", () => {
  it("is found when the new directory exists without a wallet", () => {
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });
    expect(findStrandedWallet(home)).toEqual({ current, legacy });
    expect(() => assertNoStrandedWallet(home)).toThrow(StateDirConflictError);
  });

  it("is not reported on a new install", () => {
    expect(findStrandedWallet(home)).toBeNull();
    expect(() => assertNoStrandedWallet(home)).not.toThrow();
  });

  it("is not reported while the old directory is the one in use", () => {
    makeStateDir(legacy, { wallet: true });
    expect(findStrandedWallet(home)).toBeNull();
    expect(() => assertNoStrandedWallet(home)).not.toThrow();
  });

  it("is not reported when only the new directory exists", () => {
    makeStateDir(current);
    expect(findStrandedWallet(home)).toBeNull();
  });

  it("is not reported when the new directory has a wallet of its own", () => {
    makeStateDir(current, { wallet: true });
    makeStateDir(legacy, { wallet: true });
    expect(findStrandedWallet(home)).toBeNull();
    expect(() => assertNoStrandedWallet(home)).not.toThrow();
  });

  it("is not reported when the old directory has no wallet", () => {
    makeStateDir(current);
    makeStateDir(legacy);
    expect(findStrandedWallet(home)).toBeNull();
  });

  it("is not reported when both names lead to the same directory", () => {
    makeStateDir(current, { wallet: true });
    fs.symlinkSync(STATE_DIR_NAME, legacy, "dir");
    expect(findStrandedWallet(home)).toBeNull();

    // A wallet that is removed later is still not "left behind": it is one directory.
    fs.rmSync(path.join(current, WALLET_FILENAME));
    expect(findStrandedWallet(home)).toBeNull();
  });

  it("uses HOME when no home directory is given", () => {
    process.env.HOME = home;
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });
    expect(findStrandedWallet()).toEqual({ current, legacy });
    expect(() => assertNoStrandedWallet()).toThrow(StateDirConflictError);
  });
});

describe("migrateStateDir: nothing to move", () => {
  it("reports a new install and creates nothing", () => {
    expect(migrateStateDir(home)).toEqual({ outcome: "fresh", dir: current });
    expect(listing(home)).toEqual([]);
  });

  it("leaves an install that already has the new name alone", () => {
    makeStateDir(current, { wallet: true });
    const before = listing(home);
    expect(migrateStateDir(home)).toEqual({ outcome: "current", dir: current });
    expect(listing(home)).toEqual(before);
  });

  it("treats an old name that leads nowhere as a new install", () => {
    fs.symlinkSync(STATE_DIR_NAME, legacy, "dir");
    const before = listing(home);
    expect(migrateStateDir(home)).toEqual({ outcome: "fresh", dir: current });
    expect(listing(home)).toEqual(before);
  });
});

describe("migrateStateDir: the move", () => {
  it("renames the old directory and leaves a link with the old name", () => {
    makeStateDir(legacy, { wallet: true });
    const filesBefore = listing(legacy);
    const inodeBefore = walletInode(legacy);
    const dirInodeBefore = fs.statSync(legacy).ino;

    const result = migrateStateDir(home);

    expect(result.outcome).toBe("moved");
    expect(result.dir).toBe(current);
    expect(result.warning).toBeUndefined();
    expect(result.notice).toContain(legacy);
    expect(result.notice).toContain(current);

    // The new name is the directory itself, the old name is a link to it.
    expect(isRealDirectory(current)).toBe(true);
    expect(isLink(legacy)).toBe(true);
    expect(fs.statSync(current).ino).toBe(dirInodeBefore);
    expect(listing(current)).toEqual(filesBefore);
    expect(listing(home)).toContain(".automaton -> .afterzero");

    // The wallet is the same file: not a copy, and not changed.
    expect(walletInode(current)).toBe(inodeBefore);
    expect(readWallet(current)).toBe(WALLET_BYTES);
    expect(fs.statSync(path.join(current, WALLET_FILENAME)).mode & 0o777).toBe(0o600);
    expect(fs.statSync(current).mode & 0o777).toBe(0o700);

    // Paths stored before the move still lead to the same files.
    expect(readWallet(legacy)).toBe(WALLET_BYTES);
    expect(walletInode(legacy)).toBe(inodeBefore);

    expect(resolveStateDir(home)).toBe(current);
    expect(stateDirTilde(home)).toBe("~/.afterzero");
    expect(findStrandedWallet(home)).toBeNull();
  });

  it("leaves a relative link, so the home directory can be moved afterwards", () => {
    makeStateDir(legacy, { wallet: true });
    migrateStateDir(home);
    expect(fs.readlinkSync(legacy)).toBe(".afterzero");

    const movedHome = `${home}-moved`;
    fs.renameSync(home, movedHome);
    try {
      expect(readWallet(path.join(movedHome, ".automaton"))).toBe(WALLET_BYTES);
    } finally {
      fs.renameSync(movedHome, home);
    }
  });

  it("does nothing the second time", () => {
    makeStateDir(legacy, { wallet: true });
    expect(migrateStateDir(home).outcome).toBe("moved");
    const after = listing(home);
    const inodeAfter = walletInode(current);

    expect(migrateStateDir(home)).toEqual({ outcome: "linked", dir: current });
    expect(migrateStateDir(home)).toEqual({ outcome: "linked", dir: current });
    expect(listing(home)).toEqual(after);
    expect(walletInode(current)).toBe(inodeAfter);
  });

  it("moves a directory that has no wallet yet", () => {
    makeStateDir(legacy);
    expect(migrateStateDir(home).outcome).toBe("moved");
    expect(isRealDirectory(current)).toBe(true);
    expect(isLink(legacy)).toBe(true);
    expect(fs.existsSync(path.join(current, WALLET_FILENAME))).toBe(false);
  });

  it("moves an old name that is itself a link, and leaves the real directory where it is", () => {
    const real = path.join(home, "volume", "agent-state");
    makeStateDir(real, { wallet: true });
    fs.symlinkSync(real, legacy, "dir");
    const filesBefore = listing(real);
    const inodeBefore = walletInode(real);

    expect(migrateStateDir(home).outcome).toBe("moved");

    expect(isRealDirectory(real)).toBe(true);
    expect(listing(real)).toEqual(filesBefore);
    expect(fs.readlinkSync(current)).toBe(real);
    expect(fs.readlinkSync(legacy)).toBe(".afterzero");
    expect(walletInode(current)).toBe(inodeBefore);
    expect(walletInode(legacy)).toBe(inodeBefore);
    expect(readWallet(real)).toBe(WALLET_BYTES);
    expect(migrateStateDir(home)).toEqual({ outcome: "linked", dir: current });
  });

  it("accepts a link made by hand from the new name to the old directory", () => {
    // What the warning suggests for a directory that cannot be renamed.
    makeStateDir(legacy, { wallet: true });
    fs.symlinkSync(LEGACY_STATE_DIR_NAME, current, "dir");
    const before = listing(home);

    expect(migrateStateDir(home)).toEqual({ outcome: "linked", dir: current });
    expect(listing(home)).toEqual(before);
    expect(isRealDirectory(legacy)).toBe(true);
    expect(resolveStateDir(home)).toBe(current);
    expect(readWallet(current)).toBe(WALLET_BYTES);
  });

  it("works only in the home directory it is given", () => {
    const otherHome = makeHome();
    try {
      const other = stateDirLocations(otherHome);
      makeStateDir(other.legacy, { wallet: true });
      process.env.HOME = otherHome;
      const before = listing(otherHome);

      makeStateDir(legacy, { wallet: true });
      expect(migrateStateDir(home).outcome).toBe("moved");

      expect(process.env.HOME).toBe(otherHome);
      expect(listing(otherHome)).toEqual(before);
      expect(isRealDirectory(other.legacy)).toBe(true);
      expect(nameExists(other.current)).toBe(false);
    } finally {
      fs.rmSync(otherHome, { recursive: true, force: true });
    }
  });
});

describe("migrateStateDir: two different directories", () => {
  it("uses the new one and leaves the old one alone when both have a wallet", () => {
    makeStateDir(current, { wallet: true });
    makeStateDir(legacy, { wallet: true });
    fs.writeFileSync(path.join(legacy, WALLET_FILENAME), "the wallet of another install");
    const before = listing(home);

    const result = migrateStateDir(home);

    expect(result.outcome).toBe("both");
    expect(result.dir).toBe(current);
    expect(result.notice).toBeUndefined();
    expect(result.warning).toContain(current);
    expect(result.warning).toContain(legacy);
    expect(listing(home)).toEqual(before);
    expect(readWallet(current)).toBe(WALLET_BYTES);
    expect(readWallet(legacy)).toBe("the wallet of another install");
  });

  it("uses the new one when the old one has no wallet", () => {
    makeStateDir(current, { wallet: true });
    makeStateDir(legacy);
    expect(migrateStateDir(home).outcome).toBe("both");

    fs.rmSync(path.join(current, WALLET_FILENAME));
    expect(migrateStateDir(home).outcome).toBe("both");
  });

  it("stops when only the old one has a wallet, and changes nothing", () => {
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });
    const before = listing(home);
    const inodeBefore = walletInode(legacy);

    let thrown: unknown;
    try {
      migrateStateDir(home);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(StateDirConflictError);
    expect(thrown).toBeInstanceOf(StateDirError);
    const conflict = thrown as StateDirConflictError;
    expect(conflict.name).toBe("StateDirConflictError");
    expect(conflict.current).toBe(current);
    expect(conflict.legacy).toBe(legacy);
    expect(conflict.message).toContain(current);
    expect(conflict.message).toContain(legacy);
    expect(conflict.message).toContain("no new wallet is created");
    expect(conflict.message).toContain("To keep the existing wallet");
    expect(conflict.message).not.toContain("0x");

    expect(listing(home)).toEqual(before);
    expect(walletInode(legacy)).toBe(inodeBefore);
    expect(readWallet(legacy)).toBe(WALLET_BYTES);
    expect(fs.existsSync(path.join(current, WALLET_FILENAME))).toBe(false);
  });

  it("goes on after the user has moved the empty new directory out of the way", () => {
    makeStateDir(current);
    makeStateDir(legacy, { wallet: true });
    expect(() => migrateStateDir(home)).toThrow(StateDirConflictError);

    // What the message tells the user to do to keep the existing wallet.
    fs.renameSync(current, path.join(home, "afterzero-set-aside"));
    expect(migrateStateDir(home).outcome).toBe("moved");
    expect(readWallet(current)).toBe(WALLET_BYTES);
  });
});

describe("migrateStateDir: when the move cannot be made", () => {
  it("uses the old directory where it is when the rename fails", () => {
    makeStateDir(legacy, { wallet: true });
    const before = listing(home);
    const inodeBefore = walletInode(legacy);
    const rename = vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw failure("EBUSY", "resource busy or locked");
    });
    const link = vi.spyOn(fs, "symlinkSync");

    const result = migrateStateDir(home);

    expect(rename).toHaveBeenCalledTimes(1);
    expect(rename).toHaveBeenCalledWith(legacy, current);
    expect(link).not.toHaveBeenCalled();
    expect(result.outcome).toBe("legacy-in-place");
    expect(result.dir).toBe(legacy);
    expect(result.notice).toBeUndefined();
    expect(result.warning).toContain("EBUSY");
    expect(result.warning).toContain("Nothing was changed");
    expect(result.warning).toContain(`ln -s .automaton ${current}`);

    expect(listing(home)).toEqual(before);
    expect(walletInode(legacy)).toBe(inodeBefore);
    expect(resolveStateDir(home)).toBe(legacy);
  });

  it("uses the old directory where it is when a file has the new name", () => {
    // A real file at the destination must survive a migration attempt.
    makeStateDir(legacy, { wallet: true });
    fs.writeFileSync(current, "not a directory");
    const before = listing(home);

    const result = migrateStateDir(home);

    expect(result.outcome).toBe("legacy-in-place");
    expect(result.dir).toBe(legacy);
    expect(listing(home)).toEqual(before);
    expect(fs.readFileSync(current, "utf-8")).toBe("not a directory");
    expect(readWallet(legacy)).toBe(WALLET_BYTES);
  });

  it.each(["file", "dangling link"])("never replaces a %s when the old name is a link", (kind) => {
    const volume = path.join(home, "volume");
    makeStateDir(volume, { wallet: true });
    fs.symlinkSync("volume", legacy, "dir");
    if (kind === "file") fs.writeFileSync(current, "belongs to another program");
    else fs.symlinkSync("offline", current, "dir");
    const before = listing(home);
    const rename = vi.spyOn(fs, "renameSync");

    const result = migrateStateDir(home);

    expect(result.outcome).toBe("legacy-in-place");
    expect(result.warning).toContain(current);
    expect(result.warning).not.toContain("ln -s");
    expect(rename).not.toHaveBeenCalled();
    expect(listing(home)).toEqual(before);
    if (kind === "file") expect(fs.readFileSync(current, "utf8")).toBe("belongs to another program");
    expect(walletInode(legacy)).toBe(walletInode(volume));
  });

  it("does not mistake an inspection error for a missing path", () => {
    makeStateDir(legacy, { wallet: true });
    const rename = vi.spyOn(fs, "renameSync");
    vi.spyOn(fs, "statSync").mockImplementationOnce(() => {
      throw failure("EACCES", "permission denied");
    });
    expect(() => migrateStateDir(home)).toThrow(StateDirError);
    expect(rename).not.toHaveBeenCalled();
    expect(readWallet(legacy)).toBe(WALLET_BYTES);
  });

  it("does not rename back over a new occupant of the old name", () => {
    const volume = path.join(home, "volume");
    makeStateDir(volume, { wallet: true });
    fs.symlinkSync("volume", legacy, "dir");
    const rename = vi.spyOn(fs, "renameSync");
    vi.spyOn(fs, "symlinkSync").mockImplementationOnce(() => {
      fs.writeFileSync(legacy, "new occupant");
      throw failure("EEXIST", "path taken");
    });
    expect(() => migrateStateDir(home)).toThrow(StateDirError);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(legacy, "utf8")).toBe("new occupant");
    expect(walletInode(current)).toBe(walletInode(volume));
  });

  it("accepts a compatibility link that was already restored before rollback", () => {
    makeStateDir(legacy, { wallet: true });
    const symlink = fs.symlinkSync;
    vi.spyOn(fs, "symlinkSync").mockImplementationOnce(() => {
      symlink(STATE_DIR_NAME, legacy, "dir");
      throw failure("EEXIST", "link restored");
    });
    expect(migrateStateDir(home)).toEqual({ outcome: "linked", dir: current });
    expect(walletInode(legacy)).toBe(walletInode(current));
  });

  it("undoes the rename when the link cannot be made", () => {
    makeStateDir(legacy, { wallet: true });
    const before = listing(home);
    const inodeBefore = walletInode(legacy);
    const rename = vi.spyOn(fs, "renameSync");
    vi.spyOn(fs, "symlinkSync").mockImplementation(() => {
      throw failure("EPERM", "operation not permitted");
    });

    const result = migrateStateDir(home);

    expect(rename).toHaveBeenCalledTimes(2);
    expect(rename).toHaveBeenNthCalledWith(1, legacy, current);
    expect(rename).toHaveBeenNthCalledWith(2, current, legacy);
    expect(result.outcome).toBe("legacy-in-place");
    expect(result.dir).toBe(legacy);
    expect(result.warning).toContain("EPERM");
    expect(result.warning).toContain("the rename was undone");

    expect(listing(home)).toEqual(before);
    expect(isRealDirectory(legacy)).toBe(true);
    expect(nameExists(current)).toBe(false);
    expect(walletInode(legacy)).toBe(inodeBefore);
    expect(readWallet(legacy)).toBe(WALLET_BYTES);
    expect(resolveStateDir(home)).toBe(legacy);
  });

  it("stops with the command to run when the link and the undo both fail", () => {
    makeStateDir(legacy, { wallet: true });
    const filesBefore = listing(legacy);
    const inodeBefore = walletInode(legacy);
    const realRename = fs.renameSync;
    vi.spyOn(fs, "renameSync")
      .mockImplementationOnce((from, to) => realRename(from, to))
      .mockImplementationOnce(() => {
        throw failure("EACCES", "permission denied");
      });
    vi.spyOn(fs, "symlinkSync").mockImplementation(() => {
      throw failure("EPERM", "operation not permitted");
    });

    let thrown: unknown;
    try {
      migrateStateDir(home);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(StateDirError);
    expect(thrown).not.toBeInstanceOf(StateDirConflictError);
    const message = (thrown as StateDirError).message;
    expect(message).toContain("EPERM");
    expect(message).toContain("EACCES");
    expect(message).toContain("No file was lost");
    expect(message).toContain(`ln -s .afterzero ${legacy}`);

    // Everything is in the new directory, and the wallet is the same file.
    expect(isRealDirectory(current)).toBe(true);
    expect(nameExists(legacy)).toBe(false);
    expect(listing(current)).toEqual(filesBefore);
    expect(walletInode(current)).toBe(inodeBefore);
    expect(readWallet(current)).toBe(WALLET_BYTES);

    // The command from the message puts the old name back.
    vi.restoreAllMocks();
    fs.symlinkSync(".afterzero", legacy, "dir");
    expect(migrateStateDir(home)).toEqual({ outcome: "linked", dir: current });
    expect(readWallet(legacy)).toBe(WALLET_BYTES);
  });
});
