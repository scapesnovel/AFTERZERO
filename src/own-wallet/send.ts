/** Trusted signer only: the operator command or isolated policy releaser, never a model tool.
 * Construct a real Base USDC transfer; callers durably store it before broadcast. */
import type Database from "better-sqlite3";
import {
  decodeFunctionData, encodeFunctionData, erc20Abi, getAddress, isAddress, keccak256,
  parseAbi, parseTransaction, recoverTransactionAddress, serializeTransaction, toHex,
  type Address, type Hex, type PrivateKeyAccount, type TransactionSerializedEIP1559,
} from "viem";
import { refuse } from "../proposals/store.js";
import { NETWORKS } from "./history.js";
import { broken, NodeError, quantity, readHead, whole, type BaseNode } from "./node.js";
import { UNITS_PER_CENT, type WalletPayment } from "./payments.js";
import { BASE, readSigned, requirePayment, requireReady, requireUnsettled, storeSigned, type Signed } from "./release.js";

export const FEE_LIMIT_WEI = 200_000_000_000_000n; // 0.0002 ETH, at the pre-sign check.
const USDC = NETWORKS[0].usdc;
const ORACLE = "0x420000000000000000000000000000000000000F";
const FEE_ABI = parseAbi([
  "function getL1Fee(bytes) view returns (uint256)",
  "function getOperatorFee(uint256) view returns (uint256)",
]);

/** Both repeated values are checked before a key is opened or a node is asked. */
export function authorizePayment(db: Database.Database, id: number, recipient: string, amountCents: number): WalletPayment {
  const payment = requirePayment(db, id);
  requireUnsettled(payment);
  if (!isAddress(recipient) || getAddress(recipient) !== payment.to || amountCents !== payment.amountCents) {
    refuse("The recipient and the whole-cent USDC amount must match the proposed payment exactly.");
  }
  requireNoAutomaticTwin(db, payment);
  return payment;
}

/** Thirty days, as the automatic releaser's duplicate window (auto-releaser.ts). */
const TWIN_WINDOW_MS = 30 * 86_400_000;
/** Never the same bill twice: an automatic payment to the same recipient for the same whole-cent
 * amount that is open, under way, or confirmed within the window may be this very bill. */
function requireNoAutomaticTwin(db: Database.Database, payment: WalletPayment): void {
  const twin = db.prepare<[number, string, number, number], number>(`SELECT id FROM wallet_payments WHERE id != ?
    AND lower(recipient) = lower(?) AND amount_cents = ? AND reason LIKE 'Automatic canonical obligation %'
    AND (outcome IS NULL OR (outcome = 'confirmed' AND coalesce(decided_ms, signed_ms, created_ms) > ?))`)
    .pluck().get(payment.id, payment.to, payment.amountCents, Date.now() - TWIN_WINDOW_MS);
  if (twin !== undefined) {
    refuse(`Automatic payment ${twin} pays the same recipient the same amount, so this may be the same bill. ` +
      "Nothing was signed. Check the automatic status first; cancel the automatic bill if this one should be paid by hand.");
  }
}

/** An ABI uint256, not a short RPC quantity or a missing result mistaken for zero. */
function abiUint(value: unknown): bigint {
  return typeof value === "string" && /^0x[0-9a-f]{64}$/i.test(value) ? BigInt(value) : broken();
}

async function oracleFee(node: BaseNode, data: Hex, at: Hex, component: string): Promise<bigint> {
  try { return abiUint(await node.call("eth_call", { to: ORACLE, data }, at)); }
  catch { throw new NodeError(`The ${component} fee is unknown. Nothing was signed.`); }
}

/** Verify the stored transaction independently of the signer before using it, including on retries.
 * Library parsing and signer recovery check functional correctness, not a new signature algorithm. */
export async function checkSigned(signed: Signed, payment: WalletPayment, address: Address): Promise<void> {
  const { raw, txHash, nonce } = signed;
  if (!/^0x02[0-9a-f]+$/.test(raw) || raw.length % 2 || keccak256(raw) !== txHash) throw new Error("Invalid stored payment");
  const serializedTransaction = raw as TransactionSerializedEIP1559;
  const tx = parseTransaction(serializedTransaction);
  if (!tx.data) throw new Error("Missing transfer");
  const { functionName, args } = decodeFunctionData({ abi: erc20Abi, data: tx.data });
  const expected = encodeFunctionData({ abi: erc20Abi, functionName: "transfer",
    args: [payment.to, BigInt(payment.amountCents) * BigInt(UNITS_PER_CENT)] });
  if (tx.type !== "eip1559" || tx.chainId !== BASE || tx.nonce !== nonce || tx.to?.toLowerCase() !== USDC.toLowerCase() ||
      (tx.value ?? 0n) !== 0n || tx.data !== expected || functionName !== "transfer" || !args ||
      !tx.gas || !tx.maxFeePerGas || (tx.maxPriorityFeePerGas ?? 0n) > tx.maxFeePerGas ||
      tx.gas * tx.maxFeePerGas > FEE_LIMIT_WEI || (tx.accessList?.length ?? 0) !== 0 ||
      await recoverTransactionAddress({ serializedTransaction }) !== address) {
    throw new Error("The stored signature is not this payment");
  }
}

