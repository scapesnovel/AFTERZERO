import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { runWorkCommand, parseWorkCommand } from "../economy/work/owner.js";
import { runWork, type Line } from "../economy/work/service.js";
import { WorkRegistry, requestWorkStop, type Place } from "../economy/work/protected-store.js";
import { wordsKey } from "../economy/work/judge.js";
import { policyFor } from "./work-policy-fixture.js";
import { ad, openRules } from "./work-ads-fixture.js";
import { fits } from "./work-model-server.js";
import { pretendSource } from "./work-source-server.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
const handles = vi.hoisted(() => [] as { raw: { open: boolean; pragma: (text: string, options: { simple: boolean }) => unknown } }[]);
vi.mock("../state/database.js", async original => {
  const actual = await original<typeof import("../state/database.js")>();
  return { ...actual, createDatabase: (...args: Parameters<typeof actual.createDatabase>) => {
    const state = actual.createDatabase(...args); handles.push(state); return state;
  } };
});
let root: string, database: string, config: string, place: Place, end: AbortController, lines: Line[];
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendSource>>;
let ads: ReturnType<typeof ad>[], sourceReply: () => object | null, modelReply: (n: number) => object | null;
const put = (name: string, content: unknown) => { const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(content), { mode: 0o600 }); return file; };
const control = (kind: string, ...args: string[]) => runWorkCommand(parseWorkCommand([kind, config, ...args]));
const answer = (content: string) => ({ choices: [{ message: { role: "assistant", content } }] });
const running = (once = false, extra = {}) => runWork(place, database, { once, signal: end.signal, say: line => { lines.push(line); }, ...extra });
const view = <T>(work: (registry: WorkRegistry) => T) => { const registry = WorkRegistry.view(place); try { return work(registry); } finally { registry.close(); } };
function arrived() { let done = () => {}; const promise = new Promise<void>(resolve => { done = resolve; }); return { promise, done: () => done() }; }
async function boundedStop(work: Promise<unknown>) {
  const started = performance.now(), fallback = setTimeout(() => end.abort(), 1500);
  try { const result = await work; expect(performance.now() - started).toBeLessThan(1000); return result; }
  finally { clearTimeout(fallback); }
}
beforeEach(async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-28T05:00Z"));
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-lifecycle-")));
  fs.mkdirSync(path.join(root, "home")); vi.stubEnv("HOME", path.join(root, "home"));
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  config = put("config.json", { version: 1, ...place }); database = path.join(root, "state.db");
  const state = createDatabase(database); getOrCreateLocalIdentity(state); state.close(); handles.length = 0;
  const real = fs.lstatSync;
  vi.spyOn(fs, "lstatSync").mockImplementation(((file: string, options?: object) => {
    const stat = real(file, options as undefined);
    return file === database ? Object.assign(Object.create(Object.getPrototypeOf(stat) as object), stat, { uid: place.modelUid }) as fs.Stats : stat;
  }) as typeof fs.lstatSync);
  ads = [ad(1)]; sourceReply = () => ({ requests: ads, next: null }); modelReply = () => answer(fits());
  source = await pretendSource(() => sourceReply()); model = await pretendSource((_cursor, n) => modelReply(n));
  await control("init");
  await control("limits", put("limits.json", policyFor({ sources: [openRules(source.origin)], model: { origin: model.origin, name: "pretend:1b" } })));
  await control("enable"); end = new AbortController(); lines = [];
});
afterEach(async () => {
  end.abort(); await source.close(); await model.close();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

it.each(["source", "model"])("cancels a pending %s at owner stop within a second and closes its read without a line", async pending => {
  const entered = arrived();
  if (pending === "source") sourceReply = () => { entered.done(); return null; };
  else modelReply = () => { entered.done(); return null; };
  const work = running(); await entered.promise; requestWorkStop(place);
  expect(await boundedStop(work)).toEqual({ ended: "stopped" }); expect(lines).toEqual([]);
  expect(view(registry => registry.status().taken)).toEqual([]);
  expect(handles).toHaveLength(1); expect(handles[0].raw.open).toBe(false);
  const state = createDatabase(database);
  expect(state.raw.prepare("SELECT state, reason FROM work_reads ORDER BY sequence").all())
    .toEqual([{ state: "started", reason: null }, { state: "ended", reason: "stopped" }]); state.close();
});

it("does not charge earlier unanswered words when an owner-cancelled round also had a successful answer", async () => {
  ads = [ad(1), ad(2), ad(3)]; const entered = arrived();
  modelReply = n => n === 1 ? answer("not a judgment") : n === 2 ? answer(fits()) : (entered.done(), null);
  const work = running(); await entered.promise; requestWorkStop(place);
  expect(await boundedStop(work)).toEqual({ ended: "stopped" });
  const key = wordsKey("pretend:1b", ads[0]);
  expect(view(registry => registry.memory.misses(key))).toEqual({ times: 0, lastMs: 0 });
  expect(lines).toEqual([]);
});

it("a once round aborted by the system returns told_to_end, not once, and clears its monitor", async () => {
  const entered = arrived(); modelReply = () => { entered.done(); return null; };
  const clear = vi.spyOn(globalThis, "clearInterval"), work = running(true);
  await entered.promise; end.abort();
  expect(await boundedStop(work)).toEqual({ ended: "told_to_end" });
  expect(lines).toEqual([]); expect(clear).toHaveBeenCalled(); expect(handles[0].raw.open).toBe(false);
});

it("never calls rest again after its end signal and frees both database and registry", async () => {
  let rests = 0, timeout: unknown;
  expect(await running(false, { everyMs: 100, lookMs: 10, rest: async () => {
    rests++; timeout = handles[0].raw.pragma("busy_timeout", { simple: true }); end.abort();
  } })).toEqual({ ended: "told_to_end" });
  expect(rests).toBe(1); expect(timeout).toBe(500); expect(handles[0].raw.open).toBe(false);
  await control("stop"); expect(view(registry => registry.status().off)).toBe("stopped");
});
