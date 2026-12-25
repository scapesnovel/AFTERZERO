/** Payments that the agent proposes from the own wallet. Nothing in this module signs, sends or books one, and it
 * never reads the signed bytes. */
import type Database from "better-sqlite3";
import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import { EXPENSE_CATEGORIES, REFERENCE } from "../ledger/ledger.js";
import { isReason, refuse, requireCommitment } from "../proposals/store.js";
import { NETWORKS } from "./history.js";
import { readOwnWallet } from "./record.js";

export const MAX_OPEN_PAYMENTS = 5;
export const UNITS_PER_CENT = 10_000;
/** In units this is still an exact number. */
export const MAX_CENTS = Math.floor(Number.MAX_SAFE_INTEGER / UNITS_PER_CENT);

export interface PaymentDraft {
  readonly to: string;
  readonly amountCents: number;
  readonly category: typeof EXPENSE_CATEGORIES[number];
  readonly reason: string;
  readonly settles?: string;
}

/** `under_way` is signed, so it may have been sent already. Only the last four are final. */
export interface WalletPayment {
  readonly id: number;
  readonly status: "open" | "under_way" | "rejected" | "void" | "confirmed" | "failed";
  readonly to: Address;
  readonly amountCents: number;
  readonly category: PaymentDraft["category"];
  readonly settles: string | null;
  readonly reason: string;
  readonly createdMs: number;
  readonly txHash: string | null;
  readonly signedMs: number | null;
  readonly decidedMs: number | null;
}
const PAYMENT = `SELECT id, coalesce(outcome, iif(signed_ms IS NULL, 'open', 'under_way')) AS status, recipient AS "to",
  amount_cents AS amountCents, category, settles, reason, created_ms AS createdMs, tx_hash AS txHash,
  signed_ms AS signedMs, decided_ms AS decidedMs FROM wallet_payments`;

const FIELDS = ["to", "amount_cents", "category", "reason", "settles"];
/** The automatic service's mirror rows begin with this text; the agent's suggestions may not carry it (AP1f.3). */
export const RESERVED_REASON = "Automatic canonical obligation";

/** The exact fields and nothing else, or undefined. */
export function parsePayment(args: Record<string, unknown>): PaymentDraft | undefined {
  const { to, amount_cents: amountCents, category: named, settles, reason } = args;
  const category = EXPENSE_CATEGORIES.find(each => each === named);
  if (Object.keys(args).some(key => !FIELDS.includes(key)) || !category || !isReason(reason)) return undefined;
  if (typeof reason !== "string" || reason.toLowerCase().replace(/\s+/g, " ").includes(RESERVED_REASON.toLowerCase())) return undefined;
  if (typeof to !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(to)) return undefined;
  if (typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents < 1 || amountCents > MAX_CENTS) return undefined;
  if (settles === undefined) return { to, amountCents, category, reason };
  return typeof settles === "string" && REFERENCE.test(settles) ? { to, amountCents, category, reason, settles } : undefined;
}

/** The address with its checksum. Money sent to a refused one would be lost, or would not leave at all. */
function recipient(to: string, own: string): Address {
  if (!isAddress(to)) return refuse("The checksum of this address is wrong, so it may be mistyped. Copy it from its source again.");
  const address = getAddress(to);
  if (address === zeroAddress) refuse("The zero address belongs to nobody. Money sent there is lost.");
  if (NETWORKS.some(each => getAddress(each.usdc) === address)) refuse("This is the contract of USDC itself. Money sent there is lost.");
  if (address === getAddress(own)) refuse("This is the address of the wallet itself.");
  return address;
}

/** `created` is false when the same payment is already open or under way. */
export function proposePayment(db: Database.Database, draft: PaymentDraft): { id: number; created: boolean } {
  return db.transaction(() => {
    const wallet = readOwnWallet(db);
    if (!wallet || wallet.testedMs === null) return refuse("There is no wallet with a tested backup yet. The operator has to set it up.");
    const { amountCents, category, reason, settles = null } = draft;
    const row = { to: recipient(draft.to, wallet.address), amountCents, category, settles, reason };
    const same = db.prepare<[typeof row], number>(`SELECT id FROM wallet_payments WHERE outcome IS NULL AND recipient = @to AND
      amount_cents = @amountCents AND category = @category AND settles IS @settles AND reason = @reason`).pluck().get(row);
    if (same !== undefined) return { id: same, created: false };
    if (settles !== null) {
      requireCommitment(db, settles, amountCents);
      const other = db.prepare<[string], number>("SELECT id FROM wallet_payments WHERE outcome IS NULL AND settles = ?").pluck().get(settles);
      if (other !== undefined) refuse(`Open payment ${other} already settles this commitment.`);
    }
    const open = db.prepare<[], number>("SELECT count(*) FROM wallet_payments WHERE outcome IS NULL AND signed_ms IS NULL").pluck().get() ?? 0;
    if (open >= MAX_OPEN_PAYMENTS) refuse(`${MAX_OPEN_PAYMENTS} payments are open. Wait for the operator to decide.`);
    const id = db.prepare<[typeof row & { now: number }], number>(`INSERT INTO wallet_payments
      (id, recipient, amount_cents, category, settles, reason, created_ms)
      SELECT coalesce(max(id), 0) + 1, @to, @amountCents, @category, @settles, @reason, @now FROM wallet_payments
      RETURNING id`).pluck().get({ ...row, now: Date.now() });
    if (id === undefined) throw new Error("The payment was not stored.");
    return { id, created: true };
  }).immediate();
}

export function readPayment(db: Database.Database, id: number): WalletPayment | undefined {
  return db.prepare<[number], WalletPayment>(`${PAYMENT} WHERE id = ?`).get(id);
}

/** All that are open or under way, then the latest that have ended. */
export function listPayments(db: Database.Database, ended: number): WalletPayment[] {
  return [
    ...db.prepare<[], WalletPayment>(`${PAYMENT} WHERE outcome IS NULL ORDER BY id`).all(),
    ...db.prepare<[number], WalletPayment>(`${PAYMENT} WHERE outcome IS NOT NULL ORDER BY id DESC LIMIT ?`).all(ended),
  ];
}

/** Only for the private copy during recovery. A signed one may have been sent, so it stays under way. */
export function voidOpenPayments(db: Database.Database): number {
  return db.prepare(`UPDATE wallet_payments SET outcome = 'void', decided_ms = max(?, created_ms)
    WHERE outcome IS NULL AND signed_ms IS NULL`).run(Date.now()).changes;
}
