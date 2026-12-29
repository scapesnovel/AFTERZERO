/** Whole rounds of the mode that sends (E4f.2), against a pretend service that keeps books of its own: a finished job goes back at the next look without a click, once, and whatever is not
 * certain is asked and never guessed. */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as packages from "../economy/work/delivery.js";
import { KEEP_MS } from "../economy/work/delivery-records.js";
import { nothingSent, Outbox } from "../economy/work/sending.js";
import { parseWorkCommand, runWorkCommand, WORK_USAGE } from "../economy/work/owner.js";
import { REGISTRY_VERSIONS, requestWorkStop, WorkRegistry, type Waiting } from "../economy/work/protected-store.js";
import { SentFiles } from "../economy/work/sent-files.js";
import { runWork, workProgram, type Line } from "../economy/work/service.js";
import { WorkSource, type SourceRequest } from "../economy/work/source.js";
import { sha256 } from "../economy/work/store.js";
import { financialReport } from "../ledger/reports.js";
import { GuardedOrigin } from "../net/guarded-call.js";
import { clock } from "./work-clock.js";
import { hash } from "./work-delivery-server.js";
import { ad, DAY, MINUTE, OPENS } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>>, w: typeof s["w"], service: typeof s["service"];
beforeEach(async () => { s = await sendingWorld(); ({ w, service } = s); });
afterEach(() => s.close());
const report = (change: Partial<ReturnType<typeof nothingSent>> = {}) => ({ ...nothingSent(), ...change });
/** The books without the moment they were read. */
const books = () => ({ ...financialReport(w.state.raw), asOfMs: 0 });
const waiting = (): Waiting => w.registry.waiting()[0], ids = () => service.posts.map(each => each.request), key = (n = 1) => service.posts[n - 1].key, file = (n = 1) => path.join(s.folder, `${key(n)}.zip`);
/** Something happens between the note of a sending and the call itself. */
const atTheLastMoment = (event: () => void) => { let done = false; clock.pass = ms => { w.now.ms += ms; if (!done && w.registry.ways().some(each => each.state === "sending")) { done = true; event(); } }; };
/** The service answers the question, but no package gets a connection. */
const noLine = () => { const real = GuardedOrigin.prototype.call; return vi.spyOn(GuardedOrigin.prototype, "call").mockImplementation(function (this: GuardedOrigin, call) { return call.method === "POST" ? Promise.resolve({ kind: "not-sent", reason: "unreachable" }) : real.call(this, call); }); };
/** This program makes another package of the same result by now, as after an update. */
const update = () => { const real = packages.packageOf; return vi.spyOn(packages, "packageOf").mockImplementation((result, kind) => { const archive = Buffer.concat([real(result, kind).archive, Buffer.from("2")]); return { archive, sha256: hash(archive), bytes: archive.length }; }); };

