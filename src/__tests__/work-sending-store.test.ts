/** Registry version 6 (E4f.1): what is known of each package on its way. One request has one sending, nothing goes out twice on a guess, and a result
 * that was given up for room may be made once more. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nothingDelivered, withdrawOverdue } from "../economy/work/delivery.js";
import { DELIVERY_FIELDS, deliveryDigest, KEEP_MS, type Delivery } from "../economy/work/delivery-records.js";
import { REMOVED, resultDigest } from "../economy/work/execution-records.js";
import type { Decided } from "../economy/work/policy.js";
import { REGISTRY_VERSIONS, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { SENDING_FIELDS, sendingDigest, sendingsOf, type Outcome, type Sending } from "../economy/work/sending-records.js";
import { sha256 } from "../economy/work/store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

const NOW = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000, MARK = "Marked-by-the-customer", AD = "a".repeat(64), OTHER_AD = "b".repeat(64), MADE = { sha256: "f".repeat(64), bytes: 5_000 };
const source = `order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\nORD-000001,1,2024-02-29,ABC-001,${MARK},1,0.10,East\r\n`;
const result = JSON.stringify({ source, candidate: { cleaned: source, accounting: "", exceptions: "" }, evidence: { records: 1 } });
const basis = (n: number) => sha256(["basis", n]), request = (n: number) => `o0001:${sha256(["request", n])}`, RECEIPT = "7".repeat(64);
const PAYER = `0x${"c".repeat(40)}`, transfer = (n: number) => `0x${"d".repeat(64)}:${n}`;
let root: string, place: Place, registry: WorkRegistry, clock: number;
const shut = () => registry.close(), again = () => { registry = WorkRegistry.open(place); }, file = () => path.join(place.root, "work.db"), last = <T>(rows: readonly T[]): T => rows.at(-1)!;
const guardsOf = (db: Database.Database, ...tables: string[]) => db.prepare<[string], { name: string; sql: string }>("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name IN (SELECT value FROM json_each(?))").all(JSON.stringify(tables));
/** A look or a change past the registry. The guards of the named tables are away for it, and so are their checks. Then they stand as before. */
function raw<T>(work: (db: Database.Database) => T, ...without: string[]): T {
  const db = new Database(file());
  try {
    const guards = guardsOf(db, ...without); for (const { name } of guards) db.exec(`DROP TRIGGER ${name}`);
    if (without.length) { db.pragma("foreign_keys = OFF"); db.pragma("ignore_check_constraints = ON"); }
    try { return work(db); } finally { for (const { sql } of guards) db.exec(sql); }
  } finally { db.close(); }
}
/** Takes a job of this request and finishes it, or fails at it. Returns the number of the execution that says so. */
function finish(n: number, change: Partial<Decided> = {}, of = n, rests = n, fails = false): number {
  registry.see([{ basis: basis(rests), request: request(of) }]);
  const answer = registry.take([decided(n, { basisSha256: basis(rests), ...change })]), head = registry.executions().length; if (!("taken" in answer)) throw new Error(answer.withheld);
  const claim = registry.claimExecution({ taken_id: answer.taken[0].id, owner: "local-test", epoch: "e".repeat(64), revision: 1, last_step: 2, basis_sha256: basis(rests), capability_sha256: "c".repeat(64), input_sha256: sha256(["work-input-1", source]) }, head);
  return (fails ? registry.finishExecution(claim, head + 1, "failed", "producer_failed") : registry.finishExecution(claim, head + 1, "verified", null, result, resultDigest(result))).sequence;
}
const packed = (n: number, change: Partial<Decided> = {}) => { const done = finish(n, change); registry.pack(done, AD, MADE); return done; };
const takes = (n: number, rests: number, of: number) => { registry.see([{ basis: basis(rests), request: request(of) }]); return registry.take([decided(n, { basisSha256: basis(rests) })]); };
beforeEach(() => {
  clock = NOW; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-sending-store-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable();
});
afterEach(() => { try { registry.close(); } catch { /* It was closed by the test. */ } vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

type Step = Partial<Omit<Sending, "state">> & { state: string };
/** The next row of the table past the registry, right in everything that `step` does not change. */
function put(db: Database.Database, execution: number, step: Step): void {
  const before = db.prepare<[], Sending>("SELECT * FROM sendings ORDER BY sequence DESC LIMIT 1").get(), pack = db.prepare<[number], Delivery>("SELECT * FROM deliveries WHERE execution = ? AND state = 'packed' ORDER BY sequence DESC LIMIT 1").get(execution)!;
  const cents = db.prepare<[number], number>("SELECT netCents FROM taken WHERE id = ?").pluck().get(pack.taken_id)!, named = db.prepare<[number], string>("SELECT payer FROM sendings WHERE execution = ? AND state = 'delivered'").pluck().get(execution);
  const said = ["delivered", "refused", "accepted", "rejected"].includes(step.state), money = step.state === "paid" ? { payer: named ?? PAYER, cents, payment: transfer(before?.sequence ?? 0) } : step.state === "delivered" ? { payer: PAYER, cents } : {};
  const row = { sequence: (before?.sequence ?? 0) + 1, taken_id: pack.taken_id, execution, reason: null, recipient: pack.recipient!, package_sha256: pack.package_sha256!, package_bytes: pack.package_bytes!,
    receipt_sha256: said ? RECEIPT : null, payer: null, cents: null, payment: null, at_ms: clock, previous_sha256: before?.sha256 ?? null, ...money, ...step } as Omit<Sending, "sha256">;
  db.prepare(`INSERT INTO sendings (${[...SENDING_FIELDS, "sha256"].join(",")}) VALUES (${[...SENDING_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run({ ...row, sha256: sendingDigest(row) });
}
/** The row that says why a result went, past the registry. */
function putGone(db: Database.Database, execution: number, reason: string): void {
  const before = db.prepare<[], Delivery>("SELECT * FROM deliveries ORDER BY sequence DESC LIMIT 1").get()!, taken_id = db.prepare<[number], number>("SELECT taken_id FROM executions WHERE sequence = ?").pluck().get(execution)!;
  const row = { sequence: before.sequence + 1, taken_id, execution, state: "withdrawn", reason, recipient: null, ad_sha256: null, package_sha256: null, package_bytes: null, rest_sha256: "1".repeat(64), at_ms: clock, previous_sha256: before.sha256 } as Omit<Delivery, "sha256">;
  db.prepare(`INSERT INTO deliveries (${[...DELIVERY_FIELDS, "sha256"].join(",")}) VALUES (${[...DELIVERY_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run({ ...row, sha256: deliveryDigest(row) });
}

describe("the order of the steps", () => {
  const STEPS: Step[] = [{ state: "sending" }, { state: "absent", reason: "not_sent" }, { state: "absent", reason: "not_there" }, { state: "delivered" }, { state: "delivered", reason: "other_package" }, { state: "refused" }, { state: "accepted" }, { state: "rejected" }, { state: "paid" }];
  /** The plan in its own words, written apart from the program. */
  function mayCome(before: readonly Step[], { state }: Step): boolean {
    const names = before.map(each => each.state), tries = names.filter(name => name === "sending").length, mayHaveLeft = tries - before.filter(each => each.reason === "not_sent").length;
    if (names.includes("refused")) return false;
    if (names.includes("delivered")) return state === "paid" ? !names.includes("paid") : (state === "accepted" || state === "rejected") && !names.includes("accepted") && !names.includes("rejected");
    if (state === "sending") return names.at(-1) !== "sending" && mayHaveLeft < 3 && tries < 20;
    return state === "absent" ? names.at(-1) === "sending" : (state === "delivered" || state === "refused") && tries > 0;
  }
  /** Tries every step after every history that the plan allows, up to eight steps. */
  function walk(db: Database.Database, execution: number, comes: (step: Step) => boolean): { yes: number; no: number } {
    const tried = { yes: 0, no: 0 };
    const go = (before: readonly Step[]) => { for (const step of STEPS) {
      db.exec("SAVEPOINT step"); const may = mayCome(before, step), all = [...before, step];
      if (comes(step) !== may) throw new Error(`${may ? "refused" : "allowed"}: ${all.map(each => each.reason ?? each.state).join(", ")}`);
      tried[may ? "yes" : "no"]++; if (may && all.length < 8) go(all);
      db.exec("ROLLBACK TO step; RELEASE step");
    } };
    go([]); return tried;
  }
  const gone = (step: Step) => step.state === "delivered" || step.state === "refused";
  it("is the plan's, by the guards alone and by the replay alone", () => {
    const one = packed(1); shut();
    const guards = raw(db => walk(db, one, step => { try { put(db, one, step); } catch (error) { expect(String(error)).toContain("invalid sending step"); return false; } if (gone(step)) putGone(db, one, step.state); sendingsOf(db); return true; }));
    const replay = raw(db => walk(db, one, step => { put(db, one, step); if (gone(step)) putGone(db, one, step.state); try { sendingsOf(db); return true; } catch { return false; } }), "sendings", "deliveries");
    expect(guards).toEqual(replay); expect(guards.yes).toBeGreaterThan(350); expect(guards.no).toBeGreaterThan(1_000); again(); expect(registry.sendings()).toEqual([]);
  }, 60_000);
  it("has twenty tries in all when nothing ever left", () => {
    const one = packed(1); shut(); const twenty = (db: Database.Database) => { for (let i = 0; i < 20; i++) { put(db, one, { state: "sending" }); put(db, one, { state: "absent", reason: "not_sent" }); } sendingsOf(db); };
    raw(db => { db.exec("BEGIN"); twenty(db); expect(() => put(db, one, { state: "sending" })).toThrow(/invalid sending step/); db.exec("ROLLBACK"); });
    raw(db => { db.exec("BEGIN"); twenty(db); put(db, one, { state: "sending" }); expect(() => sendingsOf(db)).toThrow(/Invalid sending history/); db.exec("ROLLBACK"); }, "sendings");
  });
});

describe("a package on its way", () => {
  it("is noted before it leaves: the noted package, while AFTERZERO is on, inside the hours and before the deadline", () => {
    const one = finish(1, { dueMs: NOW + 30 * 60 * MINUTE }), no = (made = MADE) => expect(() => registry.startSending(one, made)).toThrow(); no(); registry.pack(one, AD, MADE);
    no({ ...MADE, sha256: "0".repeat(64) }); no({ ...MADE, bytes: 5_001 }); registry.setLimits(policyFor()); no(); registry.enable(); const { startMs, endMs } = registry.status().hours!; clock = endMs; no();
    clock = startMs + 1_440 * MINUTE; expect(registry.status().open).toBe(true); clock = NOW + 30 * 60 * MINUTE; no(); clock -= 1; expect(registry.sendings()).toEqual([]);
    const { generation } = registry.executionHead(), step = registry.startSending(one, MADE); expect(registry.executionHead().generation).toBe(generation + 1);
    expect(step).toMatchObject({ sequence: 1, taken_id: 1, execution: one, state: "sending", reason: null, recipient: request(1), package_sha256: MADE.sha256, package_bytes: 5_000, receipt_sha256: null, payer: null, at_ms: clock });
    expect(registry.sendings()).toEqual([step]); expect(registry.waiting()[0].sending).toEqual(step); expect(registry.result(one)).toBe(result); no(); expect(() => registry.pack(one, AD, { ...MADE, bytes: 6_000 })).toThrow(); // Its bytes never change from here on.
  });
  it("is the newest one that was noted, when the program made another one meanwhile", () => {
    const one = packed(1), newer = { sha256: "0".repeat(64), bytes: 5_100 }; registry.pack(one, AD, newer); expect(() => registry.startSending(one, MADE)).toThrow(); shut();
    raw(db => expect(() => put(db, one, { state: "sending", package_sha256: MADE.sha256, package_bytes: MADE.bytes })).toThrow(/invalid sending step/)); again(); expect(registry.startSending(one, newer)).toMatchObject({ package_sha256: newer.sha256, package_bytes: 5_100 });
  });
  it("belongs to its request for good: no other result, no other job and no other ad of it", () => {
    const one = packed(1), two = finish(2, {}, 1), other = packed(3); registry.pack(two, OTHER_AD, MADE); expect(takes(4, 4, 1)).toMatchObject({ taken: [{ id: 4 }] }); expect(registry.done(request(1), "9".repeat(64))).toBe(false);
    registry.startSending(one, MADE); expect(registry.waiting().map(each => each.execution)).toEqual([one, other]); expect(last(registry.deliveries())).toMatchObject({ execution: two, state: "withdrawn", reason: "duplicate" }); expect(registry.executions()[two - 1].payload).toBe(REMOVED);
    expect(registry.status().taken.map(({ id, state }) => [id, state])).toEqual([[1, "completed"], [2, "completed"], [3, "completed"], [4, "expired"]]);
    const over = () => { expect(takes(5, 5, 1)).toEqual({ withheld: "active", ref: "r000005" }); expect(registry.done(request(1), "9".repeat(64))).toBe(true); expect([1, 2, 4, 5].map(n => registry.over().has(basis(n)))).toEqual([true, true, true, true]); };
    over(); registry.settleSending(one, { state: "absent", reason: "not_sent" }); over(); registry.startSending(one, MADE); registry.settleSending(one, { state: "refused", receipt_sha256: RECEIPT }); over(); expect(registry.over().has(basis(6))).toBe(false);
    vi.spyOn(registry, "over").mockReturnValue(new Set()); expect(() => takes(5, 5, 1)).toThrow(); expect(registry.status().total).toBe(4); // The guard of the table says so too.
  });
  it.each<[string, Outcome, string]>([["receipt", { state: "delivered", receipt_sha256: RECEIPT }, "delivered"], ["receipt for another package", { state: "delivered", receipt_sha256: RECEIPT, reason: "other_package" }, "delivered"], ["refusal", { state: "refused", receipt_sha256: RECEIPT }, "refused"]])(
    "leaves nothing of the customer's here after a %s", (_, outcome, reason) => {
      const one = packed(1), left = () => [file(), `${file()}-wal`].filter(each => fs.existsSync(each)).some(each => fs.readFileSync(each).includes(MARK)); registry.startSending(one, MADE); expect(left()).toBe(true);
      const { generation } = registry.executionHead(); registry.settleSending(one, outcome); expect(registry.executionHead().generation).toBe(generation + 1); expect(left()).toBe(false); expect(registry.waiting()).toEqual([]);
      expect(last(registry.deliveries())).toMatchObject({ state: "withdrawn", reason, execution: one }); expect(() => registry.settleSending(one, outcome)).toThrow(); shut(); again(); expect(last(registry.sendings())).toMatchObject(outcome);
    });
  it("is not too late and not given up for room while nobody knows what became of it", () => {
    const one = packed(1, { dueMs: NOW + 60 * MINUTE }), late = () => { const report = nothingDelivered(); withdrawOverdue(registry, report); return report.withdrawn; }; registry.startSending(one, MADE); clock = NOW + 60 * MINUTE; vi.spyOn(registry, "room").mockReturnValue(0);
    expect(() => registry.withdraw(one, "too_late")).toThrow(); expect(() => registry.withdraw(one, "room", OTHER_AD)).toThrow(); expect(late()).toBe(0); registry.settleSending(one, { state: "absent", reason: "not_there" }); expect(() => registry.startSending(one, MADE)).toThrow(); expect(late()).toBe(1); expect(last(registry.deliveries()).reason).toBe("too_late");
    const two = packed(2); registry.startSending(two, MADE); registry.settleSending(two, { state: "absent", reason: "not_there" }); registry.withdraw(two, "room", OTHER_AD); expect(takes(3, 2, 2)).toMatchObject({ withheld: "active" }); // It was on its way once, so it is not done again.
  });
  it.each(["the owner's cancel", "30 days"])("may still arrive after %s", why => {
    const one = packed(1); registry.startSending(one, MADE); if (why === "30 days") { clock += KEEP_MS; withdrawOverdue(registry, nothingDelivered()); } else registry.cancel(1);
    expect(registry.waiting()).toEqual([]); expect(registry.executions()[one - 1].payload).toBe(REMOVED); const deliveries = registry.deliveries(); expect(last(deliveries).reason).toBe(why === "30 days" ? "kept_too_long" : "cancelled"); expect(last(registry.sendings()).state).toBe("sending");
    registry.settleSending(one, { state: "absent", reason: "not_there" }); expect(() => registry.startSending(one, MADE)).toThrow(); registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT, payer: PAYER, cents: 1 }); expect(registry.deliveries()).toEqual(deliveries); shut(); again(); expect(registry.sendings()).toHaveLength(3);
  });
  it("ends after three that may have left and that the service does not have, and a late one still counts", () => {
    const one = packed(1), turn = (reason: "not_sent" | "not_there") => { registry.startSending(one, MADE); registry.settleSending(one, { state: "absent", reason }); };
    for (const reason of ["not_sent", "not_there", "not_sent", "not_there", "not_sent"] as const) turn(reason); expect(registry.waiting()).toHaveLength(1); turn("not_there"); expect(registry.waiting()).toEqual([]); expect(last(registry.deliveries()).reason).toBe("not_received");
    registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT }); expect(last(registry.sendings())).toMatchObject({ sequence: 13, state: "delivered" }); expect(registry.deliveries()).toHaveLength(2);
    const two = packed(2); for (let i = 0; i < 20; i++) { expect(registry.waiting()).toHaveLength(1); registry.startSending(two, MADE); registry.settleSending(two, { state: "absent", reason: "not_sent" }); } expect(registry.waiting()).toEqual([]); expect(last(registry.deliveries())).toMatchObject({ execution: two, reason: "not_received" });
  });
  it("takes one answer and one payment, and one transfer pays one job", () => {
    const [one, two, three] = [packed(1), packed(2), packed(3)], cents = registry.status().taken[0].netCents, paid = { state: "paid", payer: PAYER, cents, payment: transfer(7) } as const, answer = (state: "accepted" | "rejected") => ({ state, receipt_sha256: RECEIPT }) as const;
    expect(() => registry.settleSending(one, { state: "sending" } as unknown as Outcome)).toThrow(); // A sending begins in one way only.
    for (const each of [one, two, three]) registry.startSending(each, MADE); for (const each of [answer("accepted"), paid]) expect(() => registry.settleSending(one, each)).toThrow();
    registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT, payer: PAYER, cents }); registry.settleSending(two, { state: "delivered", receipt_sha256: RECEIPT, payer: PAYER, cents: cents + 1 }); registry.settleSending(three, { state: "delivered", receipt_sha256: RECEIPT });
    for (const change of [{ payer: `0x${"9".repeat(40)}` }, { cents: cents + 1 }, { payment: `0x${"d".repeat(64)}:07` }, { payment: `0x${"D".repeat(64)}:7` }, { payment: `0x${"d".repeat(64)}` }]) expect(() => registry.settleSending(one, { ...paid, ...change }), JSON.stringify(change)).toThrow();
    registry.settleSending(one, paid); expect(() => registry.settleSending(one, { ...paid, payment: transfer(8) })).toThrow(); registry.settleSending(one, answer("rejected")); expect(() => registry.settleSending(one, answer("accepted"))).toThrow(); // The money may come before the answer.
    registry.settleSending(two, answer("accepted")); expect(() => registry.settleSending(two, paid)).toThrow(); registry.settleSending(two, { ...paid, payment: transfer(8) }); expect(() => registry.settleSending(three, { ...paid, payment: transfer(9) })).toThrow(); // Its receipt named nobody who pays.
    expect(registry.sendings().map(each => each.state)).toEqual(["sending", "sending", "sending", "delivered", "delivered", "delivered", "paid", "rejected", "accepted", "paid"]);
  });
});

