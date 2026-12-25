/** Real Base USDC signing against a loopback pretend node; all wallets/funds/state are disposable. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { decodeFunctionData, erc20Abi, keccak256, parseTransaction, toHex, type Hex, type PrivateKeyAccount } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { parseOwnWalletCommand, runOwnWalletCommand } from "../own-wallet/command.js";
import { NETWORKS } from "../own-wallet/history.js";
import { connectNode } from "../own-wallet/node.js";
import { proposePayment, readPayment } from "../own-wallet/payments.js";
import { readOwnWallet } from "../own-wallet/record.js";
import * as release from "../own-wallet/release.js";
import { openSealed, readSealed } from "../own-wallet/sealed-key.js";
import { authorizePayment, checkSigned, FEE_LIMIT_WEI, sendPayment } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import { say } from "./base-node.js";
import { feeAbi, ORACLE, payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));

let root: string, home: string, db: Database.Database, node: PaymentNode, account: PrivateKeyAccount, keyFile: string, sealedKey: string;
const draft = { to: payee, amountCents: 123, category: "infrastructure", reason: "Test service" } as const;
const run = (...args: string[]) => runOwnWalletCommand(parseOwnWalletCommand(args));
const options = (id = 1) => ["pay", String(id), payee, "1.23", "--key-file", keyFile];
const pay = (id = 1) => run(...options(id));
const signed = (id = 1) => release.readSigned(db, id);
const nodeClient = () => connectNode(new URL(node.url));
const send = () => sendPayment(db, authorizePayment(db, 1, payee, 123), account, nodeClient());
const entries = () => db.prepare("SELECT * FROM ledger_entries").all();
const stored = () => db.prepare("SELECT nonce, tx_hash, raw, signed_ms, outcome FROM wallet_payments").all();
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-send-"));
  home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  keyFile = path.join(root, "operator.key");
  fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("AUTOMATON_RPC_URL", "");
  saveNewLocalConfig();
  const state = createDatabase(path.join(home, ".afterzero", "state.db"));
  getOrCreateLocalIdentity(state);
  db = state.raw;
  const backup = path.join(root, "backup.wallet");
  await run("create", backup, "--key-file", keyFile);
  await run("verify", backup, "--key-file", keyFile);
  sealedKey = path.join(home, ".afterzero", "own-wallet.key");
  account = openSealed(readSealed(sealedKey), fs.readFileSync(keyFile)).account;
  node = await startPaymentNode();
  vi.stubEnv("AFTERZERO_RPC_URL", node.url);
  node.payments.push({ from: payer, to: account.address, units: 10_000_000n, block: 20_000 });
  await run("sync");
  proposePayment(db, draft);
});
afterEach(async () => {
  await node.stop();
  if (db.open) db.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});
it("signs a real, exact Base USDC transfer and broadcasts only its durable read-back", async () => {
  const before = node.accept;
  vi.spyOn(node, "accept").mockImplementation(async raw => {
    expect(release.readSigned(db, 1).raw).toBe(raw); // A separate command connection has committed it.
    return before(raw);
  });
  const result = await pay();
  expect(result).toMatchObject({ action: "pay", payment: { id: 1, status: "under_way", recipient: payee, usdc: "1.23" } });
  const saved = signed(), parsed = parseTransaction(saved.raw);
  expect({ ...parsed, value: parsed.value ?? 0n }).toMatchObject({ type: "eip1559", chainId: 8453, nonce: 0, to: NETWORKS[0].usdc.toLowerCase(),
    value: 0n, gas: node.gas, maxFeePerGas: node.price * 2n, maxPriorityFeePerGas: node.tip });
  expect(decodeFunctionData({ abi: erc20Abi, data: parsed.data! })).toEqual({ functionName: "transfer", args: [payee, 1_230_000n] });
  await checkSigned(saved, readPayment(db, 1)!, account.address);
  expect(saved.txHash).toBe(keccak256(saved.raw));
  expect(node.raws).toEqual([saved.raw]);
  expect(JSON.stringify(result)).not.toContain(saved.raw);
  expect(entries()).toEqual([]);
});
it("repeats exactly the stored bytes after a restart, never signs a second transaction", async () => {
  await pay();
  const before = stored(), raw = signed().raw;
  // The new release has its own connection and opens the sealed wallet again. No new preflight
  // occurs: the already-broadcast nonce may now be pending or used.
  node.price = 100_000_000_000n;
  node.wei = 0n;
  node.fault = (q, reply) => q.method === "eth_estimateGas" ? say(reply, q, { error: { code: -1 } }) : false;
  await pay();
  expect(node.raws).toEqual([raw, raw]);
  expect(stored()).toEqual(before);
  expect(node.accepted.size).toBe(1);
});
it.each([
  ["pay"], ["pay", "1", payee, "1.23"], ["pay", "0", payee, "1.23", "--key-file", "/key"],
  ["pay", "01", payee, "1.23", "--key-file", "/key"], ["pay", "1", "", "1.23", "--key-file", "/key"],
  ["pay", "1", "0x123", "1.23", "--key-file", "/key"], ["pay", "1", payee, "0", "--key-file", "/key"],
  ["pay", "1", payee, "0.001", "--key-file", "/key"], ["pay", "1", payee, "1.230", "--key-file", "/key"],
  ["pay", "1", payee, "-1", "--key-file", "/key"], ["pay", "1", payee, "1e2", "--key-file", "/key"],
  ["pay", "1", payee, "1,23", "--key-file", "/key"], ["pay", "1", payee, "01.23", "--key-file", "/key"],
  ["pay", "1", payee, "9007199254.75", "--key-file", "/key"], ["pay", "1", payee, "1.23", "--key-file", "relative"],
  ["pay", "1", payee, "1.23", "--key-file", "/key", "extra"],
])("refuses malformed release %j", (...args) => {
  expect(() => parseOwnWalletCommand(args)).toThrow(/Invalid wallet command/);
  expect(node.raws).toEqual([]);
  expect(readPayment(db, 1)?.status).toBe("open");
});
it.each([["0.01", 1], ["1", 100], ["1.2", 120], ["1.20", 120], ["9007199254.74", 900719925474]])(
  "reads %s as exact whole cents", (text, amountCents) => {
    expect(parseOwnWalletCommand(["pay", "1", payee, String(text), "--key-file", keyFile])).toMatchObject({ amountCents });
  });
it.each([
  [payer, "1.23"], [NETWORKS[0].usdc, "1.23"], ["0x0000000000000000000000000000000000000000", "1.23"],
  ["0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d358", "1.23"], [payee, "1.24"],
])("requires both repeated facts before reading the key or network", async (to, amount) => {
  fs.unlinkSync(keyFile);
  const before = node.asked.length;
  await expect(run("pay", "1", to, amount, "--key-file", keyFile)).rejects.toThrow(/match.*exactly/);
  expect(node.asked).toHaveLength(before);
  expect(readPayment(db, 1)?.status).toBe("open");
});
it.each(["missing", "wrong", "public", "missing-sealed", "changed-sealed", "different-wallet"] as const)(
  "refuses %s key material without a network call", async kind => {
    if (kind === "missing") fs.unlinkSync(keyFile);
    if (kind === "wrong") fs.writeFileSync(keyFile, randomBytes(32));
    if (kind === "public") fs.chmodSync(keyFile, 0o644);
    if (kind === "missing-sealed") fs.unlinkSync(sealedKey);
    if (kind === "changed-sealed") {
      const bytes = fs.readFileSync(sealedKey); bytes[30] ^= 1; fs.writeFileSync(sealedKey, bytes);
    }
    if (kind === "different-wallet") {
      const { newSealedWallet } = await import("../own-wallet/sealed-key.js");
      fs.writeFileSync(sealedKey, newSealedWallet(fs.readFileSync(keyFile), 1).sealed);
    }
    const before = node.asked.length;
    const failure = await pay().catch(error => String(error));
    expect(typeof failure).toBe("string");
    expect(failure).not.toContain(root);
    expect(node.asked).toHaveLength(before);
    expect(readPayment(db, 1)?.status).toBe("open");
  });
it.each([1, 84532])("refuses network %i without signing", async chain => {
  node.chainId = chain;
  await expect(pay()).rejects.toThrow(/only.*Base/);
  expect(readPayment(db, 1)?.status).toBe("open");
  expect(node.raws).toEqual([]);
});
it.each(["unsynced", "mismatch", "outgoing", "nonce", "pending", "USDC", "ETH", "fee", "simulation", "unknown balance"] as const)(
  "refuses %s before signing", async kind => {
    if (kind === "unsynced") db.prepare("DELETE FROM wallet_balances").run();
    if (kind === "mismatch") db.prepare("UPDATE wallet_balances SET matches = 0").run();
    if (kind === "outgoing") db.prepare("UPDATE wallet_balances SET pending_out = 1").run();
    if (kind === "nonce") node.externalNonce = 1;
    if (kind === "pending") node.pendingNonce = 1;
    if (kind === "USDC") node.payments = [];
    if (kind === "ETH") node.wei = 1n;
    if (kind === "fee") node.price = FEE_LIMIT_WEI;
    if (kind === "simulation") node.fault = (q, reply) => q.method === "eth_call" &&
      (q.params[0] as { data: string }).data.startsWith("0xa9059cbb") ? say(reply, q, { result: toHex(0, { size: 32 }) }) : false;
    if (kind === "unknown balance") node.fault = (q, reply) => q.method === "eth_getBalance" ? say(reply, q, { result: null }) : false;
    await expect(pay()).rejects.toThrow();
    expect(readPayment(db, 1)?.status).toBe("open");
    expect(node.raws).toEqual([]);
  });
it.each(["eth_estimateGas", "eth_gasPrice", "eth_maxPriorityFeePerGas", "L1 data", "operator"])(
  "refuses an unknown %s fee component", async component => {
    node.fault = (q, reply) => {
      const request = q.params[0] as { to?: string; data?: Hex };
      const oracle = q.method === "eth_call" && request.to?.toLowerCase() === ORACLE.toLowerCase();
      const name = oracle && request.data ? decodeFunctionData({ abi: feeAbi, data: request.data }).functionName : "";
      return q.method === component || (component === "L1 data" && name === "getL1Fee") || (component === "operator" && name === "getOperatorFee")
        ? say(reply, q, { result: "0x" }) : false;
    };
    await expect(pay()).rejects.toThrow();
    expect(readPayment(db, 1)?.status).toBe("open");
    expect(node.raws).toEqual([]);
  });
it.each(["L1 data", "operator"])("counts %s fees toward both limit and ETH coverage", async component => {
  node[component === "L1 data" ? "l1" : "operator"] = FEE_LIMIT_WEI / 2n;
  await expect(pay()).rejects.toThrow(/exceeds 0.0002 ETH/);
  expect(node.raws).toEqual([]);
  node[component === "L1 data" ? "l1" : "operator"] = 1_000_000_000_000n;
  node.wei = 1_000_000_000_000n;
  await expect(pay()).rejects.toThrow(/not enough ETH/);
  expect(readPayment(db, 1)?.status).toBe("open");
});
it("allows the exact doubled-fee and ETH boundary, but refuses a one-wei excess", async () => {
  node.gas = 1n; node.price = 1n; node.tip = 0n; node.operator = 0n;
  node.l1 = FEE_LIMIT_WEI / 2n; node.wei = FEE_LIMIT_WEI;
  await expect(pay()).rejects.toThrow(/exceeds/);
  node.l1--;
  await pay();
  expect(node.raws).toHaveLength(1);
});
it("refuses another payment under way, and cannot reject or reuse an ended one", async () => {
  await pay();
  proposePayment(db, { ...draft, reason: "Second payment" });
  await expect(pay(2)).rejects.toThrow(/under way/);
  await expect(run("reject", "1")).rejects.toThrow(/cannot be taken back/);
  await node.mine(node.final + 1); node.final++;
  await run("sync");
  expect(readPayment(db, 1)?.status).toBe("confirmed");
  await expect(pay()).rejects.toThrow(/already confirmed/);
  expect(node.accepted.size).toBe(1);
});
it("a failure before persistence sends nothing and a retry can safely sign", async () => {
  db.exec("CREATE TRIGGER stop_test BEFORE UPDATE ON wallet_payments WHEN NEW.signed_ms IS NOT NULL BEGIN SELECT RAISE(ABORT, 'test disk failure'); END");
  await expect(send()).rejects.toThrow("test disk failure");
  expect([readPayment(db, 1)?.status, node.raws]).toEqual(["open", []]);
  db.exec("DROP TRIGGER stop_test");
  await pay();
  expect(node.accepted.size).toBe(1);
});
it("a failure just after the durable write retries its stored signature without signing again", async () => {
  const original = release.storeSigned;
  vi.spyOn(release, "storeSigned").mockImplementationOnce((...args) => { original(...args); throw new Error("test power loss"); });
  await expect(send()).rejects.toThrow("test power loss");
  expect([readPayment(db, 1)?.status, node.raws]).toEqual(["under_way", []]);
  const raw = signed().raw, signer = vi.spyOn(account, "signTransaction");
  await send();
  expect(node.raws).toEqual([raw]);
  expect(signer).not.toHaveBeenCalled();
  expect(db.pragma("synchronous", { simple: true })).toBe(2);
});
it("a lost broadcast response may retry, but all attempts and the later release are one transaction", async () => {
  node.fault = (q, reply) => {
    if (q.method !== "eth_sendRawTransaction") return false;
    void node.accept(q.params[0] as Hex).then(() => reply.socket?.destroy());
    return true;
  };
  await expect(pay()).rejects.toThrow(/signed and may be on its way/);
  const raw = signed().raw;
  expect(node.raws.length).toBeGreaterThan(0);
  expect(new Set(node.raws)).toEqual(new Set([raw]));
  node.fault = undefined;
  await pay();
  expect(node.accepted.size).toBe(1);
  expect(new Set(node.raws)).toEqual(new Set([raw]));
});
it("refuses a bad broadcast hash without forgetting the signed payment", async () => {
  node.fault = (q, reply) => q.method === "eth_sendRawTransaction" ? say(reply, q, { result: `0x${"f".repeat(64)}` }) : false;
  await expect(pay()).rejects.toThrow(/may be on its way/);
  expect(readPayment(db, 1)?.status).toBe("under_way");
  node.fault = undefined;
  await pay();
  expect(node.raws).toEqual([signed().raw]);
});
it("simultaneous releases of the same proposal broadcast one stored signature", async () => {
  const result = await Promise.allSettled([pay(), pay(), pay()]);
  expect(result.some(each => each.status === "fulfilled")).toBe(true);
  expect(node.accepted.size).toBe(1);
  expect(new Set(node.raws)).toEqual(new Set([signed().raw]));
});
it("simultaneous different proposals cannot both be signed or broadcast", async () => {
  proposePayment(db, { ...draft, reason: "Second payment" });
  await Promise.allSettled([pay(), pay(2)]);
  expect(db.prepare("SELECT count(*) FROM wallet_payments WHERE signed_ms IS NOT NULL").pluck().get()).toBe(1);
  expect(node.accepted.size).toBe(1);
});
it("checks signer output before persistence, and stored bytes again before a retry", async () => {
  const payment = readPayment(db, 1)!;
  const wrong = await account.signTransaction({ type: "eip1559", chainId: 8453, nonce: 0, gas: 21_000n,
    to: payee, value: 1n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n });
  vi.spyOn(account, "signTransaction").mockResolvedValueOnce(wrong);
  await expect(send()).rejects.toThrow();
  expect(readPayment(db, 1)?.status).toBe("open");
  release.storeSigned(db, 1, { raw: wrong, txHash: keccak256(wrong), nonce: 0 });
  await expect(sendPayment(db, { ...payment, status: "under_way" }, account, nodeClient())).rejects.toThrow();
  expect(node.raws).toEqual([]);
});
it("sync confirms successful transactions and records failed ones without an expense", async () => {
  await pay();
  await node.mine(node.final + 1, false); node.final++;
  await run("sync");
  expect([readPayment(db, 1)?.status, entries()]).toEqual(["failed", []]);
  proposePayment(db, { ...draft, reason: "New operator decision after failure" });
  await pay(2);
  expect(signed(2).nonce).toBe(1);
  await node.mine(node.final + 1); node.final++;
  await run("sync");
  expect(readPayment(db, 2)?.status).toBe("confirmed");
  expect(entries()).toMatchObject([{ reference: "payment:2", amount_cents: 123 }]);
});
it("keeps the last good reading and payment under way when the node fails during finalization", async () => {
  await pay();
  await node.mine(node.final + 1); node.final++;
  node.fault = (q, reply) => q.method === "eth_getBalance" ? say(reply, q, { result: null }) : false;
  await expect(run("sync")).rejects.toThrow(/unknown/);
  expect([readPayment(db, 1)?.status, entries()]).toEqual(["under_way", []]);
  node.fault = undefined;
  await run("sync");
  expect(readPayment(db, 1)?.status).toBe("confirmed");
  expect(readOwnWallet(db)?.address).toBe(account.address);
});
