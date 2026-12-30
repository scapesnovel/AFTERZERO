/** Order files as shops have them (O3, R56). The layout and every rule stand in HANDOFF.md §5, "O3 plan". The checker, shop-verify.ts, was written from that
 * plan by somebody who had not seen this file. Neither may be changed to agree with the other: the plan decides. */
import { cleanOrders, type Candidate } from "./cleanup.js";

/** The first word of the text this tool takes. No file of the older layout can start with it. */
export const SHOP_MARK = "afterzero-orders-2 ";
export const isShopInput = (text: string): boolean => text.startsWith(SHOP_MARK);
/** The one tool for this text. */
export const cleanerFor = (text: string): (text: string) => string => isShopInput(text) ? cleanShopOrders : cleanOrders;
/** How the cleaned file is read when it is cleaned once more: everything in it is already in one format. */
export const SHOP_AGAIN = `${SHOP_MARK}dates=unstated decimal=point currency=none\r\n`;
export const SHOP_FIELDS = ["order_id", "line_no", "order_date", "sku", "description", "units", "unit_price", "region"] as const;
export type ShopField = typeof SHOP_FIELDS[number];
/** What the customer says about his file. `columns` names his own header for each field he has. */
export interface ShopChoice {
  readonly delimiter: "," | ";" | "\t";
  readonly dates: "unstated" | "dmy" | "mdy";
  readonly decimal: "point" | "comma";
  readonly currency: string | null;
  readonly columns: Readonly<Partial<Record<ShopField, string>>>;
}
/** Why a file cannot be used, in words a customer can act on. It names rows and his own columns, never a value of his. */
export class ShopFileError extends Error {}

