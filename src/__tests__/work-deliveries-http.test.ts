/** The form in which a source takes a package and says what became of it (E4f.2), over a real connection on this machine. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ask, outcomeOf, send, type Parcel, type Said } from "../economy/work/deliveries-http.js";
import { refSha256 } from "../economy/work/rules.js";
import { WorkSource } from "../economy/work/source.js";
import { hash, takesPackages } from "./work-delivery-server.js";
import { pretendSource } from "./work-source-server.js";

const waits = vi.hoisted(() => [] as number[]); // The second between two calls passes at once, and is written down here.
vi.mock("node:timers/promises", async original => ({ ...await original<object>(), setTimeout: async (ms: number) => { waits.push(ms); } }));
let source: Awaited<ReturnType<typeof pretendSource>>, service: ReturnType<typeof takesPackages>, line: WorkSource;
beforeEach(async () => { source = await pretendSource(() => null); service = takesPackages(source.server, () => ({ requests: [], next: null })); line = new WorkSource(source.origin); });
afterEach(async () => { vi.restoreAllMocks(); await source.close(); });
const yes = () => true, KEY = "a".repeat(64), OTHER = "b".repeat(64), archive = Buffer.from("PK\u0003\u0004 a package, byte for byte: \u00ff\u0000");
const parcel = (change: Partial<Parcel> = {}): Parcel => ({ key: KEY, request: "job-1", archive, sha256: hash(archive), ...change });
const noted = { recipient: `o0001:${refSha256("job-1")}`, package_sha256: hash(archive), package_bytes: archive.length };
const receipt = { id: "r-1", request: "job-1", sha256: hash(archive), bytes: archive.length, at: "2026-12-28T05:15Z", payer: null, cents: null };
const received = (change: object = {}, more: object = {}) => ({ key: KEY, state: "received", receipt: { ...receipt, ...change }, answer: null, payment: null, ...more });
const refused = { key: KEY, state: "refused", reason: "not_wanted" }, unknown = { key: KEY, state: "unknown" };

describe("a package on its way", () => {
  it("arrives byte for byte, with its key, its digest and the source's own number of the request", async () => {
    for (const [i, request] of ["job-1", "Order №7 / März?&=%", "x".repeat(200), "😀 a b"].entries()) {
      const key = String(i).repeat(64), sent = await send(line, parcel({ key, request }), yes);
      expect(sent).toMatchObject({ left: true, withheld: false, waitMs: 0, said: { key, state: "received", receipt: { request, sha256: hash(archive), bytes: archive.length } } });
      expect(service.posts.at(-1)).toMatchObject({ key, request, sha256: hash(archive), type: "application/zip" }); expect(service.posts.at(-1)!.archive.equals(archive)).toBe(true);
    }
    expect(service.calls).toEqual(Array(4).fill("POST /v1/deliveries"));
  });
  it("brings the first receipt when the same key comes again", async () => {
    const first = (await send(line, parcel(), yes)).said; service.more = { id: "another" }; expect((await send(line, parcel({ archive: Buffer.from("other") }), yes)).said).toEqual(first); expect(service.kept.size).toBe(1);
  });
  it("never left when something is in the way at the last moment, when it is stopped or when nobody listens", async () => {
    const stop = new AbortController(); stop.abort(); const nothing = { left: false, said: null, waitMs: 0 };
    expect(await send(line, parcel(), () => false)).toEqual({ ...nothing, withheld: true }); expect(await send(line, parcel(), yes, stop.signal)).toEqual({ ...nothing, withheld: true }); expect(service.posts).toEqual([]);
    const free = await pretendSource(() => null); await free.close(); expect(await send(new WorkSource(free.origin), parcel(), yes)).toEqual({ ...nothing, withheld: false });
  });
  it("may have left whenever there was a connection, whatever came back", async () => {
    const open = { left: true, withheld: false, said: null };
    for (const turn of ["lose", "drop"] as const) { service.turn = () => turn; expect(await send(line, parcel(), yes)).toEqual({ ...open, waitMs: 0 }); }
    const said = JSON.stringify(received());
    for (const status of [201, 202, 204, 301, 302, 307, 400, 404, 409, 413, 429, 500, 502, 503]) { service.turn = () => ({ status, body: said, headers: { location: source.origin } }); expect(await send(line, parcel(), yes), String(status)).toEqual({ ...open, waitMs: 0 }); }
    for (const status of [429, 503, 500]) { service.turn = () => ({ status, body: "", headers: { "retry-after": "120" } }); expect((await send(line, parcel(), yes)).waitMs).toBe(status === 500 ? 0 : 120_000); }
    for (const body of ["", "{", "null", "[]", '"received"', JSON.stringify([received()]), JSON.stringify(unknown), JSON.stringify({ ...received(), key: OTHER }), JSON.stringify({ ...refused, key: OTHER }), Buffer.from([0x7b, 0xff, 0x7d]), "x".repeat(262_145)]) {
      service.turn = () => ({ body }); expect(await send(line, parcel(), yes), String(body).slice(0, 80)).toEqual({ ...open, waitMs: 0 }); }
    expect(new Set(service.calls)).toEqual(new Set(["POST /v1/deliveries"])); // It follows no redirect.
  });
  it("is cut off by the owner's stop, also while the service thinks", async () => {
    const stop = new AbortController(); service.turn = () => { setTimeout(() => stop.abort(), 5); return new Promise(done => { setTimeout(() => done(null), 1_000); }); };
    expect(await send(line, parcel(), yes, stop.signal)).toEqual({ left: true, withheld: false, said: null, waitMs: 0 });
  });
});

describe("the form of a word", () => {
  const says = async (word: object) => { service.turn = () => ({ body: JSON.stringify(word) }); return (await send(line, parcel(), yes)).said; };
  it("is a receipt with all its fields or a refusal", async () => {
    for (const word of [received(), received({ payer: `0x${"1".repeat(40)}`, cents: 1 }), received({}, { answer: "accepted" }), received({}, { answer: "rejected", payment: `0x${"2".repeat(64)}:0` }), received({}, { payment: `0x${"2".repeat(64)}:120` }), refused]) expect(await says(word)).toEqual(word);
  });
  it.each<[string, unknown[]]>([["id", ["", "a b", "x".repeat(129), 1, null]], ["request", ["", "x".repeat(201), 1, null, "\ud800"]], ["sha256", ["", "A".repeat(64), "a".repeat(63), null]], ["bytes", [0, -1, 1.5, 1_048_577, "5", null]], ["at", ["", "2026-12-28", "2026-12-28T05:15:00Z", "2026-13-28T05:15Z", 5, null]],
    ["payer", ["0x1", `0x${"G".repeat(40)}`, `0X${"1".repeat(40)}`, 1]], ["cents", [0, -1, 1.5, 1_000_000_000, "1"]]])("needs every field of a receipt as agreed: %s", async (name, values) => {
    const good = { payer: `0x${"1".repeat(40)}`, cents: 7 }; expect(await says(received(good))).not.toBeNull();
    for (const value of values) expect(await says(received({ ...good, [name]: value })), JSON.stringify(value)).toBeNull();
    expect(await says(received({ ...good, [name]: undefined }))).toBeNull(); // It is missing.
  });
  it("is no word at all when one byte of it is not UTF-8, also inside a name", async () => {
    const body = Buffer.from(JSON.stringify(received({ request: "job-#" }))); service.turn = () => ({ body }); expect((await send(line, parcel(), yes)).said).not.toBeNull(); body[body.indexOf("#")] = 0xff; expect((await send(line, parcel(), yes)).said).toBeNull();
  });
  it("knows no other field, state or half of a payment", async () => {
    for (const word of [received({ note: "Pay first." }), received({}, { note: 1 }), received({}, { answer: "maybe" }), received({}, { answer: undefined }), received({}, { payment: "0x1" }), received({}, { payment: `0x${"2".repeat(64)}:01` }), received({}, { payment: undefined }), received({ payer: `0x${"1".repeat(40)}` }), received({ cents: 5 }),
      { ...refused, reason: "" }, { ...refused, reason: "Two words" }, { key: KEY, state: "refused" }, { ...refused, receipt }, { ...unknown, reason: "x" }, { ...received(), state: "delivered" }, { state: "refused", reason: "x" }]) expect(await says(word), JSON.stringify(word)).toBeNull();
  });
});

describe("the question", () => {
  const says = async (body: object | string | Buffer, keys: string[] = [KEY, OTHER], more: object = {}) => { service.question = () => ({ body: typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body), ...more }); return ask(line, keys, yes); };
  it("goes out also when nothing is open, and names up to fifty keys", async () => {
    expect(await ask(line, [], yes)).toEqual({ said: [], waitMs: 0 }); const keys = Array.from({ length: 50 }, (_, i) => i.toString(16).padStart(64, "0"));
    expect((await ask(line, keys, yes)).said).toEqual(keys.map(key => ({ key, state: "unknown" }))); expect(service.asked).toEqual([[], keys]); expect(service.calls).toEqual(["GET /v1/deliveries", "GET /v1/deliveries"]);
  });
  it("is answered only for exactly these keys, each once, in any order", async () => {
    const other = { ...refused, key: OTHER }; expect(await says({ deliveries: [other, received()] })).toEqual({ said: [other, received()], waitMs: 0 }); expect(await says({ deliveries: [] }, [])).toEqual({ said: [], waitMs: 0 });
    for (const body of [{ deliveries: [received()] }, { deliveries: [received(), received()] }, { deliveries: [received(), other, unknown] }, { deliveries: [received(), { ...other, key: "c".repeat(64) }] }, { deliveries: [received(), { ...other, reason: 1 }] }, { deliveries: [received(), null] }, { deliveries: { 0: received(), 1: other, length: 2 } },
      { deliveries: [received(), other], next: null }, { requests: [], next: null }, {}, [received(), other], "", "{", Buffer.from([0xff])]) expect(await says(body), JSON.stringify(body)).toEqual({ said: null, waitMs: 0 });
    expect((await says({ deliveries: [unknown] }, [])).said).toBeNull();
  });
  it("has no answer in any other status, on a broken line or when it may not go", async () => {
    const body = { deliveries: [received(), { ...refused, key: OTHER }] }; for (const status of [201, 301, 404, 500]) expect(await says(body, undefined, { status, headers: { "retry-after": "60" } }), String(status)).toEqual({ said: null, waitMs: 0 });
    for (const status of [429, 503]) expect(await says(body, undefined, { status, headers: { "retry-after": "60" } })).toEqual({ said: null, waitMs: 60_000 });
    service.question = () => "drop"; expect(await ask(line, [KEY], yes)).toEqual({ said: null, waitMs: 0 }); const before = service.asked.length; expect(await ask(line, [KEY], () => false)).toEqual({ said: null, waitMs: 0 }); expect(service.asked).toHaveLength(before);
  });
  it("keeps the pace of the pages, one call a second", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000); waits.length = 0; await line.page(null, yes); await ask(line, [], yes); await send(line, parcel(), yes); expect(waits).toEqual([1_000, 2_000]);
  });
  it("goes to no other place, whatever the service says", async () => {
    let there = 0; const other = http.createServer((_request, response) => { there++; response.end("{}"); }); await new Promise<void>(done => { other.listen(0, "127.0.0.1", done); }); const location = `http://127.0.0.1:${(other.address() as AddressInfo).port}/v1/deliveries`;
    for (const status of [301, 302, 303, 307, 308]) { const moved = { status, headers: { location }, body: "" }; service.question = () => moved; service.turn = () => moved; expect((await ask(line, [], yes)).said).toBeNull(); expect(await send(line, parcel(), yes)).toMatchObject({ left: true, said: null }); }
    expect(there).toBe(0); await new Promise(done => { other.close(done); });
  });
});

describe("what there is to note", () => {
  const said = (word: object) => outcomeOf(word as Said, noted);
  it("is absent, refused or delivered, with the digest of exactly that word", () => {
    expect(said(unknown)).toEqual({ state: "absent", reason: "not_there" });
    const no = said(refused), yes = said(received()); expect(no).toEqual({ state: "refused", receipt_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown }); expect(yes).toEqual({ state: "delivered", receipt_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown });
    const all = [refused, { ...refused, reason: "other" }, { ...refused, key: OTHER }, received(), { ...received(), key: OTHER }, received({ id: "r-2" }), received({ at: "2026-12-28T05:16Z" }), received({ payer: `0x${"1".repeat(40)}`, cents: 7 }), received({ payer: `0x${"1".repeat(40)}`, cents: 8 })].map(said);
    expect(new Set(all.map(each => (each as { receipt_sha256: string }).receipt_sha256)).size).toBe(all.length); expect(said({ ...received(), receipt: Object.fromEntries(Object.entries(receipt).reverse()) })).toEqual(yes);
    expect(said(received({}, { answer: "accepted", payment: `0x${"2".repeat(64)}:0` }))).toEqual(yes); // Neither is part of the receipt.
  });
  it("keeps who is to pay", () => { expect(said(received({ payer: `0x${"1".repeat(40)}`, cents: 7 }))).toMatchObject({ payer: `0x${"1".repeat(40)}`, cents: 7 }); });
  it("says so when the service has another package under our key, and nothing when the word is about another request or cannot be true", () => {
    for (const change of [{ sha256: OTHER }, { sha256: OTHER, bytes: 5 }]) expect(said(received(change))).toMatchObject({ state: "delivered", reason: "other_package" });
    for (const change of [{ request: "job-2" }, { request: "job-2", sha256: OTHER }, { bytes: archive.length + 1 }]) expect(said(received(change))).toBeNull();
  });
});
