/** Read-only report. No prose from the simulated notices, scripts or resource loads. */
import type { Replay } from "./replay.js";
import type { Decision, Reason } from "./screen.js";

const explanation: Record<Reason, string> = {
  "index-absent": "Absent from the new index, not proof of cancellation",
  "no-lookup": "No record lookup result", "not-found": "Record not found (404)",
  "release-conflict": "Same notice ID, conflicting content", "index-gap": "Notice missing from history",
  "ambiguous-time": "Two releases at one instant", "compiled-mismatch": "Compiled state disagrees with history",
  "different-tenders": "Tender identity changed", "incomplete-history": "No single initial request",
  "stage-mismatch": "Stage and status disagree", "prior-gap": "Prior history incomplete",
  "prior-conflict": "Earlier evidence contradicts this record", "previously-closed": "Prior closure",
  cancelled: "Cancelled in the record history", withdrawn: "Withdrawn", complete: "Complete",
  unsuccessful: "Unsuccessful", awarded: "Already awarded", contracted: "Under contract",
  "old-capture": "Capture at least 24 hours old", "old-release": "Release at least 30 days old",
  expired: "Closed to submissions", "not-started": "Not open yet", "missing-period": "Incomplete dates",
  "too-soon": "48 hours or less to closing", "not-a-request": "Not an active request",
  restricted: "Not open procurement", "not-services": "Not services", "other-cpv": "Other service code",
  framework: "Framework agreement", reserved: "Reserved execution", lots: "Includes lots",
  "missing-terms": "Missing procurement terms", "sensitive-data": "Sensitive data mentioned",
  "upfront-cost": "Possible upfront cost", "broader-work": "Wider scope", negated: "Possible negation or example",
  "unsafe-text": "Instructions or transfer language", "unclear-title": "Unclear title",
  "unclear-request": "No exact request match", "unclear-size": "No clear size",
  "conflicting-work": "Conflicting tasks", "over-capacity": "Exceeds 1,000 lines",
};
const labels = { review: "Review", hold: "Hold", exclude: "Exclude", suppress: "Suppress" };
const work = { deduplicate: "Deduplicate", normalize: "Normalize", both: "Deduplicate + normalize" };
const css = `
:root{color-scheme:light dark;--bg:#e5e9e1;--ink:#102e2c;--mid:#445d59;--line:#c5d0c8;--paper:#fffef8;
--accent:#006651;--wash:#ebf4eb;--rust:#993b16;--blue:#285584;--mono:Consolas,'Liberation Mono',monospace}
@media screen and (prefers-color-scheme:dark){:root{--bg:#0e1919;--ink:#f2f7ee;--paper:#152524;--line:#425b57;
--mid:#bacdc6;--accent:#7ce8bf;--wash:#203832;--rust:#ffaf80;--blue:#9cc8fd}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 'Trebuchet MS','Liberation Sans',sans-serif;
font-variant-numeric:tabular-nums}main{width:min(100%,1000px);margin:0 auto;padding:12px}article{margin:10px 0 24px;
background:var(--paper);padding:clamp(18px,5vw,58px);border-top:6px solid var(--ink)}header,footer,.line{display:flex;gap:12px;
justify-content:space-between;align-items:baseline;flex-wrap:wrap}header,footer,small,th,.id,.eyebrow{font:600 12px/1.4 var(--mono);
letter-spacing:.055em;text-transform:uppercase}header b{font-size:16px;letter-spacing:.12em}header span,.eyebrow{color:var(--accent)}
header{padding-bottom:12px;border-bottom:1px solid var(--line)}h1,h2,h3,.score{font:400 1em/1.04 Georgia,'Liberation Serif',serif;
letter-spacing:-.035em;margin:0}h1{font-size:clamp(40px,6vw,70px);margin:30px 0 12px}h2{font-size:clamp(34px,5vw,53px);margin:28px 0 10px}
h3{font-size:28px}.line{border-top:2px solid var(--ink);padding:15px 0 8px;margin-top:27px}small,p,th,footer,.muted{color:var(--mid)}
p{margin:6px 0 14px;max-width:74ch}.lead{font-size:18px;max-width:65ch}.summary{margin:25px 0 20px;display:grid;
grid-template-columns:repeat(4,1fr);gap:12px}.summary div{border-top:3px solid var(--line);padding:10px 0 0}.summary div:first-child{
border-color:var(--accent);color:var(--accent)}.score{font-size:46px;display:block}.summary small{display:block;margin-top:5px}
.table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:left;vertical-align:top;padding:10px 7px;
border-bottom:1px solid var(--line)}th{padding-top:6px}.id{font-size:13px;white-space:nowrap;letter-spacing:0}.value{white-space:nowrap}
.note,td small{display:block;font-size:13px;letter-spacing:0;text-transform:none;font-family:inherit;font-weight:400;color:var(--mid)}
.review{color:var(--accent)}.hold{color:var(--blue)}.exclude{color:var(--rust)}.suppress{color:var(--mid)}.register td{padding:7px;
font-size:14px}.register td:last-child{width:50%}.register .review{background:var(--wash)}.register th:first-child{width:9%}
.veto{list-style:none;display:grid;grid-template-columns:1fr 1fr;padding:0;gap:0 24px;margin:0}.veto li{padding:10px 0;
border-bottom:1px solid var(--line);display:flex;gap:14px;align-items:baseline;font-size:14px}.veto .id{color:var(--rust)}
footer{font-size:11px;letter-spacing:.03em;border-top:1px solid var(--ink);padding-top:12px;margin-top:30px}
aside{background:var(--wash);border-left:3px solid var(--accent);padding:14px 18px;margin:22px 0 12px;font-size:15px}
aside b{color:var(--accent)}ol{padding-left:1.5em}ol li{margin:6px 0}li::marker{font:600 13px var(--mono);color:var(--accent)}
code{font:13px var(--mono);overflow-wrap:anywhere}.digest{display:block;margin:5px 0 12px}.key{font-size:14px;margin:8px 0 18px}
@media screen and (max-width:740px){main{padding:0}article{margin:0 0 14px}header,footer{gap:5px}.line{gap:4px}
.summary{grid-template-columns:1fr 1fr}.veto{display:block}.lead{font-size:17px}.line small{width:100%}.table,
.table tbody{display:block}.table thead{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden}
.table tr{display:grid;grid-template-columns:1fr 1fr;border-top:1px solid var(--line);padding:8px 0;gap:6px 12px}
.table td{display:block;border:0;padding:0;width:auto;overflow-wrap:anywhere}.table td:before{content:attr(data-label);display:block;
color:var(--mid);font:600 11px/1.5 var(--mono);letter-spacing:.04em;text-transform:uppercase}.table .id{grid-column:1/-1}
.register td:last-child{grid-column:1/-1;width:auto}.register .review{background:none}.table .value{white-space:normal}}
@page{size:A4;margin:14mm 15mm}
@media print{body{font-size:10pt;background:white;color:#102e2c}main,article{width:100%;margin:0;padding:0}article{background:white;
border-top:4px solid var(--ink);padding-top:3mm}article+article{break-before:page}h1{font-size:34pt;margin:6mm 0 3mm}h2{font-size:26pt;
margin:5mm 0 2mm}h3{font-size:16pt}header,small,th,.eyebrow{font-size:8pt}header b{font-size:10pt}header{padding-bottom:2mm}
.lead{font-size:11pt}p{margin:1mm 0 3mm;max-width:100%}.score{font-size:25pt}.summary{margin:5mm 0}.summary div{padding-top:2mm}
.line{margin-top:5mm;padding:3mm 0 1.5mm}.table,.veto li,aside,.key{font-size:9pt}td,th{padding:1.8mm 1.2mm}td small,.note,.id,
.register td,code{font-size:8pt}.register td{padding:.85mm 1mm;line-height:1.34}.veto li{padding:2mm 0}.veto{gap:0 4mm}aside{margin:4mm 0 2mm;padding:3mm}
footer{margin-top:5mm;padding-top:2mm;font-size:7.5pt}tr,li,aside{break-inside:avoid}.key{margin:2mm 0 3mm}ol{margin:3mm 0}}
`;

