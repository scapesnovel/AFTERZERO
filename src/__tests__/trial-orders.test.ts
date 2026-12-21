import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { ORACLE, RECIPE, syntheticOrders } from "../economy/orders.js";

it("freezes the complete synthetic source across calls, including embedded line breaks", () => {
  expect(RECIPE).toBe("retail-lines-v1");
  const first = syntheticOrders();
  expect(syntheticOrders()).toBe(first);
  expect(Buffer.byteLength(first)).toBe(70_648);
  expect(createHash("sha256").update(first).digest("hex")).toBe(ORACLE.sourceSha256);
  expect(first).toContain('"$1,245.00"');
  expect(first).toContain('""Slim""');
  expect(first).toContain("29 Feb 2024");
  expect(first.split("\r\n").length).toBeGreaterThan(1002);
});

it("interleaves every case once with all eight fields, including all invalid singles", () => {
  const slots = new Set<number>();
  // Count record delimiters outside quoted data, independently of the cleanup parser.
  const records = syntheticOrders().replace(/"(?:[^"]|"")*"/g, "Q").split("\r\n").slice(1, -1);
  expect(records).toHaveLength(ORACLE.records);
  for (const [index, row] of records.entries()) {
    const slot = (index * 137 + 57) % 1000 + 1;
    slots.add(slot);
    expect(row.split(",")).toHaveLength(8);
    if (slot >= 971) expect(row).toMatch(/^,|,00,|03\/04|2023-02|,PAD,|,   ,|,0,|,12\.999,|,Q,Unknown$|,Unknown$|,Q,(North|East|South|West)$/);
  }
  expect(slots.size).toBe(ORACLE.kept + ORACLE.duplicates + ORACLE.conflicts + ORACLE.invalid);
  expect(ORACLE.duplicates).toBe(ORACLE.identical + ORACLE.normalizedRepeats);
  expect(ORACLE.conflicts).toBe(2 * ORACLE.conflictKeys);
});
