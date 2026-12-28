/** AFTERZERO takes only jobs that it can finish and send (E4e.1): their file passes the whole check, their result finds room, and their ad can be
 * looked at again before the deadline. Pretend source, pretend model, pretend clock. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanOrders } from "../economy/cleanup.js";
import { verifyCleanup } from "../economy/verify.js";
import { executeRound } from "../economy/work/execute.js";
import { resultDigest } from "../economy/work/execution-records.js";
import { minutesFor } from "../economy/work/judge.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { WorkRegistry, type Place } from "../economy/work/protected-store.js";
import type { SourceRules } from "../economy/work/rules.js";
import type { SourceRequest } from "../economy/work/source.js";
import { listRequests, sha256 } from "../economy/work/store.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { fits, pretendModel } from "./work-model-server.js";
import { decided, policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
const OPENS = Date.parse("2026-12-28T05:00Z"), MINUTE = 60_000, DAY = 1_440 * MINUTE;
const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const row = (n: number, change: Partial<Record<"date" | "sku" | "description" | "units" | "price" | "region", string>> = {}) => {
  const { date, sku, description, units, price, region } = { date: "2024-02-29", sku: "PAD-123", description: "Paper pad", units: "2", price: "1.50", region: "North", ...change };
  return `ORD-${String(n).padStart(6, "0")},1,${date},${sku},${description},${units},${price},${region}\r\n`;
};
const minute = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
let root: string, registry: WorkRegistry, state: ReturnType<typeof createDatabase>, clock: number, ads: object[], reads: number[];
let source: Awaited<ReturnType<typeof pretendSource>>, model: Awaited<ReturnType<typeof pretendModel>>;
const round = () => executeRound(() => state.raw, registry);
const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, { title: `Orders ${n}`, task: `Tidy these orders ${n}`, input: header + row(n), terms: "Paid on acceptance.", priceCents: 1, feesCents: 0, ...change });
const limits = (rules: Partial<SourceRules> = {}, change: Partial<WorkPolicy> = {}) => {
  registry.setLimits(policyFor({ sources: [rulesFor(source.origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, ...rules })], model: { origin: model.origin, name: "pretend:1b" }, ...change }));
  registry.enable();
};
const states = () => registry.status().taken.map(job => job.state);
beforeEach(async () => {
  clock = OPENS; ads = []; reads = [];
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-finishable-")));
  fs.mkdirSync(path.join(root, "home"), { mode: 0o700 }); vi.stubEnv("HOME", path.join(root, "home"));
  state = createDatabase(path.join(root, "state.db")); getOrCreateLocalIdentity(state);
  // As many ads on a page as its 256 KiB take. Whole files stand in them.
  source = await pretendSource(cursor => {
    const from = Number(cursor ?? 0); let to = from, size = 0; if (!from) reads.push(clock);
    while (to < ads.length && (size += JSON.stringify(ads[to]).length + 1) < 250_000) to++;
    return { requests: ads.slice(from, to), next: to < ads.length ? String(to) : null };
  }); model = await pretendModel(() => fits());
  const place: Place = { root: path.join(root, "private"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  registry = WorkRegistry.init(place); limits();
});
afterEach(async () => {
  await source.close(); await model.close(); state.close(); registry.close(); vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true });
});

describe("a cell that a spreadsheet would run", () => {
  it.each([["units -3", { units: "-3" }, "units: -3"], ["a dash for a blank", { description: "-" }, "description: -"], ["price -5.00", { price: "-5.00" }, "unit_price_usd: -5.00"],
    ["@ in front", { description: " @pad" }, "description: @pad"], ["a formula", { description: "=1+1" }, "description: =1+1"], ["a plus", { region: "+North" }, "region: +North"],
  ] as const)("sets its row aside and finishes the others: %s", async (_, change, shown) => {
    ads = [ad(1, { input: header + row(1) + row(2, change) + row(3) })];
    expect((await round()).execution).toMatchObject({ started: 1, verified: 1, failed: 0 });
    const { candidate } = JSON.parse(registry.executions().at(-1)!.payload!) as { candidate: { cleaned: string; accounting: string; exceptions: string } };
    expect(candidate.cleaned).toBe(header + row(1) + row(3));
    expect(candidate.exceptions.split("\r\n")).toHaveLength(3); expect(candidate.exceptions).toContain(shown);
    for (const text of Object.values(candidate)) for (const cell of text.split(/,|\r\n/)) expect(cell.replace(/^"/, "").trimStart()).not.toMatch(/^[-+=@]/);
  });
  it("still refuses it in what goes out", () => {
    const input = header + row(1) + row(2, { units: "-3" }), made = JSON.parse(cleanOrders(input)), digest = sha256(["work-input-1", input]);
    expect(verifyCleanup(input, made, digest)).toMatchObject({ kept: 1 });
    for (const name of ["cleaned", "accounting", "exceptions"]) {
      for (const start of ["-", "+", "=", "@"]) expect(() => verifyCleanup(input, { ...made, [name]: made[name].replace(/\r\n[^,]/, `\r\n${start}`) }, digest)).toThrow();
    }
  });
});

describe("the size of what comes out", () => {
  /** Bad rows with descriptions so long that the exceptions come to exactly this many bytes. The other two outputs stay far below the limit. */
  const exceptions = (bytes: number) => {
    const rows = Array.from({ length: 900 }, () => 81), text = () => header + rows.map((letters, i) => row(i + 1, { date: "31/12/24", description: "W".repeat(letters) })).join("");
    let missing = bytes - (JSON.parse(cleanOrders(text())) as { exceptions: string }).exceptions.length;
    for (let i = 0; missing > 0; i++) { const more = Math.min(47, missing); rows[i] += more; missing -= more; }
    return text();
  };
  it("takes and finishes a file at the limit", async () => {
    const input = exceptions(200_000); expect(JSON.parse(cleanOrders(input)).exceptions).toHaveLength(200_000);
    ads = [ad(1, { input })]; expect((await round()).execution).toMatchObject({ started: 1, verified: 1, failed: 0 });
  });
  it("leaves a file one byte above it", async () => {
    const input = exceptions(200_001); expect(() => cleanOrders(input)).toThrow(); expect(minutesFor(input)).toBeNull();
    ads = [ad(1, { input }), ad(2)]; expect((await round()).execution).toMatchObject({ started: 1, verified: 1, failed: 0 }); expect(states()).toEqual(["completed"]);
  });
});

