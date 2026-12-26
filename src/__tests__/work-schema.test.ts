import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applyMigrations, createDatabase, requireWorkSchema } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { MIGRATION_V20, MIGRATION_V21, MIGRATION_V22, SCHEMA_VERSION } from "../state/schema.js";
import { installThrough } from "./schema-fixture.js";

type Row = Record<string, string | number | null>;
const hash = "a".repeat(64);
const owner = "01234567-1234-4567-8888-012345678901";
const request: Row = {
  ref: "r000001", revision: 1, owner, received_ms: 10, kind: "synthetic", source: "o0001",
  source_ref_sha256: hash, evidence: "funded", terms_sha256: hash, observed: "2024-02-29T12:00Z",
  skill: "retail", scope: "match", task_sha256: hash, input_sha256: null, rights: "clear",
  ai: "allowed", access: "ready", due: "open", minutes: 1, max_minutes: 1, gross_cents: 0,
  fee_bps: 0, fees_cents: 0, minimum_cents: 0, delay_minutes: 0, payout: "verified",
  upfront_cents: 0, balance_cents: 0, digest: hash,
};
const event: Row = { ref: "r000001", sequence: 1, revision: 1, state: "received",
  reasons: null, at_ms: 10, link_sha256: null, digest: hash };
let home: string, file: string, db: Database.Database;
function put(table: string, row: Row, verb = "INSERT"): void {
  const columns = Object.keys(row);
  db.prepare(`${verb} INTO ${table} (${columns.join(",")}) VALUES (${columns.map(c => `@${c}`).join(",")})`).run(row);
}
function req(changes: Row = {}): void { put("work_requests", { ...request, ...changes }); }
function step(changes: Row = {}): void { put("work_events", { ...event, ...changes }); }
function identity(): void {
  db.prepare("INSERT INTO identity(key,value) VALUES ('localId',?),('localCreatedAt',?)")
    .run(owner, "2024-01-01T00:00:00.000Z");
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "work-schema-"));
  file = join(home, "state.db");
  db = new Database(file);
  // Version 22 as shipped, not the newest one, so that a later version may replace a guard without touching these tests.
  installThrough(db, 19);
  for (const [version, sql] of [[20, MIGRATION_V20], [21, MIGRATION_V21], [22, MIGRATION_V22]] as const) {
    db.exec(sql);
    db.prepare("INSERT INTO schema_version(version) VALUES (?)").run(version);
  }
  db.pragma("foreign_keys=ON");
});
afterEach(() => {
  if (db.open) db.close();
  rmSync(home, { recursive: true, force: true });
});

it("creates a fresh database and reopens its empty work history", () => {
  db.close();
  const fresh = join(home, "fresh.db");
  const state = createDatabase(fresh);
  db = state.raw;
  identity();
  requireWorkSchema(db);
  expect(db.prepare("SELECT count(*) FROM work_requests").pluck().get()).toBe(0);
  db.close();
  db = createDatabase(fresh).raw;
  requireWorkSchema(db);
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
});

function rows(): Record<string, unknown[]> {
  const tables = db.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_version' ORDER BY name").pluck().all();
  return Object.fromEntries(tables.map(table => [table, db.prepare(`SELECT * FROM "${table}"`).all()]));
}
it.each([11, 13, 14, 15, 16, 17, 18, 19, 20, 21] as const)(
  "preserves every existing row from v%s through upgrade and reopen", version => {
    db.close();
    rmSync(file, { force: true });
    db = new Database(file);
    installThrough(db, version > 19 ? 19 : version as 11 | 13 | 14 | 15 | 16 | 17 | 18 | 19);
    if (version >= 20) { db.exec(MIGRATION_V20); db.exec("INSERT INTO schema_version(version) VALUES (20)"); }
    if (version >= 21) { db.exec(MIGRATION_V21); db.exec("INSERT INTO schema_version(version) VALUES (21)"); }
    identity();
    db.exec("INSERT INTO kv(key,value) VALUES ('upgrade-proof','kept')");
    if (version >= 15) db.exec(`INSERT INTO opportunity_reviews VALUES ('retail:cleanup',1,'2024-02-29','${hash}','${hash}','local','bounded','low',4500,0,10,0,0)`);
    const before = rows();
    const versions = db.prepare("SELECT * FROM schema_version").all();
    for (let n = 0; n < 2; n++) {
      db.close();
      db = createDatabase(file).raw;
      requireWorkSchema(db);
      const after = rows();
      for (const [table, original] of Object.entries(before)) expect(after[table], table).toEqual(original);
      expect(db.prepare("SELECT * FROM schema_version WHERE version <= ?").all(version)).toEqual(versions);
    }
  });

