/** Fictional merchandise only. Freeze v1; a different corpus or rule set gets a new recipe. */
export const RECIPE = "retail-lines-v1";
const products = [
  ["PAD-108", "Notebook, A5 ruled", 395], ["FLK-250", "Flask, 500 ml", 1200],
  ["TRY-202", 'Desk tray "Slim"', 750], ["BAG-031", "Cotton tote", 450],
  ["PEN-501", "Ink pen (blue)", 125], ["LMP-403", "Desk lamp", 2995],
  ["MUG-072", "Ceramic mug", 800], ["CAB-021", "USB-C cable", 675],
  ["MAT-144", "Cork desk mat", 1850], ["DSK-910", "Modular desk & chair", 124500],
  ["BOX-320", "Archive box", 310], ["TAB-050", "Index tabs", 99],
] as const;
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const regions = ["North", "East", "South", "West"];

function fields(id: number, style: number): string[] {
  const order = 12001 + Math.floor((id - 1) / 3);
  const line = (id - 1) % 3 + 1;
  const date = new Date(Date.UTC(2024, 1, 1 + (order - 12001) % 90));
  const [sku, description, cents] = products[(id * 7 + Math.floor(id / 11)) % products.length];
  const region = regions[(order * 3 + Math.floor(order / 5)) % 4];
  const units = 1 + (id * 13 + Math.floor(id / 7)) % 9;
  const dollars = String(Math.floor(cents / 100));
  const price = `${dollars}.${String(cents % 100).padStart(2, "0")}`;
  const cells = [`ORD-${String(order).padStart(6, "0")}`, String(line), date.toISOString().slice(0, 10),
    sku, description, String(units), price, region];
  if (style % 2) {
    cells[0] = ` ${cells[0].toLowerCase()} `;
    cells[3] = sku.toLowerCase();
    cells[6] = "$" + price.replace(/^(\d)(\d{3}\.)/, "$1,$2");
  }
  if (style % 3) {
    cells[1] = `0${line}`;
    cells[2] = `${date.getUTCDate()} ${months[date.getUTCMonth()]} 2024`;
    cells[7] = ` ${region.toUpperCase()} `;
  }
  if (style % 5) {
    cells[4] = " " + description.replace(" ", id % 23 ? "   " : "\r\n") + " ";
    cells[5] = String(units).padStart(3, "0");
    if (style % 2 === 0) cells[6] = `USD ${price.replace(/0$/, "")}`;
  }
  return cells;
}

/** 820 unambiguous keys, 100 repeats, 25 ambiguous pairs and 30 rejected singles.
 * The permutation interleaves them, so a later record can invalidate an earlier candidate.
 */
function record(slot: number): string[] {
  if (slot <= 820) return fields(slot, slot);
  if (slot <= 920) {
    const id = (slot - 821) % 80 + 1;
    return fields(id, slot <= 860 ? id : id + 1);
  }
  if (slot <= 970) {
    const group = Math.floor((slot - 921) / 2);
    const row = fields(821 + group, 0);
    if (slot % 2 === 0) {
      if (group >= 20) row[5] = "0";
      else switch (group % 4) {
        case 0: row[5] = "10"; break;
        case 1: row[6] = "17.80"; break;
        case 2: row[7] = row[7] === "East" ? "North" : "East"; break;
        case 3: row[2] = "2024-05-02"; break;
      }
    }
    return row;
  }
  const row = fields(846 + slot - 971, 0);
  const faults: [number, string][] = [
    [0, ""], [1, "00"], [2, "03/04/2024"], [2, "2023-02-29"], [3, "PAD"],
    [4, "   "], [5, "0"], [6, "12.999"], [6, "1,2.00"], [7, "Unknown"],
  ];
  const [column, value] = faults[(slot - 971) % faults.length];
  row[column] = value;
  return row;
}

export function syntheticOrders(): string {
  const lines = ["order_id,line_no,order_date,sku,description,units,unit_price_usd,region"];
  for (let i = 0; i < 1000; i++) {
    const row = record((i * 137 + 57) % 1000 + 1);
    lines.push(row.map(cell => /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/** V1 acceptance constants, independently counted from the construction and raw CSV. */
export const ORACLE = {
  sourceSha256: "0e16dfd9198b221b497e3832053c25edb61dae4e5a0c0b889d199e91f008b7c1",
  records: 1000, kept: 820, duplicates: 100, conflicts: 50, invalid: 30,
  identical: 28, normalizedRepeats: 72, conflictKeys: 25, units: 4100, valueCents: 49684536,
} as const;
