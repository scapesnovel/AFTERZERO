import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createBusiness, postEntry, recordHold, releaseHold } from "../ledger/ledger.js";
import { createDatabase } from "../state/database.js";
import { readLocalSurvival, recordLocalSurvival } from "../survival/local.js";
import type { AutomatonDatabase } from "../types.js";

const now = Date.UTC(2026, 5, 1);
const ready = { servicesReady: true, freeCapacity: "available" } as const;
const capital = { kind: "capital", entityId: "parent", reference: "private-capital", amountCents: 34567 } as const;
let db: AutomatonDatabase;
let dir: string;
let id: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "az-observation-"));
  db = createDatabase(path.join(dir, "db"));
  id = getOrCreateLocalIdentity(db).id;
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (db.raw.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("uses only parent spendable cash, never business income, credits or restricted funds", () => {
  db.setKV("last_known_balance", "signed");
  createBusiness(db.raw, "shop");
  postEntry(db.raw, { ...capital, entityId: "shop" });
  expect(readLocalSurvival(db, id)).toBeUndefined();
  expect(recordLocalSurvival(db, id, ready).tier).toBe("bootstrap");
  postEntry(db.raw, capital);
  expect(recordLocalSurvival(db, id, ready).reason).toBe("no_recorded_burn");
  recordHold(db.raw, { ...capital, kind: "reserve" });
  expect(recordLocalSurvival(db, id, ready)).toEqual({ reason: "zero_available", tier: "bootstrap", observedAtMs: now });
  recordHold(db.raw, { ...capital, kind: "commitment", reference: "due", amountCents: 1 });
  expect(recordLocalSurvival(db, id, ready).reason).toBe("shortfall");
  releaseHold(db.raw, "parent", capital.reference);
  postEntry(db.raw, { ...capital, kind: "expense", category: "operations", reference: "cost", amountCents: 300 });
  expect(recordLocalSurvival(db, id, ready).tier).toBe("normal");
  expect(db.getKV("last_known_balance")).toBe("signed");
  expect(db.getKV(`local_survival:${id}`)).not.toMatch(/private|34567|shop|cash|cost|signed/);
  expect(db.getTurnCount()).toBe(0);
});

it("reads the report again after a hold and after burn leaves the window", () => {
  postEntry(db.raw, { ...capital, amountCents: 370 });
  postEntry(db.raw, { ...capital, kind: "expense", category: "inference", reference: "cost", amountCents: 300 });
  expect(recordLocalSurvival(db, id, ready).tier).toBe("normal");
  recordHold(db.raw, { ...capital, kind: "commitment", amountCents: 1 });
  expect(recordLocalSurvival(db, id, ready)).toMatchObject({ reason: "short_runway", retryAtMs: now + 120_000 });
  vi.mocked(Date.now).mockReturnValue(now + 30 * 86_400_000);
  expect(recordLocalSurvival(db, id, ready).reason).toBe("no_recorded_burn");
});

it("conserves on a broken book but reports service failure ahead of cash", () => {
  db.raw.exec("DROP VIEW ledger_postings");
  expect(recordLocalSurvival(db, id, ready)).toMatchObject({ tier: "conserve", reason: "book_unavailable" });
  expect(readLocalSurvival(db, id)?.retryAtMs).toBe(now + 120_000);
  expect(recordLocalSurvival(db, id, { ...ready, servicesReady: false }).reason).toBe("service_unavailable");
  expect(recordLocalSurvival(db, id, { ...ready, freeCapacity: "missing" }).reason).toBe("no_model");
  expect(readLocalSurvival(db, id)?.retryAtMs).toBeUndefined();
});

it("recovers the cooldown on reopen, scoped to this local identity", () => {
  const retryAtMs = now + 301_000;
  const result = recordLocalSurvival(db, id, { servicesReady: true, freeCapacity: "rate_limited", retryAtMs });
  db.close();
  db = createDatabase(path.join(dir, "db"));
  expect(readLocalSurvival(db, id)).toEqual(result);
  expect(result).toEqual({ reason: "rate_limited", tier: "waiting", observedAtMs: now, retryAtMs });
  expect(readLocalSurvival(db, "unrelated")).toBeUndefined();
  expect(db.getKV("current_tier")).toBeUndefined();
});

it.each([undefined, now - 1, now + 1000, NaN, Infinity])("sets a minimum delay for %s", (retryAtMs) => {
  recordLocalSurvival(db, id, { servicesReady: true, freeCapacity: "rate_limited", retryAtMs });
  expect(readLocalSurvival(db, id)?.retryAtMs).toBe(now + 60_000);
});

it("ignores malformed or impossible observations without exposing raw fields", () => {
  const key = `local_survival:${id}`;
  const valid = { reason: "no_model", observedAtMs: now };
  for (const value of [null, [], {}, { ...valid, reason: "constructor" }, { ...valid, reason: "__proto__" },
    { ...valid, reason: "shortfall", retryAtMs: now + 61_000 }, { ...valid, observedAtMs: now + 1 },
    { ...valid, reason: "rate_limited" }, { ...valid, retryAtMs: "later" }, { ...valid, text: "x".repeat(500) }]) {
    db.setKV(key, JSON.stringify(value));
    expect(readLocalSurvival(db, id)).toBeUndefined();
  }
  db.setKV(key, "invalid");
  expect(readLocalSurvival(db, id)).toBeUndefined();
  db.setKV(key, JSON.stringify({ ...valid, tier: "normal", private: "hidden" }));
  expect(readLocalSurvival(db, id)).toEqual({ ...valid, tier: "waiting" });
});

it("refuses a silently ignored status write", () => {
  db.raw.exec("CREATE TRIGGER ignore_status BEFORE INSERT ON kv BEGIN SELECT RAISE(IGNORE); END;");
  expect(() => recordLocalSurvival(db, id, ready)).toThrow(/not saved/);
  expect(readLocalSurvival(db, id)).toBeUndefined();
});
