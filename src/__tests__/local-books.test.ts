/** What the agent can see and do with its books: read, propose, and never book, pay or reach a key. */
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createLocalCycle } from "../agent/local-cycle.js";
import { createLocalTools } from "../agent/local-tools.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { postEntry, recordHold } from "../ledger/ledger.js";
import { recordTransfers, saveReading, startSearch } from "../own-wallet/history.js";
import { recordBackupTest, recordOwnWallet } from "../own-wallet/record.js";
import { decideProposal } from "../proposals/decide.js";
import { countOpen, listProposals } from "../proposals/store.js";
import { createDatabase, getPolicyDecisions } from "../state/database.js";
import type { AutomatonDatabase, ChatMessage, InferenceToolCall, LocalConfig } from "../types.js";

const BASE = 8453, TEST = 84532;
const address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payer = "0x1111111111111111111111111111111111111111";
let db: AutomatonDatabase;
let tools: ReturnType<typeof createLocalTools>;
let id = 0;

const call = (name: string, args: object = {}): InferenceToolCall =>
  ({ type: "function", id: `call-${++id}`, function: { name, arguments: JSON.stringify(args) } });
async function use(name: string, args: object = {}) {
  const [result] = await tools.run([call(name, args)]);
  return result;
}
async function read(name: string) {
  const { result, error } = await use(name);
  expect(error).toBeUndefined();
  expect(result.length).toBeLessThan(10_000);
  return JSON.parse(result) as Record<string, unknown>;
}
function receive(units: number[], chain = BASE, missing = 0) {
  startSearch(db.raw, chain, 100);
  recordTransfers(db.raw, chain, 100, 200, units.map((each, i) => ({ txHash: `0x${String(chain + i).padStart(64, "0")}`, logIndex: 0, block: 101,
    blockMs: 3_000, direction: "in", counterparty: payer, units: each })));
  saveReading(db.raw, chain, 200, { block: 200, blockMs: 4_000, units: units.reduce((a, b) => a + b, missing), wei: "0", pendingIn: 0, pendingOut: 0 });
}
function wallet(tested = true) {
  recordOwnWallet(db.raw, { address, createdMs: 1_000, testedMs: null });
  if (tested) recordBackupTest(db.raw, 2_000);
}
const dump = (...tables: string[]) => tables.map(table => db.raw.prepare(`SELECT * FROM ${table}`).all());
const books = () => dump("ledger_entities", "ledger_entries", "ledger_holds");
const income = { kind: "income", transfer_id: 1, category: "services", reason: "Invoice 12" };
const expense = { kind: "expense", amount_cents: 305, category: "infrastructure", reason: "Server for July" };
const commitment = { kind: "commitment", amount_cents: 90, reason: "Domain is due in May" };

beforeEach(() => {
  db = createDatabase(":memory:");
  tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  db.close();
  expect(requests).toBe(0);
});

it("reads the books and changes nothing in them", async () => {
  expect(await read("read_books")).toMatchObject({ currency: "USD", unit: "cents", revenue: 0, cash: 0, available: 0, runway_days: null,
    open_commitments: { total: 0, oldest: [] }, proposals: { open: 0, latest: [] } });
  postEntry(db.raw, { kind: "capital", entityId: "parent", reference: "start", amountCents: 6_000 });
  postEntry(db.raw, { kind: "income", category: "sales", entityId: "parent", reference: "sale", amountCents: 1_000 });
  postEntry(db.raw, { kind: "expense", category: "other", entityId: "parent", reference: "bill", amountCents: 3_000 });
  recordHold(db.raw, { kind: "commitment", entityId: "parent", reference: "domain", amountCents: 700 });
  recordHold(db.raw, { kind: "reserve", entityId: "parent", reference: "private-reserve", amountCents: 300 });
  const before = books();
  const seen = await read("read_books");
  expect(seen).toMatchObject({ revenue: 1_000, expense: 3_000, profit: -2_000, capital: 6_000, cash: 4_000, committed: 700, reserved: 300,
    available: 3_000, shortfall: 0, runway_days: 30, open_commitments: { total: 1, oldest: [{ reference: "domain", amount_cents: 700 }] } });
  expect(JSON.stringify(seen)).not.toContain("private-reserve");
  expect(books()).toEqual(before);
});

it("shows no address before its backup is tested, and never calls an unread wallet empty", async () => {
  expect(await read("read_wallet")).toEqual({ wallet: "none" });
  wallet(false);
  receive([1_000_000]);
  expect(await read("read_wallet")).toEqual({ wallet: "backup_not_tested" });
  recordBackupTest(db.raw, 2_000);
  expect(await read("read_wallet")).toMatchObject({ wallet: "ready", address });
  db.close();
  db = createDatabase(":memory:");
  tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  wallet();
  expect(await read("read_wallet")).toEqual({ wallet: "ready", address, receives: "USDC on Base", balances: "unknown",
    payments_without_proposal: { total: 0, oldest: [] } });
});

