/** The order form (O1): its page, its check of a file, its room, its records and the customer's own page. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expect as tryFile } from "../economy/work/form/check.js";
import { connectionOf } from "../economy/work/form/doors.js";
import { doubtIn, exampleOf, FORM_SCRIPT, likelyColumns, lookAt } from "../economy/work/form/script.js";
import { ROOM, FormStore } from "../economy/work/form/store.js";
import { DAY_MS, TERMS } from "../economy/work/form/text.js";
import { StageAway } from "../economy/isolate.js";
import { shopInput } from "../economy/shop-orders.js";
import { CHOICE, fileOf, formWorld, inputOf, orderOf, pageOf, WALLET } from "./form-fixture.js";

/** The real tool once, and the same answer for every other file: these tests are about the form around it. */
const known = tryFile(inputOf(1), () => {});
let runs = 0, f: Awaited<ReturnType<typeof formWorld>>;
const quick = (_input: string, tool: () => void) => { tool(); runs++; return known; };
beforeEach(async () => { runs = 0; f = await formWorld(quick); });
afterEach(async () => { vi.restoreAllMocks(); await f.close(); });
const from = (n: number) => `203.0.113.${n}`;

it("shows the form with a sum in the agreed range and loads nothing from elsewhere", async () => {
  const answer = await f.get("/"), page = await answer.text(), cents = Number(/data-cents="(\d+)"/.exec(page)![1]);
  expect(answer.status).toBe(200); expect(cents).toBeGreaterThanOrEqual(451); expect(cents).toBeLessThanOrEqual(500);
  expect(page).toContain("Practice."); expect(page).toContain("<noscript>"); expect(page).not.toMatch(/https?:\/\/|style=|onclick|<script>/);
  expect(answer.headers.get("content-security-policy")).toContain("default-src 'none'"); expect(answer.headers.get("cache-control")).toBe("no-store"); expect(answer.headers.get("referrer-policy")).toBe("no-referrer");
  const terms = await (await f.get("/terms")).text();
  expect(TERMS).toHaveLength(9); for (const line of TERMS) expect(terms).toContain(line);
});
it("takes an order and shows it only under its own address", async () => {
  expect(await f.order(orderOf(1))).toEqual({ status: 201 });
  const page = await (await f.get(`/o/${pageOf(1)}`)).text();
  expect(page).toContain("waiting for its turn"); expect(page).toContain("$4.51");
  const other = await f.get(`/o/${pageOf(2)}`), nothing = await f.get("/nothing");
  expect([other.status, nothing.status]).toEqual([404, 404]); expect(await other.text()).toBe(await nothing.text());
});
it("keeps neither the address nor the connection as they are, in private files", async () => {
  await f.order(orderOf(1), "198.51.100.77");
  expect(fs.statSync(f.folder).mode & 0o777).toBe(0o700);
  for (const name of fs.readdirSync(f.folder)) { const file = path.join(f.folder, name); expect(fs.statSync(file).mode & 0o077).toBe(0); expect(fs.readFileSync(file, "latin1")).not.toMatch(new RegExp(`${pageOf(1)}|198\\.51\\.100\\.77`)); }
});
it("answers the same press again with the same order, also after a new start", async () => {
  await f.order(orderOf(1)); expect(await f.order(orderOf(1))).toEqual({ status: 200 });
  f.restart(); expect(await f.order(orderOf(1))).toEqual({ status: 200 }); expect(runs).toBe(1);
  expect((await f.order(orderOf(2, { page: pageOf(1) }))).status).toBe(409);
  expect(await f.order(orderOf(1, { page: pageOf(9), cents: 480 }))).toMatchObject({ status: 409, error: expect.stringContaining("ordered before") as string });
});
it.each([
  ["no agreement", { agreed: false }], ["a wallet that is none", { payer: "0x12" }], ["a sum below", { cents: 450 }], ["a sum above", { cents: 501 }], ["half a cent", { cents: 451.5 }],
  ["a short address", { page: "ab" }], ["one field more", { name: "x" }], ["no file", { input: null }],
])("refuses %s before the tool runs", async (_name, change) => { expect((await f.order(orderOf(1, change))).status).toBe(400); expect(runs).toBe(0); });
it("refuses what is no order at all", async () => {
  expect((await f.order("{")).status).toBe(400); expect((await f.order(orderOf(1), undefined, "text/plain")).status).toBe(415);
  expect((await f.order("x".repeat(241_001))).status).toBe(413);
  for (const [method, at] of [["PUT", "/order"], ["GET", "/order"], ["POST", "/"], ["DELETE", `/o/${pageOf(1)}`]]) expect((await fetch(f.customers.origin + at, { method })).status).toBe(405);
  for (const at of ["/v1/requests", "/v1/deliveries", "/o/", `/o/${pageOf(1)}?x=1`, "/form.db"]) expect((await f.get(at)).status).toBe(404);
  expect(f.failures()).toBe(0);
});
it("gives one wallet no sum twice, and names a free one", async () => {
  await f.order(orderOf(1));
  const second = await f.order(orderOf(2, { cents: 451 }));
  expect(second.status).toBe(409); expect(second.cents).toBeGreaterThan(451); expect(second.cents).toBeLessThanOrEqual(500);
  expect((await f.order(orderOf(2, { cents: 451, payer: `0x${"b2".repeat(20)}` }))).status).toBe(201);
  expect((await f.order(orderOf(3, { cents: second.cents }))).status).toBe(201);
});
it("takes three open orders of one connection and ten in all", async () => {
  for (const n of [1, 2, 3]) expect((await f.order(orderOf(n))).status).toBe(201);
  expect((await f.order(orderOf(4))).status).toBe(503);
  for (let n = 4; n <= ROOM.waiting; n++) expect((await f.order(orderOf(n), from(n))).status).toBe(201);
  expect(await f.order(orderOf(11), from(99))).toMatchObject({ status: 503, error: expect.stringContaining("full") as string }); expect(runs).toBe(10);
});
it("runs the tool six times for one connection in ten minutes", async () => {
  await f.close(); const { FileRefused } = await import("../economy/work/form/check.js");
  f = await formWorld((_input, tool) => { tool(); runs++; throw new FileRefused("No."); });
  for (let n = 1; n <= 6; n++) expect(await f.order(orderOf(n))).toEqual({ status: 422, error: "No." });
  expect((await f.order(orderOf(7))).status).toBe(429); expect((await f.order(orderOf(7), from(2))).status).toBe(422); expect(runs).toBe(7);
  const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 600_001); expect((await f.order(orderOf(7))).status).toBe(422);
});
it("says so when the tool could not run, and takes nothing", async () => {
  await f.close(); f = await formWorld(() => { throw new StageAway("away"); });
  expect((await f.order(orderOf(1))).status).toBe(503); expect((await f.get(`/o/${pageOf(1)}`)).status).toBe(404);
});
it("ends an order after 24 hours and deletes the file", async () => {
  await f.order(orderOf(1)); const now = Date.now(), at = vi.spyOn(Date, "now");
  at.mockReturnValue(now + DAY_MS - 61_000); expect(await (await f.get(`/o/${pageOf(1)}`)).text()).toContain("waiting");
  at.mockReturnValue(now + DAY_MS); const page = await (await f.get(`/o/${pageOf(1)}`)).text();
  expect(page).toContain("This order has ended"); expect(page).toContain("You owe nothing");
  expect(fs.readFileSync(path.join(f.folder, "form.db"), "latin1")).not.toContain("TEE-1");
  expect((await f.order(orderOf(2, { cents: 451 }))).status).toBe(201);
});
it("opens for one program only, and never a folder others can read", () => {
  expect(() => FormStore.open(f.folder)).toThrow("in use");
  const open = path.join(f.root, "open"); fs.mkdirSync(open, { mode: 0o755 }); fs.chmodSync(open, 0o755); expect(() => FormStore.open(open)).toThrow("not private");
});
it("knows a customer's connection by what the proxy added last", () => {
  const of = (forwarded: string | undefined, remoteAddress = "127.0.0.1") => connectionOf({ headers: { "x-forwarded-for": forwarded }, socket: { remoteAddress } } as unknown as http.IncomingMessage);
  expect(of("1.1.1.1, 203.0.113.5")).toBe("203.0.113.5"); expect(of(undefined, "::ffff:10.0.0.1")).toBe("10.0.0.1"); expect(of("nonsense")).toBe("127.0.0.1");
  expect(of("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2"); expect(of("2001:DB8:1:2::9")).toBe("2001:db8:1:2"); expect(of("2001:db8::9")).toBe("2001:db8:0:0"); expect(of("::1")).toBe("0:0:0:0");
});

it("finds the result with the real tool, and shows hostile cells as text", async () => {
  await f.close(); f = await formWorld();
  const input = shopInput(`Order,Date,Name,Qty,Price\n#1,2026-03-11,"<img src=x onerror=alert(1)>, ""a"" & b",1,9.50\n#1,2026-03-11,Mug,2,5\n#2,03/11/2026,Mug,1,5\n#1,2026-03-11,Mug,2,5\n`,
    { ...CHOICE, columns: { order_id: "Order", order_date: "Date", description: "Name", units: "Qty", unit_price: "Price" } });
  expect((await f.order(orderOf(1, { input }))).status).toBe(201);
  const found = tryFile(input, () => {}); expect(found.preview).toMatchObject({ rows: 4, kept: 2, duplicates: 1, conflicts: 0, invalid: 1 });
  expect(found.preview.first[1]).toEqual(["#1", "2026-03-11", '<img src=x onerror=alert(1)>, "a" & b', "1", "9.50"]);
  const { orderPage } = await import("../economy/work/form/pages.js"), page = orderPage({ state: "ready", cents: 499, payer: WALLET, dueMs: 0, preview: found.preview });
  expect(page).toContain("&lt;img src=x onerror=alert(1)&gt;, &quot;a&quot; &amp; b"); expect(page).not.toContain("<img"); expect(page).toContain("$4.99");
});
it("refuses a file the tool cannot use, with the reason", async () => {
  await f.close(); f = await formWorld();
  const refused = async (input: string) => { const answer = await f.order(orderOf(1, { input })); expect(answer.status).toBe(422); return answer.error; };
  expect(await refused(shopInput(fileOf(1).replace("2026-03-11", "03/11/2026"), CHOICE))).toContain("No row of this file");
  expect(await refused("order_id,x\n1,2\n")).toContain("not a file from this form");
  expect(await refused(inputOf(1).replace("unit_price", "email"))).toContain("cannot read this file");
  expect(await refused(`${inputOf(1)}\ud800`)).toContain("not a file from this form");
  expect((await f.order(orderOf(1))).status).toBe(201); expect(f.failures()).toBe(0);
});
it("a file of 1,000 rows passes, and the same result always has the same bytes", () => {
  const found = tryFile(inputOf(7, 1_000), () => {}); expect(found.preview.kept).toBe(1_000); expect(tryFile(inputOf(7, 1_000), () => {})).toEqual(found);
});

const shopify = ["Name", "Email", "Created at", "Lineitem quantity", "Lineitem name", "Lineitem price", "Lineitem sku", "Shipping City"];
it("reads the header of his file in the browser, with the sign it uses", () => {
  expect(lookAt(`\ufeff${shopify.join()}\r\n#1,a@example.com,"2026, March","1",a,2,b,c\r\n`)).toEqual({ delimiter: ",", names: shopify, rows: [["#1", "a@example.com", "2026, March", "1", "a", "2", "b", "c"], [""]] });
  expect(lookAt('Order;When;"Item, or ""thing""";Price\n1;2;3;4,5')).toMatchObject({ delimiter: ";", names: ["Order", "When", 'Item, or "thing"', "Price"] });
  expect(lookAt("a\tb\tc\td\n1\t2\t3\t4").delimiter).toBe("\t"); expect(lookAt("").names).toEqual([""]);
});
it("names a column for him only when its name leaves no doubt", () => {
  expect(likelyColumns(shopify)).toEqual({ order_id: "Name", order_date: "Created at", sku: "Lineitem sku", description: "Lineitem name", units: "Lineitem quantity", unit_price: "Lineitem price" });
  expect(likelyColumns(["Name", "Order", "Date created", "SKU", "sku", "Qty", "item-price"])).toEqual({ order_id: "Order", order_date: "Date created", units: "Qty" });
});
/** The three files of 39.16: the tool alone would give a sum that is not the customer's. */
it.each([
  ["Amazon's price of the whole row", "order-id\tpurchase-date\tsku\tproduct-name\tquantity-purchased\tcurrency\titem-price\n1\t2026-03-11\tHB-5\tPot\t2\tUSD\t25.00\n", { units: 4, unit_price: 6 }, "price of one piece"],
  ["WooCommerce's own report", "Date,Order #,Product(s),Items sold,N. Revenue\n2026-03-11,1501,\"1× Mug, 2× Kikoi\",3,24\n", { description: 2, units: 3, unit_price: 4 }, "\"N. Revenue\" looks like"],
  ["all products in one cell", "Date,Order,Items,Qty,Price\n2026-03-11,1,\"1 x Mug, 2 x Kikoi\",1,24\n", { description: 2, units: 3, unit_price: 4 }, "all products of an order in one cell"],
  ["two currencies", "Order,Date,Item,Qty,Price,Currency\n1,2026-03-11,Mug,1,10,USD\n2,2026-03-11,Mug,1,1300,KES\n", { description: 2, units: 3, unit_price: 4 }, "more than one currency"],
])("tells him before the order why it cannot take %s", (_name, file, columns, why) => { expect(doubtIn(lookAt(file), columns)).toContain(why); });
/** Both from the second look (39.17). */
it("stops a sum of the whole order that stands in each of its rows, with one piece in every row too", () => {
  const places = { order_id: 0, units: 2, unit_price: 3 }, file = (name: string, second: number) => lookAt(`Order,SKU,Qty,${name}\n1,A,1,24\n${second},B,1,24\n`);
  for (const name of ["Order Total", "order_total", "Total", "Subtotal"]) { expect(doubtIn(file(name, 1), places)).toContain("price of a whole order"); expect(doubtIn(file(name, 2), places)).toBeNull(); }
  for (const name of ["Line Total", "item-price", "Price"]) expect(doubtIn(file(name, 1), places)).toBeNull();
});
it("takes a measure at the start of a name for a name, and stops only at a second product", () => {
  const says = (cell: string) => doubtIn({ names: ["Item"], rows: [[cell]] }, { description: 0 });
  for (const cell of ["2×4 Timber", "2 × 4 timber", "2×4 timber, 3×5 nails", "2 x 4 timber, oiled", "1× Mug"]) expect(says(cell)).toBeNull();
  for (const cell of ["1× Mug, 2× Kikoi", "1×Mug;2×Kikoi", "1 x Mug, 2 x Kikoi"]) expect(says(cell)).toContain("all products of an order in one cell");
});
it("has no doubt about files that are right, and shows one row as a sum", () => {
  const amazon = lookAt("order-id\tcurrency\tquantity-purchased\titem-price\n1\tUSD\t1\t25.00\n2\tusd\t1\t5.00\n"); expect(doubtIn(amazon, { units: 2, unit_price: 3 })).toBeNull();
  expect(doubtIn(lookAt("Item,Qty,Price,Currency\n2 x 4 timber,2,5,\nMug,1,5,KES\n"), { description: 0, units: 1, unit_price: 2 })).toBeNull();
  expect(exampleOf([["1", "KSh 1,200/-"], ["2", "KSh. 1,250.50"]], 0, 1, "point")).toBe("2 × 1250.50 = 2501.00"); expect(exampleOf([["2", "1.234,50"]], 0, 1, "comma")).toBe("2 × 1234.50 = 2469.00"); expect(exampleOf([["", "x"]], 0, 1, "point")).toBeNull();
});
/** Just enough of a browser to press the button. The real browser is tried by hand (HANDOFF.md, session 39). */
it("sends only the chosen columns from the browser, and the same address when he presses again", async () => {
  const sent: string[] = [], went: string[] = []; let reply: () => object = () => { throw new Error("lost"); };
  const node = (): Record<string, any> => ({ on: {} as Record<string, (event: object) => unknown>, dataset: { cents: "499" }, children: [] as any[], options: [] as any[], text: "", hidden: true, disabled: true,
    addEventListener(name: string, call: (event: object) => unknown) { this.on[name] = call; }, append(...all: object[]) { this.children.push(...all); },
    replaceChildren(...all: any[]) { this.children = all; this.value = all.find(each => each.selected)?.value ?? ""; }, get selectedOptions() { return this.children.filter((each: any) => each.value === this.value); } });
  const nodes: Record<string, ReturnType<typeof node>> = {}, fields: Record<string, object> = { dates: { value: "dmy" }, decimal: { value: "point" }, currency: { value: "" }, payer: { value: WALLET.toUpperCase().replace("0X", "0x") }, agreed: { checked: true } };
  const document = { getElementById: (id: string) => nodes[id] ??= Object.assign(node(), { elements: { namedItem: (name: string) => fields[name] } }), createElement: node };
  runInNewContext(FORM_SCRIPT, { document, crypto: { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) }, Uint8Array, TextDecoder, location: { assign: (to: string) => went.push(to) },
    fetch: async (_to: string, { body }: { body: string }) => { sent.push(body); return reply(); } });
  const bytes = new TextEncoder().encode(`${shopify.join()}\n#1,secret@example.com,2026-03-11,1,Mug,9.50,MUG-1,Nairobi\n`);
  await nodes.file.on.change({ target: { files: [{ size: bytes.length, arrayBuffer: async () => bytes }] } }); expect(nodes.send.disabled).toBe(false);
  await nodes.order.on.submit({ preventDefault() {} }); expect(nodes.says.textContent).toContain("you will not order twice");
  reply = () => ({ ok: true, json: async () => ({}) }); await nodes.order.on.submit({ preventDefault() {} });
  expect(sent[1]).toBe(sent[0]); expect(sent[0]).not.toMatch(/secret|Nairobi/); expect(went).toEqual([`/o/${"07".repeat(32)}`]);
  const { agreed: _agreed, ...order } = JSON.parse(sent[0]) as { agreed: boolean; input: string; payer: string }; expect(order.payer).toBe(WALLET);
  expect(order.input).toBe("afterzero-orders-2 dates=dmy decimal=point currency=none\r\norder_id,order_date,sku,description,units,unit_price\r\n#1,2026-03-11,MUG-1,Mug,1,9.50\r\n");
  expect((await f.order(sent[0])).status).toBe(201);
});
