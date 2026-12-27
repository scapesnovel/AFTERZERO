/** E4c.2b: the switch, the owner's limits at the moment a job is taken, and history that never changes. Disposable folders only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkPolicyError, type WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, WorkRegistryError, type Place } from "../economy/work/protected-store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

const MINUTE = 60_000, DAY = 86_400_000, OPENS = Date.parse("2026-12-27T05:00:00Z"), NINE = Date.parse("2026-12-27T09:00:00Z");
let root: string, place: Place, registry: WorkRegistry, clock: number;
const refused = (work: () => unknown) => { expect(work).toThrow(WorkRegistryError); };
const open = (change: Partial<WorkPolicy> = {}) => { registry.setLimits(policyFor(change)); registry.enable(); };
const refs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => decided(from + i));
const states = () => registry.status().taken.map(each => [each.ref, each.state]);
/** The database itself, past every check of the program. */
function raw<T>(work: (db: Database.Database) => T): T {
  const db = new Database(path.join(place.root, "work.db"));
  try { return work(db); } finally { db.close(); }
}
beforeEach(() => {
  clock = NINE;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-registry-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place);
});
afterEach(() => {
  try { registry.close(); } catch { /* A test may have broken it on purpose. */ }
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("the owner's switch", () => {
  it("starts off, needs limits, and is turned on by enable alone", () => {
    expect(registry.status()).toMatchObject({ on: false, off: "new", limits: null, open: false, hours: null, taken: [], total: 0 });
    expect(registry.take([decided()])).toEqual({ withheld: "new", ref: null });
    refused(() => registry.enable());
    expect(registry.setLimits(policyFor())).toBe(1);
    expect(registry.status()).toMatchObject({ on: false, off: "new_limits", limits: { number: 1, policy: policyFor() }, open: true });
    expect(registry.take([decided()])).toEqual({ withheld: "new_limits", ref: null });
    registry.enable();
    expect(registry.status()).toMatchObject({ on: true, off: null });
  });
  it("lets AFTERZERO take a job for one cent that the owner has never seen", () => {
    open();
    const answer = registry.take([decided()]);
    expect(answer).toMatchObject({ taken: [{ id: 1, policy: 1, ref: "r000001", minutes: 20, netCents: 1, state: "active", endedMs: null, takenMs: NINE,
      startMs: OPENS, endMs: OPENS + 480 * MINUTE }] });
    expect(registry.status().taken).toMatchObject([{ ref: "r000001", counts: true }]);
  });
  it("switches off with new limits, ends every job taken before, and keeps the old limits as they were", () => {
    open(); registry.take(refs(1, 2));
    const [first] = raw(db => db.prepare("SELECT * FROM policies").all());
    expect(registry.setLimits(policyFor({ maxOutstanding: 3 }))).toBe(2);
    expect(registry.status()).toMatchObject({ on: false, off: "new_limits", limits: { number: 2 } });
    expect(registry.status().taken.map(each => [each.state, each.counts, each.policy])).toEqual([["new_limits", false, 1], ["new_limits", false, 1]]);
    expect(raw(db => db.prepare("SELECT * FROM policies").all())[0]).toEqual(first);
    registry.enable();
    expect(registry.take([decided(1)])).toMatchObject({ taken: [{ id: 3, policy: 2, ref: "r000001" }] });
  });
  it("refuses wrong limits by the name of the field and changes nothing", () => {
    open();
    const before = fs.readFileSync(place.witness, "utf8");
    expect(() => registry.setLimits({ ...policyFor(), minNetCents: 0 })).toThrow(WorkPolicyError);
    expect(() => registry.setLimits({ ...policyFor(), minNetCents: 0 })).toThrow(/minNetCents/);
    expect(fs.readFileSync(place.witness, "utf8")).toBe(before);
    expect(registry.status()).toMatchObject({ on: true, limits: { number: 1 } });
  });
  it("stops at once from outside while a writer is at work, and enable takes back only the stops it saw", () => {
    open(); registry.take([decided()]);
    requestWorkStop(place);
    expect(registry.status()).toMatchObject({ on: false, off: "stopped", taken: [{ state: "active", counts: false }] });
    expect(registry.take([decided(2)])).toEqual({ withheld: "stopped", ref: null });
    registry.enable();
    expect(registry.status()).toMatchObject({ on: true, taken: [{ counts: true }] });
    // A second stop arrives after enable has looked and before it writes.
    requestWorkStop(place);
    let late = false;
    vi.spyOn(Date, "now").mockImplementation(() => { if (!late) { late = true; requestWorkStop(place); } return clock; });
    registry.enable();
    expect(late).toBe(true);
    expect(registry.status().off).toBe("stopped");
    registry.enable();
    expect(registry.status().on).toBe(true);
  });
  it("takes nothing while the clock is behind its last decision, and goes on without the owner once it has caught up", () => {
    open(); registry.take([decided()]);
    clock -= 1;
    expect(registry.status()).toMatchObject({ on: false, off: "clock", taken: [{ counts: false }] });
    expect(registry.take([decided(2)])).toEqual({ withheld: "clock", ref: null });
    clock += 1;
    expect(registry.status()).toMatchObject({ on: true, taken: [{ counts: true }] });
    expect(registry.take([decided(2)])).toMatchObject({ taken: [{ ref: "r000002" }] });
  });
  it("accepts the clock at enable after it had jumped ahead, and ends what was taken in the hours that never came", () => {
    open(); clock += 20 * DAY; registry.take([decided()]); clock -= 20 * DAY;
    expect(registry.take([decided(2)])).toEqual({ withheld: "clock", ref: null });
    registry.enable();
    expect(states()).toEqual([["r000001", "expired"]]);
    expect(registry.take([decided(1)])).toMatchObject({ taken: [{ id: 2 }] });
  });
});

describe("the limits hold at the moment a job is taken", () => {
  it("has room for 24 jobs of 20 minutes in a day, not for one more", () => {
    clock = OPENS; open();
    expect(registry.take(refs(1, 25))).toEqual({ withheld: "places", ref: null });
    expect(registry.take(refs(1, 24))).toMatchObject({ taken: { length: 24 } });
    expect(registry.take([decided(25)])).toEqual({ withheld: "places", ref: null });
    expect(registry.status().taken.filter(each => each.counts)).toHaveLength(24);
  });
  it("books whole minutes behind every job before it, to the last millisecond of the hours", () => {
    clock = OPENS + 1; open();
    expect(registry.take(refs(1, 24))).toEqual({ withheld: "time", ref: "r000024" });
    expect(registry.take(refs(1, 23))).toMatchObject({ taken: { length: 23 } });
    expect(registry.take([decided(24)])).toEqual({ withheld: "time", ref: "r000024" });
    clock = OPENS + DAY;
    expect(registry.take(refs(1, 23))).toMatchObject({ taken: { length: 23 } });
    expect(registry.take([decided(24)])).toMatchObject({ taken: [{ ref: "r000024" }] });
  });
  it("takes nothing outside the hours", () => {
    open();
    for (const now of [OPENS + 480 * MINUTE, OPENS + DAY - 1]) { clock = now; expect(registry.take([decided()])).toEqual({ withheld: "closed", ref: null }); }
    expect(registry.status()).toMatchObject({ on: true, open: false, hours: { startMs: OPENS + DAY } });
    clock = OPENS + DAY;
    expect(registry.take([decided()])).toMatchObject({ taken: [{ startMs: OPENS + DAY }] });
  });
  it("counts the jobs before it against a deadline", () => {
    open(); registry.take([decided(1)]);
    const due = NINE + 60 * MINUTE;
    expect(registry.take([decided(2), decided(3, { dueMs: due - 1 })])).toEqual({ withheld: "too_late", ref: "r000003" });
    expect(registry.take([decided(2), decided(3, { dueMs: due })])).toMatchObject({ taken: [{}, { dueMs: due }] });
  });
  it("refuses a cost, too little pay, a special case, an unknown source and too many minutes, whatever was decided", () => {
    open({ minNetCents: 2 });
    const job = (change: Parameters<typeof decided>[1]) => registry.take([decided(1, { netCents: 2, ...change })]);
    expect(job({ costCents: 1 })).toEqual({ withheld: "costs", ref: "r000001" });
    expect(job({ netCents: 1 })).toEqual({ withheld: "pays_too_little", ref: "r000001" });
    expect(job({ special: ["hiring"] })).toEqual({ withheld: "left_alone", ref: "r000001" });
    expect(job({ special: ["contract"] })).toEqual({ withheld: "for_owner", ref: "r000001" });
    expect(job({ source: "o0002" })).toEqual({ withheld: "no_source", ref: "r000001" });
    expect(job({ minutes: 61 })).toEqual({ withheld: "takes_too_long", ref: "r000001" });
    clock = Date.parse(policyFor().sources[0].validUntil) + 9 * 60 * MINUTE;
    expect(job({})).toEqual({ withheld: "source_not_open", ref: "r000001" });
    expect(registry.status().total).toBe(0);
  });
  it("takes all jobs of one call or none", () => {
    open();
    expect(registry.take([decided(1), decided(2, { costCents: 1 }), decided(3)])).toEqual({ withheld: "costs", ref: "r000002" });
    expect(registry.status()).toMatchObject({ taken: [], total: 0 });
    refused(() => registry.take([decided(1), { ...decided(2), note: "take me" } as never]));
    for (const wrong of [[], null, [null], [{ ...decided(), ref: "r1" }]]) refused(() => registry.take(wrong as never));
    expect(registry.status().total).toBe(0);
  });
  it("keeps one place per request, and decides again on the next day", () => {
    open();
    expect(registry.take([decided(1), decided(1, { revision: 2 })])).toEqual({ withheld: "active", ref: "r000001" });
    registry.take([decided(1)]);
    expect(registry.take([decided(1, { revision: 2 })])).toEqual({ withheld: "active", ref: "r000001" });
    clock += DAY;
    expect(registry.status().taken).toMatchObject([{ state: "active", counts: false }]);
    expect(registry.take([decided(1, { revision: 2 })])).toMatchObject({ taken: [{ id: 2, revision: 2 }] });
    expect(states()).toEqual([["r000001", "expired"], ["r000001", "active"]]);
  });
  it("gives the place and minutes of a cancelled job back once, and never takes its request again", () => {
    open({ maxOutstanding: 1 }); registry.take([decided(1, { minutes: 60 })]);
    registry.cancel(1);
    for (const id of [1, 2, 0, 1.5]) refused(() => registry.cancel(id));
    expect(registry.take([decided(1)])).toEqual({ withheld: "cancelled", ref: "r000001" });
    expect(registry.take([decided(2)])).toMatchObject({ taken: [{ id: 2 }] });
    clock += DAY; registry.setLimits(policyFor()); registry.enable();
    expect(registry.take([decided(1, { revision: 2, basisSha256: "c".repeat(64) })])).toEqual({ withheld: "cancelled", ref: "r000001" });
  });
});

describe("history in the database itself", () => {
  beforeEach(() => { open(); registry.take(refs(1, 2)); registry.cancel(2); registry.close(); });
  const abort = (sql: string) => raw(db => { expect(() => db.exec(sql), sql).toThrow(/limits|job|jobs|CHECK|UNIQUE|FOREIGN/); });
  it("never changes, drops or renumbers limits", () => {
    abort("UPDATE policies SET policy = '{}'"); abort("DELETE FROM policies");
    for (const number of [1, 3]) for (const verb of ["INSERT", "INSERT OR REPLACE"]) abort(`${verb} INTO policies VALUES (${number}, '{}', 'x', 1)`);
  });
  it("never drops a job, changes what was taken, or ends one twice", () => {
    abort("DELETE FROM taken");
    for (const [name, value] of [["policy", 2], ["ref", "'r000009'"], ["revision", 9], ["source", "'o0009'"], ["minutes", 1], ["netCents", 9], ["dueMs", 9],
      ["basisSha256", "'x'"], ["startMs", 9], ["endMs", 9], ["takenMs", 9], ["sha256", "'x'"], ["id", 9]]) {
      abort(`UPDATE taken SET state = 'expired', endedMs = 1, ${name} = ${value} WHERE id = 1`);
    }
    abort("UPDATE taken SET state = 'active', endedMs = NULL WHERE id = 2"); abort("UPDATE taken SET state = 'expired' WHERE id = 2");
    abort("UPDATE taken SET state = 'done', endedMs = 1 WHERE id = 1"); abort("UPDATE taken SET state = 'expired' WHERE id = 1");
    raw(db => { db.exec("UPDATE taken SET state = 'expired', endedMs = 1 WHERE id = 1"); });
  });
  it("adds a job only in order, active, under the newest limits, and once per request", () => {
    const row = (change: Record<string, unknown> = {}) => {
      const given = { ...raw(db => db.prepare("SELECT * FROM taken WHERE id = 1").get()) as Record<string, unknown>, id: 3, ref: "r000003", ...change };
      return () => raw(db => db.prepare(`INSERT INTO taken VALUES (${Object.keys(given).map(name => "@" + name).join()})`).run(given));
    };
    for (const change of [{ id: 1 }, { id: 4 }, { policy: 2 }, { state: "expired", endedMs: 1 }, { ref: "r000001" }, { ref: "r000002" }]) {
      expect(row(change), JSON.stringify(change)).toThrow(/cannot be taken/);
    }
    expect(row({ minutes: 0 })).toThrow(/CHECK/);
    expect(row({ endedMs: 1 })).toThrow(/CHECK/);
    row()();
  });
  it("keeps two rows of one request from being active even without the guard", () => {
    raw(db => {
      db.exec("DROP TRIGGER taken_next");
      const row = db.prepare("SELECT * FROM taken WHERE id = 1").get() as Record<string, unknown>;
      expect(() => db.prepare(`INSERT INTO taken VALUES (${Object.keys(row).map(name => "@" + name).join()})`).run({ ...row, id: 3 })).toThrow(/UNIQUE/);
    });
  });
});
