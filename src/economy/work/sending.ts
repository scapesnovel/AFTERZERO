/** The way out (E4f.2). A finished package goes back to the source its request came from and nowhere else, right where a look says clear, and never twice:
 * it is noted before it goes, whatever is not certain stays open, and the next read of the source asks what became of it. Only the modes `deliver` and
 * `deliver-once` make one of these. Nobody is asked, and nothing is paid here.
 * What comes after a receipt is asked in the same question: the customer's answer, and the transfer that he says has paid (E4f.3). */
import { hold, packageOf, type Clear, type Hold, type Package } from "./delivery.js";
import { ask, outcomeOf, PER_QUESTION, send, type Said } from "./deliveries-http.js";
import { LASTING, PaymentNode, type Income, type Unpaid } from "./payment.js";
import type { Arrived, Place, Waiting, WorkRegistry } from "./protected-store.js";
import { rulesSha256, whyNot, type SourceRules } from "./rules.js";
import type { Outcome, Sending } from "./sending-records.js";
import { SentFiles } from "./sent-files.js";
import type { WorkSource } from "./source.js";
import { sha256 } from "./store.js";

/** So long a source is asked about a package that it said nothing about. */
const ASK_MS = 90 * 86_400_000;
/** So many places of a question are kept for packages that have arrived, however many are open. */
const FOR_ARRIVED = 10;
const COUNTS = ["sent", "delivered", "other_package", "refused", "not_sent", "not_there", "not_received", "duplicate", "accepted", "rejected", "paid", "open"] as const;
/** Counts and codes for the owner's line. `sent`: may have left this machine in this round. `other_package`: those of `delivered` where the service has an older one.
 * `not_sent` and `not_there`: they go again at a clear look, unless `not_received` says that it was the last try. `duplicate`: other finished results of a request, deleted when
 * its package went. `accepted` and `rejected`: the customer's first answer. `paid`: the program found the transfer itself. `open`: nobody has said yet what became of them. `unpaid`: the payments
 * that a service named and that do not count, by what is wrong with them. */
export type SendingReport = Record<typeof COUNTS[number], number> & { waits: Record<string, number>; unpaid: Record<string, number> };
export const nothingSent = (): SendingReport => ({ ...Object.fromEntries(COUNTS.map(name => [name, 0])) as Record<typeof COUNTS[number], number>, waits: {}, unpaid: {} });

/** Whether something happened to a package. What only waits is said once and when it changes. */
export const happened = ({ open: _open, waits: _waits, unpaid: _unpaid, ...counts }: SendingReport): boolean => Object.values(counts).some(count => count > 0);

/** What is still to come of the packages that went out. One of these lives as long as the program. It remembers which one it asked about when, and what was wrong with a payment. A new start knows
 * nothing of that and asks again. */
export class FollowUp {
  readonly asked = new Map<number, number>(); readonly found = new Map<number, { readonly payment: string; readonly code: Unpaid }>();
  /** `income`: null when the owner has named no wallet. Then nothing is ever called paid. */
  constructor(readonly income: Income | null) {}
  /** Those that lack an answer or a payment, for 90 days, in turn. What is neither among them nor among the `open` ones, which nobody has said anything about yet, is forgotten. */
  due(arrived: readonly Arrived[], open: readonly Sending[] = []): readonly Arrived[] {
    const due = arrived.filter(each => Date.now() - each.at_ms < ASK_MS && (each.answer === null || each.paid === null)), left = new Set([...open, ...due].map(each => each.execution));
    for (const known of [this.asked, this.found]) for (const execution of known.keys()) if (!left.has(execution)) known.delete(execution);
    return this.turns(due);
  }
  /** Asked longest ago first. After a start chance decides, so that a program that is started for each round forgets nobody either. */
  turns<T extends Sending>(all: readonly T[]): T[] {
    return all.map(each => ({ each, last: this.asked.get(each.execution) ?? 0, chance: Math.random() })).sort((a, b) => a.last - b.last || a.chance - b.chance).map(({ each }) => each);
  }
}

