import { expect, it, vi } from "vitest";
import { judge, type Memory } from "../economy/work/judge.js";
import { factsFor } from "../economy/work/rules.js";
import { ad, openRules } from "./work-ads-fixture.js";
import { fits } from "./work-model-server.js";

it("never publishes a late readable answer from a caller that ignored the cancelled signal", async () => {
  const rules = openRules("http://127.0.0.1:9101"), listing = ad(1), end = new AbortController();
  const listed = { id: listing.id, request: listing }, facts = factsFor(rules, listed, Date.parse("2026-12-28T05:00Z")).facts;
  const memory: Memory = { get: () => null, put: vi.fn() };
  const ask = vi.fn(async () => { end.abort(); return fits(); });
  expect(await judge(rules, "pretend:1b", listed, facts, Date.parse("2026-12-28T05:00Z"), ask, memory, () => true, end.signal, () => 11)).toBeNull();
  expect(ask).toHaveBeenCalledTimes(1); expect(memory.put).not.toHaveBeenCalled();
});
