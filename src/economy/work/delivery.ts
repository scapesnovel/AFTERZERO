/** What goes back for a finished job, and whether it may go out at this moment (E4e). One package, made of the checked result and nothing
 * else. Nothing is sent from here: sending.ts sends right where a look says clear, and notes that first (E4f). */
import { createHash } from "node:crypto";
import type { Candidate } from "../cleanup.js";
import { storedZip } from "../package.js";
import { isShopInput } from "../shop-orders.js";
import type { Evidence } from "../verify.js";
import { PACKAGE_BYTES, KEEP_MS, type WithdrawReason } from "./delivery-records.js";
import type { Waiting, WorkRegistry } from "./protected-store.js";
import type { WorkFacts } from "./request.js";
import { factsFor, refSha256, rulesSha256, whyNot, type SourceRules } from "./rules.js";
import type { Listed, SourceRequest } from "./source.js";
import { sha256 } from "./store.js";

export interface Package { readonly archive: Buffer; readonly sha256: string; readonly bytes: number }
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const number = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, ",");
const line = (name: string, value: string) => `  ${name.padEnd(36)}${value.padStart(14)}\n`;

/** Fixed words and the numbers of the separate check. No word of an ad or of a model. It says what did the work (constitution, law III). */
const readme = (source: string, e: Evidence, kind: WorkFacts["kind"]) => `${kind === "synthetic" ? "PRETEND JOB. There is no customer, and nothing was earned.\n\n" : ""}\
AFTERZERO cleaned your order file. AFTERZERO is an autonomous program. No person
did this work or looked at it. A second program, written separately, checked
every row and every total below against your file.

YOUR FILE
${line("rows", number(e.records))}  SHA-256 ${digest(source)}

cleaned.csv: the rows to use
${line("rows", number(e.kept))}${line("orders", number(e.orders))}${line("units", number(e.units))}\
${line("units times price, USD", `${number(Math.floor(e.valueCents / 100))}.${String(e.valueCents % 100).padStart(2, "0")}`)}
exceptions.csv: the rows set aside, none of them is in cleaned.csv
${line("contradict another row", number(e.conflicts))}${line("have a field that cannot be read", number(e.invalid))}${line("repeat a row that was kept", number(e.duplicates))}
accounting.csv: what became of each row of your file, in its order

WHAT TO DO
Rows that contradict each other share an order number and a line number. They
stand together under one group_first. Settle them from your own records. One
wrong row holds its whole group.
A row with a field that cannot be read names it in review_fields and shows it in
source_values. Correct it in your file.
Repeats are listed so that you can see them. Do not add them again.

RULES
Edges are trimmed, order numbers and SKUs are in capitals, spaces in descriptions
are single, regions are spelled North, South, East or West. Dates are read as
2024-02-29 or 29 Feb 2024 and as nothing else. Line numbers and units are whole
numbers above zero. Prices are in USD with at most two decimals. Nothing is
guessed or rounded. If rows agree in every field after this, the first is kept.
No cell in these files starts with a sign that a spreadsheet would run.

FILES
CSV in ASCII with commas, double quotes and CRLF. Import every column as text to
keep dates and zeros as they are. source_record counts the rows of your file,
clean_record those of cleaned.csv, both from 1 without the header.
SHA256SUMS covers the other files. To check them: sha256sum -c SHA256SUMS
`;

/** The same for a file as shops have them. `source` is the customer's file after his choice: his columns, in the tool's order. */
function shopReadme(source: string, e: Evidence, kind: WorkFacts["kind"]): string {
  const [, dates, decimal, currency] = /^\S+ dates=(\w+) decimal=(\w+) currency=(\w+)/.exec(source)!, lines = /^[^\n]*\n[^\n]*\bline_no\b/.test(source);
  const money = `${number(Math.floor(e.valueCents / 100))}.${String(e.valueCents % 100).padStart(2, "0")}`;
  return `${kind === "synthetic" ? "PRETEND JOB. There is no customer, and nothing was earned.\n\n" : ""}\
AFTERZERO cleaned your order file. AFTERZERO is an autonomous program. No person
did this work or looked at it. A second program, written separately, checked
every row and every total below against your file.

YOUR FILE, with the columns you named
${line("rows", number(e.records))}  SHA-256 ${digest(source)}

cleaned.csv: the rows to use
${line("rows", number(e.kept))}${line("orders", number(e.orders))}${line("units", number(e.units))}\
${line(`units times price${currency === "none" ? "" : `, ${currency}`}`, money)}
exceptions.csv: the rows set aside, none of them is in cleaned.csv
${line("contradict another row", number(e.conflicts))}${line("have a field that cannot be read", number(e.invalid))}${line("repeat a row that was kept", number(e.duplicates))}
accounting.csv: what became of each row of your file, in its order

WHAT TO DO
${lines ? `Rows that contradict each other share an order number and a line number.` : `Rows that contradict each other are the same item in the same order, with
different values.`} They stand together under one group_first. Settle them from
your own records. One wrong row holds its whole group.
A row with a field that cannot be read names it in review_fields and shows it in
source_values. Correct it in your file.
${lines ? `Repeats are listed so that you can see them. Do not add them again.` : `PLEASE CHECK THE REPEATS. Your file has no line numbers. A repeated row can be a
copy, or the same item bought twice in one order. The program cannot know which.
It took the repeats out and listed them. Put back those that were real.`}

RULES
You said: dates such as 03/11/2026 are ${dates === "dmy" ? "day first" : dates === "mdy" ? "month first" : "not stated, so they were set aside"}; the decimal sign is a
${decimal}; the currency is ${currency === "none" ? "not stated" : currency}.
Edges are trimmed and spaces are single. Order numbers and SKUs are in capitals.
Names and regions stay as you wrote them. Dates are written as 2026-03-11, the
day as it stands in your file, without the time. Prices have a point and two
decimals and no currency sign. An empty date or region was filled from another
row of the same order if all its rows agree. Nothing is guessed or rounded. If
rows agree in every field after this, the first is kept.
No cell in these files starts with a sign that a spreadsheet would run.

FILES
CSV in UTF-8 with commas, double quotes and CRLF. Import every column as text to
keep dates and zeros as they are. source_record counts the rows of your file,
clean_record those of cleaned.csv, both from 1 without the header.
SHA256SUMS covers the other files. To check them: sha256sum -c SHA256SUMS
`;
}

