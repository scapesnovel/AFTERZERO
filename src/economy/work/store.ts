/** The lasting record of paid requests (E4a): one row per revision and one numbered step per decision, never changed or
 * dropped. Nothing here finds, accepts, does or sends work, and no command or tool reaches it. */
import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { requireWorkReadsSchema, requireWorkSchema } from "../../state/database.js";
import { SCHEMA_VERSION } from "../../state/schema.js";
import { assess, FACTS, parseRequest, type State, type WorkFacts } from "./request.js";

type Db = Database.Database;
const MAX_REQUESTS = 10_000, MAX_REVISIONS = 256;

interface Revision extends WorkFacts {
  readonly ref: string; readonly revision: number; readonly owner: string; readonly receivedMs: number; readonly digest: string;
}
interface Step {
  readonly ref: string; readonly sequence: number; readonly revision: number; readonly state: State;
  readonly reasons: string | null; readonly atMs: number; readonly linkSha256: string | null; readonly digest: string;
}
/** The newest revision and the last step of one request, after every row of it was checked. */
interface History { readonly request: Revision; readonly last: Step }

/** Where a request is recorded. It says nothing about the request itself: read or check it for that. */
export interface Receipt {
  readonly created: boolean;
  readonly ref: string;
  readonly revision: number;
  /** The last recorded step. The next change must name its number. */
  readonly step: number;
}

export interface WorkRecord {
  readonly ref: string;
  readonly revision: number;
  readonly receivedMs: number;
  readonly facts: WorkFacts;
  /** The last recorded step. The next change must name its number. */
  readonly step: number;
  readonly state: State;
  readonly reasons: readonly string[];
  readonly atMs: number;
  /** What the same facts give at this moment, whatever was recorded. */
  readonly now: ReturnType<typeof assess> & { readonly duplicateOf: string | null };
  /** Recorded as ready, and still nothing in the way. This is not an acceptance. */
  readonly ready: boolean;
}

// The digest of a row covers these fields in this order.
const REQUEST = ["ref", "revision", "owner", "receivedMs", ...FACTS] as const;
const STEP = ["ref", "sequence", "revision", "state", "reasons", "atMs", "linkSha256"] as const;
const column = (name: string) => name.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase());
export const select = (names: readonly string[], table: string) =>
  `SELECT ${[...names, "digest"].map(name => `${column(name)} AS ${name}`).join(", ")} FROM ${table}`;
export const insert = (names: readonly string[], table: string) => `INSERT INTO ${table} (${[...names, "digest"].map(column).join(", ")})
  VALUES (${[...names, "digest"].map(name => "@" + name).join(", ")})`;
export const sha256 = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
const requestDigest = (row: Omit<Revision, "digest">) => sha256(["work-request-1", ...REQUEST.map(name => row[name])]);
const stepDigest = (row: Omit<Step, "digest">, request: Revision, before: Step | undefined) =>
  sha256(["work-step-1", before?.digest ?? null, request.digest, ...STEP.map(name => row[name])]);

export function damaged(): never { throw new Error("Damaged paid-work records. Nothing was changed; inspect the state database."); }
const numbered = (n: number) => "r" + String(n).padStart(6, "0");

/** One snapshot, or one locked write, over the records of this installation. The clock is read after the lock. */
export function inside<T>(db: Db, write: boolean, work: (owner: string, now: number) => T): T {
  if (db.inTransaction) throw new Error("Paid-work operations require a separate transaction.");
  const run = db.transaction(() => {
    const identity = readLocalIdentity({ raw: db });
    if (!identity || db.prepare("SELECT max(version) FROM schema_version").pluck().get() !== SCHEMA_VERSION) {
      throw new Error("Current local installation required.");
    }
    requireWorkSchema(db);
    requireWorkReadsSchema(db);
    return work(identity.id, Date.now());
  });
  return write ? run.immediate() : run();
}

