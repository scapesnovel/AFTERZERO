/** Finished jobs in the standing program (E4e): packed in the round that did them, deleted when they cannot go out any more. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adSha256 } from "../economy/work/delivery.js";
import { KEEP_MS } from "../economy/work/delivery-records.js";
import { runWork, type Line } from "../economy/work/service.js";
import { WorkRegistry } from "../economy/work/protected-store.js";
import type { SourceRequest } from "../economy/work/source.js";
import { financialReport } from "../ledger/reports.js";
import { ad, DAY, MINUTE, OPENS, world } from "./work-round-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>>;
beforeEach(async () => { w = await world(); });
afterEach(() => w.close());
const digest = (each: object) => { const { id, ...request } = each as { id: string } & SourceRequest; expect(id).toBeTruthy(); return adSha256(request); };

describe("a finished job", () => {
  it("is packed in the same round, for the ad it was done for, and changes no book", async () => {
    w.page.ads = [ad(1), ad(2), ad(3)]; const books = financialReport(w.state.raw), { delivery, execution } = await w.round();
    expect(execution.verified).toBe(3); expect(delivery).toEqual({ packed: 3, withdrawn: 0, waits: {} });
    const packed = w.registry.waiting().map(each => each.packed!); expect(packed.map(each => each.state)).toEqual(["packed", "packed", "packed"]);
    expect(new Set(packed.map(each => each.ad_sha256))).toEqual(new Set(w.page.ads.map(digest))); expect(new Set(packed.map(each => each.recipient)).size).toBe(3);
    expect(financialReport(w.state.raw)).toEqual(books); expect(w.source.calls).toEqual(["GET /v1/requests"]);
    w.later(15); expect((await w.round()).delivery).toEqual({ packed: 0, withdrawn: 0, waits: {} }); expect(w.registry.deliveries()).toHaveLength(3);
  });
  it("stays finished when the note about its package fails", async () => {
    w.page.ads = [ad(1)]; vi.spyOn(WorkRegistry.prototype, "pack").mockImplementationOnce(() => { throw new Error("disk"); });
    expect(await w.round()).toMatchObject({ execution: { verified: 1, failed: 0, interrupted: 0 }, delivery: { packed: 0, waits: { not_packed: 1 } } });
    expect(w.registry.status().taken[0].state).toBe("completed"); expect(w.registry.waiting()[0].packed).toBeNull();
  });
});

describe("a result that cannot go out any more", () => {
  it.each([["cancelled", 0], ["too_late", 300], ["kept_too_long", KEEP_MS / MINUTE]] as const)("is deleted first of all in a round, also outside the hours: %s", async (reason, minutes) => {
    w.page.ads = [ad(1, reason === "too_late" ? { due: "2026-12-28T10:00Z" } : {})]; await w.round(); expect(w.registry.waiting()).toHaveLength(1);
    if (reason === "cancelled") { w.registry.cancel(1); w.now.ms = OPENS + 481 * MINUTE; } else w.later(minutes); w.page.ads = [];
    if (reason === "kept_too_long") w.now.ms = OPENS + 31 * DAY - MINUTE; // One minute before the hours open.
    expect(await w.round()).toMatchObject({ delivery: { packed: 0, withdrawn: 1, waits: {} } }); expect(w.registry.deliveries().at(-1)).toMatchObject({ state: "withdrawn", reason }); expect(w.registry.waiting()).toEqual([]);
    expect((await w.round()).delivery.withdrawn).toBe(0);
  });
});

it("says so in the owner's line only when there is something to say", async () => {
  w.page.ads = [ad(1)]; w.seemsForeign(); const said: Line[] = [], end = new AbortController(); w.registry.close(); let rests = 0;
  const rest = async () => { w.now.ms += MINUTE; if (++rests > 20) end.abort(); };
  await runWork(w.place, w.file, { once: false, execute: true, signal: end.signal, say: line => said.push(line), everyMs: 1_000, lookMs: 1_000, rest });
  w.registry = WorkRegistry.open(w.place); expect(said.length).toBeGreaterThan(1);
  expect(said[0]).toMatchObject({ execution: { verified: 1 }, delivery: { packed: 1, withdrawn: 0, waits: {} } }); for (const line of said.slice(1)) expect(line).not.toHaveProperty("delivery");
  expect(JSON.stringify(said)).not.toMatch(/Paper|Tidy|job-1|ORD-/);
});
