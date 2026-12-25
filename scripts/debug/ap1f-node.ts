/** AP1f compiled two-user proofs: disposable loopback node in a separate process.
 * The first payment cannot mine until run has rebroadcast it at a later real minute tick.
 * Every repeat is refused by the lifelike helper. Evidence contains no keys or signed bytes.
 * AP1F_WALLET, AP1F_EVIDENCE and AP1F_URL are required; never real funds or nodes. */
import fs from "node:fs";
import { decodeFunctionData, parseAbi, parseTransaction } from "viem";
import { startLifelikeNode } from "../../src/__tests__/lifelike-node.js";
import { payer } from "../../src/__tests__/payment-node.js";

const wallet = process.env.AP1F_WALLET;
const evidence = process.env.AP1F_EVIDENCE, url = process.env.AP1F_URL;
if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet) || !evidence || !url) throw new Error("Set AP1F proof inputs.");
const node = await startLifelikeNode({ seed: 6, finalLag: 30 });
node.payments.push({ from: payer, to: wallet as `0x${string}`, units: 1_000_000_000n, block: 20_000 });
fs.writeFileSync(url, node.url);
let busy = false;
const timer = setInterval(() => {
  if (busy) return;
  busy = true;
  void (async () => {
    node.headMs = Date.now();
    // A changing head is realistic: the service must tolerate a read spanning a new block.
    await node.life.advance(5, node.life.counts.repeats > 0);
    const transactions = [...node.accepted].map(([hash, tx]) => {
      const parsed = parseTransaction(tx.raw);
      const decoded = decodeFunctionData({ abi: parseAbi(["function transfer(address,uint256) returns (bool)"]), data: parsed.data! });
      return { hash, nonce: parsed.nonce, mined: tx.mined, to: decoded.args[0],
        amountCents: Number(decoded.args[1] / 10_000n), attempts: node.raws.filter(raw => raw === tx.raw).length };
    });
    const outgoing = node.payments.filter(each => each.from.toLowerCase() === wallet.toLowerCase());
    fs.writeFileSync(`${evidence}.tmp`, JSON.stringify({ ...node.life.counts, transactions,
      outgoing: outgoing.map(each => ({ to: each.to, amountCents: Number(each.units / 10_000n) })) }));
    fs.renameSync(`${evidence}.tmp`, evidence);
  })().catch(() => { process.exitCode = 1; clearInterval(timer); void node.stop(); }).finally(() => { busy = false; });
}, 500);
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => {
  clearInterval(timer); void node.stop().then(() => process.exit(0));
});
