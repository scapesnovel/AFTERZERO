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
import { StageAway } from "../isolate.js";
import { readSource, type Judge, type ReadReport } from "./find.js";
import { judge, localAsk, QUESTIONS_SHA256, type Ask } from "./judge.js";
import { pastLimit, type Decided, type WorkPolicy } from "./policy.js";
import type { Answer, Seen, Taken, WorkRegistry } from "./protected-store.js";
import { dueReads } from "./reads.js";
import { assess, earnLine, FACTS, type WorkFacts } from "./request.js";
import { rulesSha256, whyNot } from "./rules.js";
import { inside, recordsIn, sha256, type WorkRecord } from "./store.js";

/** The most questions to the model in one round. The next round goes on with the others. */
export const QUESTIONS_PER_ROUND = 24;
/** A call that fails may have lasted a minute and a half, so it counts for four: a model that is away is asked six times in a round at most. */
const FAILED_CALL = 4;
const MINUTE = 60_000, DAY = 1_440 * MINUTE;
/** Words the model gave no answer for: how many of them one source may ask about again in a round, so that new ones always come first, and how
 * long they wait: 15 minutes, then twice as long each time, at most four hours. */
const AGAIN = 3, pause = (times: number) => times && Math.min(15 * 2 ** (times - 1), 240) * MINUTE;
type Withheld = Extract<Answer, { withheld: unknown }>["withheld"];
export interface Round {
  /** Why nothing could be taken for now, or null. It lifts by itself, except for a switch that is off. */
  readonly waits: Withheld | "machine_busy" | "machine_unknown" | "books" | "cash" | null;
  /** The sources whose time had come. */
  readonly reads: readonly ReadReport[];
  /** Questions to the model. */
  readonly asked: number;
  readonly taken: readonly Taken[];
  /** Jobs that are ready and still had to wait, each with the limit in the way. `unseen`: AFTERZERO has not found it in order under today's
   * rules and model. The next read of its source settles that. */
  readonly left: readonly { readonly ref: string; readonly why: Withheld | "other_jobs" | "unseen" }[];
  /** Jobs that only the owner can go on with. They stop nothing. */
  readonly forOwner: number;
}

/** The machine and the books, measured now. What is not known is not fine. */
function notNow(db: Database.Database, limits: WorkPolicy): { readonly waits: Round["waits"]; readonly book: ReturnType<typeof financialReport> | null } {
  const { memoryUsedPct: memory, diskUsedPct: disk } = measureCapacity(db);
  let book: ReturnType<typeof financialReport> | null = null;
  try { book = financialReport(db); liquidity(book); } catch { return { waits: "books", book: null }; }
  const waits = memory === null || disk === null ? "machine_unknown" : memory > limits.maxMemoryPercent || disk > limits.maxDiskPercent ? "machine_busy" :
    book.shortfallCents > 0 || book.availableCents < limits.minCashCents ? "cash" : null;
  return { waits, book };
}
/** What a job rests on: all that its request says but when it was last seen, under these rules of its source, this model and today's
 * questions. A job holds only while this stays the same. */
const basisOf = (rules: string, model: string, facts: WorkFacts): string =>
  sha256(["work-basis-2", rules, model, QUESTIONS_SHA256, ...FACTS.filter(name => name !== "observed").map(name => facts[name])]);
const requestOf = ({ source, sourceRefSha256 }: WorkFacts): string => `${source}:${sourceRefSha256}`;
/** What pays most for its time first, then the earliest deadline. */
const byWorth = (a: Decided, b: Decided) => b.netCents * a.minutes - a.netCents * b.minutes || (a.dueMs ?? Infinity) - (b.dueMs ?? Infinity) || 0;

