/**
 * Purpose: times one round of the program that sends, and the model's view, after so many delivered and paid jobs (E4f.4).
 * Introduced: HANDOFF.md, session 39 (30.12.2026).
 * Run from the repository root:
 *   cp scripts/debug/e4f-long-history.ts src/__tests__/zz-history.test.ts
 *   JOBS=1000,10000,24000 pnpm exec vitest run src/__tests__/zz-history.test.ts; rm src/__tests__/zz-history.test.ts
 * The old jobs are written straight into the registry with the right digests, its guards put back afterwards; the program then checks them all as it does every row. Everything is pretended.
 */
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { DELIVERY_FIELDS, deliveryDigest } from "../economy/work/delivery-records.js";
import { EXECUTION_FIELDS, executionDigest, REMOVED, restDigest, type Execution } from "../economy/work/execution-records.js";
import { publishDeliveries } from "../economy/work/execute.js";
import { WorkRegistry } from "../economy/work/protected-store.js";
import { SENDING_FIELDS, sendingDigest } from "../economy/work/sending-records.js";
import { sha256 } from "../economy/work/store.js";
import { workView } from "../economy/work/views.js";
import { readLocalIdentity } from "../identity/local.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>>;
beforeEach(async () => { s = await sendingWorld(); s.w.seemsForeign(); });
afterEach(() => s.close());
it.each((process.env.JOBS ?? "1000").split(",").map(Number))("after %i jobs", async jobs => {
  const { w } = s, owner = readLocalIdentity(w.state)!.id, epoch = w.state.raw.transaction(() => rotateWorkEpoch(w.state.raw).epoch).immediate(), at = w.now.ms - 1_000, h = "c".repeat(64);
  w.registry.close(); const db = new Database(path.join(w.place.root, "work.db"));
  const guards = db.prepare<[], { name: string; sql: string }>("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name IN ('taken','seen','executions','deliveries','sendings')").all();
  db.transaction(() => {
    for (const { name } of guards) db.exec(`DROP TRIGGER ${name}`);
    const into = (table: string, fields: readonly string[]) => { const add = db.prepare(`INSERT INTO ${table} (${[...fields, "sha256"].join(",")}) VALUES (${[...fields, "sha256"].map(key => `@${key}`).join(",")})`); return (row: object) => { add.run(row); }; };
    const ran = into("executions", EXECUTION_FIELDS), kept = into("deliveries", DELIVERY_FIELDS), sent = into("sendings", SENDING_FIELDS), last: Record<string, string | null> = { ran: null, kept: null, sent: null }, count = { ran: 0, kept: 0, sent: 0 };
    const FIXED = ["id", "policy", "ref", "revision", "source", "minutes", "netCents", "dueMs", "basisSha256", "startMs", "endMs", "takenMs"];
    const take = db.prepare(`INSERT INTO taken (${[...FIXED, "sha256", "state", "endedMs"].join(",")}) VALUES (${[...FIXED, "sha256", "state", "endedMs"].map(key => `@${key}`).join(",")})`), see = db.prepare("INSERT INTO seen VALUES (?, ?, ?, ?, ?)");
    for (let n = 1; n <= jobs; n++) {
      const basis = sha256(["old", n]), request = `o0001:${sha256(["request", n])}`, job = { id: n, policy: 1, ref: `r${String(100_000 + n)}`, revision: 1, source: "o0001", minutes: 20, netCents: 1, dueMs: null, basisSha256: basis, startMs: at - 1, endMs: at + 1, takenMs: at };
      take.run({ ...job, sha256: sha256(["work-taken-1", ...FIXED.map(name => job[name as keyof typeof job])]), state: "completed", endedMs: at }); see.run(n, basis, request, at, sha256(["work-seen-1", n, basis, request, at]));
      const run = (change: object): Execution => { const row = { sequence: ++count.ran, taken_id: n, attempt: 1, owner, epoch, revision: 1, last_step: 1, basis_sha256: basis, capability_sha256: h, input_sha256: h, state: "running", reason: null, result_sha256: null, payload: null, at_ms: at, previous_sha256: last.ran, ...change } as Omit<Execution, "sha256">, done = { ...row, sha256: executionDigest(row) }; last.ran = done.sha256; ran(done); return done; };
      run({}); const done = run({ state: "verified", result_sha256: h, payload: REMOVED }), of = { taken_id: n, execution: done.sequence, at_ms: at };
      const keep = (change: object) => { const row = { sequence: ++count.kept, ...of, state: "packed", reason: null, recipient: null, ad_sha256: null, package_sha256: null, package_bytes: null, rest_sha256: null, previous_sha256: last.kept, ...change } as Parameters<typeof deliveryDigest>[0]; last.kept = deliveryDigest(row); kept({ ...row, sha256: last.kept }); };
      keep({ recipient: request, ad_sha256: h, package_sha256: h, package_bytes: 100 }); keep({ state: "withdrawn", reason: "delivered", rest_sha256: restDigest(done) });
      const go = (change: object) => { const row = { sequence: ++count.sent, ...of, state: "sending", reason: null, recipient: request, package_sha256: h, package_bytes: 100, receipt_sha256: null, payer: null, cents: null, payment: null, previous_sha256: last.sent, ...change } as Parameters<typeof sendingDigest>[0]; last.sent = sendingDigest(row); sent({ ...row, sha256: last.sent }); };
      const payer = `0x${"a".repeat(40)}`; go({}); go({ state: "delivered", receipt_sha256: h, payer, cents: 1 }); go({ state: "accepted", receipt_sha256: h }); go({ state: "paid", payer, cents: 1, payment: `0x${sha256(["transfer", n])}:1` });
    }
    for (const { sql } of guards) db.exec(sql);
  })(); db.close(); w.registry = WorkRegistry.open(w.place);
  const timed = async (what: string, work: () => unknown) => { const began = performance.now(); const made = await work(); said[what] = Math.round(performance.now() - began); return made; }, said: Record<string, number> = {};
  await timed("publishFirst", () => publishDeliveries(w.state.raw, w.registry)); await timed("publishAgain", () => publishDeliveries(w.state.raw, w.registry));
  const text = String(await timed("view", () => workView(w.state.raw, "prepare_delivery", {}))); expect(JSON.parse(text)).toMatchObject({ total: jobs, counts: { delivered: jobs, accepted: jobs, paid: jobs }, omitted: jobs - 50 }); await timed("runView", () => workView(w.state.raw, "run_work", {}));
  await timed("firstRound", () => s.program(1)); await timed("quietRound", () => s.program(1)); w.later(15); w.page.ads = [ad(1)]; await timed("roundWithOneJob", () => s.program(1)); w.later(15); await timed("roundWithOneSending", () => s.program(1));
  expect(s.course().slice(-2)).toEqual(["sending", "delivered"]); expect(JSON.parse(workView(w.state.raw, "prepare_delivery", {}))).toMatchObject({ total: jobs + 1, counts: { delivered: jobs + 1 } });
  console.log(JSON.stringify({ jobs, node: process.version, ms: said }));
}, 900_000);
