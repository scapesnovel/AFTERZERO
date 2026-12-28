/** The package that goes back to a customer (E4e.2): written out by hand once, then the largest one, the same bytes again and nothing in it that is
 * not the customer's or fixed. */
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { expect, it } from "vitest";
import { cleanOrders } from "../economy/cleanup.js";
import { buildReview, MAX_PACKAGE_BYTES, storedZip } from "../economy/package.js";
import { verifyCleanup } from "../economy/verify.js";
import { adSha256, packageOf } from "../economy/work/delivery.js";
import { PACKAGE_BYTES } from "../economy/work/delivery-records.js";
import { sha256 } from "../economy/work/store.js";
import { order } from "./work-source-server.js";

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
/** Another reader: from the end back to the list of files, and every checksum counted again. */
function unpacked(archive: Buffer): Record<string, string> {
  const end = archive.length - 22, files: Record<string, string> = {};
  expect(archive.readUInt32LE(end)).toBe(0x06054b50);
  let at = archive.readUInt32LE(end + 16);
  for (let n = archive.readUInt16LE(end + 10); n > 0; n--) {
    expect(archive.readUInt32LE(at)).toBe(0x02014b50);
    const names = archive.readUInt16LE(at + 28), bytes = archive.readUInt32LE(at + 24), local = archive.readUInt32LE(at + 42), start = local + 30 + archive.readUInt16LE(local + 26);
    const data = archive.subarray(start, start + bytes); expect(crc32(data)).toBe(archive.readUInt32LE(at + 16));
    files[archive.toString("ascii", at + 46, at + 46 + names)] = data.toString("utf8"); at += 46 + names;
  }
  expect(at).toBe(end); return files;
}
const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const resultOf = (source: string) => { const candidate = JSON.parse(cleanOrders(source)); return JSON.stringify({ source, candidate, evidence: verifyCleanup(source, candidate, sha256(["work-input-1", source])) }); };

// Seven rows by hand: two orders, one repeat, one contradiction of two rows, one dash for a blank.
const source = header + [
  "ORD-000001,1,2024-02-29,PAD-123,Paper pad,120,1.50,North", "ord-000001,2,29 Feb 2024,pad-124, Pencil  box ,3,$2.05,north", "ORD-000002,1,2024-03-01,PAD-123,Paper pad,999,999.99,South",
  "ORD-000001,1,2024-02-29,PAD-123,Paper pad,120,1.50,North", "ORD-000003,1,2024-03-01,PAD-123,Paper pad,1,1.50,East", "ORD-000003,1,2024-03-01,PAD-123,Paper pad,2,1.50,East",
  "ORD-000004,1,2024-03-01,PAD-123,-,1,1.50,West",
].join("\r\n") + "\r\n";
const cleaned = header + "ORD-000001,1,2024-02-29,PAD-123,Paper pad,120,1.50,North\r\nORD-000001,2,2024-02-29,PAD-124,Pencil box,3,2.05,North\r\nORD-000002,1,2024-03-01,PAD-123,Paper pad,999,999.99,South\r\n";
const top = `PRETEND JOB. There is no customer, and nothing was earned.

AFTERZERO cleaned your order file. AFTERZERO is an autonomous program. No person
did this work or looked at it. A second program, written separately, checked
every row and every total below against your file.

YOUR FILE
  rows                                             7
  SHA-256 ${sha(source)}

cleaned.csv: the rows to use
  rows                                             3
  orders                                           2
  units                                        1,122
  units times price, USD                  999,176.16

exceptions.csv: the rows set aside, none of them is in cleaned.csv
  contradict another row                           2
  have a field that cannot be read                 1
  repeat a row that was kept                       1

accounting.csv: what became of each row of your file, in its order
`; // 120 x 1.50 + 3 x 2.05 + 999 x 999.99 = 180.00 + 6.15 + 998,990.01

