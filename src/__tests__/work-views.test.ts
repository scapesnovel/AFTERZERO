import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { checkRequest, receiveRequest } from "../economy/work/store.js";
import { startRead, endRead, COUNTS } from "../economy/work/reads.js";
import { workView, workArguments, WORK_NAMES, WORK_UNAVAILABLE } from "../economy/work/views.js";
import { compareWork } from "../economy/earn/select.js";
import { financialReport } from "../ledger/reports.js";
import { EARN_HEADER } from "../economy/earn/register.js";
import { earnLine, type WorkFacts } from "../economy/work/request.js";

let db: ReturnType<typeof createDatabase>, owner: string;
const now = Date.parse("2026-12-26T10:20Z"), hash = "a".repeat(64);
const facts: WorkFacts = {
  kind: "synthetic", source: "o0001", sourceRefSha256: hash, evidence: "terms", termsSha256: hash,
  observed: "2026-12-26T10:20Z", skill: "cleanup", scope: "match", taskSha256: hash, inputSha256: null,
  rights: "clear", ai: "allowed", access: "ready", due: "open", minutes: 10, maxMinutes: 10,
  grossCents: 1000, feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0, payout: "verified",
  upfrontCents: 0, balanceCents: 0,
};
const view = (name: typeof WORK_NAMES[number], args = {}) => JSON.parse(workView(db.raw, name, args));
function snapshot() {
  return db.raw.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").pluck().all()
    .map(name => [name, db.raw.prepare(`SELECT * FROM "${name}"`).all()]);
}
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  db = createDatabase(":memory:"); owner = getOrCreateLocalIdentity(db).id;
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No transport"); }));
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); db.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("reads empty and populated records without changing any table, also in a turn savepoint", () => {
  expect(view("read_work")).toMatchObject({ total: 0, newest: [], counts: { received: 0, ready: 0, held: 0, excluded: 0 } });
  expect(view("assess_work", { ref: "r999999" })).toEqual({ status: "unknown_request" });
  const received = receiveRequest(db.raw, facts);
  checkRequest(db.raw, received.ref, received.step);
  const before = snapshot();
  db.raw.exec("SAVEPOINT local_cycle");
  expect(view("read_work")).toMatchObject({ total: 1, counts: { ready: 1 }, newest: [{ ref: received.ref, netIfPaidCents: 1000 }] });
  expect(view("assess_work", { ref: received.ref })).toMatchObject({ facts, ready: true, now: { state: "ready", reasons: [] }, acceptance: "historical_unconfirmed" });
  const planned = view("plan_work");
  expect(planned).toMatchObject({ advice: true, minutes: 480, compared: 1, left: 0 });
  expect(planned.comparison).toEqual(compareWork(`${EARN_HEADER}\n${earnLine(received.ref, facts)}`, 480, financialReport(db.raw, "parent")));
  db.raw.exec("RELEASE local_cycle");
  expect(snapshot()).toEqual(before);
});

it("keeps all state counts but shows only the newest 50 in stable order", () => {
  for (let n = 1; n <= 55; n++) receiveRequest(db.raw, { ...facts, sourceRefSha256: n.toString(16).padStart(64, "0") });
  const result = view("read_work");
  expect(result.total).toBe(55); expect(result.newest).toHaveLength(50);
  expect(result.newest[0].ref).toBe("r000055"); expect(result.newest.at(-1).ref).toBe("r000006");
  expect(result.counts.received + result.counts.held).toBe(55);
});

it("shows current blockers without appending a decision", () => {
  const row = receiveRequest(db.raw, facts); checkRequest(db.raw, row.ref, row.step);
  vi.mocked(Date.now).mockReturnValue(now + 8 * 86_400_000);
  const before = snapshot();
  expect(view("assess_work", { ref: row.ref })).toMatchObject({ state: "ready", ready: false, now: { state: "held", reasons: ["stale"] } });
  expect(view("plan_work").compared).toBe(0);
  expect(snapshot()).toEqual(before);
});

it("projects the last checked search, including failure counts and its recorded next time", () => {
  expect(view("find_work", { source: "o0001" })).toEqual({ status: "never_read", nextMs: null });
  const read = startRead(db.raw, owner, now, { source: "o0001", placeSha256: hash, rulesSha256: hash, everyMinutes: 15 });
  if ("refused" in read) throw new Error("Expected start");
  expect(view("find_work", { source: "o0001" })).toMatchObject({ status: "started", nextMs: now + 900000 });
  const counts = Object.fromEntries(COUNTS.map(key => [key, 0])) as Record<typeof COUNTS[number], number>;
  const nextMs = endRead(db.raw, owner, now + 1, read, "timeout", { ...counts, pages: 1, listed: 2, created: 2 });
  expect(view("find_work", { source: "o0001" })).toMatchObject({ status: "ended", reason: "timeout", nextMs, counts: { pages: 1, listed: 2 } });
  expect(view("find_work", { source: "o0002" })).toEqual({ status: "never_read", nextMs: null });
});

it.each(WORK_NAMES)("validates exact hostile arguments for %s", name => {
  const valid = name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {};
  expect(workArguments(name, valid)).toBe(true);
  for (const bad of [{ ...valid, path: "/private/limits" }, { source: "http://127.0.0.1" }, { ref: "../wallet" }, { ref: 1 }, { source: ["o0001"] }]) {
    expect(workArguments(name, bad)).toBe(false);
    expect(() => workView(db.raw, name, bad)).toThrow("Invalid paid-work arguments.");
  }
});

it.each(["request", "read", "guard", "identity"])("gives a single fixed error for damaged %s records without disclosing stored words", kind => {
  receiveRequest(db.raw, facts);
  if (kind === "request") {
    const guard = db.raw.prepare("SELECT sql FROM sqlite_schema WHERE name='work_request_no_update'").pluck().get() as string;
    db.raw.exec("DROP TRIGGER work_request_no_update; UPDATE work_requests SET skill='advertisement'"); db.raw.exec(guard);
  } else if (kind === "read") {
    const read = startRead(db.raw, owner, now, { source: "o0001", placeSha256: hash, rulesSha256: hash, everyMinutes: 15 });
    expect(read).toHaveProperty("sequence");
    const guard = db.raw.prepare("SELECT sql FROM sqlite_schema WHERE name='work_read_no_update'").pluck().get() as string;
    db.raw.exec("DROP TRIGGER work_read_no_update; UPDATE work_reads SET reason='advertisement'"); db.raw.exec(guard);
  } else if (kind === "guard") db.raw.exec("DROP TRIGGER work_event_no_update");
  else db.raw.exec("UPDATE identity SET value='foreign-owner' WHERE key='localId'");
  const before = snapshot();
  for (const name of ["read_work", "find_work", "assess_work", "plan_work"] as const) {
    expect(() => workView(db.raw, name, name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {}))
      .toThrow(new Error(WORK_UNAVAILABLE));
  }
  expect(snapshot()).toEqual(before);
});

it("reads execution and delivery history without acting", () => {
  const before = snapshot();
  expect(view("run_work")).toEqual({ kind: "synthetic-only", execution: "historical_unconfirmed", total: 0, counts: { running: 0, verified: 0, failed: 0, interrupted: 0 }, newest: [], omitted: 0 });
  expect(view("prepare_delivery")).toEqual({ kind: "synthetic-only", delivery: "historical_unconfirmed", total: 0, counts: { packed: 0, withdrawn: 0, sending: 0, absent: 0, delivered: 0, refused: 0, accepted: 0, rejected: 0, paid: 0 }, newest: [], omitted: 0 });
  expect(snapshot()).toEqual(before);
});
