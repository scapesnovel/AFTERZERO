/** What the separate review of E4f.1 to E4f.3 showed (HANDOFF.md, 38.21). Each of these failed on b4e996c, but for the one about a node that falls silent: that was right there already. */
import { keccak256, toHex } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { incomeOf } from "../economy/work/payment.js";
import { WorkRegistry, type Arrived } from "../economy/work/protected-store.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { runWork, type Line } from "../economy/work/service.js";
import { GuardedOrigin } from "../net/guarded-call.js";
import { hash } from "./work-delivery-server.js";
import { PAYER, paymentNode, STRANGER, WALLET } from "./work-payment-node.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>>, w: typeof s["w"], service: typeof s["service"], base: Awaited<ReturnType<typeof paymentNode>>, after: FollowUp;
beforeEach(async () => { s = await sendingWorld(); ({ w, service } = s); base = await paymentNode(); after = new FollowUp(base.income()); service.more = { payer: PAYER, cents: 1 }; });
afterEach(async () => { vi.restoreAllMocks(); await base.close(); await s.close(); });

const report = (change: Partial<ReturnType<typeof nothingSent>> = {}) => ({ ...nothingSent(), ...change });
/** The next read a quarter of an hour later, with what comes after a receipt. */
async function next(...ads: object[]) {
  w.later(15); w.page.ads = ads; const sending = nothingSent(), box = new Outbox(w.registry, w.place, sending, undefined, after);
  await executeRound(() => w.state.raw, w.registry, undefined, undefined, nothingDelivered(), box); await box.payments(); return sending;
}
async function arrive(...jobs: number[]) { const ads = jobs.map(n => ad(n)); await next(...ads); expect(await next(...ads)).toEqual(report({ sent: jobs.length, delivered: jobs.length })); w.later(5); }
function says(change: object, job = 1) {
  const before = service.word;
  service.word = key => { const said = before(key) as { receipt?: { request: string } }; return said.receipt?.request === `job-${job}` ? { ...said, ...change } : said; };
}
const more = ad(1, { task: "Do more." });

it("goes on when a package took another result of its request along and a new job then wants room in the full store", async () => {
  await next(ad(1)); await next(more); expect(w.registry.waiting()).toHaveLength(2); w.fill(16); expect(w.registry.room()).toBe(0); w.seemsForeign(); w.page.ads = [more, ad(2)]; w.later(15);
  expect((await s.program(2)).flatMap(each => each.sending ?? [])).toEqual([report({ sent: 1, delivered: 1, duplicate: 1 })]); expect(service.posts.map(each => each.request)).toEqual(["job-1"]);
}, 60_000);
it("goes on when it is the older result that went", async () => {
  await next(ad(1)); await next(more); vi.spyOn(w.registry, "room").mockReturnValue(0); expect(await next(ad(1), ad(2))).toEqual(report({ sent: 1, delivered: 1, duplicate: 1 })); expect(w.registry.waiting()).toEqual([]);
});

/** So many packages that stay open whatever is asked, and so many that have arrived and lack something. */
function many(open: number, arrived: number) {
  const [way] = w.registry.ways(), [row] = w.registry.arrived(), of = (n: number, name: string, source = "o0001") => `${source}:${hash(`${name} ${n}`)}`;
  const stuck = Array.from({ length: open }, (_, i) => ({ ...way, state: "sending" as const, execution: 9_000 + i, recipient: of(i, "open"), at_ms: w.now.ms }));
  const there: Arrived[] = Array.from({ length: arrived }, (_, i) => ({ ...row, execution: 1_000 + i, recipient: of(i, "arrived"), at_ms: w.now.ms }));
  const elsewhere = { ...stuck[0], execution: 8_000, recipient: of(0, "open", "o0002") }, key = ({ recipient }: { recipient: string }) => w.registry.key(recipient), keys = [stuck.map(key), there.map(key)] as const;
  vi.spyOn(w.registry, "ways").mockReturnValue([...stuck, elsewhere]); vi.spyOn(w.registry, "arrived").mockReturnValue(there); vi.spyOn(w.registry, "settleSending").mockReturnValue(way); service.asked.length = 0;
  return { stuck: keys[0], there: keys[1], elsewhere: elsewhere.execution };
}
it.each([[60, 30, 40, 3], [60, 4, 46, 2], [60, 0, 50, 2]])("gives %i open packages and %i that arrived their turn: %i open ones at a time, and each within %i reads", async (open, arrived, first, reads) => {
  await arrive(1); vi.spyOn(Math, "random").mockReturnValue(0.5); const { stuck, there, elsewhere } = many(open, arrived); after.asked.set(elsewhere, 1); for (let n = 0; n < reads; n++) await next();
  for (const asked of service.asked) { expect(asked).toHaveLength(50); const mine = asked.slice(0, first); expect(mine).toEqual(stuck.filter(key => mine.includes(key))); expect(asked.slice(first).every(key => there.includes(key))).toBe(true); } // Open ones first, the oldest of them before the others.
  expect(new Set(service.asked.slice(0, 2).flatMap(asked => asked.slice(0, first)))).toEqual(new Set(stuck)); expect(new Set(service.asked.flat())).toEqual(new Set([...stuck, ...there])); expect(after.asked.get(elsewhere)).toBe(1);
});
it("gives each open package its turn also when the program is started for each round", async () => {
  await arrive(1); const { stuck, there } = many(60, 30); for (let n = 0; n < 30; n++) { after = new FollowUp(null); await next(); } expect(new Set(service.asked.flat())).toEqual(new Set([...stuck, ...there]));
});

