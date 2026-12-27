/** E4c.2d: what the separate review and the script that takes away every protection found. Each case fails without its guard. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { policySha256, policyText } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, WorkRegistryError, type Place } from "../economy/work/protected-store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

let root: string, place: Place, registry: WorkRegistry | undefined;
const refused = (work: () => unknown, what?: string) => { expect(work, what).toThrow(WorkRegistryError); };
const shut = () => { registry?.close(); registry = undefined; };
const at = (name: string): Place => ({ ...place, root: path.join(root, name) });
const look = (where: Place) => { const seen = WorkRegistry.view(where); try { return seen.status(); } finally { seen.close(); } };
const raw = <T>(work: (db: Database.Database) => T, where = place): T => { const db = new Database(path.join(where.root, "work.db")); try { return work(db); } finally { db.close(); } };
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-27T09:00:00Z"));
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-review-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable(); registry.take([decided(1)]);
});
afterEach(() => { vi.restoreAllMocks(); try { shut(); } catch { /* Broken on purpose. */ } vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("a restore leaves one place that fits the witness, also after a kill", () => {
  const backup = () => path.join(root, "backup"), note = () => place.witness + ".restoring";
  /** Kills a real restore into `into` right after the given file has appeared. */
  function killedAfter(target: string, into: Place): void {
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import fs from "node:fs";
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      const rename = fs.renameSync.bind(fs);
      fs.renameSync = (from, to) => { rename(from, to); if (String(to) === ${JSON.stringify(target)}) process.kill(process.pid, "SIGKILL"); };
      WorkRegistry.restore(${JSON.stringify(into)}, ${JSON.stringify(backup())}); process.exit(99);`], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL");
  }
  beforeEach(() => { requestWorkStop(place); registry!.backup(backup()); shut(); });

  it("never lets the old place go on to the step where the restored copy stands", () => {
    const before = fs.readFileSync(place.witness, "utf8");
    killedAfter(path.join(at("new").root, "work.db"), at("new"));
    expect(fs.readFileSync(place.witness, "utf8")).toBe(before); // Both places would fit this witness.
    refused(() => WorkRegistry.open(place)); refused(() => WorkRegistry.view(place));
    refused(() => WorkRegistry.restore(at("third"), backup())); expect(fs.existsSync(at("third").root)).toBe(false);
    registry = WorkRegistry.open(at("new"));
    expect(registry.status()).toMatchObject({ off: "restored", total: 1, taken: [{ state: "restored" }] });
    expect(fs.existsSync(note())).toBe(false); shut();
    refused(() => WorkRegistry.open(place)); refused(() => WorkRegistry.view(place));
  });
  it("goes on with the same command when it was killed before its copy was there", () => {
    killedAfter(note(), at("new"));
    expect(fs.readFileSync(note(), "utf8")).toBe(at("new").root); expect(fs.statSync(note()).mode & 0o777).toBe(0o600);
    refused(() => WorkRegistry.open(place)); refused(() => WorkRegistry.open(at("new")));
    registry = WorkRegistry.restore(at("new"), backup());
    expect(registry.status().off).toBe("restored"); expect(fs.existsSync(note())).toBe(false);
  });
  it("lets the old place go on when no copy came of it, as on a full disk", () => {
    const rename = fs.renameSync.bind(fs);
    const full = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (String(to).endsWith("work.db")) throw new Error("no space left"); rename(from, to); });
    refused(() => WorkRegistry.restore(at("new"), backup())); full.mockRestore();
    expect(fs.existsSync(note())).toBe(false);
    registry = WorkRegistry.open(place); expect(registry.status()).toMatchObject({ off: "stopped", total: 1 });
  });
  it("retires a view of the old place that is still open", () => {
    const old = WorkRegistry.view(place);
    expect(old.status().total).toBe(1);
    fs.writeFileSync(note(), at("new").root, { mode: 0o600 });
    try { refused(() => old.status()); } finally { old.close(); }
  });
  it("takes no backup under that name", () => {
    registry = WorkRegistry.open(place);
    refused(() => registry!.backup(note())); refused(() => registry!.backup(place.witness + ".writer-lock-copy")); expect(fs.existsSync(note())).toBe(false);
  });
});

describe("guards that others had covered in the first tests", () => {
  it("wants whole paths, a whole user and a witness outside, also where every folder exists", () => {
    shut(); fs.mkdirSync(path.join(root, "new"), { mode: 0o700 });
    const fresh = (change: Partial<Place>) => refused(() => WorkRegistry.init({ root: path.join(root, "new"), witness: path.join(root, "second"), modelUid: place.modelUid, ...change }), JSON.stringify(change));
    fresh({ witness: path.join(root, "new", "witness") });
    for (const end of ["/", "\n", "\u0001"]) { fresh({ root: path.join(root, "new") + end }); fresh({ witness: path.join(root, "second") + end }); }
    for (const modelUid of [-1, 1.5, Number.NaN, "1" as never]) fresh({ modelUid });
    expect(fs.readdirSync(path.join(root, "new"))).toEqual([]);
  });
  it("keeps limits that no job used", () => {
    registry!.setLimits(policyFor({ maxOutstanding: 2 })); shut();
    raw(db => { expect(() => db.exec("DELETE FROM policies WHERE number = 2")).toThrow(/limits are kept/); });
  });
  it("does nothing more once it is closed", () => {
    const closed = registry!; shut();
    for (const use of [() => closed.status(), () => closed.take([decided(2)]), () => closed.setLimits(policyFor()), () => closed.enable(), () => closed.cancel(1), () => closed.backup(path.join(root, "b"))]) refused(use);
    expect(fs.existsSync(path.join(root, "b"))).toBe(false); closed.close();
  });
  it("gives no backup through a view, also while it is off", () => {
    requestWorkStop(place); const seen = WorkRegistry.view(place);
    try { refused(() => seen.backup(path.join(root, "b"))); } finally { seen.close(); }
    expect(fs.existsSync(path.join(root, "b"))).toBe(false);
  });
  it("writes no backup into the state folder", () => {
    requestWorkStop(place); const state = path.join(root, "home", ".afterzero"); fs.mkdirSync(state, { mode: 0o700 });
    refused(() => registry!.backup(path.join(state, "b"))); expect(fs.readdirSync(state)).toEqual([]);
  });
  it("does not take a registry with limits for a new one", () => {
    shut(); const second = { ...at("second"), witness: path.join(root, "second-witness") }, rename = fs.renameSync.bind(fs);
    const cut = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (String(to) === second.witness) throw new Error("cut off"); rename(from, to); });
    refused(() => WorkRegistry.init(second)); cut.mockRestore();
    const text = policyText(policyFor());
    raw(db => db.prepare("INSERT INTO policies VALUES (1, ?, ?, 1)").run(text, policySha256(text)), second);
    refused(() => WorkRegistry.init(second)); expect(fs.existsSync(second.witness)).toBe(false);
  });
});

it("lets the owner set new limits when a stricter version cannot read the old ones", () => {
  shut();
  const text = JSON.stringify({ version: 0, from: "an older version" });
  raw(db => db.prepare("INSERT INTO policies VALUES (2, ?, ?, 1)").run(text, policySha256(text)));
  registry = WorkRegistry.open(place);
  refused(() => registry!.enable()); refused(() => registry!.take([decided(2)]));
  expect(registry.setLimits(policyFor())).toBe(3); registry.enable();
  expect(registry.take([decided(2)])).toMatchObject({ taken: [{ policy: 3 }] });
  expect(look(place)).toMatchObject({ on: true, limits: { number: 3 } });
});
