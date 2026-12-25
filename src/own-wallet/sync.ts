/** Every USDC transfer from or to the own wallet, then its balance, from one node. A transfer is recorded
 * when its block is final. Nothing is kept unless the network, the time and the coin are right. */
import type Database from "better-sqlite3";
import { decodeEventLog, encodeEventTopics, encodeFunctionData, erc20Abi, getAddress, toHex, type Address, type Hex } from "viem";
import { NETWORKS, isRecorded, recordTransfers, saveReading, searchedThrough, startSearch, type Transfer } from "./history.js";
import { NodeError, broken, quantity, readBlock, readHead, whole, type BaseNode } from "./node.js";
import type { OwnWallet } from "./record.js";
import { BASE, settlePayment } from "./release.js";

const DAY_MS = 86_400_000;
/** Blocks per search. Nodes allow very different numbers, so a refused or slow search is halved until it works.
 * Base makes 432,000 blocks a day. With LEAST per search a single day would already take hours. */
const RANGE = 50_000;
const LEAST = 100;

interface Scope { readonly node: BaseNode; readonly usdc: Address; readonly address: Address; range: number }
type Found = Omit<Transfer, "blockMs">;
type Log = Partial<Record<"address" | "topics" | "data" | "blockNumber" | "transactionHash" | "logIndex" | "removed", unknown>>;

/** Zero amounts are a known trick to place a false address, and a payment to itself moves nothing. */
function decode(log: Log, { usdc, address }: Scope, from: number, to: number): Found | undefined {
  let args: { from: Address; to: Address; value: bigint };
  try { ({ args } = decodeEventLog({ abi: erc20Abi, eventName: "Transfer", topics: log.topics as [Hex, Hex, Hex], data: log.data as Hex })); }
  catch { return broken(); }
  const incoming = args.to === address;
  const block = whole(log.blockNumber), txHash = String(log.transactionHash).toLowerCase();
  if (log.removed || String(log.address).toLowerCase() !== usdc.toLowerCase() || block < from || block > to ||
      !/^0x[0-9a-f]{64}$/.test(txHash) || (!incoming && args.from !== address) || args.value > Number.MAX_SAFE_INTEGER) broken();
  if (args.value === 0n || args.from === args.to) return undefined;
  return { txHash, logIndex: whole(log.logIndex), block, direction: incoming ? "in" : "out",
    counterparty: incoming ? args.from : args.to, units: Number(args.value) };
}

async function transfers(scope: Scope, from: number, to: number): Promise<Found[]> {
  const found: Found[] = [];
  for (const args of [{ to: scope.address }, { from: scope.address }]) {
    const logs = await scope.node.call("eth_getLogs", { address: scope.usdc, fromBlock: toHex(from), toBlock: toHex(to),
      topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args }) });
    if (!Array.isArray(logs)) broken();
    for (const log of logs) {
      const transfer = decode(log, scope, from, to);
      if (transfer) found.push(transfer);
    }
  }
  return found.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
}

async function* search(scope: Scope, from: number, to: number) {
  while (from <= to) {
    const end = Math.min(to, from + scope.range - 1);
    let found: Found[];
    try { found = await transfers(scope, from, end); }
    catch (error) {
      if (!(error instanceof NodeError) || error.kind !== "refused") throw error;
      if (end - from < LEAST) {
        throw new NodeError("The node allows no search for transfers (eth_getLogs), or only in very few blocks. Name one that allows 1,000 or more.");
      }
      scope.range = Math.ceil((end - from + 1) / 2);
      continue;
    }
    yield { end, found };
    from = end + 1;
  }
}

export async function syncWallet(db: Database.Database, wallet: OwnWallet, node: BaseNode): Promise<void> {
  const keep = (saved: boolean) => {
    if (!saved) throw new NodeError("Another sync is running, or this node is behind the one before. Try again in a moment.");
  };
  const chainId = whole(await node.call("eth_chainId"));
  const network = NETWORKS.find(each => each.chainId === chainId);
  if (!network) throw new NodeError("The node is on another network. Name one for Base or for its test network Base Sepolia.");
  const address = getAddress(wallet.address);
  const scope: Scope = { node, usdc: network.usdc, address, range: RANGE };

  let head = await readHead(node);
  const final = await readBlock(node, "finalized");
  if (final.number > head.number) broken();
  if (head.ms - final.ms > DAY_MS) throw new NodeError("The node has not reported a final block for more than a day.");

  let searched = searchedThrough(db, chainId);
  if (searched === undefined) {
    // Nobody knew the address before it was made. One day more, in case the clock was wrong then.
    let start = final;
    for (let back = 1_024; start.number > 0 && start.ms > wallet.createdMs - DAY_MS; back *= 2) {
      start = await readBlock(node, Math.max(0, final.number - back));
    }
    searched = start.number;
    keep(startSearch(db, chainId, searched));
  }
  for await (const { end, found } of search(scope, searched + 1, final.number)) {
    const dated: Transfer[] = [];
    for (const each of found) {
      if (!isRecorded(db, chainId, each)) dated.push({ ...each, blockMs: (await readBlock(node, each.block)).ms });
    }
    keep(recordTransfers(db, chainId, searched, end, dated));
    searched = end;
  }

  head = await readHead(node);
  let pendingIn = 0, pendingOut = 0;
  for await (const { found } of search(scope, searched + 1, head.number)) {
    for (const each of found) {
      if (isRecorded(db, chainId, each)) continue;
      if (each.direction === "in") pendingIn += each.units;
      else pendingOut += each.units;
    }
  }
  const at = toHex(head.number);
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] });
  const units = whole(await node.call("eth_call", { to: network.usdc, data }, at));
  const wei = quantity(await node.call("eth_getBalance", address, at)).toString();
  const sent = whole(await node.call("eth_getTransactionCount", address, at));
  const underway = chainId === BASE ? db.prepare<[], { id: number; nonce: number }>(
    "SELECT id, nonce FROM wallet_payments WHERE signed_ms IS NOT NULL AND outcome IS NULL").all() : [];
  const finalSent = underway.length ? whole(await node.call("eth_getTransactionCount", address, toHex(final.number))) : undefined;
  // The complete reading and each resulting expense/outcome commit together. Transfers found along
  // the way are already durable; a stopped or failed sync can safely finish settlement next time.
  db.transaction(() => {
    keep(saveReading(db, chainId, searched, { block: head.number, blockMs: head.ms, units, wei, pendingIn, pendingOut, sent }));
    for (const payment of underway) {
      settlePayment(db, payment.id, finalSent !== undefined && finalSent > payment.nonce ? final.number : undefined);
    }
  }).immediate();
}