describe("a finished job", () => {
  it("is delivered at the next look, without a click, and is over then", async () => {
    const cash = books(), first = await s.next(ad(1)); expect(first).toMatchObject({ execution: { verified: 1 }, delivery: { packed: 1, clear: 0 } }); expect(first.sending).toEqual(report()); expect([service.asked, service.posts, s.files()]).toEqual([[[]], [], []]);
    const { packed, execution } = waiting(), result = w.registry.result(execution); expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1 }));
    expect(service.posts).toMatchObject([{ request: "job-1", key: w.registry.key(packed!.recipient!), sha256: packed!.package_sha256 }]); expect(service.posts[0].archive.equals(packages.packageOf(result, "synthetic").archive)).toBe(true); expect(hash(service.posts[0].archive)).toBe(packed!.package_sha256);
    expect(s.course()).toEqual(["sending", "delivered"]); expect(w.registry.deliveries().at(-1)).toMatchObject({ state: "withdrawn", reason: "delivered" }); expect(w.registry.waiting()).toEqual([]); expect(() => w.registry.result(execution)).toThrow();
    for (const change of [{}, { priceCents: 9 }, { status: "closed" as const }, {}]) expect(await s.next(ad(1, change))).toMatchObject({ round: { taken: [] }, execution: { verified: 0 }, delivery: { clear: 0 }, sending: report() });
    expect(service.posts).toHaveLength(1); expect(service.kept.size).toBe(1); expect(books()).toEqual(cash); // Delivered is not paid.
    expect(service.calls.slice(0, 5)).toEqual(["GET /v1/requests", "GET /v1/deliveries", "GET /v1/requests", "GET /v1/deliveries", "POST /v1/deliveries"]);
  });
  it("leaves the package as it went out in a private file for 30 days", async () => {
    await s.next(ad(1)); await s.next(ad(1)); expect(s.files()).toEqual([`${key()}.zip`]); expect(fs.readFileSync(file()).equals(service.posts[0].archive)).toBe(true); expect([fs.statSync(s.folder).mode & 0o777, fs.statSync(file()).mode & 0o777]).toEqual([0o700, 0o600]);
    const at = w.registry.ways()[0].at_ms, sweep = () => { new SentFiles(w.place).sweep(w.registry); return s.files().length; }; w.now.ms = at + KEEP_MS - 1; expect(sweep()).toBe(1); w.now.ms = at + KEEP_MS; expect(sweep()).toBe(0);
  });
  it("deletes that file at once when the owner cancels, also after it arrived", async () => {
    await s.next(ad(1)); await s.next(ad(1)); expect(s.files()).toHaveLength(1); w.registry.cancel(1); new SentFiles(w.place).sweep(w.registry); expect(s.files()).toEqual([]);
  });
  it("goes to the nearest deadline first, also when that job was done later", async () => {
    const due = ad(2, { due: "2026-12-28T12:00Z" }); await s.next(ad(1)); await s.next(due); expect([service.posts, w.registry.waiting().map(each => each.job.dueMs !== null)]).toEqual([[], [false, true]]); await s.next(ad(1), due); expect(ids()).toEqual(["job-2", "job-1"]);
  });
  it("goes in the order of the deadlines, a second apart, and each only once", async () => {
    const ads = [ad(1), ad(2, { due: "2026-12-28T12:00Z" }), ad(3, { due: "2026-12-28T09:00Z" }), ad(4)]; await s.next(...ads); expect((await s.next(...ads)).sending).toEqual(report({ sent: 4, delivered: 4 }));
    expect(ids()).toEqual(["job-3", "job-2", ...ids().slice(2)]); expect(new Set(ids()).size).toBe(4); expect(service.posts.slice(1).every((each, i) => each.atMs - service.posts[i].atMs >= 1_000)).toBe(true); expect(new Set(service.posts.map(each => each.key)).size).toBe(4);
  });
  it("goes from every page of a read, after one question", async () => {
    w.pages([ad(1)], [ad(2)], [ad(3)]); w.later(15); await s.round(); w.later(15); service.calls.length = 0; expect((await s.round()).sending).toEqual(report({ sent: 3, delivered: 3 }));
    expect(service.calls).toEqual(["GET /v1/requests", "GET /v1/deliveries", "POST /v1/deliveries", "GET /v1/requests", "POST /v1/deliveries", "GET /v1/requests", "POST /v1/deliveries"]);
  });
  it("does not go while its ad is closed, changed or gone, and goes when it is as it was", async () => {
    await s.next(ad(1)); for (const ads of [[ad(1, { status: "closed" })], [ad(1, { task: "Do more." })], [ad(9)]]) await s.next(...ads); expect(ids()).not.toContain("job-1"); expect(w.registry.waiting()).toHaveLength(3);
    expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1, duplicate: 1 })); expect(ids().filter(each => each === "job-1")).toHaveLength(1); expect(w.registry.waiting()).toMatchObject([{ job: { source: "o0001" }, sending: null }]); // The result for the changed ad is gone, and the owner's line says so.
    expect(service.posts.find(each => each.request === "job-1")!.archive.includes(Buffer.from("ORD-000001"))).toBe(true);
  });
  it("keeps who is to pay and how much, as the receipt names it", async () => {
    service.more = { payer: `0x${"a".repeat(40)}`, cents: 1 }; await s.next(ad(1)); await s.next(ad(1)); expect(w.registry.sendings().at(-1)).toMatchObject({ state: "delivered", payer: `0x${"a".repeat(40)}`, cents: 1 });
  });
});

