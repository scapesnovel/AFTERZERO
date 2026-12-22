/** One supervised study. No default HTTP implementation or CLI; never invoked by the runtime. */
import { LICENCE, MAX_PAGES, MAX_RECORDS, PAGE_SIZE, PilotSample } from "./sample.js";

const ORIGIN = "https://www.find-tender.service.gov.uk";
const INDEX = "/api/1.0/ocdsReleasePackages";
const RECORD = "/api/1.0/ocdsRecordPackages/";
const QUERY = {
  updatedFrom: "2026-12-15T00:00:00", updatedTo: "2026-12-21T23:59:59", stages: "tender", limit: String(PAGE_SIZE),
} as const;
const DAY_START = Date.parse("2026-12-22T00:00:00Z");
const DAY_END = DAY_START + 86_400_000;
const MAX_BYTES = 6 * 1024 * 1024;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

type Reason = "clock" | "limit" | "timeout" | "transport" | "http" | "backoff" | "warning" | "media"
  | "size" | "length-mismatch" | "stream" | "utf8" | "json" | "package" | "pagination";
type Coverage = "interrupted" | "page-cap" | "full-page-no-link" | "no-next-reported";
type Transport = (url: string, options: RequestInit) => Promise<Response>;
type Reply = { status: 200; body: unknown } | { status: 404 };
class Stop extends Error {
  constructor(readonly reason: Reason, readonly retryAfterSeconds: number | null = null) {
    super(reason);
  }
}

function retryDelay(raw: string | null) {
  if (!raw) return null;
  if (/^\d{1,9}$/.test(raw)) return Number(raw);
  const date = Date.parse(raw);
  if (!Number.isFinite(date) || new Date(date).toUTCString() !== raw) return null;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function indexUrl(cursor?: string) {
  const params = new URLSearchParams(QUERY);
  if (cursor) params.set("cursor", cursor);
  return `${ORIGIN}${INDEX}?${params}`;
}

// Never fetch a supplied URL. Accept only an unambiguous continuation of our fixed query.
function nextCursor(body: unknown, seen: Set<string>): string | undefined {
  const links = (body as { links?: unknown }).links;
  if (links == null) return;
  if (typeof links !== "object" || Array.isArray(links)) throw new Stop("pagination");
  const next = (links as { next?: unknown }).next;
  if (next == null) return;
  if (typeof next !== "string" || next.length > 1500 || /[\s#\\]/.test(next) ||
      !(next.startsWith(ORIGIN + INDEX + "?") || next.startsWith(INDEX + "?"))) throw new Stop("pagination");
  const params = new URL(next, ORIGIN).searchParams;
  const cursor = params.get("cursor");
  if (!cursor || !/^[A-Za-z0-9=]{1,300}$/.test(cursor) || seen.has(cursor)) throw new Stop("pagination");
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) throw new Stop("pagination");
    if (key === "cursor") continue;
    const expected = Object.entries(QUERY).find(([name]) => name === key)?.[1];
    const normalized = key.startsWith("updated") ? value.replace(/(?:\.0+)?(?:Z|[ +]00:00)$/, "") : value;
    if (normalized !== expected) throw new Stop("pagination");
  }
  seen.add(cursor);
  return cursor;
}

