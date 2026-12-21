/** Standalone review sheet: no scripts, external assets, or copied user-supplied HTML. */
import type { Evidence } from "./verify.js";

const labels: Record<string, string> = {
  order_id: "Order ID", line_no: "Line number", order_date: "Order date", sku: "SKU",
  description: "Description", units: "Units", unit_price_usd: "Unit price", region: "Region",
};

export const checks = [
  "Original SHA-256 matches the frozen 1,000-line fixture.",
  "Every source record has exactly one disposition and correct links.",
  "Every retained key is unique and every normalized field matches the source rules.",
  "Every duplicate matches its keeper. No disputed group appears in the clean file.",
  "Review fields, source values, reasons and next steps match the original records.",
  "Quantities and extended prices match the independent integer-cent controls.",
  "CSV structure, headers, quoting and spreadsheet expression checks passed.",
  "A second cleanup produced a byte-identical clean file.",
] as const;

const css = `
:root{color-scheme:light dark;--paper:#f8f6ef;--ink:#132b2a;--mid:#435957;--line:#c6cebf;--green:#006855;
 --hold:#983812;--wash:#eee9d9;--blue:#31538d;--neutral:#fffdf8}
@media(prefers-color-scheme:dark){:root{--paper:#101d20;--ink:#f3f3e9;--mid:#becbc9;--line:#466262;--green:#69dcbb;
 --hold:#ffb182;--wash:#293534;--blue:#a5c9ff;--neutral:#19292b}}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 'Trebuchet MS',sans-serif;
 font-variant-numeric:tabular-nums}main{width:min(94%,960px);margin:auto;padding:32px 20px}
header,footer,.section{display:flex;justify-content:space-between;align-items:baseline;gap:.8em;flex-wrap:wrap}
header{border-top:5px solid var(--ink);padding:14px 0 0}header b{font-size:20px;letter-spacing:.07em}
code,.tag,small,th{font:600 12px/1.5 'SFMono-Regular',Consolas,monospace;letter-spacing:.04em}
.tag,small,th{text-transform:uppercase}code{overflow-wrap:anywhere;color:var(--ink)}.ok{color:var(--green)}
h1,h2,strong{font-family:Georgia,serif;font-weight:400;line-height:1.07;letter-spacing:-.035em}
h1{font-size:clamp(42px,7vw,78px);margin:42px 0 16px;max-width:13em}h2{font-size:29px;margin:0}
p{max-width:73ch;color:var(--mid);margin:.55em 0 1em} .lead{font-size:19px;max-width:66ch}
.section{border-top:1px solid var(--ink);margin:28px 0 14px;padding-top:14px}small,th{color:var(--mid)}
.bar{display:flex;gap:3px;height:12px;margin:30px 0 8px}.bar>*{background:var(--green)}
.bar>:nth-child(2){background:var(--blue)}.bar>:last-child{background:var(--hold)}
.stats{display:grid;grid-template-columns:1.2fr 1.1fr 1fr;gap:16px}.stats>div{padding:12px 0}
strong{display:block;font-size:clamp(42px,6vw,62px)}.stats>div:nth-child(2){color:var(--blue)}
.stats>div:last-child,.hold{color:var(--hold)}.stats p{font-size:14px;margin:.5em 0 0}
aside{background:var(--wash);border-left:4px solid var(--hold);padding:15px 19px;margin:12px 0}
.cols,ul{display:grid;grid-template-columns:1fr 1fr;gap:12px 34px}ul{padding:0;list-style:none}
li{padding-left:21px;position:relative;font-size:14px}li:before{content:'✓';position:absolute;left:0;color:var(--green);font-weight:700}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{text-align:left;border-bottom:1px solid var(--line);padding:6px 5px}
td:not(:first-child),th:not(:first-child){text-align:right}tr:last-child{font-weight:bold}
.example{background:var(--neutral);padding:18px;margin-top:18px}.example p{margin-bottom:0}
footer{border-top:2px solid var(--ink);margin:26px 0 0;padding-top:10px;color:var(--mid)}
@media(max-width:640px){main{padding:18px 9px}h1{margin-top:27px}.cols,ul{grid-template-columns:1fr}.stats{gap:9px;grid-template-columns:repeat(3,1fr)}
 .stats small{font-size:10px;letter-spacing:0}.stats p{font-size:13px}.stats strong{font-size:38px}header b{font-size:16px}td,th{padding:6px 2px}}
@page{size:A4;margin:15mm}@media print{:root{color-scheme:light;--paper:white;--ink:#132b2a;--mid:#435957;--line:#c6cebf;
 --green:#006855;--hold:#983812;--blue:#31538d;--wash:#eee9d9;--neutral:white}
 body{font-size:11pt;print-color-adjust:exact}main{width:100%;padding:0}.page{break-before:page}h1{font-size:42pt;margin:25px 0 12px}
 h2{font-size:20pt}.lead{font-size:13pt}strong{font-size:33pt}.section{margin-top:18px}.bar{margin-top:18px}li,tr,aside{break-inside:avoid}}
`;