describe("a result that was given up for room", () => {
  it("is made once more for the same ad, and after a second time it is over", () => {
    const one = packed(1); vi.spyOn(registry, "room").mockReturnValue(0); const failed = () => registry.over().has(basis(1)); expect([registry.done(request(1), AD), failed()]).toEqual([true, true]);
    registry.withdraw(one, "room", OTHER_AD); expect([registry.done(request(1), AD), failed()]).toEqual([false, false]); const two = finish(2, {}, 1, 1); expect(two).toBe(one + 2); expect(failed()).toBe(true); registry.pack(two, AD, MADE); expect(registry.done(request(1), AD)).toBe(true);
    expect(takes(3, 1, 1)).toMatchObject({ withheld: "active" }); registry.withdraw(two, "room", OTHER_AD); expect([registry.done(request(1), AD), failed()]).toEqual([true, true]); expect(takes(3, 1, 1)).toMatchObject({ withheld: "active" }); expect(registry.done(request(1), OTHER_AD)).toBe(false);
    vi.spyOn(registry, "over").mockReturnValue(new Set()); expect(() => takes(3, 1, 1)).toThrow(); shut(); again(); expect(registry.status().total).toBe(2);
  });
  it("is not made again when it went for another reason, is still here or never came to be", () => {
    packed(1, { dueMs: NOW + 60 * MINUTE }); packed(2); packed(3); finish(4, {}, 4, 4, true); clock = NOW + 60 * MINUTE; withdrawOverdue(registry, nothingDelivered()); registry.cancel(2);
    for (const n of [1, 3, 4]) expect(takes(5, n, n)).toMatchObject({ withheld: "active" }); expect(takes(5, 2, 2)).toMatchObject({ withheld: "cancelled" });
    vi.spyOn(registry, "over").mockReturnValue(new Set()); for (const n of [1, 3, 4]) expect(() => takes(5, n, n), String(n)).toThrow(); expect(registry.status().total).toBe(4); // The guard of the table says so too.
  });
});

