import { afterEach, beforeEach, expect, it, vi } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { helpText } from "../branding.js";
import { resolvePath, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import * as wallet from "../identity/wallet.js";
import * as state from "../state-dir.js";
import { createDatabase } from "../state/database.js";
import { createBusiness, postEntry, recordHold } from "../ledger/ledger.js";
import { parseRuntimeCommand as parse } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { CSV_HEADER } from "../economy/discovery.js";
import { importObservations, listOpportunities, assessOpportunity } from "../economy/store.js";
import * as access from "../economy/command.js";
import * as samples from "../economy/earn/samples.js";
import { EarnCommandError, parseEarnCommand, runEarnCommand } from "../economy/earn/command.js";
import { EARN_BYTES, EARN_HEADER } from "../economy/earn/register.js";

const flag = "--earn";
const stamp = "2026-12-22T10:00Z";
const row = `o0001,r000001,${stamp},conversion,funded,match,clear,ready,verified,800,0,0,0,0,0,10,20,open`;
const data = Buffer.from(EARN_HEADER + "\n" + row);
let home: string;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "earn-check-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
  vi.spyOn(state, "migrateStateDir");
  vi.spyOn(wallet, "getWallet");
  vi.spyOn(wallet, "readStoredWallet");
});

afterEach(() => {
  const calls = [fetch, wallet.getWallet, wallet.readStoredWallet, state.migrateStateDir].map(f => vi.mocked(f).mock.calls.length);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
  expect(calls).toEqual([0, 0, 0, 0]);
});

function setup() {
  const file = resolvePath(saveNewLocalConfig().dbPath);
  const db = createDatabase(file);
  getOrCreateLocalIdentity(db);
  return db;
}
async function* chunks(...parts: unknown[]) { yield* parts; }
const batch = (input: AsyncIterable<unknown>) => runEarnCommand(parseEarnCommand(["batch", "60"]), input);
const local = () => runEarnCommand(parseEarnCommand([]));

it("recognizes exactly four forms and preserves global informational precedence", () => {
  expect(parse([flag])).toEqual({ action: flag, operation: "local" });
  for (const operation of ["demo", "samples"]) {
    expect(parse([flag, operation])).toEqual({ action: flag, operation });
    expect(helpText()).toContain(`afterzero --earn ${operation}`);
  }
  for (const minutes of [1, 480]) expect(parse([flag, "batch", String(minutes)])).toEqual({ action: flag, operation: "batch", minutes });
  expect(helpText()).toContain("--earn batch MINUTES");
  expect(parse([flag, "--help"])).toEqual({ action: "--help" });
  expect(parse([flag, "-v"])).toEqual({ action: "--version" });
  expect(() => parse(["--run", flag])).toThrow();
});

it.each([["local"], ["batch"], ["batch", "01"], ["batch", "0"], ["batch", "481"], ["batch", "1e2"],
  ["batch", "3.4"], ["batch", "10", "x"], ["demo", "--wallet"], ["samples", "input"], ["--run"],
  ["--trial"], ["--init"], ["bid"], ["live"], ["send"], ["--earn"], ["approve"], ["samples\n"]])(
  "refuses unsupported arguments %# without state", (...args) => {
    expect(() => parse([flag, ...args])).toThrow(EarnCommandError);
    expect(fs.readdirSync(home)).toEqual([]);
  });

it("dispatches synthetic modes without inspecting stdin, profiles or backends", async () => {
  const signed = vi.fn();
  const open = vi.spyOn(access, "openEconomy");
  const stdin = vi.spyOn(process, "stdin", "get");
  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(value => { output.push(String(value)); return true; });
  for (const operation of ["demo", "samples"]) await runCommand(parse([flag, operation]), signed);
  for (const fn of [signed, open, stdin]) expect(fn).not.toHaveBeenCalled();
  expect(output).toHaveLength(2);
  expect(output.every(line => line.endsWith("\n") && line.split("\n").length === 2)).toBe(true);
  expect(JSON.parse(output[0]).bootstrap.plan.firstNetIfPaidCents).toBe(800);
  expect(JSON.parse(output[1]).verified).toBe(6);
  expect(fs.readdirSync(home)).toEqual([]);
});

