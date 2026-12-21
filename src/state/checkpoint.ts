/** Operator-only offline commands. No backend selection, directory migration,
 * credential discovery, provisioning, tool dispatch or implicit initialization. */
import fs from "node:fs";
import path from "node:path";
import { loadProfileStatus, resolvePath } from "../config.js";
import { stateDirLocations } from "../state-dir.js";
import { PRIVATE_STATE_FILES } from "../git/tools.js";
import { checkpointDatabase, prepareRecoveredDatabase, type CheckpointOwner } from "./checkpoint-db.js";
import { readCheckpointKey, regularFile, sealArchive, syncPath, unpackArchive } from "./checkpoint-archive.js";
import { checkInventory, stateFiles } from "./checkpoint-files.js";
import { bundleHistory, recoverHistory } from "./checkpoint-git.js";

export interface CheckpointCommand {
  action: "--snapshot" | "--restore";
  archive: string;
  keyFile: string;
}
interface Metadata {
  createdAt: string;
  owner: CheckpointOwner;
  head: string | null;
}

function absolute(file: string): boolean {
  return !!file && path.isAbsolute(file) && path.resolve(file) === file && file !== "/" && !/[\x00-\x1f]/.test(file);
}

export function parseCheckpoint(action: CheckpointCommand["action"], options: readonly string[]): CheckpointCommand {
  const [archive, flag, keyFile] = options;
  if ((action !== "--snapshot" && action !== "--restore") || options.length !== 3 || flag !== "--key-file" ||
      !absolute(archive) || !absolute(keyFile) || archive === keyFile) {
    throw new Error("Use --snapshot or --restore with /absolute/archive --key-file /absolute/key");
  }
  return { action, archive, keyFile };
}

function inspect(file: string) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

function external(file: string, home: string) {
  const { current, legacy } = stateDirLocations(home);
  const parent = path.dirname(file);
  if (fs.realpathSync(parent) !== parent) throw new Error();
  for (let dir = file; ; dir = path.dirname(dir)) {
    if (dir === current || dir === legacy) throw new Error();
    if (dir === path.dirname(dir)) break;
    if (dir !== file && inspect(path.join(dir, ".git"))) throw new Error();
  }
}

function source(home: string) {
  const { current, legacy } = stateDirLocations(home);
  const root = inspect(current) ? current : legacy;
  if (!inspect(root)?.isDirectory()) throw new Error();
  if (root === current && inspect(legacy) && fs.realpathSync(legacy) !== current) throw new Error();
  const profileFile = path.join(root, "automaton.json");
  if (regularFile(profileFile).size > 1024 * 1024) throw new Error();
  const profile = loadProfileStatus();
  if (!profile || profile.backend === "legacy") throw new Error();
  const file = resolvePath(profile.dbPath);
  if (!absolute(file) || path.basename(file) !== "state.db" || fs.realpathSync(path.dirname(file)) !== root) {
    throw new Error();
  }
  return { root, profile: { backend: profile.backend, walletAddress: profile.walletAddress } } as const;
}

function metadata(value: unknown): Metadata {
  const m = value as Partial<Metadata> | null;
  if (!m || !m.owner || !["local", "conway"].includes(m.owner.backend) ||
      typeof m.owner.subject !== "string" || typeof m.createdAt !== "string" ||
      new Date(m.createdAt).toISOString() !== m.createdAt ||
      !(m.head === null || (typeof m.head === "string" && m.head.startsWith("refs/heads/")))) {
    throw new Error();
  }
  return { owner: m.owner, head: m.head, createdAt: m.createdAt };
}

function syncTree(dir: string): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) syncTree(file);
    else if (entry.isFile()) syncPath(file);
    else throw new Error();
  }
  syncPath(dir);
}

function freshHome(home: string) {
  const { current, legacy } = stateDirLocations(home);
  if (inspect(current) || inspect(legacy)) throw new Error();
  return current;
}

function summary(meta: Metadata, count: number) {
  return { backend: meta.owner.backend, capturedAt: meta.createdAt, stateFiles: count, git: meta.head !== null };
}

