import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { financialReport } from "../ledger/reports.js";
import { postEntry, recordHold } from "../ledger/ledger.js";
import { CSV_HEADER } from "../economy/discovery.js";
import { assessOpportunity, importObservations, listOpportunities } from "../economy/store.js";
import { parseRequest, type WorkFacts } from "../economy/work/request.js";
import {
  checkRequest, listRequests, readRequest, receiveRequest as receive, reviseRequest as revise, type Receipt,
} from "../economy/work/store.js";

let state: ReturnType<typeof createDatabase>, home: string, file: string;
const now = Date.parse("2026-12-26T10:20Z"), hash = "a".repeat(64);
const facts: WorkFacts = {
  kind: "synthetic", source: "o0001", sourceRefSha256: hash, evidence: "terms", termsSha256: hash,
  observed: "2026-12-26T10:20Z", skill: "cleanup", scope: "match", taskSha256: hash, inputSha256: null,
  rights: "clear", ai: "allowed", access: "ready", due: "open", minutes: 10, maxMinutes: 10,
  grossCents: 1000, feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0, payout: "verified",
  upfrontCents: 0, balanceCents: 0,
};
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  home = mkdtempSync(join(tmpdir(), "work-request-")); file = join(home, "state.db");
  state = createDatabase(file); getOrCreateLocalIdentity(state);
  postEntry(state.raw, { entityId: "parent", kind: "capital", reference: "fixture-capital", amountCents: 5000 });
  postEntry(state.raw, { entityId: "parent", kind: "expense", category: "operations", reference: "fixture-cost", amountCents: 100 });
  recordHold(state.raw, { entityId: "parent", kind: "reserve", reference: "fixture-reserve", amountCents: 200 });
  importObservations(state.raw, `${CSV_HEADER}\no0001,r000001,2026-12-26,retail,formats,request,4500`);
  assessOpportunity(state.raw, "retail:cleanup", listOpportunities(state.raw)[0].revision,
    { fit: "local", scope: "bounded", competition: "medium", quoteCents: 4000, costCents: 0, minutes: 10 });
});
afterEach(() => { if (state?.raw.open) state.close(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });
function reopen() { state.close(); state = createDatabase(file); }
/** Intake answers with a receipt only, so read the request back as a caller has to, and compare the two. */
function recorded(receipt: Receipt) {
  const record = readRequest(state.raw, receipt.ref);
  expect(receipt).toEqual({ created: receipt.created, ref: record.ref, revision: record.revision, step: record.step });
  return { created: receipt.created, record };
}
const receiveRequest = (db: typeof state.raw, input: unknown) => recorded(receive(db, input));
const reviseRequest = (db: typeof state.raw, ref: string, step: number, input: unknown) => recorded(revise(db, ref, step, input));
/** Snapshot all tables, not just work history: refusals must leave identity, demand and books intact. */
function snapshot() {
  const names = state.raw.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").pluck().all();
  return { tables: names.map(name => [name, state.raw.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))]),
    report: financialReport(state.raw) };
}
function refused(action: () => unknown) {
  const before = snapshot(); expect(action).toThrow(); expect(snapshot()).toEqual(before);
}

it("refuses malformed shapes, codes, numbers, sizes and text injection without any side effects", () => {
  receiveRequest(state.raw, facts);
  const invalid: unknown[] = [null, [], 0, "request", true, { ...facts, extra: 0 }];
  for (const key of Object.keys(facts)) {
    const missing: Record<string, unknown> = { ...facts }; delete missing[key]; invalid.push(missing);
    invalid.push({ ...facts, [key]: {} }, { ...facts, [key]: undefined }, { ...facts, [key]: true });
    if (!["termsSha256", "taskSha256", "inputSha256"].includes(key) && typeof facts[key as keyof WorkFacts] === "string")
      invalid.push({ ...facts, [key]: null });
  }
  for (const key of ["source", "sourceRefSha256", "evidence", "termsSha256", "observed", "skill", "scope",
    "taskSha256", "inputSha256", "rights", "ai", "access", "due", "payout"]) {
    for (const value of ["", "x".repeat(1024), "allowed,denied", "terms\nr000002", "terms\r\nr000002"])
      invalid.push({ ...facts, [key]: value });
  }
  for (const key of ["minutes", "maxMinutes", "grossCents", "feeBps", "feesCents", "minimumCents",
    "delayMinutes", "upfrontCents", "balanceCents"]) {
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1"])
      invalid.push({ ...facts, [key]: value });
  }
  for (const [key, value] of Object.entries({ kind: "accepted", evidence: "written", scope: "exact",
    rights: "yes", ai: "yes", access: "yes", payout: "yes", source: "o10000", skill: "javascript",
    observed: "2026-02-30T10:20Z", due: "2026-12-26T25:00Z", maxMinutes: 0, minutes: 0,
    feeBps: 10001, delayMinutes: 525601, grossCents: 1000000000, feesCents: 1000000000,
    upfrontCents: 1000000000, balanceCents: 1000000000, minimumCents: 1000000000,
    termsSha256: "A".repeat(64), taskSha256: "a".repeat(63), inputSha256: "a".repeat(65) }))
    invalid.push({ ...facts, [key]: value });
  invalid.push(Object.assign(Object.create({ source: "o0001" }) as Record<string, unknown>,
    Object.fromEntries(Object.entries(facts).filter(([key]) => key !== "source"))));
  const symbolic = { ...facts, [Symbol("extra")]: 1 }; invalid.push(symbolic);
  for (const input of invalid) refused(() => receiveRequest(state.raw, input));
  reopen();
  for (const input of invalid) refused(() => receiveRequest(state.raw, input));
});

