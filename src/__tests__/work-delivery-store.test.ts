/** Registry version 5 (E4e.2): how a finished job was packed, when its result may be deleted, and that deleted means gone. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adSha256, packageOf, packResult, withdrawOverdue, nothingDelivered } from "../economy/work/delivery.js";
import { DELIVERY_FIELDS, deliveryDigest, KEEP_MS, type Delivery } from "../economy/work/delivery-records.js";
import { EXECUTION_FIELDS, REMOVED, resultDigest } from "../economy/work/execution-records.js";
import type { Decided } from "../economy/work/policy.js";
import { REGISTRY_VERSIONS, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { sha256 } from "../economy/work/store.js";
import { decided, policyFor } from "./work-policy-fixture.js";
import { order } from "./work-source-server.js";

const NOW = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000, MARK = "Marked-by-the-customer", AD = "a".repeat(64), MADE = { sha256: "f".repeat(64), bytes: 5_000 };
const source = `order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\nORD-000001,1,2024-02-29,ABC-001,${MARK},1,0.10,East\r\n`;
const evidence = { records: 1, kept: 1, duplicates: 0, conflicts: 0, invalid: 0, units: 1, valueCents: 10, orders: 1 };
const payload = (pad = 0) => JSON.stringify({ source, candidate: { cleaned: source, accounting: "", exceptions: "" }, evidence: pad ? { ...evidence, pad: "x".repeat(pad) } : evidence });
const basis = (n: number) => sha256(["basis", n]), request = (n: number) => `o0001:${sha256(["request", n])}`;
let root: string, place: Place, registry: WorkRegistry, clock: number;
const shut = () => registry.close(), again = () => { registry = WorkRegistry.open(place); }, file = () => path.join(place.root, "work.db");
/** A look or a change past the registry, with its guards in the way unless `without` names them. They are put back as they were. */
function raw<T>(work: (db: Database.Database) => T, ...without: string[]): T {
  const db = new Database(file());
  try {
    const guards = without.map(name => db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name = ?").pluck().get(name)!);
    for (const name of without) db.exec(`DROP TRIGGER ${name}`);
    const result = work(db); for (const sql of guards) db.exec(sql); return result;
  } finally { db.close(); }
}
/** Takes a job and finishes it. Returns the number of its verified execution. */
function finish(n: number, change: Partial<Decided> = {}, pad = 0): number {
  registry.see([{ basis: basis(n), request: request(n) }]);
  const answer = registry.take([decided(n, { basisSha256: basis(n), ...change })]), head = registry.executions().length; if (!("taken" in answer)) throw new Error(answer.withheld);
  const claim = registry.claimExecution({ taken_id: answer.taken[0].id, owner: "local-test", epoch: "e".repeat(64), revision: 1, last_step: 2, basis_sha256: basis(n), capability_sha256: "c".repeat(64), input_sha256: sha256(["work-input-1", source]) }, head);
  return registry.finishExecution(claim, head + 1, "verified", null, payload(pad), resultDigest(payload(pad))).sequence;
}
beforeEach(() => {
  clock = NOW; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-delivery-store-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable();
});
afterEach(() => { try { registry.close(); } catch { /* It was closed by the test. */ } vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("how a result was packed", () => {
  it("is noted once for its ad, with the way back that the registry itself saw", () => {
    const done = finish(1); expect(registry.waiting()).toMatchObject([{ execution: done, doneMs: NOW, job: { id: 1, state: "completed" }, packed: null }]);
    const first = registry.pack(done, AD, MADE), { generation } = registry.executionHead();
    expect(first).toMatchObject({ sequence: 1, taken_id: 1, execution: done, state: "packed", reason: null, recipient: request(1), ad_sha256: AD, package_sha256: MADE.sha256, package_bytes: 5_000, rest_sha256: null, previous_sha256: null });
    expect(registry.pack(done, AD, MADE)).toEqual(first); expect(registry.executionHead().generation).toBe(generation); // The same again is no step.
    const later = registry.pack(done, AD, { ...MADE, sha256: "d".repeat(64) }); expect(later).toMatchObject({ sequence: 2, previous_sha256: first.sha256 });
    expect(registry.waiting()[0].packed).toEqual(later); shut(); again(); expect(registry.deliveries()).toEqual([first, later]);
  });
  it("is refused for another ad, an unknown result, a cancelled job and a size that cannot be", () => {
    const done = finish(1); registry.pack(done, AD, MADE);
    for (const wrong of [() => registry.pack(done, "b".repeat(64), MADE), () => registry.pack(done, "b", MADE), () => registry.pack(done - 1, AD, MADE), () => registry.pack(99, AD, MADE), () => registry.pack(done, AD, { ...MADE, bytes: 0 }),
      () => registry.pack(done, AD, { ...MADE, bytes: 1_048_577 }), () => registry.pack(done, AD, { ...MADE, sha256: "" })]) expect(wrong).toThrow();
    expect(registry.deliveries()).toHaveLength(1); registry.cancel(1); expect(() => registry.pack(done, AD, { ...MADE, bytes: 6_000 })).toThrow();
  });
  it("comes from the stored result alone", () => {
    const done = finish(1), ad = order(); packResult(registry, done, ad, "synthetic");
    const { sha256: made, bytes } = packageOf(payload(), "synthetic"); expect(registry.waiting()[0].packed).toMatchObject({ ad_sha256: adSha256(ad), package_sha256: made, package_bytes: bytes });
  });
  it("needs a job that the registry saw at a source", () => {
    registry.take([decided(1, { basisSha256: basis(1) })]); const claim = registry.claimExecution({ taken_id: 1, owner: "o", epoch: "e".repeat(64), revision: 1, last_step: 2, basis_sha256: basis(1), capability_sha256: "c".repeat(64), input_sha256: sha256(["work-input-1", source]) }, 0);
    registry.finishExecution(claim, 1, "verified", null, payload(), resultDigest(payload())); expect(() => registry.pack(2, AD, MADE)).toThrow(); expect(registry.deliveries()).toEqual([]);
  });
});

describe("a result that cannot go out any more", () => {
  const cases = { too_late: () => { clock = NOW + 60 * MINUTE; }, kept_too_long: () => { clock = NOW + KEEP_MS; } };
  it.each(Object.keys(cases) as (keyof typeof cases)[])("is deleted when it is %s, and its record stays", reason => {
    const done = finish(1, reason === "too_late" ? { dueMs: NOW + 60 * MINUTE } : {}), other = finish(2); registry.pack(done, AD, MADE); const before = registry.executions();
    const none = nothingDelivered(); withdrawOverdue(registry, none); expect(none.withdrawn).toBe(0); expect(() => registry.withdraw(done, reason)).toThrow();
    cases[reason](); clock -= 1; expect(() => registry.withdraw(done, reason)).toThrow(); clock += 1;
    const report = nothingDelivered(); withdrawOverdue(registry, report); expect(report).toMatchObject({ withdrawn: reason === "kept_too_long" ? 2 : 1 });
    expect(registry.deliveries()[1]).toMatchObject({ execution: done, state: "withdrawn", reason, recipient: null, package_sha256: null });
    const now = registry.executions(); expect(now[done - 1]).toEqual({ ...before[done - 1], payload: REMOVED }); expect(now).toHaveLength(before.length);
    expect(() => registry.result(done)).toThrow(); expect(() => registry.withdraw(done, reason)).toThrow(); expect(() => registry.pack(done, AD, MADE)).toThrow();
    if (reason !== "kept_too_long") { expect(registry.waiting().map(each => each.execution)).toEqual([other]); expect(registry.result(other)).toBe(payload()); }
    shut(); again(); expect(registry.executions()).toEqual(now); // Its row is checked without the result from now on.
  });
  it("is deleted together with the cancel of its request, and nothing is packed after it", () => {
    const done = finish(1), other = finish(2); registry.pack(done, AD, MADE); const { generation } = registry.executionHead(); registry.cancel(1); expect(registry.executionHead().generation).toBe(generation + 1); // One step, not two.
    expect(registry.deliveries()).toMatchObject([{ state: "packed" }, { state: "withdrawn", reason: "cancelled", execution: done }]); expect(() => registry.result(done)).toThrow(); expect(registry.result(other)).toBe(payload());
    expect(() => registry.withdraw(done, "cancelled")).toThrow(); expect(registry.cancelled(request(1))).toBe(true); expect(registry.cancelled(request(2))).toBe(false);
  });
  it("is not deleted for a reason that does not hold", () => {
    const done = finish(1, { dueMs: NOW + 60 * MINUTE }); for (const reason of ["cancelled", "too_late", "kept_too_long", "room", "x" as "room"] as const) expect(() => registry.withdraw(done, reason), reason).toThrow();
    expect(registry.result(done)).toBe(payload()); expect(registry.deliveries()).toEqual([]);
  });
  it("gives its room back, and only a full store may ask for that", () => {
    const all = Array.from({ length: 15 }, (_, i) => finish(i + 1, {}, 1_040_000)); expect(registry.room()).toBe(1); registry.pack(all[0], AD, MADE); const other = "b".repeat(64); expect(() => registry.withdraw(all[0], "room", other)).toThrow();
    all.push(finish(16, {}, 1_040_000)); expect(registry.room()).toBe(0);
    for (const wrong of [undefined, AD, "b"]) expect(() => registry.withdraw(all[0], "room", wrong)).toThrow(); expect(() => registry.withdraw(all[1], "room", other)).toThrow(); // Not without another ad in hand.
    registry.withdraw(all[0], "room", other); expect(registry.room()).toBe(1); expect(finish(17)).toBeGreaterThan(all[15]);
  }, 60_000);
  it("keeps a full slot for every job that is taken and not done", () => {
    expect(registry.room()).toBe(16); registry.take([decided(1, { basisSha256: basis(1) }), decided(2, { basisSha256: basis(2) })]); expect(registry.room()).toBe(14);
    registry.cancel(1); expect(registry.room()).toBe(15); clock = registry.status().hours!.endMs; expect(registry.room()).toBe(16); // Yesterday's jobs hold nothing.
  });
  it("leaves nothing of the customer's in the file, in its log or in a later backup", () => {
    const done = finish(1, {}, 300_000), all = () => [file(), `${file()}-wal`].filter(each => fs.existsSync(each)).map(each => fs.readFileSync(each).includes(MARK));
    const kept = finish(2); expect(all()).toContain(true); registry.cancel(1); registry.cancel(2); expect(all()).not.toContain(true);
    const late = finish(3, { dueMs: NOW + 60 * MINUTE }); expect(all()).toContain(true); clock = NOW + 60 * MINUTE; registry.withdraw(late, "too_late"); expect(all()).not.toContain(true); // Also without a cancel, and at once.
    registry.setLimits(policyFor()); const copy = path.join(root, "copy"); registry.backup(copy); expect(fs.readFileSync(copy).includes(MARK)).toBe(false);
  });
  it.each(["the next round", "the next opening"])("is gone from the log at %s when somebody was looking", when => {
    const left = () => [file(), `${file()}-wal`].filter(each => fs.existsSync(each)).some(each => fs.readFileSync(each).includes(MARK));
    const done = finish(1), looking = new Database(file(), { readonly: true }); looking.exec("BEGIN"); looking.prepare("SELECT count(*) FROM taken").get();
    registry.cancel(1); expect(registry.executions()[1].payload).toBe(REMOVED); expect(left()).toBe(true); looking.close();
    if (when === "the next round") registry.waiting(); else { // As after a kill: the log is still there when the next one opens it.
      const files = [file(), `${file()}-wal`].map(each => [each, fs.readFileSync(each)] as const); shut(); for (const [each, bytes] of files) fs.writeFileSync(each, bytes, { mode: 0o600 }); expect(left()).toBe(true); again();
    }
    expect(left()).toBe(false);
  }, 20_000);
});

describe("the guards of version 5", () => {
  const row = (change: Partial<Delivery>): Delivery => { const base = { sequence: 2, taken_id: 1, execution: 2, state: "packed" as const, reason: null, recipient: request(1), ad_sha256: AD, package_sha256: MADE.sha256, package_bytes: 5_000, rest_sha256: null, at_ms: NOW, previous_sha256: registry.deliveries()[0].sha256, ...change }; return { ...base, sha256: deliveryDigest(base) }; };
  const insert = (value: Delivery) => (db: Database.Database) => db.prepare(`INSERT INTO deliveries (${[...DELIVERY_FIELDS, "sha256"].join(",")}) VALUES (${[...DELIVERY_FIELDS, "sha256"].map(key => "@" + key).join(",")})`).run(value);
  const gone = { state: "withdrawn" as const, reason: "too_late" as const, recipient: null, ad_sha256: null, package_sha256: null, package_bytes: null, rest_sha256: "1".repeat(64) };
  it.each<[string, Partial<Delivery>]>([["number", { sequence: 3 }], ["link", { previous_sha256: "0".repeat(64) }], ["result that is not verified", { execution: 1 }], ["other job's result", { taken_id: 2 }], ["other ad", { ad_sha256: "b".repeat(64) }],
    ["other way back", { recipient: request(2) }], ["packed row with a reason", { reason: "room" }], ["unknown state", { state: "sent" as "packed" }], ["package that is too large", { package_bytes: 1_048_577 }], ["withdrawal without a reason", { ...gone, reason: null }],
    ["withdrawal with a package", { ...gone, package_sha256: MADE.sha256 }], ["withdrawal without the rest", { ...gone, rest_sha256: null }], ["cancelled job that is not", { ...gone, reason: "cancelled" }]])("refuse a wrong %s", (_, change) => {
    registry.pack(finish(1), AD, MADE); finish(2); const good = row({ package_sha256: "9".repeat(64) }), wrong = row(change); shut();
    expect(() => raw(insert(wrong))).toThrow(/invalid delivery step|constraint/i); raw(insert(good)); again(); expect(registry.deliveries()).toHaveLength(2);
  });
  it("refuse every further step after a withdrawal", () => {
    const done = finish(1, { dueMs: NOW + 60 * MINUTE }); registry.pack(done, AD, MADE); clock = NOW + 60 * MINUTE; registry.withdraw(done, "too_late"); const last = registry.deliveries()[1];
    const more = { ...last, ...row({ sequence: 3, previous_sha256: last.sha256 }) }, twice = row({ ...last, sequence: 3, previous_sha256: last.sha256 }); shut(); for (const each of [more, twice]) expect(() => raw(insert(each)), each.state).toThrow(/invalid delivery step/);
  });
  it("refuse a package for a cancelled job whose result is still there", () => {
    registry.pack(finish(1), AD, MADE); const next = row({ package_sha256: "9".repeat(64) }); shut(); raw(db => db.prepare("UPDATE taken SET state = 'cancelled' WHERE id = 1").run(), "taken_ends"); expect(() => raw(insert(next))).toThrow(/invalid delivery step/);
  });
  it("refuse a change, a deletion, and any other change of a result than its deletion", () => {
    const done = finish(1); registry.pack(done, AD, MADE); finish(2); shut();
    const change = (sql: string) => () => raw(db => db.prepare(sql).run());
    for (const sql of ["UPDATE deliveries SET at_ms = 1", "DELETE FROM deliveries", `UPDATE executions SET payload = '${REMOVED}' WHERE sequence = 2`, "DELETE FROM executions WHERE sequence = 2", "UPDATE executions SET payload = NULL WHERE sequence = 2"]) expect(change(sql), sql).toThrow();
    again(); registry.cancel(1); shut();
    for (const sql of [`UPDATE executions SET payload = '${REMOVED}' WHERE sequence = 2`, `UPDATE executions SET payload = '${payload().replaceAll("'", "''")}' WHERE sequence = 2`, `UPDATE executions SET payload = '${REMOVED}', at_ms = 1 WHERE sequence = 4`]) expect(change(sql), sql).toThrow();
    again(); expect(registry.result(4)).toBe(payload());
  });
  /** Past the guards: whatever is altered, the next opening notices. */
  it.each([...DELIVERY_FIELDS.map(name => ["deliveries", name] as const), ...EXECUTION_FIELDS.map(name => ["executions", name] as const)])("notice a changed %s.%s", (table, name) => {
    const done = finish(1); registry.pack(done, AD, MADE); registry.cancel(1); finish(2); shut();
    const values: Record<string, unknown> = { sequence: 7, taken_id: 2, execution: 4, state: table === "deliveries" ? "withdrawn" : "failed", reason: table === "deliveries" ? "room" : "verification_failed", package_bytes: 4_999, payload: payload(), attempt: 2, owner: "other", revision: 2, last_step: 3, at_ms: NOW - 1 };
    const place_ = name === "reason" && table === "deliveries" ? 2 : table === "deliveries" ? name === "rest_sha256" ? 2 : 1 : 2;
    const altered = raw(db => { db.pragma("foreign_keys = OFF"); db.pragma("ignore_check_constraints = ON"); return db.prepare(`UPDATE ${table} SET ${name} = ? WHERE sequence = ?`).run(values[name] ?? "0".repeat(64), place_).changes; }, table === "deliveries" ? "delivery_fixed" : "execution_fixed");
    expect(altered).toBe(1); expect(again).toThrow();
  });
  it("notice a result that was deleted without a word, and a withdrawal without a deletion", () => {
    const done = finish(1); shut(); raw(db => db.prepare("UPDATE executions SET payload = ? WHERE sequence = ?").run(REMOVED, done), "execution_fixed"); expect(again).toThrow();
    raw(db => db.prepare("UPDATE executions SET payload = ? WHERE sequence = ?").run(payload(), done), "execution_fixed"); again(); registry.cancel(1); shut();
    raw(db => db.prepare("UPDATE executions SET payload = ? WHERE sequence = ?").run(payload(), done), "execution_fixed"); expect(again).toThrow();
  });
});

describe("another version, another place", () => {
  it("comes up from version 4 with every row, in one step", () => {
    const done = finish(1); finish(2); const before = registry.executions(), jobs = registry.status().taken, { generation } = registry.executionHead(); shut();
    raw(db => { db.exec(`DROP TABLE sendings; DROP TABLE deliveries; DROP TRIGGER execution_fixed; DROP TRIGGER taken_next; ${REGISTRY_VERSIONS[3].match(/CREATE TRIGGER (execution_fixed|taken_next) .*?END;/gs)!.join(" ")} PRAGMA user_version = 4;`); });
    again(); expect(registry.executionHead().generation).toBe(generation + 1); expect(registry.executions()).toEqual(before); expect(registry.status().taken).toEqual(jobs); expect(registry.deliveries()).toEqual([]);
    expect(registry.pack(done, AD, MADE)).toMatchObject({ sequence: 1 });
  });
  it("keeps results, packages and withdrawals through a backup and its restore", () => {
    const done = finish(1), other = finish(2); registry.pack(done, AD, MADE); registry.pack(other, AD, MADE); registry.cancel(2);
    registry.setLimits(policyFor()); const kept = { executions: registry.executions(), deliveries: registry.deliveries() }, copy = path.join(root, "copy"); registry.backup(copy); shut();
    registry = WorkRegistry.restore({ ...place, root: path.join(root, "second") }, copy); expect(registry.status()).toMatchObject({ on: false, off: "restored" });
    expect({ executions: registry.executions(), deliveries: registry.deliveries() }).toEqual(kept); expect(registry.result(done)).toBe(payload()); expect(registry.waiting()).toMatchObject([{ execution: done, packed: { sequence: 1 } }]);
  });
});
