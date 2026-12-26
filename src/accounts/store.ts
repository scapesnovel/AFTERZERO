/**
 * AC1: the protected account registry, deliberately NOT the model's SQLite/checkpoint. It runs as the
 * trusted service identity, separate from the configured model UID, with the same rules as AP1: private
 * single-link files, one live writer, FULL-sync transactions and a separately kept generation witness.
 * It never holds a secret value: credentials live in the sealed vault (secrets.ts) under opaque handles.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { absolute, external, privateHome } from "../state/private-paths.js";
import { INBOX_FILE, protectedFiles } from "../state/protected-files.js";
import {
  HELD_REASONS, ROLLING_DAY_MS, accountRefusal, classifyAccount, reference, validateAccountRequest, validateAccountScope,
  type AccountRequest, type AccountScope, type Classification,
} from "./policy.js";

const files = protectedFiles(accountRefusal);
export type AccountState =
  | "requested" | "eligible" | "held" | "needs-human" | "duplicate" | "creating" | "uncertain" | "created" | "refused" | "cancelled" | "revoked";
/** Nothing has been sent for these yet; they are classified again at every tick. */
const WAITING = "('requested','eligible','held','duplicate')";
/** Accounts that exist or may exist at the provider. */
const LIVE = "('creating','uncertain','created','revoked')";
export type AccountEventKind = "created" | "revoked" | "needs-human" | "held" | "uncertain" | "refused" | "duplicate" | "intake-refused" | "recovery-reference-mismatch";
export interface AccountRecord {
  readonly id: number; readonly key: string; readonly service: string; readonly origin: string; readonly purpose: string;
  readonly job: string; readonly state: AccountState; readonly reason: string | null; readonly waitsForOwner: boolean;
  readonly duplicateOf: number | null; readonly accountRef: string | null; readonly scopeRevision: number;
}
/** What a model-facing component may learn: no handle, key or secret. */
export interface AccountReference {
  readonly key: string; readonly service: string; readonly state: AccountState; readonly reason: string | null; readonly account: string | null;
}
/** Readable later by a daily report. Never a secret value or a vault handle. */
export interface AccountEvent {
  readonly id: number; readonly requestId: number | null; readonly kind: AccountEventKind; readonly reason: string | null;
  readonly service: string | null; readonly origin: string | null; readonly purpose: string | null; readonly job: string | null;
  readonly accountRef: string | null; readonly scopeRevision: number; readonly atMs: number;
}
/** The intent committed before anything is sent. The same idempotency key is used for every later send. */
export interface CreationIntent {
  readonly id: number; readonly request: AccountRequest; readonly idempotencyKey: string; readonly secretHandle: string;
}
interface Meta { store: string; modelUid: number; generation: number; enabled: number; stopped: number; lastMs: number; scopeRevision: number }
interface Row {
  id: number; key: string; facts: string; origin: string; state: AccountState; reason: string | null; duplicateOf: number | null;
  scopeRevision: number; receivedMs: number; updatedMs: number; idempotencyKey: string | null; secretHandle: string | null;
  tokenHandle: string | null; accountRef: string | null; startedMs: number | null; notBefore: number | null; attempts: number;
}
interface StoreOptions {
  readonly modelUid: number;
  /** Owner status/events while the service runs: no writer lock, no write. A witness one step behind is a write in progress. */
  readonly readOnly?: boolean;
  /** Service start only: a witness exactly one generation behind an otherwise identical history is repaired. */
  readonly repairWitness?: boolean;
  /** Explicit first installation by the owner; opening never creates missing history. */
  readonly initialize?: boolean;
  /** Owner installation only; prepare the vault under both locks before publishing a usable registry. */
  readonly prepareInstallation?: () => void;
  /** Internal restore seam: verified copying under both locks, before opening the destination. */
  readonly restoreInstallation?: () => void;
}
export const ACCOUNT_BASE_SCHEMA = `
  CREATE TABLE meta(
    id INTEGER PRIMARY KEY CHECK(id=1), store TEXT NOT NULL, modelUid INTEGER NOT NULL, generation INTEGER NOT NULL,
    enabled INTEGER NOT NULL, stopped INTEGER NOT NULL, lastMs INTEGER NOT NULL, scopeRevision INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE scopes(revision INTEGER PRIMARY KEY, scope TEXT NOT NULL, setMs INTEGER NOT NULL) STRICT;
  CREATE TABLE pauses(code TEXT PRIMARY KEY, sinceMs INTEGER NOT NULL) STRICT;
  CREATE TABLE requests(
    id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, facts TEXT NOT NULL, origin TEXT NOT NULL, state TEXT NOT NULL, reason TEXT,
    duplicateOf INTEGER REFERENCES requests(id), scopeRevision INTEGER NOT NULL, receivedMs INTEGER NOT NULL, updatedMs INTEGER NOT NULL,
    idempotencyKey TEXT UNIQUE, secretHandle TEXT UNIQUE, tokenHandle TEXT UNIQUE, accountRef TEXT, startedMs INTEGER,
    notBefore INTEGER, attempts INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE events(
    id INTEGER PRIMARY KEY, requestId INTEGER REFERENCES requests(id), kind TEXT NOT NULL, reason TEXT, service TEXT, origin TEXT,
    purpose TEXT, job TEXT, accountRef TEXT, scopeRevision INTEGER NOT NULL, atMs INTEGER NOT NULL, UNIQUE(requestId, kind)
  ) STRICT;`;
