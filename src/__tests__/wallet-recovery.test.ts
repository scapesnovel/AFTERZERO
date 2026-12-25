/** Real process loss and checkpoint recovery. A loopback node and disposable funds only.
 * AFTERZERO_TEST_COMPILED=1 runs these same controls against the built root command. */
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, parseTransaction, type Hex } from "viem";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { createLocalTools } from "../agent/local-tools.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { readPayment } from "../own-wallet/payments.js";
import { readOwnWallet } from "../own-wallet/record.js";
import { readSigned } from "../own-wallet/release.js";
import { payee, payer, startPaymentNode, type PaymentNode } from "./payment-node.js";

const start = process.env.AFTERZERO_TEST_COMPILED === "1"
  ? [fileURLToPath(new URL("../../dist/index.js", import.meta.url))]
  : ["--import", "tsx", fileURLToPath(new URL("../index.ts", import.meta.url))];
let root: string, home: string, key: string, backup: string, node: PaymentNode;
const children = new Set<ChildProcess>();
const draft = { to: payee, amount_cents: 123, category: "operations", reason: "Disposable test service" };
function launch(...args: string[]) {
  const proc = spawn(process.execPath, [...start, ...args], { env: {
    HOME: home, PATH: process.env.PATH, GIT_EXEC_PATH: process.env.GIT_EXEC_PATH,
    AFTERZERO_RPC_URL: node.url,
  } });
  children.add(proc);
  let stdout = "", stderr = "";
  proc.stdout.on("data", chunk => { stdout += chunk; });
  proc.stderr.on("data", chunk => { stderr += chunk; });
  const timer = setTimeout(() => proc.kill("SIGKILL"), 25_000);
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", (code, signal) => {
      clearTimeout(timer); children.delete(proc); resolve({ code, signal, stdout, stderr });
    });
  });
  return { proc, done };
}
async function cli(...args: string[]) {
  const result = await launch(...args).done;
  expect(result.code, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}
function state<T>(work: (db: ReturnType<typeof createDatabase>) => T): T {
  const db = createDatabase(path.join(home, ".afterzero", "state.db"), "all", "existing-local");
  try { return work(db); } finally { db.close(); }
}
async function propose(reason = draft.reason) {
  const db = createDatabase(path.join(home, ".afterzero", "state.db"), "all", "existing-local");
  try {
    const [result] = await createLocalTools(db, getOrCreateLocalIdentity(db)).run([{ type: "function", id: "fixture",
      function: { name: "propose_payment", arguments: JSON.stringify({ ...draft, reason }) } }]);
    expect(result.error).toBeUndefined();
    return Number(/Payment (\d+)/.exec(result.result)?.[1]);
  } finally { db.close(); }
}
const payArgs = (id = 1) => ["--own-wallet", "pay", String(id), payee, "1.23", "--key-file", key];
const sync = () => cli("--own-wallet", "sync");
const payment = (id = 1) => state(db => readPayment(db.raw, id));
const expense = () => state(db => db.raw.prepare("SELECT reference, amount_cents FROM ledger_entries").all());
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "wallet-recovery-"));
  home = path.join(root, "source");
  fs.mkdirSync(home, { mode: 0o700 });
  key = path.join(root, "operator.key"); backup = path.join(root, "backup.wallet");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  node = await startPaymentNode();
  await cli("--init");
  await cli("--own-wallet", "create", backup, "--key-file", key);
  await cli("--own-wallet", "verify", backup, "--key-file", key);
  const address = state(db => getAddress(readOwnWallet(db.raw)!.address));
  node.payments.push({ from: payer, to: address, units: 10_000_000n, block: 20_000 });
  await sync();
  await propose();
}, 30_000);
afterEach(async () => {
  for (const child of children) child.kill("SIGKILL");
  await node.stop();
  fs.rmSync(root, { recursive: true, force: true });
});
it.each(["before_signature", "after_storage", "after_broadcast"] as const)(
  "survives SIGKILL %s and never substitutes another transfer", async stage => {
    let reached!: () => void;
    const barrier = new Promise<void>(resolve => { reached = resolve; });
    node.fault = (q) => {
      if (stage === "before_signature" && q.method === "eth_estimateGas") { reached(); return true; }
      if (stage !== "before_signature" && q.method === "eth_sendRawTransaction") {
        if (stage === "after_broadcast") void node.accept(q.params[0] as Hex).then(reached);
        else reached();
        return true; // Hold the reply; kill at an observed boundary, not after an arbitrary sleep.
      }
      return false;
    };
    const child = launch(...payArgs());
    await Promise.race([barrier, child.done.then(result => { throw new Error(`Exited before boundary: ${result.stderr}`); })]);
    const saved = stage === "before_signature" ? undefined : state(db => readSigned(db.raw, 1));
    expect(payment()?.status).toBe(saved ? "under_way" : "open");
    expect(expense()).toEqual([]);
    child.proc.kill("SIGKILL");
    expect((await child.done).signal).toBe("SIGKILL");
    node.fault = undefined;
    await cli(...payArgs());
    const after = state(db => readSigned(db.raw, 1));
    if (saved) expect(after).toEqual(saved);
    expect(node.accepted.size).toBe(1);
    expect(new Set(node.raws)).toEqual(new Set([after.raw]));
    await node.mine();
    await sync();
    expect([payment()?.status, expense()]).toEqual(["under_way", []]);
    node.final = node.head;
    await sync(); await sync();
    expect(payment()?.status).toBe("confirmed");
    expect(expense()).toEqual([{ reference: "payment:1", amount_cents: 123 }]);
  }, 35_000);
