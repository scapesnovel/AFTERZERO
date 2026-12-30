/** Paying and taking the files away (O2): the form against a pretend Base node, every state of an order, and AFTERZERO's own rounds up to the payment. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { toHex } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { say } from "./base-node.js";
import { expect as tryFile } from "../economy/work/form/check.js";
import { FormStore } from "../economy/work/form/store.js";
import { DAY_MS, formRules, KEEP } from "../economy/work/form/text.js";
import { EVERY_MS, keepLooking, keepTidy, lookForPayments } from "../economy/work/form/till.js";
import { cleanShopOrders } from "../economy/shop-orders.js";
import { runStage } from "../economy/isolate.js";
import { verifyCleanup } from "../economy/verify.js";
import { ask, send } from "../economy/work/deliveries-http.js";
import { packageOf } from "../economy/work/delivery.js";
import { BLOCKS, PaymentNode } from "../economy/work/payment.js";
import { parseRules } from "../economy/work/rules.js";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { WorkSource } from "../economy/work/source.js";
import { sha256 } from "../economy/work/store.js";
import { formWorld, inputOf, orderOf, pageOf, WALLET as PAYER } from "./form-fixture.js";
import { paymentNode, STRANGER, WALLET } from "./work-payment-node.js";
import { sendingWorld } from "./work-sending-fixture.js";
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));

const yes = () => true, from = PAYER as `0x${string}`, keyOf = (n: number) => n.toString(16).padStart(64, "0"), at = (n: number, more = "") => `/o/${pageOf(n)}${more}`;
const archives = new Map<number, ReturnType<typeof packageOf>>();
/** The package as AFTERZERO makes it from this file. */
function made(n: number) {
  const input = inputOf(n), old = archives.get(n); if (old) return old;
  const candidate = JSON.parse(runStage(cleanShopOrders, input)) as Parameters<typeof verifyCleanup>[1];
  const one = packageOf(JSON.stringify({ source: input, candidate, evidence: verifyCleanup(input, candidate, sha256(["work-input-1", input])) }), "synthetic"); archives.set(n, one); return one;
}
let f: Awaited<ReturnType<typeof formWorld>>, node: Awaited<ReturnType<typeof paymentNode>>, clock: number;
const look = () => lookForPayments(f.store(), node.income()), text = async (n: number) => (await f.get(at(n))).text();
/** Time passes, and so many blocks are final. The pretend node keeps pace by itself. */
const later = (ms: number) => { clock += ms; vi.spyOn(Date, "now").mockReturnValue(clock); node.follow(); };
const cents = (n: number) => BigInt(450 + n) * 10_000n;
async function ready(n: number) {
  expect((await f.order(orderOf(n), `203.0.113.${n}`)).status).toBe(201);
  const source = new WorkSource(f.work.origin), page = await source.page(null, yes); if (page.kind !== "page") throw new Error(page.kind);
  const request = page.requests.at(-1)!.id; expect((await send(source, { key: keyOf(n), request, ...made(n) }, yes)).said?.state).toBe("received");
}
/** The button of a page without a script. */
const press = (n: number, method = "POST") => new Promise<{ status: number; to?: string }>((done, fail) => http.request(f.customers.origin + at(n, "/no"), { method }, answer => { answer.resume(); done({ status: answer.statusCode!, to: answer.headers.location }); }).on("error", fail).end());
const said = async (n: number) => (await ask(new WorkSource(f.work.origin), [keyOf(n)], yes)).said![0];
beforeEach(async () => { clock = Date.now(); vi.spyOn(Date, "now").mockReturnValue(clock); f = await formWorld((input, tool) => { tool(); return tryFile(input, () => {}); }); node = await paymentNode(); f.store().payInto(WALLET); });
afterEach(async () => { vi.restoreAllMocks(); await f.close(); await node.close(); });

