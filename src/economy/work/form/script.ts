/** What runs in the customer's browser (O1): it reads his file there, shows him its columns, and sends the ones he named and nothing else. No word of his file
 * becomes markup. Each function here is sent as its own text, so it may use nothing from outside itself. */
import { SHOP_FIELDS, ShopFileError, shopInput, type ShopChoice, type ShopField } from "../../shop-orders.js";

export interface Look { readonly delimiter: ShopChoice["delimiter"]; readonly names: string[]; readonly rows: string[][] }
/** The header and the rows, with the sign that gives the header the most columns. It is only for the choice and for `doubtIn`; `shopInput` reads the file itself. */
export function lookAt(file: string): Look {
  const start = file.charCodeAt(0) === 0xfeff ? 1 : 0, read = (delimiter: string, most: number): string[][] => {
    const rows: string[][] = []; let row: string[] = [], cell = "", quoted = false;
    for (let i = start; i <= file.length && rows.length < most; i++) {
      const c = file[i];
      if (quoted && c !== undefined) { if (c !== '"') cell += c; else if (file[i + 1] === '"') { cell += c; i++; } else quoted = false; }
      else if (c === '"' && !cell) quoted = true;
      else if (c === delimiter) { row.push(cell.trim()); cell = ""; }
      else if (c === undefined || c === "\n") { row.push(cell.trim()); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    return rows;
  };
  let best: Look = { delimiter: ",", names: [], rows: [] };
  for (const delimiter of [",", ";", "\t"] as const) { const [names = []] = read(delimiter, 1); if (names.length > best.names.length) best = { delimiter, names, rows: [] }; }
  return best.names.length ? { ...best, rows: read(best.delimiter, 20_001).slice(1) } : best;
}
/** Which of his columns is which, as far as its name leaves no doubt. He sees it and can change it. A name that may mean two things stays open: `Name` is an order
 * number only in Shopify's export, and an `item-price` may be the price of the whole row. */
export function likelyColumns(names: readonly string[]): Partial<Record<ShopField, string>> {
  const known: Record<ShopField, string> = {
    order_id: "order id|order|order number|order no|amazon order id", line_no: "line no|line number", order_date: "order date|created at|purchase date|date created",
    sku: "sku|lineitem sku|item sku|product code", description: "description|lineitem name|item name|product name|product", units: "units|lineitem quantity|quantity|item quantity|quantity purchased|qty",
    unit_price: "unit price|lineitem price|unit price usd", region: "region",
  };
  const plain = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, " ").trim(), found: Partial<Record<ShopField, string>> = {}, all = names.map(plain);
  for (const field of Object.keys(known) as ShopField[]) {
    const words = known[field].split("|").concat(field === "order_id" && all.includes("lineitem name") ? ["name"] : []);
    const fits = names.filter((_, i) => words.includes(all[i]));
    if (fits.length === 1) found[field] = fits[0];
  }
  return found;
}

/** Why these columns would give a sum that is not his, or null. The tool sees only what he named, so what the other columns say is looked at here: a price for a
 * whole row or order, all items of an order in one cell, and amounts in several currencies. `columns` holds the places of his columns. */
export function doubtIn({ names, rows }: Pick<Look, "names" | "rows">, columns: Readonly<Partial<Record<ShopField, number>>>): string | null {
  const cells = (place: number | undefined) => place === undefined ? [] : rows.map(row => (row[place] ?? "").trim()).filter(cell => cell !== "");
  const price = columns.unit_price === undefined ? "" : names[columns.unit_price].trim();
  // Amazon's `item-price` is the price times the quantity. With one piece in every row the two are the same.
  if ((/^item-price$/i.test(price) || /\b(revenue|sales|total|subtotal|amount)\b/i.test(price.replace(/[_-]+/g, " "))) && cells(columns.units).some(cell => !/^0*1([.,]0+)?$/.test(cell))) {
    return `The column "${price}" looks like the price of the whole row or order, not of one piece. Please add a column with the price of one piece to your file and choose that.`;
  }
  // A sum of the whole order stands in each of its rows, so with one piece in every row it is still counted once for each row.
  const plainPrice = price.replace(/[_-]+/g, " "), orders = cells(columns.order_id);
  if (/\b(revenue|sales|total|subtotal|amount)\b/i.test(plainPrice) && !/\b(line|lineitem|item|product|row|unit)\b/i.test(plainPrice) && new Set(orders).size < orders.length) {
    return `The column "${price}" looks like the price of a whole order, and your file has orders with several rows. Please add a column with the price of one piece to your file and choose that.`;
  }
  const several = [...cells(columns.description), ...cells(columns.sku)].find(cell => /^\d+\s*(\u00d7(?!\d)|x\s)[^]*[,;|]\s*\d+\s*(\u00d7(?!\d)|x\s)/i.test(cell));
  if (several !== undefined) return "This file has all products of an order in one cell. It needs one row for each product, with its own quantity and price. Your shop may have an export with one row per product.";
  for (const [place, name] of names.entries()) {
    if (/\bcurrency\b/i.test(name.replace(/[_-]+/g, " ")) && new Set(cells(place).map(cell => cell.toUpperCase())).size > 1) return `The column "${name}" holds more than one currency, so the prices cannot be added up. Please send one file for each currency.`;
  }
  return null;
}
/** One row of his as a sum, so that he can see whether the price is the price of one piece. The first with more than one piece says the most. */
export function exampleOf(rows: readonly (readonly string[])[], units: number, price: number, decimal: string): string | null {
  const plain = (cell: string) => { const digits = cell.replace(/[^\d.,]/g, "").replace(/^[.,]+|[.,]+$/g, ""); return Number(decimal === "comma" ? digits.replace(/\./g, "").replace(",", ".") : digits.replace(/,/g, "")); };
  const lines = rows.map(row => [plain(row[units] ?? ""), plain(row[price] ?? "")]).filter(([count, one]) => count > 0 && one > 0), line = lines.find(([count]) => count !== 1) ?? lines[0];
  return line ? `${line[0]} \u00d7 ${line[1].toFixed(2)} = ${(line[0] * line[1]).toFixed(2)}` : null;
}

/** What it shares with the rest comes in as values, because names from another file mean nothing in his browser. */
function start(fields: typeof SHOP_FIELDS, Refused: typeof ShopFileError, inputOf: typeof shopInput, lookIn: typeof lookAt, likely: typeof likelyColumns, doubt: typeof doubtIn, exampleFor: typeof exampleOf): void {
  const by = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const form = by<HTMLFormElement>("order"), button = by<HTMLButtonElement>("send"), says = by("says"), choice = by("choice"), sample = by("sample"), example = by("example"), price = by("price");
  // The address of his page is made here, so that the same press again finds the same order when an answer got lost.
  const page = [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, "0")).join("");
  let file = "", look: Look | null = null;
  const say = (words: string, bad = true) => { says.textContent = words; says.className = bad ? "bad" : "ok"; };
  const select = (field: ShopField) => by<HTMLSelectElement>(`c-${field}`);
  const show = () => {
    sample.replaceChildren(); example.textContent = "";
    if (!look) return;
    const used = fields.filter(field => select(field).value !== ""), line = (cells: string[], kind: "th" | "td") => {
      const row = document.createElement("tr"); for (const cell of cells) { const box = document.createElement(kind); box.textContent = cell; row.append(box); } sample.append(row); };
    if (!used.length) return;
    line(used.map(field => select(field).selectedOptions[0].text), "th");
    for (const row of look.rows.slice(0, 3)) if (row.some(cell => cell)) line(used.map(field => row[Number(select(field).value)] ?? ""), "td");
    const units = select("units").value, one = select("unit_price").value, sum = units && one ? exampleFor(look.rows, Number(units), Number(one), by<HTMLSelectElement>("decimal").value) : null;
    if (sum) example.textContent = `One of your rows adds up like this: ${sum}. If that is not what the row cost, the price column is not the price of one piece.`;
  };
  by<HTMLInputElement>("file").addEventListener("change", async event => {
    const chosen = (event.target as HTMLInputElement).files?.[0]; file = ""; look = null; choice.hidden = true; button.disabled = true; say("", false);
    if (!chosen) return show();
    if (chosen.size > 8_000_000) return say("The file is too large.");
    try { file = new TextDecoder("utf-8", { fatal: true }).decode(await chosen.arrayBuffer()); } catch { return say("This is not a CSV file in UTF-8. In your spreadsheet choose \"Save as\" and then \"CSV UTF-8\"."); }
    look = lookIn(file);
    if (look.names.length < 4) { look = null; return say("No header with at least four columns was found. The first line must hold the names of the columns."); }
    const named = likely(look.names);
    for (const field of fields) {
      const none = document.createElement("option"); none.value = ""; none.text = "not in my file";
      select(field).replaceChildren(none, ...look.names.map((name, i) => { const option = document.createElement("option"); option.value = String(i); option.text = name || `(column ${i + 1} without a name)`; option.selected = name === named[field]; return option; }));
    }
    choice.hidden = false; button.disabled = false; show();
  });
  choice.addEventListener("change", show);
  form.addEventListener("submit", async event => {
    event.preventDefault(); if (!look) return;
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value.trim(), columns: Partial<Record<ShopField, string>> = {}, places: Partial<Record<ShopField, number>> = {};
    for (const field of fields) if (select(field).value !== "") { places[field] = Number(select(field).value); columns[field] = look.names[places[field]!]; }
    const why = doubt(look, places); if (why) return say(why);
    let input: string;
    try {
      input = inputOf(file, { delimiter: look.delimiter, dates: value("dates") as ShopChoice["dates"], decimal: value("decimal") as ShopChoice["decimal"], currency: value("currency").toUpperCase() || null, columns });
    } catch (error) { return say(error instanceof Refused ? error.message : "This file cannot be read."); }
    button.disabled = true; say("Your file is being checked. This takes a few seconds.", false);
    try {
      const answer = await fetch("/order", { method: "POST", headers: { "content-type": "application/json" }, credentials: "omit", redirect: "error",
        body: JSON.stringify({ page, input, payer: value("payer").toLowerCase(), cents: Number(price.dataset.cents), agreed: (form.elements.namedItem("agreed") as HTMLInputElement).checked }) });
      const said = await answer.json() as { error?: string; cents?: number };
      if (answer.ok) return location.assign(`/o/${page}`);
      if (said.cents) { price.dataset.cents = String(said.cents); price.textContent = (said.cents / 100).toFixed(2); }
      say(said.error ?? "That did not work. Please try again.");
    } catch { say("No answer came back. Press the button again; you will not order twice."); }
    button.disabled = false;
  });
}

/** The whole script. Some loaders put `__name` around functions. */
export const FORM_SCRIPT = `"use strict";
const __name = value => value;
const SHOP_FIELDS = ${JSON.stringify(SHOP_FIELDS)};
class ShopFileError extends Error {}
${[shopInput, lookAt, likelyColumns, doubtIn, exampleOf, start].map(each => each.toString()).join("\n")}
start(SHOP_FIELDS, ShopFileError, shopInput, lookAt, likelyColumns, doubtIn, exampleOf);
`;
