/** AP1f.6 finding F13, found by the payment soak (soak-world.ts, steady runs). The owner stops the service after a
 * signing was interrupted and before the next clean tick: her `enable` was refused, and with her stop in force nothing
 * could settle that signing, so automatic payments stayed off for good. Now it goes through; that one signing stays
 * paused until the service has settled it by the recorded nonce, and nothing else is signed first. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTransaction, type PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore, requestAutomaticStop } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { say } from "./base-node.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));
let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
type Hook = NonNullable<ConstructorParameters<typeof AutomaticReleaser>[4]>;
const register = (id: string, amountCents: number) => store.register({ source: "reviewed-source", externalRef: id,
  groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const paid = () => node.payments.filter(each => each.from === account.address).map(each => Number(each.units / 10_000n));
const nonces = () => node.raws.map(raw => parseTransaction(raw).nonce);
const states = () => store.serviceNotices().map(each => each.state);
function run(hook?: Hook): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)), hook);
}
/** Every process opens the protected store for itself, as the owner's commands and the service do. */
function reopen(): void {
  releaser?.close(); store.close();
  store = new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness: true });
}
/** Files and folders with their private modes. */
function copy(from: string, to: string): void {
  const stat = fs.lstatSync(from);
  if (!stat.isDirectory()) fs.copyFileSync(from, to);
  else { fs.mkdirSync(to); for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name)); }
  fs.chmodSync(to, stat.mode & 0o7777);
}
async function ticks(count: number): Promise<void> {
  for (let i = 0; i < count; i++) { await releaser.runOnce(); node.head += 5; await node.mine(node.head); node.final = node.head; }
  await releaser.runOnce();
}
/** The owner's stop lands while bill "one" is being signed; bill "two" waits behind it. */
async function stopWhileSigning(): Promise<{ one: number; two: number }> {
  run(boundary => { if (boundary === "after_signature") requestAutomaticStop(protectedRoot); });
  const one = register("one", 300), two = register("two", 200);
  await releaser.runOnce();
  expect(store.releaseFor(one)).toMatchObject({ state: "signing", signed: null, signingNonce: 0 });
  expect(node.raws).toEqual([]);
  return { one, two };
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-enable-"));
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
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("F13: the owner enables again after an interrupted signing", () => {
  it("goes on by itself after a stop at the moment of signing, and pays each bill once", async () => {
    const { one, two } = await stopWhileSigning();
    reopen(); store.enable();
    expect(store.policy()).toMatchObject({ ownerStop: false, enabled: false, pauses: ["signing:1"] });
    run(); await ticks(2);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    expect([one, two].map(id => store.releaseFor(id)?.state)).toEqual(["confirmed", "confirmed"]);
    expect(paid()).toEqual([300, 200]); expect(nonces()).toEqual([0, 1]);
    expect(states().filter(each => each === "paused:signing")).toHaveLength(1);
    expect(states().filter(each => each === "resumed:signing")).toHaveLength(1);
  });
  it("goes on by itself after a hard kill while signing and a stop before the restart", async () => {
    const files = [[protectedRoot, path.join(root, "kept")], [witness, path.join(root, "kept-witness")]];
    run(boundary => { if (boundary === "after_signature") for (const [from, to] of files) copy(from, to); });
    const one = register("one", 300);
    vi.spyOn(store, "commitSigned").mockImplementation(() => { throw new Error("killed"); });
    await releaser.runOnce();
    releaser.close(); store.close();
    // The files exactly as the dead process left them: no pause, its lock files still there.
    for (const [to, from] of files) { fs.rmSync(to, { recursive: true, force: true }); copy(from, to); }
    requestAutomaticStop(protectedRoot);
    store = new AutomaticStore(protectedRoot, witness, { modelUid, repairWitness: true });
    expect(store.releaseFor(one)).toMatchObject({ state: "signing", signed: null });
    expect(store.policy()).toMatchObject({ ownerStop: true, pauses: [] });
    store.enable(); run(); await ticks(1);
    expect(store.releaseFor(one)?.state).toBe("confirmed");
    expect(paid()).toEqual([300]); expect(nonces()).toEqual([0]);
  });
  it("signs nothing while the node cannot tell about the recorded nonce, then goes on", async () => {
    const { two } = await stopWhileSigning();
    reopen(); store.enable(); run();
    node.fault = (q, reply) => q.method === "eth_getTransactionCount" && q.params[1] === "pending"
      ? say(reply, q, { error: { code: -32000, message: "down" } }) : false;
    expect(await releaser.runOnce()).toEqual([]);
    expect(node.raws).toEqual([]); expect(store.releaseFor(two)?.signed ?? null).toBeNull();
    expect(store.policy().pauses).toEqual(["signing:1"]);
    node.fault = undefined; await ticks(2);
    expect(paid()).toEqual([300, 200]); expect(nonces()).toEqual([0, 1]);
  });
  it("holds the bill as a conflict when its nonce was used meanwhile; her next enable lets the others go on", async () => {
    const { one, two } = await stopWhileSigning();
    node.externalNonce = 1; node.externalAt = 0; // Something else used nonce 0.
    reopen(); store.enable(); run(); await releaser.runOnce();
    expect(store.releaseFor(one)).toMatchObject({ state: "held", signed: null });
    expect(store.policy().pauses).toEqual(["conflict:1"]); expect(node.raws).toEqual([]);
    reopen(); store.enable(); run(); await ticks(1);
    expect(store.releaseFor(two)?.state).toBe("confirmed"); expect(store.releaseFor(one)?.state).toBe("held");
    expect(paid()).toEqual([200]); expect(nonces()).toEqual([1]);
  });
  it("clears every other pause, and is still refused in the opening that began the signing", async () => {
    await stopWhileSigning();
    expect(() => store.enable()).toThrow();
    expect(store.policy()).toMatchObject({ ownerStop: true, pauses: ["signing:1"] });
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 10 * 60_000);
    reopen(); store.clockCheck();
    expect(store.policy().pauses).toEqual(["signing:1", "clock-gap"]);
    store.enable();
    expect(store.policy()).toMatchObject({ ownerStop: false, pauses: ["signing:1"] });
  });
});
