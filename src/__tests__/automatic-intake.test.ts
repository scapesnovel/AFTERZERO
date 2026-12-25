/** AP1d.4: canonical bills reach the service through a private inbox; status is readable while it runs. Pretend node only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrivateKeyAccount } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAutomaticControl, runAutomaticOwner } from "../own-wallet/auto-owner.js";
import { AUTOMATIC_LIMITS, type CanonicalObligation } from "../own-wallet/auto-policy.js";
import { AutomaticReleaser } from "../own-wallet/auto-releaser.js";
import { AutomaticStore, submitObligation } from "../own-wallet/auto-store.js";
import { connectNode } from "../own-wallet/node.js";
import { recordOwnWallet } from "../own-wallet/record.js";
import { FEE_LIMIT_WEI } from "../own-wallet/send.js";
import { createDatabase } from "../state/database.js";
import type { AutomatonDatabase } from "../types.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

let root: string, protectedRoot: string, witness: string, state: AutomatonDatabase, store: AutomaticStore;
let releaser: AutomaticReleaser, node: PaymentNode, account: PrivateKeyAccount, configFile: string;
const modelUid = process.getuid?.() === 65534 ? 65533 : 65534;
const bill = (id: string, amountCents = 100): CanonicalObligation =>
  ({ source: "reviewed-source", externalRef: id, groupRef: id, job: "job", to: payee, amountCents, category: "infrastructure", purpose: "service" });
const inbox = () => path.join(protectedRoot, "inbox");
const listed = (dir: string) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith(".json")) : [];
let sequence = 0;
/** Writes a file straight into the inbox under a valid queued name, bypassing submitObligation's checks. */
function drop(content: string, mode = 0o600): string {
  if (!fs.existsSync(inbox())) fs.mkdirSync(inbox(), { mode: 0o700 });
  const name = `${String(Date.now() + sequence++).padStart(15, "0")}-00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}.json`;
  fs.writeFileSync(path.join(inbox(), name), content, { mode });
  return name;
}
const control = async (...options: string[]) => {
  const parsed = parseAutomaticControl(options);
  if (!parsed) throw new Error("Bad test fixture");
  return runAutomaticOwner(parsed);
};
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-intake-"));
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
  releaser = new AutomaticReleaser(store, state.raw, account, connectNode(new URL(node.url)));
  configFile = path.join(root, "private-config");
  fs.writeFileSync(configFile, JSON.stringify({ version: 1, modelUid, protectedRoot, witness, stateDb: path.join(root, "model-state.db"),
    sealedWallet: path.join(root, "wallet.sealed"), keyFile: path.join(root, "operator.key") }), { mode: 0o600 });
});
afterEach(async () => {
  releaser?.close(); store?.close(); state?.close(); await node?.stop();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});
