/**
 * Purpose: a probe of the separate E4d review (doing a job), kept outside the test suite because it is slow.
 * T1 and T2 how long jobs that cannot be done keep their places, when their ads stay listed for one
 * more round or vanish before their file was kept.
 * Introduced: HANDOFF.md, note 36.40 (28.12.2026).
 * Run from the repository root:
 *   cp scripts/debug/e4d-review-stuck.ts src/__tests__/zz-stuck.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-stuck.test.ts; rm src/__tests__/zz-stuck.test.ts
 *   cat colab-reports/e4d-review-stuck.txt
 * It asserts nothing: a green run only says that it ran. Compare the lines it writes with
 * e4d-review.proof.txt. Pretend jobs and temporary folders only; it prints no secrets.
 */
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { afterEach, beforeEach, it, vi } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { executeRound } from "../economy/work/execute.js";
import { decideRound } from "../economy/work/decide.js";
import { WorkRegistry, type Place } from "../economy/work/protected-store.js";
import * as isolation from "../economy/isolate.js";
import { cleanOrders } from "../economy/cleanup.js";
import { verifyCleanup } from "../economy/verify.js";
import { sha256 } from "../economy/work/store.js";
import { fits, pretendModel } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
const OPENS = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000;
const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const ad = (n: number, change: object = {}) => listed(`job-${n}`, { title: `Orders ${n}`, task: `Tidy these orders ${n}`,
  input: `${header}ORD-${String(n).padStart(6, "0")},1,2024-02-29,ABC-001,Widget,3,0.10,East\r\n`, terms: "Paid on acceptance.", priceCents: 1, feesCents: 0, ...change });
let root: string, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], perAnswer = 0;
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const OUT = `${process.cwd()}/colab-reports/e4d-review-stuck.txt`;
fs.mkdirSync("colab-reports", { recursive: true }); fs.rmSync(OUT, { force: true });
const say = (...a: unknown[]) => { fs.appendFileSync(OUT, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ") + "\n"); };
beforeEach(async () => {
  clock = OPENS; ads = [ad(1)]; perAnswer = 0;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "zm-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  const place: Place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  source = await pretendSource(() => ({ requests: ads, next: null })); model = await pretendModel(() => { clock += perAnswer; return fits(); });
  registry = WorkRegistry.init(place);
  registry.setLimits(policyFor({ maxOutstanding: 24, sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0 })], model: { origin: model.origin, name: "pretend:1b" } } as never));
  registry.enable();
});
afterEach(async () => { await source.close(); await model.close(); state.close(); registry.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });
it.each([[30, 24], [90, 24], [90, 12]] as [number, number][])("T1 ads stay listed one more round, %i s per answer, %i new", async (seconds, count) => {
  perAnswer = seconds * 1000; let n = 1, prev: ReturnType<typeof ad>[] = []; const log: string[] = [];
  for (let r = 0; r < 8; r++) { const fresh = Array.from({ length: count }, () => ad(++n)); ads = [ad(1), ...prev, ...fresh]; prev = fresh; const { round, execution } = await executeRound(() => state.raw, registry);
    log.push(`${round.asked}/${round.taken.length}/${execution.verified} ${JSON.stringify(execution.waits)}`); clock += 15 * MINUTE; }
  const t = registry.status(); say("T1", seconds, "s,", count, "new a round: taken", t.total, "done", registry.executions().filter(e => e.state === "verified").length, "active", t.taken.filter(j => j.state === "active").length); say("   asked/taken/done", log.join(" | "));
}, 200_000);
it("T2 ads gone before their file was kept: how long the places stay full", async () => {
  perAnswer = 1000; let n = 0; for (let r = 0; r < 3; r++) { ads = Array.from({ length: 24 }, () => ad(++n)); await executeRound(() => state.raw, registry); clock += 15 * MINUTE; }
  const from = clock, seen: string[] = []; let last = -1;
  for (let k = 0; k < 4 * 72; k++) { ads = [ad(++n), ad(++n)]; const { round, execution } = await executeRound(() => state.raw, registry); const act = registry.status().taken.filter(j => j.state === "active" && j.counts).length;
    if (act !== last) { seen.push(`${((clock - from) / 3_600_000).toFixed(1)} h: ${act} active, new ones taken ${round.taken.length} done ${execution.verified} ${JSON.stringify(execution.waits)}`); last = act; } clock += 15 * MINUTE; }
  const one = registry.status().taken[0]; say("T2", seen.slice(0, 12).join(" || ")); say("   planned window h", one && (one.endMs - one.startMs) / 3_600_000, "due h", one && one.dueMs && (one.dueMs - one.startMs) / 3_600_000);
}, 280_000);
