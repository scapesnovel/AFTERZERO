/** AP1e: the automatic-payment service as a real process: held bills and node outages never end it, SIGKILL at
 * each observed boundary never produces a second transfer, and the owner reads status from another process
 * while it holds the writer lock. Disposable keys and a loopback pretend node only.
 * AFTERZERO_TEST_COMPILED=1 runs the same controls against the built modules. */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseTransaction, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticStore, requestAutomaticStop, submitObligation } from "../own-wallet/auto-store.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import { say } from "./base-node.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const child = fileURLToPath(new URL("./automatic-child.ts", import.meta.url));
const savedHome = process.env.HOME;
let root: string, home: string, protectedRoot: string, witness: string, stateDb: string, node: PaymentNode, key: Hex;
const children = new Set<ChildProcess>();
const bill = (id: string, amountCents: number): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
interface Line { started?: boolean; repairedWitness?: boolean; tick?: number; released?: number[]; ended?: string; policy?: { pauses: string[] } }
function service(killAt?: string) {
  const proc = spawn(process.execPath, ["--import", "tsx", child], { env: {
    HOME: home, PATH: process.env.PATH, AFTERZERO_TEST_COMPILED: process.env.AFTERZERO_TEST_COMPILED ?? "",
    AFTERZERO_TEST_SERVICE: JSON.stringify({ protectedRoot, witness, stateDb, key, node: node.url, modelUid, pauseMs: 50 }),
    ...(killAt ? { AFTERZERO_TEST_KILL_AT: killAt } : {}),
  } });
  children.add(proc);
  const lines: Line[] = []; let stderr = "", buffer = "";
  proc.stdout.on("data", chunk => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) { lines.push(JSON.parse(buffer.slice(0, at)) as Line); buffer = buffer.slice(at + 1); }
  });
  proc.stderr.on("data", chunk => { stderr += chunk; });
  const timer = setTimeout(() => proc.kill("SIGKILL"), 25_000);
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    proc.once("close", (code, signal) => { clearTimeout(timer); children.delete(proc); resolve({ code, signal }); });
  });
  return { proc, lines, done, stderr: () => stderr };
}
async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
function view<T>(read: (store: AutomaticStore) => T): T {
  const store = AutomaticStore.readOnly(protectedRoot, witness, modelUid);
  try { return read(store); } finally { store.close(); }
}
function finalize(success = true): Promise<void> {
  node.head += 5; node.final = node.head; return node.mine(node.head - 5, success);
}
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-process-"));
  home = path.join(root, "service-home"); fs.mkdirSync(home, { mode: 0o700 });
  process.env.HOME = home;
  protectedRoot = path.join(root, "protected"); witness = path.join(root, "independent-witness");
  stateDb = path.join(root, "model", "state.db"); fs.mkdirSync(path.dirname(stateDb), { mode: 0o700 });
  key = generatePrivateKey();
  const account = privateKeyToAccount(key);
  const wallet = { address: account.address, createdMs: Date.now() - 1_000, testedMs: Date.now() };
  const state = createDatabase(stateDb); recordOwnWallet(state.raw, wallet); state.close();
  const store = new AutomaticStore(protectedRoot, witness, { modelUid, initialize: { wallet: wallet.address, walletCreatedMs: wallet.createdMs } });
  store.configure(AUTOMATIC_LIMITS, (FEE_LIMIT_WEI * 100n).toString(), 100); store.enable(); store.close();
  node = await startPaymentNode();
  node.payments.push({ from: payer, to: account.address, units: 1_000_000_000n, block: 20_000 });
}, 30_000);
afterEach(async () => {
  for (const each of children) each.kill("SIGKILL");
  await node.stop();
  process.env.HOME = savedHome;
  fs.rmSync(root, { recursive: true, force: true });
});
describe("the automatic-payment service as a real process", () => {
  it("keeps running through a held bill and a node outage, is readable from another process, and ends on the owner's stop", async () => {
    submitObligation(protectedRoot, bill("big", 6_000)); submitObligation(protectedRoot, bill("small", 2_000));
    const run = service();
    await until(() => node.accepted.size === 1, "the small bill");
    const held = view(store => store.bills().map(each => [each.amountCents, each.hold]));
    expect(held).toEqual([[6_000, "above-payment-limit"], [2_000, null]]);
    expect(() => new AutomaticStore(protectedRoot, witness, { modelUid })).toThrow(); // The live writer holds the lock.
    await finalize();
    node.fault = (q, reply) => say(reply, q, { error: { code: -32000, message: "down" } }); // Outage: every call refused.
    const ticks = run.lines.length;
    await until(() => run.lines.length > ticks + 2, "ticks during the outage");
    expect(run.proc.exitCode).toBeNull();
    node.fault = undefined;
    submitObligation(protectedRoot, bill("after-outage", 3_000));
    await until(() => node.accepted.size === 2, "the bill after the outage", 25_000);
    expect(run.proc.exitCode).toBeNull();
    requestAutomaticStop(protectedRoot);
    expect((await run.done).code).toBe(0);
    expect(run.lines.at(-1)).toEqual({ ended: "owner stop" });
    expect(node.raws.map(raw => parseTransaction(raw).nonce)).toEqual([0, 1]);
  }, 60_000);
  it.each(["before signing", "after the signed bytes are stored"] as const)(
    "survives SIGKILL %s and never sends a second transfer", async stage => {
      submitObligation(protectedRoot, bill("one", 1_000));
      let reached!: () => void;
      const barrier = new Promise<void>(resolve => { reached = resolve; });
      node.fault = q => {
        if (stage === "before signing" && q.method === "eth_estimateGas") { reached(); return true; }
        if (stage !== "before signing" && q.method === "eth_sendRawTransaction") { reached(); return true; }
        return false;
      };
      const first = service();
      await Promise.race([barrier, first.done.then(() => { throw new Error(`Exited before the boundary: ${first.stderr()}`); })]);
      first.proc.kill("SIGKILL");
      expect((await first.done).signal).toBe("SIGKILL");
      node.fault = undefined;
      const second = service();
      await until(() => node.accepted.size === 1, "one dispatch");
      await finalize();
      await until(() => view(store => store.releases()[0]?.state) === "confirmed", "final settlement");
      requestAutomaticStop(protectedRoot); await second.done;
      expect(new Set(node.raws).size).toBe(1);
      expect(node.accepted.size).toBe(1);
    }, 60_000);
  it("recovers a signing interrupted by SIGKILL by itself, then signs once with the same nonce", async () => {
    submitObligation(protectedRoot, bill("one", 1_000));
    const first = service("after_signature");
    expect((await first.done).signal).toBe("SIGKILL");
    expect(view(store => [store.releases()[0].state, store.policy().pauses])).toEqual(["signing", []]); // Killed before its own pause.
    expect(node.raws).toEqual([]);
    const second = service();
    await until(() => node.accepted.size === 1, "the recovered payment");
    expect(view(store => store.notices().map(each => each.state))).toEqual(["reserved", "recovered", "signed"]);
    requestAutomaticStop(protectedRoot); await second.done;
    expect(node.raws.map(raw => parseTransaction(raw).nonce)).toEqual([0]);
  }, 60_000);
  it("repairs at start-up a witness left one generation behind by a killed service", async () => {
    submitObligation(protectedRoot, bill("one", 1_000));
    const first = service("protected_commit");
    expect((await first.done).signal).toBe("SIGKILL");
    const current = fs.readFileSync(witness, "utf8"), generation = (JSON.parse(current) as { generation: number }).generation;
    fs.writeFileSync(witness, current.replace(/"generation":\d+/, `"generation":${generation - 1}`)); // As if killed before the witness write.
    const second = service();
    await until(() => second.lines.some(line => line.started), "start-up");
    expect(second.lines[0]).toEqual({ started: true, repairedWitness: true });
    await until(() => node.accepted.size === 1, "the dispatch of the committed bytes");
    requestAutomaticStop(protectedRoot); await second.done;
    expect(node.accepted.size).toBe(1);
  }, 60_000);
});
