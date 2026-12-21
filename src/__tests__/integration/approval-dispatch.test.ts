/** Real policy, queue and CLI connections. The only tool is an inert spy. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PolicyEngine } from "../../agent/policy-engine.js";
import { SpendTracker } from "../../agent/spend-tracker.js";
import { executeTool } from "../../agent/tools.js";
import { approvalCommand } from "../../approvals/command.js";
import { pending } from "../../approvals/queue.js";
import { createDatabase } from "../../state/database.js";
import type { AutomatonTool, PolicyRule, ToolContext } from "../../types.js";
import { createTestIdentity, MockConwayClient, MockInferenceClient, signedTestConfig } from "../mocks.js";

let dir: string;
let file: string;
let context: ToolContext;
const execute = vi.fn(async () => "fixture result");
const tool: AutomatonTool = {
  name: "inspect_fixture", category: "registry", riskLevel: "safe", execute,
  description: "Return a fixed string", parameters: { type: "object" },
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "afterzero approval-"));
  file = join(dir, "state.db");
  context = {
    db: createDatabase(file), identity: createTestIdentity(),
    config: signedTestConfig({ registryToolsEnabled: true, dbPath: file }),
    conway: new MockConwayClient(), inference: new MockInferenceClient([]),
  };
  execute.mockClear();
});

afterEach(() => {
  context.db.close();
  rmSync(dir, { recursive: true, force: true });
});

function dispatch(options: { value?: string; task?: string; block?: "quarantine" | "deny" } = {}) {
  const { value = "private fixture", task = "task-1", block } = options;
  const rules: PolicyRule[] = block ? [{
    id: "fixture", description: "Stop before approval", priority: 1, appliesTo: { by: "all" },
    evaluate: () => ({ rule: "fixture", action: block, reasonCode: "STOP", humanMessage: block }),
  }] : [];
  const raw = context.db.raw;
  return executeTool(tool.name, { value }, [tool], context, new PolicyEngine(raw, rules), {
    workerTask: task, inputSource: "agent", turnToolCallCount: 0, sessionSpend: new SpendTracker(raw),
  });
}

async function request() {
  expect((await dispatch()).error).toContain("requires_approval: pending");
  const rows = pending(context.db.raw);
  expect(rows).toHaveLength(1);
  // The same command handler used by the root CLI opens a second connection.
  const listing = approvalCommand(["pending", file]);
  expect(JSON.parse(listing)).toEqual(rows);
  expect(listing).not.toContain("private fixture");
  expect(execute).not.toHaveBeenCalled();
  return rows[0].id;
}

it("does not queue ordinary refusals or let an operator grant override them", async () => {
  for (const block of ["quarantine", "deny"] as const) {
    expect((await dispatch({ block })).error).toContain("STOP");
  }
  expect(pending(context.db.raw)).toEqual([]);
  const id = await request();
  approvalCommand(["approve", file, id]);
  expect(execute).not.toHaveBeenCalled();
  expect(approvalCommand(["pending", file])).toBe("[]");

  context.config.registryToolsEnabled = false;
  expect((await dispatch()).error).toContain("unavailable");
  context.config.registryToolsEnabled = true;
  for (const block of ["quarantine", "deny"] as const) {
    expect((await dispatch({ block })).error).toContain("STOP");
  }
  expect(execute).not.toHaveBeenCalled();
  expect((await dispatch()).result).toBe("fixture result");
  expect((await dispatch()).error).toContain("requires_approval: pending");
  expect(pending(context.db.raw)[0].id).not.toBe(id);
  expect(execute).toHaveBeenCalledTimes(1);
});

it("keeps an explicit refusal separate from a changed payload or task", async () => {
  const id = await request();
  approvalCommand(["deny", file, id]);
  expect((await dispatch()).error).toContain(`requires_approval: denied ${id}`);
  expect((await dispatch({ value: "revised" })).error).toContain("requires_approval: pending");
  const [revision] = pending(context.db.raw);
  approvalCommand(["approve", file, revision.id]);
  expect((await dispatch({ value: "revised", task: "task-2" })).error).toContain("requires_approval: pending");
  expect((await dispatch()).error).toContain(`requires_approval: denied ${id}`);
  expect(execute).not.toHaveBeenCalled();
  expect((await dispatch({ value: "revised" })).result).toBe("fixture result");
  expect(execute).toHaveBeenCalledTimes(1);
});

it("spends the grant before invoking a tool, even if it fails", async () => {
  const id = await request();
  approvalCommand(["approve", file, id]);
  execute.mockRejectedValueOnce(new Error("fixture failure"));
  expect((await dispatch()).error).toBe("fixture failure");
  expect((await dispatch()).error).toContain("requires_approval: pending");
  expect(execute).toHaveBeenCalledTimes(1);
});
