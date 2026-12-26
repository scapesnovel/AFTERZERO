/** E4c.1 state only. Public history never grants permission. No source, tool or owner command is wired here. */
import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { requireWorkCommandSchema } from "../../state/database.js";
import { damaged, insert, select, sha256 } from "./store.js";

type Db = Database.Database;
export type CommandArgs =
  | { kind: 1; source: string; ref: null; revision: null; lastStep: null }
  | { kind: 2; source: null; ref: string; revision: number; lastStep: number }
  | { kind: 3; source: null; ref: null; revision: null; lastStep: null };
export interface Epoch { sequence: number; epoch: string; atMs: number; digest: string }
export type Command = CommandArgs & {
  sequence: number; owner: string; epoch: string; turnId: string; callSha256: string; atMs: number; digest: string;
};
export interface Result {
  sequence: number; command: number; epoch: string; code: number; ref: string | null;
  outcomeSha256: string | null; outcomeDigest: string | null;
  total: number; accepted: number; held: number; deferred: number; atMs: number; digest: string;
}
const EPOCH = ["sequence", "epoch", "atMs"] as const;
const COMMAND = ["sequence", "owner", "epoch", "turnId", "callSha256", "kind", "source", "ref", "revision", "lastStep", "atMs"] as const;
const RESULT = ["sequence", "command", "epoch", "code", "ref", "outcomeSha256", "outcomeDigest", "total", "accepted", "held", "deferred", "atMs"] as const;
export const callDigest = (id: string): string => createHash("sha256").update(id).digest("hex");
function digestOf<T>(tag: string, fields: readonly (keyof T)[], row: T, before?: { digest: string }): string {
  return sha256([tag, before?.digest ?? null, ...fields.map(key => row[key])]);
}
function scan<T extends { sequence: number; digest: string }>(db: Db, table: string, fields: readonly (keyof T & string)[], tag: string): T[] {
  const rows = db.prepare<[], T>(`${select(fields, table)} ORDER BY sequence`).all();
  let before: T | undefined;
  for (const row of rows) {
    if (row.sequence !== (before?.sequence ?? 0) + 1 || row.digest !== digestOf(tag, fields, row, before)) return damaged();
    before = row;
  }
  return rows;
}
/** Only the newest/touched row and its predecessor on writes. Full replay belongs to reads/recovery.
 * The immediate writer and immutable SQL guards keep these indexed checks stable; no cached state. */
function checkedRow<T extends { sequence: number; digest: string }>(
  db: Db, table: string, fields: readonly (keyof T & string)[], tag: string, sequence?: number,
): T | undefined {
  const rows = sequence === undefined
    ? db.prepare<[], T>(`${select(fields, table)} ORDER BY sequence DESC LIMIT 2`).all()
    : db.prepare<[number], T>(`${select(fields, table)} WHERE sequence <= ? ORDER BY sequence DESC LIMIT 2`).all(sequence);
  const [row, before] = rows;
  if (sequence !== undefined && row?.sequence !== sequence) return damaged();
  if (row && (row.sequence !== (before?.sequence ?? 0) + 1 || row.digest !== digestOf(tag, fields, row, before))) return damaged();
  return row;
}
/** Verify all three histories in the caller's snapshot. Digests detect damage, not a wholesale rewrite. */
export function checkCommands(db: Db): void {
  requireWorkCommandSchema(db);
  const epochs = scan<Epoch>(db, "work_epochs", EPOCH, "work-epoch-1");
  const commands = scan<Command>(db, "work_commands", COMMAND, "work-command-1");
  const results = scan<Result>(db, "work_results", RESULT, "work-result-1");
  const known = new Set(epochs.map(row => row.epoch)), owner = readLocalIdentity({ raw: db })?.id;
  for (const row of commands) if (row.owner !== owner || !known.has(row.epoch)) return damaged();
  for (const row of results) if (commands[row.command - 1]?.epoch !== row.epoch) return damaged();
}
/** Fresh entropy inside the private staging transaction, never from a backup's counter/time.
 * Caller must commit before publishing the restored file. Even a signed-only database gets an epoch. */
export function rotateWorkEpoch(db: Db, atMs = Date.now()): Epoch {
  if (!db.inTransaction) throw new Error("Recovery epoch requires a transaction.");
  checkCommands(db);
  const before = db.prepare<[], Epoch>(`${select(EPOCH, "work_epochs")} ORDER BY sequence DESC LIMIT 1`).get();
  const row = { sequence: (before?.sequence ?? 0) + 1, epoch: randomBytes(32).toString("hex"), atMs };
  const stored = { ...row, digest: digestOf("work-epoch-1", EPOCH, row, before) };
  db.prepare(insert(EPOCH, "work_epochs")).run(stored);
  return stored;
}
export function currentWorkEpoch(db: Db): string | null {
  checkCommands(db);
  return db.prepare<[], string>("SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1").pluck().get() ?? null;
}
/** A tool's caller supplies its already-allocated turn ID and hashes the call ID without retaining its text.
 * This transaction may be nested in a turn savepoint. No immediate FK to a not-yet-written turn/call. */
