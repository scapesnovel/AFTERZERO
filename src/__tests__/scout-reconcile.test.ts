import { expect, it } from "vitest";
import { reconcile } from "../economy/scout/reconcile.js";
import type { Notice, Window } from "../economy/scout/source.js";
import { sample } from "./scout-sample.js";

const windowOf = (w: Window, previous?: Window) => reconcile(JSON.stringify(w), JSON.stringify(previous));
const one = (w: Window, previous?: Window) => windowOf(w, previous).processes[0];

function changed(patch: Partial<Notice> = {}) {
  const { source, record, release } = sample();
  const update: Notice = {
    ...structuredClone(release), id: "100002-2026", tag: ["tenderAmendment"], date: "2026-06-15T10:31:00Z",
    tender: { ...release.tender, value: undefined, description: "Revised requirement." }, ...patch,
  };
  record.releases.unshift(update); // Not in date order; absent from the release page.
  record.compiledRelease = {
    ...structuredClone(update), tag: ["compiled"], id: `${record.ocid}-${update.date}`,
  };
  return { source, release, record, update };
}

function next() {
  const value = sample();
  value.source.capturedAt = "2026-06-16T10:00:00Z";
  value.source.asOf = "2026-06-16T11:00:00Z";
  return value;
}

it("partitions every release including exact cross-page replays and conflict variants", () => {
  const { source, release } = sample();
  const page = source.pages[0];
  const conflict = { ...release, tender: { ...release.tender, title: "Different" } };
  source.pages = [{ ...page, next: "P2" }, {
    cursor: "P2", next: null, body: { ...page.body, releases: [release, conflict, conflict] },
  }];
  const result = windowOf(source);
  expect(result.indexTotals).toEqual({ occurrences: 4, replays: 2, ids: 1, conflicts: 1 });
  expect(result.processes).toHaveLength(1);
  expect(result.processes[0].receipt.reasons).toEqual(["release-conflict"]);
  expect(result.processes[0].current).toBeNull();
  source.pages[1].body.releases.reverse();
  expect(windowOf(source)).toEqual(result);
});

it("separates process-local IDs, stable across record and notice order", () => {
  const first = sample(), second = sample();
  const entry = second.source.lookups[0];
  if (entry.status !== 200) throw new Error();
  const ocid = "ocds-h6vhtk-000002-demo";
  entry.ocid = second.record.ocid = second.record.releases[0].ocid = second.release.ocid = ocid;
  second.record.compiledRelease.ocid = ocid;
  second.record.compiledRelease.id = `${ocid}-${second.release.date}`;
  const { source } = first;
  source.pages[0].body.releases.push(second.release);
  source.lookups.push(entry);
  const w = windowOf(source);
  expect(w.indexedProcesses).toBe(2);
  expect(w.indexTotals).toEqual({ occurrences: 2, replays: 0, ids: 2, conflicts: 0 });
  expect(w.processes.map(p => p.receipt.ocid)).toEqual([ocid, first.record.ocid]);
  source.pages[0].body.releases.reverse();
  source.lookups.reverse();
  expect(windowOf(source)).toEqual(w);
  expect(w.processes.every(p => p.current && !p.receipt.reasons.length)).toBe(true);
});

it("uses the full latest projection, never an older price or the first index title", () => {
  const { source, update, record } = changed();
  const { receipt, current } = one(source);
  expect(current).toEqual(update);
  expect(current?.tender.value).toBeUndefined();
  expect(receipt.latest).toMatchObject({ id: update.id, stage: "tenderAmendment" });
  expect(JSON.stringify(receipt)).not.toMatch(/Revised|Retail|CSV|2450\.25/);
  record.releases.reverse();
  expect(one(source).receipt).toEqual(receipt);
});

it("versions meaning, not object insertion order or duplicate frequency", () => {
  const { source, release, record } = sample();
  const initial = one(source).receipt;
  source.pages[0].body.releases.push({ tender: release.tender,
    date: release.date, tag: release.tag, id: release.id, ocid: release.ocid });
  record.releases.push(release);
  const replay = one(source).receipt;
  expect(replay.revision).toBe(initial.revision);
  expect(replay.recorded.replays).toBe(1);
  expect(replay.indexed.replays).toBe(1);
  expect(replay.reasons).toEqual([]);
  const later = one({ ...source, asOf: "2026-06-15T12:00:01Z" }).receipt;
  expect(later.evidence).toBe(initial.evidence);
  expect(later.revision).not.toBe(initial.revision);
  expect(one(changed().source).receipt.evidence).not.toBe(initial.evidence);
  expect(one(sample({ title: "Changed" }).source).receipt.revision).not.toBe(initial.revision);
});