it("withholds stdout and redacts failures", async () => {
  vi.spyOn(samples, "sampleBundle").mockImplementation(() => { throw new Error("private data"); });
  const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await expect(runCommand(parse([flag, "samples"]), vi.fn())).rejects.toThrow(/^Unable to verify synthetic earning example\.$/);
  expect(write).not.toHaveBeenCalled();
});

it("does not initialize missing or migrate ambiguous local state", async () => {
  await expect(local()).rejects.toThrow(EarnCommandError);
  await expect(batch(chunks(data))).rejects.toThrow(EarnCommandError);
  expect(fs.readdirSync(home)).toEqual([]);
  setup().close();
  const { legacy } = state.stateDirLocations();
  fs.mkdirSync(legacy);
  await expect(local()).rejects.toThrow(EarnCommandError);
  await expect(batch(chunks(data))).rejects.toThrow(EarnCommandError);
  expect(fs.readdirSync(legacy)).toEqual([]);
});

it("uses the existing parent after holds, never a child or a submitted balance, and writes no records", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(stamp));
  const db = setup();
  try {
    const raw = db.raw;
    createBusiness(raw, "child");
    postEntry(raw, { entityId: "child", kind: "income", category: "sales", reference: "child-sale", amountCents: 99000 });
    postEntry(raw, { entityId: "parent", kind: "capital", reference: "seed", amountCents: 100 });
    recordHold(raw, { entityId: "parent", kind: "reserve", reference: "reserve", amountCents: 40 });
    recordHold(raw, { entityId: "parent", kind: "commitment", reference: "hold", amountCents: 60 });
    importObservations(raw, CSV_HEADER + "\no0001,r000001,2026-12-22,retail,duplicates,request,500");
    const [prior] = listOpportunities(raw);
    assessOpportunity(raw, prior.id, prior.revision, { fit: "local", scope: "bounded", competition: "low",
      costCents: 0, quoteCents: 500, minutes: 20 });
    const before = raw.serialize();
    const open = vi.spyOn(access, "openEconomy");
    const summary = JSON.parse(await local());
    expect(summary.opportunities).toEqual([expect.objectContaining({ id: "retail:cleanup", canDraft: true,
      surplusIfSoldCents: 500, netIfPaidCents: null, receiptMinutes: null })]);
    const comparison = JSON.parse(await batch(chunks(data.subarray(0, 14), data.subarray(14))));
    expect(comparison.cash).toEqual(summary.cash);
    expect(comparison.cash).toMatchObject({ availableCents: 0, reason: "zero_available", committedCents: 60, reservedCents: 40 });
    expect(comparison.plan.firstNetIfPaidCents).toBe(800);
    expect(comparison.plan.firstReceiptMinuteIfPaid).toBe(30);
    expect(open.mock.calls).toEqual([[true], [true]]);
    for (const result of open.mock.results) expect(result.value.open).toBe(false);
    expect(raw.serialize().equals(before)).toBe(true);
    expect(listOpportunities(raw)).toHaveLength(1);
    postEntry(raw, { entityId: "parent", kind: "expense", category: "other", reference: "new", amountCents: 10 });
    expect(JSON.parse(await local()).cash).toMatchObject({ reason: "shortfall", shortfallCents: 10 });
    expect(JSON.parse(await local()).opportunities[0].canDraft).toBe(false);
  } finally { db.close(); }
});

it("never assumes demand in an empty book and refuses malformed, oversize or failing streams", async () => {
  setup().close();
  expect(JSON.parse(await local()).opportunities).toEqual([]);
  async function* failure() { yield data; throw new Error("private data"); }
  for (const input of [failure(), chunks(), chunks(data, Buffer.from([255])), chunks(data.toString()),
    chunks(data, Buffer.alloc(EARN_BYTES)), chunks(Buffer.from("private data")), chunks(data, Buffer.from("\n" + row.replace("800", "900")))]) {
    await expect(batch(input)).rejects.toThrow(/^Earning batch refused\. Check coded input, references and local book\.$/);
  }
  expect(JSON.parse(await local()).opportunities).toEqual([]);
});
