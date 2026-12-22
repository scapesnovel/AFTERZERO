import { expect, it } from "vitest";
import { EARN_HEADER, register } from "../economy/earn/register.js";

const at = Date.parse("2026-12-22T10:00Z");
const item = "o0001,r000002,2026-12-22T09:00Z,report,funded,match,clear,ready,verified,301,0,0,1500,4,0,20,0,open";
const csv = (line = item) => `${EARN_HEADER}\n${line}\n`;
const check = (line = item, now = at) => register(csv(line), now).entries[0];
const change = (i: number, v: string) => item.split(",").map((f, n) => i === n ? v : f).join(",");

it("preserves independent requests even when origin, skill and amount coincide", () => {
  const second = change(1, "r000001");
  const a = register(csv([item, item, second].join("\n")), at);
  expect(a).toMatchObject({ received: 3, distinct: 2, retries: 1 });
  expect(a.entries.map(r => r.ref)).toEqual(["r000001", "r000002"]);
  expect(register(csv([second, item, item].join("\n")).replaceAll("\n", "\r\n"), at)).toEqual(a);
  for (const alter of [change(0, "o0002"), change(3, "reporting"), change(9, "300"), change(4, "closed")]) {
    expect(() => register(csv(`${item}\n${alter}`), at)).toThrow(/Conflicting/);
  }
});

it("reconciles a full 250 requests, never truncates oversized input", () => {
  const rows = Array.from({ length: 250 }, (_, i) => change(1, `r${String(i).padStart(6, "0")}`));
  expect(register(csv(rows.join("\n")), at)).toMatchObject({ received: 250, distinct: 250, retries: 0 });
  expect(() => register(csv([...rows, item].join("\n")), at)).toThrow();
  expect(() => register("x".repeat(65_537), at)).toThrow();
});

it.each([
  ["dedupe", "cleanup"], ["convert", "conversion"], ["diff", "comparison"], ["stock", "inventory"],
  ["reporting", "report"], ["routing", "automation"], ["static", "page"],
])("matches only the %s exercise, preserving the source code", (code, skill) => {
  const assessment = check(change(3, code));
  expect(assessment).toMatchObject({ code, skill, exercise: check(change(3, skill)).exercise, reasons: [] });
  expect(assessment.exercise).toBeTruthy();
  expect(check(change(3, code).replace("match", "broader")).reasons).toContain("need_scope");
});

it.each(["coding", "form", "translation", "design", "editing", "other", "unknown", "k4321"])(
  "keeps %s as a visible skill gap with a next check", code => {
    expect(check(change(3, code))).toMatchObject({ code, skill: code, exercise: null, reasons: ["skill_gap"],
      nextChecks: [expect.stringMatching(/independently/)] });
  });

it("computes exact conservative cents, not a fraction, balance or a second job", () => {
  expect(check()).toMatchObject({ percentageCents: 46, afterFeesCents: 251, netIfPaidCents: 251, ifFirstMinutes: 20 });
  expect(check(change(14, "251")).reasons).toEqual([]);
  expect(check(change(14, "252")).reasons).toEqual(["below_minimum"]);
  expect(check(change(10, "252").replace(",0,1500,", ",90,1500,"))).toMatchObject({ netIfPaidCents: -1,
    reasons: ["cash_required", "balance_required", "no_surplus"] });
  expect(check(change(9, "999999999").replace("1500", "9999"))).toMatchObject({ percentageCents: 999900000, netIfPaidCents: 99995 });
  expect(check(change(12, "10000")).reasons).toContain("no_surplus");
  expect(check(change(9, "0")).reasons).toContain("no_surplus");
});

it("never substitutes zero for unknown terms or trusts a request alone", () => {
  for (let i = 2; i < 18; i++) {
    const row = check(change(i, "unknown"));
    expect(row.reasons.length).toBeGreaterThan(0);
    expect(row.nextChecks.length).toBe(row.reasons.length);
    if ([9, 10, 12, 13].includes(i)) expect(row.netIfPaidCents).toBeNull();
    if (i === 15 || i === 16) expect(row.ifFirstMinutes).toBeNull();
  }
  for (const evidence of ["lead", "request"]) expect(check(change(4, evidence)).reasons).toContain("need_terms");
  expect(check(change(4, "terms")).reasons).toEqual([]);
});

it("keeps all independent blockers without recommending a prohibited job", () => {
  const denied = item.replace("clear,ready,verified", "denied,blocked,blocked").replace("match", "unclear");
  expect(check(denied)).toMatchObject({ excluded: true, reasons: ["prohibited", "need_access", "need_payout", "need_scope"] });
  expect(check(change(4, "closed"))).toMatchObject({ excluded: true, reasons: ["closed"] });
});

it("uses elapsed observation time and floors time remaining before a UTC deadline", () => {
  expect(check(change(2, "2026-12-15T10:00Z")).reasons).toEqual(["stale"]);
  expect(check(change(2, "2026-12-15T10:01Z")).reasons).toEqual([]);
  expect(check(change(2, "2026-12-22T10:01Z")).reasons).toEqual(["future"]);
  expect(check(change(17, "2026-12-22T10:00Z")).excluded).toBe(true);
  const due = change(17, "2026-12-22T10:20Z");
  expect(check(due)).toMatchObject({ deadlineMinutes: 20, reasons: [] });
  expect(check(due, at + 1)).toMatchObject({ deadlineMinutes: 19, reasons: ["too_late"] });
});

it("rejects malformed fields, free text and invalid dates without echoing input", () => {
  for (const line of [change(0, "name"), change(1, "link"), change(2, "2026-02-29T09:00Z"),
    change(3, "constructor"), change(3, "k12345"), change(3, "__proto__"), change(4, "fake"),
    change(5, "yes"), change(9, "01"), change(9, "-1"), change(11, "2.2"), change(12, "10001"),
    change(13, "1000000000"), change(14, ""), change(15, "0"), change(16, "525601"),
    change(17, "2026-12-22T24:00Z"), item + ",", item + "\r", item + "\n", `${item}\n${item}\r\n`,
    "https://private.example", "=SUM(1)", "\u00a0"]) {
    expect(() => check(line)).toThrow(/^Invalid coded earning batch\. Check the header, limits and fields\.$/);
  }
  expect(() => register(EARN_HEADER, at)).toThrow();
  expect(() => register(csv().replace("origin", "fake"), at)).toThrow();
  expect(() => register(csv(), Infinity)).toThrow();
});
