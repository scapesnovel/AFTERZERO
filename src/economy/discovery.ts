/** Only coded, redacted operator observations. No raw listings or executable text. */
import { createHash } from "node:crypto";

export const CSV_HEADER = "origin,ref,day,segment,need,evidence,budget_cents";
export const MAX_BYTES = 16_384;
export const MAX_ROWS = 250;
export const MAX_CENTS = 999_999_999;
const DAY_MS = 86_400_000;
const offers = {
  duplicates: "cleanup", formats: "cleanup",
  totals: "report", trends: "report",
  intake: "form", validation: "form",
} as const;
const segments = ["retail", "services", "nonprofit"] as const;
const classes = ["idea", "problem", "request"] as const;
type Need = keyof typeof offers;
export type Offer = typeof offers[Need];
export type Segment = typeof segments[number];
export type OpportunityId = `${Segment}:${Offer}`;

export interface Observation {
  origin: string;
  ref: string;
  day: string;
  segment: Segment;
  need: Need;
  evidence: typeof classes[number];
  budgetCents: number | null;
}

export interface Opportunity {
  id: OpportunityId;
  offer: Offer;
  segment: Segment;
  needs: Need[];
  demand: "stale" | "idea" | "problem" | "single" | "repeated";
  lastSeen: string;
  staleCount: number;
  activeOrigins: number;
  requestOrigins: number;
  pricedOrigins: number;
  ceilingCents: number | null;
  evidenceVersion: string;
}

export function isOpportunityId(value: string): value is OpportunityId {
  return segments.some(segment => Object.values(offers).some(offer => value === `${segment}:${offer}`));
}

/** A date is a UTC calendar day, not a timestamp rounded by the host time zone. */
export function dayNumber(day: string): number {
  if (typeof day === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(day)) {
    const ms = Date.parse(day + "T00:00:00Z");
    if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day) return ms / DAY_MS;
  }
  throw new Error("Invalid UTC day.");
}

function validate(row: Observation, today: number): void {
  if (typeof row.origin !== "string" || !/^o\d{4}$/.test(row.origin) ||
      typeof row.ref !== "string" || !/^r\d{6}$/.test(row.ref) || dayNumber(row.day) > today ||
      !segments.includes(row.segment) || typeof row.need !== "string" || !Object.hasOwn(offers, row.need) ||
      !classes.includes(row.evidence) || (row.budgetCents !== null &&
        (row.evidence !== "request" || !Number.isInteger(row.budgetCents) ||
        row.budgetCents < 0 || row.budgetCents > MAX_CENTS))) {
    throw new Error("Invalid observation. Check codes, day and budget.");
  }
}

/** Stable field order across input, SQLite and restarts. No delimiters in the vocabulary. */
export function observationKey(row: Observation): string {
  return [row.origin, row.ref, row.day, row.segment, row.need, row.evidence, row.budgetCents].join(",");
}

function unique(rows: readonly Observation[], today: number): Observation[] {
  const refs = new Map<string, Observation>();
  for (const row of rows) {
    validate(row, today);
    const previous = refs.get(row.ref);
    if (previous && observationKey(previous) !== observationKey(row)) {
      throw new Error("Conflicting observation reference.");
    }
    refs.set(row.ref, row);
  }
  return [...refs.values()].sort((a, b) => a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);
}

export function parseObservations(csv: string, asOf: string): Observation[] {
  if (Buffer.byteLength(csv) > MAX_BYTES || /[^a-z0-9_,\r\n-]/.test(csv)) {
    throw new Error("Expected a bounded coded CSV export.");
  }
  const separator = csv.includes("\r") ? "\r\n" : "\n";
  const [header, ...lines] = csv.split(separator);
  if (lines.at(-1) === "") lines.pop();
  if (header !== CSV_HEADER || !lines.length || lines.length > MAX_ROWS) {
    throw new Error("Invalid observation header or row count.");
  }
  const rows = lines.map(line => {
    const [origin, ref, day, segment, need, evidence, cents, extra] = line.split(",");
    if (extra !== undefined || cents === undefined || (cents && !/^(0|[1-9]\d{0,8})$/.test(cents))) {
      throw new Error("Expected seven columns and optional whole USD cents.");
    }
    // The closed vocabularies are checked before any row leaves this parser.
    return { origin, ref, day, segment, need, evidence, budgetCents: cents === "" ? null : Number(cents) } as Observation;
  });
  return unique(rows, dayNumber(asOf));
}

function summarize(id: OpportunityId, rows: Observation[], today: number): Opportunity {
  const active = rows.filter(row => today - dayNumber(row.day) < 30);
  const requests = active.filter(row => row.evidence === "request");
  const requestOrigins = new Set(requests.map(row => row.origin)).size;
  const priced = new Set<string>();
  let ceilingCents: number | null = null;
  for (const { origin, budgetCents } of requests) {
    if (budgetCents === null) continue;
    priced.add(origin);
    ceilingCents = Math.min(ceilingCents ?? budgetCents, budgetCents);
  }
  const demand = requestOrigins > 1 ? "repeated" : requestOrigins ? "single" :
    active.some(row => row.evidence === "problem") ? "problem" : active.length ? "idea" : "stale";
  return {
    id, offer: offers[rows[0].need], segment: rows[0].segment,
    needs: [...new Set(active.map(row => row.need))].sort(), demand,
    lastSeen: rows.reduce((latest, row) => row.day > latest ? row.day : latest, rows[0].day),
    staleCount: rows.length - active.length, activeOrigins: new Set(active.map(row => row.origin)).size,
    requestOrigins, pricedOrigins: priced.size, ceilingCents,
    evidenceVersion: createHash("sha256").update([id, ...active.map(observationKey)].join("\n")).digest("hex"),
  };
}

/** Keep expired groups visible, but never use them to support a new decision. */
export function discover(rows: readonly Observation[], asOf: string): Opportunity[] {
  const today = dayNumber(asOf);
  const groups = new Map<OpportunityId, Observation[]>();
  for (const row of unique(rows, today)) {
    const id: OpportunityId = `${row.segment}:${offers[row.need]}`;
    const group = groups.get(id) ?? [];
    group.push(row);
    groups.set(id, group);
  }
  return [...groups.keys()].sort().map(id => summarize(id, groups.get(id)!, today));
}
