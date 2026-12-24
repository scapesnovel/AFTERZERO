/** A pretend Base node on this machine: five blocks a second, dated in whole seconds, and a small USDC ledger. It answers what the
 * own wallet asks. The tests also read it with viem's client, so that a mistake here cannot hide one there. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { encodeAbiParameters, encodeEventTopics, erc20Abi, keccak256, toHex, type Address, type Hex } from "viem";
import { NETWORKS } from "../own-wallet/history.js";

export interface Payment { from: Address; to: Address; units: bigint; block: number; token?: Address }
export interface Question { id: number; method: string; params: unknown[] }

export async function startPretendNode() {
  const node = {
    url: "",
    chainId: 8453 as number,
    head: 50_000,
    final: 49_000,
    headMs: Math.floor(Date.now() / 1_000) * 1_000,
    /** The most blocks in one search for logs. */
    range: 2_000,
    wei: 0n,
    payments: [] as Payment[],
    asked: [] as Question[],
    /** Answers instead of the node when it returns true. */
    instead: undefined as ((question: Question, reply: http.ServerResponse, request: http.IncomingMessage) => boolean) | undefined,
    grow(blocks: number) {
      node.head += blocks;
      node.final += blocks;
      node.headMs += blocks * 200;
    },
    hash: (payment: number): Hex => keccak256(toHex(`payment ${payment}`)),
    ms: (block: number) => Math.floor((node.headMs - (node.head - block) * 200) / 1_000) * 1_000,
    stop: () => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }),
  };

  const usdc = () => NETWORKS.find(each => each.chainId === node.chainId)?.usdc ?? NETWORKS[0].usdc;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const refusal = { error: { code: -32602, message: "the words of the node" } };

  function logs(filter: { address: Address; fromBlock: Hex; toBlock: Hex; topics: (Hex | null)[] }) {
    const from = Number(filter.fromBlock), to = Number(filter.toBlock);
    if (to < from || to > node.head || to - from >= node.range) return refusal;
    return { result: node.payments.flatMap((payment, index) => {
      const topics = encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: payment }) as Hex[];
      const address = payment.token ?? usdc();
      const fits = same(address, filter.address) && payment.block >= from && payment.block <= to &&
        filter.topics.every((topic, i) => !topic || same(topic, topics[i]));
      return !fits ? [] : [{ address: address.toLowerCase(), topics, data: encodeAbiParameters([{ type: "uint256" }], [payment.units]),
        blockNumber: toHex(payment.block), blockHash: keccak256(toHex(payment.block)), transactionHash: node.hash(index),
        transactionIndex: "0x0", logIndex: toHex(index), removed: false }];
    }) };
  }
  function balance({ to, data }: { to: Address; data: Hex }, at: Hex) {
    if (!data.startsWith("0x70a08231")) return refusal; // balanceOf(address)
    const owner = `0x${data.slice(-40)}`;
    const total = node.payments.filter(each => same(each.token ?? usdc(), to) && each.block <= Number(at))
      .reduce((sum, each) => sum + (same(each.to, owner) ? each.units : 0n) - (same(each.from, owner) ? each.units : 0n), 0n);
    return { result: toHex(total, { size: 32 }) };
  }
  /** One transaction for each payment. Anybody can report a transfer of nothing, so that is none. */
  function sent(owner: string, at: Hex) {
    const count = node.payments.filter(each => same(each.from, owner) && each.units > 0n && each.block <= Number(at)).length;
    return { result: toHex(count) };
  }
  function answer({ method, params }: Question): object {
    switch (method) {
      case "eth_chainId": return { result: toHex(node.chainId) };
      case "eth_getBlockByNumber": {
        const number = params[0] === "latest" ? node.head : params[0] === "finalized" ? node.final : Number(params[0]);
        return { result: number > node.head ? null
          : { number: toHex(number), hash: keccak256(toHex(number)), timestamp: toHex(node.ms(number) / 1_000), transactions: [] } };
      }
      case "eth_getLogs": return logs(params[0] as Parameters<typeof logs>[0]);
      case "eth_call": return balance(params[0] as Parameters<typeof balance>[0], params[1] as Hex);
      case "eth_getBalance": return { result: toHex(node.wei) };
      case "eth_getTransactionCount": return sent(params[0] as Address, params[1] as Hex);
      default: return refusal;
    }
  }

  const server = http.createServer((request, reply) => {
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () => {
      const question = JSON.parse(body || '{"method":"none","params":[]}') as Question;
      node.asked.push(question);
      if (!node.instead?.(question, reply, request)) say(reply, question, answer(question));
    });
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  node.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  return node;
}
export type PretendNode = Awaited<ReturnType<typeof startPretendNode>>;

/** One JSON-RPC answer. `content` holds `result` or `error`, and can replace the version or the id. */
export function say(reply: http.ServerResponse, { id }: Question, content: object, status = 200): true {
  reply.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...content }));
  return true;
}
