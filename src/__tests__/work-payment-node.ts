/** The pretend Base node of W1 for the payments of E4f.3. It also shows the receipt of a transaction, written by viem's encoder and not by the code under test, and it keeps pace with the clock
 * of the test. */
import { encodeAbiParameters, encodeEventTopics, erc20Abi, keccak256, toHex, type Address } from "viem";
import { NETWORKS } from "../own-wallet/history.js";
import { say, startPretendNode, type Question } from "./base-node.js";

export const WALLET: Address = `0x${"1c".repeat(20)}`, PAYER: Address = `0x${"a0".repeat(20)}`, STRANGER: Address = `0x${"b7".repeat(20)}`;
export async function paymentNode() {
  const node = await startPretendNode();
  const it = {
    node, methods: () => node.asked.map(each => each.method),
    /** What a test makes of a receipt before it goes out. */
    change: (receipt: Record<string, unknown>): unknown => receipt,
    /** Answers instead, when it returns something. */
    instead: (_question: Question): { status?: number; content: object } | "never" | null => null,
    /** The newest block is of this moment. */
    follow() { node.grow(Math.max(0, Math.floor((Date.now() - node.headMs) / 200))); },
    /** A transfer in the newest block, as a service names it. */
    pay({ from = PAYER, to = WALLET, units = 10_000n, token }: { from?: Address; to?: Address; units?: bigint; token?: Address } = {}): string {
      it.follow(); const index = node.payments.push({ from, to, units, block: node.head, token }) - 1; return `${node.hash(index)}:${index}`;
    },
    income: () => ({ wallet: WALLET as string, node: node.url.slice(0, -1) }),
    close: () => node.stop(),
  };
  const receipt = (hash: unknown) => {
    const index = node.payments.findIndex((_, i) => node.hash(i) === hash); if (index < 0) return null;
    const { from, to, units, block, token = NETWORKS[0].usdc } = node.payments[index];
    return it.change({ transactionHash: hash, status: "0x1", blockNumber: toHex(block), blockHash: keccak256(toHex(block)), from, to: token, logs: [{ address: token, logIndex: toHex(index), removed: false,
      topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }), data: encodeAbiParameters([{ type: "uint256" }], [units]) }] });
  };
  node.instead = (question, reply) => {
    it.follow(); const other = it.instead(question); if (other === "never") return true;
    if (other) return say(reply, question, other.content, other.status);
    return question.method === "eth_getTransactionReceipt" && say(reply, question, { result: receipt(question.params[0]) });
  };
  return it;
}
