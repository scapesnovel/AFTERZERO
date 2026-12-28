/**
 * Purpose: a probe of the separate E4d review (doing a job), kept outside the test suite because it is slow.
 * 24,000 random order files. The cleaner and the separate check must agree on every one, a second
 * cleaning must change nothing, and every result altered on purpose must be refused.
 * Introduced: HANDOFF.md, note 36.40 (28.12.2026).
 * Run from the repository root:
 *   cp scripts/debug/e4d-review-fuzz.ts src/__tests__/zz-fuzz.test.ts
 *   HOME=$(mktemp -d) pnpm exec vitest run src/__tests__/zz-fuzz.test.ts; rm src/__tests__/zz-fuzz.test.ts
 *   cat colab-reports/e4d-review-fuzz.txt
 * It asserts nothing: a green run only says that it ran. Compare the lines it writes with
 * e4d-review.proof.txt. Pretend jobs and temporary folders only; it prints no secrets.
 */
import fs from "node:fs";
import { it } from "vitest";
import { cleanOrders } from "../economy/cleanup.js";
import { auditOrders } from "../economy/verify.js";
const OUT = `${process.cwd()}/colab-reports/e4d-review-fuzz.txt`;
fs.mkdirSync("colab-reports", { recursive: true }); fs.rmSync(OUT, { force: true });
const say = (...a: unknown[]) => fs.appendFileSync(OUT, a.map(x => typeof x === "string" ? x : JSON.stringify(x)).join(" ") + "\n");
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648, pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)], maybe = (p: number) => rnd() < p;
const H = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region";
const good = () => [`${pick(["ORD", "ord", "Ord"])}-${String(1 + Math.floor(rnd() * 12)).padStart(6, "0")}`, pick(["1", "2", "02", "0003", "9999"]), pick(["2024-02-29", "29 Feb 2024", "1 jan 1000", "2023-12-31", "31 DEC 2023", "2000-02-29"]),
  pick(["ABC-001", "abc-001", "XYZ-999"]), pick(["Widget", "Widget, blue", "Widget \"L\"", "Bolt  M8", "O'Neil & Co. (new)", "Two\nlines", "a", "W".repeat(80), "Wire/3-ply"]), pick(["1", "3", "003", "999"]), pick(["0.10", "$1,234.5", "USD 3", "0", "999999.99", "1234.56", "$0.1", "12"]), pick(["East", "west", "NORTH", "sOuTh"])];
const bad = [["ORD-000000", "ORD-12", "", "X"], ["0", "", "10000", "1.5", "x"], ["2023-02-29", "31 Apr 2024", "0999-01-01", "2024/01/01", "", "1 foo 2024", "1900-02-29"], ["AB-001", "ABCD-01", ""], ["", "9lives", "W".repeat(81), "semi;colon", "W".repeat(128)], ["0", "1000", "", "2.5"], ["", "1,23.00", "01.00", "1000000", "1.234", "$ 5", "USD5", "0001"], ["", "Center", "N"]];
const pad = (v: string) => maybe(0.12) ? pick([" ", "  "]) + v + pick(["", " "]) : v;
function file(eol: string, mixed = false) {
  const rows: string[][] = [];
  for (let n = 1 + Math.floor(rnd() * 14); n > 0; n--) {
    let row = rows.length && maybe(0.3) ? [...pick(rows)] : good();
    if (maybe(0.2)) { const j = Math.floor(rnd() * 8); row[j] = pick(bad[j]); }
    if (maybe(0.25)) row = row.map(pad);
    if (maybe(0.15)) { const j = Math.floor(rnd() * 8); row[j] = good()[j]; }
    rows.push(row);
  }
  const cell = (v: string) => { const t = v.replace(/\r?\n/g, mixed ? pick(["\n", "\r\n"]) : eol); return /[",\r\n]/.test(t) || maybe(0.05) ? `"${t.replaceAll('"', '""')}"` : t; };
  return H + eol + rows.map(r => r.map(cell).join(",")).join(eol) + (maybe(0.7) ? eol : "");
}
const audit = (source: string, c: { cleaned: string }) => auditOrders(JSON.stringify({ source, files: c, second: c.cleaned, general: true }));
it("fuzz", () => {
  for (const [name, mixed] of [["one line ending", false], ["mixed line endings in cells", true]] as const) {
    let files = 0, refused = 0, disagree = 0, notSame = 0, altered = 0, missed = 0; const shown: string[] = [];
    for (let i = 0; i < 12_000; i++) {
      const src = file(pick(["\n", "\r\n"]), mixed); let c;
      try { c = JSON.parse(cleanOrders(src)); } catch { refused++; continue; }
      files++;
      let e; try { e = JSON.parse(audit(src, c)); } catch (x) { disagree++; if (shown.length < 2) shown.push(JSON.stringify(src).slice(0, 700)); continue; }
      if (e.kept && JSON.parse(cleanOrders(c.cleaned)).cleaned !== c.cleaned) notSame++;
      if (!mixed && i % 2 === 0) for (let k = 0; k < 6; k++) {
        const which = pick(["cleaned", "accounting", "exceptions"] as const), text: string = c[which], lines = text.split("\r\n"); let next = text;
        const how = pick(["char", "drop", "swap", "twice", "digit"]);
        if (how === "char") { const p = Math.floor(rnd() * text.length); next = text.slice(0, p) + pick(["x", "7", " ", ",", "\""]) + text.slice(p + 1); }
        if (how === "digit") next = text.replace(/\d(?=[^\d]*$)/, d => String((Number(d) + 1) % 10));
        if (how === "drop") { lines.splice(Math.floor(rnd() * (lines.length - 1)), 1); next = lines.join("\r\n"); }
        if (how === "twice") { const p = Math.floor(rnd() * (lines.length - 1)); lines.splice(p, 0, lines[p]); next = lines.join("\r\n"); }
        if (how === "swap" && lines.length > 3) { const p = 1 + Math.floor(rnd() * (lines.length - 3)); [lines[p], lines[p + 1]] = [lines[p + 1], lines[p]]; next = lines.join("\r\n"); }
        if (next === text) continue; altered++;
        try { audit(src, { ...c, [which]: next }); missed++; if (shown.length < 4) shown.push(`MISSED ${how} ${which}`); } catch { /* noticed */ }
      }
    }
    say(name, { files, refusedByCleaner: refused, verifierDisagrees: disagree, secondCleaningDiffers: notSame, altered, missed }, shown.join(" || "));
  }
  for (const [what, j, v] of [["units -3", 5, "-3"], ["a dash for a blank", 4, "-"], ["price -5.00", 6, "-5.00"], ["@ in front", 4, "@home"], ["= formula", 4, "=1+1"]] as const) {
    const rows = [good(), good()]; rows[0] = ["ORD-000001", "1", "2024-02-29", "ABC-001", "Widget", "3", "0.10", "East"]; rows[1] = ["ORD-000002", ...rows[0].slice(1)]; rows[1][j] = v;
    const src = [H, ...rows.map(r => r.join(",")), ""].join("\r\n"); let c, r = "accepted by the cleaner"; try { c = JSON.parse(cleanOrders(src)); } catch { r = "refused by the cleaner"; }
    if (c) try { audit(src, c); r += ", verified"; } catch { r += ", REFUSED by the verifier"; } say("cell", what, "->", r);
  }
}, 400_000);
