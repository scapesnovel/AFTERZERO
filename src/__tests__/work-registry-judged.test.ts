/** E4c.3b: the registry's second version keeps what AFTERZERO made of words it has read, and upgrades the first without losing a row. */
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Judgment } from "../economy/work/judge.js";
import { policySha256, policyText } from "../economy/work/policy.js";
import { REGISTRY_VERSIONS, requestWorkStop, WorkRegistry, WorkRegistryError, type Place, type Taken } from "../economy/work/protected-store.js";
import { sha256 } from "../economy/work/store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

const NOW = Date.parse("2026-12-27T09:00:00Z"), DAY = 86_400_000, key = (n: number) => createHash("sha256").update(String(n)).digest("hex");
const good: Judgment = { sameWork: true, otherDuties: false, paidOnAcceptance: true, needs: [] }, bad: Judgment = { ...good, sameWork: null, needs: ["contract"] };
let root: string, place: Place, registry: WorkRegistry | undefined, clock: number;
const refused = (work: () => unknown, what?: string) => { expect(work, what).toThrow(WorkRegistryError); };
const shut = () => { registry?.close(); registry = undefined; };
const open = () => registry = WorkRegistry.open(place);
const file = () => path.join(place.root, "work.db");
const raw = <T>(work: (db: Database.Database) => T): T => { const db = new Database(file()); try { return work(db); } finally { db.close(); } };
const head = () => JSON.parse(fs.readFileSync(place.witness, "utf8")) as { store: string; generation: number };
beforeEach(() => {
  clock = NOW; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-judged-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
});
afterEach(() => { vi.restoreAllMocks(); try { shut(); } catch { /* Broken on purpose. */ } vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

/** A registry as the first version left it: limits, one active job and one that was cancelled, switched on. */
function first(off: string | null = null): { store: string; generation: number } {
  const text = policyText(policyFor()), store = randomUUID(), generation = 5;
  const row = (id: number): Omit<Taken, "state" | "endedMs"> => ({ id, policy: 1, ref: `r00000${id}`, revision: 1, source: "o0001", minutes: 20, netCents: 1, dueMs: null, basisSha256: "b".repeat(64),
    startMs: NOW - 4 * 3_600_000, endMs: NOW + 4 * 3_600_000, takenMs: NOW - 1 });
  fs.mkdirSync(place.root, { mode: 0o700 });
  raw(db => {
    db.exec(REGISTRY_VERSIONS[0]);
    db.prepare("INSERT INTO meta VALUES (1, ?, ?, ?, ?, ?)").run(store, place.modelUid, generation, off, NOW - 1);
    db.prepare("INSERT INTO policies VALUES (1, ?, ?, ?)").run(text, policySha256(text), NOW - 1);
    for (const each of [row(1), row(2)]) db.prepare("INSERT INTO taken VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL)").run(...Object.values(each), sha256(["work-taken-1", ...Object.values(each)]));
    db.exec("UPDATE taken SET state = 'cancelled', endedMs = 1 WHERE id = 2");
  });
  fs.chmodSync(file(), 0o600); fs.writeFileSync(place.witness, JSON.stringify({ store, generation }), { mode: 0o600 });
  return { store, generation };
}
const rows = () => raw(db => ["policies", "taken"].map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));

describe("words are judged once", () => {
  beforeEach(() => { registry = WorkRegistry.init(place); });
  it("keeps a judgment under its digest, across a new start, and never another one for the same words", () => {
    expect(registry!.memory.get(key(1))).toBeNull();
    registry!.memory.put(key(1), good); registry!.memory.put(key(2), bad);
    refused(() => registry!.memory.put(key(1), bad)); shut(); open();
    expect([registry!.memory.get(key(1)), registry!.memory.get(key(2)), registry!.memory.get(key(3))]).toEqual([good, bad, null]);
  });
  it("keeps them also while it is off, and through a backup and a restore", () => {
    registry!.memory.put(key(1), good); registry!.backup(path.join(root, "backup")); shut();
    registry = WorkRegistry.restore({ ...place, root: path.join(root, "new") }, path.join(root, "backup"));
    expect(registry.memory.get(key(1))).toEqual(good);
  });
  it("never changes or drops one, and adds them in order", () => {
    registry!.memory.put(key(1), good); shut();
    for (const sql of ["UPDATE judged SET judgment = '{}'", "DELETE FROM judged", ...["INSERT", "INSERT OR REPLACE"].flatMap(verb => [`${verb} INTO judged VALUES (1, 'x', '{}', 1, 'x')`, `${verb} INTO judged VALUES (3, 'x', '{}', 1, 'x')`,
      `${verb} INTO judged VALUES (2, '${key(1)}', '{}', 1, 'x')`])]) raw(db => { expect(() => db.exec(sql), sql).toThrow(/judged once|judgments/); });
    raw(db => { db.exec("DROP TRIGGER judged_next"); expect(() => db.exec(`INSERT INTO judged VALUES (2, '${key(1)}', '{}', 1, 'x')`)).toThrow(/UNIQUE/); });
  });
  it("stops at a judgment that was changed, and gives none through a view", () => {
    registry!.memory.put(key(1), bad); shut();
    const guard = raw(db => db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'judged_fixed'").pluck().get() as string);
    raw(db => { db.exec("DROP TRIGGER judged_fixed"); db.prepare("UPDATE judged SET judgment = ?").run(JSON.stringify(good)); db.exec(guard); });
    open(); refused(() => registry!.memory.get(key(1)));
    const seen = WorkRegistry.view(place); try { refused(() => seen.memory.put(key(2), good)); } finally { seen.close(); }
  });
  it.each(["inside", "before", "after"] as const)("keeps a whole judgment or none when killed %s its step", moment => {
    shut();
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import fs from "node:fs"; import Database from "better-sqlite3";
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      const kill = () => process.kill(process.pid, "SIGKILL"), registry = WorkRegistry.open(${JSON.stringify(place)}), moment = ${JSON.stringify(moment)};
      const rename = fs.renameSync.bind(fs), prepare = Database.prototype.prepare;
      fs.renameSync = (from, to) => { const hit = String(to) === ${JSON.stringify(place.witness)}; if (hit && moment === "before") kill(); rename(from, to); if (hit && moment === "after") kill(); };
      Database.prototype.prepare = function (sql) { if (moment === "inside" && sql.startsWith("UPDATE meta SET generation")) kill(); return prepare.call(this, sql); };
      registry.memory.put(${JSON.stringify(key(1))}, ${JSON.stringify(good)}); process.exit(99);`], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    open(); expect(registry!.memory.get(key(1))).toEqual(moment === "inside" ? null : good);
    if (moment === "inside") registry!.memory.put(key(1), good);
  });
});

describe("from the first version to the second", () => {
  it("keeps every row and takes one step of its own", () => {
    const { store, generation } = first(), before = rows();
    open(); expect(registry!.status()).toMatchObject({ on: true, limits: { number: 1 }, total: 2, taken: [{ state: "active", counts: true }, { state: "cancelled" }] });
    registry!.memory.put(key(1), good); shut();
    expect(rows()).toEqual(before); expect(head()).toEqual({ store, generation: generation + 2 });
    expect(raw(db => db.pragma("user_version", { simple: true }))).toBe(REGISTRY_VERSIONS.length); open();
  });
  it("shows the first version without changing it", () => {
    first(); const before = fs.readFileSync(place.witness, "utf8"), seen = WorkRegistry.view(place);
    try { expect(seen.status()).toMatchObject({ on: true, total: 2 }); } finally { seen.close(); }
    expect(raw(db => db.pragma("user_version", { simple: true }))).toBe(1); expect(fs.readFileSync(place.witness, "utf8")).toBe(before);
  });
  it("restores a backup of the first version", () => {
    const { store, generation } = first("stopped"), bytes = fs.readFileSync(file()), backup = path.join(root, "backup");
    fs.writeFileSync(backup, bytes, { mode: 0o600 });
    fs.writeFileSync(backup + ".manifest", JSON.stringify({ format: 1, head: JSON.stringify({ store, generation }), sha256: createHash("sha256").update(bytes).digest("hex") }), { mode: 0o600 });
    registry = WorkRegistry.restore({ ...place, root: path.join(root, "new") }, backup);
    expect(registry.status()).toMatchObject({ off: "restored", total: 2, taken: [{ state: "restored" }, { state: "cancelled" }] }); registry.memory.put(key(1), good);
  });
  it.each(["inside", "before"] as const)("is the first or the second version after a kill %s the step, never a mix", moment => {
    const { generation } = first();
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import fs from "node:fs"; import Database from "better-sqlite3";
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      const kill = () => process.kill(process.pid, "SIGKILL"), rename = fs.renameSync.bind(fs), prepare = Database.prototype.prepare, moment = ${JSON.stringify(moment)};
      fs.renameSync = (from, to) => { if (String(to) === ${JSON.stringify(place.witness)} && moment === "before") kill(); rename(from, to); };
      Database.prototype.prepare = function (sql) { if (moment === "inside" && sql.startsWith("UPDATE meta SET generation")) kill(); return prepare.call(this, sql); };
      WorkRegistry.open(${JSON.stringify(place)}); process.exit(99);`], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL"); expect(head().generation).toBe(generation);
    expect(open().status().total).toBe(2); registry!.memory.put(key(1), good); expect(head().generation).toBe(generation + 2);
  });
  it("refuses the tables of one version under the number of the other", () => {
    first(); raw(db => db.pragma("user_version = 2")); refused(open);
    raw(db => db.pragma("user_version = 1")); open(); shut(); raw(db => db.pragma("user_version = 1")); refused(open);
  });
});

describe("the owner's cancel for a job that has ended", () => {
  beforeEach(() => { registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable(); registry.take([decided(1), decided(2)]); });
  it("is final after its hours, after new limits and after a restore", () => {
    clock += DAY; registry!.take([decided(3)]); registry!.cancel(1); // Its day was over.
    registry!.setLimits(policyFor()); registry!.enable(); registry!.cancel(3); // New limits had ended it.
    registry!.take([decided(2), decided(4)]); requestWorkStop(place); registry!.backup(path.join(root, "backup")); shut();
    registry = WorkRegistry.restore({ ...place, root: path.join(root, "new") }, path.join(root, "backup"));
    registry.cancel(5); registry.enable(); // The restore had ended it.
    expect(registry.status().taken.map(each => [each.ref, each.state])).toEqual([["r000001", "cancelled"], ["r000002", "expired"], ["r000003", "cancelled"], ["r000002", "restored"], ["r000004", "cancelled"]]);
    for (const n of [1, 3, 4]) expect(registry.take([decided(n)])).toEqual({ withheld: "cancelled", ref: `r00000${n}` });
    expect(registry.take([decided(2)])).toMatchObject({ taken: [{ ref: "r000002" }] }); refused(() => registry!.cancel(1));
  });
  it("lets AFTERZERO give a place back once, and never one the owner took back", () => {
    registry!.release([]); registry!.release([1]); expect(registry!.status().taken.map(each => each.state)).toEqual(["expired", "active"]);
    refused(() => registry!.release([1])); refused(() => registry!.release([2, 9])); expect(registry!.status().taken[1].state).toBe("active");
    registry!.cancel(2); refused(() => registry!.release([2])); expect(registry!.status().taken[1].state).toBe("cancelled");
    expect([...registry!.gone()]).toEqual(["r000002"]); expect(registry!.take([decided(1)])).toMatchObject({ taken: [{ id: 3 }] });
  });
  it("changes nothing else of an ended job", () => {
    clock += DAY; registry!.take([decided(3)]); shut();
    for (const sql of ["UPDATE taken SET state = 'active', endedMs = NULL WHERE id = 1", "UPDATE taken SET state = 'restored' WHERE id = 1", "UPDATE taken SET state = 'cancelled', minutes = 1 WHERE id = 1", "UPDATE taken SET state = 'done', endedMs = 1 WHERE id = 3"]) {
      raw(db => { expect(() => db.exec(sql), sql).toThrow(/a job ends once/); });
    }
  });
});
