/** The program that runs AFTERZERO's decisions about paid work (E4c.4, rule two). The owner starts it once, as a user of its own. From there it
 * finds, judges and takes jobs by itself until he stops it. `execute` also does them, and `deliver` also sends the results back to where the requests
 * came from (E4f). The program with the agent's model in it never contains this code, and nothing is paid here. */
import fs from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type Database from "better-sqlite3";
import { createDatabase } from "../../state/database.js";
import { absolute } from "../../state/private-paths.js";
import type { AutomatonDatabase } from "../../types.js";
import { nothingDelivered, withdrawOverdue, type DeliveryReport } from "./delivery.js";
import { executeRound, publishDeliveries, type ExecutionReport } from "./execute.js";
import { decideRound, type Round } from "./decide.js";
import type { Income } from "./payment.js";
import { FollowUp, happened, nothingSent, Outbox, type SendingReport } from "./sending.js";
import { SentFiles } from "./sent-files.js";
import { parseWorkCommand, readWorkConfig, runWorkCommand, WORK_USAGE, WorkControlError } from "./owner.js";
import { WorkRegistry, type Off, type Place, type Taken } from "./protected-store.js";

/** What passes by itself: somebody else writes at this moment, or the file is not there or was just replaced. The next round looks again. */
const PASSING = /^(SQLITE_BUSY|SQLITE_LOCKED|SQLITE_READONLY_DBMOVED|ENOENT)/;
const passes = (error: unknown) => PASSING.test(String((error as { code?: unknown } | null)?.code));

