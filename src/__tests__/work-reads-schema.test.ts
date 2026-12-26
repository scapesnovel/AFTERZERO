import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applyMigrations, createDatabase, requireWorkReadsSchema } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { MIGRATION_V20, MIGRATION_V21, MIGRATION_V22, MIGRATION_V23, SCHEMA_VERSION } from "../state/schema.js";
import { installThrough, priorRequest } from "./schema-fixture.js";

type Row = Record<string, string | number | null>;
const owner = "01234567-1234-4567-8888-012345678901", hash = "a".repeat(64);
const base: Row = { sequence: 1, owner, state: "started", source: "o0001", place_sha256: hash, rules_sha256: hash,
  started: null, reason: null, at_ms: 1, next_ms: 900001, failures: 0, pages: 0, listed: 0, created: 0, revised: 0,
  unchanged: 0, skipped: 0, unreadable: 0, stuck: 0, postponed: 0, digest: hash };
const restore: Row = { ...base, state: "restored", source: null, place_sha256: null, rules_sha256: null, next_ms: null };
let home: string, file: string, db: Database.Database;
function put(change: Row = {}, verb = "INSERT"): void {
  const row = { ...base, ...change }, names = Object.keys(row);
  db.prepare(`${verb} INTO work_reads (${names.join(",")}) VALUES (${names.map(n => `@${n}`).join(",")})`).run(row);
}
function identity(): void {
  db.prepare("INSERT INTO identity(key,value) VALUES ('localId',?),('localCreatedAt',?)").run(owner, "2024-01-01T00:00:00.000Z");
}
function through(version: number): void {
  installThrough(db, Math.min(version, 19) as Parameters<typeof installThrough>[1]);
  for (const [v, sql] of [[20, MIGRATION_V20], [21, MIGRATION_V21], [22, MIGRATION_V22]] as const) {
    if (version >= v) { db.exec(sql); db.prepare("INSERT INTO schema_version(version) VALUES (?)").run(v); }
  }
}
function rows(): Record<string, unknown[]> {
  const names = db.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all();
  return Object.fromEntries(names.map(n => [n, db.prepare(`SELECT * FROM "${n}"`).all()]));
}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "reads-schema-")); file = join(home, "state.db");
  db = createDatabase(file).raw;
});
afterEach(() => { if (db.open) db.close(); rmSync(home, { recursive: true, force: true }); });

it("creates a fresh log and preserves its rows on reopen", () => {
  identity(); put(); const before = rows();
  db.close(); db = createDatabase(file).raw;
  requireWorkReadsSchema(db);
  for (const [name, original] of Object.entries(before)) expect(rows()[name], name).toEqual(original);
  expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
});
it.each([11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22])("upgrades v%s and reopens without changing any old row", version => {
  db.close(); rmSync(file, { force: true }); db = new Database(file); through(version); identity();
  db.exec("INSERT INTO kv(key,value) VALUES ('old-value','keep')");
  if (version >= 13) priorRequest(db, "old-approval");
  if (version >= 22) {
    db.exec(`INSERT INTO work_requests VALUES ('r000001',1,'${owner}',10,'synthetic','o0001','${hash}','terms','${hash}',
      '2024-02-29T12:00Z','cleanup','match','${hash}',NULL,'clear','allowed','ready','open',1,1,1000,0,0,0,0,'verified',0,0,'${hash}');
      INSERT INTO work_events VALUES ('r000001',1,1,'received',NULL,10,NULL,'${hash}');
      INSERT INTO work_events VALUES ('r000001',2,1,'held','unknown',11,NULL,'${hash}');`);
  }
  const before = rows();
  for (let n = 0; n < 2; n++) {
    db.close(); db = createDatabase(file).raw; requireWorkReadsSchema(db);
    const after = rows();
    for (const [name, original] of Object.entries(before)) {
      if (name === "schema_version") expect(db.prepare("SELECT * FROM schema_version WHERE version <= ?").all(version)).toEqual(original);
      // Historical migrations may add a column, but neither change an old field nor add/drop an old row.
      else expect(after[name], name).toMatchObject(original);
    }
  }
});
it("rolls back a failed v23 migration including schema, versions and data", () => {
  db.close(); rmSync(file, { force: true }); db = new Database(file); through(22); identity();
  priorRequest(db, "kept"); db.exec("CREATE INDEX work_read_source ON kv(key)");
  const before = rows(), schema = db.prepare("SELECT * FROM sqlite_schema ORDER BY name").all();
  expect(() => applyMigrations(db)).toThrow();
  expect(rows()).toEqual(before);
  expect(db.prepare("SELECT * FROM sqlite_schema ORDER BY name").all()).toEqual(schema);
});