it("rolls a failed v22 upgrade back without changing the old database", () => {
  db.close(); rmSync(file, { force: true }); db = new Database(file);
  installThrough(db, 19);
  db.exec(MIGRATION_V20); db.exec(MIGRATION_V21);
  db.exec("INSERT INTO schema_version(version) VALUES (20),(21)");
  identity();
  db.exec("CREATE INDEX work_request_demand ON kv(key)");
  const before = rows();
  const schema = db.prepare("SELECT * FROM sqlite_schema ORDER BY name").all();
  const versions = db.prepare("SELECT * FROM schema_version").all();
  expect(() => applyMigrations(db)).toThrow();
  expect(rows()).toEqual(before);
  expect(db.prepare("SELECT * FROM sqlite_schema ORDER BY name").all()).toEqual(schema);
  expect(db.prepare("SELECT * FROM schema_version").all()).toEqual(versions);
});

// CHECKs are exercised independently of sequencing guards, so neither can mask the other.
type Limit = [string, (string | number | null)[], (string | number | null)[]];
const requestLimits: Limit[] = [
  ["ref", ["r000000", "r999999"], ["r00001", "r0000001", "x000001"]],
  ["revision", [1, Number.MAX_SAFE_INTEGER], [0, Number.MAX_SAFE_INTEGER + 1]],
  ["owner", [owner], ["x".repeat(35), "x".repeat(37), "é".repeat(36)]],
  ["received_ms", [1, 8640000000000000], [0, 8640000000000001]],
  ["kind", ["synthetic", "real"], ["", "other"]],
  ["source", ["o0000", "o9999"], ["o000", "o00000", "x0000", "o00a0"]],
  ["evidence", ["funded", "terms", "request", "lead", "closed", "unknown"], ["", "other"]],
  ["observed", ["unknown", "1000-01-01T00:00Z", "9999-12-31T23:59Z"], ["", "0000-01-01T00:00Z", "2024-13-01T00:00Z", "2024-01-01T24:60Z", "2024-01-01T00:00:00Z"]],
  ["skill", ["a", "a".repeat(16)], ["", "a".repeat(17), "A", "a_", "é"]],
  ["scope", ["match", "broader", "unclear", "unknown"], ["", "other"]],
  ["rights", ["clear", "denied", "unknown"], ["", "other"]],
  ["ai", ["allowed", "denied", "unknown"], ["", "other"]],
  ["access", ["ready", "blocked", "unknown"], ["", "other"]],
  ["due", ["open", "unknown", "1000-01-01T00:00Z", "9999-12-31T23:59Z"], ["", "0000-01-01T00:00Z", "2024-13-01T00:00Z", "2024-01-01T24:60Z", "2024-01-01T00:00:00Z"]],
  ["payout", ["verified", "blocked", "unknown"], ["", "other"]],
  ...["minutes", "max_minutes"].map((c): Limit => [c, [null, 1, 525600], [0, 525601]]),
  ...["gross_cents", "fees_cents", "minimum_cents", "upfront_cents", "balance_cents"]
    .map((c): Limit => [c, [null, 0, 999999999], [-1, 1000000000]]),
  ["fee_bps", [null, 0, 10000], [-1, 10001]],
  ["delay_minutes", [null, 0, 525600], [-1, 525601]],
  ...["source_ref_sha256", "terms_sha256", "task_sha256", "input_sha256", "digest"].map((c): Limit =>
    [c, [...(c === "digest" || c === "source_ref_sha256" ? [] : [null]), "0".repeat(64), "f".repeat(64)],
      ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), "é".repeat(64)]]),
];
const eventLimits: Limit[] = [
  ["sequence", [1, Number.MAX_SAFE_INTEGER], [0, Number.MAX_SAFE_INTEGER + 1]],
  ["state", ["a", "a".repeat(32), "ready_"], ["", "a".repeat(33), "Ready", "ready1", "é"]],
  ["reasons", [null, "a", "a".repeat(512), "a,b"], ["", "a".repeat(513), "A", "a1", ",a", "a,", "a,,b", "é"]],
  ["at_ms", [1, 8640000000000000], [0, 8640000000000001]],
  ...["link_sha256", "digest"].map((c): Limit => [c, [...(c === "link_sha256" ? [null] : []), "0".repeat(64), "f".repeat(64)],
    ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), "é".repeat(64)]]),
];
for (const [table, base, limits] of [
  ["work_requests", request, requestLimits], ["work_events", event, eventLimits],
] as const) {
  it.each(limits)(`${table}.%s accepts both edges and refuses values beyond them`, (column, good, bad) => {
    db.pragma("foreign_keys=OFF");
    db.exec(`DROP TRIGGER ${table === "work_requests" ? "work_request_next" : "work_event_next"}`);
    // Every insert is rolled back, including successful boundary writes.
    for (const value of good) {
      db.exec("SAVEPOINT boundary");
      try { expect(() => put(table, { ...base, [column]: value }), `${column}=${value}`).not.toThrow(); }
      finally { db.exec("ROLLBACK TO boundary; RELEASE boundary"); }
    }
    for (const value of bad) expect(() => put(table, { ...base, [column]: value }), `${column}=${value}`).toThrow();
  });
}

