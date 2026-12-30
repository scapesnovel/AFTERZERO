/** The orders of the form (O1, O2) in a private SQLite file of its own. One program holds it at a time. An order waits, is ready, is paid, or has ended; nothing goes back.
 * The address of a customer's page and the connection he came from are kept as digests only, and the latter only until the package is there. */
import path from "node:path";
import Database from "better-sqlite3";
import { protectedFiles } from "../../../state/protected-files.js";
import type { Receipt, Said } from "../deliveries-http.js";
import { sha256 } from "../store.js";
import type { Expected, Preview } from "./check.js";
import { DAY_MS, KEEP, PRICE } from "./text.js";

export const ROOM = Object.freeze({ waiting: 10, perConnection: 3, ready: 200 });
export type State = "waiting" | "ready" | "paid" | "ended";
/** Why an order has ended: the package did not come, the customer did not want it, or nobody paid. */
export type Why = "late" | "declined" | "unpaid";
export interface NewOrder { readonly page: string; readonly input: string; readonly payer: string; readonly cents: number; readonly connection: string }
/** What the customer's own page may show. */
export interface Shown { readonly state: State; readonly cents: number; readonly payer: string; readonly dueMs: number; readonly preview: Preview | null; readonly why?: Why | null; readonly readyMs?: number | null }
/** Where to pay and when that was last looked at. Null: nobody can pay at the moment. */
export interface Till { readonly wallet: string; readonly lookedMs: number }
/** An order that waits for its payment. `afterMs`: the receipt's time, as AFTERZERO counts it. */
export interface Due { readonly id: number; readonly payer: string; readonly cents: number; readonly afterMs: number }
export interface Open { readonly id: number; readonly number: string; readonly input: string; readonly cents: number; readonly dueMs: number }
export type Way = "room" | "yours" | "sum" | "seen";
export interface Parcel { readonly key: string; readonly number: string; readonly sha256: string; readonly archive: Buffer }
interface Row extends Open {
  readonly file: string; readonly payer: string; readonly state: State; readonly preview: string | null; readonly packageSha256: string; readonly packageBytes: number; readonly receipt: string | null;
  readonly why: Why | null; readonly readyMs: number | null; readonly payment: string | null;
}

const refuse = (): never => { throw new Error("The folder of the order form is not private, is in use or is damaged. Nothing was changed."); };
const files = protectedFiles(refuse);
const pageDigest = (page: string) => sha256(["form-page-1", page]), fileDigest = (input: string) => sha256(["form-file-1", input]);
const WANTED = `id, number, input, cents, due_ms AS dueMs, file, payer, state, preview, package_sha256 AS packageSha256, package_bytes AS packageBytes, receipt, why, ready_ms AS readyMs, payment`;
const CLEARED = "input = NULL, preview = NULL, connection = NULL, archive = NULL,";
const SCHEMA = `
  CREATE TABLE orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page TEXT NOT NULL UNIQUE, number TEXT NOT NULL UNIQUE, file TEXT NOT NULL UNIQUE,
    input TEXT, connection TEXT, preview TEXT,
    payer TEXT NOT NULL, cents INTEGER NOT NULL CHECK (cents BETWEEN ${PRICE.min} AND ${PRICE.max}),
    made_ms INTEGER NOT NULL, due_ms INTEGER NOT NULL CHECK (due_ms > made_ms),
    package_sha256 TEXT NOT NULL, package_bytes INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'ready', 'paid', 'ended')), why TEXT CHECK (why IN ('late', 'declined', 'unpaid')),
    key TEXT UNIQUE, receipt TEXT, archive BLOB, ready_ms INTEGER, payment TEXT UNIQUE,
    gone INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1)),
    CHECK (state <> 'waiting' OR (input IS NOT NULL AND preview IS NOT NULL AND connection IS NOT NULL AND key IS NULL)),
    CHECK (state <> 'ready' OR (preview IS NOT NULL AND connection IS NULL AND archive IS NOT NULL)),
    CHECK (state <> 'paid' OR (connection IS NULL AND (preview IS NULL) = (gone = 1) AND (archive IS NULL) = (gone = 1))),
    CHECK ((state = 'paid') = (payment IS NOT NULL)), CHECK ((state = 'ended') = (why IS NOT NULL)), CHECK (gone = 0 OR (state IN ('paid', 'ended') AND input IS NULL)),
    CHECK (state <> 'ended' OR (input IS NULL AND preview IS NULL AND connection IS NULL AND archive IS NULL)),
    CHECK ((key IS NULL) = (receipt IS NULL)), CHECK ((key IS NULL) = (ready_ms IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX one_sum ON orders(payer, cents) WHERE gone = 0 AND why IS NOT 'late';
  CREATE INDEX by_state ON orders(state, id);
  CREATE TABLE till (one INTEGER PRIMARY KEY CHECK (one = 1), wallet TEXT NOT NULL, block INTEGER, block_ms INTEGER, looked_ms INTEGER) STRICT;
  CREATE TABLE again (after INTEGER PRIMARY KEY, up_to INTEGER NOT NULL CHECK (up_to > after), turn INTEGER NOT NULL) STRICT;
  PRAGMA user_version = 3;`;

