/** AP1f.6a: the seeded lifelike soak of the automatic payment service, seeds 1 to 6 with the defaults. Each seed
 * runs several simulated days of bills and troubles against the real protected store, releaser and agent
 * database, and is checked at every tick against the soak's own books (soak-world.ts). Longer runs:
 * scripts/debug/ap1f-soak.ts. Disposable keys, pretend money, loopback node only. */
import { describe, expect, it, vi } from "vitest";
import { runSoak } from "./soak-world.js";

// The node client's waits between retries are not what the soak is about; simulated time is.
vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));

describe("the automatic payment service over simulated days", () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${seed}: every bill paid once or cancelled, nothing over a limit, books equal to the chain`, async () => {
      const result = await runSoak({ seed });
      expect(result.violations, result.violations.slice(0, 3).join(" | ")).toEqual([]);
      expect(result.counts.bills).toBeGreaterThanOrEqual(8);
      expect(result.counts.paid).toBeGreaterThanOrEqual(5);
    }, 120_000);
  }
});
