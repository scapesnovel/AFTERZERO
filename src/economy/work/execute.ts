/** The sole private execution coordinator. One closed capability; no customer code or path. Nothing leaves this machine from here but through an outbox, which only the
 * deliver modes hand in (sending.ts). */
import { setImmediate as turn } from "node:timers/promises";
import type Database from "better-sqlite3";
import { readLocalIdentity } from "../../identity/local.js";
import { cleanOrders, type Candidate } from "../cleanup.js";
import { runStage, StageAway } from "../isolate.js";
import { cleanerFor, cleanShopOrders } from "../shop-orders.js";
import { auditShopOrders } from "../shop-verify.js";
import { auditOrders, verifyCleanup, verifyCleanupAsync, verifyCleanupSteps } from "../verify.js";
import { currentWorkEpoch, rotateWorkEpoch } from "./commands.js";
import { basisOf, decideRound, jobOf, notNow, takeWhatFits, type Executing, type Round } from "./decide.js";
import { adSha256, Looks, nothingDelivered, packResult, withdrawOverdue, type DeliveryReport } from "./delivery.js";
import type { Execution, ExecutionBinding } from "./execution-records.js";
import { resultDigest } from "./execution-records.js";
import { publishDeliveryBatch } from "./delivery-views.js";
import { publishExecutionBatch } from "./execution-views.js";
import type { PageHooks } from "./find.js";
import { nextHours, openHours, pastLimit } from "./policy.js";
import { nextReads } from "./reads.js";
import { judged, minutesOf, wordsKey, type Ask } from "./judge.js";
import { WorkRegistry, type Taken } from "./protected-store.js";
import { assess } from "./request.js";
import type { Outbox } from "./sending.js";
import { factsFor, rulesSha256, whyNot, type SourceRules } from "./rules.js";
import type { Listed } from "./source.js";
import { alike, inside, recordOf, recordsIn, sha256, type WorkRecord } from "./store.js";

export const CAPABILITY_SHA256 = sha256(["csv-cleanup-v2", cleanOrders.toString(), auditOrders.toString(), cleanShopOrders.toString(), auditShopOrders.toString(), verifyCleanup.toString(), verifyCleanupAsync.toString(), verifyCleanupSteps.toString()]);
/** A round can ask 24 questions of up to 90 seconds (36 minutes). Keep this one bounded
 * capture usable for that round; never force an extra source read. Drop it at round end.
 * The hour still refuses clock jumps or a machine that slept; delivery must recheck the ad. */
export const OBSERVATION_MAX_AGE_MS = 60 * 60_000;
/** A round comes once a minute and a page may take ten seconds, so a look counts as possible only this long before a deadline. */
export const LOOK_MARGIN_MS = 2 * 60_000;
/** With less time than this left for the look at a finished job, no model is asked anything first: one question lasts up to a minute and a half, and then
 * come the pages and the jobs of that round and the minute between two rounds. */
export const URGENT_MS = 10 * 60_000;
export interface ExecutionReport { started: number; verified: number; failed: number; interrupted: number; waits: Record<string, number> }
type Observation = { rules: SourceRules; listed: Listed; receivedMs: number; accepted: boolean; bytes: number };
class Wait extends Error { constructor(readonly reason: string) { super("Execution withheld."); } }
const latest = (registry: WorkRegistry) => [...new Map(registry.executions().map(row => [row.taken_id, row])).values()];
const poll = async () => { await turn(); await turn(); }; // Two check phases guarantee an intervening poll even when entered from I/O.
const passingDatabase = (error: unknown) => /^(SQLITE_BUSY|SQLITE_LOCKED|SQLITE_READONLY_DBMOVED|ENOENT)/.test(String((error as { code?: unknown })?.code));
const head = (registry: WorkRegistry) => registry.executions().at(-1)?.sequence ?? 0;

