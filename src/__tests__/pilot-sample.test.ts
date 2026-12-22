import { expect, it } from "vitest";
import { PilotSample } from "../economy/pilot/sample.js";
import { meta, NOW, record, release } from "./pilot-fixture.js";

function sample(...releases: unknown[]) {
  const s = new PilotSample();
  s.addPage({ ...meta, releases }, NOW);
  return s;
}

function checked(r = release(), body: unknown = record(r)) {
  const s = sample(r);
  s.checkRecord(r.ocid, { status: 200, body }, NOW);
  return s.totals(NOW);
}

it("requires a record even for an exact task; emits no prose, values, IDs or action path", () => {
  const r = { ...release(1, { value: { amount: 447712, currency: "GBP" } }),
    buyer: { name: "SENTINEL" }, parties: [{ contactPoint: { email: "SENTINEL" } }] };
  const s = sample(r);
  expect(s.totals(NOW)).toMatchObject({ decisions: { technicalOnly: 0, unproven: 1 }, signals: { technicalBeforeHistory: 1 } });
  s.checkRecord(r.ocid, { status: 200, body: record(r) }, NOW);
  const totals = s.totals(NOW);
  expect(totals).toMatchObject({ signals: { boundedTask: 1, it72: 1, csv: 1, targetCpv: 1, cleanup: 1, retailOrders: 1 },
    digital: { services: 1, open: 1, checked: 1 }, records: { consistent: 1 }, decisions: { technicalOnly: 1 } });
  expect(JSON.stringify(totals)).not.toMatch(/447712|SENTINEL|GBP|72312100|ocds|000123|We require|queue|buyer|draft|quote/);
  expect(JSON.stringify(s)).toBe("{}");
  expect(s.totals(NOW + 86_400_000)).toMatchObject({ stale: true, decisions: { technicalOnly: 0, suppressed: 1 } });
});

it("reconciles occurrences, scoped IDs and new revisions, independent of index order", () => {
  const a = release(), b = release(2);
  const change = { ...release(1, { description: "Software project" }), id: "000124-2026",
    date: "2026-12-20T19:11:00.123Z", tag: ["tenderUpdate"] };
  const s = sample(change, b);
  s.addPage({ ...meta, license: meta.license.replace("https:", "http:"), releases: [a, a] }, NOW);
  const x = record(change);
  x.records[0].releases.push(a);
  s.checkRecord(a.ocid, { status: 200, body: x }, NOW);
  expect(s.totals(NOW)).toMatchObject({ pages: 2, occurrences: 4, notices: 3, processes: 2, multiple: 1, conflicts: 0,
    signals: { boundedTask: 1, broaderOnly: 1, broaderOnlyChecked: 1 }, decisions: { technicalOnly: 0, unproven: 2 } });
});

it("rejects tied and contradictory versions and never asks for them", () => {
  const a = release(), b = release(2);
  const s = sample(a, { ...a, id: "000000-2025" }, b, release(2, { status: "withdrawn" }));
  expect(s.targets(NOW)).toEqual([]);
  expect(s.totals(NOW)).toMatchObject({ conflicts: 2, decisions: { suppressed: 2 }, categories: { services: 0 } });
});

it("prioritizes possible fit, broader leads, then negative controls within a hard limit", () => {
  const non = { title: "Generic work", description: "A purchase.", classification: { scheme: "CPV", id: "03000000" } };
  const rows = [release(1, non), release(2, non), release(3, { ...non, description: "CSV project" }),
    release(4, { ...non, classification: { scheme: "CPV", id: "72000000" } }),
    release(5, { ...non, classification: { scheme: "CPV", id: "72310000" } }), release(6)];
  const s = sample(...rows);
  const targets = s.targets(NOW);
  expect(targets).toEqual([6, 5, 3, 4, 1].map(n => release(n).ocid));
  targets.push(release(2).ocid);
  expect(() => s.checkRecord(release(2).ocid, { status: 404 }, NOW)).toThrow();
  for (const id of s.targets(NOW)) s.checkRecord(id, { status: 404 }, NOW);
  expect(s.totals(NOW)).toMatchObject({ decisions: { suppressed: 5 }, records: { missing: 5 },
    lookupGroups: { bounded: 1, wider: 2, otherIT: 1, other: 1 } });
  expect(() => s.checkRecord(release(1).ocid, { status: 404 }, NOW)).toThrow();
  expect(() => s.addPage({ ...meta, releases: [] }, NOW)).toThrow();
});

