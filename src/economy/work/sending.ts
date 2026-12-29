/** The way out (E4f.2). A finished package goes back to the source its request came from and nowhere else, right where a look says clear, and never twice:
 * it is noted before it goes, whatever is not certain stays open, and the next read of the source asks what became of it. Only the modes `deliver` and
 * `deliver-once` make one of these. Nobody is asked, and nothing is paid here. */
import { hold, packageOf, type Clear, type Hold, type Package } from "./delivery.js";
import { ask, outcomeOf, PER_QUESTION, send } from "./deliveries-http.js";
import type { Place, Waiting, WorkRegistry } from "./protected-store.js";
import { rulesSha256, whyNot, type SourceRules } from "./rules.js";
import type { Outcome } from "./sending-records.js";
import { SentFiles } from "./sent-files.js";
import type { WorkSource } from "./source.js";

/** So long a source is asked about a package that it said nothing about. */
const ASK_MS = 90 * 86_400_000;
const COUNTS = ["sent", "delivered", "other_package", "refused", "not_sent", "not_there", "not_received", "duplicate", "open"] as const;
/** Counts and codes for the owner's line. `sent`: may have left this machine in this round. `other_package`: those of `delivered` where the service has an older one.
 * `not_sent` and `not_there`: they go again at a clear look, unless `not_received` says that it was the last try. `duplicate`: other finished results of a request, deleted when
 * its package went. `open`: nobody has said yet what became of them. */
export type SendingReport = Record<typeof COUNTS[number], number> & { waits: Record<string, number> };
export const nothingSent = (): SendingReport => ({ ...Object.fromEntries(COUNTS.map(name => [name, 0])) as Record<typeof COUNTS[number], number>, waits: {} });

/** Whether something happened to a package. What only waits is said once and when it changes. */
export const happened = ({ open: _open, waits: _waits, ...counts }: SendingReport): boolean => Object.values(counts).some(count => count > 0);

