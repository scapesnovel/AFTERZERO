/** Chance against the one promise of E4f.2: never two packages for one request, by the count of the service. Ads change and close, replies get lost, the service fails, forgets and lies, the
 * program is cut off between any two steps, the owner cancels, stops and brings an older copy of the machine back. The test keeps its own books and does not know how the program decides. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestWorkStop, WorkRegistry } from "../economy/work/protected-store.js";
import { refSha256 } from "../economy/work/rules.js";
import { SentFiles } from "../economy/work/sent-files.js";
import { financialReport } from "../ledger/reports.js";
import { GuardedOrigin } from "../net/guarded-call.js";
import { hash, type Post, type Turn } from "./work-delivery-server.js";
import { ad, DAY, HEADER, MINUTE, OPENS } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>>, w: typeof s["w"], service: typeof s["service"];
beforeEach(async () => { s = await sendingWorld(); ({ w, service } = s); });
afterEach(() => s.close());
type Ad = ReturnType<typeof ad>;
const hashRef = (id: string) => `:${refSha256(id)}`;
/** Each version of an ad has a row of its own, so its package shows what it was made for. */
const row = (n: number, version: number) => `ORD-${String(n).padStart(6, "0")},${version},2024-02-29,PAD-123,Paper pad,2,1.50,North`;
const version = (n: number, v: number, change: object = {}) => ad(n, { input: `${HEADER}${row(n, v)}\r\n`, ...change });

