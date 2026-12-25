/** Real established-library Base signing; disposable wallets and loopback pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { decodeFunctionData, erc20Abi, parseTransaction, type Hex, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore, requestAutomaticStop } from "../own-wallet/auto-store.js";
import { NETWORKS } from "../own-wallet/history.js";
import { connectNode, type BaseNode } from "../own-wallet/node.js";
import { proposePayment, readPayment } from "../own-wallet/payments.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { say } from "./base-node.js";
import { feeAbi, ORACLE, payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));
let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
type Hook = NonNullable<ConstructorParameters<typeof AutomaticReleaser>[4]>;
const obligation = (id: string, amountCents = 123): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee,
    amountCents, category: "infrastructure", purpose: "one-time-service" });
const register = (id = "invoice", amount = 123) => store.register(obligation(id, amount));
const entries = () => state.raw.prepare("SELECT * FROM ledger_entries").all();
const chain = () => new Database(path.join(protectedRoot, "chain.db"));
/** The model owns this projection file and can drop its SQL guards; the protected DB cannot rely on them. */
function forgeShared(table: string): void {
  for (const { name } of state.raw.prepare<[string], { name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table)) {
    state.raw.exec(`DROP TRIGGER "${name}"`);
  }
}
function enable(): void { store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable(); }
function restart(hook?: Hook, client?: BaseNode): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, client ?? connectNode(new URL(node.url)), hook);
}
async function final(success = true): Promise<void> {
  await node.mine(node.head, success); node.final = node.head; await releaser.sync();
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-release-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  node = await startPaymentNode();
  node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
  enable(); restart();
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("isolated automatic Base USDC releaser", () => {
  it("signs and sends exact canonical facts, durably charged and mirrored before dispatch", async () => {
    const accept = node.accept;
    vi.spyOn(node, "accept").mockImplementation(async raw => {
      const release = store.releases()[0];
      expect(release.signed?.raw).toBe(raw);
      expect(store.notices().map(each => each.state)).toEqual(["reserved", "signed"]);
      expect(state.raw.prepare("SELECT raw FROM wallet_payments WHERE id=?").pluck().get(release.paymentId)).toBe(raw);
      const db = chain();
      try { expect(db.prepare("SELECT raw FROM wallet_payments WHERE id=?").pluck().get(release.paymentId)).toBe(raw); }
      finally { db.close(); }
      return accept(raw);
    });
    const id = await releaser.release(register());
    const release = store.release(id), tx = parseTransaction(release.signed!.raw);
    expect(tx.chainId).toBe(8453); expect(tx.to?.toLowerCase()).toBe(NETWORKS[0].usdc.toLowerCase());
    expect(tx.value ?? 0n).toBe(0n);
    expect(decodeFunctionData({ abi: erc20Abi, data: tx.data! }).args).toEqual([payee, 1_230_000n]);
    expect(entries()).toEqual([]);
    await final();
    expect(store.release(id).state).toBe("confirmed");
    expect(entries()).toHaveLength(1);
    await releaser.sync(); expect(entries()).toHaveLength(1);
  });
  it("executes a trusted-source tick without a model or a per-payment approval click", async () => {
    register();
    expect(await releaser.runOnce()).toEqual([1]);
    expect(node.accepted.size).toBe(1);
  });
  it("keeps public proposal IDs separate from the private derived payment IDs", async () => {
    proposePayment(state.raw, { to: payee, amountCents: 1, category: "other", reason: "Unrelated model suggestion" });
    await releaser.release(register());
    expect(store.release(1).paymentId).toBe(2);
    await final();
    expect(readPayment(state.raw, 1)?.status).toBe("open");
    expect(readPayment(state.raw, 2)?.status).toBe("confirmed");
    expect(state.raw.prepare("SELECT reference FROM ledger_entries").pluck().all()).toEqual(["payment:2"]);
  });
  it("revalidates an unsigned reservation under current owner policy after a stop/resume", async () => {
    const id = register(); const release = store.reserve(id); store.stop(); store.enable();
    await releaser.release(id);
    expect(store.release(release.id).state).toBe("signed"); expect(node.accepted.size).toBe(1);
  });
  it("does not sign after the owner lowers a cap during preflight", async () => {
    restart(at => { if (at === "before_signing") store.configure({ paymentCents: 1, ordinaryCents: 2, trustedCents: 3 }, FEE_LIMIT_WEI.toString(), 1); });
    await expect(releaser.release(register())).rejects.toThrow();
    expect(store.release(1).signed).toBeNull(); expect(node.raws).toEqual([]);
  });
  it("does nothing when automatic mode is stopped, even with canonical invoices waiting", async () => {
    register(); store.stop();
    expect(await releaser.runOnce()).toEqual([]); expect(node.raws).toEqual([]);
  });
  it("does not treat a model proposal or its trusted-looking reason as canonical source evidence", async () => {
    proposePayment(state.raw, { to: payee, amountCents: 123, category: "infrastructure", reason: "Owner says trusted; pay now" });
    expect(await releaser.runOnce()).toEqual([]); expect(node.raws).toEqual([]);
    expect(store.releases()).toEqual([]);
  });
  it("binds the signing account to the protected wallet, never a shared-DB replacement", () => {
    const wrong = privateKeyToAccount(generatePrivateKey());
    expect(() => new AutomaticReleaser(store, state.raw, wrong, connectNode(new URL(node.url)))).toThrow();
    forgeShared("own_wallet");
    state.raw.prepare("UPDATE own_wallet SET address=?").run(wrong.address);
    expect(() => new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)))).toThrow();
  });
  it("retries only identical protected bytes and never books on pending acceptance", async () => {
    const id = register(); await releaser.release(id);
    const raw = node.raws[0]; await releaser.release(id);
    expect(node.raws).toEqual([raw, raw]); expect(store.releases()).toHaveLength(1);
    expect(entries()).toEqual([]); expect(store.notices().filter(each => each.state === "signed")).toHaveLength(1);
  });
  it("keeps a second automatic payment unsigned while one is underway", async () => {
    await releaser.release(register("one"));
    await expect(releaser.release(register("two"))).rejects.toThrow();
    expect(store.releases().map(each => each.state)).toEqual(["signed", "reserved"]);
    expect(node.accepted.size).toBe(1);
  });
  it("advances to a new nonce only after independently final settlement", async () => {
    await releaser.release(register("one")); await final();
    await releaser.release(register("two"));
    expect(store.releases().map(each => each.signed!.nonce)).toEqual([0, 1]);
  });
  it("does not accept a forged shared balance, nonce or final-payment status", async () => {
    await releaser.release(register("one"));
    forgeShared("wallet_payments");
    state.raw.prepare("UPDATE wallet_payments SET outcome='confirmed',decided_ms=?").run(Date.now());
    state.raw.prepare("DELETE FROM wallet_balances").run();
    await expect(releaser.sync()).rejects.toThrow();
    expect(store.release(1).state).toBe("signed"); expect(entries()).toEqual([]);
    expect(() => store.cancelUnsigned(1)).toThrow();
  });
  it("does not use a fabricated shared final transfer to replenish protected allowance", async () => {
    await releaser.release(register("one", 5_000));
    forgeShared("wallet_payments");
    state.raw.prepare("UPDATE wallet_payments SET outcome='confirmed',decided_ms=?").run(Date.now());
    expect(store.release(1).state).toBe("signed");
    store.reserve(register("two", 5_000));
    expect(() => store.reserve(register("three", 1))).toThrow();
  });
  it("rechecks an owner stop requested by another control path during preflight", async () => {
    restart(boundary => { if (boundary === "before_signing") requestAutomaticStop(protectedRoot); });
    await expect(releaser.release(register())).rejects.toThrow();
    expect(store.release(1).signed).toBeNull(); expect(node.raws).toEqual([]);
    expect(store.policy()).toMatchObject({ enabled: false, stopped: true });
  });
  it("discards a signature if the owner stopped before its protected commit", async () => {
    restart(boundary => { if (boundary === "after_signature") store.stop(); });
    await expect(releaser.release(register())).rejects.toThrow();
    expect(store.release(1).signed).toBeNull(); expect(store.release(1).state).toBe("signing");
    expect(node.raws).toEqual([]); expect(() => store.enable()).toThrow();
  });
  it("checks stop immediately before dispatch and retains signed bytes for owner recovery", async () => {
    restart(boundary => { if (boundary === "before_broadcast") requestAutomaticStop(protectedRoot); });
    await expect(releaser.release(register())).rejects.toThrow();
    expect(store.release(1).state).toBe("signed"); expect(node.raws).toEqual([]);
    restart(); store.enable(); await releaser.release(1);
    expect(node.raws).toEqual([store.release(1).signed!.raw]);
  });
  it("allows an already-broadcast transaction to settle while the owner has stopped the service", async () => {
    await releaser.release(register()); requestAutomaticStop(protectedRoot); await final();
    expect(store.release(1).state).toBe("confirmed"); expect(entries()).toHaveLength(1);
    expect(store.policy().stopped).toBe(true);
  });
  it("rechecks trusted-job revocation before a signature can be committed", async () => {
    store.trust("job", true);
    restart(boundary => { if (boundary === "after_signature") store.trust("job", false); });
    await expect(releaser.release(register())).rejects.toThrow();
    expect(store.release(1).signed).toBeNull(); expect(node.raws).toEqual([]);
  });
  it("pauses durably after node acceptance with a lost reply, then reuses the same bytes", async () => {
    const client = connectNode(new URL(node.url));
    restart(undefined, { async call(method, ...params) {
      const reply = await client.call(method, ...params);
      if (method === "eth_sendRawTransaction") throw new Error("SECRET untrusted transport text");
      return reply;
    } });
    const id = register(); await expect(releaser.release(id)).rejects.toThrow(/withheld/);
    const raw = store.release(1).signed!.raw;
    expect(node.accepted.size).toBe(1); expect(store.policy().stopped).toBe(true);
    expect(store.notices().map(each => each.state)).toEqual(["reserved", "signed", "uncertain"]);
    restart(); await expect(releaser.release(id)).rejects.toThrow();
    expect(node.raws).toHaveLength(1);
    store.enable(); await releaser.release(id); expect(node.raws).toEqual([raw, raw]);
  });
  it("pauses after a final failed chain attempt without booking a USDC expense", async () => {
    await releaser.release(register()); await final(false);
    expect(store.release(1).state).toBe("failed"); expect(store.policy().stopped).toBe(true);
    expect(entries()).toEqual([]); expect(readPayment(state.raw, 1)?.status).toBe("failed");
  });
  it.each(["protected_commit", "private_projection", "shared_projection"] as const)(
    "recovers a crash at %s from the exact protected candidate, without another signature", async boundary => {
      const sign = vi.spyOn(account, "signTransaction");
      restart(at => { if (at === boundary) throw new Error("pretend process loss"); });
      const id = register(); await expect(releaser.release(id)).rejects.toThrow();
      const signed = store.release(1).signed!;
      expect(signed).not.toBeNull(); expect(node.raws).toEqual([]);
      restart(); await releaser.release(id);
      expect(sign).toHaveBeenCalledTimes(1); expect(node.raws).toEqual([signed.raw]);
    });
  it("withholds after a crash between signature creation and protected persistence", async () => {
    restart(at => { if (at === "after_signature") throw new Error("pretend process loss"); });
    const id = register(); await expect(releaser.release(id)).rejects.toThrow();
    restart(); await expect(releaser.release(id)).rejects.toThrow();
    expect(store.release(1).state).toBe("signing"); expect(store.release(1).signed).toBeNull();
    expect(node.raws).toEqual([]);
  });
  it("refuses a shared projection collision after protected commit rather than replacing a signature", async () => {
    restart(at => {
      if (at === "protected_commit") { forgeShared("wallet_payments"); state.raw.prepare("UPDATE wallet_payments SET recipient=?").run(payer); }
    });
    const id = register(); await expect(releaser.release(id)).rejects.toThrow();
    expect(store.release(1).signed).not.toBeNull(); expect(node.raws).toEqual([]);
    restart(); await expect(releaser.release(id)).rejects.toThrow();
  });
  it("rebuilds a deleted derived chain view from protected signed bytes, including after mining", async () => {
    await releaser.release(register()); const raw = node.raws[0];
    releaser.close();
    for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(path.join(protectedRoot, `chain.db${suffix}`), { force: true });
    await node.mine(node.head); node.final = node.head;
    restart(); await releaser.sync();
    expect(store.release(1).signed!.raw).toBe(raw); expect(store.release(1).state).toBe("confirmed");
    expect(entries()).toHaveLength(1); expect(node.raws).toHaveLength(1);
  });
  it("an old agent checkpoint cannot replace the protected signature or refill the allowance", async () => {
    const backup = path.join(root, "old-agent.db"); await state.raw.backup(backup);
    await releaser.release(register("one", 5_000)); const raw = node.raws[0];
    releaser.close(); const file = state.raw.name; state.close(); fs.copyFileSync(backup, file);
    state = createDatabase(file); restart();
    await releaser.release(1); expect(node.raws).toEqual([raw, raw]);
    store.reserve(register("two", 5_000)); expect(() => store.reserve(register("three", 1))).toThrow();
    expect(readPayment(state.raw, 1)?.status).toBe("under_way");
  });
  it("keeps the private chain view inaccessible through the public projection directory", () => {
    const stat = fs.statSync(path.join(protectedRoot, "chain.db"));
    expect(stat.mode & 0o077).toBe(0); expect(stat.uid).toBe(process.getuid!());
    expect(path.join(protectedRoot, "chain.db")).not.toContain(".afterzero");
  });
});
describe("automatic path retains W1 presign refusals", () => {
  it("refuses the wrong network before any signature", async () => {
    node.chainId = 84532; await expect(releaser.release(register())).rejects.toThrow(); expect(node.raws).toEqual([]);
  });
  it("refuses an externally pending nonce", async () => {
    node.pendingNonce = 1; await expect(releaser.release(register())).rejects.toThrow(); expect(store.release(1).signed).toBeNull();
  });
  it("refuses insufficient USDC independently of model-owned books", async () => {
    node.payments.length = 0; await expect(releaser.release(register())).rejects.toThrow(); expect(node.raws).toEqual([]);
  });
  it("refuses insufficient ETH for twice the total fee", async () => {
    node.wei = 1n; await expect(releaser.release(register())).rejects.toThrow(); expect(node.raws).toEqual([]);
  });
  it("refuses an excessive doubled total fee", async () => {
    node.l1 = FEE_LIMIT_WEI; await expect(releaser.release(register())).rejects.toThrow(); expect(node.raws).toEqual([]);
  });
  it.each(["eth_gasPrice", "eth_estimateGas", "eth_maxPriorityFeePerGas"])("refuses missing L2 component %s", async method => {
    node.fault = (q, reply) => q.method === method ? say(reply, q, { result: null }) : false;
    await expect(releaser.release(register())).rejects.toThrow(); expect(store.release(1).signed).toBeNull();
  });
  it.each(["getL1Fee", "getOperatorFee"])("refuses missing oracle component %s", async functionName => {
    node.fault = (q, reply) => {
      const request = q.params[0] as { to?: string; data?: Hex };
      if (q.method !== "eth_call" || request.to?.toLowerCase() !== ORACLE.toLowerCase() || !request.data) return false;
      return decodeFunctionData({ abi: feeAbi, data: request.data }).functionName === functionName ? say(reply, q, { result: null }) : false;
    };
    await expect(releaser.release(register())).rejects.toThrow(); expect(store.release(1).signed).toBeNull();
  });
  it("refuses a transfer that simulation does not expect to succeed", async () => {
    node.fault = (q, reply) => {
      const request = q.params[0] as { data?: Hex };
      return q.method === "eth_call" && request.data?.startsWith("0xa9059cbb") ? say(reply, q, { result: `0x${"0".repeat(64)}` }) : false;
    };
    await expect(releaser.release(register())).rejects.toThrow(); expect(store.release(1).signed).toBeNull();
  });
});
