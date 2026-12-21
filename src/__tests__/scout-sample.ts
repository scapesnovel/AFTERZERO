/** Independent small examples for exercising the boundary, not the shipped replay. */
import { FORMAT, FTS, type Notice, type ProcessRecord, type Tender, type Window } from "../economy/scout/source.js";

export function sample(tender: Partial<Tender> = {}) {
  const date = "2026-06-15T11:30:00+01:00";
  const ocid = "ocds-h6vhtk-0ab123-demo";
  const release: Notice = {
    ocid, id: "100001-2026", tag: ["tender"], date,
    tender: {
      id: "AZ-0001", status: "active", procurementMethod: "open", mainProcurementCategory: "services",
      classification: { scheme: "CPV", id: "72312100" }, techniques: { hasFrameworkAgreement: false },
      contractTerms: { reservedExecution: false }, lots: [],
      title: "Retail order lines", description: "We require deduplication of 800 retail order lines in one CSV file.",
      tenderPeriod: { startDate: date, endDate: "2026-06-23T10:30:00Z" },
      value: { amount: 2450.25, currency: "GBP" }, ...tender,
    },
  };
  const record: ProcessRecord = {
    ocid, releases: [structuredClone(release)],
    compiledRelease: { ...structuredClone(release), id: `${ocid}-${date}`, tag: ["compiled"] },
  };
  const meta = { ...FTS, publishedDate: "2026-06-15T10:40:00Z" };
  const source: Window = {
    format: FORMAT, asOf: "2026-06-15T12:00:00Z", capturedAt: "2026-06-15T11:00:00Z",
    pages: [{ cursor: null, next: null, body: { ...meta, releases: [release] } }],
    lookups: [{ ocid, status: 200, body: { ...meta, records: [record] } }],
  };
  return { source, release, record };
}