export interface Blocks { readonly after: number; readonly upTo: number }
export class FormStore {
  /** Whether this start looks for payments at all. */
  #paying = false;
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
      else if (version !== 3 || db.pragma("quick_check", { simple: true }) !== "ok") refuse();
      return new FormStore(db, lock);
    } catch { db?.close(); lock.close(); return refuse(); }
  }
  close(): void { this.db.close(); this.lock.close(); }

  /** Ends what was not delivered or not paid in time, and deletes what the terms say. Files that nobody paid for wait until the final blocks up to their day were looked at and nothing in them is open. */
  tidy(): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.db.prepare("UPDATE orders SET state = 'ended', why = 'late', input = NULL, preview = NULL, connection = NULL WHERE state = 'waiting' AND due_ms <= ?").run(now);
      const till = this.db.prepare("SELECT iif(EXISTS (SELECT 1 FROM again), 0, block_ms) FROM till WHERE block IS NOT NULL").pluck().get() as number | undefined;
      this.db.prepare(`UPDATE orders SET ${CLEARED} state = 'ended', why = 'unpaid' WHERE state = 'ready' AND ready_ms <= ? AND (? OR ready_ms <= ? OR ready_ms <= ?)`)
        .run(now - KEEP.unpaid, till === undefined ? 1 : 0, (till ?? 0) - KEEP.unpaid, now - KEEP.unpaid - KEEP.grace);
      this.db.prepare(`UPDATE orders SET ${CLEARED} gone = 1, page = 'gone-' || id WHERE gone = 0 AND state IN ('paid', 'ended') AND coalesce(ready_ms, due_ms) <= ?`).run(now - KEEP.page);
    }).immediate();
  }
  #count(where: string, ...values: string[]): number { return this.db.prepare(`SELECT count(*) FROM orders WHERE ${where}`).pluck().get(...values) as number; }
  /** What stands in the way of this order, or null. "yours": it is there already, so a lost answer can be asked for again with the same address. */
  way(order: NewOrder): Way | null {
    this.tidy();
    const mine = this.db.prepare("SELECT file, payer, cents FROM orders WHERE page = ?").get(pageDigest(order.page)) as Pick<Row, "file" | "payer" | "cents"> | undefined;
    if (mine) return mine.file === fileDigest(order.input) && mine.payer === order.payer && mine.cents === order.cents ? "yours" : "seen";
    if (this.#count("file = ?", fileDigest(order.input))) return "seen";
    if (this.#count("state = 'waiting'") >= ROOM.waiting || this.#count("state = 'ready'") >= ROOM.ready ||
        this.#count("state = 'waiting' AND connection = ?", sha256(["form-connection-1", order.connection])) >= ROOM.perConnection) return "room";
    return this.#count("gone = 0 AND why IS NOT 'late' AND payer = ? AND cents = ?", order.payer, String(order.cents)) ? "sum" : null;
  }
  /** A sum that no order of this wallet has whose page still exists. One that never had a result does not count: nobody was told where to pay for it. Null when all are taken. */
  freeSum(payer: string, random: () => number = Math.random): number | null {
    const taken = new Set(this.db.prepare("SELECT cents FROM orders WHERE gone = 0 AND why IS NOT 'late' AND payer = ?").pluck().all(payer)), free: number[] = [];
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
    this.tidy();
    const row = this.db.prepare(`SELECT ${WANTED} FROM orders WHERE page = ?`).get(pageDigest(page)) as Row | undefined;
    return row ? { state: row.state, cents: row.cents, payer: row.payer, dueMs: row.dueMs, why: row.why, readyMs: row.readyMs,
      preview: row.state === "ready" || row.state === "paid" ? JSON.parse(row.preview!) as Preview : null } : null;
  }
  /** The files of a paid order, or null. */
  files(page: string): Buffer | null { this.tidy(); return this.db.prepare("SELECT archive FROM orders WHERE page = ? AND state = 'paid'").pluck().get(pageDigest(page)) as Buffer | undefined ?? null; }
  /** "No thanks". Only while nothing was paid. Says whether there is such a page. */
  decline(page: string): boolean {
    this.tidy(); this.db.prepare(`UPDATE orders SET ${CLEARED} state = 'ended', why = 'declined' WHERE page = ? AND state = 'ready'`).run(pageDigest(page));
    return !!this.db.prepare("SELECT 1 FROM orders WHERE page = ?").get(pageDigest(page));
  }

  /** The owner's wallet for this start. It cannot change while somebody may be paying into the old one. */
  payInto(wallet: string): void {
    const old = this.db.prepare("SELECT wallet FROM till").pluck().get() as string | undefined;
    if (old === wallet) { this.#paying = true; return; }
    if (this.#count("state = 'ready'") && old) throw new Error("Orders wait for a payment into another wallet. Start with that wallet until they are paid or have ended.");
    this.db.prepare("INSERT OR REPLACE INTO till (one, wallet) VALUES (1, ?)").run(wallet); this.#paying = true;
  }
  /** Null until a first final block is known: what was paid before it would never be found. */
  till(): Till | null { return !this.#paying ? null : this.db.prepare("SELECT wallet, looked_ms AS lookedMs FROM till WHERE block IS NOT NULL").get() as Till | undefined ?? null; }
  /** Up to this final block everything is clear. */
  block(): number | null { return this.db.prepare("SELECT min(block, coalesce((SELECT min(after) FROM again), block)) FROM till").pluck().get() as number | null | undefined ?? null; }
  /** The last final block that was searched. */
  front(): number | null { return this.db.prepare("SELECT block FROM till").pluck().get() as number | null | undefined ?? null; }
  /** Blocks behind `after` that hold a payment about which something is not known yet. Who was asked longest ago comes first. */
  again(): Blocks[] { return this.db.prepare("SELECT after, up_to AS upTo FROM again ORDER BY turn, after").all() as Blocks[]; }
  /** These blocks are being asked again, so the others come before them next time, whatever becomes of it. */
  turn(after: number): void { this.db.prepare("UPDATE again SET turn = (SELECT max(turn) + 1 FROM again) WHERE after = ?").run(after); }
  /** The order that waits for exactly this. There is one at most. */
  due(payer: string, cents: number): Due | null {
    const row = this.db.prepare("SELECT id, payer, cents, receipt FROM orders WHERE state = 'ready' AND payer = ? AND cents = ?").get(payer, cents) as (Due & { receipt: string }) | undefined;
    return row ? { id: row.id, payer, cents, afterMs: Date.parse((JSON.parse(row.receipt) as Receipt).at) } : null;
  }
  /** What was found in the blocks behind `after`, all at once with the last block, so that a stop in between leaves both to the next look. `open`: something in them is not known yet.
   * `old`: they were on the list, which goes on to `old.upTo`. Returns how many orders were paid. */
  paid(found: readonly { readonly id: number; readonly payment: string }[], to: number, toMs: number, after: number | null = null, open = false, old?: Blocks): number {
    return this.db.transaction(() => {
      let count = 0;
      for (const { id, payment } of found) count += this.db.prepare("UPDATE OR IGNORE orders SET state = 'paid', payment = ?, input = NULL WHERE id = ? AND state = 'ready'").run(payment, id).changes;
      const list = this.db.prepare("INSERT INTO again (after, up_to, turn) SELECT ?, ?, coalesce(max(turn), 0) + 1 FROM again");
      if (old) this.db.prepare("DELETE FROM again WHERE after = ?").run(old.after);
      else this.db.prepare("UPDATE till SET block = ?, block_ms = ?, looked_ms = ?").run(to, toMs, Date.now());
      if (open && after !== null) list.run(after, to);
      if (old && to < old.upTo) list.run(to, old.upTo);
      return count;
    }).immediate();
  }
  /** The orders that wait, oldest first, behind this one. */
  *waiting(after: number): Generator<Open> {
    this.tidy();
    for (;;) {
      const row = this.db.prepare(`SELECT ${WANTED} FROM orders WHERE state = 'waiting' AND id > ? ORDER BY id LIMIT 1`).get(after) as Row | undefined;
      if (!row) return;
      yield row; after = row.id;
    }
  }
  #said(key: string, receipt: string): Said {
    const { payment, why } = this.db.prepare("SELECT payment, why FROM orders WHERE key = ?").get(key) as Pick<Row, "payment" | "why">;
    return { key, state: "received", receipt: JSON.parse(receipt) as Receipt, answer: payment ? "accepted" : why === "declined" ? "rejected" : null, payment };
  }
  said(key: string): Said {
    const receipt = this.db.prepare("SELECT receipt FROM orders WHERE key = ?").pluck().get(key) as string | undefined;
    return receipt ? this.#said(key, receipt) : { key, state: "unknown" };
  }
  /** Takes the one package this order expects, once. The caller has compared the bytes with their digest. */
  receive({ key, number, sha256: made, archive }: Parcel): Said {
    return this.db.transaction((): Said => {
      this.tidy();
      const no = (reason: string): Said => ({ key, state: "refused", reason });
      const row = this.db.prepare(`SELECT ${WANTED} FROM orders WHERE number = ?`).get(number) as Row | undefined;
      const known = this.db.prepare("SELECT number, receipt FROM orders WHERE key = ?").get(key) as Pick<Row, "number" | "receipt"> | undefined;
      if (known) return known.number === number && row?.packageSha256 === made ? this.#said(key, known.receipt!) : no("other_key");
      if (!row) return no("unknown_request");
      if (row.state !== "waiting") return no(row.state === "ended" && !row.receipt ? "ended" : "already_there");
      if (row.packageSha256 !== made || row.packageBytes !== archive.length) return no("other_package");
      const now = Date.now(), receipt = JSON.stringify({ id: `r-${number}`, request: number, sha256: made, bytes: archive.length, at: `${new Date(now).toISOString().slice(0, 16)}Z`, payer: row.payer, cents: row.cents } satisfies Receipt);
      this.db.prepare("UPDATE orders SET state = 'ready', connection = NULL, key = ?, receipt = ?, archive = ?, ready_ms = ? WHERE id = ?").run(key, receipt, archive, now, row.id);
      return this.#said(key, receipt);
    }).immediate();
  }
}
