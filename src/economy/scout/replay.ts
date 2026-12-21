/** Two complete, fictional captures. Never fetch or splice in external material. */
import { fingerprint } from "./reconcile.js";
import { screenWindow } from "./screen.js";
import { FORMAT, FTS, type Notice, type ProcessRecord, type Tender, type Window } from "./source.js";

const REPLAY = "fts-september-demo-v1";
const first = "2026-09-10T09:00:00+01:00", next = "2026-09-15T09:30:00+01:00";
const closes = "2026-09-28T12:00:00+01:00";
const period = (endDate: string) => ({ startDate: first, endDate });
const request = (lines: string) => `We require deduplication of ${lines} retail order lines in one CSV file.`;
const cpv = (id: string) => ({ scheme: "CPV" as const, id });
const changes: Record<number, Partial<Tender>> = {
  1: { description: request("800"), value: { currency: "GBP", amount: 1425.25 } },
  2: { description: request("520") },
  3: { description: request("up to 900") },
  4: { description: request("650") },
  5: { title: "Retail order lines normalisation", description: "We seek normalisation of retail order lines in one CSV file." },
  6: { description: request("270") },
  7: { description: request("720"), tenderPeriod: period("2026-09-16T23:00:00+01:00") },
  8: { description: request("850"), tenderPeriod: { startDate: "2026-08-16T10:00:00Z", endDate: closes } },
  9: { status: "planned", tenderPeriod: undefined },
  10: { description: request("200") },
  11: { tenderPeriod: period("2026-09-13T14:00:00Z") },
  12: { techniques: { hasFrameworkAgreement: true }, value: { currency: "GBP", amount: 420000 } },
  13: { procurementMethod: "selective", contractTerms: { reservedExecution: true }, lots: [{ id: "1" }, { id: "2" }] },
  14: { description: request("600") + " Includes personal names and addresses." },
  15: { description: request("750") + " A registration fee applies." },
  16: { description: "We do not require deduplication of 500 retail order lines in one CSV file." },
  17: { classification: cpv("72316000"), description: "The authority seeks a monthly analysis dashboard for retail orders." },
  18: { title: "CSV preparation", description: "Retail order lines, CSV exports and deduplication are discussion topics." },
  19: { tenderPeriod: { startDate: first }, description: request("410") },
  20: { description: "Please remove duplicate lines from a single CSV file containing 450 retail order lines." },
  21: { description: request("300") + " External upload instructions apply." },
  22: { mainProcurementCategory: "goods", classification: cpv("48600000") },
  23: { techniques: undefined, value: undefined },
  24: { status: "planned", title: "One-off retail order-line CSV", tenderPeriod: undefined, value: undefined },
  25: { description: request("370") },
  26: { description: request("280") },
  27: { description: request("290") },
  28: { description: request("310") },
  29: { description: request("1,001"), value: { currency: "USD", amount: 0 } },
  30: {
    title: "Data preparation for retail order lines", classification: cpv("72310000"),
    description: "We invite bids to standardise one CSV file containing 300 retail order lines.",
    value: { currency: "EUR", amount: 725.5 }, tenderPeriod: { startDate: next, endDate: "2026-09-21T10:00:00Z" },
  },
};

function initial(n: number): Notice {
  const id = String(n).padStart(4, "0"), ocid = `ocds-h6vhtk-00${id}-demo`;
  const date = n === 8 ? "2026-08-16T10:00:00Z" : n > 24 ? next : first;
  const tender: Tender = {
    id: `AZ-${id}`, status: "active", title: "Retail order lines", description: request("500"),
    classification: cpv("72312100"), mainProcurementCategory: "services", procurementMethod: "open",
    techniques: { hasFrameworkAgreement: false }, contractTerms: { reservedExecution: false }, lots: [],
    tenderPeriod: { startDate: date, endDate: closes }, value: { currency: "GBP", amount: 950 }, ...changes[n],
  };
  return {
    ocid, date, tender, tag: [tender.status === "planned" ? "planning" : "tender"],
    // A release ID alone is not globally unique, even between different open requests.
    id: n === 30 ? "710001-2026" : `71${id}-2026`,
  };
}

function revise(base: Notice, tag: Notice["tag"][0], patch: Partial<Tender>, date = next): Notice {
  return { ...base, id: `72${base.id.slice(2)}`, date, tag: [tag], tender: { ...base.tender, ...patch } };
}