/** All rows of one request, each against its digest and the row before it. Damage is never read as history. */
function loader(db: Db, owner: string) {
  const revisionsOf = db.prepare<[string], Revision>(`${select(REQUEST, "work_requests")} WHERE ref = ? ORDER BY revision`);
  const stepsOf = db.prepare<[string], Step>(`${select(STEP, "work_events")} WHERE ref = ? ORDER BY sequence`);
  return (ref: string): History & { readonly revisions: readonly Revision[] } => {
    const revisions = revisionsOf.all(ref), [first] = revisions;
    for (const [i, row] of revisions.entries()) {
      if (row.revision !== i + 1 || row.owner !== owner || row.kind !== "synthetic" || row.source !== first.source ||
          row.sourceRefSha256 !== first.sourceRefSha256 || row.digest !== requestDigest(row)) damaged();
    }
    let last: Step | undefined;
    for (const [i, step] of stepsOf.all(ref).entries()) {
      const request = revisions[step.revision - 1];
      const next = step.state === "received"
        ? step.reasons === null && step.revision === (last?.revision ?? 0) + 1
        : ["ready", "held", "excluded"].includes(step.state) && (step.reasons === null) === (step.state === "ready") &&
          last?.revision === step.revision && last.state !== "excluded" &&
          (last.state !== step.state || last.reasons !== step.reasons);
      if (step.sequence !== i + 1 || !next || !request || step.linkSha256 !== null ||
          step.digest !== stepDigest(step, request, last)) damaged();
      last = step;
    }
    const request = revisions.at(-1);
    if (!request || last?.revision !== request.revision) return damaged();
    return { revisions, request, last };
  };
}

/** Every request in either table, without a gap in their numbers. Whatever can say `ready` starts here, because damage to an
 * older request could hide that a newer one asks for the same. */
function histories(db: Db, owner: string | undefined): Map<string, History> {
  const refs = db.prepare<[], string>("SELECT ref FROM work_requests UNION SELECT ref FROM work_events ORDER BY ref").pluck().all();
  if (refs.length && !owner) damaged();
  const load = loader(db, owner ?? "");
  return new Map(refs.map((ref, i) => {
    if (ref !== numbered(i + 1)) damaged();
    const { request, last } = load(ref);
    return [ref, { request, last }];
  }));
}

/** The oldest other request for the same task under the same terms, or with the same input under any terms, that is not excluded.
 * One demand is not counted twice. */
function duplicateOf(db: Db, { kind, termsSha256, taskSha256, inputSha256, ref }: Revision): string | null {
  return db.prepare<[string, string | null, string | null, string | null, string], string>(`SELECT r.ref FROM work_requests r
    WHERE r.kind = ? AND r.task_sha256 = ? AND (r.terms_sha256 = ? OR r.input_sha256 = ?) AND r.ref < ? AND
      r.revision = (SELECT max(revision) FROM work_requests WHERE ref = r.ref) AND
      (SELECT state FROM work_events WHERE ref = r.ref ORDER BY sequence DESC LIMIT 1) IS NOT 'excluded'
    ORDER BY r.ref LIMIT 1`).pluck().get(kind, taskSha256, termsSha256, inputSha256, ref) ?? null;
}

function append(db: Db, request: Revision, before: Step | undefined, now: number, state: State, reasons: string | null): Step {
  const step = {
    ref: request.ref, sequence: (before?.sequence ?? 0) + 1, revision: request.revision, state, reasons,
    atMs: Math.max(now, request.receivedMs, before?.atMs ?? 0), linkSha256: null,
  };
  const row = { ...step, digest: stepDigest(step, request, before) };
  if (db.prepare(insert(STEP, "work_events")).run(row).changes !== 1) throw new Error("Step of paid work not stored.");
  return row;
}

/** A new revision always starts at `received`, so that nothing decided about an older one covers it. */
function add(db: Db, owner: string, now: number, ref: string, facts: WorkFacts, before?: History): Receipt {
  const fields = {
    ...facts, ref, revision: (before?.request.revision ?? 0) + 1, owner, receivedMs: Math.max(now, before?.request.receivedMs ?? 0),
  };
  const request = { ...fields, digest: requestDigest(fields) };
  if (db.prepare(insert(REQUEST, "work_requests")).run(request).changes !== 1) throw new Error("Paid request not stored.");
  const received = append(db, request, before?.last, now, "received", null);
  const last = duplicateOf(db, request) ? append(db, request, received, now, "held", "duplicate") : received;
  return receipt(true, { request, last });
}
const receipt = (created: boolean, { request: { ref, revision }, last }: History): Receipt =>
  ({ created, ref, revision, step: last.sequence });

const factsOf = (request: Revision) => Object.fromEntries(FACTS.map(name => [name, request[name]])) as unknown as WorkFacts;
const same = (a: WorkFacts, b: WorkFacts) => FACTS.every(name => a[name] === b[name]);

