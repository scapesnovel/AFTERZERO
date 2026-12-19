import { expect, it } from "vitest";
import { estimateRunway } from "../ledger/runway.js";
import { decideOperation, type OperatingBook } from "../survival/operating.js";

function book(availableCents: number, expenseCents = 0, shortfallCents = 0): OperatingBook {
  return { availableCents, shortfallCents, runway: estimateRunway(availableCents, expenseCents) };
}

function ready(snapshot?: OperatingBook) {
  return decideOperation({ servicesReady: true, freeCapacity: "available", book: snapshot });
}

it.each([
  ["missing", "no_model"], ["unconfirmed", "capacity_unconfirmed"], ["rate_limited", "rate_limited"],
] as const)("waits with %s free capacity regardless of recorded cash", (freeCapacity, reason) => {
  for (const snapshot of [book(0), book(500, 1), undefined]) {
    expect(decideOperation({ servicesReady: true, freeCapacity, book: snapshot })).toEqual({ tier: "waiting", reason });
  }
});

it("does not let cash or free quota override an unavailable essential service", () => {
  for (const freeCapacity of ["available", "rate_limited", "missing", "unconfirmed"] as const) {
    expect(decideOperation({ servicesReady: false, freeCapacity, book: book(900, 1) }))
      .toEqual({ tier: "waiting", reason: "service_unavailable" });
  }
});

it.each([0, 123])("bootstraps at zero available cents with %i recent expense cents", (expense) => {
  expect(ready(book(0, expense))).toEqual({ tier: "bootstrap", reason: "zero_available" });
});

it("does not lose an uncovered obligation behind the zero floor", () => {
  expect(ready(book(0, 0, 1))).toEqual({ tier: "conserve", reason: "shortfall" });
});

it.each([
  [1, 300, "conserve", "short_runway"],
  [69, 300, "conserve", "short_runway"],
  [70, 300, "normal", "week_covered"],
  [71, 300, "normal", "week_covered"],
  [1, 4, "normal", "week_covered"],
  [1, 0, "conserve", "no_recorded_burn"],
  [Number.MAX_SAFE_INTEGER, 1, "conserve", "beyond_range"],
] as const)("uses whole days from %i available and %i in gross expenses", (cash, expense, tier, reason) => {
  expect(ready(book(cash, expense))).toEqual({ tier, reason });
});

it("never promotes missing or invalid figures to funded or bootstrap", () => {
  const base = book(100, 10);
  for (const invalid of [undefined, { ...base, availableCents: NaN }, { ...base, shortfallCents: -1 },
    { ...base, availableCents: 0.5 }, { ...base, shortfallCents: Infinity }]) {
    expect(ready(invalid)).toEqual({ tier: "conserve", reason: "book_unavailable" });
  }
});
