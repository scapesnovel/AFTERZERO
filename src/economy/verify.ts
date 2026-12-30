/** Verify the v1 trial, not unknown CSVs. No producer parsing, formatting or grouping logic here. */
import { createHash } from "node:crypto";
import { cleanOrders, type Candidate } from "./cleanup.js";
import { runStage, StageAway } from "./isolate.js";
import { ORACLE } from "./orders.js";
import { cleanerFor, isShopInput, SHOP_AGAIN } from "./shop-orders.js";
import { auditShopOrders } from "./shop-verify.js";

type Metric = Exclude<keyof typeof ORACLE, "sourceSha256">;
export type Evidence = Record<Metric, number> & {
  orders: number;
  normalizedLines: number;
  normalizedFields: Record<string, number>;
  conflictFields: Record<string, number>;
  invalidFields: Record<string, number>;
};

/** This whole function runs in a separate process on text alone, never on producer objects. */
export function auditOrders(input: string): string {
  const { source, files, second, general }: { source: string; files: Candidate; second: string; general?: boolean } = JSON.parse(input);
  function requireMatch(condition: boolean): void {
    if (!condition) throw new Error("CSV reconciliation failed.");
  }
  const fields = ["order_id", "line_no", "order_date", "sku", "description", "units", "unit_price_usd", "region"];
  const mapping = ["source_record", "key", "outcome", "clean_record", "kept_source", "group_first",
    "group_size", "changed_fields", "reason"];
  const issues = mapping.concat("review_fields", "source_values", "next_step");
  requireMatch(second === files.cleaned && Object.keys(files).sort().join() === "accounting,cleaned,exceptions");

  // Sticky whole-cell tokens rather than the cleaner's character scanner. V1 source and artifacts
  // always end in CRLF. Also check minimal quoting of every output cell, not just its value.
  function table(text: string, header: string[], original = false) {
    requireMatch(typeof text === "string" && text.length <= 200_000 && !/[^ -~\r\n]/.test(text));
    requireMatch((original && general === true) || text.endsWith("\r\n"));
    if (original && general && !text.endsWith("\n")) text += "\n";
    const cell = original && general ? /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n)/y :
      /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/y;
    const result: string[][] = [];
    let row: string[] = [];
    while (cell.lastIndex < text.length) {
      const found = cell.exec(text);
      if (!found) throw new Error("Invalid CSV framing.");
      const quoted = found[1] !== undefined;
      const value = quoted ? found[1].replace(/""/g, '"') : found[2];
      // A spreadsheet runs what starts like this. None may go out. In a customer's own file its row is an exception, as for every other bad field.
      if (!(original && general)) requireMatch(!/^[=+@-]/.test(value.trimStart()));
      if (!original) requireMatch(!/[\r\n]/.test(value) && quoted === /[",]/.test(value));
      row.push(value);
      requireMatch(row.length <= header.length);
      if (found[3] !== ",") {
        requireMatch(row.length === header.length && result.length <= 1000);
        result.push(row);
        row = [];
      }
    }
    requireMatch(JSON.stringify(result.shift()) === JSON.stringify(header));
    return result;
  }
  // Only the general entry point accepts source LF/EOF; artifacts remain canonical CRLF.
  const original = source;
  if (general) {
    requireMatch(typeof source === "string" && source.length <= 163_840 &&
      !/[^ -~\r\n]|\r(?!\n)/.test(source) &&
      (source.startsWith(fields.join(",") + "\r\n") || source.startsWith(fields.join(",") + "\n")));
  }
  const raw = table(original, fields, true);
  requireMatch(raw.length > 0 && raw.every(row => row.every(value => value.length <= 128)));
  const clean = table(files.cleaned, fields);
  const map = table(files.accounting, mapping);
  const queue = table(files.exceptions, issues);
  requireMatch(map.length === raw.length && clean.length + queue.length === raw.length && (general || clean.length > 0));

  function calendar(text: string): string {
    let year: number, month: number, day: number;
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) [year, month, day] = text.split("-").map(Number);
    else {
      if (!/^\d\d? [a-z]{3} \d{4}$/i.test(text)) return "";
      const parts = text.toLowerCase().split(" ");
      year = Number(parts[2]); day = Number(parts[0]);
      month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(parts[1]) + 1;
    }
    const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
    const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (year < 1000 || month < 1 || month > 12 || day < 1 || day > days[month]) return "";
    return [year, month, day].map(n => (n < 10 ? "0" : "") + n).join("-");
  }

  function dollars(text: string): string {
    const price = text.replace(/^(?:\$|USD )/, "");
    if (!/^\d[\d,]*(\.\d{1,2})?$/.test(price)) return "";
    const [d, f = ""] = price.split(".");
    const whole = Number(d.replaceAll(",", ""));
    if (!(whole <= 999999)) return "";
    const plain = String(whole);
    const formatted = plain.length > 3 ? plain.slice(0, -3) + "," + plain.slice(-3) : plain;
    if (d !== plain && d !== formatted) return "";
    const cents = whole * 100 + Number((f + "00").slice(0, 2));
    return Math.floor(cents / 100) + "." + String(100 + cents % 100).slice(-2);
  }

  function interpret(row: string[]): string[] {
    const [ord, line, day, sku, title, units, price, region] = row.map(v => v.trim());
    const name = title.split(/\s+/).join(" ");
    return [
      /^ORD-[0-9]{6}$/.test(ord.toUpperCase()) && Number(ord.slice(-6)) > 0 ? ord.toUpperCase() : "",
      /^\d{1,4}$/.test(line) ? line.replace(/^0+/, "") : "", calendar(day),
      /^[A-Z]{3}-[0-9]{3}$/.test(sku.toUpperCase()) ? sku.toUpperCase() : "",
      /^[a-z]/i.test(name) && !/[^a-z0-9 '"/(),.\-&]/i.test(name) && name.length <= 80 ? name : "",
      /^\d{1,3}$/.test(units) ? units.replace(/^0+/, "") : "", dollars(price),
      ["West", "East", "North", "South"].find(x => x.toLowerCase() === region.toLowerCase()) ?? "",
    ];
  }

  // Group the source by a separately derived composite key. Walk the source (not the output)
  // in order, checking the claimed mapping and each clean value at the moment of first use.
  const expected = raw.map(interpret);
  const keys = expected.map(([id, line]) => id && line ? `${id}:${line}` : "");
  const byKey = new Map<string, number[]>();
  for (let i = keys.length - 1; i >= 0; i--) {
    if (!keys[i]) continue;
    if (!byKey.has(keys[i])) byKey.set(keys[i], []);
    byKey.get(keys[i])!.unshift(i);
  }
  const totals: Evidence = {
    records: raw.length, kept: 0, duplicates: 0, identical: 0, normalizedRepeats: 0,
    conflictKeys: 0, conflicts: 0, invalid: 0, units: 0, valueCents: 0, orders: 0,
    normalizedLines: 0, normalizedFields: {}, conflictFields: {}, invalidFields: {},
  };
  const count = (stats: Record<string, number>, name: string) => { stats[name] = (stats[name] ?? 0) + 1; };
  const destinations = new Map<string, number>();
  const orders = new Set<string>();
  const pending: { severity: number; start: number; i: number; cells: string[] }[] = [];
  for (const [i, record] of expected.entries()) {
    const key = keys[i];
    const members = byKey.get(key) ?? [i];
    const start = members[0];
    const invalidMember = members.some(m => expected[m].some(v => !v));
    const problems = fields.filter((_, j) => {
      const values = new Set(members.map(m => expected[m][j]));
      return values.size > 1 || values.has("");
    });
    const changes = fields.filter((_, j) => !!record[j] && record[j] !== raw[i][j]);
    let outcome: string, why: string, action = "";
    if (problems.length) {
      if (members.length === 1) {
        outcome = "invalid"; why = "invalid_fields"; totals.invalid++;
        action = "Correct source and revalidate";
        problems.forEach(p => count(totals.invalidFields, p));
      } else {
        outcome = "conflict"; why = invalidMember ? "invalid_member" : "value_disagreement";
        action = "Reconcile whole group before release";
        totals.conflicts++;
        if (i === start) {
          totals.conflictKeys++;
          problems.forEach(p => count(totals.conflictFields, p));
        }
      }
    } else if (destinations.has(key)) {
      outcome = "duplicate"; action = "See kept source"; totals.duplicates++;
      if (JSON.stringify(raw[i]) === JSON.stringify(raw[start])) {
        totals.identical++; why = "same_fields";
      } else {
        totals.normalizedRepeats++; why = "same_after_normalization";
      }
    } else {
      requireMatch(i === start && !!key && JSON.stringify(record) === JSON.stringify(clean[totals.kept]));
      outcome = "kept"; why = members.length === 1 ? "unique" : "first_agreement";
      destinations.set(key, ++totals.kept);
      orders.add(record[0]);
      if (changes.length) totals.normalizedLines++;
      changes.forEach(name => count(totals.normalizedFields, name));
      totals.units += Number(record[5]);
      totals.valueCents += Number(record[5]) * Number(record[6].replace(".", ""));
    }
    const link = destinations.get(key);
    const claim = [i + 1, key, outcome, link ?? "", link ? start + 1 : "", start + 1,
      members.length, changes.join("|"), why].map(String);
    requireMatch(JSON.stringify(claim) === JSON.stringify(map[i]));
    if (outcome !== "kept") {
      const details = problems.map(field => {
        const v = raw[i][fields.indexOf(field)].trim().replace(/(?:\r?\n)+/g, " ");
        return `${field}: ${v || "(blank)"}`;
      });
      pending.push({ severity: ["conflict", "invalid", "duplicate"].indexOf(outcome), start, i,
        cells: claim.concat(problems.join("|"), details.join("; "), action) });
    }
  }
  pending.sort((a, b) => a.severity - b.severity || a.start - b.start || a.i - b.i);
  requireMatch(JSON.stringify(pending.map(p => p.cells)) === JSON.stringify(queue));
  requireMatch(destinations.size === clean.length && Number.isSafeInteger(totals.valueCents));
  totals.orders = orders.size;
  return JSON.stringify(totals);
}

/** Bind the reviewed artifacts to the frozen original and measure a real second cleanup. */
export function verifyOrders(source: string, candidate: Candidate): Evidence {
  try {
    const { sourceSha256, ...targets } = ORACLE;
    if (createHash("sha256").update(source).digest("hex") !== sourceSha256) throw new Error();
    const again: Candidate = JSON.parse(runStage(cleanOrders, candidate.cleaned));
    const input = JSON.stringify({ source, files: candidate, second: again.cleaned });
    const evidence: Evidence = JSON.parse(runStage(auditOrders, input));
    for (const name of Object.keys(targets) as Metric[]) {
      if (targets[name] !== evidence[name]) throw new Error();
    }
    return evidence;
  } catch {
    throw new Error("Trial verification failed. No review package.");
  }
}

interface VerificationStage { stage: (input: string) => string; text: string }
/** Shared oracle steps. Drivers differ only in whether a gate may await an event-loop turn. */
export function* verifyCleanupSteps(source: string, candidate: Candidate, expectedInputSha256: string):
  Generator<VerificationStage, Evidence, string> {
  if (typeof source !== "string" || !/^[0-9a-f]{64}$/.test(expectedInputSha256) ||
      createHash("sha256").update(JSON.stringify(["work-input-1", source])).digest("hex") !== expectedInputSha256 ||
      !candidate || typeof candidate !== "object" || Array.isArray(candidate) ||
      Reflect.ownKeys(candidate).length !== 3 ||
      !["cleaned", "accounting", "exceptions"].every(key => Object.hasOwn(candidate, key) &&
        typeof candidate[key as keyof Candidate] === "string" &&
        Buffer.byteLength(candidate[key as keyof Candidate]) <= 200_000)) throw new Error();
  const shop = isShopInput(source);
  const input = JSON.stringify({ source, files: candidate, second: candidate.cleaned, general: true });
  const evidence: Evidence = JSON.parse(yield { stage: shop ? auditShopOrders : auditOrders, text: input });
  if (evidence.kept) {
    const again: Candidate = JSON.parse(yield { stage: cleanerFor(source), text: (shop ? SHOP_AGAIN : "") + candidate.cleaned });
    if (again.cleaned !== candidate.cleaned) throw new Error();
  } else if (shop) {
    if (candidate.cleaned.indexOf("\n") !== candidate.cleaned.length - 1) throw new Error(); // The checker has compared the header itself.
  } else if (candidate.cleaned !== "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n") throw new Error();
  return evidence;
}
function verificationFailure(error: unknown): never {
  if (error instanceof StageAway) throw error;
  throw new Error("Work verification failed. No verified result.");
}
/** Synchronous standalone API; the private execute mode uses the asynchronous gated driver below. */
export function verifyCleanup(source: string, candidate: Candidate, expectedInputSha256: string, gate: () => void = () => {}): Evidence {
  const steps = verifyCleanupSteps(source, candidate, expectedInputSha256);
  let output = "";
  for (;;) {
    gate(); // Gate failures are never classified as a data/verifier refusal.
    try {
      const next = steps.next(output);
      if (next.done) return next.value;
      output = runStage(next.value.stage, next.value.text);
    } catch (error) { verificationFailure(error); }
  }
}
/** Await the caller's binding/stop gate before each child and before returning evidence. */
export async function verifyCleanupAsync(source: string, candidate: Candidate, expectedInputSha256: string,
  gate: () => Promise<void>): Promise<Evidence> {
  const steps = verifyCleanupSteps(source, candidate, expectedInputSha256);
  let output = "";
  for (;;) {
    await gate(); // Intentionally outside the refusal mask: passing faults remain interruptions.
    try {
      const next = steps.next(output);
      if (next.done) return next.value;
      output = runStage(next.value.stage, next.value.text);
    } catch (error) { verificationFailure(error); }
  }
}
