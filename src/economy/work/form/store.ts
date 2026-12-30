/** The orders of the form (O1) in a private SQLite file of its own. One program holds it at a time. An order waits, is ready, or has ended; nothing goes back.
 * The address of a customer's page and the connection he came from are kept as digests only, and the latter only until the package is there. */
import path from "node:path";
import Database from "better-sqlite3";
import { protectedFiles } from "../../../state/protected-files.js";
import type { Receipt, Said } from "../deliveries-http.js";
import { sha256 } from "../store.js";
import type { Expected, Preview } from "./check.js";
import { DAY_MS, PRICE } from "./text.js";

export const ROOM = Object.freeze({ waiting: 10, perConnection: 3, ready: 200 });
export type State = "waiting" | "ready" | "ended";
export interface NewOrder { readonly page: string; readonly input: string; readonly payer: string; readonly cents: number; readonly connection: string }
/** What the customer's own page may show. */
export interface Shown { readonly state: State; readonly cents: number; readonly payer: string; readonly dueMs: number; readonly preview: Preview | null }
export interface Open { readonly id: number; readonly number: string; readonly input: string; readonly cents: number; readonly dueMs: number }
export type Way = "room" | "yours" | "sum" | "seen";
export interface Parcel { readonly key: string; readonly number: string; readonly sha256: string; readonly archive: Buffer }
interface Row extends Open {
  readonly file: string; readonly payer: string; readonly state: State; readonly preview: string | null; readonly packageSha256: string; readonly packageBytes: number; readonly receipt: string | null;
}

const refuse = (): never => { throw new Error("The folder of the order form is not private, is in use or is damaged. Nothing was changed."); };
const files = protectedFiles(refuse);
const pageDigest = (page: string) => sha256(["form-page-1", page]), fileDigest = (input: string) => sha256(["form-file-1", input]);
const WANTED = `id, number, input, cents, due_ms AS dueMs, file, payer, state, preview, package_sha256 AS packageSha256, package_bytes AS packageBytes, receipt`;
const SCHEMA = `
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page TEXT NOT NULL UNIQUE, number TEXT NOT NULL UNIQUE, file TEXT NOT NULL UNIQUE,
    input TEXT, connection TEXT, preview TEXT,
    payer TEXT NOT NULL, cents INTEGER NOT NULL CHECK (cents BETWEEN ${PRICE.min} AND ${PRICE.max}),
    made_ms INTEGER NOT NULL, due_ms INTEGER NOT NULL CHECK (due_ms > made_ms),
    package_sha256 TEXT NOT NULL, package_bytes INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'ready', 'ended')),
    key TEXT UNIQUE, receipt TEXT, archive BLOB,
    CHECK (state <> 'waiting' OR (input IS NOT NULL AND preview IS NOT NULL AND connection IS NOT NULL AND key IS NULL)),
    CHECK (state <> 'ready' OR (preview IS NOT NULL AND connection IS NULL AND archive IS NOT NULL)),
    CHECK (state <> 'ended' OR (input IS NULL AND preview IS NULL AND connection IS NULL AND archive IS NULL)),
    CHECK ((key IS NULL) = (receipt IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX one_sum ON orders(payer, cents) WHERE state <> 'ended';
  CREATE INDEX by_state ON orders(state, id);
  PRAGMA user_version = 1;`;

export class FormStore {
  private constructor(private readonly db: Database.Database, private readonly lock: Database.Database) {}
  static open(folder: string): FormStore {
    files.privateDirectory(folder);
    const lock = files.claim(path.join(folder, "form-in-use"));
    let db: Database.Database | undefined;
    try {
      const file = path.join(folder, "form.db"), old = process.umask(0o077);
      try { db = new Database(file); db.pragma("secure_delete = ON"); db.pragma("synchronous = FULL"); } finally { process.umask(old); }
      files.regular(file);
      const version = db.pragma("user_version", { simple: true });
      if (version === 0 && !db.prepare("SELECT count(*) FROM sqlite_master").pluck().get()) db.transaction(() => db!.exec(SCHEMA))();
      else if (version !== 1 || db.pragma("quick_check", { simple: true }) !== "ok") refuse();
      return new FormStore(db, lock);
    } catch { db?.close(); lock.close(); return refuse(); }
  }
  close(): void { this.db.close(); this.lock.close(); }