function snapshot(refresh: boolean): Window {
  const day = refresh ? "2026-09-15" : "2026-09-14";
  const meta = { ...FTS, publishedDate: `${day}T09:35:00Z` };
  const index: Notice[] = [], lookups: Window["lookups"] = [];
  for (let n = 1; n <= (refresh ? 30 : 24); n++) {
    if (n === 4 && refresh) continue; // Absent, not a confirmed cancellation.
    const base = initial(n), { ocid } = base;
    index.push(base);
    if (n === 6 && refresh) { lookups.push({ ocid, status: 404 }); continue; }
    if (n === 27) continue;
    let latest = base;
    if (n === 10) latest = revise(base, "award", { status: "complete" }, "2026-09-13T14:00:00Z");
    if (refresh) {
      if (n === 2) latest = revise(base, "tenderAmendment", { description: request("4,800") });
      if (n === 3) latest = revise(base, "tenderCancellation", { status: "cancelled" });
      if (n === 5) {
        latest = revise(base, "tenderUpdate", {
          description: "The buyer seeks normalisation of up to 1,000 retail order lines in a single CSV file.",
          classification: cpv("72330000"), value: undefined,
        });
        index.push(latest);
      }
      if (n === 24) {
        latest = revise(base, "tender", {
          status: "active", tenderPeriod: { startDate: next, endDate: closes }, value: { currency: "USD", amount: 650 },
          description: "The authority is seeking a supplier to deduplicate and normalize 360 retail order lines in one CSV file.",
        });
        index.push(latest, latest);
      }
      if (n === 25) index.push({ ...base, tender: { ...base.tender, description: request("530") } });
      if (n === 28) index.push(revise(base, "tenderUpdate", { value: undefined }, "2026-09-15T09:00:00Z"));
    }
    const record: ProcessRecord = {
      ocid, releases: latest === base ? [base] : [latest, base],
      compiledRelease: { ...latest, tag: ["compiled"], id: `${ocid}-${latest.date}` },
    };
    if (n === 1) record.releases.push(base);
    if (n === 26) record.compiledRelease.tender = { ...base.tender, status: "withdrawn" };
    lookups.push({ ocid, status: 200, body: { ...meta, records: [record] } });
  }
  index.push(index[0]); // Cross-page replay, not another opportunity.
  return {
    format: FORMAT, asOf: `${day}T10:00:00Z`, capturedAt: `${day}T09:40:00Z`,
    pages: [
      { cursor: null, next: "P2", body: { ...meta, releases: index.slice(0, 16) } },
      { cursor: "P2", next: null, body: { ...meta, releases: index.slice(16) } },
    ],
    lookups,
  };
}

export function fictionalSource() {
  return { replay: REPLAY, initial: snapshot(false), refresh: snapshot(true) };
}

// Fictional intent labels for measuring misses, NOT inputs to the screening policy.
// #20 is a direct request even though its wording differs from the main examples.
function compareLabels(decisions: ReturnType<typeof screenWindow>, intended: number[]) {
  const expected = intended.map(n => `ocds-h6vhtk-${String(n).padStart(6, "0")}-demo`);
  const { reviewQueue } = decisions;
  return {
    expected, matched: expected.filter(id => reviewQueue.includes(id)),
    missed: expected.filter(id => !reviewQueue.includes(id)),
    unexpected: reviewQueue.filter(id => !expected.includes(id)),
  };
}

export function replay() {
  const fixture = fictionalSource();
  const previousJson = JSON.stringify(fixture.initial);
  const initial = screenWindow(previousJson), refresh = screenWindow(JSON.stringify(fixture.refresh), previousJson);
  const earlier = new Map(initial.decisions.map(row => [row.receipt.ocid, row]));
  const transitions = refresh.decisions.map(row => {
    const ocid = row.receipt.ocid, past = earlier.get(ocid);
    const from = past?.disposition ?? null, to = row.disposition;
    const queue = to === "review" ? from === "review" ? "retained" : "added" : from === "review" ? "removed" : "out";
    const evidence = !past ? "new" : past.receipt.evidence === row.receipt.evidence ? "same" : "changed";
    return { ocid, from, to, queue, evidence } as const;
  });
  const benchmark = {
    initial: compareLabels(initial, [1, 2, 3, 4, 6, 7, 8, 20]),
    refresh: compareLabels(refresh, [1, 5, 20, 24, 30]),
  };
  return { replay: REPLAY, sourceFingerprint: fingerprint(fixture), initial, refresh, transitions, benchmark };
}

export type Replay = ReturnType<typeof replay>;