describe("what comes back", () => {
  beforeEach(async () => { await s.next(ad(1)); });
  it("a refusal: result and file are deleted, and the request is over", async () => {
    service.turn = () => "refuse"; expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, refused: 1 })); expect(s.course()).toEqual(["sending", "refused"]); expect(w.registry.deliveries().at(-1)).toMatchObject({ reason: "refused" }); expect([w.registry.waiting(), s.files()]).toEqual([[], []]);
    service.turn = () => null; expect(await s.next(ad(1))).toMatchObject({ round: { taken: [] }, sending: report() }); expect(service.posts).toHaveLength(1);
  });
  it("no connection: nothing left, and the next clear look sends the same file under the same key", async () => {
    const away = noLine(); expect((await s.next(ad(1))).sending).toEqual(report({ not_sent: 1 })); expect(s.course()).toEqual(["sending", "absent:not_sent"]); expect(s.files()).toHaveLength(1); const was = fs.statSync(path.join(s.folder, s.files()[0])).mtimeMs; away.mockRestore();
    expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1 })); expect(s.files()).toEqual([`${key()}.zip`]); expect(fs.statSync(file()).mtimeMs).toBe(was);
  });
  it.each<[string, () => void]>([["the owner's stop", () => requestWorkStop(w.place)], ["a look that got too old", () => { w.now.ms += 61_000; }], ["the end of the hours", () => { w.now.ms = OPENS + 480 * MINUTE; }]])("%s right before the call: nothing left", async (_name, event) => {
    await s.next(ad(2)); atTheLastMoment(event); const { sending } = await s.next(ad(1), ad(2)); expect(sending).toMatchObject({ sent: 0, not_sent: 1, open: 0 }); expect(["off", "old_look", "hours"].some(why => sending.waits[why] === 1), JSON.stringify(sending.waits)).toBe(true); expect(service.posts).toEqual([]); expect(s.course()).toEqual(["sending", "absent:not_sent"]);
    clock.pass = ms => { w.now.ms += ms; }; w.registry.enable(); w.now.ms = OPENS + DAY; expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1 }));
  });
  it("a lost reply: it stays open, nothing is sent on a guess, and the next question brings the receipt", async () => {
    service.turn = () => "lose"; expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, open: 1 })); expect(s.course()).toEqual(["sending"]); service.turn = () => null;
    expect(await s.next(ad(1))).toMatchObject({ delivery: { clear: 0 }, sending: report({ delivered: 1 }) }); expect(service.asked.at(-1)).toEqual([key()]); expect(service.posts).toHaveLength(1); expect(s.course()).toEqual(["sending", "delivered"]);
  });
  it("a package that never got there: only when the service says so does the same file go again, at once", async () => {
    service.turn = () => "drop"; await s.next(ad(1)); service.turn = () => null; expect(await s.next(ad(1))).toMatchObject({ delivery: { clear: 1 }, sending: report({ not_there: 1, sent: 1, delivered: 1 }) });
    expect(s.course()).toEqual(["sending", "absent:not_there", "sending", "delivered"]); expect(service.posts).toHaveLength(2); expect(service.posts[1].key).toBe(key()); expect(service.posts[1].archive.equals(service.posts[0].archive)).toBe(true);
  });
  const status = (code: number, headers: Record<string, string> = {}) => ({ status: code, headers, body: "" });
  it.each<[string, object]>([["409", status(409)], ["429", status(429)], ["500", status(500)], ["503", status(503)], ["404", status(404)], ["a redirect", status(302, { location: "http://127.0.0.1:9/v1/deliveries" })], ["words", { body: "ok" }], ["a receipt without a field", { body: JSON.stringify({ state: "received" }) }]])("%s: it stays open, and nothing else goes there in that read", async (_name, turn) => {
    await s.next(ad(2)); service.turn = () => turn as never; expect((await s.next(ad(1), ad(2))).sending).toEqual(report({ sent: 1, open: 1, waits: { no_answer: 1 } })); expect(service.posts).toHaveLength(1); const [first] = ids(); service.turn = () => null;
    expect((await s.next(ad(1), ad(2))).sending).toEqual(report({ not_there: 1, sent: 2, delivered: 2 })); expect(ids().slice(1)).toEqual([first === "job-1" ? "job-2" : "job-1", first]); // What was tried less goes first.
  });
  it("a receipt for another key or another request: it stays open and is asked", async () => {
    for (const wrong of [(each: string) => ({ ...service.word(each), key: "f".repeat(64) }), (each: string) => { const word = service.word(each) as { receipt: object }; return { ...word, receipt: { ...word.receipt, request: "job-7" } }; }]) {
      service.turn = post => { service.turn = () => null; service.kept.set(post.key, { post, said: { key: post.key, state: "received", receipt: { id: "r", request: post.request, sha256: post.sha256, bytes: post.archive.length, at: "2026-12-28T05:30Z", payer: null, cents: null }, answer: null, payment: null } }); return { body: JSON.stringify(wrong(post.key)) }; };
      if (!service.posts.length) { expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, open: 1 })); expect((await s.next(ad(1), ad(2))).sending).toEqual(report({ delivered: 1 })); } else { expect((await s.next(ad(2))).sending).toEqual(report({ sent: 1, open: 1 })); expect((await s.next()).sending).toEqual(report({ delivered: 1 })); }
    }
    expect(service.posts).toHaveLength(2);
  });
  it("too late a reply: the call ends, and the package counts as delivered once the service says so", async () => {
    const real = globalThis.setTimeout; vi.spyOn(globalThis, "setTimeout").mockImplementation(((work: () => void, ms?: number, ...rest: []) => real(work, ms === 10_000 ? 40 : ms, ...rest)) as typeof setTimeout); let late: () => void = () => {};
    service.turn = post => post.atMs ? new Promise(done => { late = () => done(null); }) : null; expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, open: 1 })); expect(service.kept.size).toBe(0);
    service.turn = () => null; late(); await new Promise(done => { real(done, 20); }); expect(service.kept.size).toBe(1); expect((await s.next(ad(1))).sending).toEqual(report({ delivered: 1 })); expect(service.posts).toHaveLength(1);
  });
  it("three packages that the service does not know end the job, and its file goes", async () => {
    service.turn = () => "drop"; for (const change of [{}, { not_there: 1 }, { not_there: 1 }]) expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, open: 1, ...change })); expect(s.files()).toHaveLength(1);
    expect((await s.next(ad(1))).sending).toEqual(report({ not_there: 1, not_received: 1 })); expect(w.registry.deliveries().at(-1)).toMatchObject({ reason: "not_received" }); expect(s.files()).toEqual([]); expect(await s.next(ad(1))).toMatchObject({ round: { taken: [] }, sending: report() }); expect(service.posts).toHaveLength(3);
  });
  it("twenty tries without a connection end it too", async () => {
    noLine(); for (let i = 1; i < 20; i++) expect((await s.next(ad(1))).sending).toEqual(report({ not_sent: 1 })); expect((await s.next(ad(1))).sending).toEqual(report({ not_sent: 1, not_received: 1 })); expect(w.registry.waiting()).toEqual([]);
  });
  it("a slow service: what comes behind it is not even noted once the look is too old", async () => {
    await s.next(ad(2)); service.turn = () => { service.turn = () => null; w.now.ms += 61_000; return null; }; expect((await s.next(ad(1), ad(2))).sending).toEqual(report({ sent: 1, delivered: 1, waits: { old_look: 1 } })); expect(s.course()).toEqual(["sending", "delivered"]);
    expect((await s.next(ad(1), ad(2))).sending).toEqual(report({ sent: 1, delivered: 1 }));
  });
  it("a wait that the service asks for stays, also when a later page fails", async () => {
    let page = 0; w.page.reply = () => page++ ? { status: 500, body: "" } : { requests: [ad(1)], next: "p1" }; service.turn = () => status(503, { "retry-after": "7200" }); w.later(15); const { round } = await s.round(); expect(round.reads[0].end).toBe("refused"); expect(round.reads[0].nextMs).toBeGreaterThan(w.now.ms + 119 * MINUTE);
  });
  it("a wait that the service asks for moves the next read of the source", async () => {
    service.turn = () => status(429, { "retry-after": "7200" }); const at = w.now.ms + 15 * MINUTE, { round, execution } = await s.next(ad(1), ad(2, { due: "2026-12-28T07:00Z" }), ad(3)); expect(round.reads[0]).toMatchObject({ end: "complete" }); expect(round.reads[0].nextMs).toBeGreaterThanOrEqual(at + 120 * MINUTE);
    expect(round.taken).toHaveLength(1); expect(execution.waits).toMatchObject({ late_look: 1 }); // The one that is due before then could not be looked at again in time.
    const calls = service.calls.length; for (let i = 0; i < 7; i++) await s.next(ad(1)); expect(service.calls).toHaveLength(calls); service.turn = () => null; w.later(15); expect((await s.next(ad(1))).sending).toEqual(report({ not_there: 1, sent: 1, delivered: 1 }));
  });
});

