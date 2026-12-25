/** A disposable Base payment node. Real viem signing/decoding, never a real chain or funds. */
import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, parseTransaction, recoverTransactionAddress,
  toHex, type Address, type Hex, type TransactionSerializedEIP1559 } from "viem";
import { NETWORKS } from "../own-wallet/history.js";
import { say, startPretendNode, type PretendNode } from "./base-node.js";

export const feeAbi = parseAbi(["function getL1Fee(bytes) view returns (uint256)", "function getOperatorFee(uint256) view returns (uint256)"]);
export const ORACLE = "0x420000000000000000000000000000000000000F";
export const payee: Address = "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359";
export const payer: Address = "0x1111111111111111111111111111111111111111";

export async function startPaymentNode() {
  const base = await startPretendNode();
  const oldHash = base.hash;
  const hashes = new Map<number, Hex>();
  base.hash = index => hashes.get(index) ?? oldHash(index);
  const node = Object.assign(base, {
    gas: 60_000n, price: 1_000_000n, tip: 100_000n, l1: 10_000_000n, operator: 2_000_000n,
    externalNonce: 0, externalAt: 0, pendingNonce: undefined as number | undefined,
    raws: [] as Hex[],
    fault: undefined as PretendNode["instead"],
    mined: [] as { nonce: number; block: number }[],
    accepted: new Map<Hex, { raw: Hex; from: Address; mined: boolean }>(),
    async mine(block = node.head, success = true) {
      for (const [hash, tx] of node.accepted) {
        if (tx.mined) continue;
        const parsed = parseTransaction(tx.raw);
        if (parsed.nonce === undefined || !parsed.data) throw new Error("Bad test transaction");
        tx.mined = true;
        node.mined.push({ nonce: parsed.nonce, block });
        if (success) {
          const { args } = decodeFunctionData({ abi: parseAbi(["function transfer(address,uint256) returns (bool)"]), data: parsed.data });
          hashes.set(node.payments.length, hash);
          node.payments.push({ from: tx.from, to: args[0], units: args[1], block });
        }
      }
    },
    async accept(raw: Hex) {
      node.raws.push(raw);
      const hash = keccak256(raw);
      if (!raw.startsWith("0x02")) throw new Error("Expected EIP-1559");
      if (!node.accepted.has(hash)) node.accepted.set(hash, {
        raw, from: await recoverTransactionAddress({ serializedTransaction: raw as TransactionSerializedEIP1559 }), mined: false });
      return hash;
    },
  });
  node.wei = 1_000_000_000_000_000n;
  node.range = 50_000;
  node.instead = (q, reply, request) => {
    if (node.fault?.(q, reply, request)) return true;
    switch (q.method) {
      case "eth_gasPrice": return say(reply, q, { result: toHex(node.price) });
      case "eth_maxPriorityFeePerGas": return say(reply, q, { result: toHex(node.tip) });
      case "eth_estimateGas": return say(reply, q, { result: toHex(node.gas) });
      case "eth_call": {
        const { to, data } = q.params[0] as { to: string; data: Hex };
        if (to.toLowerCase() === ORACLE.toLowerCase()) {
          const { functionName } = decodeFunctionData({ abi: feeAbi, data });
          return say(reply, q, { result: encodeAbiParameters([{ type: "uint256" }], [functionName === "getL1Fee" ? node.l1 : node.operator]) });
        }
        if (to.toLowerCase() === NETWORKS[0].usdc.toLowerCase() && data.startsWith("0xa9059cbb")) {
          return say(reply, q, { result: encodeAbiParameters([{ type: "bool" }], [true]) });
        }
        return false;
      }
      case "eth_getTransactionCount": {
        const at = q.params[1] === "latest" || q.params[1] === "pending" ? node.head : Number(q.params[1]);
        const pending = q.params[1] === "pending" ? [...node.accepted.values()].filter(each => !each.mined).length : 0;
        const nonce = q.params[1] === "pending" && node.pendingNonce !== undefined ? node.pendingNonce
          : (node.externalAt <= at ? node.externalNonce : 0) + node.mined.filter(each => each.block <= at).length + pending;
        return say(reply, q, { result: toHex(nonce) });
      }
      case "eth_sendRawTransaction": {
        void node.accept(q.params[0] as Hex).then(hash => say(reply, q, { result: hash }));
        return true;
      }
      default: return false;
    }
  };
  return node;
}
export type PaymentNode = Awaited<ReturnType<typeof startPaymentNode>>;
