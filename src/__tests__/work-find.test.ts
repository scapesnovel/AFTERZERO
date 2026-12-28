import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { readSource } from "../economy/work/find.js";
import { checkReads } from "../economy/work/reads.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { factsFor } from "../economy/work/rules.js";
import { inside, listRequests, readyBatch, recordPage, decideOpen, receiveRequest, reviseRequest, readRequest } from "../economy/work/store.js";
import { register } from "../economy/earn/register.js";
import { listed, pretendSource, order } from "./work-source-server.js";
import { rulesFor } from "./work-rules-fixture.js";

let state: ReturnType<typeof createDatabase>, home: string, now: number;
let source: Awaited<ReturnType<typeof pretendSource>> | undefined;
const DAY = 86_400_000, INTERVAL = 900_000;
beforeEach(() => {
  now = Date.parse("2026-12-26T10:20Z"); vi.spyOn(Date, "now").mockImplementation(() => now);
  home = mkdtempSync(join(tmpdir(), "work-find-")); state = createDatabase(join(home, "state.db")); getOrCreateLocalIdentity(state);
});
afterEach(async () => { await source?.close(); source = undefined; state.close(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });
const db = () => state.raw;
const records = () => listRequests(db());
const count = (table: string) => db().prepare(`SELECT count(*) FROM ${table}`).pluck().get();
const facts = (id: string, input = id) => {
  const value = factsFor(rulesFor("http://127.0.0.1:12345"), { id, request: order({ input }) }, now);
  if (!value.facts) throw new Error("Readable fixture required");
  return value.facts;
};
const page = (ids: string[], limit = 200) => inside(db(), true, (owner, at) =>
  recordPage(db(), owner, at, "o0001", ids.map(id => ({ sourceRefSha256: facts(id).sourceRefSha256, facts: facts(id) })), limit));

it("records new, same, changed, closed, reopened and vanished jobs without duplicate records", async () => {
  let requests: object[] = [listed("a"), listed("b", { input: "b" })];
  source = await pretendSource(() => { now += 1_000; return { requests, next: null }; });
  const rules = () => rulesFor(source!.origin);
  expect(await readSource(db(), rules)).toMatchObject({ end: "complete", ready: 2, counts: { created: 2 } });
  now += INTERVAL;
  expect(await readSource(db(), rules)).toMatchObject({ counts: { unchanged: 2, revised: 0 } });
  requests = [listed("a", { priceCents: 3_000 })]; now += INTERVAL;
  expect(await readSource(db(), rules)).toMatchObject({ counts: { revised: 1 }, ready: 2 });
  expect(records().map(r => r.revision)).toEqual([2, 1]); // Disappearance is not a closure.
  requests = [listed("a", { status: "closed" })]; now += INTERVAL;
  await readSource(db(), rules); expect(records()[0]?.state).toBe("excluded");
  requests = [listed("a")]; now += INTERVAL;
  await readSource(db(), rules); expect(records()[0]).toMatchObject({ revision: 4, state: "ready" });
  expect(count("work_requests")).toBe(5); checkReads(db());
});

it("holds a ready job when unreadable, then releases it only after a readable answer", async () => {
  let requests: object[] = [listed("a")];
  source = await pretendSource(() => { now += 1_000; return { requests, next: null }; });
  const rules = () => rulesFor(source!.origin);
  await readSource(db(), rules); expect(records()[0]?.ready).toBe(true);
  requests = [{ id: "a", hiddenCondition: true }]; now += INTERVAL;
  await readSource(db(), rules);
  expect(records()[0]).toMatchObject({ revision: 2, state: "held", ready: false, facts: { grossCents: null, rights: "unknown" } });
  requests = [listed("a")]; now += INTERVAL;
  await readSource(db(), rules); expect(records()[0]).toMatchObject({ revision: 3, state: "ready" });
});

it("counts new unreadable, closed, late and unsupported jobs without consuming places", async () => {
  source = await pretendSource(() => {
    now += 1_000;
    return { requests: [{ id: "unreadable" }, listed("closed", { status: "closed" }),
      listed("late", { due: "2026-12-25T00:00Z" }), listed("other", { kind: "poem" })], next: null };
  });
  expect(await readSource(db(), () => rulesFor(source!.origin))).toMatchObject({
    end: "complete", counts: { listed: 4, skipped: 3, unreadable: 1, created: 0 },
  });
  expect(count("work_requests")).toBe(0);
});

it("drops an older answer after the newer read has committed its decisions", async () => {
  let release!: (answer: object) => void, arrived!: () => void;
  const seen = new Promise<void>(resolve => { arrived = resolve; });
  source = await pretendSource((_cursor, call) => {
    now += 1_000;
    if (call === 1) { arrived(); return new Promise<object>(resolve => { release = resolve; }); }
    return { requests: [listed("new")], next: null };
  });
  const rules = () => rulesFor(source!.origin), old = readSource(db(), rules);
  await seen; now += INTERVAL;
  expect(await readSource(db(), rules)).toMatchObject({ end: "complete", counts: { created: 1 } });
  const rows = count("work_reads");
  release({ requests: [listed("old")], next: "two" });
  expect(await old).toMatchObject({ end: "superseded", counts: { pages: 0, created: 0 } });
  expect(count("work_reads")).toBe(rows); expect(count("work_requests")).toBe(1);
  expect(source.calls).toHaveLength(2);
});

it("reserves revision 256 for permanent uncertainty and still records its good neighbour", () => {
  let receipt = receiveRequest(db(), facts("a"));
  for (let n = 2; n <= 255; n++) receipt = reviseRequest(db(), receipt.ref, receipt.step, { ...facts("a"), grossCents: 2_500 + n });
  expect(page(["a", "b"]).counts).toMatchObject({ revised: 1, created: 1 });
  inside(db(), true, (owner, at) => decideOpen(db(), owner, at));
  expect(records().map(r => [r.revision, r.state])).toEqual([[256, "held"], [1, "ready"]]);
  expect(page(["a", "c"]).counts).toMatchObject({ stuck: 1, created: 1 });
  expect(records()[0]?.revision).toBe(256);
});

it("refreshes only at three days or a future sighting, never merely for excluded jobs", () => {
  page(["a"]); inside(db(), true, (owner, at) => decideOpen(db(), owner, at));
  now += 3 * DAY - 1; expect(page(["a"]).counts.unchanged).toBe(1);
  now++; expect(page(["a"]).counts.revised).toBe(1);
  now -= 60_000; expect(page(["a"]).counts.revised).toBe(1);
  page(["closed"]);
  const closed = { ...facts("closed"), evidence: "closed" as const };
  inside(db(), true, (owner, at) => recordPage(db(), owner, at, "o0001", [{ sourceRefSha256: closed.sourceRefSha256, facts: closed }], 200));
  inside(db(), true, (owner, at) => decideOpen(db(), owner, at));
  now += 3 * DAY;
  expect(inside(db(), true, (owner, at) => recordPage(db(), owner, at, "o0001",
    [{ sourceRefSha256: closed.sourceRefSha256, facts: closed }], 200)).counts).toMatchObject({ unchanged: 1, revised: 0 });
  expect(records()[1]?.state).toBe("excluded");
});

it.each(["repeated", "pages", "day"] as const)("reports %s as an early end, not complete", async kind => {
  source = await pretendSource((cursor, call) => {
    now += 1_000;
    return { requests: [listed(String(call), { input: String(call) })], next: kind === "day" ? null : kind === "repeated" ? "again" : `p${call}` };
  });
  const result = await readSource(db(), () => rulesFor(source!.origin, kind === "pages" ? { pages: 1 } : kind === "day" ? { newPerDay: 1 } : {}));
  if (kind === "day") {
    now += INTERVAL;
    expect(await readSource(db(), () => rulesFor(source!.origin, { newPerDay: 1 }))).toMatchObject({ end: "day_limit", counts: { postponed: 1 } });
  } else expect(result.end).toBe(kind === "pages" ? "page_limit" : "repeated_cursor");
  expect(records()).toHaveLength(1);
});

it("counts the day allowance from committed pages even if the read broke off", async () => {
  source = await pretendSource((_cursor, call) => {
    now += 1_000;
    return call === 2 ? { body: "broken" } : { requests: [listed(String(call), { input: String(call) })], next: call === 1 ? "two" : null };
  });
  const rules = () => rulesFor(source!.origin, { newPerDay: 1 });
  expect(await readSource(db(), rules)).toMatchObject({ end: "broken", counts: { created: 1 } });
  now += 2 * INTERVAL;
  expect(await readSource(db(), rules)).toMatchObject({ end: "day_limit", counts: { postponed: 1 } });
  expect(records()).toHaveLength(1);
});

it("stops at 10,000 places but can revise an existing request beside the overflow", async () => {
  for (let n = 1; n <= 10_000; n++) receiveRequest(db(), facts(String(n)));
  const existing = { ...facts("1"), grossCents: 9_000 };
  const result = inside(db(), true, (owner, at) => recordPage(db(), owner, at, "o0001",
    [{ sourceRefSha256: facts("new").sourceRefSha256, facts: facts("new") }, { sourceRefSha256: existing.sourceRefSha256, facts: existing }], 200));
  expect(result).toMatchObject({ limit: "places_full", counts: { postponed: 1, revised: 1 } });
  expect(readRequest(db(), "r000001").revision).toBe(2);
  source = await pretendSource(() => { now += 1_000; return { requests: [listed("overflow")], next: null }; });
  expect(await readSource(db(), () => rulesFor(source!.origin))).toMatchObject({ end: "places_full", counts: { postponed: 1 } });
}, 120_000);

it.each(["absent", "revoked", "paid", "expired", "future"] as const)("sends and records nothing with %s rules", async kind => {
  source = await pretendSource(() => ({ requests: [], next: null }));
  const good = rulesFor(source.origin);
  const rules = kind === "absent" ? undefined : { ...good, ...(kind === "revoked" ? { automatic: "unknown" } :
    kind === "paid" ? { reading: "paid" } : kind === "expired" ? { validUntil: "2026-12-25T00:00Z" } : { reviewed: "2026-12-27T00:00Z" }) };
  await readSource(db(), () => rules);
  expect(source.calls).toEqual([]); expect(count("work_reads")).toBe(0); expect(count("work_requests")).toBe(0);
});

it.each(["revoked", "changed", "expired", "stopped"] as const)("drops an answer while %s, then sends no next page", async kind => {
  let current: unknown; const controller = new AbortController();
  source = await pretendSource(() => {
    now += 1_000;
    if (kind === "stopped") controller.abort();
    else if (kind === "revoked") current = undefined;
    else if (kind === "changed") current = rulesFor(source!.origin, { maxMinutes: 59 });
    else now = Date.parse("2027-01-20T00:01Z");
    return { requests: [listed("a")], next: "two" };
  });
  current = rulesFor(source.origin);
  expect(await readSource(db(), () => current, controller.signal)).toMatchObject({ end: kind === "stopped" ? "stopped" : "rules", counts: { pages: 0 } });
  expect(source.calls).toHaveLength(1); expect(count("work_requests")).toBe(0);
});

it("stops before a read starts without recording a start", async () => {
  source = await pretendSource(() => ({ requests: [], next: null }));
  const controller = new AbortController(); controller.abort();
  expect(await readSource(db(), () => rulesFor(source!.origin), controller.signal)).toMatchObject({ end: "stopped", read: null });
  expect(source.calls).toEqual([]); expect(count("work_reads")).toBe(0);
});

it.each(["revoked", "changed", "expired", "stopped"] as const)("checks %s again between committed pages", async kind => {
  const controller = new AbortController();
  source = await pretendSource(() => { now += 1_000; return { requests: [listed("a")], next: "two" }; });
  const approved = rulesFor(source.origin);
  const result = await readSource(db(), () => {
    if (count("work_requests") === 0) return approved;
    if (kind === "revoked") return undefined;
    if (kind === "changed") return { ...approved, maxMinutes: 59 };
    if (kind === "expired") now = Date.parse("2027-01-20T00:01Z");
    if (kind === "stopped") controller.abort();
    return approved;
  }, controller.signal);
  expect(result.end).toBe(kind === "stopped" ? "stopped" : "rules");
  expect(source.calls).toHaveLength(1); expect(count("work_requests")).toBe(1);
});

it("drops an answer if the clock fell behind the read start", async () => {
  source = await pretendSource(() => { now -= 60_000; return { requests: [listed("a")], next: null }; });
  expect(await readSource(db(), () => rulesFor(source!.origin))).toMatchObject({ end: "clock", counts: { pages: 0 } });
  expect(count("work_requests")).toBe(0); expect(source.calls).toHaveLength(1);
});

it("holds a clock set back and repeats a wait lost in restore only after a full interval", async () => {
  source = await pretendSource(() => { now += 1_000; return { status: 429, headers: { "retry-after": "7200" }, body: "{}" }; });
  const rules = () => rulesFor(source!.origin);
  const copy = join(home, "restored.db"), owner = await checkpointDatabase(join(home, "state.db"), copy, { backend: "local" });
  const first = await readSource(db(), rules);
  expect(first.end).toBe("wait"); expect(first.nextMs).toBe(now + 7_200_000);
  now -= 2_000;
  expect(await readSource(db(), rules)).toMatchObject({ end: "clock" });
  expect(source.calls).toHaveLength(1);
  // A backup made before the wait contains only the installation, not that later response.
  await prepareRecoveredDatabase(copy, owner);
  const restored = createDatabase(copy);
  try {
    expect(await readSource(restored.raw, rules)).toMatchObject({ end: "too_early" });
    now += INTERVAL;
    const repeated = await readSource(restored.raw, rules);
    expect(repeated).toMatchObject({ end: "wait", nextMs: now + 7_200_000 });
  } finally { restored.close(); }
});

it.each(["same terms", "same input", "neither"] as const)("holds a duplicate with %s but keeps independent jobs separate", kind => {
  const first = facts("a");
  const second = { ...facts("b"), taskSha256: first.taskSha256,
    termsSha256: kind === "same terms" ? first.termsSha256 : "b".repeat(64),
    inputSha256: kind === "same input" ? first.inputSha256 : "c".repeat(64) };
  receiveRequest(db(), first); receiveRequest(db(), second);
  inside(db(), true, (owner, at) => decideOpen(db(), owner, at));
  expect(records().map(r => r.state)).toEqual(["ready", kind === "neither" ? "ready" : "held"]);
});

it.each([0, 250, 251])("hands E3 exactly its first 250 of %i ready jobs, one line per job", n => {
  for (let i = 0; i < n; i++) receiveRequest(db(), facts(String(i)));
  inside(db(), true, (owner, at) => decideOpen(db(), owner, at));
  const batch = readyBatch(db());
  expect(batch.left).toBe(Math.max(0, n - 250));
  if (!n) expect(batch.csv).toBeNull();
  else {
    const result = register(batch.csv!, now);
    expect(result.entries).toHaveLength(Math.min(n, 250));
    expect(result.entries.map(e => e.ref)).toEqual(Array.from({ length: Math.min(n, 250) }, (_, i) => `r${String(i + 1).padStart(6, "0")}`));
    expect(result.entries.every(e => e.reasons.length === 0)).toBe(true);
  }
});