/** The same result always gives the same bytes. */
export function packageOf(result: string, kind: WorkFacts["kind"]): Package {
  const { source, candidate, evidence } = JSON.parse(result) as { source: string; candidate: Candidate; evidence: Evidence };
  const files: Record<string, string> = {
    "README.txt": (isShopInput(source) ? shopReadme : readme)(source, evidence, kind), "cleaned.csv": candidate.cleaned, "exceptions.csv": candidate.exceptions, "accounting.csv": candidate.accounting,
  };
  files.SHA256SUMS = Object.entries(files).map(([name, text]) => `${digest(text)}  ${name}\n`).join("");
  const archive = storedZip(files, PACKAGE_BYTES);
  return { archive, sha256: digest(archive), bytes: archive.length };
}
/** Every field of an ad as it stood on the page. Any change of any of them is another ad. */
export const adSha256 = (request: SourceRequest): string =>
  sha256(["work-ad-1", ...Object.entries(request).sort(([a], [b]) => a < b ? -1 : 1)]);

/** Counts and codes for the owner's line. `clear` holds for the moment of the look only and is written down nowhere else. */
export interface DeliveryReport { packed: number; clear: number; withdrawn: number; waits: Record<string, number> }
export const nothingDelivered = (): DeliveryReport => ({ packed: 0, clear: 0, withdrawn: 0, waits: {} });

/** The package of a result that was checked for exactly this ad, noted in the registry. The same package again is no step there. */
export function packResult(registry: WorkRegistry, execution: number, request: SourceRequest, kind: WorkFacts["kind"]): Package {
  const made = packageOf(registry.result(execution), kind);
  registry.pack(execution, adSha256(request), made);
  return made;
}

/** The oldest look that may let a package out. No question to a model lies between, so this covers only a slow machine or a clock that jumped. */
export const LOOK_MAX_AGE_MS = 60_000;
export type Hold = "off" | "hours" | "limits" | "cancelled" | "sending" | "too_late" | "old_look" | "before_done" | "not_seen" | "not_packed" | "closed" | "changed" | "duplicate";
/** What keeps the package of a finished job from going out now, or null. `found` is every ad with its number on the page that just came; one
 * that is there twice must be right both times. `same` says whether an ad is still what the job was done for. Nothing is asked and
 * nothing is written. */
