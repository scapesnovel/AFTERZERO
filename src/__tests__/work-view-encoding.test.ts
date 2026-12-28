import { performance } from "node:perf_hooks";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { AgentTurn } from "../types.js";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { receiveRequest, checkRequest } from "../economy/work/store.js";
import { nothingKnown } from "../economy/work/request.js";
import { workView, workArguments, WORK_NAMES } from "../economy/work/views.js";
import { MAX_TOOL_RESULT_SIZE, truncateToolResult, buildContextMessages, estimateTokens, DEFAULT_TOKEN_BUDGET } from "../agent/context.js";

let db: ReturnType<typeof createDatabase>;
const now = Date.parse("2026-12-26T10:20Z");
beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(now); db = createDatabase(":memory:"); getOrCreateLocalIdentity(db); });
afterEach(() => { db.close(); vi.restoreAllMocks(); });

it("keeps the size-limited advice identical after linear row-length accounting", () => {
  for (let n = 1; n <= 250; n++) {
    const hash = n.toString(16).padStart(64, "0");
    const row = receiveRequest(db.raw, {
      ...nothingKnown("o0001", hash), evidence: "terms", termsSha256: hash, taskSha256: hash,
      observed: "2026-12-26T10:20Z", skill: "cleanup", scope: "match", rights: "clear", ai: "allowed", access: "ready",
      due: "open", minutes: 1, maxMinutes: 1, grossCents: 100, feeBps: 0, feesCents: 0, minimumCents: 0,
      delayMinutes: n, payout: "verified", upfrontCents: 0, balanceCents: 0,
    });
    checkRequest(db.raw, row.ref, row.step);
  }
  const started = performance.now();
  const text = workView(db.raw, "plan_work", {}), result = JSON.parse(text), comparison = result.comparison;
  console.log(`plan_work comparison and bounded encoding: ${(performance.now() - started).toFixed(1)} ms`);
  console.log(`plan_work 250 ready rows: ${text.length} characters; omissions ${JSON.stringify(result.omitted)}; context limit ${MAX_TOOL_RESULT_SIZE}`);
  expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_SIZE);
  expect(truncateToolResult(text)).toBe(text);
  expect(result.compared).toBe(250); expect(result.left).toBe(0);
  expect(comparison.counts.selected).toBe(250);
  expect(comparison.register.length + result.omitted.register).toBe(250);
  expect(comparison.plan.rows.length + result.omitted.plan).toBe(250);
  expect(comparison.maximumNetAlternative.rows.length + result.omitted.maximumNetAlternative).toBe(250);
  expect(comparison.plan.totalNetIfPaidCents).toBe(25000);
  expect(comparison.maximumNetAlternative.totalNetIfPaidCents).toBe(25000);
  expect(comparison.register.length).toBeLessThan(250);
  // Output-equivalence checks from the measured pre-optimization result.
  expect(text.length).toBe(9916);
  expect(result.omitted).toEqual({ register: 246, plan: 228, maximumNetAlternative: 228, skillGaps: 0 });
  expect(comparison.register.map((row: { ref: string }) => row.ref)).toEqual(["r000001", "r000002", "r000003", "r000004"]);
  for (const timeline of [comparison.plan, comparison.maximumNetAlternative]) {
    expect(timeline.rows[0].ref).toBe("r000001"); expect(timeline.rows.at(-1).ref).toBe("r000022");
  }
  const results = WORK_NAMES.map(name => workView(db.raw, name, name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {}));
  const turn: AgentTurn = {
    id: "size-fixture", timestamp: new Date(now).toISOString(), state: "running", thinking: "Local records only.",
    toolCalls: WORK_NAMES.map((name, i) => ({ id: name, name, arguments: {}, result: results[i], durationMs: 0 })),
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, costCents: 0,
  };
  const messages = buildContextMessages("Local work fixture", [turn], undefined, { localMode: true });
  expect(messages.filter(message => message.role === "tool").map(message => message.content)).toEqual(results);
  const estimated = messages.reduce((sum, message) => sum + estimateTokens(message.content ?? ""), 0);
  console.log(`one turn with all six views: ${estimated} estimated context tokens; recent-turn budget ${DEFAULT_TOKEN_BUDGET.recentTurns}`);
  expect(estimated).toBeLessThan(DEFAULT_TOKEN_BUDGET.recentTurns);

});
