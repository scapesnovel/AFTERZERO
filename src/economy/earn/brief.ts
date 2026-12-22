/** One fixed, fictional independent stationer. Not a customer-input interface. */
export function syntheticBrief() {
  return {
    version: "paper-shop-v1", currency: "USD", shop: "Margin & Fold",
    catalogTsv: [
      "sku\tcollection\tname\tdetail\tprice_usd",
      "MF01\tNotebooks\tField notes\tSage cover, 80 dotted pages\t12.00",
      "MF02\tNotebooks\tCafé journal\tLinen spine, 160 ruled pages\t18.50",
      "MF03\tNotebooks\tDesk ledger\tLay-flat binding, 96 grid pages\t21.75",
      "MF04\tCards\tPost & parcel\tSix cards, six envelopes\t9.25",
      "MF05\tCards\tLittle thanks\tEight folded cards, 4\" wide\t14.00",
      "MF06\tCards\tIndex set\t50 cards, warm white\t5.00",
      "MF07\tTools\tMark & measure\t15 cm brass ruler\t11.95",
      "MF08\tTools\tPage flags\tThin paper < 1 mm, five colors\t3.50",
      "MF09\tTools\tLoop clip\tThree clips, cobalt finish\t6.00",
    ].join("\n") + "\n",
    priorCents: { MF02: 1900, MF04: 925, MF07: 999, MF01: 1000, MF06: 500, MF10: 1600, MF08: 400, MF05: 1400 },
    // [sku, on hand, reserved, incoming, reorder floor, target]. All counts in units.
    stock: [
      ["MF01", 12, 4, 0, 8, 20], ["MF02", 5, 6, 7, 3, 12], ["MF03", 0, 0, 0, 3, 8],
      ["MF04", 22, 4, 0, 5, 14], ["MF05", 4, 1, 0, 5, 12], ["MF06", 8, 0, 2, 4, 10],
      ["MF07", 2, 4, 0, 2, 8], ["MF08", 3, 0, 12, 6, 15], ["MF09", 16, 2, 0, 8, 24],
    ] as [string, number, number, number, number, number][],
    periods: ["2026-01", "2026-02", "2026-03", "2026-04"],
    // [date, sale or return, sku, positive quantity]. Each at the fixture catalog price.
    activity: [
      ["2026-04-30", "sale", "MF06", 3], ["2026-01-01", "sale", "MF01", 4],
      ["2026-01-31", "sale", "MF02", 2], ["2026-01-31", "return", "MF01", 1],
      ["2026-03-01", "return", "MF02", 1], ["2026-03-31", "sale", "MF08", 2],
      ["2026-04-01", "sale", "MF04", 2], ["2026-04-30", "sale", "MF09", 5],
      ["2026-04-19", "return", "MF09", 2], ["2026-04-24", "sale", "MF03", 1],
    ] as [string, "sale" | "return", string, number][],
    // [ticket, topic, urgent]. The same ID with different details is disputed.
    tickets: [
      ["T01", "shipping", true], ["T02", "receipt", false], ["T03", "exchange", false],
      ["T04", "other", true], ["T02", "receipt", false], ["T05", "availability", false],
      ["T06", "shipping", false], ["T07", "receipt", true], ["T03", "shipping", false],
      ["T08", "exchange", false], ["T02", "receipt", false], ["T09", "other", false],
    ] as [string, string, boolean][],
  };
}

export type Brief = ReturnType<typeof syntheticBrief>;
