/** The pages of the order form (O1). Every word that is not ours goes through `safe`, and no page carries a script but the form, which loads its one file. */
import { SHOP_FIELDS, type ShopField } from "../../shop-orders.js";
import type { Shown, Till } from "./store.js";
import { KEEP, SELLER, TERMS } from "./text.js";

const SIGNS: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const safe = (text: string | number): string => String(text).replace(/[&<>"']/g, sign => SIGNS[sign]);
const dollars = (cents: number): string => (cents / 100).toFixed(2);
const when = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const LABELS: Readonly<Record<ShopField, string>> = {
  order_id: "Order number (needed)", line_no: "Line number in the order", order_date: "Date of the order (needed)", sku: "Product code", description: "Product name",
  units: "How many (needed)", unit_price: "Price of one piece (needed)", region: "Region or city",
};
export const FORM_CSS = `*{box-sizing:border-box}body{margin:0;background:#e9ece8;color:#17211b;font:16px/1.45 system-ui,"Segoe UI",Arial,sans-serif;padding:20px}
main{background:#fff;border:1px solid #cfd6d0;border-radius:10px;padding:24px;max-width:680px;margin:auto}h1{font-size:25px;line-height:1.2;margin:0 0 8px}h2{font-size:17px;margin:22px 0 6px}
p{margin:0 0 14px}.q{color:#56635a;font-size:14px}label{display:block;font-weight:600;margin:14px 0 4px}label.tick{font-weight:400}input,select{font:inherit;max-width:100%}
input[type=text],select{width:100%;border:1px solid #9aa69d;border-radius:6px;padding:9px;background:#fff;color:inherit}fieldset{border:0;padding:0;margin:0;min-width:0}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:0 16px}
button{font:inherit;font-weight:600;width:100%;background:#17633a;color:#fff;border:0;border-radius:6px;padding:12px;margin-top:18px}button:disabled{background:#8b978f}button.no{background:#fff;color:#56635a;border:1px solid #9aa69d}a.get{display:block;text-align:center;font-weight:600;background:#17633a;color:#fff;border-radius:6px;padding:12px;text-decoration:none}code{overflow-wrap:anywhere;background:#eef2ee;border-radius:4px;padding:2px 5px}
.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;margin:0 0 14px;font-size:14px}th,td{text-align:left;padding:6px 10px 6px 0;border-bottom:1px solid #e1e6e2;white-space:pre-wrap;vertical-align:top}
.practice{background:#fff4d6;border-radius:6px;padding:10px 12px}.bad{color:#9b1c1c}.ok{color:#17633a}.sum{font-size:32px;font-weight:700;margin:4px 0}li{margin:0 0 8px}[hidden]{display:none}
`;
const PRACTICE = `<p class="practice"><b>Practice.</b> This form is not open for business. Do not send real money: a real payment opens nothing here.</p>`;
const frame = (title: string, body: string, head = ""): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<link rel="stylesheet" href="/form.css">${head}</head><body><main>${PRACTICE}${body}</main></body></html>
`;

export const formPage = (cents: number): string => frame("Clean your order file", `
<h1>Clean your order file</h1><p>One format, repeated rows removed, doubtful rows set aside with the reason. $5 at most, and you see the result before you pay.</p>
<noscript><p class="bad">This page needs JavaScript. Your browser reads the file itself and sends only the columns you choose, so names and addresses stay with you.</p></noscript>
<form id="order" autocomplete="off">
<label for="file">Your file (CSV, up to 1,000 rows)</label><input id="file" type="file" accept=".csv,.tsv,.txt,text/csv">
<fieldset id="choice" hidden>
<h2>Which column is which?</h2><p class="q">Only the columns you choose leave your computer. Do not choose one with names, addresses or other personal data. A product code or a product name is needed.</p>
<div class="pair">${SHOP_FIELDS.map(field => `<div><label for="c-${field}">${LABELS[field]}</label><select id="c-${field}"></select></div>`).join("")}</div>
<h2>This will be sent</h2><div class="wide"><table id="sample"></table></div><p><b id="example"></b></p>
<div class="pair"><div><label for="dates">03/11/2026 in this file means</label><select id="dates" name="dates"><option value="unstated">I do not know: set such rows aside</option><option value="dmy">3 November (day first)</option><option value="mdy">March 11 (month first)</option></select></div>
<div><label for="decimal">Prices are written like</label><select id="decimal" name="decimal"><option value="point">1,234.50</option><option value="comma">1.234,50</option></select></div>
<div><label for="currency">Currency, if prices carry its sign</label><input id="currency" name="currency" type="text" maxlength="3" pattern="[A-Za-z]{3}" placeholder="KES"></div></div>
</fieldset>
<label for="payer">Wallet you would pay from (USDC on Base)</label><input id="payer" name="payer" type="text" required pattern="0x[0-9a-fA-F]{40}" placeholder="0x…" spellcheck="false">
<label class="tick"><input type="checkbox" name="agreed" required> The file is mine to use and what I send has no personal data. I accept the <a href="/terms" target="_blank" rel="noopener">terms</a>.</label>
<p id="says" role="status"></p>
<button id="send" disabled>Order for $<span id="price" data-cents="${cents}">${dollars(cents)}</span></button>
</form><p class="q">No account and no e-mail. An autonomous program does the work; no person looks at your file. Ready within 24 hours.</p>`, `<script src="/form.js" defer></script>`);

export const termsPage = (): string => frame("Terms", `<h1>Terms</h1><ol>${TERMS.map(line => `<li>${safe(line)}</li>`).join("")}</ol>`);
export const missingPage = (): string => frame("Not found", `<h1>There is no such page</h1><p>If this was the page of an order, check that the whole address was copied.</p><p><a href="/">To the form</a></p>`);

const ENDED = { late: "The result was not ready in time. You owe nothing, and your file is deleted here.", declined: "You did not want the result. You owe nothing, and your file is deleted here.",
  unpaid: "No payment was found within 7 days. You owe nothing, and your files are deleted here." } as const;
/** `at` is the address of this page, which only its reader knows. */
export function orderPage({ state, cents, dueMs, preview, why, readyMs, payer }: Shown, till: Till | null = null, at = ""): string {
  if (state === "waiting") return frame("Your order", `<h1>Your order is waiting for its turn</h1><p>The result is here by ${when(dueMs)} at the latest. This page looks again by itself.</p>
<p><b>Keep the address of this page.</b> It is the only way back to your order. Nobody can send it to you again.</p><p class="q">If the result is not here by then, the order ends and you owe nothing. The price is $${dollars(cents)}.</p>`, `<meta http-equiv="refresh" content="30">`);
  if (state === "ended" || !preview) return frame("Your order", `<h1>This order has ended</h1><p>${ENDED[why ?? "late"]} If you paid all the same, write to the seller: ${safe(SELLER)}.</p>
<p>The same file cannot be ordered a second time. A file that differs in at least one row can.</p><p><a href="/">To the form</a></p>`);
  const [head = [], ...rows] = preview.first, line = (cells: readonly string[], kind: string) => `<tr>${cells.map(cell => `<${kind}>${safe(cell)}</${kind}>`).join("")}</tr>`;
  const ready = readyMs ?? 0, price = state === "paid" ? `<h2>Paid</h2><p>$${dollars(cents)} arrived. Your files are here until ${when(ready + KEEP.page)}.</p><p><a class="get" href="${at}/files.zip">Get the files (ZIP)</a></p>`
    : `<h2>Price</h2><p class="sum">$${dollars(cents)}</p>${till ? `<p>Pay exactly <b>${dollars(cents)} USDC</b> on the network <b>Base</b>, from your wallet <code>${safe(payer)}</code> to</p><p><code>${safe(till.wallet)}</code></p>
<p>Payment not seen yet. Last look: ${when(till.lookedMs)}. The files open here when the payment is final, usually after about 20 minutes. This page looks again by itself.</p>
<p class="q">Another sum, another wallet or another network opens nothing. Fees that your wallet or exchange takes off make it another sum. Without a payment the files are deleted at ${when(ready + KEEP.unpaid)}, so pay at least an hour before.</p>`
      : `<p>Nobody can pay at this moment. Please come back later.</p>`}<p class="q">Something wrong with a payment or the files? Seller: ${safe(SELLER)}.</p>
<form method="post" action="${at}/no"><button class="no">No thanks, delete my file</button></form><p class="q">Only press this if you have not paid.</p>`;
  return frame("Your file is ready", `<h1>Your file is ready</h1><p>A second program checked every row.</p>
<table>${([["Rows in your file", preview.rows], ["Clean rows", preview.kept], ["Repeated rows removed", preview.duplicates], ["Rows that contradict each other", preview.conflicts], ["Rows that cannot be read", preview.invalid], ["Units times price of the clean rows", dollars(preview.valueCents)]] as const)
    .map(([name, count]) => `<tr><td>${name}</td><td>${count}</td></tr>`).join("")}</table>
<h2>First clean rows</h2><div class="wide"><table>${line(head, "th")}${rows.map(row => line(row, "td")).join("")}</table></div>
${price}`, state === "ready" ? `<meta http-equiv="refresh" content="60">` : "");
}
