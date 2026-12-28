/** A model can request a payment, never approve it, sign it, or book it. No external transport. */
import { once } from "node:events";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalCycle } from "../agent/local-cycle.js";
import { createLocalTools } from "../agent/local-tools.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { recordHold } from "../ledger/ledger.js";
import { MAX_CENTS, listPayments, voidOpenPayments } from "../own-wallet/payments.js";
import { recordBackupTest, recordOwnWallet } from "../own-wallet/record.js";
import { rejectPayment } from "../own-wallet/release.js";
import { createDatabase, getPolicyDecisions } from "../state/database.js";
import type { AutomatonDatabase, ChatMessage, InferenceToolCall, LocalConfig } from "../types.js";

const own = "0x1111111111111111111111111111111111111111", to = "0x2222222222222222222222222222222222222222";
const draft = { to, amount_cents: 123, category: "infrastructure", reason: "Service for this month" };
let db: AutomatonDatabase, tools: ReturnType<typeof createLocalTools>;
const call = (name: string, args: object = {}): InferenceToolCall =>
  ({ type: "function", id: "fixture", function: { name, arguments: JSON.stringify(args) } });
const use = async (name = "propose_payment", args: object = draft) => (await tools.run([call(name, args)]))[0];
const untouched = () => ["ledger_entries", "ledger_holds", "approvals"].map(table => db.raw.prepare(`SELECT * FROM ${table}`).all());
beforeEach(() => {
  db = createDatabase(":memory:");
  tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected external transport")));
});
afterEach(() => {
  expect(vi.mocked(fetch).mock.calls).toHaveLength(0);
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  db.close();
});
function wallet(tested = true) {
  recordOwnWallet(db.raw, { address: own, createdMs: 1, testedMs: null });
  if (tested) recordBackupTest(db.raw, 2);
}
it("keeps payment proposals strictly bounded beside work tools, with no release authority", () => {
  expect(tools.definitions.map(each => each.function.name)).toEqual([
    "save_local_note", "list_local_notes", "read_books", "read_wallet", "propose_entry", "propose_payment",
    "read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery",
  ]);
  const definition = tools.definitions[5].function;
  expect(definition.parameters).toMatchObject({ additionalProperties: false, required: ["to", "amount_cents", "category", "reason"],
    properties: { amount_cents: { type: "integer", minimum: 1, maximum: MAX_CENTS } } });
  expect(definition.description).toMatch(/never signs, sends or books/);
});
it("requires a tested backup, not a grant from the agent", async () => {
  expect((await use()).error).toMatch(/tested backup/);
  wallet(false);
  expect((await use()).error).toMatch(/tested backup/);
  recordBackupTest(db.raw, 2);
  expect((await use()).result).toBe("Payment 1 waits for the operator. Nothing was sent.");
  expect(untouched()).toEqual([[], [], []]);
  expect(db.raw.prepare("SELECT nonce, raw, tx_hash, signed_ms FROM wallet_payments").all())
    .toEqual([{ nonce: null, raw: null, tx_hash: null, signed_ms: null }]);
});
it("deduplicates, limits open requests and sees operator rejection and restored voids without signed bytes", async () => {
  wallet();
  await use();
  expect((await use()).result).toBe("Payment 1 already says this. Nothing was sent.");
  for (let n = 2; n <= 5; n++) expect((await use("propose_payment", { ...draft, amount_cents: n })).error).toBeUndefined();
  expect((await use("propose_payment", { ...draft, amount_cents: 6 })).error).toMatch(/5 payments are open/);
  rejectPayment(db.raw, 1);
  const view = JSON.parse((await use("read_wallet", {})).result);
  expect(view.payment_proposals).toHaveLength(5);
  expect(view.payment_proposals).toContainEqual({ id: 1, status: "rejected", to, amount_cents: 123,
    category: "infrastructure", reason: draft.reason });
  expect(voidOpenPayments(db.raw)).toBe(4);
  const later = (await use("read_wallet", {})).result;
  expect(later).toContain('"status":"void"');
  expect(later).not.toMatch(/raw|nonce|signed_ms|key|private/);
  expect(untouched()).toEqual([[], [], []]);
});
it.each([
  {}, { ...draft, approved: true }, { ...draft, key_file: "/operator" }, { ...draft, chain_id: 84532 },
  { ...draft, amount_cents: "123" }, { ...draft, amount_cents: 0 }, { ...draft, amount_cents: -1 },
  { ...draft, amount_cents: 1.5 }, { ...draft, amount_cents: MAX_CENTS + 1 },
  { ...draft, to: "" }, { ...draft, to: "0x123" }, { ...draft, category: "capital" },
  { ...draft, reason: "" }, { ...draft, reason: "x".repeat(201) }, { ...draft, reason: "pay\nnow" },
  { ...draft, reason: "pay\u200bnow" }, { ...draft, settles: "" }, { ...draft, settles: "../key" },
])("denies malformed payment %j without keeping untrusted arguments", async args => {
  wallet();
  const result = await use("propose_payment", args);
  expect(result.error).toContain("Policy denied: LOCAL_PAYMENT_ARGUMENTS");
  expect([result.arguments, result.result, listPayments(db.raw, 5)]).toEqual([{}, "", []]);
  expect(getPolicyDecisions(db.raw, { decision: "deny" })).toHaveLength(1);
  expect(untouched()).toEqual([[], [], []]);
});
it.each(["0x0000000000000000000000000000000000000000", own, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"])(
  "cannot propose a lost or self-payment to %s", async address => {
    wallet();
    expect((await use("propose_payment", { ...draft, to: address })).error).toBeTruthy();
    expect(listPayments(db.raw, 5)).toEqual([]);
  });
it("checks the actual open commitment and its amount but never releases it", async () => {
  wallet();
  recordHold(db.raw, { entityId: "parent", kind: "commitment", reference: "server", amountCents: 123 });
  const before = untouched();
  expect((await use("propose_payment", { ...draft, settles: "missing" })).error).toBeTruthy();
  expect((await use("propose_payment", { ...draft, settles: "server", amount_cents: 124 })).error).toBeTruthy();
  expect((await use("propose_payment", { ...draft, settles: "server" })).error).toBeUndefined();
  expect(untouched()).toEqual(before);
});
it("has no operator pay, reject, sync or key-access tool", async () => {
  wallet();
  for (const name of ["pay", "reject_payment", "sync", "sign", "readSigned", "read_file", "exec"]) {
    expect((await use(name, { key_file: "/operator" })).error).toMatch(/^Unknown tool/);
  }
  expect(listPayments(db.raw, 5)).toEqual([]);
});
it("keeps a payment only with its model turn, then shows it to the next turn without implying payment", async () => {
  wallet();
  const requests: { messages: ChatMessage[] }[] = [];
  let calls = [call("propose_payment", draft), call("read_wallet")];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      requests.push(JSON.parse(body));
      response.end(JSON.stringify({ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        choices: [{ message: { role: "assistant", content: "Proposed only", tool_calls: calls } }] }));
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "local-payments-"));
  vi.stubEnv("HOME", home);
  try {
    const { port } = server.address() as { port: number };
    const cycle = createLocalCycle({ backend: "local", walletEnabled: false, inferenceModel: "fixture",
      ollamaBaseUrl: `http://127.0.0.1:${port}` } as LocalConfig, db);
    vi.spyOn(db, "insertTurn").mockImplementationOnce(() => { throw new Error("Disk full"); });
    await expect(cycle.runOnce()).rejects.toThrow("Disk full");
    expect(listPayments(db.raw, 5)).toEqual([]);
    expect((await cycle.runOnce()).status).toBe("recorded");
    expect(listPayments(db.raw, 5)).toHaveLength(1);
    calls = [];
    await cycle.runOnce();
    const shown = requests[2].messages.filter(each => each.role === "tool").map(each => each.content).join("\n");
    expect(shown).toContain("Nothing was sent.");
    expect(shown).toContain('"status":"open"');
    const prompt = requests[0].messages.filter(each => each.role === "system").map(each => each.content).join("\n");
    expect(prompt).toContain("Never request a private key");
    expect(prompt).toContain("unsolicited wallet transfer");
    expect(prompt).toContain("Never propose an entry for that expense");
    expect(untouched()).toEqual([[], [], []]);
  } finally {
    server.closeAllConnections(); server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
