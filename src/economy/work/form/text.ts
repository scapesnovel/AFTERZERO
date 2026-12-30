/** Every fixed word of the order form (O1, R56): what AFTERZERO reads about an order, what the customer agrees to, and the owner's rules that follow from
 * both. Every order has the same words, so no model is asked about them. HANDOFF.md §5, order form plan, point 3 holds the terms word for word. */
import { taskText, termsText, type SourceRules } from "../rules.js";
import type { SourceRequest } from "../source.js";

export const PRICE = Object.freeze({ min: 451, max: 500 });
export const DAY_MS = 86_400_000;
/** Term 8, from the delivery on. `grace`: how much longer files that nobody paid for may wait for a node that is away. */
export const KEEP = Object.freeze({ unpaid: 7 * DAY_MS, page: 30 * DAY_MS, grace: DAY_MS });
export const KIND = "csv-cleanup";
export const TITLE = "Clean one order file";
export const TASK = `Clean the order file in the input. Its first line says how dates, the decimal sign and the currency are to be read.
Write every readable row in one format. Take out rows that repeat another one. Set aside rows that cannot be read or contradict each other, with the reason.
Hand over one ZIP with README.txt, cleaned.csv, exceptions.csv, accounting.csv and SHA256SUMS. Nothing else is asked for.`;
/** Until the owner names a seller (O5) the form is for practice, and says so. */
export const SELLER = "none yet. This is a practice form, and nobody can pay here";
export const TERMS = [
  "You get your order file in one format, with repeated rows removed and doubtful rows set aside with the reason, as four files in one ZIP.",
  "An autonomous program, AFTERZERO, does the work. No person looks at your file. A second program checks every row.",
  "The price is shown before you order. You see the result before you pay. If you do not want it, you owe nothing.",
  "You pay in USDC on the network Base, exactly the sum shown and from the wallet you named. The files open when the payment is final, usually after about 20 minutes.",
  "If the files are not what the result page showed, or a payment could not be matched, write to the seller within 14 days. The money goes back to the wallet it came from.",
  "The result is ready within 24 hours. If it is not, the order ends and you owe nothing.",
  "Send only a file you may use, without personal data. Other columns are refused.",
  "A file that is not paid for is deleted 7 days after the result, everything else 30 days after delivery. The wallet, the sum, the receipt, the payment and a fingerprint of the file stay.",
  `Seller: ${SELLER}.`,
] as const;
const TERMS_TEXT = TERMS.map((line, i) => `${i + 1}. ${line}`).join("\n");

/** One order as `work-http-v1` words it. */
export const requestOf = (order: { readonly input: string; readonly cents: number; readonly dueMs: number }): SourceRequest => ({
  kind: KIND, title: TITLE, task: TASK, input: order.input, terms: TERMS_TEXT, status: "open", currency: "USD", priceCents: order.cents,
  due: `${new Date(order.dueMs).toISOString().slice(0, 16)}Z`, rights: "clear", ai: "allowed", access: "ready", payout: "ready", reserved: false,
  upfrontCents: 0, depositCents: 0, feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 30,
});
/** What the owner puts into his limits for this source, once. A changed word of the form needs these rules anew. */
export const formRules = (source: string, origin: string, reviewed: string, validUntil: string): SourceRules => ({
  source, protocol: "work-http-v1", origin, termsSha256: termsText(TERMS_TEXT), reviewed, validUntil, automatic: "allowed", reading: "free", everyMinutes: 15, pages: 10,
  newPerDay: 200, rights: "clear", ai: "allowed", access: "ready", payout: "verified", holdsMoney: "no", upfrontCents: 0, depositCents: 0,
  feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 30, kinds: [{ kind: KIND, skill: "cleanup" }], tasks: [{ sha256: taskText(TITLE, TASK), minutes: 20 }],
  terms: [{ sha256: termsText(TERMS_TEXT), feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 30 }], maxMinutes: 60,
});