function esc(text: string | number) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function shortId(id: string) {
  return `#${esc(id.slice(-7, -5))}`;
}

function stamp(value: string) {
  const iso = new Date(value).toISOString();
  const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[Number(iso.slice(5, 7)) - 1];
  return `${iso.slice(8, 10)} ${month} ${iso.slice(11, 16)}`;
}

function heading(title: string, note: string) {
  return `<div class="line"><h3>${esc(title)}</h3><small>${esc(note)}</small></div>`;
}

function sheet(n: number, name: string, body: string) {
  return `<article><header><b>AFTERZERO</b><span>Fictional replay / ${esc(name)}</span></header>${body}
    <footer><span>E3 &nbsp; / &nbsp; Offline only &nbsp; / &nbsp; Human review</span><span>0${n} of 03</span></footer></article>`;
}

function why(d: Decision) {
  return d.reasons.length ? d.reasons.map(r => esc(explanation[r])).join("; ") : "Explicit, bounded CSV request";
}

function queueRow(d: Decision, movement: string) {
  const f = d.facts, job = f?.demand, value = f?.noticeValue;
  if (!f || !job || !f.deadline || !d.reviewUntil || !d.receipt.latest) throw new Error("Incomplete review evidence.");
  return `<tr data-review="${esc(d.receipt.ocid)}"><td class="id" data-label="Case">${shortId(d.receipt.ocid)}<small>${esc(movement)}</small></td>
    <td data-label="Request"><b>${esc(work[job.work])}</b><small>${job.limit === "at-most" ? "Up to " : ""}${esc(job.lines.toLocaleString("en-US"))} lines</small></td>
    <td data-label="Notice">${esc(d.receipt.latest.id)}<small>CPV ${esc(f.cpv ?? "unknown")}</small></td>
    <td data-label="Closes / UTC">${stamp(f.deadline)}</td>
    <td data-label="Notice value" class="value">${value ? `${esc(value.currency)} ${esc(value.amount.replace(/\B(?=(\d{3})+\.)/g, ","))}` : "Not stated"}</td></tr>`;
}