type Limit = readonly [string, readonly (string | number | null)[], readonly (string | number | null)[]];
const safe = Number.MAX_SAFE_INTEGER, dateMax = 8640000000000000;
const limits: Limit[] = [
  ["sequence", [1, safe, null], [0, safe + 1, 1.5]],
  ["owner", [owner, "x".repeat(36)], ["x".repeat(35), "x".repeat(37), "é".repeat(36), null]],
  ...(["state", "reason"] as const).map(n => [n, ["a", "_".repeat(32), ...(n === "reason" ? [null] : [])],
    ["", "a".repeat(33), "A", "a1", "é", ...(n === "state" ? [null] : [])]] as Limit),
  ["source", [null, "o0000", "o9999"], ["o000", "o00000", "x0000", "o00a0"]],
  ...(["place_sha256", "rules_sha256", "digest"] as const).map(n => [n,
    ["0".repeat(64), "f".repeat(64), ...(n !== "digest" ? [null] : [])],
    ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64), "é".repeat(64), ...(n === "digest" ? [null] : [])]] as Limit),
  ["started", [null, 1, safe], [0, safe + 1, 1.5]],
  ...(["at_ms", "next_ms"] as const).map(n => [n, [1, dateMax, ...(n === "next_ms" ? [null] : [])],
    [0, dateMax + 1, 1.5, ...(n === "at_ms" ? [null] : [])]] as Limit),
  ...(["failures", "pages", "listed", "created", "revised", "unchanged", "skipped", "unreadable", "stuck", "postponed"] as const)
    .map(n => [n, [0, safe], [-1, safe + 1, 0.5, null]] as Limit),
];
// Isolate CHECKs from the sequencing guard; otherwise an unrelated guard could hide a missing CHECK.
it.each(limits)("checks both sides of %s directly in SQL", (field, good, bad) => {
  db.exec("DROP TRIGGER work_read_next");
  for (const value of good) {
    db.exec("SAVEPOINT trial"); put({ [field]: value }); db.exec("ROLLBACK TO trial; RELEASE trial");
  }
  for (const value of bad) expect(() => put({ [field]: value }), `${field}=${value}`).toThrow();
});
it("refuses update, delete, replace, gap and a changed owner", () => {
  put();
  for (const sql of ["UPDATE work_reads SET at_ms=2", "DELETE FROM work_reads"]) expect(() => db.exec(sql)).toThrow();
  expect(() => put({}, "INSERT OR REPLACE")).toThrow();
  expect(() => put({ ...restore, sequence: 3 })).toThrow();
  expect(() => put({ ...restore, sequence: 2, owner: "x".repeat(36) })).toThrow();
  expect(db.prepare("SELECT count(*) FROM work_reads").pluck().get()).toBe(1);
});
it("refuses wrong ordering, conflicting places, an end without its start, repeated ends and wrong sums", () => {
  const end = { state: "ended", started: 1 };
  expect(() => put(end)).toThrow(); put();
  const changes: Row[] = [
    { sequence: 2, at_ms: 900001, next_ms: 1800001, place_sha256: "b".repeat(64) },
    { sequence: 2, source: "o0002" },
    { sequence: 2, at_ms: 900000, next_ms: 1800001 },
    { sequence: 2, ...end, at_ms: 0 },
    { sequence: 2, ...end, started: 2 },
    { sequence: 2, ...end, rules_sha256: "b".repeat(64) },
    { sequence: 2, ...end, listed: 1 },
    { sequence: 2, ...end, next_ms: 900000 },
  ];
  for (const change of changes) expect(() => put(change)).toThrow();
  put({ sequence: 2, ...end });
  expect(() => put({ sequence: 3, ...end })).toThrow();
});
it("refuses finishing a read superseded by a newer read or restore", () => {
  put(); put({ sequence: 2, at_ms: 900001, next_ms: 1800001 });
  expect(() => put({ sequence: 3, state: "ended", started: 1, at_ms: 900001 })).toThrow();
  put({ ...restore, sequence: 3, at_ms: 900001 });
  expect(() => put({ sequence: 4, state: "ended", started: 2, at_ms: 900001, next_ms: 1800001 })).toThrow();
});
it("refuses unknown end reasons and proves every reason's failure transition directly in SQL", () => {
  expect(() => put({ failures: 1 })).toThrow();
  put(); put({ sequence: 2, state: "ended", started: 1, reason: "broken", failures: 1 });
  expect(() => put({ sequence: 3, at_ms: 900001, next_ms: 1800001, failures: 0 })).toThrow();
  put({ sequence: 3, at_ms: 900001, next_ms: 1800001, failures: 1 });
  const clear = [null, "page_limit", "day_limit", "places_full"];
  const keep = ["stopped", "rules", "clock"];
  const more = ["unreachable", "timeout", "lost_reply", "too_large", "redirect", "wait", "refused", "broken", "repeated_cursor"];
  for (const [reasons, failures] of [[clear, 0], [keep, 1], [more, 2]] as const) {
    for (const reason of reasons) {
      const end = { sequence: 4, state: "ended", started: 3, reason, at_ms: 900001, next_ms: 1800001, failures };
      db.exec("SAVEPOINT trial"); put(end); db.exec("ROLLBACK TO trial; RELEASE trial");
      for (const wrong of [failures - 1, failures + 1]) expect(() => put({ ...end, failures: wrong })).toThrow();
    }
  }
  expect(() => put({ sequence: 4, state: "ended", started: 3, reason: "unknown", at_ms: 900001, next_ms: 1800001, failures: 2 })).toThrow();
});
it("allows start row 99000 but not 99001, and final row 100000 but not 100001", () => {
  const names = Object.keys(restore), values = names.map(n => n === "sequence" ? "n" : `@${n}`);
  db.prepare(`WITH RECURSIVE n(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM n WHERE n<98999)
    INSERT INTO work_reads (${names}) SELECT ${values} FROM n`).run(restore);
  put({ sequence: 99000 }); // Exact last allowed start.
  expect(() => put({ sequence: 99001, source: "o0002", place_sha256: "b".repeat(64) })).toThrow();
  db.prepare(`WITH RECURSIVE n(n) AS (VALUES(99001) UNION ALL SELECT n+1 FROM n WHERE n<100000)
    INSERT INTO work_reads (${names}) SELECT ${values} FROM n`).run(restore);
  expect(() => put({ ...restore, sequence: 100001 })).toThrow();
  expect(db.prepare("SELECT max(sequence) FROM work_reads").pluck().get()).toBe(100000);
});

