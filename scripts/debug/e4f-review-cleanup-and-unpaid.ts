/**
 * Purpose: finding 5 of the separate E4f review: a file left on disk, and an old code that stays listed.
 * Introduced: HANDOFF.md, note 38.23 (30.12.2026). Below this comment the test is as the reviewer wrote it.
 * Run from the repository root:
 *   cp scripts/debug/e4f-review-cleanup-and-unpaid.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * It fails on b4e996c and passes on 09312c0. Pretend services and temporary folders only; it prints no secrets.
 */
/**
 * Independent E4f review, pinned to b4e996c.
 * Run after copying this NEW file into src/__tests__/:
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/e4f-review-cleanup-and-unpaid.test.ts
 *
 * Finding 5:
 *   5a. Dead customer package file left on disk after 20 not_sent tries:
 *       When the 20th not_sent try ends a job as `not_received`, Outbox.send()
 *       only sweeps SentFiles on `outcome.state === "refused"`, leaving the
 *       customer's `sent/<key>.zip` file behind on disk (e.g. after `deliver-once`
 *       exits), unlike 3 `not_there` tries in Outbox.ask() which sweeps immediately.
 *   5b. Stale `unpaid` code persists in FollowUp.found when a service stops naming
 *       a payment by answering `unknown`, `refused`, or a mismatched-request receipt:
 *       Outbox.#hear() continues before deleting from `after.found`, so the old
 *       `unpaid` code stays reported on every subsequent round for 90 days.
 */
import { afterEach, expect, it, vi } from "vitest";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { GuardedOrigin } from "../net/guarded-call.js";
import { PAYER, paymentNode, STRANGER } from "./work-payment-node.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({
  measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }),
}));
vi.mock("node:timers/promises", async original => {
  const { clock } = await import("./work-clock.js");
  return {
    ...await original<object>(),
    setTimeout: async (ms: number) => { clock.pass(ms); },
  };
});

let s: Awaited<ReturnType<typeof sendingWorld>> | undefined;
let base: Awaited<ReturnType<typeof paymentNode>> | undefined;
afterEach(async () => { await base?.close(); await s?.close(); });

it("5a: deletes sent/<key>.zip immediately when the 20th not_sent try ends the job as not_received", async () => {
  s = await sendingWorld();
  const { w } = s;
  await s.next(ad(1));

  const real = GuardedOrigin.prototype.call;
  const spy = vi.spyOn(GuardedOrigin.prototype, "call").mockImplementation(function (this: GuardedOrigin, call) {
    return call.method === "POST" ? Promise.resolve({ kind: "not-sent", reason: "unreachable" }) : real.call(this, call);
  });
  try {
    for (let i = 1; i < 20; i++) expect((await s.next(ad(1))).sending.not_sent).toBe(1);
    const last = await s.next(ad(1));
    expect(last.sending).toMatchObject({ not_sent: 1, not_received: 1 });
    expect(w.registry.waiting()).toEqual([]);
    // b4e996c FAILS here: sent/<key>.zip is still left on disk after the job ended as not_received.
    expect(s.files()).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

it("5b: drops a stale unpaid code when the service stops naming the payment by changing state to unknown", async () => {
  s = await sendingWorld();
  const { w, service } = s;
  base = await paymentNode();
  const after = new FollowUp(base.income());
  service.more = { payer: PAYER, cents: 1 };

  const round = async () => {
    const sending = nothingSent();
    const box = new Outbox(w.registry, w.place, sending, undefined, after);
    await executeRound(() => w.state.raw, w.registry, undefined, undefined, nothingDelivered(), box);
    await box.payments();
    return sending;
  };
  const next = (...ads: object[]) => { w.later(15); w.page.ads = ads; return round(); };

  await next(ad(1));
  expect((await next(ad(1))).delivered).toBe(1);
  w.later(5);

  const badPayment = base.pay({ from: STRANGER });
  const origWord = service.word;
  service.word = key => ({ ...origWord(key), payment: badPayment });
  expect((await next()).unpaid).toEqual({ other_payer: 1 });

  // Service no longer names that payment (answers unknown for the delivered key).
  service.word = key => ({ key, state: "unknown" });
  const later = await next();
  // b4e996c FAILS here: later.unpaid still reports { other_payer: 1 } forever.
  expect(later.unpaid).toEqual({});
});
