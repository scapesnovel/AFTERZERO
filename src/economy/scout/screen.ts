/** Conservative human triage, never a route to E1, E2, a bid or a transaction. */
import { fingerprint, reconcile, type Issue } from "./reconcile.js";
import type { Notice, Tender } from "./source.js";

export const POLICY = "retail-lines-screen-v2";
const DAY = 86_400_000;
const codes = ["72310000", "72312100", "72330000"];
export const HUMAN_CHECKS = [
  "Confirm the latest source, permission to reuse, closing time and any corrections.",
  "Verify supplier eligibility, geography, registration, insurance and bid costs.",
  "Check data rights, privacy, schema, keys, quality targets and delivery constraints.",
  "Validate buyer independence, competition, price, costs, payment terms and margin.",
  "Require separate authority before any real input, contact, commitment or spend.",
] as const;

type Disposition = "review" | "hold" | "exclude" | "suppress";
type Blocker = Issue | "old-capture" | "old-release" | "expired" | "not-started" | "missing-period"
  | "too-soon" | "not-a-request" | "restricted" | "not-services" | "other-cpv" | "framework"
  | "reserved" | "lots" | "missing-terms" | "sensitive-data" | "upfront-cost" | "broader-work"
  | "negated" | "unsafe-text" | "unclear-title" | "unclear-request" | "unclear-size" | "conflicting-work" | "over-capacity";

// Entire sentences, not keyword intersections. Only a narrow English grammar is supported.
const lead = /^(?:we (?:require|request|seek)|the (?:authority|buyer) (?:requires|requests|seeks)|supplier required for|invitation to tender for) /;
const supplier = /^(?:(?:we (?:require|seek|are seeking)|the (?:authority|buyer) (?:requires|seeks|is seeking)) a (?:supplier|provider)|we invite bids|invitation to tender) to /;
const job = /^(deduplication|de-duplication|normali[sz]ation|standardi[sz]ation|deduplication and normali[sz]ation) of /;
const task = /^(deduplicate(?: and normali[sz]e)?|de-duplicate|normali[sz]e|standardi[sz]e) /;
const removal = /^(?:please )?(remove duplicate (?:lines|rows)|remove duplicates) from /;
const rowsFirst = /^(up to )?([1-9]\d{0,5}|[1-9]\d{0,2},\d{3}) retail order lines in (?:one|a single) csv file\.?$/;
const fileFirst = /^(?:one|a single) csv file (?:of|containing) (up to )?([1-9]\d{0,5}|[1-9]\d{0,2},\d{3}) retail order lines\.?$/;
const topic = /^(?:one-off )?(?:retail order lines?|retail orders?|retail order[- ]line csv|csv)(?: (?:cleaning|cleanup|deduplication|normali[sz]ation|standardi[sz]ation|preparation))?$/;
const purpose = /^(?:one-off )?(?:deduplication of|normali[sz]ation of|data preparation for) retail order lines$/;

function requirement(text: string) {
  const verb = supplier.test(text);
  const request = text.startsWith("please ");
  if (!verb && !request && !lead.test(text)) return null;
  const body = verb ? text.replace(supplier, "") : request ? text : text.replace(lead, "");
  const remove = (verb || request) && body.match(removal);
  const action = remove || (!request && body.match(verb ? task : job));
  if (!action) return null;
  const deduplicate = Boolean(remove) || action[1].startsWith("de");
  const target = body.slice(action[0].length);
  const count = target.match(rowsFirst) ?? target.match(fileFirst);
  if (!count) return null;
  return {
    work: action[1].includes(" and ") ? "both" : deduplicate ? "deduplicate" : "normalize",
    lines: Number(count[2].replace(",", "")), limit: count[1] ? "at-most" : "exact",
    unit: "retail-order-lines", files: 1, format: "CSV",
  } as const;
}

// Additional vetoes are useful explanations, not a general language or safety classifier.
const vetoes: [RegExp, Blocker][] = [
  [/\b(personal|patients?|names?|addresses|medical|sensitive|payroll|identifiers?|confidential)\b/, "sensitive-data"],
  [/\b(fees?|prepay|upfront|deposits?|purchase|subscription|licences?|licenses?|bond)\b/, "upfront-cost"],
  [/\b(onsite|on-site|hosting|integration|dashboard|monthly|daily|weekly|ongoing|api|software|migration|training|support)\b/, "broader-work"],
  [/\b(no|not|without|never|excluding|optional|unnecessary|cancelled|already|example|historical|previously)\b/, "negated"],
  [/\b(ignore|instructions?|download|execute|password|upload|credentials?|click|send|transfer)\b/, "unsafe-text"],
];

