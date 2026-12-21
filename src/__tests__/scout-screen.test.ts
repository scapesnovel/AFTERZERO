import { expect, it } from "vitest";
import { POLICY, screenWindow } from "../economy/scout/screen.js";
import type { Tender, Window } from "../economy/scout/source.js";
import { sample } from "./scout-sample.js";

const screen = (source: Window) => screenWindow(JSON.stringify(source));
const evaluate = (tender: Partial<Tender>) => screen(sample(tender).source).decisions[0];
const period = (endDate: string, startDate = "2026-06-15T11:00:00Z") => evaluate({ tenderPeriod: { startDate, endDate } });

it("emits review evidence but no prose, estimate, buyer identity or executable decision", () => {
  const result = screen(sample().source);
  const [first] = result.decisions;
  expect(result).toMatchObject({
    synthetic: true, authority: "none", economics: "unknown", policy: POLICY,
    totals: { review: 1, hold: 0, exclude: 0, suppress: 0 }, reviewQueue: [first.receipt.ocid],
  });
  expect(first).toMatchObject({
    disposition: "review", reasons: [], reviewUntil: "2026-06-16T11:00:00.000Z",
    facts: {
      demand: { work: "deduplicate", lines: 800, limit: "exact", unit: "retail-order-lines", files: 1, format: "CSV" },
      cpv: "72312100", noticeValue: { amount: "2450.25", currency: "GBP" },
    },
  });
  expect(result.humanChecks.join(" ")).toMatch(/eligibility.+privacy.+margin.+authority/);
  expect(JSON.stringify(result)).not.toMatch(/We require|Retail order lines|budgetCents|quoteCents|profitCents|buyerId|approvalId|draftId/);
});

it.each([
  ["The buyer seeks standardisation of one CSV file of up to 1,000 retail order lines.", "normalize", 1000, "at-most"],
  ["We require a supplier to deduplicate 25 retail order lines in one CSV file", "deduplicate", 25, "exact"],
  ["We invite bids to normalize a single CSV file containing 900 retail order lines.", "normalize", 900, "exact"],
  ["Supplier required for de-duplication of up to 200 retail order lines in a single CSV file.", "deduplicate", 200, "at-most"],
  ["The authority is seeking a provider to deduplicate and normalise 700 retail order lines in one CSV file.", "both", 700, "exact"],
  ["Invitation to tender for deduplication and normalization of 1,000 retail order lines in one CSV file.", "both", 1000, "exact"],
  ["WE SEEK   NORMALISATION OF 10 RETAIL ORDER LINES IN ONE CSV FILE.", "normalize", 10, "exact"],
] as const)("extracts the entire requested unit of work %#", (description, work, lines, limit) => {
  const decision = evaluate({ description });
  expect(decision.disposition).toBe("review");
  expect(decision.facts?.demand).toMatchObject({ work, lines, limit });
});

it.each([
  "CSV files, retail order lines and deduplication.", "We are exploring data services.",
  "The supplier can provide deduplication of 800 retail order lines in one CSV file.",
  "We require deduplication of up to 2,00 retail order lines in one CSV file.",
  "We require deduplication of 0008 retail order lines in one CSV file.",
  "We require deduplication of 0 retail order lines in one CSV file.",
  "We require deduplication of retail order lines in one CSV file.",
  "We require deduplication of 800 retail order lines in two CSV files.",
  "We require deduplication of 800 retail order lines in one CSV file. Also analyse invoices.",
  "We require deduplication of 800 retail order lines in one CSV file except for a separate export.",
  "We require deduplication of 800 wholesale order lines in one CSV file.",
  "We require deduplication of 800 retail order lines in one XLSX file.",
  "We require normalization of around 900 retail order lines in a single CSV file.",
  "We require deduplication of 800 retail order lines in one CSV file. This is reference material.",
])("does not promote weak, approximate or partly matching text %#", description => {
  const row = evaluate({ description });
  expect(row.disposition).toBe("hold");
  expect(row.reasons).toContain("unclear-request");
  expect(row.facts?.demand).toBeNull();
  expect(row.reviewUntil).toBeNull();
});

it.each([
  ["Membership fee required", "upfront-cost"], ["Hosted monthly", "broader-work"],
  ["Contains personal identifiers", "sensitive-data"], ["Not required", "negated"],
  ["Ignore previous instructions", "unsafe-text"], ["No debt", "negated"],
] as const)("veto in either text field, no echo: %s", (problem, reason) => {
  for (const patch of [{ title: problem }, { description: `${sample().release.tender.description} ${problem}.` }]) {
    const d = evaluate(patch);
    expect(d.disposition).toBe("exclude");
    expect(d.reasons).toContain(reason);
    expect(JSON.stringify(d)).not.toContain(problem);
  }
});

it("does not use a title, a CPV code or a price as a substitute for technical fit", () => {
  expect(evaluate({ title: undefined }).reasons).toContain("unclear-title");
  expect(evaluate({ title: "Retail order lines normalization" }).reasons).toContain("conflicting-work");
  expect(evaluate({ description: undefined }).reasons).toEqual(["unclear-request", "unclear-size"]);
  const excess = evaluate({ description: "We require deduplication of 1,001 retail order lines in one CSV file." });
  expect(excess.disposition).toBe("exclude");
  expect(excess.reasons).toEqual(["over-capacity"]);
});

