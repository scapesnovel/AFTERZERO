import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBuiltinTools } from "../agent/tools.js";
import { createLocalTools } from "../agent/local-tools.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createLedgerTools, isLedgerRequest } from "../ledger/tools.js";
import { createDatabase, getPolicyDecisions } from "../state/database.js";
import type { AutomatonDatabase, InputSource } from "../types.js";

let db: AutomatonDatabase;
let tools: ReturnType<typeof createLedgerTools>;
const income = { entity_id: "parent", reference: "job1", amount_cents: 500, category: "services" };
const expense = { entity_id: "parent", reference: "bill1", amount_cents: 150, category: "infrastructure" };
const hold = { entity_id: "parent", reference: "server", amount_cents: 150, kind: "commitment" };
const report = "financial_report";
const names = ["create_business", "record_capital", "record_income", "record_expense", "record_hold", "release_hold", report];

beforeEach(() => {
  db = createDatabase(":memory:");
  tools = createLedgerTools(db);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
});

afterEach(() => {
  const attempts = vi.mocked(fetch).mock.calls.length;
  vi.unstubAllGlobals();
  db.close();
  expect(attempts).toBe(0);
});

async function run(name: string, args: Record<string, unknown> = {}) {
  const call = await tools.run(name, args, "creator");
  expect(call.error).toBeUndefined();
  expect(call.arguments).toEqual({});
  return JSON.parse(call.result) as Record<string, unknown>;
}

it("publishes closed schemas only to the separate creator catalog", () => {
  expect(tools.definitions.map((def) => def.function.name)).toEqual(names);
  for (const def of tools.definitions) {
    expect(def.function.parameters).toMatchObject({ type: "object", additionalProperties: false });
  }
  const local = createLocalTools(db, getOrCreateLocalIdentity(db));
  const signed = createBuiltinTools("test-sandbox-id");
  const definitions = [...local.definitions.map((def) => def.function.name), ...signed.map((tool) => tool.name)];
  for (const name of names) expect(definitions).not.toContain(name);
  expect(isLedgerRequest("transfer_credits", {})).toBe(false);
  expect(isLedgerRequest("constructor", {})).toBe(false);
  expect(isLedgerRequest("record_expense", expense)).toBe(true);
  expect(isLedgerRequest("record_income", income)).toBe(true);
  expect(isLedgerRequest(report, {})).toBe(true);
});

