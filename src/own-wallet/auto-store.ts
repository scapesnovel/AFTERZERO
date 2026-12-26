/**
 * Authoritative private releaser state, deliberately NOT the model's SQLite/checkpoint.
 * A separate OS identity is mandatory. A separately kept witness detects rollback of
 * this DB. Losing/rolling back BOTH copies cannot be detected by software: do not
 * enable a replacement host without the owner's independent latest-state recovery.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { getAddress, isAddress } from "viem";
import { absolute, external, privateHome } from "../state/private-paths.js";
import { takeWriterLock } from "../state/writer-lock.js";
import { FEE_LIMIT_WEI } from "./send.js";
import {
  APPROVABLE, AUTOMATIC_LIMITS, AutomaticPaymentError, CLOCK_GAP_MS, HOLD_CODES, STALL_MS, ROLLING_DAY_MS, automaticBudgetHold, automaticRefusal,
  requireAutomaticBudget, safeReference, validateObligation, validatePolicy, type AutomaticPolicy, type CanonicalObligation,
  type HoldCode,
} from "./auto-policy.js";
import type { Signed } from "./release.js";

interface Meta {
  store: string; wallet: string; walletCreatedMs: number; modelUid: number; generation: number;
  revision: number; enabled: number; stopped: number; lastMs: number; fault: number;
  paymentCents: number; ordinaryCents: number; trustedCents: number; feeBudgetWei: string | null; attemptLimit: number | null;
}
export interface AutomaticRelease {
  readonly id: number;
  readonly obligationId: number;
  readonly obligation: CanonicalObligation;
  readonly policyRevision: number;
  readonly trusted: boolean;
  /** `held` = an unsigned bill waiting with a hold code; it holds no reservation. */
  readonly state: "reserved" | "held" | "signing" | "signed" | "confirmed" | "failed" | "cancelled";
  readonly createdMs: number;
  readonly chargedMs: number | null;
  readonly paymentId: number | null;
  readonly signed: Signed | null;
  /** The nonce the key was about to use when signing began; evidence for interrupted-signing recovery. */
  readonly signingNonce: number | null;
  readonly recovered: boolean;
}
export interface AutomaticNotice {
  readonly id: number; readonly releaseId: number | null; readonly obligationId: number | null; readonly state: string;
  readonly amountCents: number | null; readonly job: string | null; readonly createdMs: number; readonly delivered: boolean;
}
/** One canonical bill as the owner sees it: no raw bytes, no untrusted prose. */
export interface AutomaticBill {
  readonly id: number; readonly to: string; readonly amountCents: number; readonly job: string;
  readonly state: AutomaticRelease["state"] | "waiting"; readonly hold: HoldCode | null; readonly waitsForOwner: boolean;
}
interface StoreOptions {
  readonly modelUid: number;
  /** Owner status while the service runs: no writer lock, no write, no migration. A witness one
   * generation behind is read as a write in progress. */
  readonly readOnly?: boolean;
  /** Service start-up only: a witness exactly one generation behind an otherwise identical history is
   * the interruption between the protected commit and the witness write, and is repaired. */
  readonly repairWitness?: boolean;
  /** Present ONLY for explicit first installation by owner; opening never creates missing history. */
  readonly initialize?: { readonly wallet: string; readonly walletCreatedMs: number };
  /** Internal restore seam: verified copying under both locks, before opening the destination. */
  readonly restoreInstallation?: () => void;
}
interface StoredRelease {
  id: number; obligationId: number; facts: string; policyRevision: number; trusted: number; state: AutomaticRelease["state"];
  createdMs: number; chargedMs: number | null; paymentId: number | null; nonce: number | null;
  txHash: Signed["txHash"] | null; raw: Signed["raw"] | null; projection: number;
  signingNonce: number | null; recovered: number;
}
/** Version 0 of the protected history; later versions are the migrations below. */
export const PROTECTED_BASE_SCHEMA = `
  CREATE TABLE meta(
    id INTEGER PRIMARY KEY CHECK(id=1), store TEXT NOT NULL, wallet TEXT NOT NULL, walletCreatedMs INTEGER NOT NULL,
    modelUid INTEGER NOT NULL, generation INTEGER NOT NULL, revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
    stopped INTEGER NOT NULL, lastMs INTEGER NOT NULL, fault INTEGER NOT NULL, paymentCents INTEGER NOT NULL,
    ordinaryCents INTEGER NOT NULL, trustedCents INTEGER NOT NULL, feeBudgetWei TEXT, attemptLimit INTEGER
  ) STRICT;
  CREATE TABLE trusted_jobs(job TEXT PRIMARY KEY, trusted INTEGER NOT NULL) STRICT;
  CREATE TABLE obligations(
    id INTEGER PRIMARY KEY, source TEXT NOT NULL, externalRef TEXT NOT NULL, groupRef TEXT NOT NULL,
    facts TEXT NOT NULL, UNIQUE(source, externalRef), UNIQUE(source, groupRef)
  ) STRICT;
  CREATE TABLE releases(
    id INTEGER PRIMARY KEY, obligationId INTEGER NOT NULL UNIQUE REFERENCES obligations(id), facts TEXT NOT NULL,
    policyRevision INTEGER NOT NULL, trusted INTEGER NOT NULL, state TEXT NOT NULL, createdMs INTEGER NOT NULL,
    chargedMs INTEGER, paymentId INTEGER UNIQUE, nonce INTEGER, txHash TEXT, raw TEXT
  ) STRICT;
  CREATE TABLE notices(
    id INTEGER PRIMARY KEY, releaseId INTEGER NOT NULL REFERENCES releases(id), state TEXT NOT NULL,
    amountCents INTEGER NOT NULL, job TEXT NOT NULL, createdMs INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
    UNIQUE(releaseId, state)
  ) STRICT;`;
/** Append-only protected-store migrations, applied in order to new and existing histories alike. */
const migrations: readonly string[] = [
  // v1 (AP1d.1): held bills, owner approvals/cancellation, fresh mirror rows, bill-level notices.
  `CREATE TABLE holds(
     obligationId INTEGER PRIMARY KEY REFERENCES obligations(id), code TEXT NOT NULL, owner INTEGER NOT NULL, sinceMs INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE approvals(
     obligationId INTEGER NOT NULL REFERENCES obligations(id), code TEXT NOT NULL, facts TEXT NOT NULL, approvedMs INTEGER NOT NULL,
     PRIMARY KEY(obligationId, code)
   ) STRICT;
   ALTER TABLE releases ADD COLUMN projection INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE notices_v1(
     id INTEGER PRIMARY KEY, releaseId INTEGER REFERENCES releases(id), obligationId INTEGER REFERENCES obligations(id),
     state TEXT NOT NULL, amountCents INTEGER, job TEXT, createdMs INTEGER NOT NULL, delivered INTEGER NOT NULL DEFAULT 0,
     UNIQUE(obligationId, state)
   ) STRICT;
   INSERT INTO notices_v1(id, releaseId, obligationId, state, amountCents, job, createdMs, delivered)
     SELECT n.id, n.releaseId, r.obligationId, n.state, n.amountCents, n.job, n.createdMs, n.delivered
     FROM notices n JOIN releases r ON r.id = n.releaseId;
   DROP TABLE notices;
   ALTER TABLE notices_v1 RENAME TO notices;`,
  // v2 (AP1d.3): automatic pauses kept apart from the owner's stop; interrupted-signing evidence.
  // Older histories keep any recorded stop as the owner's stop: the conservative reading.
  `CREATE TABLE pauses(code TEXT PRIMARY KEY, owner INTEGER NOT NULL, sinceMs INTEGER NOT NULL) STRICT;
   ALTER TABLE releases ADD COLUMN signingNonce INTEGER;
   ALTER TABLE releases ADD COLUMN recovered INTEGER NOT NULL DEFAULT 0;`,
  // v3 (AP1f.4): conditions that stop payments without a pause (node unreachable, unexplained balance).
  `CREATE TABLE stalls(code TEXT PRIMARY KEY, sinceMs INTEGER NOT NULL, noticed INTEGER NOT NULL DEFAULT 0) STRICT;`,
];
export const PROTECTED_SCHEMA_VERSION = migrations.length;