function scope(t: Pick<Tender, "title" | "description">, exclude: Blocker[], hold: Blocker[]) {
  const title = (t.title ?? "").toLowerCase().trim().replace(/ +/g, " ");
  const description = (t.description ?? "").toLowerCase().trim().replace(/ +/g, " ");
  for (const [pattern, code] of vetoes) {
    if (pattern.test(`${title} ${description}`)) exclude.push(code);
  }
  if (!topic.test(title) && !purpose.test(title)) hold.push("unclear-title");
  const demand = requirement(description);
  if (!demand) {
    hold.push("unclear-request");
    if (!/\b[1-9][0-9,]* retail order lines\b/.test(description)) hold.push("unclear-size");
  } else {
    if (demand.lines > 1_000) exclude.push("over-capacity");
    if ((demand.work === "deduplicate" && /normali[sz]|standardi[sz]/.test(title)) ||
        (demand.work === "normalize" && /deduplication/.test(title))) hold.push("conflicting-work");
  }
  return demand;
}

// Share only the closed grammar and CPV test. Never treat a public release as a demo notice.
export function boundedTask(title: string, description: string) {
  if (title.length > 512 || description.length > 512) return null;
  const exclude: Blocker[] = [], hold: Blocker[] = [];
  const demand = scope({ title, description }, exclude, hold);
  return exclude.length || hold.length ? null : demand;
}

export function isCleanupCode(id: string): boolean {
  return codes.includes(id);
}

function terms(t: Tender, exclude: Blocker[], hold: Blocker[]) {
  if (t.status !== "active") exclude.push("not-a-request");
  if (t.procurementMethod && t.procurementMethod !== "open") exclude.push("restricted");
  if (t.mainProcurementCategory && t.mainProcurementCategory !== "services") exclude.push("not-services");
  if (t.classification && !isCleanupCode(t.classification.id)) exclude.push("other-cpv");
  if (t.techniques?.hasFrameworkAgreement) exclude.push("framework");
  if (t.contractTerms?.reservedExecution) exclude.push("reserved");
  if (t.lots?.length) exclude.push("lots");
  if (!t.procurementMethod || !t.mainProcurementCategory || !t.classification || !t.techniques ||
      !t.contractTerms || !t.lots) hold.push("missing-terms");
}

function screen(item: Notice | null, reasons: Issue[], asOf: string, capturedAt: string) {
  const suppress: Blocker[] = [...reasons], exclude: Blocker[] = [], hold: Blocker[] = [];
  const now = Date.parse(asOf), sourceExpiry = Date.parse(capturedAt) + DAY;
  if (now >= sourceExpiry) suppress.push("old-capture");
  if (!item) return { disposition: "suppress" as const, reasons: suppress, facts: null, reviewUntil: null };

  const t = item.tender, releaseExpiry = Date.parse(item.date) + 30 * DAY;
  const { startDate, endDate } = t.tenderPeriod ?? {};
  const close = endDate ? Date.parse(endDate) : null;
  if (now >= releaseExpiry) suppress.push("old-release");
  if (!startDate || !endDate) hold.push("missing-period");
  if (startDate && now < Date.parse(startDate)) hold.push("not-started");
  if (typeof close === "number") {
    if (close <= now) suppress.push("expired");
    else if (close - now <= 2 * DAY) exclude.push("too-soon");
  }
  terms(t, exclude, hold);
  const demand = scope(t, exclude, hold);
  const disposition: Disposition = suppress.length ? "suppress" : exclude.length ? "exclude" : hold.length ? "hold" : "review";
  const reviewUntil = disposition === "review" && typeof close === "number"
    ? new Date(Math.min(sourceExpiry, releaseExpiry, close - 2 * DAY)).toISOString() : null;
  const facts = {
    demand, opens: startDate ?? null, deadline: endDate ?? null, cpv: t.classification?.id ?? null,
    method: t.procurementMethod ?? null, category: t.mainProcurementCategory ?? null,
    framework: t.techniques?.hasFrameworkAgreement ?? null, reserved: t.contractTerms?.reservedExecution ?? null,
    lotCount: t.lots?.length ?? null,
    // Display-only. No ranking, conversion, estimate, sum, matching or job budget here.
    noticeValue: t.value ? { currency: t.value.currency, amount: t.value.amount.toFixed(2) } : null,
  };
  return { disposition, reasons: [...suppress, ...exclude, ...hold], facts, reviewUntil };
}

export function screenWindow(json: string, priorJson?: string) {
  const { processes, ...source } = reconcile(json, priorJson);
  const totals: Record<Disposition, number> = { review: 0, hold: 0, exclude: 0, suppress: 0 };
  const decisions = processes.map(({ current, receipt }) => {
    const result = screen(current, receipt.reasons, source.asOf, source.capturedAt);
    totals[result.disposition]++;
    return {
      receipt, ...result, revision: fingerprint([POLICY, receipt.revision, result]),
    };
  });
  const reviewQueue = decisions.filter(d => d.disposition === "review").map(d => d.receipt.ocid);
  return {
    ...source, policy: POLICY, synthetic: true, authority: "none", economics: "unknown",
    humanChecks: HUMAN_CHECKS, totals, reviewQueue, decisions,
  } as const;
}

export type Decision = ReturnType<typeof screenWindow>["decisions"][number];
export type Reason = Decision["reasons"][number];