describe("the question", () => {
  it("must be answered before new work is taken there, and before anything goes there", async () => {
    await s.next(ad(1)); const before = w.registry.deliveries();
    for (const bad of [{ status: 500, body: "" }, { status: 404, body: "" }, { body: "{}" }, { body: '{"deliveries":[{"key":"1","state":"unknown"}]}' }, "drop" as const]) {
      service.question = () => bad; expect(await s.next(ad(1), ad(2))).toMatchObject({ round: { taken: [], reads: [{ end: "complete" }] }, execution: { started: 0, waits: { no_service: 1 } }, delivery: { clear: 1 } }); }
    expect(service.posts).toEqual([]); expect(w.registry.sendings()).toEqual([]); expect(w.registry.deliveries()).toEqual(before); expect((await s.next(ad(1))).sending).toEqual(report({ waits: { no_service: 1 } })); expect(w.registry.executions().filter(each => each.state === "verified")).toHaveLength(1);
    service.question = () => null; expect(await s.next(ad(1), ad(2))).toMatchObject({ execution: { verified: 1 }, sending: { delivered: 1 } }); expect((await s.next(ad(1), ad(2))).sending).toEqual(report({ sent: 1, delivered: 1 }));
  });
  it.each<[string, () => void]>([["a stop", () => requestWorkStop(w.place)], ["the end of the hours", () => { w.now.ms = OPENS + 480 * MINUTE; }]])("does not go out after %s", async (_name, event) => {
    clock.pass = ms => { w.now.ms += ms; clock.pass = () => {}; event(); }; expect((await s.next(ad(1))).round.taken).toEqual([]); expect(service.calls).toEqual(["GET /v1/requests"]);
  });
  it("is asked in every read, writes nothing when nothing is open, and moves the next read when the service wants to wait", async () => {
    await s.next(); await s.next(); expect(service.asked).toEqual([[], []]); const head = w.registry.executionHead(); await s.next(); expect(w.registry.executionHead()).toEqual(head);
    service.question = () => ({ status: 503, headers: { "retry-after": "3600" }, body: "" }); const { round } = await s.next(ad(1)); expect(round.reads[0].nextMs).toBeGreaterThanOrEqual(w.now.ms - MINUTE + 60 * MINUTE); expect(round.taken).toEqual([]);
  });
  it("covers open packages only, the oldest first, up to fifty, of this source and of the last 90 days", async () => {
    await s.next(ad(1)); await s.next(ad(1)); await s.next(ad(1)); expect(service.asked).toEqual([[], [], []]); // One that arrived is not asked about here.
    const row = w.registry.ways()[0], many = Array.from({ length: 60 }, (_, i) => ({ ...row, state: "sending" as const, execution: 1_000 + i, recipient: `${i === 3 ? "o0002" : "o0001"}:${hash(String(i))}`, at_ms: i === 5 ? w.now.ms - 91 * DAY : w.now.ms - DAY }));
    vi.spyOn(w.registry, "ways").mockReturnValue(many); const settled: number[] = []; vi.spyOn(w.registry, "settleSending").mockImplementation(execution => { settled.push(execution); return row; }); await s.next();
    const due = many.filter((_, i) => i !== 3 && i !== 5).slice(0, 50); expect(service.asked.at(-1)).toEqual(due.map(each => w.registry.key(each.recipient))); expect(settled).toEqual(due.map(each => each.execution));
  });
  it("settles what it can and leaves a word about another request alone", async () => {
    await s.next(ad(1)); service.turn = () => "lose"; await s.next(ad(1), ad(2)); await s.next(ad(2)); service.turn = () => null; expect(s.course()).toEqual(["sending", "delivered", "sending"]);
    const word = service.word; service.word = each => { const said = word(each) as { receipt: object }; return { ...said, receipt: { ...said.receipt, request: "job-9" } }; };
    expect(await s.next(ad(3))).toMatchObject({ execution: { verified: 1 }, sending: report({ open: 1 }) }); service.word = word; expect((await s.next(ad(3))).sending).toEqual(report({ delivered: 2, sent: 1 }));
  });
  it("goes on for a job that the owner cancelled: its result and file go at once, and a late receipt still has its place", async () => {
    await s.next(ad(1)); service.turn = () => "lose"; await s.next(ad(1)); service.turn = () => null; const config = path.join(w.root, "config.json"); fs.writeFileSync(config, JSON.stringify({ version: 1, ...w.place }), { mode: 0o600 }); expect(s.files()).toHaveLength(1);
    w.registry.close(); expect(await runWorkCommand(parseWorkCommand(["cancel", config, "1"]))).toMatchObject({ packages: { delivered: 0, refused: 0, notThere: 0, open: 1, oldestOpen: [{ job: 1, since: "2026-12-28T05:30Z" }] } }); expect(s.files()).toEqual([]); w.registry = WorkRegistry.open(w.place); expect(w.registry.waiting()).toEqual([]);
    expect((await s.next(ad(1))).sending).toEqual(report({ delivered: 1 })); expect(s.course()).toEqual(["sending", "delivered"]); expect(s.files()).toEqual([]); expect(service.posts).toHaveLength(1);
    w.registry.close(); try { expect(await runWorkCommand(parseWorkCommand(["status", config]))).toMatchObject({ packages: { delivered: 1, open: 0, oldestOpen: [] } }); } finally { w.registry = WorkRegistry.open(w.place); }
  });
});

