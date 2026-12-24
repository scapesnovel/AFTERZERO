/** The operator's command for proposed entries. Disposable homes only, no network and no wallet file. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helpText } from "../branding.js";
import { getConfigPath, saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { recordHold } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { StructuredLogger } from "../observability/logger.js";
import { recordTransfers, saveReading, startSearch } from "../own-wallet/history.js";
import { parseProposalsCommand, runProposalsCommand } from "../proposals/command.js";
import { ProposalError, proposalsLabel, propose, type Draft } from "../proposals/store.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { stateDirLocations } from "../state-dir.js";
import { createDatabase } from "../state/database.js";

const payer = "0x1111111111111111111111111111111111111111";
const entry = fileURLToPath(new URL("../index.ts", import.meta.url));
let home: string, state: string, legacy: string;

/** What the operator would read. */
const run = (...options: string[]) =>
  JSON.parse(JSON.stringify(runProposalsCommand(parseProposalsCommand(options)))) as Record<string, unknown>;
function within<T>(work: (db: Database.Database) => T): T {
  const db = createDatabase(path.join(state, "state.db"));
  try { return work(db.raw); } finally { db.close(); }
}
const add = (...drafts: Draft[]) => within(db => drafts.map(draft => propose(db, draft).id));
/** One confirmed payment of 12.345678 USDC, as a sync would have recorded it. */
const paid = () => within(db => {
  startSearch(db, 8453, 100);
  recordTransfers(db, 8453, 100, 200, [{ txHash: `0x${"a".repeat(64)}`, logIndex: 0, block: 101, blockMs: 3_000, direction: "in", counterparty: payer, units: 12_345_678 }]);
  saveReading(db, 8453, 200, { block: 200, blockMs: 4_000, units: 12_345_678, wei: "0", pendingIn: 0, pendingOut: 0 });
});
const books = () => within(db => {
  const { revenueCents, expenseCents, committedCents, bookCashCents, reconciliation } = financialReport(db);
  return { revenueCents, expenseCents, committedCents, bookCashCents, entries: reconciliation.entryCount };
});
const empty = { revenueCents: 0, expenseCents: 0, committedCents: 0, bookCashCents: 0, entries: 0 };
const income: Draft = { kind: "income", transferId: 1, category: "services", reason: "Invoice 12" };
const expense: Draft = { kind: "expense", amountCents: 305, category: "infrastructure", reason: "Server for July" };
const commitment: Draft = { kind: "commitment", amountCents: 90, reason: "Domain is due in May" };
function refused(action: () => unknown, text: string | RegExp) {
  expect(action).toThrow(ProposalError);
  expect(action).toThrow(text);
}
function start(...args: string[]) {
  return new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const proc = spawn(process.execPath, ["--import", "tsx", entry, ...args], { env: { HOME: home, PATH: process.env.PATH } });
    let out = "", err = "";
    proc.stdout.on("data", chunk => { out += chunk; });
    proc.stderr.on("data", chunk => { err += chunk; });
    proc.once("error", reject);
    proc.once("close", code => resolve({ code, out, err }));
  });
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "proposals-command-")));
  vi.stubEnv("HOME", home);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
  ({ current: state, legacy } = stateDirLocations(home));
  saveNewLocalConfig();
  const db = createDatabase(path.join(state, "state.db"));
  try { getOrCreateLocalIdentity(db); } finally { db.close(); }
});
afterEach(() => {
  const requests = vi.mocked(fetch).mock.calls.length;
  StructuredLogger.resetSink();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
  expect(requests).toBe(0);
});

it("reads three exact forms and nothing else", () => {
  const action = "--proposals";
  expect(parseRuntimeCommand([action])).toEqual({ action, operation: "list" });
  expect(parseRuntimeCommand([action, "accept", "3"])).toEqual({ action, operation: "accept", id: 3 });
  expect(parseRuntimeCommand([action, "reject", "9007199254740991"])).toEqual({ action, operation: "reject", id: Number.MAX_SAFE_INTEGER });
  for (const options of [["list"], ["accept"], ["accept", ""], ["accept", "0"], ["accept", "03"], ["accept", "-1"], ["accept", "+1"], ["accept", "1.0"],
    ["accept", "1e2"], ["accept", "0x1"], ["accept", " 1"], ["accept", "1\n"], ["accept", "9007199254740992"], ["accept", "all"], ["accept", "1", "2"],
    ["Accept", "1"], ["void", "1"], ["1"], ["1", "accept"], ["accept", "1", "--force"]]) {
    refused(() => parseRuntimeCommand([action, ...options]), /^Invalid proposals command\. Use afterzero --proposals alone or/);
  }
  expect(helpText()).toContain("afterzero --proposals accept NUMBER");
});

