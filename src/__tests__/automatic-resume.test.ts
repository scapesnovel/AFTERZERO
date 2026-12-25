/** AP1d.3: automatic pauses lift only on independent evidence and never touch the owner's stop. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTransaction, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore, requestAutomaticStop } from "../own-wallet/auto-store.js";
import { connectNode, NodeError, type BaseNode } from "../own-wallet/node.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
type Hook = NonNullable<ConstructorParameters<typeof AutomaticReleaser>[4]>;
const bill = (id: string, amountCents = 100): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount = 100) => store.register(bill(id, amount));
const general = () => store.serviceNotices().map(each => each.state);
function restart(hook?: Hook, client?: BaseNode): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, client ?? connectNode(new URL(node.url)), hook);
}
function reopen(repairWitness = false): void {
  releaser?.close(); store.close();
  store = new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness });
  restart();
}
async function settle(success = true): Promise<void> {
  node.head += 5; await node.mine(node.head, success); node.final = node.head; await releaser.sync();
}
let now: number;
function mockClock(offsetMs: number): void {
  now = Date.now() + offsetMs;
  vi.spyOn(Date, "now").mockImplementation(() => now);
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-resume-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  node = await startPaymentNode();
  node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable();
  restart();
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("the clock", () => {
  it("resumes by itself after six minutes offline once the node's final block confirms the time", async () => {
    await releaser.runOnce(); // An idle tick records the last time seen.
    mockClock(6 * 60_000); reopen();
    register("after-gap");
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    expect(general()).toEqual(["paused:clock-gap", "resumed:clock-gap"]);
  });
  it("stays paused, without ending the service, while the node cannot confirm the time", async () => {
    mockClock(2 * 3_600_000); reopen(); // The node's newest block is now two hours old.
    register("bill");
    await expect(releaser.runOnce()).resolves.toEqual([]);
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: false, pauses: ["clock-gap"] });
    expect(node.raws).toEqual([]);
    node.headMs = now; node.head += 10; node.final = node.head - 5;
    expect(await releaser.runOnce()).toHaveLength(1);
  });
  it("resumes after a forward jump the node confirms, within one running service", async () => {
    mockClock(0); store.clockCheck();
    now += 2 * 60_000; // Wall clock moved, monotonic clock did not.
    expect(store.clockCheck()).toBe(false);
    expect(store.policy().pauses).toEqual(["clock-jump"]);
    register("bill");
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(store.policy().pauses).toEqual([]);
  });
  it("stays off after the clock goes backwards, until the owner enables it", async () => {
    await releaser.runOnce();
    mockClock(-60_000);
    register("bill");
    expect(await releaser.runOnce()).toEqual([]);
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: false, pauses: ["clock-backward"] });
    expect(() => store.enable()).toThrow(); // Still behind the last time seen.
    now += 120_000;
    expect(await releaser.runOnce()).toEqual([]); // Evidence for a gap does not lift a backwards clock.
    store.enable();
    expect(await releaser.runOnce()).toHaveLength(1);
  });
});
describe("an uncertain dispatch", () => {
  function loseReply(): void {
    const client = connectNode(new URL(node.url));
    restart(undefined, { async call(method, ...params) {
      const reply = await client.call(method, ...params);
      if (method === "eth_sendRawTransaction") throw new NodeError("lost", "busy");
      return reply;
    } });
  }
  it("resumes by itself once the chain proves the payment final", async () => {
    loseReply(); register("one");
    expect(await releaser.runOnce()).toEqual([]);
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: false, pauses: ["uncertain:1"] });
    restart(); register("two");
    expect(await releaser.runOnce()).toEqual([]); // Not final yet: nothing else is signed.
    await settle();
    expect(store.release(1).state).toBe("confirmed");
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(general()).toEqual(["paused:uncertain", "resumed:uncertain"]);
  });
  it("stays off after it proves final and failed, until the owner enables it", async () => {
    loseReply(); register("one");
    await releaser.runOnce(); restart(); await settle(false);
    expect(store.release(1).state).toBe("failed");
    expect(store.policy()).toMatchObject({ enabled: false, pauses: ["failed:1"] });
    register("two");
    expect(await releaser.runOnce()).toEqual([]);
    store.enable();
    expect(await releaser.runOnce()).toHaveLength(1);
  });
  it("never shows as, or clears, the owner's own stop", async () => {
    loseReply(); register("one");
    await releaser.runOnce();
    expect(store.policy().ownerStop).toBe(false);
    store.stop();
    restart(); await settle();
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true, pauses: [] });
    register("two");
    expect(await releaser.runOnce()).toEqual([]);
  });
});
describe("interruptions", () => {
  it("repairs at service start a witness exactly one generation behind, and nothing else", () => {
    const before = fs.readFileSync(witness, "utf8");
    store.trust("job", true);
    fs.writeFileSync(witness, before); // The commit landed; the witness write did not.
    releaser.close(); store.close();
    expect(() => new AutomaticStore(protectedRoot, witness, { modelUid })).toThrow(); // Plain opening still withholds.
    store = new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness: true });
    expect(store.repairedWitness).toBe(true);
    expect(store.policy().enabled).toBe(true);
    const twoBehind = fs.readFileSync(witness, "utf8");
    store.trust("job", false); store.trust("job", true);
    fs.writeFileSync(witness, twoBehind);
    store.close();
    expect(() => new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness: true })).toThrow();
    const head = JSON.parse(fs.readFileSync(witness, "utf8")) as { generation: number };
    fs.writeFileSync(witness, JSON.stringify({ ...head, store: "another-history", generation: head.generation + 1 }));
    expect(() => new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness: true })).toThrow();
    fs.writeFileSync(witness, twoBehind.replace(/"generation":\d+/, `"generation":${head.generation + 3}`));
    expect(() => new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness: true })).toThrow(); // Witness ahead.
  });
  it("recovers an interrupted signing by itself when nothing could have left, and signs once with the same nonce", async () => {
    const sign = vi.spyOn(account, "signTransaction");
    restart(at => { if (at === "after_signature") throw new Error("pretend process loss"); });
    register("one");
    expect(await releaser.runOnce()).toEqual([]);
    expect(store.release(1)).toMatchObject({ state: "signing", signed: null, signingNonce: 0 });
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: false, pauses: ["signing:1"] });
    restart(); register("two");
    expect(await releaser.runOnce()).toEqual([1]);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(node.raws.map(raw => parseTransaction(raw).nonce)).toEqual([0]);
    expect(store.notices().filter(each => each.releaseId === 1).map(each => each.state)).toEqual(["reserved", "recovered", "signed"]);
  });
  it("holds the bill as a conflict and waits for the owner when the recorded nonce was used meanwhile", async () => {
    restart(at => { if (at === "after_signature") throw new Error("pretend process loss"); });
    const one = register("one");
    await releaser.runOnce();
    node.externalNonce = 1; node.externalAt = 0; // Something else used nonce 0.
    restart(); const two = register("two");
    expect(await releaser.runOnce()).toEqual([]);
    expect(store.bills().find(each => each.id === one)).toMatchObject({ state: "held", hold: "conflict", waitsForOwner: true });
    expect(store.policy()).toMatchObject({ enabled: false, pauses: ["conflict:1"] });
    expect(() => store.approve(one, payee, 100)).toThrow();
    store.enable();
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(store.releaseFor(two)?.state).toBe("signed");
    store.cancel(one);
  });
  it("keeps running through a node outage and pays once the node answers", async () => {
    register("bill");
    restart(undefined, { async call() { throw new NodeError("The node cannot be reached.", "busy"); } });
    for (let i = 0; i < 3; i++) await expect(releaser.runOnce()).resolves.toEqual([]);
    restart();
    expect(await releaser.runOnce()).toHaveLength(1);
  });
});
describe("the owner's stop", () => {
  it("survives a stop requested while enable() runs", () => {
    store.stop();
    const unlink = fs.unlinkSync;
    let once = true;
    vi.spyOn(fs, "unlinkSync").mockImplementation(file => {
      if (once) { once = false; requestAutomaticStop(protectedRoot); }
      return unlink(file);
    });
    store.enable();
    expect(store.policy()).toMatchObject({ enabled: false, ownerStop: true });
    vi.mocked(fs.unlinkSync).mockRestore();
    store.enable();
    expect(store.policy()).toMatchObject({ enabled: true, ownerStop: false });
  });
});