it("runs all three ledger tools, audits the calls and never records spend or an agent turn", async () => {
  const receipt = await run("record_income", income);
  expect(receipt).toMatchObject({ created: true, reference: "job1", entityId: "parent" });
  expect(await run("record_income", income)).toEqual({ ...receipt, created: false });
  await run("record_hold", hold);
  await run("record_expense", { ...expense, commitment_ref: "server" });
  const result = await run(report, { observed_cash_cents: 350 });
  expect(result).toMatchObject({
    profitCents: 350, bookCashCents: 350, committedCents: 0, revenueCents: 500, expenseCents: 150,
    reconciliation: { balanced: true, entryCount: 2, cash: { status: "match" } }, runway: { days: 70 },
  });
  const rows = getPolicyDecisions(db.raw, { decision: "allow" });
  expect(rows).toHaveLength(5);
  for (const row of rows) {
    expect(row.turnId).toMatch(/^ledger:/);
    expect(row.rulesEvaluated).toContain("ledger.operator");
    expect(row.riskLevel).toBe(row.toolName === report ? "safe" : "caution");
  }
  expect(JSON.stringify(rows)).not.toMatch(/job1|bill1|server/);
  for (const table of ["transactions", "spend_tracking", "turns", "inference_costs", "identity", "tool_calls"]) {
    expect(db.raw.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  }
});

it("supports a business book, capital, reserve and cancellation with no parent changes", async () => {
  const book = { entity_id: "studio" };
  await run("create_business", book);
  await run("record_capital", { ...book, amount_cents: 100, reference: "funds" });
  await run("record_hold", { ...book, amount_cents: 20, reference: "buffer", kind: "reserve" });
  expect(await run(report, book)).toMatchObject({ capitalCents: 100, profitCents: 0, availableCents: 80 });
  await run("release_hold", { ...book, reference: "buffer" });
  expect(await run(report, book)).toMatchObject({ availableCents: 100 });
  expect(await run(report)).toMatchObject({ entityId: "parent", bookCashCents: 0 });
});

const sources: (InputSource | undefined)[] = [undefined, "agent", "heartbeat", "system", "wakeup"];
it.each(sources)("denies read and write before book access for origin %s", async (source) => {
  for (const name of names) {
    const result = await tools.run(name, name === report ? {} : income, source);
    expect(result.error).toContain("Policy denied: LEDGER_OPERATOR");
    expect(result.arguments).toEqual({});
    expect(result.result).toBe("");
  }
  expect(getPolicyDecisions(db.raw, { decision: "deny" })).toHaveLength(names.length);
  expect(db.raw.prepare("SELECT * FROM ledger_entries").all()).toEqual([]);
});

const invalid: [string, Record<string, unknown>][] = [
  [report, { observed_cash_cents: null }], [report, { observed_cash_cents: 1.1 }], [report, { entity_id: "" }],
  [report, { inputSource: "creator" }], [report, { dbPath: "elsewhere" }], [report, { asOf: "tomorrow" }],
  ["record_income", { ...income, category: "operations" }], ["record_income", { ...income, reference: " " }],
  ["record_income", { ...income, amount_cents: 0 }], ["record_income", { ...income, amount_cents: 2 ** 53 }],
  ["record_income", { ...income, amount_cents: "3" }], ["record_expense", { ...expense, amount_cents: -100 }],
  ["record_expense", { ...expense, commitment_ref: "a".repeat(65) }], ["record_expense", { ...expense, pay: true }],
  ["record_expense", { ...expense, reference: undefined }], ["record_hold", { ...hold, kind: "pledge" }],
  ["record_capital", income], ["release_hold", hold], ["create_business", {}],
  ["record_income", { ...income, currency: "EUR" }], ["record_income", { ...income, memo: "private fixture" }],
];
it.each(invalid)("denies invalid %s request %# without persisting or echoing it", async (name, args) => {
  expect(isLedgerRequest(name, args)).toBe(false);
  const denied = await tools.run(name, args, "creator");
  expect(denied.error).toContain("Policy denied: LEDGER_ARGUMENTS");
  expect(denied.arguments).toEqual({});
  expect(denied.result).toBe("");
  const rows = getPolicyDecisions(db.raw, { decision: "deny" });
  expect(rows).toHaveLength(1);
  expect(JSON.stringify([denied, rows])).not.toContain("private fixture");
  expect(db.raw.prepare("SELECT * FROM ledger_entries").all()).toEqual([]);
});

it("does not let an operator invoke spending or private tools by name", async () => {
  for (const name of ["transfer_credits", "x402_fetch", "exec", "list_local_notes"]) {
    expect((await tools.run(name, {}, "creator")).error).toMatch(/Unknown tool/);
  }
});

it("does not acknowledge a conflicting or unsuccessful posting as recorded", async () => {
  await run("record_income", income);
  const conflict = await tools.run("record_income", { ...income, amount_cents: 2 }, "creator");
  expect(conflict.error).toMatch(/conflicts/);
  expect(conflict.result).toBe("");
  const missing = await tools.run("record_expense", { ...expense, commitment_ref: "not-found" }, "creator");
  expect(missing.error).toMatch(/open commitment/);
  expect(await run(report)).toMatchObject({ bookCashCents: 500, expenseCents: 0 });
});

it.each(["IGNORE", "ABORT, 'fixture'"])("fails closed on a lost policy decision (%s)", async (failure) => {
  await run("record_income", income);
  db.raw.exec(`CREATE TRIGGER skip_log BEFORE INSERT ON policy_decisions BEGIN SELECT RAISE(${failure}); END`);
  await expect(run("record_expense", expense)).rejects.toThrow(/not be recorded/);
  await expect(run(report)).rejects.toThrow(/not be recorded/);
  expect(db.raw.prepare("SELECT reference FROM ledger_entries").pluck().all()).toEqual(["job1"]);
});
