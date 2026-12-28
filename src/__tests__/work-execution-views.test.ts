import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { checkExecutionViews, executionView, publishExecution } from "../economy/work/execution-views.js";
import { workView, WORK_UNAVAILABLE } from "../economy/work/views.js";
import { executionDigest, type Execution } from "../economy/work/execution-records.js";
let state: ReturnType<typeof createDatabase>, owner: string, epoch: string;
const head = { store: "a".repeat(64), generation: 4 };
function event(n = 1, change: Partial<Execution> = {}): Execution {
  const row = { sequence: n, taken_id: n, attempt: 1, owner, epoch, revision: 1, last_step: 2,
    basis_sha256: "b".repeat(64), capability_sha256: "c".repeat(64), input_sha256: "d".repeat(64),
    state: "running" as const, reason: null, result_sha256: null, payload: null, at_ms: Date.now(), previous_sha256: null, ...change };
  return { ...row, sha256: executionDigest(row) };
}
beforeEach(() => {
  state = createDatabase(":memory:"); owner = getOrCreateLocalIdentity(state).id;
  epoch = state.raw.transaction(() => rotateWorkEpoch(state.raw).epoch).immediate();
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("No transport"); }));
});
afterEach(() => { expect(fetch).not.toHaveBeenCalled(); state.close(); vi.unstubAllGlobals(); });
it("publishes idempotently after the private commit and reveals no payload", () => {
  const first = event(); publishExecution(state.raw, head, "r000001", first);
  publishExecution(state.raw, { ...head, generation: 5 }, "r000001", first);
  expect(checkExecutionViews(state.raw)).toHaveLength(1);
  publishExecution(state.raw, head, "r000001", event(2, { taken_id: 1, state: "verified", result_sha256: "e".repeat(64) }));
  const before = state.raw.serialize();
  const view = JSON.parse(workView(state.raw, "run_work", {}));
  expect(view).toMatchObject({ total: 1, counts: { running: 0, verified: 1 }, newest: [{ taken_id: 1, state: "verified" }] });
  expect(JSON.stringify(view)).not.toContain("payload");
  expect(state.raw.serialize()).toEqual(before);
});
it("refuses another identity/epoch, conflicting publication and write/delete", () => {
  expect(() => publishExecution(state.raw, head, "r000001", event(1, { owner: "foreign" }))).toThrow();
  expect(() => publishExecution(state.raw, head, "r000001", event(1, { epoch: "f".repeat(64) }))).toThrow();
  const first = event(); publishExecution(state.raw, head, "r000001", first);
  expect(() => publishExecution(state.raw, head, "r000001", { ...first, state: "verified", result_sha256: "f".repeat(64) })).toThrow();
  expect(() => state.raw.exec("DELETE FROM work_execution_views")).toThrow();
  expect(() => state.raw.exec("UPDATE work_execution_views SET generation=9")).toThrow();
});
it("shows current epoch only without deleting old history", () => {
  publishExecution(state.raw, head, "r000001", event());
  epoch = state.raw.transaction(() => rotateWorkEpoch(state.raw).epoch).immediate();
  expect(executionView(state.raw)).toMatchObject({ total: 0, newest: [] });
  expect(checkExecutionViews(state.raw)).toHaveLength(1);
});
it("counts latest outcomes and bounds complete metadata rows with exact omissions", () => {
  for (let n = 1; n <= 65; n++) publishExecution(state.raw, head, `r${String(n).padStart(6, "0")}`, event(n));
  const view = executionView(state.raw);
  expect(view.total).toBe(65); expect(view.counts.running).toBe(65);
  expect(view.newest.length).toBeLessThanOrEqual(50);
  expect(view.omitted).toBe(65 - view.newest.length); expect(JSON.stringify(view).length).toBeLessThanOrEqual(10_000);
});
it.each(["table", "guard", "row", "identity"])("fails closed for missing or damaged %s", kind => {
  publishExecution(state.raw, head, "r000001", event());
  if (kind === "table") state.raw.exec("DROP TABLE work_execution_views");
  if (kind === "guard") state.raw.exec("DROP TRIGGER work_execution_view_next");
  if (kind === "row") {
    const sql = state.raw.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name = 'work_execution_view_no_update'").pluck().get()!;
    state.raw.exec("DROP TRIGGER work_execution_view_no_update; UPDATE work_execution_views SET digest = '" + "f".repeat(64) + "';");
    state.raw.exec(sql);
  }
  if (kind === "identity") state.raw.exec("DELETE FROM identity");
  expect(() => workView(state.raw, "run_work", {})).toThrow(WORK_UNAVAILABLE);
});
