/** Each representation CHECK and independent insert clause is exercised directly, without another guard masking it. */
import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { MIGRATION_V24 } from "../state/schema.js";

const hash = "a".repeat(64), other = "b".repeat(64), owner = "12345678-1234-4234-8234-123456789abc";
const epoch = { sequence: 1, epoch: hash, at_ms: 1, digest: hash };
const command = { sequence: 1, owner, epoch: hash, turn_id: "01JGBJ7K00AAAAAAAAAAAAAAAA", call_sha256: hash,
  kind: 3, source: null, ref: null, revision: null, last_step: null, at_ms: 1, digest: hash };
const result = { sequence: 1, command: 1, epoch: hash, code: 1, ref: null, outcome_sha256: null,
  outcome_digest: null, total: 0, accepted: 0, held: 0, deferred: 0, at_ms: 1, digest: hash };
type Row = Record<string, unknown>;
function write(db: Database.Database, table: string, row: Row, replace = false): void {
  const fields = Object.keys(row);
  db.prepare(`INSERT ${replace ? "OR REPLACE " : ""}INTO work_${table}s (${fields.join(",")})
    VALUES (${fields.map(() => "?").join(",")})`).run(...fields.map(key => row[key]));
}
function setup() {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE identity(key TEXT PRIMARY KEY,value TEXT);"); db.prepare("INSERT INTO identity VALUES ('localId',?)").run(owner);
  db.exec(MIGRATION_V24); db.pragma("recursive_triggers=OFF"); return db;
}
function withoutNext(db: Database.Database, table: string, action: () => void): void {
  const name = `work_${table}_next`;
  const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(name)!;
  db.exec(`DROP TRIGGER ${name}`); action(); db.exec(sql);
}
const representations: [string, Row, string, unknown][] = [
  ["epoch", epoch, "sequence", 0], ["epoch", epoch, "epoch", "g".repeat(64)],
  ["epoch", epoch, "at_ms", 0], ["epoch", epoch, "digest", "g".repeat(64)],
  ["command", command, "sequence", 0], ["command", command, "owner", "a".repeat(36)],
  ["command", command, "epoch", "g".repeat(64)], ["command", command, "turn_id", "I".repeat(26)],
  ["command", command, "call_sha256", "g".repeat(64)], ["command", command, "kind", 0],
  ["command", command, "source", "prompt"], ["command", command, "ref", "prompt"],
  ["command", command, "revision", 0], ["command", command, "last_step", 0],
  ["command", command, "at_ms", 0], ["command", command, "digest", "g".repeat(64)],
  ["result", result, "sequence", 0], ["result", result, "command", 0],
  ["result", result, "epoch", "g".repeat(64)], ["result", result, "code", 0],
  ["result", result, "ref", "prompt"], ["result", result, "outcome_sha256", "g".repeat(64)],
  ["result", result, "outcome_digest", "g".repeat(64)], ["result", result, "total", -1],
  ["result", result, "accepted", -1], ["result", result, "held", -1], ["result", result, "deferred", -1],
  ["result", result, "at_ms", 0], ["result", result, "digest", "g".repeat(64)],
];
for (const [table, baseline, field, value] of representations) {
  it(`representation CHECK work_${table}s.${field} rejects invalid values independently`, () => {
    const db = setup();
    try {
      db.exec(`DROP TRIGGER work_${table}_next`);
      expect(() => write(db, table, { ...baseline, [field]: value })).toThrow();
    } finally { db.close(); }
  });
}
for (const table of ["epoch", "command", "result"] as const) {
  it(`independent next sequence in work_${table}s refuses a gap`, () => {
    const db = setup();
    try {
      if (table !== "epoch") write(db, "epoch", epoch);
      if (table === "result") write(db, "command", command);
      expect(() => write(db, table, { ...({ epoch, command, result }[table]!), sequence: 2 })).toThrow();
    } finally { db.close(); }
  });
}
for (const table of ["command", "result"]) {
  it(`direct SQL ${table} cap is independent of the TypeScript cap and other log limits`, () => {
    const db = setup();
    try {
      write(db, "epoch", epoch);
      if (table === "result") {
        write(db, "command", command);
        write(db, "command", { ...command, sequence: 2, call_sha256: other });
      }
      const baseline = table === "command" ? command : result;
      withoutNext(db, table, () => write(db, table, { ...baseline, sequence: 100000 }));
      expect(() => write(db, table, { ...baseline, sequence: 100001,
        ...(table === "command" ? { call_sha256: other } : { command: 2 }) })).toThrow();
    } finally { db.close(); }
  });
}
it("direct SQL rejects another canonical owner, unique-call replacement, unique-result replacement and oversized totals", () => {
  const db = setup();
  try {
    write(db, "epoch", epoch); write(db, "command", command); write(db, "result", result);
    expect(() => write(db, "command", { ...command, sequence: 2, call_sha256: other, owner: "ffffffff-ffff-4fff-8fff-ffffffffffff" })).toThrow();
    expect(() => write(db, "command", { ...command, sequence: 2 }, true)).toThrow();
    expect(() => write(db, "result", { ...result, sequence: 2 }, true)).toThrow();
    write(db, "command", { ...command, sequence: 2, call_sha256: other });
    expect(() => write(db, "result", { ...result, sequence: 2, command: 2, total: 100001 })).toThrow();
  } finally { db.close(); }
});
