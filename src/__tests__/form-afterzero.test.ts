/** The way between the order form and AFTERZERO (O1): its own source and sending code against the real form, and whole rounds from the order to the customer's page. */
import { afterEach, expect, it, vi } from "vitest";
import { expect as tryFile } from "../economy/work/form/check.js";
import { formRules, requestOf } from "../economy/work/form/text.js";
import { cleanShopOrders, shopInput } from "../economy/shop-orders.js";
import { runStage } from "../economy/isolate.js";
import { verifyCleanup } from "../economy/verify.js";
import { ask, send, type Parcel } from "../economy/work/deliveries-http.js";
import { packageOf } from "../economy/work/delivery.js";
import { parseRules } from "../economy/work/rules.js";
import { WorkSource } from "../economy/work/source.js";
import { sha256 } from "../economy/work/store.js";
import { CHOICE, formWorld, inputOf, orderOf, pageOf, WALLET } from "./form-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));

let f: Awaited<ReturnType<typeof formWorld>> | undefined, s: Awaited<ReturnType<typeof sendingWorld>> | undefined;
afterEach(async () => { await f?.close(); await s?.close(); f = s = undefined; vi.restoreAllMocks(); });
const yes = () => true, KEY = "c".repeat(64);
/** The package as AFTERZERO makes it from this file. */
function parcel(input: string, request: string, key = KEY): Parcel {
  const candidate = JSON.parse(runStage(cleanShopOrders, input)) as Parameters<typeof verifyCleanup>[1];
  return { key, request, ...packageOf(JSON.stringify({ source: input, candidate, evidence: verifyCleanup(input, candidate, sha256(["work-input-1", input])) }), "synthetic") };
}

it("lists what waits as AFTERZERO reads it, and takes exactly the expected package once", async () => {
  f = await formWorld(); const source = new WorkSource(f.work.origin);
  expect(await source.page(null, yes)).toEqual({ kind: "page", requests: [], next: null });
  await f.order(orderOf(1)); await f.order(orderOf(2));
  const page = await source.page(null, yes); if (page.kind !== "page") throw new Error(page.kind);
  const [first, second] = page.requests; expect(page.requests).toHaveLength(2); expect(first.request).toMatchObject({ input: inputOf(1), priceCents: 451, reserved: false, status: "open" });
  const mine = parcel(inputOf(1), first.id), other = parcel(inputOf(2), first.id);
  expect((await send(source, other, yes)).said).toEqual({ key: KEY, state: "refused", reason: "other_package" });
  expect((await send(source, { ...mine, request: "f-none" }, yes)).said).toMatchObject({ state: "refused", reason: "unknown_request" });
  expect((await ask(source, [KEY], yes)).said).toEqual([{ key: KEY, state: "unknown" }]);
  const got = (await send(source, mine, yes)).said; expect(got).toMatchObject({ state: "received", answer: null, payment: null, receipt: { request: first.id, sha256: mine.sha256, bytes: mine.archive.length, payer: WALLET, cents: 451 } });
  f.restart(); expect((await send(source, mine, yes)).said).toEqual(got); expect((await ask(source, [KEY, "d".repeat(64)], yes)).said).toEqual([got, { key: "d".repeat(64), state: "unknown" }]);
  expect((await send(source, { ...mine, key: "d".repeat(64) }, yes)).said).toMatchObject({ state: "refused", reason: "already_there" });
  expect((await send(source, parcel(inputOf(2), second.id), yes)).said).toMatchObject({ state: "refused", reason: "other_key" });
  const left = await source.page(null, yes); expect(left).toMatchObject({ requests: [{ id: second.id }], next: null });
  const shown = await (await f.get(`/o/${pageOf(1)}`)).text(); expect(shown).toContain("Your file is ready"); expect(shown).toContain("#1-1"); expect(f.failures()).toBe(0);
}, 60_000);
it("cuts its pages before they are too large, and loses no order", async () => {
  const known = tryFile(inputOf(1), yes); f = await formWorld(() => known); const source = new WorkSource(f.work.origin), seen: string[] = [];
  for (let n = 1; n <= 10; n++) expect((await f.order(orderOf(n, { input: `${inputOf(n)}${"x".repeat(100_000)}` }), `203.0.113.${n}`)).status).toBe(201);
  let cursor: string | null = null, pages = 0;
  do { const page = await source.page(cursor, yes); if (page.kind !== "page") throw new Error(page.kind); seen.push(...page.requests.map(each => each.id)); cursor = page.next; pages++; } while (cursor);
  expect(pages).toBe(5); expect(new Set(seen).size).toBe(10);
}, 60_000);
it("keeps its two doors apart", async () => {
  f = await formWorld(); const at = f.work.origin;
  for (const [path, status] of [["/", 404], ["/form.js", 404], ["/v1/requests?cursor=x", 400], ["/v1/requests?a=1", 400], ["/v1/deliveries?keys=x", 400], ["/v1/deliveries", 200]] as const) expect((await fetch(at + path)).status).toBe(status);
  expect((await fetch(`${at}/v1/requests`, { headers: { origin: "https://example.com" } })).status).toBe(403);
  expect((await fetch(`${at}/v1/requests`, { method: "POST" })).status).toBe(405); expect((await fetch(`${at}/v1/deliveries`, { method: "POST", body: "x" })).status).toBe(400);
});
it("the largest order still fits a page of the source", () => {
  expect(Buffer.byteLength(JSON.stringify({ requests: [{ id: `f-${"a".repeat(24)}`, ...requestOf({ input: "", cents: 500, dueMs: 0 }) }], next: "1".repeat(15) })) + 240_000).toBeLessThan(262_144);
});
it("goes from a customer's file through AFTERZERO's own rounds to his page, and asks no model", async () => {
  s = await sendingWorld(); f = await formWorld(); const { w } = s, now = new Date(w.now.ms).toISOString().slice(0, 16) + "Z", later = new Date(w.now.ms + 30 * 86_400_000).toISOString().slice(0, 16) + "Z";
  w.limits(parseRules(formRules("o0001", f.work.origin, now, later)));
  const input = shopInput("Order,Date,Code,Qty,Price\n#1001,2026-03-11,TSHIRT-BLK-M,1,900\n#1002,03/11/2026,TEE-1,1,900\n", CHOICE);
  expect((await f.order(orderOf(1, { input }))).status).toBe(201); expect((await f.order(orderOf(2), "203.0.113.2")).status).toBe(201);
  const reports = []; for (let i = 0; i < 4; i++) { w.later(15); reports.push(await s.round()); }
  expect(reports.map(each => each.execution).reduce((sum, each) => sum + each.verified, 0)).toBe(2); expect(reports.reduce((sum, each) => sum + each.sending.delivered, 0)).toBe(2);
  expect(s.course()).toEqual(["sending", "delivered", "sending", "delivered"]);
  const page = await (await f.get(`/o/${pageOf(1)}`)).text(); expect(page).toContain("Your file is ready"); expect(page).toContain("<td>TSHIRT-BLK-M</td>"); expect(page).toContain("<tr><td>Rows that cannot be read</td><td>1</td></tr>");
  expect(w.model.seen).toHaveLength(0); expect(f.failures()).toBe(0);
}, 120_000);
