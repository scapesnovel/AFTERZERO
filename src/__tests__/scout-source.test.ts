import { expect, it } from "vitest";
import { decodeWindow, type Window } from "../economy/scout/source.js";
import { sample } from "./scout-sample.js";

const read = (value: unknown) => decodeWindow(JSON.stringify(value));
const message = "Invalid synthetic discovery window.";

it("recognizes a complete fictional projection with offsets and preserved denomination", () => {
  const { source } = sample();
  expect(read(source)).toEqual(source);
  expect(read(source)).not.toBe(source);
});

it("models a missing response, 404 or empty complete page without manufacturing records", () => {
  const { source, release } = sample();
  source.lookups = [{ ocid: release.ocid, status: 404 }];
  expect(read(source)).toEqual(source);
  source.lookups = [];
  expect(read(source)).toEqual(source);
  source.pages[0].body.releases = [];
  expect(read(source)).toEqual(source);
});

it("requires unambiguous bounded wire data; never quotes parse failures", () => {
  const s = JSON.stringify(sample().source);
  for (const input of ["bad input", "[", "null", "[]", "{}", " " + s,
    s.replace("2450.25", "2450.2500000000000001"), s.replace("2450.25", "-0"),
    s.replace('{"format":', '{"format":"wrong","format":'), "x".repeat(262_145)]) {
    expect(() => decodeWindow(input)).toThrow(new Error(message));
  }
});

it.each([
  "2026-02-29T11:01:00Z", "2026-04-31T11:00:00Z", "2026-06-15T24:00:00Z",
  "2026-06-15T11:00:00", "2026-06-15T11:00:60Z", "2026-06-15T11:00:00+14:01",
  "2026-06-15T11:00:00-00:00", "2026-06-15T11:00:00Z\n", "2026-06-15T12:00:01Z",
  "2026-06-15T11:01:00+01:00",
])("refuses invalid or out of order capture %s", capturedAt => {
  expect(() => read({ ...sample().source, capturedAt })).toThrow(message);
});

it("accepts a leap day and simultaneous instants in different offsets", () => {
  const { source } = sample();
  source.asOf = "2028-02-29T16:12:00-06:00";
  source.capturedAt = "2028-02-29T22:12:00Z";
  expect(read(source)).toEqual(source);
});

it.each([
  { format: "fts-live" }, { uri: "not a source" }, { asOf: null }, { pages: [] },
  { pages: Array(9).fill({}) }, { lookups: null }, { lookups: Array(51).fill({}) },
])("rejects extra, missing or unbounded envelopes %#", bad => {
  expect(() => read({ ...sample().source, ...bad })).toThrow(message);
});

it.each([
  { publisher: { name: "Impostor" } }, { license: null }, { version: "1.2" },
  { publishedDate: "2026-06-15T11:00:01Z" }, { publishedDate: "2026-06-15T10:29:59Z" },
  { publisher: { name: "Cabinet Office", email: "hidden" } }, { parties: [] },
])("checks index and record metadata independently %#", patch => {
  const { source } = sample();
  const page = source.pages[0], entry = source.lookups[0];
  if (entry.status !== 200) throw new Error();
  expect(() => read({ ...source, pages: [{ ...page, body: { ...page.body, ...patch } }] })).toThrow(message);
  expect(() => read({ ...source, lookups: [{ ...entry, body: { ...entry.body, ...patch } }] })).toThrow(message);
});

it.each([
  { id: "2026" }, { id: "123456-2025" }, { ocid: "ocds-h6vhtk-0ab123" }, { tag: [] },
  { tag: ["tender", "award"] }, { tag: ["compiled"] }, { tag: ["unrecognized"] },
  { date: "2026-06-15T10:45:00Z" }, { buyer: { id: "ABC" } }, { tender: null },
])("checks notice fields and process namespace %#", patch => {
  const { source, release } = sample();
  Object.assign(release, patch);
  expect(() => read(source)).toThrow(message);
});

