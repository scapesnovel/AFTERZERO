import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { meta, NOW, record, release } from "./pilot-fixture.js";

const base = "https://www.find-tender.service.gov.uk/api/1.0/";
const index = base + "ocdsReleasePackages";
const json = (v: unknown, headers = {}) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json; charset=utf-8", ...headers } });
function page(next?: unknown, releases = [release()]) {
  return json({ ...meta, releases, links: { next } });
}
async function load() {
  const { runPilot } = await import("../economy/pilot/read.js");
  return (get: Parameters<typeof runPilot>[1]) => runPilot("one-off-fts-fit-2026-12-22", get);
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

async function exercise(...responses: Response[]) {
  const run = await load();
  const calls: { url: string; options: RequestInit; at: number }[] = [];
  const pending = run(async (url, options) => {
    calls.push({ url, options, at: Date.now() });
    const r = responses.shift();
    if (!r) throw new Error("Unexpected network access");
    return r;
  });
  await vi.runAllTimersAsync();
  const result = await pending;
  if (result.outcome === "blocked") throw new Error("Test run was blocked");
  expect(result.requests).toBe(calls.length);
  return { result, calls };
}

it("is inert without the approved date, purpose or transport and allows one start per process", async () => {
  const { runPilot } = await import("../economy/pilot/read.js");
  const run = await load(), get = vi.fn(async () => page(undefined, []));
  expect(await runPilot("no" as never, get)).toEqual({ outcome: "blocked" });
  expect(await run(undefined as never)).toEqual({ outcome: "blocked" });
  for (const date of ["2026-12-21T23:59:59Z", "2026-12-23T00:00:00Z"]) {
    vi.setSystemTime(new Date(date));
    expect(await run(get)).toEqual({ outcome: "blocked" });
  }
  expect(get).not.toHaveBeenCalled();
  vi.setSystemTime(NOW);
  const first = run(get);
  expect(await run(get)).toEqual({ outcome: "blocked" });
  expect(await first).toMatchObject({ outcome: "observed", totals: { processes: 0 } });
  expect(await run(get)).toEqual({ outcome: "blocked" });
  expect(get).toHaveBeenCalledTimes(1);
});

it("makes only fixed anonymous GETs, rebuilds cursors, takes time between requests and emits only totals", async () => {
  const next = `${index}?limit=50&updatedFrom=2026-12-15T00:00:00Z&cursor=ABC%3D%3D`;
  const { result, calls } = await exercise(page(next), page(undefined, [release(), release(2)]),
    json(record()), new Response("SENTINEL", { status: 404 }));
  expect(calls.map(c => c.at - NOW)).toEqual([0, 1000, 2000, 3000]);
  const params = "?updatedFrom=2026-12-15T00%3A00%3A00&updatedTo=2026-12-21T23%3A59%3A59&stages=tender&limit=50";
  expect(calls.map(c => c.url)).toEqual([index + params, index + params + "&cursor=ABC%3D%3D",
    base + "ocdsRecordPackages/" + release().ocid, base + "ocdsRecordPackages/" + release(2).ocid]);
  for (const { options } of calls) {
    expect(options).toMatchObject({ method: "GET", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer" });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(options.headers ?? {})).toEqual(["Accept", "User-Agent"]);
    expect(options.body).toBeUndefined();
  }
  expect(result).toMatchObject({ outcome: "observed", coverage: "no-next-reported", statuses: [200, 200, 200, 404],
    totals: { occurrences: 3, processes: 2, notices: 2, decisions: { technicalOnly: 1, suppressed: 1 } },
    authority: "none", economics: "unknown", policy: "fts-single-sample-v2", licence: meta.license });
  expect(JSON.stringify(result)).not.toMatch(/SENTINEL|ocds-|ABC|retail order|deduplication|000123/);
});

it("stops at three pages and five record checks, even with further pages", async () => {
  const pages = [0, 1, 2].map(i => page(`/api/1.0/ocdsReleasePackages?cursor=c${i}`,
    Array.from({ length: 50 }, (_, j) => release(i * 50 + j + 1))));
  const records = [1, 2, 3, 4, 5].map(i => json(record(release(i))));
  const { result } = await exercise(...pages, ...records);
  expect(result).toMatchObject({ outcome: "observed", coverage: "page-cap", requests: 8,
    totals: { processes: 150, signals: { technicalBeforeHistory: 150 }, decisions: { technicalOnly: 5, unproven: 145 } } });
});

it("flags a full last page with no continuation as uncertain", async () => {
  const { result } = await exercise(page(null, Array(50).fill(release())), json(record()));
  expect(result).toMatchObject({ coverage: "full-page-no-link", totals: { occurrences: 50, processes: 1 } });
});

it.each([
  "https://example.invalid/?cursor=A", index.replace("https:", "http:") + "?cursor=A", `${index}/foo?cursor=A`,
  `${index}?cursor=ABC&cursor=ABC`, `${index}?cursor=x&stages=award`, `${index}?cursor=Z&limit=100`,
  `${index}?cursor=Z&updatedFrom=2025-12-15T00:00:00`, `${index}?cursor=x&unknown=y`, `${index}?cursor=a%0Ab`,
  `${index}?cursor=x%2Fy`, `${index}?cursor=`, `${index}?cursor=A#b`, `${index}?cursor=${"x".repeat(301)}`,
  `${index}?cursor=A&limit=50&limit=50`, {}, 123,
])("rejects a forged, ambiguous or out-of-window link before another GET %#", async next => {
  const { result } = await exercise(page(next));
  expect(result).toMatchObject({ outcome: "stopped", reason: "pagination", requests: 1, coverage: "interrupted" });
});

it("stops at a loop or an empty intermediate page", async () => {
  const next = `${index}?cursor=A`;
  expect((await exercise(page(next), page(next))).result).toMatchObject({ reason: "pagination", requests: 2 });
  vi.resetModules();
  expect((await exercise(page(next, []))).result).toMatchObject({ reason: "pagination", requests: 1 });
});

it.each([
  [429, "42", 42], [503, new Date(NOW + 37_000).toUTCString(), 37], [429, "SENTINEL", null], [503, "", null],
] as const)("stops without retry on %i, parses Retry-After without echoing it %#", async (status, raw, seconds) => {
  const { result } = await exercise(new Response("SENTINEL", { status, headers: { "Retry-After": raw } }));
  expect(result).toMatchObject({ outcome: "stopped", reason: "backoff", retryAfterSeconds: seconds, requests: 1 });
  expect(JSON.stringify(result)).not.toContain("SENTINEL");
});

it("clears any prior technical match on a failed lookup, without retrying or losing coverage counts", async () => {
  const { result } = await exercise(page(null, [release(), release(2), release(3)]), json(record()), new Response(null, { status: 503 }));
  expect(result).toMatchObject({ reason: "backoff", statuses: [200, 200, 503], requests: 3,
    totals: { processes: 3, records: { consistent: 1 }, decisions: { technicalOnly: 0, suppressed: 1, unproven: 2 } } });
});

it.each([
  [() => new Response(null, { status: 302, headers: { location: "https://example.invalid" } }), "http"],
  [() => new Response(null, { status: 404 }), "http"], [() => new Response(null, { status: 403 }), "http"],
  [() => new Response("SENTINEL"), "media"], [() => json({}, { warning: "SENTINEL" }), "warning"],
  [() => json({}, { "content-length": "9999999" }), "size"], [() => json({}, { "content-length": "20" }), "length-mismatch"],
  [() => new Response(new Uint8Array(6 * 1024 * 1024 + 1), { headers: { "content-type": "application/json" } }), "size"],
  [() => new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } }), "utf8"],
  [() => new Response(new Uint8Array([0xe2]), { headers: { "content-type": "application/json" } }), "utf8"],
  [() => new Response("{SENTINEL", { headers: { "content-type": "text/json" } }), "json"],
  [() => new Response(new ReadableStream({ start(c) { c.error(new Error("SENTINEL")); } }),
    { headers: { "content-type": "application/json" } }), "stream"],
  [() => json({ ...meta, warning: "SENTINEL", releases: [release()] }), "package"],
  [() => json({ ...meta, releases: [{ ...release(), ocid: "SENTINEL" }] }), "package"],
  [() => json({ ...meta, releases: [], license: "SENTINEL" }), "package"],
] as const)("fails closed before using a broken or untrusted response %#", async (make, reason) => {
  const { result } = await exercise(make());
  expect(result).toMatchObject({ outcome: "stopped", reason, requests: 1, totals: { processes: 0 } });
  expect(JSON.stringify(result)).not.toContain("SENTINEL");
});

