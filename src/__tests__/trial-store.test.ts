import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { financialReport } from "../ledger/reports.js";
import { recordHold } from "../ledger/ledger.js";
import { CSV_HEADER } from "../economy/discovery.js";
import { assessOpportunity, importObservations, listOpportunities, trialPlan } from "../economy/store.js";
import { readTrial, runTrial, trialHistory } from "../economy/trial.js";
import { ORACLE } from "../economy/orders.js";
import * as packaging from "../economy/package.js";

const id = "retail:cleanup";
const estimate = { fit: "local", scope: "bounded", competition: "medium", quoteCents: 4000,
  costCents: 0, minutes: 1 } as const;
const fixture = CSV_HEADER + "\no0001,r000001,2026-12-20,retail,formats,request,4500";
let dir: string, file: string, db: Database.Database, revision: string;
const build = packaging.buildReview;
const latest = () => listOpportunities(db)[0].revision;
const history = () => trialHistory(db);
const verified = "verified_for_review";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T12:00:00Z"));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "trial-store-"));
  file = path.join(dir, "state.db");
  const state = createDatabase(file);
  getOrCreateLocalIdentity(state);
  db = state.raw;
  importObservations(db, fixture);
  revision = assessOpportunity(db, id, latest(), estimate).revision;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  if (db.open) db.close();
  fs.rmSync(dir, { force: true, recursive: true });
});

it("retains exact verified bytes after reopening without turning an estimate into revenue or a task", () => {
  const spy = vi.spyOn(packaging, "buildReview");
  const first = runTrial(db, revision);
  expect(first).toMatchObject({ reused: false, receipt: { attempt: 1, review: 1, revision, outcome: verified,
    sourceSha256: ORACLE.sourceSha256, archiveSha256: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  const { archive } = readTrial(db, 1);
  db.close();
  db = createDatabase(file, "all", "existing-local").raw;
  expect(runTrial(db, revision)).toEqual({ receipt: first.receipt, reused: true });
  expect(spy).toHaveBeenCalledTimes(1);
  expect(history()).toEqual([first.receipt]);
  expect(archive.equals(readTrial(db, 1).archive)).toBe(true);
  for (const table of ["ledger_entries", "ledger_holds", "turns", "tool_calls", "task_graph", "approvals"]) {
    expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
  }
  expect(financialReport(db)).toMatchObject({ bookCashCents: 0, revenueCents: 0, profitCents: 0 });
  vi.setSystemTime(new Date("2026-12-28T00:00:00Z"));
  expect(() => runTrial(db, revision)).toThrow(/stale/);
  expect(() => runTrial(db, latest())).toThrow(/Ineligible/);
  expect(readTrial(db, 1).archive.equals(archive)).toBe(true);
});

it("blocks stale reviews and then real-cost drafts before any work", () => {
  const spy = vi.spyOn(packaging, "buildReview");
  const paid = assessOpportunity(db, id, revision, { ...estimate, costCents: 1 });
  for (const ref of [revision, paid.revision]) expect(() => runTrial(db, ref)).toThrow(/Ineligible/);
  expect(spy).not.toHaveBeenCalled();
  expect(history()).toEqual([]);
});

it("records a fixed cause, never an unverified artifact, then permits a clean retry", () => {
  vi.spyOn(packaging, "buildReview").mockImplementationOnce(() => { throw new Error("private-fixture"); })
    .mockReturnValueOnce({ archive: Buffer.from("damaged"), sha256: "x" });
  for (const attempt of [1, 2]) {
    const failure = runTrial(db, revision);
    expect(failure.receipt).toMatchObject({ attempt, outcome: "processing_failed", archiveSha256: null });
    expect(() => readTrial(db, attempt)).toThrow(/No verified/);
  }
  expect(runTrial(db, revision).receipt.outcome).toBe(verified);
  expect(history().map(r => r.attempt)).toEqual([3, 2, 1]);
  expect(JSON.stringify(history())).not.toContain("private-fixture");
  expect(db.prepare("SELECT count(archive) FROM work_trials").pluck().get()).toBe(1);
});

it.each(["assessment", "evidence", "cash", "midnight"])("withholds superseded work when %s changes during execution", change => {
  vi.spyOn(packaging, "buildReview").mockImplementationOnce(() => {
    expect(db.inTransaction).toBe(false);
    const other = new Database(file);
    try {
      if (change === "assessment") assessOpportunity(other, id, revision, estimate);
      if (change === "evidence") importObservations(other, fixture.replace("r000001", "r000002"));
      if (change === "cash") recordHold(other, { kind: "reserve", reference: "hold", entityId: "parent", amountCents: 1 });
      if (change === "midnight") vi.setSystemTime(new Date("2026-12-22T00:00:00Z"));
    } finally { other.close(); }
    return build();
  });
  expect(runTrial(db, revision).receipt).toMatchObject({ outcome: "superseded", archiveSha256: null });
  expect(() => readTrial(db, 1)).toThrow();
  expect(history()).toHaveLength(1);
});

it("coalesces a competing successful commit rather than recording a second delivery", () => {
  vi.spyOn(packaging, "buildReview").mockImplementationOnce(() => {
    const other = new Database(file);
    try { expect(runTrial(other, revision).reused).toBe(false); } finally { other.close(); }
    return build();
  });
  expect(runTrial(db, revision)).toMatchObject({ receipt: { outcome: verified, attempt: 1 }, reused: true });
  expect(history()).toHaveLength(1);
});

it("uses a monotonic budget and publishes nothing over the limit", () => {
  vi.spyOn(performance, "now").mockReturnValueOnce(100).mockReturnValue(20_100);
  expect(runTrial(db, revision).receipt).toMatchObject({ outcome: "limit_exceeded", archiveSha256: null });
  expect(() => readTrial(db, 1)).toThrow();
});

it("refuses a damaged package on export and exact retry", () => {
  runTrial(db, revision);
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='trial_no_update'").pluck().get()!;
  db.exec(`DROP TRIGGER trial_no_update; UPDATE work_trials SET archive_sha256='${"0".repeat(64)}'; ${sql}`);
  expect(() => readTrial(db, 1)).toThrow(/Invalid/);
  expect(() => runTrial(db, revision)).toThrow(/Invalid/);
});

it("rejects ambiguous ownership or missing identity and never shows another owner's data", () => {
  runTrial(db, revision);
  db.exec("UPDATE identity SET value='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' WHERE key='localId'");
  expect(history()).toEqual([]);
  expect(() => readTrial(db, 1)).toThrow();
  db.exec("DELETE FROM identity");
  expect(history).toThrow();
  expect(() => runTrial(db, revision)).toThrow();
});

it("cannot report a discarded write or work inside a caller's stale transaction", () => {
  expect(() => trialPlan(db, revision)).toThrow(/transaction/);
  db.transaction(() => {
    expect(() => runTrial(db, revision)).toThrow(/separate/);
    expect(history).toThrow(/separate/);
    expect(() => readTrial(db, 1)).toThrow(/separate/);
  })();
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON work_trials BEGIN SELECT RAISE(IGNORE); END");
  expect(() => runTrial(db, revision)).toThrow(/not stored/);
  expect(history()).toEqual([]);
});
