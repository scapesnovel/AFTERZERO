/** Whether a transfer that a service names has paid one job (E4f.3). Its word is never enough: the program reads the transfer itself at the one node that the owner named, and every
 * condition has to hold. It only reads. No key or signer is here, nothing is sent, and nothing gets into the books: a pretend job is never income. */
import { GuardedOrigin } from "../../net/guarded-call.js";
import { NETWORKS } from "../../own-wallet/history.js";
import { broken, whole } from "../../own-wallet/node.js";
import { exact } from "./rules.js";
import { sourceOrigin } from "./source.js";

/** The owner's one setting for this, in the private config: the wallet that customers pay into, and the node that he trusts. */
export interface Income { readonly wallet: string; readonly node: string }
/** Only a node on this machine, like the sources. A live one waits for the owner's yes to go live. The zero address is nobody's wallet: what goes there is lost. */
export const incomeOf = (value: unknown): Income | null =>
  exact(value, { wallet: each => typeof each === "string" && /^0x(?!0{40}$)[0-9a-fA-F]{40}$/.test(each), node: sourceOrigin }) ? { wallet: String(value.wallet).toLowerCase(), node: String(value.node) } : null;

/** Why a named payment does not count. */
export type Unpaid = "no_wallet" | "other_receipt" | "no_payer" | "used" | "no_node" | "wrong_chain" | "not_found" | "not_final" | "failed" | "no_transfer" | "not_ours" | "other_payer" | "other_amount" | "too_early";
/** What was read in a final block stays as it is, so the node is not asked for it again. */
export const LASTING: ReadonlySet<Unpaid> = new Set<Unpaid>(["failed", "no_transfer", "not_ours", "other_payer", "other_amount", "too_early"]);

const [BASE] = NETWORKS, USDC = BASE.usdc.toLowerCase(), HTTP = { maxBytes: 8_388_608, timeoutMs: 10_000, spacingMs: 0 };
/** keccak256("Transfer(address,address,uint256)"): the event that every ERC-20 contract writes for a transfer. */
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** After this time the node is asked nothing more in a round, because the next one has packages to send and jobs to do. */
const ROUND_MS = 30_000;
/** New coins come from this address, for example when the owner brings his own money over from another network. */
const NOBODY = `0x${"0".repeat(40)}`;
/** USDC counts in millionths. */
const UNITS_PER_CENT = 10_000n;
const hex = (value: unknown): string => typeof value === "string" && /^0x[0-9a-f]+$/i.test(value) ? value.toLowerCase() : broken();
const padded = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;

/** The questions of one round to the node. One that does not answer is asked nothing more in that round. */
export class PaymentNode {
  readonly #origin: GuardedOrigin;
  readonly #untilMs = Date.now() + ROUND_MS;
  #id = 0; #final: number | null = null; #closed: "no_node" | "wrong_chain" | null = null;
  constructor(private readonly income: Income, private readonly authorize: () => boolean, private readonly signal?: AbortSignal) { this.#origin = new GuardedOrigin(new URL(income.node), HTTP); }

  /** Null when this transfer has paid exactly what is due. Otherwise the first thing in the way. `payment`: the transaction and its place among the logs there. */
  async unpaid(payment: string, due: { readonly payer: string; readonly cents: number; readonly afterMs: number }): Promise<Unpaid | null> {
    if (due.payer === this.income.wallet || due.payer === NOBODY) return "no_payer"; // No customer pays like that, whatever a receipt names.
    if (this.#closed) return this.#closed;
    try { return await this.#look(payment, due); } catch { return "no_node"; }
  }
  async #look(payment: string, { payer, cents, afterMs }: { readonly payer: string; readonly cents: number; readonly afterMs: number }): Promise<Unpaid | null> {
    const [transaction, place] = payment.split(":");
    if (this.#final === null) {
      this.#closed = "no_node"; // These two questions are about the node itself. Whatever is wrong with an answer, it is asked nothing more in this round.
      if (whole(await this.#ask("eth_chainId")) !== BASE.chainId) return this.#closed = "wrong_chain";
      this.#final = (await this.#block("finalized")).number; // Before any receipt, so what is not above it was final when the receipt was given.
      this.#closed = null;
    }
    const receipt = await this.#ask("eth_getTransactionReceipt", transaction) as { transactionHash?: unknown; status?: unknown; blockNumber?: unknown; blockHash?: unknown; logs: ({ logIndex?: unknown; removed?: unknown; address?: unknown; topics?: unknown[]; data?: unknown } | null)[] } | null;
    if (receipt === null) return "not_found";
    const number = whole(receipt.blockNumber);
    if (hex(receipt.transactionHash) !== transaction) broken();
    if (number > this.#final) return "not_final";
    const block = await this.#block(number);
    if (block.hash !== hex(receipt.blockHash)) return "not_final"; // It stands in another block than the final one.
    if (whole(receipt.status) !== 1) return "failed";
    const log = receipt.logs.find(each => whole(each?.logIndex) === Number(place));
    if (!log) return "no_transfer";
    if (log.removed) return "not_final"; // The node itself has taken it back.
    if (!Array.isArray(log.topics)) broken();
    if (hex(log.address) !== USDC || log.topics.length !== 3 || hex(log.topics[0]) !== TRANSFER) return "no_transfer";
    if (hex(log.topics[2]) !== padded(this.income.wallet)) return "not_ours";
    if (hex(log.topics[1]) !== padded(payer)) return "other_payer";
    if (BigInt(hex(log.data)) !== BigInt(cents) * UNITS_PER_CENT) return "other_amount";
    return block.ms > afterMs ? null : "too_early";
  }
  async #block(at: number | "finalized"): Promise<{ readonly number: number; readonly hash: string; readonly ms: number }> {
    const block = await this.#ask("eth_getBlockByNumber", typeof at === "number" ? `0x${at.toString(16)}` : at, false) as { number?: unknown; hash?: unknown; timestamp?: unknown } | null, number = whole(block?.number);
    if (typeof at === "number" && number !== at) broken(); // It shows another block than the one it was asked for.
    return { number, hash: hex(block?.hash), ms: whole(block?.timestamp) * 1_000 };
  }
  /** One question, once. Whatever the form of an answer is, one that is not what is needed ends as `no_node`. One that makes no sense or is too large spoils only the payment it was asked for, so that nobody can hold up the others by naming an odd transaction. */
  async #ask(method: string, ...params: unknown[]): Promise<unknown> {
    if (Date.now() >= this.#untilMs) { this.#closed = "no_node"; return broken(); }
    const id = ++this.#id, body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    const answer = await this.#origin.call({ method: "POST", path: "/", body, authorize: this.authorize, signal: this.signal, headers: { "content-type": "application/json", "content-length": String(body.length) } });
    if (answer.kind === "answer" ? answer.status !== 200 : answer.reason !== "oversized-answer") this.#closed = "no_node";
    if (answer.kind !== "answer" || answer.status !== 200) return broken();
    const said = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(answer.body)) as { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: unknown } | null;
    return said?.jsonrpc === "2.0" && said.id === id && said.error === undefined ? said.result : broken();
  }
}
