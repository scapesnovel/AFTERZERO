/** Rules for the pretend source in tests, under which its harmless order is ready. */
import { taskText, termsText, type SourceRules } from "../economy/work/rules.js";
import { order } from "./work-source-server.js";

export const rulesFor = (origin: string, change: Partial<SourceRules> = {}): SourceRules => ({
  source: "o0001", protocol: "work-http-v1", origin, termsSha256: "a".repeat(64), reviewed: "2026-12-20T00:00Z", validUntil: "2027-01-20T00:00Z",
  automatic: "allowed", reading: "free", everyMinutes: 15, pages: 10, newPerDay: 200, rights: "clear", ai: "allowed", access: "ready",
  payout: "verified", holdsMoney: "yes", upfrontCents: 0, depositCents: 0, feeBps: 500, feesCents: 30, minimumCents: 1_000, delayMinutes: 1_440,
  kinds: [{ kind: "csv-cleanup", skill: "cleanup" }], tasks: [{ sha256: taskText(order().title, order().task), minutes: 20 }],
  terms: [{ sha256: termsText(order().terms), feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0 }], maxMinutes: 60, ...change,
});
