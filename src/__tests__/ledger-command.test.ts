import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConfigPath, resolvePath, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import * as wallet from "../identity/wallet.js";
import * as provision from "../identity/provision.js";
import { createDatabase } from "../state/database.js";
import { stateDirLocations } from "../state-dir.js";
import { parseRuntimeCommand as parse } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { parseLedgerCommand, runLedgerCommand } from "../ledger/command.js";

const income = ["record_income", "entity_id=parent", "reference=job1", "category=services", "amount_cents=5000"];
let home: string;
let current: string;
let legacy: string;
let file: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "afterzero-ledger-"));
  vi.stubEnv("HOME", home);
  ({ current, legacy } = stateDirLocations(home));
  file = path.join(current, "state.db");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
  vi.spyOn(wallet, "readStoredWallet");
  vi.spyOn(wallet, "getWallet");
  vi.spyOn(provision, "loadApiKeyFromConfig");
});

afterEach(() => {
  const calls = [fetch, wallet.readStoredWallet, wallet.getWallet, provision.loadApiKeyFromConfig]
    .map((fn) => vi.mocked(fn).mock.calls.length);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(calls).toEqual([0, 0, 0, 0]);
});

function initialize() {
  const profile = saveNewLocalConfig();
  const db = createDatabase(resolvePath(profile.dbPath));
  try { return getOrCreateLocalIdentity(db); } finally { db.close(); }
}

async function ledger(...fields: string[]) {
  const result = await runLedgerCommand(parseLedgerCommand(fields));
  return JSON.parse(result) as Record<string, unknown>;
}

it("defaults to reporting only and preserves help and version precedence", () => {
  expect(parse(["--ledger"])).toEqual({ action: "--ledger", tool: "financial_report", args: {} });
  expect(parse(["--ledger", ...income])).toEqual({ action: "--ledger", tool: "record_income", args: {
    entity_id: "parent", reference: "job1", category: "services", amount_cents: 5000,
  } });
  expect(parse(["--ledger", ...income, "-h"])).toEqual({ action: "--help" });
  expect(parse(["--ledger", ...income, "--version"])).toEqual({ action: "--version" });
  expect(parse(["--ledger", "financial_report", "observed_cash_cents=-300"])).toMatchObject({
    args: { observed_cash_cents: -300 },
  });
  expect(fs.readdirSync(home)).toEqual([]);
});

const invalid = [
  "--run", "--wallet", "--init", "--backend local", "exec", "transfer_credits amount_cents=100",
  "financial_report entity_id=parent entity_id=shop", "financial_report =x", "financial_report entity_id=one=two",
  "financial_report observed_cash_cents=", "financial_report observed_cash_cents=1.00000000000000001",
  "financial_report observed_cash_cents=0x42", "financial_report observed_cash_cents=01",
  "financial_report observed_cash_cents=1e2", "financial_report observed_cash_cents=9007199254740992",
  "financial_report observed_cash_cents=-0", "financial_report entity_id=" + "a".repeat(200),
  "record_expense amount_cents=10", income.join(" ") + " amount_cents=5", income.join(" ") + " --run",
  income.join(" ") + " memo=private-fixture", "financial_report __proto__=x",
];
it.each(invalid)("rejects malformed operator command %# before touching the installation", (options) => {
  fs.mkdirSync(legacy);
  expect(() => parse(["--ledger", ...options.split(" ")])).toThrow(/^Invalid ledger command\./);
  expect(fs.readdirSync(home)).toEqual([path.basename(legacy)]);
});