describe("a full log", () => {
  it.each(["executions", "deliveries", "sendings"])("of %s takes no new job when fewer than 1,000 rows are left", table => {
    const one = packed(1); registry.startSending(one, MADE); const columns = raw(db => db.prepare<[], { name: string }>(`SELECT name FROM pragma_table_info('${table}') WHERE name != 'sequence'`).all().map(each => each.name).join(","));
    const upTo = (n: number) => raw(db => db.exec(`DELETE FROM ${table} WHERE sequence > 10; INSERT INTO ${table} (sequence, ${columns}) SELECT ${n}, ${columns} FROM ${table} WHERE sequence = 1`), table);
    upTo(99_001); expect(takes(2, 2, 2)).toEqual({ withheld: "log_full", ref: null }); expect(registry.status().total).toBe(1); upTo(99_000); expect(takes(2, 2, 2)).toMatchObject({ taken: [{ id: 2 }] });
  });
  it("still ends everything that was begun", () => {
    const one = packed(1); takes(2, 2, 2); shut();
    raw(db => db.transaction(() => { // Another version of the same package, again and again.
      let before = db.prepare<[], Delivery>("SELECT * FROM deliveries").get()!; const insert = db.prepare(`INSERT INTO deliveries VALUES (${[...DELIVERY_FIELDS, "sha256"].map(key => "@" + key).join(",")})`);
      while (before.sequence < 99_500) { const { sha256: previous_sha256, ...rest } = before, row = { ...rest, sequence: before.sequence + 1, package_bytes: 1 + before.sequence % 9_000, previous_sha256 }; before = { ...row, sha256: deliveryDigest(row) }; insert.run(before); }
    })(), "deliveries"); again(); expect(takes(3, 3, 3)).toEqual({ withheld: "log_full", ref: null });
    const made = registry.waiting()[0].packed!; registry.startSending(one, { sha256: made.package_sha256!, bytes: made.package_bytes! }); registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT }); expect(registry.deliveries()).toHaveLength(99_501); registry.cancel(2); expect(registry.waiting()).toEqual([]);
  }, 60_000);
});