it.each([
  ["tenderCancellation", "cancelled"], ["award", "awarded"], ["contract", "contracted"],
] as const)("never reopens %s on a later active update", (stage, issue) => {
  const { source, record, release } = changed();
  record.releases.push({ ...release, id: "000003-2026", date: "2026-06-15T10:30:30Z", tag: [stage] });
  const result = one(source);
  expect(result.current).toBeNull();
  expect(result.receipt.reasons).toContain(issue);
});

it.each(["cancelled", "withdrawn", "complete", "unsuccessful"] as const)("suppresses %s status even with a tender tag", status => {
  const result = one(sample({ status }).source);
  expect(result.receipt.reasons).toEqual([status]);
  expect(result.current).toBeNull();
});

it("suppresses an index-only cancellation even when the record is still active", () => {
  const { source, release } = sample();
  source.pages[0].body.releases.push({ ...release, tag: ["tenderCancellation"], id: "100002-2026" });
  expect(one(source).receipt.reasons).toEqual(["cancelled", "index-gap"]);
});

it("distinguishes an absent lookup from a missing source record", () => {
  const { source, release } = sample();
  source.lookups = [];
  expect(one(source).receipt.reasons).toEqual(["no-lookup"]);
  source.lookups = [{ ocid: release.ocid, status: 404 }];
  expect(one(source).receipt.reasons).toEqual(["not-found"]);
  expect(one(source).current).toBeNull();
});

it("never guesses through a mismatch, missing tender, tied timestamp or change of identity", () => {
  const mismatch = changed();
  mismatch.record.compiledRelease.tender.title = "stale";
  expect(one(mismatch.source).receipt.reasons).toEqual(["compiled-mismatch"]);
  const gap = changed();
  gap.record.releases.pop();
  expect(one(gap.source).receipt.reasons).toEqual(["incomplete-history", "index-gap"]);
  const tie = changed({ date: "2026-06-15T10:30:00Z" });
  expect(one(tie.source).receipt.reasons).toContain("ambiguous-time");
  const other = changed({ tender: { ...sample().release.tender, id: "AZ-0002" } });
  expect(one(other.source).receipt.reasons).toContain("different-tenders");
  const stale = sample();
  stale.record.releases[0].tender.title = "different";
  expect(one(stale.source).receipt.reasons).toEqual(["compiled-mismatch", "release-conflict"]);
});

it("allows planning before a request but not contradictory or repeated starts", () => {
  const { source, record, release } = sample();
  record.releases.push({ ...release, id: "000002-2026", date: "2026-06-14T09:00:00Z",
    tag: ["planning"], tender: { ...release.tender, status: "planned" } });
  expect(one(source).receipt.reasons).toEqual([]);
  for (const stage of ["tender", "planning"] as const) {
    const invalid = one(changed({ tag: [stage] }).source);
    expect(invalid.current).toBeNull();
    expect(invalid.receipt.reasons).toContain(stage === "planning" ? "stage-mismatch" : "incomplete-history");
  }
});

it("a refresh must be new, and disappearance is an explicit suppression", () => {
  const before = sample().source, { source } = next();
  expect(() => windowOf(before, before)).toThrow(/newer/);
  expect(() => windowOf(before, source)).toThrow(/newer/);
  expect(() => windowOf({ ...source, capturedAt: before.capturedAt }, before)).toThrow(/newer/);
  expect(one(source, before).current).not.toBeNull();
  source.pages[0].body.releases = [];
  source.lookups = [];
  const result = windowOf(source, before);
  expect(result.indexedProcesses).toBe(0);
  expect(result.processes[0].receipt.reasons).toEqual(["index-absent"]);
  expect(result.processes[0].current).toBeNull();
  expect(windowOf(source).processes).toEqual([]);
});

it("no stale resurrection after history regression, redefinition or disputed compilation", () => {
  const { source } = next();
  const cancelled = changed({ tag: ["tenderCancellation"] });
  const result = one(source, cancelled.source);
  expect(result.receipt.reasons).toEqual(["previously-closed", "prior-gap"]);
  expect(result.current).toBeNull();
  expect(one(source, sample({ title: "different" }).source).receipt.reasons).toEqual(["prior-conflict"]);
  const bad = sample();
  bad.record.compiledRelease.tender.status = "withdrawn";
  expect(one(source, bad.source).receipt.reasons).toEqual(["prior-conflict"]);
  expect(one(source, { ...sample().source, lookups: [] }).receipt.reasons).toEqual(["prior-gap"]);
});