it("handles transport exceptions without logging input or opening another connection", async () => {
  const run = await load();
  const result = await run(async () => { throw new Error("SENTINEL"); });
  expect(result).toMatchObject({ outcome: "stopped", reason: "transport", requests: 1 });
  expect(JSON.stringify(result)).not.toContain("SENTINEL");
});

it.each([true, false])("aborts stalled requests, including body reads: %s", async body => {
  const run = await load();
  const signals: AbortSignal[] = [];
  const pending = run(async (_, options) => {
    signals.push(options.signal!);
    if (!body) return new Promise<Response>(() => {});
    return new Response(new ReadableStream(), { headers: { "content-type": "application/json" } });
  });
  await vi.advanceTimersByTimeAsync(12_001);
  expect(await pending).toMatchObject({ outcome: "stopped", requests: 1, reason: "timeout" });
  expect(signals[0].aborted).toBe(true);
});

it("applies the overall deadline across otherwise timely calls", async () => {
  const run = await load();
  let n = 0;
  const pending = run(async () => {
    await new Promise(resolve => setTimeout(resolve, 11_000));
    n++;
    return n <= 3 ? page(`${index}?cursor=pg${n}`, [release(n), release(n + 3)]) : json(record(release(n - 3)));
  });
  await vi.advanceTimersByTimeAsync(90_000);
  expect(await pending).toMatchObject({ reason: "timeout", requests: 8, totals: { decisions: { technicalOnly: 0 } } });
});