it("copies getter fields once so a second answer cannot smuggle unchecked values into storage", () => {
  for (const restart of [false, true]) {
    if (restart) reopen();
    for (const key of Object.keys(facts) as (keyof WorkFacts)[]) {
      const get = vi.fn().mockReturnValueOnce(facts[key]).mockReturnValue("unchecked,\nsecond-line"), input = { ...facts };
      Object.defineProperty(input, key, { enumerable: true, configurable: true, get });
      const result = receiveRequest(state.raw, input);
      expect(get).toHaveBeenCalledTimes(1); expect(result.record.facts).toEqual(facts);
      const bad = vi.fn(() => "unchecked,\nsecond-line");
      Object.defineProperty(input, key, { enumerable: true, configurable: true, get: bad });
      refused(() => receiveRequest(state.raw, input)); expect(bad).toHaveBeenCalledTimes(1);
    }
  }
});

it("accepts exact numeric and digest limits and canonicalizes E3 skill aliases", () => {
  expect(parseRequest({ ...facts, skill: "dedupe", minutes: 525600, maxMinutes: 525600, delayMinutes: 525600,
    grossCents: 999999999, feeBps: 10000, feesCents: 999999999, minimumCents: 999999999,
    upfrontCents: 999999999, balanceCents: 999999999, inputSha256: "f".repeat(64) })).toMatchObject({ skill: "cleanup" });
});

it("retries, revisions and stale-step refusals survive reopen; missing input does not hold", () => {
  let record = receiveRequest(state.raw, facts).record;
  expect(record).toMatchObject({ ref: "r000001", revision: 1, step: 1, state: "received", ready: false,
    now: { state: "ready", reasons: [] } });
  record = checkRequest(state.raw, record.ref, record.step);
  expect(record).toMatchObject({ step: 2, state: "ready", ready: true });
  for (const restart of [false, true]) {
    if (restart) reopen();
    const before = snapshot();
    expect(receiveRequest(state.raw, facts)).toEqual({ created: false, record });
    expect(snapshot()).toEqual(before);
    refused(() => receiveRequest(state.raw, { ...facts, grossCents: 1001 }));
    refused(() => reviseRequest(state.raw, record.ref, record.step - 1, { ...facts, inputSha256: hash }));
    refused(() => checkRequest(state.raw, record.ref, record.step - 1));
    refused(() => reviseRequest(state.raw, record.ref, record.step, { ...facts, source: "o0002" }));
    refused(() => reviseRequest(state.raw, record.ref, record.step, { ...facts, sourceRefSha256: "b".repeat(64) }));
  }
  const changed = { ...facts, inputSha256: hash };
  record = reviseRequest(state.raw, record.ref, record.step, changed).record;
  expect(record).toMatchObject({ revision: 2, step: 3, state: "received", ready: false, now: { state: "ready" } });
  for (const restart of [false, true]) {
    if (restart) reopen();
    const before = snapshot();
    expect(reviseRequest(state.raw, record.ref, 2, changed)).toEqual({ created: false, record });
    expect(receiveRequest(state.raw, changed)).toEqual({ created: false, record });
    expect(receiveRequest(state.raw, facts)).toEqual({ created: false, record });
    expect(readRequest(state.raw, record.ref)).toEqual(record); expect(snapshot()).toEqual(before);
  }
  record = reviseRequest(state.raw, record.ref, record.step, facts).record;
  expect(record).toMatchObject({ revision: 3, step: 4, state: "received", facts });
  reopen();
  const before = snapshot();
  expect(receiveRequest(state.raw, changed)).toEqual({ created: false, record });
  expect(snapshot()).toEqual(before);
});

