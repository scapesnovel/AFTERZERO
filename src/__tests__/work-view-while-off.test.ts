import { afterEach, expect, it, vi } from "vitest";
import { workView } from "../economy/work/views.js";
import { requestWorkStop } from "../economy/work/protected-store.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>> | undefined;
afterEach(async () => { await s?.close(); s = undefined; vi.restoreAllMocks(); });
/** The model's view follows also while the program is off (39.9). */
it("shows a result as withdrawn although the program is off", async () => {
  s = await sendingWorld(); const { w } = s; w.seemsForeign(); w.page.ads = [ad(1)];
  await s.program(1, { execute: true });
  const seen = () => JSON.parse(workView(w.state.raw, "prepare_delivery", {})).counts;
  requestWorkStop(w.place); w.registry.cancel(1); await s.program(1, { execute: true });
  expect(w.registry.off()).not.toBeNull(); expect(seen()).toMatchObject({ packed: 0, withdrawn: 1 });
  w.registry.enable(); await s.program(1, { execute: false, deliver: false });
  expect(seen()).toMatchObject({ packed: 0, withdrawn: 1 });
});
