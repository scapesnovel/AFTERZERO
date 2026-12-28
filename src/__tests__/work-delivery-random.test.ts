/** Chance changes the ads after their jobs were done, and the owner's mind (E4e.4). The test keeps its own copy of each ad as it was done and counts by
 * itself how many packages may go out at each look. It does not know how that is decided. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestWorkStop, WorkRegistry } from "../economy/work/protected-store.js";
import { sha256 } from "../economy/work/store.js";
import { ad, HEADER, MINUTE, OPENS, world } from "./work-round-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });
afterEach(() => w.close());
type Ad = ReturnType<typeof ad>;
const [first, last = first] = (process.env.WORK_WORLDS ?? "").split("-").filter(Boolean).map(Number); // A longer search by hand: 1-100.
it.each(first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [3, 8])("world %i: says clear for exactly the unchanged ads, once each", async seed => {
  let at = seed * 0x9e3779b9;
  const chance = () => { at = (at + 0x6d2b79f5) | 0; let t = Math.imul(at ^ (at >>> 15), 1 | at); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const one = <T>(...of: T[]): T => of[Math.floor(chance() * of.length)], page = new Map<string, Ad>(), original = new Map<string, Ad>(), minute = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
  /** What each finished job was done for, by the number of its execution. */
  const doneFor = new Map<number, { id: string; text: string; due: string | null }>(), cancelled = new Set<string>(), totals = { clear: 0, done: 0, held: 0, withdrawn: 0, lost: 0 };
  let n = 0, on = true;
  for (let turn = 0; turn < 30; turn++) {
    w.now.ms = OPENS + turn * 15 * MINUTE;
    if (n < 14) for (let i = 0; i < 2; i++) { const each = ad(++n, chance() < 0.4 ? { due: minute(w.now.ms + Math.floor(20 + chance() * 200) * MINUTE) } : {}); page.set(each.id, each); original.set(each.id, each); }
    for (const [id, each] of page) if (chance() < 0.25) {
      const other = one<Partial<Ad> | null>({ priceCents: 2 + turn }, { status: "closed" }, { terms: `Paid on acceptance, note ${turn}.` }, { task: `Tidy these orders, please, ${turn}` }, { input: `${HEADER}ORD-00090${turn % 10},1,2024-02-29,PAD-124,Pencil,1,2.00,East\r\n` }, { rights: "denied" }, { reserved: false }, null, null);
      if (other) page.set(id, { ...each, ...other }); else if (chance() < 0.5) page.set(id, original.get(id)!); else page.delete(id); // Back to what it was, or gone from the page.
    } else if (!page.has(id) && chance() < 0.5) page.set(id, original.get(id)!);
    for (const id of original.keys()) if (!page.has(id) && chance() < 0.3) page.set(id, original.get(id)!);
    if (chance() < 0.1) { const some = w.registry.waiting().filter(each => doneFor.has(each.execution)); if (some.length) { const which = one(...some); w.registry.cancel(which.job.id); cancelled.add(doneFor.get(which.execution)!.id); } }
    if (chance() < 0.1) w.limits({ pages: 1 + turn % 10 }, { model: { origin: w.model.origin, name: one("pretend:1b", "other:1b") } }); // New limits and a new model: what was done stays done.
    if (chance() < 0.1) { requestWorkStop(w.place); on = false; } else if (!on) { w.registry.enable(); on = true; }
    if (chance() < 0.15) { w.registry.close(); w.registry = WorkRegistry.open(w.place); }
    // Now and then the note about a package is lost right after the work. The next look at the unchanged ad has to make up for it.
    const pack = WorkRegistry.prototype.pack; if (chance() < 0.1) vi.spyOn(WorkRegistry.prototype, "pack").mockImplementationOnce(function (this: WorkRegistry, ...args) { if (doneFor.has(args[0])) return pack.apply(this, args); totals.lost++; throw new Error("killed"); });
    w.page.ads = [...page.values()].sort(() => chance() - 0.5);

    const due = (each: { due: string | null }) => each.due !== null && each.due !== "open" && w.now.ms >= Date.parse(each.due);
    const alive = [...doneFor.values()].filter(each => !cancelled.has(each.id) && !due(each));
    const expected = on ? new Set(alive.filter(each => page.has(each.id) && JSON.stringify(page.get(each.id)) === each.text).map(each => each.id)).size : 0;
    const { delivery, execution } = await w.round(); vi.mocked(WorkRegistry.prototype.pack).mockRestore?.();
    expect([turn, delivery.clear, execution.failed], JSON.stringify(delivery)).toEqual([turn, expected, 0]);
    totals.clear += delivery.clear; totals.withdrawn += delivery.withdrawn; totals.held += (delivery.waits.changed ?? 0) + (delivery.waits.closed ?? 0); expect(delivery.waits.duplicate).toBeUndefined();
    for (const { execution: number, request, job } of w.registry.waiting()) if (!doneFor.has(number)) {
      const now = [...page.values()].find(each => `o0001:${sha256(["work-source-ref-1", each.id])}` === request)!;
      doneFor.set(number, { id: now.id, text: JSON.stringify(now), due: job.dueMs === null ? null : (now as unknown as { due: string }).due }); totals.done++;
    }
    for (const { execution: number } of w.registry.waiting()) { const each = doneFor.get(number)!; expect(cancelled.has(each.id) && on && turn > 0 ? "kept" : "fine").toBe("fine"); }
  }
  if (first) console.log(`world ${seed}: ${JSON.stringify(totals)}`); else { expect(totals.clear).toBeGreaterThan(20); expect(totals.held).toBeGreaterThan(5); expect(totals.withdrawn).toBeGreaterThan(0); expect(totals.lost).toBeGreaterThan(0); }
}, 120_000);