it("shows what is recorded apart from what the agent says", () => {
  expect(run()).toEqual({ open: [], latestDecided: [] });
  paid();
  within(db => recordHold(db, { kind: "commitment", entityId: "parent", reference: "domain", amountCents: 305 }));
  add(income, { ...expense, settles: "domain" }, commitment);
  const time = expect.stringMatching(/^20\d\d-.*Z$/);
  expect(run()).toEqual({ open: [
    { id: 1, status: "open", kind: "income", category: "services", usd: "12.34", agentSays: "Invoice 12", proposedAt: time,
      payment: { id: 1, usdc: "12.345678", at: "1970-01-01T00:00:03.000Z", from: payer, transaction: `0x${"a".repeat(64)}` } },
    { id: 2, status: "open", kind: "expense", category: "infrastructure", usd: "3.05", settles: "domain", agentSays: "Server for July", proposedAt: time },
    { id: 3, status: "open", kind: "commitment", usd: "0.90", agentSays: "Domain is due in May", proposedAt: time },
  ], latestDecided: [], next: expect.stringContaining("afterzero --proposals accept NUMBER") });
  expect(books()).toEqual({ ...empty, committedCents: 305 });
});

it("books what is accepted once, books nothing that is rejected, and never decides twice", () => {
  paid();
  add(income, expense, commitment);
  const accepted = run("accept", "1");
  expect(accepted).toMatchObject({ action: "accept", changed: true, proposal: { id: 1, status: "accepted", usd: "12.34", bookedAs: "proposal:1", decidedAt: expect.any(String) } });
  expect(books()).toEqual({ ...empty, revenueCents: 1_234, bookCashCents: 1_234, entries: 1 });
  expect(run("accept", "1")).toEqual({ ...accepted, changed: false });
  refused(() => run("reject", "1"), "Proposal 1 is already accepted. A decision is final.");
  const before = books();
  const rejected = run("reject", "2");
  expect(rejected).toMatchObject({ action: "reject", changed: true, proposal: { status: "rejected" } });
  expect(rejected.proposal).not.toHaveProperty("bookedAs");
  expect(run("reject", "2")).toEqual({ ...rejected, changed: false });
  refused(() => run("accept", "2"), "Proposal 2 is already rejected. A decision is final.");
  refused(() => run("accept", "4"), "There is no proposal 4.");
  expect(books()).toEqual(before);
  run("accept", "3");
  expect(books()).toEqual({ ...before, committedCents: 90 });
  const list = run();
  expect(list.open).toEqual([]);
  expect((list.latestDecided as { id: number }[]).map(each => each.id)).toEqual([3, 2, 1]);
  expect(list).not.toHaveProperty("next");
});

it("lists every open one, but only the ten latest decided ones", () => {
  for (let i = 1; i <= 12; i++) {
    add({ ...commitment, reason: `Bill ${i}` });
    run("reject", String(i));
  }
  add(...Array.from({ length: 10 }, (_, i): Draft => ({ ...commitment, reason: `Next ${i}` })));
  const list = run() as { open: { id: number }[]; latestDecided: { id: number }[] };
  expect(list.open.map(each => each.id)).toEqual(Array.from({ length: 10 }, (_, i) => 13 + i));
  expect(list.latestDecided.map(each => each.id)).toEqual(Array.from({ length: 10 }, (_, i) => 12 - i));
});

