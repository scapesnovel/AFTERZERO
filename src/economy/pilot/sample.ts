/** One transient Find a Tender sample. Not a general OCDS decoder or a source of jobs. */
import { boundedTask, isCleanupCode } from "../scout/screen.js";

export const LICENCE = "https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/";
export const PAGE_SIZE = 50;
export const MAX_PAGES = 3;
export const MAX_RECORDS = 5;
const DAY = 86_400_000;
const OCID = /^ocds-h6vhtk-[0-9a-f]{6}$/;
type ObjectFields = Record<string, unknown>;

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Unsupported public package");
}

function fields(value: unknown): ObjectFields {
  return value && typeof value === "object" && !Array.isArray(value) ? value as ObjectFields : {};
}

function instant(v: unknown): number | null {
  if (typeof v !== "string" || v.length > 35 || v.endsWith("-00:00") ||
    !/^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(v)) return null;
  const ms = Date.parse(v), wall = v.slice(0, 19);
  return Number.isFinite(ms) && new Date(wall + "Z").toISOString().slice(0, 19) === wall ? ms : null;
}

function metadata(body: ObjectFields, now: number) {
  const at = instant(body.publishedDate);
  check(Number.isFinite(now) && body.version === "1.1" && fields(body.publisher).name === "Cabinet Office" &&
    typeof body.license === "string" && body.license.replace(/^http:/, "https:").replace(/\/?$/, "/") === LICENCE &&
    at !== null && at <= now + 60_000);
  for (const key of ["warning", "warnings", "error", "errors"]) {
    const v = body[key];
    check(v == null || (Array.isArray(v) && !v.length));
  }
  return at;
}

// No extraction of names or contact details. Skip both fields on risk or overflow, never truncate
// into a match. The independent, wider flag set can expose misses but cannot promote anything.
function wording(title: unknown, description: unknown) {
  if (typeof title !== "string" || title.length > 512 || !title.trim() ||
      typeof description !== "string" || description.length > 8192 || !description.trim()) return null;
  const text = `${title} ${description}`.toLowerCase();
  if (/[@©<>\u0000-\u0008]|\b(?:contact|telephone|phone|e-?mail|https?|www|copyright|password|confidential)\b|(?:\d[ ().+-]*){7}/.test(text)) return null;
  const csv = /\b(?:csv|comma[ -]separated)\b/.test(text);
  const retailOrders = /\bretail\b/.test(text) && /\borders?\b/.test(text);
  const cleanup = /\b(?:de-?duplicat(?:e|ion|ing)|deduping|remov(?:e|ing) duplicates?|data (?:quality|preparation|cleansing|cleaning|clean-?up|normali[sz]ation|standardi[sz]ation)|(?:clean|cleanse|normalise|normalize|standardise|standardize) (?:the )?data)\b/.test(text);
  return { csv, retailOrders, cleanup, task: boundedTask(title, description) };
}

function flag(v: unknown) {
  return typeof v === "boolean" ? v : null;
}

// A single entry can represent the whole tender. Never infer that it is virtual.
// Accept only explicit active status, matching optional scope and unambiguous timing.
function scopeOf(t: ObjectFields) {
  const list = Array.isArray(t.lots) ? t.lots : null;
  const lot = fields(list?.length === 1 ? list[0] : null);
  const id = typeof lot.id === "string" && /^[\w-]{1,32}$/.test(lot.id) ? lot.id :
    typeof lot.id === "number" && Number.isSafeInteger(lot.id) && lot.id >= 0 ? String(lot.id) : null;
  const allowed = ["id", "status", "tenderPeriod", "mainProcurementCategory", "title", "description"];
  const sameScope = ["mainProcurementCategory", "title", "description"].every(k => !(k in lot) || lot[k] === t[k]);
  const a = fields(t.tenderPeriod), b = fields(lot.tenderPeriod);
  const boundary = (k: string) => {
    const parent = instant(a[k]), child = instant(b[k]);
    if ((k in a && parent === null) || (k in b && child === null) ||
        (parent !== null && child !== null && parent !== child)) return null;
    return parent ?? child;
  };
  const start = boundary("startDate"), end = boundary("endDate");
  const periodShape = [t.tenderPeriod, lot.tenderPeriod].every(value => value === undefined ||
    (value !== null && typeof value === "object" && !Array.isArray(value)));
  const single = id !== null && lot.status === "active" && sameScope && Object.keys(lot).every(k => allowed.includes(k));
  const closed = lot.status === "cancelled" || lot.status === "unsuccessful" || lot.status === "complete";
  return { lots: list?.length ?? null, lotId: id, start, end, closed,
    supported: periodShape && t.lotDetails == null && t.lotGroups == null && (list?.length === 0 || single) };
}