it.each([
  { license: meta.license + "/" }, { version: "2.0" }, { publisher: {} }, { license: meta.license + "x" }, { publishedDate: "2026-02-29T00:00:00Z" },
  { publishedDate: "2026-12-23T00:00:00Z" }, { publishedDate: "2026-12-21T00:00:00-00:00" },
  { warnings: ["SENTINEL"] }, { error: "SENTINEL" }, { releases: Array(51).fill(release()) }, { releases: null },
  { releases: [release(), { ...release(2), ocid: "ocds-h6vhtk-123456/SENTINEL" }] },
  { releases: [{ ...release(), id: "123456-2026-SENTINEL" }] }, { releases: [{ ...release(), date: "2026-11-31T06:00:00Z" }] },
])("rejects a bad package atomically with a fixed error %#", patch => {
  const s = new PilotSample();
  expect(() => s.addPage({ ...meta, releases: [], ...patch }, NOW)).toThrow(/^Unsupported public package$/);
  expect(s.totals(NOW).processes).toBe(0);
});

it.each([
  ["conflicting terms", { ...record().records[0], compiledRelease: record(release(1, { lots: [{ id: "1" }] })).records[0].compiledRelease }],
  ["wrong compiled date", { ...record().records[0], compiledRelease: { ...record().records[0].compiledRelease, date: meta.publishedDate } }],
  ["no compiled state", { ...record().records[0], compiledRelease: null }],
  ["mixed OCIDs", { ...record().records[0], releases: [release(), release(2)] }],
  ["wrong process", record(release(2)).records[0]],
  ["other notice", { ...record().records[0], releases: [{ ...release(), id: "000000-2026" }] }],
  ["conflicting history", { ...record().records[0], releases: [release(), release(1, { title: "New terms" })] }],
] as const)("suppresses %s", (_, item) => {
  expect(checked(release(), { ...meta, records: [item] })).toMatchObject({ records: { inconsistent: 1 }, decisions: { suppressed: 1 } });
});

it.each(["tenderCancellation", "tenderUpdate", "award", "contract", "other"])("never revives an indexed request after %s", tag => {
  const x = record();
  x.records[0].releases.push({ ...release(), id: "000124-2026", tag: [tag], date: "2026-12-21T07:00:00Z" });
  expect(checked(release(), x)).toMatchObject({ records: { superseded: 1 }, decisions: { suppressed: 1 } });
});

it.each([
  { license: undefined }, { records: [] }, { records: [record().records[0], record().records[0]] },
  { records: [{ ...record().records[0], releases: Array(101).fill(release()) }] }, { links: { next: "x" } },
])("does not use an unsupported or partial record %#", patch => {
  expect(() => checked(release(), { ...record(), ...patch })).toThrow();
});

it.each([
  { procurementMethod: "limited" }, { mainProcurementCategory: "goods" }, { mainProcurementCategory: "works" },
  { classification: { scheme: "CPV", id: "72000000" } }, { lots: [{ id: 1 }] },
  { techniques: { hasFrameworkAgreement: true } }, { otherRequirements: { reservedParticipation: ["special"] } },
  { contractTerms: { reservedExecution: true } }, { tenderPeriod: { endDate: "2026-12-24T08:00:00Z" } },
])("rules out a known mismatch even for the right task %#", patch => {
  expect(checked(release(1, patch)).decisions.outside).toBe(1);
});

