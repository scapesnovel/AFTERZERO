/** What the separate review of E4e showed, in two looks (HANDOFF.md, 37.12 and 37.13). Each of these failed on 454a49e or, for the second look, on 045457d. */
import fs from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decideRound } from "../economy/work/decide.js";
import { executeRound } from "../economy/work/execute.js";
import { localAsk } from "../economy/work/judge.js";
import { requestWorkStop, WorkRegistry } from "../economy/work/protected-store.js";
import type { SourceRules } from "../economy/work/rules.js";
import { createDatabase } from "../state/database.js";
import { ad, DAY, HEADER, MINUTE, OPENS, world } from "./work-round-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { pretendSource } from "./work-source-server.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });
afterEach(() => w.close());
const next = (minutes = 15) => { w.later(minutes); return w.round(); };
const newModel = () => ({ model: { origin: w.model.origin, name: "other:1b" } });
/** A model that is busy with something else: a minute and a half, and no answer. */
const slow = async () => { w.now.ms += 90_000; throw new Error("no answer in time"); };
/** With a second source beside the first, while `work` runs. */
async function two(there: () => object[], change: Partial<SourceRules>, work: () => Promise<void>) {
  const other = await pretendSource(() => ({ requests: there(), next: null })), [first] = w.policy().sources;
  try { w.limits({}, { sources: [first, rulesFor(other.origin, { ...first, source: "o0002", origin: other.origin, ...change })] }); await work(); } finally { await other.close(); }
}

it("goes on when the store is full, a note was lost and its ad has closed", async () => {
  vi.spyOn(WorkRegistry.prototype, "pack").mockImplementationOnce(() => { throw new Error("killed"); });
  w.page.ads = [ad(1)]; await w.round(); w.fill(16); w.page.ads = [ad(1, { status: "closed" }), ad(2)];
  await expect(next()).resolves.toMatchObject({ delivery: { clear: 0, withdrawn: 0, waits: { closed: 1, not_seen: 16 } }, execution: { waits: { no_room: 1 } } });
}, 60_000);
it.each([["payout", null, "ready"], ["delayMinutes", null, 60], ["reserved", false, null]] as const)("does not strand a job when %s changes from %s to %s", async (name, before, after) => {
  w.page.ads = [ad(1, { [name]: before })]; await w.round(); w.page.ads = [ad(1, { [name]: after })];
  const { execution, delivery } = await next(); expect(execution.started + delivery.clear).toBe(1);
});
it.each(["cheap", "late", "cancelled", "copies"] as const)("finds a good ad behind sixteen that are never taken: %s", async kind => {
  w.limits({}, { minNetCents: kind === "cheap" ? 5 : 1 }); const good = ad(17, { priceCents: 500 });
  if (kind === "cancelled") { w.page.ads = Array.from({ length: 16 }, (_, i) => ad(i + 1)); await w.round(); for (const { id } of w.registry.status().taken) w.registry.cancel(id); w.later(15); }
  if (kind === "copies") { w.page.ads = [ad(1)]; await w.round(); w.later(15); }
  const first = Array.from({ length: 16 }, (_, i) => kind === "copies" ? { ...ad(1), id: `copy-${i}` } : ad(i + 1, kind === "late" ? { due: "2026-12-28T05:16Z" } : kind === "cancelled" ? { terms: "Paid on acceptance, today." } : {}));
  w.page.ads = [...first, good]; const { round, execution } = await w.round(); expect(round.taken.map(job => job.netCents)).toEqual([500]); expect(execution).toMatchObject({ verified: 1, waits: kind === "late" ? { late_look: 16 } : {} });
});
it.each([1, 2])("looks at a job that is due soon before a slow model is asked anything: its ad on page %i", async page => {
  const one = ad(1, { due: "2026-12-28T05:20Z" }), others = [2, 3, 4, 5].map(n => ad(n)); w.page.ads = [one]; expect((await w.round()).execution.verified).toBe(1); w.later(15);
  if (page === 1) w.pages([one, ...others]); else w.pages(others, [one]);
  expect((await executeRound(() => w.state.raw, w.registry, undefined, slow)).delivery).toMatchObject({ clear: 1 });
  w.page.reply = null; w.page.ads = others; expect((await next()).execution.verified).toBe(4); // The others are asked about again.
});
it.each(["on no page", "behind a failed read"])("asks as usual again when that ad is %s", async where => {
  let there = [ad(9)];
  await two(() => there, {}, async () => {
    w.page.ads = [ad(1, { due: "2026-12-28T05:24Z" })]; await w.round(); expect(w.registry.waiting()).toHaveLength(2); w.later(15); const asked = w.model.seen.length; there = [ad(9), ad(8)];
    if (where === "on no page") w.page.ads = [ad(2)]; else w.page.reply = () => ({ status: 500, body: "" });
    const { delivery, execution } = await w.round(); expect(delivery).toMatchObject({ clear: 1, waits: { not_seen: 1 } }); expect(w.model.seen.length - asked).toBe(where === "on no page" ? 2 : 1); expect(execution.verified).toBe(where === "on no page" ? 2 : 1);
  });
});
it.each([["its deadline", "05:00", { due: "2026-12-28T05:25Z" }, {}], ["the end of the hours", "12:35", { due: "2026-12-28T13:30Z" }, {}], ["the end of the owner's review of its source", "05:00", {}, { validUntil: "2026-12-28T05:25Z" }]] as const)(
  "looks at a job before %s, also when its source comes due while a slow model is asked about another", async (_, start, change, rules) => {
    w.now.ms = Date.parse(`2026-12-28T${start}Z`);
    await two(() => [ad(1, change)], { everyMinutes: 20, ...rules }, async () => {
      expect((await w.round()).execution.verified).toBe(1); w.page.ads = [2, 3, 4, 5, 6, 7, 8].map(n => ad(n)); w.later(15); let clear = 0, asked = 0;
      for (let n = 0; n < 12; n++) { const { round, delivery } = await executeRound(() => w.state.raw, w.registry, undefined, slow); clear += delivery.clear; asked += round.asked; w.later(1); }
      expect(clear).toBe(1); expect(asked).toBeGreaterThan(0);
    });
  });
