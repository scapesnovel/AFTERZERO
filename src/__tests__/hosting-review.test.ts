import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createLocalCycle } from "../agent/local-cycle.js";
import { createLocalTools } from "../agent/local-tools.js";
import { saveNewLocalConfig } from "../config.js";
import { checkpointDatabase } from "../state/checkpoint-db.js";
import * as capacity from "../hosting/capacity.js";
import { acknowledgeHosting, hostingReview, recordCapacity, recordIncident } from "../hosting/review.js";

const t = Date.UTC(2026, 6, 1);
let home: string, file: string, db: ReturnType<typeof createDatabase>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(t);
  home = fs.mkdtempSync(path.join(os.tmpdir(), "hosting-"));
  vi.stubEnv("HOME", home);
  file = path.join(home, "state.db");
  db = createDatabase(file);
  getOrCreateLocalIdentity(db);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected transport")));
});
afterEach(() => {
  const attempts = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (db.raw.open) db.close();
  fs.rmSync(home, { recursive: true, force: true });
  expect(attempts).toBe(0);
});

function sample(minute: number, memoryUsedPct: number | null, diskUsedPct: number | null = null) {
  vi.setSystemTime(t + minute * 60_000);
  return recordCapacity(db.raw, { memoryUsedPct, diskUsedPct });
}

it("returns a safe default without writing on inspection", () => {
  expect(hostingReview(db.raw)).toMatchObject({
    policy: { first: "stay_or_better_free_no_card_deposit_or_hold", verification: "comparison_only",
      paid: "proven_benefit_and_verified_surplus_only", spendLimitCents: 0, migrationAuthorized: false },
    pending: null, sampledAtMs: null,
  });
  expect(db.getKV("local_hosting_v1")).toBeUndefined();
});

it("counts consecutive samples per resource only; a duplicate, missing reading, dip or long gap cannot help", () => {
  expect(sample(0, 90, 98).review.pending).toBeNull();
  expect(sample(0.99, 99, 99).changed).toBe(false);
  sample(1, 90, 20);
  sample(2, null, 90);
  sample(3, 100, 99);
  sample(4, 89, null);
  sample(5, 90, 90);
  sample(6, 90, 90);
  sample(12, 90, 90);
  expect(sample(13, 90, 90).review.pending).toBeNull();
  const one = sample(14, 90, 90).review.pending!;
  expect(one.reasons.map(r => r.reason)).toEqual(["memory_pressure", "disk_pressure"]);
  expect(sample(15, 98, 97).review.pending).toEqual(one);
  acknowledgeHosting(db.raw, one.revision);
  sample(16, null, null);
  sample(17, 92, 92);
  sample(18, 92, 92);
  expect(sample(19, 92, 92).review.pending).toBeNull();
  sample(20, 80, 95);
  sample(21, 97, 95);
  sample(22, 97, 95);
  expect(sample(23, 97, 95).review.pending?.reasons.map(r => r.reason)).toEqual(["memory_pressure"]);
});

