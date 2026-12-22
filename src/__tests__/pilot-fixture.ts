// Invented API shapes only. Never load a notice, URL or response snapshot in these tests.
import { LICENCE } from "../economy/pilot/sample.js";

export const NOW = Date.parse("2026-12-22T08:00:00Z");
export const meta = {
  publisher: { name: "Cabinet Office" }, version: "1.1", license: LICENCE,
  publishedDate: "2026-12-22T08:00:00Z",
};
export function release(num = 1, patch: Record<string, unknown> = {}) {
  return {
    ocid: `ocds-h6vhtk-${num.toString(16).padStart(6, "0")}`,
    id: "000123-2026", date: "2026-12-20T12:00:00+00:00", tag: ["tender"], initiationType: "tender",
    tender: {
      status: "active", procurementMethod: "open", mainProcurementCategory: "services",
      classification: { scheme: "CPV", id: "72312100" }, lots: [],
      techniques: { hasFrameworkAgreement: false }, contractTerms: { reservedExecution: false },
      tenderPeriod: { startDate: "2026-12-20T13:00:00+01:00", endDate: "2027-01-15T12:00:00Z" },
      title: "Retail order lines", description: "We require deduplication of 900 retail order lines in one CSV file.",
      ...patch,
    },
  };
}
export function record(r = release()) {
  return { ...meta, records: [{ ocid: r.ocid, releases: [r], compiledRelease: { ...r, tag: ["compiled"], id: "compiled" } }] };
}
