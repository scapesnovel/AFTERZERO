import { expect, it } from "vitest";
import { estimateRunway } from "../ledger/runway.js";

it.each([0, 100, Number.MAX_SAFE_INTEGER])("does not invent a runway at zero burn (%i cents)", (cash) => {
  expect(estimateRunway(cash, 0)).toEqual({
    windowDays: 30, windowExpenseCents: 0, dailyBurnCents: 0, status: "no_recorded_burn", days: null,
  });
});

it("floors complete days, not burn, and can report zero days", () => {
  expect(estimateRunway(0, 3_000).days).toBe(0);
  expect(estimateRunway(99, 3_000).days).toBe(0);
  expect(estimateRunway(100, 3_000).days).toBe(1);
  expect(estimateRunway(1, 7)).toEqual({
    windowDays: 30, windowExpenseCents: 7, dailyBurnCents: 7 / 30, status: "estimated", days: 4,
  });
  expect(estimateRunway(1, 1).days).toBe(30);
});

it("avoids unsafe intermediate products and unrepresentable results", () => {
  const max = Number.MAX_SAFE_INTEGER;
  expect(estimateRunway(max, max).days).toBe(30);
  expect(estimateRunway(max - 1, max).days).toBe(29);
  expect(estimateRunway(max, 30).days).toBe(max);
  expect(estimateRunway(max, 1)).toMatchObject({ status: "beyond_range", days: null });
});

it.each([-1, Infinity, NaN, 0.01, 2 ** 53])("rejects invalid money %#", (bad) => {
  expect(() => estimateRunway(bad, 0)).toThrow();
  expect(() => estimateRunway(0, bad)).toThrow();
});
