/** Finished jobs in the standing program (E4e): packed in the round that did them, deleted when they cannot go out any more. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adSha256 } from "../economy/work/delivery.js";
import { KEEP_MS } from "../economy/work/delivery-records.js";
import { WorkRegistry } from "../economy/work/protected-store.js";
import type { SourceRequest } from "../economy/work/source.js";
import { financialReport } from "../ledger/reports.js";
import { ad, DAY, MINUTE, OPENS, world } from "./work-round-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });
afterEach(() => w.close());
/** What a look says that lets one job out and has nothing else to tell. */
const clear = { packed: 0, clear: 1, withdrawn: 0, waits: {} };
/** The books without the moment they were read. */
const books = () => ({ ...financialReport(w.state.raw), asOfMs: 0 });
const digest = (each: object) => { const { id, ...request } = each as { id: string } & SourceRequest; expect(id).toBeTruthy(); return adSha256(request); };

describe("a finished job", () => {
  it("is packed in the same round, for the ad it was done for, and changes no book", async () => {
    w.page.ads = [ad(1), ad(2), ad(3)]; const before = books(), { delivery, execution } = await w.round();
    expect(execution.verified).toBe(3); expect(delivery).toEqual({ packed: 3, clear: 0, withdrawn: 0, waits: {} });
    const packed = w.registry.waiting().map(each => each.packed!); expect(packed.map(each => each.state)).toEqual(["packed", "packed", "packed"]);
    expect(new Set(packed.map(each => each.ad_sha256))).toEqual(new Set(w.page.ads.map(digest))); expect(new Set(packed.map(each => each.recipient)).size).toBe(3);
    expect(books()).toEqual(before); expect(w.source.calls).toEqual(["GET /v1/requests"]);
    w.later(15); expect((await w.round()).delivery).toEqual({ packed: 0, clear: 3, withdrawn: 0, waits: {} }); expect(w.registry.deliveries()).toHaveLength(3);
  });
  it("stays finished when the note about its package fails", async () => {
    w.page.ads = [ad(1)]; vi.spyOn(WorkRegistry.prototype, "pack").mockImplementationOnce(() => { throw new Error("disk"); });
    expect(await w.round()).toMatchObject({ execution: { verified: 1, failed: 0, interrupted: 0 }, delivery: { packed: 0, waits: { not_packed: 1 } } });
    expect(w.registry.status().taken[0].state).toBe("completed"); expect(w.registry.waiting()[0].packed).toBeNull();
  });
});

describe("a result that cannot go out any more", () => {
  it("is deleted by the owner's own cancel, in the same step", async () => {
    w.page.ads = [ad(1), ad(2)]; await w.round(); w.registry.cancel(1); expect(w.registry.deliveries().at(-1)).toMatchObject({ state: "withdrawn", reason: "cancelled" }); expect(w.registry.waiting().map(each => each.job.id)).toEqual([2]);
    expect(await next()).toEqual(clear);
  });
  it.each([["too_late", 300], ["kept_too_long", KEEP_MS / MINUTE]] as const)("is deleted first of all in a round, also outside the hours: %s", async (reason, minutes) => {
    w.page.ads = [ad(1, reason === "too_late" ? { due: "2026-12-28T10:00Z" } : {})]; await w.round(); expect(w.registry.waiting()).toHaveLength(1);
    w.later(minutes); w.page.ads = [];
    if (reason === "kept_too_long") w.now.ms = OPENS + 31 * DAY - MINUTE; // One minute before the hours open.
    expect((await w.round()).delivery).toEqual({ packed: 0, clear: 0, withdrawn: 1, waits: {} }); expect(w.registry.deliveries().at(-1)).toMatchObject({ state: "withdrawn", reason }); expect(w.registry.waiting()).toEqual([]);
    expect((await w.round()).delivery.withdrawn).toBe(0);
  });
});

