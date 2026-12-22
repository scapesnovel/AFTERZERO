import { expect, it } from "vitest";
import { estimateRunway } from "../ledger/runway.js";
import { earningDemo } from "../economy/earn/demo.js";
import { EARN_HEADER } from "../economy/earn/register.js";
import { compareWork } from "../economy/earn/select.js";

const asOfMs = Date.parse("2026-12-22T10:00Z");
const book = (availableCents = 0) => ({ entityId: "parent", basis: "cash" as const, currency: "USD" as const,
  asOfMs, bookCashCents: availableCents, committedCents: 0, reservedCents: 0, availableCents,
  shortfallCents: 0, runway: estimateRunway(availableCents, 300) });

type Job = [minutes: number, net: number, delay: number, cutoff?: number, funded?: boolean];
function csv(jobs: Job[]) {
  return [EARN_HEADER, ...jobs.map(([minutes, net, delay, cutoff, funded], i) => {
    const due = cutoff === undefined ? "open" : new Date(asOfMs + cutoff * 60000).toISOString().slice(0, 16) + "Z";
    return `o0001,r${String(i).padStart(6, "0")},2026-12-22T10:00Z,comparison,${funded ? "funded" : "terms"},` +
      `match,clear,ready,verified,${net},0,0,0,0,0,${minutes},${delay},${due}`;
  })].join("\n");
}

it("can earn sooner on paper while keeping every larger, smaller and unsupported request visible", () => {
  const demo = earningDemo();
  const { bootstrap, covered } = demo;
  expect(bootstrap).toMatchObject({ input: { received: 17, distinct: 16, retries: 1 },
    counts: { selected: 3, deferred: 6, blocked: 5, excluded: 2 }, netTradeoffCents: 2800,
    cash: { reason: "zero_available", availableCents: 0, reservedCents: 50, committedCents: 50 },
    plan: { usedMinutes: 60, spareMinutes: 0, firstReceiptMinuteIfPaid: 30, firstNetIfPaidCents: 800,
      totalNetIfPaidCents: 6200, fundedNetIfPaidCents: 3200 } });
  expect(bootstrap.plan.rows.map(r => [r.skill, r.finishMinute, r.receiptMinuteIfPaid]))
    .toEqual([["conversion", 10, 30], ["report", 35, 1475], ["inventory", 60, 240]]);
  expect(bootstrap.maximumNetAlternative).toEqual(covered.plan);
  expect(covered).toMatchObject({ cash: { reason: "week_covered", runwayDays: 7 }, netTradeoffCents: 0,
    plan: { rows: [{ skill: "page" }], totalNetIfPaidCents: 9000, firstReceiptMinuteIfPaid: 20220 } });
  expect(bootstrap.register).toHaveLength(16);
  expect(bootstrap.register.every(row => row.next.length > 0)).toBe(true);
  expect(bootstrap.register[7]).toMatchObject({ netIfPaidCents: 1, status: "deferred", deferral: "competing_schedule" });
  expect(bootstrap.register[15]).toMatchObject({ deferral: "larger_time_box" });
  expect(bootstrap.skillGaps.map(g => g.skill)).toEqual(["coding", "k0172", "translation"]);
  expect(bootstrap.register[13]).toMatchObject({ status: "excluded", next: "Do not pursue." });
  expect(earningDemo()).toEqual(demo);
});

it("never needs a minimum ticket or multiple origins", () => {
  const jobs: Job[] = [[1, 1, 0], [1, 1, 0], [1, 1, 0]];
  const report = compareWork(csv(jobs), 3, book());
  expect(report.plan).toMatchObject({ firstReceiptMinuteIfPaid: 1, totalNetIfPaidCents: 3 });
  expect(report.counts.selected).toBe(3);
});

it("resolves an existing shortfall first without spending or adding hypothetical income to cash", () => {
  const parent = Object.freeze({ ...book(), committedCents: 50, shortfallCents: 50 });
  const output = compareWork(csv([[1, 5, 0], [10, 1000, 10]]), 10, parent);
  expect(output.cash).toMatchObject({ resolveShortfallFirst: true, availableCents: 0, shortfallCents: 50, spendLimitCents: 0 });
  expect(output.plan.totalNetIfPaidCents).toBe(5);
  expect(parent.shortfallCents).toBe(50);
});

it("chooses a better combination than largest-first or a greedy rate", () => {
  const out = compareWork(csv([[5, 12, 0], [3, 8, 0], [3, 8, 0], [1, 3, 0]]), 6, book(70));
  expect(out.plan.totalNetIfPaidCents).toBe(16);
  expect(out.plan.rows.map(r => r.ref)).toEqual(["r000001", "r000002"]);
});

it("checks every fastest tie against later deadlines, including tasks with a shorter delivery than their payout wait", () => {
  const rows = csv([[5, 10, 0], [1, 1, 4], [5, 40, 30, 6]]);
  const out = compareWork(rows, 6, book(69));
  expect(out.plan.rows.map(r => r.ref)).toEqual(["r000001", "r000002"]);
  expect(out.plan.firstReceiptMinuteIfPaid).toBe(5);
  expect(out.plan.totalNetIfPaidCents).toBe(41);
  const [header, ...lines] = rows.split("\n");
  expect(compareWork([header, ...lines.reverse()].join("\n"), 6, book(69))).toEqual(out);
});

