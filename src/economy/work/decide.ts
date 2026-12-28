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
import { readSource, type Judge, type PageHooks, type ReadReport } from "./find.js";
import { judge, judged, localAsk, minutesFor, minutesOf, QUESTIONS_SHA256, wordsKey, type Ask, type Made } from "./judge.js";
import { pastLimit, type Decided, type WorkPolicy } from "./policy.js";
import type { Answer, Taken, WorkRegistry } from "./protected-store.js";
import { Questions } from "./questions.js";
import { dueReads } from "./reads.js";
import { assess, earnLine, FACTS, parseRequest, type WorkFacts } from "./request.js";
import { rulesSha256, whyNot, type SourceRules } from "./rules.js";
import type { Listed } from "./source.js";
import { alike, inside, onRecord, recordsIn, sha256, type WorkRecord } from "./store.js";

export { QUESTIONS_PER_ROUND } from "./questions.js";
const MINUTE = 60_000, DAY = 1_440 * MINUTE;
/** After so many tries in a round a tool that could not run waits for the next one. Each may last five seconds and holds up everything. */
const TOOL_TRIES = 2;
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
export function notNow(db: Database.Database, limits: WorkPolicy): { readonly waits: Round["waits"]; readonly book: ReturnType<typeof financialReport> | null } {
  const { memoryUsedPct: memory, diskUsedPct: disk } = measureCapacity(db);
  let book: ReturnType<typeof financialReport> | null = null;
  try { book = financialReport(db); liquidity(book); } catch { return { waits: "books", book: null }; }
  const waits = memory === null || disk === null ? "machine_unknown" : memory > limits.maxMemoryPercent || disk > limits.maxDiskPercent ? "machine_busy" :
    book.shortfallCents > 0 || book.availableCents < limits.minCashCents ? "cash" : null;
  return { waits, book };
}
/** What a job rests on: all that its request says but when it was last seen, under these rules of its source, this model and today's
 * questions. A job holds only while this stays the same. */
export const basisOf = (rules: string, model: string, facts: WorkFacts): string =>
  sha256(["work-basis-2", rules, model, QUESTIONS_SHA256, ...FACTS.filter(name => name !== "observed").map(name => facts[name])]);
export const requestOf = ({ source, sourceRefSha256 }: WorkFacts): string => `${source}:${sourceRefSha256}`;
/** What pays most for its time first, then the earliest deadline. */
const byWorth = (a: Decided, b: Decided) => b.netCents * a.minutes - a.netCents * b.minutes || (a.dueMs ?? Infinity) - (b.dueMs ?? Infinity) || 0;

