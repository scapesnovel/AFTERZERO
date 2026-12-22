import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { helpText } from "../branding.js";
import { getConfigPath, resolvePath, saveNewLocalConfig } from "../config.js";
import * as local from "../agent/local-runtime.js";
import * as access from "../economy/command.js";
import { HostingCommandError, parseHostingCommand, runHostingCommand } from "../hosting/command.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import * as wallet from "../identity/wallet.js";
import { postEntry, recordHold } from "../ledger/ledger.js";
import { StructuredLogger } from "../observability/logger.js";
import { runCommand } from "../runtime.js";
import { parseRuntimeCommand as parse } from "../runtime-command.js";
import { createDatabase, getLocalActivity } from "../state/database.js";
import * as state from "../state-dir.js";

const now = Date.UTC(2026, 9, 1), day = 86_400_000;
const flag = "--hosting";
const needs = `needs,${now},800,2048,60,200,complete`;
const offer = `current,old,${now},${now + 91 * day},none,yes,yes,yes,yes,yes,256,4096,5,0,0,0,0,0`;
const free = offer.replace("current,old", "option,fit").replace(",256,", ",1024,");
const paid = free.replace("fit", "paid").replace(",0,0,0,0,0", ",100,10,15,5,160");
const small = offer.replace("current,old", "option,small");
const lines = (...rows: string[]) => Buffer.from(rows.join("\n") + "\n");
const dates = [1, 32, 66].map(age => now - age * day);
const receipts = [`settled_parent_usd,${now},900,confirmed,10`,
  ...dates.map((date, i) => `receipt,fixture${i},300,${date}`)];
let home: string;
const signed = vi.fn();

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  home = fs.mkdtempSync(path.join(os.tmpdir(), "hosting-cli-"));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected external action")));
  vi.spyOn(wallet, "getWallet");
  vi.spyOn(wallet, "readStoredWallet");
  vi.spyOn(local, "runLocal").mockRejectedValue(new Error("Unexpected local startup"));
  vi.spyOn(state, "migrateStateDir");
  signed.mockReset();
});
afterEach(() => {
  const counts = [fetch, signed, wallet.getWallet, wallet.readStoredWallet, local.runLocal, state.migrateStateDir]
    .map(fn => vi.mocked(fn).mock.calls.length);
  StructuredLogger.resetSink();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(counts).toEqual([0, 0, 0, 0, 0, 0]);
});

function create(withBook = false) {
  const db = createDatabase(resolvePath(saveNewLocalConfig().dbPath));
  getOrCreateLocalIdentity(db);
  if (withBook) {
    dates.forEach((date, i) => {
      vi.mocked(Date.now).mockReturnValue(date);
      postEntry(db.raw, { entityId: "parent", kind: "income", category: "sales", reference: `fixture${i}`, amountCents: 300 });
    });
    vi.mocked(Date.now).mockReturnValue(now);
  }
  return db;
}
async function* stream(...parts: unknown[]) { yield* parts; }
function command(args: string[], input?: AsyncIterable<unknown>) {
  return runHostingCommand(parseHostingCommand(args), input);
}
async function compare(...rows: string[]) {
  const bytes = lines(...rows);
  return JSON.parse(await command(["compare"], stream(bytes.subarray(0, 5), bytes.subarray(5))));
}

it("parses a closed grammar and advertises each operation", () => {
  expect(parse([flag])).toEqual({ action: flag, operation: "show" });
  expect(parse([flag, "report", "terms_changed", String(now)])).toEqual({
    action: flag, operation: "report", reason: "terms_changed", observedAtMs: now,
  });
  for (const name of ["earnings", "compare", "report", "acknowledge"]) {
    expect(helpText()).toContain(`afterzero --hosting ${name}`);
  }
  expect(parse([flag, "--help"]).action).toBe("--help");
  expect(parse([flag, "-v"]).action).toBe("--version");
  expect(() => parse(["--run", flag])).toThrow();
});

it.each([["--run"], ["--wallet"], ["--provision"], ["--setup"], ["pay"], ["migrate"], ["review_paid"],
  ["report", "verified_income", "1"], ["report", "memory_pressure", "0"], ["report", "outage", "1e3"],
  ["report", "outage", "01"], ["report", "outage", "123", "extra"], ["acknowledge"], ["acknowledge", "wrong"],
  ["earnings", "file"], ["compare", "--init"]])("rejects unsupported arguments %# before reading state", (...args) => {
  expect(() => parse([flag, ...args])).toThrow(HostingCommandError);
  expect(fs.readdirSync(home)).toHaveLength(0);
});

it("dispatches the actual report, read and acknowledgment without opening stdin or starting a backend", async () => {
  create().close();
  const stdin = vi.spyOn(process, "stdin", "get");
  const open = vi.spyOn(access, "openEconomy");
  const output: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(chunk => { output.push(String(chunk)); return true; });
  const run = (...args: string[]) => runCommand(parse([flag, ...args]), signed);
  await run("report", "outage", String(now));
  await run();
  const active = JSON.parse(output[1]);
  expect(active.pending.reasons).toEqual([{ reason: "outage", observedAtMs: now }]);
  await run("report", "outage", String(now));
  expect(JSON.parse(output[2]).changed).toBe(false);
  await run("acknowledge", active.pending.revision);
  await expect(run("acknowledge", active.pending.revision)).rejects.toThrow(HostingCommandError);
  expect(output).toHaveLength(4);
  expect(JSON.parse(output[3]).review.pending).toBeNull();
  expect(output.every(line => line.endsWith("\n") && line.split("\n").length === 2)).toBe(true);
  expect(stdin).not.toHaveBeenCalled();
  expect(open.mock.calls).toEqual([[false], [true], [false], [false], [false]]);
  for (const result of open.mock.results) expect(result.value.open).toBe(false);
});

