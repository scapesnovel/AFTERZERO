/** One round of AFTERZERO's own decisions about paid work (E4c.3, rule two): it looks at its sources, judges the jobs, plans the day and
 * takes what fits. Nobody is asked. The registry checks every limit once more, and the owner's stop counts at any moment. Nothing is done,
 * sent or paid here, and no command, tool or timer leads here yet. */
import type Database from "better-sqlite3";
import { measureCapacity } from "../../hosting/capacity.js";
import { financialReport } from "../../ledger/reports.js";
import { MAX_ROWS } from "../discovery.js";
import { liquidity } from "../earn/cash.js";
import { EARN_HEADER } from "../earn/register.js";
import { compareWork } from "../earn/select.js";
import { currentWorkEpoch } from "./commands.js";
import { readSource, type Judge, type ReadReport } from "./find.js";
import { judge, localAsk, QUESTIONS_SHA256, type Ask } from "./judge.js";
import { pastLimit, type Decided, type WorkPolicy } from "./policy.js";
import type { Answer, Taken, WorkRegistry } from "./protected-store.js";
import { earnLine, FACTS } from "./request.js";
import { inside, recordsIn, sha256, type WorkRecord } from "./store.js";

/** The most new wordings the model reads in one round. The next round goes on with the others. */
export const QUESTIONS_PER_ROUND = 24;
const MINUTE = 60_000;
type Withheld = Extract<Answer, { withheld: unknown }>["withheld"];
export interface Round {
  /** Why nothing could be taken for now, or null. It lifts by itself, except for a switch that is off. */
  readonly waits: Withheld | "machine_busy" | "machine_unknown" | "books" | "cash" | null;
  readonly reads: readonly ReadReport[];
  /** Wordings the model read. */
  readonly asked: number;
  readonly taken: readonly Taken[];
  /** Jobs that are ready and still had to wait, each with the limit in the way. */
  readonly left: readonly { readonly ref: string; readonly why: Withheld | "other_jobs" }[];
  /** Jobs that only the owner can go on with. They stop nothing. */
  readonly forOwner: number;
}

/** The machine and the books, measured now. What is not known is not fine. */
function notNow(db: Database.Database, limits: WorkPolicy): { readonly waits: Round["waits"]; readonly basis: readonly unknown[]; readonly book: ReturnType<typeof financialReport> | null } {
  const { memoryUsedPct: memory, diskUsedPct: disk } = measureCapacity(db);
  let book: ReturnType<typeof financialReport> | null = null;
  try { book = financialReport(db); liquidity(book); } catch { return { waits: "books", basis: [], book: null }; }
  const waits = memory === null || disk === null ? "machine_unknown" : memory > limits.maxMemoryPercent || disk > limits.maxDiskPercent ? "machine_busy" :
    book.shortfallCents > 0 || book.availableCents < limits.minCashCents ? "cash" : null;
  return { waits, book, basis: [memory, disk, book.bookCashCents, book.committedCents, book.reservedCents, book.availableCents] };
}
const due = ({ facts }: WorkRecord): number | null => facts.due === "open" ? null : Date.parse(facts.due);
/** The earliest deadline first, then the oldest request. */
function byDeadline(a: WorkRecord, b: WorkRecord): number {
  const [x, y] = [due(a) ?? Infinity, due(b) ?? Infinity];
  return x < y ? -1 : x > y ? 1 : a.ref < b.ref ? -1 : 1;
}

