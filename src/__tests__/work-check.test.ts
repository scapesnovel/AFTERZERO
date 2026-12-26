import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { EARN_HEADER, register } from "../economy/earn/register.js";
import type { WorkFacts } from "../economy/work/request.js";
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
  home = mkdtempSync(join(tmpdir(), "work-check-")); file = join(home, "state.db");
  state = createDatabase(file); getOrCreateLocalIdentity(state);
});
afterEach(() => { if (state?.raw.open) state.close(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });
/** Intake answers with a receipt only, so read the request back as a caller has to, and compare the two. */
function recorded(receipt: Receipt) {
  const record = readRequest(state.raw, receipt.ref);
  expect(receipt).toEqual({ created: receipt.created, ref: record.ref, revision: record.revision, step: record.step });
  return { created: receipt.created, record };
}
const receiveRequest = (db: typeof state.raw, input: unknown) => recorded(receive(db, input));
const reviseRequest = (db: typeof state.raw, ref: string, step: number, input: unknown) => recorded(revise(db, ref, step, input));
type Case = readonly [string, Partial<WorkFacts>, readonly string[], "held" | "excluded"];
/** Expected reasons come from the approved plan and E3's inspect, not the work implementation. */
const cases: readonly Case[] = [
  ["denied data rights", { rights: "denied" }, ["prohibited"], "excluded"],
  ["closed", { evidence: "closed" }, ["closed"], "excluded"],
  ["deadline now", { due: "2026-12-26T10:20Z" }, ["past_due"], "excluded"],
  ["deadline past", { due: "2026-12-26T10:19Z" }, ["past_due"], "excluded"],
  ["no observation", { observed: "unknown" }, ["need_observation"], "held"],
  ["future observation", { observed: "2026-12-26T10:21Z" }, ["future"], "held"],
  ["seven day terms", { observed: "2026-12-19T10:20Z" }, ["stale"], "held"],
  ["older terms", { observed: "2026-12-19T10:19Z" }, ["stale"], "held"],
  ...(["request", "lead", "unknown"] as const).map(evidence =>
    [`${evidence} evidence`, { evidence }, ["need_terms"], "held"] as const),
  ["unknown rights", { rights: "unknown" }, ["need_rights"], "held"],
  ...(["blocked", "unknown"] as const).map(access =>
    [`${access} access`, { access }, ["need_access"], "held"] as const),
  ...(["blocked", "unknown"] as const).map(payout =>
    [`${payout} payout`, { payout }, ["need_payout"], "held"] as const),
  ...(["broader", "unclear", "unknown"] as const).map(scope =>
    [`${scope} scope`, { scope }, ["need_scope"], "held"] as const),
  ["unproven skill", { skill: "coding" }, ["skill_gap"], "held"],
  ["unknown price", { grossCents: null }, ["need_price"], "held"],
  ["unknown upfront", { upfrontCents: null }, ["need_cash_terms"], "held"],
  ["unknown deposit", { balanceCents: null }, ["need_cash_terms"], "held"],
  ["upfront one cent", { upfrontCents: 1 }, ["cash_required"], "held"],
  ["deposit one cent", { balanceCents: 1 }, ["balance_required"], "held"],
  ["unknown percentage", { feeBps: null }, ["need_fees"], "held"],
  ["unknown fixed fee", { feesCents: null }, ["need_fees"], "held"],
  ["zero net", { feesCents: 1000 }, ["no_surplus"], "held"],
  ["negative net", { feesCents: 1001, minimumCents: null }, ["no_surplus", "need_minimum"], "held"],
  ["unknown minimum", { minimumCents: null }, ["need_minimum"], "held"],
  ["one cent below minimum", { minimumCents: 1001 }, ["below_minimum"], "held"],
  ["unknown effort", { minutes: null }, ["need_effort"], "held"],
  ["unknown delay", { delayMinutes: null }, ["need_delay"], "held"],
  ["unknown deadline", { due: "unknown" }, ["need_deadline"], "held"],
  ["deadline one minute short", { due: "2026-12-26T10:29Z" }, ["too_late"], "held"],
  ["AI denied", { ai: "denied" }, ["ai_denied"], "excluded"],
  ["AI unknown", { ai: "unknown" }, ["need_ai"], "held"],
  ["missing exact terms", { termsSha256: null }, ["need_exact_terms"], "held"],
  ["missing exact task", { taskSha256: null }, ["need_exact_task"], "held"],
  ["missing effort limit", { maxMinutes: null }, ["need_time_limit"], "held"],
  ["one minute over limit", { maxMinutes: 9 }, ["over_time_limit"], "held"],
];
it.each(cases)("%s has the exact state and reasons, persists, and adds no unchanged step", (_name, change, reasons, outcome) => {
  const received = receiveRequest(state.raw, { ...facts, ...change }).record;
  expect(received).toMatchObject({ state: "received", step: 1, ready: false, now: { state: outcome, reasons } });
  const checked = checkRequest(state.raw, received.ref, received.step);
  expect(checked).toMatchObject({ state: outcome, reasons, step: 2, ready: false });
  const rows = state.raw.prepare("SELECT * FROM work_events ORDER BY sequence").all();
  expect(checkRequest(state.raw, checked.ref, checked.step)).toEqual(checked);
  state.close(); state = createDatabase(file);
  expect(readRequest(state.raw, checked.ref)).toEqual(checked);
  expect(checkRequest(state.raw, checked.ref, checked.step)).toEqual(checked);
  expect(state.raw.prepare("SELECT * FROM work_events ORDER BY sequence").all()).toEqual(rows);
});

it.each([
  ["observation now", {}], ["one minute under seven days", { observed: "2026-12-19T10:21Z" }],
  ["funded", { evidence: "funded" }], ["one cent net", { feesCents: 999 }],
  ["minimum equals proceeds", { minimumCents: 1000 }], ["effort equals limit", { maxMinutes: 10 }],
  ["deadline equals effort", { due: "2026-12-26T10:30Z" }], ["one minute spare", { due: "2026-12-26T10:31Z" }],
  ["input not arrived", { inputSha256: null }], ["input arrived", { inputSha256: hash }],
] satisfies readonly (readonly [string, Partial<WorkFacts>])[])("%s is ready on the allowed side of the boundary", (_name, change) => {
  const record = receiveRequest(state.raw, { ...facts, ...change }).record;
  const ready = checkRequest(state.raw, record.ref, record.step);
  expect(ready).toMatchObject({ state: "ready", reasons: [], ready: true, step: 2 });
  expect(checkRequest(state.raw, ready.ref, ready.step)).toEqual(ready);
  state.close(); state = createDatabase(file);
  expect(readRequest(state.raw, ready.ref)).toEqual(ready);
});

it.each([
  ["stale", { observed: "2026-12-19T10:21Z" }, 60000, "held", ["stale"]],
  ["too close", { due: "2026-12-26T10:30Z" }, 1, "held", ["too_late"]],
  ["at deadline", { due: "2026-12-26T10:30Z" }, 600000, "excluded", ["past_due"]],
  ["past deadline", { due: "2026-12-26T10:30Z" }, 660000, "excluded", ["past_due"]],
] satisfies readonly (readonly [string, Partial<WorkFacts>, number, string, string[]])[])(
  "a recorded ready no longer counts when %s, without a read writing history", (_name, change, elapsed, outcome, reasons) => {
    const received = receiveRequest(state.raw, { ...facts, ...change }).record;
    const ready = checkRequest(state.raw, received.ref, received.step); expect(ready.ready).toBe(true);
    vi.mocked(Date.now).mockReturnValue(now + elapsed);
    for (const restart of [false, true]) {
      if (restart) { state.close(); state = createDatabase(file); }
      const events = state.raw.prepare("SELECT * FROM work_events").all();
      expect(readRequest(state.raw, ready.ref)).toMatchObject({ state: "ready", step: ready.step, ready: false,
        now: { state: outcome, reasons } });
      expect(state.raw.prepare("SELECT * FROM work_events").all()).toEqual(events);
    }
    expect(checkRequest(state.raw, ready.ref, ready.step)).toMatchObject({ state: outcome, reasons, step: 3 });
  });

it("keeps excluded terminal until revised and permits held reasons to change with the clock", () => {
  const received = receiveRequest(state.raw, { ...facts, rights: "denied", observed: "2026-12-26T10:21Z" }).record;
  const excluded = checkRequest(state.raw, received.ref, received.step);
  expect(excluded.reasons).toEqual(["prohibited", "future"]);
  vi.mocked(Date.now).mockReturnValue(now + 60000);
  const still = checkRequest(state.raw, excluded.ref, excluded.step);
  expect(still).toMatchObject({ state: "excluded", step: excluded.step, reasons: ["prohibited", "future"],
    now: { reasons: ["prohibited"] } });
  const revision = reviseRequest(state.raw, still.ref, still.step, { ...facts, observed: "2026-12-26T10:22Z" }).record;
  const held = checkRequest(state.raw, revision.ref, revision.step); expect(held.reasons).toEqual(["future"]);
  vi.mocked(Date.now).mockReturnValue(now + 8 * 86400000);
  expect(checkRequest(state.raw, held.ref, held.step)).toMatchObject({ state: "held", reasons: ["stale"], step: held.step + 1 });
});

it("lets damage to an older request stop every answer about the one that asks for the same", () => {
  const older = receiveRequest(state.raw, facts).record;
  checkRequest(state.raw, older.ref, older.step);
  const newer = receiveRequest(state.raw, { ...facts, sourceRefSha256: "b".repeat(64) }).record;
  expect(newer).toMatchObject({ state: "held", reasons: ["duplicate"] });
  const guard = state.raw.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name = 'work_request_no_update'").pluck().get()!;
  state.raw.exec(`DROP TRIGGER work_request_no_update; UPDATE work_requests SET task_sha256 = '${"c".repeat(64)}' WHERE ref = '${older.ref}'; ${guard}`);
  const steps = state.raw.prepare("SELECT * FROM work_events").all();
  for (const restart of [false, true]) {
    if (restart) { state.close(); state = createDatabase(file); }
    expect(() => checkRequest(state.raw, newer.ref, newer.step)).toThrow(/Damaged/);
    expect(() => readRequest(state.raw, newer.ref)).toThrow(/Damaged/);
    expect(() => listRequests(state.raw)).toThrow(/Damaged/);
    expect(state.raw.prepare("SELECT * FROM work_events").all()).toEqual(steps);
  }
});

function direct(f: WorkFacts) {
  const line = [f.source, "r000001", f.observed, f.skill, f.evidence, f.scope, f.rights, f.access, f.payout,
    f.grossCents, f.upfrontCents, f.balanceCents, f.feeBps, f.feesCents, f.minimumCents, f.minutes, f.delayMinutes, f.due]
    .map(value => value ?? "unknown").join(",");
  return register(`${EARN_HEADER}\n${line}`, now).entries[0];
}
it("reuses E3 register results for identical facts including rounding, unknowns, exclusions and all blockers", () => {
  const variations: Partial<WorkFacts>[] = [{}, ...cases.map(([, change]) => change),
    { grossCents: 101, feeBps: 1, feesCents: 3, upfrontCents: 2, delayMinutes: 7 },
    { rights: "denied", evidence: "closed", due: "2026-12-26T10:19Z", ai: "denied", termsSha256: null,
      taskSha256: null, maxMinutes: null, observed: "unknown", payout: "unknown", access: "unknown",
      grossCents: null, upfrontCents: null, balanceCents: null, feeBps: null, minimumCents: null, minutes: null,
      delayMinutes: null, scope: "unknown", skill: "coding" }];
  for (const change of variations) {
    const input = { ...facts, ...change }, e3 = direct(input);
    const record = receiveRequest(state.raw, { ...input, sourceRefSha256: String(variations.indexOf(change) + 1).padStart(64, "0"),
      termsSha256: input.termsSha256 === null ? null : String(variations.indexOf(change) + 1).padStart(64, "0") }).record;
    for (const key of ["ageMs", "deadlineMinutes", "percentageCents", "afterFeesCents", "netIfPaidCents", "ifFirstMinutes"] as const)
      expect(record.now[key]).toEqual(e3[key]);
    const expected = [...input.ai === "denied" ? ["ai_denied"] : [], ...e3.reasons,
      ...input.ai === "unknown" ? ["need_ai"] : [], ...input.termsSha256 === null ? ["need_exact_terms"] : [],
      ...input.taskSha256 === null ? ["need_exact_task"] : [], ...input.maxMinutes === null ? ["need_time_limit"] :
        input.minutes !== null && input.minutes > input.maxMinutes ? ["over_time_limit"] : []];
    expect(record.now.reasons).toEqual(expected);
    expect(record.now.state).toBe(e3.excluded || input.ai === "denied" ? "excluded" : expected.length ? "held" : "ready");
  }
  expect(direct({ ...facts, grossCents: 101, feeBps: 1, feesCents: 3, upfrontCents: 2, delayMinutes: 7 }))
    .toMatchObject({ percentageCents: 1, afterFeesCents: 97, netIfPaidCents: 95, ifFirstMinutes: 17 });
});