export function hold(registry: WorkRegistry, { job, doneMs, packed, sending }: Waiting, rules: SourceRules, found: readonly Listed[], receivedMs: number,
  same: (listed: Listed) => boolean): Hold | null {
  const { on, open, limits } = registry.status(), now = Date.now(), today = limits?.policy.sources.find(each => each.source === job.source);
  if (!on) return "off";
  if (!open) return "hours";
  if (job.state !== "completed") return "cancelled";
  if (sending?.state === "sending") return "sending"; // It may be there already. Never again on a guess, and never given up for room.
  if (job.dueMs !== null && now >= job.dueMs) return "too_late";
  if (!today || rulesSha256(today) !== rulesSha256(rules) || whyNot(today, now)) return "limits";
  if (now < receivedMs || now - receivedMs > LOOK_MAX_AGE_MS) return "old_look";
  if (receivedMs <= doneMs) return "before_done";
  if (!found.length) return "not_seen";
  if (found.some(({ request }) => request?.status === "closed")) return "closed";
  if (!found.every(same)) return "changed";
  if (!packed) return "not_packed";
  // The ad is as it was. What the owner allows at its source may not be.
  const { facts } = factsFor(today, found[0], now);
  return facts?.rights === "clear" && facts.ai === "allowed" && facts.access === "ready" && facts.payout === "verified" ? null : "limits";
}
/** A finished job whose package may go out at this moment, with its ad as often as it stands on the page. */
export interface Clear { readonly execution: number; readonly job: Waiting["job"]; readonly request: string; readonly found: readonly Listed[] }
/** The looks of one round over all its pages. A finished job says clear at most once, and so does a request: E4f sends at that moment. */
export class Looks {
  readonly #holds = new Map<number, Hold | null>();
  /** The request of each result that was clear. */
  readonly #cleared = new Set<string>();
  /** Results whose ad now says something else, with that ad. */
  readonly #gone = new Map<number, string>();
  /** `sameJob`: whether AFTERZERO would take this ad for the very job it did, by the limits of that time. A change that means nothing to the
   * job, such as a payout that is now said to be ready, is no change. */
  constructor(private readonly registry: WorkRegistry, private readonly report: DeliveryReport, private readonly sameJob: (listed: Listed, job: Waiting["job"], receivedMs: number) => boolean) {}
  /** Returns what may go out now. */
  page(rules: SourceRules, page: readonly Listed[], receivedMs: number): Clear[] {
    const clear: Clear[] = [];
    for (let each of this.registry.waiting()) {
      const found = page.filter(({ id }) => `${rules.source}:${refSha256(id)}` === each.request), { execution, job } = each;
      if (!found.length || this.#holds.get(execution) === null) continue;
      const same = (listed: Listed) => listed.request !== null && (adSha256(listed.request) === each.packed?.ad_sha256 || this.sameJob(listed, job, receivedMs));
      if (!each.packed && found.every(same)) {
        // A note that was lost is made up for here. One that fails again ends nothing: the next look tries once more.
        try { packResult(this.registry, execution, found[0].request!, this.registry.kindOf(job.source)); this.report.packed++; } catch { /* It says not_packed below. */ }
        each = this.registry.waiting().find(other => other.execution === execution)!;
      }
      const why = hold(this.registry, each, rules, found, receivedMs, same) ?? (this.#cleared.has(each.request!) ? "duplicate" : null);
      this.#holds.set(execution, why);
      if (!why) { this.#cleared.add(each.request!); this.report.clear++; clear.push({ execution, job, request: each.request!, found }); } // Counted at once: it is sent here, also in a round that breaks off later.
      const now = why === "closed" || why === "changed" ? found.find(({ request }) => request && adSha256(request) !== each.packed?.ad_sha256)?.request : null;
      if (now && each.packed) this.#gone.set(execution, adSha256(now));
    }
    return clear;
  }
  /** Finished jobs whose ad was on no page of this round yet. */
  unseen(): Waiting["job"][] { return this.registry.waiting().filter(({ execution }) => !this.#holds.has(execution)).map(({ job }) => job); }
  /** A full store stops new work. After all pages, what nobody wants any more makes room for a new job: a changed ad first, because that is a job of its own,
   * then a closed one, each time the oldest. Nothing that can still go out, and nothing that no page showed. */
  makeRoom(): void {
    const here = new Set(this.registry.waiting().map(({ execution }) => execution)); // A package that has just gone took the other results of its request along.
    for (const kind of ["changed", "closed"] as const) for (const [execution, ad] of [...this.#gone].sort(([a], [b]) => a - b)) {
      if (this.#holds.get(execution) !== kind || !here.has(execution)) continue;
      if (this.registry.room() >= 1) return;
      this.registry.withdraw(execution, "room", ad); this.#gone.delete(execution); this.report.withdrawn++;
    }
  }
  /** What the round says about finished work. `read`: the sources that were read, whatever came of it. */
  finish(read: ReadonlySet<string | null>): void {
    const { limits } = this.registry.status(), now = Date.now(), allowed = new Set(limits?.policy.sources.filter(rules => !whyNot(rules, now)).map(rules => rules.source));
    const holds = this.registry.waiting().flatMap(({ execution, job }): (Hold | null)[] => {
      const why = this.#holds.get(execution);
      // A source that the owner's limits do not allow any more is never read. That is said beside the looks, or always when nothing may be read.
      return why !== undefined ? [why] : read.has(job.source) ? ["not_seen"] : !allowed.has(job.source) && (read.size > 0 || !allowed.size) ? ["limits"] : [];
    });
    for (const why of holds) if (why) this.report.waits[why] = (this.report.waits[why] ?? 0) + 1;
  }
}
/** Results that cannot go out any more are deleted, at every start and first of all in every round, also outside the hours and also when only jobs are
 * taken. The registry checks each reason itself. */
export function withdrawOverdue(registry: WorkRegistry, report: DeliveryReport): void {
  const now = Date.now();
  for (const { execution, doneMs, job, sending } of registry.waiting()) {
    const settled = sending?.state !== "sending"; // One that may be there already is not too late.
    const reason: WithdrawReason | null = job.state === "cancelled" ? "cancelled" : job.dueMs !== null && now >= job.dueMs && settled ? "too_late" : now >= doneMs + KEEP_MS ? "kept_too_long" : null;
    if (reason) { registry.withdraw(execution, reason); report.withdrawn++; }
  }
}
