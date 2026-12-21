/** Closed, fictional projection of Find a Tender. Not a loader for live OCDS. */
export const FORMAT = "fts-synthetic-v1";
export const FTS = {
  version: "1.1", publisher: { name: "Cabinet Office" },
  license: "http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/",
} as const;
const tags = ["planning", "tender", "tenderAmendment", "tenderUpdate", "tenderCancellation", "award", "contract"] as const;
const states = ["planning", "planned", "active", "cancelled", "unsuccessful", "complete", "withdrawn"] as const;
const methods = ["open", "selective", "limited", "direct"] as const;
const categories = ["services", "works", "goods"] as const;
const currencies = ["GBP", "EUR", "USD"] as const;

export interface Tender {
  id: string;
  status: typeof states[number];
  title?: string;
  description?: string;
  procurementMethod?: typeof methods[number];
  mainProcurementCategory?: typeof categories[number];
  classification?: { scheme: "CPV"; id: string };
  tenderPeriod?: { startDate?: string; endDate?: string };
  techniques?: { hasFrameworkAgreement: boolean };
  contractTerms?: { reservedExecution: boolean };
  lots?: { id: string }[];
  value?: { amount: number; currency: typeof currencies[number] };
}

export interface Notice {
  ocid: string;
  id: string;
  date: string;
  tag: [typeof tags[number]];
  tender: Tender;
}
export interface ProcessRecord {
  ocid: string;
  releases: Notice[];
  compiledRelease: Omit<Notice, "tag"> & { tag: ["compiled"] };
}
type Metadata = typeof FTS & { publishedDate: string };
export interface Window {
  format: typeof FORMAT;
  asOf: string;
  capturedAt: string;
  pages: {
    cursor: string | null;
    next: string | null;
    body: Metadata & { releases: Notice[] };
  }[];
  lookups: ({ ocid: string; status: 404 } | {
    ocid: string; status: 200; body: Metadata & { records: [ProcessRecord] };
  })[];
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid synthetic discovery window.");
}

function fields(value: unknown, keys: string): asserts value is Record<string, unknown> {
  const allowed = keys.split(" ");
  check(value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.includes(key)));
}

function array(value: unknown, min: number, max: number): asserts value is unknown[] {
  check(Array.isArray(value) && value.length >= min && value.length <= max);
}

function matches(value: unknown, pattern: RegExp): asserts value is string {
  check(typeof value === "string" && pattern.test(value));
}

function choice(value: unknown, options: readonly string[]): void {
  check(typeof value === "string" && options.includes(value));
}

/** Wall clock must exist before applying its explicit offset. No local-zone parsing. */
function instant(value: unknown): number {
  matches(value, /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/);
  const wall = value.slice(0, 19), ms = Date.parse(value);
  check(!value.endsWith("-00:00") && Number.isFinite(ms)
    && new Date(wall + "Z").toISOString().slice(0, 19) === wall);
  return ms;
}

function validateTender(t: unknown): void {
  fields(t, "id status title description procurementMethod mainProcurementCategory classification tenderPeriod techniques contractTerms lots value");
  matches(t.id, /^AZ-\d{4}$/);
  choice(t.status, states);
  for (const field of [t.title, t.description]) {
    if (field === undefined) continue;
    matches(field, /^[A-Za-z0-9][A-Za-z0-9 .,;-]{0,511}$/);
    check(!/\d{7}|[a-z0-9]\.[a-z]|\b(?:phone|telephone|e-?mail|contact|www|https?)\b/i.test(field));
  }
  if (t.procurementMethod !== undefined) choice(t.procurementMethod, methods);
  if (t.mainProcurementCategory !== undefined) choice(t.mainProcurementCategory, categories);
  if (t.classification !== undefined) {
    fields(t.classification, "scheme id");
    check(t.classification.scheme === "CPV");
    matches(t.classification.id, /^\d{8}$/);
  }
  if (t.tenderPeriod !== undefined) {
    fields(t.tenderPeriod, "startDate endDate");
    const { startDate, endDate } = t.tenderPeriod;
    const start = startDate === undefined ? -Infinity : instant(startDate);
    if (endDate !== undefined) check(instant(endDate) > start);
  }
  if (t.techniques !== undefined) {
    fields(t.techniques, "hasFrameworkAgreement");
    check(typeof t.techniques.hasFrameworkAgreement === "boolean");
  }
  if (t.contractTerms !== undefined) {
    fields(t.contractTerms, "reservedExecution");
    check(typeof t.contractTerms.reservedExecution === "boolean");
  }
  if (t.lots !== undefined) {
    array(t.lots, 0, 10);
    for (const lot of t.lots) {
      fields(lot, "id");
      matches(lot.id, /^\d{1,3}$/);
    }
  }
  if (t.value !== undefined) {
    fields(t.value, "amount currency");
    choice(t.value.currency, currencies);
    const amount = t.value.amount;
    check(typeof amount === "number" && /^\d{1,9}(?:\.\d{1,2})?$/.test(String(amount)));
  }
}

