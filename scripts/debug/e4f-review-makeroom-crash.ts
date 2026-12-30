/**
 * Purpose: finding 1 of the separate E4f review: the program ends with an error in a full store.
 * Introduced: HANDOFF.md, note 38.23 (30.12.2026). Below this comment the test is as the reviewer wrote it.
 * Run from the repository root:
 *   cp scripts/debug/e4f-review-makeroom-crash.ts src/__tests__/zz-review.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-review.test.ts; rm src/__tests__/zz-review.test.ts
 * It fails on b4e996c and passes on 09312c0. Pretend services and temporary folders only; it prints no secrets.
 */
/**
 * Independent E4f review, pinned to b4e996c.
 * Run after copying this NEW file into src/__tests__/:
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/e4f-review-makeroom-crash.test.ts
 *
 * Finding 1 (crash): Looks.makeRoom() crashes `deliver` / `deliver-once` with
 * WorkRegistryError when a request has two finished results in a full store
 * (one for an earlier ad version, one for the current ad version):
 *   1. Looks.page() marks the older twin as "changed" and puts it in #gone,
 *      while clearing the newer twin.
 *   2. Outbox.send() calls registry.startSending() on the newer twin, which
 *      withdraws the older twin as "duplicate".
 *   3. takeWhatFits() calls looks.makeRoom() for a new candidate job; makeRoom()
 *      still holds the withdrawn older twin in #gone and calls
 *      registry.withdraw(older, "room", ad), which throws WorkRegistryError and
 *      terminates runWork().
 */
import { afterEach, expect, it, vi } from "vitest";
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
afterEach(async () => { await s?.close(); });

it("does not crash deliver mode when startSending deletes a changed twin before makeRoom runs in a full store", async () => {
  s = await sendingWorld();
  const { w, service } = s;
  const v1 = ad(1);
  const v2 = ad(1, { task: "Do more." });

  // Finish v1, then change the ad to v2 and finish v2 too: two results for job-1 wait in the store.
  await s.next(v1);
  await s.next(v2);
  expect(w.registry.waiting()).toHaveLength(2);

  // Fill the remaining store capacity with real results so room() stays 0 even after job-1's twins leave.
  w.fill(16);
  expect(w.registry.room()).toBe(0);

  // Next look shows v2 (clearing the v2 result and marking the v1 twin as "changed") plus a new ready ad(2)
  // so takeWhatFits() asks looks.makeRoom() for a slot.
  // b4e996c FAILS here by throwing WorkRegistryError from Looks.makeRoom().
  const result = await s.next(v2, ad(2));
  expect(result.sending).toMatchObject({ sent: 1, delivered: 1, duplicate: 1 });
  expect(service.posts.map(post => post.request)).toEqual(["job-1"]);
});

it("keeps runWork (deliver) alive under the same full-store twin delivery", async () => {
  s = await sendingWorld();
  const { w, service } = s;
  const v1 = ad(1);
  const v2 = ad(1, { task: "Do more." });

  await s.next(v1);
  await s.next(v2);
  w.fill(16);
  expect(w.registry.room()).toBe(0);

  w.seemsForeign();
  w.page.ads = [v2, ad(2)];
  w.later(15);

  // b4e996c FAILS here: runWork() rejects with WorkRegistryError instead of staying alive.
  const lines = await s.program(2, { deliver: true });
  expect(lines.some(line => line.sending?.delivered === 1 && line.sending?.duplicate === 1)).toBe(true);
  expect(service.posts.map(post => post.request)).toEqual(["job-1"]);
});