export function queueWorkCommand(db: Db, binding: { turnId: string; callSha256: string }, args: CommandArgs, atMs = Date.now()): Command {
  return db.transaction(() => {
    requireWorkCommandSchema(db);
    const owner = readLocalIdentity({ raw: db })?.id;
    if (!owner) throw new Error("Work commands require a local identity.");
    const before = checkedRow<Command>(db, "work_commands", COMMAND, "work-command-1");
    if (before && before.owner !== owner) return damaged();
    if ((before?.sequence ?? 0) >= 100000) throw new Error("Work command log is full.");
    let epoch = checkedRow<Epoch>(db, "work_epochs", EPOCH, "work-epoch-1")?.epoch;
    epoch ??= rotateWorkEpoch(db, atMs).epoch;
    // Copy only the closed fields: an object with hostile extra keys cannot enter the digest either.
    const { kind, source, ref, revision, lastStep } = args;
    const row = { sequence: (before?.sequence ?? 0) + 1, owner, epoch, turnId: binding.turnId,
      callSha256: binding.callSha256, kind, source, ref, revision, lastStep, atMs };
    const stored = { ...row, digest: digestOf("work-command-1", COMMAND, row, before) } as Command;
    db.prepare(insert(COMMAND, "work_commands")).run(stored);
    return stored;
  }).immediate();
}
/** Current epoch only, committed turn + matching call + expected tool name, with no result yet.
 * Tool-call text is read transiently solely to hash its ID; it is never copied into these logs. */
export function committedWorkCommands(db: Db, limit = 50): Command[] {
  if (db.inTransaction) throw new Error("Drain work commands outside the turn transaction.");
  return db.transaction(() => {
  checkCommands(db);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 250) throw new Error("Expected a bounded command read.");
  const epoch = db.prepare<[], string>("SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1").pluck().get();
  const rows = db.prepare<[string], Command>(`${select(COMMAND, "work_commands")}
    WHERE epoch = ? AND NOT EXISTS (SELECT 1 FROM work_results WHERE command = work_commands.sequence) ORDER BY sequence`).iterate(epoch ?? "");
  const out: Command[] = [];
  for (const row of rows) {
    const calls = db.prepare<[string], { id: string; name: string }>(`SELECT c.id, c.name FROM tool_calls c
      JOIN turns t ON t.id = c.turn_id WHERE t.id = ?`).all(row.turnId);
    if (calls.some(call => callDigest(call.id) === row.callSha256 &&
      call.name === ({ 1: "find_work", 2: "assess_work", 3: "plan_work" } as const)[row.kind])) out.push(row);
    if (out.length === limit) break;
  }
  return out;
  })();
}
/** Exactly one historical result per accepted command. Old-epoch results remain publishable for recovery.
 * A retry must supply identical closed facts and returns the old row, never another acceptance. */
export function recordWorkResult(db: Db, input: Omit<Result, "sequence" | "digest">): Result {
  return db.transaction(() => {
    requireWorkCommandSchema(db);
    const command = checkedRow<Command>(db, "work_commands", COMMAND, "work-command-1", input.command);
    if (!command || command.epoch !== input.epoch || command.owner !== readLocalIdentity({ raw: db })?.id) return damaged();
    const old = db.prepare<[number], Result>(`${select(RESULT, "work_results")} WHERE command = ?`).get(input.command);
    const values = { command: input.command, epoch: input.epoch, code: input.code, ref: input.ref,
      outcomeSha256: input.outcomeSha256, outcomeDigest: input.outcomeDigest, total: input.total,
      accepted: input.accepted, held: input.held, deferred: input.deferred, atMs: input.atMs };
    if (old) {
      checkedRow<Result>(db, "work_results", RESULT, "work-result-1", old.sequence);
      if (RESULT.filter(key => key !== "sequence").some(key => old[key] !== values[key])) throw new Error("Conflicting historical work result.");
      return old;
    }
    const before = checkedRow<Result>(db, "work_results", RESULT, "work-result-1");
    const row = { sequence: (before?.sequence ?? 0) + 1, ...values };
    const stored = { ...row, digest: digestOf("work-result-1", RESULT, row, before) };
    db.prepare(insert(RESULT, "work_results")).run(stored);
    return stored;
  }).immediate();
}
/** Bounded historical display only; no acceptance permission is represented by this return value. */
export function readWorkResults(db: Db, limit = 50): { historical: true; total: number; rows: Result[] } {
  checkCommands(db);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error("Expected at most 50 results.");
  const total = db.prepare<[], number>("SELECT coalesce(max(sequence), 0) FROM work_results").pluck().get()!;
  return { historical: true, total, rows: db.prepare<[number], Result>(
    `${select(RESULT, "work_results")} ORDER BY sequence DESC LIMIT ?`).all(limit) };
}