/** Commands assume an operator-controlled filesystem and a stopped runtime.
 * Build the entire installation beside the destination for one rename. */
export async function runCheckpoint(command: CheckpointCommand) {
  const { action, archive, keyFile } = parseCheckpoint(command.action, [command.archive, "--key-file", command.keyFile]);
  let step = "checking HOME and external paths";
  let key: Buffer | undefined;
  let stage: string | undefined;
  try {
    const home = process.env.HOME;
    if (!home || !absolute(home) || fs.realpathSync(home) !== home) throw new Error();
    const info = fs.statSync(home);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)) throw new Error();
    // The state repository itself is allowed; the HOME containing it must not
    // be inside a checkout. No plaintext staging or live DB under source Git.
    external(path.join(home, ".afterzero-stage-probe"), home);
    external(archive, home);
    external(keyFile, home);
    step = "reading the private 32-byte key file";
    key = readCheckpointKey(keyFile);
    step = "checking the destination (must be new)";
    if (action === "--snapshot") {
      if (inspect(archive)) throw new Error();
    } else freshHome(home);
    stage = fs.mkdtempSync(path.join(home, ".afterzero-stage-"));
    if (action === "--snapshot") {
      step = "checking the selected profile and default state paths";
      const { root, profile } = source(home);
      const database = path.join(stage, "database");
      step = "backing up and verifying SQLite, identity and books";
      const owner = await checkpointDatabase(path.join(root, "state.db"), database, profile);
      step = "checking the state worktree and local Git history";
      const files = stateFiles(root);
      const head = bundleHistory(root, stage);
      const meta = { createdAt: new Date().toISOString(), owner, head };
      const sources = [{ name: "database", file: database }, ...files];
      if (head) sources.push({ name: "history.bundle", file: path.join(stage, "history.bundle") });
      step = "sealing and publishing the checkpoint";
      sealArchive(archive, key, meta, sources);
      return { action: "snapshot", ...summary(meta, files.length) };
    }

    step = "authenticating and unpacking the checkpoint";
    const payload = unpackArchive(archive, key, stage);
    const meta = metadata(payload.meta);
    checkInventory(payload.names, meta.head !== null);
    const state = path.join(payload.dir, "state");
    fs.mkdirSync(state, { recursive: true, mode: 0o700 });
    step = "validating state and retiring prior authorizations";
    const file = path.join(payload.dir, "database");
    const retiredApprovals = prepareRecoveredDatabase(file, meta.owner);
    fs.renameSync(file, path.join(state, "state.db"));
    if (meta.head) {
      step = "restoring local Git history";
      recoverHistory(state, path.join(payload.dir, "history.bundle"), meta.head);
      const info = path.join(state, ".git", "info");
      fs.mkdirSync(info, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(info, "exclude"),
        [...PRIVATE_STATE_FILES, "inference-providers.json", "genesis.json", "*.azsnap", "logs/", ""].join("\n"),
        { flag: "wx", mode: 0o600 });
    }
    // Never revive a signed configuration, a model endpoint or a signing key.
    const local = meta.owner.backend === "local";
    if (local) fs.writeFileSync(path.join(state, "automaton.json"),
      JSON.stringify({ backend: "local", walletEnabled: false }) + "\n", { flag: "wx", mode: 0o600 });
    step = "publishing into an unused state directory";
    syncTree(state);
    fs.renameSync(state, freshHome(home));
    syncPath(home);
    return { action: "restore", ...summary(meta, payload.names.filter(name => name.startsWith("state/")).length),
      retiredApprovals, profile: local ? "local-offline" : "not-restored" };
  } catch {
    // Do not forward SQLite, filesystem, Git or config errors (they may contain private values).
    throw new Error(`Checkpoint failed while ${step}. See DOCUMENTATION.md, Backup and Recovery.`);
  } finally {
    key?.fill(0);
    if (stage) {
      try { fs.rmSync(stage, { recursive: true, force: true }); }
      catch { throw new Error("Check the destination and secure leftover private staging data in HOME."); }
    }
  }
}
