import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { executeRound, publishExecutions } from "../economy/work/execute.js";
import { decideRound, takeWhatFits } from "../economy/work/decide.js";
import { requestWorkStop, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { executionView } from "../economy/work/execution-views.js";
import * as isolation from "../economy/isolate.js";
import { auditOrders } from "../economy/verify.js";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { financialReport } from "../ledger/reports.js";
import { fits, pretendModel } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";
import type { SourceRequest } from "../economy/work/source.js";
const capacity = vi.hoisted(() => ({ memory: 10 }));
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: capacity.memory, diskUsedPct: 10 }) }));
const OPENS = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000;
const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `Orders ${n}`, task: `Tidy these orders ${n}`, input: `${header}ORD-${String(n).padStart(6, "0")},1,2024-02-29,ABC-001,Widget /etc/passwd,3,0.10,East\r\n`,
  terms: "Paid on acceptance.", priceCents: 1, feesCents: 0, ...change });
let root: string, place: Place, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], next: string | null;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const round = (signal?: AbortSignal) => executeRound(() => state.raw, registry, signal);
beforeEach(async () => {
  clock = OPENS; ads = [ad(1)]; next = null; capacity.memory = 10;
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
it("automatically completes sequential jobs, frees places immediately and leaves the books unchanged", async () => {
  ads = [ad(1), ad(2), ad(3), ad(4)];
  const before = financialReport(state.raw);
  const result = await round();
  expect(result.execution).toMatchObject({ started: 4, verified: 4, failed: 0, interrupted: 0 });
  expect(registry.status().taken.every(job => job.state === "completed")).toBe(true);
  expect(registry.executions().filter(row => row.state === "verified")).toHaveLength(4);
  expect(executionView(state.raw)).toMatchObject({ total: 4, counts: { verified: 4, running: 0 } });
  expect(financialReport(state.raw)).toEqual(before);
  expect(source.calls).toEqual(["GET /v1/requests"]); expect(model.seen).toHaveLength(4);
  clock += 15 * MINUTE;
  expect((await round()).execution.started).toBe(0);
  expect(registry.executions()).toHaveLength(8); // No duplicate completion.
});
it("does not execute an old acceptance until a fresh authorized source read is due", async () => {
  await decideRound(state.raw, registry);
  expect((await round()).execution).toMatchObject({ started: 0, waits: { fresh_input: 1 } });
  expect(source.calls).toHaveLength(1);
  clock += 15 * MINUTE;
  expect((await round()).execution.verified).toBe(1);
});
it.each(["closed", "rights", "terms", "input"] as const)("does not inherit an acceptance after changed %s", async kind => {
  await decideRound(state.raw, registry); clock += 15 * MINUTE;
  const changes = kind === "closed" ? { status: "closed" as const } : kind === "rights" ? { rights: "denied" as const } :
    kind === "terms" ? { terms: "Sign a contract" } : { input: "not CSV" };
  ads = [ad(1, changes)];
  // Changed terms are judged again. This model refuses them.
  if (kind === "terms") {
    await model.close(); model = await pretendModel(() => fits({ needs: ["contract"] }));
    // Keep the old port/model policy: an unavailable model cannot authorize changed terms.
  }
  const result = await round();
  expect(result.execution.started).toBe(0); expect(registry.executions()).toHaveLength(0);
});
it("holds an unseen job after a partial/failed scan, rather than treating absence as cancellation", async () => {
  await decideRound(state.raw, registry); clock += 15 * MINUTE; ads = []; next = "same";
  const result = await round();
  expect(result.execution.started).toBe(0);
  expect(registry.status().taken[0].state).toBe("active");
});
it("caps raw capture, then lets completed bases leave room in the next round", async () => {
  ads = Array.from({ length: 20 }, (_, n) => ad(n + 1));
  const first = await round();
  expect(first.execution.verified).toBe(16); expect(first.execution.waits.inputs_omitted).toBe(4);
  clock += 15 * MINUTE;
  expect((await round()).execution.verified).toBe(4);
}, 20_000);
it("leaves observations older than the one-hour limit unclaimed", async () => {
  const result = await executeRound(() => state.raw, registry, undefined, async () => { clock += 61 * MINUTE; return fits(); });
  expect(result.execution).toMatchObject({ started: 0, waits: { fresh_input: 1 } });
});
it.each(["signal", "stop", "epoch", "cancel", "hours", "deadline"] as const)("discards a candidate when %s changes between children", async kind => {
  const abort = new AbortController();
  if (kind === "deadline") ads = [ad(1, { due: "2026-12-28T05:30Z" })];
  const real = isolation.runStage;
  let children = 0;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    expect(state.raw.inTransaction).toBe(false);
    const out = real(stage, text);
    if (registry.executions().some(row => row.state === "running")) {
      children++;
      if (kind === "signal") abort.abort();
      if (kind === "stop") requestWorkStop(place);
      if (kind === "epoch") state.raw.transaction(() => rotateWorkEpoch(state.raw)).immediate();
      if (kind === "cancel") registry.cancel(1);
      if (kind === "hours") clock += 481 * MINUTE;
      if (kind === "deadline") clock += 31 * MINUTE;
    }
    return out;
  });
  expect((await round(abort.signal)).execution).toMatchObject({ started: 1, verified: 0, interrupted: 1 });
  expect(children).toBe(1); expect(registry.executions().at(-1)?.payload).toBeNull();
});
it("stops between audit and idempotence without starting a third child", async () => {
  const real = isolation.runStage; let children = 0;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    const out = real(stage, text);
    if (registry.executions().some(row => row.state === "running")) children++;
    if (stage === auditOrders) requestWorkStop(place);
    return out;
  });
  expect((await round()).execution).toMatchObject({ verified: 0, interrupted: 1 });
  expect(children).toBe(2);
});
it("withholds a package when the verifier is missing", async () => {
  const real = isolation.runStage;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    if (stage === auditOrders) throw new Error("Unavailable verifier");
    return real(stage, text);
  });
  expect((await round()).execution).toMatchObject({ started: 1, failed: 1, verified: 0 });
  expect(registry.executions().at(-1)).toMatchObject({ state: "failed", reason: "verification_failed", payload: null });
});
it("keeps a running job near its actual deadline even when its original whole-job estimate no longer fits", async () => {
  ads = [ad(1, { due: "2026-12-28T05:30Z" })]; const real = isolation.runStage;
  let once = false;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    const out = real(stage, text);
    if (!once && registry.executions().some(row => row.state === "running")) {
      once = true; clock += 25 * MINUTE; takeWhatFits(state.raw, registry);
      expect(registry.status().taken[0].state).toBe("active");
    }
    return out;
  });
  expect((await round()).execution.verified).toBe(1);
});
it("retries public publication without rerunning the already committed result", async () => {
  await round(); const rows = registry.executions();
  publishExecutions(state.raw, registry); publishExecutions(state.raw, registry);
  expect(registry.executions()).toEqual(rows); expect(executionView(state.raw).total).toBe(1);
});

