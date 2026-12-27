/** E4c.2b: private files, lost, damaged and rolled-back history, backup and restore, and real kills around every save. */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, WorkRegistryError, type Place } from "../economy/work/protected-store.js";
import { decided, policyFor, SOURCE } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";

const DAY = 86_400_000;
let root: string, place: Place, file: string, registry: WorkRegistry | undefined;
/** Limits whose hours and source review are open now, on the real clock. */
const limits = (change: Partial<WorkPolicy> = {}) => {
  const now = Date.now(), minute = (at: number) => new Date(at).toISOString().slice(0, 16) + "Z";
  return policyFor({
    sources: [rulesFor(SOURCE, { tasks: [], terms: [], reviewed: minute(now - DAY), validUntil: minute(now + 30 * DAY) })],
    window: { startMinuteUtc: (Math.floor(now / 60_000) - 60 + 1_440) % 1_440, minutes: 480 }, ...change,
  });
};
const refused = (work: () => unknown, what?: string) => { expect(work, what).toThrow(WorkRegistryError); };
const open = () => registry = WorkRegistry.open(place);
const shut = () => { registry?.close(); registry = undefined; };
const view = () => { const seen = WorkRegistry.view(place); try { return seen.status(); } finally { seen.close(); } };
const head = () => JSON.parse(fs.readFileSync(place.witness, "utf8")) as { store: string; generation: number };
/** Everything in the folder with its content, except the lock files and what SQLite puts beside a database that is only read. */
const content = (dir = root): string => fs.readdirSync(dir, { withFileTypes: true }).filter(({ name }) => !name.includes("lock") && name !== "home" &&
  !name.endsWith("-shm") && !(name.endsWith("-wal") && fs.statSync(path.join(dir, name)).size === 0)).map(each => {
  const full = path.join(dir, each.name);
  return fs.statSync(full).isDirectory() ? `${each.name}/{${content(full)}}` : `${each.name}=${createHash("sha256").update(fs.readFileSync(full)).digest("hex")}`;
}).join("\n");
function raw<T>(work: (db: Database.Database) => T, name = file): T {
  const db = new Database(name);
  try { return work(db); } finally { db.close(); }
}
/** Refused by the writer and by the view, and not one byte changed. */
function withheld(what?: string): void {
  const before = content();
  refused(open, what); refused(view, what);
  expect(content(), what).toBe(before);
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-history-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  file = path.join(place.root, "work.db");
  registry = WorkRegistry.init(place); registry.setLimits(limits()); registry.enable(); registry.take([decided(1), decided(2)]);
});
afterEach(() => {
  vi.restoreAllMocks();
  try { shut(); } catch { /* A test may have broken it on purpose. */ }
  vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("private files under the service's own user", () => {
  it("gives nobody else any access to anything it writes", () => {
    requestWorkStop(place); registry!.backup(path.join(root, "backup"));
    const seen: string[] = [];
    const walk = (dir: string) => { for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name), stat = fs.lstatSync(full);
      if (name === "home") continue;
      seen.push(name); expect([name, (stat.mode & 0o077).toString(8), stat.uid]).toEqual([name, "0", process.getuid!()]);
      if (stat.isDirectory()) walk(full);
    } };
    walk(root);
    expect(seen).toEqual(expect.arrayContaining(["registry", "work.db", "work.db-wal", "writer.lock", "writer.lock.db", "witness", "witness.writer-lock.db", "backup", "backup.manifest"]));
  });
  it("withholds everything when any of its files is open to others, linked or replaced by a link", () => {
    shut();
    for (const [name, loose, tight] of [[file, 0o640, 0o600], [file, 0o602, 0o600], [place.root, 0o750, 0o700], [place.witness, 0o604, 0o600], [root, 0o755, 0o700]] as const) {
      fs.chmodSync(name, loose); withheld(name); fs.chmodSync(name, tight);
    }
    for (const name of [file, place.witness]) {
      fs.linkSync(name, path.join(root, "second")); withheld(name); fs.unlinkSync(path.join(root, "second"));
      fs.renameSync(name, name + ".real"); fs.symlinkSync(name + ".real", name); withheld(name);
      fs.unlinkSync(name); fs.renameSync(name + ".real", name);
    }
    fs.renameSync(place.root, place.root + "-real"); fs.symlinkSync(place.root + "-real", place.root); withheld("linked folder");
    fs.unlinkSync(place.root); fs.renameSync(place.root + "-real", place.root);
    expect(open().status().on).toBe(true);
  });
  it("notices a file that was opened to others while it is in use", () => {
    fs.chmodSync(file, 0o644);
    refused(() => registry!.take([decided(3)])); refused(() => registry!.status());
    fs.chmodSync(file, 0o600);
    expect(registry!.take([decided(3)])).toMatchObject({ taken: [{}] });
  });
  it("needs a user of its own and a place outside the state folder, any checkout and the witness", () => {
    shut();
    const uid = process.getuid!();
    for (const modelUid of [uid, -1, 1.5, uid + 2]) { place = { ...place, modelUid }; withheld(`model user ${modelUid}`); }
    const home = path.join(root, "home"), checkout = path.join(root, "checkout"), fresh = (change: Partial<Place>) =>
      refused(() => WorkRegistry.init({ root: path.join(root, "new"), witness: path.join(root, "new-witness"), modelUid: uid + 1, ...change }), JSON.stringify(change));
    for (const dir of [path.join(home, ".afterzero"), path.join(checkout, ".git")]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fresh({ root: path.join(home, ".afterzero", "registry") }); fresh({ witness: path.join(home, ".afterzero", "witness") });
    fresh({ root: path.join(checkout, "registry") }); fresh({ witness: path.join(checkout, "witness") });
    fresh({ witness: path.join(root, "new") }); fresh({ witness: path.join(root, "new", "witness") }); fresh({ root: path.join(root, "new-witness", "inside") });
    fresh({ root: "relative" }); fresh({ witness: "relative" }); fresh({ root: `${root}/../${path.basename(root)}/new` }); fresh({ modelUid: uid });
    expect(fs.readdirSync(root).filter(name => name.startsWith("new"))).toEqual([]);
  });
});

describe("one writer", () => {
  it("lets no second writer in while the first lives, and the owner look at any time", () => {
    refused(() => WorkRegistry.open(place));
    refused(() => WorkRegistry.init(place));
    // Another registry with the same witness is refused as well.
    refused(() => WorkRegistry.init({ ...place, root: path.join(root, "other") }));
    expect(view()).toMatchObject({ on: true, total: 2 });
    const seen = WorkRegistry.view(place);
    for (const write of [() => seen.setLimits(limits()), () => seen.enable(), () => seen.take([decided(3)]), () => seen.cancel(1), () => seen.backup(path.join(root, "backup"))]) refused(write);
    seen.close();
    expect(registry!.take([decided(3)])).toMatchObject({ taken: [{}] });
    shut();
    refused(() => registry ?? seen.status());
    expect(open().status().total).toBe(3);
  });
  it("lets a real second program in only after the first was killed", async () => {
    shut();
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      WorkRegistry.open(${JSON.stringify(place)}); console.log("open"); setInterval(() => {}, 1_000);`], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    try {
      await new Promise<void>((done, fail) => { child.stdout.once("data", () => done()); child.once("exit", () => fail(new Error("The first program ended early."))); });
      refused(open); expect(view().total).toBe(2);
    } finally {
      const gone = new Promise(done => child.once("exit", done)); child.removeAllListeners("exit"); child.once("exit", () => {}); child.kill("SIGKILL"); await Promise.race([gone, new Promise(done => setTimeout(done, 1_000))]);
    }
    expect(open().take([decided(3)])).toMatchObject({ taken: [{}] });
  });
  it("keeps the second one out also when the first has lost sight of its registry", async () => {
    shut();
    const child = spawn(process.execPath, ["--expose-gc", "--import", "tsx", "--input-type=module", "-e", `
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      WorkRegistry.open(${JSON.stringify(place)}); for (let i = 0; i < 5; i++) { globalThis.gc(); await new Promise(done => setTimeout(done, 20)); }
      console.log("open"); setInterval(() => {}, 1_000);`], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
    try {
      await new Promise<void>((done, fail) => { child.stdout.once("data", () => done()); child.once("exit", () => fail(new Error("The first program ended early."))); }); refused(open);
    } finally { child.removeAllListeners("exit"); child.kill("SIGKILL"); }
  });
});

describe("history that is lost, damaged or rolled back", () => {
  beforeEach(() => { shut(); });
  it("stops when a part is missing, and never starts afresh", () => {
    for (const name of [file, place.root, place.witness]) {
      fs.renameSync(name, name + "-gone"); withheld(name);
      refused(() => requestWorkStop(place)); refused(() => WorkRegistry.init(place)); expect(fs.existsSync(name)).toBe(false);
      fs.renameSync(name + "-gone", name);
    }
    // Used history without its witness is not a new installation, not even an empty file in its place.
    fs.unlinkSync(place.witness);
    refused(() => WorkRegistry.init(place)); expect(fs.existsSync(place.witness)).toBe(false);
    expect(raw(db => db.prepare("SELECT count(*) FROM taken").pluck().get())).toBe(2);
  });
  it("stops on a cut-off, foreign or altered database", () => {
    const good = fs.readFileSync(file);
    const altered: Record<string, () => void> = {
      "cut off": () => fs.truncateSync(file, good.length / 2), empty: () => fs.truncateSync(file, 0), "not a database": () => fs.writeFileSync(file, "hello"),
      "changed limits": () => raw(db => db.exec("DROP TRIGGER policies_fixed; UPDATE policies SET policy = replace(policy, '\"minNetCents\":1', '\"minNetCents\":0')")),
      "changed limits, guard put back": () => raw(db => {
        const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'policies_fixed'").pluck().get() as string;
        db.exec("DROP TRIGGER policies_fixed; UPDATE policies SET policy = replace(policy, '\"maxOutstanding\":24', '\"maxOutstanding\":25')"); db.exec(guard);
      }),
      "changed job, guard put back": () => raw(db => {
        const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'taken_ends'").pluck().get() as string;
        db.exec("DROP TRIGGER taken_ends; UPDATE taken SET minutes = 1 WHERE id = 1"); db.exec(guard);
      }),
      "missing guard": () => raw(db => db.exec("DROP TRIGGER taken_kept")), "missing index": () => raw(db => db.exec("DROP INDEX taken_active")),
      "extra table": () => raw(db => db.exec("CREATE TABLE more(id INTEGER)")), "other version": () => raw(db => db.pragma("user_version = 999")),
      "no switch row": () => raw(db => db.exec("DELETE FROM meta")),
      "a job without its limits": () => raw(db => {
        const guard = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'policies_kept'").pluck().get() as string;
        db.pragma("foreign_keys = OFF"); db.exec("DROP TRIGGER policies_kept; DELETE FROM policies"); db.exec(guard);
      }),
    };
    for (const [what, change] of Object.entries(altered)) {
      change();
      refused(open, what); refused(view, what);
      for (const extra of ["-wal", "-shm"]) fs.rmSync(file + extra, { force: true });
      fs.writeFileSync(file, good);
    }
    expect(open().status()).toMatchObject({ on: true, total: 2 });
  });
  it("stops when the database is an older copy, and when the witness belongs to another history", () => {
    const old = fs.readFileSync(file), before = fs.readFileSync(place.witness);
    open().cancel(1); shut();
    const now = fs.readFileSync(file);
    fs.writeFileSync(file, old); withheld("older copy");
    fs.writeFileSync(file, now); expect(open().status().taken[0].state).toBe("cancelled"); shut();
    const { store, generation } = head();
    for (const other of [{ store: store.replace(/^./, first => first === "0" ? "1" : "0"), generation }, { store, generation: generation + 1 }, { store, generation: generation - 2 },
      { store, generation: String(generation) }, { store, generation, more: 1 }, { store }, null, [], "text"]) {
      fs.writeFileSync(place.witness, JSON.stringify(other)); withheld(JSON.stringify(other));
    }
    fs.writeFileSync(place.witness, "{"); withheld("not JSON");
    fs.writeFileSync(place.witness, before); // One step behind: a write that was cut off.
    expect(view().taken[0].state).toBe("cancelled"); expect(fs.readFileSync(place.witness)).toEqual(before);
    expect(open().status().taken[0].state).toBe("cancelled"); expect(head()).toEqual({ store, generation });
  });
  it("does not move the witness forward for a damaged database", () => {
    const before = fs.readFileSync(place.witness);
    open().cancel(1); shut();
    fs.writeFileSync(place.witness, before); raw(db => db.exec("DROP TRIGGER taken_kept"));
    withheld(); expect(fs.readFileSync(place.witness)).toEqual(before);
  });
  it("stops the writer when the witness changes under it, and writes nothing more", () => {
    open(); const { store, generation } = head();
    fs.writeFileSync(place.witness, JSON.stringify({ store, generation: generation - 1 }));
    refused(() => registry!.take([decided(3)])); refused(() => registry!.setLimits(limits())); refused(() => registry!.status());
    fs.writeFileSync(place.witness, JSON.stringify({ store, generation }));
    expect(registry!.status().total).toBe(2);
  });
  it("lets a view look again when a writer was faster, at most four times", () => {
    const { store, generation } = head(), text = (n: number) => JSON.stringify({ store, generation: n });
    const wait = vi.spyOn(Atomics, "wait").mockImplementation(() => { fs.writeFileSync(place.witness, text(generation)); return "timed-out"; });
    fs.writeFileSync(place.witness, text(generation - 2));
    expect(view().total).toBe(2); expect(wait).toHaveBeenCalledTimes(1);
    wait.mockClear().mockReturnValue("timed-out");
    fs.writeFileSync(place.witness, text(generation - 2));
    refused(view); expect(wait).toHaveBeenCalledTimes(3);
    wait.mockClear(); fs.writeFileSync(place.witness, text(generation + 1)); refused(view); expect(wait).not.toHaveBeenCalled();
  });
});

describe("the first installation", () => {
  beforeEach(() => { shut(); place = { ...place, root: path.join(root, "second"), witness: path.join(root, "second-witness") }; file = path.join(place.root, "work.db"); });
  it("takes a new or an empty folder and refuses one with anything in it, which stays", () => {
    fs.mkdirSync(place.root, { mode: 0o700 });
    for (const name of ["notes.txt", "work.db-wal", ".replace-me"]) {
      fs.writeFileSync(path.join(place.root, name), "keep", { mode: 0o600 });
      refused(() => WorkRegistry.init(place), name); expect(fs.readFileSync(path.join(place.root, name), "utf8")).toBe("keep");
      fs.unlinkSync(path.join(place.root, name));
    }
    fs.writeFileSync(file, "", { mode: 0o600 }); refused(() => WorkRegistry.init(place)); expect(fs.readFileSync(file, "utf8")).toBe(""); fs.unlinkSync(file);
    registry = WorkRegistry.init(place);
    expect(registry.status()).toMatchObject({ on: false, off: "new", limits: null, total: 0 }); shut();
    refused(() => WorkRegistry.init(place));
  });
  it("completes only what was never used, and clears only its own unpublished names", () => {
    const cutOff = () => {
      const rename = fs.renameSync.bind(fs);
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (String(to) === place.witness) throw new Error("no space left"); rename(from, to); });
      refused(() => WorkRegistry.init(place)); vi.restoreAllMocks();
      expect([fs.existsSync(file), fs.existsSync(place.witness)]).toEqual([true, false]);
    };
    cutOff();
    const left = path.join(place.root, ".replace-00000000-0000-4000-8000-000000000000");
    fs.writeFileSync(left, "half", { mode: 0o640 }); refused(() => WorkRegistry.init(place)); expect(fs.existsSync(left)).toBe(true);
    fs.chmodSync(left, 0o600);
    WorkRegistry.init(place).close(); expect(head().generation).toBe(1); expect(fs.existsSync(left)).toBe(false);
    // An installation that was finished and then lost its witness is lost history, not a new one.
    fs.unlinkSync(place.witness); refused(() => WorkRegistry.init(place));
    fs.rmSync(place.root, { recursive: true }); cutOff();
    raw(db => db.exec("UPDATE meta SET off = NULL")); refused(() => WorkRegistry.init(place));
    raw(db => db.exec("UPDATE meta SET off = 'new', generation = 2")); refused(() => WorkRegistry.init(place));
    raw(db => db.exec("UPDATE meta SET generation = 1; INSERT INTO policies VALUES (1, 'x', 'x', 1)")); refused(() => WorkRegistry.init(place));
    expect(fs.existsSync(place.witness)).toBe(false);
  });
});

describe("backup and restore", () => {
  const backup = () => path.join(root, "backup");
  const elsewhere = () => ({ ...place, root: path.join(root, "restored") });
  const restore = (to = elsewhere(), from = backup()) => registry = WorkRegistry.restore(to, from);
  it("starts off in a new place, keeps history, ends what was taken, and retires the old place at once", () => {
    refused(() => registry!.backup(backup())); // Not while it is on.
    requestWorkStop(place); registry!.backup(backup()); shut();
    const { store, generation } = head(), copy = fs.readFileSync(backup());
    expect(restore().status()).toMatchObject({ on: false, off: "restored", limits: { number: 1 }, total: 2, taken: [{ state: "restored", counts: false }, { state: "restored" }] });
    expect(head()).toEqual({ store, generation: generation + 1 });
    expect(registry!.take([decided(3)])).toEqual({ withheld: "restored", ref: null });
    registry!.enable(); expect(registry!.take([decided(1)])).toMatchObject({ taken: [{ id: 3 }] }); shut();
    refused(() => WorkRegistry.open(place)); refused(() => WorkRegistry.view(place));
    expect(fs.readFileSync(backup())).toEqual(copy);
    // The same backup is no longer the latest.
    refused(() => restore({ ...place, root: path.join(root, "again") })); expect(fs.existsSync(path.join(root, "again"))).toBe(false);
  });
  it("refuses a backup that is older, altered, incomplete, open to others or of another user", () => {
    requestWorkStop(place); registry!.backup(backup());
    const bytes = fs.readFileSync(backup()), note = fs.readFileSync(backup() + ".manifest", "utf8"), put = (data: Buffer, text = note) => {
      fs.writeFileSync(backup(), data); fs.writeFileSync(backup() + ".manifest", text);
    };
    const never = (what: string, to = elsewhere()) => { refused(() => restore(to), what); expect(fs.existsSync(path.join(to.root, "work.db")), what).toBe(false); };
    shut();
    const flipped = Buffer.from(bytes); flipped[flipped.length - 1] ^= 1;
    put(flipped); never("one changed bit"); put(bytes.subarray(0, bytes.length / 2)); never("half"); put(bytes, note.replace("\"format\":1", "\"format\":2")); never("format");
    put(bytes, "{}"); never("empty note"); put(bytes);
    fs.chmodSync(backup(), 0o640); never("open"); fs.chmodSync(backup(), 0o600);
    fs.renameSync(backup() + ".manifest", backup() + ".note"); never("no note"); fs.renameSync(backup() + ".note", backup() + ".manifest");
    never("another model user", { ...elsewhere(), modelUid: place.modelUid + 1 });
    fs.mkdirSync(elsewhere().root, { mode: 0o700, recursive: true }); fs.writeFileSync(path.join(elsewhere().root, "notes"), "keep", { mode: 0o600 }); never("used folder");
    expect(fs.readFileSync(path.join(elsewhere().root, "notes"), "utf8")).toBe("keep"); fs.rmSync(elsewhere().root, { recursive: true });
    refused(() => restore(place)); // Never over a registry that exists.
    open().enable(); shut(); never("older than the witness");
  });
  it("writes a backup only beside neither the registry nor the witness, and never over a file", () => {
    requestWorkStop(place);
    for (const name of [path.join(place.root, "backup"), place.witness, place.witness + ".writer-lock", file, "relative", path.join(root, "home", ".afterzero", "b"), path.join(root, "none", "b")]) {
      refused(() => registry!.backup(name), name);
    }
    fs.writeFileSync(backup(), "keep", { mode: 0o600 }); refused(() => registry!.backup(backup())); expect(fs.readFileSync(backup(), "utf8")).toBe("keep"); fs.unlinkSync(backup());
    fs.writeFileSync(backup() + ".manifest", "keep", { mode: 0o600 }); refused(() => registry!.backup(backup())); expect(fs.existsSync(backup())).toBe(false);
  });
});

describe("a real SIGKILL in the middle", () => {
  /** Runs `work` in a program of its own and kills it at the given moment: a rename onto `target`, before or after, or inside the transaction. */
  function killed(work: string, moment: "before" | "after" | "inside", target: string): void {
    const script = `
      import fs from "node:fs";
      import Database from "better-sqlite3";
      import { WorkRegistry } from ${JSON.stringify(fileURLToPath(new URL("../economy/work/protected-store.ts", import.meta.url)))};
      const place = ${JSON.stringify(place)}, limits = ${JSON.stringify(limits({ maxOutstanding: 7 }))}, job = ${JSON.stringify(decided(3))};
      const kill = () => process.kill(process.pid, "SIGKILL");
      let armed = false; const arm = value => { armed = true; return value; };
      const rename = fs.renameSync.bind(fs);
      fs.renameSync = (from, to) => {
        const hit = armed && String(to) === ${JSON.stringify(target)};
        if (hit && ${JSON.stringify(moment)} === "before") kill();
        rename(from, to);
        if (hit && ${JSON.stringify(moment)} === "after") kill();
      };
      const prepare = Database.prototype.prepare;
      Database.prototype.prepare = function (sql) {
        if (armed && ${JSON.stringify(moment)} === "inside" && sql.startsWith("UPDATE meta SET generation")) kill();
        return prepare.call(this, sql);
      };
      ${work}
      process.exit(99);`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { env: process.env, encoding: "utf8", timeout: 20_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL");
  }
  it("leaves the old limits or the new ones, never a mix", () => {
    shut();
    const save = "const registry = WorkRegistry.open(arm(place)); registry.setLimits(limits);";
    killed(save, "inside", "");
    expect(open().status()).toMatchObject({ on: true, limits: { number: 1, policy: { maxOutstanding: 24 } }, taken: [{ state: "active" }, { state: "active" }] }); shut();
    for (const [moment, number] of [["before", 2], ["after", 3]] as const) {
      killed(save, moment, place.witness);
      expect(view()).toMatchObject({ on: false, off: "new_limits", limits: { number, policy: { maxOutstanding: 7 } }, taken: [{ state: "new_limits" }, { state: "new_limits" }] });
      expect(open().status().limits?.number).toBe(number); shut();
    }
  });
  it("takes a job once or not at all", () => {
    shut();
    const take = "const registry = WorkRegistry.open(arm(place)); registry.take([job]);";
    killed(take, "inside", ""); expect(open().status().total).toBe(2); shut();
    killed(take, "before", place.witness);
    expect(open().status()).toMatchObject({ on: true, total: 3 });
    expect(registry!.take([decided(3)])).toEqual({ withheld: "active", ref: "r000003" });
  });
  it.each(["before", "after"] as const)("completes an installation killed %s each of its files appears", moment => {
    shut(); place = { ...place, root: path.join(root, "second"), witness: path.join(root, "second-witness") }; file = path.join(place.root, "work.db");
    for (const target of [path.join(place.root, "writer.lock"), file, place.witness]) {
      killed("WorkRegistry.init(arm(place));", moment, target);
      const done = fs.existsSync(place.witness);
      if (done) expect(target).toBe(place.witness); else refused(open);
      registry = done ? WorkRegistry.open(place) : WorkRegistry.init(place);
      expect(registry.status()).toMatchObject({ on: false, off: "new", limits: null, total: 0 });
      expect(fs.readdirSync(place.root).filter(name => name.startsWith(".replace-"))).toEqual([]); shut();
      fs.rmSync(place.root, { recursive: true }); fs.unlinkSync(place.witness);
    }
  });
  it.each(["before", "after"] as const)("restores after a kill %s the copy or the witness appears, always off", moment => {
    requestWorkStop(place); const backup = path.join(root, "backup"); registry!.backup(backup); shut();
    place = { ...place, root: path.join(root, "restored") }; file = path.join(place.root, "work.db");
    const work = `WorkRegistry.restore(arm(place), ${JSON.stringify(backup)});`;
    killed(work, moment, file);
    if (moment === "before") { refused(open); killed(work, "before", place.witness); }
    // The copy is complete and one step ahead of the witness, so opening it ends the restore.
    expect(view()).toMatchObject({ on: false, off: "restored", total: 2, taken: [{ state: "restored" }, { state: "restored" }] });
    expect(open().status()).toMatchObject({ on: false, off: "restored" });
    refused(() => WorkRegistry.view({ ...place, root: path.join(root, "registry") }));
  });
});
