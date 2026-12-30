/**
 * Independent O3 checker, derived from HANDOFF's O3 plan and the legacy artifact
 * contract, not from shop-orders.ts. This one function is shipped by runStage.
 */
export function auditShopOrders(input: string): string {
  function insist(ok: unknown): asserts ok {
    if (!ok) throw new Error("Shop CSV reconciliation failed.");
  }
  const packet: unknown = JSON.parse(input);
  insist(packet && typeof packet === "object" && !Array.isArray(packet));
  const { source, files, second } = packet as {
    source: string; files: Record<string, string>; second: string;
  };
  insist(typeof source === "string" && files && typeof files === "object" &&
    !Array.isArray(files) && Object.keys(files).sort().join(",") === "accounting,cleaned,exceptions");
  insist(Object.values(files).every(v => typeof v === "string") && second === files.cleaned);
  function bytes(text: string): number {
    let total = 0;
    for (const c of text) {
      const n = c.codePointAt(0)!;
      total += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    }
    return total;
  }
  insist(bytes(source) <= 163840 && !source.endsWith("\r")); // Inside quotes a lone CR is white space; the grammar below refuses any other.
  const firstLF = source.indexOf("\n");
  insist(firstLF >= 0);
  const settings = /^afterzero-orders-2 dates=(unstated|dmy|mdy) decimal=(point|comma) currency=(none|[A-Z]{3})$/
    .exec(source.slice(0, firstLF).replace(/\r$/, ""));
  insist(settings);
  const [, dateOrder, decimal, currency] = settings;
  const all = ["order_id", "line_no", "order_date", "sku", "description", "units", "unit_price", "region"];
  const mapNames = ["source_record", "key", "outcome", "clean_record", "kept_source", "group_first",
    "group_size", "changed_fields", "reason"];
  // A sticky whole-cell grammar is deliberately separate from a character-scanning producer.
  const payload = source.slice(firstLF + 1);
  const text = payload.endsWith("\n") ? payload : payload + "\n";
  const token = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r?\n)/y;
  const table: string[][] = [];
  let line: string[] = [];
  while (token.lastIndex < text.length) {
    const match = token.exec(text);
    insist(match);
    const value = match[1] === undefined ? match[2] : match[1].replace(/""/g, '"');
    insist(Array.from(value).length <= 2000);
    line.push(value);
    insist(line.length <= 8);
    if (match[3] !== ",") {
      table.push(line);
      insist(table.length <= 1001);
      line = [];
    }
  }
  const fields = table.shift()!;
  insist(fields && fields.length >= 5 && table.length >= 1);
  insist(fields.join(",") === all.filter(f => fields.includes(f)).join(","));
  insist(["order_id", "order_date", "units", "unit_price"].every(f => fields.includes(f)) &&
    (fields.includes("sku") || fields.includes("description")));
  insist(table.every(row => row.length === fields.length));
  const hasLine = fields.includes("line_no");
  const position = (name: string) => fields.indexOf(name);
  const forbidden = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u;
  const unsafe = /(?:^|[,;|])\s*[=+\-@＝＋－＠]/u;
  const foldSpace = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();
  const asciiUpper = (s: string) => s.replace(/[a-z]/g, c => c.toUpperCase()).normalize("NFC");
  const size = (s: string) => Array.from(s).length;
  function readable(text: string, name: string): boolean {
    const allowedJoiners = name === "description" || name === "region";
    return !Array.from(text).some(c => forbidden.test(c) &&
      !(allowedJoiners && (c === "\u200c" || c === "\u200d")));
  }
  function calendar(text: string): string {
    // Validate any time before dropping it. The optional AM/PM and zone are not
    // requirements: ordinary 24-hour local times are allowed too.
    const time = /(?:T|, | )(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?: ?(AM|PM))?(?: ?(Z|UTC|GMT|[+-]\d{2}:?\d{2}))?$/i.exec(text);
    if (time) {
      const hour = Number(time[1]), minute = Number(time[2]), second = Number(time[3] ?? "0");
      if (minute > 59 || second > 59 || (time[5] ? hour < 1 || hour > 12 : hour > 23)) return "";
      const zone = time[6] ?? "";
      if (/^[+-]/.test(zone)) {
        const digits = zone.replace(/\D/g, "");
        if (Number(digits.slice(0, 2)) > 23 || Number(digits.slice(2)) > 59) return "";
      }
      text = text.slice(0, time.index);
    }
    let y = 0, m = 0, d = 0;
    let found = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(text);
    if (found) {
      y = Number(found[1]); m = Number(found[3]); d = Number(found[4]);
    } else {
      found = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/.exec(text);
      if (found) {
        if (dateOrder === "unstated") return "";
        y = Number(found[4]);
        m = Number(found[dateOrder === "dmy" ? 3 : 1]);
        d = Number(found[dateOrder === "dmy" ? 1 : 3]);
      } else {
        const months = ["january", "february", "march", "april", "may", "june",
          "july", "august", "september", "october", "november", "december"];
        const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?([ -])([a-z]+)\2(\d{4})$/i.exec(text);
        const monthFirst = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? )(\d{4})$/i.exec(text);
        let month = "";
        if (dayFirst) {
          d = Number(dayFirst[1]); month = dayFirst[3].toLowerCase(); y = Number(dayFirst[4]);
        } else if (monthFirst) {
          month = monthFirst[1].toLowerCase(); d = Number(monthFirst[2]); y = Number(monthFirst[3]);
        } else return "";
        m = months.findIndex(name => month === name || month === name.slice(0, 3) ||
          (name === "september" && month === "sept")) + 1;
      }
    }
    const leap = y % 400 === 0 || (y % 4 === 0 && y % 100 !== 0);
    const days = [0, 31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (y < 1900 || y > 2199 || m < 1 || m > 12 || d < 1 || d > days[m]) return "";
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  function money(text: string): string {
    if (currency !== "none") {
      const marks: Record<string, string[]> = {
        USD: ["$", "US$"], CAD: ["$", "C$", "CA$"], AUD: ["$", "A$", "AU$"],
        NZD: ["$", "NZ$"], EUR: ["€"], GBP: ["£"], KES: ["KSh", "KSh.", "Sh", "/-", "/="],
        UGX: ["USh", "/-", "/="], TZS: ["TSh", "/-", "/="], NGN: ["₦"], GHS: ["₵", "GH₵"],
        INR: ["₹", "Rs", "Rs."], ZAR: ["R"], JPY: ["¥"],
      };
      const choices = [currency, ...(marks[currency] ?? [])].sort((a, b) => b.length - a.length);
      const upper = asciiUpper(text);
      for (const mark of choices) {
        const match = asciiUpper(mark);
        if (mark !== "/-" && mark !== "/=" && upper.startsWith(match)) {
          text = text.slice(mark.length).trim();
          // The plan was made clearer after this file was written: a mark in front may meet the sign behind, as in "KSh 1,200/-".
          if (["KES", "UGX", "TZS"].includes(currency) && /\/[-=]$/.test(text)) text = text.slice(0, -2).trim();
          break;
        }
        if (upper.endsWith(match)) {
          text = text.slice(0, -mark.length).trim(); break;
        }
      }
    }
    const separator = decimal === "point" ? "." : ",";
    const group = decimal === "point" ? "," : ".";
    const pieces = text.split(separator);
    if (pieces.length > 2) return "";
    const [whole, fraction = ""] = pieces;
    if (pieces.length === 2 && !/^\d{1,2}0*$/.test(fraction)) return "";
    let digits: string;
    if (/^(0|[1-9]\d*)$/.test(whole)) digits = whole;
    else {
      const groups = whole.split(whole.includes(group) ? group : " ");
      if (groups.length < 2 || !/^[1-9]\d{0,2}$/.test(groups[0]) ||
        groups.slice(1).some(g => !/^\d{3}$/.test(g))) return "";
      digits = groups.join("");
    }
    if (digits.length > 9) return "";
    return digits + "." + (fraction + "00").slice(0, 2);
  }
  function integer(text: string, units: boolean): string {
    if (units) {
      const expression = decimal === "point" ? /^(\d+)(?:\.0+)?$/ : /^(\d+)(?:,0+)?$/;
      const match = expression.exec(text);
      if (!match) return "";
      text = match[1];
    } else if (!/^\d+$/.test(text)) return "";
    const number = Number(text);
    return number >= 1 && number <= 9999 ? String(number) : "";
  }
  type Row = {
    raw: string[]; text: string[]; cells: string[]; valid: boolean[];
    ordinal: number; order: string; key: string;
  };
  const rows: Row[] = table.map((raw, i) => {
    const text = raw.map(foldSpace);
    const cells: string[] = [], valid: boolean[] = [];
    for (let j = 0; j < fields.length; j++) {
      const name = fields[j], s = text[j];
      let value = "";
      if (readable(s, name)) {
        switch (name) {
          case "order_id":
            if (size(s) <= 40 && /^#?[\p{L}\p{N}][\p{L}\p{M}\p{N} ._/#-]*$/u.test(s) && /[0-9]/.test(s))
              value = asciiUpper(s);
            break;
          case "line_no": value = integer(s, false); break;
          case "order_date": value = calendar(s); break;
          case "sku":
            if (size(s) <= 64 && /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._/#:()&+,'-]*$/u.test(s) && !unsafe.test(s))
              value = asciiUpper(s);
            break;
          case "description": if (size(s) <= 200 && !unsafe.test(s)) value = s; break;
          case "units": value = integer(s, true); break;
          case "unit_price": value = money(s); break;
          case "region": if (size(s) <= 80 && !unsafe.test(s)) value = s; break;
        }
      }
      cells.push(value); valid.push(value !== "");
    }
    // Empty item identifiers are allowed only in the presence of the other readable one.
    for (const [name, other] of [["sku", "description"], ["description", "sku"]]) {
      const j = position(name), k = position(other);
      if (j >= 0 && text[j] === "" && k >= 0 && valid[k]) valid[j] = true;
    }
    const id = position("order_id");
    return { raw, text, cells, valid, ordinal: i + 1,
      order: valid[id] ? cells[id].replace(/^#/, "") : "", key: "" };
  });
  // Inheritance is by order, not by item key, and considers readable values only.
  const orderRows = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.order) continue;
    const members = orderRows.get(row.order) ?? [];
    members.push(row); orderRows.set(row.order, members);
  }
  for (const name of ["order_date", "region"]) {
    const j = position(name);
    if (j < 0) continue;
    for (const row of rows) {
      if (row.text[j] !== "") continue;
      const choices = (orderRows.get(row.order) ?? []).filter(r => r.valid[j] && r.cells[j] !== "");
      if (choices.length && choices.every(r => r.cells[j].toLowerCase() === choices[0].cells[j].toLowerCase())) {
        row.cells[j] = choices[0].cells[j]; row.valid[j] = true;
      } else if (!choices.length && name === "region") {
        row.cells[j] = ""; row.valid[j] = true;
      }
    }
  }
  for (const row of rows) {
    if (!row.order) continue;
    if (hasLine) {
      const j = position("line_no");
      if (row.valid[j]) row.key = row.order + ":line:" + row.cells[j];
    } else {
      const sku = position("sku"), description = position("description");
      if (sku >= 0 && !row.valid[sku]) continue;
      if (sku >= 0 && row.cells[sku]) row.key = row.order + ":sku:" + row.cells[sku];
      else if (description >= 0 && row.valid[description] && row.cells[description])
        row.key = row.order + ":name:" + row.cells[description].toLowerCase();
    }
  }
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = row.key || `unkeyed:${row.ordinal}`;
    const members = groups.get(key) ?? [];
    members.push(row); groups.set(key, members);
  }
  function agree(row: Row, j: number): string {
    const name = fields[j], value = row.cells[j];
    return name === "order_id" ? value.replace(/^#/, "") :
      name === "description" || name === "region" ? value.toLowerCase() : value;
  }
  function record(values: (string | number)[]): string {
    return values.map(value => {
      const s = String(value);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(",") + "\r\n";
  }
  function detail(row: Row, j: number): string {
    let s = row.text[j];
    s = Array.from(s).map(c => readable(c, fields[j]) ? c : "�").join("");
    if (size(s) > 200) s = Array.from(s).slice(0, 200).join("") + "…";
    s = s.replace(/([,;|])(\s*)([=+\-@＝＋－＠])/gu, "$1$2'$3");
    if (fields[j] === "order_date" && dateOrder === "unstated" &&
      /^\d{1,2}([/.-])\d{1,2}\1\d{4}(?:$|T| |, )/.test(row.text[j]))
      s += " [day or month first?]";
    return `${fields[j]}: ${s || "(blank)"}`;
  }
  const totals = {
    records: rows.length, kept: 0, duplicates: 0, identical: 0, normalizedRepeats: 0,
    conflictKeys: 0, conflicts: 0, invalid: 0, units: 0, valueCents: 0, orders: 0,
    normalizedLines: 0, normalizedFields: {} as Record<string, number>,
    conflictFields: {} as Record<string, number>, invalidFields: {} as Record<string, number>,
  };
  const count = (stats: Record<string, number>, name: string) => { stats[name] = (stats[name] ?? 0) + 1; };
  const cleaned = [record(fields)];
  const accounting: string[] = [record(mapNames)];
  const queues: Record<string, string[]> = { conflict: [], invalid: [], duplicate: [] };
  const keptOrders = new Set<string>();
  let valueCents = 0n;
  for (const members of groups.values()) {
    const first = members[0];
    const problems = fields.map((_, j) => j).filter(j =>
      members.some(row => !row.valid[j] || agree(row, j) !== agree(first, j)));
    const bad = members.some(row => row.valid.includes(false));
    const usable = problems.length === 0;
    const target = usable ? cleaned.length : "";
    if (usable) {
      insist(first.key);
      cleaned.push(record(first.cells)); totals.kept++; keptOrders.add(first.order);
      const units = Number(first.cells[position("units")]);
      totals.units += units;
      valueCents += BigInt(units) * BigInt(first.cells[position("unit_price")].replace(".", ""));
    } else if (members.length > 1) {
      totals.conflictKeys++;
      problems.forEach(j => count(totals.conflictFields, fields[j]));
    }
    for (const row of members) {
      const changes = fields.filter((_, j) => row.valid[j] && row.cells[j] !== row.raw[j]);
      const outcome = usable ? row === first ? "kept" : "duplicate" :
        members.length === 1 ? "invalid" : "conflict";
      const identical = JSON.stringify(row.raw) === JSON.stringify(first.raw);
      const reason = outcome === "kept" ? members.length > 1 ? "first_agreement" : "unique" :
        outcome === "duplicate" ? identical ? "same_fields" : "same_after_normalization" :
          outcome === "invalid" ? "invalid_fields" : bad ? "invalid_member" : "value_disagreement";
      const mapping = [row.ordinal, row.key, outcome, target, usable ? first.ordinal : "",
        first.ordinal, members.length, changes.join("|"), reason];
      accounting[row.ordinal] = record(mapping);
      if (outcome === "kept") {
        if (changes.length) totals.normalizedLines++;
        changes.forEach(name => count(totals.normalizedFields, name));
      } else {
        if (outcome === "duplicate") {
          totals.duplicates++;
          if (identical) totals.identical++; else totals.normalizedRepeats++;
        } else if (outcome === "conflict") totals.conflicts++;
        else {
          totals.invalid++;
          problems.forEach(j => count(totals.invalidFields, fields[j]));
        }
        const action = outcome === "duplicate" ? hasLine ? "See kept source" :
          "See kept source; no line numbers, so check the order did not hold it twice" :
          outcome === "conflict" ? "Reconcile whole group before release" : "Correct source and revalidate";
        queues[outcome].push(record(mapping.concat(
          problems.map(j => fields[j]).join("|"), problems.map(j => detail(row, j)).join("; "), action)));
      }
    }
  }
  insist(valueCents <= BigInt(Number.MAX_SAFE_INTEGER));
  totals.valueCents = Number(valueCents); totals.orders = keptOrders.size;
  const expected: Record<string, string> = {
    cleaned: cleaned.join(""), accounting: accounting.join(""),
    exceptions: record(mapNames.concat("review_fields", "source_values", "next_step")) +
      queues.conflict.join("") + queues.invalid.join("") + queues.duplicate.join(""),
  };
  for (const name of Object.keys(expected)) {
    insist(bytes(expected[name]) <= 200000 && files[name] === expected[name]);
  }
  const firstLine = "afterzero-orders-2 dates=unstated decimal=point currency=none\r\n";
  insist(totals.kept === 0 || bytes(firstLine + files.cleaned) <= 163840); // It has to go through the tool once more.
  return JSON.stringify(totals);
}
