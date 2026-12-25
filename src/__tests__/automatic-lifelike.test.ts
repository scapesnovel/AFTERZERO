/** AP1f: the automatic service against a pretend node that answers like a real Base node: repeats
 * refused, finality behind, lost requests and replies, dropped payments. Disposable wallets only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore, requestAutomaticStop } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { startLifelikeNode, type LifelikeNode } from "./lifelike-node.js";
import { payee, payer } from "./payment-node.js";

// The node client's waits between retries are not what these tests are about.
vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));
let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: LifelikeNode, account: PrivateKeyAccount;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const bill = (id: string, amountCents = 100, job = "job"): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job, to: payee, amountCents, category: "infrastructure", purpose: "service" });
const register = (id: string, amount = 100, job = "job") => store.register(bill(id, amount, job));
const outgoing = () => node.payments.filter(each => each.from === account.address).length;
function restart(): void {
  releaser?.close();
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)));
}
/** Mine, then let finality pass the payment, ticking as the service would. */
async function untilFinal(): Promise<number[]> {
  await node.life.advance(5);
  expect(await releaser.runOnce()).toEqual([]); // Mined, not final: no doubt, nothing else signed.
  await node.life.advance(node.life.finalLag + 5);
  return releaser.runOnce();
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-lifelike-"));
  const home = path.join(root, "agent-home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  state = createDatabase(path.join(home, ".afterzero", "state.db"));
  account = privateKeyToAccount(generatePrivateKey());
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  recordOwnWallet(state.raw, wallet);
  store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  node = await startLifelikeNode({ finalLag: 30 });
  node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable();
  restart();
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("re-sending the identical signed payment until the chain proves it final", () => {
  it("keeps a normal payment going while the node refuses its repeats, with no pause or extra notice", async () => {
    register("one");
    expect(await releaser.runOnce()).toEqual([1]);
    expect(await releaser.runOnce()).toEqual([]); // "already known"
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    expect(await untilFinal()).toEqual([]); // "nonce too low" while mined, then final
    expect(store.release(1).state).toBe("confirmed");
    expect(node.life.counts.repeats).toBeGreaterThanOrEqual(2);
    expect(store.notices().map(each => each.state)).toEqual(["reserved", "signed", "confirmed"]);
    expect(store.serviceNotices()).toEqual([]);
    expect(outgoing()).toBe(1);
  });
  it("sends again a payment whose first send never reached the node, and needs no owner", async () => {
    node.life.loseRequests = 1;
    register("one"); register("two");
    expect(await releaser.runOnce()).toEqual([]);
    expect(node.accepted.size).toBe(0);
    expect(store.pauses()).toEqual(["uncertain:1"]);
    node.life.loseRequests = 0;
    expect(await releaser.runOnce()).toEqual([]); // Re-sent under its own pause; nothing else signed.
    expect(node.accepted.size).toBe(1);
    expect(await untilFinal()).toEqual([2]); // Final: the pause lifts and the next bill is paid, no enable.
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    expect(store.serviceNotices().map(each => each.state)).toEqual(["paused:uncertain", "resumed:uncertain"]);
    expect(store.releases().map(each => each.signed?.nonce)).toEqual([0, 1]);
  });
  it("sends again a payment the node dropped before mining it", async () => {
    register("one");
    expect(await releaser.runOnce()).toEqual([1]);
    node.life.dropPending();
    expect(node.accepted.size).toBe(0);
    expect(await releaser.runOnce()).toEqual([]);
    expect(node.accepted.size).toBe(1);
    expect(await untilFinal()).toEqual([]);
    expect(store.release(1).state).toBe("confirmed");
    expect(outgoing()).toBe(1);
    expect(store.pauses()).toEqual([]);
  });
  it("keeps re-sending after a lost reply, takes the refusal of the repeat calmly, and resumes once final", async () => {
    node.life.loseReplies = 1;
    register("one");
    expect(await releaser.runOnce()).toEqual([]);
    node.life.loseReplies = 0;
    expect(store.pauses()).toEqual(["uncertain:1"]);
    expect(await releaser.runOnce()).toEqual([]);
    expect(await untilFinal()).toEqual([]);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    expect(outgoing()).toBe(1);
  });
  it("stops re-sending under the owner's stop or a revoked trust, and goes on after her enable", async () => {
    store.trust("trusted", true);
    register("one", 100, "trusted");
    expect(await releaser.runOnce()).toEqual([1]);
    requestAutomaticStop(protectedRoot);
    const sent = node.raws.length;
    expect(await releaser.runOnce()).toEqual([]);
    expect(node.raws.length).toBe(sent);
    store.enable();
    expect(await releaser.runOnce()).toEqual([]);
    expect(node.raws.length).toBe(sent + 1);
    store.trust("trusted", false);
    expect(await releaser.runOnce()).toEqual([]);
    expect(node.raws.length).toBe(sent + 1);
  });
});