/** Call only after the v1 source, controls and every output have passed verification. */
export function qualitySheet(e: Evidence): string {
  const n = (amount: number) => amount.toLocaleString("en-US");
  const held = e.conflicts + e.invalid;
  const percent = (v: number) => Math.round(v * 100 / e.records);
  const changed = Object.values(e.normalizedFields).reduce((sum, a) => sum + a, 0);
  const value = n(Math.floor(e.valueCents / 100)) + "." + String(e.valueCents % 100).padStart(2, "0");
  const rows = Object.keys(labels).map(k => `<tr><td>${labels[k]}</td><td>${e.normalizedFields[k] ?? 0}</td>
    <td>${e.conflictFields[k] ?? 0}</td><td>${e.invalidFields[k] ?? 0}</td></tr>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
<title>AFTERZERO | Order-line quality report</title><style>${css}</style></head>
<body><main><header><b>AFTERZERO</b><span class="tag">Retail lines / 01 &nbsp; · &nbsp; Synthetic trial</span></header>
<h1>Every line accounted for.</h1>
<p class="lead">Of ${n(e.records)} source records, ${n(e.kept)} are usable and ${e.duplicates} repeat a retained line.
The remaining ${held} need a decision. None of them entered the clean file.</p>
<div class="tag ok">Verified for human review · No delivery</div>
<div class="bar" aria-hidden="true"><i style="flex:${e.kept}"></i><i style="flex:${e.duplicates}"></i><i style="flex:${held}"></i></div>
<div class="stats">
<div class="ok"><small>Kept · ${percent(e.kept)}%</small><strong>${e.kept}</strong><p>${e.normalizedLines} normalized,<br>${e.kept - e.normalizedLines} unchanged.</p></div>
<div><small>Repeats · ${percent(e.duplicates)}%</small><strong>${e.duplicates}</strong><p>${e.identical} exact,<br>${e.normalizedRepeats} after cleanup.</p></div>
<div><small>Held · ${percent(held)}%</small><strong>${held}</strong><p>${e.conflicts} in disputes,<br>${e.invalid} invalid singles.</p></div></div>
<aside><b class="hold">Review first</b> &nbsp; Open <code>exceptions.csv</code>. Compare both rows in each of the ${e.conflictKeys}
paired disputes. Resolve the ${e.invalid} invalid singles separately. The final ${e.duplicates} entries are trace links, not extra decisions.</aside>
<div class="section"><h2>What made the cut</h2><small>Line-level controls</small></div>
<div class="cols"><p><b>${n(e.units)} units across ${e.orders} order IDs.</b><br>We used order ID plus line number. Other lines in the same order may still be held.</p>
<p><b>USD ${value} in fictional merchandise.</b><br>Quantity multiplied by unit price in cents. Not sales or actual revenue. Cash spent: $0.</p></div>
<div class="example"><small>Why a whole pair was held</small>
<p>Records <b>22</b> and <b>95</b> both identify <code>ORD-012276:3</code>. One says 6 February 2024; the other says 2 May 2024.
Both dates are valid. Neither record tells us which is correct, so neither was kept.</p></div>
<div class="page"><div class="section"><h2>What changed, by field</h2><small>${n(changed)} edits on retained lines</small></div>
<table><thead><tr><th>Field</th><th>Edits</th><th>Disputed pairs</th><th>Invalid singles</th></tr></thead><tbody>${rows}
<tr><td>Total</td><td>${n(changed)}</td><td>${e.conflictKeys}</td><td>${e.invalid}</td></tr></tbody></table>
<p>Edits count fields, not rows. Each dispute in this sample concerns one field. Five quantity pairs include a zero, so even the apparently valid sibling was held.</p>
<div class="section"><h2>Independent checks</h2><small class="ok">${checks.length} / ${checks.length} passed</small></div>
<ul>${checks.map(c => `<li>${c}</li>`).join("")}</ul>
<div class="section"><h2>Trace a decision</h2><small>Record numbers start at 1</small></div>
<p>Look up <code>source_record</code> in <code>accounting.csv</code>. Match it to <code>source.csv</code> without counting the header or splitting quoted line breaks.
For repeats, <code>kept_source</code> points to the original and <code>clean_record</code> to its position in <code>cleaned.csv</code>. Blank links mean the row was withheld.</p>
<p>Use <code>README.txt</code> for the rules, <code>quality.json</code> for machine-readable checks and <code>SHA256SUMS</code> for file integrity.
This verifies this sample only, not an unseen customer export.</p>
<footer><span class="tag">AFTERZERO / E2</span><span class="tag">Offline · Synthetic · No customer data</span></footer>
</div></main></body></html>\n`;
}
