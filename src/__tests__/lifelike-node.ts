/** Opt-in pretend Base node that answers like a real one (AP1f): a repeated send is refused ("already
 * known" while pending, "nonce too low" once mined), a nonce takes one payment only, finality trails the head by many blocks, and,
 * seeded, requests or replies get lost and pending payments get dropped. Existing tests keep
 * `startPaymentNode` exactly as it is. Disposable, loopback only; never a real chain or funds. */
import { parseTransaction, type Hex } from "viem";
import { say } from "./base-node.js";
import { startPaymentNode } from "./payment-node.js";

export interface LifelikeOptions {
  /** Seed of the deterministic fault generator. */
  readonly seed?: number;
  /** Blocks between the head and the final block. */
  readonly finalLag?: number;
  /** Chance that a first send never reaches the node (answered "rate limited"). */
  readonly loseRequests?: number;
  /** Chance that a first send is accepted but its reply is lost. */
  readonly loseReplies?: number;
}
export async function startLifelikeNode(options: LifelikeOptions = {}) {
  const node = await startPaymentNode();
  let x = (options.seed ?? 1) * 7_919 + 17;
  const random = () => { x = (x * 1_103_515_245 + 12_345) % 2_147_483_648; return x / 2_147_483_648; };
  const life = {
    finalLag: options.finalLag ?? 3_600, loseRequests: options.loseRequests ?? 0, loseReplies: options.loseReplies ?? 0,
    /** Faults can be switched off for a calm end of a run. */
    faults: true,
    counts: { repeats: 0, nonceTaken: 0, lostRequests: 0, lostReplies: 0, dropped: 0 },
    chance(p: number) { return random() < p; },
    /** Advance the chain: `blocks` new blocks, maybe mined now, finality `finalLag` behind. */
    async advance(blocks: number, mine = true) {
      node.head += blocks;
      if (mine) await node.mine(node.head, true);
      node.final = Math.max(node.final, node.head - life.finalLag);
    },
    /** The node forgets every payment it has not mined yet, as a mempool may. */
    dropPending() {
      for (const [hash, tx] of node.accepted) if (!tx.mined) { node.accepted.delete(hash); life.counts.dropped++; }
    },
  };
  node.fault = (q, reply, request) => {
    if (q.method !== "eth_sendRawTransaction") return false;
    const raw = q.params[0] as Hex, known = [...node.accepted.values()].find(each => each.raw === raw);
    if (known) {
      life.counts.repeats++; node.raws.push(raw);
      return say(reply, q, { error: { code: -32000, message: known.mined ? "nonce too low" : "already known" } });
    }
    // One payment per nonce, as on any chain (one wallet sends here): a used nonce is refused, and a second payment with
    // the same fees never replaces a pending one.
    const nonce = parseTransaction(raw).nonce, same = [...node.accepted.values()].filter(each => parseTransaction(each.raw).nonce === nonce);
    if (same.length) {
      life.counts.nonceTaken++;
      return say(reply, q, { error: { code: -32000, message: same.some(each => each.mined) ? "nonce too low" : "replacement transaction underpriced" } });
    }
    if (life.faults && life.chance(life.loseRequests)) {
      life.counts.lostRequests++;
      return say(reply, q, { error: { code: -32005, message: "rate limited" } });
    }
    if (life.faults && life.chance(life.loseReplies)) {
      life.counts.lostReplies++;
      void node.accept(raw).then(() => request.socket.destroy());
      return true;
    }
    return false;
  };
  return Object.assign(node, { life });
}
export type LifelikeNode = Awaited<ReturnType<typeof startLifelikeNode>>;