it.each([
  { selectionCriteria: {} }, { contractTerms: { reservedExecution: false, performanceTerms: "other obligations" } },
  { lots: undefined }, { techniques: {} }, { contractTerms: undefined }, { classification: { scheme: "other", id: "72312100" } },
  { procurementMethod: undefined }, { mainProcurementCategory: "other" }, { tenderPeriod: { endDate: "2027-01-01T12:00:00Z" } },
  { tenderPeriod: { startDate: "2026-12-23T13:00:00Z", endDate: "2027-01-01T12:00:00Z" } },
  { tenderPeriod: { startDate: meta.publishedDate, endDate: "2027-02-30T17:00:00Z" } },
])("doesn't infer positive terms from missing, ambiguous or future facts %#", patch => {
  expect(checked(release(1, patch)).decisions.unproven).toBe(1);
});

it.each([
  { description: "contact SENTINEL" }, { description: "x@example.invalid" }, { description: "https://example.invalid" },
  { description: "© third party" }, { description: "<p>CSV</p>" }, { title: "1 2.3-4567" },
  { title: "x".repeat(513) }, { description: release().tender.description + " ".repeat(8192) },
])("skips both wording fields on a risk signal, without prefix matches %#", patch => {
  expect(checked(release(1, patch)).signals).toMatchObject({ wordingChecked: 0, boundedTask: 0, csv: 0, retailOrders: 0 });
});

it("counts false promotions and missed intent on a small separate synthetic control set", () => {
  const controls: [string, boolean][] = [
    ["The authority requests normalisation of one CSV file containing 1,000 retail order lines.", true],
    ["Please remove duplicates from 301 retail order lines in a single CSV file.", true],
    ["Please dedupe the 120 retail order lines in our sole CSV.", true],
    ["The authority requests normalisation of one CSV file containing 1,001 retail order lines.", false],
    ["CSV software support for retail orders.", false],
    ["We no longer require data cleansing.", false],
    ["We require deduplication of 900 retail order lines in one CSV file. Upload credentials.", false],
    ["We require a supplier to deduplicate 100 customer records.", false],
  ];
  const counts = { hit: 0, miss: 0, falsePositive: 0, correctNegative: 0 };
  for (const [description, intended] of controls) {
    const t = checked(release(1, { description }));
    const found = t.decisions.technicalOnly === 1;
    counts[intended ? found ? "hit" : "miss" : found ? "falsePositive" : "correctNegative"]++;
    if (!found && intended) expect(t.signals.broaderOnly).toBe(1);
  }
  expect(counts).toEqual({ hit: 2, miss: 1, falsePositive: 0, correctNegative: 5 });
});

it("distinguishes incomplete index terms and old packages from a confirmed match", () => {
  const r = release(1, { lots: undefined, procurementMethod: undefined, techniques: {}, contractTerms: {}, tenderPeriod: {} });
  expect(checked(r).missing).toEqual({ method: 1, window: 1, noFrameworkProof: 1, reservationProof: 1, lotList: 1 });
  expect(checked(release(), { ...record(), publishedDate: "2026-12-21T08:00:00Z" }))
    .toMatchObject({ decisions: { suppressed: 1 }, records: { oldPackage: 1 } });
  const extra = { ...release(), description: "SENTINEL" };
  expect(checked(extra).decisions.unproven).toBe(1);
});

it("suppresses expired, stale, withdrawn, future and revived releases", () => {
  const period = release(1, { tenderPeriod: { endDate: meta.publishedDate } });
  const old = { ...release(2), date: "2026-11-22T08:00:00Z" };
  const future = { ...release(3), date: "2026-12-22T08:00:01Z" };
  const withdrawn = release(4, { status: "withdrawn" });
  const revived = { ...release(4), date: "2026-12-21T08:00:01Z", id: "000124-2026" };
  expect(sample(period, old, future, withdrawn, revived).totals(NOW).decisions.suppressed).toBe(4);
});
