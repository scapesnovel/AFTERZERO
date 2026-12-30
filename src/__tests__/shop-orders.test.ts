/** Order files as shops have them (O3). The tool and its checker were written by two authors from one plan (HANDOFF.md §5). Here they meet: 40 files written out by hand by the second author,
 * thousands of random ones, files in the form the shops export, and results that were changed afterwards. */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { Candidate } from "../economy/cleanup.js";
import { cleanShopOrders, SHOP_AGAIN, ShopFileError, shopInput, type ShopChoice } from "../economy/shop-orders.js";
import { auditShopOrders } from "../economy/shop-verify.js";
import { verifyCleanup } from "../economy/verify.js";
import { runStage } from "../economy/isolate.js";
import { minutesFor } from "../economy/work/judge.js";
import { sha256 } from "../economy/work/store.js";
import { shopFile } from "./shop-random.js";

const clean = (source: string): Candidate => JSON.parse(cleanShopOrders(source));
const audit = (source: string, files: Candidate, second = files.cleaned) => JSON.parse(auditShopOrders(JSON.stringify({ source, files, second })));
const rows = (text: string) => text.trimEnd().split("\r\n").slice(1);
const choice = (columns: ShopChoice["columns"], change: Partial<ShopChoice> = {}): ShopChoice => ({ delimiter: ",", dates: "unstated", decimal: "point", currency: null, columns, ...change });