type Log = { topics: string[] };
it.each<[string, string, () => void]>([
  ["shows another block than the one it was asked for", "no_node", () => { base.instead = ({ method, params: [at] }) => method === "eth_getBlockByNumber" && at !== "finalized" ? { content: { result: { number: toHex(Number(at) + 1), hash: keccak256(at as `0x${string}`), timestamp: toHex(Math.floor(Date.now() / 1_000)) } } } : null; }],
  ["has taken the transfer back", "not_final", () => { base.change = given => ({ ...given, logs: (given.logs as Log[]).map(log => ({ ...log, removed: true })) }); }],
  ["shows what a transfer is about in no list", "no_node", () => { base.change = given => ({ ...given, logs: (given.logs as Log[]).map(log => ({ ...log, topics: { ...log.topics, length: 3 } })) }); }],
])("calls nothing paid when the node %s, and looks again in the next read", async (_name, code, make) => {
  await arrive(1); says({ payment: base.pay() }); make(); expect(await next()).toEqual(report({ unpaid: { [code]: 1 } })); base.instead = () => null; base.change = given => given; expect(await next()).toEqual(report({ paid: 1 }));
});
it("takes the zero address for nobody's wallet", () => {
  const { node } = base.income(), zeros = "0".repeat(39); expect(incomeOf({ wallet: `0x${zeros}0`, node })).toBeNull(); for (const wallet of [WALLET, `0x${zeros}1`, `0x1${zeros}`]) expect(incomeOf({ wallet, node })).toEqual({ wallet, node });
});
it.each([["eth_chainId", 1], ["eth_getBlockByNumber", 2]])("asks a node nothing more in a round once it answers %s with an error", async (method, questions) => {
  await arrive(1, 2, 3); for (const n of [1, 2, 3]) says({ payment: base.pay() }, n); base.instead = asked => asked.method === method ? { content: { error: { code: -32029, message: "Too many." } } } : null;
  expect(await next()).toEqual(report({ unpaid: { no_node: 3 } })); expect(base.node.asked).toHaveLength(questions); base.instead = () => null; expect(await next()).toEqual(report({ paid: 3 }));
});
it("asks a node nothing more in a round once it falls silent, also after it has shown a first payment", async () => {
  await arrive(1, 2, 3); for (const n of [1, 2, 3]) says({ payment: base.pay() }, n); let receipts = 0; base.instead = ({ method }) => method === "eth_getTransactionReceipt" && ++receipts > 1 ? { status: 503, content: {} } : null;
  expect(await next()).toEqual(report({ paid: 1, unpaid: { no_node: 2 } })); expect(base.methods()).toEqual(["eth_chainId", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_getBlockByNumber", "eth_getTransactionReceipt"]);
  base.instead = () => null; expect(await next()).toEqual(report({ paid: 2 }));
});

it("deletes the file of a package with its last try", async () => {
  await next(ad(1)); const call = GuardedOrigin.prototype.call; vi.spyOn(GuardedOrigin.prototype, "call").mockImplementation(function (this: GuardedOrigin, asked) { return asked.method === "POST" ? Promise.resolve({ kind: "not-sent", reason: "unreachable" }) : call.call(this, asked); });
  for (let n = 1; n < 20; n++) expect(await next(ad(1))).toEqual(report({ not_sent: 1 })); expect(s.files()).toHaveLength(1); expect(await next(ad(1))).toEqual(report({ not_sent: 1, not_received: 1 })); expect(w.registry.waiting()).toEqual([]); expect(s.files()).toEqual([]);
});
it("leaves no file of a result that it gave up for room, also when no other round follows", async () => {
  await next(ad(1)); service.turn = () => "drop"; await next(ad(1)); service.turn = () => null; expect(s.files()).toHaveLength(1); vi.spyOn(WorkRegistry.prototype, "room").mockReturnValue(0); w.seemsForeign(); w.page.ads = [more, ad(2)]; w.later(15); w.registry.close(); const said: Line[] = [];
  try { await runWork(w.place, w.file, { once: true, deliver: true, signal: new AbortController().signal, say: line => said.push(line) }); } finally { w.registry = WorkRegistry.open(w.place); }
  expect(said).toMatchObject([{ delivery: { withdrawn: 1 }, sending: report({ not_there: 1 }) }]); expect(w.registry.waiting()).toEqual([]); expect(s.files()).toEqual([]);
});
it.each<[string, (said: { key: string; receipt: object }) => object]>([
  ["knows nothing of the package", ({ key }) => ({ key, state: "unknown" })], ["refuses it", ({ key }) => ({ key, state: "refused", reason: "late" })], ["means another request", said => ({ ...said, receipt: { ...said.receipt, request: "job-9" } })],
])("no longer lists a payment that does not count once the service %s", async (_name, change) => {
  await arrive(1); says({ payment: base.pay({ from: STRANGER }) }); expect(await next()).toEqual(report({ unpaid: { other_payer: 1 } })); const before = service.word; service.word = key => change(before(key) as { key: string; receipt: object }); expect(await next()).toEqual(report());
});