it.each(["there is time for it tomorrow", "it is too late for it", "its source is not allowed any more"])("asks as usual when a finished job waits for its look, but %s", async why => {
  const tomorrow = why.endsWith("tomorrow"), late = why.includes("too late"), change = tomorrow ? {} : { due: "2026-12-28T05:25Z" }; if (tomorrow) w.now.ms = Date.parse("2026-12-28T12:36Z");
  await two(() => [ad(1, change)], { everyMinutes: 20 }, async () => {
    expect((await w.round()).execution.verified).toBe(1); w.page.ads = [ad(2), ad(3)]; const { limits } = w.registry.status(), [first, second] = limits!.policy.sources;
    if (why.endsWith("any more")) w.limits({}, { sources: [first, { ...second, automatic: "denied" }] });
    w.later(late || tomorrow ? 15 : 16); let asked = 0; const ask = async () => { if (!asked++ && late) w.later(11); return "{}"; };
    await executeRound(() => w.state.raw, w.registry, undefined, ask); expect(asked).toBe(2); expect(w.registry.waiting()).toHaveLength(1);
  });
});
it("takes thirteen jobs whose questions run past the next read of their source, and looks at each in time", async () => {
  w.page.ads = [ad(1, { due: "2026-12-28T05:33Z" }), ...Array.from({ length: 12 }, (_, i) => ad(i + 2))]; const real = localAsk({ origin: w.model.origin, name: "pretend:1b" });
  const ask: typeof real = async (...all) => { w.now.ms += 85_000; return real(...all); };
  expect((await executeRound(() => w.state.raw, w.registry, undefined, ask)).execution.verified).toBe(13); expect((await next(1)).delivery).toEqual({ packed: 0, clear: 13, withdrawn: 0, waits: {} });
});
it("asks about a good ad although a finished job, whose ad is gone, is due within the hour", async () => {
  w.page.ads = [ad(1, { due: "2026-12-28T05:54Z" })]; await w.round(); w.pages([ad(2, { due: "2026-12-28T05:50Z", priceCents: 500 })], [ad(3)]);
  let done = 0; for (let n = 0; n < 4; n++) done += (await next()).execution.verified; expect(done).toBe(2);
});
it.each(["model", "limits", "model, taken by `run`"])("does nothing twice when a change that means nothing comes with new %s", async what => {
  w.page.ads = [ad(1, { payout: null })]; await w.round(); if (what === "limits") w.limits({ pages: 9 }); else w.limits({}, newModel());
  w.page.ads = [ad(1, { payout: "ready" })]; w.later(15); if (what.endsWith("`run`")) { await decideRound(w.state.raw, w.registry); expect(w.registry.status().taken.at(-1)!.state).toBe("active"); w.later(15); }
  expect(await w.round()).toMatchObject({ execution: { started: 0 }, delivery: { clear: 1 } }); expect(w.registry.waiting()).toHaveLength(1); expect(w.registry.status().taken.filter(each => each.state === "active")).toEqual([]);
});
it("says clear once for one job and once for one request, whatever page they are on", async () => {
  const other = ad(1, { terms: "Paid on acceptance, today." }); w.page.ads = [ad(1)]; await w.round(); w.pages([ad(1)], [ad(1)]); expect((await next()).delivery).toEqual({ packed: 0, clear: 1, withdrawn: 0, waits: {} });
  w.page.reply = null; w.page.ads = [other]; expect((await next()).execution.verified).toBe(1); w.pages([ad(1)], [other]); expect((await next()).delivery).toMatchObject({ clear: 1, waits: { duplicate: 1 } });
});
it("deletes nothing for room that a later page lets out, and a changed ad before a closed one", async () => {
  w.page.ads = [ad(1), ad(2), ad(3)]; await w.round(); w.fill(16); w.pages([ad(1, { priceCents: 2 }), ad(2, { status: "closed" })], [ad(1), ad(3, { status: "closed" }), ad(4)]);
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
it("deletes what becomes overdue while it only takes jobs", async () => {
  w.page.ads = [ad(1, { due: "2026-12-28T10:00Z" })]; await w.round(); w.seemsForeign(); w.now.ms = OPENS + 298 * MINUTE; w.page.ads = []; const said = await w.service(6, false);
  expect(w.registry.waiting()).toHaveLength(0); expect(said.filter(line => line.delivery).map(line => [line.at.slice(11, 16), line.delivery!.withdrawn])).toEqual([["10:00", 1]]);
});
it("tells the owner about a deletion also when the agent's database was away in that round", async () => {
  w.page.ads = [ad(1, { due: "2026-12-28T10:00Z" })]; await w.round(); w.later(301); w.page.ads = []; w.seemsForeign(); fs.renameSync(w.file, `${w.file}.away`);
  const said = await w.service(20, true, n => { if (n === 1) fs.renameSync(`${w.file}.away`, w.file); });
  expect(w.registry.deliveries().at(-1)!.state).toBe("withdrawn"); expect(said.reduce((sum, line) => sum + (line.delivery?.withdrawn ?? 0), 0)).toBe(1); expect(said[0]).toMatchObject({ waits: "database", delivery: { withdrawn: 1 } });
});
it.each(["it is off at the start", "the stop comes during the round"])("tells the owner about a deletion also when %s", async when => {
  w.page.ads = [ad(1, { due: "2026-12-28T10:00Z" })]; await w.round(); w.seemsForeign(); w.later(301);
  if (when.startsWith("it is off")) requestWorkStop(w.place); else w.page.reply = async () => { requestWorkStop(w.place); await new Promise(done => { setTimeout(done, 1_500); }); return { requests: [], next: null }; };
  const said = await w.service(3); expect(w.registry.waiting()).toHaveLength(0); expect(said).toEqual([{ at: "2026-12-28T10:01:00.000Z", waits: "stopped", sources: {}, asked: 0, taken: [], left: {}, forOwner: 0, delivery: { packed: 0, clear: 0, withdrawn: 1, waits: {} } }]);
});
it("names a job that could go out also when the round broke off after that", async () => {
  w.page.ads = [ad(1)]; await w.round(); w.seemsForeign(); w.later(15); let calls = 0; const busy = createDatabase(w.file).raw;
  w.page.reply = () => { if (calls++) busy.exec("BEGIN IMMEDIATE"); return { requests: [ad(1)], next: calls === 1 ? "p1" : null }; };
  const said = await w.service(1); busy.exec("ROLLBACK"); busy.close(); expect(said[0]).toMatchObject({ waits: "database", delivery: { clear: 1 } });
});
it("finds a short job behind sixteen that are too long for the rest of the hours", async () => {
  w.now.ms = Date.parse("2026-12-28T12:43Z"); const long = Array.from({ length: 16 }, (_, n) => ad(n + 1, { input: HEADER + Array.from({ length: 1000 }, (_, i) => `O-${n},${i + 1},2024-02-29,P,A,1,1.00,North\r\n`).join("") }));
  w.pages(long.slice(0, 4), long.slice(4, 8), long.slice(8, 12), long.slice(12), [ad(17, { priceCents: 500 })]); expect((await w.round()).execution.verified).toBe(1);
}, 60_000);
it("deletes nothing for room while there is no new job for it", async () => {
  w.page.ads = [ad(1)]; await w.round(); w.fill(16); w.page.ads = [ad(1, { status: "closed" })]; expect((await next()).delivery).toMatchObject({ withdrawn: 0, waits: { closed: 1 } });
  w.page.ads = [ad(1)]; expect((await next()).delivery).toMatchObject({ clear: 1, withdrawn: 0 }); w.page.ads = [ad(1, { status: "closed" }), ad(2)]; expect(await next()).toMatchObject({ delivery: { withdrawn: 1 }, execution: { waits: { no_room: 1 } } });
}, 60_000);
it("names finished work whose source the limits do not allow any more", async () => {
  w.page.ads = [ad(1)]; await w.round(); w.registry.setLimits(w.policy({}, { sources: [] })); w.registry.enable(); expect((await next()).delivery).toMatchObject({ clear: 0, waits: { limits: 1 } });
  w.seemsForeign(); expect((await w.service(30)).filter(line => line.delivery)).toHaveLength(1); // Once, not in every round.
});