describe("both programs", () => {
  const cases: { name: string; source: string; refused?: true; cleaned: string; exceptions: string; accounting: string }[] = JSON.parse(fs.readFileSync(new URL("./shop-cases.json", import.meta.url), "utf8"));
  it.each(cases.map(each => [each.name, each] as const))("agree with the hand: %s", (_name, { source, refused, cleaned, exceptions, accounting }) => {
    if (refused) { expect(() => cleanShopOrders(source)).toThrow("Invalid order file."); expect(minutesFor(source)).toBeNull(); return; }
    const made = clean(source); expect(made).toEqual({ cleaned, exceptions, accounting }); audit(source, made);
  });
  it("agree on 4,000 random files, and a second cleaning changes nothing", () => {
    const seen = { kept: 0, duplicates: 0, conflicts: 0, invalid: 0 };
    for (let n = 0; n < 4_000; n++) {
      const source = shopFile(n), made = clean(source), evidence = audit(source, made);
      for (const name of Object.keys(seen) as (keyof typeof seen)[]) seen[name] += evidence[name];
      if (evidence.kept) expect(clean(SHOP_AGAIN + made.cleaned).cleaned, `file ${n}`).toBe(made.cleaned);
      for (const cell of (made.cleaned + made.exceptions + made.accounting).split(/"?(?:,|\r\n)"?/)) expect(cell, `file ${n}`).not.toMatch(/^\s*[=+@＝＋＠]/);
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(500);
  }, 60_000);
  it("differ as soon as one character of a result is changed", () => {
    let tried = 0;
    for (let n = 0; n < 60; n++) {
      const source = shopFile(n), made = clean(source);
      for (const name of ["cleaned", "exceptions", "accounting"] as const) for (let at = n % 7; at < made[name].length; at += 41) {
        const text = made[name], other = text[at] === "1" ? "2" : "1", wrong = { ...made, [name]: text.slice(0, at) + other + text.slice(at + 1) };
        expect(() => audit(source, wrong), `file ${n}, ${name} at ${at}`).toThrow(); tried++;
      }
    }
    expect(tried).toBeGreaterThan(500);
  });
});

/** Shopify's own column names. The customer's details in it are made up, and none may get past his choice. */
const SHOPIFY = `Name,Email,Financial Status,Paid at,Fulfillment Status,Currency,Subtotal,Shipping,Taxes,Total,Created at,Lineitem quantity,Lineitem name,Lineitem price,Lineitem compare at price,Lineitem sku,Billing Name,Billing Phone,Shipping City,Notes,Id
#1001,amina@example.com,paid,2026-03-11 14:22:05 +0300,fulfilled,KES,3700.00,0.00,0.00,3700.00,2026-03-11 14:20:44 +0300,1,Blue mug - Large,1200.00,,TSHIRT-BLK-M,Amina Example,+254700000000,Nairobi,"Call first, please",5501
#1001,amina@example.com,,,,,,,,,,2,Kikoi scarf,1250.00,,KIKOI-01,,,,,
#1002,brian@example.com,paid,2026-03-12 09:01:00 +0300,fulfilled,KES,800.00,0.00,0.00,800.00,2026-03-12 09:00:12 +0300,1,Café crème beans,800.00,,,Brian Example,,Mombasa,,5502
`;
const SHOPIFY_COLUMNS = { order_id: "Name", order_date: "Created at", sku: "Lineitem sku", description: "Lineitem name", units: "Lineitem quantity", unit_price: "Lineitem price", region: "Shipping City" };

describe("files as shops export them", () => {
  it("Shopify: several items in one order, with the order's fields only on its first row", () => {
    const source = shopInput(SHOPIFY, choice(SHOPIFY_COLUMNS, { currency: "KES" })), made = clean(source);
    expect(source).not.toMatch(/example|2547|Call first|5501/i);
    expect(made.cleaned).toBe(["order_id,order_date,sku,description,units,unit_price,region", "#1001,2026-03-11,TSHIRT-BLK-M,Blue mug - Large,1,1200.00,Nairobi", "#1001,2026-03-11,KIKOI-01,Kikoi scarf,2,1250.00,Nairobi",
      "#1002,2026-03-12,,Café crème beans,1,800.00,Mombasa", ""].join("\r\n"));
    expect(audit(source, made)).toMatchObject({ records: 3, kept: 3, orders: 2, units: 4, valueCents: 450_000, conflicts: 0, invalid: 0, duplicates: 0 });
  });
  it("Shopify, exported twice into one file: each repeat is set aside and marked to be checked", () => {
    const source = shopInput(SHOPIFY + SHOPIFY.slice(SHOPIFY.indexOf("\n") + 1), choice(SHOPIFY_COLUMNS, { currency: "KES" })), made = clean(source);
    expect(audit(source, made)).toMatchObject({ kept: 3, duplicates: 3, conflicts: 0, invalid: 0 });
    for (const row of rows(made.exceptions)) expect(row).toContain('"See kept source; no line numbers, so check the order did not hold it twice"');
  });
  it("WooCommerce, one row for each item: a day-first date and semicolons", () => {
    const file = "\ufeffOrder Number;Order Status;Order Date;Item Name;SKU;Quantity;Item Cost\r\n5120;completed;03/11/2026 10:15;Kitenge apron;APR-9;1;1.450,00\r\n5120;completed;03/11/2026 10:15;Oven glove;GLV-2;2;300,00\r\n;;;;;;\r\n\r\n";
    const columns = { order_id: "Order Number", order_date: "Order Date", sku: "SKU", description: "Item Name", units: "Quantity", unit_price: "Item Cost" };
    const read = (dates: ShopChoice["dates"]) => clean(shopInput(file, choice(columns, { delimiter: ";", decimal: "comma", dates })));
    expect(rows(read("dmy").cleaned)).toEqual(["5120,2026-11-03,APR-9,Kitenge apron,1,1450.00", "5120,2026-11-03,GLV-2,Oven glove,2,300.00"]);
    expect(rows(read("mdy").cleaned)[0]).toBe("5120,2026-03-11,APR-9,Kitenge apron,1,1450.00");
    const unsaid = read("unstated"); expect(rows(unsaid.cleaned)).toEqual([]); expect(rows(unsaid.exceptions)[0]).toContain("order_date: 03/11/2026 10:15 [day or month first?]");
  });
  it("Amazon: tabs, small letters and its own order numbers", () => {
    const file = "order-id\torder-item-id\tpurchase-date\tbuyer-name\tsku\tproduct-name\tquantity-purchased\titem-price\n123-1234567-1234567\t9\t2026-03-11T08:01:02+00:00\tA Buyer\tHB-5\t5\" pot\t1\t12.5\n";
    const made = clean(shopInput(file, choice({ order_id: "order-id", order_date: "purchase-date", sku: "sku", description: "product-name", units: "quantity-purchased", unit_price: "item-price" }, { delimiter: "\t", currency: "USD" })));
    expect(rows(made.cleaned)).toEqual(['123-1234567-1234567,2026-03-11,HB-5,"5"" pot",1,12.50']);
  });
  it("made by hand: signs, a total at the end and a line in capitals", () => {
    const file = "Order,Date,Item,Qty,Price,Town\n1,11 Mar 2026,Soap,2,\"KSh 1,200/-\",nairobi\n2,\"March 12, 2026\",Mug,1,350/=,Thika\nTOTAL,,,3,2750,\n";
    const source = shopInput(file, choice({ order_id: "Order", order_date: "Date", description: "Item", units: "Qty", unit_price: "Price", region: "Town" }, { currency: "KES" })), made = clean(source);
    expect(rows(made.cleaned)).toEqual(["1,2026-03-11,Soap,2,1200.00,nairobi", "2,2026-03-12,Mug,1,350.00,Thika"]); expect(audit(source, made)).toMatchObject({ invalid: 1, valueCents: 275_000 });
  });
});

describe("the customer's file and his choice", () => {
  const columns = { order_id: "o", order_date: "d", sku: "s", units: "u", unit_price: "p" }, head = "o,d,s,u,p\n", row = "1,2026-03-11,a1,1,5\n";
  it.each<[string, string, Partial<ShopChoice>, string]>([
    ["no column of that name", head + row, { columns: { ...columns, region: "town" } }, 'There is no column "town".'], ["a name that stands there twice", "o,d,s,u,p,p\n" + row, {}, 'There are two columns "p".'],
    ["one column for two things", head + row, { columns: { ...columns, region: "s" } }, "One column is named for two things."], ["no price", head + row, { columns: { order_id: "o", order_date: "d", sku: "s", units: "u" } }, "It needs a column each"],
    ["a short row", head + "1,2,3\n", {}, "Row 1 has 3 cells, the header has 5."], ["an open quote", head + '1,"2\n', {}, "Row 1: a quote is opened and not closed."], ["text behind a quote", head + '1,"2"x,3,4,5\n', {}, "Row 1: there is text behind a closing quote."],
    ["no row", head + ",,,,\n\n", {}, "There is no row below the header."], ["1,001 rows", head + row.repeat(1001), {}, "It has 1001 rows. At most 1,000 fit."], ["nothing", "", {}, "There is no column"],
  ])("says what is wrong: %s", (_name, file, change, why) => {
    expect(() => shopInput(file, choice(columns, change))).toThrow(ShopFileError); expect(() => shopInput(file, choice(columns, change))).toThrow(why);
  });
  it("keeps the numbers of the rows, also behind an empty one", () => {
    const made = clean(shopInput(head + row + "\n" + "2,2026-03-11,b2,1,5\n", choice(columns))); expect(rows(made.accounting).map(each => each.split(",").slice(0, 3).join())).toEqual(["1,1:sku:A1,kept", "2,,invalid", "3,2:sku:B2,kept"]);
  });
  it("takes a full file in the real process, and refuses more than it can keep", () => {
    const many = (note: string, n = 1000) => shopInput("o,d,s,u,p,n\n" + Array.from({ length: n }, (_, i) => `${i + 1},2026-03-11,A-${i},1,5,${note}\n`).join(""), choice({ ...columns, description: "n" })), source = many("Café");
    expect(minutesFor(source)).toBe(21); const made: Candidate = JSON.parse(runStage(cleanShopOrders, source)); expect(verifyCleanup(source, made, sha256(["work-input-1", source]))).toMatchObject({ records: 1000, kept: 1000 });
    expect(() => verifyCleanup(source, { ...made, cleaned: made.cleaned.replace("5.00", "6.00") }, sha256(["work-input-1", source]))).toThrow("Work verification failed.");
    expect(() => cleanShopOrders(many("é".repeat(100)))).toThrow(); // 200,000 bytes in 100,000 characters.
    expect(() => cleanShopOrders(shopInput(head + "1,2026-03-11,a1,9999,999999999\n".repeat(20).replace(/^1/gm, () => String(++line)), choice(columns)))).toThrow();
  });
  let line = 0;
  it("leaves the older layout to the older tool", () => {
    const old = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\nORD-000001,1,2024-02-29,PAD-123,Paper pad,2,1.50,North\r\n";
    expect(minutesFor(old)).toBe(11); expect(minutesFor(old.replace("unit_price_usd", "unit_price"))).toBeNull(); expect(() => cleanShopOrders(old)).toThrow();
  });
});
