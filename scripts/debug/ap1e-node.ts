/**
 * Purpose: a disposable loopback Base node for scripts/debug/ap1e-two-users.sh (AP1e, 25.12.2026). It funds
 * one wallet with pretend USDC/ETH, accepts real signed transactions, mines and finalizes them every 500 ms and
 * keeps its block times current. Never a real chain, node or funds.
 * Run: AP1E_WALLET=0x... node --import tsx scripts/debug/ap1e-node.ts  (prints its URL, then runs until killed)
 */
import { payer, startPaymentNode } from "../../src/__tests__/payment-node.js";

const wallet = process.env.AP1E_WALLET as `0x${string}` | undefined;
if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) throw new Error("Set AP1E_WALLET to the wallet address.");
const node = await startPaymentNode();
node.payments.push({ from: payer, to: wallet, units: 1_000_000_000n, block: 20_000 });
process.stdout.write(`${node.url}\n`);
setInterval(() => {
  node.headMs = Date.now(); node.head += 5;
  void node.mine(node.head).then(() => { node.final = node.head; });
}, 500);