async function decode(response: Response, signal: AbortSignal) {
  const length = response.headers.get("content-length");
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) throw new Stop("size");
  if (!/^(?:application|text)\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") ||
      !response.body) throw new Stop("media");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let bytes = 0, text = "";
  let phase: Reason = "stream";
  try {
    for (;;) {
      phase = "stream";
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw new Stop("size");
      phase = "utf8";
      text += decoder.decode(value, { stream: true });
    }
    if (!response.headers.has("content-encoding") && length !== null && Number(length) !== bytes) {
      throw new Stop("length-mismatch");
    }
    phase = "utf8";
    text += decoder.decode();
    phase = "json";
    return JSON.parse(text) as unknown;
  } catch (error) {
    cancel();
    throw error instanceof Stop ? error : new Stop(phase);
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function read(get: Transport, url: string, index: boolean, signal: AbortSignal, statuses: number[]): Promise<Reply> {
  const response = await get(url, {
    method: "GET", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer", signal,
    headers: { Accept: "application/json", "User-Agent": "AFTERZERO/0.2.1 (one-off procurement fit study)" },
  });
  const { status, headers } = response;
  statuses.push(status);
  try {
    if (signal.aborted) throw new Stop("timeout");
    if (response.redirected || (response.url && response.url !== url)) throw new Stop("transport");
    if (status === 429 || status === 503) throw new Stop("backoff", retryDelay(headers.get("retry-after")));
    if (headers.has("warning") || headers.has("x-warning")) throw new Stop("warning");
    if (status === 404 && !index) return { status };
    if (status !== 200) throw new Stop("http");
    return { status, body: await decode(response, signal) };
  } finally {
    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});
  }
}

let consumed = false;

/** An in-process latch is not cross-process authorization. No retry or reusable approval. */
export async function runPilot(purpose: "one-off-fts-fit-2026-12-22", get: Transport) {
  const start = Date.now();
  if (consumed || purpose !== "one-off-fts-fit-2026-12-22" || typeof get !== "function" ||
      !(start >= DAY_START && start < DAY_END)) return { outcome: "blocked" } as const;
  consumed = true;
  const sample = new PilotSample(), seen = new Set<string>(), statuses: number[] = [];
  const end = Math.min(start + 90_000, DAY_END);
  let requests = 0, prior = start;
  function remaining() {
    const now = Date.now();
    if (now < prior) throw new Stop("clock");
    if (now >= end) throw new Stop("timeout");
    prior = now;
    return end - now;
  }
  async function request(url: string, index: boolean) {
    if (requests >= MAX_PAGES + MAX_RECORDS) throw new Stop("limit");
    if (requests) {
      if (remaining() <= 1000) throw new Stop("timeout");
      await wait(1000);
    }
    const budget = Math.min(12_000, remaining()), cutoff = prior + budget;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Stop("timeout")); controller.abort(); }, budget);
    });
    requests++;
    try {
      const result = await Promise.race([read(get, url, index, controller.signal, statuses), timeout]);
      remaining();
      if (prior >= cutoff) throw new Stop("timeout");
      return result;
    } catch (error) {
      controller.abort();
      throw error instanceof Stop ? error : new Stop("transport");
    } finally {
      clearTimeout(timer);
    }
  }

  let coverage: Coverage = "interrupted", stopped: Stop | null = null;
  try {
    let cursor: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const page = await request(indexUrl(cursor), true);
      if (page.status !== 200) throw new Stop("http");
      const count = sample.addPage(page.body, Date.now());
      cursor = nextCursor(page.body, seen);
      if (!cursor) {
        coverage = count === PAGE_SIZE ? "full-page-no-link" : "no-next-reported";
        break;
      }
      if (!count) throw new Stop("pagination");
      if (i === MAX_PAGES - 1) coverage = "page-cap";
    }
    for (const id of sample.targets(Date.now())) {
      const result = await request(ORIGIN + RECORD + id, false);
      sample.checkRecord(id, result, Date.now());
    }
    remaining();
  } catch (error) {
    stopped = error instanceof Stop ? error : new Stop("package");
  }
  const totals = sample.totals(Date.now());
  if (stopped) {
    totals.decisions.suppressed += totals.decisions.technicalOnly;
    totals.decisions.technicalOnly = 0;
  }
  return {
    outcome: stopped ? "stopped" : "observed", reason: stopped?.reason ?? null,
    retryAfterSeconds: stopped?.retryAfterSeconds ?? null,
    source: "UK Find a Tender", query: { ...QUERY }, coverage, requests, statuses: statuses.slice(),
    startedAt: new Date(start).toISOString(), finishedAt: new Date().toISOString(),
    policy: "fts-single-sample-v2", authority: "none", economics: "unknown", totals,
    attribution: "Contains public sector information licensed under the Open Government Licence v3.0.", licence: LICENCE,
  } as const;
}