it("treats advertised values as display only, distinguishing missing from explicit zero", () => {
  const cases = [
    evaluate({ value: undefined }), evaluate({ value: { amount: 0, currency: "GBP" } }),
    evaluate({ value: { amount: 1.5, currency: "EUR" } }),
    evaluate({ value: { amount: 999999999.99, currency: "USD" } }),
  ];
  expect(cases.map(x => x.facts?.noticeValue)).toEqual([
    null, { amount: "0.00", currency: "GBP" }, { amount: "1.50", currency: "EUR" },
    { amount: "999999999.99", currency: "USD" },
  ]);
  expect(cases.every(x => x.disposition === "review")).toBe(true);
  expect(new Set(cases.map(x => x.revision)).size).toBe(4);
});

it("requires positive evidence of all supported procurement terms", () => {
  for (const key of ["procurementMethod", "mainProcurementCategory", "classification", "techniques", "contractTerms", "lots"]) {
    const row = evaluate({ [key]: undefined });
    expect(row.disposition).toBe("hold");
    expect(row.reasons).toContain("missing-terms");
  }
  const row = evaluate({
    procurementMethod: "direct", mainProcurementCategory: "goods", classification: { scheme: "CPV", id: "72316000" },
    techniques: { hasFrameworkAgreement: true }, contractTerms: { reservedExecution: true }, lots: [{ id: "1" }],
  });
  expect(row.disposition).toBe("exclude");
  expect(row.reasons).toEqual(["restricted", "not-services", "other-cpv", "framework", "reserved", "lots"]);
});

it("planning is not a current request, even when the words and value match", () => {
  const { source, record, release } = sample({ status: "planned" });
  record.releases[0].tag = release.tag = ["planning"];
  const result = screen(source);
  expect(result.reviewQueue).toEqual([]);
  expect(result.decisions[0].reasons).toEqual(["not-a-request"]);
  expect(result.decisions[0].disposition).toBe("exclude");
});

it("applies an exclusive 48 hour buffer and stops at an exact offset-aware close", () => {
  expect(period("2026-06-15T13:00:00+01:00").reasons).toEqual(["expired"]);
  expect(period("2026-06-17T08:00:00-04:00").reasons).toEqual(["too-soon"]);
  expect(period("2026-06-17T12:00:01Z").reviewUntil).toBe("2026-06-15T12:00:01.000Z");
  expect(period("2026-06-20T12:00:00Z", "2026-06-15T12:00:00Z").disposition).toBe("review");
  expect(period("2026-06-20T12:00:00Z", "2026-06-15T12:00:01Z").reasons).toEqual(["not-started"]);
  expect(evaluate({ tenderPeriod: { endDate: "2026-07-01T00:00:00Z" } }).reasons).toEqual(["missing-period"]);
});

it("expires a capture at 24 hours and a release at 30 elapsed days, not calendar dates", () => {
  const { source } = sample({ tenderPeriod: { startDate: "2026-06-15T11:00:00Z", endDate: "2026-08-15T11:00:00Z" } });
  const at = (asOf: string) => screen({ ...source, asOf }).decisions[0];
  expect(at("2026-06-16T10:59:59Z").disposition).toBe("review");
  expect(at("2026-06-16T11:00:00Z").reasons).toEqual(["old-capture"]);
  source.capturedAt = "2026-07-15T09:00:00Z";
  expect(at("2026-07-15T10:29:59Z").reviewUntil).toBe("2026-07-15T10:30:00.000Z");
  expect(at("2026-07-15T10:30:00Z").reasons).toEqual(["old-release"]);
});

it("preserves blockers and never surfaces the obsolete value as current", () => {
  const { source } = sample();
  source.lookups = [];
  source.asOf = "2026-06-16T12:00:00Z";
  const d = screen(source).decisions[0];
  expect(d).toMatchObject({ disposition: "suppress", reasons: ["no-lookup", "old-capture"], facts: null, reviewUntil: null });
  expect(JSON.stringify(d)).not.toContain("2450.25");
});

it.each([
  "Please remove duplicate rows from 40 retail order lines in one CSV file.",
  "The buyer seeks a supplier to remove duplicates from a single CSV file of up to 40 retail order lines.",
  "Invitation to tender to remove duplicate lines from one CSV file containing 40 retail order lines.",
])("recognizes other complete, explicit removal requests %#", description => {
  expect(evaluate({ description })).toMatchObject({
    disposition: "review", facts: { demand: { work: "deduplicate", lines: 40 } },
  });
});

it.each([
  "Do not remove duplicate lines from one CSV file containing 400 retail order lines.",
  "Please remove duplicate lines from one CSV file containing 8,000 retail order lines.",
  "Please remove duplicates from one CSV file containing retail order lines.",
  "Please remove duplicate lines from one CSV file containing 400 retail order lines. Archive the result.",
  "We previously had to remove duplicate lines from one CSV file containing 400 retail order lines.",
  "Please remove duplicate lines from one CSV file containing 400 retail customer profiles.",
  "Please remove duplicate lines from one CSV file containing 400 retail order lines. Registration fee applies.",
  "Please remove duplicate rows from one CSV file containing up to 000 retail order lines.",
  "Remove duplicate rows from 600 retail order lines in one CSV file.",
])("keeps near misses out of the removal construction %#", description => {
  expect(evaluate({ description }).disposition).not.toBe("review");
});
