/** E4c.3d: E3's comparison with room for only so many requests. */
import { expect, it } from "vitest";
import { estimateRunway } from "../ledger/runway.js";
import { EARN_HEADER } from "../economy/earn/register.js";
import { compareWork } from "../economy/earn/select.js";

const asOfMs = Date.parse("2026-12-27T10:00Z");
const book = (availableCents: number) => ({ entityId: "parent", basis: "cash" as const, currency: "USD" as const, asOfMs, bookCashCents: availableCents, committedCents: 0, reservedCents: 0,
  availableCents, shortfallCents: 0, runway: estimateRunway(availableCents, 300) });
interface Job { readonly minutes: number; readonly net: number; readonly delay: number; readonly cutoff?: number; readonly funded?: boolean }
const csv = (jobs: readonly Job[]) => [EARN_HEADER, ...jobs.map(({ minutes, net, delay, cutoff, funded }, i) => ["o0001", `r${String(i).padStart(6, "0")}`, "2026-12-27T10:00Z", "comparison", funded ? "funded" : "terms", "match", "clear", "ready",
  "verified", net, 0, 0, 0, 0, 0, minutes, delay, cutoff === undefined ? "open" : new Date(asOfMs + cutoff * 60_000).toISOString().slice(0, 16) + "Z"].join(","))].join("\n");
/** The best pay of every ordered choice of at most `most` jobs, then the most of it that is funded, then the least time. */
function best(jobs: readonly Job[], limit: number, most: number): number[] {
  let found = [0, 0, 0];
  const visit = (left: readonly number[], used: number, net: number, funded: number, room: number) => {
    const score = [net, funded, -used], i = score.findIndex((value, at) => value !== found[at]);
    if (i >= 0 && score[i] > found[i]) found = score;
    if (room) for (const next of left) {
      const job = jobs[next], end = used + job.minutes;
      if (end <= limit && end <= (job.cutoff ?? limit)) visit(left.filter(each => each !== next), end, net + job.net, funded + (job.funded ? job.net : 0), room - 1);
    }
  };
  visit(jobs.map((_, i) => i), 0, 0, 0, most);
  return found.map(each => each + 0);
}

it("finds what pays most for the places, as an exhaustive search does, in 300 varied cases", () => {
  let seed = 97; const pick = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % n; };
  for (let test = 0; test < 300; test++) {
    const limit = 2 + pick(12), most = 1 + pick(4), jobs: Job[] = Array.from({ length: 6 }, () => ({ minutes: 1 + pick(6), net: 1 + pick(10), delay: pick(7), cutoff: pick(3) ? 1 + pick(14) : undefined, funded: !!pick(2) }));
    for (const cash of [0, 70]) {
      const free = compareWork(csv(jobs), limit, book(cash)), { plan, maximumNetAlternative: top, counts } = compareWork(csv(jobs), limit, book(cash), most), what = JSON.stringify({ test, cash, limit, most, jobs });
      expect([top.totalNetIfPaidCents, top.fundedNetIfPaidCents, -top.usedMinutes + 0], what).toEqual(best(jobs, limit, most)); expect(top.rows.length).toBeLessThanOrEqual(most);
      // A quick first payment still counts when its plan has room. Without room, what pays most does.
      expect(plan, what).toEqual(free.plan.rows.length > most ? top : free.plan); expect(counts.selected).toBe(plan.rows.length);
    }
  }
});
it("changes nothing when there is room for all", () => {
  const jobs: Job[] = Array.from({ length: 40 }, (_, i) => ({ minutes: 11 + i % 3, net: 1 + i, delay: 1_440, cutoff: i % 4 ? undefined : 300 }));
  for (const cash of [0, 70]) for (const most of [40, 43, 480]) expect(compareWork(csv(jobs), 480, book(cash), most)).toEqual(compareWork(csv(jobs), 480, book(cash)));
});
it("stays exact and quick at its largest size", () => {
  const jobs: Job[] = Array.from({ length: 250 }, (_, i) => ({ minutes: 11, net: 1 + i, delay: 1_440 }));
  const { plan } = compareWork(csv(jobs), 480, book(0), 24); expect(plan.rows).toHaveLength(24); expect(plan.totalNetIfPaidCents).toBe(Array.from({ length: 24 }, (_, i) => 250 - i).reduce((sum, each) => sum + each, 0));
});
it.each([0, -1, 1.5, NaN, Infinity])("refuses %s places", most => { expect(() => compareWork(csv([{ minutes: 1, net: 1, delay: 0 }]), 10, book(0), most)).toThrow(/places/); });