it("holds the three outputs, the numbers of the separate check and one list of digests", () => {
  const made = packageOf(resultOf(source), "synthetic"), files = unpacked(made.archive);
  expect(Object.keys(files)).toEqual(["README.txt", "cleaned.csv", "exceptions.csv", "accounting.csv", "SHA256SUMS"]);
  expect(files["README.txt"].startsWith(top), files["README.txt"].slice(0, top.length + 40)).toBe(true); expect(files["cleaned.csv"]).toBe(cleaned);
  expect(files["exceptions.csv"].split("\r\n")).toHaveLength(6); expect(files["exceptions.csv"]).toContain("description: -"); expect(files["accounting.csv"].split("\r\n")).toHaveLength(9);
  const { SHA256SUMS, ...others } = files; expect(SHA256SUMS).toBe(Object.entries(others).map(([name, text]) => `${sha(text)}  ${name}\n`).join(""));
  expect(made).toMatchObject({ sha256: sha(made.archive), bytes: made.archive.length });
  expect(files["README.txt"]).toMatch(/^[\n -~]+$/); for (const each of files["README.txt"].split("\n")) expect(each.length, each).toBeLessThanOrEqual(82);
});
it("calls a pretend job pretend, and says in every package that no person did it", () => {
  const real = unpacked(packageOf(resultOf(source), "real").archive)["README.txt"];
  expect(real.startsWith("AFTERZERO cleaned your order file. AFTERZERO is an autonomous program. No person\ndid this work")).toBe(true); expect(real).not.toMatch(/pretend/i);
});
it("makes the same bytes again and has nothing else in it", () => {
  const result = resultOf(source), first = packageOf(result, "synthetic"); expect(packageOf(result, "synthetic").archive.equals(first.archive)).toBe(true);
  const text = first.archive.toString("latin1"); // Every line of it is a row of the outputs, fixed, or one of the numbers above.
  expect(text).not.toMatch(/\/(home|tmp|root|work|etc)\/|private|registry|0x[0-9a-f]{40}|BEGIN|token|o0001|r0000/i); expect(text).not.toContain(process.env.HOME ?? "/nowhere");
});
it("takes the largest result there can be, and one byte more than its own limit not", () => {
  const evidence = verifyCleanup(source, JSON.parse(cleanOrders(source)), sha256(["work-input-1", source])), most = "x".repeat(200_000);
  const made = packageOf(JSON.stringify({ source: "y".repeat(163_840), candidate: { cleaned: most, accounting: most, exceptions: most }, evidence }), "synthetic");
  expect(made.bytes).toBeGreaterThan(MAX_PACKAGE_BYTES); expect(made.bytes).toBeLessThan(PACKAGE_BYTES);
  const empty = storedZip({ "a.txt": "" }, PACKAGE_BYTES).length; expect(storedZip({ "a.txt": "x".repeat(PACKAGE_BYTES - empty) }, PACKAGE_BYTES)).toHaveLength(PACKAGE_BYTES);
  expect(() => storedZip({ "a.txt": "x".repeat(PACKAGE_BYTES - empty + 1) }, PACKAGE_BYTES)).toThrow();
});
it("leaves the trial's archive and its smaller limit as they were", () => {
  expect(buildReview().archive.length).toBeLessThan(MAX_PACKAGE_BYTES); const empty = storedZip({ "a.txt": "" }).length;
  expect(storedZip({ "a.txt": "x".repeat(MAX_PACKAGE_BYTES - empty) })).toHaveLength(MAX_PACKAGE_BYTES); expect(() => storedZip({ "a.txt": "x".repeat(MAX_PACKAGE_BYTES - empty + 1) })).toThrow();
});
it("tells two ads apart by any field, in whatever order the fields come", () => {
  const ad = order(), other: Record<keyof typeof ad, unknown> = { kind: "x", title: "x", task: "x", input: null, terms: "x", status: "closed", currency: "EUR", priceCents: 1, due: "2026-12-29T10:00Z", rights: null, ai: null,
    access: null, payout: null, reserved: false, upfrontCents: 1, depositCents: 1, feeBps: 1, feesCents: 1, minimumCents: 1, delayMinutes: 1 };
  expect(Object.keys(other).sort()).toEqual(Object.keys(ad).sort()); const seen = new Set([adSha256(ad)]);
  for (const [name, value] of Object.entries(other)) seen.add(adSha256({ ...ad, [name]: value })); expect(seen.size).toBe(Object.keys(ad).length + 1);
  expect(adSha256(Object.fromEntries(Object.entries(ad).reverse()) as unknown as typeof ad)).toBe(adSha256(ad));
});
