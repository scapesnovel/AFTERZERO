/** E4c.4c: pretend worlds of two days with chance in charge. Whatever happens to the ads, the model, the machine, the agent's database and the
 * owner's limits, every job taken was in order when its source last showed it, a job that no longer is loses its place, and a good job that had
 * room was never passed over in silence. The same number always makes the same world.
 *
 * Others than the few below, 1001 to 1096 for example: `WORK_WORLDS=1001-1096 pnpm exec vitest run src/__tests__/work-decide-random.test.ts`,
 * with `WORK_NONSENSE=1` for models that talk nonsense for hours. A world takes about four seconds. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { decideRound } from "../economy/work/decide.js";
import type { Ask } from "../economy/work/judge.js";
import type { WorkPolicy } from "../economy/work/policy.js";
import { requestWorkStop, WorkRegistry, type Place } from "../economy/work/protected-store.js";
import type { SourceRequest } from "../economy/work/source.js";
import { listRequests, sha256 } from "../economy/work/store.js";
import { syntheticOrders } from "../economy/orders.js";
import type { Capacity } from "../hosting/review.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createDatabase } from "../state/database.js";
import { fits } from "./work-model-server.js";
import { policyFor } from "./work-policy-fixture.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed, pretendSource } from "./work-source-server.js";

const world = vi.hoisted(() => ({ capacity: { memoryUsedPct: 10, diskUsedPct: 10 } as Capacity }));
vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => world.capacity }));
const FILE = syntheticOrders(), HEADER = FILE.slice(0, FILE.indexOf("\n") + 1);
const MINUTE = 60_000, DAY = 1_440 * MINUTE, OPENS = Date.parse("2026-12-28T05:00:00Z"), DAYS = 2;
const [FIRST = 0, LAST = FIRST] = (process.env.WORK_WORLDS ?? "").split("-").filter(Boolean).map(Number);
/** Number 1047 is the one in which good jobs were held for hours after the model had talked nonsense. */
const WORLDS: readonly (readonly [seed: number, nonsense: boolean])[] = !FIRST ? [[1, false], [2, false], [5, false], [1_047, true]]
  : Array.from({ length: LAST - FIRST + 1 }, (_, i) => [FIRST + i, process.env.WORK_NONSENSE === "1"] as const);

function chance(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0; let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { hit: (p: number) => next() < p, of: <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)], to: (n: number) => Math.floor(next() * n) };
}
/** What the words of an ad really ask for. The pretend model says so when it answers. */
type Truth = { same_work: boolean | null; other_duties: boolean | null; paid_on_acceptance: boolean | null; needs: string[] };
const GOOD: Truth = { same_work: true, other_duties: false, paid_on_acceptance: true, needs: [] };
const OTHER: readonly Truth[] = ([{ same_work: false }, { same_work: null }, { other_duties: true }, { other_duties: null }, { paid_on_acceptance: false },
  { paid_on_acceptance: null }, { needs: ["contract"] }, { needs: ["hiring"] }] as const).map(each => ({ ...GOOD, ...each }) as Truth);
/** What a source may say besides, any of which keeps a job from being taken or, for the fees and the least amount, makes it worth less. */
const ASIDE: readonly Partial<SourceRequest>[] = [{ upfrontCents: 1 }, { depositCents: 5 }, { rights: "denied" }, { ai: "denied" }, { ai: null }, { access: "blocked" },
  { payout: "blocked" }, { currency: "EUR" }, { feesCents: 60 }, { minimumCents: 90 }, { kind: "design" }, { input: null }, { priceCents: null }];
const IN_ORDER = { status: "open", currency: "USD", rights: "clear", ai: "allowed", access: "ready", payout: "ready", upfrontCents: 0, depositCents: 0 };
type Change = Partial<SourceRequest>;
/** `still`: the rounds since the source last changed it. `repost`: the same words under a new number. */
interface Ad { id: string; n: number; from: number; truth: Truth; change: Change; still: number; repost: boolean }
const refOf = (id: string) => sha256(["work-source-ref-1", id]), at = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";