it.each([
  { title: "sensitive@example.invalid" }, { title: "a".repeat(513) }, { description: "0123456789" },
  { description: "see https://example.invalid" }, { description: "see example.invalid" },
  { description: "contact someone" }, { description: "one\nline" }, { title: "<script>" },
  { status: "pending" }, { procurementMethod: "take it" }, { mainProcurementCategory: null },
  { classification: { scheme: "CPV", id: 72312000 } }, { classification: { scheme: "OTHER", id: "12345678" } },
  { lots: Array(11).fill({ id: "1" }) }, { contractTerms: { reservedExecution: 0 } },
  { techniques: {} }, { value: { currency: "XXX", amount: 5 } },
  ...[null, "1", -1, 1.234, 1e9].map(amount => ({ value: { currency: "GBP", amount } })),
  { tenderPeriod: { startDate: "2026-06-16T12:00:00+02:00", endDate: "2026-06-16T10:00:00Z" } },
  { tenderPeriod: { endDate: "2026-06-16" } }, { documents: [] }, { id: "1" },
])("limits all tender projections and emits no input on rejection %#", patch => {
  const { source, record } = sample();
  Object.assign(record.compiledRelease.tender, patch);
  expect(() => read(source)).toThrow(new Error(message));
});

it("requires the complete ordered cursor chain even on exact replays", () => {
  const { source } = sample();
  const page = source.pages[0];
  const pages = [
    { ...page, next: "P2" }, { ...page, cursor: "P2", next: "P3" }, { ...page, cursor: "P3" },
  ];
  expect(read({ ...source, pages }).pages).toHaveLength(3);
  for (const bad of [pages.slice(1), pages.slice(0, 2), [pages[0], pages[2]],
    [pages[0], { ...pages[1], next: "P2" }, { ...page, cursor: "P2" }],
    [{ ...page, next: "bad" }, { ...page, cursor: "bad" }]]) {
    expect(() => read({ ...source, pages: bad })).toThrow(message);
  }
});

it("bounds notices, distinct processes and bytes separately", () => {
  const { source, release } = sample();
  source.pages[0].body.releases = Array(26).fill(release);
  expect(() => read(source)).toThrow(message);
  const pages: Window["pages"] = [];
  for (let i = 0; i < 3; i++) {
    const releases = Array.from({ length: 17 }, (_, j) => ({ ...release, ocid: `ocds-h6vhtk-0000${i * 17 + j + 10}-demo` }));
    pages.push({ cursor: i ? `P${i}` : null, next: i === 2 ? null : `P${i + 1}`, body: { ...source.pages[0].body, releases } });
  }
  expect(() => read({ ...source, pages, lookups: [] })).toThrow(message);
  pages[2].body.releases.pop();
  expect(read({ ...source, pages, lookups: [] }).pages).toHaveLength(3);
  const full = sample({ title: "A".repeat(512), description: "B".repeat(512) });
  full.source.pages = Array.from({ length: 8 }, (_, i) => ({
    cursor: i ? `P${i}` : null, next: i === 7 ? null : `P${i + 1}`,
    body: { ...full.source.pages[0].body, releases: Array(25).fill(full.release) },
  }));
  expect(Buffer.byteLength(JSON.stringify(full.source))).toBeGreaterThan(262_144);
  expect(() => read(full.source)).toThrow(message);
});

it("rejects mismatched, duplicate and throttled lookups, never consuming a partial window", () => {
  const { source, record } = sample();
  const entry = source.lookups[0];
  for (const lookups of [[entry, entry], [{ ...entry, status: 404 }], [{ ...entry, status: 503 }],
    [{ ocid: record.ocid, status: 429 }], [{ ...entry, ocid: "ocds-h6vhtk-999999-demo" }]]) {
    expect(() => read({ ...source, lookups })).toThrow(message);
  }
  for (const patch of [{ releases: [] }, { releases: Array(21).fill(record.releases[0]) },
    { releases: [{ ...record.releases[0], ocid: "ocds-h6vhtk-999999-demo" }] },
    { compiledRelease: { ...record.compiledRelease, id: "wrong" } }, { compiledRelease: record.releases[0] },
    { ocid: "ocds-h6vhtk-999999-demo" }]) {
    const next = sample();
    Object.assign(next.record, patch);
    expect(() => read(next.source)).toThrow(message);
  }
});