/** The report of the next look, a quarter of an hour later. */
const next = async (minutes = 15) => { w.later(minutes); return (await w.round()).delivery; };
const waiting = () => w.registry.waiting()[0];
describe("the look right before sending", () => {
  it("clears a finished job at the next look, without a click, a question or another read", async () => {
    w.page.ads = [ad(1)]; const cash = books(); expect((await w.round()).delivery).toMatchObject({ packed: 1, clear: 0 });
    const asked = w.model.seen.length, before = w.registry.executionHead(); w.later(14); expect((await w.round()).delivery).toEqual({ packed: 0, clear: 0, withdrawn: 0, waits: {} });
    expect(await next(1)).toEqual({ packed: 0, clear: 1, withdrawn: 0, waits: {} }); expect(w.model.seen).toHaveLength(asked); expect(w.source.calls).toHaveLength(2);
    expect(w.registry.executionHead()).toEqual(before); expect(books()).toEqual(cash); // It is written down nowhere.
  });
  const other: Record<keyof SourceRequest, unknown> = { kind: "other", title: "Other", task: "Other", input: "a,b\n", terms: "Paid later.", status: "closed", currency: "EUR", priceCents: 2, due: "2026-12-29T05:00Z", rights: "denied", ai: "denied",
    access: "blocked", payout: "blocked", reserved: false, upfrontCents: 1, depositCents: 1, feeBps: 1, feesCents: 1, minimumCents: 1, delayMinutes: 1 };
  it.each(["kind", "delayMinutes"] as const)("still clears it when only the ad's %s has changed, which this job does not rest on", async name => {
    w.page.ads = [ad(1)]; await w.round(); w.page.ads = [ad(1, { [name]: other[name] })]; expect(await next()).toEqual(clear); expect(w.registry.status().total).toBe(1);
  });
  it.each((Object.keys(other) as (keyof SourceRequest)[]).filter(name => name !== "kind" && name !== "delayMinutes"))("holds it when the ad's %s has changed, until it is as it was", async name => {
    w.page.ads = [ad(1)]; await w.round(); w.page.ads = [ad(1, { [name]: other[name] })]; const held = name === "status" ? { closed: 1 } : { changed: 1 };
    expect(await next()).toMatchObject({ clear: 0, waits: held }); expect(waiting()).toMatchObject({ execution: 2, job: { state: "completed" } }); // The changed ad is a job of its own.
    w.page.ads = [ad(1)]; expect((await next()).clear).toBeGreaterThan(0); expect(w.registry.waiting().map(each => each.execution)).toContain(2);
  });
  it("holds it when the ad cannot be read, or stands there twice and once changed", async () => {
    w.page.ads = [ad(1)]; await w.round(); w.page.ads = [{ ...ad(1), more: "a condition" }]; expect(await next()).toMatchObject({ clear: 0, waits: { changed: 1 } });
    w.page.ads = [ad(1), ad(1, { terms: "Sign first." })]; expect(await next()).toMatchObject({ clear: 0, waits: { changed: 1 } }); w.page.ads = [ad(1), ad(1)]; expect(await next()).toEqual({ ...clear, waits: { changed: 1 } }); // The changed ad was a job of its own.
  });
  it("proves nothing by an ad that is not there, and finds it on a later page", async () => {
    w.page.ads = [ad(1)]; await w.round(); w.page.ads = [ad(2)]; expect(await next()).toMatchObject({ clear: 0, waits: { not_seen: 1 }, packed: 1 });
    w.page.reply = () => ({ status: 500, body: "" }); expect(await next()).toMatchObject({ clear: 0, waits: { not_seen: 2 } }); expect(w.registry.waiting()).toHaveLength(2);
    let page = 0; w.page.reply = () => page++ ? { requests: [ad(1)], next: null } : { requests: [ad(2)], next: "more" }; expect(await next(120)).toEqual({ packed: 0, clear: 2, withdrawn: 0, waits: {} });
  });
  it("comes before the questions about the other ads, so a slow model makes no look old", async () => {
    w.page.ads = [ad(1)]; await w.round(); w.page.ads = [ad(2), ad(1)]; w.later(15);
    const { executeRound } = await import("../economy/work/execute.js"); let asked = 0;
    const { delivery } = await executeRound(() => w.state.raw, w.registry, undefined, async () => { asked++; w.later(40); return "{}"; }); expect(asked).toBe(1); expect(delivery).toEqual(clear);
  });
  it("still clears it under new limits, another model and new rules, as long as they allow it", async () => {
    w.page.ads = [ad(1)]; await w.round(); w.limits({ newPerDay: 7, pages: 3 }, { maxOutstanding: 5, model: { origin: w.model.origin, name: "other:1b" } }); expect(await next()).toEqual(clear);
    for (const rules of [{ rights: "denied" }, { ai: "unknown" }, { access: "blocked" }, { payout: "unknown" }] as const) { w.limits(rules); expect(await next(), JSON.stringify(rules)).toMatchObject({ clear: 0, waits: { limits: 1 } }); }
    w.limits({ automatic: "denied" }); expect(await next()).toEqual({ packed: 0, clear: 0, withdrawn: 0, waits: { limits: 1 } }); w.limits(); expect(await next()).toMatchObject({ clear: 1 });
  });
  it("does no ad twice when the owner takes another model or changes the rules", async () => {
    w.page.ads = [ad(1)]; await w.round(); for (const change of [() => w.limits({}, { model: { origin: w.model.origin, name: "other:1b" } }), () => w.limits({ feeBps: 1 }), () => w.limits()]) {
      change(); w.later(15); const round = await w.round(); expect(round).toMatchObject({ round: { taken: [] }, execution: { started: 0 } }); expect(round.delivery).toEqual(clear); }
    w.page.ads = [ad(1, { terms: "Paid on acceptance, today." })]; w.later(15); expect(await w.round()).toMatchObject({ execution: { verified: 1 }, delivery: { clear: 0, waits: { changed: 1 } } }); // Another ad is another job.
  });
  it("lets one result out for one request, even when a job was done twice", async () => {
    w.page.ads = [ad(1)]; await w.round(); vi.spyOn(w.registry, "done").mockReturnValue(false); vi.spyOn(w.registry, "limitsAt").mockReturnValue(null); w.limits({}, { model: { origin: w.model.origin, name: "other:1b" } }); w.later(15); expect((await w.round()).execution.verified).toBe(1);
    expect(w.registry.waiting()).toHaveLength(2); expect(await next()).toMatchObject({ clear: 1, waits: { duplicate: 1 } });
  });
  it("starts again from a look after a restore", async () => {
    w.page.ads = [ad(1)]; await w.round(); expect((await next()).clear).toBe(1); const copy = `${w.root}/copy`; w.registry.setLimits(w.policy()); w.registry.backup(copy); w.registry.close();
    w.registry = WorkRegistry.restore({ ...w.place, root: `${w.root}/second` }, copy); expect(await next()).toEqual({ packed: 0, clear: 0, withdrawn: 0, waits: {} }); w.registry.enable(); expect(await next()).toMatchObject({ clear: 1 });
  });
  it("packs a job whose note was lost, only for the ad it was done for", async () => {
    vi.spyOn(WorkRegistry.prototype, "pack").mockImplementationOnce(() => { throw new Error("killed"); }); w.page.ads = [ad(1)]; await w.round(); expect(waiting().packed).toBeNull();
    w.page.ads = [ad(1, { priceCents: 5, status: "open" })]; expect(await next()).toMatchObject({ clear: 0, waits: { changed: 1 } }); expect(w.registry.waiting()[0].packed).toBeNull();
    vi.mocked(WorkRegistry.prototype.pack).mockImplementationOnce(() => { throw new Error("disk"); }); w.page.ads = [ad(1), ad(2)];
    expect(await next()).toMatchObject({ clear: 0, packed: 1, waits: { not_packed: 1 } }); // It fails again, and the round goes on.
    w.limits({ newPerDay: 9 }, { model: { origin: w.model.origin, name: "other:1b" } }); // New limits and a new model since then strand nothing.
    w.page.ads = [ad(1)]; expect(await next()).toMatchObject({ packed: 1, clear: 1 }); expect(waiting().packed).toMatchObject({ ad_sha256: digest(ad(1)) });
  });
  it("knows the very ad again by its digest alone, as after new questions in a later version", async () => {
    w.page.ads = [ad(1)]; await w.round(); w.later(15); const { Looks, nothingDelivered } = await import("../economy/work/delivery.js"), { id, ...request } = w.page.ads[0] as { id: string } & SourceRequest, [rules] = w.policy().sources;
    for (const [there, clear] of [[request, 1], [{ ...request, payout: null }, 0]] as const) { const report = nothingDelivered(), looks = new Looks(w.registry, report, () => false); looks.page(rules, [{ id, request: there }], w.now.ms); looks.finish(new Set(["o0001"])); expect(report.clear).toBe(clear); }
  });
  it("names what is in the way at that moment", async () => {
    w.page.ads = [ad(1, { due: "2026-12-28T10:00Z" })]; await w.round(); w.later(15); const { hold, LOOK_MAX_AGE_MS } = await import("../economy/work/delivery.js"), [rules] = w.policy().sources, now = w.now.ms;
    const { id, ...request } = w.page.ads[0] as { id: string } & SourceRequest, found = [{ id, request }], say = (at = w.now.ms, there: Parameters<typeof hold>[3] = found, by = rules, same = true) => hold(w.registry, waiting(), by, there, at, () => same);
    expect(say()).toBeNull(); expect(say(now - LOOK_MAX_AGE_MS)).toBeNull(); expect(say(now - LOOK_MAX_AGE_MS - 1)).toBe("old_look"); expect(say(now + 1)).toBe("old_look"); expect(say(now, [])).toBe("not_seen"); expect(say(now, found, { ...rules, pages: 9 })).toBe("limits"); expect(say(now, found, rules, false)).toBe("changed");
    expect(hold(w.registry, { ...waiting(), job: { ...waiting().job, state: "cancelled" } }, rules, found, now, () => true)).toBe("cancelled"); expect(hold(w.registry, { ...waiting(), packed: null }, rules, found, now, () => true)).toBe("not_packed");
    const { doneMs } = waiting(); w.now.ms = doneMs + 1_000; expect(say(doneMs)).toBe("before_done"); expect(say(doneMs + 1)).toBeNull();
    w.now.ms = OPENS + 300 * MINUTE; expect(say()).toBe("too_late"); w.now.ms = OPENS + 480 * MINUTE; expect(say()).toBe("hours"); w.now.ms = now; expect(say()).toBeNull();
    const { requestWorkStop } = await import("../economy/work/protected-store.js"); requestWorkStop(w.place); expect(say()).toBe("off");
  });
  it("takes a cancelled request at its word: no other finished result of it goes out", async () => {
    w.page.ads = [ad(1)]; await w.round(); w.page.ads = [ad(1, { terms: "Paid on acceptance, today." })]; await next(); expect(w.registry.waiting()).toHaveLength(2);
    w.registry.cancel(2); w.page.ads = [ad(1)]; expect(await next()).toEqual({ ...clear, clear: 0 }); expect(w.registry.deliveries().slice(-2).map(each => each.reason)).toEqual(["cancelled", "cancelled"]); expect(w.registry.waiting()).toEqual([]);
  });
  it("lets nothing out once the owner stopped it or cancelled the job", async () => {
    w.page.ads = [ad(1), ad(2)]; await w.round(); w.registry.cancel(1); expect(await next()).toMatchObject({ clear: 1, withdrawn: 0 });
    const { requestWorkStop } = await import("../economy/work/protected-store.js"); w.page.reply = () => { requestWorkStop(w.place); return { requests: w.page.ads, next: null }; }; expect(await next()).toMatchObject({ clear: 0 });
  });
});