it("never carries a delayed read across midnight", async () => {
  vi.setSystemTime(new Date("2026-12-22T23:59:59.100Z"));
  const { result } = await exercise(page());
  expect(result).toMatchObject({ outcome: "stopped", requests: 1, reason: "timeout" });
});

it.each([[-1, "clock"], [12_000, "timeout"]] as const)("checks elapsed time after the transport returns, even on a clock change %#", async (jump, reason) => {
  const run = await load();
  const result = await run(async () => {
    vi.setSystemTime(NOW + jump);
    return page();
  });
  expect(result).toMatchObject({ outcome: "stopped", reason, requests: 1, totals: { processes: 0 } });
});

it("does not accept a response from a changed origin", async () => {
  const r = page();
  Object.defineProperty(r, "url", { value: "https://example.invalid" });
  expect((await exercise(r)).result).toMatchObject({ outcome: "stopped", reason: "transport", requests: 1 });
});

it("bounds invalid link types and never projects a malformed record as missing", async () => {
  const r = json({ ...meta, releases: [release()], links: "SENTINEL" });
  expect((await exercise(r)).result).toMatchObject({ reason: "pagination", requests: 1 });
  vi.resetModules();
  expect((await exercise(page(), json({ ...meta, records: [] }))).result).toMatchObject({
    reason: "package", requests: 2, totals: { records: { missing: 0 }, decisions: { technicalOnly: 0 } },
  });
});