it("samples once per acquired tick with no model and no outage inference", async () => {
  const probe = vi.spyOn(capacity, "measureCapacity").mockReturnValue({ memoryUsedPct: 40, diskUsedPct: 95 });
  const cycle = createLocalCycle(saveNewLocalConfig(), db);
  for (const minute of [0, 0, 1, 2]) {
    vi.setSystemTime(t + minute * 60_000);
    expect(await cycle.runOnce()).toEqual({ status: "waiting" });
  }
  expect(probe).toHaveBeenCalledTimes(3);
  expect(hostingReview(db.raw).pending?.reasons).toEqual([{ reason: "disk_pressure", observedAtMs: t + 120_000 }]);
  expect(db.getTurnCount()).toBe(0);
  for (const table of ["ledger_entries", "ledger_holds", "approvals", "wake_events", "task_graph"]) {
    expect(db.raw.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
  }
});

it("measures the data filesystem and memory, not a provider or simulated quota", () => {
  vi.spyOn(os, "totalmem").mockReturnValue(4000);
  vi.spyOn(os, "freemem").mockReturnValue(401);
  vi.spyOn(process, "constrainedMemory").mockReturnValue(0);
  const stats = vi.spyOn(fs, "statfsSync").mockReturnValue({ ...fs.statfsSync(file), blocks: 200, bavail: 20 });
  expect(capacity.measureCapacity(db.raw)).toEqual({ memoryUsedPct: 89, diskUsedPct: 90 });
  expect(stats).toHaveBeenCalledWith(file);
  vi.mocked(process.constrainedMemory).mockReturnValue(1000);
  vi.spyOn(process, "availableMemory").mockReturnValue(100);
  stats.mockImplementation(() => { throw new Error("No statfs"); });
  expect(capacity.measureCapacity(db.raw)).toEqual({ memoryUsedPct: 90, diskUsedPct: null });
  vi.mocked(process.availableMemory).mockReturnValue(1001);
  expect(capacity.measureCapacity(db.raw)).toEqual({ memoryUsedPct: null, diskUsedPct: null });
});

it("coalesces evidence across connections and blocks stale acknowledgment and replay", () => {
  const second = createDatabase(file);
  try {
    const first = recordIncident(db.raw, "outage", t - 100).review.pending!;
    expect(recordIncident(second.raw, "outage", t - 100).changed).toBe(false);
    expect(recordIncident(db.raw, "outage", t - 101).changed).toBe(false);
    vi.setSystemTime(t + 1);
    const both = recordIncident(second.raw, "terms_changed", t).review.pending!;
    expect(both).toMatchObject({ openedAtMs: t, reasons: [
      { reason: "outage", observedAtMs: t - 100 }, { reason: "terms_changed", observedAtMs: t },
    ] });
    expect(() => acknowledgeHosting(db.raw, first.revision)).toThrow();
    const next = recordIncident(db.raw, "outage", t).review.pending!;
    expect(next.reasons).toHaveLength(2);
    expect(() => acknowledgeHosting(second.raw, both.revision)).toThrow();
    expect(acknowledgeHosting(db.raw, next.revision).review.pending).toBeNull();
    expect(() => acknowledgeHosting(second.raw, next.revision)).toThrow();
    expect(recordIncident(second.raw, "outage", t).changed).toBe(false);
    expect(recordIncident(second.raw, "outage", t + 1).review.pending?.revision).not.toBe(next.revision);
  } finally { second.close(); }
});

it("keeps policy and reasons through real note turnover and database restart", async () => {
  const original = recordIncident(db.raw, "terms_changed", t).review;
  const tools = createLocalTools(db, getOrCreateLocalIdentity(db));
  for (let i = 0; i <= 22; i++) {
    const [call] = await tools.run([{ type: "function", id: "save", function: { name: "save_local_note",
      arguments: JSON.stringify({ content: i ? `observation ${i}` : "first note" }) } }]);
    expect(call.error).toBeUndefined();
  }
  expect(db.raw.prepare("SELECT count(*) FROM working_memory").pluck().get()).toBe(20);
  expect(db.raw.prepare("SELECT 1 FROM working_memory WHERE content='first note'").get()).toBeUndefined();
  db.close();
  db = createDatabase(file, "all", "existing-local");
  expect(hostingReview(db.raw)).toEqual(original);
  acknowledgeHosting(db.raw, original.pending!.revision);
  db.close();
  db = createDatabase(file, "all", "existing-local");
  expect(recordIncident(db.raw, "terms_changed", t)).toMatchObject({ changed: false, review: { pending: null } });
});

it.each([t + 1, t - 7 * 86_400_000 - 1, NaN, Infinity, -1, 1.2])("rejects invalid or stale event time %s", at => {
  expect(() => recordIncident(db.raw, "terms_changed", at)).toThrow();
  expect(hostingReview(db.raw).pending).toBeNull();
});

it("rejects invalid metrics, unsupported event kinds, missing identity and ignored writes", () => {
  for (const bad of [101, -1, 0.5, NaN]) expect(() => sample(0, bad)).toThrow();
  // @ts-expect-error only a verified ledger path may signal earnings
  expect(() => recordIncident(db.raw, "earnings", t)).toThrow();
  db.raw.exec("CREATE TRIGGER ignore_review BEFORE INSERT ON kv BEGIN SELECT RAISE(IGNORE); END");
  expect(() => sample(0, 50, 90)).toThrow();
  db.raw.exec("DELETE FROM identity WHERE key IN ('localId','localCreatedAt')");
  expect(() => hostingReview(db.raw)).toThrow();
});

it.each(["policy", "owner", "pending", "version", "unparseable"])("refuses to overwrite corrupt %s state or back it up as valid", async field => {
  recordIncident(db.raw, "outage", t);
  const key = "local_hosting_v1";
  const row = JSON.parse(db.getKV(key)!);
  row[field] = null;
  const broken = field === "unparseable" ? "invalid" : JSON.stringify(row);
  db.setKV(key, broken);
  expect(() => recordIncident(db.raw, "outage", t)).toThrow("Unreadable hosting review");
  expect(() => hostingReview(db.raw)).toThrow();
  await expect(checkpointDatabase(file, path.join(home, "copy"), { backend: "local" })).rejects.toThrow();
  expect(db.getKV(key)).toBe(broken);
});