function facts(r: ObjectFields) {
  const t = fields(r.tender), cpv = fields(t.classification), scope = scopeOf(t);
  const techniques = fields(t.techniques), terms = fields(t.contractTerms), other = fields(t.otherRequirements);
  const category = t.mainProcurementCategory, method = t.procurementMethod;
  const participation = other.reservedParticipation;
  // Never read supplementary prose. Extra obligations require review outside this study.
  const extra = r.description != null || t.additionalProcurementCategories != null ||
    t.selectionCriteria != null || terms.performanceTerms != null || other.requiresStaffNamesAndQualifications === true;
  return {
    extra, active: t.status === "active" && r.initiationType === "tender",
    terminal: scope.closed || t.status === "cancelled" || t.status === "unsuccessful" || t.status === "withdrawn" || t.status === "complete",
    category: category === "services" || category === "works" || category === "goods" ? category : "unknown",
    method: method === "open" ? "open" :
      method === "direct" || method === "selective" || method === "limited" ? "restricted" : "unknown",
    code: cpv.scheme === "CPV" && typeof cpv.id === "string" && /^\d{8}$/.test(cpv.id) ? cpv.id : null,
    ...scope,
    framework: techniques.frameworkAgreement != null || techniques.hasDynamicPurchasingSystem === true
      ? true : flag(techniques.hasFrameworkAgreement),
    reserved: participation != null && !Array.isArray(participation) ? null :
      Array.isArray(participation) && participation.length ? true : flag(terms.reservedExecution),
    wording: wording(t.title, t.description),
  } as const;
}

function observation(input: unknown) {
  const r = fields(input), { id, ocid } = r, at = instant(r.date);
  check(typeof ocid === "string" && OCID.test(ocid) && typeof id === "string" && /^\d{6}-\d{4}$/.test(id) && at !== null);
  const tags = Array.isArray(r.tag) ? r.tag : [];
  const tenderStage = tags.length > 0 && tags.length <= 3 &&
    tags.every(t => t === "tender" || t === "tenderUpdate" || t === "tenderAmendment");
  const stage = tenderStage ? "tender" : tags.length === 1 && tags[0] === "planning" ? "planning" : "other";
  return { ocid, id, at, stage, facts: facts(r) };
}

type Observation = ReturnType<typeof observation>;
type Check = "consistent" | "missing" | "superseded" | "inconsistent";
interface Process {
  notices: Map<string, Observation>;
  latest: Observation;
  conflict: boolean;
  checked?: Check;
}

// Compare only the closed, ordered projections constructed above, not arbitrary source objects.
function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function reconcile(p: Process, body: ObjectFields, now: number): Check {
  const published = metadata(body, now);
  check(Array.isArray(body.records) && body.records.length === 1 && fields(body.links).next == null);
  const record = fields(body.records[0]), history = record.releases, compiled = fields(record.compiledRelease);
  check(Array.isArray(history) && history.length > 0 && history.length <= 100);
  const { ocid, at, facts: current } = p.latest;
  if (p.conflict || record.ocid !== ocid || published < at) return "inconsistent";
  const seen = new Map<string, Observation>();
  for (const r of history.map(observation)) {
    if (r.ocid !== ocid || (seen.has(r.id) && !same(seen.get(r.id), r))) return "inconsistent";
    seen.set(r.id, r);
  }
  for (const [id, indexed] of p.notices) if (!same(seen.get(id), indexed)) return "inconsistent";
  for (const r of seen.values()) {
    if (r.at > at || r.stage === "other" || r.facts.terminal || (r.stage === "tender" && !r.facts.active) ||
        (r.at === at && r.id !== p.latest.id)) return "superseded";
  }
  if (compiled.ocid !== ocid || !same(compiled.tag, ["compiled"]) || instant(compiled.date) !== at ||
    !same(current, facts(compiled))) return "inconsistent";
  return "consistent";
}