/** The agent's own database. It is never created here, and it is opened again when another file lies in its place, as after a restore. */
class AgentDatabase {
  #open: { readonly state: AutomatonDatabase; readonly file: string } | null = null;
  constructor(private readonly place: string, private readonly modelUid: number) {}
  /** Which file lies there now. Only the model's own regular file in a real folder will do. */
  #file(): string {
    const stat = fs.lstatSync(this.place), folder = path.dirname(this.place);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== this.modelUid || fs.realpathSync(folder) !== folder) throw new Error("Not the agent's own database.");
    return `${stat.dev}:${stat.ino}`;
  }
  raw(): Database.Database {
    const file = this.#file();
    if (this.#open?.file !== file) {
      this.close();
      const state = createDatabase(this.place, "all", "existing-local", 500); // Bound even the first check, so stop can be noticed promptly.
      this.#open = { state, file };
      if (this.#file() !== file) { this.close(); throw Object.assign(new Error("Replaced at this moment."), { code: "ENOENT" }); }
    }
    return this.#open!.state.raw;
  }
  close(): void { const open = this.#open; this.#open = null; open?.state.close(); }
}

/** What one round came to, in codes, counts and our own numbers. No word of an ad gets here. */
export interface Line {
  readonly at: string;
  readonly execution?: ExecutionReport;
  /** What became of finished work, only when there is something to say. */
  readonly delivery?: DeliveryReport;
  /** What became of the packages on their way, only in the modes that send and only when there is something to say. */
  readonly sending?: SendingReport;
  /** Null when nothing is in the way. `database`: the agent's own database is busy or not there. */
  readonly waits: Round["waits"] | "database";
  /** How the last read of each source ended. */
  readonly sources: Readonly<Record<string, string>>;
  readonly asked: number;
  readonly taken: readonly Pick<Taken, "id" | "ref" | "source" | "minutes" | "netCents">[];
  /** How many jobs in order had to wait, by the limit in the way. */
  readonly left: Readonly<Record<string, number>>;
  /** Jobs that only the owner can go on with. They stop nothing. */
  readonly forOwner: number;
}
export interface Running {
  readonly once: boolean;
  readonly execute?: boolean;
  /** All that `execute` does, and sends what is finished. */
  readonly deliver?: boolean;
  /** Where customers pay into and the node that shows it, once the owner has set them. */
  readonly income?: Income;
  /** The end of the program. */
  readonly signal: AbortSignal;
  readonly say: (line: Line) => void;
  /** Between two rounds, how often it looks for the owner's stop, and how it waits. The last is given only by tests. */
  readonly everyMs?: number; readonly lookMs?: number; readonly rest?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}
/** One round a minute. Most only look whether something may be taken now: a source is read only when its time has come. It ends when the owner
 * or a change of his limits switched it off, or with the program. Everything else it waits for, and goes on by itself. */
export async function runWork(place: Place, database: string, { once, deliver = false, execute = deliver, income, signal, say, everyMs = 60_000, lookMs = 1_000,
  rest = (ms, end) => pause(ms, undefined, { signal: end }) }: Running): Promise<{ readonly ended: Off | "told_to_end" | "once" }> {
  const registry = WorkRegistry.open(place), agent = new AgentDatabase(database, place.modelUid), files = new SentFiles(place), sources: Record<string, string> = {};
  const after = deliver ? new FollowUp(income ?? null) : undefined;
  let held = "", delivery = nothingDelivered(), onTheWay = "", sending = nothingSent();
  /** A clock that is behind the last decision is no end: it catches up. */
  const off = (): Off | null => registry.off();
  let before = "", fault: unknown;
  const ending = new AbortController(), stop = () => ending.abort();
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  // A pending network call must see the owner's stop, not just the next round.
  // Synchronous file-tool work cannot be interrupted; its bounded exception is in the plan.
  const monitor = setInterval(() => {
    try { if (off()) stop(); } catch (error) { fault = error; stop(); }
  }, Math.min(lookMs, 200));
  try {
    withdrawOverdue(registry, delivery); // Also when it is off and ends right here.
    files.sweep(registry);
    for (; !ending.signal.aborted && !off(); delivery = nothingDelivered(), sending = nothingSent()) {
      let round: Round | null = null, execution: ExecutionReport | undefined;
      withdrawOverdue(registry, delivery);
      const outbox = deliver ? new Outbox(registry, place, sending, ending.signal, after) : undefined;
      try {
        if (execute) { const result = await executeRound(() => agent.raw(), registry, ending.signal, undefined, delivery, outbox); round = result.round; execution = result.execution; await outbox?.payments(); }
        else round = await decideRound(agent.raw(), registry, ending.signal);
        publishDeliveries(agent.raw(), registry); // In every mode, because each deletes what is overdue or cancelled.
      } catch (error) { if (!passes(error)) throw error; }
      files.sweep(registry); // Here and not before the round, because with `once` no other one follows.
      if (ending.signal.aborted) break; // No line or once-success from a cut-off round.
      for (const { source, end } of round?.reads ?? []) if (source) sources[source] = end;
      const left: Record<string, number> = {}, taken = (round?.taken ?? []).map(({ id, ref, source, minutes, netCents }) => ({ id, ref, source, minutes, netCents }));
      for (const { why } of round?.left ?? []) left[why] = (left[why] ?? 0) + 1;
      const line: Line = { at: new Date(Date.now()).toISOString(), waits: round ? round.waits : "database", sources: { ...sources }, asked: round?.asked ?? 0, taken, left, forOwner: round?.forOwner ?? 0 };
      if (execution) Object.assign(line, { execution });
      // Finished work that waits is named once and again when that changes, not at every look.
      const holding = JSON.stringify([delivery.clear, delivery.waits]), looked = delivery.clear > 0 || Object.keys(delivery.waits).length > 0;
      const moved = delivery.packed > 0 || delivery.withdrawn > 0 || (looked && holding !== held);
      if (moved) { Object.assign(line, { delivery }); held = looked ? holding : held; }
      const open = JSON.stringify([sending.open, sending.waits, sending.unpaid]), went = happened(sending) || ((sending.open > 0 || Object.keys({ ...sending.waits, ...sending.unpaid }).length > 0) && open !== onTheWay);
      if (went) Object.assign(line, { sending });
      if (outbox?.worked) onTheWay = open;
      const now = JSON.stringify([line.waits, line.sources, line.forOwner, ...(execute ? [execution] : [])]);
      if (taken.length || moved || went || now !== before) say(line);
      before = now;
      if (once) return { ended: "once" };
      for (let waited = 0; waited < everyMs && !ending.signal.aborted && !off(); waited += lookMs) await rest(lookMs, ending.signal).catch(() => {});
    }
    if (fault) throw fault;
    // A start that is off has no round, and one that was cut off has no line. What became of finished work is said all the same.
    if (delivery.packed || delivery.clear || delivery.withdrawn || happened(sending)) say({ at: new Date(Date.now()).toISOString(), waits: off(), sources: { ...sources }, asked: 0, taken: [], left: {}, forOwner: 0, delivery, ...(happened(sending) ? { sending } : {}) });
    const ended = off();
    // While it is off no round tells the model what was deleted above, and the next `enable` may be far away.
    if (ended) try { publishDeliveries(agent.raw(), registry); } catch (error) { if (!passes(error)) throw error; }
    return { ended: ended ?? "told_to_end" };
  } finally {
    clearInterval(monitor); signal.removeEventListener("abort", stop);
    try { agent.close(); } finally { registry.close(); }
  }
}

const ENDED = "The program ended. Look at the status first: every job it took is there. Then check the private config, the separate service user, the agent's database, the witness and the history. Nothing was sent or paid.";
/** Where packages go out, an end can leave one on its way. */
const ENDED_SENDING = "The program ended. Look at the status first: every job it took is there, and so is every package that may be on its way. The next start asks what became of it and sends nothing twice on a guess. Then check the private config, the separate service user, the agent's database, the witness and the history. Nothing was paid.";
const MODES: Readonly<Record<string, Pick<Running, "once" | "execute" | "deliver">>> = {
  once: { once: true }, run: { once: false }, "execute-once": { once: true, execute: true }, execute: { once: false, execute: true }, "deliver-once": { once: true, deliver: true }, deliver: { once: false, deliver: true },
};
/** Everything the owner can ask of the program. Every failure is one fixed text, so no path or value gets out. */
export async function workProgram(options: readonly string[], signal: AbortSignal, say: (line: Line) => void): Promise<unknown> {
  const [kind = "", config = "", database = ""] = options, mode = Object.hasOwn(MODES, kind) ? MODES[kind] : null;
  if (!mode) return runWorkCommand(parseWorkCommand(options));
  if (options.length !== 3 || !absolute(config) || !absolute(database)) throw new WorkControlError(WORK_USAGE);
  try { const { income, ...place } = readWorkConfig(config); return await runWork(place, database, { ...mode, income, signal, say }); } catch { throw new WorkControlError(mode.deliver ? ENDED_SENDING : ENDED); }
}
