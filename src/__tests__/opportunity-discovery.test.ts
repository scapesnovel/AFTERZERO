import { expect, it } from "vitest";
import {
  CSV_HEADER, MAX_BYTES, MAX_ROWS, discover, isOpportunityId, parseObservations,
} from "../economy/discovery.js";

const today = "2024-03-01";
const first = "o0001,r000001,2024-02-29,retail,duplicates,request,700";
const csv = (...rows: string[]) => [CSV_HEADER, ...rows].join("\n");
const read = (...rows: string[]) => parseObservations(csv(...rows), today);

it("accepts canonical LF and CRLF, optional final newline, leap day, missing and explicit zero prices", () => {
  for (const newline of ["\n", "\r\n"]) {
    const input = csv(first).replaceAll("\n", newline);
    expect(parseObservations(input + newline, today)).toEqual(read(first));
  }
  expect(read(first)[0]).toEqual({ origin: "o0001", ref: "r000001", day: "2024-02-29", segment: "retail",
    need: "duplicates", evidence: "request", budgetCents: 700 });
  expect(read(first.replace("700", ""))[0].budgetCents).toBeNull();
  expect(read(first.replace("700", "0"))[0].budgetCents).toBe(0);
  expect(read(first.replace("700", "999999999"))[0].budgetCents).toBe(999999999);
});

it.each([
  "", CSV_HEADER, csv(first) + "\n\n", csv(first) + "\r", csv(first) + "\r\n", csv(first) + ",",
  csv(first.slice(0, -4)), csv(first, "", first), csv(first, "raw text"), csv(first).toUpperCase(),
  csv(first).replace("origin", "source"), "\ufeff" + csv(first), "x".repeat(MAX_BYTES + 1),
])("refuses malformed framing %#", input => {
  expect(() => parseObservations(input, today)).toThrow();
});

it.each([
  ["o0001", "o12345"], ["o0001", "person"], ["r000001", "https://example.invalid"], ["retail", "unknown"],
  ["duplicates", "constructor"], ["duplicates", "__proto__"], ["duplicates", "=example"], ["request", "sale"],
  ["request", "problem"], ["request", "idea"], ["request", "\"request\""], ["700", "07"], ["700", "+700"],
  ["700", "-1"], ["700", "7e2"], ["700", "7.00"], ["700", "1000000000"], ["700", "700\0"], ["700", " 700"],
  ["2024-02-29", "2024-03-02"], ["2024-02-29", "2023-02-29"], ["2024-02-29", "2024-02-30"],
  ["2024-02-29", "2024-2-1"], ["2024-02-29", "2024-02-01T00:00Z"], ["2024-02-29", "bad-date"],
])("rejects invalid field %# without reflecting the row", (from, to) => {
  const row = first.replace(from, to);
  expect(() => read(first, row)).toThrow();
  try { read(row); } catch (error) { expect(String(error)).not.toContain(row); }
});

it("bounds raw rows before deduplication and rejects invalid clocks", () => {
  const rows = Array<string>(MAX_ROWS).fill(first);
  expect(read(...rows)).toHaveLength(1);
  expect(() => read(...rows, first)).toThrow();
  expect(() => parseObservations(csv(first), "2024-02-31")).toThrow();
  expect(() => discover(read(first), "2024-02-28")).toThrow();
});

it("rejects conflicting replays even when segment, origin or day changes", () => {
  for (const row of [first.replace("700", ""), first.replace("retail", "services"),
    first.replace("o0001", "o0002"), first.replace("02-29", "01-01")]) {
    expect(() => read(row, first)).toThrow(/conflict/i);
    expect(() => discover([...read(first), ...read(row)], today)).toThrow(/conflict/i);
  }
});

it("combines complementary needs, counts request origins not posts, and keeps the lowest stated ceiling", () => {
  const rows = read(first, first, "o0001,r000002,2024-03-01,retail,formats,request,400",
    "o0002,r000003,2024-02-29,retail,formats,problem,",
    "o0003,r000004,2024-03-01,retail,formats,idea,");
  expect(discover(rows, today)[0]).toMatchObject({ id: "retail:cleanup", needs: ["duplicates", "formats"],
    requestOrigins: 1, pricedOrigins: 1, activeOrigins: 3, ceilingCents: 400, demand: "single" });
  const repeated = rows.concat(read("o0002,r000005,2024-03-01,retail,formats,request,"));
  expect(discover(repeated, today)[0]).toMatchObject({ requestOrigins: 2, pricedOrigins: 1, demand: "repeated" });
});

it("splits segments and offers, distinguishes weak signals, and orders deterministically", () => {
  const rows = read(first, "o0001,r000002,2024-02-29,nonprofit,totals,idea,",
    "o0001,r000003,2024-02-29,nonprofit,validation,problem,",
    "o0002,r000004,2024-02-29,services,formats,request,");
  const groups = discover(rows, today);
  expect(groups.map(g => [g.id, g.demand, g.ceilingCents])).toEqual([
    ["nonprofit:form", "problem", null], ["nonprofit:report", "idea", null],
    ["retail:cleanup", "single", 700], ["services:cleanup", "single", null],
  ]);
  expect(discover([...rows, ...rows].reverse(), today)).toEqual(groups);
  expect(groups.every(g => isOpportunityId(g.id))).toBe(true);
  expect(isOpportunityId("retail:duplicates")).toBe(false);
  expect(discover([], today)).toEqual([]);
});

it("includes age 29 but not age 30, and revises the evidence even if only a post expires", () => {
  const rows = read(first, "o0002,r000002,2024-02-01,retail,formats,request,200");
  const [active] = discover(rows, today);
  expect(active).toMatchObject({ demand: "repeated", ceilingCents: 200, staleCount: 0 });
  const [single] = discover(rows, "2024-03-02");
  expect(single).toMatchObject({ demand: "single", ceilingCents: 700, needs: ["duplicates"], staleCount: 1 });
  expect(single.evidenceVersion).not.toBe(active.evidenceVersion);
  expect(single.evidenceVersion).toBe(discover(read(first), "2024-03-02")[0].evidenceVersion);
  expect(discover(rows, "2024-03-30")[0]).toMatchObject({ demand: "stale", requestOrigins: 0,
    activeOrigins: 0, ceilingCents: null, needs: [], staleCount: 2, lastSeen: "2024-02-29" });
});
