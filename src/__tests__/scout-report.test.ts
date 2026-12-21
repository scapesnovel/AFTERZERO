import { expect, it } from "vitest";
import { replay } from "../economy/scout/replay.js";
import { reviewHtml } from "../economy/scout/report.js";

const result = replay(), html = reviewHtml(result);

it("is deterministic and entirely self-contained with an explicit stop line", () => {
  expect(reviewHtml(replay())).toBe(html);
  expect(html).toContain("default-src 'none'");
  expect(html).toMatch(/@page\{size:A4/);
  expect(html).toContain("prefers-color-scheme:dark");
  expect(html).not.toMatch(/<(?:script|iframe|img|link|form|a\s)|https?:|url\(|@import|\son\w+=/i);
  expect(html.match(/<article>/g)).toHaveLength(3);
  expect(html).toContain("No action authorized");
  expect(html).toContain("not real leads");
  expect(html).toContain("does not measure real-market accuracy");
  expect(html).toContain(result.sourceFingerprint);
  expect(html).not.toMatch(/The buyer seeks|External upload|We require|Please remove|undefined|NaN/);
});

it("prints all processes once, every current candidate and all six removal reasons", () => {
  const keys = (attr: string) => [...html.matchAll(new RegExp(`data-${attr}="([^"]+)"`, "g"))].map(m => m[1]);
  expect(keys("case")).toEqual(result.transitions.map(t => t.ocid));
  expect(keys("review")).toEqual(result.refresh.reviewQueue);
  const first = html.split("</article>")[0];
  expect(first.match(/<li>/g)).toHaveLength(6);
  for (const label of ["Exceeds 1,000", "Cancelled", "Absent", "404", "48 hours", "30 days"]) expect(first).toContain(label);
  for (const count of [5, 3, 12, 10]) expect(first).toContain(`class="score">${count}<`);
  expect(html).toContain("8 of 8");
  expect(html).toContain("5 of 5");
  expect(html).toContain("520 to 4,800");
  expect(html).toContain("29 indexed processes plus 1 missing");
});

it("keeps original denomination, unknown values and UTC deadlines separate", () => {
  expect(html).toContain("GBP 1,425.25");
  expect(html).toContain("USD 650.00");
  expect(html).toContain("EUR 725.50");
  expect(html).toContain("Not stated");
  expect(html).toContain("28 Sep 11:00");
  expect(html).not.toContain("420000");
  expect(html).toMatch(/not a fee, budget or expected income/);
});

it("escapes metadata and rejects incomplete rows or contradictory totals", () => {
  const sample = replay();
  sample.sourceFingerprint = `</code><script>"&'</script>`;
  expect(reviewHtml(sample)).toContain("&lt;/code&gt;&lt;script&gt;&quot;&amp;&#39;&lt;/script&gt;");
  sample.refresh.decisions[0].facts = null;
  expect(() => reviewHtml(sample)).toThrow(/Incomplete/);
  const inconsistent = replay();
  inconsistent.refresh.totals.hold++;
  expect(() => reviewHtml(inconsistent)).toThrow(/inventory/);
  const partial = replay();
  partial.refresh.decisions.pop();
  expect(() => reviewHtml(partial)).toThrow(/inventory/);
  const swapped = replay();
  swapped.transitions.reverse();
  expect(() => reviewHtml(swapped)).toThrow(/inventory/);
});