it("shows where to pay only once a final block is known, opens the files on the exact payment, and tells AFTERZERO", async () => {
  await ready(1); expect(await text(1)).toContain("Nobody can pay at this moment"); expect((await f.get(at(1, "/files.zip"))).status).toBe(404);
  later(1_000); expect(await look()).toBe(0); const page = await text(1);
  expect(page).toContain(WALLET); expect(page).toContain("Pay exactly <b>4.51 USDC</b>"); expect(page).toContain("Payment not seen yet"); expect(page).toContain("Do not send real money");
  later(60_000); const payment = node.pay({ from, units: cents(1) });
  expect(await look()).toBe(0); expect(await text(1)).toContain("Payment not seen yet"); // It is there, but not final.
  later(1_800_000); expect(await look()).toBe(1); expect(await text(1)).toContain("Get the files (ZIP)");
  const files = await f.get(at(1, "/files.zip")); expect(files.headers.get("content-type")).toBe("application/zip"); expect(files.headers.get("content-disposition")).toContain("clean-orders.zip");
  expect(Buffer.from(await files.arrayBuffer()).equals(made(1).archive)).toBe(true);
  expect(await said(1)).toMatchObject({ state: "received", answer: "accepted", payment }); later(60_000); expect(await look()).toBe(0); expect(f.failures()).toBe(0);
}, 60_000);
it.each([
  ["another wallet", { from: STRANGER, units: 4_510_000n }], ["one cent less", { from, units: 4_500_000n }], ["one cent more", { from, units: 4_520_000n }], ["a millionth more", { from, units: 4_510_001n }],
  ["another coin", { from, units: 4_510_000n, token: STRANGER }], ["another receiver", { from, to: STRANGER, units: 4_510_000n }], ["nothing", { from, units: 0n }],
])("opens nothing for %s", async (_name, payment) => {
  await ready(1); later(1_000); await look(); later(60_000); node.pay(payment); later(1_800_000);
  expect(await look()).toBe(0); expect(await text(1)).toContain("Payment not seen yet"); expect((await f.get(at(1, "/files.zip"))).status).toBe(404); expect(await said(1)).toMatchObject({ answer: null, payment: null });
}, 60_000);
it("opens for each of two orders of one wallet only its own, and one payment opens one", async () => {
  await ready(1); await ready(2); later(1_000); await look(); later(60_000); node.pay({ from, units: cents(2) }); node.pay({ from, units: cents(2) }); later(1_800_000);
  expect(await look()).toBe(1); expect(await text(1)).toContain("Payment not seen yet"); expect(await text(2)).toContain("Get the files");
  node.pay({ from, units: cents(1) }); later(1_800_000); expect(await look()).toBe(1); expect(await text(1)).toContain("Get the files");
}, 60_000);
it("does not count what was paid before the result was there", async () => {
  later(1_000); await look(); later(60_000); node.pay({ from, units: cents(1) }); later(120_000); await ready(1); later(1_800_000);
  expect(await look()).toBe(0); expect(await text(1)).toContain("Payment not seen yet");
}, 60_000);
it("moves on only when everything was answered, so a node that fails at any question loses no payment", async () => {
  await ready(1); later(1_000); await look(); later(60_000); node.pay({ from, units: cents(1) }); later(1_800_000);
  const start = f.store().block();
  for (const method of ["eth_chainId", "eth_getBlockByNumber", "eth_getLogs", "eth_getTransactionReceipt"]) for (const wrong of [{ status: 500, content: {} }, { content: { result: null } }, { content: { result: "x" } }]) {
    node.instead = question => question.method === method ? wrong : null;
    expect(await look(), method).toBe(0); expect(f.store().block(), method).toBe(start);
  }
  node.instead = question => question.method === "eth_chainId" ? { content: { result: "0x1" } } : null; expect(await look()).toBe(0); expect(f.store().block()).toBe(start);
  node.instead = () => null; expect(await look()).toBe(1);
}, 60_000);
it("trusts no finding of the search alone", async () => {
  await ready(1); later(1_000); await look(); later(60_000); node.pay({ from: STRANGER, units: cents(1) }); later(1_800_000);
  const real = await new PaymentNode(node.income(), yes).transfers(f.store().block()); expect(real!.found).toMatchObject([{ payer: STRANGER, units: 4_510_000n }]);
  vi.spyOn(PaymentNode.prototype, "transfers").mockResolvedValueOnce({ ...real!, found: [{ ...real!.found[0], payer: PAYER }] });
  expect(await look()).toBe(0); expect(await text(1)).toContain("Payment not seen yet");
}, 60_000);
it("begins the same blocks again when the search and the receipt say different things, so no other order loses its payment", async () => {
  await ready(1); await ready(2); later(1_000); await look(); later(60_000); node.pay({ from, units: cents(2) }); later(1_800_000); const before = f.store().block();
  const real = await new PaymentNode(node.income(), yes).transfers(before);
  vi.spyOn(PaymentNode.prototype, "transfers").mockResolvedValueOnce({ ...real!, found: [{ ...real!.found[0], units: cents(1) }] });
  expect(await look()).toBe(0); expect(f.store().block()).toBe(before); expect(await look()).toBe(1); expect(await text(1)).toContain("Payment not seen yet"); expect(await text(2)).toContain("Get the files");
}, 60_000);
it("asks in steps, in halves when the node refuses a large question, and catches up after a day away", async () => {
  await ready(1); later(1_000); await look(); later(60_000); node.pay({ from, units: cents(1) }); later(DAY_MS / 4);
  const spans: number[] = []; let most = 700;
  node.instead = question => {
    if (question.method !== "eth_getLogs") return null;
    const { fromBlock, toBlock } = question.params[0] as { fromBlock: string; toBlock: string }, span = Number(toBlock) - Number(fromBlock) + 1; spans.push(span);
    return span > most ? { content: { error: { code: -32005, message: "too many" } } } : null;
  };
  expect(await look()).toBe(1); expect(Math.max(...spans)).toBe(BLOCKS); expect(spans).toContain(500);
  most = 0; later(DAY_MS / 24); const before = f.store().block(); expect(await look()).toBe(0); expect(f.store().block()).toBe(before);
}, 60_000);
it("finds a payment again when it was stopped between finding and storing, and after a new start", async () => {
  await ready(1); later(1_000); await look(); later(60_000); node.pay({ from, units: cents(1) }); later(1_800_000);
  const stopped = vi.spyOn(f.store(), "paid").mockImplementation(() => { throw new Error("stopped"); }); await expect(look()).rejects.toThrow("stopped"); stopped.mockRestore();
  f.restart(); f.store().payInto(WALLET); expect(await look()).toBe(1); f.restart(); expect(await text(1)).toContain("Get the files"); expect((await f.get(at(1, "/files.zip"))).status).toBe(200);
}, 60_000);
it("takes a no without a script, deletes the files at once, and never after a payment", async () => {
  await ready(1); await ready(2);
  expect((await press(1, "GET")).status).toBe(405); expect((await press(9)).status).toBe(404);
  const answer = await press(1); expect(answer).toEqual({ status: 303, to: at(1) });
  const page = await text(1); expect(page).toContain("You did not want the result"); expect(page).toContain("You owe nothing"); expect(await said(1)).toMatchObject({ answer: "rejected", payment: null });
  later(1_000); await look(); later(60_000); node.pay({ from, units: cents(1) }); node.pay({ from, units: cents(2) }); later(1_800_000);
  expect(await look()).toBe(1); expect((await press(2)).status).toBe(303); expect(await text(2)).toContain("Get the files"); expect(await said(2)).toMatchObject({ answer: "accepted" });
  expect((await f.order(orderOf(3, { cents: 451 }))).cents).toBeGreaterThan(452); // The sum of a page that still exists is not given again.
}, 60_000);
it("keeps a waiting order as it is when somebody says no too early", async () => {
  await f.order(orderOf(1)); await press(1); expect(await text(1)).toContain("waiting for its turn");
});
it("deletes unpaid files after 7 days, but not before the blocks of those days were looked at", async () => {
  await ready(1); await ready(2); later(1_000); await look(); later(KEEP.unpaid - 60_000); node.pay({ from, units: cents(1) });
  later(120_000); expect(await text(1)).toContain("Payment not seen yet"); later(3_600_000);
  for (let i = 0; i < 3; i++) await look();
  expect(await text(1)).toContain("Get the files"); const page = await text(2); expect(page).toContain("No payment was found within 7 days"); expect(await said(2)).toMatchObject({ state: "received", answer: null, payment: null });
}, 60_000);
it("waits one day at most for a node that is away", async () => {
  await ready(1); later(1_000); await look(); later(KEEP.unpaid + KEEP.grace - 60_000); expect(await text(1)).toContain("Payment not seen yet"); later(60_000); expect(await text(1)).toContain("No payment was found");
}, 60_000);
it("deletes what is over by itself, when nobody visits a page and no payment is looked for", async () => {
  await ready(1); await f.order(orderOf(2)); const raw = () => fs.readFileSync(path.join(f.folder, "form.db"), "latin1"); later(1_000); await look(); later(KEEP.unpaid + KEEP.grace); expect(raw()).toContain("TEE-1");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    let failed = 0; const stop = keepTidy(f.store(), () => { failed++; }); vi.advanceTimersByTime(EVERY_MS); expect(raw()).not.toContain("TEE-1"); expect(raw()).not.toContain("cleaned.csv"); expect(failed).toBe(0);
    vi.spyOn(f.store(), "tidy").mockImplementation(() => { throw new Error("full"); }); vi.advanceTimersByTime(EVERY_MS); expect(failed).toBe(1); stop(); vi.advanceTimersByTime(EVERY_MS); expect(failed).toBe(1);
  } finally { vi.useRealTimers(); }
});
it("closes every page 30 days after the result, deletes what it held, and keeps the receipt and the payment", async () => {
  await ready(1); await ready(2); later(1_000); await look(); later(60_000); const payment = node.pay({ from, units: cents(1) }); later(1_800_000); expect(await look()).toBe(1);
  later(KEEP.page - 1_920_000); expect(await text(1)).toContain("Get the files"); expect(await text(2)).toContain("This order has ended");
  later(120_000); for (const n of [1, 2]) { expect((await f.get(at(n))).status).toBe(404); expect((await f.get(at(n, "/files.zip"))).status).toBe(404); }
  expect(await said(1)).toMatchObject({ state: "received", answer: "accepted", payment, receipt: { cents: 451 } }); expect((await said(2)).state).toBe("received");
  const raw = fs.readFileSync(path.join(f.folder, "form.db"), "latin1"); expect(raw).not.toContain("TEE-1"); expect(raw).not.toContain("cleaned.csv");
  expect((await f.order(orderOf(3, { cents: 451 }))).status).toBe(201); expect((await f.order(orderOf(1, { page: pageOf(77) }))).status).toBe(409);
}, 60_000);
it("shows no way to pay when it does not look, and keeps the wallet while somebody may be paying", async () => {
  await ready(1); later(1_000); await look(); expect(() => f.store().payInto(STRANGER)).toThrow("another wallet"); f.restart(); expect(await text(1)).toContain("Nobody can pay at this moment");
  await press(1); f.store().payInto(STRANGER); expect(f.store().block()).toBeNull();
}, 60_000);
it("refuses a store of the form's first version", async () => {
  const folder = path.join(f.root, "old"); FormStore.open(folder).close();
  const { default: Database } = await import("better-sqlite3"), db = new Database(path.join(folder, "form.db")); db.pragma("user_version = 1"); db.close(); expect(() => FormStore.open(folder)).toThrow("Nothing was changed");
});
it("looks at once, and stops when it is told to, also in the middle of a question", async () => {
  await ready(1); later(1_000); let failed = 0; const stop = keepLooking(f.store(), node.income(), () => { failed++; });
  await vi.waitFor(() => expect(f.store().block()).not.toBeNull()); await stop();
  node.instead = () => "never"; const again = keepLooking(f.store(), node.income(), () => { failed++; }); await vi.waitFor(() => expect(node.methods().length).toBeGreaterThan(3)); await again(); expect(failed).toBe(0);
}, 60_000);
it("goes from the order through AFTERZERO's own rounds to the payment, which both sides find for themselves", async () => {
  vi.restoreAllMocks(); const s = await sendingWorld(); await node.close(); node = await paymentNode(); // Its blocks are of this world's time.
  try {
    const { w } = s, day = (ms: number) => `${new Date(ms).toISOString().slice(0, 16)}Z`; w.limits({ ...parseRules(formRules("o0001", f.work.origin, day(w.now.ms), day(w.now.ms + 30 * DAY_MS))) });
    expect((await f.order(orderOf(1))).status).toBe(201); const income = node.income(), after = new FollowUp(income);
    const round = async () => { w.later(15); const sending = nothingSent(), box = new Outbox(w.registry, w.place, sending, undefined, after); await executeRound(() => w.state.raw, w.registry, undefined, undefined, nothingDelivered(), box); await box.payments(); return sending; };
    await round(); await round(); expect(s.course()).toEqual(["sending", "delivered"]);
    node.follow(); await lookForPayments(f.store(), income); expect(await text(1)).toContain("Payment not seen yet"); w.later(1); node.pay({ from, units: cents(1) });
    expect((await round()).paid).toBe(0); expect((await round()).paid).toBe(0); w.later(15); expect(await lookForPayments(f.store(), income)).toBe(1); expect(await text(1)).toContain("Get the files");
    await round(); await round(); expect(s.course()).toEqual(["sending", "delivered", "accepted", "paid"]); expect(w.model.seen).toHaveLength(0);
  } finally { await s.close(); }
}, 120_000);