describe("a deadline and the next look at the ad", () => {
  const late = async (due: number) => { ads = [ad(1, { due: minute(due) })]; const { round: { taken }, execution } = await round(); return { taken: taken.length, late: execution.waits.late_look ?? 0 }; };
  it.each([[20, 0], [61, 0], [62, 1], [300, 1]])("with one read an hour and %i minutes left: taken %i", async (left, taken) => {
    limits({ everyMinutes: 60 }); expect(await late(OPENS + left * MINUTE)).toEqual({ taken, late: 1 - taken }); expect(states()).toEqual(taken ? ["completed"] : []);
    expect(listRequests(state.raw)[0]).toMatchObject({ state: "ready" }); // It is not refused for good: another source interval may still suit it.
  });
  it.each([[1, 0], [2, 1]])("counts only the hours in which it works: due %i minutes after the next opening, taken %i", async (after, taken) => {
    limits({ everyMinutes: 60 }); clock = OPENS + 450 * MINUTE; // The next read would be due half an hour after closing.
    expect(await late(OPENS + DAY + after * MINUTE)).toEqual({ taken, late: 1 - taken });
  });
  it("goes on past midnight when the hours do", async () => {
    clock = Date.parse("2026-12-28T23:30Z"); limits({ everyMinutes: 60 }, { window: { startMinuteUtc: 1_320, minutes: 240 } });
    expect(await late(Date.parse("2026-12-29T00:31Z"))).toEqual({ taken: 0, late: 1 });
    limits({ everyMinutes: 60, newPerDay: 199 }, { window: { startMinuteUtc: 1_320, minutes: 240 } }); clock += 60 * MINUTE;
    expect(await late(Date.parse("2026-12-29T01:32Z"))).toEqual({ taken: 1, late: 0 });
  });
  it("does not count on a source whose review ends before", async () => {
    limits({ everyMinutes: 60, validUntil: minute(OPENS + 60 * MINUTE) }); ads = [ad(1, { due: minute(OPENS + 300 * MINUTE) }), ad(2, { due: "open" })];
    expect(await round()).toMatchObject({ round: { taken: [] }, execution: { started: 0, waits: { late_look: 2 } } });
  });
  it("does not matter without a deadline", async () => {
    limits({ everyMinutes: 10_080 }); ads = [ad(1, { due: "open" })]; expect((await round()).round.taken).toHaveLength(1);
  });
});

