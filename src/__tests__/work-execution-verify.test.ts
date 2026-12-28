import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { verifyCleanup } from "../economy/verify.js";
import { cleanOrders, type Candidate } from "../economy/cleanup.js";
import * as isolation from "../economy/isolate.js";
import { runStage } from "../economy/isolate.js";

const header = "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\n";
const map = "source_record,key,outcome,clean_record,kept_source,group_first,group_size,changed_fields,reason";
const row = "ORD-000001,1,2024-02-29,ABC-001,Widget,3,0.10,East\r\n";
const source = header + row;
const hash = (s: string) => createHash("sha256").update(JSON.stringify(["work-input-1", s])).digest("hex");
// Handwritten, not obtained from the cleaner.
const candidate: Candidate = {
  cleaned: source,
  accounting: map + "\r\n1,ORD-000001:1,kept,1,1,1,1,,unique\r\n",
  exceptions: map + ",review_fields,source_values,next_step\r\n",
};
const check = (s = source, c = candidate, h = hash(s)) => verifyCleanup(s, c, h);

describe("independent accepted CSV verification", () => {
  it.each([source, source.replaceAll("\r\n", "\n"), source.slice(0, -2)])("accepts source framing and integer cents", s => {
    expect(check(s)).toMatchObject({ records: 1, kept: 1, units: 3, valueCents: 30, orders: 1 });
  });
  it("derives normalization, duplicate destination and ordering independently", () => {
    const s = header + row + "ord-000001,01,29 Feb 2024,abc-001, Widget ,003,USD 0.1,east\r\n";
    const changes = "order_id|line_no|order_date|sku|description|units|unit_price_usd|region";
    const accounting = map + "\r\n1,ORD-000001:1,kept,1,1,1,2,,first_agreement\r\n" +
      `2,ORD-000001:1,duplicate,1,1,1,2,${changes},same_after_normalization\r\n`;
    const c = { cleaned: source, accounting, exceptions: candidate.exceptions +
      `2,ORD-000001:1,duplicate,1,1,1,2,${changes},same_after_normalization,,,See kept source\r\n` };
    expect(check(s, c)).toMatchObject({ records: 2, kept: 1, normalizedRepeats: 1, valueCents: 30 });
  });
  it("accepts a handwritten zero-kept invalid leap-date result", () => {
    const s = source.replace("2024-02-29", "2023-02-29");
    const claim = "1,ORD-000001:1,invalid,,,1,1,,invalid_fields";
    const c = { cleaned: header, accounting: map + "\r\n" + claim + "\r\n",
      exceptions: candidate.exceptions + claim + ",order_date,order_date: 2023-02-29,Correct source and revalidate\r\n" };
    expect(check(s, c)).toMatchObject({ records: 1, kept: 0, invalid: 1, valueCents: 0 });
  });
  it("reconciles a whole conflicting group without choosing a winner", () => {
    const s = source + row.replace("0.10", "0.11");
    const a = "1,ORD-000001:1,conflict,,,1,2,,value_disagreement";
    const b = "2,ORD-000001:1,conflict,,,1,2,,value_disagreement";
    const c = { cleaned: header, accounting: map + "\r\n" + a + "\r\n" + b + "\r\n",
      exceptions: candidate.exceptions + a + ",unit_price_usd,unit_price_usd: 0.10,Reconcile whole group before release\r\n" +
        b + ",unit_price_usd,unit_price_usd: 0.11,Reconcile whole group before release\r\n" };
    expect(check(s, c)).toMatchObject({ records: 2, kept: 0, conflicts: 2, conflictKeys: 1 });
  });
  it.each([
    { ...candidate, cleaned: candidate.cleaned.replace("0.10", "0.11") },
    { ...candidate, cleaned: header },
    { ...candidate, cleaned: candidate.cleaned + row },
    { ...candidate, accounting: candidate.accounting.replace("1,ORD", "2,ORD") },
    { ...candidate, exceptions: candidate.exceptions + row },
    { ...candidate, cleaned: candidate.cleaned.replaceAll("\r\n", "\n") },
    { ...candidate, cleaned: candidate.cleaned.replace("Widget", "=1") },
    { ...candidate, cleaned: candidate.cleaned.replace("Widget", "Wídget") },
    { ...candidate, extra: "not allowed" },
    { ...candidate, accounting: "x".repeat(200001) },
  ])("rejects changed, lost, extra, malformed or unsafe output", c => expect(() => check(source, c)).toThrow());
  it.each([
    source.replace("Widget", "=1"), source.replace("Widget", "Wídget"), source + "\r\n",
    source.replace("Widget", '"unfinished'), header + row.repeat(1001), source + " ".repeat(163841),
    source.replace("Widget", "W".repeat(129)), source.replace("Widget", "Widget\rbroken"),
  ])("rejects unsafe or out-of-bounds originals", s => {
    expect(() => check(s)).toThrow();
  });
  it("binds the exact frozen source rather than the canonical equivalent", () => {
    expect(() => check(source.replaceAll("\r\n", "\n"), candidate, hash(source))).toThrow();
    expect(() => check(source, candidate, createHash("sha256").update(source).digest("hex"))).toThrow();
  });
  it("checks a caller stop before the audit and between audit and idempotence", () => {
    const before = vi.fn(() => { throw new Error("stop"); });
    expect(() => verifyCleanup(source, candidate, hash(source), before)).toThrow();
    expect(before).toHaveBeenCalledTimes(1);
    const between = vi.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error("stop"); });
    expect(() => verifyCleanup(source, candidate, hash(source), between)).toThrow();
    expect(between).toHaveBeenCalledTimes(2);
  });
  it("supports path-looking text as text, not a filename", () => {
    const s = source.replace("Widget", "Widget /etc/passwd");
    const c = { ...candidate, cleaned: s };
    expect(check(s, c).kept).toBe(1);
  });
  it("uses a real cleanup rerun as an additional check, not as expected test data", () => {
    const produced: Candidate = JSON.parse(runStage(cleanOrders, source));
    expect(produced).toEqual(candidate);
    expect(check(source, produced).valueCents).toBe(30);
  });
  it("withholds success for missing, broken or disagreeing stages", () => {
    const real = isolation.runStage;
    const spy = vi.spyOn(isolation, "runStage");
    try {
      spy.mockImplementation(() => { throw new Error("verifier missing"); });
      expect(() => check()).toThrow();
      spy.mockImplementation(() => "not JSON");
      expect(() => check()).toThrow();
      spy.mockImplementationOnce(real).mockImplementationOnce(() => JSON.stringify({ ...candidate, cleaned: header }));
      expect(() => check()).toThrow();
    } finally { spy.mockRestore(); }
  });
  it("rejects reordered rows even when counts and cents still agree", () => {
    const other = row.replace("ORD-000001", "ORD-000002");
    const s = source + other;
    const c = { ...candidate, cleaned: header + other + row,
      accounting: candidate.accounting + "2,ORD-000002:1,kept,2,2,2,1,,unique\\r\\n" };
    expect(() => check(s, c)).toThrow();
  });

});

it("preserves distinct source LF/CRLF inside quoted fields when classifying normalized repeats", () => {
  const first = row.replace("Widget", '"Widget\nline"');
  const second = row.replace("Widget", '"Widget\r\nline"');
  const s = header + first + second;
  const a = "1,ORD-000001:1,kept,1,1,1,2,description,first_agreement";
  const b = "2,ORD-000001:1,duplicate,1,1,1,2,description,same_after_normalization";
  const c = { cleaned: header + row.replace("Widget", "Widget line"),
    accounting: map + "\r\n" + a + "\r\n" + b + "\r\n",
    exceptions: candidate.exceptions + b + ",,,See kept source\r\n" };
  expect(check(s, c)).toMatchObject({ kept: 1, duplicates: 1, identical: 0, normalizedRepeats: 1 });
});