describe("what others can see", () => {
  it("cannot be used to work out the key of a package, and another registry has another key", async () => {
    await s.next(ad(1)); const request = waiting().request!, mine = w.registry.key(request), { store } = w.registry.executionHead(); expect(mine).toMatch(/^[0-9a-f]{64}$/); expect(w.registry.key(`${request.slice(0, -1)}${request.endsWith("0") ? "1" : "0"}`)).not.toBe(mine);
    expect(mine).not.toBe(sha256(["work-delivery-key-1", store, request])); const place = { ...w.place, root: path.join(w.root, "other"), witness: path.join(w.root, "other-witness") }, other = WorkRegistry.init(place); try { expect(other.key(request)).not.toBe(mine); } finally { other.close(); }
    await s.next(ad(1)); expect(JSON.stringify(w.state.raw.prepare("SELECT * FROM work_execution_views").all())).not.toContain(mine);
  });
  it("is a status of codes and times: a package that arrived stays there whatever the customer says, and an older registry still has one", async () => {
    await s.next(ad(1)); await s.next(ad(1)); w.registry.settleSending(w.registry.ways()[0].execution, { state: "accepted", receipt_sha256: "7".repeat(64) }); expect(w.registry.ways()).toMatchObject([{ state: "delivered" }]); expect(w.registry.kept().size).toBe(1);
    const config = path.join(w.root, "config.json"); fs.writeFileSync(config, JSON.stringify({ version: 1, ...w.place }), { mode: 0o600 }); expect(await runWorkCommand(parseWorkCommand(["status", config]))).toMatchObject({ packages: { delivered: 1, refused: 0, notThere: 0, open: 0 } });
    const old = { ...w.place, root: path.join(w.root, "old"), witness: path.join(w.root, "old-witness") }; WorkRegistry.init(old).close(); const db = new Database(path.join(old.root, "work.db"));
    db.exec(`DROP TABLE sendings; DROP TABLE deliveries; DROP TRIGGER execution_fixed; DROP TRIGGER taken_next; ${REGISTRY_VERSIONS[3].match(/CREATE TRIGGER (execution_fixed|taken_next) .*?END;/gs)!.join(" ")} PRAGMA user_version = 4;`); db.close();
    const view = WorkRegistry.view(old); try { expect(view.ways()).toEqual([]); } finally { view.close(); }
  });
});