it("prefers funded evidence at equal first timing, but compares total net first with runway", () => {
  const data = csv([[4, 100, 0], [4, 50, 0, 5, true]]);
  expect(compareWork(data, 4, book()).plan.totalNetIfPaidCents).toBe(50);
  expect(compareWork(data, 4, book(70)).plan.totalNetIfPaidCents).toBe(100);
});

it("reports the actual first receipt even if the first task in a covered plan pays last", () => {
  const out = compareWork(csv([[3, 20, 200, 3], [1, 10, 0], [1, 5, 1], [1, 30, 0]]), 6, book(70));
  expect(out.plan.rows[0].receiptMinuteIfPaid).toBe(203);
  expect(out.plan.firstReceiptMinuteIfPaid).toBe(4);
  expect(out.plan.firstNetIfPaidCents).toBe(10);
  const simultaneous = compareWork(csv([[3, 20, 1, 3], [1, 10, 0]]), 4, book(70));
  expect(simultaneous.plan.firstNetIfPaidCents).toBe(30);
});

it("does not let gates, repeated rows or missing details produce phantom receipts", () => {
  const data = csv([[3, 5, 0, 1], [4, 20, 0], [2, 0, 1], [1, 80, 0]]).replace(",80,0,0,", ",80,0,2,");
  const out = compareWork(data, 3, book(200));
  expect(out.plan).toEqual({ rows: [], usedMinutes: 0, spareMinutes: 3, firstReceiptMinuteIfPaid: null,
    firstNetIfPaidCents: null, totalNetIfPaidCents: 0, fundedNetIfPaidCents: 0 });
  expect(out.counts).toEqual({ selected: 0, deferred: 1, blocked: 3, excluded: 0 });
  expect(out.register.map(row => row.reasons)).toEqual([["too_late"], [], ["no_surplus"], ["balance_required"]]);
});

it("orders learning checks by recent distinct demand without counting it as income", () => {
  const raw = csv([[3, 5, 0], [4, 20, 0], [2, 1, 1], [1, 1, 0]]).split("\n");
  const data = [raw[0], raw[1].replace("comparison", "editing"), raw[2].replace("comparison", "coding"),
    raw[3].replace("comparison", "coding"), raw[4].replace("comparison", "editing").replace("terms", "closed")];
  const out = compareWork([...data, data[1]].join("\n"), 5, book());
  expect(out.skillGaps).toEqual([
    { skill: "coding", refs: ["r000001", "r000002"], withTerms: 2 },
    { skill: "editing", refs: ["r000000"], withTerms: 1 },
  ]);
  expect(out.plan.totalNetIfPaidCents).toBe(0);
});

it("stays exact at maximum size even if every task ties for first payment", () => {
  const input: Job[] = Array.from({ length: 250 }, () => [1, 999999999, 0]);
  const out = compareWork(csv(input), 480, book());
  expect(out.plan.totalNetIfPaidCents).toBe(249999999750);
  expect(out.plan.usedMinutes).toBe(250);
  expect(out.register.every(r => r.status === "selected")).toBe(true);
});

it.each([0, -1, 481, NaN, 1.5, Infinity])("refuses ill-defined capacity %s", minutes => {
  expect(() => compareWork(csv([[1, 1, 0]]), minutes, book())).toThrow(/spare/);
});

// Independent oracle: enumerate every ordered subset, not just deadline-ordered ones.
function brute(jobs: Job[], limit: number, first: boolean) {
  let best: number[] = [];
  function visit(todo: number[], used: number, total: number, secured: number, receipt: number, firstFunded: number) {
    const score = [...(first ? [-receipt, firstFunded] : []), total, secured, -used];
    const mismatch = score.findIndex((value, i) => value !== best[i]);
    if (!best.length || (mismatch !== -1 && score[mismatch] > best[mismatch])) best = score;
    for (const i of todo) {
      const [time, net, delay, cutoff = limit, funded] = jobs[i];
      const end = used + time;
      if (end > limit || end > cutoff) continue;
      visit(todo.filter(id => id !== i), end, total + net, secured + (funded ? net : 0),
        Math.min(receipt, end + delay), used ? firstFunded : Number(Boolean(funded)));
    }
  }
  visit(jobs.map((_, i) => i), 0, 0, 0, Infinity, 0);
  return best;
}

it("matches exhaustive ordering and subset search over 200 varied small cases in both cash states", () => {
  let seed = 411;
  function pick(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % n;
  }
  for (let test = 0; test < 200; test++) {
    const limit = 2 + pick(12);
    const jobs: Job[] = Array.from({ length: 6 }, () =>
      [1 + pick(6), 1 + pick(10), pick(7), pick(3) ? 1 + pick(14) : undefined, !!pick(2)]);
    for (const first of [true, false]) {
      const { plan } = compareWork(csv(jobs), limit, book(first ? 0 : 70));
      const timing = first ? [-(plan.firstReceiptMinuteIfPaid ?? Infinity), Number(plan.rows[0]?.evidence === "funded")] : [];
      expect([...timing, plan.totalNetIfPaidCents, plan.fundedNetIfPaidCents, -plan.usedMinutes])
        .toEqual(brute(jobs, limit, first));
    }
  }
});
