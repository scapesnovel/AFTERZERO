/** One read of a source the owner approved (E4b): the only place where paid requests come in by themselves. It records what it finds
 * and decides again; it accepts, does, sends and pays nothing by itself. Only the private work program leads here (service.ts), and its hooks may send. */
import type Database from "better-sqlite3";
import { COUNTS, endRead, isNewest, startRead, type Counts, type EarlyEnd, type NotNow } from "./reads.js";
import type { WorkFacts } from "./request.js";
import { factsFor, parseRules, placeSha256, rulesSha256, whyNot, type SourceRules } from "./rules.js";
import { WorkSource, type Listed } from "./source.js";
import { decideOpen, inside, recordPage, type Found } from "./store.js";

/** What AFTERZERO makes of a listed job whose words nobody has reviewed (judge.ts), or null when it stays as code found it. `later`: it could
 * not be tried at this moment, and nothing on record is out of date, so the page goes on without it. */
export type Judge = (rules: SourceRules, listed: Listed, facts: WorkFacts | null) => Promise<((facts: WorkFacts) => WorkFacts) | null | "later">;

/** Only a private execute round supplies these. */
export interface PageHooks {
  /** The page as soon as it has passed its checks, before a model is asked anything about it. Those questions can take half an hour. `moreMs`: when
   * another page of this source may come at the earliest, which is now if this read goes on. What is finished may go back to `source` here, so this is waited for. It gives how
   * many milliseconds the source then asked to be left alone. */
  readonly arrived: (rules: SourceRules, page: readonly Listed[], receivedMs: number, moreMs: number, source: WorkSource) => Promise<number>;
  /** Each ad of a page once it is on record. `nextMs`: when this source may be read again at the earliest. */
  readonly observe: (rules: SourceRules, listed: Listed, receivedMs: number, nextMs: number) => void;
}

export interface ReadReport {
  readonly source: string | null;
  /** Its number in the log, or null when nothing was started and nothing sent. */
  readonly read: number | null;
  /** `complete` only when the last page was read and no request had to wait. `superseded`: a newer read took over. */
  readonly end: "complete" | "superseded" | EarlyEnd | "no_rules" | NonNullable<ReturnType<typeof whyNot>> | NotNow["refused"];
  readonly counts: Counts;
  /** After the decisions of this read; null when it made none. */
  readonly open: number | null;
  readonly ready: number | null;
  /** The source may not be read before this time. */
  readonly nextMs: number | null;
}

/** `rules` gives what the owner approves at that moment, or nothing. It is asked again before every page and every write, so that
 * a rule taken back counts at once. Stopping sends nothing more and drops the page on its way. `judge` reads the words of a page while they
 * are here; they go no further. `order` says whose turn comes first there. */
export async function readSource(db: Database.Database, rules: () => unknown, signal?: AbortSignal, judge?: Judge,
  order: (page: readonly Listed[]) => readonly Listed[] = page => page, hooks?: PageHooks): Promise<ReadReport> {
  const counts = Object.fromEntries(COUNTS.map(name => [name, 0])) as Counts;
  const report = (source: string | null, read: number | null, end: ReadReport["end"], nextMs: number | null = null,
    decided: { open: number; ready: number } | null = null): ReadReport =>
    ({ source, read, end, counts, open: decided?.open ?? null, ready: decided?.ready ?? null, nextMs });

  const given = rules();
  if (given === undefined || given === null) return report(null, null, "no_rules");
  const approved = parseRules(given), { source: code } = approved, digest = rulesSha256(approved);
  if (signal?.aborted) return report(code, null, "stopped");
  const source = new WorkSource(approved.origin);
  const read = inside(db, true, (owner, now) => {
    const refused = whyNot(approved, now);
    return refused ? { refused, nextMs: null } : startRead(db, owner, now, {
      source: code, placeSha256: placeSha256(approved), rulesSha256: digest, everyMinutes: approved.everyMinutes,
    });
  });
  if ("refused" in read) return report(code, null, read.refused, read.nextMs);

  /** What keeps this read from going on. Rules that changed count for the next read, not for half of this one. */
  const inTheWay = (): "stopped" | "clock" | "rules" | "superseded" | null => {
    let allowed = false;
    try {
      const current = parseRules(rules());
      allowed = rulesSha256(current) === digest && whyNot(current, Date.now()) === null;
    } catch { /* Rules that cannot be read allow nothing. */ }
    // Asking for the rules can run the owner's code, so everything else is looked at after it.
    if (signal?.aborted) return "stopped";
    if (Date.now() < read.atMs) return "clock";
    if (!allowed) return "rules";
    return inside(db, false, () => isNewest(db, read)) ? null : "superseded";
  };
  const asked = new Set<string>();
  let cursor: string | null = null, end: EarlyEnd | "superseded" | null = null, limit: "day_limit" | "places_full" | null = null, waitMs = 0;
  for (;;) {
    const page = await source.page(cursor, () => (end = inTheWay()) === null, signal);
    if (page.kind === "withheld") break; // `end` says why.
    if (page.kind === "stopped") { end = "stopped"; break; }
    if (page.kind === "failed") { end = page.reason; waitMs = Math.max(waitMs, page.waitMs); break; }
    if (page.next !== null && asked.has(page.next)) { end = "repeated_cursor"; break; }
    if ((end = inTheWay())) break;
    const seenMs = Date.now(), moreMs = page.next === null || counts.pages + 1 >= approved.pages ? read.nextMs : seenMs;
    if (hooks) waitMs = Math.max(waitMs, await hooks.arrived(approved, page.requests, seenMs, moreMs, source));
    const facts = new Map(page.requests.map(each => [each, factsFor(approved, each, seenMs)])), judged = new Map<Listed, Awaited<ReturnType<Judge>>>();
    if (judge) for (const each of order(page.requests)) judged.set(each, await judge(approved, each, facts.get(each)!.facts));
    const found = [...facts].flatMap(([each, { sourceRefSha256, facts: code }]): Found[] => {
      const made = judged.get(each) ?? null;
      return made === "later" ? [] : [{ sourceRefSha256, facts: code && made ? made(code) : code }];
    });
    if ((judge || hooks) && (end = inTheWay())) break; // Judging and sending take time. What changed meanwhile counts.
    const recorded = inside(db, true, (owner, now) => isNewest(db, read) ? recordPage(db, owner, now, code, found, approved.newPerDay) : null);
    if (!recorded) { end = "superseded"; break; }
    if (hooks) for (const each of page.requests) hooks.observe(approved, each, seenMs, read.nextMs);
    counts.pages++;
    for (const [name, count] of Object.entries(recorded.counts)) counts[name as keyof Counts] += count;
    limit ??= recorded.limit; // New requests wait. Those on record further down still count.
    if (page.next === null) break;
    if (counts.pages >= approved.pages) { end = limit ?? "page_limit"; break; }
    asked.add(cursor = page.next);
  }
  if (end === "superseded") return report(code, read.sequence, end);
  const reason = end ?? limit;
  return inside(db, true, (owner, now) => {
    if (!isNewest(db, read)) return report(code, read.sequence, "superseded");
    const decided = decideOpen(db, owner, now);
    return report(code, read.sequence, reason ?? "complete", endRead(db, owner, now, read, reason, counts, waitMs), decided);
  });
}
