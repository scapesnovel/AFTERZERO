import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { MIGRATION_V20, MIGRATION_V21, MIGRATION_V22 } from "../state/schema.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { checkReads, dueReads, endRead, isNewest, markRestored, startRead, type Counts, type Read, type ReadPlan } from "../economy/work/reads.js";
import { installThrough } from "./schema-fixture.js";

const minute = 60_000, day = 1440 * minute, now = Date.parse("2026-12-26T10:20Z"), hash = "a".repeat(64);
const plan: ReadPlan = { source: "o0001", placeSha256: hash, rulesSha256: hash, everyMinutes: 15 };
const zero: Counts = { pages: 0, listed: 0, created: 0, revised: 0, unchanged: 0, skipped: 0, unreadable: 0, stuck: 0, postponed: 0 };
let home: string, file: string, db: Database.Database, owner: string;
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now);
  home = mkdtempSync(join(tmpdir(), "reads-")); file = join(home, "state.db");
  const state = createDatabase(file); db = state.raw; owner = getOrCreateLocalIdentity(state).id;
});
afterEach(() => { if (db.open) db.close(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });
function start(at = now, change: Partial<ReadPlan> = {}): Read {
  const read = db.transaction(() => startRead(db, owner, at, { ...plan, ...change }))();
  if ("refused" in read) throw new Error(`Unexpected refusal: ${read.refused}`);
  return read;
}
function finish(read: Read, reason: Parameters<typeof endRead>[4] = null, at = read.atMs, wait = 0): number {
  return db.transaction(() => endRead(db, owner, at, read, reason, zero, wait))();
}
function refused(at: number, reason: string, nextMs: number | null, change: Partial<ReadPlan> = {}): void {
  const before = db.prepare("SELECT * FROM work_reads").all();
  expect(startRead(db, owner, at, { ...plan, ...change })).toEqual({ refused: reason, nextMs });
  expect(db.prepare("SELECT * FROM work_reads").all()).toEqual(before);
}
it("counts a crashed start, refuses too early and backward clocks, and allows the exact interval", () => {
  const read = start(); expect(read.nextMs).toBe(now + 15 * minute);
  refused(now - 1, "clock", now + 15 * minute);
  refused(now + 15 * minute - 1, "too_early", now + 15 * minute);
  expect(start(now + 15 * minute).sequence).toBe(2);
  expect(isNewest(db, read)).toBe(false);
});
it("does not shorten an existing wait when rules change and honors a longer new interval", () => {
  const read = start(); finish(read);
  refused(now + 15 * minute - 1, "too_early", now + 15 * minute, { everyMinutes: 1, rulesSha256: "b".repeat(64) });
  refused(now + 60 * minute - 1, "too_early", now + 60 * minute, { everyMinutes: 60 });
  expect(start(now + 60 * minute, { everyMinutes: 60 }).nextMs).toBe(now + 120 * minute);
});
it("keeps code and place one-to-one without writing refused attempts", () => {
  start();
  refused(now + day, "place", null, { placeSha256: "b".repeat(64) });
  refused(now + day, "place", null, { source: "o0002" });
  expect(start(now, { source: "o0002", placeSha256: "b".repeat(64) }).sequence).toBe(2);
});
it("doubles consecutive failures up to one day, then a good read clears the failures", () => {
  let at = now;
  for (let failures = 1; failures <= 10; failures++) {
    const read = start(at), expected = at + Math.min(15 * minute * 2 ** failures, day);
    expect(read.failures).toBe(failures - 1);
    expect(finish(read, "broken", at)).toBe(expected);
    refused(expected - 1, "too_early", expected);
    at = expected;
  }
  const good = start(at); expect(finish(good)).toBe(at + 15 * minute);
  const reset = start(at + 15 * minute); expect(reset.failures).toBe(0);
  expect(finish(reset, "timeout")).toBe(reset.atMs + 30 * minute);
  checkReads(db);
});
it.each(["stopped", "rules", "clock"] as const)("%s keeps failures without inventing another failed call", reason => {
  let read = start(); let at = finish(read, "broken");
  read = start(at); expect(finish(read, reason)).toBe(at + 15 * minute);
  read = start(at + 15 * minute); expect(read.failures).toBe(1);
});
it.each(["page_limit", "day_limit", "places_full"] as const)("%s clears consecutive failures", reason => {
  let read = start(); const at = finish(read, "broken");
  read = start(at); finish(read, reason);
  expect(start(at + 15 * minute).failures).toBe(0);
});
it.each([7 * day - 1, 7 * day, 7 * day + 1])("honors a source wait of %s ms, capped at seven days", wait => {
  const read = start(), endedAt = now + minute, expected = endedAt + Math.min(wait, 7 * day);
  expect(finish(read, "wait", endedAt, wait)).toBe(expected);
  refused(expected - 1, "too_early", expected);
  expect(start(expected).atMs).toBe(expected);
});
it("only the newest start counts, and neither an ended nor restored read counts", () => {
  const first = start(); expect(isNewest(db, first)).toBe(true);
  const second = start(now + 15 * minute); expect(isNewest(db, first)).toBe(false);
  expect(() => finish(first, null, second.atMs)).toThrow();
  expect(isNewest(db, second)).toBe(true); finish(second);
  expect(isNewest(db, second)).toBe(false);
  const third = start(now + 30 * minute); markRestored(db); expect(isNewest(db, third)).toBe(false);
  expect(() => finish(third)).toThrow();
});
it("clamps an ending clock set back to its start", () => {
  const read = start(); expect(finish(read, null, now - minute)).toBe(now + 15 * minute);
  checkReads(db);
});

// Restore rows make a valid large log in linear time, rather than scanning all earlier rows for each append.
function fillRestores(count: number): void {
  let previous: string | null = null;
  const insert = db.prepare(`INSERT INTO work_reads VALUES (?,?,'restored',NULL,NULL,NULL,NULL,NULL,?,NULL,0,0,0,0,0,0,0,0,0,0,?)`);
  db.transaction(() => {
    for (let sequence = 1; sequence <= count; sequence++) {
      const fields = [sequence, owner, "restored", null, null, null, null, null, now, null, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      const digest = createHash("sha256").update(JSON.stringify(["work-read-1", previous, ...fields])).digest("hex");
      insert.run(sequence, owner, now, digest); previous = digest;
    }
  })();
}
it("stops new reads at 99000 rows without dropping history", () => {
  fillRestores(99000);
  expect(startRead(db, owner, now + day, plan)).toEqual({ refused: "log_full", nextMs: null });
  expect(db.prepare("SELECT count(*) FROM work_reads").pluck().get()).toBe(99000);
});
it("backs up and restores a full log without discarding a row", async () => {
  fillRestores(100000); checkReads(db);
  const copy = join(home, "copy.db"), expected = await checkpointDatabase(file, copy, { backend: "local" });
  expect(prepareRecoveredDatabase(copy, expected)).toBe(0);
  const restored = new Database(copy);
  try {
    checkReads(restored);
    expect(restored.prepare("SELECT count(*) FROM work_reads").pluck().get()).toBe(100000);
    expect(startRead(restored, owner, now + day, plan)).toEqual({ refused: "log_full", nextMs: null });
    expect(restored.prepare("SELECT * FROM work_reads ORDER BY sequence").all()).toEqual(db.prepare("SELECT * FROM work_reads ORDER BY sequence").all());
  } finally { restored.close(); }
}, 30000);

for (const damage of ["field", "missing", "swapped"] as const) {
  it(`a ${damage} row stops reading, backup and restore without repairing history`, async () => {
    const read = start(); finish(read); start(now + 15 * minute);
    const expected = await checkpointDatabase(file, join(home, "good.db"), { backend: "local" });
    const update = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_read_no_update'").pluck().get()!;
    const del = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_read_no_delete'").pluck().get()!;
    db.exec("DROP TRIGGER work_read_no_update; DROP TRIGGER work_read_no_delete");
    if (damage === "field") db.exec("UPDATE work_reads SET at_ms=at_ms+1 WHERE sequence=2");
    if (damage === "missing") db.exec("DELETE FROM work_reads WHERE sequence=2");
    if (damage === "swapped") {
      db.exec("UPDATE work_reads SET sequence=4 WHERE sequence=1; UPDATE work_reads SET sequence=1 WHERE sequence=3; UPDATE work_reads SET sequence=3 WHERE sequence=4");
    }
    db.exec(update); db.exec(del);
    const before = db.prepare("SELECT * FROM work_reads ORDER BY sequence").all();
    expect(() => startRead(db, owner, now + day, plan)).toThrow(/Damaged/);
    await expect(checkpointDatabase(file, join(home, "bad.db"), { backend: "local" })).rejects.toThrow();
    db.close(); expect(() => prepareRecoveredDatabase(file, expected)).toThrow();
    db = new Database(file);
    expect(db.prepare("SELECT * FROM work_reads ORDER BY sequence").all()).toEqual(before);
  });
}

it.each([13, 22, 23])("after restoring v%s, known and previously unheard-of sources wait one whole interval", async version => {
  if (version < 23) {
    db.close(); rmSync(file, { force: true }); db = new Database(file);
    installThrough(db, version === 13 ? 13 : 19);
    if (version === 22) {
      for (const [v, sql] of [[20, MIGRATION_V20], [21, MIGRATION_V21], [22, MIGRATION_V22]] as const) {
        db.exec(sql); db.prepare("INSERT INTO schema_version(version) VALUES (?)").run(v);
      }
    }
    db.prepare("INSERT INTO identity(key,value) VALUES ('localId',?),('localCreatedAt',?)").run(owner, "2024-01-01T00:00:00.000Z");
  } else { const read = start(now - day); finish(read); }
  const copy = join(home, "copy.db"), expected = await checkpointDatabase(file, copy, { backend: "local" });
  expect(prepareRecoveredDatabase(copy, expected)).toBe(0);
  const restored = createDatabase(copy);
  try {
    for (const p of [plan, { ...plan, source: "o0002", placeSha256: "b".repeat(64), everyMinutes: 60 }]) {
      const nextMs = now + p.everyMinutes * minute;
      expect(startRead(restored.raw, owner, now - 1, p)).toEqual({ refused: "clock", nextMs });
      expect(startRead(restored.raw, owner, nextMs - 1, p)).toEqual({ refused: "too_early", nextMs });
      expect(startRead(restored.raw, owner, nextMs, p)).toMatchObject({ state: "started", atMs: nextMs });
    }
  } finally { restored.close(); }
});
it("still backs up and restores a signed installation with no local identity", async () => {
  db.exec("DELETE FROM identity");
  db.prepare("INSERT INTO identity(key,value) VALUES ('address',?),('chainType','evm')").run("0x" + "1".repeat(40));
  const copy = join(home, "signed.db"), expected = await checkpointDatabase(file, copy, {
    backend: "conway", walletAddress: "0x" + "1".repeat(40),
  });
  expect(prepareRecoveredDatabase(copy, expected)).toBe(0);
  const restored = new Database(copy);
  try {
    expect(restored.prepare("SELECT value FROM identity WHERE key='localId'").get()).toBeUndefined();
    expect(restored.prepare("SELECT count(*) FROM work_reads").pluck().get()).toBe(0);
    checkReads(restored);
  } finally { restored.close(); }
});
it("names the sources whose time has come exactly as a start would, and writes nothing", () => {
  const plans = ([1, 2, 3, 4] as const).map(n => ({ ...plan, source: `o000${n}`, placeSha256: String(n).repeat(64), everyMinutes: n === 3 ? 60 : 15 }));
  finish(start(now, plans[0]), "broken"); finish(start(now, plans[1]), null, now + minute, 40 * minute); start(now, plans[2]); // The fourth was never read.
  const rows = () => db.prepare("SELECT * FROM work_reads").all(), before = rows(), found: number[][] = [];
  for (const at of [now, now + 15 * minute, now + 30 * minute - 1, now + 30 * minute, now + 41 * minute, now + 60 * minute - 1, now + 60 * minute]) {
    const due = dueReads(db, owner, at, plans).map(each => each.source); expect(rows()).toEqual(before); found.push(due.map(source => Number(source.at(-1))));
    const started = plans.filter(each => { db.exec("BEGIN"); try { return !("refused" in startRead(db, owner, at, each)); } finally { db.exec("ROLLBACK"); } });
    expect(due, String(at - now)).toEqual(started.map(each => each.source));
  }
  expect(found).toEqual([[4], [4], [4], [1, 4], [1, 2, 4], [1, 2, 4], [1, 2, 3, 4]]);
  markRestored(db); expect(dueReads(db, owner, now + 14 * minute, plans)).toEqual([]); expect(dueReads(db, owner, now + 60 * minute, plans)).toHaveLength(4);
});