/** Append-only migrations; preserve existing protected registries. */
const migrations: readonly string[] = [`
  ALTER TABLE requests ADD COLUMN providerDuplicate INTEGER NOT NULL DEFAULT 0;
  UPDATE requests SET providerDuplicate=1 WHERE state='duplicate' AND idempotencyKey IS NOT NULL;
  ALTER TABLE events RENAME TO events_v0;
  CREATE TABLE events(
    id INTEGER PRIMARY KEY, requestId INTEGER REFERENCES requests(id), kind TEXT NOT NULL, reason TEXT, service TEXT, origin TEXT,
    purpose TEXT, job TEXT, accountRef TEXT, scopeRevision INTEGER NOT NULL, atMs INTEGER NOT NULL
  ) STRICT;
  INSERT INTO events SELECT * FROM events_v0;
  DROP TABLE events_v0;
  CREATE UNIQUE INDEX account_event_reason ON events(requestId, kind, coalesce(reason, ''));
`, `
  ALTER TABLE requests ADD COLUMN tokenAttempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE requests ADD COLUMN tokenNotBefore INTEGER;
`];
export const ACCOUNT_SCHEMA_VERSION = migrations.length;
const ACCOUNT_REF = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const HANDLE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const canonicalRequest = (request: AccountRequest) => JSON.stringify(Object.fromEntries(
  Object.keys(request).sort().map(key => [key, request[key as keyof AccountRequest]])));

function oneBehind(witness: string, head: string): boolean {
  try {
    const old = JSON.parse(witness) as Record<string, unknown>, now = JSON.parse(head) as Record<string, unknown>;
    return Object.keys(old).sort().join(",") === "generation,store" && old.store === now.store &&
      typeof now.generation === "number" && old.generation === now.generation - 1;
  } catch { return false; }
}
/** The owner's stop, usable while the service holds the writer lock. */
export function requestAccountStop(root: string): void {
  files.directory(root); requireInstalled(root); files.requestStop(root);
}
/** Trusted components (the owner, later the reviewed work coordinator) queue one request; the service
 * registers it at its next tick. Needs no writer lock. The model's identity cannot write here. */
export function requestAccount(root: string, request: AccountRequest): string {
  files.directory(root); requireInstalled(root);
  validateAccountRequest(request);
  return files.queue(path.join(root, "inbox"), JSON.stringify(request));
}

// A sibling directory is an atomic, untorn marker. It is durable BEFORE root or lock creation.
const installationMarker = (root: string) => root + ".installing";
function restorationMarkers(root: string): string[] {
  const prefix = path.basename(root) + ".restoring-";
  return fs.readdirSync(path.dirname(root)).filter(name => name.startsWith(prefix)).map(name => path.join(path.dirname(root), name));
}
const present = (file: string) => fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
function requireInstalled(root: string): void {
  if (present(installationMarker(root)) || restorationMarkers(root).length) accountRefusal();
}
const INSTALLATION_TEMPORARY = /^\.replace-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Called only after both writer locks and the complete installation allowlist are checked. */
function clearInstallationTemporaries(root: string): void {
  const names = fs.readdirSync(root).filter(name => INSTALLATION_TEMPORARY.test(name));
  for (const name of names) {
    const file = path.join(root, name); files.regular(file); fs.unlinkSync(file);
  }
  if (names.length) files.syncDir(root);
}
function installationFiles(root: string): void {
  const allowed = new Set(["accounts.db", "accounts.db-wal", "accounts.db-shm", "accounts.db-journal",
    "writer.lock", "writer.lock.db", "writer.lock.db-journal"]);
  for (const name of fs.readdirSync(root)) {
    if (!allowed.has(name) && !INSTALLATION_TEMPORARY.test(name)) accountRefusal();
    files.regular(path.join(root, name));
  }
}
function prepareInstallation(root: string, witness: string): string {
  if (restorationMarkers(root).length) accountRefusal();
  const marker = installationMarker(root);
  if (witness === marker || witness.startsWith(marker + path.sep)) accountRefusal();
  if (present(marker)) {
    files.directory(marker);
    if (fs.readdirSync(marker).length) accountRefusal();
  } else {
    // No witness is never evidence that used history may be erased. Only an actually empty
    // directory (or no directory) can precede the durable installation marker.
    if (present(witness)) accountRefusal();
    if (present(root)) { files.directory(root); if (fs.readdirSync(root).length) accountRefusal(); }
    fs.mkdirSync(marker, { mode: 0o700 });
    files.syncDir(marker); files.syncDir(path.dirname(marker));
  }
  if (!present(root)) { fs.mkdirSync(root, { mode: 0o700 }); files.syncDir(path.dirname(root)); }
  files.directory(root); installationFiles(root);
  return marker;
}
/** A marked installation may be resumed, never reset. Used or unknown history is a refusal. */
function pristineInstallation(db: Database.Database, modelUid: number): void {
  if (db.pragma("integrity_check", { simple: true }) !== "ok" ||
      db.pragma("user_version", { simple: true }) !== migrations.length) accountRefusal();
  const objects = db.prepare<[], { type: string; name: string }>(
    "SELECT type,name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND type<>'index' ORDER BY name").all();
  if (objects.map(each => `${each.type}:${each.name}`).join(",") !==
      "table:events,table:meta,table:pauses,table:requests,table:scopes") accountRefusal();
  const meta = db.prepare<[], Meta>("SELECT * FROM meta").all();
  if (meta.length !== 1 || meta[0].modelUid !== modelUid || !HANDLE.test(meta[0].store) ||
      meta[0].generation !== 1 || meta[0].enabled !== 0 || meta[0].stopped !== 1 || meta[0].scopeRevision !== 0) accountRefusal();
  for (const table of ["scopes", "pauses", "requests", "events"]) {
    if (db.prepare<[], number>(`SELECT count(*) FROM ${table}`).pluck().get() !== 0) accountRefusal();
  }
}

export class AccountStore {
  readonly #db: Database.Database;
  readonly #root: string;
  readonly #witness: string;
  readonly #readOnly: boolean = false;
  #closed = false;
  #backingUp = false;
  /** The kernel-dropped writer locks of the root and the witness, held until close. */
  readonly #locks: Database.Database[] = [];
  #unlock(): void { for (const lock of this.#locks.splice(0)) { try { lock.close(); } catch { /* The kernel drops it with the process. */ } } }