it("refuses updates, deletes, replacement and upsert of either immutable history", () => {
  req();
  for (const [table, row, conflict] of [["work_requests", request, "ref,revision"], ["work_events", event, "ref,sequence"]] as const) {
    if (table === "work_events") step();
    const before = db.prepare(`SELECT * FROM ${table}`).all();
    expect(() => db.exec(`UPDATE ${table} SET digest='${"b".repeat(64)}'`)).toThrow();
    expect(() => db.exec(`DELETE FROM ${table}`)).toThrow();
    expect(() => put(table, row, "INSERT OR REPLACE")).toThrow();
    const columns = Object.keys(row);
    expect(() => db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${columns.map(c => `@${c}`)}) ON CONFLICT(${conflict}) DO UPDATE SET digest=excluded.digest`).run(row)).toThrow();
    expect(db.prepare(`SELECT * FROM ${table}`).all()).toEqual(before);
  }
});

it("refuses gaps, changed ownership or source, backwards time and stale revisions", () => {
  expect(() => req({ ref: "r000002" })).toThrow();
  expect(() => req({ revision: 2 })).toThrow();
  req(); step();
  for (const change of [{ revision: 3 }, { revision: 2, owner: "x".repeat(36) },
    { revision: 2, kind: "real" }, { revision: 2, source: "o0002" },
    { revision: 2, source_ref_sha256: "b".repeat(64) }, { revision: 2, received_ms: 9 }] as Row[]) {
    expect(() => req(change)).toThrow();
  }
  expect(() => req({ ref: "r000002" })).toThrow(); // same source request under a new ref
  for (const change of [{ sequence: 3 }, { sequence: 2, revision: 2 }, { sequence: 2, at_ms: 9 },
    { sequence: 2, link_sha256: hash }, { sequence: 2, state: "received" }] as Row[]) expect(() => step(change)).toThrow();
  req({ revision: 2, received_ms: 11 });
  expect(() => step({ sequence: 2, state: "ready" })).toThrow();
  expect(() => step({ sequence: 2, revision: 2, at_ms: 10 })).toThrow();
  step({ sequence: 2, revision: 2, at_ms: 11 });
  expect(() => step({ sequence: 3, state: "ready", at_ms: 11 })).toThrow();
  req({ ref: "r000002", source_ref_sha256: "b".repeat(64) });
  step({ ref: "r000002" });
});

it("reopens every stored request and event without changing either history", () => {
  identity(); req(); step();
  req({ revision: 2, input_sha256: hash });
  step({ sequence: 2, revision: 2 });
  step({ sequence: 3, revision: 2, state: "held", reasons: "unknown" });
  const before = rows();
  db.close(); db = createDatabase(file).raw;
  const after = rows(); // A later version may add tables. Every table and row from before stays the same.
  for (const [table, original] of Object.entries(before)) expect(after[table], table).toEqual(original);
});

it("refuses an event with no request and refuses skipping a revision's received step", () => {
  expect(() => step()).toThrow();
  req();
  expect(() => req({ revision: 2 })).toThrow();
  step(); req({ revision: 2 });
  expect(() => step({ sequence: 2, revision: 2, state: "ready" })).toThrow();
  expect(() => step({ sequence: 2 })).toThrow(); // it is no longer the newest revision
});

for (const from of ["received", "ready", "held", "excluded"]) {
  for (const to of ["received", "ready", "held", "excluded", "accepted", "running", "verified", "delivered", "paid"]) {
    it(`permits exactly the planned step ${from} -> ${to}`, () => {
      req(); step();
      let sequence = 2;
      if (from !== "received") {
        step({ sequence: sequence++, state: from, reasons: from === "ready" ? null : "unknown" });
      }
      const allowed = from !== "excluded" && ["ready", "held", "excluded"].includes(to) && !(from === "ready" && to === "ready");
      const write = () => step({ sequence, state: to, reasons: to === "held" || to === "excluded" ? "changed" : null });
      if (allowed) expect(write).not.toThrow(); else expect(write).toThrow();
    });
  }
}
it("refuses missing or extra reasons, repeated holds, and a step before received", () => {
  req();
  expect(() => step({ state: "ready" })).toThrow();
  expect(() => step({ reasons: "unknown" })).toThrow();
  step();
  expect(() => step({ sequence: 2, state: "held" })).toThrow();
  expect(() => step({ sequence: 2, state: "excluded" })).toThrow();
  expect(() => step({ sequence: 2, state: "ready", reasons: "unknown" })).toThrow();
  step({ sequence: 2, state: "held", reasons: "unknown", at_ms: 11 });
  expect(() => step({ sequence: 3, state: "held", reasons: "unknown", at_ms: 11 })).toThrow();
  expect(() => step({ sequence: 3, state: "ready", at_ms: 10 })).toThrow();
});

it("retains all 10000 requests and all 256 revisions and refuses either overflow", () => {
  db.transaction(() => {
    for (let n = 1; n <= 10000; n++) {
      req({ ref: `r${String(n).padStart(6, "0")}`, source_ref_sha256: n.toString(16).padStart(64, "0") });
    }
    expect(() => req({ ref: "r010001", source_ref_sha256: "f".repeat(64) })).toThrow();
    step();
    for (let revision = 2; revision <= 256; revision++) {
      req({ revision, source_ref_sha256: "1".padStart(64, "0") });
      step({ revision, sequence: revision });
    }
    expect(() => req({ revision: 257, source_ref_sha256: "1".padStart(64, "0") })).toThrow();
  })();
  expect(db.prepare("SELECT count(DISTINCT ref) FROM work_requests").pluck().get()).toBe(10000);
  expect(db.prepare("SELECT count(*) FROM work_requests WHERE ref='r000001'").pluck().get()).toBe(256);
});

const objects = [...MIGRATION_V22.matchAll(/CREATE (TABLE|(?:UNIQUE )?INDEX|TRIGGER) (\w+)/g)]
  .map(([, type, name]) => ({ type: type.replace("UNIQUE ", ""), name }));
const columns = Object.entries({ work_requests: request, work_events: event })
  .flatMap(([table, row]) => Object.keys(row).map(column => ({ table, column })));
it.each(objects)("refuses altered SQL under the original name $name on open, backup and restore", async object => {
  identity();
  const expected = await checkpointDatabase(file, join(home, "good.db"), { backend: "local" });
  const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(object.name)!;
  db.unsafeMode(true);
  db.pragma("writable_schema=ON");
  db.prepare("UPDATE sqlite_schema SET sql=? WHERE name=?").run(sql.replace("CREATE ", "CREATE /* changed */ "), object.name);
  db.pragma("writable_schema=OFF");
  db.unsafeMode(false);
  db.close(); db = new Database(file);
  await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
  db.close();
  expect(() => createDatabase(file)).toThrow();
  expect(() => prepareRecoveredDatabase(file, expected)).toThrow();
});
it.each(["CREATE INDEX extra_work_index ON work_requests(digest)",
  "CREATE TRIGGER extra_work_guard BEFORE INSERT ON work_events BEGIN SELECT 1; END"])(
  "refuses unrecognized protection on open, backup and restore: %s", async sql => {
    identity();
    const expected = await checkpointDatabase(file, join(home, "good.db"), { backend: "local" });
    db.exec(sql);
    await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
    db.close();
    expect(() => createDatabase(file)).toThrow();
    expect(() => prepareRecoveredDatabase(file, expected)).toThrow();
  });
for (const mode of ["missing", "renamed"] as const) {
  for (const object of objects) {
    it(`refuses a ${mode} ${object.name} on open, backup and restore`, async () => {
      identity();
      const good = join(home, "good.db");
      const expected = await checkpointDatabase(file, good, { backend: "local" });
      if (mode === "missing") db.exec(`DROP ${object.type} ${object.name}`);
      else if (object.type === "TABLE") db.exec(`ALTER TABLE ${object.name} RENAME TO renamed_part`);
      else {
        const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(object.name)!;
        db.exec(`DROP ${object.type} ${object.name}; ${sql.replace(object.name, "renamed_part")}`);
      }
      await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
      db.close();
      expect(() => createDatabase(file)).toThrow();
      expect(() => prepareRecoveredDatabase(file, expected)).toThrow();
    });
  }
  for (const { table, column } of columns) {
    it(`refuses a ${mode} ${table}.${column} on open, backup and restore`, async () => {
      identity();
      const expected = await checkpointDatabase(file, join(home, "good.db"), { backend: "local" });
      if (mode === "renamed") db.exec(`ALTER TABLE ${table} RENAME COLUMN ${column} TO renamed_column`);
      else {
        // Remove the definition itself, not just its name. Keep all named guards
        // and indexes: SQLite or our schema check must refuse this damaged file.
        db.unsafeMode(true);
        db.pragma("writable_schema=ON");
        const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(table)!;
        const start = sql.indexOf("("), end = sql.lastIndexOf(")");
        const definitions: string[] = [];
        let depth = 0, previous = start + 1;
        for (let i = start + 1; i < end; i++) {
          if (sql[i] === "(") depth++;
          if (sql[i] === ")") depth--;
          if (sql[i] === "," && depth === 0) {
            definitions.push(sql.slice(previous, i)); previous = i + 1;
          }
        }
        definitions.push(sql.slice(previous, end));
        const remaining = definitions.filter(part => !new RegExp(`\\b${column}\\b`).test(part));
        db.prepare("UPDATE sqlite_schema SET sql=? WHERE name=?")
          .run(sql.slice(0, start + 1) + remaining.join(",") + sql.slice(end), table);
        db.pragma("writable_schema=OFF");
        db.unsafeMode(false);
        db.close(); db = new Database(file);
      }
      await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
      db.close();
      expect(() => createDatabase(file)).toThrow();
      expect(() => prepareRecoveredDatabase(file, expected)).toThrow();
    });
  }
}