function describe(db: Db, { request, last }: History, now: number): WorkRecord {
  const facts = factsOf(request), duplicate = duplicateOf(db, request);
  const found = { ...assess(request.ref, facts, now, duplicate !== null), duplicateOf: duplicate };
  return {
    ref: request.ref, revision: request.revision, receivedMs: request.receivedMs, facts, step: last.sequence, state: last.state,
    reasons: last.reasons?.split(",") ?? [], atMs: last.atMs, now: found, ready: last.state === "ready" && found.state === "ready",
  };
}

function known<T extends History>(history: T | undefined): T {
  if (!history) throw new Error("Unknown paid request.");
  return history;
}
function expect({ last }: History, step: number): void {
  if (last.sequence !== step) throw new Error("Another step came first. Read the request again.");
}

/** Record a request that is new here. The same one again changes nothing and returns the record that exists, also when it is a
 * late copy of an older revision. */
export function receiveRequest(db: Db, input: unknown): Receipt {
  const facts = parseRequest(input);
  return inside(db, true, (owner, now) => {
    const ref = db.prepare<[string, string], string>(
      "SELECT ref FROM work_requests WHERE source = ? AND source_ref_sha256 = ? AND revision = 1",
    ).pluck().get(facts.source, facts.sourceRefSha256);
    if (ref !== undefined) {
      const history = loader(db, owner)(ref);
      if (!history.revisions.some(row => same(row, facts))) {
        throw new Error(`Paid request ${ref} is recorded with other facts. Revise it.`);
      }
      return receipt(false, history);
    }
    const count = Number(db.prepare<[], string>("SELECT max(ref) FROM work_requests").pluck().get()?.slice(1) ?? 0);
    if (count >= MAX_REQUESTS) throw new Error("The history of paid requests is full.");
    return add(db, owner, now, numbered(count + 1), facts);
  });
}

/** Changed facts are a new revision. The same facts again change nothing, also when an earlier try was not answered. */
export function reviseRequest(db: Db, ref: string, step: number, input: unknown): Receipt {
  const facts = parseRequest(input);
  return inside(db, true, (owner, now) => {
    const recorded = db.prepare("SELECT 1 FROM work_requests WHERE ref = ?").get(String(ref));
    const history = known(recorded ? loader(db, owner)(ref) : undefined), { request } = history;
    if (same(request, facts)) return receipt(false, history);
    expect(history, step);
    if (request.source !== facts.source || request.sourceRefSha256 !== facts.sourceRefSha256) {
      throw new Error("A revision keeps the source and number of its request.");
    }
    if (request.revision >= MAX_REVISIONS) throw new Error("The history of this paid request is full.");
    return add(db, owner, now, ref, facts, history);
  });
}

/** Decide with the current clock: ready, held or excluded. An unchanged answer adds no step. Excluded is final here. */
export function checkRequest(db: Db, ref: string, step: number): WorkRecord {
  return inside(db, true, (owner, now) => {
    const history = known(histories(db, owner).get(ref)), { request, last } = history;
    expect(history, step);
    const record = describe(db, history, now), { state, reasons } = record.now;
    const text = reasons.join(",") || null;
    if (last.state === "excluded" || (last.state === state && last.reasons === text)) return record;
    return describe(db, { request, last: append(db, request, last, now, state, text) }, now);
  });
}

export function readRequest(db: Db, ref: string): WorkRecord {
  return inside(db, false, (owner, now) => describe(db, known(histories(db, owner).get(ref)), now));
}

export function listRequests(db: Db): WorkRecord[] {
  return inside(db, false, (owner, now) => [...histories(db, owner).values()].map(history => describe(db, history, now)));
}

/** Backup and restore: every request in the caller's snapshot, also when that is not the current installation yet. */
export function checkWork(db: Db): void {
  histories(db, readLocalIdentity({ raw: db })?.id);
}

/** After a restore the copy may be old: what was received or ready waits until it is checked again. */
export function holdRestoredWork(db: Db): number {
  const open = [...histories(db, readLocalIdentity({ raw: db })?.id).values()]
    .filter(({ last }) => last.state === "received" || last.state === "ready");
  for (const { request, last } of open) append(db, request, last, Date.now(), "held", "restored");
  return open.length;
}
