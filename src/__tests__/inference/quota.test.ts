import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderQuota } from "../../inference/quota.js";

const limits = { maxRequestsPerMinute: 2, maxTokensPerMinute: 100 };
const start = Date.parse("2026-06-01T23:58:59Z");
let quota: ProviderQuota;
let db: Database.Database;

beforeEach(() => {
  vi.useFakeTimers({ now: start });
  db = new Database(":memory:");
  db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)");
  quota = new ProviderQuota(db);
});
afterEach(() => { db.close(); vi.useRealTimers(); });

it("reserves immediately across clients and isolates different providers", () => {
  expect(quota.reserve("a", limits, 51)).toBeDefined();
  const other = new ProviderQuota(db);
  expect(other.reserve("a", limits, 50)).toBeUndefined();
  expect(other.reserve("b", limits, 100)).toBeDefined();
  expect(other.reserve("a", limits, 49)).toBeDefined();
  expect(quota.reserve("a", limits, 1)).toBeUndefined();
});

it("settles once and keeps request counts even after a refund", () => {
  const done = quota.reserve("a", limits, 95)!;
  done(0); done(NaN); done(5); done(95);
  expect(quota.reserve("a", limits, 94)).toBeDefined();
  expect(quota.reserve("a", limits, 1)).toBeUndefined();
});

it("counts overage and carries daily limits over a minute reset", () => {
  const caps = { ...limits, maxTokensPerDay: 130 };
  quota.reserve("a", caps, 80)!(110);
  expect(quota.reserve("a", caps, 1)).toBeUndefined();
  vi.setSystemTime(start + 1000);
  expect(quota.reserve("a", caps, 21)).toBeUndefined();
  expect(quota.reserve("a", caps, 20)).toBeDefined();
  vi.setSystemTime(start + 61_000);
  expect(quota.reserve("a", caps, 100)).toBeDefined();
});

it("keeps failed reservations and daily attempts in memory until midnight", () => {
  const q = new ProviderQuota();
  const caps = { ...limits, maxRequestsPerDay: 1 };
  q.reserve("a", caps, 1);
  vi.setSystemTime(start + 1000);
  expect(q.reserve("a", caps, 1)).toBeUndefined();
  vi.setSystemTime(start + 61_000);
  expect(q.reserve("a", caps, 1)).toBeDefined();
});

it("does not refund late settlements into a new bucket", () => {
  const done = quota.reserve("a", limits, 99)!;
  vi.setSystemTime(start + 1000);
  const next = quota.reserve("a", limits, 100)!;
  done(1);
  expect(quota.reserve("a", limits, 2)).toBeUndefined();
  vi.setSystemTime(start + 61_000);
  const caps = { ...limits, maxTokensPerDay: 100 };
  quota.reserve("a", caps, 99);
  next(1);
  expect(quota.reserve("a", caps, 2)).toBeUndefined();
});

it("keeps the longest cooldown through a client restart and a day boundary", () => {
  quota.coolDown("a", start + 180_000);
  quota.coolDown("a");
  const next = new ProviderQuota(db);
  vi.setSystemTime(start + 179_999);
  expect(next.reserve("a", limits, 1)).toBeUndefined();
  vi.setSystemTime(start + 180_000);
  expect(next.reserve("a", limits, 1)).toBeDefined();
});

it("rejects bad reservations and treats a zero cap as a stop", () => {
  expect(quota.reserve("a", { ...limits, maxRequestsPerDay: 0 }, 1)).toBeUndefined();
  expect(() => quota.reserve("a", { ...limits, maxTokensPerMinute: -1 }, 1)).toThrow();
  expect(() => quota.reserve("a", limits, 1.5)).toThrow();
  expect(() => quota.reserve("", limits, 1)).toThrow();
});

it("fails closed on clock rollback, invalid state and refused writes", () => {
  quota.reserve("a", limits, 50);
  vi.setSystemTime(start - 60_000);
  expect(() => quota.reserve("a", limits, 1)).toThrow(/window/);
  db.exec("UPDATE kv SET value = 'private'");
  expect(() => quota.reserve("a", limits, 1)).toThrow("Invalid quota state");
  db.exec("CREATE TRIGGER deny BEFORE INSERT ON kv BEGIN SELECT RAISE(IGNORE); END");
  expect(() => quota.reserve("b", limits, 1)).toThrow(/write/);
});