function shortlist({ initial, refresh, transitions }: Replay) {
  const { totals, decisions } = refresh;
  const queue = decisions.filter(d => d.disposition === "review");
  const removed = decisions.filter((_, i) => transitions[i].queue === "removed");
  const kept = transitions.filter(t => t.queue === "retained").length;
  const added = transitions.filter(t => t.queue === "added").length;
  const movement = new Map(transitions.map(t => [t.ocid, t.queue]));
  return sheet(1, "01   Shortlist", `
    <h1>Which requests still fit?</h1>
    <p class="lead">Of ${esc(initial.totals.review)} requests flagged on day one, ${kept} stayed on the list and ${added} new matches joined them.
    These are simulated requests for one retail order CSV, not real leads or approved jobs.</p>
    <div class="summary">${Object.entries(totals).map(([key, count]) => `<div><span class="score">${esc(count)}</span><small>${esc(labels[key as Decision["disposition"]])}</small></div>`).join("")}</div>
    ${heading("For human review", `${stamp(refresh.asOf)} UTC / 2026`)}
    <p class="key">Open service notices with an explicit task and at most 1,000 lines. Notice values describe the whole tender, not a fee, budget or expected income.</p>
    <table class="table" aria-label="Shortlist"><thead><tr><th>Case</th><th>Request</th><th>Notice</th><th>Closes / UTC</th><th>Notice value</th></tr></thead>
    <tbody>${queue.map(d => queueRow(d, movement.get(d.receipt.ocid) ?? "")).join("")}</tbody></table>
    <p class="note">Case and notice IDs are fictional. A notice ID can recur across processes. Amounts never affect selection.</p>
    ${heading("Removed from review", `${removed.length} removed`)}
    <ul class="veto">${removed.map(d => `<li><span class="id">${shortId(d.receipt.ocid)}</span><span>${why(d)}</span></li>`).join("")}</ul>
    <aside><b>No action authorized.</b> Technical fit is only a first check. Supplier eligibility, actual data, delivery effort, costs and potential margin remain unverified.</aside>`);
}

function register({ initial, refresh, transitions }: Replay) {
  const prior = new Map(initial.decisions.map(d => [d.receipt.ocid, d]));
  const rows = refresh.decisions.map((d, i) => {
    const id = d.receipt.ocid, earlier = prior.get(id), then = transitions[i].from;
    const previous = earlier && then !== d.disposition && then !== "review" ? `<small>Before: ${why(earlier)}</small>` : "";
    return `<tr data-case="${esc(id)}"><td class="id" data-label="Case">${shortId(id)}</td>
      <td data-label="First">${then ? esc(labels[then]) : "New"}</td><td data-label="Refresh" class="${esc(d.disposition)}"><b>${esc(labels[d.disposition])}</b></td>
      <td data-label="Reason">${why(d)}${previous}</td></tr>`;
  });
  return sheet(2, "02   Decisions", `<h2>Every case, both days</h2>
    <p class="key">Review = inspect fit. Hold = unclear. Exclude = outside our limits. Suppress = closed, stale, missing or contradictory evidence. New = not in the first window.</p>
    <table class="table register" aria-label="All decisions"><thead><tr><th>Case</th><th>14 Sep</th><th>15 Sep</th><th>Reason on refresh</th></tr></thead>
    <tbody>${rows.join("")}</tbody></table>
    <p class="note">${esc(refresh.indexedProcesses)} indexed processes plus ${rows.length - refresh.indexedProcesses} missing from the new index. Process counts are not independent buyers.</p>`);
}

