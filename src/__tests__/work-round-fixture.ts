/** One pretend world for tests of whole rounds: a source, a model, the agent's database, the registry and a clock that only the test moves. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { executeRound } from "../economy/work/execute.js";
import { resultDigest } from "../economy/work/execution-records.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { WorkRegistry, type Place } from "../economy/work/protected-store.js";
import { runWork, type Line } from "../economy/work/service.js";
import type { SourceRules } from "../economy/work/rules.js";
import type { SourceRequest } from "../economy/work/source.js";
import { sha256 } from "../economy/work/store.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { fits, pretendModel } from "./work-model-server.js";
import { decided, policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";

export const OPENS = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000, DAY = 1_440 * MINUTE;
export const HEADER = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
/** One order of its own for each number. */
export const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `Orders ${n}`, task: `Tidy these orders ${n}`, input: `${HEADER}ORD-${String(n).padStart(6, "0")},1,2024-02-29,PAD-123,Paper pad,2,1.50,North\r\n`,
  terms: "Paid on acceptance.", priceCents: 1, feesCents: 0, ...change });
export async function world() {
  const now = { ms: OPENS }, page: { ads: object[]; next: string | null; reply: null | (() => object) } = { ads: [], next: null, reply: null };
  vi.spyOn(Date, "now").mockImplementation(() => now.ms);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-round-"))), home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
  const file = path.join(root, "state.db"), state = createDatabase(file); getOrCreateLocalIdentity(state);
  const source = await pretendSource(cursor => page.reply ? page.reply() : { requests: cursor ? [] : page.ads, next: cursor ? null : page.next }), model = await pretendModel(() => fits());
  const place: Place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  const it = {
    now, page, root, file, state, source, model, place, registry: WorkRegistry.init(place),
    policy: (rules: Partial<SourceRules> = {}, change: Partial<WorkPolicy> = {}): WorkPolicy => policyFor({
      sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, ...rules })], model: { origin: model.origin, name: "pretend:1b" }, ...change }),
    limits(rules: Partial<SourceRules> = {}, change: Partial<WorkPolicy> = {}) { it.registry.setLimits(it.policy(rules, change)); it.registry.enable(); },
    round: (signal?: AbortSignal) => executeRound(() => state.raw, it.registry, signal),
    later(minutes: number) { now.ms += minutes * MINUTE; },
    /** Finished jobs of nearly a full slot each, whose ads are on no page. */
    fill(to: number, from = 0) {
      const input = (ad(1) as unknown as SourceRequest).input!;
      for (let n = from; n < to; n++) {
        const basisSha256 = sha256(["fill", n]), answer = it.registry.take([decided(500 + n, { basisSha256 })]), head = it.registry.executions().length; if (!("taken" in answer)) throw new Error("Not taken.");
        const claim = it.registry.claimExecution({ taken_id: answer.taken[0].id, owner: "filler", epoch: "e".repeat(64), revision: 1, last_step: 2, basis_sha256: basisSha256, capability_sha256: "c".repeat(64), input_sha256: sha256(["work-input-1", input]) }, head);
        const result = JSON.stringify({ source: input, candidate: { cleaned: input, accounting: "", exceptions: "" }, evidence: { pad: "x".repeat(1_040_000) } }); it.registry.finishExecution(claim, head + 1, "verified", null, result, resultDigest(result));
      }
    },
    /** The next answers of the source are these pages, and then the first again. */
    pages(...all: object[][]) { let i = 0; page.reply = () => { const n = i++ % all.length; return { requests: all[n], next: n + 1 < all.length ? `p${n}` : null }; }; },
    /** The program itself, a minute between two rounds. */
    async service(rounds: number, execute = true, each: (round: number) => void = () => {}): Promise<Line[]> {
      const said: Line[] = [], end = new AbortController(); let n = 0; it.registry.close();
      try {
        await runWork(place, file, { once: false, execute, signal: end.signal, say: line => said.push(line), everyMs: 1_000, lookMs: 1_000, rest: async () => { now.ms += MINUTE; each(++n); if (n >= rounds) end.abort(); } });
      } finally { it.registry = WorkRegistry.open(place); }
      return said;
    },
    /** The program wants the agent's database to belong to the model's user. A test has only one user, so the file only seems to. */
    seemsForeign() {
      const real = fs.lstatSync;
      vi.spyOn(fs, "lstatSync").mockImplementation(((each: string, options?: object) => {
        const stat = real(each, options as undefined); return stat && each === file ? Object.assign(Object.create(Object.getPrototypeOf(stat) as object), stat, { uid: place.modelUid }) as fs.Stats : stat;
      }) as typeof fs.lstatSync);
    },
    async close() { await source.close(); await model.close(); state.close(); it.registry.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); },
  };
  it.limits();
  return it;
}
