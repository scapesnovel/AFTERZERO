/**
 * Purpose: the first reviewer's lead of the separate E4f review: a cancel between the note "sending" and the call. No fault.
 * Introduced: HANDOFF.md, note 38.23 (30.12.2026). Below this comment the test is as the reviewer wrote it.
 * Run from the repository root:
 *   cp scripts/debug/e4f-review-cancel-dispatch.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * It fails on 09312c0 too, as expected: it cancels from outside while the program runs, which the owner's `cancel` cannot do (38.21). Pretend services and temporary folders only; it prints no secrets.
 */
/**
 * Independent E4f review, pinned to b4e996c.
 * Run after copying this NEW file into src/__tests__/:
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/e4f-review-cancel-dispatch.test.ts
 *
 * Exercise the real transport's rate-spacing boundary, not a fake POST.
 * A separate owner connection cancels after `sending` is durable but before
 * GuardedOrigin asks its final authorization callback. No bytes should leave.
 */
import { afterEach, expect, it, vi } from "vitest";
import { WorkRegistry } from "../economy/work/protected-store.js";
import { clock } from "./work-clock.js";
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

let world: Awaited<ReturnType<typeof sendingWorld>> | undefined;
afterEach(async () => { await world?.close(); });

it("withholds a package when its owner cancels during pre-dispatch spacing", async () => {
  world = await sendingWorld();
  const { w, service } = world;
  await world.next(ad(1));
  expect(w.registry.waiting()).toHaveLength(1);
  const id = w.registry.waiting()[0].job.id;
  let cancelledBeforeDispatch = false;
  clock.pass = ms => {
    w.now.ms += ms;
    if (cancelledBeforeDispatch || !w.registry.ways().some(row => row.state === "sending")) return;
    const owner = WorkRegistry.open(w.place);
    try { owner.cancel(id); } finally { owner.close(); }
    cancelledBeforeDispatch = true;
    // This happens inside the transport's wait, BEFORE its authorize().
    expect(service.posts).toHaveLength(0);
    expect(w.registry.waiting()).toHaveLength(0);
  };

  await world.next(ad(1));
  expect(cancelledBeforeDispatch).toBe(true);
  // b4e996c FAILS here: the service has the cancelled customer's package.
  expect(service.posts.map(post => post.request)).toEqual([]);
});