describe("a full store", () => {
  it("gives up the oldest result that nobody wants any more, and never one that can still go out", async () => {
    w.page.ads = [ad(1), ad(2), ad(3)]; await w.round(); w.fill(15); expect(w.registry.room()).toBe(1);
    w.page.ads = [ad(1), ad(2, { status: "closed" }), ad(3, { status: "closed" }), ad(4)]; expect(await next()).toMatchObject({ packed: 1, clear: 1, withdrawn: 0, waits: { closed: 2, not_seen: 15 } }); // There is room for the new job, so nothing goes.
    w.fill(16, 15); expect(w.registry.room()).toBeLessThan(1); const [one, two, three] = w.registry.waiting();
    expect(() => w.registry.withdraw(one.execution, "room")).toThrow(); expect(() => w.registry.withdraw(one.execution, "room", one.packed!.ad_sha256!)).toThrow(); // Only with another ad in hand.
    vi.spyOn(w.registry, "room").mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(1); w.page.ads[3] = ad(5); expect(await next()).toMatchObject({ clear: 1, withdrawn: 1 }); // It stops when there is room.
    expect(w.registry.waiting().map(each => each.execution).slice(0, 2)).toEqual([one.execution, three.execution]); expect(w.registry.deliveries().at(-1)).toMatchObject({ execution: two.execution, state: "withdrawn", reason: "room" });
    expect(await next()).toMatchObject({ clear: 1, withdrawn: 1 }); expect(w.registry.waiting()[0].execution).toBe(one.execution); expect(await next()).toMatchObject({ clear: 1, withdrawn: 0 }); // Still full, but nothing else may go.
  }, 60_000);
});

it("says so in the owner's line only when there is something to say", async () => {
  w.page.ads = [ad(1)]; w.seemsForeign(); const said = await w.service(40); expect(said.length).toBeGreaterThan(1);
  expect(said[0].execution).toMatchObject({ verified: 1 }); expect(said[0].delivery).toEqual({ packed: 1, clear: 0, withdrawn: 0, waits: {} });
  expect(said.filter(line => line.delivery).map(line => [line.at.slice(11, 16), line.delivery!.packed, line.delivery!.clear])).toEqual([["05:00", 1, 0], ["05:15", 0, 1]]);
  expect(JSON.stringify(said)).not.toMatch(/Paper|Tidy|job-1|ORD-/);
});