  constructor(root: string, witness: string, options: StoreOptions) {
    const uid = process.getuid?.();
    if (uid === undefined || !Number.isSafeInteger(options.modelUid) || options.modelUid < 0 || options.modelUid === uid ||
        !absolute(root) || !absolute(witness) || witness === root || witness.startsWith(root + path.sep) ||
        (options.readOnly && (options.initialize || options.repairWitness)) ||
        (options.prepareInstallation && !options.initialize) ||
        (options.restoreInstallation && (options.initialize || options.readOnly || options.repairWitness))) accountRefusal();
    external(root, privateHome()); external(witness, privateHome());
    files.directory(path.dirname(root)); files.directory(path.dirname(witness));
    this.#root = root; this.#witness = witness;
    const file = path.join(root, "accounts.db");
    const oldMask = process.umask(0o077);
    let opened: Database.Database | undefined, locked = false;
    let marker: string | undefined;
    try {
      if (!options.initialize && present(installationMarker(root))) accountRefusal();
      if (restorationMarkers(root).length && !options.restoreInstallation) accountRefusal();
      if (options.readOnly) {
        files.directory(root); files.regular(file); files.readText(witness);
        this.#readOnly = true;
        opened = this.#db = new Database(file, { readonly: true, fileMustExist: true, timeout: 1_000 });
        const version = this.#db.pragma("user_version", { simple: true }) as number;
        if (!Number.isSafeInteger(version) || version < 0 || version > migrations.length) accountRefusal();
        this.#fresh();
        if (this.#meta().modelUid !== options.modelUid) accountRefusal();
        return;
      }
      if (options.initialize) marker = prepareInstallation(root, witness);
      files.directory(root);
      if (!options.initialize) {
        if (!options.restoreInstallation) files.regular(file);
        files.readText(witness);
      }
      this.#locks.push(files.claim(path.join(root, "writer.lock")));
      try { this.#locks.push(files.claim(witness + ".writer-lock")); } catch { fs.unlinkSync(path.join(root, "writer.lock")); this.#unlock(); accountRefusal(); }
      locked = true;
      if (options.initialize) { installationFiles(root); clearInstallationTemporaries(root); }
      options.restoreInstallation?.();
      opened = this.#db = new Database(file, { fileMustExist: !options.initialize, timeout: 0 });
      this.#db.pragma("journal_mode = WAL");
      this.#db.pragma("synchronous = FULL");
      this.#db.pragma("foreign_keys = ON");
      if (options.initialize) {
        const empty = this.#db.prepare<[], number>("SELECT count(*) FROM sqlite_schema").pluck().get() === 0;
        if (empty) {
          if (present(witness) || this.#db.pragma("user_version", { simple: true }) !== 0) accountRefusal();
          // A kill leaves either no schema or the whole pristine installation, never a half schema.
          this.#db.transaction(() => {
            this.#db.exec(ACCOUNT_BASE_SCHEMA);
            this.#db.prepare("INSERT INTO meta VALUES (1, ?, ?, 1, 0, 1, ?, 0)").run(randomUUID(), options.modelUid, Date.now());
            for (const migration of migrations) this.#db.exec(migration);
            this.#db.pragma(`user_version = ${migrations.length}`);
          }).immediate();
        }
        pristineInstallation(this.#db, options.modelUid);
        if (!present(witness)) files.privateWrite(witness, this.#head());
        // Also validates publication after an atomic write; a matching witness is retryable after a kill.
        if (files.readText(witness) !== this.#head()) accountRefusal();
        files.syncDir(root);
      }
      files.regular(file);
      if (options.repairWitness && !options.initialize) {
        const current = files.readText(witness), head = this.#head();
        if (current !== head) {
          if (!oneBehind(current, head)) accountRefusal();
          files.privateWrite(witness, head, true);
        }
      }
      this.#fresh();
      if (this.#meta().modelUid !== options.modelUid) accountRefusal();
      const version = this.#db.pragma("user_version", { simple: true }) as number;
      if (!Number.isSafeInteger(version) || version < 0 || version > migrations.length) accountRefusal();
      for (let next = version; next < migrations.length; next++) {
        this.#write(() => { this.#db.exec(migrations[next]); this.#db.pragma(`user_version = ${next + 1}`); });
      }
      if (marker) {
        options.prepareInstallation?.();
        // Nothing can use the database until its vault is prepared and this marker is retired.
        pristineInstallation(this.#db, options.modelUid);
        installationFiles(root);
        if (files.readText(witness) !== this.#head()) accountRefusal();
        fs.rmdirSync(marker); files.syncDir(path.dirname(marker));
      }
    } catch {
      opened?.close();
      if (locked) { fs.unlinkSync(path.join(root, "writer.lock")); fs.unlinkSync(witness + ".writer-lock"); }
      this.#unlock();
      accountRefusal();
    } finally { process.umask(oldMask); }
  }
  /** Status and events for the owner (and a later report) while the service may be writing. */
  static readOnly(root: string, witness: string, modelUid: number): AccountStore {
    return new AccountStore(root, witness, { modelUid, readOnly: true });
  }
  #meta(): Meta {
    return this.#db.prepare<[], Meta>("SELECT store, modelUid, generation, enabled, stopped, lastMs, scopeRevision FROM meta WHERE id=1").get() ?? accountRefusal();
  }
  #head(): string {
    const { store, generation } = this.#meta();
    return JSON.stringify({ store, generation });
  }
  #fresh(): void {
    if (this.#closed) accountRefusal();
    let observed: Pick<Meta, "store" | "generation"> | undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
      const current = files.readText(this.#witness), head = this.#head();
      if (!this.#readOnly) {
        if (current !== head) accountRefusal();
        break;
      }
      const next = JSON.parse(head) as NonNullable<typeof observed>;
      // A later matching pair must not conceal a rollback or a different DB history.
      if (observed && (next.store !== observed.store ||
          next.generation < observed.generation)) accountRefusal();
      observed = next;
      if (current === head || oneBehind(current, head)) break;
      if (attempt === 3) accountRefusal();
      let old: Record<string, unknown>;
      try { old = JSON.parse(current) as typeof old; } catch { return accountRefusal(); }
      // Two commits can overtake the captured witness before the head read. Only this
      // same-history, older-witness case gets a new pair; writers and rollback refuse.
      if (!old || Object.keys(old).sort().join(",") !== "generation,store" ||
          old.store !== next.store ||
          typeof old.generation !== "number" || !Number.isSafeInteger(old.generation) ||
          old.generation < 0 || old.generation >= next.generation) accountRefusal();
    }
    files.directory(this.#root);
    files.regular(path.join(this.#root, "accounts.db"));
  }
  #write<T>(change: () => T): T {
    if (this.#backingUp || this.#readOnly) accountRefusal();
    this.#fresh();
    const result = this.#db.transaction(() => {
      const value = change();
      this.#db.prepare("UPDATE meta SET generation=generation+1 WHERE id=1").run();
      return value;
    }).immediate();
    // Not a cross-file atomicity claim: a crash here leaves a witness one step behind, which withholds
    // everything until the service start repairs exactly that case.
    files.privateWrite(this.#witness, this.#head(), true);
    return result;
  }
  /** A clock going backwards pauses everything until the owner's enable; otherwise the current time. */
  #now(): number {
    const now = Date.now(), { lastMs } = this.#meta();
    if (!Number.isSafeInteger(now) || now < lastMs) {
      this.#db.prepare("INSERT OR IGNORE INTO pauses(code, sinceMs) VALUES ('clock-backward', ?)").run(lastMs);
      return -1;
    }
    this.#db.prepare("UPDATE meta SET lastMs=? WHERE id=1").run(now);
    return now;
  }
  #row(id: number): Row {
    if (!Number.isSafeInteger(id) || id < 1) accountRefusal();
    return this.#db.prepare<[number], Row>("SELECT * FROM requests WHERE id=?").get(id) ?? accountRefusal();
  }
  #scope(): AccountScope | null {
    const { scopeRevision } = this.#meta();
    const text = this.#db.prepare<[number], string>("SELECT scope FROM scopes WHERE revision=?").pluck().get(scopeRevision);
    return text === undefined ? null : JSON.parse(text) as AccountScope;
  }
  #event(row: Row | null, kind: AccountEventKind, reason: string | null, now: number): void {
    // One uncertainty notification per account; the row keeps its latest transient reason.
    // Distinct owner-attention holds remain individually durable under the reason index.
    if (row && kind === "uncertain" &&
        this.#db.prepare("SELECT 1 FROM events WHERE requestId=? AND kind='uncertain'").get(row.id)) return;
    const facts = row ? JSON.parse(row.facts) as AccountRequest : null;
    this.#db.prepare(`INSERT OR IGNORE INTO events(requestId, kind, reason, service, origin, purpose, job, accountRef, scopeRevision, atMs)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row?.id ?? null, kind, reason, facts?.service ?? null, facts?.origin ?? null,
      facts?.purpose ?? null, facts?.job ?? null, row?.accountRef ?? null, this.#meta().scopeRevision, now);
  }
  #classify(row: Row, now: number): Classification {
    const live = this.#db.prepare<[string, number], number>(`SELECT count(*) FROM requests WHERE origin=? AND id<>? AND state IN ${LIVE}`)
      .pluck().get(row.origin, row.id) as number;
    const started = this.#db.prepare<[number, number], number>("SELECT count(*) FROM requests WHERE startedMs IS NOT NULL AND startedMs>? AND id<>?")
      .pluck().get(now - ROLLING_DAY_MS, row.id) as number;
    return classifyAccount(JSON.parse(row.facts) as AccountRequest, this.#scope(), { liveAtOrigin: live, startedToday: started });
  }
  /** Applies a classification to a waiting row, with one durable event for anything that needs attention. */
  #apply(row: Row, verdict: Classification, now: number): AccountState {
    const { scopeRevision } = this.#meta();
    const state: AccountState = verdict.state;
    const reason = verdict.state === "held" || verdict.state === "needs-human" ? verdict.reason : null;
    const duplicateOf = verdict.state === "duplicate" ? this.#db.prepare<[string, number], number>(
      `SELECT id FROM requests WHERE origin=? AND id<>? AND state IN ${LIVE} ORDER BY id`).pluck().get(row.origin, row.id) ?? null : null;
    if (row.state !== state || row.reason !== reason || row.scopeRevision !== scopeRevision) {
      this.#db.prepare("UPDATE requests SET state=?, reason=?, duplicateOf=?, scopeRevision=?, updatedMs=? WHERE id=?")
        .run(state, reason, duplicateOf, scopeRevision, now, row.id);
    }
    if (verdict.state === "needs-human") this.#event(row, "needs-human", reason, now);
    if (verdict.state === "held" && HELD_REASONS[verdict.reason] === "owner") this.#event(row, "held", reason, now);
    if (verdict.state === "duplicate") this.#event(row, "duplicate", duplicateOf === null ? null : String(duplicateOf), now);
    return state;
  }

  policy(): { readonly enabled: boolean; readonly stopped: boolean; readonly ownerStop: boolean; readonly pauses: readonly string[]; readonly scopeRevision: number } {
    this.#fresh();
    const { enabled, stopped, scopeRevision } = this.#meta();
    const latched = files.stopRequests(this.#root).length > 0;
    const pauses = this.#db.prepare<[], string>("SELECT code FROM pauses ORDER BY sinceMs, code").pluck().all();
    return { enabled: !!enabled && !stopped && !latched && !pauses.length && scopeRevision > 0,
      stopped: !!stopped || latched || pauses.length > 0, ownerStop: !!stopped || latched, pauses, scopeRevision };
  }
  scope(): AccountScope | null { this.#fresh(); return this.#scope(); }
  /** Owner only. A new revision every time; waiting requests are classified against it at the next tick. */
  setScope(scope: AccountScope): number {
    validateAccountScope(scope);
    return this.#write(() => {
      const revision = this.#meta().scopeRevision + 1;
      this.#db.prepare("INSERT INTO scopes(revision, scope, setMs) VALUES (?, ?, ?)").run(revision, JSON.stringify(scope), Date.now());
      this.#db.prepare("UPDATE meta SET scopeRevision=? WHERE id=1").run(revision);
      return revision;
    });
  }
  /** Owner only. Needs a scope; clears exactly the stop requests seen and every pause. */
  enable(): void {
    const seen = files.stopRequests(this.#root);
    this.#write(() => {
      if (this.#meta().scopeRevision < 1) accountRefusal();
      this.#db.prepare("DELETE FROM pauses").run();
      const now = Date.now();
      if (!Number.isSafeInteger(now) || now < 0) accountRefusal();
      this.#db.prepare("UPDATE meta SET enabled=1, stopped=0, lastMs=? WHERE id=1").run(now);
    });
    for (const file of seen) fs.unlinkSync(file);
    files.syncDir(this.#root);
  }
  stop(): void { this.#write(() => { this.#db.prepare("UPDATE meta SET stopped=1 WHERE id=1").run(); }); }
  /** One request per key. The same key with the same facts is the same request; with other facts it is refused. */
  register(request: AccountRequest): number {
    validateAccountRequest(request);
    const facts = canonicalRequest(request);
    return this.#write(() => {
      const existing = this.#db.prepare<[string], { id: number; facts: string }>("SELECT id, facts FROM requests WHERE key=?").get(request.key);
      if (existing) return canonicalRequest(JSON.parse(existing.facts) as AccountRequest) === facts ? existing.id : accountRefusal();
      const now = Date.now();
      return Number(this.#db.prepare(`INSERT INTO requests(key, facts, origin, state, scopeRevision, receivedMs, updatedMs)
        VALUES (?, ?, ?, 'requested', ?, ?, ?)`).run(request.key, facts, request.origin, this.#meta().scopeRevision, now, now).lastInsertRowid);
    });
  }
  /** Registers every queued request; a malformed or conflicting one is set aside with an event. */
  ingest(): number[] {
    if (this.#readOnly) accountRefusal();
    const inbox = path.join(this.#root, "inbox");
    if (!fs.existsSync(inbox)) return [];
    files.directory(inbox);
    const done: number[] = [];
    for (const name of fs.readdirSync(inbox).filter(each => INBOX_FILE.test(each)).sort()) {
      const file = path.join(inbox, name);
      let id: number | undefined;
      try { id = this.register(JSON.parse(files.readText(file)) as AccountRequest); } catch { id = undefined; }
      const target = path.join(this.#root, id === undefined ? "refused" : "registered");
      files.privateDirectory(target);
      if (id === undefined) this.#write(() => this.#event(null, "intake-refused", null, Date.now()));
      else done.push(id);
      fs.renameSync(file, path.join(target, name));
      files.syncDir(inbox); files.syncDir(target);
    }
    return done;
  }
  /** Classifies every request not yet sent against the current scope. Returns the eligible ones, oldest first. */
  classify(): number[] {
    return this.#write(() => {
      const now = this.#now();
      if (now < 0) return [];
      const rows = this.#db.prepare<[], Row>(`SELECT * FROM requests WHERE state IN ${WAITING} AND providerDuplicate=0 ORDER BY id`).all();
      return rows.filter(row => this.#apply(row, this.#classify(row, now), now) === "eligible" && (row.notBefore ?? 0) <= now).map(row => row.id);
    });
  }
  /** Commits the intent before anything is sent: `creating`, with the request's one idempotency key and
   * secret handle (both kept for every later attempt). Returns null when it may not be sent now. */
  beginCreate(id: number): CreationIntent | null {
    const seen = files.stopRequests(this.#root);
    return this.#write(() => {
      const now = this.#now();
      if (now < 0 || seen.length || !this.policy().enabled) return null;
      const row = this.#row(id);
      if (row.state !== "eligible" || (row.notBefore ?? 0) > now) return null;
      if (this.#apply(row, this.#classify(row, now), now) !== "eligible") return null;
      const idempotencyKey = row.idempotencyKey ?? randomUUID(), secretHandle = row.secretHandle ?? randomUUID();
      this.#db.prepare(`UPDATE requests SET state='creating', idempotencyKey=?, secretHandle=?, startedMs=coalesce(startedMs, ?),
        notBefore=NULL, attempts=attempts+1, updatedMs=? WHERE id=?`).run(idempotencyKey, secretHandle, now, now, id);
      return { id, request: JSON.parse(row.facts) as AccountRequest, idempotencyKey, secretHandle };
    });
  }
  /** Requests whose outcome at the provider is not known: reconciled by status with their own key, never re-created anew. */
  inDoubt(): CreationIntent[] {
    this.#fresh();
    return this.#db.prepare<[], Row>("SELECT * FROM requests WHERE state IN ('creating','uncertain') OR (state='revoked' AND accountRef IS NULL) ORDER BY id").all()
      .map(row => ({ id: row.id, request: JSON.parse(row.facts) as AccountRequest, idempotencyKey: row.idempotencyKey ?? accountRefusal(),
        secretHandle: row.secretHandle ?? accountRefusal() }));
  }
  /** Final dispatch check, repeated after any adapter delay. Status may inspect an existing intent;
   * a new/retried POST must also fit today's scope and caps. A revoked intent never dispatches. */
  authorizeDispatch(id: number, operation: "create" | "status" | "recover"): boolean {
    return this.#write(() => {
      const now = this.#now(), row = this.#row(id);
      const allowed = operation === "recover" ? ["created"] : operation === "status" ? ["creating", "uncertain", "revoked"] : ["creating", "uncertain"];
      if (now < 0 || !this.policy().enabled || !allowed.includes(row.state)) return false;
      const request = JSON.parse(row.facts) as AccountRequest;
      const entry = this.#scope()?.services.find(each => each.origin === request.origin && each.service === request.service);
      if (!entry) {
        this.#db.prepare("UPDATE requests SET reason='out-of-scope', updatedMs=? WHERE id=?").run(now, id);
        return false;
      }
      if (operation === "status") return true;
      if (operation === "recover") return classifyAccount(request, this.#scope(), { liveAtOrigin: 0, startedToday: 0 }).state === "eligible";
      const verdict = this.#classify(row, now);
      if (verdict.state !== "eligible") {
        const reason = verdict.state === "duplicate" ? "account-limit" : verdict.reason;
        this.#db.prepare("UPDATE requests SET state='uncertain', reason=?, updatedMs=? WHERE id=?").run(reason, now, id);
        this.#event(this.#row(id), "uncertain", reason, now);
        return false;
      }
      this.#db.prepare("UPDATE requests SET scopeRevision=?, updatedMs=? WHERE id=?").run(this.#meta().scopeRevision, now, id);
      return true;
    });
  }
  /** Reserve before the separate vault write; a crash cannot orphan a received token's association. */
  reserveToken(id: number): string {
    return this.#write(() => {
      const row = this.#row(id);
      if (!["creating", "uncertain"].includes(row.state)) accountRefusal();
      const handle = row.tokenHandle ?? randomUUID();
      this.#db.prepare("UPDATE requests SET tokenHandle=? WHERE id=?").run(handle, id);
      return handle;
    });
  }
  /** Existing accounts with a reserved but potentially missing token. Recovery is a later tick. */
  pendingTokens(): CreationIntent[] {
    this.#fresh();
    return this.#db.prepare<[number], Row>(`SELECT * FROM requests WHERE state='created' AND tokenHandle IS NOT NULL
      AND tokenAttempts<3 AND coalesce(tokenNotBefore,0)<=? ORDER BY id`).all(Date.now())
      .map(row => ({ id: row.id, request: JSON.parse(row.facts) as AccountRequest,
        idempotencyKey: row.idempotencyKey ?? accountRefusal(), secretHandle: row.secretHandle ?? accountRefusal() }));
  }
  /** Reserve a bounded password-authenticated replay; never for a missing/restored password. */
  beginTokenRecovery(id: number): boolean {
    if (!this.authorizeDispatch(id, "recover")) return false;
    return this.#write(() => {
      const now = this.#now();
      if (now < 0 || !this.policy().enabled) return false;
      return this.#db.prepare(`UPDATE requests SET tokenAttempts=tokenAttempts+1, tokenNotBefore=? WHERE id=?
        AND state='created' AND tokenHandle IS NOT NULL AND tokenAttempts<3 AND coalesce(tokenNotBefore,0)<=?`)
        .run(now + 60_000, id, now).changes === 1;
    });
  }
  /** Authenticated replay may reveal another external account. Preserve the original record,
   * but notify the owner once for each safe reference; never store the returned credential. */
  tokenRecoveryMismatch(id: number, accountRef: string): void {
    if (typeof accountRef !== "string" || !ACCOUNT_REF.test(accountRef)) accountRefusal();
    this.#write(() => {
      const row = this.#row(id);
      if (row.state !== "created" || row.accountRef === accountRef) accountRefusal();
      // The safe reference is also the deduplication reason under the existing event index.
      // Only the event receives it: state, reason, original reference and handles stay intact.
      this.#event({ ...row, accountRef }, "recovery-reference-mismatch", accountRef, Date.now());
      this.#db.prepare("UPDATE requests SET tokenAttempts=3 WHERE id=?").run(id);
    });
  }

  finishTokenRecovery(id: number, result: "stored" | "not-needed" | "unavailable"): void {
    this.#write(() => {
      if (this.#row(id).state !== "created") return;
      this.#db.prepare("UPDATE requests SET tokenHandle=CASE WHEN ?='not-needed' THEN NULL ELSE tokenHandle END, reason=? WHERE id=?")
        .run(result, result === "unavailable" ? "credential-unavailable" : null, id);
    });
  }
  /** Terminal local credentials are retired, also after a crash between transition and shred. */
  retiredHandles(): string[] {
    this.#fresh();
    return this.#db.prepare<[], Row>(`SELECT * FROM requests WHERE state IN ('revoked','refused','cancelled')
      OR (state='duplicate' AND providerDuplicate=1)`).all()
      .flatMap(row => [row.secretHandle, row.tokenHandle]).filter((each): each is string => each !== null);
  }
  /** A completed local revocation must remain retryable if shredding was interrupted. */
  revokedHandles(): string[] {
    this.#fresh();
    return this.#db.prepare<[], Row>("SELECT * FROM requests WHERE state='revoked'").all()
      .flatMap(row => [row.secretHandle, row.tokenHandle]).filter((each): each is string => each !== null);
  }
  /** The provider confirmed the account. Its one `created` event is written in the same transaction. */
  created(id: number, accountRef: string, tokenHandle: string | null, credentialsMissing = false): void {
    if (typeof accountRef !== "string" || !ACCOUNT_REF.test(accountRef) || !(tokenHandle === null || HANDLE.test(tokenHandle))) accountRefusal();
    this.#write(() => {
      const row = this.#row(id), now = Date.now();
      if (!["creating", "uncertain", "revoked"].includes(row.state)) accountRefusal();
      const existing = this.#db.prepare<[string, string, number], { id: number }>(
        "SELECT id FROM requests WHERE origin=? AND accountRef=? AND id<>? AND state IN ('created','revoked') ORDER BY id")
        .get(row.origin, accountRef, id);
      if (existing) {
        this.#db.prepare("UPDATE requests SET state=?, providerDuplicate=1, duplicateOf=?, accountRef=?, updatedMs=? WHERE id=?")
          .run(row.state === "revoked" ? "revoked" : "duplicate", existing.id, row.state === "revoked" ? accountRef : null, now, id);
        this.#event(this.#row(id), "duplicate", String(existing.id), now);
        return;
      }
      this.#db.prepare("UPDATE requests SET state=?, reason=?, accountRef=?, tokenHandle=CASE WHEN state='revoked' THEN tokenHandle ELSE ? END, updatedMs=? WHERE id=?")
        .run(row.state === "revoked" ? "revoked" : "created", credentialsMissing ? "credential-unavailable" : null, accountRef, tokenHandle, now, id);
      this.#event(this.#row(id), "created", null, now);
    });
  }
  /** Sent, outcome unknown. One event; reconciled at every tick. */
  uncertain(id: number, reason: string): void {
    if (!reference(reason)) accountRefusal();
    this.#write(() => {
      const row = this.#row(id), now = Date.now();
      if (row.state !== "creating" && row.state !== "uncertain") accountRefusal();
      this.#db.prepare("UPDATE requests SET state='uncertain', reason=?, updatedMs=? WHERE id=?").run(reason, now, id);
      this.#event(this.#row(id), "uncertain", reason, now);
    });
  }
  /** A definite refusal by the provider: nothing was created. */
  refused(id: number, reason: string): void {
    if (!reference(reason)) accountRefusal();
    this.#write(() => {
      const row = this.#row(id), now = Date.now();
      if (row.state !== "creating" && row.state !== "uncertain") accountRefusal();
      this.#db.prepare("UPDATE requests SET state='refused', reason=?, updatedMs=? WHERE id=?").run(reason, now, id);
      this.#event(this.#row(id), "refused", reason, now);
    });
  }
  /** The provider said it did not process the request (rate limit): eligible again later, same key. */
  retryLater(id: number, notBefore: number): void {
    this.#write(() => {
      const row = this.#row(id), now = Date.now();
      if ((row.state !== "creating" && row.state !== "uncertain") || !Number.isSafeInteger(notBefore) || notBefore < now) accountRefusal();
      this.#db.prepare("UPDATE requests SET state='eligible', reason=NULL, notBefore=?, updatedMs=? WHERE id=?").run(notBefore, now, id);
    });
  }
  /** Owner only: drop a request nothing has been sent for. */
  cancel(id: number): void {
    this.#write(() => {
      const row = this.#row(id);
      if (!["requested", "eligible", "held", "needs-human"].includes(row.state)) accountRefusal();
      this.#db.prepare("UPDATE requests SET state='cancelled', updatedMs=? WHERE id=?").run(Date.now(), id);
    });
  }
  /** Owner only: stop using an account (or one that may exist). It is NOT deleted at the provider.
   * Returns the vault handles to shred. */
  revoke(id: number): string[] {
    return this.#write(() => {
      const row = this.#row(id), now = Date.now();
      if (!["created", "uncertain", "creating", "revoked"].includes(row.state)) accountRefusal();
      if (row.state === "revoked") return [row.secretHandle, row.tokenHandle].filter((each): each is string => each !== null);
      this.#db.prepare("UPDATE requests SET state='revoked', updatedMs=? WHERE id=?").run(now, id);
      this.#event(this.#row(id), "revoked", row.state === "created" ? "still-exists-at-provider" : "may-exist-at-provider", now);
      return [row.secretHandle, row.tokenHandle].filter((each): each is string => each !== null);
    });
  }
  /** The service's minute check: a clock going backwards pauses until the owner's enable. */
  clockCheck(): void { this.#write(() => { this.#now(); }); }
  /** Handles of one account for trusted adapters; never shown to the model or written to events. */
  handles(id: number): { readonly secret: string | null; readonly token: string | null } {
    this.#fresh();
    const row = this.#row(id);
    return { secret: row.secretHandle, token: row.tokenHandle };
  }
  /** Every handle the registry still refers to (revoked accounts excluded). */
  liveHandles(): string[] {
    this.#fresh();
    return this.#db.prepare<[], Row>("SELECT * FROM requests WHERE state IN ('creating','uncertain','created')").all()
      .flatMap(row => [row.secretHandle, row.tokenHandle]).filter((each): each is string => each !== null);
  }
  accounts(): AccountRecord[] {
    this.#fresh();
    return this.#db.prepare<[], Row>("SELECT * FROM requests ORDER BY id").all().map(row => {
      const facts = JSON.parse(row.facts) as AccountRequest;
      return { id: row.id, key: row.key, service: facts.service, origin: facts.origin, purpose: facts.purpose, job: facts.job,
        state: row.state, reason: row.reason, duplicateOf: row.duplicateOf, accountRef: row.accountRef, scopeRevision: row.scopeRevision,
        waitsForOwner: row.state === "needs-human" || (row.state === "held" && HELD_REASONS[row.reason as keyof typeof HELD_REASONS] === "owner") };
    });
  }
  /** What a work coordinator may pass on: a duplicate shows the account it resolved to. */
  reference(key: string): AccountReference | null {
    if (!reference(key)) accountRefusal();
    this.#fresh();
    const row = this.#db.prepare<[string], Row>("SELECT * FROM requests WHERE key=?").get(key);
    if (!row) return null;
    const original = row.state === "duplicate" && row.duplicateOf !== null ? this.#row(row.duplicateOf) : row;
    const target = ["creating", "uncertain", "created", "revoked"].includes(original.state) ? original : row;
    return { key, service: (JSON.parse(row.facts) as AccountRequest).service, state: target.state, reason: target.reason, account: target.accountRef };
  }
  events(): AccountEvent[] {
    this.#fresh();
    return this.#db.prepare<[], AccountEvent>("SELECT * FROM events ORDER BY id").all();
  }
  binding(): { readonly storeRef: string; readonly generation: number; readonly modelUid: number } {
    this.#fresh();
    const { store, generation, modelUid } = this.#meta();
    return { storeRef: store, generation, modelUid };
  }
  /** The registry only: never the vault or its key. Keep the current witness separately. */
  async backup(file: string): Promise<void> {
    this.#fresh();
    if (this.#backingUp || this.policy().enabled || !absolute(file) || file.startsWith(this.#root + path.sep) ||
        file === this.#witness || file.startsWith(this.#witness + ".writer-lock")) accountRefusal();
    external(file, privateHome()); files.directory(path.dirname(file));
    fs.closeSync(fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600));
    this.stop();
    this.#backingUp = true;
    try {
      await this.#db.backup(file);
      files.regular(file);
      const copied = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { fs.fsyncSync(copied); } finally { fs.closeSync(copied); }
      this.#fresh();
      const sha256 = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      files.privateWrite(file + ".manifest", JSON.stringify({ format: 1, head: this.#head(), sha256 }));
    } finally { this.#backingUp = false; }
  }
  close(): void {
    if (this.#closed) return;
    if (this.#backingUp) accountRefusal();
    this.#db.close(); this.#closed = true;
    if (this.#readOnly) return;
    fs.unlinkSync(path.join(this.#root, "writer.lock"));
    fs.unlinkSync(this.#witness + ".writer-lock");
    this.#unlock();
    files.syncDir(this.#root);
  }
}
/** For a later daily report: the events, read without the writer lock. */
export function readAccountEvents(root: string, witness: string, modelUid: number): AccountEvent[] {
  const store = AccountStore.readOnly(root, witness, modelUid);
  try { return store.events(); } finally { store.close(); }
}
/** Owner recovery into a NEW directory with the independently kept current witness. Starts stopped. */
export function restoreAccountStore(root: string, witness: string, backup: string, modelUid: number): AccountStore {
  try {
    if (!absolute(root) || !absolute(witness) || !absolute(backup) || witness === root ||
        witness.startsWith(root + path.sep) || backup === root || backup.startsWith(root + path.sep)) accountRefusal();
    external(root, privateHome()); external(backup, privateHome()); external(witness, privateHome());
    files.directory(path.dirname(root)); files.directory(path.dirname(backup)); files.directory(path.dirname(witness));
    if (present(installationMarker(root))) accountRefusal();
    files.regular(backup);
    const manifest = JSON.parse(files.readText(backup + ".manifest")) as { format?: unknown; head?: unknown; sha256?: unknown };
    const source = fs.readFileSync(backup);
    if (manifest.format !== 1 || manifest.head !== files.readText(witness) ||
        manifest.sha256 !== createHash("sha256").update(source).digest("hex")) accountRefusal();
    const probe = new Database(backup, { readonly: true, fileMustExist: true });
    try {
      const version = probe.pragma("user_version", { simple: true }) as number;
      if (probe.pragma("integrity_check", { simple: true }) !== "ok" ||
          !Number.isSafeInteger(version) || version < 0 || version > migrations.length) accountRefusal();
      const meta = probe.prepare<[], Meta>("SELECT store, modelUid, generation, enabled, stopped, lastMs, scopeRevision FROM meta WHERE id=1").get();
      if (!meta || meta.modelUid !== modelUid || !meta.stopped ||
          JSON.stringify({ store: meta.store, generation: meta.generation }) !== manifest.head) accountRefusal();
    } finally { probe.close(); }
    // Bind the source in the atomic directory NAME, not a file that could be torn or removed first.
    const digest = createHash("sha256").update(JSON.stringify({ backup, modelUid, head: manifest.head, sha256: manifest.sha256 })).digest("hex");
    const marker = root + ".restoring-" + digest, markers = restorationMarkers(root);
    if (witness === marker || witness.startsWith(marker + path.sep) || backup === marker || backup.startsWith(marker + path.sep)) accountRefusal();
    if (markers.length) {
      if (markers.length !== 1 || markers[0] !== marker) accountRefusal();
      files.directory(marker); if (fs.readdirSync(marker).length) accountRefusal();
    } else {
      if (present(root)) accountRefusal();
      fs.mkdirSync(marker, { mode: 0o700 }); files.syncDir(marker); files.syncDir(path.dirname(marker));
    }
    if (!present(root)) { fs.mkdirSync(root, { mode: 0o700 }); files.syncDir(path.dirname(root)); }
    files.directory(root);
    const file = path.join(root, "accounts.db"), temporary = path.join(root, "restore-copy.db");
    const stopName = `owner-stop.${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
    return new AccountStore(root, witness, { modelUid, restoreInstallation: () => {
      // Recheck source/current witness under BOTH existing writer locks.
      if (files.readText(witness) !== manifest.head || !fs.readFileSync(backup).equals(source) ||
          JSON.stringify(JSON.parse(files.readText(backup + ".manifest"))) !== JSON.stringify(manifest)) accountRefusal();
      for (const name of fs.readdirSync(root)) {
        if (!["accounts.db", "accounts.db-wal", "accounts.db-shm", "writer.lock", "writer.lock.db",
          "writer.lock.db-journal", "restore-copy.db", stopName].includes(name) && !INSTALLATION_TEMPORARY.test(name)) accountRefusal();
        files.regular(path.join(root, name));
      }
      // A WAL containing transactions means this destination was used, not just copied.
      clearInstallationTemporaries(root);
      const wal = path.join(root, "accounts.db-wal");
      if (present(wal) && fs.statSync(wal).size !== 0) accountRefusal();
      if (present(file)) {
        if (present(temporary) || !fs.readFileSync(file).equals(source)) accountRefusal();
      } else {
        if (!present(temporary)) {
          fs.copyFileSync(backup, temporary, fs.constants.COPYFILE_EXCL);
          fs.chmodSync(temporary, 0o600);
        }
        files.regular(temporary);
        const partial = fs.readFileSync(temporary);
        if (partial.length > source.length || !source.subarray(0, partial.length).equals(partial)) accountRefusal();
        const copied = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
        try {
          // Resume only the verified source prefix; never truncate or erase destination history.
          let offset = partial.length;
          while (offset < source.length) {
            const count = fs.writeSync(copied, source, offset, source.length - offset, offset);
            if (count <= 0) accountRefusal();
            offset += count;
          }
          fs.fsyncSync(copied);
        } finally { fs.closeSync(copied); }
        fs.renameSync(temporary, file); files.syncDir(root);
      }
      const stop = path.join(root, stopName), text = Buffer.from("stop\n");
      const prefix = present(stop) ? fs.readFileSync(stop) : Buffer.alloc(0);
      if (prefix.length > text.length || !text.subarray(0, prefix.length).equals(prefix)) accountRefusal();
      const stopped = fs.openSync(stop, fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW |
        (present(stop) ? 0 : fs.constants.O_CREAT | fs.constants.O_EXCL), 0o600);
      try {
        if (prefix.length < text.length) fs.writeSync(stopped, text, prefix.length, text.length - prefix.length, prefix.length);
        fs.fsyncSync(stopped);
      } finally { fs.closeSync(stopped); }
      if (files.readText(stop) !== "stop\n") accountRefusal();
      files.syncDir(root);
      // Copy+stop is the complete restoration. Old known schemas migrate only AFTER retirement.
      fs.rmdirSync(marker); files.syncDir(path.dirname(marker));
    } });
  } catch { return accountRefusal(); }
}
