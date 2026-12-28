import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { Questions } from "../economy/work/questions.js";
import { readJudgment } from "../economy/work/judge.js";
import { WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { policyFor } from "./work-policy-fixture.js";
import { fits } from "./work-model-server.js";

let root: string, place: Place, registry: WorkRegistry, clock: number;
const START = Date.parse("2026-12-28T05:00Z"), MINUTE = 60000;
const key = (n: number) => n.toString(16).padStart(64, "0");
beforeEach(() => {
  clock = START; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "questions-readable-")));
  place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place); registry.setLimits(policyFor()); registry.enable();
});
afterEach(() => { registry.close(); vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });
async function round(keys: string[], reply: (key: string) => string) {
  let current = "";
  const questions = new Questions(registry, async () => reply(current)), asked: string[] = [];
  questions.begin("o0001", 1);
  for (const each of questions.sort(keys, each => each)) {
    if (registry.memory.get(each) || !questions.may(each)) continue;
    current = each; asked.push(each);
    const judgment = readJudgment(await questions.ask([]));
    if (judgment) registry.memory.put(each, judgment);
  }
  questions.end(); return asked;
}
it("retries many held good ads within two rounds once a new ad makes sense after four nonsense hours", async () => {
  const keys = Array.from({ length: 24 }, (_, i) => key(i + 1));
  for (let n = 0; n < 16; n++) { await round(keys, () => n % 2 ? "Here is prose." : "?"); clock += 15 * MINUTE; }
  expect(keys.some(each => registry.memory.misses(each).times > 1)).toBe(true); // Original blame is retained.
  await round([...keys, key(999)], () => fits()); clock += MINUTE; await round(keys, () => fits());
  expect(keys.every(each => registry.memory.get(each))).toBe(true);
});
it.each(["definite", "uncertain"])("keeps exponential word waits when other ads get readable %s answers", async kind => {
  const failedAt: number[] = [];
  for (let n = 0; n < 32; n++) {
    if ((await round([key(1), key(100 + n)], each => each === key(1) ? "?" : fits(kind === "uncertain" ? { same_work: null } : {}))).includes(key(1))) failedAt.push(n * 15);
    clock += 15 * MINUTE;
  }
  expect(failedAt).toEqual([0, 15, 45, 105, 225, 465]); expect(registry.memory.misses(key(1)).times).toBe(6);
});
it("forgets firm evidence at restart and gives every persisted blame another try after a readable answer", async () => {
  const keys = Array.from({ length: 24 }, (_, i) => key(i + 1));
  for (let n = 0; n < 8; n++) {
    await round([...keys, key(100 + n)], each => keys.includes(each) ? "?" : fits()); clock += 15 * MINUTE;
  }
  expect(keys.every(each => registry.memory.misses(each).times > 0)).toBe(true);
  registry.close(); registry = WorkRegistry.open(place);
  await round([...keys, key(999)], () => fits()); clock += MINUTE; await round(keys, () => fits());
  expect(keys.every(each => registry.memory.get(each))).toBe(true);
});
it("a later all-nonsense blame removes earlier firm evidence", async () => {
  await round([key(1), key(2)], each => each === key(1) ? "?" : fits()); clock += 15 * MINUTE;
  expect(await round([key(1)], () => "?")).toEqual([key(1)]); clock += MINUTE;
  expect(await round([key(1), key(3)], () => fits())).toContain(key(1));
});
it("allows only three second tries in vain in a row and a readable answer resets that count", async () => {
  const keys = Array.from({ length: 9 }, (_, i) => key(i + 1));
  for (const each of keys) registry.memory.missed(each);
  clock += 15 * MINUTE;
  expect(await round(keys, each => each === key(1) ? fits() : "?")).toEqual(keys.slice(0, 4));
});