const present = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const installationMarker = (root: string) => root + ".installing";
const INSTALLATION_TEMPORARY = /^\.witness-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function restorationMarkers(root: string): string[] {
  const prefix = path.basename(root) + ".restoring-";
  return fs.readdirSync(path.dirname(root)).filter(name => name.startsWith(prefix)).map(name => path.join(path.dirname(root), name));
}
function requireInstalled(root: string): void {
  if (present(installationMarker(root)) || restorationMarkers(root).length) automaticRefusal();
}
function installationFiles(root: string): void {
  const allowed = new Set(["releaser.db", "releaser.db-wal", "releaser.db-shm", "releaser.db-journal",
    "writer.lock", "writer.lock.db", "writer.lock.db-journal"]);
  for (const name of fs.readdirSync(root)) {
    if (!allowed.has(name) && !INSTALLATION_TEMPORARY.test(name)) automaticRefusal();
    regular(path.join(root, name));
  }
}
/** Only after both persistent writer locks and the complete destination allowlist. */
function clearInstallationTemporaries(root: string): void {
  const names = fs.readdirSync(root).filter(name => INSTALLATION_TEMPORARY.test(name));
  for (const name of names) { const file = path.join(root, name); regular(file); fs.unlinkSync(file); }
  if (names.length) syncDir(root);
}
function prepareInstallation(root: string, witness: string): string {
  if (restorationMarkers(root).length) automaticRefusal();
  const marker = installationMarker(root);
  if (witness === marker || witness.startsWith(marker + path.sep)) automaticRefusal();
  if (present(marker)) {
    directory(marker); if (fs.readdirSync(marker).length) automaticRefusal();
  } else {
    // Missing witness never authorizes replacement of any existing history.
    if (present(witness)) automaticRefusal();
    if (present(root)) { directory(root); if (fs.readdirSync(root).length) automaticRefusal(); }
    fs.mkdirSync(marker, { mode: 0o700 }); syncDir(marker); syncDir(path.dirname(marker));
  }
  if (!present(root)) { fs.mkdirSync(root, { mode: 0o700 }); syncDir(path.dirname(root)); }
  directory(root); installationFiles(root);
  return marker;
}
/** A retry may finish an untouched first install; it never resets even one paid/reserved bill. */
function pristineInstallation(db: Database.Database, modelUid: number, initial: NonNullable<StoreOptions["initialize"]>): void {
  if (db.pragma("integrity_check", { simple: true }) !== "ok" ||
      db.pragma("user_version", { simple: true }) !== migrations.length) automaticRefusal();
  const objects = db.prepare<[], { type: string; name: string }>(
    "SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND type<>'index' ORDER BY name").all();
  const tables = ["approvals", "holds", "meta", "notices", "obligations", "pauses", "releases", "stalls", "trusted_jobs"];
  if (objects.map(each => `${each.type}:${each.name}`).join(",") !== tables.map(name => `table:${name}`).join(",")) automaticRefusal();
  const rows = db.prepare<[], Meta>("SELECT * FROM meta").all(), meta = rows[0];
  if (rows.length !== 1 || !meta || meta.modelUid !== modelUid ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(meta.store) ||
      meta.wallet !== getAddress(initial.wallet) || meta.walletCreatedMs !== initial.walletCreatedMs ||
      meta.generation !== migrations.length || meta.revision !== 1 || meta.enabled !== 0 || meta.stopped !== 1 || meta.fault !== 0 ||
      !Number.isSafeInteger(meta.lastMs) || meta.lastMs < initial.walletCreatedMs || meta.lastMs > Date.now() ||
      meta.paymentCents !== AUTOMATIC_LIMITS.paymentCents || meta.ordinaryCents !== AUTOMATIC_LIMITS.ordinaryCents ||
      meta.trustedCents !== AUTOMATIC_LIMITS.trustedCents || meta.feeBudgetWei !== null || meta.attemptLimit !== null) automaticRefusal();
  for (const table of tables.filter(name => name !== "meta")) {
    if (db.prepare<[], number>(`SELECT count(*) FROM ${table}`).pluck().get() !== 0) automaticRefusal();
  }
}
function directory(dir: string): void {
  let real: string, stat: fs.Stats;
  try { real = fs.realpathSync(dir); stat = fs.lstatSync(dir); } catch { return automaticRefusal(); }
  if (!absolute(dir) || real !== dir) automaticRefusal();
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077)) automaticRefusal();
}
function regular(file: string): void {
  let stat: fs.Stats;
  try { stat = fs.lstatSync(file); } catch { return automaticRefusal(); }
  if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.nlink !== 1) automaticRefusal();
}
function syncDir(dir: string): void {
  const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function privateWrite(file: string, content: string, replace = false): void {
  const temporary = path.join(path.dirname(file), `.witness-${randomUUID()}`);
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    // Names are random or held by the existing writer lock in an owner-only directory.
    // Publish only complete, single-link files: no partial final name or hard-link crash window.
    if (!replace && fs.lstatSync(file, { throwIfNoEntry: false })) automaticRefusal();
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
  syncDir(path.dirname(file));
}
function readPrivate(file: string): string {
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    let named: fs.Stats;
    try { named = fs.lstatSync(file); } catch { return automaticRefusal(); }
    if (!named.isFile() || named.uid !== process.getuid?.() || (named.mode & 0o077) ||
        (named.nlink !== 0 && named.nlink !== 1) || named.size > 4_096) automaticRefusal();
    // Replacement can unlink either the named inode or the opened one. Retry only that race;
    // every other defect refuses immediately, including defects on an unlinked inode.
    if (named.nlink === 0) continue;
    let fd: number;
    try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return automaticRefusal(); }
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
          (stat.nlink !== 0 && stat.nlink !== 1) || stat.size > 4_096) automaticRefusal();
      if (stat.nlink === 0) continue;
      return fs.readFileSync(fd, "utf8");
    } finally { fs.closeSync(fd); }
  }
  return automaticRefusal();
}
/** Owner control can stop a busy releaser WITHOUT opening its locked SQLite store.
 * The service checks this private latch at every signing/dispatch boundary. */
export function requestAutomaticStop(root: string): void {
  directory(root); requireInstalled(root);
  // Every request is its own file, so enable() can clear exactly the requests it saw and never one
  // made at the same moment.
  privateWrite(path.join(root, `owner-stop.${randomUUID()}`), "stop\n");
}
/** Same history, witness exactly one generation behind its head. */
function oneBehind(witness: string, head: string): boolean {
  try {
    const old = JSON.parse(witness) as Record<string, unknown>, now = JSON.parse(head) as Record<string, unknown>;
    return Object.keys(old).sort().join(",") === "generation,store,wallet,walletCreatedMs" && old.store === now.store &&
      old.wallet === now.wallet && old.walletCreatedMs === now.walletCreatedMs &&
      typeof now.generation === "number" && old.generation === now.generation - 1;
  } catch { return false; }
}
const INBOX_FILE = /^[0-9]{15}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;
function privateDirectory(dir: string, parent: string): void {
  if (!fs.existsSync(dir)) { fs.mkdirSync(dir, { mode: 0o700 }); syncDir(parent); }
  directory(dir);
}
/** Trusted components (the owner, later the reviewed work/account coordinators running as the service
 * identity) queue one canonical bill in the private inbox; the service registers it at its next tick.
 * Needs no writer lock, so it works while the service runs. The model's identity cannot write here. */
export function submitObligation(root: string, obligation: CanonicalObligation): string {
  directory(root); requireInstalled(root);
  validateObligation(obligation);
  const text = JSON.stringify(obligation);
  if (Buffer.byteLength(text) > 4_096) automaticRefusal();
  const inbox = path.join(root, "inbox");
  privateDirectory(inbox, root);
  // Queued bills are registered in the order they were queued: a stamp after every waiting one, also
  // within the same millisecond (AP1f.3, found as a hosted-run flake of an AP1e test).
  const last = fs.readdirSync(inbox).filter(each => INBOX_FILE.test(each)).reduce((most, each) => Math.max(most, Number(each.slice(0, 15))), 0);
  const name = `${String(Math.max(Date.now(), last + 1)).padStart(15, "0")}-${randomUUID()}.json`;
  const temporary = path.join(inbox, `.incoming-${randomUUID()}`);
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, path.join(inbox, name));
  syncDir(inbox);
  return name;
}
/** AP1f.5: an owner answer queued while the service runs. */
export type OwnerAnswer =
  | { readonly kind: "approve" | "pay-now"; readonly id: number; readonly recipient: string; readonly amountCents: number }
  | { readonly kind: "cancel"; readonly id: number };
