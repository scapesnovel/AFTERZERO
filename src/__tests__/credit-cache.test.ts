import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readCachedBalance } from "../survival/credit-cache.js";

let db: Database.Database;
const stamp = "2026-06-01 12:00:00";
const now = Date.parse("2026-06-01T12:00:00Z");
function save(value: string, time: string | null = stamp) {
  db.prepare("INSERT OR REPLACE INTO kv VALUES ('last_known_balance', ?, ?)").run(value, time);
}

beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)");
});
afterEach(() => { db.close(); });

it("uses the UTC write time through five minutes inclusive and never renews it", () => {
  save(JSON.stringify({ creditsCents: 0, usdcBalance: 2.5, lastChecked: "2099-01-01" }));
  const expected = { creditsCents: 0, usdcBalance: 2.5, lastChecked: new Date(now).toISOString() };
  expect(readCachedBalance(db, now - 1)).toBeUndefined();
  expect(readCachedBalance(db, now)).toEqual(expected);
  expect(readCachedBalance(db, now + 300_000)).toEqual(expected);
  expect(readCachedBalance(db, now + 300_001)).toBeUndefined();
});

it("rejects missing and invalid times, including calendar rollover", () => {
  for (const time of [null, "", "bad", "2026-05-32 12:00:00", "2026-06-01T12:00:00"]) {
    save(JSON.stringify({ creditsCents: 80 }), time);
    expect(readCachedBalance(db, now)).toBeUndefined();
  }
  save(JSON.stringify({ creditsCents: 80 }), "2026-04-31 12:00:00");
  expect(readCachedBalance(db, Date.parse("2026-05-01T12:00:00Z"))).toBeUndefined();
});

it("handles missing, unreadable and malformed records", () => {
  expect(readCachedBalance(db, now)).toBeUndefined();
  for (const value of ["{", "null", "[]", '{"creditsCents":1e400}', '{"creditsCents":"1"}']) {
    save(value);
    expect(readCachedBalance(db, now)).toBeUndefined();
  }
  db.exec("DROP TABLE kv");
  expect(readCachedBalance(db, now)).toBeUndefined();
});

it("validates each amount separately; cached debt is not a credit reading", () => {
  save(JSON.stringify({ creditsCents: -1, usdcBalance: 8 }));
  expect(readCachedBalance(db, now)?.creditsCents).toBeUndefined();
  expect(readCachedBalance(db, now)?.usdcBalance).toBe(8);
  save(JSON.stringify({ creditsCents: 55, usdcBalance: -1 }));
  expect(readCachedBalance(db, now)?.creditsCents).toBe(55);
  expect(readCachedBalance(db, now)?.usdcBalance).toBeUndefined();
});
