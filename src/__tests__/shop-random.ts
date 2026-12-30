/** Random order files as shops have them, wrong in every way a row can be wrong. The same number always gives the same file. */
import { SHOP_FIELDS } from "../economy/shop-orders.js";

export function shopFile(seed: number, most = 14): string {
  let state = (seed * 2654435761 + 12345) >>> 0;
  const next = (n: number) => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
  const one = <T>(...of: T[]): T => of[next(of.length)], maybe = (percent: number) => next(100) < percent;
  const dates = one("unstated", "dmy", "mdy"), decimal = one("point", "comma"), currency = one("none", "USD", "KES", "EUR", "GHS", "INR", "ZAR", "XOF", "UGX", "CAD", "NGN", "JPY");
  const names = SHOP_FIELDS.filter(name => name === "line_no" ? maybe(30) : name === "region" ? maybe(70) : name === "sku" ? maybe(75) : true);
  if (names.includes("sku") && maybe(20)) names.splice(names.indexOf("description"), 1);
  const space = () => one("", "", "", " ", "  ", "\u00a0", "\t", "\r\n", "\ufeff");
  const odd = () => one("\u200b", "\u200d", "\u0000", "\u202e", "\ue000", "\u0085", "\u2028", "é", "e\u0301", "ñ", "日本", "😀", "ß", "\r", "\u0307", "ſ", "İ", "½", "Ⅷ", "٣", "＝", "－", "«", "'", '"', ",", ";=1", "| +2", ", @x", "; '=3", "�");
  const number = () => String(one(1, 2, 3, 10, 999, 9999, 10000, 0));
  const fields: Record<string, () => string> = {
    order_id: () => one("#1001", "1001", "#1002", "1002", "ord-7", "ORD-7", "#ÉT-9", "ét-9", "1003 A", "123-1234567-1234567", "#", "", "TOTAL", "1.23E+17", "x".repeat(39) + "1", "x".repeat(40) + "1", "№5", "##5", "a:1", "i\u03071", "İ1"),
    line_no: () => one("1", "2", "01", "0002", "", "0", "x", "1.0", "10000", "9999"),
    order_date: () => {
      const day = one("2026-03-11", "2026-3-1", "2026/03/11", "2026.3.11", "2026-02-29", "2024-02-29", "03/11/2026", "11.3.2026", "13/11/2026", "11-13-2026", "11/03-2026", "3/4/26", "11 Mar 2026", "11-mar-2026", "1st March 2026", "11 Mar. 2026", "11-Mar 2026",
        "Mar 11, 2026", "MARCH 11th 2026", "Mar. 11 2026", "Sept 1, 2026", "30 February 2026", "Mrz 1, 2026", "46092", "", "", "2026-13-01", "1899-12-31", "2200-01-01", "31 Apr 2026", "May. 5, 2026", "2026-00-10");
      return day && maybe(35) ? day + one(" ", "T", ", ", ",", " at ") + one("14:22", "9:05", "24:00", "12:61", "14:22:05", "14:22:05.123", "14:22.5", "09:05 AM", "2:05pm", "14:05 PM", "0:05 AM", "12:00 am") + one("", "", "Z", " UTC", " +0300", " -04:00", "gmt", " EST", "+3", " +0060", "+24:00", " -23:59") : day;
    },
    sku: () => one("mug-1", "MUG-1", "TSHIRT-BLK-M", "a+b", "caf\u00e9", "cafe\u0301", "", "", "-1", "+5", "=1", "x;=2", "x, -2", "a_b/c#d:e(f)&g,h'i", "s".repeat(64), "s".repeat(65), "a*b", "Ａ1", "ki\u0307t", "KİT"),
    description: () => one("Blue mug", "blue MUG", "Café crème", "Cafe\u0301 crème", 'Mug 5" "big"', "", "", "=cmd()", "- 5", "@x", "a, -b", "a; b", "d".repeat(200), "d".repeat(201), "d".repeat(300) + ", =x", "😀".repeat(200), "İstanbul", "i̇stanbul", "＋1"),
    units: () => one(number(), number(), "02", "2.0", "2,00", "2.5", "-1", "", "1,000", "1 000", "9999.0", "two"),
    unit_price: () => {
      const amount = one("0", "0.5", "0,5", ".5", "1.50", "1,50", "1.5000", "1,5000", "1.505", "1,234.50", "1.234,50", "1 234.50", "1 234,50", "1,234 567", "1234", "12,34.5", "007", "999999999.99", "999999999,99", "1,000,000", "1.000.000", "1,000,000,000", "1.", "-3", "", "1234567890", "1.2.3");
      const mark = one("$", "US$", "USD", "usd ", "KSh ", "ksh. ", "Sh", "KES ", "€", "GH₵", "₵", "Rs. ", "rs", "₹", "R", "R ", "XOF ", "USh ", "CA$", "₦ ", "¥", "ſh", "uſd ", "/-", "/=");
      const front = maybe(35) ? mark : "", back = maybe(25) ? one(" ", "") + one(mark, "/-", "/=", "KSh/-") : ""; return front + amount + back;
    },
    region: () => one("Nairobi", "nairobi", "NAIROBI ", "Mombasa", "", "", "", "=x", "São Paulo", "Sa\u0303o Paulo", "r".repeat(80), "r".repeat(81), "می\u200cخواهم", "N\u200bB", "Trans Nzoia"),
  };
  const make = (name: string) => { let value = fields[name](); if (value && maybe(4)) { const at = next(value.length + 1); value = value.slice(0, at) + odd() + value.slice(at); } return maybe(12) ? space() + value + space() : value; };
  // Most rows come from a few good ones, so that there are orders with several rows, repeats and contradictions.
  const rows: string[][] = [], plain: Record<string, string[]> = { order_id: ["#1001", "1001", "1002", "#1003"], line_no: ["1", "2", "3"], order_date: ["2026-03-11", "", "11 Mar 2026"], sku: ["MUG-1", "mug-1", "TEE-2", ""],
    description: ["Blue mug", "blue mug", "Tee"], units: ["1", "2", "1"], unit_price: ["5", decimal === "point" ? "5.00" : "5,00", "6"], region: ["Nairobi", "", "nairobi"] };
  for (let n = 1 + next(most); n > 0; n--) {
    const old = rows.length && maybe(30) ? rows[next(rows.length)] : null;
    rows.push(names.map((name, j) => old && maybe(85) ? old[j] : maybe(78) ? one(...plain[name]) : make(name)).map(value => value.replace(/\p{Cs}/gu, "")));
  }
  const cell = (value: string) => /[",\r\n]/.test(value) || maybe(5) ? `"${value.replaceAll('"', '""')}"` : value, end = one("\n", "\r\n");
  const text = `afterzero-orders-2 dates=${dates} decimal=${decimal} currency=${currency}${one("\n", "\r\n")}${names.join()}${end}` + rows.map(row => row.map(cell).join()).join(end);
  return maybe(80) ? text + end : text;
}