describe("the guards of version 6", () => {
  const S = { state: "sending" }, D = { state: "delivered" }, T = "d".repeat(64), LATE = NOW + 60 * MINUTE;
  it.each<[string, Step[], Step]>([
    ["number", [S], { ...D, sequence: 3 }], ["link", [S], { ...D, previous_sha256: "0".repeat(64) }], ["job", [], { ...S, taken_id: 2 }], ["way back", [], { ...S, recipient: request(2) }], ["package", [], { ...S, package_sha256: "0".repeat(64) }], ["size", [], { ...S, package_bytes: 1 }],
    ["execution that is not verified", [], { ...S, execution: 1 }], ["state", [], { state: "sent" }], ["state after a receipt", [S, D], { state: "sent" }], ["reason for a sending", [], { ...S, reason: "not_sent" }], ["absence without a reason", [S], { state: "absent" }], ["reason for an absence", [S], { state: "absent", reason: "other_package" }],
    ["reason for a receipt", [S], { ...D, reason: "not_there" }], ["reason for a refusal", [S], { state: "refused", reason: "not_there" }], ["receipt before anything came back", [], { ...S, receipt_sha256: RECEIPT }], ["delivery without a receipt", [S], { ...D, receipt_sha256: null }], ["receipt that is no digest", [S], { ...D, receipt_sha256: "x" }],
    ["refusal without a word", [S], { state: "refused", receipt_sha256: null }], ["answer without a word", [S, D], { state: "accepted", receipt_sha256: null }], ["payer without a sum", [S], { ...D, cents: null }], ["sum without a payer", [S], { ...D, payer: null }], ["sum of nothing", [S], { ...D, cents: 0 }], ["payer that is no address", [S], { ...D, payer: `0x${"C".repeat(40)}` }],
    ["payer of a sending", [], { ...S, payer: PAYER, cents: 1 }], ["payment of a delivery", [S], { ...D, payment: transfer(1) }], ["payment without a transfer", [S, D], { state: "paid", payment: null }], ["payment with a receipt", [S, D], { state: "paid", receipt_sha256: RECEIPT }], ["payment without a payer", [S, D], { state: "paid", payer: null, cents: null }],
    ["payment by somebody else", [S, D], { state: "paid", payer: `0x${"9".repeat(40)}` }], ["payment of another sum", [S, D], { state: "paid", cents: 999 }], ["payment when nobody was named", [S, { ...D, payer: null, cents: null }], { state: "paid" }], ["transfer with a second spelling", [S, D], { state: "paid", payment: `0x${T}:07` }], ["transfer in capitals", [S, D], { state: "paid", payment: `0x${"D".repeat(64)}:7` }],
    ["transfer without its place", [S, D], { state: "paid", payment: `0x${T}777` }], ["sending at its deadline", [], { ...S, at_ms: LATE }], ["time", [], { ...S, at_ms: -1 }],
  ])("and the replay refuse a wrong %s", (_, before, step) => {
    const one = packed(1, { dueMs: LATE }); packed(2); shut(); const start = (db: Database.Database) => { db.exec("BEGIN"); for (const each of before) { put(db, one, each); if (each.state === "delivered") putGone(db, one, "delivered"); } sendingsOf(db); };
    const wrong = (db: Database.Database) => put(db, one, step), gone = (db: Database.Database) => { if (step.state === "delivered" || step.state === "refused") putGone(db, one, step.state); };
    raw(db => { start(db); expect(() => wrong(db)).toThrow(/invalid sending step|constraint/i); db.exec("ROLLBACK"); }); raw(db => { start(db); wrong(db); gone(db); expect(() => sendingsOf(db)).toThrow(); db.exec("ROLLBACK"); }, "sendings", "deliveries");
  });
  it("refuse a second result of a request, a transfer that paid another job, a change and a deletion", () => {
    const one = packed(1), two = finish(2, {}, 1), three = packed(3); registry.pack(two, OTHER_AD, MADE); shut(); const both = (db: Database.Database) => { put(db, one, S); put(db, two, S); };
    raw(db => { db.exec("BEGIN"); expect(() => both(db)).toThrow(/invalid sending step/); db.exec("ROLLBACK"); }); raw(db => { db.exec("BEGIN"); both(db); expect(() => sendingsOf(db)).toThrow(); db.exec("ROLLBACK"); }, "sendings");
    raw(db => { for (const each of [one, three]) { put(db, each, S); put(db, each, D); putGone(db, each, "delivered"); } put(db, one, { state: "paid", payment: transfer(7) }); expect(() => put(db, three, { state: "paid", payment: transfer(7) })).toThrow(/UNIQUE/); for (const sql of ["UPDATE sendings SET at_ms = 1", "DELETE FROM sendings"]) expect(() => db.exec(sql)).toThrow(/never change|are kept/); });
  });
  it("refuse to begin for a cancelled job and for a result that is gone, each by itself", () => {
    const [one, two, three] = [packed(1), packed(2), packed(3)]; shut(); raw(db => { db.exec("UPDATE taken SET state = 'cancelled' WHERE id = 1"); }, "taken");
    raw(db => { putGone(db, two, "kept_too_long"); for (const each of [one, two]) expect(() => put(db, each, S)).toThrow(/invalid sending step/); put(db, three, S); });
  });
  it("leave no room for a column that the replay does not know", () => {
    const one = packed(1); shut(); raw(db => { db.exec("BEGIN"); put(db, one, S); sendingsOf(db); db.exec("ALTER TABLE sendings ADD COLUMN more TEXT"); expect(() => sendingsOf(db)).toThrow(/Invalid sending history/); db.exec("ROLLBACK"); });
  });
  it.each<[string, Step[], string]>([["cancelled", [], "cancelled"], ["delivered", [S], "delivered"], ["refused", [S], "refused"], ["not received", [S, { state: "absent", reason: "not_there" }], "not_received"], ["too late", [S], "too_late"], ["given up for room", [S], "room"], ["a duplicate", [S], "duplicate"], ["gone without a reason", [], null as unknown as string]])(
    "refuse a result that is %s when it is not", (_, before, reason) => { const one = packed(1); shut(); raw(db => { for (const each of before) put(db, one, each); expect(() => putGone(db, one, reason)).toThrow(/invalid delivery step/); }); });
  /** Past the guards: whatever is altered, the next opening notices. */
  it.each(SENDING_FIELDS)("notice a changed %s", name => {
    const one = packed(1); packed(2); registry.startSending(one, MADE); registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT, payer: PAYER, cents: 3 }); shut();
    const values: Partial<Record<string, unknown>> = { sequence: 7, taken_id: 2, execution: 4, state: "refused", reason: "other_package", recipient: request(2), package_bytes: 4_999, payer: `0x${"9".repeat(40)}`, cents: 4, payment: transfer(1), at_ms: NOW - 1 };
    expect(raw(db => db.prepare(`UPDATE sendings SET ${name} = ? WHERE sequence = 2`).run(values[name] ?? "0".repeat(64)).changes, "sendings")).toBe(1); expect(again).toThrow();
  });
  it("notice a result that arrived and is still here, and one that went for a reason its sending does not give", () => {
    const one = packed(1), two = packed(2); registry.cancel(2); shut(); raw(db => { put(db, one, S); }); again(); shut(); const copy = fs.readFileSync(file()); raw(db => put(db, one, D)); expect(again).toThrow();
    for (const reason of ["delivered", "refused", "not_received", "duplicate"]) {
      for (const each of ["", "-wal", "-shm"]) fs.rmSync(file() + each, { force: true }); fs.writeFileSync(file(), copy, { mode: 0o600 }); again(); shut();
      raw(db => { const { sha256: _, ...row } = db.prepare<[number], Delivery>("SELECT * FROM deliveries WHERE execution = ? AND state = 'withdrawn'").get(two)!, other = { ...row, reason } as Omit<Delivery, "sha256">; db.prepare("UPDATE deliveries SET reason = ?, sha256 = ? WHERE sequence = ?").run(reason, deliveryDigest(other), row.sequence); }, "deliveries");
      expect(again, reason).toThrow();
    }
  });
});