/** Reconcile unfinished local attempts before any new decision. This never restarts a child. */
export function reconcileExecutions(registry: WorkRegistry, binding?: { owner: string; epoch: string }): void {
  for (const row of latest(registry)) {
    const changed = binding && (row.owner !== binding.owner || row.epoch !== binding.epoch);
    if (row.state === "running") registry.finishExecution(row, head(registry), "interrupted", changed ? "binding_changed" : "process_lost");
    if (changed && row.state !== "verified" && row.state !== "failed" &&
        registry.status().taken.some(job => job.id === row.taken_id && job.state === "active")) registry.release([row.taken_id]);
  }
}
/** Current epoch publication retries independently of execution. A replaced DB cannot inherit old payloads. */
export function publishExecutions(db: Database.Database, registry: WorkRegistry): void {
  inside(db, true, owner => {
    const epoch = currentWorkEpoch(db);
    const entries = registry.executions().filter(row => row.owner === owner && row.epoch === epoch)
      .map(execution => ({ ref: registry.executionRef(execution.taken_id), execution }));
    publishExecutionBatch(db, registry.executionHead(), entries);
  });
}
/** What became of finished results, for the model to read. It follows the registry and is never asked by it: a copy that is late or lost changes no sending. */
export function publishDeliveries(db: Database.Database, registry: WorkRegistry): void {
  inside(db, true, owner => {
    const epoch = currentWorkEpoch(db);
    if (epoch) publishDeliveryBatch(db, registry.executionHead(), registry.deliveryHistory(owner, epoch));
  });
}
function observed(registry: WorkRegistry, rules: SourceRules, listed: Listed, at: number, policy = registry.status().limits?.policy) {
  const facts = factsFor(rules, listed, at, registry.kindOf(rules.source)).facts, request = listed.request;
  if (!facts || !request || request.input === null || !policy) return null;
  const known = registry.memory.get(wordsKey(policy.model.name, request));
  return known ? judged(rules, listed, facts, known, minutesOf(request.input)) : facts;
}
/** One execution-enabled standing round; the old acceptance-only coordinator remains unchanged by default. */
export async function executeRound(agent: () => Database.Database, registry: WorkRegistry, signal?: AbortSignal, ask?: Ask, delivery: DeliveryReport = nothingDelivered(), outbox?: Outbox):
  Promise<{ round: Round; execution: ExecutionReport; delivery: DeliveryReport }> {
  const report: ExecutionReport = { started: 0, verified: 0, failed: 0, interrupted: 0, waits: {} };
  const wait = (reason: string) => { report.waits[reason] = (report.waits[reason] ?? 0) + 1; };
  withdrawOverdue(registry, delivery);
  const initial = agent();
  initial.transaction(() => { if (!currentWorkEpoch(initial)) rotateWorkEpoch(initial); }).immediate();
  reconcileExecutions(registry, { owner: readLocalIdentity({ raw: initial })!.id, epoch: currentWorkEpoch(initial)! });
  publishExecutions(initial, registry);
  const observations = new Map<string, Observation>(), over = registry.over();
  let bytes = 0;
  const late = new Set<string>(), unserved = new Set<string>();
  /** Whether an ad may be looked at again in time, if its source may be read again at `nextMs`: a round before the hours close, before the owner's
   * review of the source ends, and before its deadline if it has one. Nothing goes out without that look. */
  const inTime = (rules: SourceRules, due: string, nextMs: number): boolean => {
    const { policy } = registry.status().limits!, hours = openHours(policy, nextMs), look = LOOK_MARGIN_MS + (hours && nextMs + LOOK_MARGIN_MS < hours.endMs ? nextMs : nextHours(policy, nextMs).startMs);
    return look <= Date.parse(rules.validUntil) && (due === "open" || look <= Date.parse(due));
  };
  /** Whether AFTERZERO would take this ad for the very job it did, by the limits that job was taken under, so that new ones do not strand it. */
  const sameJob = (listed: Listed, job: Taken, receivedMs: number): boolean => {
    const policy = registry.limitsAt(job.policy), then = policy?.sources.find(each => each.source === job.source), facts = policy && then ? observed(registry, then, listed, receivedMs, policy) : null;
    return !!facts && basisOf(rulesSha256(then!), policy!.model.name, facts) === job.basisSha256;
  };
  /** Keeps the files of the ads that may become or are a job. An ad that cannot be taken anyway must not use up the few places here. */
  const observe: PageHooks["observe"] = (rules, listed, receivedMs, nextMs) => {
    const facts = observed(registry, rules, listed, receivedMs), input = listed.request?.input, now = Date.now();
    if (!facts || typeof input !== "string" || !["cleanup", "dedupe"].includes(facts.skill)) return;
    const found = assess("r000001", facts, now, false), policy = registry.status().limits?.policy;
    if (found.state !== "ready" || !policy) return;
    const basis = basisOf(rulesSha256(rules), policy.model.name, facts), request = `${rules.source}:${facts.sourceRefSha256}`;
    if (over.has(basis)) return;
    const active = registry.status().taken.find(job => job.state === "active" && job.basisSha256 === basis), accepted = active !== undefined;
    const done = registry.done(request, adSha256(listed.request!)) || registry.waiting().some(each => each.request === request && sameJob(listed, each.job, receivedMs)), possible = inTime(rules, facts.due, nextMs);
    if (!done && !possible) { late.add(request); report.waits.late_look = late.size; }
    if (done || !possible) { // Never twice, also not for a new model or new rules, and nothing that could not go out in time.
      if (active) registry.release([active.id]); // Taken by the mode that only takes jobs. It would hold its place until the hours end.
      return;
    }
    if (!accepted) {
      const hours = openHours(policy, now), endMs = now + facts.minutes! * 60_000; if (!hours || endMs > hours.endMs) return; // Too long for the rest of these hours.
      const db = agent(), record = inside(db, false, (owner, at) => recordOf(db, owner, at, rules.source, facts.sourceRefSha256));
      if (!record || record.now.state !== "ready" || registry.cancelled(request) ||
          pastLimit(policy, jobOf("r000001", 1, facts, found.netIfPaidCents, basis), now, endMs)) return;
    }
    const key = `${rules.source}:${facts.sourceRefSha256}`, size = Buffer.byteLength(JSON.stringify(listed));
    const old = observations.get(key), previous = old?.bytes ?? 0;
    while ((!old && observations.size >= 16 || bytes - previous + size > 2_097_152) && accepted) {
      const evict = [...observations].find(([other, seen]) => other !== key && !seen.accepted);
      if (!evict) break;
      observations.delete(evict[0]); bytes -= evict[1].bytes; wait("inputs_omitted");
    }
    if (!old && observations.size >= 16 || bytes - previous + size > 2_097_152) { wait("inputs_omitted"); return; }
    bytes += size - previous;
    observations.set(key, { rules, listed, receivedMs, accepted, bytes: size });
  };
  /** When a page of each source may come at the earliest: by its log, then by the reads of this round. A failure or a wait it asked for moves that. */
  const nextPage = inside(initial, false, owner => nextReads(initial, owner, registry.status().limits?.policy.sources ?? []));
  const ended: Executing["ended"] = ({ source, nextMs }) => { if (source) nextPage.set(source, nextMs ?? Infinity); };
  // Execute mode books a place only while that request's file is actually in this round's capture, and only for a job whose ad can be
  // looked at again in time. Acceptance-only modes pass no predicate and preserve their existing contract.
  const canTake = ({ ready, facts }: WorkRecord) => {
    const key = `${facts.source}:${facts.sourceRefSha256}`, seen = observations.get(key);
    if (!seen) return false;
    if (ready && !inTime(seen.rules, facts.due, nextPage.get(facts.source) ?? Infinity)) { late.add(key); report.waits.late_look = late.size; return false; }
    if (ready && outbox && !outbox.serves(facts.source)) { unserved.add(key); report.waits.no_service = unserved.size; return false; } // Nobody there could take the result.
    return true;
  };
  // The look right before sending: each page meets the jobs that were finished in earlier rounds before anything else happens with it.
  const looks = new Looks(registry, delivery, sameJob);
  const arrived: PageHooks["arrived"] = async (rules, page, receivedMs, moreMs, source) => {
    nextPage.set(rules.source, moreMs);
    const asked = await outbox?.ask(rules, source) ?? 0, clear = looks.page(rules, page, receivedMs); // The question first: what is not there may go again at once.
    return outbox ? Math.max(asked, await outbox.send(rules, clear, receivedMs, source)) : 0;
  };
  /** A finished job can be looked at until its deadline, until the owner's review of its source ends and, unless the next hours leave time for it, until
   * these close. When that is near and a page of its source may still come before it, everything that can wait does. */
  const urgent: Executing["urgent"] = () => {
    const { limits, hours, open } = registry.status(), now = Date.now(); if (!limits || !hours || !open) return false;
    const later = nextHours(limits.policy, now).startMs + LOOK_MARGIN_MS;
    return looks.unseen().some(({ source, dueMs }) => {
      const rules = limits.policy.sources.find(each => each.source === source); if (!rules || whyNot(rules, now)) return false;
      const end = Math.min(dueMs ?? Infinity, Date.parse(rules.validUntil)), last = Math.min(end, hours.endMs);
      return later > end && now < last && last - now < URGENT_MS && (nextPage.get(source) ?? Infinity) < last;
    });
  };
  const room = () => { looks.makeRoom(); const slots = registry.room(); if (slots < 1) report.waits.no_room = 1; return slots; };
  const executing: Executing = { arrived, observe, ended, canTake, room, urgent };
  const round = await decideRound(agent(), registry, signal, ask, executing), attempted = new Set<number>(), allTaken = [...round.taken];
  looks.finish(new Set(round.reads.filter(each => each.read !== null).map(each => each.source))); outbox?.finish();
  /** No source/network/child while a database writer lock is held. */
  async function checked<T>(job: Taken, observation: Observation, expected: ExecutionBinding | null, fresh: boolean,
    change: (db: Database.Database, binding: ExecutionBinding, record: WorkRecord) => T): Promise<T> {
    await poll();
    let changing = false;
    try {
      if (signal?.aborted || registry.off()) throw new Wait("stopped");
      const db = agent();
      if (db !== initial) throw new Wait("binding_changed");
      return inside(db, true, (owner, now) => {
        const status = registry.status(), limits = status.limits, input = observation.listed.request?.input;
        if (!status.on) throw new Wait("stopped");
        if (!status.open || now < job.startMs || now >= job.endMs) throw new Wait("hours_closed");
        if (job.dueMs !== null && now >= job.dueMs) throw new Wait("deadline");
        if (fresh && (now < observation.receivedMs || now - observation.receivedMs > OBSERVATION_MAX_AGE_MS)) throw new Wait("fresh_input");
        const epoch = currentWorkEpoch(db), rules = limits?.policy.sources.find(each => each.source === job.source);
        if (!epoch || !limits || limits.number !== job.policy || !rules || whyNot(rules, now) ||
            rulesSha256(rules) !== rulesSha256(observation.rules) || typeof input !== "string") throw new Wait("binding_changed");
        const record = recordsIn(db, owner, now).find(each => each.ref === job.ref), facts = observed(registry, rules, observation.listed, observation.receivedMs);
        const active = status.taken.find(each => each.id === job.id);
        if (!record || !active?.counts || record.revision !== job.revision || !facts || !alike(record.facts, facts) ||
            !["cleanup", "dedupe"].includes(facts.skill) || facts.kind !== "synthetic" || facts.evidence === "closed" ||
            facts.rights !== "clear" || facts.ai !== "allowed" || facts.access !== "ready" ||
            basisOf(rulesSha256(rules), limits.policy.model.name, facts) !== job.basisSha256 ||
            sha256(["work-input-1", input]) !== facts.inputSha256 ||
            (!record.ready && !(expected && record.now.reasons.length > 0 && record.now.reasons.every(why => why === "too_late")))) throw new Wait("binding_changed");
        if (fresh) {
          const busy = notNow(db, limits.policy).waits;
          if (busy) throw new Wait(busy);
        }
        const binding: ExecutionBinding = { taken_id: job.id, owner, epoch, revision: record.revision, last_step: record.step,
          basis_sha256: job.basisSha256, capability_sha256: CAPABILITY_SHA256, input_sha256: facts.inputSha256! };
        if (expected && (Object.keys(binding) as (keyof ExecutionBinding)[]).some(key => expected[key] !== binding[key])) throw new Wait("binding_changed");
        changing = true;
        return change(db, binding, record);
      });
    } catch (error) {
      if (error instanceof Wait || changing) throw error;
      throw new Wait(passingDatabase(error) ? "database" : "binding_changed");
    }
  }
  try {
    for (;;) {
      const jobs = registry.status().taken.filter(job => job.counts && !attempted.has(job.id));
      if (!jobs.length || signal?.aborted) break;
      let finished = false;
      for (const job of jobs) {
        attempted.add(job.id);
        const record = inside(agent(), false, (owner, now) => recordsIn(agent(), owner, now).find(each => each.ref === job.ref));
        const observation = record && observations.get(`${job.source}:${record.facts.sourceRefSha256}`);
        if (!observation) { wait("fresh_input"); continue; }
        let claim: Execution | undefined, phase = "producer";
        try {
          claim = await checked(job, observation, null, true, (_db, binding) => registry.claimExecution(binding, head(registry)));
          report.started++;
          const gate = async () => { await checked(job, observation, claim!, false, () => {}); };
          await gate();
          const candidate: Candidate = JSON.parse(runStage(cleanerFor(observation.listed.request!.input!), observation.listed.request!.input!));
          phase = "verification";
          await gate();
          const evidence = await verifyCleanupAsync(observation.listed.request!.input!, candidate, claim.input_sha256, gate);
          const payload = JSON.stringify({ source: observation.listed.request!.input!, candidate, evidence });
          phase = "commit";
          const done = await checked(job, observation, claim, false, () => registry.finishExecution(claim!, head(registry), "verified", null, payload, resultDigest(payload)));
          report.verified++; finished = true;
          // The job is finished whatever happens here. Without this note the next look at its unchanged ad makes it.
          try { packResult(registry, done.sequence, observation.listed.request!, registry.kindOf(job.source)); delivery.packed++; } catch { delivery.waits.not_packed = (delivery.waits.not_packed ?? 0) + 1; }
        } catch (error) {
          if (!claim) { wait(error instanceof Wait ? error.reason : "store_capacity_or_attempts"); continue; }
          let reason = error instanceof Wait ? error.reason : error instanceof StageAway ? "stage_away" : phase === "commit" ? "binding_changed" : null;
          if (!reason) {
            try { await checked(job, observation, claim, false, () => {}); }
            catch (changed) { reason = changed instanceof Wait ? changed.reason : "binding_changed"; }
          }
          if (!reason) {
            try {
              await checked(job, observation, claim, false, () => registry.finishExecution(claim!, head(registry), "failed",
                phase === "producer" ? "producer_failed" : "verification_failed"));
              report.failed++; finished = true;
            } catch (changed) { reason = changed instanceof Wait ? changed.reason : "binding_changed"; }
          }
          if (reason) {
            const code = ["stage_away", "stopped", "hours_closed", "deadline"].includes(reason) ? reason : "binding_changed";
            registry.finishExecution(claim, head(registry), "interrupted", code as "binding_changed");
            report.interrupted++; wait(reason);
          }
        }
        publishExecutions(agent(), registry);
      }
      if (!finished) break;
      await poll();
      if (signal?.aborted || registry.off()) break;
      allTaken.push(...takeWhatFits(agent(), registry, executing).taken); // Report jobs placed into freed capacity too.
    }
    return { round: { ...round, taken: allTaken, left: round.left.filter(row => !allTaken.some(job => job.ref === row.ref)) }, execution: report, delivery };
  } finally { observations.clear(); }
}