describe("the file of a package", () => {
  it("is deleted when its sending was never noted, also half written, and a name nobody knows stays", async () => {
    await s.next(ad(1)); vi.spyOn(w.registry, "startSending").mockImplementationOnce(() => { throw new Error("full"); }); expect((await s.next(ad(1))).sending).toEqual(report({ waits: { not_noted: 1 } })); expect(s.files()).toHaveLength(1); expect(service.posts).toEqual([]);
    for (const name of [`.replace-${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`, "notes.txt"]) fs.writeFileSync(path.join(s.folder, name), "x", { mode: 0o600 }); new SentFiles(w.place).sweep(w.registry); expect(s.files()).toEqual(["notes.txt"]); expect((await s.next(ad(1))).sending.delivered).toBe(1); expect(s.files()).toHaveLength(2);
  });
  it("is noted anew when this program makes another package by now, and never changes once it was on its way", async () => {
    await s.next(ad(1)); const old = waiting().packed!.package_sha256, newer = update(); service.turn = () => "drop"; await s.next(ad(1)); expect(w.registry.deliveries().map(each => each.package_sha256)).toEqual([old, service.posts[0].sha256]); expect(service.posts[0].sha256).not.toBe(old); newer.mockRestore();
    service.turn = () => null; expect((await s.next(ad(1))).sending.delivered).toBe(1); expect(service.posts[1].archive.equals(service.posts[0].archive)).toBe(true); expect(w.registry.deliveries()).toHaveLength(3);
  });
  it.each(["gone", "damaged", "open to others"])("that is %s is built again, only if that gives the very same bytes", async what => {
    await s.next(ad(1)); service.turn = () => "drop"; await s.next(ad(1)); service.turn = () => null; if (what === "gone") fs.unlinkSync(file()); else if (what === "damaged") fs.writeFileSync(file(), "x"); else fs.chmodSync(file(), 0o644);
    const newer = update(); expect((await s.next(ad(1))).sending).toEqual(report({ not_there: 1, waits: { no_file: 1 } })); expect(service.posts).toHaveLength(1); newer.mockRestore(); expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1 })); expect(service.posts[1].archive.equals(service.posts[0].archive)).toBe(true); expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
  });
  it("that cannot be written sends nothing and ends nothing", async () => {
    await s.next(ad(1)); const full = vi.spyOn(SentFiles.prototype, "write").mockImplementation(() => { throw new Error("full"); }); expect(await s.next(ad(1), ad(2))).toMatchObject({ execution: { verified: 1 }, sending: report({ waits: { no_file: 1 } }) }); expect(w.registry.sendings()).toEqual([]); full.mockRestore(); expect((await s.next(ad(1))).sending.delivered).toBe(1);
  });
});

