/** Looks for payments of the orders (O2). The customer names no transaction, so the form searches the final blocks of the owner's node for transfers into his wallet, and asks
 * `PaymentNode.unpaid`, the check that AFTERZERO uses, about each that fits an order. It only reads; no key or signer is here. */
import { PaymentNode, UNITS_PER_CENT, type Income } from "../payment.js";
import type { Blocks, FormStore } from "./store.js";
import { PRICE } from "./text.js";

export const EVERY_MS = 60_000;
/** One look: first the new blocks, then those with something open from an earlier look, as many as the node answers in its round. What is found in a search is stored with its last block, or
 * nothing. A payment whose receipt cannot be read, or says something else than the search, holds up nobody: its blocks go on a list and are searched again at every look, until it is clear or
 * its order has ended. Returns how many orders were paid. */
export async function lookForPayments(store: FormStore, income: Income, signal?: AbortSignal): Promise<number> {
  const node = new PaymentNode(income, () => !signal?.aborted, signal), before = store.again(); let paid = 0;
  /** The last block that was searched, or null when nothing is known. */
  const search = async (after: number | null, old?: Blocks): Promise<number | null> => {
    const seen = await node.transfers(after, old?.upTo), found: { id: number; payment: string }[] = []; let open = false;
    if (!seen || signal?.aborted) return null;
    // It begins at any of them, so that many odd ones in front cannot take the whole round each time.
    const first = Math.floor(Math.random() * seen.found.length);
    for (const { payment, payer, units } of [...seen.found.slice(first), ...seen.found.slice(0, first)]) {
      const cents = Number(units / UNITS_PER_CENT);
      if (units % UNITS_PER_CENT || cents < PRICE.min || cents > PRICE.max) continue;
      const due = store.due(payer, cents);
      if (!due) continue;
      const code = await node.unpaid(payment, due);
      if (signal?.aborted) return null;
      // Only a payment from before the result is passed over. With any other no, the search and the receipt say different things or something is not known yet.
      if (!code) found.push({ id: due.id, payment }); else if (code !== "no_payer" && code !== "too_early") open = true;
    }
    paid += store.paid(found, seen.to, seen.toMs, after, open, old);
    return seen.to;
  };
  for (;;) {
    const after = store.front(), to = await search(after);
    if (to === null || after === null || to === after) break;
  }
  for (const old of before) {
    if (signal?.aborted) break;
    store.turn(old.after);
    if (await search(old.after, old) === null) break;
  }
  return paid;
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