const [from, to = from] = (process.env.WORK_WORLDS ?? "").split("-").filter(Boolean).map(Number); // A longer search by hand: 1-100.
it.each(from ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [1, 4, 7])("world %i: one request gets one package, whatever happens", async seed => {
  let at = seed * 0x9e3779b9;
  const chance = () => { at = (at + 0x6d2b79f5) | 0; let t = Math.imul(at ^ (at >>> 15), 1 | at); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const pick = <T>(all: readonly T[]): T => all[Math.floor(chance() * all.length)];
  const cash = () => ({ ...financialReport(w.state.raw), asOfMs: 0 }), before = cash();
  /** The page as it stands, and which version of each ad that is. */
  const page = new Map<string, { n: number; v: number; open: boolean; dueMs: number | null; ad: Ad }>();
  let books = { cancelled: new Set<string>(), stopped: false }, copy: { place: string; books: typeof books } | null = null, back = 0, calm = false;
  /** How often the machine had been set back when a key came last, and the keys that the service denied although it has them. */
  const last = new Map<string, number>(), denied = new Set<string>(), totals = { posts: 0, kept: 0, again: 0, kills: 0, back: 0, lost: 0, refused: 0, cancelled: 0, unknown: 0, late: 0 };
  const raw = (status: number, headers: Record<string, string> = {}): Turn => ({ status, headers, body: "" });
  service.turn = (post: Post): Turn => {
    const now = page.get(post.request)!, minute = (post.atMs - OPENS) % DAY / MINUTE;
    // Whatever arrives must be allowed at this moment, and be made for the ad as it stands on the page.
    expect(minute >= 0 && minute < 480, "outside the hours").toBe(true); expect(books.stopped, "after a stop").toBe(false); expect(books.cancelled.has(post.request), "after a cancel").toBe(false);
    expect(now.open, "for a closed ad").toBe(true); expect(post.archive.includes(Buffer.from(row(now.n, now.v))), "made for another version").toBe(true); expect(now.dueMs === null || post.atMs < now.dueMs, "after the deadline").toBe(true); expect(hash(post.archive)).toBe(post.sha256);
    const has = service.kept.get(post.key); if (has) { expect(denied.has(post.key) || last.get(post.key)! < back, "again without a reason").toBe(true); totals.again++; } last.set(post.key, back); totals.posts++;
    const luck = calm ? 0 : chance(); if (luck < 0.5) return null; if (luck < 0.62) { totals.lost++; return "lose"; } if (luck < 0.76) return "drop"; if (luck < 0.79) return "refuse";
    if (luck < 0.84) { w.now.ms += 45_000; return null; } // A slow service makes the look old for the next one.
    if (luck < 0.87) { return { body: JSON.stringify({ key: post.key, state: "received", answer: null, payment: null, receipt: { id: "x", request: "job-0", sha256: post.sha256, bytes: post.archive.length, at: "2026-12-28T05:15Z", payer: null, cents: null } }) }; }
    return pick([raw(409), raw(429, { "retry-after": String(Math.floor(chance() * 3_000)) }), raw(500), raw(503), raw(302, { location: "http://127.0.0.1:9/" }), { body: "ok" }, { body: '{"state":"received"}' }]);
  };
  const word = service.word; service.word = key => { const has = service.kept.has(key); if (has && !calm && chance() < 0.08) { denied.add(key); return { key, state: "unknown" }; } denied.delete(key); return word(key); };
  service.question = () => calm || chance() < 0.85 ? null : pick([raw(500) as object, raw(503, { "retry-after": "600" }) as object, { body: "{}" }, "drop"]) as ReturnType<typeof service.question>;
  /** The program is gone from here on: its registry is closed, so nothing it still does is written. */
  let cut: string | null = null; const step = (name: string) => { if (cut !== name) return; cut = null; totals.kills++; w.registry.close(); throw new Error("killed"); };
  const { write } = SentFiles.prototype, { startSending, settleSending } = WorkRegistry.prototype, { call } = GuardedOrigin.prototype;
  vi.spyOn(SentFiles.prototype, "write").mockImplementation(function (this: SentFiles, ...given) { write.apply(this, given); step("file"); });
  vi.spyOn(WorkRegistry.prototype, "startSending").mockImplementation(function (this: WorkRegistry, ...given) { step("before the note"); const made = startSending.apply(this, given); step("noted"); return made; });
  vi.spyOn(WorkRegistry.prototype, "settleSending").mockImplementation(function (this: WorkRegistry, ...given) { step("before the receipt"); const made = settleSending.apply(this, given); step("receipt"); return made; });
  vi.spyOn(GuardedOrigin.prototype, "call").mockImplementation(async function (this: GuardedOrigin, given) { const answer = await call.call(this, given); step(given.method === "POST" ? "reply" : given.path.startsWith("/v1/deliveries") ? "answer" : ""); return answer; });
  let latest: unknown = null; // What the last round said, for a failure.
  const account = () => {
    const packages = new Map<string, Set<string>>(); for (const { post } of service.kept.values()) packages.set(post.request, (packages.get(post.request) ?? new Set()).add(`${post.key}:${post.sha256}`)); for (const [request, each] of packages) expect(each.size, `two packages for ${request}`).toBe(1);
    const ways = w.registry.ways(), keys = new Map(ways.map(each => [w.registry.key(each.recipient), each])); expect(new Set(ways.map(each => each.recipient)).size).toBe(ways.length);
    for (const [key, { state, reason, package_sha256, execution }] of keys) {
      const has = service.kept.get(key); if (state === "delivered") { expect(has?.said, "delivered, but not there").toMatchObject({ state: "received" }); if (reason) expect(back, "another package without a step back").toBeGreaterThan(0); expect(has!.post.sha256 === package_sha256).toBe(reason === null); }
      if (state === "refused") expect(has?.said).toMatchObject({ state: "refused" }); if (state === "delivered" || state === "refused") expect(w.registry.waiting().some(each => each.execution === execution)).toBe(false);
    }
    expect(s.files().every(name => keys.has(name.slice(0, 64)))).toBe(true); expect(cash()).toEqual(before);
  };
  const round = async () => {
    w.page.ads = [...page.values()].map(each => each.ad).sort(() => chance() - 0.5); const had = service.posts.length;
    try { const { sending, delivery, execution, round: it } = await s.round(); latest = { sending, delivery, execution, left: it.left, waits: it.waits }; if (!cut && !books.stopped) expect(sending.sent).toBe(service.posts.length - had); } catch (error) { if (!/killed|withheld/.test((error as Error).message)) throw error; }
    if (service.wrong.length) throw service.wrong[0]; cut = null; s.reopen(); new SentFiles(w.place).sweep(w.registry); account();
  };
  for (let turn = 0; turn < 26; turn++) {
    w.now.ms = Math.max(w.now.ms, OPENS + (turn < 14 ? 0 : DAY) + (turn % 14 + 1) * 15 * MINUTE);
    if (turn < 13) { const n = turn + 1, dueMs = chance() < 0.25 ? w.now.ms + 90 * MINUTE + Math.floor(chance() * 300) * MINUTE : null; page.set(`job-${n}`, { n, v: 1, open: true, dueMs, ad: version(n, 1, dueMs ? { due: `${new Date(dueMs).toISOString().slice(0, 16)}Z` } : {}) }); }
    for (const each of page.values()) if (chance() < 0.16) { const { n } = each, due = (each.ad as unknown as { due: string }).due, luck = chance(); if (luck < 0.35) each.open = !each.open; else if (luck < 0.6) each.v = each.v === 1 ? 2 : 1; each.ad = version(n, each.v, { due, status: each.open ? "open" : "closed" }); }
    if (chance() < 0.08) { const jobs = w.registry.status().taken, job = pick(jobs), found = [...page.keys()].filter(id => w.registry.waiting().some(({ job: { id: it }, request }) => it === job?.id && request?.endsWith(hashRef(id)))); if (job && found.length) { w.registry.cancel(job.id); books.cancelled.add(found[0]); totals.cancelled++; } }
    if (!copy && turn > 5 && chance() < 0.2) copy = { place: s.snapshot(), books: { ...books, cancelled: new Set(books.cancelled) } };
    else if (copy && chance() < 0.2) { s.goBack(copy.place); books = copy.books; copy = null; back++; totals.back++; }
    if (chance() < 0.25) cut = pick(["file", "before the note", "noted", "reply", "before the receipt", "receipt", "answer"]);
    if (chance() < 0.06) { requestWorkStop(w.place); books.stopped = true; await round(); w.registry.enable(); books.stopped = false; w.later(15); }
    await round();
  }
  // From here on all is well: every request is delivered, refused, cancelled, too late or was three times not there. Once a package was noted, its request belongs to that version of the ad
  // (the plan, point 2), so an ad that says something else by now is set back once.
  const there = (id: string) => [...service.kept.values()].find(each => each.post.request === id); calm = true; w.now.ms = OPENS + 2 * DAY;
  for (const again of [false, true]) { for (const [id, each] of page) { each.open = true; each.dueMs = null; if (again && !there(id)) each.v = 3 - each.v; each.ad = version(each.n, each.v); } for (let i = 0; i < 4; i++) { w.later(15); await round(); } }
  const ended = new Map(w.registry.deliveries().filter(each => each.state === "withdrawn").map(each => [each.execution, each.reason])), over = new Map(w.registry.ways().map(each => [each.recipient, ended.get(each.execution)]));
  for (const id of page.keys()) { const has = there(id), reason = [...over].find(([recipient]) => recipient.endsWith(hashRef(id)))?.[1]; totals.kept += has ? 1 : 0; if ((has?.said as { state?: string } | undefined)?.state === "refused") totals.refused++; if (reason === "not_received") totals.unknown++; if (reason === "too_late") totals.late++;
    expect(!!has || books.cancelled.has(id) || reason === "not_received" || reason === "too_late", `${id} is lost: ${reason} ${JSON.stringify({ now: page.get(id)!.v, done: w.registry.waiting().filter(each => each.request?.endsWith(hashRef(id))).map(each => [each.execution, each.sending?.state, each.job.state]), latest })}`).toBe(true); }
  expect(w.registry.ways().filter(each => each.state === "sending" && !denied.size)).toEqual([]);
  if (from) console.log(`world ${seed}: ${JSON.stringify(totals)}`); else { expect(totals.kept).toBeGreaterThan(5); expect(totals.kills).toBeGreaterThan(0); expect(totals.posts).toBeGreaterThan(totals.kept); }
}, 120_000);
