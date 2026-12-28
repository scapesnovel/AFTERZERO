/**
 * Purpose: a probe of the separate E4d review (doing a job), kept outside the test suite because it is slow.
 * S1 new ads in every round while the model needs 2 to 30 s per answer, S2 what it costs to capture
 * a page of known ads, S3 orders whose result or list of problem rows comes close to the size limits.
 * Introduced: HANDOFF.md, note 36.40 (28.12.2026).
 * Run from the repository root:
 *   cp scripts/debug/e4d-review-more.ts src/__tests__/zz-more.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-more.test.ts; rm src/__tests__/zz-more.test.ts
 *   cat colab-reports/e4d-review-more.txt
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
const OUT = `${process.cwd()}/colab-reports/e4d-review-more.txt`;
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
it.each([2, 5, 10, 15, 30])("S1 new ads every round, model needs %i s per answer", async seconds => {
  perAnswer = seconds * 1000; let n = 1; const log: string[] = [];
  for (let r = 0; r < 8; r++) { ads = [ad(1), ...Array.from({ length: 12 }, () => ad(++n))]; const { round, execution } = await executeRound(() => state.raw, registry);
    log.push(`asked ${round.asked} taken ${round.taken.length} done ${execution.verified} waits ${JSON.stringify(execution.waits)}`); clock += 15 * MINUTE; }
  const t = registry.status(); say("S1", seconds, "s per answer, 8 rounds; first job:", t.taken.find(j => j.id === 1)?.state ?? "(not in list)", "taken", t.total, "done", registry.executions().filter(e => e.state === "verified").length); for (const l of [log[0], log[3], log[7]]) say("   ", l);
}, 200_000);
it.each([40, 200])("S2 a page of %i known ads, cost of the capture", async count => {
  ads = Array.from({ length: count }, (_, i) => ad(i + 1, { task: "Tidy these orders" })); const t0 = performance.now(); await decideRound(state.raw, registry); const t1 = performance.now(); clock += 15 * MINUTE;
  await decideRound(state.raw, registry); const t2 = performance.now(); clock += 15 * MINUTE; const r = await executeRound(() => state.raw, registry); const t3 = performance.now();
  say("S2 ads", count, "first round ms", Math.round(t1 - t0), "known ads ms", Math.round(t2 - t1), "execute round ms", Math.round(t3 - t2), r.execution, "taken", registry.status().total);
}, 200_000);
const rows = (n: number, d: string, bad = false) => header + Array.from({ length: n }, (_, i) => `ORD-${String(i + 1).padStart(6, "0")},1,${bad ? "2024-13-45" : "2024-02-29"},ABC-001,${d},3,0.10,East\r\n`).join("");
it.each([["valid, 80 backslashes", 1000, "\\".repeat(80), false], ["valid, quotes", 1000, `"${'""'.repeat(40)}"`, false], ["all bad date, 60 letters", 1000, "W".repeat(60), true], ["all bad date, 90 letters", 1000, "W".repeat(90), true], ["too long text 100", 1000, "W".repeat(100), false], ["too long text 100", 600, "W".repeat(100), false]] as [string, number, string, boolean][])("S3 %s %i", (label, n, d, bad) => {
  const src = rows(n, d, bad); let c, out = ""; try { c = JSON.parse(isolation.runStage(cleanOrders, src)); } catch (e) { say("S3", label, n, "source", src.length, "PRODUCER REFUSED", (e as Error).message); return; }
  try { const e = verifyCleanup(src, c, sha256(["work-input-1", src])); out = `verified kept ${e.kept} payload ${Buffer.byteLength(JSON.stringify({ source: src, candidate: c, evidence: e }))}`; } catch (e) { out = (e as Error).message; }
  say("S3", label, n, "source", src.length, "cleaned", c.cleaned.length, "accounting", c.accounting.length, "exceptions", c.exceptions.length, "->", out);
}, 60_000);
