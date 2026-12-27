/** E4c.2c: the owner's controls. Disposable folders, no source, no model and no network. */
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseWorkCommand, readWorkConfig, runWorkCommand, WORK_USAGE, WorkControlError } from "../economy/work/owner.js";
import { WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { decided, policyFor } from "./work-policy-fixture.js";

let root: string, config: string, place: Place, clock: number;
const put = (name: string, value: unknown) => { const file = path.join(root, name); fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 }); return file; };
const run = (kind: string, ...rest: string[]) => runWorkCommand(parseWorkCommand([kind, config, ...rest]));
const fails = async (work: Promise<unknown>, text: string | RegExp = "The control stopped.") => {
  const error = await work.then(() => null, (thrown: unknown) => thrown);
  expect(error).toBeInstanceOf(WorkControlError); expect((error as Error).message).toMatch(text);
  expect((error as Error).message).not.toContain(root);
};
const inside = <T>(work: (registry: WorkRegistry) => T): T => { const registry = WorkRegistry.open(place); try { return work(registry); } finally { registry.close(); } };
const ready = async (change = {}) => { await run("init"); await run("limits", put("limits.json", policyFor(change))); await run("enable"); };
beforeEach(() => {
  clock = Date.parse("2026-12-27T09:00:00Z");
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-owner-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  config = put("config.json", { version: 1, ...place });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("the closed list of controls", () => {
  it("knows each control in one form", () => {
    for (const kind of ["status", "init", "enable", "stop"]) expect(parseWorkCommand([kind, "/c"])).toEqual({ action: "--work", control: { kind, config: "/c" } });
    for (const kind of ["limits", "backup"]) expect(parseWorkCommand([kind, "/c", "/f"])).toEqual({ action: "--work", control: { kind, config: "/c", file: "/f" } });
    expect(parseWorkCommand(["restore", "/c", "/f", "--latest-exclusive"])).toEqual({ action: "--work", control: { kind: "restore", config: "/c", file: "/f" } });
    expect(parseWorkCommand(["cancel", "/c", "12"])).toEqual({ action: "--work", control: { kind: "cancel", config: "/c", id: 12 } });
  });
  it("refuses every other form without repeating it", () => {
    for (const options of [["status"], ["status", "c"], ["status", "/c/../d"], ["status", "/c", "/f"], ["init", "/c", "--force"], ["limits", "/c"], ["limits", "/c", "f"], ["limits", "/c", "/f", "x"],
      ["restore", "/c", "/f"], ["restore", "/c", "/f", "--force"], ["restore", "/c", "/f", "--latest-exclusive", "x"], ["cancel", "/c"], ["cancel", "/c", "0"], ["cancel", "/c", "01"], ["cancel", "/c", "1.5"],
      ["cancel", "/c", "-1"], ["cancel", "/c", "1234567890123456"], ["secret-word", "/c"], ["", "/c"], ["Status", "/c"]]) {
      expect(() => parseWorkCommand(options), options.join(" ")).toThrow(WORK_USAGE);
    }
  });
  it("offers nothing for a single job but taking it back", () => {
    expect(WORK_USAGE).toContain("AFTERZERO decides on every job by itself");
    for (const kind of ["approve", "accept", "allow", "review", "confirm"]) for (const rest of [["1"], ["/f"], []]) expect(() => parseWorkCommand([kind, "/c", ...rest])).toThrow(WorkControlError);
  });
  it("touches nothing when only asked how it is used", async () => {
    const before = fs.readdirSync(root).sort();
    expect(await runWorkCommand(parseWorkCommand([]))).toEqual({ usage: WORK_USAGE });
    expect(fs.readdirSync(root).sort()).toEqual(before);
  });
});

describe("the private config", () => {
  it("takes exactly its four fields from a private file outside the registry", async () => {
    expect(readWorkConfig(config)).toEqual(place);
    for (const change of [{ version: 2 }, { version: undefined }, { extra: 1 }, { root: 7 }, { witness: null }, { modelUid: "1" }, { root: config }, { root: root }, { witness: config }]) {
      put("config.json", { version: 1, ...place, ...change }); await fails(run("init")); expect(fs.existsSync(place.root), JSON.stringify(change)).toBe(false);
    }
    for (const text of ["", "[]", "null", "{", "7"]) { put("config.json", text); await fails(run("init")); }
    put("config.json", { version: 1, ...place });
    fs.chmodSync(config, 0o644); await fails(run("init")); fs.chmodSync(config, 0o600);
    fs.linkSync(config, path.join(root, "second")); await fails(run("init")); fs.unlinkSync(path.join(root, "second"));
    put("config.json", JSON.stringify({ version: 1, ...place }) + " ".repeat(4_096)); await fails(run("init"));
    config = path.join(root, "none.json"); await fails(run("init"));
    expect(fs.existsSync(place.root)).toBe(false);
  });
});

describe("the controls at work", () => {
  it("sets the limits once, and then AFTERZERO works without the owner", async () => {
    expect(await run("init")).toMatchObject({ action: "init", on: false, off: "new", limits: null, jobs: { taken: 0 } });
    expect(await run("limits", put("limits.json", policyFor()))).toMatchObject({ on: false, off: "new_limits", limits: { number: 1, leastPayCents: 1, mostAtOnce: 24, sources: [{ source: "o0001", inTheWay: null }] } });
    expect(await run("enable")).toMatchObject({ on: true, off: null, hours: { open: true, from: "2026-12-27T05:00Z", until: "2026-12-27T13:00Z" }, next: expect.stringContaining("decides on every job by itself") });
    inside(registry => registry.take([decided(1), decided(2)]));
    expect(await run("status")).toMatchObject({ on: true, decides: "AFTERZERO, on every job by itself", jobs: { taken: 2, active: 2, minutesBooked: 40, latest: [{ ref: "r000001", counts: true, netCents: 1 }, {}] }, mode: "pretend-sources-only" });
  });
  it("shows the status without writing, also while the service runs", async () => {
    await ready(); const registry = WorkRegistry.open(place), before = fs.readFileSync(place.witness, "utf8");
    try { expect(await run("status")).toMatchObject({ on: true }); await fails(run("enable")); await run("stop"); expect(await run("status")).toMatchObject({ on: false, off: "stopped" }); } finally { registry.close(); }
    expect(fs.readFileSync(place.witness, "utf8")).toBe(before);
    expect(await run("enable")).toMatchObject({ on: true });
  });
  it("names the wrong limit, keeps the old ones, and says nothing more about anything else", async () => {
    await ready();
    await fails(run("limits", put("limits.json", { ...policyFor(), minNetCents: 0 })), /Check minNetCents\. Nothing was changed/);
    await fails(run("limits", put("limits.json", "{ private words")));
    fs.chmodSync(put("limits.json", policyFor()), 0o644); await fails(run("limits", path.join(root, "limits.json")));
    expect(await run("status")).toMatchObject({ on: true, limits: { number: 1 } });
  });
  it("takes one job back for good and leaves the others", async () => {
    await ready(); inside(registry => registry.take([decided(1), decided(2)]));
    expect(await run("cancel", "1")).toMatchObject({ on: true, jobs: { taken: 2, active: 1, latest: [{ state: "cancelled" }, { state: "active", counts: true }] } });
    await fails(run("cancel", "1")); await fails(run("cancel", "9"));
    expect(inside(registry => registry.take([decided(1)]))).toEqual({ withheld: "cancelled", ref: "r000001" });
  });
  it("backs up while off and restores into a new place, off", async () => {
    await ready(); inside(registry => registry.take([decided(1)]));
    const backup = path.join(root, "backup"); await fails(run("backup", backup)); await run("stop");
    expect(await run("backup", backup)).toMatchObject({ action: "backup", on: false });
    put("config.json", { version: 1, ...place, root: path.join(root, "restored") });
    expect(await run("restore", backup, "--latest-exclusive")).toMatchObject({ on: false, off: "restored", jobs: { taken: 1, active: 0 } });
    put("config.json", { version: 1, ...place }); await fails(run("status"));
  });
  it("calls nobody: no socket and no lookup in any control, also with a source and a model set", async () => {
    const connect = vi.spyOn(net.Socket.prototype, "connect"), lookup = vi.spyOn(dns, "lookup"), fetched = vi.spyOn(globalThis, "fetch");
    await ready(); await run("status"); await run("stop"); await run("backup", path.join(root, "backup"));
    put("config.json", { version: 1, ...place, root: path.join(root, "restored") });
    await run("restore", path.join(root, "backup"), "--latest-exclusive"); await run("enable"); await fails(run("cancel", "1"));
    for (const call of [connect, lookup, fetched]) expect(call).not.toHaveBeenCalled();
  });
});