/** Results of nearly a full slot each, so that the store fills. */
function fill(from: number, count: number): void {
  const input = header + row(1);
  for (let n = from; n < from + count; n++) {
    const basisSha256 = sha256(["fill", n]), answer = registry.take([decided(500 + n, { basisSha256 })]), head = registry.executions().length;
    if (!("taken" in answer)) throw new Error("Not taken.");
    const [job] = answer.taken;
    const claim = registry.claimExecution({ taken_id: job.id, owner: "filler", epoch: "e".repeat(64), revision: 1, last_step: 2, basis_sha256: basisSha256, capability_sha256: "c".repeat(64), input_sha256: sha256(["work-input-1", input]) }, head);
    const payload = JSON.stringify({ source: input, candidate: { cleaned: input, accounting: "", exceptions: "" }, evidence: { pad: "x".repeat(1_040_000) } });
    registry.finishExecution(claim, head + 1, "verified", null, payload, resultDigest(payload));
  }
}
describe("the store", () => {
  it("lets a job in only while its result finds room, and leaves it ready", async () => {
    fill(0, 14); expect(registry.room()).toBe(2); ads = [ad(1), ad(2), ad(3)];
    const { round: { taken }, execution } = await round();
    expect(execution).toMatchObject({ started: 3, verified: 3 }); expect(taken).toHaveLength(3); // Small results give their slots back at once.
    fill(14, 2); expect(registry.room()).toBe(0); ads = [ad(4)]; clock += 15 * MINUTE;
    const full = await round(); expect(full.execution).toEqual({ started: 0, verified: 0, failed: 0, interrupted: 0, waits: { no_room: 1 } });
    expect(full.round).toMatchObject({ taken: [], waits: "places" }); expect(states().filter(each => each === "active")).toEqual([]);
    expect(listRequests(state.raw).at(-1)).toMatchObject({ state: "ready" });
  }, 60_000);
});

/** Chance writes the files and the deadlines. It does not know the rules above. */
describe("a day in which chance writes the ads", () => {
  const [first, last = first] = (process.env.WORK_WORLDS ?? "").split("-").filter(Boolean).map(Number); // A longer search by hand: 1-200.
  it.each(first ? Array.from({ length: last - first + 1 }, (_, i) => first + i) : [1, 7, 18])("world %i: every job that was taken is finished, and its ad comes round again in time", async seed => {
    let at = seed * 0x9e3779b9;
    const chance = () => { at = (at + 0x6d2b79f5) | 0; let t = Math.imul(at ^ (at >>> 15), 1 | at); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
    const one = <T>(...of: T[]): T => of[Math.floor(chance() * of.length)];
    const odd = () => one("-", "-3", "=1+1", "@x", "+5", "", " ", "\"a \"\"b\"\"\"", "\"two\nlines\"", "W".repeat(81 + Math.floor(chance() * 47)));
    let large = 0; // Two at most: each further page of a source costs a real second.
    const file = () => {
      const rows = large < 2 && chance() < 0.2 ? 1_000 : one(1, 6, 40); if (rows === 1_000) large++;
      const bad = one(0, 0.1, 0.5, 1), long = chance() < 0.5, end = one("\r\n", "\n");
      let text = header; // Every field can go wrong, one at a time or all together.
      for (let n = 1; n <= rows; n++) text += row(chance() < 0.05 ? 1 : n, chance() >= bad ? {} : long ? { date: "31/12/24", description: "W".repeat(81 + Math.floor(chance() * 47)) } : { [one("date", "sku", "description", "units", "price", "region")]: odd() });
      text = text.replaceAll("\r\n", end); return chance() < 0.3 ? text.slice(0, -end.length) : text;
    };
    const everyMinutes = one(15, 30, 60); limits({ everyMinutes }); let n = 0, late = 0, taken = 0;
    for (clock = OPENS; clock < OPENS + 480 * MINUTE; clock += everyMinutes * MINUTE) {
      if (n < 24) for (let i = 0; i < 3; i++) ads.push(ad(++n, { input: file(), due: chance() < 0.3 ? "open" : minute(clock + Math.floor(chance() * 4 * everyMinutes + 1) * MINUTE) }));
      const { round: { taken: jobs }, execution } = await round(); taken += jobs.length; late += execution.waits.late_look ?? 0;
      expect(execution).toMatchObject({ failed: 0, interrupted: 0 }); expect(execution.verified).toBe(jobs.length);
      const done = new Set(registry.status().taken.filter(job => job.endedMs !== clock).map(job => job.ref)); // Looked at again just now, so its customer takes it down.
      ads = ads.filter(each => !done.has(listRequests(state.raw).find(known => known.facts.sourceRefSha256 === sha256(["work-source-ref-1", (each as { id: string }).id]))?.ref ?? ""));
    }
    const jobs = registry.status().taken; expect(jobs).toHaveLength(taken); expect(new Set(states())).toEqual(new Set(["completed"]));
    for (const { endedMs, dueMs } of jobs) if (dueMs !== null) expect(reads.some(look => look > endedMs! && look < dueMs)).toBe(true);
    if (first) console.log(`world ${seed}: every ${everyMinutes}, ${n} ads, taken ${taken}, late ${late}, with a deadline ${jobs.filter(job => job.dueMs !== null).length}`);
    else { expect(taken).toBeGreaterThan(5); expect(late).toBeGreaterThan(0); expect(jobs.some(job => job.dueMs !== null)).toBe(true); }
  }, 120_000);
});