const processId = /^ocds-h6vhtk-[0-9a-f]{6}-demo$/;

function release(value: unknown, published: number, ocid?: string, compiled = false): string {
  fields(value, "ocid id date tag tender");
  matches(value.ocid, processId);
  check((ocid === undefined || value.ocid === ocid) && instant(value.date) <= published);
  array(value.tag, 1, 1);
  if (compiled) {
    check(value.tag[0] === "compiled" && value.id === `${ocid}-${value.date}`);
  } else {
    matches(value.id, /^\d{6}-20\d\d$/);
    check(value.id.slice(-4) === String(value.date).slice(0, 4));
    choice(value.tag[0], tags);
  }
  validateTender(value.tender);
  return value.ocid;
}

function metadata(body: Record<string, unknown>, captured: number): number {
  fields(body.publisher, "name");
  check(body.publisher.name === FTS.publisher.name && body.license === FTS.license && body.version === FTS.version);
  const published = instant(body.publishedDate);
  check(published <= captured);
  return published;
}

function validate(value: unknown): asserts value is Window {
  fields(value, "format asOf capturedAt pages lookups");
  const captured = instant(value.capturedAt);
  check(value.format === FORMAT && captured <= instant(value.asOf));
  array(value.pages, 1, 8);
  const seen = new Set<string>(), processes = new Set<string>();
  let cursor: string | null = null;
  for (const [index, page] of value.pages.entries()) {
    fields(page, "cursor next body");
    check(page.cursor === cursor);
    if (index === value.pages.length - 1) check(page.next === null);
    else {
      matches(page.next, /^P\d{1,3}$/);
      check(!seen.has(page.next));
      seen.add(page.next);
      cursor = page.next;
    }
    const body = page.body;
    fields(body, "publisher version license publishedDate releases");
    const published = metadata(body, captured);
    array(body.releases, value.pages.length === 1 ? 0 : 1, 25);
    for (const item of body.releases) processes.add(release(item, published));
  }
  check(processes.size <= 50);
  array(value.lookups, 0, 50);
  for (const entry of value.lookups) {
    fields(entry, "ocid status body");
    matches(entry.ocid, processId);
    check(processes.delete(entry.ocid)); // At most one response per indexed process.
    if (entry.status === 404) {
      check(entry.body === undefined);
      continue;
    }
    check(entry.status === 200);
    const body = entry.body;
    fields(body, "publisher version license publishedDate records");
    const published = metadata(body, captured);
    array(body.records, 1, 1);
    const [record] = body.records;
    fields(record, "ocid releases compiledRelease");
    check(record.ocid === entry.ocid);
    array(record.releases, 1, 20);
    for (const item of record.releases) release(item, published, entry.ocid);
    release(record.compiledRelease, published, entry.ocid, true);
  }
}

/** Only called on built-in JSON.stringify output. Never surface source text on failure. */
export function decodeWindow(json: string): Window {
  try {
    check(typeof json === "string" && Buffer.byteLength(json) <= 262_144);
    const value: unknown = JSON.parse(json);
    // Require the compact JS representation, including unambiguous keys and numbers.
    check(JSON.stringify(value) === json);
    validate(value);
    return value;
  } catch {
    throw new Error("Invalid synthetic discovery window.");
  }
}