function validateOwnerAnswer(value: OwnerAnswer): void {
  const id = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 1;
  if (!value || typeof value !== "object" || Array.isArray(value)) automaticRefusal();
  const keys = Object.keys(value).sort().join(",");
  if (value.kind === "cancel" ? keys !== "id,kind" || !id(value.id)
    : (value.kind !== "approve" && value.kind !== "pay-now") || keys !== "amountCents,id,kind,recipient" || !id(value.id) ||
      !id(value.amountCents) || typeof value.recipient !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value.recipient)) automaticRefusal();
}
/** Queue one owner answer for the running service; needs no writer lock. The model's identity cannot write here. */
export function submitOwnerAnswer(root: string, answer: OwnerAnswer): string {
  directory(root); requireInstalled(root);
  validateOwnerAnswer(answer);
  const queue = path.join(root, "owner-answers");
  privateDirectory(queue, root);
  const last = fs.readdirSync(queue).filter(each => INBOX_FILE.test(each)).reduce((most, each) => Math.max(most, Number(each.slice(0, 15))), 0);
  const name = `${String(Math.max(Date.now(), last + 1)).padStart(15, "0")}-${randomUUID()}.json`;
  const temporary = path.join(queue, `.incoming-${randomUUID()}`);
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(answer)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(temporary, path.join(queue, name));
  syncDir(queue);
  return name;
}
const STOP_REQUEST = /^owner-stop(\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;
/** The owner's pending stop requests (the legacy single latch file included). */
function stopRequests(root: string): string[] {
  const found = fs.readdirSync(root).filter(name => STOP_REQUEST.test(name)).map(name => path.join(root, name));
  for (const file of found) if (readPrivate(file) !== "stop\n") automaticRefusal();
  return found;
}
/** One live writer, also across distinct processes (AP1f.2): the kernel-dropped lock on `<file>.db` is the
 * authority; `<file>` itself only tells the owner which process holds it. */
function claim(file: string): Database.Database {
  const lock = takeWriterLock(`${file}.db`, automaticRefusal);
  try {
    if (fs.existsSync(file)) { regular(file); fs.unlinkSync(file); }
    privateWrite(file, JSON.stringify({ pid: process.pid, host: os.hostname() }));
  } catch { lock.close(); automaticRefusal(); }
  return lock;
}

export class AutomaticStore {
  readonly #db: Database.Database;
  readonly #root: string;
  readonly #witness: string;
  #closed = false;
  /** The kernel-dropped writer locks of the root and the witness, held until close. */
  readonly #locks: Database.Database[] = [];
  #unlock(): void { for (const lock of this.#locks.splice(0)) { try { lock.close(); } catch { /* The kernel drops it with the process. */ } } }
  #readOnly = false;
  #backingUp = false;
  #repairedWitness = false;
  /** Releases whose signing this opening began. */
  readonly #signingHere = new Set<number>();
  #wall: number;
  #monotonic = performance.now();

  constructor(root: string, witness: string, options: StoreOptions) {
    const uid = process.getuid?.();
    if (uid === undefined || !Number.isSafeInteger(options.modelUid) || options.modelUid < 0 || options.modelUid === uid ||
        !absolute(root) || !absolute(witness) || witness === root || witness.startsWith(root + path.sep) ||
        (options.readOnly && (options.initialize || options.repairWitness)) ||
        (options.restoreInstallation && (options.initialize || options.readOnly || options.repairWitness))) automaticRefusal();
    external(root, privateHome()); external(witness, privateHome());
    directory(path.dirname(root)); directory(path.dirname(witness));
    this.#root = root; this.#witness = witness; this.#wall = Date.now();
    if (!options.initialize && present(installationMarker(root))) automaticRefusal();
    if (restorationMarkers(root).length && !options.restoreInstallation) automaticRefusal();
    if (options.readOnly) {
      if (options.initialize || options.repairWitness) automaticRefusal();
      directory(root);
      const file = path.join(root, "releaser.db");
      regular(file); readPrivate(witness);
      this.#readOnly = true;
      let opened: Database.Database | undefined;
      const oldMask = process.umask(0o077);
      try {
        opened = this.#db = new Database(file, { readonly: true, fileMustExist: true, timeout: 1_000 });
        if (this.#db.pragma("user_version", { simple: true }) !== migrations.length) automaticRefusal();
        this.#fresh();
        if (this.#meta().modelUid !== options.modelUid) automaticRefusal();
      } catch {
        opened?.close();
        automaticRefusal();
      } finally { process.umask(oldMask); }
      return;
    }
    if (options.initialize) {
      if (!Number.isSafeInteger(options.initialize.walletCreatedMs) ||
          options.initialize.walletCreatedMs < 1 || options.initialize.walletCreatedMs > Date.now()) automaticRefusal();
      getAddress(options.initialize.wallet);
    }
    const file = path.join(root, "releaser.db");
    let opened: Database.Database | undefined;
    let marker: string | undefined, locked = false;
    const oldMask = process.umask(0o077);
    try {
      if (options.initialize) marker = prepareInstallation(root, witness);
      directory(root);
      if (!options.initialize) {
        if (!options.restoreInstallation) regular(file);
        readPrivate(witness);
      }
      this.#locks.push(claim(path.join(root, "writer.lock")));
      try { this.#locks.push(claim(witness + ".writer-lock")); }
      catch { fs.unlinkSync(path.join(root, "writer.lock")); this.#unlock(); automaticRefusal(); }
      locked = true;
      if (options.initialize) { installationFiles(root); clearInstallationTemporaries(root); }
      options.restoreInstallation?.();
      opened = this.#db = new Database(file, { fileMustExist: !options.initialize, timeout: 0 });
      this.#db.pragma("journal_mode = WAL");
      this.#db.pragma("synchronous = FULL");
      this.#db.pragma("foreign_keys = ON");
      if (options.initialize) {
        const { wallet, walletCreatedMs } = options.initialize;
        if (this.#db.prepare<[], number>("SELECT count(*) FROM sqlite_schema").pluck().get() === 0) {
          if (present(witness) || this.#db.pragma("user_version", { simple: true }) !== 0) automaticRefusal();
          this.#db.transaction(() => {
            this.#db.exec(PROTECTED_BASE_SCHEMA);
            this.#db.prepare("INSERT INTO meta VALUES (1, ?, ?, ?, ?, ?, 1, 0, 1, ?, 0, ?, ?, ?, NULL, NULL)")
              .run(randomUUID(), getAddress(wallet), walletCreatedMs, options.modelUid, migrations.length, Date.now(),
                AUTOMATIC_LIMITS.paymentCents, AUTOMATIC_LIMITS.ordinaryCents, AUTOMATIC_LIMITS.trustedCents);
            for (const migration of migrations) this.#db.exec(migration);
            this.#db.pragma(`user_version = ${migrations.length}`);
          }).immediate();
        }
        pristineInstallation(this.#db, options.modelUid, options.initialize);
        if (!present(witness)) privateWrite(witness, this.#head());
        if (readPrivate(witness) !== this.#head()) automaticRefusal();
        syncDir(root);
      }
      regular(file);
      if (options.repairWitness && !options.initialize) this.#repairWitness();
      this.#fresh();
      if (this.#meta().modelUid !== options.modelUid) automaticRefusal();
      this.#migrate();
      if (marker && options.initialize) {
        pristineInstallation(this.#db, options.modelUid, options.initialize);
        installationFiles(root);
        if (readPrivate(witness) !== this.#head()) automaticRefusal();
        fs.rmdirSync(marker); syncDir(path.dirname(marker));
      }
    } catch {
      opened?.close();
      if (locked) { fs.unlinkSync(path.join(root, "writer.lock")); fs.unlinkSync(witness + ".writer-lock"); }
      this.#unlock();
      automaticRefusal();
    } finally { process.umask(oldMask); }
  }
  /** Exactly one generation ahead, same store, wallet and creation time: the commit landed and only the
   * witness write did not. Anything else (behind, further ahead, another history) still withholds. */
  #repairWitness(): void {
    const current = readPrivate(this.#witness), head = this.#head();
    if (current === head) return;
    let old: { store?: unknown; wallet?: unknown; walletCreatedMs?: unknown; generation?: unknown };
    try { old = JSON.parse(current) as typeof old; } catch { return automaticRefusal(); }
    const now = JSON.parse(head) as { store: string; wallet: string; walletCreatedMs: number; generation: number };
    if (!old || Object.keys(old).sort().join(",") !== "generation,store,wallet,walletCreatedMs" || old.store !== now.store ||
        old.wallet !== now.wallet || old.walletCreatedMs !== now.walletCreatedMs || old.generation !== now.generation - 1) automaticRefusal();
    privateWrite(this.#witness, head, true);
    this.#repairedWitness = true;
  }
  /** Whether this opening repaired a witness left one generation behind. */
  get repairedWitness(): boolean { return this.#repairedWitness; }
  #migrate(): void {
    const version = this.#db.pragma("user_version", { simple: true }) as number;
    if (!Number.isSafeInteger(version) || version < 0 || version > migrations.length) automaticRefusal();
    for (let next = version; next < migrations.length; next++) {
      this.#write(() => { this.#db.exec(migrations[next]); this.#db.pragma(`user_version = ${next + 1}`); });
    }
  }
  #meta(): Meta {
    const meta = this.#db.prepare<[], Meta>("SELECT * FROM meta WHERE id=1").get();
    if (!meta) return automaticRefusal();
    return meta;
  }
  #head(): string {
    const { store, wallet, walletCreatedMs, generation } = this.#meta();
    return JSON.stringify({ store, wallet, walletCreatedMs, generation });
  }
  /** Status for the owner while the service may be writing; nothing else uses this opening. */
  static readOnly(root: string, witness: string, modelUid: number): AutomaticStore {
    return new AutomaticStore(root, witness, { modelUid, readOnly: true });
  }
  #fresh(): void {
    if (this.#closed) automaticRefusal();
    let observed: Pick<Meta, "store" | "wallet" | "walletCreatedMs" | "generation"> | undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
      const current = readPrivate(this.#witness), head = this.#head();
      if (!this.#readOnly) {
        if (current !== head) automaticRefusal();
        break;
      }
      const next = JSON.parse(head) as NonNullable<typeof observed>;
      // A later matching pair must not conceal a rollback or a different DB history.
      if (observed && (next.store !== observed.store || next.wallet !== observed.wallet || next.walletCreatedMs !== observed.walletCreatedMs ||
          next.generation < observed.generation)) automaticRefusal();
      observed = next;
      if (current === head || oneBehind(current, head)) break;
      if (attempt === 3) automaticRefusal();
      let old: Record<string, unknown>;
      try { old = JSON.parse(current) as typeof old; } catch { return automaticRefusal(); }
      // Two commits can overtake the captured witness before the head read. Only this
      // same-history, older-witness case gets a new pair; writers and rollback refuse.
      if (!old || Object.keys(old).sort().join(",") !== "generation,store,wallet,walletCreatedMs" ||
          old.store !== next.store || old.wallet !== next.wallet || old.walletCreatedMs !== next.walletCreatedMs ||
          typeof old.generation !== "number" || !Number.isSafeInteger(old.generation) ||
          old.generation < 0 || old.generation >= next.generation) automaticRefusal();
    }
    directory(this.#root);
    regular(path.join(this.#root, "releaser.db"));
  }
  #write<T>(change: () => T): T {
    if (this.#backingUp || this.#readOnly) automaticRefusal();
    this.#fresh();
    const result = this.#db.transaction(() => {
      const value = change();
      this.#db.prepare("UPDATE meta SET generation=generation+1 WHERE id=1").run();
      return value;
    }).immediate();
    // Not a cross-file atomicity claim: a crash here causes a witness mismatch and WITHHOLDS sending.
    privateWrite(this.#witness, this.#head(), true);
    return result;
  }
  #clock(ownerAcknowledgesGap = false): number {
    const now = Date.now(), monotonic = performance.now();
    const meta = this.#meta();
    const jump = Math.abs((now - this.#wall) - (monotonic - this.#monotonic)) > 60_000;
    if (!Number.isSafeInteger(now) || now < meta.lastMs || (!ownerAcknowledgesGap && (jump || now - meta.lastMs > CLOCK_GAP_MS))) {
      // A clock going backwards waits for the owner; a gap or jump waits for the node's final block.
      this.#pause(!Number.isSafeInteger(now) || now < meta.lastMs ? "clock-backward" : jump ? "clock-jump" : "clock-gap",
        Number.isSafeInteger(now) ? Math.max(now, meta.lastMs) : meta.lastMs);
      this.#db.prepare("UPDATE meta SET fault=1 WHERE id=1").run();
      return -1;
    }
    this.#db.prepare("UPDATE meta SET lastMs=? WHERE id=1").run(now);
    this.#wall = now; this.#monotonic = monotonic;
    return now;
  }
  /** An automatic pause, kept apart from the owner's stop: it never shows as her stop and never clears it.
   * `owner` pauses (clock backwards, a failed payment, conflicting records) wait for the owner's enable. */
  #pause(code: string, now: number): void {
    const owner = code === "clock-backward" || code.startsWith("failed:") || code.startsWith("conflict:");
    const added = this.#db.prepare("INSERT OR IGNORE INTO pauses(code, owner, sinceMs) VALUES (?, ?, ?)").run(code, Number(owner), now).changes;
    if (added) this.#db.prepare("INSERT INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES (NULL, NULL, ?, NULL, NULL, ?)")
      .run(`paused:${code.replace(/:.*/, "")}`, now);
  }
  /** Remove one automatic pause on independent evidence, with a notice. Never touches the owner's stop. */
  #resume(code: string, now: number): void {
    if (this.#db.prepare("DELETE FROM pauses WHERE code=? AND owner=0").run(code).changes) {
      this.#db.prepare("INSERT INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES (NULL, NULL, ?, NULL, NULL, ?)")
        .run(`resumed:${code.replace(/:.*/, "")}`, now);
    }
  }
  /** AP1f.4: a condition that keeps bills waiting without a pause. After STALL_MS one durable service
   * notice `stalled:<code>`; when it ends, one `recovered:<code>`. Never a pause, never the owner's stop. */
  stall(code: "node" | "balance"): void {
    const row = this.#stall(code), now = Math.max(Date.now(), this.#meta().lastMs);
    if (row && (row.noticed || now - row.sinceMs < STALL_MS)) return;
    this.#write(() => {
      if (!row) { this.#db.prepare("INSERT INTO stalls(code, sinceMs) VALUES (?, ?)").run(code, now); return; }
      this.#db.prepare("UPDATE stalls SET noticed=1 WHERE code=?").run(code);
      this.#db.prepare("INSERT INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES (NULL, NULL, ?, NULL, NULL, ?)")
        .run(`stalled:${code}`, now);
    });
  }
  unstall(code: "node" | "balance"): void {
    const row = this.#stall(code);
    if (!row) return;
    this.#write(() => {
      this.#db.prepare("DELETE FROM stalls WHERE code=?").run(code);
      if (row.noticed) this.#db.prepare("INSERT INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES (NULL, NULL, ?, NULL, NULL, ?)")
        .run(`recovered:${code}`, Math.max(Date.now(), this.#meta().lastMs));
    });
  }
  #stall(code: string): { sinceMs: number; noticed: number } | undefined {
    this.#fresh();
    return this.#db.prepare<[string], { sinceMs: number; noticed: number }>("SELECT sinceMs, noticed FROM stalls WHERE code=?").get(code);
  }
  /** What keeps bills waiting without a pause, and since when. */
  stalls(): { code: string; sinceMs: number; noticed: boolean }[] {
    this.#fresh();
    return this.#db.prepare<[], { code: string; sinceMs: number; noticed: number }>("SELECT * FROM stalls ORDER BY code").all()
      .map(row => ({ code: row.code, sinceMs: row.sinceMs, noticed: !!row.noticed }));
  }
  pauses(): string[] {
    this.#fresh();
    return this.#db.prepare<[], string>("SELECT code FROM pauses ORDER BY sinceMs, code").pluck().all();
  }
  policy(): AutomaticPolicy & { readonly ownerStop: boolean; readonly pauses: readonly string[] } {
    this.#fresh();
    const { revision, enabled, stopped, paymentCents, ordinaryCents, trustedCents, feeBudgetWei, attemptLimit } = this.#meta();
    const latched = stopRequests(this.#root).length > 0;
    const pauses = this.#db.prepare<[], string>("SELECT code FROM pauses ORDER BY sinceMs, code").pluck().all();
    // `stopped` keeps meaning "not running, for any reason"; `ownerStop` is the owner's own stop only.
    return { revision, enabled: !!enabled && !stopped && !latched && !pauses.length, stopped: !!stopped || latched || pauses.length > 0,
      ownerStop: !!stopped || latched, pauses, paymentCents, ordinaryCents, trustedCents, feeBudgetWei, attemptLimit };
  }
  binding(): { wallet: string; walletCreatedMs: number; modelUid: number; generation: number; storeRef: string } {
    this.#fresh();
    const { wallet, walletCreatedMs, modelUid, generation, store } = this.#meta();
    return { wallet, walletCreatedMs, modelUid, generation, storeRef: store };
  }
  /** Derived chain/projection DBs may be rebuilt here, never authoritative policy/history. */
  projectionDirectory(): string {
    this.#fresh();
    return this.#root;
  }
  /** Bills the service may try now, in order: anything in flight first, then every waiting bill that
   * is not waiting for the owner. A held bill never hides the ones behind it. */
  pendingObligations(): number[] {
    this.#fresh();
    return this.#db.prepare<[], number>(`SELECT o.id FROM obligations o LEFT JOIN releases r ON r.obligationId=o.id
      LEFT JOIN holds h ON h.obligationId=o.id
      WHERE (r.id IS NULL OR r.state IN ('reserved','held','signing','signed')) AND (h.owner IS NULL OR h.owner=0)
      ORDER BY r.state IN ('signing','signed') DESC, coalesce(r.recovered, 0) DESC, o.id`).pluck().all();
  }
  /** Every canonical bill with its state and hold, for the owner. */
  bills(): AutomaticBill[] {
    this.#fresh();
    return this.#db.prepare<[], { id: number; facts: string; state: AutomaticRelease["state"] | null; code: HoldCode | null; owner: number | null }>(
      `SELECT o.id, o.facts, r.state, h.code, h.owner FROM obligations o LEFT JOIN releases r ON r.obligationId=o.id
       LEFT JOIN holds h ON h.obligationId=o.id ORDER BY o.id`).all().map(row => {
      const facts = JSON.parse(row.facts) as CanonicalObligation;
      return { id: row.id, to: facts.to, amountCents: facts.amountCents, job: facts.job, state: row.state ?? "waiting",
        hold: row.code, waitsForOwner: row.owner === 1 };
    });
  }
  facts(obligationId: number): CanonicalObligation {
    this.#fresh();
    return this.#facts(obligationId);
  }
  projectionOf(releaseId: number): number {
    this.#fresh();
    return this.#db.prepare<[number], number>("SELECT projection FROM releases WHERE id=?").pluck().get(releaseId) ?? automaticRefusal();
  }
  releaseFor(obligationId: number): AutomaticRelease | undefined {
    this.#fresh();
    const id = this.#db.prepare<[number], number>("SELECT id FROM releases WHERE obligationId=?").pluck().get(obligationId);
    return id === undefined ? undefined : this.release(id);
  }
  #facts(obligationId: number): CanonicalObligation {
    const facts = Number.isSafeInteger(obligationId)
      ? this.#db.prepare<[number], string>("SELECT facts FROM obligations WHERE id=?").pluck().get(obligationId) : undefined;
    return facts ? JSON.parse(facts) as CanonicalObligation : automaticRefusal();
  }
  #approved(obligationId: number, code: HoldCode): boolean {
    const facts = this.#db.prepare<[number], string>("SELECT facts FROM obligations WHERE id=?").pluck().get(obligationId);
    return facts !== undefined && this.#db.prepare<[number, string], string>("SELECT facts FROM approvals WHERE obligationId=? AND code=?")
      .pluck().get(obligationId, code) === facts;
  }
  approvedFor(obligationId: number, code: HoldCode): boolean {
    this.#fresh();
    return this.#approved(obligationId, code);
  }
  #ownerHold(obligationId: number): HoldCode | undefined {
    return this.#db.prepare<[number], HoldCode>("SELECT code FROM holds WHERE obligationId=? AND owner=1").pluck().get(obligationId);
  }
  /** Hold one bill with a fixed code and one durable notice per code. An unsigned reservation is
   * released (no signature can exist before beginSigning), so a held bill never uses up the total. */
  #hold(obligationId: number, code: HoldCode, now: number): void {
    if (!Object.hasOwn(HOLD_CODES, code)) automaticRefusal();
    const facts = this.#facts(obligationId);
    const release = this.#db.prepare<[number], { id: number; state: string }>("SELECT id, state FROM releases WHERE obligationId=?").get(obligationId);
    if (release && release.state !== "reserved" && release.state !== "held") automaticRefusal();
    if (release?.state === "reserved") this.#db.prepare("UPDATE releases SET state='held' WHERE id=?").run(release.id);
    this.#db.prepare(`INSERT INTO holds(obligationId, code, owner, sinceMs) VALUES (?, ?, ?, ?)
      ON CONFLICT(obligationId) DO UPDATE SET code=excluded.code, owner=excluded.owner,
      sinceMs=iif(code=excluded.code, sinceMs, excluded.sinceMs)`).run(obligationId, code, Number(HOLD_CODES[code] === "owner"), now);
    this.#db.prepare("INSERT OR IGNORE INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES (?, ?, ?, ?, ?, ?)")
      .run(release?.id ?? null, obligationId, `held:${code}`, facts.amountCents, facts.job, now);
  }
  hold(obligationId: number, code: HoldCode): void {
    this.#write(() => this.#hold(obligationId, code, Math.max(Date.now(), this.#meta().lastMs)));
  }
  /** One service decision for one waiting bill: "ready" to try now, a hold code, or "off". Holds that
   * only wait for room are re-checked every time; owner holds stay until the owner decides. */
  assess(obligationId: number): HoldCode | "ready" | "off" {
    return this.#write(() => {
      const now = this.#clock();
      if (now < 0) return "off";
      const facts = this.#facts(obligationId);
      const release = this.#db.prepare<[number], { id: number; state: string }>("SELECT id, state FROM releases WHERE obligationId=?").get(obligationId);
      if (release && release.state !== "reserved" && release.state !== "held") return "off";
      const owner = this.#ownerHold(obligationId);
      if (owner) return owner;
      const usage = this.#usage(now, release?.id), policy = this.policy();
      const code = automaticBudgetHold(policy, facts.amountCents, this.#trusted(facts.job), usage.cents, usage.wei, usage.attempts,
        FEE_LIMIT_WEI, this.#approved(obligationId, "above-payment-limit"), this.#approved(obligationId, "daily-total"));
      if (code === "off") return "off";
      if (code) { this.#hold(obligationId, code, now); return code; }
      return "ready";
    });
  }
  /** Owner only: approve exactly this bill, repeating its recipient and whole-cent amount. Answers
   * its current owner hold; it never approves a conflict, a signed bill or a different bill. */
  approve(obligationId: number, to: string, amountCents: number): void {
    this.#write(() => {
      const facts = this.#facts(obligationId), code = this.#ownerHold(obligationId);
      const release = this.#db.prepare<[number], string>("SELECT state FROM releases WHERE obligationId=?").pluck().get(obligationId);
      if (!code || !APPROVABLE.includes(code) || typeof to !== "string" || !isAddress(to) || getAddress(to) !== facts.to ||
          amountCents !== facts.amountCents ||
          (release !== undefined && release !== "reserved" && release !== "held")) automaticRefusal();
      const now = Math.max(Date.now(), this.#meta().lastMs);
      this.#db.prepare("INSERT OR REPLACE INTO approvals(obligationId, code, facts, approvedMs) VALUES (?, ?, ?, ?)")
        .run(obligationId, code, JSON.stringify(facts), now);
      if (code === "records-closed") {
        // The closed mirror row stays as it is; the next attempt uses a fresh mirror row.
        this.#db.prepare("UPDATE releases SET projection=projection+1, paymentId=NULL WHERE obligationId=?").run(obligationId);
      }
      this.#db.prepare("DELETE FROM holds WHERE obligationId=?").run(obligationId);
      this.#db.prepare("INSERT OR IGNORE INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES ((SELECT id FROM releases WHERE obligationId=?), ?, ?, ?, ?, ?)")
        .run(obligationId, obligationId, `approved:${code}`, facts.amountCents, facts.job, now);
    });
  }
  /** AP1f.5, owner only: pay exactly this bill sooner although the day's total is reached, repeating its
   * recipient and whole-cent amount. Only for a bill held by the day's total; lifts that total for this bill
   * only, never the per-payment limit, the fee budget or a stop. Plain `approve` keeps refusing such a bill. */
  payNow(obligationId: number, to: string, amountCents: number): void {
    this.#write(() => {
      const facts = this.#facts(obligationId);
      const hold = this.#db.prepare<[number], string>("SELECT code FROM holds WHERE obligationId=?").pluck().get(obligationId);
      const release = this.#db.prepare<[number], string>("SELECT state FROM releases WHERE obligationId=?").pluck().get(obligationId);
      if (hold !== "daily-total" || typeof to !== "string" || !isAddress(to) || getAddress(to) !== facts.to || amountCents !== facts.amountCents ||
          amountCents > this.#meta().paymentCents || (release !== undefined && release !== "reserved" && release !== "held")) automaticRefusal();
      const now = Math.max(Date.now(), this.#meta().lastMs);
      this.#db.prepare("INSERT OR REPLACE INTO approvals(obligationId, code, facts, approvedMs) VALUES (?, 'daily-total', ?, ?)")
        .run(obligationId, JSON.stringify(facts), now);
      this.#db.prepare("DELETE FROM holds WHERE obligationId=?").run(obligationId);
      this.#db.prepare("INSERT OR IGNORE INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES ((SELECT id FROM releases WHERE obligationId=?), ?, 'approved:pay-now', ?, ?, ?)")
        .run(obligationId, obligationId, facts.amountCents, facts.job, now);
    });
  }
  /** AP1f.5: the owner's answers queued while the service held the writer lock, applied in queued order with
   * the same exact checks as at the command line. A refused one leaves one service notice naming its file. */
  applyOwnerAnswers(): number {
    this.#fresh();
    if (this.#readOnly) automaticRefusal();
    const queue = path.join(this.#root, "owner-answers");
    if (!fs.existsSync(queue)) return 0;
    directory(queue);
    const names = fs.readdirSync(queue).filter(name => INBOX_FILE.test(name)).sort();
    if (!names.length) return 0;
    const applied = path.join(queue, "applied"), refused = path.join(queue, "refused");
    privateDirectory(applied, queue); privateDirectory(refused, queue);
    let count = 0;
    for (const name of names) {
      const file = path.join(queue, name);
      let target = refused;
      try {
        const answer = JSON.parse(readPrivate(file)) as OwnerAnswer;
        validateOwnerAnswer(answer);
        if (answer.kind === "approve") this.approve(answer.id, answer.recipient, answer.amountCents);
        else if (answer.kind === "pay-now") this.payNow(answer.id, answer.recipient, answer.amountCents);
        else this.cancel(answer.id);
        target = applied; count++;
      } catch (error) {
        if (!(error instanceof AutomaticPaymentError) && !(error instanceof SyntaxError)) throw error;
        this.#write(() => this.#db.prepare(`INSERT INTO notices(releaseId, obligationId, state, amountCents, job, createdMs)
          VALUES (NULL, NULL, 'owner-answer-refused', NULL, ?, ?)`).run(name, Math.max(Date.now(), this.#meta().lastMs)));
      }
      fs.renameSync(file, path.join(target, name));
      syncDir(queue); syncDir(target);
    }
    return count;
  }
  /** Owner only: cancel a bill that has not been signed. A signed bill can never be cancelled. */
  cancel(obligationId: number): void {
    this.#write(() => {
      const facts = this.#facts(obligationId), now = Math.max(Date.now(), this.#meta().lastMs);
      const release = this.#db.prepare<[number], { id: number; state: string }>("SELECT id, state FROM releases WHERE obligationId=?").get(obligationId);
      if (release?.state === "cancelled") return;
      if (release && release.state !== "reserved" && release.state !== "held") automaticRefusal();
      if (release) this.#db.prepare("UPDATE releases SET state='cancelled' WHERE id=?").run(release.id);
      else this.#db.prepare(`INSERT INTO releases(obligationId, facts, policyRevision, trusted, state, createdMs)
        VALUES (?, ?, ?, ?, 'cancelled', ?)`).run(obligationId, JSON.stringify(facts), this.#meta().revision, Number(this.#trusted(facts.job)), now);
      this.#db.prepare("DELETE FROM holds WHERE obligationId=?").run(obligationId);
      const id = this.#db.prepare<[number], number>("SELECT id FROM releases WHERE obligationId=?").pluck().get(obligationId)!;
      this.#notice(id, "cancelled", now);
    });
  }
  /** A void mirror row (the model's checkpoint was restored before signing) gets a fresh mirror row.
   * Only unsigned bills qualify: no signature can exist before beginSigning. */
  freshProjection(releaseId: number): AutomaticRelease {
    this.#write(() => {
      const release = this.release(releaseId);
      if (release.state !== "reserved" && release.state !== "held") automaticRefusal();
      this.#db.prepare("UPDATE releases SET projection=projection+1, paymentId=NULL WHERE id=?").run(releaseId);
    });
    return this.release(releaseId);
  }
  /** AP1f.3: the agent's mirror row of a signed payment is void, closed or taken by another row: the
   * payment gets a fresh mirror row under the free id the caller found, with the same identity text (the
   * private chain view keeps its row). Protected facts (bytes, charge, outcome) are untouched; only the
   * mirror pointer moves. F10: the id is only a pointer. The free id the caller found has no row, so a release
   * still pointing there is stale and loses its pointer; it gets a fresh one at its own turn. */
  remapMirror(releaseId: number, paymentId: number): AutomaticRelease {
    this.#write(() => {
      const release = this.release(releaseId);
      if (!release.signed || !["signed", "confirmed", "failed"].includes(release.state) || !Number.isSafeInteger(paymentId) || paymentId < 1) automaticRefusal();
      this.#db.prepare("UPDATE releases SET paymentId=NULL WHERE paymentId=? AND id<>?").run(paymentId, releaseId);
      this.#db.prepare("UPDATE releases SET paymentId=? WHERE id=?").run(paymentId, releaseId);
    });
    return this.release(releaseId);
  }
  /** AP1f.3: the agent's records could not mirror this payment; one notice naming it, nothing else stops. */
  mirrorTrouble(releaseId: number): void {
    this.#write(() => this.#notice(releaseId, "mirror-trouble", Math.max(Date.now(), this.#meta().lastMs)));
  }
  configure(limits: Pick<AutomaticPolicy, "paymentCents" | "ordinaryCents" | "trustedCents">,
    feeBudgetWei: string, attemptLimit: number): void {
    validatePolicy(limits);
    if (!/^[1-9][0-9]{0,29}$/.test(feeBudgetWei) || !Number.isSafeInteger(attemptLimit) || attemptLimit < 1 || attemptLimit > 10_000) automaticRefusal();
    this.#write(() => this.#db.prepare(`UPDATE meta SET paymentCents=@paymentCents, ordinaryCents=@ordinaryCents,
      trustedCents=@trustedCents, feeBudgetWei=@feeBudgetWei, attemptLimit=@attemptLimit, revision=revision+1 WHERE id=1`)
      .run({ ...limits, feeBudgetWei, attemptLimit }));
  }
  /** Explicit owner action only. No startup, tool or restored checkpoint calls this. */
  enable(): void {
    // Only the stop requests that existed before this enable began are cleared: one requested at the
    // same moment survives, and the service stays stopped.
    const seen = stopRequests(this.#root);
    this.#write(() => {
      if (this.#meta().feeBudgetWei === null || this.#meta().attemptLimit === null || this.#clock(true) < 0) automaticRefusal();
      // F13: a signing begun in this opening may still be under way. One left by an earlier opening was interrupted
      // for certain (the single-writer lock proves that process is gone) and never keeps the owner from enabling:
      // its own pause stays, and the service settles it by the recorded nonce before anything else is signed.
      const signing = this.#db.prepare<[], number>("SELECT id FROM releases WHERE state='signing'").pluck().all();
      if (signing.some(id => this.#signingHere.has(id))) automaticRefusal();
      this.#db.prepare("DELETE FROM pauses WHERE code NOT IN (SELECT 'signing:' || id FROM releases WHERE state='signing')").run();
      this.#db.prepare("UPDATE meta SET enabled=1, stopped=0, fault=0, revision=revision+1 WHERE id=1").run();
    });
    for (const file of seen) fs.unlinkSync(file);
    if (seen.length) syncDir(this.#root);
  }
  stop(): void {
    requestAutomaticStop(this.#root);
    this.#write(() => this.#db.prepare("UPDATE meta SET enabled=0, stopped=1, revision=revision+1 WHERE id=1").run());
  }
  heartbeat(): void {
    const okay = this.#write(() => this.#clock() >= 0);
    if (!okay) automaticRefusal();
  }
  /** The service's heartbeat: records a clock pause instead of throwing. */
  clockCheck(): boolean {
    return this.#write(() => this.#clock() >= 0);
  }
  /** The node's final block confirms the wall clock after a gap or jump: final no later than a minute
   * ahead of this clock and no more than an hour behind it, and the clock never went backwards. */
  confirmClock(finalMs: number): boolean {
    return this.#write(() => {
      const now = Date.now(), meta = this.#meta();
      const codes = this.#db.prepare<[], string>("SELECT code FROM pauses WHERE code IN ('clock-gap','clock-jump')").pluck().all();
      if (!codes.length || !Number.isSafeInteger(finalMs) || now < meta.lastMs || finalMs > now + 60_000 || now - finalMs > 3_600_000) return false;
      for (const code of codes) this.#resume(code, now);
      this.#db.prepare("UPDATE meta SET lastMs=? WHERE id=1").run(now);
      this.#wall = now; this.#monotonic = performance.now();
      return true;
    });
  }
  /** Interrupted signing, settled by evidence: nothing signed was persisted anywhere (checked by the
   * caller in the mirrors, here in the protected history) and the node reports the recorded nonce
   * unused, latest and pending. The bill returns to the queue first and must be signed with that same
   * nonce. If the nonce was used, it is a conflict: the bill is held and the service waits for the owner. */
  settleInterruptedSigning(id: number, latestNonce: number, pendingNonce: number): "recovered" | "conflict" {
    return this.#write(() => {
      const release = this.release(id), now = Math.max(Date.now(), this.#meta().lastMs);
      if (release.state !== "signing" || release.signed || release.signingNonce === null) automaticRefusal();
      if (latestNonce === release.signingNonce && pendingNonce === release.signingNonce) {
        this.#db.prepare("UPDATE releases SET state='reserved', recovered=1 WHERE id=?").run(id);
        this.#resume(`signing:${id}`, now);
        this.#notice(id, "recovered", now);
        return "recovered" as const;
      }
      this.#db.prepare("UPDATE releases SET state='held' WHERE id=?").run(id);
      this.#hold(release.obligationId, "conflict", now);
      this.#db.prepare("DELETE FROM pauses WHERE code=?").run(`signing:${id}`);
      this.#pause(`conflict:${id}`, now);
      return "conflict" as const;
    });
  }
  /** The service pauses itself after a signing interruption. Not the owner's stop. */
  pauseSigning(id: number): void {
    this.#write(() => {
      if (this.release(id).state !== "signing") automaticRefusal();
      this.#pause(`signing:${id}`, Math.max(Date.now(), this.#meta().lastMs));
      this.#db.prepare("UPDATE meta SET revision=revision+1 WHERE id=1").run();
    });
  }
  trust(job: string, trusted: boolean): void {
    if (!safeReference(job) || typeof trusted !== "boolean") automaticRefusal();
    this.#write(() => {
      this.#db.prepare("INSERT INTO trusted_jobs VALUES (?, ?) ON CONFLICT(job) DO UPDATE SET trusted=excluded.trusted").run(job, Number(trusted));
      this.#db.prepare("UPDATE meta SET revision=revision+1 WHERE id=1").run();
    });
  }
  #trusted(job: string): boolean {
    return this.#db.prepare<[string], number>("SELECT trusted FROM trusted_jobs WHERE job=?").pluck().get(job) === 1;
  }
  /** Called only by a reviewed trusted source/coordinator, NEVER on model proposal facts. */
  register(obligation: CanonicalObligation): number {
    validateObligation(obligation, this.#meta().wallet);
    const facts = JSON.stringify(obligation);
    return this.#write(() => {
      const same = this.#db.prepare<[string, string, string], { id: number; facts: string }>(
        "SELECT id, facts FROM obligations WHERE source=? AND (externalRef=? OR groupRef=?)")
        .all(obligation.source, obligation.externalRef, obligation.groupRef);
      if (same.length) {
        if (same.length !== 1 || same[0].facts !== facts) automaticRefusal();
        return same[0].id;
      }
      return Number(this.#db.prepare("INSERT INTO obligations(source, externalRef, groupRef, facts) VALUES (?, ?, ?, ?)")
        .run(obligation.source, obligation.externalRef, obligation.groupRef, facts).lastInsertRowid);
    });
  }
  /** Register every queued bill in the private inbox, oldest first. Each file moves to `registered/` or,
   * when it is malformed, linked, foreign-owned or conflicts with a known bill, to `refused/` with a
   * service notice naming the file. A crash before the move re-registers the same facts idempotently. */
  ingest(): number {
    this.#fresh();
    if (this.#readOnly) automaticRefusal();
    const inbox = path.join(this.#root, "inbox");
    if (!fs.existsSync(inbox)) return 0;
    directory(inbox);
    const names = fs.readdirSync(inbox).filter(name => INBOX_FILE.test(name)).sort();
    if (!names.length) return 0;
    const registered = path.join(inbox, "registered"), refused = path.join(inbox, "refused");
    privateDirectory(registered, inbox); privateDirectory(refused, inbox);
    let count = 0;
    for (const name of names) {
      const file = path.join(inbox, name);
      let target = refused;
      try {
        this.register(JSON.parse(readPrivate(file)) as CanonicalObligation);
        target = registered; count++;
      } catch (error) {
        if (!(error instanceof AutomaticPaymentError) && !(error instanceof SyntaxError)) throw error;
        this.#write(() => this.#db.prepare(`INSERT INTO notices(releaseId, obligationId, state, amountCents, job, createdMs)
          VALUES (NULL, NULL, 'intake-refused', NULL, ?, ?)`).run(name, Math.max(Date.now(), this.#meta().lastMs)));
      }
      fs.renameSync(file, path.join(target, name));
      syncDir(inbox); syncDir(target);
    }
    return count;
  }
  #usage(now: number, exclude?: number): { cents: number; wei: bigint; attempts: number } {
    const rows = this.#db.prepare<[number, number], { amountCents: number; state: string; chargedMs: number | null }>(`
      SELECT json_extract(facts, '$.amountCents') AS amountCents, state, chargedMs FROM releases
      WHERE id != ? AND state NOT IN ('cancelled','held') AND (state NOT IN ('confirmed','failed') OR chargedMs > ?)`)
      .all(exclude ?? 0, now - ROLLING_DAY_MS);
    return { cents: rows.reduce((sum, row) => sum + row.amountCents, 0), wei: FEE_LIMIT_WEI * BigInt(rows.length), attempts: rows.length };
  }
  reserve(obligationId: number): AutomaticRelease {
    const id = this.#write(() => {
      const now = this.#clock();
      if (now < 0) return null;
      const existing = this.#db.prepare<[number], number>("SELECT id FROM releases WHERE obligationId=?").pluck().get(obligationId);
      const approved = this.#approved(obligationId, "above-payment-limit"), paidNow = this.#approved(obligationId, "daily-total");
      if (existing !== undefined) {
        const release = this.release(existing);
        if (release.state === "reserved" || release.state === "held") {
          if (this.#ownerHold(obligationId)) automaticRefusal();
          const policy = this.policy(), usage = this.#usage(now, existing), trusted = this.#trusted(release.obligation.job);
          requireAutomaticBudget(policy, release.obligation.amountCents, trusted, usage.cents, usage.wei, usage.attempts, FEE_LIMIT_WEI, approved, paidNow);
          this.#db.prepare("UPDATE releases SET policyRevision=?,trusted=?,state='reserved' WHERE id=?").run(policy.revision, Number(trusted), existing);
          this.#db.prepare("DELETE FROM holds WHERE obligationId=?").run(obligationId);
        }
        return existing;
      }
      const facts = this.#db.prepare<[number], string>("SELECT facts FROM obligations WHERE id=?").pluck().get(obligationId);
      if (!facts || this.#ownerHold(obligationId)) return automaticRefusal();
      const obligation = JSON.parse(facts) as CanonicalObligation;
      const trusted = this.#trusted(obligation.job), usage = this.#usage(now);
      requireAutomaticBudget(this.policy(), obligation.amountCents, trusted, usage.cents, usage.wei, usage.attempts, FEE_LIMIT_WEI, approved, paidNow);
      this.#db.prepare("DELETE FROM holds WHERE obligationId=?").run(obligationId);
      const id = Number(this.#db.prepare(`INSERT INTO releases(obligationId, facts, policyRevision, trusted, state, createdMs)
        VALUES (?, ?, ?, ?, 'reserved', ?)`).run(obligationId, facts, this.policy().revision, Number(trusted), now).lastInsertRowid);
      this.#notice(id, "reserved", now);
      return id;
    });
    if (id === null) return automaticRefusal();
    return this.release(id);
  }
  release(id: number): AutomaticRelease {
    this.#fresh();
    const row = this.#db.prepare<[number], StoredRelease>("SELECT * FROM releases WHERE id=?").get(id);
    if (!row) return automaticRefusal();
    return { id: row.id, obligationId: row.obligationId, obligation: JSON.parse(row.facts) as CanonicalObligation, policyRevision: row.policyRevision,
      trusted: !!row.trusted, state: row.state, createdMs: row.createdMs, chargedMs: row.chargedMs, paymentId: row.paymentId,
      signed: row.nonce !== null && row.txHash !== null && row.raw !== null ? { nonce: row.nonce, txHash: row.txHash, raw: row.raw } : null,
      signingNonce: row.signingNonce ?? null, recovered: row.recovered === 1 };
  }
  releases(): AutomaticRelease[] {
    this.#fresh();
    return this.#db.prepare<[], number>("SELECT id FROM releases ORDER BY id").pluck().all().map(id => this.release(id));
  }
  #eligible(release: AutomaticRelease, now: number): void {
    const policy = this.policy(), usage = this.#usage(now, release.id);
    if (release.policyRevision !== policy.revision || release.trusted !== this.#trusted(release.obligation.job)) automaticRefusal();
    requireAutomaticBudget(policy, release.obligation.amountCents, release.trusted, usage.cents, usage.wei, usage.attempts, FEE_LIMIT_WEI,
      this.#approved(release.obligationId, "above-payment-limit"), this.#approved(release.obligationId, "daily-total"));
  }
  beginSigning(id: number, paymentId: number, nonce?: number): void {
    const okay = this.#write(() => {
      const now = this.#clock();
      if (now < 0) return false;
      const release = this.release(id);
      if (release.state !== "reserved" || !Number.isSafeInteger(paymentId) || paymentId < 1 ||
          (nonce !== undefined && (!Number.isSafeInteger(nonce) || nonce < 0)) ||
          this.#db.prepare("SELECT 1 FROM releases WHERE state IN ('signing','signed')").get()) automaticRefusal();
      // A recovered bill is signed again only with the nonce its interrupted signing recorded.
      if (release.recovered && (nonce === undefined || nonce !== release.signingNonce)) automaticRefusal();
      this.#eligible(release, now);
      // F10: the mirror row the caller just made for this bill is the one at this id; a release still pointing
      // there is stale (its own row was lost) and gets a fresh pointer at its own turn. Never a hold for that.
      this.#db.prepare("UPDATE releases SET paymentId=NULL WHERE paymentId=? AND id<>?").run(paymentId, id);
      this.#db.prepare("UPDATE releases SET state='signing', paymentId=?, signingNonce=? WHERE id=?").run(paymentId, nonce ?? null, id);
      this.#signingHere.add(id);
      return true;
    });
    if (!okay) automaticRefusal();
  }
  /** The validated kernel candidate is durably charged here before it can be mirrored or broadcast. */
  commitSigned(id: number, signed: Signed): Signed {
    const okay = this.#write(() => {
      const now = this.#clock();
      if (now < 0) return false;
      const release = this.release(id);
      if (release.state !== "signing" || !Number.isSafeInteger(signed.nonce) || signed.nonce < 0 ||
          !/^0x[0-9a-f]{64}$/.test(signed.txHash) || !/^0x02[0-9a-f]+$/.test(signed.raw)) automaticRefusal();
      this.#eligible(release, now);
      this.#db.prepare("UPDATE releases SET state='signed', recovered=0, nonce=?, txHash=?, raw=?, chargedMs=? WHERE id=?")
        .run(signed.nonce, signed.txHash, signed.raw, now, id);
      this.#notice(id, "signed", now);
      return true;
    });
    if (!okay) return automaticRefusal();
    return this.release(id).signed ?? automaticRefusal();
  }
  mayBroadcast(id: number): AutomaticRelease {
    const okay = this.#write(() => this.#clock() >= 0);
    const release = this.release(id), policy = this.policy();
    if (!okay || !policy.enabled || policy.stopped || release.state !== "signed" || !release.signed) automaticRefusal();
    // Trust revocation stops further automatic rebroadcast, but never erases the existing charge.
    if (release.trusted && !this.#trusted(release.obligation.job)) automaticRefusal();
    return release;
  }
  /** The tick's re-send of the identical stored bytes (AP1f.1). Its own `uncertain` pause does not stop
   * it; the owner's stop, any other pause, a backwards clock or a revoked trust does. Null = not now. */
  mayRebroadcast(id: number): AutomaticRelease | null {
    const okay = this.#write(() => this.#clock() >= 0);
    const release = this.release(id), policy = this.policy();
    if (!okay || !this.#meta().enabled || policy.ownerStop || policy.pauses.some(code => code !== `uncertain:${id}`) ||
        release.state !== "signed" || !release.signed) return null;
    if (release.trusted && !this.#trusted(release.obligation.job)) return null;
    return release;
  }
  uncertain(id: number): void {
    this.#write(() => {
      const release = this.release(id);
      if (release.state !== "signed") automaticRefusal();
      const now = Math.max(Date.now(), release.createdMs);
      this.#notice(id, "uncertain", now);
      // Resumes by itself only when the chain proves this payment final (settled below).
      this.#pause(`uncertain:${id}`, now);
      this.#db.prepare("UPDATE meta SET revision=revision+1 WHERE id=1").run();
    });
  }
  settled(id: number, outcome: "confirmed" | "failed"): void {
    this.#write(() => {
      const release = this.release(id);
      if (release.state === outcome) return;
      if (release.state !== "signed") automaticRefusal();
      const now = Math.max(Date.now(), release.chargedMs ?? release.createdMs);
      this.#db.prepare("UPDATE releases SET state=?, chargedMs=? WHERE id=?").run(outcome, now, id);
      this.#notice(id, outcome, now);
      // F11: this payment's nonce is now used in a final block (confirmed, or mined and reverted), so a lost
      // signature of a recovered bill with the same nonce can never be mined: that bill may take a new nonce.
      this.#db.prepare("UPDATE releases SET recovered=0 WHERE recovered=1 AND signingNonce=? AND state IN ('reserved','held') AND id<>?")
        .run(release.signed?.nonce ?? -1, id);
      if (outcome === "confirmed") this.#resume(`uncertain:${id}`, now);
      if (outcome === "failed") {
        this.#db.prepare("DELETE FROM pauses WHERE code=?").run(`uncertain:${id}`);
        this.#pause(`failed:${id}`, now);
        this.#db.prepare("UPDATE meta SET revision=revision+1 WHERE id=1").run();
      }
    });
  }
  cancelUnsigned(id: number): void {
    this.#write(() => {
      const release = this.release(id);
      if (release.state !== "reserved" && release.state !== "held") automaticRefusal();
      this.#db.prepare("UPDATE releases SET state='cancelled' WHERE id=?").run(id);
      this.#db.prepare("DELETE FROM holds WHERE obligationId=?").run(release.obligationId);
      this.#notice(id, "cancelled", Math.max(Date.now(), release.createdMs));
    });
  }
  #notice(id: number, state: string, now: number): void {
    const release = this.release(id);
    this.#db.prepare("INSERT OR IGNORE INTO notices(releaseId, obligationId, state, amountCents, job, createdMs) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, release.obligationId, state, release.obligation.amountCents, release.obligation.job, now);
  }
  /** Notices about bills: holds, approvals, reservations, signatures, outcomes. */
  notices(): AutomaticNotice[] {
    this.#fresh();
    return this.#db.prepare<[], Omit<AutomaticNotice, "delivered"> & { delivered: number }>("SELECT * FROM notices WHERE obligationId IS NOT NULL ORDER BY id")
      .all().map(row => ({ ...row, delivered: !!row.delivered }));
  }
  /** Notices about the service itself: each automatic pause and each resumption on evidence. */
  serviceNotices(): AutomaticNotice[] {
    this.#fresh();
    return this.#db.prepare<[], Omit<AutomaticNotice, "delivered"> & { delivered: number }>("SELECT * FROM notices WHERE obligationId IS NULL ORDER BY id")
      .all().map(row => ({ ...row, delivered: !!row.delivered }));
  }
  signedAt(id: number): number {
    this.#fresh();
    return this.#db.prepare<[number], number>("SELECT createdMs FROM notices WHERE releaseId=? AND state='signed'").pluck().get(id) ?? automaticRefusal();
  }
  acknowledgeNotice(id: number): void {
    this.#write(() => {
      if (!Number.isSafeInteger(id) || id < 1 || !this.#db.prepare("SELECT 1 FROM notices WHERE id=?").get(id)) automaticRefusal();
      this.#db.prepare("UPDATE notices SET delivered=1 WHERE id=?").run(id);
    });
  }
  /** Independent protected history only. Keys and derived chain/model state are NOT this backup.
   * Keep the current witness separately; a backup plus its own old witness cannot prove freshness. */
  async backup(file: string): Promise<void> {
    this.#fresh();
    if (this.#backingUp || this.policy().enabled || !this.policy().stopped || !absolute(file) ||
        file.startsWith(this.#root + path.sep) || file === this.#witness || file.startsWith(this.#witness + ".writer-lock")) automaticRefusal();
    external(file, privateHome()); directory(path.dirname(file));
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.closeSync(fd);
    // A busy-service stop may have been a latch only. Persist that stopped policy
    // into the snapshot itself before taking its independently witnessed head.
    this.stop();
    this.#backingUp = true;
    try {
      await this.#db.backup(file);
      regular(file);
      const copied = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { fs.fsyncSync(copied); } finally { fs.closeSync(copied); }
      this.#fresh();
      const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      privateWrite(file + ".manifest", JSON.stringify({ format: 1, head: this.#head(), sha256 }));
      syncDir(path.dirname(file));
    } finally { this.#backingUp = false; }
  }
  close(): void {
    if (this.#closed) return;
    if (this.#backingUp) automaticRefusal();
    this.#db.close(); this.#closed = true;
    if (this.#readOnly) return;
    fs.unlinkSync(path.join(this.#root, "writer.lock"));
    fs.unlinkSync(this.#witness + ".writer-lock");
    this.#unlock();
    syncDir(this.#root);
  }
}

/** Explicit owner recovery to a NEW private directory; never replaces a running history.
 * The independently retained current witness is mandatory. Starts stopped even when
 * the backup's policy says otherwise; the signing key is restored separately. */
export function restoreAutomaticStore(root: string, witness: string, backup: string, modelUid: number): AutomaticStore {
  try {
    if (!absolute(root) || !absolute(witness) || !absolute(backup) || witness === root || backup === root ||
        witness.startsWith(root + path.sep) || backup.startsWith(root + path.sep)) automaticRefusal();
    external(root, privateHome()); external(backup, privateHome()); external(witness, privateHome());
    directory(path.dirname(root)); directory(path.dirname(backup)); directory(path.dirname(witness));
    if (present(installationMarker(root))) automaticRefusal();
    regular(backup);
    const manifest = JSON.parse(readPrivate(backup + ".manifest")) as { format: number; head: string; sha256: string };
    const source = fs.readFileSync(backup);
    if (manifest.format !== 1 || manifest.head !== readPrivate(witness) ||
        manifest.sha256 !== createHash("sha256").update(source).digest("hex")) automaticRefusal();
    const probe = new Database(backup, { readonly: true, fileMustExist: true });
    try {
      const version = probe.pragma("user_version", { simple: true }) as number;
      if (probe.pragma("integrity_check", { simple: true }) !== "ok" ||
          !Number.isSafeInteger(version) || version < 0 || version > migrations.length) automaticRefusal();
      const meta = probe.prepare<[], Meta>("SELECT * FROM meta WHERE id=1").get();
      if (!meta || meta.modelUid !== modelUid || meta.enabled || !meta.stopped ||
          JSON.stringify({ store: meta.store, wallet: meta.wallet, walletCreatedMs: meta.walletCreatedMs, generation: meta.generation }) !== manifest.head) automaticRefusal();
    } finally { probe.close(); }
    const digest = createHash("sha256").update(JSON.stringify({ backup, modelUid, head: manifest.head, sha256: manifest.sha256 })).digest("hex");
    const marker = root + ".restoring-" + digest, markers = restorationMarkers(root);
    if (witness === marker || witness.startsWith(marker + path.sep) || backup === marker || backup.startsWith(marker + path.sep)) automaticRefusal();
    if (markers.length) {
      if (markers.length !== 1 || markers[0] !== marker) automaticRefusal();
      directory(marker); if (fs.readdirSync(marker).length) automaticRefusal();
    } else {
      if (present(root)) automaticRefusal();
      fs.mkdirSync(marker, { mode: 0o700 }); syncDir(marker); syncDir(path.dirname(marker));
    }
    if (!present(root)) { fs.mkdirSync(root, { mode: 0o700 }); syncDir(path.dirname(root)); }
    directory(root);
    const file = path.join(root, "releaser.db"), temporary = path.join(root, "restore-copy.db");
    const stopName = `owner-stop.${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
    return new AutomaticStore(root, witness, { modelUid, restoreInstallation: () => {
      if (readPrivate(witness) !== manifest.head || !fs.readFileSync(backup).equals(source) ||
          JSON.stringify(JSON.parse(readPrivate(backup + ".manifest"))) !== JSON.stringify(manifest)) automaticRefusal();
      for (const name of fs.readdirSync(root)) {
        if (!["releaser.db", "releaser.db-wal", "releaser.db-shm", "writer.lock", "writer.lock.db",
          "writer.lock.db-journal", "restore-copy.db", stopName].includes(name) && !INSTALLATION_TEMPORARY.test(name)) automaticRefusal();
        regular(path.join(root, name));
      }
      clearInstallationTemporaries(root);
      const wal = path.join(root, "releaser.db-wal");
      if (present(wal) && fs.statSync(wal).size !== 0) automaticRefusal();
      if (present(file)) {
        if (present(temporary) || !fs.readFileSync(file).equals(source)) automaticRefusal();
      } else {
        if (!present(temporary)) {
          fs.copyFileSync(backup, temporary, fs.constants.COPYFILE_EXCL);
          fs.chmodSync(temporary, 0o600);
        }
        regular(temporary);
        const partial = fs.readFileSync(temporary);
        if (partial.length > source.length || !source.subarray(0, partial.length).equals(partial)) automaticRefusal();
        const copied = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
        try {
          let offset = partial.length;
          while (offset < source.length) {
            const count = fs.writeSync(copied, source, offset, source.length - offset, offset);
            if (count <= 0) automaticRefusal();
            offset += count;
          }
          fs.fsyncSync(copied);
        } finally { fs.closeSync(copied); }
        fs.renameSync(temporary, file); syncDir(root);
      }
      const stop = path.join(root, stopName), text = Buffer.from("stop\n");
      const prefix = present(stop) ? fs.readFileSync(stop) : Buffer.alloc(0);
      if (prefix.length > text.length || !text.subarray(0, prefix.length).equals(prefix)) automaticRefusal();
      const stopped = fs.openSync(stop, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW |
        (present(stop) ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL), 0o600);
      try {
        if (prefix.length < text.length) fs.writeSync(stopped, text, prefix.length, text.length - prefix.length, prefix.length);
        fs.fsyncSync(stopped);
      } finally { fs.closeSync(stopped); }
      if (readPrivate(stop) !== "stop\n") automaticRefusal();
      syncDir(root);
      fs.rmdirSync(marker); syncDir(path.dirname(marker));
    } });
  } catch { return automaticRefusal(); }
}