it("reports reasons in local activity and root status, without financial figures or raw errors", async () => {
  const db = create();
  try {
    expect(getLocalActivity(db).hosting).toBe("no pending review");
    await command(["report", "terms_changed", String(now)]);
    expect(getLocalActivity(db).hosting).toBe("review pending: terms changed");
    const logs: string[] = [];
    StructuredLogger.setSink(entry => logs.push(entry.message));
    await runCommand(parse(["--status"]), signed);
    // Ordinary --status retains its existing migration path; the hosting commands never use it.
    expect(state.migrateStateDir).toHaveBeenCalledTimes(1);
    vi.mocked(state.migrateStateDir).mockClear();
    expect(logs.join(" ")).toContain("Hosting: review pending: terms changed (afterzero --hosting)");
    db.setKV("local_hosting_v1", "private-data");
    expect(getLocalActivity(db).hosting).toBe("review unavailable; check local state and clock");
    await expect(command([])).rejects.toThrow(/^Hosting review refused\./);
    expect(logs.join(" ")).not.toMatch(/CashCents|private-data|receipt|revision/);
  } finally { db.close(); }
});

it("runs a read-only comparison, including unverified cash, without saving recommendations or evidence", async () => {
  const db = create(true);
  try {
    const open = vi.spyOn(access, "openEconomy");
    const before = db.raw.serialize();
    expect(await compare(needs, offer, free, paid)).toMatchObject({ decision: "review_free", proposedId: "fit" });
    expect(await compare(needs, offer, small, paid)).toMatchObject({ decision: "defer", earnings: { reason: "no_evidence" } });
    expect(await compare(needs, offer, small, paid, ...receipts)).toMatchObject({
      decision: "review_paid", proposedId: "paid", review: { pending: null }, earnings: { earnedFreeCents: 900 },
    });
    expect(open.mock.calls).toEqual([[true], [true], [true]]);
    for (const result of open.mock.results) expect(result.value.open).toBe(false);
    expect(db.raw.serialize().equals(before)).toBe(true);
    recordHold(db.raw, { entityId: "parent", kind: "reserve", reference: "safety", amountCents: 600 });
    expect(await compare(needs, offer, small, paid, ...receipts)).toMatchObject({ decision: "defer" });
    expect(db.raw.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  } finally { db.close(); }
});

it("writes only a deduplicated verified reminder and rejects conflicting cash or recycled funding", async () => {
  const db = create(true);
  try {
    const run = (...rows: string[]) => command(["earnings"], stream(lines(...rows)));
    const original = JSON.parse(await run(...receipts));
    expect(original).toMatchObject({ changed: true, review: { pending: { reasons: [{ reason: "verified_income" }] } } });
    expect(JSON.stringify(original)).not.toMatch(/fixture|settled_parent|observedCash|reference/);
    expect(JSON.parse(await run(...receipts)).changed).toBe(false);
    await expect(run(...receipts, receipts[1])).rejects.toThrow(HostingCommandError);
    await expect(run(...receipts.map(row => row.replace(",900,", ",901,")))).rejects.toThrow(HostingCommandError);
    expect(await compare(needs, offer, small, paid)).toMatchObject({ decision: "defer" });
    expect(JSON.parse(await command([]))).toEqual(original.review);
    expect(db.raw.prepare("SELECT count(*) FROM ledger_entries").pluck().get()).toBe(3);
    expect(db.raw.prepare("SELECT count(*) FROM approvals").pluck().get()).toBe(0);
  } finally { db.close(); }
});

it("never initializes, migrates, accepts signed or ambiguous state, or leaks private diagnostics", async () => {
  await expect(command([])).rejects.toThrow(HostingCommandError);
  await expect(compare(needs, offer, free)).rejects.toThrow(HostingCommandError);
  expect(fs.readdirSync(home)).toEqual([]);
  create().close();
  const { legacy } = state.stateDirLocations();
  fs.mkdirSync(legacy);
  await expect(command(["report", "outage", String(now)])).rejects.toThrow(HostingCommandError);
  fs.rmdirSync(legacy);
  fs.writeFileSync(getConfigPath(), JSON.stringify({ backend: "conway", walletEnabled: true }));
  await expect(command([])).rejects.toThrow(HostingCommandError);
  const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(access, "openEconomy").mockImplementation(() => { throw new Error("private-path"); });
  await expect(runCommand(parse([flag]), signed)).rejects.toThrow(/^Hosting review refused\. Check existing local state, coded evidence, clock and revision\. See docs\/HOSTING.md\.$/);
  expect(write).not.toHaveBeenCalled();
});

it("bounds and validates input before opening state, even when the stream fails", async () => {
  const open = vi.spyOn(access, "openEconomy");
  async function* broken() { yield lines(needs, offer); throw new Error("private"); }
  for (const input of [broken(), stream(), stream(offer), stream(Buffer.alloc(49_153)),
    stream(lines(needs, offer), Buffer.from([255])), stream(lines(needs, offer, free, "")), stream(lines(needs, offer, "pay")),
    stream(lines(needs, offer.replace("yes", "true"))), stream(lines(needs.replace("800", "800.000000000001"), offer)),
    stream(lines(needs, offer.replace("none", "ok"))), stream(lines(offer, needs)), stream(lines(needs, offer, receipts[0])),
    stream(lines(needs, offer, ...Array<string>(33).fill(free)))]) {
    await expect(command(["compare"], input)).rejects.toThrow(HostingCommandError);
  }
  expect(open).not.toHaveBeenCalled();
});