/** What only a private execute round adds: it sees each page first, keeps the files for the work, and narrows what may be taken. */
export interface Executing extends PageHooks {
  readonly canTake: (record: WorkRecord) => boolean;
  /** How many more jobs may be taken at all. */
  readonly room: () => number;
  /** A read of this round is over. */
  readonly ended: (read: ReadReport) => void;
  /** Finished work has little time left for the page that may let it out, so no model is asked now. */
  readonly urgent: () => boolean;
}
/** One request as a job, by its facts and what it leaves after fees. */
export const jobOf = (ref: string, revision: number, facts: WorkFacts, netIfPaidCents: number | null, basisSha256: string): Decided => ({
  ref, revision, source: facts.source, minutes: facts.minutes!, netCents: netIfPaidCents!, costCents: facts.upfrontCents! + facts.balanceCents!,
  dueMs: facts.due === "open" ? null : Date.parse(facts.due), special: [], basisSha256,
});
/** Plans and takes while the agent's own database is locked, so that no request changes between the two. */
export function takeWhatFits(db: Database.Database, registry: WorkRegistry, executing?: Pick<Executing, "canTake" | "room">): Omit<Round, "reads" | "asked"> {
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
    const executions = registry.executions();
    const running = new Set(executions.filter(row => row.state === "running" &&
      !executions.some(later => later.taken_id === row.taken_id && later.sequence > row.sequence)).map(row => row.taken_id));
    const holds = (job: Taken) => { const record = current.get(job.ref);
      // A running job keeps its actual deadline, not the original whole-job estimate.
      const ready = record?.ready === true || (running.has(job.id) && record?.now.reasons.every(why => why === "too_late"));
      return ready && !!record && basis(record) === job.basisSha256; };
    const counting = taken.filter(each => each.counts), active = counting.filter(holds);
    registry.release(counting.filter(each => !holds(each)).map(each => each.id));
    const booked = active.reduce((sum, each) => sum + each.minutes, 0);
    const minutes = Math.floor((hours.endMs - now) / MINUTE) - booked, gone = registry.gone();
    const decided = (record: WorkRecord): Decided => jobOf(record.ref, record.revision, record.facts, record.now.netIfPaidCents, basis(record));
    const completed = new Set(executions.filter(row => row.state === "verified" || row.state === "failed").map(row => row.basis_sha256));
    const ready = records.filter(each => !completed.has(basis(each)) && (!executing || executing.canTake(each)) && each.ready && !gone.has(each.ref) && !gone.has(requestOf(each.facts))).map(record => ({ record, job: decided(record) }));
    const seen = registry.saw(ready.map(({ job }) => job.basisSha256));
    const candidates = ready.filter(({ job }) => {
      const why = pastLimit(policy, job, now, now + (booked + job.minutes) * MINUTE) ?? (seen.has(job.basisSha256) ? null : "unseen");
      if (why) left.push({ ref: job.ref, why });
      return !why;
    }).sort((a, b) => byWorth(a.job, b.job));
    if (!candidates.length) return nothing(null);
    const places = Math.min(policy.maxOutstanding - active.length, executing?.room() ?? Infinity); // Asked only now: it may delete old results for a new job.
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

/** Whether nothing on record of a listed job is out of date, if its tool can process the file as before. */
function stands(db: Database.Database, registry: WorkRegistry, rules: SourceRules, model: string, listed: Listed, facts: WorkFacts): boolean {
  const { source, sourceRefSha256 } = facts, { request } = listed, was = onRecord(db, source, [sourceRefSha256]).get(sourceRefSha256);
  if (!was || !request) return true;
  const known = registry.memory.get(wordsKey(model, request));
  return alike(was, parseRequest(known ? judged(rules, listed, facts, known, minutesOf(request.input ?? "")) : facts));
}

/** `registry` is open as the one writer. `ask` is given only by tests; otherwise it is the owner's local model. */
export async function decideRound(db: Database.Database, registry: WorkRegistry, signal?: AbortSignal, ask?: Ask, executing?: Executing): Promise<Round> {
  const reads: ReadReport[] = [], { on, off, open, limits } = registry.status();
  const wait = (waits: Round["waits"], asked = 0): Round => ({ waits, reads, asked, taken: [], left: [], forOwner: 0 });
  if (!on || !limits) return wait(off ?? "no_limits");
  if (!open) return wait("closed");
  const { policy, number } = limits, { name } = policy.model, busy = notNow(db, policy).waits;
  if (busy) return wait(busy);
  const questions = new Questions(registry, ask ?? localAsk(policy.model));
  let failures = 0;
  const due = questions.order(inside(db, false, (owner, now) => dueReads(db, owner, now, policy.sources.filter(each => whyNot(each, now) === null))));
  for (const [i, approved] of due.entries()) {
    const { source } = approved, digest = rulesSha256(approved), found = new Map<string, WorkFacts>();
    // Asked again before every page, every file, every question and every write, so the owner's stop and the end of the hours count at once.
    const rules = () => {
      const now = registry.status();
      return now.on && now.open && now.limits?.number === number ? now.limits.policy.sources.find(each => each.source === source) : null;
    };
    const goesOn = () => !signal?.aborted && Boolean(rules());
    questions.begin(source, due.length - i);
    const may = (key: string) => goesOn() && !executing?.urgent() && questions.may(key);
    const tool = (input: string) => {
      try { return minutesFor(input, () => failures < TOOL_TRIES && goesOn()); } catch (error) { failures++; throw error; }
    };
    const judging: Judge = async (current, listed, facts) => {
      let made: Made | null;
      try { made = await judge(current, name, listed, facts, Date.now(), questions.ask, registry.memory, may, signal, tool); } catch (error) {
        if (!(error instanceof StageAway) || !facts) throw error;
        return stands(db, registry, current, name, listed, facts) ? "later" : null; // What has changed is held until the tool has tried the file.
      }
      const after = facts && parseRequest(made ? made(facts) : facts);
      if (after && assess("r000001", after, Date.now(), false).state === "ready") found.set(after.sourceRefSha256, after);
      return made;
    };
    const read = await readSource(db, rules, signal, judging, page => questions.sort(page, ({ request }) => request ? wordsKey(name, request) : ""), executing);
    reads.push(read); executing?.ended(read);
    const recorded = onRecord(db, source, [...found.keys()]), kept = [...found].filter(([ref, after]) => { const was = recorded.get(ref); return was && alike(was, after); });
    if (!signal?.aborted && kept.length) registry.see(kept.map(([, after]) => ({ basis: basisOf(digest, name, after), request: requestOf(after) })));
  }
  if (!signal?.aborted) questions.end(); // A cut-off round says nothing about the words or the model.
  return signal?.aborted ? wait(null, questions.asked) : { ...takeWhatFits(db, registry, executing), reads, asked: questions.asked };
}
