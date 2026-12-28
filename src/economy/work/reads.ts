/** The lasting log of reads (E4b): one row when a read of a source starts, one when it ends, and one when this database came back
 * from a backup. It says when a source may be read and which of its reads counts. No network here: backup and restore load it.
 * Every function that takes an owner and a time runs inside the caller's transaction. */
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { damaged, insert, select, sha256 } from "./store.js";

type Db = Database.Database;
const MAX_ROWS = 100_000, LAST_START = 99_000, MINUTE = 60_000, DAY = 1_440 * MINUTE, LONGEST_WAIT = 7 * DAY;

export const COUNTS = ["pages", "listed", "created", "revised", "unchanged", "skipped", "unreadable", "stuck", "postponed"] as const;
/** What a read found. `skipped`: new here, but closed, too late or no work of ours. `unreadable`: new and not readable. `stuck`:
 * known, but its history is full. `postponed`: new, but no place left today or at all. The seven kinds add up to `listed`. */
export type Counts = Record<typeof COUNTS[number], number>;

// Why a read ended before the last page, and what that does to the failures in a row: 0 clears, "same" keeps, "more" adds one.
const ends = {
  page_limit: 0, day_limit: 0, places_full: 0, stopped: "same", rules: "same", clock: "same", unreachable: "more",
  timeout: "more", lost_reply: "more", too_large: "more", redirect: "more", wait: "more", refused: "more", broken: "more", repeated_cursor: "more",
} as const;
export type EarlyEnd = keyof typeof ends;
/** Null says that the read got to the last page. A reason nobody knows gives no number, so it counts as damage. */
function failuresAfter(before: number, reason: string | null): number {
  if (reason === null) return 0;
  const effect = Object.hasOwn(ends, reason) ? ends[reason as EarlyEnd] : NaN;
  return effect === "more" ? before + 1 : effect === "same" ? before : effect;
}

interface Row extends Counts {
  readonly sequence: number; readonly owner: string; readonly state: "started" | "ended" | "restored"; readonly source: string | null;
  readonly placeSha256: string | null; readonly rulesSha256: string | null; readonly started: number | null; readonly reason: string | null;
  readonly atMs: number; readonly nextMs: number | null; readonly failures: number; readonly digest: string;
}
/** A read that has started. Its holder may go on only while it is the newest one of its source. */
export interface Read extends Row { readonly state: "started"; readonly source: string; readonly nextMs: number }
export interface ReadPlan {
  readonly source: string; readonly placeSha256: string; readonly rulesSha256: string; readonly everyMinutes: number;
}
/** `place`: this code or this place belongs to another. `clock`: the clock is behind the last read or restore. */
export interface NotNow { readonly refused: "place" | "log_full" | "clock" | "too_early"; readonly nextMs: number | null }

const FIELDS = ["sequence", "owner", "state", "source", "placeSha256", "rulesSha256", "started", "reason", "atMs", "nextMs",
  "failures", ...COUNTS] as const;
const NOTHING = Object.fromEntries(COUNTS.map(name => [name, 0])) as Counts;
const digestOf = (row: Omit<Row, "digest">, before: Row | undefined) =>
  sha256(["work-read-1", before?.digest ?? null, ...FIELDS.map(name => row[name])]);

/** The whole log, each row against its digest, the row before it and what may follow in the log of its source. */
function scan(db: Db, owner: string | undefined) {
  const places = new Map<string, string>(), newest = new Map<string, Row>(), starts = new Map<string, Row>();
  let last: Row | undefined, restored: Row | undefined;
  for (const row of db.prepare<[], Row>(`${select(FIELDS, "work_reads")} ORDER BY sequence`).iterate()) {
    const { state, source, placeSha256, rulesSha256, started, reason, atMs, nextMs, failures } = row;
    const empty = COUNTS.every(name => row[name] === 0);
    if (row.sequence !== (last?.sequence ?? 0) + 1 || row.owner !== owner || row.digest !== digestOf(row, last) || row.listed !==
        row.created + row.revised + row.unchanged + row.skipped + row.unreadable + row.stuck + row.postponed) return damaged();
    if (state === "restored") {
      if ([source, placeSha256, rulesSha256, started, reason, nextMs].some(value => value !== null) || failures !== 0 || !empty) return damaged();
      restored = row;
    } else {
      if (source === null || placeSha256 === null || rulesSha256 === null || nextMs === null) return damaged();
      const before = newest.get(source);
      if ((places.get(placeSha256) ?? source) !== source || (before && (before.placeSha256 !== placeSha256 || before.atMs > atMs))) return damaged();
      const fits = state === "started"
        ? started === null && reason === null && empty && nextMs > atMs && failures === (before?.failures ?? 0) &&
          (before?.nextMs ?? 0) <= atMs && (restored?.atMs ?? 0) <= atMs
        : state === "ended" && before?.state === "started" && before.sequence === started && started > (restored?.sequence ?? 0) &&
          before.rulesSha256 === rulesSha256 && before.nextMs !== null && before.nextMs <= nextMs && failures === failuresAfter(before.failures, reason);
      if (!fits) return damaged();
      places.set(placeSha256, source);
      newest.set(source, row);
      if (state === "started") starts.set(source, row);
    }
    last = row;
  }
  return { last, restored, places, newest, starts };
}