function priority(p: Process) {
  const { wording: w, code } = p.latest.facts;
  if (w?.task) return 0;
  if (w && w.csv && (w.cleanup || w.retailOrders)) return 1;
  if (code && isCleanupCode(code)) return 2;
  if (w?.cleanup || w?.csv || w?.retailOrders || code?.startsWith("723")) return 3;
  return code?.startsWith("72") ? 4 : 5;
}

function disposition(p: Process, now: number, stale: boolean) {
  const { at, stage, facts: f } = p.latest;
  if (stale || p.conflict || [...p.notices.values()].some(r => r.stage === "other" || r.facts.terminal) ||
      (p.checked && p.checked !== "consistent") || !f.active ||
      stage === "planning" || at > now || at <= now - 30 * DAY || (f.end !== null && f.end <= now)) return "suppressed";
  if ((f.category !== "services" && f.category !== "unknown") || f.method === "restricted" ||
      (f.code && !isCleanupCode(f.code)) || f.framework || f.reserved || (f.lots !== null && f.lots > 1) ||
      (f.end !== null && f.end <= now + 2 * DAY)) return "outside";
  if (f.extra || !f.wording?.task || !f.code || f.method !== "open" || f.category !== "services" ||
      !f.supported || f.framework !== false || f.reserved !== false || f.start === null ||
      f.start > now || f.end === null || p.checked !== "consistent") return "unproven";
  return "technicalOnly";
}

/** Scoped to a single read. Keep IDs in memory for deduplication and lookups, never in results. */
export class PilotSample {
  readonly #processes = new Map<string, Process>();
  #pages = 0;
  #occurrences = 0;
  #firstRead = Infinity;
  #lastRead = -Infinity;
  #targets?: string[];

  addPage(raw: unknown, now: number) {
    const body = fields(raw), published = metadata(body, now);
    check(!this.#targets && now >= this.#lastRead && this.#pages < MAX_PAGES &&
      Array.isArray(body.releases) && body.releases.length <= PAGE_SIZE);
    const observations = body.releases.map(observation); // reject an invalid page atomically
    this.#pages++;
    // Publication describes content; it is not when we observed it.
    this.#firstRead = Math.min(this.#firstRead, now);
    this.#lastRead = now;
    this.#occurrences += observations.length;
    for (const r of observations) {
      let p = this.#processes.get(r.ocid);
      if (!p) {
        p = { notices: new Map(), latest: r, conflict: false };
        this.#processes.set(r.ocid, p);
      }
      const prior = p.notices.get(r.id);
      if (r.at > published || (prior && !same(prior, r))) p.conflict = true;
      if (!prior && [...p.notices.values()].some(n => n.at === r.at)) p.conflict = true;
      if (!prior) p.notices.set(r.id, r);
      if (r.at > p.latest.at) p.latest = r;
    }
    return observations.length;
  }