function method(result: Replay) {
  const { initial, refresh, benchmark } = result;
  const inventory = [initial, refresh].map((w, i) => {
    const t = w.indexTotals, test = i ? benchmark.refresh : benchmark.initial;
    return `<tr><td class="id" data-label="Window">${stamp(w.asOf)}</td><td data-label="Entries">${esc(t.occurrences)}</td>
      <td data-label="Distinct notices">${esc(t.ids)}</td><td data-label="Repeats">${esc(t.replays)}</td><td data-label="Conflicts">${esc(t.conflicts)}</td>
      <td data-label="Intent matches">${test.matched.length} of ${test.expected.length}<small>${test.unexpected.length} extra</small></td></tr>`;
  });
  const changed = result.transitions.findIndex((t, i) => t.queue === "removed"
    && refresh.decisions[i].reasons.includes("over-capacity"));
  const amended = refresh.decisions[changed];
  const earlier = amended && initial.decisions.find(d => d.receipt.ocid === amended.receipt.ocid);
  const cancelled = refresh.decisions.find(d => d.reasons.includes("cancelled"));
  const example = earlier?.facts?.demand && amended?.facts?.demand && cancelled
    ? ` In ${shortId(amended.receipt.ocid)}, an amendment raises the requirement from ${esc(earlier.facts.demand.lines)} `
      + `to ${esc(amended.facts.demand.lines.toLocaleString("en-US"))} lines. In ${shortId(cancelled.receipt.ocid)}, `
      + "a cancellation overrides the open listing. Neither stays on the list." : "";
  return sheet(3, "03   Method", `<h2>How to read the result</h2>
    <p class="lead">A simulation of the UK Cabinet Office’s Find a Tender data format. All notices, IDs, times and amounts are invented. No external feed was queried.</p>
    ${heading("Input check", "Two pages per window / UTC")}
    <table class="table" aria-label="Input reconciliation"><thead><tr><th>Window</th><th>Entries</th><th>Distinct</th><th>Repeats</th><th>Conflicts</th><th>Intent matches</th></tr></thead>
    <tbody>${inventory.join("")}</tbody></table>
    <p class="key">Entries = distinct process-notice pairs + exact repeats + extra conflicting versions.
    The intent check uses labelled development examples. It does not measure real-market accuracy.</p>
    ${heading("Read the history first", "No cached fallback")}
    <p>Compare each notice with its full history and compiled state.${example}</p>
    <p>Recheck every time: an unchanged notice can age out. Stop at 24 hours since capture, 30 days since the latest release or 48 hours before closing, whichever comes first. Times use the fictional clock, not today.</p>
    ${heading("Questions before real work", "Human checks")}
    <ol>${refresh.humanChecks.map(check => `<li>${esc(check)}</li>`).join("")}</ol>
    ${heading("Reproduce the review", "Versioned fixture")}
    <p class="key">Compare the last two digits of each fictional process number with the case column. The machine report includes full IDs, decision reasons, review expiry instants and evidence digests.</p>
    <code>${esc(result.replay)} / ${esc(refresh.policy)}</code>
    <code class="digest">Source fingerprint (SHA-256)<br>${esc(result.sourceFingerprint)}</code>
    <p class="note">Source design: Find a Tender, OCDS 1.1 with extensions. Only the format is modelled. No live content, government affiliation or endorsement. See docs/PHASE2.md for licence and use conditions.</p>`);
}

/** Prevent a partial or misaligned register from becoming a review sheet. */
function checkInventory({ initial, refresh, transitions }: Replay) {
  const invalid = () => { throw new Error("Inconsistent discovery inventory."); };
  const ids = new Set<string>();
  for (const w of [initial, refresh]) {
    const t = w.indexTotals;
    if (t.occurrences !== t.ids + t.replays + t.conflicts) invalid();
    const unique = new Set(w.decisions.map(d => d.receipt.ocid));
    if (unique.size !== w.decisions.length) invalid();
    for (const id of unique) ids.add(id);
    for (const status of Object.keys(labels) as Decision["disposition"][]) {
      if (w.decisions.filter(d => d.disposition === status).length !== w.totals[status]) invalid();
    }
    const queue = w.decisions.filter(d => d.disposition === "review").map(d => d.receipt.ocid);
    if (JSON.stringify(queue) !== JSON.stringify(w.reviewQueue)) invalid();
  }
  if (ids.size !== transitions.length || transitions.length !== refresh.decisions.length) invalid();
  transitions.forEach((t, i) => {
    const current = refresh.decisions[i];
    const before = initial.decisions.find(d => d.receipt.ocid === t.ocid);
    if (current.receipt.ocid !== t.ocid || current.disposition !== t.to || (before?.disposition ?? null) !== t.from) invalid();
  });
}

export function reviewHtml(result: Replay): string {
  checkInventory(result);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>AFTERZERO / Fictional opportunity review</title>
<style>${css}</style></head><body><main>${shortlist(result)}${register(result)}${method(result)}</main></body></html>\n`;
}
