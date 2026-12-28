/** What goes back for a finished job (E4e): one package, made of the checked result and nothing else. Nothing is sent from here. */
import { createHash } from "node:crypto";
import type { Candidate } from "../cleanup.js";
import { storedZip } from "../package.js";
import type { Evidence } from "../verify.js";
import { PACKAGE_BYTES, KEEP_MS, type WithdrawReason } from "./delivery-records.js";
import type { WorkRegistry } from "./protected-store.js";
import type { WorkFacts } from "./request.js";
import type { SourceRequest } from "./source.js";
import { sha256 } from "./store.js";

export interface Package { readonly archive: Buffer; readonly sha256: string; readonly bytes: number }
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const number = (value: number) => String(value).replace(/\B(?=(\d{3})+$)/g, ",");
const line = (name: string, value: string) => `  ${name.padEnd(36)}${value.padStart(14)}\n`;

/** Fixed words and the numbers of the separate check. No word of an ad or of a model. It says what did the work (constitution, law III). */
const readme = (source: string, e: Evidence, kind: WorkFacts["kind"]) => `${kind === "synthetic" ? "PRETEND JOB. There is no customer, and nothing was earned.\n\n" : ""}\
AFTERZERO cleaned your order file. AFTERZERO is an autonomous program. No person
did this work or looked at it. A second program, written separately, checked
every row and every total below against your file.

YOUR FILE
${line("rows", number(e.records))}  SHA-256 ${digest(source)}

cleaned.csv: the rows to use
${line("rows", number(e.kept))}${line("orders", number(e.orders))}${line("units", number(e.units))}\
${line("units times price, USD", `${number(Math.floor(e.valueCents / 100))}.${String(e.valueCents % 100).padStart(2, "0")}`)}
exceptions.csv: the rows set aside, none of them is in cleaned.csv
${line("contradict another row", number(e.conflicts))}${line("have a field that cannot be read", number(e.invalid))}${line("repeat a row that was kept", number(e.duplicates))}
accounting.csv: what became of each row of your file, in its order

WHAT TO DO
Rows that contradict each other share an order number and a line number. They
stand together under one group_first. Settle them from your own records. One
wrong row holds its whole group.
A row with a field that cannot be read names it in review_fields and shows it in
source_values. Correct it in your file.
Repeats are listed so that you can see them. Do not add them again.

RULES
Edges are trimmed, order numbers and SKUs are in capitals, spaces in descriptions
are single, regions are spelled North, South, East or West. Dates are read as
2024-02-29 or 29 Feb 2024 and as nothing else. Line numbers and units are whole
numbers above zero. Prices are in USD with at most two decimals. Nothing is
guessed or rounded. If rows agree in every field after this, the first is kept.
No cell in these files starts with a sign that a spreadsheet would run.

FILES
CSV in ASCII with commas, double quotes and CRLF. Import every column as text to
keep dates and zeros as they are. source_record counts the rows of your file,
clean_record those of cleaned.csv, both from 1 without the header.
SHA256SUMS covers the other files. To check them: sha256sum -c SHA256SUMS
`;

/** The same result always gives the same bytes. */
export function packageOf(result: string, kind: WorkFacts["kind"]): Package {
  const { source, candidate, evidence } = JSON.parse(result) as { source: string; candidate: Candidate; evidence: Evidence };
  const files: Record<string, string> = {
    "README.txt": readme(source, evidence, kind), "cleaned.csv": candidate.cleaned, "exceptions.csv": candidate.exceptions, "accounting.csv": candidate.accounting,
  };
  files.SHA256SUMS = Object.entries(files).map(([name, text]) => `${digest(text)}  ${name}\n`).join("");
  const archive = storedZip(files, PACKAGE_BYTES);
  return { archive, sha256: digest(archive), bytes: archive.length };
}
/** Every field of an ad as it stood on the page. Any change of any of them is another ad. */
export const adSha256 = (request: SourceRequest): string =>
  sha256(["work-ad-1", ...Object.entries(request).sort(([a], [b]) => a < b ? -1 : 1)]);

/** Counts and codes for the owner's line. */
export interface DeliveryReport { packed: number; withdrawn: number; waits: Record<string, number> }
export const nothingDelivered = (): DeliveryReport => ({ packed: 0, withdrawn: 0, waits: {} });

/** Notes the package of a result that was checked for exactly this ad. */
export function packResult(registry: WorkRegistry, execution: number, request: SourceRequest, kind: WorkFacts["kind"]): void {
  registry.pack(execution, adSha256(request), packageOf(registry.result(execution), kind));
}
/** Results that cannot go out any more are deleted, first of all in every round and also outside the hours. The registry checks each reason itself. */
export function withdrawOverdue(registry: WorkRegistry, report: DeliveryReport): void {
  const now = Date.now();
  for (const { execution, doneMs, job } of registry.waiting()) {
    const reason: WithdrawReason | null = job.state === "cancelled" ? "cancelled" : job.dueMs !== null && now >= job.dueMs ? "too_late" : now >= doneMs + KEEP_MS ? "kept_too_long" : null;
    if (reason) { registry.withdraw(execution, reason); report.withdrawn++; }
  }
}
