/** A payment for a job goes into the books (O4). `PaymentNode.unpaid` has to have found it first: this file asks no node, and its caller answers for that and for the job being a real one.
 * Nothing calls it yet, so no job is income until the last piece of O4. */
import type Database from "better-sqlite3";
import { postEntry, type Receipt } from "../../ledger/ledger.js";
import { sha256 } from "./store.js";

/** The name of a payment in the books. It comes from the payment alone, so the same one can never be booked under two names, whichever job names it. */
export const incomeRef = (payment: string): string => {
  if (!/^0x[0-9a-f]{64}:(0|[1-9][0-9]{0,15})$/.test(payment)) throw new Error("Not a payment that the program found.");
  return `work:${sha256(["work-income-1", payment]).slice(0, 48)}`;
};
/** What comes into AFTERZERO's own wallet is booked by its proposals already. If customers paid there too, one payment would be income twice. */
export function ownWallet(db: Database.Database, wallet: string): boolean {
  const own = db.prepare("SELECT address FROM own_wallet").pluck().get() as string | undefined;
  return own?.toLowerCase() === wallet.toLowerCase();
}
/** Books it as income of the parent, once. Asked again after a stop it changes nothing and says when it was booked. The same payment with another sum is an error, not a second entry. */
export function bookIncome(db: Database.Database, { payment, cents, wallet }: { readonly payment: string; readonly cents: number; readonly wallet: string }): Receipt {
  return db.transaction(() => {
    if (ownWallet(db, wallet)) throw new Error("Customers pay into AFTERZERO's own wallet, whose payments are booked elsewhere. Nothing was booked.");
    return postEntry(db, { entityId: "parent", kind: "income", category: "services", reference: incomeRef(payment), amountCents: cents });
  }).immediate();
}
