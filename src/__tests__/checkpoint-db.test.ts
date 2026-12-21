import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { claim, decide, pending } from "../approvals/queue.js";
import { createBusiness, postEntry } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { installThrough, priorRequest } from "./schema-fixture.js";

const profile = { backend: "local" } as const;
let dir: string, live: string, copy: string;
let db: ReturnType<typeof createDatabase>;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "checkpoint db-"));
  live = path.join(dir, "state.db");
  copy = path.join(dir, "copy.db");
  db = createDatabase(live);
});
afterEach(() => {
  if (db.raw.open) db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("backs up committed WAL data, isolates later writes and requires fresh approval", async () => {
  const id = getOrCreateLocalIdentity(db);
  createBusiness(db.raw, "books");
  postEntry(db.raw, { kind: "income", category: "sales", entityId: "books", amountCents: 310, reference: "one" });
  const grant = claim(db.raw, "pay", "fixture", "{}");
  decide(db.raw, grant.id, "approve");
  claim(db.raw, "hire", "fixture", "{}");
  db.setKV("last", "before");
  expect(fs.statSync(live + "-wal").size).toBeGreaterThan(0);
  const owner = await checkpointDatabase(live, copy, profile);
  db.setKV("last", "after");
  expect(fs.existsSync(copy + "-wal")).toBe(false);
  expect(() => prepareRecoveredDatabase(copy, { ...owner, subject: "other" })).toThrow(/identity/);
  expect(prepareRecoveredDatabase(copy, owner)).toBe(2);
  expect(pending(db.raw)).toHaveLength(1);
  expect(claim(db.raw, "pay", "fixture", "{}").status).toBe("allowed");
  const recovered = createDatabase(copy, "all", "existing-local");
  try {
    expect(readLocalIdentity(recovered)).toEqual(id);
    expect(recovered.getKV("last")).toBe("before");
    expect(financialReport(recovered.raw, "books").bookCashCents).toBe(310);
    expect(pending(recovered.raw)).toEqual([]);
    expect(claim(recovered.raw, "pay", "fixture", "{}").status).toBe("pending");
  } finally { recovered.close(); }
});

it.each([13, 14, 15] as const)("upgrades only a staged v%i copy and retires its grants", async version => {
  const id = getOrCreateLocalIdentity(db);
  const source = path.join(dir, "previous.db");
  const old = new Database(source);
  try {
    installThrough(old, version);
    const insert = old.prepare("INSERT INTO identity(key,value) VALUES (?,?)");
    insert.run("localId", id.id);
    insert.run("localCreatedAt", id.createdAt);
    priorRequest(old, "one");
    priorRequest(old, "two");
    expect(decide(old, "two", "approve")).toBe(true);
    const owner = await checkpointDatabase(source, copy, profile);
    expect(prepareRecoveredDatabase(copy, owner)).toBe(2);
    expect(old.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(version);
    if (version < 15) expect(old.prepare("SELECT 1 FROM sqlite_schema WHERE name='opportunity_reviews'").get()).toBeUndefined();
    expect(old.prepare("SELECT 1 FROM sqlite_schema WHERE name='work_trials'").get()).toBeUndefined();
    expect(pending(old)).toHaveLength(1);
    const staged = new Database(copy, { readonly: true });
    try {
      expect(staged.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
      expect(staged.prepare("SELECT * FROM opportunity_reviews").all()).toEqual([]);
      expect(staged.prepare("SELECT * FROM work_trials").all()).toEqual([]);
      expect(staged.prepare("SELECT count(*) FROM approvals WHERE invalidated_by_restore_ms IS NOT NULL").pluck().get()).toBe(2);
      expect(pending(staged)).toEqual([]);
    } finally { staged.close(); }
  } finally { old.close(); }
});

it("still validates v14 retirement protection before migration", async () => {
  getOrCreateLocalIdentity(db);
  db.raw.exec(`DROP TABLE work_trials; DROP TABLE opportunity_reviews; DROP TABLE opportunity_observations;
    DELETE FROM schema_version WHERE version >= 15; DROP TRIGGER approvals_retired;`);
  await expect(checkpointDatabase(live, copy, profile)).rejects.toThrow(/approval protection/);
});

it("binds signed state to its existing public identity, with no signer or account lookup", async () => {
  const walletAddress = "0x" + "a".repeat(40);
  db.setIdentity("address", walletAddress);
  db.setIdentity("chainType", "evm");
  await expect(checkpointDatabase(live, copy, { backend: "conway", walletAddress: "fixture" })).rejects.toThrow(/match/);
  const target = path.join(dir, "other.db");
  const owner = await checkpointDatabase(live, target, { backend: "conway", walletAddress });
  expect(prepareRecoveredDatabase(target, owner)).toBe(0);
});

it.each([
  "DROP TABLE work_trials", "DROP TRIGGER trial_next", "DROP INDEX trial_verified",
  "DROP TRIGGER trial_no_update", "ALTER TABLE work_trials RENAME COLUMN archive TO obsolete",
  "DROP TABLE opportunity_observations", "DROP TABLE opportunity_reviews", "DROP TRIGGER review_next",
  "DROP TRIGGER observation_no_delete", "ALTER TABLE opportunity_reviews RENAME COLUMN based_on TO obsolete",
  "INSERT INTO schema_version (version) VALUES (999)", "DROP TABLE working_memory",
  "DELETE FROM identity WHERE key='localId'", "DROP TRIGGER approvals_retired",
  "DELETE FROM ledger_accounts WHERE entity_id='books' AND code='cash'",
])("rejects damaged or unsupported sources: %s", async sql => {
  getOrCreateLocalIdentity(db);
  createBusiness(db.raw, "books");
  db.raw.exec(sql);
  await expect(checkpointDatabase(live, copy, profile)).rejects.toThrow();
});

it("does not initialize missing state, follow links or replace a destination", async () => {
  const absent = path.join(dir, "absent");
  await expect(checkpointDatabase(absent, copy, profile)).rejects.toThrow();
  expect(fs.existsSync(absent)).toBe(false);
  fs.symlinkSync(live, absent);
  await expect(checkpointDatabase(absent, copy, profile)).rejects.toThrow();
  fs.writeFileSync(copy, "keep");
  await expect(checkpointDatabase(live, copy, profile)).rejects.toThrow();
  expect(fs.readFileSync(copy, "utf8")).toBe("keep");
});
