import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createDatabase, applyMigrations, requireTrialSchema } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { installThrough } from "./schema-fixture.js";

let db: Database.Database, home: string, path: string;
const hash = "a".repeat(64);
const review = `INSERT INTO opportunity_reviews VALUES ('retail:cleanup',1,'2024-02-29','${hash}',
  '${hash}','local','bounded','low',4500,0,10,0,0)`;
const insert = `INSERT INTO work_trials VALUES (@attempt,@owner,'retail:cleanup',@review,@revision,
  'retail-lines-v1',@source,1,1,@outcome,@digest,@archive)`;
const failed = { owner: "01234567-1234-4567-8888-012345678901", attempt: 1, review: 1, source: hash,
  revision: hash, outcome: "processing_failed", digest: null, archive: null };
const archive = Buffer.concat([Buffer.from("PK\x03\x04"), Buffer.alloc(40)]);
const verified = { ...failed, outcome: "verified_for_review", digest: createHash("sha256").update(archive).digest("hex"), archive };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "trial-schema-"));
  path = join(home, "state.db");
  db = new Database(path);
  installThrough(db, 15);
  db.exec(review);
});
afterEach(() => {
  if (db.open) db.close();
  rmSync(home, { recursive: true, force: true });
});

it("upgrades a real v15 review without changing it and reopens without resetting history", () => {
  const original = db.prepare("SELECT * FROM opportunity_reviews").all();
  for (const before of [0, 1]) {
    db.close();
    db = createDatabase(path).raw;
    requireTrialSchema(db);
    expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
    expect(db.prepare("SELECT * FROM opportunity_reviews").all()).toEqual(original);
    expect(db.prepare("SELECT count(*) FROM work_trials").pluck().get()).toBe(before);
    if (!before) db.prepare(insert).run(failed);
  }
});

it("rolls back a late collision without a partial table or a version bump", () => {
  db.exec("CREATE INDEX trial_verified ON opportunity_reviews(day)");
  expect(() => applyMigrations(db)).toThrow();
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(15);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='work_trials'").get()).toBeUndefined();
});

it.each(["DROP TRIGGER trial_no_delete", "DROP INDEX trial_verified", "DROP TABLE work_trials"])(
  "will not silently reseed missing state: %s", sql => {
    applyMigrations(db);
    db.exec(sql);
    db.close();
    expect(() => createDatabase(path)).toThrow(/trial history/);
  });

it("protects existing attempts and one verified success, including replacement writes", () => {
  applyMigrations(db);
  db.prepare(insert).run(failed);
  db.prepare(insert).run({ ...verified, attempt: 2 });
  for (const replacement of [failed, { ...failed, attempt: 3 }, { ...verified, attempt: 3 }]) {
    expect(() => db.prepare(insert.replace("INSERT", "INSERT OR REPLACE")).run(replacement)).toThrow();
  }
  expect(() => db.exec("UPDATE work_trials SET elapsed_ms=10")).toThrow();
  expect(() => db.exec("DELETE FROM work_trials")).toThrow();
  expect(db.prepare("SELECT count(*) FROM work_trials").pluck().get()).toBe(2);
});

it("allows neither unbound, oversized or partial packages nor package data on a failure", () => {
  applyMigrations(db);
  db.pragma("foreign_keys=ON");
  for (const invalid of [{ ...verified, digest: null }, { ...verified, archive: null }, { ...verified, digest: "x" },
    { ...verified, archive: Buffer.alloc(32) }, { ...verified, archive: Buffer.concat([archive, Buffer.alloc(524288)]) },
    { ...verified, attempt: 2 }, { ...verified, review: 2 }, { ...failed, source: "x" },
    { ...failed, revision: "a".repeat(63) }, { ...failed, archive }, { ...failed, digest: hash }, { ...failed, outcome: "running" }]) {
    expect(() => db.prepare(insert).run(invalid)).toThrow();
  }
});

it("stops at 256 terminal attempts without eviction", () => {
  applyMigrations(db);
  const add = db.prepare(insert);
  db.transaction(() => {
    for (let i = 1; i <= 256; i++) add.run({ ...failed, attempt: i });
    expect(() => add.run({ ...failed, attempt: 257 })).toThrow();
  })();
  expect(db.prepare("SELECT count(*) FROM work_trials").pluck().get()).toBe(256);
});

it.each([true, false])("refuses a changed package on capture (%s) or restore", async capture => {
  db.close();
  const state = createDatabase(path);
  db = state.raw;
  const { id } = getOrCreateLocalIdentity(state);
  db.prepare(insert).run({ ...verified, owner: id, digest: capture ? hash : verified.digest });
  const stage = join(home, "copy.db");
  const backup = checkpointDatabase(path, stage, { backend: "local" });
  if (capture) await expect(backup).rejects.toThrow(/package mismatch/);
  else {
    const owner = await backup;
    const temp = new Database(stage);
    const trigger = temp.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='trial_no_update'").pluck().get()!;
    temp.exec(`DROP TRIGGER trial_no_update; UPDATE work_trials SET archive_sha256='${hash}'; ${trigger}`);
    temp.close();
    expect(() => prepareRecoveredDatabase(stage, owner)).toThrow(/package mismatch/);
  }
});