it("sees event-loop cancellation between synchronous children and takes no more jobs", async () => {
  ads = [ad(1), ad(2), ad(3), ad(4)];
  const abort = new AbortController(), real = isolation.runStage; let after = 0, requested = false;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    const out = real(stage, text);
    if (registry.executions().some(row => row.state === "running")) {
      if (requested) after++; else { requested = true; setImmediate(() => abort.abort()); }
    }
    return out;
  });
  const result = await round(abort.signal);
  expect(abort.signal.aborted).toBe(true); expect(after).toBe(0);
  expect(result.execution.verified).toBe(0); expect(registry.status().total).toBe(2);
});
it.each([1, 2, 3, 4, 5])("interrupts rather than permanently failing a one-look database hiccup at gate %i", async at => {
  let calls = 0;
  const agent = () => {
    if ([...new Map(registry.executions().map(row => [row.taken_id, row.state])).values()].includes("running") && ++calls === at)
      throw Object.assign(new Error("Busy briefly"), { code: "SQLITE_BUSY" });
    return state.raw;
  };
  const first = await executeRound(agent, registry);
  expect(first.execution.failed).toBe(0);
  expect(registry.executions().at(-1)?.state).toBe("interrupted");
  clock += 15 * MINUTE; expect((await round()).execution.verified).toBe(1);
});
it("checks measured capacity before claim, not as a reason to condemn a running file", async () => {
  const real = isolation.runStage;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => {
    const out = real(stage, text);
    if (registry.executions().some(row => row.state === "running")) capacity.memory = 99;
    return out;
  });
  expect((await round()).execution).toMatchObject({ started: 1, verified: 1, failed: 0 });
});
it.each(["rights", "other-work"])("does not let sixteen %s ads starve an accepted job", async kind => {
  ads = [...Array.from({ length: 16 }, (_, n) => ad(n+1, kind === "rights" ? { rights: "denied" } : { title: "Translate" })), ad(17)];
  const first = await executeRound(() => state.raw, registry, undefined, async messages =>
    fits(JSON.stringify(messages).includes("Translate") ? { same_work: false } : {}));
  expect(first.execution.verified).toBe(1);
});
it("reports every protected acceptance, including jobs placed after earlier completions", async () => {
  ads = [ad(1), ad(2), ad(3), ad(4)];
  const result = await round();
  expect(result.round.taken).toHaveLength(4); expect(result.round.taken.map(job => job.id)).toEqual([1,2,3,4]);
});
it("captures an already accepted job ahead of sixteen newly ready requests", async () => {
  ads = [ad(17)]; await decideRound(state.raw, registry);
  clock += 15 * MINUTE;
  ads = [...Array.from({ length: 16 }, (_, n) => ad(n+1)), ad(17)];
  await round();
  expect(registry.status().taken.find(job=>job.id===1)?.state).toBe("completed");
}, 20_000);
it("finishes twelve jobs in the same round with a slow CPU model", async () => {
  ads = Array.from({ length: 12 }, (_, n) => ad(n+1));
  const result = await executeRound(() => state.raw, registry, undefined, async () => { clock += 30_000; return fits(); });
  expect(result.execution).toMatchObject({ started: 12, verified: 12, failed: 0 });
}, 20_000);
it("takes only jobs whose file is in this round and leaves uncaptured records without a booked place", async () => {
  ads = Array.from({ length: 24 }, (_, n) => ad(n+1));
  const first = await round();
  expect(first.round.taken).toHaveLength(16);
  expect(first.execution).toMatchObject({ started: 16, verified: 16 });
  expect(registry.status().taken.filter(job=>job.state==="active")).toHaveLength(0);
  expect(state.raw.prepare("SELECT count(DISTINCT ref) FROM work_requests").pluck().get()).toBe(24);
  clock += 15 * MINUTE; ads = [ad(25), ad(26)];
  const next = await round();
  expect(next.round.taken).toHaveLength(2); expect(next.execution.verified).toBe(2);
  expect(registry.status().taken.filter(job=>job.state==="active")).toHaveLength(0);
});
