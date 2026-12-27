/** Ads for the pretend source in words nobody has reviewed, each with a harmless order file of its own, and limits that take them for one cent. */
import type { SourceRules } from "../economy/work/rules.js";
import type { SourceRequest } from "../economy/work/source.js";
import { syntheticOrders } from "../economy/orders.js";
import { rulesFor } from "./work-rules-fixture.js";
import { listed } from "./work-source-server.js";

const FILE = syntheticOrders(), HEADER = FILE.slice(0, FILE.indexOf("\n") + 1);
export const ad = (n: number, change: Partial<SourceRequest> = {}) => listed(`job-${n}`, {
  title: `My shop list no. ${n}`, task: `Same orders twice in this one, please tidy (${n}).`, terms: "I pay when it is right.", priceCents: 100, feesCents: 0,
  input: `${HEADER}ORD-${String(n).padStart(6, "0")},1,2024-02-01,PAD-108,Notebook,1,3.95,North\r\n`, ...change });
export const openRules = (origin: string, change: Partial<SourceRules> = {}) => rulesFor(origin, { tasks: [], terms: [], feeBps: 0, feesCents: 0, minimumCents: 0, ...change });
