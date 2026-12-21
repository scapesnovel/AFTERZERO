import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applyMigrations, createDatabase } from "../state/database.js";
import { SCHEMA_VERSION } from "../state/schema.js";
import { pending } from "../approvals/queue.js";
import { installThrough, priorRequest } from "./schema-fixture.js";

let home: string, file: string;
let db: Database.Database;
const observation = "INSERT INTO opportunity_observations VALUES ('r000001','o0001','2024-02-29','services','totals','request',250)";
const review = `INSERT INTO opportunity_reviews VALUES ('services:report',1,'2024-03-01','${"a".repeat(64)}',
  '${"b".repeat(64)}','local','bounded','low',250,0,20,0,0)`;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "opportunity-schema-"));
  file = join(home, "state.db");
  db = new Database(file);
});
afterEach(() => {
  if (db.open) db.close();
  rmSync(home, { recursive: true, force: true });
});

it.each([0, 13, 14] as const)("opens a fresh or prior database (%i) twice without resetting history", version => {
  if (version) {
    installThrough(db, version);
    priorRequest(db, "one");
  }
  db.close();
  db = createDatabase(file).raw;
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
  expect(db.prepare("SELECT * FROM opportunity_reviews").all()).toEqual([]);
  db.exec(`${observation};${review};`);
  db.close();
  db = createDatabase(file).raw;
  expect(pending(db)).toHaveLength(version ? 1 : 0);
  expect(db.prepare("SELECT ref FROM opportunity_observations").pluck().all()).toEqual(["r000001"]);
  expect(db.prepare("SELECT sequence FROM opportunity_reviews").pluck().all()).toEqual([1]);
  expect(db.prepare("SELECT * FROM ledger_entries").all()).toEqual([]);
});

it("leaves version and existing data intact on migration failure", () => {
  installThrough(db, 14);
  db.exec("CREATE TABLE opportunity_reviews(old TEXT); INSERT INTO opportunity_reviews VALUES ('keep')");
  expect(() => applyMigrations(db)).toThrow(/opportunity_reviews/);
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(14);
  expect(db.prepare("SELECT old FROM opportunity_reviews").pluck().get()).toBe("keep");
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE name='opportunity_observations'").get()).toBeUndefined();
});

it("rejects a missing current guard rather than reseeding the history", () => {
  db.close();
  db = createDatabase(file).raw;
  db.exec("DROP TRIGGER observation_new");
  db.close();
  expect(() => createDatabase(file)).toThrow(/opportunity history/);
});

it("enforces append-only history including explicit replacements and skipped sequences", () => {
  db.close();
  db = createDatabase(file).raw;
  db.exec(`${observation};${review};`);
  for (const table of ["opportunity_observations", "opportunity_reviews"]) {
    expect(() => db.exec(`DELETE FROM ${table}`)).toThrow();
    expect(() => db.exec(`UPDATE ${table} SET day='2024-03-02'`)).toThrow();
    expect(() => db.exec(`INSERT OR REPLACE INTO ${table} SELECT * FROM ${table}`)).toThrow();
  }
  expect(() => db.exec(review.replace(",1,", ",3,"))).toThrow();
  db.exec(review.replace(",1,", ",2,"));
  expect(db.prepare("SELECT count(*) FROM opportunity_reviews").pluck().get()).toBe(2);
});

it("rejects unsupported codes, invalid days, unsafe amounts and inconsistent estimates in SQL", () => {
  db.close();
  db = createDatabase(file).raw;
  for (const statement of [observation.replace("r000001", "r123"), observation.replace("o0001", "person"),
    observation.replace("2024-02-29", "2023-02-29"), observation.replace("250", "1.5"),
    observation.replace("request", "idea"), observation.replace("totals", "other"),
    observation.replace("250", "-1"), review.replace("services", "other"), review.replace("local", "remote"),
    review.replace("20,0,0", "20,10,10"), review.replace("20,0,0", "20,0,9007199254740992"),
    review.replace("20,0,0", "0,0,0"), review.replace("a".repeat(64), "x".repeat(64))]) {
    expect(() => db.exec(statement)).toThrow();
  }
});