/** The way out of one round. */
export class Outbox {
  readonly #files: SentFiles;
  /** Each source that was asked in this round, with what keeps packages from going there now. */
  readonly #asked = new Map<string, "no_service" | "no_answer" | null>();
  constructor(private readonly registry: WorkRegistry, place: Place, readonly report: SendingReport, private readonly signal?: AbortSignal) { this.#files = new SentFiles(place); }

  /** Whether this source answered in this round what became of its packages. One that cannot takes no packages, so no new work is taken there. */
  serves(source: string): boolean { const why = this.#asked.get(source); return why !== undefined && why !== "no_service"; }

  /** The question, once in a read, before anything is sent there and also when nothing is open. Returns how long the source wants to be left alone. */
  async ask(rules: SourceRules, source: WorkSource): Promise<number> {
    if (this.#asked.has(rules.source)) return 0; // A round reads each source once.
    const open = this.registry.ways().filter(each => each.state === "sending" && each.recipient.startsWith(`${rules.source}:`) && Date.now() - each.at_ms < ASK_MS).slice(0, PER_QUESTION);
    const sent = new Map(open.map(each => [this.registry.key(each.recipient), each]));
    const { said, waitMs } = await ask(source, [...sent.keys()], () => this.#may(rules), this.signal);
    this.#asked.set(rules.source, said ? null : "no_service");
    for (const word of said ?? []) {
      const { execution, ...noted } = sent.get(word.key)!, outcome = outcomeOf(word, noted);
      if (outcome) this.#settle(execution, outcome); // Otherwise it was not about this package. That one stays open, and the others go on.
    }
    if (said?.length) this.#files.sweep(this.registry);
    return waitMs;
  }
  /** Sends what a look has just let out, one after the other: first what was tried least, so that one package a service cannot take holds up no other, then the
   * nearest deadline. After anything but a receipt or a refusal nothing more goes there in this read. */
  async send(rules: SourceRules, clear: readonly Clear[], receivedMs: number, source: WorkSource): Promise<number> {
    const { registry, report } = this, tries = new Map<number, number>();
    if (clear.length > 1) for (const { execution, state, reason } of registry.sendings()) {
      tries.set(execution, (tries.get(execution) ?? 0) + (state === "sending" ? 1 : reason === "not_sent" ? -1 : 0));
    }
    const tried = ({ execution }: Clear) => tries.get(execution) ?? 0, wait = (why: string) => { report.waits[why] = (report.waits[why] ?? 0) + 1; };
    let waitMs = 0;
    for (const { execution, request, found } of this.signal?.aborted ? [] : [...clear].sort((a, b) => tried(a) - tried(b) || (a.job.dueMs ?? Infinity) - (b.job.dueMs ?? Infinity) || a.execution - b.execution)) {
      const closed = this.#asked.get(rules.source), each = registry.waiting().find(other => other.execution === execution);
      /** Everything that the look asked, once more. */
      const inTheWay = (now: Waiting): Hold | null => hold(registry, now, rules, found, receivedMs, () => true);
      const why = closed === null ? each ? inTheWay(each) : "cancelled" : closed ?? "no_service";
      if (why || !each) { wait(why ?? "cancelled"); continue; }
      const key = registry.key(request), parcel = this.#parcel(each, key);
      if (!parcel) { wait("no_file"); continue; }
      // Noted before it goes. From here on it counts as on its way, whatever happens to this program.
      const twins = registry.waiting().filter(other => other.request === request).length - 1;
      try { registry.startSending(execution, parcel); } catch { wait("not_noted"); continue; }
      report.duplicate += twins;
      const { left, withheld, said, waitMs: asks } = await send(source, { key, request: found[0].id, archive: parcel.archive, sha256: parcel.sha256 }, () => inTheWay({ ...each, sending: null }) === null, this.signal);
      waitMs = Math.max(waitMs, asks);
      if (left) report.sent++;
      const outcome = !left ? { state: "absent", reason: "not_sent" } as const : said && outcomeOf(said, { recipient: request, package_sha256: parcel.sha256, package_bytes: parcel.bytes });
      if (outcome) this.#settle(execution, outcome);
      if (outcome?.state === "refused") this.#files.sweep(registry);
      if (!withheld && (!left || !outcome)) this.#asked.set(rules.source, "no_answer");
      if (this.signal?.aborted) break; // The program ends. Nothing more is noted for a call that would not be made.
    }
    return waitMs;
  }
  /** At the end of a round: how many packages nobody has said anything about, if this round could ask at all. */
  finish(): void { if (this.worked) this.report.open = this.registry.ways().filter(each => each.state === "sending").length; }
  /** Whether a source was asked in this round. */
  get worked(): boolean { return this.#asked.size > 0; }

  /** Whether this source may be called now, by the same rules as its pages. */
  #may(rules: SourceRules): boolean {
    const { on, open, limits } = this.registry.status(), today = limits?.policy.sources.find(each => each.source === rules.source);
    return on && open && today !== undefined && rulesSha256(today) === rulesSha256(rules) && whyNot(today, Date.now()) === null;
  }
  /** The bytes that go out, in their file before they are noted. For the first try the package is built again from the result, and one that this program makes differently by now is
   * noted first. After that its bytes never change: the same file goes again, or one built again that has the noted digest. Null when there is neither. */
  #parcel({ execution, packed, sending }: Waiting, key: string): Package | null {
    try {
      const { package_sha256: noted, ad_sha256: ad } = packed!, kept = sending ? this.#files.read(key, noted!) : null;
      if (kept) return { archive: kept, sha256: noted!, bytes: kept.length };
      const made = packageOf(this.registry.result(execution), "synthetic");
      if (made.sha256 !== noted) { if (sending) return null; this.registry.pack(execution, ad!, made); }
      this.#files.write(key, made.archive);
      return made;
    } catch { return null; } // A full disk, for example. The next look tries again.
  }
  #settle(execution: number, outcome: Outcome): void {
    const { registry, report } = this, here = () => registry.waiting().some(each => each.execution === execution), was = here();
    registry.settleSending(execution, outcome);
    if (outcome.state === "absent") { report[outcome.reason]++; if (was && !here()) report.not_received++; }
    else if (outcome.state === "delivered") { report.delivered++; if (outcome.reason) report.other_package++; }
    else if (outcome.state === "refused") report.refused++;
  }
}