it("several actual pay processes share one durable signature and one network nonce", async () => {
  const runs = await Promise.all(Array.from({ length: 3 }, () => launch(...payArgs()).done));
  expect(runs.filter(each => each.code === 0)).not.toHaveLength(0);
  for (const refused of runs.filter(each => each.code !== 0)) {
    expect(refused.stderr).toMatch(/under way|changed|another sent or pending/);
  }
  expect(node.accepted.size).toBe(1);
  expect(new Set(node.raws).size).toBe(1);
  expect(payment()?.status).toBe("under_way");
  expect(expense()).toEqual([]);
}, 35_000);
it("restores an old checkpoint, blocks an unknown outgoing payment until final sync, then uses the next nonce", async () => {
  const archive = path.join(root, "old.azsnap");
  await cli("--snapshot", archive, "--key-file", key);
  await cli(...payArgs());
  const first = state(db => readSigned(db.raw, 1));
  await node.mine();
  fs.rmSync(home, { recursive: true }); // Only the old archive, backup and operator key survive.
  home = path.join(root, "recovered");
  fs.mkdirSync(home, { mode: 0o700 });
  await cli("--restore", archive, "--key-file", key);
  expect(payment()?.status).toBe("void");
  expect((await cli("--own-wallet")).keyFile).toBe("missing");
  await cli("--own-wallet", "restore", backup, "--key-file", key);
  const id = await propose("New reviewed test service");
  let refused = await launch(...payArgs(id)).done;
  expect(refused.code).toBe(1);
  expect(node.accepted.size).toBe(1);
  await sync(); // Finds the not-final transfer, but cannot release against it.
  refused = await launch(...payArgs(id)).done;
  expect(refused.code).toBe(1);
  expect(refused.stderr).toMatch(/on its way out/);
  node.final = node.head;
  await sync();
  await cli(...payArgs(id));
  const next = state(db => readSigned(db.raw, id));
  expect(parseTransaction(first.raw).nonce).toBe(0);
  expect(parseTransaction(next.raw).nonce).toBe(1);
  expect(node.accepted.size).toBe(2);
  expect(expense()).toEqual([]); // The old payment has no proposal in restored state; no invented booking.
}, 45_000);
it("retains a signed checkpoint payment as under way, restores its key separately and repeats identical bytes", async () => {
  await cli(...payArgs());
  const first = state(db => readSigned(db.raw, 1));
  const archive = path.join(root, "signed.azsnap");
  await cli("--snapshot", archive, "--key-file", key);
  fs.rmSync(home, { recursive: true });
  home = path.join(root, "recovered");
  fs.mkdirSync(home, { mode: 0o700 });
  await cli("--restore", archive, "--key-file", key);
  expect(payment()?.status).toBe("under_way");
  const refused = await launch(...payArgs()).done;
  expect(refused.code).toBe(1);
  expect(node.raws).toHaveLength(1);
  await cli("--own-wallet", "restore", backup, "--key-file", key);
  await cli(...payArgs());
  expect(state(db => readSigned(db.raw, 1))).toEqual(first);
  expect(node.raws).toEqual([first.raw, first.raw]);
  await node.mine();
  node.final = node.head;
  await sync();
  expect(expense()).toEqual([{ reference: "payment:1", amount_cents: 123 }]);
}, 45_000);
it("runs a real root local loop with a pretend model, then requires the operator's exact facts and key", async () => {
  const requests: { tools: { function: { name: string } }[] }[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      requests.push(JSON.parse(body));
      response.end(JSON.stringify({ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        choices: [{ message: { role: "assistant", content: "Proposal only", tool_calls: [
          { type: "function", id: "payment", function: { name: "propose_payment",
            arguments: JSON.stringify({ ...draft, reason: "Model's disposable service request" }) } },
          { type: "function", id: "no-pay-authority", function: { name: "pay", arguments: "{}" } },
        ] } }] }));
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address() as { port: number };
    const configFile = path.join(home, ".afterzero", "automaton.json");
    const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
    fs.writeFileSync(configFile, JSON.stringify({ ...config, inferenceModel: "fixture", ollamaBaseUrl: `http://127.0.0.1:${port}` }));
    const child = launch("--run", "--backend", "local");
    let logs = "", reached!: () => void;
    const committed = new Promise<void>(resolve => { reached = resolve; });
    for (const stream of [child.proc.stdout, child.proc.stderr]) stream.on("data", chunk => {
      logs += chunk;
      if (logs.includes("Recorded local turn")) reached();
    });
    await Promise.race([committed, child.done.then(result => { throw new Error(`No committed turn: ${result.stderr}`); })]);
    child.proc.kill("SIGTERM");
    expect((await child.done).code).toBe(0);
    expect(requests[0].tools.map(each => each.function.name)).toContain("propose_payment");
    expect(requests[0].tools.map(each => each.function.name)).not.toContain("pay");
    expect(payment(2)?.status).toBe("open");
    expect(node.accepted.size).toBe(0);
    expect(expense()).toEqual([]);
    const wrongFacts = payArgs(2); wrongFacts[4] = "1.24";
    expect((await launch(...wrongFacts).done).code).toBe(1);
    const wrongKey = path.join(root, "wrong.key");
    fs.writeFileSync(wrongKey, randomBytes(32), { mode: 0o600 });
    const wrongKeyArgs = payArgs(2); wrongKeyArgs[6] = wrongKey;
    expect((await launch(...wrongKeyArgs).done).code).toBe(1);
    expect(node.accepted.size).toBe(0);
    await cli(...payArgs(2));
    expect(payment(2)?.status).toBe("under_way");
    await node.mine();
    node.final = node.head;
    await sync(); await sync();
    expect(payment(2)?.status).toBe("confirmed");
    expect(expense()).toEqual([{ reference: "payment:2", amount_cents: 123 }]);
    expect(await cli("--own-wallet", "reject", "1")).toMatchObject({ action: "reject", changed: true, payment: { status: "rejected" } });
    expect(expense()).toEqual([{ reference: "payment:2", amount_cents: 123 }]);
  } finally {
    server.closeAllConnections(); server.close();
  }
}, 45_000);