it("refuses real intake and synthetic-to-real revisions, before and after reopen", () => {
  const record = receiveRequest(state.raw, facts).record;
  for (const restart of [false, true]) {
    if (restart) reopen();
    refused(() => receiveRequest(state.raw, { ...facts, kind: "real" }));
    // Also one that is new here, and for the right reason: nothing else about it could be refused.
    const fresh = { ...facts, kind: "real", sourceRefSha256: "c".repeat(64), termsSha256: "c".repeat(64) };
    refused(() => receiveRequest(state.raw, fresh));
    expect(() => receiveRequest(state.raw, fresh)).toThrow(/not open yet/);
    expect(() => reviseRequest(state.raw, record.ref, record.step, { ...facts, source: "o0002" })).toThrow(/keeps the source and number/);
    refused(() => reviseRequest(state.raw, record.ref, record.step, { ...facts, kind: "real" }));
    refused(() => checkRequest(state.raw, "r999999", 1));
    refused(() => reviseRequest(state.raw, "r999999", 1, facts));
  }
});

it.each(["number", "source"] as const)("holds the same terms and task under another %s until the older revision is excluded or changed", variation => {
  let older = receiveRequest(state.raw, facts).record;
  const other = { ...facts, ...(variation === "source" ? { source: "o0002" } : { sourceRefSha256: "b".repeat(64) }) };
  let newer = receiveRequest(state.raw, other).record;
  expect(newer).toMatchObject({ state: "held", step: 2, reasons: ["duplicate"], now: { duplicateOf: older.ref } });
  reopen();
  expect(readRequest(state.raw, newer.ref)).toEqual(newer);
  older = reviseRequest(state.raw, older.ref, older.step, { ...facts, ai: "denied" }).record;
  older = checkRequest(state.raw, older.ref, older.step);
  expect(older.state).toBe("excluded");
  newer = checkRequest(state.raw, newer.ref, newer.step); expect(newer.ready).toBe(true);
  older = reviseRequest(state.raw, older.ref, older.step, facts).record;
  expect(readRequest(state.raw, newer.ref)).toMatchObject({ state: "ready", ready: false, now: { reasons: ["duplicate"] } });
  newer = checkRequest(state.raw, newer.ref, newer.step); expect(newer.state).toBe("held");
  reviseRequest(state.raw, older.ref, older.step, { ...facts, taskSha256: "c".repeat(64) });
  reopen(); expect(checkRequest(state.raw, newer.ref, newer.step).ready).toBe(true);
});

it("keeps 256 revisions and refuses revision 257 without losing history, also after reopen", () => {
  let record = receiveRequest(state.raw, facts).record;
  for (let revision = 2; revision <= 256; revision++)
    record = reviseRequest(state.raw, record.ref, record.step, { ...facts, grossCents: 1000 + revision }).record;
  expect(record.revision).toBe(256);
  for (const restart of [false, true]) {
    if (restart) reopen();
    const before = snapshot();
    expect(reviseRequest(state.raw, record.ref, record.step - 1, { ...facts, grossCents: 1256 }).created).toBe(false);
    expect(snapshot()).toEqual(before);
    refused(() => reviseRequest(state.raw, record.ref, record.step, { ...facts, grossCents: 1257 }));
    expect(state.raw.prepare("SELECT count(*) FROM work_requests").pluck().get()).toBe(256);
  }
});

it("keeps request 10000 and refuses 10001 without evicting anything, also after reopen", () => {
  for (let n = 1; n <= 10000; n++) {
    expect(receive(state.raw, { ...facts, sourceRefSha256: n.toString(16).padStart(64, "0") }))
      .toEqual({ created: true, ref: `r${String(n).padStart(6, "0")}`, revision: 1, step: n === 1 ? 1 : 2 });
  }
  for (const restart of [false, true]) {
    if (restart) reopen();
    const before = snapshot();
    expect(receiveRequest(state.raw, { ...facts, sourceRefSha256: (10000).toString(16).padStart(64, "0") }).created).toBe(false);
    expect(snapshot()).toEqual(before);
    refused(() => receiveRequest(state.raw, { ...facts, sourceRefSha256: "f".repeat(64) }));
    expect(readRequest(state.raw, "r000001").revision).toBe(1);
    expect(readRequest(state.raw, "r010000").revision).toBe(1);
    expect(state.raw.prepare("SELECT count(*) FROM work_requests").pluck().get()).toBe(10000);
  }
}, 120000);

it("does not write books or demand when receiving, revising and checking requests", () => {
  const before = snapshot();
  const first = receiveRequest(state.raw, facts).record;
  const revised = reviseRequest(state.raw, first.ref, first.step, { ...facts, inputSha256: hash }).record;
  checkRequest(state.raw, revised.ref, revised.step); expect(listRequests(state.raw)).toHaveLength(1);
  const after = snapshot();
  expect(after.report).toEqual(before.report);
  expect(after.tables.filter(([name]) => name !== "work_requests" && name !== "work_events"))
    .toEqual(before.tables.filter(([name]) => name !== "work_requests" && name !== "work_events"));
});
