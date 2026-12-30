/** What the second look at O3 found (HANDOFF 39.14): files that were accepted, taken, and could then never be finished, and one refused without need. */
import { afterEach, expect, it, vi } from "vitest";
import { runStage } from "../economy/isolate.js";
import { cleanShopOrders, SHOP_AGAIN, shopInput } from "../economy/shop-orders.js";
import { auditShopOrders } from "../economy/shop-verify.js";
import { minutesFor } from "../economy/work/judge.js";
import { ad, world } from "./work-round-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let w: Awaited<ReturnType<typeof world>> | undefined;
afterEach(async () => { await w?.close(); w = undefined; });

const head = "order_id,order_date,sku,units,unit_price\n", kes = SHOP_AGAIN.replace("currency=none", "currency=KES");
const quotedCr = shopInput('o,d,s,n,u,p\n1,2026-03-11,A,"Blue\rmug",1,1\n', {
  delimiter: ",", dates: "unstated", decimal: "point", currency: null, columns: { order_id: "o", order_date: "d", sku: "s", description: "n", units: "u", unit_price: "p" },
});

it.each([
  ["a lone CR inside quotes is white space", quotedCr, "1,2026-03-11,A,Blue mug,1,1.00", ""],
  ["a time zone that does not exist sets the row aside", SHOP_AGAIN + head + "1,2026-03-11T00:00+0060,A,1,1\n2,2026-03-11T00:00-24:00,A,1,1\n3,2026-03-11T00:00-23:59,A,1,1\n", "3,2026-03-11,A,1,1.00", "order_date: 2026-03-11T00:00+0060"],
  ["a mark that joins the capital", SHOP_AGAIN + head + "i\u03071,2026-03-11,ki\u0307t,1,1\n\u01301,2026-03-11,K\u0130T,1,1\n", "\u01301,2026-03-11,K\u0130T,1,1.00", "same_after_normalization"],
  ["a letter that only looks like a currency's", kes + head + "1,2026-03-11,A,1,\u017fh1\n2,2026-03-11,A,1,sh1\n", "2,2026-03-11,A,1,1.00", "unit_price: \u017fh1"],
])("a taken file is also finished: %s", async (_name, input, kept, aside) => {
  const made = JSON.parse(runStage(cleanShopOrders, input));
  expect(made.cleaned.trimEnd().split("\r\n").slice(1)).toEqual([kept]);
  expect(made.exceptions).toContain(aside);
  w = await world();
  w.page.ads = [ad(1, { input })];
  const result = await w.round();
  expect(result.round.taken).toHaveLength(1);
  expect(result.execution).toMatchObject({ verified: 1, failed: 0, interrupted: 0 });
});

it("a file whose result is too large to be checked again is refused before it is taken", async () => {
  const input = (rows: number) => SHOP_AGAIN + "order_id,order_date,sku,units,unit_price,region\n" +
    Array.from({ length: rows }, (_, i) => `1,${i ? "" : "1900-1-1"},${i.toString(36)},1,0,${i ? "" : "😀".repeat(80)}\n`).join("");
  expect(minutesFor(input(475))).toBeNull();
  const last = input(474), files = JSON.parse(cleanShopOrders(last));
  expect(JSON.parse(auditShopOrders(JSON.stringify({ source: last, files, second: files.cleaned })))).toMatchObject({ kept: 474 });
  w = await world();
  w.page.ads = [ad(1, { input: input(475) }), ad(2, { input: last })];
  const result = await w.round();
  expect(result.round.taken).toHaveLength(1);
  expect(result.execution).toMatchObject({ verified: 1, failed: 0, interrupted: 0 });
});

it("a cell is measured in characters: 1,001 of two halves set one row aside, 2,001 refuse the file", () => {
  const source = (n: number) => SHOP_AGAIN + `order_id,order_date,description,units,unit_price\n1,2026-03-11,${"😀".repeat(n)},1,1\n2,2026-03-11,"${"😀".repeat(200)}",1,1\n`;
  for (const n of [1001, 2000]) {
    const files = JSON.parse(cleanShopOrders(source(n)));
    expect(JSON.parse(auditShopOrders(JSON.stringify({ source: source(n), files, second: files.cleaned })))).toMatchObject({ kept: 1, invalid: 1 });
  }
  expect(() => cleanShopOrders(source(2001))).toThrow("Invalid order file.");
});

it("outside quotes a lone CR refuses the file in both programs", () => {
  const files = JSON.parse(cleanShopOrders(SHOP_AGAIN + head + "1,2026-03-11,A,1,1"));
  for (const end of ["\r", "\r2,2026-03-11,A,1,1\n"]) {
    const source = SHOP_AGAIN + head + "1,2026-03-11,A,1,1" + end;
    expect(() => cleanShopOrders(source)).toThrow("Invalid order file.");
    expect(() => auditShopOrders(JSON.stringify({ source, files, second: files.cleaned }))).toThrow();
  }
});
