/**
 * Trusted service, outside the model process/tools. Reuses the real Base USDC kernel.
 * The model's DB is a public projection only: it cannot attest nonce, settlement,
 * policy, trust or allowance. A second, private derived chain view is read from the
 * owner's node. All recoverable signed bytes/budgets/notices live in AutomaticStore.
 */
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { getAddress, type PrivateKeyAccount } from "viem";
import { postEntry } from "../ledger/ledger.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { ProposalError } from "../proposals/store.js";
import { AutomaticPaymentError, ROLLING_DAY_MS, automaticRefusal, type CanonicalObligation } from "./auto-policy.js";
import { AutomaticStore, type AutomaticRelease } from "./auto-store.js";
import { NodeError, readBlock, readHead, whole, type BaseNode } from "./node.js";
import { RESERVED_REASON, UNITS_PER_CENT, readPayment, type WalletPayment } from "./payments.js";
import { readOwnWallet, recordOwnWallet } from "./record.js";
import { BASE, readSigned, requirePayment } from "./release.js";
import { checkSigned, preparePaymentSignature } from "./send.js";
import { syncWallet } from "./sync.js";

/** A payment by hand to the same recipient for the same whole-cent amount within this window holds an
 * automatic bill for the owner, and the reverse refuses manual pay (release.ts). A stated choice. */
