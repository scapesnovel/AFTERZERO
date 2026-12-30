/** Looks for payments of the orders (O2). The customer names no transaction, so the form searches the final blocks of the owner's node for transfers into his wallet, and asks
 * `PaymentNode.unpaid`, the check that AFTERZERO uses, about each that fits an order. It only reads; no key or signer is here. */
import { PaymentNode, UNITS_PER_CENT, type Income } from "../payment.js";
import type { FormStore } from "./store.js";
import { PRICE } from "./text.js";

export const EVERY_MS = 60_000;
/** One look: as many searches as the node answers in its round. Everything of a search is stored with its last block, or nothing. Returns how many orders were paid. */
export async function lookForPayments(store: FormStore, income: Income, signal?: AbortSignal): Promise<number> {
  const node = new PaymentNode(income, () => !signal?.aborted, signal); let paid = 0;
  for (;;) {
    const after = store.block(), seen = await node.transfers(after);
    if (!seen || signal?.aborted) return paid;
    const found: { id: number; payment: string }[] = [];
    for (const { payment, payer, units } of seen.found) {
      const cents = Number(units / UNITS_PER_CENT);
      if (units % UNITS_PER_CENT || cents < PRICE.min || cents > PRICE.max) continue;
      const due = store.due(payer, cents);
      if (!due) continue;
      const code = await node.unpaid(payment, due);
      // Only a payment from before the result is passed over. With any other no, the search and the receipt say different things or something is not known yet. The next look begins here again.
      if (signal?.aborted || code && code !== "no_payer" && code !== "too_early") return paid;
      if (!code) found.push({ id: due.id, payment });
    }
    paid += store.paid(found, seen.to, seen.toMs);
    if (after === null || seen.to === after) return paid;
  }
}
/** Deletes what is over once a minute, also when nobody visits a page and no payment is looked for, until it is stopped. After a long stop the first look for
 * payments has this minute to find what came in meanwhile. */
export function keepTidy(store: FormStore, failed: () => void): () => void {
  const timer = setInterval(() => { try { store.tidy(); } catch { failed(); } }, EVERY_MS);
  return () => clearInterval(timer);
}
/** Looks now and then once a minute, one look at a time, until it is stopped. */
export function keepLooking(store: FormStore, income: Income, failed: () => void): () => Promise<void> {
  const stop = new AbortController(); let timer: NodeJS.Timeout | undefined;
  const look = async (): Promise<void> => {
    try { await lookForPayments(store, income, stop.signal); } catch { if (!stop.signal.aborted) failed(); }
    if (!stop.signal.aborted) timer = setTimeout(() => { running = look(); }, EVERY_MS);
  };
  let running = look();
  return async () => { stop.abort(); clearTimeout(timer); await running; };
}
