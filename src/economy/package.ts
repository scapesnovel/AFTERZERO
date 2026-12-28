/** One deterministic, in-memory review package. No unverified archive or caller-selected files. */
import { createHash } from "node:crypto";
import { cleanOrders, type Candidate } from "./cleanup.js";
import { runStage } from "./isolate.js";
import { ORACLE, RECIPE, syntheticOrders } from "./orders.js";
import { checks, qualitySheet } from "./quality.js";
import { verifyOrders } from "./verify.js";

export const MAX_PACKAGE_BYTES = 512 * 1024;
const guide = `AFTERZERO    /    RETAIL LINES V1    /    SYNTHETIC REVIEW ONLY

Start with quality.html. Do not treat a verified package as approval to deliver.
All orders and merchandise are fictional. The figures are not revenue.

01  Open cleaned.csv for the validated order lines. The key is order_id plus
    line_no, not the order ID alone. This is not a set of complete orders.
02  In exceptions.csv compare every conflict together by group_first. Resolve
    against an authoritative source, never by guessing. A single bad member
    holds the entire group. Invalid singles need correction and a new check.
    Duplicates are trace links only. Do not add their units or prices again.
03  Use accounting.csv for the complete decision trail. source_record and
    kept_source count data records in source.csv; clean_record counts those
    in cleaned.csv. Start at 1 after headers. A quoted newline is not a new
    record. Blank links mean withheld, not lost. A blank key is unreadable.
    changed_fields lists valid normalizations, proposed only on held lines.
    review_fields and source_values explain holds. For exact whitespace use
    source.csv. Multi-field labels use a vertical bar.
04  Keep the source intact. Import CSV as UTF-8, comma, double quote, CRLF.
    Import source columns as text to preserve zero padding and raw dates.
    Data rows are in original order except the grouped review queue.

RULES
Trim edges, uppercase order IDs and SKUs, collapse description whitespace,
standardize region names. Interpret ISO or English day-month-name-year only.
No locale guesses. Use positive line numbers and units. USD unit prices may
have a dollar sign or USD prefix and correct thousands grouping. Never round:
keep at most two source decimals and write exactly two. Retain the first row
only if every normalized field agrees across the whole valid group.

EVIDENCE
quality.json records the controls. SHA256SUMS covers every other file. After
extracting into a new folder, run sha256sum -c SHA256SUMS in that folder.
Hashes help detect changes; they are not signatures. Keep the original ZIP.
`;

function digest(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

// Classic ZIP, stored method only. Fixed ASCII names, lengths, CRC-32, DOS epoch;
// no platform zlib or wall-clock variability, ZIP64, extraction or caller-controlled paths.
export function storedZip(files: Record<string, string>, limit = MAX_PACKAGE_BYTES): Buffer {
  const records: Buffer[] = [], entries: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const file = Buffer.from(name, "ascii"), bytes = Buffer.from(text);
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12); // ZIP epoch: 1980-01-01
    local.writeUInt32LE(~crc >>> 0, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(file.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    local.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    entries.push(Buffer.concat([entry, file]));
    records.push(local, file, bytes);
    offset += local.length + file.length + bytes.length;
  }
  const central = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  const archive = Buffer.concat([...records, central, end]);
  if (archive.length > limit) throw new Error("Trial package too large.");
  return archive;
}

export function buildReview() {
  const source = syntheticOrders();
  const result: Candidate = JSON.parse(runStage(cleanOrders, source));
  const evidence = verifyOrders(source, result);
  const report = { recipe: RECIPE, status: "verified_for_review", synthetic: true, cashSpentCents: 0,
    sourceSha256: ORACLE.sourceSha256, key: ["order_id", "line_no"], checks, evidence };
  const files: Record<string, string> = {
    "README.txt": guide, "quality.html": qualitySheet(evidence), "quality.json": JSON.stringify(report, null, 2) + "\n",
    "cleaned.csv": result.cleaned, "exceptions.csv": result.exceptions,
    "accounting.csv": result.accounting, "source.csv": source,
  };
  files.SHA256SUMS = Object.entries(files).map(([name, text]) => `${digest(text)}  ${name}\n`).join("");
  const archive = storedZip(files);
  return { archive, sha256: digest(archive) };
}
