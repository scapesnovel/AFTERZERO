import { expect, it } from "vitest";
import { fictionalSource, replay } from "../economy/scout/replay.js";
import { screenWindow } from "../economy/scout/screen.js";

const id = (n: number) => `ocds-h6vhtk-${String(n).padStart(6, "0")}-demo`;
const { initial, refresh, transitions, benchmark } = replay();

it("pins the fictional source, clock and outputs across fresh invocations", () => {
  const a = replay(), b = replay();
  expect(a.sourceFingerprint).toBe("4ce740cbde35cadd428de5cfcfcc34d3bd354c89d88af08a54d22b5a346243fe");
  expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  const fixture = fictionalSource();
  const raw = JSON.stringify(fixture.initial);
  expect(screenWindow(raw)).toEqual(initial);
  expect(screenWindow(JSON.stringify(fixture.refresh), raw)).toEqual(refresh);
  expect(raw).not.toMatch(/expected|benchmark|matched|disposition/);
  expect(JSON.stringify(a)).not.toMatch(/We require|Please remove|registration fee|discussion topics|External upload|description|"title"/);
});

it("closes both inventories and explains the additional process absent on refresh", () => {
  expect(initial.indexTotals).toEqual({ occurrences: 25, ids: 24, replays: 1, conflicts: 0 });
  expect(refresh.indexTotals).toEqual({ occurrences: 35, ids: 32, replays: 2, conflicts: 1 });
  expect(initial.indexedProcesses).toBe(24);
  expect(refresh.indexedProcesses).toBe(29);
  for (const w of [initial, refresh]) {
    expect(new Set(w.decisions.map(d => d.receipt.ocid)).size).toBe(w.decisions.length);
    expect(Object.values(w.totals).reduce((a, b) => a + b, 0)).toBe(w.decisions.length);
    expect(w.decisions.every(d => d.disposition === "review" ? d.reviewUntil && !d.reasons.length : d.reasons.length && !d.reviewUntil)).toBe(true);
    for (const { receipt } of w.decisions) {
      for (const { occurrences, ids, replays, conflicts } of [receipt.indexed, receipt.recorded]) {
        expect(ids + replays + conflicts).toBe(occurrences);
      }
    }
  }
  expect(refresh.decisions.filter(d => !d.receipt.indexed.occurrences).map(d => d.receipt.ocid)).toEqual([id(4)]);
  expect(refresh.decisions[0].receipt.recorded.replays).toBe(1);
  expect(refresh.decisions[0].receipt.latest?.id).toBe(refresh.decisions[29].receipt.latest?.id);
});

it("checks every policy disposition, not just totals", () => {
  const buckets = (w: typeof initial) => Object.fromEntries(Object.keys(w.totals).map(key => [key,
    w.decisions.filter(row => row.disposition === key).map(row => Number(row.receipt.ocid.split("-")[2])),
  ]));
  expect(buckets(initial)).toEqual({
    review: [1, 2, 3, 4, 6, 7, 8, 20], hold: [5, 18, 19, 23],
    exclude: [9, 12, 13, 14, 15, 16, 17, 21, 22, 24], suppress: [10, 11],
  });
  expect(buckets(refresh)).toEqual({
    review: [1, 5, 20, 24, 30], hold: [18, 19, 23],
    exclude: [2, 7, 9, 12, 13, 14, 15, 16, 17, 21, 22, 29], suppress: [3, 4, 6, 8, 10, 11, 25, 26, 27, 28],
  });
  expect(refresh.decisions.slice(24, 28).map(d => d.reasons)).toEqual([
    ["release-conflict"], ["compiled-mismatch"], ["no-lookup"], ["index-gap"],
  ]);
});

it("reports all transitions, including elapsed time without an evidence edit", () => {
  expect(transitions).toHaveLength(30);
  const ids = (action: string) => transitions.filter(t => t.queue === action).map(t => t.ocid);
  expect(ids("added")).toEqual([5, 24, 30].map(id));
  expect(ids("retained")).toEqual([id(1), id(20)]);
  expect(ids("removed")).toEqual([2, 3, 4, 6, 7, 8].map(id));
  expect(transitions.filter(t => t.evidence === "new")).toHaveLength(6);
  expect(transitions.filter(t => t.evidence === "changed").map(t => t.ocid)).toEqual([2, 3, 4, 5, 6, 24].map(id));
  expect(transitions.filter(t => t.queue === "removed" && t.evidence === "same").map(t => t.ocid)).toEqual([7, 8].map(id));
  expect(refresh.decisions.filter(d => ids("removed").includes(d.receipt.ocid)).map(d => d.reasons[0])).toEqual([
    "over-capacity", "cancelled", "index-absent", "not-found", "too-soon", "old-release",
  ]);
  expect(refresh.decisions[1].facts?.demand?.lines).toBe(4800);
  expect(refresh.decisions[4].facts?.noticeValue).toBeNull();
  expect(refresh.decisions[23].facts?.demand?.work).toBe("both");
});

it("recovers the missed request with unchanged intent labels and no overrides by ID", () => {
  for (const [check, result] of [[benchmark.initial, initial], [benchmark.refresh, refresh]] as const) {
    expect(check.matched).toEqual(result.reviewQueue);
    expect(check.missed).toEqual([]);
    expect(check.unexpected).toEqual([]);
  }
  const fictional = fictionalSource().refresh;
  // Change only the prose, including copies, and remove the label's ability to predict the result.
  const altered = JSON.stringify(fictional).replaceAll("deduplication of 800 retail order lines", "a report");
  expect(screenWindow(altered).reviewQueue).not.toContain(id(1));
  const negative = altered.replaceAll("Please remove duplicate lines", "Please do not remove duplicate lines");
  expect(screenWindow(negative).reviewQueue).not.toContain(id(20));
});