const objects = [["TABLE", "work_reads"], ["INDEX", "work_read_source"], ["INDEX", "work_read_place"], ["INDEX", "work_request_task"],
  ["TRIGGER", "work_read_next"], ["TRIGGER", "work_read_no_update"], ["TRIGGER", "work_read_no_delete"]] as const;
for (const mode of ["missing", "altered"] as const) {
  it.each(objects)(`refuses ${mode} %s %s on open, backup and restore`, async (type, name) => {
    identity();
    const expected = await checkpointDatabase(file, join(home, "good.db"), { backend: "local" });
    if (mode === "missing") db.exec(`DROP ${type} ${name}`);
    else if (type === "TABLE") {
      db.unsafeMode(true); db.pragma("writable_schema=ON");
      db.prepare("UPDATE sqlite_schema SET sql=replace(sql,'sequence BETWEEN 1','sequence BETWEEN 0') WHERE name=?").run(name);
      db.pragma("writable_schema=OFF"); db.unsafeMode(false); db.close(); db = new Database(file);
    } else {
      db.exec(`DROP ${type} ${name}`);
      db.exec(type === "INDEX" ? `CREATE INDEX ${name} ON ${name === "work_request_task" ? "work_requests" : "work_reads"}(owner)` :
        `CREATE TRIGGER ${name} BEFORE INSERT ON work_reads BEGIN SELECT 1; END`);
    }
    await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
    db.close();
    expect(() => createDatabase(file)).toThrow();
    expect(() => prepareRecoveredDatabase(file, expected)).toThrow();
  });
}

it("keeps the v23 definition available for independent historical fixtures", () => {
  const old = new Database(":memory:");
  try {
    installThrough(old, 19); old.exec(MIGRATION_V20 + MIGRATION_V21 + MIGRATION_V22 + MIGRATION_V23);
    requireWorkReadsSchema(old);
  } finally { old.close(); }
});