function append<T extends Omit<Row, "digest" | "sequence">>(db: Db, fields: T): T & { sequence: number; digest: string } {
  const last = db.prepare<[], Row>(`${select(FIELDS, "work_reads")} ORDER BY sequence DESC LIMIT 1`).get();
  const row = { ...fields, sequence: (last?.sequence ?? 0) + 1 }, stored = { ...row, digest: digestOf(row, last) };
  if (db.prepare(insert(FIELDS, "work_reads")).run(stored).changes !== 1) throw new Error("Step of a read not stored.");
  return stored;
}

/** When a source may be read again: never before its interval is over, nor before the end of what its last read or a restore asks for. */
function nextAt({ newest, starts, restored }: ReturnType<typeof scan>, source: string, everyMs: number): number {
  const start = starts.get(source);
  return Math.max(newest.get(source)?.nextMs ?? 0, start ? start.atMs + everyMs : 0, restored ? restored.atMs + everyMs : 0);
}
/** Public projection of the checked log, in the caller's snapshot. No rules or source address.
 * nextMs is the recorded lower bound, not permission to read: current private rules may delay it. */
export function lastRead(db: Db, owner: string, source: string | null) {
  const log = scan(db, owner), row = source === null ? undefined : log.newest.get(source);
  if (!row) return { status: "never_read" as const, nextMs: null };
  return {
    source, status: row.state, reason: row.reason, atMs: row.atMs,
    nextMs: Math.max(row.nextMs ?? 0, log.restored?.atMs ?? 0),
    schedule: "recorded_lower_bound" as const,
    counts: Object.fromEntries(COUNTS.map(name => [name, row[name]])),
  };
}
type Spaced = Pick<ReadPlan, "source" | "everyMinutes">;
/** When each of these sources may be read again at the earliest, in one look at the log. */
export function nextReads(db: Db, owner: string, plans: readonly Spaced[]): Map<string, number> {
  const log = scan(db, owner);
  return new Map(plans.map(each => [each.source, nextAt(log, each.source, each.everyMinutes * MINUTE)]));
}
/** Those of these sources that may be read now. */
export function dueReads<T extends Spaced>(db: Db, owner: string, now: number, plans: readonly T[]): T[] {
  const next = nextReads(db, owner, plans);
  return plans.filter(each => now >= next.get(each.source)!);
}

/** Record that a read starts, before anything is sent. A crash therefore counts as a read. */
export function startRead(db: Db, owner: string, now: number, plan: ReadPlan): Read | NotNow {
  const { source, placeSha256, rulesSha256 } = plan, everyMs = plan.everyMinutes * MINUTE;
  const log = scan(db, owner), { last, restored, places, newest } = log, before = newest.get(source);
  if ((places.get(placeSha256) ?? source) !== source || (before && before.placeSha256 !== placeSha256)) return { refused: "place", nextMs: null };
  if ((last?.sequence ?? 0) >= LAST_START) return { refused: "log_full", nextMs: null };
  const seenMs = Math.max(before?.atMs ?? 0, restored?.atMs ?? 0);
  const nextMs = nextAt(log, source, everyMs);
  if (now < seenMs) return { refused: "clock", nextMs };
  if (now < nextMs) return { refused: "too_early", nextMs };
  return append(db, {
    ...NOTHING, owner, state: "started", source, placeSha256, rulesSha256, started: null, reason: null, atMs: now,
    nextMs: now + everyMs, failures: before?.failures ?? 0,
  });
}

/** False once a newer read of the same source has started, this one has ended, or the database came back from a backup. */
export function isNewest(db: Db, read: Read): boolean {
  const newest = db.prepare<[string], { sequence: number; digest: string }>(
    "SELECT sequence, digest FROM work_reads WHERE source = ? ORDER BY sequence DESC LIMIT 1").get(read.source);
  const restored = db.prepare<[], number | null>("SELECT max(sequence) FROM work_reads WHERE source IS NULL").pluck().get() ?? 0;
  return newest?.sequence === read.sequence && newest.digest === read.digest && restored < read.sequence;
}

/** Record how a read ended and when the next one may start: never before its interval is over. Every failure in a row doubles the
 * wait, up to one day, and a wait the source asked for counts in full, up to seven days. */
export function endRead(db: Db, owner: string, now: number, read: Read, reason: EarlyEnd | null, counts: Counts, waitMs = 0): number {
  const everyMs = read.nextMs - read.atMs, atMs = Math.max(now, read.atMs), failures = failuresAfter(read.failures, reason);
  const pause = failures > read.failures ? Math.max(everyMs, Math.min(everyMs * 2 ** failures, DAY)) : 0;
  const nextMs = Math.max(read.nextMs, atMs + pause, atMs + Math.min(waitMs, LONGEST_WAIT));
  append(db, {
    ...counts, owner, state: "ended", source: read.source, placeSha256: read.placeSha256, rulesSha256: read.rulesSha256,
    started: read.sequence, reason, atMs, nextMs, failures,
  });
  return nextMs;
}

/** Backup and restore: the whole log in the caller's snapshot, also when that is not the current installation yet. */
export function checkReads(db: Db): void {
  scan(db, readLocalIdentity({ raw: db })?.id);
}

/** After a restore the copy misses what was read since the backup. From here every source waits one full interval. A full log
 * takes no mark and needs none: nothing is read any more. */
export function markRestored(db: Db): void {
  const owner = readLocalIdentity({ raw: db })?.id, { last } = scan(db, owner);
  if (!owner || (last?.sequence ?? 0) >= MAX_ROWS) return;
  append(db, {
    ...NOTHING, owner, state: "restored", source: null, placeSha256: null, rulesSha256: null, started: null, reason: null,
    atMs: Date.now(), nextMs: null, failures: 0,
  });
}
