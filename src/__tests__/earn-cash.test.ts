import { expect, it } from "vitest";
import { liquidity, type ParentBook } from "../economy/earn/cash.js";
import { estimateRunway } from "../ledger/runway.js";

function parent(cash: number, held: number, expense: number): ParentBook {
  return { entityId: "parent", basis: "cash", currency: "USD", asOfMs: 0, bookCashCents: cash,
    committedCents: held, reservedCents: 0, availableCents: Math.max(0, cash - held),
    shortfallCents: Math.max(0, held - cash), runway: estimateRunway(Math.max(0, cash - held), expense) };
}

it.each([
  [0, 0, 0, "zero_available"], [30, 30, 1, "zero_available"], [30, 31, 0, "shortfall"],
  [-1, 0, 1, "shortfall"], [100, 31, 300, "short_runway"], [100, 30, 300, "week_covered"],
  [1, 0, 0, "no_recorded_burn"], [Number.MAX_SAFE_INTEGER, 0, 1, "beyond_range"],
] as const)("considers %i book cents after %i held with %i recent burn", (cash, held, expense, reason) => {
  expect(liquidity(parent(cash, held, expense))).toMatchObject({
    reason, priority: reason === "week_covered" ? "total_net" : "first_payment", spendLimitCents: 0,
    resolveShortfallFirst: reason === "shortfall", protectCommitmentsFirst: true,
  });
});

it("keeps reserves distinct and does not export the journal or unrelated fields", () => {
  const book = { ...parent(100, 30, 300), reservedCents: 20, committedCents: 10, journal: "private" };
  expect(liquidity(book)).toMatchObject({ committedCents: 10, reservedCents: 20, availableCents: 70, runwayDays: 7 });
  expect(liquidity(book)).not.toHaveProperty("journal");
});

it("refuses inconsistent, pooled or approximate figures instead of assuming zero", () => {
  const book = parent(100, 30, 300);
  for (const bad of [{ entityId: "child" }, { shortfallCents: 1 }, { reservedCents: -1 }, { committedCents: -1 },
    { availableCents: 100 }, { asOfMs: NaN }, { asOfMs: -1 }, { bookCashCents: 99.5 }, { bookCashCents: 2 ** 53 },
    { runway: estimateRunway(69, 300) }, { runway: { ...book.runway, dailyBurnCents: 11 } }]) {
    expect(() => liquidity({ ...book, ...bad })).toThrow();
  }
});
