/**
 * Purpose: finding 2 of the separate E4f review: fifty open packages block all other questions.
 * Introduced: HANDOFF.md, note 38.23 (30.12.2026). Below this comment the test is as the reviewer wrote it.
 * Run from the repository root:
 *   cp scripts/debug/e4f-review-open-starvation.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * It fails on b4e996c and passes on 09312c0. Pretend services and temporary folders only; it prints no secrets.
 */
/**
 * Independent E4f review, pinned to b4e996c.
 * Run after copying this NEW file into src/__tests__/:
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/e4f-review-open-starvation.test.ts
 *
 * Finding 2 (starvation / lost work / starved payments):
 * Outbox.ask() queries `[...open, ...arrived].slice(0, PER_QUESTION)` where `open`
 * comes from `registry.ways()` in fixed oldest-first order (ORDER BY sequence) with
 * NO rotation or longest-ago-asked ordering.
 *
 * When 50 open sendings remain open (for example because a buggy or dishonest service
 * returns valid HTTP 200 answers with mismatched receipts for those 50 keys, or 50
 * older/cancelled sendings are stuck open for 90 days):
 *   - Open sending #51 (whose POST reply was lost) is NEVER asked about, so it is
 *     never settled or retried and its finished work is lost.
 *   - Delivered packages at that source NEVER have their customer answer or payment
 *     asked about or recorded for 90 days.
 */
import { afterEach, expect, it, vi } from "vitest";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { PAYER, paymentNode } from "./work-payment-node.js";
import { ad, DAY, OPENS } from "./work-round-fixture.js";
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

it("rotates past 50 stuck open sendings so open sending #51 and delivered payments are not starved for 90 days", async () => {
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

  // Create 50 real open sendings (no mocks on WorkRegistry) across 5 open days.
  // For those 50 keys, the service replies with HTTP 200 valid form but wrong receipt.request,
  // so outcomeOf() returns null (they stay open while serves(source) remains true).
  const stuckKeys = new Set<string>();
  const baseWord = service.word;
  service.word = key => {
    const said = baseWord(key) as { key: string; state: string; receipt?: Record<string, unknown> };
    if (stuckKeys.has(key) && said.receipt) {
      return { ...said, receipt: { ...said.receipt, request: "wrong-request" } };
    }
    return said;
  };

  let day = 0;
  for (let i = 1; i <= 50; i++) {
    if (i > 1 && (i - 1) % 10 === 0) w.now.ms = OPENS + (++day) * DAY;
    await next(ad(i));
    service.turn = post => { stuckKeys.add(post.key); return "lose"; };
    const sent = await next(ad(i));
    expect(sent.sent).toBe(1);
    service.turn = () => null;
  }
  expect(w.registry.ways().filter(each => each.state === "sending")).toHaveLength(50);

  // Start a fresh day for jobs #51 and #52.
  w.now.ms = OPENS + (++day) * DAY;

  // Job 51: legitimate package whose POST reply is lost, and the service actually holds its valid receipt.
  await next(ad(51));
  service.turn = () => "lose";
  expect((await next(ad(51))).sent).toBe(1);
  service.turn = () => null;

  // Job 52: legitimate package delivered immediately, then accepted and paid on-chain.
  await next(ad(52));
  expect((await next(ad(52))).delivered).toBe(1);
  const key51 = service.posts.find(p => p.request === "job-51")!.key;
  const key52 = service.posts.find(p => p.request === "job-52")!.key;
  w.later(5);
  const payment52 = base.pay();
  const prevWord = service.word;
  service.word = key => {
    const said = prevWord(key) as Record<string, unknown>;
    return key === key52 ? { ...said, answer: "accepted", payment: payment52 } : said;
  };

  // Run 5 more reads (enough for any fair rotation to reach open sending #51 and delivered job #52).
  service.asked.length = 0;
  for (let r = 0; r < 5; r++) await next();

  const askedAll = new Set(service.asked.flat());
  // b4e996c FAILS here: every read asks only the exact same 50 oldest stuck keys.
  // Open sending #51 is never asked (never delivered or retried) and job #52 is never marked paid.
  expect(askedAll.has(key51)).toBe(true);
  expect(askedAll.has(key52)).toBe(true);
  expect(w.registry.arrived().find(each => w.registry.key(each.recipient) === key52)?.paid).toBe(payment52);
}, 60_000);
