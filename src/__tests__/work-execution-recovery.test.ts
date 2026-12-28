import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { executeRound, publishExecutions, CAPABILITY_SHA256 } from "../economy/work/execute.js";
import { decideRound, takeWhatFits } from "../economy/work/decide.js";
import { requestWorkStop, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { executionView } from "../economy/work/execution-views.js";
import * as isolation from "../economy/isolate.js";
import { auditOrders } from "../economy/verify.js";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { recordsIn } from "../economy/work/store.js";
import { readLocalIdentity } from "../identity/local.js";
import { currentWorkEpoch } from "../economy/work/commands.js";
import { financialReport } from "../ledger/reports.js";
import { fits, pretendModel } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";
import type { SourceRequest } from "../economy/work/source.js";
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
const OPENS = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000;
const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `Orders ${n}`, task: `Tidy these orders ${n}`, input: `${header}ORD-${String(n).padStart(6, "0")},1,2024-02-29,ABC-001,Widget /etc/passwd,3,0.10,East\r\n`,
  terms: "Paid on acceptance.", priceCents: 1, feesCents: 0, ...change });
let root: string, place: Place, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], next: string | null;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const round = (signal?: AbortSignal) => executeRound(() => state.raw, registry, signal);
beforeEach(async () => {
  clock = OPENS; ads = [ad(1)]; next = null;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "execution-round-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  source = await pretendSource(() => ({ requests: ads, next })); model = await pretendModel(() => fits());
  registry = WorkRegistry.init(place);
  registry.setLimits(policyFor({ maxOutstanding: 2, sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0 })],
    model: { origin: model.origin, name: "pretend:1b" } }));
  registry.enable();
});
afterEach(async () => {
  await source.close(); await model.close(); state.close(); registry.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

async function unfinished() {
  await decideRound(state.raw, registry);
  const owner = readLocalIdentity(state)!.id;
  const epoch = state.raw.transaction(() => currentWorkEpoch(state.raw) ?? rotateWorkEpoch(state.raw).epoch).immediate();
  const record = recordsIn(state.raw, owner, clock)[0], job = registry.status().taken[0];
  return registry.claimExecution({ taken_id: job.id, owner, epoch, revision: record.revision, last_step: record.step,
    basis_sha256: job.basisSha256, capability_sha256: CAPABILITY_SHA256, input_sha256: record.facts.inputSha256! }, 0);
}
it("reconciles process loss before deciding and waits for a permitted fresh read before retry", async () => {
  await unfinished(); registry.close(); registry = WorkRegistry.open(place);
  expect((await round()).execution).toMatchObject({ started: 0, waits: { fresh_input: 1 } });
  expect(registry.executions().at(-1)).toMatchObject({ state: "interrupted", reason: "process_lost" });
  clock += 15 * MINUTE;
  expect((await round()).execution).toMatchObject({ started: 1, verified: 1 });
  expect(registry.executions().at(-1)?.attempt).toBe(2);
});
it("retires an unfinished acceptance at an epoch change before a new acceptance may run", async () => {
  await unfinished(); state.raw.transaction(() => rotateWorkEpoch(state.raw)).immediate();
  await round();
  expect(registry.executions().at(-1)).toMatchObject({ state: "interrupted", reason: "binding_changed" });
  expect(registry.status().taken[0].state).toBe("expired");
  clock += 15 * MINUTE;
  expect((await round()).execution.verified).toBe(1);
  expect(registry.executions().at(-1)?.taken_id).toBe(2);
});
it("cannot reset protected completion by replacing the public database", async () => {
  await round(); const before = registry.executions();
  state.close(); fs.rmSync(path.join(root, "state.db"));
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state); clock += 15 * MINUTE;
  expect((await round()).execution.started).toBe(0);
  expect(registry.executions()).toEqual(before);
  expect(executionView(state.raw)).toMatchObject({ total: 0 });
});
it("limits transient retries to two starts in an open-hours window", async () => {
  const real = isolation.runStage;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    if (stage === auditOrders) throw new isolation.StageAway("Process unavailable");
    return real(stage, text);
  });
  expect((await round()).execution.interrupted).toBe(1);
  clock += 15 * MINUTE; expect((await round()).execution.interrupted).toBe(1);
  clock += 15 * MINUTE; expect((await round()).execution.started).toBe(0);
  expect(registry.executions().filter(row => row.state === "running")).toHaveLength(2);
});

it("validates public execution history once per publication batch, including an empty retry", () => {
  const owner = readLocalIdentity(state)!.id;
  const epoch = state.raw.transaction(() => rotateWorkEpoch(state.raw).epoch).immediate(), h = "a".repeat(64);
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    sequence: i + 1, taken_id: i + 1, attempt: 1, owner, epoch, revision: 1, last_step: 1,
    basis_sha256: h, capability_sha256: h, input_sha256: h, state: "running" as const, reason: null,
    result_sha256: null, payload: null, at_ms: OPENS, previous_sha256: null, sha256: h,
  }));
  vi.spyOn(registry, "executions").mockReturnValue(rows);
  vi.spyOn(registry, "executionRef").mockReturnValue("r000001");
  const prepared = vi.spyOn(state.raw, "prepare");
  const started = performance.now();
  publishExecutions(state.raw, registry); const first = performance.now();
  prepared.mockClear();
  publishExecutions(state.raw, registry); const retry = performance.now();
  const scans = prepared.mock.calls.filter(([sql]) => sql === "SELECT * FROM work_execution_views ORDER BY sequence").length;
  console.log(JSON.stringify({ publicationRows: 1000, firstMs: Math.round(first-started), noNewMs: Math.round(retry-first), fullScansOnRetry: scans }));
  expect(scans).toBe(1);
}, 20_000);