/** The way out of one round. */
export class Outbox {
  readonly #files: SentFiles;
  /** Each source that was asked in this round, with what keeps packages from going there now. */
  readonly #asked = new Map<string, "no_service" | "no_answer" | null>();
  /** The payments that were named in this round. */
  readonly #named: { readonly execution: number; readonly payment: string; readonly same: boolean }[] = [];
  /** Without `after` it only asks about packages that nobody has said anything about yet. */
  constructor(private readonly registry: WorkRegistry, place: Place, readonly report: SendingReport, private readonly signal?: AbortSignal, private readonly after?: FollowUp) { this.#files = new SentFiles(place); }

  /** Whether this source answered in this round what became of its packages. One that cannot takes no packages, so no new work is taken there. */
  serves(source: string): boolean { const why = this.#asked.get(source); return why !== undefined && why !== "no_service"; }

  /** The question, once in a read, before anything is sent there and also when nothing is open. Returns how long the source wants to be left alone. */
  async ask(rules: SourceRules, source: WorkSource): Promise<number> {
    if (this.#asked.has(rules.source)) return 0; // A round reads each source once.
    const { registry, after } = this, there = ({ recipient }: Sending) => recipient.startsWith(`${rules.source}:`);
    const all = registry.ways().filter(each => each.state === "sending" && Date.now() - each.at_ms < ASK_MS), open = all.filter(there), arrived = after?.due(registry.arrived(), all).filter(there) ?? [];
    // Open ones first. Many stay open only where a service says nothing that fits them. Then they take turns, and they leave some places to what has arrived, so that they hold up nothing else there.
    const turn = new Set(after?.turns(open).slice(0, PER_QUESTION - Math.min(arrived.length, FOR_ARRIVED)) ?? open);
    const sent = new Map([...open.filter(each => turn.has(each)), ...arrived].slice(0, PER_QUESTION).map(each => [registry.key(each.recipient), each]));
    for (const { execution } of sent.values()) after?.asked.set(execution, Date.now());
    const { said, waitMs } = await ask(source, [...sent.keys()], () => this.#may(rules), this.signal);
    this.#asked.set(rules.source, said ? null : "no_service");
    for (const word of said ?? []) {
      const { execution, ...noted } = sent.get(word.key)!, outcome = noted.state === "sending" ? outcomeOf(word, noted) : null;
      if (outcome) this.#settle(execution, outcome); // Otherwise it was not about this package. That one stays open, and the others go on.
    }
    if (said?.length) this.#files.sweep(registry);
    if (said?.length && after) this.#hear(said, sent);
    return waitMs;
  }
  /** What the service says of packages that have arrived. The first receipt stays, and so does the first answer. A named payment is looked at later, when nothing waits for it. */
  #hear(said: readonly Said[], sent: ReadonlyMap<string, Sending>): void {
    const { registry, report } = this, arrived = new Map(registry.arrived().map(each => [each.execution, each]));
    for (const word of said) {
      const each = arrived.get(sent.get(word.key)!.execution), outcome = each && outcomeOf(word, each);
      if (!each) continue;
      if (word.state !== "received" || outcome?.state !== "delivered") { this.after?.found.delete(each.execution); continue; } // So it names no payment for this package any more.
      const same = outcome.receipt_sha256 === each.receipt_sha256, { answer, payment } = word;
      if (same && answer && !each.answer) { registry.settleSending(each.execution, { state: answer, receipt_sha256: sha256(["work-answer-1", word.key, outcome.receipt_sha256, answer]) }); report[answer]++; }
      if (!payment) this.after?.found.delete(each.execution); else if (!each.paid) this.#named.push({ execution: each.execution, payment, same });
    }
  }
  /** Looks at the payments that were named in this round. At the end of it, so that a slow node holds up no package and no job. */
  async payments(): Promise<void> {
    const { registry, report, after, signal } = this; if (!after || !this.worked) return;
    const arrived = new Map(registry.arrived().map(each => [each.execution, each])), used = new Set([...arrived.values()].map(each => each.paid)), { income } = after;
    // A source is no witness for its own payment. This machine has two addresses for itself, so the port tells who is there.
    const port = (origin?: string) => origin?.split(":").at(-1), own = registry.status().limits?.policy.sources.some(each => port(each.origin) === port(income?.node));
    const node = income && new PaymentNode(income, () => !own && registry.off() === null, signal);
    for (const { execution, payment, same } of this.#named.splice(0)) {
      const { payer, netCents: cents, at_ms: afterMs } = arrived.get(execution)!, before = after.found.get(execution);
      const code: Unpaid | null = !same ? "other_receipt" : !node ? "no_wallet" : payer === null ? "no_payer" : used.has(payment) ? "used"
        : before?.payment === payment && LASTING.has(before.code) ? before.code : await node.unpaid(payment, { payer, cents, afterMs });
      if (signal?.aborted) return; // The program ends. What it did not get to is asked again after the next start.
      if (code) { after.found.set(execution, { payment, code }); continue; }
      registry.settleSending(execution, { state: "paid", payer: payer!, cents, payment }); report.paid++; used.add(payment); after.found.delete(execution);
    }
    for (const { code } of after.found.values()) report.unpaid[code] = (report.unpaid[code] ?? 0) + 1;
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
      if (outcome) this.#files.sweep(registry); // After a refusal and after the last try the file has no use any more.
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
  #parcel({ execution, job, packed, sending }: Waiting, key: string): Package | null {
    try {
      const { package_sha256: noted, ad_sha256: ad } = packed!, kept = sending ? this.#files.read(key, noted!) : null;
      if (kept) return { archive: kept, sha256: noted!, bytes: kept.length };
      const made = packageOf(this.registry.result(execution), this.registry.kindOf(job.source));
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
