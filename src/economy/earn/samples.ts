/** Only a built-in brief can reach these stages. No customer data or selectable paths. */
import { createHash } from "node:crypto";
import { runStage } from "../isolate.js";
import { syntheticBrief, type Brief } from "./brief.js";
import { transformShop } from "./work.js";

function catalogPage(text: string) {
  const brief: Brief = JSON.parse(text);
  const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const rows = brief.catalogTsv.trimEnd().split("\n").slice(1).map(line => line.split("\t"));
  const sections = [...new Set(rows.map(r => r[1]))].map((group, i) => {
    const items = rows.filter(r => r[1] === group).map(([id,, name, detail, price]) =>
      `<li><b>${escape(id)}</b><div><h3>${escape(name)}</h3><p>${escape(detail)}</p></div><strong>$${escape(price)}</strong></li>`);
    return `<section><h2>0${i + 1} / ${escape(group)}</h2><ul>${items.join("")}</ul></section>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escape(brief.shop)} | Paper goods</title>
<style>
:root{color-scheme:light dark;--paper:#f9f5e9;--ink:#172c4b;--red:#a13019;--rule:#abb3b5}
@media(prefers-color-scheme:dark){:root{--paper:#111e32;--ink:#fbf6e9;--red:#ff9976;--rule:#52647d}}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.5 Georgia,serif}
main{width:min(90%,880px);margin:auto;padding:5vh 0}header,footer,h2,b,strong{font:600 13px/1.5 monospace;letter-spacing:.04em}
header,footer{display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;border-top:3px solid;padding:12px 0;text-transform:uppercase}
h1{font:italic clamp(36px,10vw,108px)/1 Georgia,serif;letter-spacing:-.06em;margin:.35em 0 .55em}
header:before{content:'';width:78px;background:repeating-linear-gradient(120deg,var(--red) 0 4px,transparent 4px 8px);height:18px}
section{display:grid;grid-template-columns:24% 1fr;border-top:1px solid;padding-bottom:24px}
h2{color:var(--red);text-transform:uppercase;margin:19px 0 0}h3{font-size:22px;font-weight:400;margin:0}p{margin:2px 0;font:15px/1.5 'Trebuchet MS',sans-serif}
ul{list-style:none;padding:0;margin:0}li{display:grid;grid-template-columns:4em 1fr auto;padding:14px 0;gap:8px}li+li{border-top:1px dotted var(--rule)}b,strong{padding-top:6px}b{color:var(--red)}
@media(max-width:680px){section{display:block}li{grid-template-columns:1fr auto}b{grid-column:1/-1}header:before{width:44px}}
</style></head><body><main><header>Paper goods <span>Price list / USD</span></header><h1>${escape(brief.shop)}</h1>
${sections.join("\n")}
<footer>Fictional shop <span>AFTERZERO / Offline sample</span></footer></main></body></html>\n`;
}

// A separate process, reading the original records rather than the worker's intermediate tables.
function checkOutputs(text: string) {
  const { source, files }: { source: Brief; files: Record<string, string> } = JSON.parse(text);
  function equal(left: unknown, right: unknown) {
    if (JSON.stringify(left) !== JSON.stringify(right)) throw new Error();
  }
  const lines = source.catalogTsv.split("\n").slice(1, -1).map(line => line.split("\t"));
  const items = lines.map(([sku, collection, name, detail, value]) => {
    const [whole, fraction] = value.split(".");
    return { sku, collection, name, detail, priceCents: 100 * Number(whole) + Number(fraction) };
  });
  equal(files["catalog.json"], JSON.stringify({ currency: "USD", items }, null, 2) + "\n");
  function table(name: string, header: string, expected: (string | number)[][]) {
    const records = files[name].split("\r\n");
    equal(records.shift(), header);
    equal(records.pop(), "");
    equal(records.map(line => line.split(",")), expected.map(row => row.map(String)));
  }
  const old: Record<string, number> = source.priorCents;
  const priceRows: (string | number)[][] = items.map(({ sku, priceCents }) => {
    if (!(sku in old)) return [sku, "", priceCents, "", "added"];
    const diff = priceCents - old[sku];
    return [sku, old[sku], priceCents, diff, ["down", "same", "up"][1 + Math.sign(diff)]];
  });
  for (const id of Object.keys(old)) if (!items.some(r => r.sku === id)) priceRows.push([id, old[id], "", "", "removed"]);
  table("comparison.csv", "sku,prior_cents,current_cents,delta_cents,status", priceRows.sort((a,b) => a[0] < b[0] ? -1 : 1));
  const positions = items.map(({ sku }) => {
    const [, units, held, inbound, low, goal] = source.stock.find(r => r[0] === sku)!;
    const future = units + inbound - held;
    const order = future > low ? 0 : goal + held - units - inbound;
    return [sku, units - held, future, held > units ? held - units : 0, order,
      units < held ? "shortage" : future > low ? "covered" : "reorder"];
  });
  table("inventory.csv", "sku,available,projected,short_now,reorder_units,attention", positions);
  const totals = source.periods.map(period => {
    const events = source.activity.filter(r => r[0].slice(0, 7) === period);
    const sum = (type: string) => events.filter(r => r[1] === type).reduce((n, r) =>
      n + r[3] * items.find(item => item.sku === r[2])!.priceCents, 0);
    return { period, count: events.length, sales: sum("sale"), refunds: sum("return"), net: sum("sale") - sum("return") };
  });
  equal(totals.reduce((n, t) => n + t.count, 0), source.activity.length);
  table("monthly.csv", "month,lines,sales_cents,returns_cents,net_cents,change_cents,activity",
    totals.map((t, i) => [t.period, t.count, t.sales, t.refunds, t.net, i ? t.net - totals[i-1].net : "", t.count ? "recorded" : "empty"]));
  const routes = source.tickets.map(([id, topic, rush], index) => {
    const group = source.tickets.filter(t => t[0] === id);
    const initial = source.tickets.indexOf(group[0]);
    if (!group.every(r => r[1] === topic && r[2] === rush)) return [index + 1, id, "conflict", "review", "", ""];
    if (initial < index) return [index + 1, id, "retry", "", "", initial + 1];
    const destination = topic === "shipping" ? "fulfillment" : topic === "receipt" ? "billing" :
      topic === "exchange" ? "returns" : topic === "availability" ? "stock" : "review";
    return [index + 1, id, destination === "review" ? "manual" : "route", destination, rush ? 30 : 240, ""];
  });
  table("routing.csv", "event,ticket,decision,queue,review_minutes,original_event", routes);
  const page = files["catalog.html"];
  const content = [...page.matchAll(/<(h1|h2|b|h3|p|strong)>([^<>]*)<\/\1>/g)].map(match =>
    match[2].replaceAll("&quot;", '"').replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&amp;", "&"));
  const expected = [source.shop];
  for (const [sku, group, name, detail, price] of lines) {
    const title = ["Notebooks", "Cards", "Tools"].indexOf(group) + 1;
    if (!expected.includes(`0${title} / ${group}`)) expected.push(`0${title} / ${group}`);
    expected.push(sku, name, detail, "$" + price);
  }
  equal(content, expected);
  return "paper-shop-v1:6";
}

const names = ["catalog.json", "comparison.csv", "inventory.csv", "monthly.csv", "routing.csv", "catalog.html"];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const pin = "95985ed4d76f6136444f5ee10acd899d1f2022ff50d6792d7483b8a40232725d";

/** Internal audit of a serialized result. Never execute candidate data or render it here. */
export function checkSamples(text: string) {
  try {
    if (typeof text !== "string" || text.length > 32_768 || Buffer.byteLength(text) > 32_768) throw new Error();
    const files: Record<string, string> = JSON.parse(text);
    if (JSON.stringify(Object.keys(files)) !== JSON.stringify(names) || JSON.stringify(files) !== text ||
        Object.values(files).some(value => typeof value !== "string" || !value || value.length > 12_000)) throw new Error();
    const source = syntheticBrief();
    const proof = runStage(checkOutputs, JSON.stringify({ source, files }));
    if (proof !== "paper-shop-v1:6" || hash(JSON.stringify({ source, files })) !== pin) throw new Error();
    return { kind: "synthetic-review-only" as const, version: source.version, source, files,
      verified: names.length, sha256: Object.fromEntries(names.map(name => [name, hash(files[name])])),
      sourceAndFilesSha256: pin, limits: "Fixed fictional samples only. No customer data, orders, payments or delivery." };
  } catch {
    throw new Error("Synthetic work failed verification; no review bundle released.");
  }
}

export function sampleBundle() {
  const input = JSON.stringify(syntheticBrief());
  const tables = runStage(transformShop, input);
  if (!tables.endsWith("}")) throw new Error("Incomplete sample stage.");
  const page = runStage(catalogPage, input);
  return checkSamples(tables.slice(0, -1) + ',"catalog.html":' + JSON.stringify(page) + "}");
}