export const DUPLICATE_WINDOW_MS = 30 * ROLLING_DAY_MS;
export const AUTOMATIC_REASON = `${RESERVED_REASON} `;
/** The agent's database is held by another writer just now. */
function busy(error: unknown): boolean {
  return String((error as { code?: unknown } | null)?.code ?? "").startsWith("SQLITE_BUSY");
}
type Boundary = "reserved" | "before_signing" | "after_signature" | "protected_commit" | "private_projection" | "shared_projection" | "before_broadcast" | "after_broadcast";
export class AutomaticReleaser {
  readonly #store: AutomaticStore;
  readonly #shared: Database.Database;
  readonly #chain: AutomatonDatabase;
  readonly #account: PrivateKeyAccount;
  readonly #node: BaseNode;
  /** Fixture crash hook is local code, never configurable through a model/CLI input. */
  readonly #at: (boundary: Boundary) => void;
  constructor(store: AutomaticStore, shared: Database.Database, account: PrivateKeyAccount, node: BaseNode,
    at: (boundary: Boundary) => void = () => {}) {
    this.#store = store; this.#shared = shared; this.#account = account; this.#node = node; this.#at = at;
    const binding = store.binding(), wallet = readOwnWallet(shared);
    if (!wallet || wallet.testedMs === null || getAddress(binding.wallet) !== account.address ||
        wallet.address !== binding.wallet || wallet.createdMs !== binding.walletCreatedMs) automaticRefusal();
    const file = path.join(store.projectionDirectory(), "chain.db");
    const prior = fs.lstatSync(file, { throwIfNoEntry: false });
    if (prior && (!prior.isFile() || prior.nlink !== 1 || prior.uid !== process.getuid?.() || (prior.mode & 0o077))) automaticRefusal();
    const mask = process.umask(0o077);
    try { this.#chain = createDatabase(file); }
    finally { process.umask(mask); }
    this.#chain.raw.pragma("synchronous = FULL");
    const known = readOwnWallet(this.#chain.raw);
    if (!known) recordOwnWallet(this.#chain.raw, { address: binding.wallet, createdMs: binding.walletCreatedMs, testedMs: wallet.testedMs });
    else if (known.address !== binding.wallet || known.createdMs !== binding.walletCreatedMs || known.testedMs === null) {
      this.#chain.close(); automaticRefusal();
    }
  }
  /** The mirror-row identity. A later projection number is a fresh row after a void or an owner-approved
   * closed row; the closed row itself is never reopened or rewritten. */
  #reason(release: AutomaticRelease): string {
    const base = `${AUTOMATIC_REASON}${this.#store.binding().storeRef}:${release.id}`;
    const projection = this.#store.projectionOf(release.id);
    return projection ? `${base}/${projection}` : base;
  }
  #matches(payment: WalletPayment, release: AutomaticRelease): boolean {
    const facts = release.obligation;
    return payment.to === facts.to && payment.amountCents === facts.amountCents && payment.category === facts.category &&
      payment.settles === null && payment.reason === this.#reason(release) && payment.createdMs === release.createdMs;
  }
  #ensure(db: Database.Database, release: AutomaticRelease, id?: number): WalletPayment {
    return db.transaction(() => {
      const old = id === undefined
        ? db.prepare<[string], { id: number }>("SELECT id FROM wallet_payments WHERE reason=?").get(this.#reason(release))
        : { id };
      const payment = old ? readPayment(db, old.id) : undefined;
      if (payment) {
        if (!this.#matches(payment, release)) automaticRefusal();
        return payment;
      }
      // Mirror rows are not model suggestions: the model's limit of five open suggestions does not apply.
      const assigned = id ?? (db.prepare<[], number>("SELECT coalesce(max(id),0)+1 FROM wallet_payments").pluck().get() ?? 1);
      db.prepare(`INSERT INTO wallet_payments(id,recipient,amount_cents,category,settles,reason,created_ms)
        VALUES(?,?,?,?,NULL,?,?)`).run(assigned, release.obligation.to, release.obligation.amountCents,
        release.obligation.category, this.#reason(release), release.createdMs);
      return requirePayment(db, assigned);
    }).immediate();
  }
  #privateProjection(release: AutomaticRelease): WalletPayment {
    const payment = this.#ensure(this.#chain.raw, release);
    if (release.signed) {
      if (payment.status === "open") {
        // Recovery mirror, NOT a new signing decision. requireReady belongs before
        // the kernel signature; an already-mined nonce must not prevent restoring
        // these exact protected bytes into a lost derived chain view.
        const { nonce, txHash, raw } = release.signed;
        this.#chain.raw.prepare("UPDATE wallet_payments SET nonce=?,tx_hash=?,raw=?,signed_ms=? WHERE id=?")
          .run(nonce, txHash, raw, this.#store.signedAt(release.id), payment.id);
      } else {
        const saved = readSigned(this.#chain.raw, payment.id);
        if (saved.raw !== release.signed.raw || saved.txHash !== release.signed.txHash || saved.nonce !== release.signed.nonce) automaticRefusal();
      }
    } else if (payment.status !== "open") automaticRefusal();
    return requirePayment(this.#chain.raw, payment.id);
  }
  #sharedProjection(release: AutomaticRelease): void {
    if (release.paymentId === null) return automaticRefusal();
    const id = release.paymentId;
    this.#shared.pragma("synchronous = FULL");
    this.#shared.transaction(() => {
      const payment = this.#ensure(this.#shared, release, id);
      if (release.signed) {
        const { nonce, txHash, raw } = release.signed;
        const final = release.state === "confirmed" || release.state === "failed" ? release.state : null;
        if (payment.status !== "open") {
          const known = readSigned(this.#shared, payment.id);
          if (known.raw !== raw || known.txHash !== txHash || known.nonce !== nonce ||
              (payment.status !== "under_way" && payment.status !== final)) automaticRefusal();
        }
        if (payment.status === "open") {
          this.#shared.prepare("UPDATE wallet_payments SET nonce=?,tx_hash=?,raw=?,signed_ms=? WHERE id=?")
            .run(nonce, txHash, raw, this.#store.signedAt(release.id), payment.id);
        }
        if (final === "confirmed") {
          // Copy only independently observed final facts, keeping the existing
          // immutable transfer + book-before-outcome guards unchanged.
          const transfers = this.#chain.raw.prepare<[string], Record<string, unknown>>(
            "SELECT chain_id,tx_hash,log_index,block,block_ms,direction,counterparty,units FROM wallet_transfers WHERE chain_id=8453 AND tx_hash=?").all(txHash);
          if (!transfers.length) automaticRefusal();
          for (const transfer of transfers) {
            const old = this.#shared.prepare("SELECT chain_id,tx_hash,log_index,block,block_ms,direction,counterparty,units FROM wallet_transfers WHERE chain_id=? AND tx_hash=? AND log_index=?")
              .get(transfer.chain_id, transfer.tx_hash, transfer.log_index);
            if (old && JSON.stringify(old) !== JSON.stringify(transfer)) automaticRefusal();
            if (!old) this.#shared.prepare(`INSERT INTO wallet_transfers
              (chain_id,tx_hash,log_index,block,block_ms,direction,counterparty,units)
              VALUES (@chain_id,@tx_hash,@log_index,@block,@block_ms,@direction,@counterparty,@units)`).run(transfer);
          }
          // Never a second expense for one payment: another mirror row of the same transaction already booked.
          if (this.#shared.prepare<[string, number], number>(`SELECT count(*) FROM wallet_payments p JOIN ledger_entries e
              ON e.entity_id='parent' AND e.reference='payment:' || p.id WHERE lower(p.tx_hash)=lower(?) AND p.id<>?`).pluck().get(txHash, payment.id)) automaticRefusal();
          postEntry(this.#shared, { kind: "expense", entityId: "parent", reference: `payment:${payment.id}`,
            amountCents: release.obligation.amountCents, category: release.obligation.category });
        }
        if (final && payment.status !== final) {
          this.#shared.prepare("UPDATE wallet_payments SET outcome=?,decided_ms=? WHERE id=?")
            .run(final, release.chargedMs, payment.id);
        }
      } else if (payment.status !== "open") automaticRefusal();
    }).immediate();
  }
  /** A cancelled bill's unsigned mirror rows are closed, so they stop holding back a payment by hand. */
  #closeCancelledMirrors(): void {
    const base = `${AUTOMATIC_REASON}${this.#store.binding().storeRef}:`;
    for (const release of this.#store.releases()) {
      if (release.state !== "cancelled") continue;
      this.#shared.prepare(`UPDATE wallet_payments SET outcome='rejected', decided_ms=max(?, created_ms)
        WHERE outcome IS NULL AND signed_ms IS NULL AND (reason=? OR reason LIKE ?)`)
        .run(Date.now(), `${base}${release.id}`, `${base}${release.id}/%`);
    }
  }
  /** Strict: any mirror conflict throws. The service tick uses the resilient form (AP1f.3). */
  async sync(): Promise<void> { return this.#sync(false); }
  /** Whether the agent's mirror row of this signed payment can still be its mirror: absent (it is written
   * again), or the same identity, not void or closed, and the same signed bytes if any. A signed payment whose
   * mirror id was taken by another release (F10) has none and needs a fresh one. */
  #mirrorUsable(release: AutomaticRelease): boolean {
    if (!release.signed) return true;
    if (release.paymentId === null) return false;
    try {
      const row = readPayment(this.#shared, release.paymentId);
      // A lost row comes back under its own id only as the next number; the agent's records allow no gap.
      if (!row) return release.paymentId === (this.#shared.prepare<[], number>("SELECT coalesce(max(id), 0) + 1 FROM wallet_payments").pluck().get() ?? 1);
      if (!this.#matches(row, release) || row.status === "void" || row.status === "rejected") return false;
      if (row.status === "open") return true;
      const known = readSigned(this.#shared, row.id);
      return known.raw === release.signed.raw && known.txHash === release.signed.txHash && known.nonce === release.signed.nonce;
    } catch { return false; }
  }
  /** One payment's mirror in the agent's records, for the service tick: a busy database waits for the next
   * tick; an unusable mirror row is replaced by a fresh one under the next id (the release that pointed there
   * gets its own at its turn, F10); anything else leaves the mirror alone with one notice naming the payment.
   * Never ends the tick, never holds a bill. */
  #mirror(release: AutomaticRelease): "in" | "busy" | "refused" {
    if (release.paymentId !== null) {
      try { this.#sharedProjection(release); return "in"; }
      catch (error) { if (busy(error)) return "busy"; }
    }
    try {
      if (!this.#mirrorUsable(release)) {
        const free = (this.#shared.prepare<[], number>("SELECT coalesce(max(id), 0) FROM wallet_payments").pluck().get() ?? 0) + 1;
        this.#sharedProjection(this.#store.remapMirror(release.id, free));
        return "in";
      }
    } catch (error) { if (busy(error)) return "busy"; }
    this.#store.mirrorTrouble(release.id);
    return "refused";
  }
  /** F10/F12: signed payments go into the agent's records in nonce order. A busy database ends the round until the
   * next tick; a payment the records refuse gets its single notice and the rest go on (since agent schema 21 a mirror
   * row may be written late or out of order); refused ones are tried again every tick. */
  #mirrorInOrder(): void {
    const signed = this.#store.releases().filter(each => each.signed).sort((a, b) => a.signed!.nonce - b.signed!.nonce);
    for (const each of signed) if (this.#mirror(this.#store.release(each.id)) === "busy") return;
  }
  async #sync(resilient: boolean): Promise<void> {
    if (whole(await this.#node.call("eth_chainId")) !== BASE) automaticRefusal();
    for (const release of this.#store.releases()) {
      if (release.signed) {
        await checkSigned(release.signed, this.#asPayment(release), this.#account.address);
        this.#privateProjection(release);
      }
    }
    await syncWallet(this.#chain.raw, readOwnWallet(this.#chain.raw)!, this.#node);
    if (!resilient) this.#closeCancelledMirrors();
    else try { this.#closeCancelledMirrors(); } catch (error) { if (!busy(error)) throw error; }
    for (const release of this.#store.releases()) {
      if (!release.signed || (!resilient && release.paymentId === null)) continue;
      const payment = this.#ensure(this.#chain.raw, release);
      if (release.state === "signed" && (payment.status === "confirmed" || payment.status === "failed")) {
        this.#store.settled(release.id, payment.status);
      }
      if (!resilient) this.#sharedProjection(this.#store.release(release.id));
    }
    if (resilient) this.#mirrorInOrder();
  }
  #asPayment(release: AutomaticRelease): WalletPayment {
    return { id: release.paymentId ?? release.id, to: release.obligation.to, amountCents: release.obligation.amountCents,
      category: release.obligation.category, settles: null, reason: this.#reason(release), createdMs: release.createdMs,
      status: release.signed ? "under_way" : "open", signedMs: release.chargedMs, txHash: release.signed?.txHash ?? null, decidedMs: null };
  }
  /** Autonomous trusted-source operation, not an LLM tool or an operator CLI subprocess. */
  async release(obligationId: number): Promise<number> { return this.#release(obligationId, false); }
  /** `resilient` (the service tick): mirror trouble in the sync before signing never refuses this bill. */
  async #release(obligationId: number, resilient: boolean): Promise<number> {
    let release = this.#store.reserve(obligationId);
    this.#at("reserved");
    if (release.state === "confirmed" || release.state === "failed" || release.state === "cancelled") return release.id;
    if (release.state === "signing") automaticRefusal(); // Unknown signing interruption: never guess or replace.
    if (whole(await this.#node.call("eth_chainId")) !== BASE) automaticRefusal();
    await readHead(this.#node);
    if (release.state === "reserved") {
      await this.#sync(resilient);
      release = this.#store.release(release.id);
      let shared = this.#ensure(this.#shared, release);
      if (shared.status === "void") {
        // The model's checkpoint was restored before signing: a fresh mirror row, never the void one.
        release = this.#store.freshProjection(release.id);
        shared = this.#ensure(this.#shared, release);
      }
      if (shared.status === "rejected") {
        // A closed mirror row is the model-owned file speaking: hold for the owner, never guess either way.
        this.#store.hold(release.obligationId, "records-closed");
        automaticRefusal();
      }
      const privatePayment = this.#ensure(this.#chain.raw, release);
      if (privatePayment.status !== "open" || shared.status !== "open") automaticRefusal();
      if (!this.#store.approvedFor(release.obligationId, "possible-duplicate") && this.#paidByHand(release.obligation)) {
        // Checked after a fresh sync, immediately before signing. The node's nonce check excludes a
        // payment by hand signed in between; once final, the chain view shows it here.
        this.#store.hold(release.obligationId, "possible-duplicate");
        automaticRefusal();
      }
      try {
        const candidate = await preparePaymentSignature(this.#chain.raw, privatePayment, this.#account, this.#node, nonce => {
          this.#at("before_signing");
          this.#store.beginSigning(release.id, shared.id, nonce);
        });
        this.#at("after_signature");
        this.#store.commitSigned(release.id, candidate);
        this.#at("protected_commit");
      } catch (error) {
        // An automatic pause, never the owner's stop: settled later by nonce evidence (runOnce).
        if (this.#store.release(release.id).state === "signing") this.#store.pauseSigning(release.id);
        throw error;
      }
      release = this.#store.release(release.id);
    }
    const signed = release.signed ?? automaticRefusal();
    await checkSigned(signed, this.#asPayment(release), this.#account.address);
    this.#privateProjection(release); this.#at("private_projection");
    // The tick mirrors in nonce order and never lets a later payment into the agent's records first (F10).
    if (resilient) this.#mirrorInOrder(); else this.#sharedProjection(release);
    this.#at("shared_projection");
    this.#at("before_broadcast");
    this.#store.mayBroadcast(release.id);
    // The synchronous final policy/stop boundary is adjacent to dispatch, with no intervening await.
    // Stop cannot recall a dispatch already begun; sync and notices continue while stopped.
    try {
      const hash = await this.#node.call("eth_sendRawTransaction", signed.raw);
      if (hash !== signed.txHash) automaticRefusal();
    } catch {
      this.#store.uncertain(release.id);
      return automaticRefusal();
    }
    this.#at("after_broadcast");
    return release.id;
  }
  /** Transaction hashes the protected history signed: only these are automatic payments. A model-written
   * reason that merely looks automatic never hides a payment by hand. */
  #automaticHashes(): Set<string> {
    return new Set(this.#store.releases().flatMap(each => each.signed ? [each.signed.txHash.toLowerCase()] : []));
  }
  /** Whether this bill may already have been paid by hand: a signed manual row in the shared records,
   * or a final outgoing transfer in the private chain view that no protected release explains, to the
   * same recipient for the same whole-cent amount within the window. The chain view is the authority;
   * the model-owned rows can only add holds, never remove one. Unclear means held. */
  #paidByHand(facts: CanonicalObligation): boolean {
    const since = Date.now() - DUPLICATE_WINDOW_MS, automatic = this.#automaticHashes();
    const shared = this.#shared.prepare<[string, number, number], { tx: string | null }>(`SELECT lower(tx_hash) AS tx FROM wallet_payments
      WHERE lower(recipient)=lower(?) AND amount_cents=? AND signed_ms IS NOT NULL
      AND (outcome IS NULL OR (outcome='confirmed' AND coalesce(decided_ms, signed_ms) > ?))`).all(facts.to, facts.amountCents, since);
    if (shared.some(each => each.tx === null || !automatic.has(each.tx))) return true;
    const chain = this.#chain.raw.prepare<[number, string, number, number], { tx: string }>(`SELECT lower(tx_hash) AS tx FROM wallet_transfers
      WHERE chain_id=? AND direction='out' AND lower(counterparty)=lower(?) AND units=? AND block_ms > ?`)
      .all(BASE, facts.to, facts.amountCents * UNITS_PER_CENT, since);
    return chain.some(each => !automatic.has(each.tx));
  }
  /** USDC the private chain view shows, less the parent's open commitments and reserves in the books and
   * less payments by hand under way, in whole cents; undefined before the first complete sync. The
   * model-owned books can only make this stricter: the chain balance is the ceiling. */
  #usableCents(): number | undefined {
    const units = this.#chain.raw.prepare<[number], number>("SELECT units FROM wallet_balances WHERE chain_id=? AND matches=1").pluck().get(BASE);
    if (units === undefined || units === null) return undefined;
    const earmarked = this.#shared.prepare<[], number>(
      "SELECT coalesce(sum(amount_cents), 0) FROM ledger_open_holds WHERE entity_id='parent'").pluck().get() ?? 0;
    const automatic = this.#automaticHashes();
    const underWay = this.#shared.prepare<[], { tx: string | null; cents: number }>(
      "SELECT lower(tx_hash) AS tx, amount_cents AS cents FROM wallet_payments WHERE signed_ms IS NOT NULL AND outcome IS NULL").all()
      .filter(each => each.tx === null || !automatic.has(each.tx)).reduce((sum, each) => sum + each.cents, 0);
    return Math.floor(units / UNITS_PER_CENT) - Math.max(0, earmarked) - underWay;
  }
  /** One trusted service tick. No model is needed to decide eligible canonical payments. Every waiting
   * bill is considered in order; one that cannot be paid now is held with a code and a notice and the
   * next one is tried. At most one payment is signed per tick, and none while one is in flight. */
  /** Lift automatic pauses only on independent evidence: the node's final block for the clock, the
   * recorded nonce unused for an interrupted signing. A final confirmation lifts an uncertain pause
   * in sync(). Nothing here lifts the owner's stop or an owner pause. */
  async #resumeOnEvidence(): Promise<void> {
    const pauses = this.#store.pauses();
    if (pauses.some(code => code === "clock-gap" || code === "clock-jump")) {
      await readHead(this.#node); // Also refuses a head from the future or more than ten minutes old.
      this.#store.confirmClock((await readBlock(this.#node, "finalized")).ms);
    }
    // Every interrupted signing: paused after an exception, or left by a process that died before it
    // could pause (the single-writer lock proves that process is gone).
    for (const release of this.#store.releases()) {
      if (release.state !== "signing" || release.signed || release.signingNonce === null) continue;
      // Belt and braces: the private chain view is written only after the protected commit, so it may not hold
      // bytes. The agent's records are not evidence either way (AP1f.3): a forged row there must not block this.
      const reason = this.#reason(release);
      if (this.#chain.raw.prepare<[string], number>("SELECT count(*) FROM wallet_payments WHERE reason=? AND signed_ms IS NOT NULL").pluck().get(reason)) return;
      const head = await readHead(this.#node), address = this.#account.address;
      const latest = whole(await this.#node.call("eth_getTransactionCount", address, `0x${head.number.toString(16)}`));
      const pending = whole(await this.#node.call("eth_getTransactionCount", address, "pending"));
      this.#store.settleInterruptedSigning(release.id, latest, pending);
    }
  }
  /** A signed payment that is not final yet: send the identical stored bytes again (AP1f.1). They can
   * never become a second payment, so this needs no owner, and whatever the node answers ("already
   * known", "nonce too low", a rate limit, no answer) is not a doubt: no throw, no pause, no notice.
   * A nonce used by something else is settled by the final nonce rule in sync. */
  async #resend(release: AutomaticRelease): Promise<void> {
    const signed = release.signed ?? automaticRefusal();
    await checkSigned(signed, this.#asPayment(release), this.#account.address);
    if (!this.#store.mayRebroadcast(release.id)) return;
    try { await this.#node.call("eth_sendRawTransaction", signed.raw); } catch { /* Not a doubt; again next tick. */ }
  }
  async runOnce(): Promise<number[]> {
    try {
      this.#store.clockCheck(); // First: a gap is recorded even when the node cannot be reached.
      this.#store.ingest(); // Bills queued by trusted components in the private inbox.
      this.#store.applyOwnerAnswers(); // Approvals and cancellations the owner queued while this service ran.
      await this.#sync(true);
      await this.#resumeOnEvidence();
    } catch (error) {
      // Node outage: the service keeps running, nothing signed; after a while one notice (AP1f.4).
      if (error instanceof NodeError) { this.#store.stall("node"); return []; }
      throw error;
    }
    this.#store.unstall("node");
    if (this.#usableCents() === undefined) this.#store.stall("balance"); else this.#store.unstall("balance");
    // While one payment is signed and not final, it is re-sent and nothing else is signed.
    const inFlight = this.#store.releases().find(each => each.state === "signed");
    if (inFlight) { await this.#resend(inFlight); return []; }
    if (!this.#store.policy().enabled || this.#store.policy().stopped) return [];
    for (const id of this.#store.pendingObligations()) {
      const current = this.#store.releaseFor(id);
      if (current?.state === "signing") return [];
      if (current?.state === "signed") return []; // Re-sent above, identical bytes only, until final.
      const verdict = this.#store.assess(id);
      if (verdict === "off") return [];
      if (verdict !== "ready") continue;
      const usable = this.#usableCents();
      if (usable === undefined) return [];
      if (usable < this.#store.facts(id).amountCents) { this.#store.hold(id, "funds"); continue; }
      try { return [await this.#release(id, true)]; }
      catch (error) {
        const after = this.#store.releaseFor(id);
        // Signed or signing: already paused/recorded by release(); nothing else may be signed now.
        if (!after || after.state === "signed" || after.state === "signing") return [];
        if (after.state === "held") continue;
        if (error instanceof ProposalError) { this.#store.hold(id, "preflight"); continue; }
        if (error instanceof AutomaticPaymentError) {
          // The owner changed policy during preflight: re-assessed next tick. Anything else (a forged or
          // colliding mirror row, conflicting records) holds this one bill for the owner, never all.
          if (after.policyRevision !== this.#store.policy().revision) return [];
          this.#store.hold(id, "conflict");
          continue;
        }
        if (error instanceof NodeError) return []; // Node trouble: nothing signed; tried again next tick.
        if (busy(error)) return []; // The agent's records are busy: tried again next tick (AP1f.3).
        // Anything else for a bill nothing was signed for (a mirror id the agent's records cannot give, for
        // example) holds that one bill for the owner; the service carries on (AP1f.3).
        if (!(error instanceof Error) || !/^Sqlite/.test(error.constructor.name)) throw error;
        this.#store.hold(id, "conflict");
        continue;
      }
    }
    return [];
  }
  close(): void { this.#chain.close(); }
}