/** The customer's file and his choice as the one text the tool takes. What he did not name is left out here and goes nowhere. */
export function shopInput(file: string, choice: ShopChoice): string {
  const wrong = (why: string): never => { const error = new ShopFileError(why); throw error; };
  const order = SHOP_FIELDS;
  const { delimiter, dates, decimal, currency, columns } = choice;
  if (![",", ";", "\t"].includes(delimiter) || !["unstated", "dmy", "mdy"].includes(dates) || !["point", "comma"].includes(decimal) ||
      !(currency === null || /^[A-Z]{3}$/.test(currency)) || Object.keys(columns).some(name => !order.includes(name as ShopField))) wrong("The choice is not complete.");
  if (file.length > 8_000_000) wrong("The file is too large.");
  let at = file.charCodeAt(0) === 0xfeff ? 1 : 0;
  const rows: string[][] = [];
  while (at < file.length) {
    const row: string[] = [];
    for (;;) {
      let cell = "";
      if (file[at] === '"') {
        for (at++; ; at++) {
          const end = file.indexOf('"', at);
          if (end < 0) wrong(`Row ${rows.length}: a quote is opened and not closed.`);
          cell += file.slice(at, end); at = end + 1;
          if (file[at] !== '"') break;
          cell += '"';
        }
        if (at < file.length && file[at] !== delimiter && file[at] !== "\n" && !file.startsWith("\r\n", at)) wrong(`Row ${rows.length}: there is text behind a closing quote.`);
      } else {
        const start = at;
        while (at < file.length && file[at] !== delimiter && file[at] !== "\n") at++;
        cell = file.slice(start, at);
        if (file[at] !== delimiter && cell.endsWith("\r")) { cell = cell.slice(0, -1); at = file[at] === "\n" ? at - 1 : at; }
      }
      row.push(cell);
      if (file[at] !== delimiter) break;
      at++;
    }
    if (file[at] === "\r") at++;
    if (file[at] === "\n") at++;
    rows.push(row);
    if (rows.length > 20_000) wrong("The file has too many rows.");
  }
  const empty = (row: string[]) => row.every(cell => !cell.trim());
  while (rows.length && empty(rows[rows.length - 1])) rows.pop();
  const names = (rows.shift() ?? []).map(name => name.trim()), used = order.filter(name => columns[name] !== undefined);
  if (["order_id", "order_date", "units", "unit_price"].some(name => !used.includes(name as ShopField)) || !(used.includes("sku") || used.includes("description"))) {
    wrong("It needs a column each for the order number, the date, the units, the price, and the product code or the description.");
  }
  const places = used.map(name => {
    const own = columns[name]!.trim(), place = names.indexOf(own);
    if (place < 0) wrong(`There is no column "${own}".`);
    if (names.indexOf(own, place + 1) >= 0) wrong(`There are two columns "${own}".`);
    return place;
  });
  if (new Set(places).size !== places.length) wrong("One column is named for two things.");
  if (!rows.length) wrong("There is no row below the header.");
  if (rows.length > 1000) wrong(`It has ${rows.length} rows. At most 1,000 fit.`);
  const write = (cells: string[]) => cells.map(cell => /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join(",") + "\r\n";
  const lines = rows.map((row, i) => {
    if (row.length !== names.length && !empty(row)) wrong(`Row ${i + 1} has ${row.length} cells, the header has ${names.length}.`);
    return write(places.map(place => row[place] ?? ""));
  });
  return `afterzero-orders-2 dates=${dates} decimal=${decimal} currency=${currency ?? "none"}\r\n` + write(used) + lines.join("");
}

/** Pure, self-contained stage. No imports or closures: the runner ships this function only. `again`: it cleans its own result, to see that it stays the same. */
export function cleanShopOrders(text: string, again?: true): string {
  function reject(): never { throw new Error("Invalid order file."); }
  function bytes(value: string): number {
    let sum = 0;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      sum += code < 0x80 ? 1 : code < 0x800 || (code >= 0xd800 && code < 0xe000) ? 2 : 3;
    }
    return sum;
  }
  if (bytes(text) > 163_840) reject();
  const settings = /^afterzero-orders-2 dates=(unstated|dmy|mdy) decimal=(point|comma) currency=(none|[A-Z]{3})\r?\n/.exec(text);
  if (!settings) return reject();
  const [, dates, decimal, currency] = settings;
  const all = ["order_id", "line_no", "order_date", "sku", "description", "units", "unit_price", "region"];

  // Rows first. Never guess where a broken one ends.
  const rows: string[][] = [];
  let i = settings[0].length, width = all.length;
  while (i < text.length) {
    if (rows.length > 1000) reject();
    const cells: string[] = [];
    for (;;) {
      if (cells.length === width) reject();
      let value = "";
      if (text[i] === '"') {
        for (i++; ;) {
          if (i >= text.length || value.length > 4000) reject();
          const char = text[i++];
          if (char === '"') {
            if (text[i] !== '"') break;
            i++;
          }
          value += char;
        }
      } else {
        while (i < text.length && !",\r\n".includes(text[i])) {
          if (text[i] === '"') reject();
          value += text[i++];
        }
      }
      if (value.length > 4000 || [...value].length > 2000) reject(); // Characters, not halves of them.
      cells.push(value);
      if (text[i] !== ",") break;
      i++;
    }
    if (rows.length && cells.length !== width) reject();
    if (!rows.length) width = cells.length;
    if (i < text.length) {
      if (text[i] === "\r") i++;
      if (text[i++] !== "\n") reject();
    }
    rows.push(cells);
  }
  const names = rows.shift() ?? [];
  if (!rows.length || names.join() !== all.filter(name => names.includes(name)).join() ||
      !["order_id", "order_date", "units", "unit_price"].every(name => names.includes(name)) ||
      !(names.includes("sku") || names.includes("description"))) reject();

  const signs = "=+@\\-\uff1d\uff0b\uff0d\uff20";
  const starts = new RegExp(`^[${signs}]|[,;|]\\s*[${signs}]`, "u"), split = new RegExp(`([,;|]\\s*)(?=[${signs}])`, "gu");
  const tidy = (raw: string) => raw.normalize("NFC").replace(/\s+/g, " ").trim();
  const hidden = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u, joined = /[\p{Cc}\p{Co}\p{Cs}]|(?![\u200c\u200d])\p{Cf}/u;
  const long = (value: string) => [...value].length;
  // A capital can join a mark behind it that the small letter could not: i with a dot above.
  const capitals = (value: string) => value.replace(/[a-z]/g, letter => letter.toUpperCase()).normalize("NFC");

  const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  function day(value: string): string | null {
    const time = /(?:T|,? )(?:(?:0?[1-9]|1[0-2]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)? ?[AP]M|(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)(?: ?(?:Z|UTC|GMT|[+-](?:[01]\d|2[0-3]):?[0-5]\d))?$/i.exec(value);
    const only = time ? value.slice(0, time.index) : value;
    let year = 0, month = 0, date = 0;
    const plain = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(only), numbers = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/.exec(only);
    const first = /^(\d{1,2})(?:st|nd|rd|th)?([ -])([a-z]+)\2(\d{4})$/i.exec(only), second = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/i.exec(only);
    const named = (word: string) => word.toLowerCase() === "sept" ? 9 : months.findIndex(name => name === word.toLowerCase() || name.slice(0, 3) === word.toLowerCase()) + 1;
    if (plain) [year, month, date] = [Number(plain[1]), Number(plain[3]), Number(plain[4])];
    else if (numbers && dates !== "unstated") {
      const [a, b] = [Number(numbers[1]), Number(numbers[3])];
      [year, month, date] = dates === "dmy" ? [Number(numbers[4]), b, a] : [Number(numbers[4]), a, b];
    } else if (first) [year, month, date] = [Number(first[4]), named(first[3]), Number(first[1])];
    else if (second) [year, month, date] = [Number(second[3]), named(second[1]), Number(second[2])];
    if (year < 1900 || year > 2199 || month < 1 || month > 12 || date < 1) return null;
    const written = `${year}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`, real = new Date(written + "T00:00:00Z");
    return Number.isFinite(real.getTime()) && real.toISOString().startsWith(written) ? written : null;
  }

  const front: Record<string, string[]> = {
    USD: ["US$", "$"], CAD: ["CA$", "C$", "$"], AUD: ["AU$", "A$", "$"], NZD: ["NZ$", "$"], EUR: ["€"], GBP: ["£"], KES: ["KSH.", "KSH", "SH"], UGX: ["USH"],
    TZS: ["TSH"], NGN: ["₦"], GHS: ["GH₵", "₵"], INR: ["₹", "RS.", "RS"], ZAR: ["R"], JPY: ["¥"],
  };
  function price(value: string): string | null {
    let amount = value;
    if (currency !== "none") {
      const marks = [currency, ...(front[currency] ?? [])], tail = ["KES", "UGX", "TZS"].includes(currency) ? ["/-", "/=", ...marks] : marks, upper = capitals(value);
      const before = marks.find(mark => upper.startsWith(mark)), after = tail.find(mark => upper.endsWith(mark));
      if (before) amount = amount.slice(before.length).trim();
      if (after && (!before || after.startsWith("/"))) amount = amount.slice(0, -after.length).trim(); // KSh 1,200/-
    }
    const m = (decimal === "point" ? /^(0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:,\d{3}){1,2}|[1-9]\d{0,2}(?: \d{3}){1,2})(?:\.(\d{1,2})0*)?$/
      : /^(0|[1-9]\d{0,8}|[1-9]\d{0,2}(?:\.\d{3}){1,2}|[1-9]\d{0,2}(?: \d{3}){1,2})(?:,(\d{1,2})0*)?$/).exec(amount);
    return m ? m[1].replace(/[., ]/g, "") + "." + (m[2] ?? "").padEnd(2, "0") : null;
  }
  function whole(value: string, tail: boolean): string | null {
    const m = (!tail ? /^0*([1-9]\d{0,3})$/ : decimal === "point" ? /^0*([1-9]\d{0,3})(?:\.0+)?$/ : /^0*([1-9]\d{0,3})(?:,0+)?$/).exec(value);
    return m && m[1];
  }
  /** Null: unreadable. Empty cells are settled by the caller. */
  function read(name: string, value: string): string | null {
    if ((name === "description" || name === "region" ? joined : hidden).test(value)) return null;
    switch (name) {
      case "order_id": return /^#?[\p{L}\p{N}][\p{L}\p{M}\p{N} ._/#-]*$/u.test(value) && /\d/.test(value) && long(value) <= 40 ? capitals(value) : null;
      case "line_no": return whole(value, false);
      case "order_date": return day(value);
      case "sku": return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._/#:()&+,'-]*$/u.test(value) && long(value) <= 64 && !starts.test(value) ? capitals(value) : null;
      case "units": return whole(value, true);
      case "unit_price": return price(value);
      default: return value && long(value) <= (name === "region" ? 80 : 200) && !starts.test(value) ? value : null;
    }
  }
  const at = (name: string) => names.indexOf(name);
  const bare = (order: string) => order.replace(/^#/, "");
  const same = (name: string, value: string) => name === "order_id" ? bare(value) : name === "description" || name === "region" ? value.toLowerCase() : value;

  const read1 = rows.map(raw => {
    const tidied = raw.map(tidy);
    return { raw, tidied, values: tidied.map((value, j): string | null => value ? read(names[j], value) : null) };
  });
  // What an order says once on its first row belongs to all its rows, unless it says two things.
  const said = new Map<string, string | null>();
  for (const { values } of read1) for (const name of ["order_date", "region"]) {
    const value = at(name) < 0 ? null : values[at(name)], order = values[0];
    if (!value || !order) continue;
    const key = name + ":" + bare(order), known = said.get(key);
    said.set(key, known === undefined ? value : known !== null && same(name, known) === same(name, value) ? known : null);
  }
  const read2 = read1.map(({ raw, tidied, values }, index) => {
    const filled = values.map((value, j) => {
      if (tidied[j]) return value;
      const name = names[j], other = name === "sku" ? "description" : name === "description" ? "sku" : "";
      if (other) return at(other) >= 0 && values[at(other)] ? "" : null;
      if (name !== "order_date" && name !== "region") return null;
      const known = values[0] ? said.get(name + ":" + bare(values[0])) : undefined;
      return known !== undefined ? known : name === "region" ? "" : null;
    });
    const order = filled[0], line = at("line_no") < 0 ? undefined : filled[at("line_no")], sku = at("sku") < 0 ? "" : filled[at("sku")], title = at("description") < 0 ? "" : filled[at("description")];
    const item = line !== undefined ? line && "line:" + line : sku === null ? null : sku ? "sku:" + sku : title && "name:" + title.toLowerCase();
    return { ordinal: index + 1, raw, tidied, values: filled, key: order && item ? bare(order) + ":" + item : "",
      changed: names.filter((_, j) => filled[j] !== null && raw[j] !== filled[j]).join("|") };
  });
  const groups = new Map<string, typeof read2>();
  for (const row of read2) {
    const name = row.key || `\n${row.ordinal}`, members = groups.get(name);
    if (members) members.push(row); else groups.set(name, [row]);
  }

  const record = (cells: (number | string)[]) => cells.map(v => /[",\r\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v).join(",") + "\r\n";
  function shown(name: string, value: string): string {
    if (!value) return "(blank)";
    let text = value.replace(name === "description" || name === "region" ? new RegExp(joined, "gu") : new RegExp(hidden, "gu"), "\ufffd");
    if (long(text) > 200) text = [...text].slice(0, 200).join("") + "…";
    text = text.replace(split, "$1'");
    return name === "order_date" && dates === "unstated" && /^\d{1,2}([-/.])\d{1,2}\1\d{4}(?:$|T|,? )/.test(value) ? text + " [day or month first?]" : text;
  }
  const mapHeader = "source_record,key,outcome,clean_record,kept_source,group_first,group_size,changed_fields,reason";
  const cleaned = [record(names)], accounting = [mapHeader + "\r\n"];
  const queues: Record<"conflict" | "invalid" | "duplicate", string[]> = { conflict: [], invalid: [], duplicate: [] };
  let cents = 0;
  for (const group of groups.values()) {
    const first = group[0], bad = group.some(row => row.values.includes(null));
    const disputed = names.map((_, j) => j).filter(j => group.some(row => row.values[j] === null || first.values[j] === null ||
      same(names[j], row.values[j]!) !== same(names[j], first.values[j]!)));
    const usable = !disputed.length, target = usable ? cleaned.length : "";
    if (usable) {
      cleaned.push(record(first.values as string[]));
      cents += Number(first.values[at("units")]) * Number(first.values[at("unit_price")]!.replace(".", ""));
      if (!Number.isSafeInteger(cents)) reject();
    }
    for (const row of group) {
      const outcome = usable ? (first === row ? "kept" : "duplicate") : group.length === 1 ? "invalid" : "conflict";
      const reason = outcome === "kept" ? (group.length > 1 ? "first_agreement" : "unique")
        : outcome === "duplicate" ? (row.raw.every((v, j) => v === first.raw[j]) ? "same_fields" : "same_after_normalization")
        : outcome === "invalid" ? "invalid_fields" : bad ? "invalid_member" : "value_disagreement";
      const mapping = [row.ordinal, row.key, outcome, target, usable ? first.ordinal : "", first.ordinal, group.length, row.changed, reason];
      accounting[row.ordinal] = record(mapping);
      if (outcome === "kept") continue;
      const action = outcome === "duplicate" ? (at("line_no") < 0 ? "See kept source; no line numbers, so check the order did not hold it twice" : "See kept source")
        : outcome === "conflict" ? "Reconcile whole group before release" : "Correct source and revalidate";
      queues[outcome].push(record([...mapping, disputed.map(j => names[j]).join("|"), disputed.map(j => `${names[j]}: ${shown(names[j], row.tidied[j])}`).join("; "), action]));
    }
  }
  const made = {
    cleaned: cleaned.join(""), accounting: accounting.join(""),
    exceptions: mapHeader + ",review_fields,source_values,next_step\r\n" + queues.conflict.join("") + queues.invalid.join("") + queues.duplicate.join(""),
  } satisfies Candidate;
  if (Object.values(made).some(file => bytes(file) > 200_000)) reject();
  // The registry keeps the file and these three as one JSON text of at most 1 MiB, and quotes grow in it.
  if (bytes(JSON.stringify([text, made])) > 1_000_000) reject();
  // The check cleans the result once more. A file that would fail there is refused here, before anybody takes the job.
  if (!again && cleaned.length > 1) {
    const second = cleanShopOrders("afterzero-orders-2 dates=unstated decimal=point currency=none\r\n" + made.cleaned, true);
    if (JSON.parse(second).cleaned !== made.cleaned) reject();
  }
  return JSON.stringify(made);
}
