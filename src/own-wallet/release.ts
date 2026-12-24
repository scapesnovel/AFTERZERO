/** The operator's side of a payment: what has to be true before it is signed, its signed bytes, and how it ends.
 * Never import this for the agent. */
import type Database from "better-sqlite3";
import type { Hex } from "viem";
import { postEntry } from "../ledger/ledger.js";
import { openCommitments, refuse, requireCommitment } from "../proposals/store.js";
import { UNITS_PER_CENT, readPayment, type WalletPayment } from "./payments.js";

/** Payments are made on Base only. */
export const BASE = 8453;

/** The number of the transaction (nonce), its hash, and the bytes that a node takes. */
export interface Signed { readonly nonce: number; readonly txHash: Hex; readonly raw: Hex }

export function requirePayment(db: Database.Database, id: number): WalletPayment {
  return readPayment(db, id) ?? refuse(`There is no payment ${id}.`);
}

export function requireUnsettled({ id, status }: WalletPayment): void {
  if (status === "void") refuse(`Payment ${id} is void: it was open when a checkpoint was restored.`);
  if (status === "failed") refuse(`Payment ${id} has failed. It is never sent again.`);
  if (status !== "open" && status !== "under_way") refuse(`Payment ${id} is already ${status}.`);
}

function end(db: Database.Database, id: number, outcome: "rejected" | "confirmed" | "failed"): WalletPayment {
  db.prepare("UPDATE wallet_payments SET outcome = ?, decided_ms = max(?, coalesce(signed_ms, created_ms)) WHERE id = ?")
    .run(outcome, Date.now(), id);
  const payment = requirePayment(db, id);
  if (payment.status !== outcome) throw new Error("The end of the payment was not stored.");
  return payment;
}

/** The same again changes nothing. */
export function rejectPayment(db: Database.Database, id: number): { changed: boolean; payment: WalletPayment } {
  return db.transaction(() => {
    const payment = requirePayment(db, id);
    if (payment.status === "rejected") return { changed: false, payment };
    requireUnsettled(payment);
    if (payment.status === "under_way") refuse(`Payment ${id} is signed and may be on its way. It cannot be taken back.`);
    return { changed: true, payment: end(db, id, "rejected") };
  }).immediate();
}

const parentUses = (db: Database.Database, table: "ledger_entries" | "ledger_holds", reference: string) =>
  db.prepare(`SELECT 1 FROM ${table} WHERE entity_id = 'parent' AND reference = ?`).get(reference) !== undefined;

/** Everything that the local records have to say before a payment is signed. Returns the number it will carry. */
export function requireReady(db: Database.Database, payment: WalletPayment): number {
  requireUnsettled(payment);
  const { id, amountCents, settles, createdMs } = payment;
  if (Date.now() < createdMs) refuse("The clock of this machine is earlier than the payment. Correct it first.");
  const other = db.prepare<[], number>("SELECT id FROM wallet_payments WHERE outcome IS NULL AND signed_ms IS NOT NULL").pluck().get();
  if (other !== undefined) refuse(`Payment ${other} is under way. Run sync until it has ended.`);
  const last = db.prepare<[number], { sent: number | null; matches: number; pendingOut: number }>(
    "SELECT sent, matches, pending_out AS pendingOut FROM wallet_balances WHERE chain_id = ?").get(BASE);
  if (!last || last.sent === null) return refuse("The balance is unknown. Run sync with a Base node first.");
  if (!last.matches) refuse("The wallet records do not match its balance. Run sync again, or name another node.");
  if (last.pendingOut) refuse("The last sync saw money on its way out that is no payment of these records. Run sync until it is final.");
  if (settles !== null) requireCommitment(db, settles, amountCents);
  const reference = `payment:${id}`;
  if (parentUses(db, "ledger_entries", reference) || parentUses(db, "ledger_holds", reference)) {
    refuse(`The books already use the reference ${reference}. Nothing was signed.`);
  }
  return last.sent;
}

export function readSigned(db: Database.Database, id: number): Signed {
  const signed = db.prepare<[number], Signed>(
    "SELECT nonce, tx_hash AS txHash, raw FROM wallet_payments WHERE id = ? AND signed_ms IS NOT NULL").get(id);
  if (!signed) throw new Error("The signed payment was not stored.");
  return signed;
}

/** What is stored afterwards is the only thing that may be sent. If another command was faster, that is its signature. */
export function storeSigned(db: Database.Database, id: number, signed: Signed): Signed {
  return db.transaction(() => {
    const payment = requirePayment(db, id);
    if (payment.status !== "under_way") {
      if (requireReady(db, payment) !== signed.nonce) refuse("The records have changed in the meantime. Try again.");
      db.prepare("UPDATE wallet_payments SET nonce = @nonce, tx_hash = @txHash, raw = @raw, signed_ms = @now WHERE id = @id")
        .run({ ...signed, id, now: Date.now() });
    }
    return readSigned(db, id);
  }).immediate();
}

/** How a payment under way has ended, judged by what sync recorded. Its own final transfer confirms it and books the
 * expense. `usedUpAt` is a final block in which its number was already used: without a transfer up to there, and with
 * records that explain the balance, it has failed. Everything else stays under way. */
export function settlePayment(db: Database.Database, id: number, usedUpAt?: number): WalletPayment {
  return db.transaction(() => {
    const payment = requirePayment(db, id);
    if (payment.status !== "under_way") return payment;
    const { to, amountCents, category, settles, txHash } = payment;
    const transfers = db.prepare<[number, string | null], { direction: string; counterparty: string; units: number }>(
      "SELECT direction, counterparty, units FROM wallet_transfers WHERE chain_id = ? AND tx_hash = ?").all(BASE, txHash);
    if (transfers.some(each => each.direction === "out" && each.counterparty.toLowerCase() === to.toLowerCase() &&
        each.units === amountCents * UNITS_PER_CENT)) {
      const reference = `payment:${id}`;
      if (!parentUses(db, "ledger_entries", reference)) {
        // It is paid, so it is booked, even if somebody has closed its commitment in the meantime.
        const open = openCommitments(db).some(each => each.reference === settles && each.amountCents === amountCents);
        postEntry(db, { kind: "expense", entityId: "parent", reference, amountCents, category,
          ...(open && settles !== null ? { commitmentRef: settles } : {}) });
      }
      return end(db, id, "confirmed");
    }
    const explained = usedUpAt !== undefined && db.prepare(`SELECT 1 FROM wallet_search s JOIN wallet_balances b ON b.chain_id = s.chain_id
      WHERE s.chain_id = ? AND s.matched_block >= ? AND b.matches = 1`).get(BASE, usedUpAt) !== undefined;
    return explained && !transfers.length ? end(db, id, "failed") : payment;
  }).immediate();
}