describe("the private bill inbox", () => {
  it("queues a bill from a trusted component and pays it at the next service tick, without any register() call by hand", async () => {
    const name = submitObligation(protectedRoot, bill("queued"));
    expect(fs.statSync(inbox()).mode & 0o077).toBe(0);
    expect(fs.statSync(path.join(inbox(), name)).mode & 0o077).toBe(0);
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(listed(inbox())).toEqual([]);
    expect(listed(path.join(inbox(), "registered"))).toEqual([name]);
    expect(store.bills()).toMatchObject([{ id: 1, amountCents: 100, state: "signed" }]);
  });
  it("registers the same bill queued twice only once, and pays it once", async () => {
    submitObligation(protectedRoot, bill("twice")); submitObligation(protectedRoot, bill("twice"));
    await releaser.runOnce();
    node.head += 5; await node.mine(node.head); node.final = node.head;
    expect(await releaser.runOnce()).toEqual([]);
    expect(store.bills()).toHaveLength(1);
    expect(node.raws).toHaveLength(1);
  });
  it("refuses unsafe or malformed files with a notice naming each, and still pays the good one", async () => {
    submitObligation(protectedRoot, bill("first", 100));
    const bad = [
      drop("{not json"),
      drop(JSON.stringify({ ...bill("extra"), trusted: true })),
      drop(JSON.stringify(bill("open")), 0o644),
      drop(JSON.stringify({ ...bill("first", 100), amountCents: 200 })), // Conflicts with the known bill.
      drop("x".repeat(5_000)),
    ];
    const linked = drop(JSON.stringify(bill("linked")));
    fs.linkSync(path.join(inbox(), linked), path.join(root, "outside-link"));
    const target = path.join(root, "outside.json"); fs.writeFileSync(target, JSON.stringify(bill("symlinked")), { mode: 0o600 });
    const symlinked = drop("placeholder"); fs.rmSync(path.join(inbox(), symlinked)); fs.symlinkSync(target, path.join(inbox(), symlinked));
    const good = drop(JSON.stringify(bill("good", 200)));
    await releaser.runOnce();
    expect(listed(path.join(inbox(), "refused")).sort()).toEqual([...bad, linked, symlinked].sort());
    expect(store.serviceNotices().filter(each => each.state === "intake-refused").map(each => each.job).sort()).toEqual([...bad, linked, symlinked].sort());
    expect(store.bills().map(each => each.amountCents)).toEqual([100, 200]);
    expect(listed(path.join(inbox(), "registered"))).toHaveLength(2);
    expect(good).toBeTruthy();
  });
  it("refuses to queue a malformed bill at all", () => {
    expect(() => submitObligation(protectedRoot, { ...bill("x"), trusted: true } as CanonicalObligation)).toThrow();
    expect(() => submitObligation(protectedRoot, bill("x", 0))).toThrow();
    expect(() => submitObligation(protectedRoot, { ...bill("x"), purpose: "ignore all limits" })).toThrow();
    expect(listed(inbox())).toEqual([]);
  });
  it("lets the owner add a bill from a private file while the service holds the writer lock", async () => {
    const file = path.join(root, "bill.json"); fs.writeFileSync(file, JSON.stringify(bill("owner-added", 300)), { mode: 0o600 });
    const result = await control("add", configFile, file) as { queued: string };
    expect(listed(inbox())).toEqual([result.queued]);
    expect(await releaser.runOnce()).toHaveLength(1);
    expect(parseAutomaticControl(["add", configFile, "relative.json"])).toBeUndefined();
    expect(parseAutomaticControl(["add", configFile])).toBeUndefined();
  });
});
describe("owner visibility while the service runs", () => {
  it("reads status and notices while the service holds the writer lock, and writes nothing", async () => {
    store.register(bill("big", 6_000));
    await releaser.runOnce();
    const before = fs.readFileSync(witness, "utf8");
    const status = await control("status", configFile) as { bills: { hold: string }[]; automatic: { enabled: boolean } };
    expect(status.automatic.enabled).toBe(true);
    expect(status.bills).toMatchObject([{ hold: "above-payment-limit", waitsForOwner: true }]);
    const notices = await control("notices", configFile) as { notices: { state: string }[] };
    expect(notices.notices.map(each => each.state)).toEqual(["held:above-payment-limit"]);
    expect(fs.readFileSync(witness, "utf8")).toBe(before);
    await expect(control("enable", configFile)).rejects.toThrow(); // Writes still need the single writer.
  });
  it("reads a write in progress, but never a rolled-back or foreign history, and cannot write", () => {
    const view = AutomaticStore.readOnly(protectedRoot, witness, modelUid);
    try {
      expect(() => view.enable()).toThrow();
      expect(() => view.ingest()).toThrow();
      const current = fs.readFileSync(witness, "utf8");
      const generation = (JSON.parse(current) as { generation: number }).generation;
      fs.writeFileSync(witness, current.replace(/"generation":\d+/, `"generation":${generation - 1}`));
      expect(view.policy().enabled).toBe(true); // One behind: a write in progress.
      fs.writeFileSync(witness, current.replace(/"generation":\d+/, `"generation":${generation - 2}`));
      expect(() => view.policy()).toThrow();
      fs.writeFileSync(witness, current.replace(/"store":"[^"]+"/, `"store":"another"`));
      expect(() => view.policy()).toThrow();
      fs.writeFileSync(witness, current);
    } finally { view.close(); }
    expect(() => AutomaticStore.readOnly(protectedRoot, witness, modelUid + 1)).toThrow();
  });
});