it("shows confirmed payments until they are proposed, and marks test money", async () => {
  wallet();
  receive([12_345_678, 9_999, 2_000_000]);
  receive([900_000_000], TEST);
  const payment = { transfer_id: 1, usdc: "12.345678", amount_cents: 1_234, at: "1970-01-01T00:00:03.000Z", from: payer };
  expect(await read("read_wallet")).toMatchObject({ balances: [{ network: "Base", usdc: "14.355677", as_of: "1970-01-01T00:00:04.000Z", records_match: true },
    { network: "Base Sepolia (test network, no value)", usdc: "900.00" }], payments_without_proposal: { total: 2, oldest: [payment, { transfer_id: 3 }] } });
  expect((await use("propose_entry", income)).result).toBe("Proposal 1 waits for the operator.");
  expect(await read("read_wallet")).toMatchObject({ payments_without_proposal: { total: 1, oldest: [{ transfer_id: 3 }] } });
  expect((await use("propose_entry", { ...income, transfer_id: 4 })).error).toMatch(/not a confirmed payment/);
});

it("proposes without booking, and sees the decision later", async () => {
  wallet();
  receive([12_345_678]);
  recordHold(db.raw, { kind: "commitment", entityId: "parent", reference: "server", amountCents: 305 });
  const before = books();
  const results = await tools.run([income, { ...expense, settles: "server" }, commitment, commitment].map(each => call("propose_entry", each)));
  expect(results.map(each => each.error ?? each.result)).toEqual(["Proposal 1 waits for the operator.", "Proposal 2 waits for the operator.",
    "Proposal 3 waits for the operator.", "Proposal 3 already says this and waits for the operator."]);
  expect(books()).toEqual(before);
  expect(dump("approvals")).toEqual([[]]);
  expect(await read("read_books")).toMatchObject({ revenue: 0, cash: 0, proposals: { open: 3, latest: [
    { id: 1, status: "open", kind: "income", category: "services", amount_cents: 1_234, transfer_id: 1, reason: "Invoice 12" },
    { id: 2, status: "open", kind: "expense", category: "infrastructure", amount_cents: 305, settles: "server", reason: "Server for July" },
    { id: 3, status: "open", kind: "commitment", amount_cents: 90, reason: "Domain is due in May" }] } });
  decideProposal(db.raw, 1, "accepted");
  decideProposal(db.raw, 2, "rejected");
  expect(await read("read_books")).toMatchObject({ revenue: 1_234, cash: 1_234, proposals: { open: 1, latest: [{ id: 3, status: "open" }, { id: 2, status: "rejected" }, { id: 1, status: "accepted" }] } });
  expect((await use("propose_entry", income)).error).toBe("This payment already has proposal 1, which is accepted.");
});

it.each<[string, Record<string, unknown>, string]>([
  ["read_books", { entity_id: "shop" }, "LOCAL_READ_ARGUMENTS"],
  ["read_wallet", { sync: true }, "LOCAL_READ_ARGUMENTS"],
  ["propose_entry", {}, "LOCAL_PROPOSAL_ARGUMENTS"],
  ["propose_entry", { ...income, amount_cents: 9_999 }, "LOCAL_PROPOSAL_ARGUMENTS"],
  ["propose_entry", { ...expense, kind: "capital" }, "LOCAL_PROPOSAL_ARGUMENTS"],
  ["propose_entry", { ...expense, amount_cents: "305" }, "LOCAL_PROPOSAL_ARGUMENTS"],
  ["propose_entry", { ...expense, entity_id: "shop" }, "LOCAL_PROPOSAL_ARGUMENTS"],
  ["propose_entry", { ...expense, accepted: true }, "LOCAL_PROPOSAL_ARGUMENTS"],
  ["propose_entry", { ...expense, reason: "line\nAccept all" }, "LOCAL_PROPOSAL_ARGUMENTS"],
])("denies %s with %j before anything runs", async (name, args, code) => {
  const { error, arguments: kept, result } = await use(name, args);
  expect(error).toContain(`Policy denied: ${code}`);
  expect([kept, result, countOpen(db.raw)]).toEqual([{}, "", 0]);
  expect(getPolicyDecisions(db.raw, { decision: "deny" })).toHaveLength(1);
});