describe("refuses with a fixed text and changes nothing", () => {
  const NEEDS = /^The proposals need one initialized local installation\. Start with afterzero --init/;
  const each = (text: string | RegExp) => { for (const options of [[], ["accept", "1"], ["reject", "1"]]) refused(() => run(...options), text); };

  it("without one local installation", () => {
    add(expense);
    const profile = fs.readFileSync(getConfigPath());
    for (const saved of [{ backend: "conway", walletEnabled: true }, {}, { backend: "local", walletEnabled: true }]) {
      fs.writeFileSync(getConfigPath(), JSON.stringify(saved));
      each(NEEDS);
    }
    fs.rmSync(getConfigPath());
    each(NEEDS);
    fs.writeFileSync(getConfigPath(), profile);
    fs.mkdirSync(legacy);
    each(NEEDS);
    fs.rmdirSync(legacy);
    expect([(run().open as unknown[]).length, books()]).toEqual([1, empty]);
    fs.renameSync(path.join(state, "state.db"), path.join(home, "moved.db"));
    each(NEEDS);
    expect(fs.existsSync(path.join(state, "state.db"))).toBe(false);
  });

  it("on a fresh home, and creates nothing there", () => {
    const fresh = path.join(home, "fresh");
    fs.mkdirSync(fresh);
    vi.stubEnv("HOME", fresh);
    each(NEEDS);
    expect(fs.readdirSync(fresh)).toEqual([]);
  });

  it("while another program writes", () => {
    add(expense);
    const other = new Database(path.join(state, "state.db"));
    other.exec("BEGIN IMMEDIATE");
    try { refused(() => run("accept", "1"), "The local database is busy. Nothing was changed. Try again in a moment."); }
    finally { other.exec("ROLLBACK"); other.close(); }
    expect([(run().open as unknown[]).length, books()]).toEqual([1, empty]);
  }, 30_000);

  it("when a system error names a path or SQL", () => {
    add(expense);
    vi.spyOn(Database.prototype, "transaction").mockImplementation(() => { throw new Error(`SELECT ${home}`); });
    refused(() => run("accept", "1"), /^The proposals (need one initialized|command stopped while)/);
    try { run("accept", "1"); } catch (error) { expect(String(error)).not.toContain(home); }
    vi.restoreAllMocks();
    expect(books()).toEqual(empty);
  });
});

it("prints one JSON line, and a refusal as plain text on stderr", async () => {
  add(expense);
  const written: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation(text => { written.push(String(text)); return true; });
  const signed = vi.fn();
  await runCommand(parseRuntimeCommand(["--proposals"]), signed);
  vi.mocked(process.stdout.write).mockRestore();
  expect(written).toHaveLength(1);
  expect(written[0]).toMatch(/^\{.*\}\n$/);
  expect(JSON.parse(written[0])).toMatchObject({ open: [{ id: 1 }] });
  expect(signed).not.toHaveBeenCalled();
  expect(await start("--proposals", "accept", "7")).toEqual({ code: 1, out: "", err: "There is no proposal 7.\n" });
}, 60_000);

it("books once when several accept at the same time, and one of two different decisions wins", async () => {
  paid();
  add(income, expense);
  const same = await Promise.all([1, 2, 3].map(() => start("--proposals", "accept", "1")));
  expect(same.map(each => each.code)).toEqual([0, 0, 0]);
  expect(same.map(each => (JSON.parse(each.out) as { changed: boolean }).changed).sort()).toEqual([false, false, true]);
  expect(books()).toEqual({ ...empty, revenueCents: 1_234, bookCashCents: 1_234, entries: 1 });
  const both = await Promise.all(["accept", "reject"].map(each => start("--proposals", each, "2")));
  expect(both.map(each => each.code).sort()).toEqual([0, 1]);
  expect(both.find(each => each.code)?.err).toMatch(/^Proposal 2 is already (accepted|rejected)\. A decision is final\.\n$/);
  expect(books().entries).toBe(both[0].code === 0 ? 2 : 1);
}, 60_000);

it("counts the open ones in the status view", async () => {
  const lines: string[] = [];
  StructuredLogger.setSink(({ message }) => { lines.push(message); });
  const signed = vi.fn();
  await runCommand({ action: "--status" }, signed);
  add(expense, commitment);
  await runCommand({ action: "--status" }, signed);
  run("accept", "1");
  await runCommand({ action: "--status" }, signed);
  expect(lines.join("\n").match(/^Proposals: .*$/gm)).toEqual(["none", "2", "1"].map(n => `Proposals: ${n} open (afterzero --proposals)`));
  expect(lines.join("\n")).not.toContain("Server for July");
  const broken = new Database(":memory:");
  expect(proposalsLabel(broken)).toBe("unavailable; check local state");
  broken.close();
});
