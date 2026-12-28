/** What the separate review of E4e showed (HANDOFF.md, 37.12). Each of these failed on 454a49e. */
import fs from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decideRound } from "../economy/work/decide.js";
import { executeRound } from "../economy/work/execute.js";
import { WorkRegistry } from "../economy/work/protected-store.js";
import { ad, DAY, MINUTE, OPENS, world } from "./work-round-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });
afterEach(() => w.close());
const next = (minutes = 15) => { w.later(minutes); return w.round(); };

it("goes on when the store is full, a note was lost and its ad has closed", async () => {
  vi.spyOn(WorkRegistry.prototype, "pack").mockImplementationOnce(() => { throw new Error("killed"); });
  w.page.ads = [ad(1)]; await w.round(); w.fill(16); w.page.ads = [ad(1, { status: "closed" })];
  await expect(next()).resolves.toMatchObject({ delivery: { clear: 0, withdrawn: 0, waits: { closed: 1, not_seen: 16 } } });
}, 60_000);
it.each([["payout", null, "ready"], ["delayMinutes", null, 60], ["reserved", false, null]] as const)("does not strand a job when %s changes from %s to %s", async (name, before, after) => {
  w.page.ads = [ad(1, { [name]: before })]; await w.round(); w.page.ads = [ad(1, { [name]: after })];
  const { execution, delivery } = await next(); expect(execution.started + delivery.clear).toBe(1);
});
it.each(["cheap", "late", "cancelled", "copies"] as const)("finds a good ad behind sixteen that are never taken: %s", async kind => {
  w.limits({}, { minNetCents: kind === "cheap" ? 5 : 1 }); const good = ad(17, { priceCents: 500 });
  if (kind === "cancelled") { w.page.ads = Array.from({ length: 16 }, (_, i) => ad(i + 1)); await w.round(); for (const { id } of w.registry.status().taken) w.registry.cancel(id); w.limits({ pages: 9 }, { model: { origin: w.model.origin, name: "other:1b" } }); w.later(15); }
  if (kind === "copies") { w.page.ads = [ad(1)]; await w.round(); w.later(15); }
  const first = Array.from({ length: 16 }, (_, i) => kind === "copies" ? { ...ad(1), id: `copy-${i}` } : ad(i + 1, kind === "late" ? { due: "2026-12-28T05:16Z" } : {}));
  w.page.ads = [...first, good]; const { round, execution } = await w.round(); expect(round.taken.map(job => job.netCents)).toEqual([500]); expect(execution).toMatchObject({ verified: 1, waits: kind === "late" ? { late_look: 16 } : {} });
});
it.each([1, 2])("looks at a job that is due soon before a slow model is asked anything: its ad on page %i", async page => {
  const one = ad(1, { due: "2026-12-28T05:20Z" }), others = [2, 3, 4, 5].map(n => ad(n)); w.page.ads = [one]; expect((await w.round()).execution.verified).toBe(1); w.later(15);
  if (page === 1) w.pages([one, ...others]); else w.pages(others, [one]);
  const slow = async () => { w.now.ms += 90_000; throw new Error("no answer in time"); };
  expect((await executeRound(() => w.state.raw, w.registry, undefined, slow)).delivery).toMatchObject({ clear: 1 });
  w.page.reply = null; w.page.ads = others; expect((await next()).execution.verified).toBe(4); // The others are asked about again.
});
it("says clear once for one job and once for one request, whatever page they are on", async () => {
  const other = ad(1, { terms: "Paid on acceptance, today." }); w.page.ads = [ad(1)]; await w.round(); w.pages([ad(1)], [ad(1)]); expect((await next()).delivery).toMatchObject({ clear: 1, waits: {} });
  w.page.reply = null; w.page.ads = [other]; expect((await next()).execution.verified).toBe(1); w.pages([ad(1)], [other]); expect((await next()).delivery).toMatchObject({ clear: 1, waits: { duplicate: 1 } });
});
it("deletes nothing for room that a later page lets out, and a changed ad before a closed one", async () => {
  w.page.ads = [ad(1), ad(2), ad(3)]; await w.round(); w.fill(16); w.pages([ad(1, { priceCents: 2 }), ad(2, { status: "closed" })], [ad(1), ad(3, { status: "closed" })]);
  expect((await next()).delivery).toMatchObject({ clear: 1, withdrawn: 2 }); const [first, second] = w.registry.deliveries().slice(-2), [one] = w.registry.waiting();
  expect([first.reason, second.reason]).toEqual(["room", "room"]); expect(one.job.id).toBe(1);
}, 60_000);
it("gives the changed ad's old result up first", async () => {
  w.page.ads = [ad(1), ad(2)]; await w.round(); w.fill(16); w.page.ads = [ad(1, { status: "closed" }), ad(2, { terms: "Sign first." })]; const [one, two] = w.registry.waiting();
  vi.spyOn(w.registry, "room").mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(1); expect((await next()).delivery.withdrawn).toBe(1);
  expect(w.registry.deliveries().at(-1)!.execution).toBe(two.execution); expect(w.registry.waiting()[0].execution).toBe(one.execution);
}, 60_000);
it("gives the place back that `run` took for an ad that was done, or that cannot go out in time", async () => {
  w.limits({}, { maxOutstanding: 1 }); w.page.ads = [ad(1)]; await w.round(); w.limits({}, { maxOutstanding: 1, model: { origin: w.model.origin, name: "other:1b" } }); w.later(15);
  await decideRound(w.state.raw, w.registry); expect(w.registry.status().taken.at(-1)!.state).toBe("active"); w.page.ads = [ad(1), ad(2)]; expect((await next()).execution.verified).toBe(1);
  w.page.ads = [ad(3, { due: "2026-12-28T06:00Z" })]; w.later(15); await decideRound(w.state.raw, w.registry); expect(w.registry.status().taken.at(-1)!.state).toBe("active"); // Due in a quarter of an hour, looked at then.
  const { execution } = await next(); expect(execution).toMatchObject({ started: 0 }); expect(w.registry.status().taken.at(-1)!.state).toBe("expired");
});
it("does not count on a look in the last minutes of the hours", async () => {
  w.now.ms = Date.parse("2026-12-28T12:44:30Z"); w.page.ads = [ad(1, { due: "2026-12-28T13:05Z" })]; expect((await w.round()).execution).toMatchObject({ started: 0, waits: { late_look: 1 } });
  w.now.ms = Date.parse("2026-12-28T12:42:59Z") + DAY; w.page.ads = [ad(2, { due: "2026-12-29T13:05Z" })]; expect((await w.round()).execution).toMatchObject({ verified: 1 });
});
it.each([true, false])("deletes what is overdue at every start, also when it is off or only takes jobs: on %s", async on => {
  w.page.ads = [ad(1, { due: "2026-12-28T10:00Z" }), ad(2)]; await w.round(); w.seemsForeign(); w.now.ms = OPENS + 40 * DAY; w.page.ads = [];
  if (!on) { const { requestWorkStop } = await import("../economy/work/protected-store.js"); requestWorkStop(w.place); }
  await w.service(3, false); expect(w.registry.waiting()).toHaveLength(0); expect(w.registry.deliveries().slice(-2).map(each => each.reason)).toEqual(["too_late", "kept_too_long"]);
});
it("tells the owner about a deletion also when the agent's database was away in that round", async () => {
  w.page.ads = [ad(1, { due: "2026-12-28T10:00Z" })]; await w.round(); w.later(301); w.page.ads = []; w.seemsForeign(); fs.renameSync(w.file, `${w.file}.away`);
  const said = await w.service(20, true, n => { if (n === 1) fs.renameSync(`${w.file}.away`, w.file); });
  expect(w.registry.deliveries().at(-1)!.state).toBe("withdrawn"); expect(said.reduce((sum, line) => sum + (line.delivery?.withdrawn ?? 0), 0)).toBe(1); expect(said[0]).toMatchObject({ waits: "database", delivery: { withdrawn: 1 } });
});
it("names finished work whose source the limits do not allow any more", async () => {
  w.page.ads = [ad(1)]; await w.round(); w.registry.setLimits(w.policy({}, { sources: [] })); w.registry.enable(); expect((await next()).delivery).toMatchObject({ clear: 0, waits: { limits: 1 } });
  w.seemsForeign(); expect((await w.service(30)).filter(line => line.delivery)).toHaveLength(1); // Once, not in every round.
});
