/**
 * Purpose: a probe of the separate E4d review (doing a job), kept outside the test suite because it is slow.
 * P1 a stop during a job, P2 and P10 memory short for one look, P2b the agent's database busy once,
 * P3 sixteen unsuited ads before a good one, P4 what a round says it took, P5 to P7 full stores and
 * large files, P8 and P9 full places and unfinished attempts after a restart.
 * Introduced: HANDOFF.md, note 36.40 (28.12.2026).
 * Run from the repository root:
 *   cp scripts/debug/e4d-review-probes.ts src/__tests__/zz-probes.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-probes.test.ts; rm src/__tests__/zz-probes.test.ts
 *   cat colab-reports/e4d-review-probes.txt
 * It asserts nothing: a green run only says that it ran. Compare the lines it writes with
 * e4d-review.proof.txt. Pretend jobs and temporary folders only; it prints no secrets.
 */
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import Sqlite from "better-sqlite3";
import { afterEach, beforeEach, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity, readLocalIdentity } from "../identity/local.js";
import { executeRound, publishExecutions } from "../economy/work/execute.js";
import { decideRound, takeWhatFits } from "../economy/work/decide.js";
import { REGISTRY_VERSIONS, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { executionDigest, executionsOf, EXECUTION_FIELDS, resultDigest, type Execution } from "../economy/work/execution-records.js";
import * as isolation from "../economy/isolate.js";
import { cleanOrders } from "../economy/cleanup.js";
import { auditOrders, verifyCleanup } from "../economy/verify.js";
import { currentWorkEpoch, rotateWorkEpoch } from "../economy/work/commands.js";
import { sha256 } from "../economy/work/store.js";
import { fits, pretendModel } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";
const cap = vi.hoisted(() => ({ now: () => 10 }));
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: cap.now(), diskUsedPct: 10 }) }));
const OPENS = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000, out: string[] = [];
const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const ad = (n: number, change: object = {}) => listed(`job-${n}`, { title: `Orders ${n}`, task: `Tidy these orders ${n}`,
  input: `${header}ORD-${String(n).padStart(6, "0")},1,2024-02-29,ABC-001,Widget,3,0.10,East\r\n`, terms: "Paid on acceptance.", priceCents: 1, feesCents: 0, ...change });
