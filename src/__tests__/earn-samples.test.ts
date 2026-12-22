import { expect, it, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { syntheticBrief } from "../economy/earn/brief.js";
import { transformShop } from "../economy/earn/work.js";
import { sampleBundle, checkSamples } from "../economy/earn/samples.js";
import * as stages from "../economy/isolate.js";

afterEach(() => { vi.restoreAllMocks(); });

it("uses fresh source data and three bounded stages with deterministic results", () => {
  const monitor = vi.spyOn(stages, "runStage");
  const a = sampleBundle();
  expect(monitor).toHaveBeenCalledTimes(3);
  expect(a.verified).toBe(6);
  expect(a.source).toEqual(syntheticBrief());
  expect(a.kind).toBe("synthetic-review-only");
  for (const [file, content] of Object.entries(a.files)) {
    expect(createHash("sha256").update(content).digest("hex")).toBe(a.sha256[file]);
  }
  expect(JSON.stringify(sampleBundle())).toEqual(JSON.stringify(a));
  a.source.stock.pop();
  expect(syntheticBrief().stock).toHaveLength(9);
});

it("reconciles prices, quantities and all monthly activity including refunds and empty months", () => {
  const { files } = sampleBundle();
  expect(JSON.parse(files["catalog.json"]).items).toHaveLength(9);
  expect(files["comparison.csv"]).toContain("MF10,1600,,,removed\r\n");
  expect(files["comparison.csv"]).toContain("MF07,999,1195,196,up");
  expect(files["inventory.csv"]).toContain("MF01,8,8,0,12,reorder");
  expect(files["inventory.csv"]).toContain("MF02,-1,6,1,0,shortage");
  const months = files["monthly.csv"].trim().split("\r\n").slice(1).map(row => row.split(","));
  expect(months.map(row => Number(row[4]))).toEqual([7300, 0, -1150, 7325]);
  expect(months.map(row => row[5])).toEqual(["", "-7300", "-1150", "8475"]);
  expect(months[1][6]).toBe("empty");
  expect(months.reduce((sum, r) => sum + Number(r[1]), 0)).toBe(10);
});

it("distinguishes retries from conflicts, and never dispatches", () => {
  const { files } = sampleBundle();
  expect(files["routing.csv"].match(/T02,retry,,,2/g)).toHaveLength(2);
  expect(files["routing.csv"].match(/T03,conflict,review,,/g)).toHaveLength(2);
  expect(files["routing.csv"].match(/,route,/g)).toHaveLength(6);
  expect(files["routing.csv"].match(/,manual,/g)).toHaveLength(2);
});

it("transforms changed records rather than returning a constant result; never certifies that copy", () => {
  const brief = syntheticBrief();
  brief.catalogTsv = brief.catalogTsv.replace("12.00", "13.25");
  brief.stock[0][1]++;
  brief.tickets.push(["T01", "shipping", false]);
  const data = JSON.parse(transformShop(JSON.stringify(brief)));
  expect(data["comparison.csv"]).toContain("MF01,1000,1325,325,up");
  expect(data["monthly.csv"]).toContain("2026-01,3,9000,1325,7675");
  expect(data["inventory.csv"]).toContain("MF01,9,9,0,0,covered");
  expect(data["routing.csv"]).toContain("1,T01,conflict,review");
  expect(() => checkSamples(JSON.stringify({ ...sampleBundle().files, ...data }))).toThrow(/no review bundle/);
});

it("preserves catalog text but not active markup or resources", () => {
  const html = sampleBundle().files["catalog.html"];
  expect(html).toContain("Café journal");
  expect(html).toContain("&lt; 1 mm");
  expect(html).toContain("4&quot; wide");
  expect(html).toContain("Margin &amp; Fold");
  expect(html.match(/<li>/g)).toHaveLength(9);
  expect(html).toContain("default-src 'none'");
  expect(html).not.toMatch(/<script|<form|<iframe|<img|href=|src=|url\(|@import|https?:/i);
});

it("rejects silent corruption in every file, unreviewed styles, extra, missing or duplicate files", () => {
  const { files } = sampleBundle();
  for (const [file, before, after] of [
    ["catalog.json", "1850", "1800"], ["comparison.csv", "added", "removed"],
    ["inventory.csv", "-1,6", "0,6"], ["monthly.csv", "7300", "7200"],
    ["routing.csv", "retry,,,2", "retry,,,3"], ["catalog.html", "Field notes", "Bad"],
    ["catalog.html", "5vh", "9vh"], ["catalog.html", "</footer>", "</footer><script></script>"],
  ]) {
    const changed = files[file].replace(before, after);
    expect(changed).not.toBe(files[file]);
    expect(() => checkSamples(JSON.stringify({ ...files, [file]: changed }))).toThrow(/no review bundle/);
  }
  const text = JSON.stringify(files);
  for (const malformed of [text.slice(0, -1), "null", "x".repeat(32769), "{}", JSON.stringify({ ...files, extra: "x" }),
    JSON.stringify({ ...files, "catalog.json": undefined }), '{"catalog.json":"bad",' + text.slice(1)]) {
    expect(() => checkSamples(malformed)).toThrow(/no review bundle/);
  }
});

it.each([1, 2, 3])("fails closed if stage %i returns an invalid result", position => {
  const original = stages.runStage;
  let i = 0;
  vi.spyOn(stages, "runStage").mockImplementation((fn, data) => ++i === position ? "truncated" : original(fn, data));
  expect(() => sampleBundle()).toThrow(/sample stage|no review bundle/);
});