describe("after an older copy came back", () => {
  it("what it has forgotten goes under the same key and brings the first receipt", async () => {
    await s.next(ad(1)); const copy = s.snapshot(); await s.next(ad(1)); const first = w.registry.sendings().at(-1)!; s.goBack(copy); expect(w.registry.sendings()).toEqual([]);
    expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1 })); expect(new Set(service.posts.map(each => each.key)).size).toBe(1); expect(service.kept.size).toBe(1); expect(w.registry.sendings().at(-1)!.receipt_sha256).toBe(first.receipt_sha256);
  });
  it("another package by now is not taken for ours, and nothing more goes out", async () => {
    await s.next(ad(1)); const copy = s.snapshot(); await s.next(ad(1)); s.goBack(copy); update(); expect((await s.next(ad(1))).sending).toEqual(report({ sent: 1, delivered: 1, other_package: 1 })); expect(s.course()).toEqual(["sending", "delivered:other_package"]); expect(service.kept.size).toBe(1); await s.next(ad(1)); expect(service.posts).toHaveLength(2);
  });
  it("a restored backup stays off, then asks what became of its open package", async () => {
    await s.next(ad(1)); service.turn = () => "drop"; await s.next(ad(1)); service.turn = () => null; const copy = path.join(w.root, "backup"); w.registry.setLimits(w.policy()); w.registry.backup(copy); w.registry.close(); Object.assign(w.place, { root: path.join(w.root, "second") });
    w.registry = WorkRegistry.restore(w.place, copy); expect((await s.next(ad(1))).sending).toEqual(report()); expect(service.posts).toHaveLength(1); w.registry.enable(); expect((await s.next(ad(1))).sending).toEqual(report({ not_there: 1, sent: 1, delivered: 1 })); expect(service.posts[1].key).toBe(key()); expect(service.posts[1].archive.equals(service.posts[0].archive)).toBe(true);
  });
});