describe("initialized local database required", () => {
  it("does not implicitly create either a profile or a database", async () => {
    await expect(ledger(...income)).rejects.toThrow(/initialized local profile/);
    expect(fs.readdirSync(home)).toEqual([]);
    saveNewLocalConfig();
    await expect(ledger(...income)).rejects.toThrow(/database missing/);
    expect(fs.readdirSync(current)).toEqual(["automaton.json"]);
  });

  it.each([{}, { backend: "conway", walletEnabled: true }, { backend: "local", walletEnabled: true }])(
    "refuses a legacy, signed or invalid profile %# without looking for credentials", async (profile) => {
      initialize();
      fs.writeFileSync(getConfigPath(), JSON.stringify(profile));
      await expect(ledger(...income)).rejects.toThrow(/local profile|signing wallet/);
      const db = createDatabase(file);
      try { expect(db.raw.prepare("SELECT * FROM ledger_entries").all()).toEqual([]); } finally { db.close(); }
    },
  );

  it("refuses an unrelated SQLite file without writing base tables", async () => {
    saveNewLocalConfig();
    const unrelated = new Database(file);
    unrelated.exec("CREATE TABLE other (x TEXT)");
    unrelated.close();
    await expect(ledger()).rejects.toThrow(/initialized local database/);
    const saved = new Database(file, { readonly: true });
    try { expect(saved.prepare("SELECT name FROM sqlite_master").pluck().all()).toEqual(["other"]); }
    finally { saved.close(); }
  });

  it("requires the existing local identity and never fabricates it on a reporting call", async () => {
    saveNewLocalConfig();
    createDatabase(file).close();
    await expect(ledger()).rejects.toThrow(/initialized local database/);
    const db = createDatabase(file);
    try {
      expect(db.getIdentity("localId")).toBeUndefined();
      db.setIdentity("localId", "partial");
    } finally { db.close(); }
    await expect(ledger(...income)).rejects.toThrow(/initialized local database/);
  });

  it("refuses a database version this runtime does not understand", async () => {
    initialize();
    const db = createDatabase(file);
    try { db.raw.exec("INSERT INTO schema_version (version) VALUES (12345)"); } finally { db.close(); }
    await expect(ledger()).rejects.toThrow(/supported schema/);
  });

  it("uses a saved custom path, not an implicit new book in the default location", async () => {
    initialize();
    const alternate = path.join(home, "other.db");
    fs.renameSync(file, alternate);
    fs.writeFileSync(getConfigPath(), JSON.stringify({ backend: "local", dbPath: alternate }));
    await ledger(...income);
    expect(await ledger()).toMatchObject({ bookCashCents: 5_000 });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("rejects competing homes, but accepts a compatibility link to the same directory", async () => {
    initialize();
    fs.mkdirSync(legacy);
    await expect(ledger(...income)).rejects.toThrow(/Ambiguous/);
    fs.rmdirSync(legacy);
    fs.symlinkSync(path.basename(current), legacy, "dir");
    expect(await ledger()).toMatchObject({ bookCashCents: 0 });
  });
});

it("dispatches through the runtime with JSON output and never starts a service", async () => {
  initialize();
  const startSigned = vi.fn();
  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { output.push(String(chunk)); return true; });
  await runCommand(parse(["--ledger", ...income]), startSigned);
  await runCommand(parse(["--ledger"]), startSigned);
  expect(startSigned).not.toHaveBeenCalled();
  expect(output).toHaveLength(2);
  expect(JSON.parse(output[0])).toMatchObject({ reference: "job1", created: true });
  expect(JSON.parse(output[1])).toMatchObject({ bookCashCents: 5_000 });
});

it("preserves one book across invocations, including retries, failed settlement, reports and release", async () => {
  const identity = initialize();
  expect(await ledger()).toMatchObject({ revenueCents: 0, runway: { days: null } });
  expect(await ledger(...income)).toMatchObject({ created: true });
  expect(await ledger(...income)).toMatchObject({ created: false });
  await expect(ledger(...income.slice(0, -1), "amount_cents=3")).rejects.toThrow(/conflicts/);
  await ledger("record_hold", "entity_id=parent", "kind=commitment", "reference=due", "amount_cents=600");
  const bill = ["record_expense", "entity_id=parent", "reference=host", "category=infrastructure", "commitment_ref=due"];
  await expect(ledger(...bill, "amount_cents=599")).rejects.toThrow(/open commitment/);
  expect(await ledger()).toMatchObject({ expenseCents: 0, committedCents: 600, availableCents: 4_400 });
  await ledger(...bill, "amount_cents=600");
  await ledger("record_hold", "entity_id=parent", "kind=reserve", "reference=safety", "amount_cents=400");
  expect(await ledger("financial_report", "observed_cash_cents=4400")).toMatchObject({
    expenseCents: 600, committedCents: 0, availableCents: 4_000, runway: { days: 200 },
    reconciliation: { cash: { status: "match" }, entryCount: 2 },
  });
  await ledger("release_hold", "entity_id=parent", "reference=safety");
  expect(await ledger()).toMatchObject({ profitCents: 4_400, availableCents: 4_400, runway: { days: 220 } });
  const db = createDatabase(file);
  try {
    expect(db.getIdentity("localId")).toBe(identity.id);
    expect(db.getTurnCount()).toBe(0);
    expect(db.getKV("local_last_heartbeat")).toBeUndefined();
    expect(db.raw.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(db.raw.pragma("foreign_key_check")).toEqual([]);
  } finally { db.close(); }
});
