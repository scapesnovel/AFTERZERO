import { it, expect } from "vitest";
import { cleanOrders, type Candidate } from "../economy/cleanup.js";
import { ORACLE, syntheticOrders } from "../economy/orders.js";
import { runStage } from "../economy/isolate.js";

const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region";
const plain = "ORD-000001,1,2024-02-29,PAD-123,Paper pad,2,1345.90,North";
const messy = ' ord-000001 ,01,29 FEB 2024,pad-123," Paper\r\n pad ",002,"$1,345.9", NORTH ';
function clean(...records: string[]): Candidate {
  return JSON.parse(cleanOrders([header, ...records].join("\n")));
}

it("canonicalizes quoted fields and retains separate lines on the same order", () => {
  const other = plain.replace(",1,", ",2,").replace("Paper pad", '"Pocket, ""A6"""');
  const result = clean(messy, other, plain, messy);
  expect(result.cleaned).toBe([header, plain, other, ""].join("\r\n"));
  expect(result.accounting.split("\r\n").slice(1, -1)).toEqual([
    "1,ORD-000001:1,kept,1,1,1,3,order_id|line_no|order_date|sku|description|units|unit_price_usd|region,first_agreement",
    "2,ORD-000001:2,kept,2,2,2,1,,unique",
    "3,ORD-000001:1,duplicate,1,1,1,3,,same_after_normalization",
    "4,ORD-000001:1,duplicate,1,1,1,3,order_id|line_no|order_date|sku|description|units|unit_price_usd|region,same_fields",
  ]);
  expect(result.exceptions).toContain("same_fields,,,See kept source");
});

it.each(["1345.91", "0.00", "USD 25", '"999,999.99"'])("withholds even the first and its repeats on disagreement: %s", price => {
  const result = clean(plain, messy, plain.replace("1345.90", price));
  expect(result.cleaned).toBe(header + "\r\n");
  expect(result.accounting.match(/,conflict,,,1,3,/g)).toHaveLength(3);
  expect(result.exceptions.match(/value_disagreement,unit_price_usd,/g)).toHaveLength(3);
});

it.each(["2023-02-29", "2100-02-29", "2024-02-31", "2024-00-15", "29 Foo 2024", "03/04/2024", "2024-2-2"])(
  "never rolls dates or guesses formats: %s", value => {
    const result = clean(plain.replace("2024-02-29", value), plain);
    expect(result.exceptions.match(/invalid_member,order_date,/g)).toHaveLength(2);
    expect(result.cleaned).toBe(header + "\r\n");
  });

it.each(["-1", "+1", "01", "1.000", "1.", "1e3", "", "$ 10", "1000000", '"1,00"', '"0,000"'])(
  "never guesses or rounds a price: %s", amount => {
    expect(clean(plain.replace("1345.90", amount)).exceptions).toContain("invalid_fields,unit_price_usd");
  });

it("keeps zero prices, a century leap day and all allowed precision without floating point", () => {
  const row = plain.replace("2024-02-29", "29 feb 2000").replace("1345.90", "$0");
  expect(clean(row).cleaned).toContain("2000-02-29,PAD-123,Paper pad,2,0.00,North");
});

it.each(["=1+3", " @test", "+1", " -2", " ", "X".repeat(81)])("never emits unsafe or invalid titles: %s", title => {
  const result = clean(plain.replace("Paper pad", title));
  expect(result.cleaned).toBe(header + "\r\n");
  expect(result.exceptions).toContain("invalid_fields,description,description: ");
});

it("leaves unreadable keys separate and puts all held groups ahead of linked duplicates", () => {
  const invalid = plain.replace("ORD-000001", "");
  const row = plain.replace(",1,", ",2,");
  const result = clean(plain, invalid, invalid, plain, row, row.replace("North", "East"));
  expect(result.cleaned).toBe(header + "\r\n" + plain + "\r\n");
  expect(result.accounting.match(/,,invalid,,,\d,1,,/g)).toHaveLength(2);
  expect(result.exceptions.split("\r\n").slice(1, -1).map(x => x.split(",")[0])).toEqual(["5", "6", "2", "3", "4"]);
});

it.each(["", plain + ",", "\n" + plain, plain + "\n\n", "\r", "a,b", plain + "\r", plain + '"',
  plain + "\t", plain + "☃", '"' + plain, '"id"xy' + plain, plain.replace("Paper pad", "x".repeat(129)),
  (plain + "\n").repeat(1001), "z".repeat(163_841)])("refuses broken or oversized batches %#", row => {
  expect(() => clean(row)).toThrow("Invalid order CSV.");
});

it("requires the exact source header", () => {
  expect(() => cleanOrders("other\n" + plain)).toThrow();
});

it("accounts for every source ordinal and reproduces the same clean CSV in actual isolated stages", () => {
  const first = runStage(cleanOrders, syntheticOrders());
  expect(first).toBe(cleanOrders(syntheticOrders()));
  const result: Candidate = JSON.parse(first);
  const rows = result.accounting.split("\r\n").slice(1, -1);
  expect(rows.map(line => Number(line.split(",")[0]))).toEqual(Array.from({ length: 1000 }, (_, i) => i + 1));
  expect(rows.filter(line => line.includes(",kept,"))).toHaveLength(ORACLE.kept);
  expect(rows.filter(line => line.includes(",conflict,"))).toHaveLength(ORACLE.conflicts);
  expect(rows.filter(line => line.includes(",invalid,"))).toHaveLength(ORACLE.invalid);
  expect(rows.filter(line => line.includes(",duplicate,"))).toHaveLength(ORACLE.duplicates);
  expect(JSON.parse(runStage(cleanOrders, result.cleaned)).cleaned).toBe(result.cleaned);
});