describe("another version, another place", () => {
  const rows = (db: Database.Database, version: number) => { const known = new Database(":memory:"); for (const sql of REGISTRY_VERSIONS.slice(0, version)) known.exec(sql); const names = known.prepare<[], string>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").pluck().all(); known.close();
    return Object.fromEntries(names.map(name => [name, db.prepare<[], Record<string, unknown>>(`SELECT * FROM ${name}`).all()])); };
  /** The same history as an older version would hold it: its own tables and guards, and every row that has a place there. */
  function down(version: number): ReturnType<typeof rows> {
    const old = raw(db => rows(db, version)); for (const each of ["", "-wal", "-shm"]) fs.rmSync(file() + each, { force: true }); fs.writeFileSync(file(), "", { mode: 0o600 });
    const db = new Database(file()); db.pragma("foreign_keys = OFF"); for (const sql of REGISTRY_VERSIONS.slice(0, version)) db.exec(sql); const guards = guardsOf(db, ...Object.keys(old)); for (const { name } of guards) db.exec(`DROP TRIGGER ${name}`);
    for (const [name, all] of Object.entries(old)) for (const row of all) db.prepare(`INSERT INTO ${name} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(key => "@" + key).join(",")})`).run(row);
    for (const { sql } of guards) db.exec(sql); db.close(); return old;
  }
  it.each([1, 2, 3, 4, 5])("comes up from version %i with every row, in one step", version => {
    takes(1, 1, 1); takes(2, 2, 2); registry.cancel(1); registry.memory.put(sha256(["words"]), { skill: "cleanup" } as never); if (version > 3) { finish(3); packed(4); if (version > 4) { packed(5); registry.cancel(5); } }
    const { generation } = registry.executionHead(); shut(); const before = down(version); expect(Object.values(before).flat().length).toBeGreaterThan(3); again(); expect(registry.executionHead().generation).toBe(generation + 1);
    const after = raw(db => { expect(db.pragma("user_version", { simple: true })).toBe(6); return rows(db, version); }); const { meta, ...others } = after, { meta: old, ...kept } = before; expect(others).toEqual(kept); expect(meta).toEqual([{ ...old[0], generation: generation + 1 }]);
    if (version > 3) { const four = registry.waiting().find(each => each.job.ref === "r000004")!; registry.pack(four.execution, AD, MADE); registry.startSending(four.execution, MADE); } expect(registry.sendings()).toHaveLength(version > 3 ? 1 : 0);
  });
  it("keeps an open sending through a backup and its restore, and hears of it while it is off", () => {
    const one = packed(1), two = packed(2); registry.startSending(one, MADE); registry.startSending(two, MADE); registry.settleSending(two, { state: "delivered", receipt_sha256: RECEIPT, payer: PAYER, cents: 3 }); registry.setLimits(policyFor()); const kept = registry.sendings(), copy = path.join(root, "copy"); registry.backup(copy); shut();
    registry = WorkRegistry.restore({ ...place, root: path.join(root, "second") }, copy); expect(registry.status()).toMatchObject({ on: false, off: "restored" }); expect(registry.sendings()).toEqual(kept); expect(registry.waiting()).toMatchObject([{ execution: one, sending: { state: "sending" } }]);
    registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT }); expect(registry.waiting()).toEqual([]);
  });
  it("has one writer, and who only looks changes nothing", () => {
    const one = packed(1); registry.startSending(one, MADE); expect(() => WorkRegistry.open(place)).toThrow(); const view = WorkRegistry.view(place);
    try { expect(view.sendings()).toEqual(registry.sendings()); expect(() => view.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT })).toThrow(); expect(() => view.startSending(one, MADE)).toThrow(); registry.settleSending(one, { state: "delivered", receipt_sha256: RECEIPT }); expect(view.sendings()).toHaveLength(2); } finally { view.close(); }
  });
});