  /** Ends what was not delivered in time, and deletes the file with it. */
  #end(): void {
    this.db.prepare("UPDATE orders SET state = 'ended', input = NULL, preview = NULL, connection = NULL WHERE state = 'waiting' AND due_ms <= ?").run(Date.now());
  }
  #count(where: string, ...values: string[]): number { return this.db.prepare(`SELECT count(*) FROM orders WHERE ${where}`).pluck().get(...values) as number; }
  /** What stands in the way of this order, or null. "yours": it is there already, so a lost answer can be asked for again with the same address. */
  way(order: NewOrder): Way | null {
    this.#end();
    const mine = this.db.prepare("SELECT file, payer, cents FROM orders WHERE page = ?").get(pageDigest(order.page)) as Pick<Row, "file" | "payer" | "cents"> | undefined;
    if (mine) return mine.file === fileDigest(order.input) && mine.payer === order.payer && mine.cents === order.cents ? "yours" : "seen";
    if (this.#count("file = ?", fileDigest(order.input))) return "seen";
    if (this.#count("state = 'waiting'") >= ROOM.waiting || this.#count("state = 'ready'") >= ROOM.ready ||
        this.#count("state = 'waiting' AND connection = ?", sha256(["form-connection-1", order.connection])) >= ROOM.perConnection) return "room";
    return this.#count("state <> 'ended' AND payer = ? AND cents = ?", order.payer, String(order.cents)) ? "sum" : null;
  }
  /** A sum that no open order of this wallet has. Null when all are taken. */
  freeSum(payer: string, random: () => number = Math.random): number | null {
    const taken = new Set(this.db.prepare("SELECT cents FROM orders WHERE state <> 'ended' AND payer = ?").pluck().all(payer)), free: number[] = [];
    for (let cents = PRICE.min; cents <= PRICE.max; cents++) if (!taken.has(cents)) free.push(cents);
    return free.length ? free[Math.floor(random() * free.length)] : null;
  }
  add(order: NewOrder, number: string, { preview, sha256: made, bytes }: Expected): Way | null {
    return this.db.transaction(() => {
      const way = this.way(order), now = Date.now();
      if (!way) this.db.prepare(`INSERT INTO orders (page, number, file, input, connection, preview, payer, cents, made_ms, due_ms, package_sha256, package_bytes, state)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`).run(pageDigest(order.page), number, fileDigest(order.input), order.input, sha256(["form-connection-1", order.connection]),
        JSON.stringify(preview), order.payer, order.cents, now, Math.floor((now + DAY_MS) / 60_000) * 60_000, made, bytes);
      return way;
    }).immediate();
  }
  show(page: string): Shown | null {
    this.#end();
    const row = this.db.prepare(`SELECT ${WANTED} FROM orders WHERE page = ?`).get(pageDigest(page)) as Row | undefined;
    return row ? { state: row.state, cents: row.cents, payer: row.payer, dueMs: row.dueMs, preview: row.state === "ready" ? JSON.parse(row.preview!) as Preview : null } : null;
  }
  /** The orders that wait, oldest first, behind this one. */
  *waiting(after: number): Generator<Open> {
    this.#end();
    for (;;) {
      const row = this.db.prepare(`SELECT ${WANTED} FROM orders WHERE state = 'waiting' AND id > ? ORDER BY id LIMIT 1`).get(after) as Row | undefined;
      if (!row) return;
      yield row; after = row.id;
    }
  }
  #said(key: string, receipt: string): Said { return { key, state: "received", receipt: JSON.parse(receipt) as Receipt, answer: null, payment: null }; }
  said(key: string): Said {
    const receipt = this.db.prepare("SELECT receipt FROM orders WHERE key = ?").pluck().get(key) as string | undefined;
    return receipt ? this.#said(key, receipt) : { key, state: "unknown" };
  }
  /** Takes the one package this order expects, once. The caller has compared the bytes with their digest. */
  receive({ key, number, sha256: made, archive }: Parcel): Said {
    return this.db.transaction((): Said => {
      this.#end();
      const no = (reason: string): Said => ({ key, state: "refused", reason });
      const row = this.db.prepare(`SELECT ${WANTED} FROM orders WHERE number = ?`).get(number) as Row | undefined;
      const known = this.db.prepare("SELECT number, receipt FROM orders WHERE key = ?").get(key) as Pick<Row, "number" | "receipt"> | undefined;
      if (known) return known.number === number && row?.packageSha256 === made ? this.#said(key, known.receipt!) : no("other_key");
      if (!row) return no("unknown_request");
      if (row.state !== "waiting") return no(row.state === "ended" ? "ended" : "already_there");
      if (row.packageSha256 !== made || row.packageBytes !== archive.length) return no("other_package");
      const receipt = JSON.stringify({ id: `r-${number}`, request: number, sha256: made, bytes: archive.length, at: `${new Date().toISOString().slice(0, 16)}Z`, payer: row.payer, cents: row.cents } satisfies Receipt);
      this.db.prepare("UPDATE orders SET state = 'ready', connection = NULL, key = ?, receipt = ?, archive = ? WHERE id = ?").run(key, receipt, archive, row.id);
      return this.#said(key, receipt);
    }).immediate();
  }
}