  targets(now: number) {
    const rank = (p: Process) => disposition({ ...p, checked: "consistent" }, now, false) === "technicalOnly" ? -1 : priority(p);
    this.#targets ??= [...this.#processes.values()].filter(p => !p.conflict)
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, MAX_RECORDS).map(p => p.latest.ocid);
    return this.#targets.slice();
  }

  checkRecord(ocid: string, result: { status: 404 } | { status: 200; body: unknown }, now: number) {
    const p = this.#processes.get(ocid);
    check(p && !p.checked && Number.isFinite(now) && now >= this.#lastRead && this.targets(now).includes(ocid));
    p.checked = result.status === 404 ? "missing" : reconcile(p, fields(result.body), now);
    this.#lastRead = now;
  }

  totals(now: number) {
    check(Number.isFinite(now));
    const decisions = { technicalOnly: 0, unproven: 0, outside: 0, suppressed: 0 };
    const records = { consistent: 0, missing: 0, superseded: 0, inconsistent: 0 };
    const categories = { services: 0, goods: 0, works: 0, unknown: 0 };
    const signals = { active: 0, open: 0, beyond48h: 0, frameworkOrReserved: 0, lots: 0,
      cpvKnown: 0, it72: 0, data723: 0, targetCpv: 0, wordingChecked: 0, csv: 0, retailOrders: 0,
      cleanup: 0, boundedTask: 0, broaderOnly: 0, broaderOnlyChecked: 0, technicalBeforeHistory: 0 };
    let notices = 0, conflicts = 0, multiple = 0;
    const stale = this.#firstRead <= now - DAY || now < this.#lastRead;
    const lotScope = { empty: 0, compatibleSingle: 0, uncertainSingle: 0, multiple: 0, missing: 0 };
    const digital = { services: 0, open: 0, beyond48h: 0, wordingChecked: 0, checked: 0 };
    const missing = { method: 0, window: 0, noFrameworkProof: 0, reservationProof: 0, lotList: 0 };
    const lookupGroups = { bounded: 0, wider: 0, otherIT: 0, other: 0 };
    for (const p of this.#processes.values()) {
      notices += p.notices.size;
      if (p.notices.size > 1) multiple++;
      decisions[disposition(p, now, stale)]++;
      if (p.checked) records[p.checked]++;
      if (p.conflict) { conflicts++; continue; }
      const f = p.latest.facts, w = f.wording;
      categories[f.category]++;
      if (f.method === "unknown") missing.method++;
      if (f.start === null || f.end === null) missing.window++;
      if (f.framework === null) missing.noFrameworkProof++;
      if (f.reserved === null) missing.reservationProof++;
      if (f.lots === null) { missing.lotList++; lotScope.missing++; }
      else if (!f.lots) lotScope.empty++;
      else if (f.lots > 1) lotScope.multiple++;
      else if (f.supported) lotScope.compatibleSingle++;
      else lotScope.uncertainSingle++;
      if (f.active) signals.active++;
      if (f.method === "open") signals.open++;
      if (f.end !== null && f.end > now + 2 * DAY) signals.beyond48h++;
      if (f.framework || f.reserved) signals.frameworkOrReserved++;
      if (f.lots) signals.lots++;
      if (f.code) signals.cpvKnown++;
      if (p.checked) {
        const rank = priority(p);
        lookupGroups[rank === 0 ? "bounded" : rank <= 3 ? "wider" : rank === 4 ? "otherIT" : "other"]++;
      }
      if (f.code?.startsWith("72")) {
        signals.it72++;
        if (f.category === "services") digital.services++;
        if (f.method === "open") digital.open++;
        if (f.end !== null && f.end > now + 2 * DAY) digital.beyond48h++;
        if (w) digital.wordingChecked++;
        if (p.checked) digital.checked++;
      }
      if (f.code?.startsWith("723")) signals.data723++;
      if (f.code && isCleanupCode(f.code)) signals.targetCpv++;
      if (w) signals.wordingChecked++;
      if (w?.csv) signals.csv++;
      if (w?.retailOrders) signals.retailOrders++;
      if (w?.cleanup) signals.cleanup++;
      if (w?.task) signals.boundedTask++;
      else if (priority(p) <= 3) {
        signals.broaderOnly++;
        if (p.checked) signals.broaderOnlyChecked++;
      }
      if (disposition({ ...p, checked: "consistent" }, now, stale) === "technicalOnly") signals.technicalBeforeHistory++;
    }
    return { pages: this.#pages, occurrences: this.#occurrences, notices, processes: this.#processes.size,
      multiple, conflicts, stale, categories, signals, digital, missing, lotScope, lookupGroups, records, decisions };
  }
}
