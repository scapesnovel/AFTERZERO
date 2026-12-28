/** Pure, self-contained stage. No imports or closures: the runner ships this function only. */
export interface Candidate {
  cleaned: string;
  exceptions: string;
  accounting: string;
}

/** Parse the entire bounded batch first. Never guess where a malformed row ends. */
export function cleanOrders(csv: string): string {
  const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region";
  const names = header.split(",");
  function reject(): never { throw new Error("Invalid order CSV."); }
  if (csv.length > 163_840 || /[^ -~\r\n]|\r(?!\n)/.test(csv) ||
      !(csv.startsWith(header + "\r\n") || csv.startsWith(header + "\n"))) reject();
  const rows: string[][] = [];
  let i = csv.indexOf("\n") + 1;
  while (i < csv.length) {
    if (rows.length >= 1000) reject();
    const fields: string[] = [];
    for (;;) {
      if (fields.length === names.length) reject();
      let value = "";
      if (csv[i] === '"') {
        i++;
        for (;;) {
          if (i >= csv.length || value.length > 128) reject();
          const char = csv[i++];
          if (char === '"') {
            if (csv[i] !== '"') break;
            i++;
          }
          value += char;
        }
      } else {
        while (i < csv.length && !",\r\n".includes(csv[i])) {
          if (csv[i] === '"' || value.length >= 128) reject();
          value += csv[i++];
        }
      }
      fields.push(value);
      if (csv[i] !== ",") break;
      i++;
    }
    if (fields.length !== names.length) reject();
    if (i < csv.length) {
      if (csv[i] === "\r") i++;
      if (csv[i++] !== "\n") reject();
    }
    rows.push(fields);
  }
  if (!rows.length) reject();

  function date(text: string): string {
    const named = /^(\d{1,2}) ([A-Za-z]{3}) ([1-9]\d{3})$/.exec(text);
    if (named) {
      const month = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ").indexOf(named[2].toUpperCase()) + 1;
      text = `${named[3]}-${String(month).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
    }
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(text)) return "";
    const day = new Date(text + "T00:00:00Z");
    return Number.isFinite(day.getTime()) && day.toISOString().startsWith(text) ? text : "";
  }

  function price(text: string): string {
    const m = /^(?:USD |\$)?(0|[1-9]\d{0,5}|[1-9]\d{0,2},\d{3})(?:\.(\d{1,2}))?$/.exec(text);
    return m ? m[1].replace(",", "") + "." + (m[2] ?? "").padEnd(2, "0") : "";
  }

  function integer(text: string, digits: number): string {
    return text.length <= digits && /^\d+$/.test(text) && Number(text) > 0 ? String(Number(text)) : "";
  }

  function normalize(raw: string[], index: number) {
    const [order, line, day, sku, description, units, dollars, region] = raw.map(v => v.trim());
    const title = description.replace(/[ \r\n]+/g, " ");
    const zone = region.slice(0, 1).toUpperCase() + region.slice(1).toLowerCase();
    const values = [
      /^ORD-\d{6}$/i.test(order) && order.slice(4) !== "000000" ? order.toUpperCase() : "",
      integer(line, 4), date(day), /^[A-Z]{3}-\d{3}$/i.test(sku) ? sku.toUpperCase() : "",
      /^[a-zA-Z][a-zA-Z0-9 ,."'&()/-]{0,79}$/.test(title) ? title : "",
      integer(units, 3), price(dollars), ["North", "South", "East", "West"].includes(zone) ? zone : "",
    ];
    const key = values[0] && values[1] ? values[0] + ":" + values[1] : "";
    const changed = names.filter((_, j) => values[j] && raw[j] !== values[j]).join("|");
    return { ordinal: index + 1, raw, values, key, changed };
  }
  type Row = ReturnType<typeof normalize>;
  const groups = new Map<string, Row[]>();
  for (const row of rows.map(normalize)) {
    const group = row.key || `unkeyed:${row.ordinal}`;
    const members = groups.get(group) ?? [];
    members.push(row);
    groups.set(group, members);
  }

  function record(cells: (number | string)[]): string {
    return cells.map(v => /[",\r\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v).join(",") + "\r\n";
  }
  const mapHeader = "source_record,key,outcome,clean_record,kept_source,group_first,group_size,changed_fields,reason";
  const cleaned = [header + "\r\n"];
  const accounting = [mapHeader + "\r\n"];
  const queues: Record<"conflict" | "invalid" | "duplicate", string[]> = { conflict: [], invalid: [], duplicate: [] };
  for (const group of groups.values()) {
    const first = group[0];
    const bad = group.some(row => row.values.includes(""));
    const disputed = names.map((_, j) => j).filter(j => group.some(row =>
      !row.values[j] || row.values[j] !== first.values[j]));
    const usable = disputed.length === 0;
    const target = usable ? cleaned.length : "";
    if (usable) cleaned.push(record(first.values));
    for (const row of group) {
      const outcome = usable ? (first === row ? "kept" : "duplicate") : (group.length === 1 ? "invalid" : "conflict");
      const identical = row.raw.every((v, j) => v === first.raw[j]);
      const reason = outcome === "kept" ? (group.length > 1 ? "first_agreement" : "unique")
        : outcome === "duplicate" ? (identical ? "same_fields" : "same_after_normalization")
        : outcome === "invalid" ? "invalid_fields" : bad ? "invalid_member" : "value_disagreement";
      const mapping = [row.ordinal, row.key, outcome, target, usable ? first.ordinal : "",
        first.ordinal, group.length, row.changed, reason];
      accounting[row.ordinal] = record(mapping);
      if (outcome === "kept") continue;
      const details = disputed.map(j => `${names[j]}: ${row.raw[j].replace(/[\r\n]+/g, " ").trim() || "(blank)"}`);
      const action = outcome === "duplicate" ? "See kept source" : outcome === "conflict"
        ? "Reconcile whole group before release" : "Correct source and revalidate";
      queues[outcome].push(record([...mapping, disputed.map(j => names[j]).join("|"), details.join("; "), action]));
    }
  }
  const made = {
    cleaned: cleaned.join(""), accounting: accounting.join(""),
    exceptions: mapHeader + ",review_fields,source_values,next_step\r\n" +
      queues.conflict.join("") + queues.invalid.join("") + queues.duplicate.join(""),
  } satisfies Candidate;
  // The check takes at most this much of each. A file that needs more is refused here, so before its job is taken.
  if (Object.values(made).some(text => text.length > 200_000)) reject();
  return JSON.stringify(made);
}
