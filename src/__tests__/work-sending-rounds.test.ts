/** Whole rounds on registry version 6 (E4f.1). A job whose ad was closed for a moment while the store was full is not lost any more, and a package that may
 * be on its way holds its request. Nothing is sent here: the test itself notes what a later step will note. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as isolation from "../economy/isolate.js";
import { auditOrders } from "../economy/verify.js";
import { takeWhatFits } from "../economy/work/decide.js";
import { WorkRegistry } from "../economy/work/protected-store.js";
import { sha256 } from "../economy/work/store.js";
import { ad, MINUTE, OPENS, world } from "./work-round-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>>, places: number;
type Ad = ReturnType<typeof ad>;
const requestOf = (id: string) => `o0001:${sha256(["work-source-ref-1", id])}`, RECEIPT = "7".repeat(64), last = <T>(rows: readonly T[]): T => rows.at(-1)!;
beforeEach(async () => { // A small store: so many results and jobs at once.
  w = await world(); w.limits(); places = 16;
  vi.spyOn(WorkRegistry.prototype, "room").mockImplementation(function (this: WorkRegistry) { return places - this.waiting().length - this.status().taken.filter(job => job.counts).length; });
});
afterEach(() => w.close());
const next = async (...ads: Ad[]) => { w.later(15); w.page.ads = ads; const { delivery, execution } = await w.round(); return { ...delivery, waits: JSON.stringify(delivery.waits), done: execution.verified, failed: execution.failed }; };
const start = (execution: number) => { const { packed } = w.registry.waiting().find(each => each.execution === execution)!; return w.registry.startSending(execution, { sha256: packed!.package_sha256!, bytes: packed!.package_bytes! }); };

it("does a job once more when its ad was closed for a moment while the store was full, and only once", async () => {
  places = 1; expect(await next(ad(1))).toMatchObject({ done: 1, packed: 1 }); const [first] = w.registry.waiting();
  expect(await next(ad(1, { status: "closed" }), ad(2))).toMatchObject({ done: 1, withdrawn: 1, clear: 0 }); expect(w.registry.deliveries().filter(each => each.reason === "room")).toMatchObject([{ execution: first.execution }]);
  expect(await next(ad(1), ad(2))).toMatchObject({ done: 0, clear: 1 }); // Its ad is open again, but there is no room.
  places = 2; expect(await next(ad(1), ad(2))).toMatchObject({ done: 1, clear: 1 }); expect(await next(ad(1), ad(2))).toMatchObject({ done: 0, clear: 2, waits: "{}" }); const again = last(w.registry.waiting());
  expect(again.job.basisSha256).toBe(first.job.basisSha256); expect(again.packed!.package_sha256).toBe(first.packed!.package_sha256); expect(again.execution).toBeGreaterThan(first.execution);
  expect(await next(ad(1, { status: "closed" }), ad(2), ad(3))).toMatchObject({ done: 1, withdrawn: 1 }); places = 16; // A second time is the last.
  for (let i = 0; i < 2; i++) expect(await next(ad(1), ad(2), ad(3))).toMatchObject({ done: 0, clear: 2 }); expect(w.registry.waiting().some(each => each.request === requestOf("job-1"))).toBe(false);
});
it("does not look again at the ad of a job that failed, and does not plan it either", async () => {
  const real = isolation.runStage, broken = vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => { if (stage === auditOrders) throw new Error("Broken check"); return real(stage, text); }), due = { due: "2026-12-28T05:45Z" }; expect(await next(ad(1, due))).toMatchObject({ done: 0, failed: 1 }); broken.mockRestore();
  w.later(15); expect((await w.round()).execution).toEqual({ started: 0, verified: 0, failed: 0, interrupted: 0, waits: {} }); // An ad that could still become a job would be counted as too late for another look now.
  expect(takeWhatFits(w.state.raw, w.registry)).toEqual({ waits: null, taken: [], left: [], forOwner: 0 });
});
it("holds a package that may be on its way, and takes nothing of its request any more", async () => {
  await next(ad(1), ad(2)); const [one, two] = w.registry.waiting(); expect(await next(ad(1), ad(2))).toMatchObject({ clear: 2 }); start(one.execution); places = 2;
  expect(await next(ad(1), ad(2))).toMatchObject({ clear: 1, waits: '{"sending":1}' }); expect(await next(ad(1, { status: "closed" }), ad(2), ad(3))).toMatchObject({ done: 0, withdrawn: 0, clear: 1, waits: '{"sending":1}' }); // Not given up for room either.
  w.registry.settleSending(one.execution, { state: "absent", reason: "not_there" }); expect(await next(ad(1), ad(2))).toMatchObject({ clear: 2, waits: "{}" }); start(one.execution); w.registry.settleSending(one.execution, { state: "delivered", receipt_sha256: RECEIPT }); places = 16;
  for (const change of [{}, { priceCents: 9 }, { task: "Something else" }]) expect(await next(ad(1, change), ad(2))).toMatchObject({ done: 0, clear: 1, withdrawn: 0 }); expect(w.registry.waiting().map(each => each.execution)).toEqual([two.execution]);
  expect(w.registry.status().taken.filter(job => job.basisSha256 === one.job.basisSha256)).toHaveLength(1);
});
it("says that the log is full and still looks at what is done", async () => {
  await next(ad(1)); const max = vi.spyOn(WorkRegistry.prototype, "take").mockReturnValue({ withheld: "log_full", ref: null }); w.later(15); w.page.ads = [ad(1), ad(2)];
  expect(await w.round()).toMatchObject({ round: { waits: "log_full", taken: [] }, delivery: { clear: 1 }, execution: { started: 0 } }); max.mockRestore(); expect(await next(ad(1), ad(2))).toMatchObject({ done: 1 });
});

const [from, to = from] = (process.env.WORK_WORLDS ?? "").split("-").filter(Boolean).map(Number); // A longer search by hand: 1-100.
/** Chance opens and closes ads, changes their price, fills a store of four places and lets packages go out. The test keeps its own books: which ad each result was made
 * for, how often, and which requests were on their way. It does not know how the program decides. */
