/** One process, not one post, is the unit of screening. No buyer inference. */
import { createHash } from "node:crypto";
import { decodeWindow, FORMAT, type Notice, type Window } from "./source.js";

// Bounded JSON only. Resolve field order before comparing immutable release IDs.
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => {
    if (v === null || typeof v !== "object" || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => compare(a, b)));
  });
}

export function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function group(window: Window) {
  const index = new Map<string, Notice[]>();
  for (const page of window.pages) {
    for (const item of page.body.releases) {
      const group = index.get(item.ocid) ?? [];
      group.push(item);
      index.set(item.ocid, group);
    }
  }
  const records = new Map(window.lookups.map(item => [item.ocid, item]));
  return { index, records };
}

function distinct(all: Notice[]) {
  const unique = new Map(all.map(item => [canonical(item), item]));
  const sorted = [...unique].sort(([a, left], [b, right]) =>
    Date.parse(left.date) - Date.parse(right.date) || compare(a, b));
  const rows = sorted.map(([, value]) => value);
  const ids = new Set(rows.map(item => item.id)).size;
  return { rows, counts: { occurrences: all.length, ids, replays: all.length - rows.length, conflicts: rows.length - ids } };
}

export type Issue = "index-absent" | "no-lookup" | "not-found" | "release-conflict" | "index-gap"
  | "ambiguous-time" | "compiled-mismatch" | "different-tenders" | "incomplete-history"
  | "stage-mismatch" | "prior-gap" | "prior-conflict" | "previously-closed"
  | "cancelled" | "withdrawn" | "complete" | "unsuccessful" | "awarded" | "contracted";

function terminal(item: Notice): Issue | undefined {
  const tag = item.tag[0], status = item.tender.status;
  if (tag === "tenderCancellation") return "cancelled";
  if (tag === "award") return "awarded";
  if (tag === "contract") return "contracted";
  if (status !== "active" && status !== "planned" && status !== "planning") return status;
}

function summary({ id, tag, date, tender }: Notice) {
  return { id, stage: tag[0], date, status: tender.status };
}

function evidence(ocid: string, batch: ReturnType<typeof group>) {
  const indexed = distinct(batch.index.get(ocid) ?? []);
  const lookup = batch.records.get(ocid);
  const record = lookup?.status === 200 ? lookup.body.records[0] : undefined;
  const history = distinct(record?.releases ?? []);
  const compiled = record?.compiledRelease;
  const version = fingerprint([FORMAT, ocid, indexed.rows, lookup?.status, history.rows, compiled]);
  return { indexed, history, compiled, version, all: [...indexed.rows, ...history.rows] };
}

function agrees(compiled: ReturnType<typeof evidence>["compiled"], latest?: Notice): boolean {
  return Boolean(compiled && latest && compiled.date === latest.date
    && canonical(compiled.tender) === canonical(latest.tender));
}

function reconcileOne(ocid: string, window: Window, batch: ReturnType<typeof group>, prior?: ReturnType<typeof group>) {
  const { indexed, history, compiled, version, all } = evidence(ocid, batch);
  const previous = prior?.index.has(ocid) ? evidence(ocid, prior) : undefined;
  const issues = new Set<Issue>();
  const latest = history.rows.at(-1);
  const byId = new Map(history.rows.map(item => [item.id, canonical(item)]));
  if (!indexed.rows.length) issues.add("index-absent");
  else if (!compiled) issues.add(batch.records.has(ocid) ? "not-found" : "no-lookup");
  if (distinct(all).counts.conflicts) issues.add("release-conflict");
  for (const item of all) {
    const end = terminal(item);
    if (end) issues.add(end);
  }
  if (compiled && latest) {
    // Unlike live OCDS, this projection requires full tender snapshots, not deltas.
    if (indexed.rows.some(item => !byId.has(item.id))) issues.add("index-gap");
    if (history.rows.some((item, i, rows) => i && Date.parse(item.date) === Date.parse(rows[i - 1].date))) {
      issues.add("ambiguous-time");
    }
    if (!agrees(compiled, latest)) issues.add("compiled-mismatch");
    if (all.some(item => item.tender.id !== latest.tender.id)) issues.add("different-tenders");
    let started = false;
    for (const item of history.rows) {
      if (terminal(item)) continue;
      const tag = item.tag[0];
      if (tag === "planning") {
        if (started || item.tender.status === "active") issues.add("stage-mismatch");
      } else {
        if (item.tender.status !== "active") issues.add("stage-mismatch");
        if (tag === "tender" ? started : !started) issues.add("incomplete-history");
        started = true;
      }
    }
    // The replay consists of two complete windows. Never fall back to prior text.
    if (previous) {
      if (previous.all.some(terminal)) issues.add("previously-closed");
      if (!previous.compiled || previous.all.some(item => !byId.has(item.id))) issues.add("prior-gap");
      if ((previous.compiled && !agrees(previous.compiled, previous.history.rows.at(-1))) ||
          previous.all.some(item => byId.has(item.id) && byId.get(item.id) !== canonical(item))) {
        issues.add("prior-conflict");
      }
    }
  }
  const reasons = [...issues].sort();
  const revision = fingerprint(["reconcile-v1", version, previous?.version, window.capturedAt, window.asOf, reasons]);
  const current = reasons.length ? null : latest ?? null;
  return {
    // `current` is for the internal matcher only. Only the receipt is public.
    current,
    receipt: {
      ocid, evidence: version, revision, reasons,
      index: indexed.rows.map(summary), history: history.rows.map(summary),
      indexed: indexed.counts, recorded: history.counts,
      latest: current ? summary(current) : null,
    },
  };
}

/** Strictly increasing snapshots. Absent processes get explicit suppressions, not cached leads. */
export function reconcile(json: string, priorJson?: string) {
  const window = decodeWindow(json);
  const before = priorJson === undefined ? undefined : decodeWindow(priorJson);
  if (before && (Date.parse(before.capturedAt) >= Date.parse(window.capturedAt)
      || Date.parse(before.asOf) >= Date.parse(window.asOf))) {
    throw new Error("Expected a newer discovery window.");
  }
  const batch = group(window), prior = before && group(before);
  const ids = new Set([...batch.index.keys(), ...(prior?.index.keys() ?? [])]);
  const processes = [...ids].sort().map(id => reconcileOne(id, window, batch, prior));
  const totals = { occurrences: 0, ids: 0, replays: 0, conflicts: 0 };
  for (const { receipt } of processes) {
    totals.occurrences += receipt.indexed.occurrences;
    totals.ids += receipt.indexed.ids;
    totals.replays += receipt.indexed.replays;
    totals.conflicts += receipt.indexed.conflicts;
  }
  return {
    format: window.format, asOf: window.asOf, capturedAt: window.capturedAt, pages: window.pages.length,
    indexedProcesses: batch.index.size, indexTotals: totals, processes,
  };
}
