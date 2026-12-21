import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createBusiness, postEntry, recordHold } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { CSV_HEADER } from "../economy/discovery.js";
import type { Estimate } from "../economy/review.js";
import { assessOpportunity, importObservations, listOpportunities, planOpportunity } from "../economy/store.js";

let dir: string, file: string, db: Database.Database;
const id = "retail:cleanup";
const lead = "o0001,r000002,2026-12-19,retail,duplicates,request,400";
const second = "o0002,r000001,2026-12-20,retail,formats,request,300";
const estimate: Estimate = { fit: "local", scope: "bounded", competition: "medium", costCents: 0, quoteCents: 300, minutes: 50 };
const csv = (...rows: string[]) => [CSV_HEADER, ...rows].join("\n");
const latest = () => listOpportunities(db)[0];
const reviews = () => db.prepare("SELECT sequence FROM opportunity_reviews ORDER BY sequence").pluck().all();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-21T23:59:59Z"));
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "opportunities-"));
  file = path.join(dir, "state.db");
  const local = createDatabase(file);
  getOrCreateLocalIdentity(local);
  db = local.raw;
});
afterEach(() => {
  vi.useRealTimers();
  if (db.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("deduplicates a batch and exact retries across opens, but not distinct observations", () => {
  expect(listOpportunities(db)).toEqual([]);
  expect(importObservations(db, csv(lead, lead))).toEqual({ inserted: 1, unchanged: 0 });
  expect(importObservations(db, csv(second, lead))).toEqual({ inserted: 1, unchanged: 1 });
  db.close();
  db = createDatabase(file, "all", "existing-local").raw;
  expect(importObservations(db, csv(lead, second))).toEqual({ inserted: 0, unchanged: 2 });
  expect(latest()).toMatchObject({ demand: "repeated", ceilingCents: 300, needs: ["duplicates", "formats"] });
  expect(db.prepare("SELECT count(*) FROM opportunity_observations").pluck().get()).toBe(2);
});

it("rolls back the first insert on a later conflict, even for expired references", () => {
  importObservations(db, csv(lead));
  vi.setSystemTime(new Date("2027-03-01T00:00:00Z"));
  for (const row of [lead.replace("400", ""), lead.replace("retail", "services"), lead.replace("o0001", "o0002"),
    lead.replace("r000002", "invalid"), lead.replace("duplicates", "trends")]) {
    expect(() => importObservations(db, csv(second, row))).toThrow();
    expect(db.prepare("SELECT ref FROM opportunity_observations").pluck().all()).toEqual(["r000002"]);
  }
  expect(latest()).toMatchObject({ demand: "stale", ceilingCents: null });
});

it("rolls back an ignored insert and never reports a discarded assessment", () => {
  db.exec(`CREATE TRIGGER fail_second BEFORE INSERT ON opportunity_observations
    WHEN NEW.ref='r000002' BEGIN SELECT RAISE(IGNORE); END`);
  expect(() => importObservations(db, csv(second, lead))).toThrow(/not stored/);
  expect(listOpportunities(db)).toEqual([]);
  importObservations(db, csv(second));
  db.exec("CREATE TRIGGER fail_review BEFORE INSERT ON opportunity_reviews BEGIN SELECT RAISE(IGNORE); END");
  expect(() => assessOpportunity(db, id, latest().revision, estimate)).toThrow(/not stored/);
  expect(reviews()).toEqual([]);
});

it("keeps the reviewed scenario through restart and expires it, never modifying the parent book", () => {
  importObservations(db, csv(lead));
  const before = latest();
  const advice = assessOpportunity(db, id, before.revision, estimate);
  expect(advice.review).toMatchObject({ day: "2026-12-21", basedOn: before.revision, sequence: 1, ...estimate });
  db.close();
  db = createDatabase(file, "all", "existing-local").raw;
  expect(latest()).toEqual(advice);
  expect(planOpportunity(db, id, advice.revision)).toMatchObject({ advice, kind: "offline-draft" });
  vi.setSystemTime(new Date("2026-12-28T00:00:00Z"));
  expect(() => planOpportunity(db, id, latest().revision)).toThrow(/review_expired/);
  expect(financialReport(db)).toMatchObject({ availableCents: 0, revenueCents: 0, expenseCents: 0,
    reconciliation: { entryCount: 0 } });
  expect(reviews()).toEqual([1]);
});

it("refuses concurrent decisions on a second connection and invalidates changed evidence", () => {
  importObservations(db, csv(lead));
  const other = new Database(file);
  try {
    const old = listOpportunities(other)[0].revision;
    const one = assessOpportunity(db, id, old, estimate);
    expect(() => assessOpportunity(other, id, old, estimate)).toThrow(/stale/i);
    expect(() => planOpportunity(other, id, old)).toThrow(/stale/i);
    expect(reviews()).toEqual([1]);
    importObservations(other, csv(second));
    expect(() => assessOpportunity(db, id, one.revision, estimate)).toThrow(/stale/i);
    expect(() => planOpportunity(db, id, latest().revision)).toThrow(/evidence_changed/);
    const two = assessOpportunity(other, id, latest().revision, { ...estimate, costCents: null });
    expect(latest()).toEqual(two);
    expect(two.canDraft).toBe(false);
    expect(reviews()).toEqual([1, 2]);
  } finally { other.close(); }
});

it("reads only parent cash after reserves and commitments, and recomputes it for every decision", () => {
  createBusiness(db, "shop");
  for (const entityId of ["parent", "shop"]) postEntry(db, { kind: "capital", entityId, reference: "start", amountCents: 500 });
  recordHold(db, { kind: "reserve", entityId: "parent", reference: "save", amountCents: 150 });
  recordHold(db, { kind: "commitment", entityId: "parent", reference: "due", amountCents: 125 });
  importObservations(db, csv(lead));
  const advice = assessOpportunity(db, id, latest().revision, estimate);
  expect(advice.cash).toEqual({ availableCents: 225, shortfallCents: 0 });
  recordHold(db, { kind: "reserve", entityId: "parent", reference: "extra", amountCents: 250 });
  expect(() => planOpportunity(db, id, advice.revision)).toThrow(/stale/i);
  expect(latest()).toMatchObject({ cash: { availableCents: 0, shortfallCents: 25 }, review: { availableCents: 225 } });
  expect(() => planOpportunity(db, id, latest().revision)).toThrow(/parent_shortfall/);
  expect(financialReport(db).reconciliation.entryCount).toBe(1);
});

it("does not accept nested stale snapshots or invent a balance when the book cannot be read", () => {
  db.transaction(() => {
    expect(() => importObservations(db, csv(lead))).toThrow(/separate/);
    expect(() => listOpportunities(db)).toThrow(/separate/);
  })();
  expect(() => assessOpportunity(db, id, "missing", estimate)).toThrow(/Unknown/);
  importObservations(db, csv(lead));
  const old = latest().revision;
  db.exec("DELETE FROM ledger_accounts WHERE entity_id='parent' AND code='cash'");
  expect(() => assessOpportunity(db, id, old, estimate)).toThrow(/ledger chart/);
  expect(() => listOpportunities(db)).toThrow(/ledger chart/);
  expect(() => planOpportunity(db, id, old)).toThrow(/ledger chart/);
  expect(reviews()).toEqual([]);
});