/** Plans and takes while the agent's own database is locked, so that no request changes between the two. */
function takeWhatFits(db: Database.Database, registry: WorkRegistry): Omit<Round, "reads" | "asked"> {
  return inside(db, true, (owner, now) => {
    const records = recordsIn(db, owner, now), left: { ref: string; why: Round["left"][number]["why"] }[] = [];
    const forOwner = records.filter(each => each.state === "held" && each.reasons.includes("need_access")).length;
    const nothing = (waits: Round["waits"]) => ({ waits, taken: [], left, forOwner });
    const { on, off, open, limits, hours, taken } = registry.status();
    if (!on || !limits || !hours) return nothing(off ?? "no_limits");
    if (!open) return nothing("closed");
    const { policy } = limits, { waits, book } = notNow(db, policy);
    if (waits || !book) return nothing(waits ?? "books");
    const rules = new Map(policy.sources.map(each => [each.source, rulesSha256(each)]));
    const basis = ({ facts }: WorkRecord) => basisOf(rules.get(facts.source) ?? "", policy.model.name, facts);
    // A job holds only for the request as it was taken. One that changed, closed or came too late frees its place first.
    const current = new Map(records.map(each => [each.ref, each]));
    const holds = (job: Taken) => { const record = current.get(job.ref); return record?.ready === true && basis(record) === job.basisSha256; };
    const counting = taken.filter(each => each.counts), active = counting.filter(holds);
    registry.release(counting.filter(each => !holds(each)).map(each => each.id));
    const booked = active.reduce((sum, each) => sum + each.minutes, 0);
    const minutes = Math.floor((hours.endMs - now) / MINUTE) - booked, places = policy.maxOutstanding - active.length, gone = registry.gone();
    const decided = (record: WorkRecord): Decided => {
      const { ref, revision, facts, now: found } = record;
      return { ref, revision, source: facts.source, minutes: facts.minutes!, netCents: found.netIfPaidCents!, costCents: facts.upfrontCents! + facts.balanceCents!,
        dueMs: facts.due === "open" ? null : Date.parse(facts.due), special: [], basisSha256: basis(record) };
    };
    const ready = records.filter(each => each.ready && !gone.has(each.ref) && !gone.has(requestOf(each.facts))).map(record => ({ record, job: decided(record) }));
    const seen = registry.saw(ready.map(({ job }) => job.basisSha256));
    const candidates = ready.filter(({ job }) => {
      const why = pastLimit(policy, job, now, now + (booked + job.minutes) * MINUTE) ?? (seen.has(job.basisSha256) ? null : "unseen");
      if (why) left.push({ ref: job.ref, why });
      return !why;
    }).sort((a, b) => byWorth(a.job, b.job));
    if (!candidates.length) return nothing(null);
    if (places < 1 || minutes < 1) return nothing(places < 1 ? "places" : "time");
    const csv = [EARN_HEADER, ...candidates.slice(0, MAX_ROWS).map(({ record }) => earnLine(record.ref, record.facts))].join("\n");
    // The new jobs start after the booked ones, so their deadlines are that much closer.
    const { plan, maximumNetAlternative: most } = compareWork(csv, minutes, { ...book, asOfMs: now + booked * MINUTE }, places);
    // When cash is short, E3 plans for the first payment. That is worth less pay only when the money comes a day or more sooner.
    const sooner = (most.firstReceiptMinuteIfPaid ?? 0) - (plan.firstReceiptMinuteIfPaid ?? 0) >= DAY / MINUTE;
    let jobs = (sooner ? plan : most).rows.map(row => candidates.find(({ job }) => job.ref === row.ref)!.job), result: readonly Taken[] = [], stopped: Round["waits"] = null;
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
  let asked = 0, used = 0, away = false;
  const wait = (waits: Round["waits"]): Round => ({ waits, reads, asked, taken: [], left: [], forOwner: 0 });
  if (!on || !limits) return wait(off ?? "no_limits");
  if (!open) return wait("closed");
  const { policy, number } = limits, busy = notNow(db, policy).waits;
  if (busy) return wait(busy);
  const call = ask ?? localAsk(policy.model);
  const model: Ask = async (messages, ended) => {
    try { return await call(messages, ended); } catch (error) {
      used += FAILED_CALL - 1;
      away = (error as NodeJS.ErrnoException).code === "ECONNREFUSED"; // Nothing runs there. No other question helps, and the words are not to blame.
      throw error;
    }
  };
  const due = inside(db, false, (owner, now) => dueReads(db, owner, now, policy.sources.filter(each => whyNot(each, now) === null)));
  for (const [i, approved] of due.entries()) {
    // Each source gets its share of the questions, and what one leaves goes to the next.
    const { source } = approved, share = used + Math.ceil((QUESTIONS_PER_ROUND - used) / (due.length - i)), digest = rulesSha256(approved), found: Seen[] = [];
    // Asked again before every page, every question and every write, so the owner's stop and the end of the hours count at once.
    const rules = () => {
      const now = registry.status();
      return now.on && now.open && now.limits?.number === number ? now.limits.policy.sources.find(each => each.source === source) : null;
    };
    let words = "", again = 0;
    const may = (key: string) => {
      if (away || used >= share || signal?.aborted || !rules()) return false;
      const { times, lastMs } = registry.memory.misses(key);
      if (times && (Date.now() < lastMs + pause(times) || ++again > AGAIN)) return false;
      used++; asked++; words = key;
      return true;
    };
    const judging: Judge = async (current, listed, facts) => {
      words = "";
      let made: Awaited<ReturnType<typeof judge>>;
      try { made = await judge(current, policy.model.name, listed, facts, Date.now(), model, registry.memory, may, signal); }
      catch (error) { if (error instanceof StageAway) return "later"; throw error; }
      if (words && !made && !away && !signal?.aborted) registry.memory.missed(words);
      const after = facts && made ? made(facts) : facts;
      if (after && assess("r000001", after, Date.now(), false).state === "ready") found.push({ basis: basisOf(digest, policy.model.name, after), request: requestOf(after) });
      return made;
    };
    reads.push(await readSource(db, rules, signal, judging));
    if (found.length) registry.see(found);
  }
  return signal?.aborted ? { ...wait(null), reads, asked } : { ...takeWhatFits(db, registry), reads, asked };
}
