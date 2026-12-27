/** E4c.3d: the registry's third version keeps which jobs AFTERZERO itself found in order and which words got no answer, and knows a request
 * by its source's own number. It upgrades the versions before it without losing a row. */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policySha256, policyText } from "../economy/work/policy.js";
import { REGISTRY_VERSIONS, requestWorkStop, WorkRegistry, WorkRegistryError, type Place, type Taken } from "../economy/work/protected-store.js";
import { sha256 } from "../economy/work/store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

const NOW = Date.parse("2026-12-27T09:00:00Z"), MINUTE = 60_000, DAY = 1_440 * MINUTE, digest = (n: number) => createHash("sha256").update(String(n)).digest("hex");
/** A job as AFTERZERO saw it: the request `of` the source, and what it says as basis `n`. */
const seen = (n: number, of = n) => ({ basis: digest(n), request: `o0001:${digest(1_000 + of)}` });
const job = (ref: number, n: number) => decided(ref, { basisSha256: digest(n) });
let root: string, place: Place, registry: WorkRegistry | undefined, clock: number;
const refused = (work: () => unknown, what?: string) => { expect(work, what).toThrow(WorkRegistryError); };
const shut = () => { registry?.close(); registry = undefined; };
const open = () => registry = WorkRegistry.open(place);
const file = () => path.join(place.root, "work.db");
const raw = <T>(work: (db: Database.Database) => T): T => { const db = new Database(file()); try { return work(db); } finally { db.close(); } };
const generation = () => (JSON.parse(fs.readFileSync(place.witness, "utf8")) as { generation: number }).generation;
const states = () => registry!.status().taken.map(each => [each.ref, each.state]);
/** Changes one row behind the registry's back and puts its guard back. */
const damage = (guard: string, sql: string) => raw(db => {
  const text = db.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").pluck().get(guard) as string;
  db.exec(`DROP TRIGGER ${guard}`); expect(db.prepare(sql).run().changes).toBe(1); db.exec(text);
});
beforeEach(() => {
  clock = NOW; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-seen-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
});
afterEach(() => { vi.restoreAllMocks(); try { shut(); } catch { /* Broken on purpose. */ } vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("what AFTERZERO itself found in order", () => {
  beforeEach(() => { registry = WorkRegistry.init(place); });
  it("is kept once, across a new start, a backup and a restore, and only new things are a step", () => {
    registry!.see([seen(1), seen(2), seen(1)]); const before = generation();
    registry!.see([seen(2), seen(1)]); registry!.see([]); expect(generation()).toBe(before);
    registry!.see([seen(2), seen(3)]); expect(generation()).toBe(before + 1); registry!.backup(path.join(root, "backup")); shut();
    registry = WorkRegistry.restore({ ...place, root: path.join(root, "new") }, path.join(root, "backup"));
    expect([...registry.saw([1, 3, 4].map(digest))].sort()).toEqual([digest(1), digest(3)].sort()); expect(registry.saw([]).size).toBe(0);
  });
  it("never changes or goes, and is added in order", () => {
    registry!.see([seen(1)]); shut();
    const row = (id: number, basis: string) => `(${id}, '${basis}', 'x', 1, 'x')`;
    for (const sql of ["UPDATE seen SET request = 'x'", "DELETE FROM seen", ...["INSERT", "INSERT OR REPLACE"].flatMap(verb => [`${verb} INTO seen VALUES ${row(1, "x")}`, `${verb} INTO seen VALUES ${row(3, "x")}`, `${verb} INTO seen VALUES ${row(2, digest(1))}`])]) {
      raw(db => { expect(() => db.exec(sql), sql).toThrow(/a job is seen once|what was seen/); });
    }
    raw(db => { db.exec("DROP TRIGGER seen_next"); expect(() => db.exec(`INSERT INTO seen VALUES ${row(2, digest(1))}`)).toThrow(/UNIQUE/); });
  });
  it.each(["request = 'o0001:x'", "atMs = 1", `basis = '${digest(9)}'`])("stops everything when it was changed: %s", change => {
    registry!.see([seen(1)]); shut(); damage("seen_fixed", `UPDATE seen SET ${change}`); refused(open); refused(() => WorkRegistry.view(place));
  });
  it("comes from the one writer only", () => {
    const view = WorkRegistry.view(place); try { refused(() => view.see([seen(1)])); refused(() => view.memory.missed(digest(1))); } finally { view.close(); }
  });
  it.each(["inside", "before", "after"] as const)("is there as a whole or not at all when killed %s its step", moment => {
    shut();
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import fs from "node:fs"; import Database from "better-sqlite3";
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      const kill = () => process.kill(process.pid, "SIGKILL"), registry = WorkRegistry.open(${JSON.stringify(place)}), moment = ${JSON.stringify(moment)};
      const rename = fs.renameSync.bind(fs), prepare = Database.prototype.prepare;
      fs.renameSync = (from, to) => { const hit = String(to) === ${JSON.stringify(place.witness)}; if (hit && moment === "before") kill(); rename(from, to); if (hit && moment === "after") kill(); };
      Database.prototype.prepare = function (sql) { if (moment === "inside" && sql.startsWith("UPDATE meta SET generation")) kill(); return prepare.call(this, sql); };
      registry.see(${JSON.stringify([seen(1), seen(2)])}); process.exit(99);`], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    open(); expect(registry!.saw([digest(1), digest(2)]).size).toBe(moment === "inside" ? 0 : 2); registry!.see([seen(1), seen(3)]); expect(registry!.saw([digest(3)]).size).toBe(1);
  });
});

describe("words without an answer", () => {
  beforeEach(() => { registry = WorkRegistry.init(place); });
  it("are counted with the last time, across a new start", () => {
    expect(registry!.memory.misses(digest(1))).toEqual({ times: 0, lastMs: 0 });
    registry!.memory.missed(digest(1)); clock += MINUTE; registry!.memory.missed(digest(2)); clock += MINUTE; registry!.memory.missed(digest(1)); shut(); open();
    expect([1, 2, 3].map(n => registry!.memory.misses(digest(n)))).toEqual([{ times: 2, lastMs: NOW + 2 * MINUTE }, { times: 1, lastMs: NOW + MINUTE }, { times: 0, lastMs: 0 }]);
  });
  it("never change or go, and are added in order", () => {
    registry!.memory.missed(digest(1)); shut();
    for (const sql of ["UPDATE unanswered SET atMs = 1", "DELETE FROM unanswered", ...["INSERT", "INSERT OR REPLACE"].flatMap(verb => [`${verb} INTO unanswered VALUES (1, 'x', 1, 'x')`, `${verb} INTO unanswered VALUES (3, 'x', 1, 'x')`])]) {
      raw(db => { expect(() => db.exec(sql), sql).toThrow(/questions/); });
    }
    damage("unanswered_fixed", "UPDATE unanswered SET atMs = 1"); open(); refused(() => registry!.memory.misses(digest(1)));
  });
});

describe("a request by its source's own number", () => {
  beforeEach(() => { registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable(); });
  it("stays cancelled under another number of ours, and its old number is free for another request", () => {
    registry!.see([seen(1), seen(2), seen(11, 1)]); registry!.take([job(1, 1)]); registry!.cancel(1);
    for (const n of [1, 11]) expect(registry!.take([job(7, n)]), String(n)).toEqual({ withheld: "cancelled", ref: "r000007" }); // Also with a new price.
    expect([...registry!.gone()]).toEqual([seen(1).request]); expect(registry!.take([job(1, 2)])).toMatchObject({ taken: [{ ref: "r000001" }] });
  });
  it("goes by our number where the source's own is not known on one side or on both", () => {
    registry!.see([seen(1)]); registry!.take([job(1, 1), job(2, 2)]); registry!.cancel(1); registry!.cancel(2);
    expect(registry!.take([job(1, 9)])).toEqual({ withheld: "cancelled", ref: "r000001" }); expect(registry!.take([job(2, 1)])).toEqual({ withheld: "cancelled", ref: "r000002" });
    expect([...registry!.gone()].sort()).toEqual([seen(1).request, "r000002"].sort());
  });
  it("is cancelled with what is taken of it now, and with nothing else", () => {
    registry!.see([seen(1), seen(2), seen(11, 1)]); registry!.take([job(1, 1), job(2, 2), job(3, 3)]); clock += DAY;
    registry!.take([job(5, 11), job(1, 2), job(3, 3), job(4, 4)]); // Our numbers changed: the first request is number five now.
    registry!.cancel(1); expect(states().map(each => each[1])).toEqual(["cancelled", "expired", "expired", "cancelled", "active", "active", "active"]);
    registry!.cancel(3); expect(states().map(each => each[1])).toEqual(["cancelled", "expired", "cancelled", "cancelled", "active", "cancelled", "active"]); refused(() => registry!.cancel(3));
    clock += DAY; registry!.take([job(1, 2)]); registry!.cancel(5); // Named by its second day: the third ends too, and the first stays as it ended.
    expect(states().map(each => each[1])).toEqual(["cancelled", "expired", "cancelled", "cancelled", "cancelled", "cancelled", "expired", "cancelled"]);
  });
  it("stays cancelled at the very time the owner said so", () => {
    registry!.take([job(1, 1)]); registry!.cancel(1); refused(() => registry!.cancel(1)); shut();
    for (const change of ["endedMs = 5", "state = 'expired'", "state = 'cancelled', endedMs = 5"]) raw(db => { expect(() => db.exec(`UPDATE taken SET ${change} WHERE id = 1`), change).toThrow(/a job ends once/); });
  });
  it("cannot be taken past the registry once it was cancelled", () => {
    registry!.see([seen(1), seen(2)]); registry!.take([job(1, 1)]); registry!.cancel(1); shut();
    const put = (ref: string, basis: string) => `INSERT INTO taken VALUES (2, 1, '${ref}', 1, 'o0001', 20, 1, NULL, '${basis}', 1, 2, 1, 'x', 'active', NULL)`;
    for (const [ref, n] of [["r000001", 1], ["r000009", 1], ["r000001", 9]] as const) raw(db => { expect(() => db.exec(put(ref, digest(n))), `${ref} ${n}`).toThrow(/job cannot be taken/); });
    raw(db => { db.exec(put("r000001", digest(2))); expect(() => db.exec(put("r000001", digest(2)).replace("(2,", "(3,"))).toThrow(/job cannot be taken/); });
  });
});

describe("which jobs have their place", () => {
  it("are only those of the hours open now", () => {
    registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable(); registry.take([decided(1), decided(2)]); expect([...registry.gone()]).toEqual(["r000001", "r000002"]);
    const { startMs, endMs } = registry.status().hours!; for (const [at, there] of [[endMs - 1, 2], [endMs, 0], [startMs, 2], [startMs - 1, 0]] as const) { clock = at; expect(registry.gone().size, String(at - startMs)).toBe(there); }
    clock = NOW; registry.cancel(1); clock = endMs; expect([...registry.gone()]).toEqual(["r000001"]);
  });
});

describe("from an older version", () => {
  /** A registry as that version left it, switched on: limits, one active job, one cancelled, and what that version knew of judged words. */
  function older(version: number, off: string | null = null) {
    const text = policyText(policyFor()), store = randomUUID();
    const row = (id: number): Omit<Taken, "state" | "endedMs"> => ({ id, policy: 1, ref: `r00000${id}`, revision: 1, source: "o0001", minutes: 20, netCents: 1, dueMs: null, basisSha256: digest(id), startMs: NOW - 240 * MINUTE, endMs: NOW + 240 * MINUTE, takenMs: NOW - 1 });
    fs.mkdirSync(place.root, { mode: 0o700 });
    raw(db => {
      for (const sql of REGISTRY_VERSIONS.slice(0, version)) db.exec(sql);
      db.prepare("INSERT INTO meta VALUES (1, ?, ?, 5, ?, ?)").run(store, place.modelUid, off, NOW - 1); db.prepare("INSERT INTO policies VALUES (1, ?, ?, ?)").run(text, policySha256(text), NOW - 1);
      for (const each of [row(1), row(2)]) db.prepare("INSERT INTO taken VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL)").run(...Object.values(each), sha256(["work-taken-1", ...Object.values(each)]));
      db.exec("UPDATE taken SET state = 'cancelled', endedMs = 1 WHERE id = 2");
      if (version > 1) db.prepare("INSERT INTO judged VALUES (1, ?, ?, 1, ?)").run(digest(5), "{\"needs\":[]}", sha256(["work-judgment-1", 1, digest(5), "{\"needs\":[]}", 1]));
    });
    fs.chmodSync(file(), 0o600); fs.writeFileSync(place.witness, JSON.stringify({ store, generation: 5 }), { mode: 0o600 });
    return raw(db => ["policies", "taken", ...version > 1 ? ["judged"] : []].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
  }
  const rows = (tables: string[]) => raw(db => tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
  it.each([1, 2])("number %s it keeps every row, takes one step and goes on", version => {
    const before = older(version); open(); expect(generation()).toBe(6); expect(raw(db => db.pragma("user_version", { simple: true }))).toBe(REGISTRY_VERSIONS.length);
    expect(registry!.status()).toMatchObject({ on: true, total: 2, taken: [{ state: "active", counts: true }, { state: "cancelled" }] }); expect([...registry!.gone()]).toEqual(["r000001", "r000002"]);
    if (version > 1) expect(registry!.memory.get(digest(5))).toEqual({ needs: [] });
    expect(rows(["policies", "taken", ...version > 1 ? ["judged"] : []])).toEqual(before);
    registry!.see([seen(7), seen(2)]); expect(registry!.take([job(2, 7)])).toMatchObject({ taken: [{ ref: "r000002" }] }); // Its old job was seen now, so its request is known: another one may use the number.
    expect(registry!.take([job(8, 2)])).toEqual({ withheld: "cancelled", ref: "r000008" });
  });
  it("is the old one or the new one after a kill inside its step", () => {
    older(2);
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import Database from "better-sqlite3";
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      const prepare = Database.prototype.prepare; Database.prototype.prepare = function (sql) { if (sql.startsWith("UPDATE meta SET generation")) process.kill(process.pid, "SIGKILL"); return prepare.call(this, sql); };
      WorkRegistry.open(${JSON.stringify(place)}); process.exit(99);`], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL"); expect(raw(db => db.pragma("user_version", { simple: true }))).toBe(2); open(); registry!.see([seen(1)]); expect(registry!.status().total).toBe(2);
  });
  it("is shown without being changed, and a stop works on it", () => {
    older(2); const view = WorkRegistry.view(place); try { expect(view.status()).toMatchObject({ on: true, total: 2 }); } finally { view.close(); }
    requestWorkStop(place); expect(raw(db => db.pragma("user_version", { simple: true }))).toBe(2); expect(open().status().off).toBe("stopped");
  });
});
