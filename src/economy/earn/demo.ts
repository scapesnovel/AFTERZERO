/** Fictional fixed comparison. No runtime clock, operator state or platform data. */
import { estimateRunway } from "../../ledger/runway.js";
import { EARN_HEADER } from "./register.js";
import { compareWork } from "./select.js";

export function earningDemo() {
  const rows = [
    "o0001,r000001,2026-12-22T09:00Z,convert,funded,match,clear,ready,verified,1000,0,0,1000,100,0,10,20,open",
    "o0001,r000002,2026-12-22T09:00Z,report,terms,match,clear,ready,verified,3000,0,0,0,0,0,25,1440,2026-12-22T10:35Z",
    "o0002,r000003,2026-12-22T08:00Z,stock,funded,match,clear,ready,verified,2500,0,0,0,100,0,25,180,2026-12-22T11:00Z",
    "o0003,r000004,2026-12-22T09:30Z,page,funded,match,clear,ready,verified,10000,0,0,1000,0,0,60,20160,open",
    "o0004,r000005,2026-12-22T09:00Z,comparison,terms,match,clear,ready,verified,900,0,0,0,0,0,15,480,open",
    "o0005,r000006,2026-12-22T09:10Z,cleanup,funded,match,clear,ready,verified,1100,0,0,0,0,0,20,120,open",
    "o0006,r000007,2026-12-22T09:59Z,automation,funded,match,clear,ready,verified,3200,0,0,0,0,0,40,60,open",
    "o0001,r000008,2026-12-22T09:25Z,report,terms,match,clear,ready,verified,1,0,0,0,0,0,1,45,open",
    "o0007,r000009,2026-12-22T08:30Z,coding,terms,broader,clear,ready,verified,50000,0,0,0,0,0,240,60,open",
    "o0008,r000010,2026-12-22T08:00Z,translation,request,unclear,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown",
    "o0009,r000011,2026-12-22T09:00Z,k0172,lead,unknown,unknown,blocked,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown,unknown",
    "o0010,r000012,2026-12-22T07:00Z,report,funded,match,clear,ready,verified,2000,500,2000,0,100,5000,5,1,open",
    "o0011,r000013,2026-12-10T08:00Z,stock,request,match,clear,ready,unknown,1800,0,0,0,0,0,8,unknown,open",
    "o0012,r000014,2026-12-22T08:00Z,report,terms,match,denied,ready,verified,50000,0,0,0,0,0,5,0,open",
    "o0013,r000015,2026-12-22T09:50Z,comparison,closed,match,clear,ready,verified,7000,0,0,0,0,0,6,0,2026-12-22T09:59Z",
    "o0014,r000016,2026-12-22T09:40Z,automation,funded,match,clear,ready,verified,18000,0,0,0,0,0,90,900,open",
  ];
  const csv = [EARN_HEADER, ...rows, rows[0]].join("\n");
  const compare = (availableCents: number) => compareWork(csv, 60, {
    entityId: "parent", basis: "cash", currency: "USD", asOfMs: Date.parse("2026-12-22T10:00Z"),
    bookCashCents: 100 + availableCents, reservedCents: 50, committedCents: 50, shortfallCents: 0,
    availableCents, runway: estimateRunway(availableCents, 3000),
  });
  return { kind: "synthetic-only" as const, csv, bootstrap: compare(0), covered: compare(700) };
}
