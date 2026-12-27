/** Start values of the owner's limits for tests: one pretend source, 08:00 to 16:00 in Nairobi, one cent. No approved job or wording. */
import type { Decided, WorkPolicy } from "../economy/work/policy.js";
import { rulesFor } from "./work-rules-fixture.js";

export const SOURCE = "http://127.0.0.1:9101", MODEL = "http://127.0.0.1:9102";
export const policyFor = (change: Partial<WorkPolicy> = {}): WorkPolicy => ({
  version: 1, sources: [rulesFor(SOURCE, { tasks: [], terms: [] })], window: { startMinuteUtc: 300, minutes: 480 },
  maxOutstanding: 24, minNetCents: 1, maxMemoryPercent: 80, maxDiskPercent: 80, minCashCents: 0,
  ceilings: { readingCents: 0, inferenceCents: 0, workCents: 0, upfrontCents: 0, depositCents: 0 },
  model: { origin: MODEL, name: "pretend:1b" }, ...change,
});
/** A job that fits: 20 minutes, one cent left after fees, no cost, no deadline and no special case. */
export const decided = (n = 1, change: Partial<Decided> = {}): Decided => ({
  ref: `r${String(n).padStart(6, "0")}`, revision: 1, source: "o0001", minutes: 20, netCents: 1, costCents: 0, dueMs: null, special: [],
  basisSha256: "b".repeat(64), ...change,
});