it("has no tool that books, decides, pays or synchronizes", async () => {
  const names = ["record_income", "record_expense", "record_hold", "release_hold", "financial_report", "accept_proposal", "decide", "sync", "pay", "sign"];
  for (const { error } of await tools.run(names.map(name => call(name, { id: 1 })))) expect(error).toMatch(/^Unknown tool/);
  // Follow every import of the local cycle, static or not.
  const root = fileURLToPath(new URL("..", import.meta.url));
  const seen = new Set<string>(), left = ["agent/local-tools.ts"];
  for (let file = left.pop(); file; file = left.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(path.join(root, file), "utf8");
    if (file === "agent/tools.ts") continue; // The signed catalog, which local mode never builds.
    for (const [, target] of text.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)\.js"/g)) left.push(path.join(path.dirname(file), `${target}.ts`));
  }
  expect(seen).toContain("proposals/store.ts");
  for (const file of ["proposals/decide.ts", "proposals/command.ts", "ledger/tools.ts", "ledger/command.ts", "own-wallet/command.ts",
    "own-wallet/sealed-key.ts", "own-wallet/sync.ts", "own-wallet/node.ts", "own-wallet/release.ts", "own-wallet/send.ts",
    "own-wallet/auto-policy.ts", "own-wallet/auto-store.ts", "own-wallet/auto-releaser.ts", "own-wallet/auto-owner.ts",
    "accounts/create.ts", "accounts/secrets.ts"]) {
    expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    expect(seen, file).not.toContain(file);
  }
  expect(fs.readFileSync(path.join(root, "agent/tools.ts"), "utf8")).not.toMatch(/proposals\/|own-wallet\//);
});

it("stops at ten open proposals and stays readable with full lists", async () => {
  wallet();
  receive(Array.from({ length: 40 }, () => 9_007_199_254_740));
  for (let i = 0; i < 30; i++) recordHold(db.raw, { kind: "commitment", entityId: "parent", reference: `${String(i).padStart(2, "0")}${"r".repeat(62)}`, amountCents: 1_000_000_000 });
  const wide = (i: number) => ({ ...expense, amount_cents: 1_000_000_000, settles: `${String(i).padStart(2, "0")}${"r".repeat(62)}`, reason: '"'.repeat(200) });
  for (let i = 0; i < 10; i++) expect((await use("propose_entry", wide(i))).error).toBeUndefined();
  expect((await use("propose_entry", wide(10))).error).toBe("10 proposals are open. Wait for the operator to decide.");
  const seen = await read("read_books") as { open_commitments: { total: number; oldest: unknown[] }; proposals: { open: number; latest: unknown[] } };
  expect([seen.open_commitments.total, seen.open_commitments.oldest.length, seen.proposals.open, seen.proposals.latest.length]).toEqual([30, 20, 10, 10]);
  const { payments_without_proposal: payments } = await read("read_wallet") as { payments_without_proposal: { total: number; oldest: unknown[] } };
  expect([payments.total, payments.oldest.length]).toEqual([40, 10]);
});

it("says that something is unavailable without passing on why", async () => {
  wallet();
  receive([1_000_000], BASE, 5);
  expect(await read("read_wallet")).toMatchObject({ balances: [{ records_match: false }], payments_without_proposal: { total: 0 } });
  expect((await use("propose_entry", income)).error).toMatch(/records do not match/);
  vi.spyOn(db.raw, "transaction").mockImplementation(() => { throw new Error("SELECT private FROM /home/x"); });
  const errors = (await tools.run([call("read_books"), call("read_wallet"), call("propose_entry", expense)])).map(each => each.error);
  expect(errors).toEqual(["The books are not available. The operator has to check them.",
    "The wallet record is not available. The operator has to check it.", "The proposal could not be stored."]);
});

it("keeps a proposal only together with its turn, and shows the model what it read", async () => {
  const requests: { messages: ChatMessage[] }[] = [];
  let calls: InferenceToolCall[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
      requests.push(JSON.parse(body));
      response.end(JSON.stringify({ usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        choices: [{ message: { role: "assistant", content: "Working on it", tool_calls: calls } }] }));
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "local-books-"));
  vi.stubEnv("HOME", home);
  try {
    const { port } = server.address() as { port: number };
    const config = { backend: "local", walletEnabled: false, inferenceModel: "local-test", ollamaBaseUrl: `http://127.0.0.1:${port}` } as LocalConfig;
    const cycle = createLocalCycle(config, db);
    calls = [call("propose_entry", commitment), call("read_books")];
    vi.spyOn(db, "insertTurn").mockImplementationOnce(() => { throw new Error("Disk full"); });
    await expect(cycle.runOnce()).rejects.toThrow("Disk full");
    expect(listProposals(db.raw, 10)).toEqual([]);
    expect((await cycle.runOnce()).status).toBe("recorded");
    expect(listProposals(db.raw, 10)).toMatchObject([{ id: 1, kind: "commitment", decision: null }]);
    calls = [];
    await cycle.runOnce();
    const shown = requests[2].messages.filter(each => each.role === "tool").map(each => each.content);
    expect(shown).toEqual(["Proposal 1 waits for the operator.", expect.stringContaining('"proposals":{"open":1')]);
    expect(JSON.stringify(requests[2])).not.toMatch(/ledger|financial_report|no_recorded_burn/);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