describe("the program", () => {
  beforeEach(() => { w.seemsForeign(); w.page.ads = [ad(1), ad(2)]; });
  it("says what went out, once, only in the modes that send; `execute` sends and asks nothing", async () => {
    const plain = await s.program(40, { execute: true }); expect(plain.some(each => "sending" in each)).toBe(false); expect(plain.filter(each => each.delivery).map(each => each.delivery)).toMatchObject([{ packed: 2 }, { clear: 2 }]); expect([service.asked, service.posts]).toEqual([[], []]);
    const lines = (await s.program(40)).filter(each => each.sending); expect(lines.map(each => each.sending)).toEqual([report({ sent: 2, delivered: 2 })]); expect(service.posts).toHaveLength(2); expect(JSON.stringify(lines)).not.toMatch(/job-|Orders|0x|[0-9a-f]{64}/);
  });
  it("names an open package once and again when that changes, also in the last line of a round that was cut off", async () => {
    service.turn = () => "lose"; service.question = keys => keys.length ? { status: 500, body: "" } : null; const lines = await s.program(100); expect(lines.flatMap(each => each.sending ?? [])).toEqual([report({ sent: 1, open: 1, waits: { no_answer: 1 } }), report({ open: 1, waits: { no_service: 1 } })]);
    service.question = () => null; const last = await s.program(40, { deliver: true }, () => {}); expect(last.flatMap(each => each.sending ?? [])[0]).toMatchObject({ delivered: 1, sent: 1 });
  });
  it("stops at once at the owner's stop, also while a package is out, and says so at the end", async () => {
    await s.program(1); service.turn = () => { requestWorkStop(w.place); return new Promise(() => {}); }; const lines = await s.program(30); expect(lines.at(-1)).toMatchObject({ waits: "stopped", sending: { sent: 1, delivered: 0 } }); expect(service.posts).toHaveLength(1); expect(w.registry.ways()).toMatchObject([{ state: "sending" }]);
  });
  it("deletes a file without a use at every start, also when it is off, and says in a last line what a cut-off round had learned", async () => {
    await s.program(1); service.turn = () => "lose"; await s.program(17); service.turn = () => null; const orphan = path.join(s.folder, `${"0".repeat(64)}.zip`), put = () => fs.writeFileSync(orphan, "x", { mode: 0o600 }); put(); requestWorkStop(w.place); expect(await s.program(1)).toEqual([]); expect(fs.existsSync(orphan)).toBe(false); w.registry.enable();
    const end = new AbortController(), said: Line[] = [], real = WorkRegistry.prototype.settleSending; vi.spyOn(WorkRegistry.prototype, "settleSending").mockImplementation(function (this: WorkRegistry, ...given) { const made = real.apply(this, given); end.abort(); return made; });
    w.page.ads = []; w.later(15); w.registry.close(); try { expect(await runWork(w.place, w.file, { once: true, deliver: true, signal: end.signal, say: line => said.push(line) })).toEqual({ ended: "told_to_end" }); } finally { w.registry = WorkRegistry.open(w.place); } expect(said.map(each => each.sending)).toEqual([report({ delivered: 1 })]);
    let rounds = 0; put(); await s.program(2, { execute: true }, () => { if (++rounds === 1) { expect(fs.existsSync(orphan)).toBe(false); put(); } }); expect(fs.existsSync(orphan)).toBe(false);
  });
  it("sends nothing at all once it was told to end", async () => {
    await s.next(ad(1)); const end = new AbortController(), sending = nothingSent(), box = new Outbox(w.registry, w.place, sending, end.signal), [rules] = w.policy().sources, source = new WorkSource(w.source.origin), { id, ...request } = ad(1) as unknown as { id: string } & SourceRequest, { execution, job, request: to } = waiting();
    await box.ask(rules, source); end.abort(); await box.send(rules, [{ execution, job, request: to!, found: [{ id, request }] }], w.now.ms, source); expect(w.registry.sendings()).toEqual([]); expect(sending).toEqual(report()); expect(s.files()).toEqual([]);
  });
  it("notes nothing for packages that would not go any more when the program is told to end", async () => {
    w.page.ads = [ad(1), ad(2), ad(3)]; await s.next(...w.page.ads); const end = new AbortController(); atTheLastMoment(() => end.abort()); w.later(15); expect((await s.round(end.signal)).sending).toMatchObject({ sent: 0, not_sent: 1, waits: {} }); expect(s.course()).toEqual(["sending", "absent:not_sent"]); expect(service.posts).toEqual([]);
    clock.pass = ms => { w.now.ms += ms; }; service.turn = () => { end2.abort(); return new Promise(() => {}); }; const end2 = new AbortController(); w.later(15); const cut = await s.round(end2.signal); expect(cut.sending).toMatchObject({ sent: 1, open: 1, waits: {} }); expect(service.posts).toHaveLength(1);
    expect(cut.round.reads).toMatchObject([{ end: "stopped", counts: { pages: 0 } }]); // The page is not put on record after that.
  });
  it("has texts of its own where one may be on its way", async () => {
    const say = () => {}, signal = new AbortController().signal; await expect(workProgram(["deliver", "/nowhere/config", "/nowhere/state.db"], signal, say)).rejects.toThrow(/every package that may be on its way.*Nothing was paid\.$/); await expect(workProgram(["deliver-once", "/nowhere/config", "/nowhere/state.db"], signal, say)).rejects.toThrow(/every package that may be on its way/);
    await expect(workProgram(["execute", "/nowhere/config", "/nowhere/state.db"], signal, say)).rejects.toThrow(/Nothing was sent or paid\.$/); for (const options of [["deliver"], ["deliver", "/config"], ["deliver-twice", "/config", "/state.db"], ["deliver", "config", "/state.db"]]) await expect(workProgram(options, signal, say), options.join(" ")).rejects.toThrow(WORK_USAGE); expect(WORK_USAGE).toContain("deliver-once /agent/state.db | deliver /agent/state.db");
  });
});
