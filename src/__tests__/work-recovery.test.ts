/** Portable encrypted recovery and hostile rows: never repair damage into an empty history. */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { postEntry } from "../ledger/ledger.js";
import { financialReport } from "../ledger/reports.js";
import { parseRuntimeCommand } from "../runtime-command.js";
import { runCommand } from "../runtime.js";
import { stateDirLocations } from "../state-dir.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { createDatabase } from "../state/database.js";
import { MIGRATION_V20, MIGRATION_V21, SCHEMA_VERSION } from "../state/schema.js";
import { FACTS, type WorkFacts } from "../economy/work/request.js";
import { checkRequest, listRequests, readRequest, receiveRequest, reviseRequest } from "../economy/work/store.js";
import { installThrough } from "./schema-fixture.js";

let root: string, home: string, file: string;
const now = Date.parse("2026-12-26T10:00Z");
const digest = (n: number) => n.toString(16).padStart(64, "0");
function facts(n = 1): WorkFacts {
  return { kind: "synthetic", source: "o0001", sourceRefSha256: digest(n), evidence: "funded",
    termsSha256: digest(n + 100), observed: "2026-12-26T09:00Z", skill: "report", scope: "match",
    taskSha256: digest(n + 200), inputSha256: null, rights: "clear", ai: "allowed", access: "ready",
    due: "open", minutes: 20, maxMinutes: 90, grossCents: 301, feeBps: 1500, feesCents: 4,
    minimumCents: 0, delayMinutes: 0, payout: "verified", upfrontCents: 0, balanceCents: 0 };
}
function audit(db: Database.Database) {
  return { identity: readLocalIdentity({ raw: db }), books: financialReport(db),
    requests: db.prepare("SELECT * FROM work_requests ORDER BY ref, revision").all(),
    events: db.prepare("SELECT * FROM work_events ORDER BY ref, sequence").all(),
    entries: db.prepare("SELECT * FROM ledger_entries").all(),
    holds: db.prepare("SELECT * FROM ledger_holds").all() };
}
const signed = vi.fn();
async function command<T = unknown>(...args: string[]): Promise<T> {
  const lines: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation(chunk => { lines.push(String(chunk)); return true; });
  try {
    await runCommand(parseRuntimeCommand(args), signed);
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]) as T;
  } finally { write.mockRestore(); }
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-recovery-")));
  home = path.join(root, "initial"); fs.mkdirSync(home, { mode: 0o700 });
  vi.stubEnv("HOME", home); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected transport")));
  signed.mockClear(); saveNewLocalConfig();
  file = path.join(stateDirLocations().current, "state.db");
  const state = createDatabase(file);
  try {
    getOrCreateLocalIdentity(state);
    postEntry(state.raw, { entityId: "parent", kind: "capital", reference: "work-fixture", amountCents: 1234 });
  } finally { state.close(); }
});
afterEach(() => {
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

it("uses encrypted snapshot and restore commands in a new home without resetting history, identity or books", async () => {
  const state = createDatabase(file), db = state.raw;
  let before: ReturnType<typeof audit>;
  try {
    receiveRequest(db, facts(1)); // received
    const ready = receiveRequest(db, facts(2));
    checkRequest(db, ready.ref, ready.step);
    const revised = reviseRequest(db, ready.ref, 2, { ...facts(2), inputSha256: digest(800) });
    checkRequest(db, revised.ref, revised.step); // ready at revision 2
    const held = receiveRequest(db, { ...facts(3), ai: "unknown" });
    expect(checkRequest(db, held.ref, held.step).state).toBe("held");
    const excluded = receiveRequest(db, { ...facts(4), rights: "denied" });
    expect(checkRequest(db, excluded.ref, excluded.step).state).toBe("excluded");
    before = audit(db);
  } finally { state.close(); }
  const archive = path.join(root, "work.azsnap"), key = path.join(root, "operator.key");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  expect(await command("--snapshot", archive, "--key-file", key)).toMatchObject({ backend: "local" });
  // The portable archive, not any source sidecar, must be sufficient.
  fs.rmSync(home, { recursive: true });
  home = path.join(root, "recovered"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  expect(await command("--restore", archive, "--key-file", key)).toMatchObject({ profile: "local-offline" });
  const recovered = createDatabase(path.join(stateDirLocations().current, "state.db"));
  try {
    const copy = audit(recovered.raw), records = listRequests(recovered.raw);
    expect(copy.identity).toEqual(before.identity); expect(copy.books).toEqual(before.books);
    expect(copy.requests).toEqual(before.requests);
    expect(copy.entries).toEqual(before.entries); expect(copy.holds).toEqual(before.holds);
    for (const event of before.events) expect(copy.events).toContainEqual(event);
    expect(copy.events).toHaveLength(before.events.length + 2);
    expect(records.map(record => [record.ref, record.revision, record.step, record.state, record.reasons, record.ready])).toEqual([
      ["r000001", 1, 2, "held", ["restored"], false],
      ["r000002", 2, 5, "held", ["restored"], false],
      ["r000003", 1, 2, "held", ["need_ai"], false],
      ["r000004", 1, 2, "excluded", ["prohibited"], false],
    ]);
    for (const record of records.slice(0, 2)) {
      expect(checkRequest(recovered.raw, record.ref, record.step)).toMatchObject({ state: "ready", ready: true });
    }
    for (const record of records.slice(2)) expect(readRequest(recovered.raw, record.ref)).toEqual(record);
    expect(receiveRequest(recovered.raw, facts(1)).created).toBe(false);
    expect(reviseRequest(recovered.raw, "r000002", 4, { ...facts(2), inputSha256: digest(800) }).created).toBe(false);
    expect(recovered.raw.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(recovered.raw.pragma("foreign_key_check")).toEqual([]);
  } finally { recovered.close(); }
  expect(fetch).not.toHaveBeenCalled(); expect(signed).not.toHaveBeenCalled();
});

it("restores an encrypted schema-21 snapshot, upgrades it once and retains older records and identity", async () => {
  for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(file + suffix, { force: true });
  const db = new Database(file);
  let identity: ReturnType<typeof readLocalIdentity>, books: ReturnType<typeof financialReport>;
  try {
    // Built up to 21, never cut down from the newest, so that later versions do not touch this test.
    installThrough(db, 19);
    db.exec(`${MIGRATION_V20} ${MIGRATION_V21} INSERT INTO schema_version(version) VALUES (20), (21);`);
    db.prepare("INSERT INTO identity(key, value) VALUES ('localId', ?), ('localCreatedAt', ?)")
      .run("12345678-1234-4234-8234-123456789012", "2026-12-26T09:00:00.000Z");
    postEntry(db, { entityId: "parent", kind: "capital", reference: "work-fixture", amountCents: 1234 });
    db.prepare("INSERT INTO kv(key, value, updated_at) VALUES (?, ?, ?)").run("work-recovery-sentinel", "preserved", now);
    identity = readLocalIdentity({ raw: db }); books = financialReport(db);
    expect(db.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(21);
  } finally { db.close(); }
  const archive = path.join(root, "older.azsnap"), key = path.join(root, "operator.key");
  fs.writeFileSync(key, randomBytes(32), { mode: 0o600 });
  await command("--snapshot", archive, "--key-file", key);
  fs.rmSync(home, { recursive: true });
  home = path.join(root, "older-restored"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  await command("--restore", archive, "--key-file", key);
  const restoredFile = path.join(stateDirLocations().current, "state.db");
  for (let n = 0; n < 2; n++) {
    const state = createDatabase(restoredFile);
    try {
      expect(state.raw.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(SCHEMA_VERSION);
      expect(state.raw.prepare("SELECT value FROM kv WHERE key = 'work-recovery-sentinel'").pluck().get()).toBe("preserved");
      expect(readLocalIdentity(state)).toEqual(identity); expect(financialReport(state.raw)).toEqual(books);
      expect(listRequests(state.raw)).toEqual([]);
      expect(state.raw.prepare("SELECT count(*) FROM schema_version WHERE version = 22").pluck().get()).toBe(1);
    } finally { state.close(); }
  }
  expect(fetch).not.toHaveBeenCalled(); expect(signed).not.toHaveBeenCalled();
});

const requestColumns = ["ref", "revision", "owner", "received_ms", ...FACTS.map(name => name.replace(/[A-Z]/g, c => "_" + c.toLowerCase())), "digest"];
const eventColumns = ["ref", "sequence", "revision", "state", "reasons", "at_ms", "link_sha256", "digest"];
type Damage = { name: string; table?: "work_requests" | "work_events"; column?: string; sql?: string; rehash?: boolean };
const damages: Damage[] = [
  ...requestColumns.map(column => ({ name: `request.${column}`, table: "work_requests" as const, column })),
  ...eventColumns.map(column => ({ name: `event.${column}`, table: "work_events" as const, column })),
  { name: "missing middle step", sql: "DELETE FROM work_events WHERE sequence = 2" },
  { name: "missing first step", sql: "DELETE FROM work_events WHERE sequence = 1" },
  { name: "missing middle revision", sql: "DELETE FROM work_requests WHERE revision = 2" },
  { name: "another owner with a recomputed request digest", sql: "UPDATE work_requests SET owner = 'local_other'", rehash: true },
  { name: "real request with a recomputed request digest", sql: "UPDATE work_requests SET kind = 'real'", rehash: true },
];
function damage(db: Database.Database, test: Damage): void {
  const triggers = db.prepare<[], { name: string; sql: string }>(
    "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name IN ('work_requests', 'work_events')").all();
  // Simulate an edited file, then put the exact guards back: schema rejection cannot mask row checking.
  db.pragma("foreign_keys = OFF"); db.pragma("ignore_check_constraints = ON");
  for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger.name}`);
  try {
    if (test.sql) db.exec(test.sql);
    else {
      const table = test.table!, column = test.column!;
      const row = db.prepare<[], Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY 1, 2 LIMIT 1`).get()!;
      const original = row[column];
      const alternatives: Record<string, string | number> = {
        ref: "r000099", revision: 100, sequence: 100, owner: "local_other", kind: "real", source: "o0002",
        evidence: "terms", observed: "2026-12-26T09:01Z", skill: "cleanup", scope: "broader",
        rights: "unknown", ai: "unknown", access: "unknown", due: "unknown", payout: "blocked",
        state: "ready", reasons: "need_ai",
      };
      const value = alternatives[column] ?? (typeof original === "number" ? original + 1 : digest(999));
      db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ref = ? AND ${table === "work_requests" ? "revision" : "sequence"} = ?`)
        .run(value, row.ref, row[table === "work_requests" ? "revision" : "sequence"]);
    }
    if (test.rehash) {
      const names = ["ref", "revision", "owner", "receivedMs", ...FACTS];
      const columns = names.map(name => `${name.replace(/[A-Z]/g, c => "_" + c.toLowerCase())} AS ${name}`).join(", ");
      const requests = db.prepare<[], Record<string, unknown>>(`SELECT ${columns} FROM work_requests`).all();
      const digests = new Map<number, string>();
      for (const row of requests) {
        const digest = createHash("sha256").update(JSON.stringify(["work-request-1", ...names.map(name => row[name])])).digest("hex");
        db.prepare("UPDATE work_requests SET digest = ? WHERE ref = ? AND revision = ?").run(digest, row.ref, row.revision);
        digests.set(Number(row.revision), digest);
      }
      const fields = ["ref", "sequence", "revision", "state", "reasons", "atMs", "linkSha256"];
      const selected = fields.map(name => `${name.replace(/[A-Z]/g, c => "_" + c.toLowerCase())} AS ${name}`).join(", ");
      let previous: string | null = null;
      for (const row of db.prepare<[], Record<string, unknown>>(`SELECT ${selected} FROM work_events ORDER BY sequence`).all()) {
        const digest: string = createHash("sha256").update(JSON.stringify([
          "work-step-1", previous, digests.get(Number(row.revision)), ...fields.map(name => row[name]),
        ])).digest("hex");
        db.prepare("UPDATE work_events SET digest = ? WHERE ref = ? AND sequence = ?").run(digest, row.ref, row.sequence);
        previous = digest;
      }
    }
  } finally {
    for (const trigger of triggers) db.exec(trigger.sql);
    db.pragma("ignore_check_constraints = OFF"); db.pragma("foreign_keys = ON");
  }
}

it.each(damages)("refuses $name on read, backup and restore, leaving identity, books and damaged rows untouched", async test => {
  const state = createDatabase(file), db = state.raw;
  const stage = path.join(root, "stage.db");
  try {
    for (const [table, columns] of [["work_requests", requestColumns], ["work_events", eventColumns]] as const) {
      expect(db.prepare<[], { name: string }>(`PRAGMA table_info(${table})`).all().map(row => row.name)).toEqual(columns);
    }
    let record = readRequest(db, receiveRequest(db, facts()).ref);
    record = checkRequest(db, record.ref, record.step);
    for (const n of [2, 3]) {
      record = readRequest(db, reviseRequest(db, record.ref, record.step, { ...facts(), inputSha256: digest(n) }).ref);
      record = checkRequest(db, record.ref, record.step);
    }
    const original = audit(db), owner = await checkpointDatabase(file, stage, { backend: "local" });
    damage(db, test);
    const damaged = audit(db);
    expect(damaged.identity).toEqual(original.identity); expect(damaged.books).toEqual(original.books);
    expect(() => readRequest(db, "r000001")).toThrow();
    expect(() => listRequests(db)).toThrow();
    expect(audit(db)).toEqual(damaged);
    await expect(checkpointDatabase(file, path.join(root, "refused.db"), { backend: "local" })).rejects.toThrow();
    expect(audit(db)).toEqual(damaged);
    const copy = new Database(stage);
    try { damage(copy, test); } finally { copy.close(); }
    const inspect = new Database(stage);
    let staged: ReturnType<typeof audit>;
    try { staged = audit(inspect); } finally { inspect.close(); }
    expect(() => prepareRecoveredDatabase(stage, owner)).toThrow();
    const after = new Database(stage);
    try { expect(audit(after)).toEqual(staged); } finally { after.close(); }
    expect(audit(db)).toEqual(damaged);
  } finally { state.close(); }
});
