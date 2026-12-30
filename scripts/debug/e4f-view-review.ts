/**
 * Purpose: the reviewer's second look for E4f.4: the model's view, with its two findings.
 * Introduced: HANDOFF.md, session 39 (30.12.2026). Below this comment the test is as the reviewer wrote it, with paths of this repository.
 * Run from the repository root:
 *   cp scripts/debug/e4f-view-review.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * Three of its four tests failed on the first form of the view, which was never pushed; all pass now. Pretend services and temporary folders only.
 */
/** New-path review against ed77b0e + new-path.patch. Pretend services only. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { checkDeliveryViews, deliveryView, publishDeliveryBatch } from "../economy/work/delivery-views.js";
import { workView } from "../economy/work/views.js";
import type { DeliveryEvent } from "../economy/work/sending-records.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({
  measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }),
}));
vi.mock("node:timers/promises", async original => {
  const { clock } = await import("./work-clock.js");
  return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } };
});
let s: Awaited<ReturnType<typeof sendingWorld>> | undefined;
afterEach(async () => { await s?.close(); s = undefined; vi.restoreAllMocks(); });

it("publishes withdrawals after a completed take-only round too", async () => {
  s = await sendingWorld();
  const { w } = s;
  w.seemsForeign(); w.page.ads = [ad(1)];
  await s.program(1, { execute: true });
  const seen = () => JSON.parse(workView(w.state.raw, "prepare_delivery", {}));
  expect(seen().counts.packed).toBe(1);
  w.registry.cancel(1);
  await s.program(1, { execute: false, deliver: false });
  expect(w.registry.waiting()).toHaveLength(0);
  expect(w.registry.deliveries().at(-1)).toMatchObject({ state: "withdrawn", reason: "cancelled" });
  expect(seen()).toMatchObject({ counts: { packed: 0, withdrawn: 1 }, newest: [{ state: "withdrawn", reason: "cancelled" }] });
});

it("uses the latest actual event time, not the two logs' copy order", async () => {
  s = await sendingWorld();
  const { w } = s;
  w.seemsForeign(); w.page.ads = [ad(1)];
  await s.program(1, { execute: true });
  // A crash after startSending but before publication leaves only packed in the view.
  w.later(15);
  const [{ execution, packed }] = w.registry.waiting();
  w.registry.startSending(execution, { sha256: packed!.package_sha256!, bytes: packed!.package_bytes! });
  expect(w.registry.ways()[0]).toMatchObject({ state: "sending" });
  // Before a successful publication, make a later cancellation of that sending.
  w.later(1); w.registry.cancel(1);
  await s.program(1, { execute: true });
  const withdrawn = w.registry.deliveries().find(row => row.state === "withdrawn" && row.reason === "cancelled")!;
  expect(withdrawn).toBeDefined();
  const row = JSON.parse(workView(w.state.raw, "prepare_delivery", {})).newest[0];
  expect(row).toMatchObject({ state: "sending", withdrawn: "cancelled" });
  expect(row.atMs).toBe(withdrawn.at_ms);
});

it("keeps first-six partition counts separate from post-delivery facts, and rolls back failed batches", () => {
  const state = createDatabase(":memory:");
  try {
    getOrCreateLocalIdentity(state);
    state.raw.transaction(() => rotateWorkEpoch(state.raw)).immediate();
    const numbers = { deliveries: 0, sendings: 0 }, events: DeliveryEvent[] = [];
    function add(n: number, log: DeliveryEvent["log"], name: DeliveryEvent["state"], reason: string | null = null) {
      events.push({ log, log_sequence: ++numbers[log], execution_sequence: n, taken_id: n,
        ref: `r${String(n).padStart(6, "0")}`, state: name, reason, at_ms: 1000 + events.length });
    }
    for (let n = 1; n <= 7; n++) add(n, "deliveries", "packed");
    add(2, "deliveries", "withdrawn", "room");
    add(3, "sendings", "sending");
    add(4, "sendings", "sending"); add(4, "sendings", "absent", "not_there");
    add(5, "sendings", "sending"); add(5, "sendings", "delivered");
    add(5, "sendings", "accepted"); add(5, "sendings", "paid");
    add(6, "sendings", "sending"); add(6, "sendings", "refused");
    add(7, "sendings", "sending"); add(7, "sendings", "delivered"); add(7, "sendings", "rejected");
    const head = { store: "a".repeat(64), generation: 1 };
    publishDeliveryBatch(state.raw, head, events);
    const view = deliveryView(state.raw);
    expect(view.counts).toEqual({ packed: 1, withdrawn: 1, sending: 1, absent: 1, delivered: 2, refused: 1, accepted: 1, rejected: 1, paid: 1 });
    expect(view.total).toBe(7);
    expect(["packed", "withdrawn", "sending", "absent", "delivered", "refused"].reduce((sum, key) => sum + view.counts[key as keyof typeof view.counts], 0)).toBe(view.total);
    const before = state.raw.serialize();
    add(8, "deliveries", "packed");
    add(9, "deliveries", "packed");
    const bad = { ...events.at(-1)!, ref: "not-a-reference" };
    expect(() => publishDeliveryBatch(state.raw, head, [...events.slice(0, -1), bad])).toThrow();
    expect(state.raw.serialize()).toEqual(before);
    expect(checkDeliveryViews(state.raw)).toHaveLength(events.length - 2);
  } finally { state.close(); }
});

it("does not replace a genuinely recent result in newest-50 with an older sending copied last", () => {
  const state = createDatabase(":memory:");
  try {
    getOrCreateLocalIdentity(state);
    state.raw.transaction(() => rotateWorkEpoch(state.raw)).immediate();
    const event = (n: number, log_sequence: number, at_ms: number, name: DeliveryEvent["state"] = "packed",
      log: DeliveryEvent["log"] = "deliveries", reason: string | null = null): DeliveryEvent => ({
      log, log_sequence, at_ms, state: name, reason, execution_sequence: n, taken_id: n,
      ref: `r${String(n).padStart(6, "0")}`,
    });
    // This is deliveryHistory's real grouping: every delivery first, then every sending.
    const events = [
      event(1, 1, 1000), event(1, 2, 1100, "withdrawn", "deliveries", "cancelled"),
      ...Array.from({ length: 50 }, (_, i) => event(i + 2, i + 3, 1200 + i * 100)),
      event(1, 1, 1050, "sending", "sendings"),
    ];
    publishDeliveryBatch(state.raw, { store: "a".repeat(64), generation: 1 }, events);
    const view = deliveryView(state.raw);
    expect(view.total).toBe(51); expect(view.omitted).toBe(1);
    expect(view.newest.map(row => row.execution)).toEqual(Array.from({ length: 50 }, (_, i) => 51 - i));
  } finally { state.close(); }
});