let root: string, place: Place, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[];
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const OUT = `${process.cwd()}/colab-reports/e4d-review-probes.txt`;
fs.mkdirSync("colab-reports", { recursive: true }); fs.rmSync(OUT, { force: true });
const say = (...a: unknown[]) => { fs.appendFileSync(OUT, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ") + "\n"); };
const live = () => [...new Map(registry.executions().map(r => [r.taken_id, r.state])).values()].includes("running");
const states = () => registry.status().taken.map(t => t.state).join(",");
beforeEach(async () => {
  clock = OPENS; ads = [ad(1)]; cap.now = () => 10;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zz-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  source = await pretendSource(() => ({ requests: ads, next: null })); model = await pretendModel(() => fits());
  registry = WorkRegistry.init(place);
  registry.setLimits(policyFor({ maxOutstanding: 2, sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0 })], model: { origin: model.origin, name: "pretend:1b" } }));
  registry.enable();
});
afterEach(async () => { await source.close(); await model.close(); state.close(); registry.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
const round = (signal?: AbortSignal) => executeRound(() => state.raw, registry, signal);
const tryRound = async (agent = () => state.raw) => { try { return (await executeRound(agent, registry)).execution; } catch (e) { return `REJECTED ${(e as Error).constructor.name} ${(e as { reason?: string }).reason ?? (e as Error).message}`; } };

it("P1 a stop that comes through the event loop, like SIGTERM", async () => {
  ads = [1, 2, 3, 4].map(n => ad(n)); const abort = new AbortController(), real = isolation.runStage; let asked = false, after = 0;
  vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => { const r = real(stage, text);
    if (live()) { if (asked) after++; else { asked = true; setImmediate(() => abort.abort()); } } return r; });
  const r = await round(abort.signal); say("P1", r.execution, "children started after the stop was asked:", after, "aborted seen:", abort.signal.aborted, states());
}, 60_000);
it.each([1, 2, 3, 4, 5])("P2 memory is short for one look, gate %i", async k => {
  let n = 0; cap.now = () => live() && ++n === k ? 99 : 10;
  const a = await tryRound(), last = registry.executions().at(-1); cap.now = () => 10; clock += 15 * MINUTE; const b = await tryRound();
  say("P2 gate", k, a, last?.state, last?.reason, "| next round", b, states());
}, 60_000);
it.each([1, 2, 3, 4, 5])("P2b agent db busy once, gate %i", async k => {
  let n = 0; const agent = () => { if (live() && ++n === k) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" }); return state.raw; };
  const a = await tryRound(agent), last = registry.executions().at(-1); clock += 15 * MINUTE; const b = await tryRound();
  say("P2b gate", k, a, last?.state, last?.reason, "| next round", b, states());
}, 60_000);
it.each(["rights", "model"])("P3 sixteen unsuited ads stand before a good one (%s)", async kind => {
  ads = [...Array.from({ length: 16 }, (_, n) => ad(n + 1, kind === "rights" ? { rights: "denied" } : { title: "Translate" })), ad(17)];
  if (kind === "model") { await model.close(); model = await pretendModel(a => fits(a.title === "Translate" ? { same_work: false } : {}));
    registry.setLimits(policyFor({ maxOutstanding: 2, sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0 })], model: { origin: model.origin, name: "pretend:1b" } })); registry.enable(); }
  const seen = []; for (let i = 0; i < 4; i++) { seen.push((await round()).execution); clock += 15 * MINUTE; }
  say("P3", kind, seen, states());
}, 60_000);
it("P4 what the round says it took", async () => { ads = [1, 2, 3, 4].map(n => ad(n)); const r = await round(); say("P4 taken in the round's own report", r.round.taken.length, "really taken", registry.status().total, "started", r.execution.started); }, 60_000);
it.each([250, 500, 1000])("P5 publishing with %i old rows", count => {
  state.raw.transaction(() => { if (!currentWorkEpoch(state.raw)) rotateWorkEpoch(state.raw); }).immediate();
  const owner = readLocalIdentity(state)!.id, epoch = currentWorkEpoch(state.raw)!, h = "a".repeat(64);
  const rows = Array.from({ length: count }, (_, i) => ({ sequence: i + 1, taken_id: i + 1, attempt: 1, owner, epoch, revision: 1, last_step: 1, basis_sha256: h, capability_sha256: h, input_sha256: h, state: "running", reason: null, result_sha256: null, payload: null, at_ms: OPENS, previous_sha256: null, sha256: h })) as unknown as Execution[];
  vi.spyOn(registry, "executions").mockReturnValue(rows); vi.spyOn(registry, "executionRef").mockReturnValue("r000001");
  const t0 = performance.now(); publishExecutions(state.raw, registry); const t1 = performance.now(); publishExecutions(state.raw, registry); const t2 = performance.now();
  say("P5 rows", count, "first ms", Math.round(t1 - t0), "nothing new ms", Math.round(t2 - t1));
}, 300_000);
it("P6 one replay of a full result store", () => {
  const db = new Sqlite(":memory:"), sql = REGISTRY_VERSIONS[3]; db.exec("CREATE TABLE taken(id INTEGER PRIMARY KEY) STRICT;"); db.pragma("foreign_keys = OFF"); db.exec(sql.slice(0, sql.indexOf("CREATE TRIGGER")));
  const h = "b".repeat(64), src = ("ORD-000001,1,2024-02-29,ABC-001,Widget,3,0.10,East\r\n").repeat(750), put = db.prepare(`INSERT INTO executions (${[...EXECUTION_FIELDS, "sha256"].join(",")}) VALUES (${[...EXECUTION_FIELDS, "sha256"].map(k => "@" + k).join(",")})`);
  let before: string | null = null, seq = 0, bytes = 0; const input = sha256(["work-input-1", src]);
  const payload = JSON.stringify({ source: src, candidate: { cleaned: src, accounting: src.slice(0, 20_000), exceptions: "x\r\n" }, evidence: { kept: 1 } });
  for (let id = 1; bytes < 15 * 1_048_576; id++) for (const state of ["running", "verified"] as const) {
    const row = { sequence: ++seq, taken_id: id, attempt: 1, owner: "o", epoch: h, revision: 1, last_step: 1, basis_sha256: h, capability_sha256: h, input_sha256: input, state, reason: null, result_sha256: state === "verified" ? resultDigest(payload) : null, payload: state === "verified" ? payload : null, at_ms: OPENS, previous_sha256: before };
    before = executionDigest(row as never); put.run({ ...row, sha256: before }); if (state === "verified") bytes += Buffer.byteLength(payload); }
  const t = performance.now(); executionsOf(db); say("P6 rows", seq, "MiB", (bytes / 1_048_576).toFixed(1), "one replay ms", Math.round(performance.now() - t));
}, 120_000);
it.each([100, 118])("P7 a thousand LF rows with %i-character descriptions", width => {
  const source = header.replace("\r\n", "\n") + Array.from({ length: 1000 }, (_, i) => `ORD-${String(i + 1).padStart(6, "0")},1,2024-02-29,ABC-001,${"W".repeat(width)},3,0.10,East\n`).join("");
  let produced = "", verdict = "";
  try { const c = JSON.parse(isolation.runStage(cleanOrders, source)); produced = `cleaned ${c.cleaned.length}`; try { verifyCleanup(source, c, sha256(["work-input-1", source])); verdict = "verified"; } catch (e) { verdict = (e as Error).message; } } catch (e) { produced = `producer: ${(e as Error).message}`; }
  say("P7 bytes", source.length, produced, verdict);
}, 60_000);
it("P8 all places full after a restart", async () => { ads = [1, 2, 3].map(n => ad(n)); await decideRound(state.raw, registry); const s = states(); clock += 15 * MINUTE; const r = await round(); say("P8", s, "->", r.execution, states()); }, 60_000);
it("P9 an unfinished attempt after its real deadline, acceptance-only program", async () => {
  ads = [ad(1, { due: "2026-12-28T05:30Z" })]; vi.spyOn(registry, "finishExecution").mockImplementation(() => { throw new Error("killed"); });
  await tryRound(); vi.mocked(registry.finishExecution).mockRestore(); clock += 31 * MINUTE; const w = takeWhatFits(state.raw, registry); say("P9 31 min later:", states(), "waits", w.waits, "latest", registry.executions().at(-1)?.state);
}, 60_000);
it.each([1, 2, 3, 4, 5, 6])("P10 a refused file while memory is short for one look, %i", async k => {
  const real = isolation.runStage; vi.spyOn(isolation, "runStage").mockImplementation((stage, text) => { if (stage === auditOrders) throw new Error("no"); return real(stage, text); });
  let n = 0; cap.now = () => live() && ++n === k ? 99 : 10; const a = await tryRound(); say("P10 look", k, a, "left unfinished:", live());
}, 60_000);
