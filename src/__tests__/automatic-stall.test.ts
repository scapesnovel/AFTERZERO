/** AP1f.4: payments that stop without a pause are not silent: the node unreachable, or a balance the
 * known transfers do not explain, gives one durable notice after 30 minutes and one when it ends.
 * Disposable wallets, pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOMATIC_LIMITS, STALL_MS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore } from "../own-wallet/auto-store.js";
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
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount, clock: number, mono: number;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const bill = (id: string): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents: 100, category: "infrastructure", purpose: "service" });
const general = () => store.serviceNotices().map(each => each.state);
/** Four minutes pass, as between two service ticks. */
async function tick(): Promise<number[]> {
  clock += 240_000; mono += 240_000; node.headMs = Math.floor(clock / 1_000) * 1_000;
  return releaser.runOnce();
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-stall-"));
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
  clock = Date.now(); mono = performance.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock); vi.spyOn(performance, "now").mockImplementation(() => mono);
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)));
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("stalls are never silent", () => {
  it("gives one notice after half an hour without the node, one when it is back, and never pauses", async () => {
    store.register(bill("one"));
    node.fault = (q, reply) => { say(reply, q, { error: { code: -32000, message: "down" } }, 503); return true; };
    for (let i = 0; i < 7; i++) expect(await tick()).toEqual([]); // 28 minutes: not yet.
    expect(general()).toEqual([]);
    expect(store.stalls()).toMatchObject([{ code: "node", noticed: false }]);
    for (let i = 0; i < 83; i++) await tick(); // Six hours in all.
    expect(general()).toEqual(["stalled:node"]);
    expect(store.stalls()).toMatchObject([{ code: "node", noticed: true }]);
    expect(store.policy()).toMatchObject({ enabled: true, pauses: [] });
    node.fault = undefined;
    expect(await tick()).toEqual([1]);
    expect(general()).toEqual(["stalled:node", "recovered:node"]);
    expect(store.stalls()).toEqual([]);
  });
  it("gives one notice when the balance stays unexplained by the known transfers, and one when it matches again", async () => {
    store.register(bill("one"));
    let wrong = true;
    node.fault = (q, reply) => {
      const call = q.params?.[0] as { data?: string } | undefined;
      if (!wrong || q.method !== "eth_call" || !call?.data?.startsWith("0x70a08231")) return false;
      say(reply, q, { result: `0x${(999_000_000n).toString(16).padStart(64, "0")}` }); return true;
    };
    for (let i = 0; i < Math.ceil(STALL_MS / 240_000) + 2; i++) expect(await tick()).toEqual([]);
    expect(general()).toEqual(["stalled:balance"]);
    expect(store.bills()[0].state).toBe("waiting");
    wrong = false;
    expect(await tick()).toEqual([1]);
    expect(general()).toEqual(["stalled:balance", "recovered:balance"]);
  });
  it("leaves a short outage without a notice", async () => {
    store.register(bill("one"));
    node.fault = (q, reply) => { say(reply, q, { error: { code: -32000, message: "down" } }, 503); return true; };
    await tick(); await tick();
    node.fault = undefined;
    expect(await tick()).toEqual([1]);
    expect(general()).toEqual([]);
    expect(store.stalls()).toEqual([]);
  });
});