it.each(from ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [2, 5, 7])("world %i: no job is lost for room, none is made a third time, and one request goes out once", async seed => {
  let at = seed * 0x9e3779b9;
  const chance = () => { at = (at + 0x6d2b79f5) | 0; let t = Math.imul(at ^ (at >>> 15), 1 | at); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const page = new Map<string, Ad>(), original = new Map<string, Ad>(), made = new Map<number, { id: string; text: string }>(), givenUp = new Map<string, number>(), cancelled = new Set<string>();
  const course = new Map<string, { execution: number; state: string }>(), totals = { made: 0, clear: 0, room: 0, again: 0, sent: 0, delivered: 0 }; let seen = 0;
  /** What the registry says since the last call, put into the test's own books, with every rule that must hold at each step. */
  const account = () => {
    for (const { execution, request, packed } of w.registry.waiting()) if (!made.has(execution)) {
      const now = [...page.values()].find(each => requestOf(each.id) === request)!, text = JSON.stringify(now), before = [...made.values()].filter(each => each.text === text).length;
      expect(packed).not.toBeNull(); expect(course.has(now.id), "made after it was on its way").toBe(false); expect(cancelled.has(now.id)).toBe(false); expect(before).toBe(givenUp.get(text) ?? 0); expect(before).toBeLessThan(2);
      made.set(execution, { id: now.id, text }); totals.made++; if (before) totals.again++;
    }
    const rows = w.registry.deliveries(); for (const { reason, execution } of rows.slice(seen)) if (reason === "room") { const { text, id } = made.get(execution)!; expect(JSON.stringify(page.get(id))).not.toBe(text); expect(course.get(id)?.state).not.toBe("sending"); givenUp.set(text, (givenUp.get(text) ?? 0) + 1); totals.room++; } seen = rows.length;
    const ways = new Map<string, Set<number>>(); for (const { recipient, execution } of w.registry.sendings()) ways.set(recipient, (ways.get(recipient) ?? new Set()).add(execution)); for (const each of ways.values()) expect(each.size).toBe(1);
  };
  const round = async () => {
    w.page.ads = [...page.values()].sort(() => chance() - 0.5); const here = new Set(w.registry.waiting().map(each => each.execution));
    const open = [...made].filter(([execution, { id, text }]) => here.has(execution) && course.get(id)?.state !== "sending" && JSON.stringify(page.get(id)) === text), expected = new Set(open.map(([, { id }]) => id)).size;
    const { delivery, execution } = await w.round(); expect([delivery.clear, execution.failed], JSON.stringify(delivery)).toEqual([expected, 0]); totals.clear += expected; account(); return open.map(([each]) => each).filter(each => w.registry.waiting().some(other => other.execution === each));
  };
  places = 4;
  for (let turn = 0; turn < 24; turn++) {
    w.now.ms = OPENS + (turn + 1) * 15 * MINUTE; if (turn < 14) { const each = ad(turn + 1); page.set(each.id, each); original.set(each.id, each); }
    for (const [id, each] of original) if (chance() < 0.3) page.set(id, chance() < 0.5 ? each : chance() < 0.7 ? { ...each, status: "closed" } as Ad : { ...each, priceCents: 2 + Math.floor(chance() * 2) } as Ad);
    if (chance() < 0.1) { const some = w.registry.waiting(); if (some.length) { const { job, execution } = some[Math.floor(chance() * some.length)]; w.registry.cancel(job.id); cancelled.add(made.get(execution)!.id); } }
    if (chance() < 0.15) { w.registry.close(); w.registry = WorkRegistry.open(w.place); }
    for (const [id, way] of course) if (way.state === "sending" && chance() < 0.5) { // The service says what became of it.
      const state = chance() < 0.4 ? "delivered" : chance() < 0.8 ? "absent" : "refused"; w.registry.settleSending(way.execution, state === "absent" ? { state, reason: chance() < 0.5 ? "not_sent" : "not_there" } : { state, receipt_sha256: RECEIPT }); way.state = state; if (state === "delivered") totals.delivered++; expect(id).toBeTruthy();
    }
    const clear = await round(); if (clear.length && chance() < 0.35) { const execution = clear[Math.floor(chance() * clear.length)], { id } = made.get(execution)!; start(execution); course.set(id, { execution, state: "sending" }); totals.sent++; account(); }
  }
  // Every ad stands as it stood at first and there is room for all: whatever was not cancelled, on its way or given up twice is made by now.
  places = 60; for (const [id, each] of original) page.set(id, each); for (let i = 0; i < 3; i++) { w.later(15); await round(); }
  const here = new Set(w.registry.waiting().map(({ execution }) => made.get(execution)!.text)); for (const [id, each] of original) if (!course.has(id) && !cancelled.has(id) && (givenUp.get(JSON.stringify(each)) ?? 0) < 2) expect(here.has(JSON.stringify(each)), `${id} is lost`).toBe(true);
  if (from) console.log(`world ${seed}: ${JSON.stringify(totals)}`); else { expect(totals.room).toBeGreaterThan(2); expect(totals.again).toBeGreaterThan(0); expect(totals.sent).toBeGreaterThan(2); expect(totals.delivered).toBeGreaterThan(0); }
}, 120_000);
