/** One file as Shopify exports it on the whole way with pretend services: found, taken, cleaned, checked, sent once and paid. */
import { afterEach, expect, it, vi } from "vitest";
import { shopInput } from "../economy/shop-orders.js";
import { nothingDelivered, packageOf } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { PAYER, paymentNode } from "./work-payment-node.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
let s: Awaited<ReturnType<typeof sendingWorld>> | undefined, base: Awaited<ReturnType<typeof paymentNode>> | undefined;
afterEach(async () => { await base?.close(); await s?.close(); s = base = undefined; });

const file = `Name,Email,Created at,Lineitem quantity,Lineitem name,Lineitem price,Lineitem sku,Shipping City
#1001,a@example.com,2026-03-11 14:20:44 +0300,1,Blue mug,1200.00,TSHIRT-BLK-M,Nairobi
#1001,a@example.com,,2,Kikoi – été,1250.00,KIKOI-01,
#1001,a@example.com,,2,Kikoi – été,1250.00,KIKOI-01,
#1002,b@example.com,03/11/2026,1,Tee,900.00,TEE-1,Thika
`;
const input = shopInput(file, { delimiter: ",", dates: "unstated", decimal: "point", currency: "KES",
  columns: { order_id: "Name", order_date: "Created at", sku: "Lineitem sku", description: "Lineitem name", units: "Lineitem quantity", unit_price: "Lineitem price", region: "Shipping City" } });

it("goes from the source to the payment", async () => {
  s = await sendingWorld(); base = await paymentNode(); const { w, service } = s, after = new FollowUp(base.income()); service.more = { payer: PAYER, cents: 1 };
  const next = async (...ads: object[]) => {
    w.later(15); w.page.ads = ads; const sending = nothingSent(), box = new Outbox(w.registry, w.place, sending, undefined, after);
    const { execution } = await executeRound(() => w.state.raw, w.registry, undefined, undefined, nothingDelivered(), box); await box.payments(); return { sending, execution };
  };
  const job = ad(1, { input });
  expect((await next(job)).execution).toMatchObject({ verified: 1, failed: 0, interrupted: 0 });
  const kept = w.registry.executions().at(-1)!.payload!, archive = packageOf(kept, "synthetic").archive.toString("utf8");
  expect(JSON.parse(kept).evidence).toMatchObject({ records: 4, kept: 2, duplicates: 1, invalid: 1, units: 3, valueCents: 370_000 });
  for (const text of ["#1001,2026-03-11,KIKOI-01,Kikoi – été,2,1250.00,Nairobi\r\n", "order_date: 03/11/2026 [day or month first?]", "units times price, KES", "PLEASE CHECK THE REPEATS", "are not stated, so they were set aside; the decimal sign is a\npoint; the currency is KES."]) expect(archive).toContain(text);
  expect(archive).not.toContain("example.com");
  expect((await next(job)).sending).toMatchObject({ sent: 1, delivered: 1 }); w.later(5);
  const before = service.word, payment = base.pay(); service.word = key => ({ ...before(key) as object, answer: "accepted", payment });
  expect((await next()).sending).toMatchObject({ accepted: 1, paid: 1 });
});