/** Plans and takes while the agent's own database is locked, so that no request changes between the two. */
function takeWhatFits(db: Database.Database, registry: WorkRegistry): Omit<Round, "reads" | "asked"> {
  return inside(db, true, (owner, now) => {
    const records = recordsIn(db, owner, now), left: { ref: string; why: Round["left"][number]["why"] }[] = [];
    const forOwner = records.filter(each => each.state === "held" && each.reasons.includes("need_access")).length;
    const nothing = (waits: Round["waits"]) => ({ waits, taken: [], left, forOwner });
    const { on, off, open, limits, hours, taken } = registry.status();
    if (!on || !limits || !hours) return nothing(off ?? "no_limits");
    if (!open) return nothing("closed");
    const { policy, number, sha256: digest } = limits, { waits, book, basis } = notNow(db, policy);
    if (waits || !book) return nothing(waits ?? "books");
    // A job holds only for the request as it was taken. One that changed, closed or came too late frees its place first.
    const current = new Map(records.map(each => [each.ref, each])), holds = (job: Taken) => current.get(job.ref)?.ready === true && current.get(job.ref)!.revision === job.revision;
    const counting = taken.filter(each => each.counts), active = counting.filter(holds);
    registry.release(counting.filter(each => !holds(each)).map(each => each.id));
    const booked = active.reduce((sum, each) => sum + each.minutes, 0);
    const minutes = Math.floor((hours.endMs - now) / MINUTE) - booked, places = policy.maxOutstanding - active.length, gone = registry.gone(), epoch = currentWorkEpoch(db);
    const decided = ({ ref, revision, step, facts, now: found }: WorkRecord): Decided => ({
      ref, revision, source: facts.source, minutes: facts.minutes!, netCents: found.netIfPaidCents!, costCents: facts.upfrontCents! + facts.balanceCents!,
      dueMs: facts.due === "open" ? null : Date.parse(facts.due), special: [],
      basisSha256: sha256(["work-basis-1", owner, epoch, ref, revision, step, FACTS.map(name => facts[name]), number, digest, policy.model.name, QUESTIONS_SHA256, basis]),
    });
    const candidates = records.filter(each => each.ready && !gone.has(each.ref)).sort(byDeadline).map(record => ({ record, job: decided(record) })).filter(({ job }) => {
      const why = pastLimit(policy, job, now, now + (booked + job.minutes) * MINUTE);
      if (why) left.push({ ref: job.ref, why });
      return !why;
    });
    if (!candidates.length) return nothing(null);
    if (places < 1 || minutes < 1) return nothing(places < 1 ? "places" : "time");
    const some = candidates.slice(0, MAX_ROWS), csv = [EARN_HEADER, ...some.map(({ record }) => earnLine(record.ref, record.facts))].join("\n");
    // The new jobs start after the booked ones, so their deadlines are that much closer.
    const plan = compareWork(csv, minutes, { ...book, asOfMs: now + booked * MINUTE }).plan.rows.slice(0, places).map(row => row.ref);
    let jobs = plan.map(ref => some.find(({ job }) => job.ref === ref)!.job), result: readonly Taken[] = [], stopped: Round["waits"] = null;
    while (jobs.length) {
      const answer = registry.take(jobs);
      if ("taken" in answer) { result = answer.taken; break; }
      if (answer.ref === null) { stopped = answer.withheld; break; }
      left.push({ ref: answer.ref, why: answer.withheld });
      jobs = jobs.filter(job => job.ref !== answer.ref); // The others go on.
    }
    const done = new Set([...result, ...left].map(each => each.ref));
    if (!stopped) for (const { job } of candidates) if (!done.has(job.ref)) left.push({ ref: job.ref, why: "other_jobs" });
    return { waits: stopped, taken: result, left, forOwner };
  });
}

/** `registry` is open as the one writer. `ask` is given only by tests; otherwise it is the owner's local model. */
export async function decideRound(db: Database.Database, registry: WorkRegistry, signal?: AbortSignal, ask?: Ask): Promise<Round> {
  const reads: ReadReport[] = [], { on, off, open, limits } = registry.status();
  let asked = 0;
  const wait = (waits: Round["waits"]): Round => ({ waits, reads, asked, taken: [], left: [], forOwner: 0 });
  if (!on || !limits) return wait(off ?? "no_limits");
  if (!open) return wait("closed");
  const { policy, number } = limits, busy = notNow(db, policy).waits;
  if (busy) return wait(busy);
  const model = ask ?? localAsk(policy.model);
  const judging: Judge = (rules, listed, facts) => judge(rules, policy.model.name, listed, facts, Date.now(), model, registry.memory, () => asked < QUESTIONS_PER_ROUND && ++asked > 0, signal);
  for (const { source } of policy.sources) {
    // Asked again before every page and every write, so the owner's stop and the end of the hours count at once.
    reads.push(await readSource(db, () => {
      const now = registry.status();
      return now.on && now.open && now.limits?.number === number ? now.limits.policy.sources.find(each => each.source === source) : null;
    }, signal, judging));
  }
  return signal?.aborted ? { ...wait(null), reads, asked } : { ...takeWhatFits(db, registry), reads, asked };
}