/** Shared reviewed kernel. The automatic releaser supplies a protected reservation/stop check
 * immediately before the key is used; manual pay keeps its exact-facts authorization. */
export async function preparePaymentSignature(db: Database.Database, payment: WalletPayment, account: PrivateKeyAccount,
  node: BaseNode, beforeSigning: (nonce: number) => void = () => {}): Promise<Signed> {
  const nonce = requireReady(db, payment);
  const head = await readHead(node);
  const at = toHex(head.number), address = account.address;
  const latest = whole(await node.call("eth_getTransactionCount", address, at));
  const pending = whole(await node.call("eth_getTransactionCount", address, "pending"));
  if (latest !== nonce || pending !== nonce) {
    refuse("The node knows another sent or pending transaction. Run sync until the records catch up. Nothing was signed.");
  }
  const data = encodeFunctionData({ abi: erc20Abi, functionName: "transfer",
    args: [payment.to, BigInt(payment.amountCents) * BigInt(UNITS_PER_CENT)] });
  const units = abiUint(await node.call("eth_call", { to: USDC,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [address] }) }, at));
  if (units < BigInt(payment.amountCents) * BigInt(UNITS_PER_CENT)) refuse("There is not enough USDC. Nothing was signed.");
  const wei = quantity(await node.call("eth_getBalance", address, at));
  const request = { from: address, to: USDC, data, value: "0x0" };
  try {
    if (abiUint(await node.call("eth_call", request, "pending")) !== 1n) throw new Error();
  } catch { return refuse("The node does not expect this USDC payment to succeed. Nothing was signed."); }
  const gas = quantity(await node.call("eth_estimateGas", request));
  const price = quantity(await node.call("eth_gasPrice"));
  const tip = quantity(await node.call("eth_maxPriorityFeePerGas"));
  if (!gas || !price || tip > price * 2n) return broken();
  const transaction = { type: "eip1559", chainId: BASE, nonce, to: USDC, data, value: 0n,
    gas, maxFeePerGas: price * 2n, maxPriorityFeePerGas: tip } as const;
  const unsigned = serializeTransaction(transaction);
  // Ask Base's own oracle for both components, not a local upgrade-dependent operator-fee formula.
  // Missing/unsupported calls fail closed. No catch-and-return-zero fee helper.
  const l1 = await oracleFee(node, encodeFunctionData({ abi: FEE_ABI, functionName: "getL1Fee", args: [unsigned] }), at, "L1 data");
  const operator = await oracleFee(node, encodeFunctionData({ abi: FEE_ABI, functionName: "getOperatorFee", args: [gas] }), at, "operator");
  const budget = 2n * (gas * price + l1 + operator);
  if (budget > FEE_LIMIT_WEI) refuse("Twice the current total fee exceeds 0.0002 ETH. Nothing was signed.");
  if (budget > wei) refuse("There is not enough ETH for twice the current total fee. Nothing was signed.");
  beforeSigning(nonce);
  const raw = await account.signTransaction(transaction);
  const signed = { raw, txHash: keccak256(raw), nonce };
  await checkSigned(signed, payment, address);
  // The write-lock check in storeSigned revalidates local state. Another concurrent command can
  // win; only the bytes read back from storage, never this uncommitted signature, may leave.
  return signed;
}

export async function sendPayment(db: Database.Database, payment: WalletPayment, account: PrivateKeyAccount, node: BaseNode): Promise<void> {
  if (whole(await node.call("eth_chainId")) !== BASE) refuse("Payments are only for USDC on Base, never a test network. Nothing was sent.");
  await readHead(node);
  let signed: Signed;
  if (payment.status === "under_way") signed = readSigned(db, payment.id);
  else {
    const candidate = await preparePaymentSignature(db, payment, account, node);
    // FULL sync in WAL mode makes the signature's COMMIT durable before any broadcast. Restoring
    // NORMAL happens only when this operator connection is closed, not before the durable commit.
    db.pragma("synchronous = FULL");
    signed = storeSigned(db, payment.id, candidate);
  }
  await checkSigned(signed, payment, account.address);
  try {
    const hash = await node.call("eth_sendRawTransaction", signed.raw);
    if (hash !== signed.txHash) broken();
  } catch {
    throw new NodeError(`Payment ${payment.id} is signed and may be on its way. Run sync, or repeat the exact pay command to send the same bytes. Never make a replacement payment.`);
  }
}