let root: string, clock: number;
beforeEach(() => {
  clock = OPENS; world.capacity = { memoryUsedPct: 10, diskUsedPct: 10 }; vi.spyOn(Date, "now").mockImplementation(() => clock);
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "work-random-")));
  const home = path.join(root, "home"); fs.mkdirSync(home, { mode: 0o700 }); vi.stubEnv("HOME", home);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

it.each(WORLDS)("world %i takes nothing that is not in order and passes over nothing that is (hours of nonsense: %s)", async (seed, long) => {
  const dice = chance(seed), slips = chance(seed + 1_000_000), ads: Ad[] = [], served = new Map<string, { change: Change; truth: Truth }>(), cancelled = new Set<string>();
  /** How often the words of an ad got no sensible answer, and the round of the last time when the model answered others. */
  const misses = new Map<string, number>(), slipped = new Map<string, number>(), history: string[] = [];
  const place: Place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: process.getuid!() + 1 };
  let files = 0, step = 0, taken = 0, passed = 0, count = 0;
  /** The rounds since something changed for all ads at once. */
  let quiet = 0, nonsense = false, model: "answers" | "fails" | "gone" | "talks" = "answers";
  const fresh = () => { const db = createDatabase(path.join(root, `state-${++files}.db`)); getOrCreateLocalIdentity(db); return db; };
  let state = fresh(), registry = WorkRegistry.init(place), limits: WorkPolicy = policyFor();

  const show = ({ id, n, change, truth }: Ad) => {
    served.set(refOf(id), { change: { ...change }, truth });
    return listed(id, { title: `Shop list ${n}`, task: `Please tidy this one (${n}). ${JSON.stringify(truth)}`, terms: "I pay when it is right.", priceCents: 100, feesCents: 0,
      input: `${HEADER}ORD-${String(n).padStart(6, "0")},1,2024-02-01,PAD-108,Notebook,1,3.95,North\r\n`, ...change });
  };
  const sources = await Promise.all([1, 2].map(from => pretendSource(cursor => {
    const mine = ads.filter(each => each.from === from), start = Number(cursor ?? 0), size = seed % 5 ? 50 : 20; // Two pages cost a real second.
    return { requests: mine.slice(start, start + size).map(show), next: start + size < mine.length ? String(start + size) : null };
  })));
  const ask: Ask = async messages => {
    if (model === "fails" || model === "gone") throw Object.assign(new Error("No model."), model === "gone" ? { code: "ECONNREFUSED" } : {});
    const { title, task } = JSON.parse(messages[1].content) as { title: string; task: string };
    if (model === "talks" || slips.hit(0.06)) { // Also a good model has no sensible answer now and then.
      misses.set(title, (misses.get(title) ?? 0) + 1);
      if (model === "talks") { nonsense = true; slipped.delete(title); } else slipped.set(title, step);
      return "I would love to help!";
    }
    if (nonsense) { nonsense = false; quiet = 0; } // The good hour begins with its first sensible answer.
    return fits(JSON.parse(task.slice(task.indexOf("{"))) as Truth);
  };
  const set = (change: Partial<WorkPolicy> = {}) => {
    limits = policyFor({ model: { origin: "http://127.0.0.1:9102", name: "pretend:1b" }, sources: sources.map(({ origin }, i) =>
      rulesFor(origin, { source: `o000${i + 1}`, tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0 })), ...change });
    registry.setLimits(limits); registry.enable(); quiet = 0;
  };
  const post = (n: number, repost = false) => {
    ads.push({ id: `job-${++count}`, n, from: 1 + dice.to(2), still: 0, repost, change: { priceCents: dice.of([0, 1, 50, 100, 2_500]),
      ...(dice.hit(0.2) ? { due: at(clock + dice.of([5, 40, 300, 3_000]) * MINUTE) } : {}), ...(dice.hit(0.15) ? dice.of(ASIDE) : {}) }, truth: dice.hit(0.7) ? GOOD : dice.of(OTHER) });
  };
  const changes: readonly (() => Change)[] = [() => ({ priceCents: dice.of([0, 1, 75, 300]) }), () => ({ status: "closed" }), () => ({ payout: dice.of(["ready", "blocked"] as const) }),
    () => ({ due: dice.of(["open", null, at(clock + 120 * MINUTE)]) }), () => ({ feesCents: dice.of([0, 20, null]) })];
  const machineBusy = () => (world.capacity.memoryUsedPct ?? 99) > 80 || world.capacity.diskUsedPct === null;

  set();
  try {
    for (; step < DAYS * 40; step++) {
      // 34 rounds in and around the eight open hours, then six over the rest of the day.
      clock = OPENS + Math.floor(step / 40) * DAY + (step % 40 < 34 ? (step % 40) * 15 : 540 + (step % 40 - 34) * 140) * MINUTE + dice.to(60) * 1_000;
      quiet++; for (const ad of ads) ad.still++;
      // The ads: a new one, a change, one taken down and perhaps put up again.
      if (dice.hit(0.6)) post(1_000 * seed + count);
      const some = ads.length ? dice.of(ads) : null;
      if (some && dice.hit(0.25)) { some.still = 0; some.change = { ...some.change, ...dice.of(changes)() }; }
      if (some && dice.hit(0.05)) { ads.splice(ads.indexOf(some), 1); if (dice.hit(0.5)) post(some.n, true); }
      // The model and the machine.
      if (dice.hit(0.03)) { model = dice.of(["answers", "fails", "gone", "talks"] as const); quiet = 0; } else if (model !== "answers" && dice.hit(long ? 0.1 : 0.4)) { model = "answers"; quiet = 0; }
      if (dice.hit(0.02)) { world.capacity = { memoryUsedPct: dice.of([10, 95]), diskUsedPct: dice.of([10, null]) } as Capacity; quiet = 0; } else if (dice.hit(0.3)) {
        if (machineBusy()) quiet = 0;
        world.capacity = { memoryUsedPct: 10, diskUsedPct: 10 };
      }
      // The owner, a new database of the agent and a new start of the program.
      let stopped = false;
      if (dice.hit(0.02)) { requestWorkStop(place); stopped = true; quiet = 0; } else if (!registry.status().on && dice.hit(0.5)) { registry.enable(); quiet = 0; }
      if (dice.hit(0.02)) { set({ minNetCents: dice.of([1, 60]), maxOutstanding: dice.of([2, 24]), window: { startMinuteUtc: 300, minutes: dice.of([120, 480]) } }); stopped = false; }
      if (dice.hit(0.01)) { state.close(); state = fresh(); quiet = 0; for (const ad of ads) ad.still = 0; }
      if (dice.hit(0.05)) { registry.close(); registry = WorkRegistry.open(place); }
      const mine = registry.status().taken.filter(each => each.counts);
      if (mine.length && dice.hit(0.1)) {
        const { id, ref } = dice.of(mine), its = listRequests(state.raw).find(each => each.ref === ref);
        if (its) { registry.cancel(id); cancelled.add(its.facts.sourceRefSha256); }
      }

      history.push(model);
      const before = registry.status(), booked = new Set(before.taken.filter(each => each.counts).map(each => each.id));
      const round = await decideRound(state.raw, registry, undefined, ask);
      const after = registry.status(), active = after.taken.filter(each => each.counts), records = new Map(listRequests(state.raw).map(each => [each.ref, each]));
      const doneMs = clock + active.reduce((sum, each) => sum + each.minutes, 0) * MINUTE, where = `world ${seed}, step ${step}`;
      // Nothing that is not in order, and nothing past a limit.
      if (stopped || !before.on || !before.open || machineBusy()) expect(round.taken, where).toEqual([]);
      for (const job of round.taken) {
        const request = records.get(job.ref)!, { change, truth } = served.get(request.facts.sourceRefSha256)!; taken++;
        expect(truth, where).toEqual(GOOD); expect({ ...IN_ORDER, ...change }, where).toMatchObject(IN_ORDER); expect(change.input, where).not.toBeNull();
        expect(job.netCents, where).toBe((change.priceCents ?? 100) - (change.feesCents ?? 0));
        expect(job.netCents, where).toBeGreaterThanOrEqual(Math.max(limits.minNetCents, change.minimumCents ?? 0));
        if (change.due && change.due !== "open") expect(clock + job.minutes * MINUTE, where).toBeLessThanOrEqual(Date.parse(change.due));
        expect(cancelled.has(request.facts.sourceRefSha256), where).toBe(false); expect(booked.has(job.id), where).toBe(false);
      }
      expect(new Set(active.map(each => each.ref)).size, where).toBe(active.length); expect(active.length, where).toBeLessThanOrEqual(limits.maxOutstanding);
      if (round.taken.length) expect(doneMs, where).toBeLessThanOrEqual(active[0].endMs);
      // A job that is no longer in order has lost its place once its source was read, and a limit is named only when it is reached.
      if (round.reads.length && round.reads.every(each => each.end === "complete")) for (const { ref } of active) {
        const its = records.get(ref)!, ad = ads.find(each => refOf(each.id) === its.facts.sourceRefSha256), why = `${where}: ${ref} keeps its place`; if (!ad) continue;
        const { change } = served.get(refOf(ad.id))!, price = change.priceCents === undefined ? 100 : change.priceCents ?? -1;
        expect({ ...IN_ORDER, ...change }, why).toMatchObject(IN_ORDER); expect(price - (change.feesCents ?? 0), why).toBeGreaterThanOrEqual(limits.minNetCents);
      }
      if (round.waits === "places") expect(active.length, where).toBe(limits.maxOutstanding);
      if (round.waits === "time") expect(doneMs + MINUTE, where).toBeGreaterThan(after.hours!.endMs);
      // Nothing that is in order is passed over in silence once everything has been quiet for a good hour.
      if (quiet >= 5 && !nonsense && model === "answers" && after.on && after.open && round.waits === null) for (const ad of ads) {
        const { change, truth } = ad, net = (change.priceCents === undefined ? 100 : change.priceCents ?? -1) - (change.feesCents === undefined ? 0 : change.feesCents ?? 999_999);
        const good = truth === GOOD && !ad.repost && ad.still >= 4 && Object.entries(IN_ORDER).every(([name, value]) => [undefined, value].includes(change[name as keyof Change] as string | undefined)) &&
          net >= Math.max(limits.minNetCents, change.minimumCents ?? 0) && change.input !== null && change.due !== null && (!change.due || change.due === "open" || Date.parse(change.due) > clock + 600 * MINUTE);
        if (!good || cancelled.has(refOf(ad.id))) continue;
        const title = `Shop list ${ad.n}`, times = misses.get(title) ?? 0; // Words without an answer wait longer each time, at most four hours.
        if (slipped.has(title) && step - slipped.get(title)! < 2 ** Math.min(times - 1, 4) + 4) continue;
        const request = [...records.values()].find(each => each.facts.sourceRefSha256 === refOf(ad.id)), left = round.left.find(each => each.ref === request?.ref)?.why; passed++;
        expect(active.some(each => each.ref === request?.ref) || (left !== undefined && left !== "unseen"), `${where}: ${ad.id} (${JSON.stringify(change)}) is ` +
          `${request ? `${request.ref} ${request.state} ${request.now.reasons.join()}` : "not on record"}, left ${left}, places ${active.length} of ${limits.maxOutstanding}, ` +
          `quiet ${quiet}, still ${ad.still}, without an answer ${times}, model ${history.slice(-12).join()}`).toBe(true);
      }
    }
    if (FIRST) console.log(`world ${seed}: ${count} ads, ${taken} jobs taken, ${passed} times a good job was looked for`);
    else expect(Math.min(taken, passed)).toBeGreaterThan(0); // The worlds chosen here are not empty.
  } finally { registry.close(); state.close(); await Promise.all(sources.map(each => each.close())); }
}, 120_000);
