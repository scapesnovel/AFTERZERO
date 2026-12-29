/** What comes after a receipt (E4f.3): the customer's answer, and the payment that the program looks up itself. The service, the node and every coin here are pretended. A payment counts only when every
 * condition of the plan holds, so each one is broken once. */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { parseWorkCommand, readWorkConfig, runWorkCommand } from "../economy/work/owner.js";
import { REGISTRY_VERSIONS, requestWorkStop, WorkRegistry, type Arrived } from "../economy/work/protected-store.js";
import { FollowUp, nothingSent, Outbox } from "../economy/work/sending.js";
import { workProgram, type Line } from "../economy/work/service.js";
import { GuardedOrigin } from "../net/guarded-call.js";
import { NETWORKS } from "../own-wallet/history.js";
import { financialReport } from "../ledger/reports.js";
import { hash } from "./work-delivery-server.js";
import { PAYER, paymentNode, STRANGER, WALLET } from "./work-payment-node.js";
import { ad, DAY, MINUTE } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
let s: Awaited<ReturnType<typeof sendingWorld>>, w: typeof s["w"], service: typeof s["service"], base: Awaited<ReturnType<typeof paymentNode>>, after: FollowUp;
beforeEach(async () => { s = await sendingWorld(); ({ w, service } = s); base = await paymentNode(); after = new FollowUp(base.income()); service.more = { payer: PAYER, cents: 1 }; });
afterEach(async () => { await base.close(); await s.close(); });

const report = (change: Partial<ReturnType<typeof nothingSent>> = {}) => ({ ...nothingSent(), ...change });
const books = () => ({ ...financialReport(w.state.raw), asOfMs: 0 });
async function round(signal?: AbortSignal) {
  const sending = nothingSent(), box = new Outbox(w.registry, w.place, sending, signal, after);
  await executeRound(() => w.state.raw, w.registry, signal, undefined, nothingDelivered(), box); await box.payments();
  return sending;
}
const next = (...ads: object[]) => { w.later(15); w.page.ads = ads; return round(); };
/** These jobs are done and their packages have arrived. */
async function arrive(...jobs: number[]) { const ads = jobs.map(n => ad(n)); await next(...ads); expect(await next(...ads)).toEqual(report({ sent: jobs.length, delivered: jobs.length })); w.later(5); }
/** From now on the service says this of the package for that job. */
function says(change: object, job = 1) {
  const before = service.word;
  service.word = key => { const said = before(key) as { receipt?: { request: string } }; return said.receipt?.request === `job-${job}` ? { ...said, ...change } : said; };
}
const last = () => w.registry.sendings().at(-1)!;

describe("the customer's answer", () => {
  it.each([["accepted", "rejected"], ["rejected", "accepted"]] as const)("%s is noted once, stays when the service says %s later, and is no money", async (answer, other) => {
    const cash = books(); await arrive(1); expect(await next()).toEqual(report()); says({ answer }); expect(await next()).toEqual(report({ [answer]: 1 })); expect(s.course()).toEqual(["sending", "delivered", answer]);
    expect(last()).toMatchObject({ payer: null, cents: null, payment: null }); expect(last().receipt_sha256).not.toBe(w.registry.arrived()[0].receipt_sha256);
    const head = w.registry.executionHead(); says({ answer: other }); expect(await next()).toEqual(report()); expect(await next()).toEqual(report()); expect(s.course()).toHaveLength(3); expect(w.registry.executionHead()).toEqual(head); expect(books()).toEqual(cash);
  });
  it.each<[string, (said: { key: string; receipt: object }) => object]>([
    ["that it knows nothing of the package", ({ key }) => ({ key, state: "unknown" })], ["that it refuses the package", ({ key }) => ({ key, state: "refused", reason: "late" })],
    ["another receipt", said => ({ ...said, receipt: { ...said.receipt, id: "another" } })], ["another payer", said => ({ ...said, receipt: { ...said.receipt, payer: STRANGER } })],
    ["another request", said => ({ ...said, receipt: { ...said.receipt, request: "job-9" } })], ["another package", said => ({ ...said, receipt: { ...said.receipt, sha256: "0".repeat(64) } })],
  ])("is not noted beside %s: the first receipt stays", async (_name, change) => {
    await arrive(1); const before = service.word, payment = base.pay(); service.word = key => change({ ...before(key) as { key: string; receipt: object }, ...{ answer: "accepted", payment } });
    const { unpaid, ...counts } = await next(); expect({ ...counts, unpaid: {} }).toEqual(report()); expect(s.course()).toEqual(["sending", "delivered"]); expect(Object.keys(unpaid).every(code => code === "other_receipt")).toBe(true);
    service.word = before; says({ answer: "accepted", payment }); expect(await next()).toEqual(report({ accepted: 1, paid: 1 }));
  });
  it("comes with a receipt that had got lost", async () => {
    service.turn = () => "lose"; says({ answer: "accepted" }); await next(ad(1)); expect(await next(ad(1))).toEqual(report({ sent: 1, open: 1 })); expect(await next()).toEqual(report({ delivered: 1, accepted: 1 })); expect(s.course()).toEqual(["sending", "delivered", "accepted"]);
  });
});

describe("a payment", () => {
  it("counts once the program has found the transfer itself, and the books stay as they are", async () => {
    const cash = books(); await arrive(1); const payment = base.pay(); says({ answer: "accepted", payment }); expect(base.methods()).toEqual([]); expect(await next()).toEqual(report({ accepted: 1, paid: 1 }));
    expect(base.methods()).toEqual(["eth_chainId", "eth_getBlockByNumber", "eth_getTransactionReceipt", "eth_getBlockByNumber"]); expect(last()).toMatchObject({ state: "paid", payer: PAYER, cents: 1, payment, receipt_sha256: null });
    expect(w.registry.arrived()).toMatchObject([{ answer: "accepted", paid: payment, netCents: 1 }]); expect(service.asked.at(-1)).toHaveLength(1); const head = w.registry.executionHead(); expect(await next()).toEqual(report()); expect(service.asked.at(-1)).toEqual([]);
    expect(w.registry.executionHead()).toEqual(head); expect(base.node.asked).toHaveLength(4); expect(books()).toEqual(cash);
  });
  it("may come before the answer, which is still asked for", async () => {
    await arrive(1); says({ payment: base.pay() }); expect(await next()).toEqual(report({ paid: 1 })); says({ answer: "rejected" }); expect(await next()).toEqual(report({ rejected: 1 })); expect(s.course()).toEqual(["sending", "delivered", "paid", "rejected"]); expect(await next()).toEqual(report()); expect(service.asked.at(-1)).toEqual([]); expect(base.node.asked).toHaveLength(4);
  });
  it("that the service does not name is not looked for", async () => { await arrive(1); base.pay(); says({ answer: "accepted" }); await next(); expect(await next()).toEqual(report()); expect(base.node.asked).toEqual([]); expect(s.course()).not.toContain("paid"); });

  const receipt = (change: (receipt: Record<string, unknown>) => object) => () => { base.change = given => ({ ...given, ...change(given) }); return base.pay(); };
  const log = (change: object) => receipt(given => ({ logs: [{ ...(given.logs as object[])[0], ...change }] }));
  it.each<[string, string, () => string]>([
    ["failed", "failed", receipt(() => ({ status: "0x0" }))],
    ["is of another coin", "no_transfer", () => base.pay({ token: STRANGER })],
    ["is of USDC on the test network", "no_transfer", () => base.pay({ token: NETWORKS[1].usdc })],
    ["stands at another place in its transaction", "no_transfer", () => `${base.pay().split(":")[0]}:7`],
    ["is no transfer but another event", "no_transfer", log({ topics: [hash("Approval"), PAYER, WALLET].map(each => `0x${each.replace("0x", "").padStart(64, "0")}`) })],
    ["has one topic too many", "no_transfer", receipt(given => { const [one] = given.logs as { topics: string[] }[]; return { logs: [{ ...one, topics: [...one.topics, one.topics[1]] }] }; })],
    ["went to somebody else", "not_ours", () => base.pay({ to: STRANGER })],
    ["came from somebody else", "other_payer", () => base.pay({ from: STRANGER })],
    ["is one millionth too small", "other_amount", () => base.pay({ units: 9_999n })],
    ["is for several jobs at once", "other_amount", () => base.pay({ units: 20_000n })],
  ])("that %s does not count, and the node is not asked about it again", async (_name, code, make) => {
    await arrive(1); says({ answer: "accepted", payment: make() }); expect(await next()).toEqual(report({ accepted: 1, unpaid: { [code]: 1 } })); const asked = base.node.asked.length; expect(asked).toBe(4);
    expect(await next()).toEqual(report({ unpaid: { [code]: 1 } })); expect(base.node.asked).toHaveLength(asked); expect(s.course()).toEqual(["sending", "delivered", "accepted"]);
    base.change = given => given; says({ payment: base.pay() }); expect(await next()).toEqual(report({ paid: 1 })); // Another one is looked at anew.
  });
  it.each<[string, string, () => string]>([
    ["is not in a final block yet", "not_final", () => { base.node.final -= 6_000; return base.pay(); }],
    ["stands in a block that did not become final", "not_final", receipt(() => ({ blockHash: `0x${"0".repeat(64)}` }))],
    ["the node does not know", "not_found", () => `0x${"9".repeat(64)}:0`],
    ["is on another network", "wrong_chain", () => { base.node.chainId = 84_532; return base.pay(); }],
    ["the node shows in no form that makes sense", "no_node", receipt(() => ({ blockNumber: 7 }))],
    ["the node shows under another number", "no_node", receipt(() => ({ transactionHash: `0x${"8".repeat(64)}` }))],
    ["the node says nothing about", "no_node", () => { base.instead = () => ({ status: 503, content: {} }); return base.pay(); }],
  ])("that %s is looked at again in the next read", async (_name, code, make) => {
    const { final, head } = base.node; await arrive(1); says({ payment: make() }); expect(await next()).toEqual(report({ unpaid: { [code]: 1 } })); expect(s.course()).toEqual(["sending", "delivered"]);
    base.change = given => given; base.instead = () => null; base.node.chainId = NETWORKS[0].chainId; base.node.final = base.node.head - (head - final); says({ payment: base.node.payments.length ? `${base.node.hash(0)}:0` : base.pay() }); expect(await next()).toEqual(report({ paid: 1 }));
  });
  it.each<[string, (question: { id: number; method: string }) => { status?: number; content: object } | null]>([
    ["an error beside the right answer", () => ({ content: { error: { code: -32000 }, result: "0x2105" } })], ["the right answer to another question", ({ id }) => ({ content: { id: id + 1, result: "0x2105" } })], ["the right answer in another version", () => ({ content: { jsonrpc: "1.0", result: "0x2105" } })],
    ["the right answer and a redirect", () => ({ status: 307, content: { result: "0x2105" } })], ["nothing", () => ({ content: {} })],
  ])("does not count when the node answers with %s, even once", async (_name, instead) => {
    await arrive(1); base.instead = question => question.method === "eth_chainId" ? instead(question) : null; says({ payment: base.pay() }); expect(await next()).toEqual(report({ unpaid: { no_node: 1 } })); expect(s.course()).toEqual(["sending", "delivered"]);
    base.instead = () => ({ content: { id: null } }); expect(await next()).toEqual(report({ unpaid: { no_node: 1 } })); base.instead = () => null; expect(await next()).toEqual(report({ paid: 1 }));
  });
  it("waits for the next read when the node is so slow that it would hold up the next round", async () => {
    await arrive(1, 2, 3); for (const n of [1, 2, 3]) says({ payment: base.pay() }, n); base.instead = () => { w.now.ms += 9_000; return null; }; expect(await next()).toEqual(report({ paid: 1, unpaid: { no_node: 2 } })); expect(base.node.asked).toHaveLength(4);
    expect(await next()).toEqual(report({ paid: 1, unpaid: { no_node: 1 } })); expect(await next()).toEqual(report({ paid: 1 }));
  });
  it("is not looked up at a source: nobody is a witness for his own payment", async () => {
    await arrive(1); says({ payment: base.pay() }); const calls = service.calls.length, call = vi.spyOn(GuardedOrigin.prototype, "call");
    try {
      for (const node of [w.source.origin, w.source.origin.replace("127.0.0.1", "[::1]")]) { // The same service under the other address that this machine has for itself.
        after = new FollowUp({ wallet: WALLET, node }); expect(await next()).toEqual(report({ unpaid: { no_node: 1 } })); expect(await call.mock.results.at(-1)!.value).toEqual({ kind: "not-sent", reason: "dispatch-withheld" });
      }
    } finally { call.mockRestore(); }
    expect(service.calls.slice(calls)).toEqual(["GET /v1/requests", "GET /v1/deliveries", "GET /v1/requests", "GET /v1/deliveries"]); after = new FollowUp(base.income()); expect(await next()).toEqual(report({ paid: 1 }));
  });
  it("that is named no longer is not counted any more", async () => { await arrive(1); says({ payment: base.pay({ from: STRANGER }) }); expect(await next()).toEqual(report({ unpaid: { other_payer: 1 } })); says({ payment: null }); expect(await next()).toEqual(report()); });
  it("of the very second in which the receipt was noted does not count: it has to be later", async () => {
    await next(ad(1)); await next(ad(1)); expect(w.registry.arrived()[0].at_ms).toBe(w.now.ms); expect(w.now.ms % 1_000).toBe(0); says({ payment: base.pay() }); expect(await next()).toEqual(report({ unpaid: { too_early: 1 } }));
  });
  it("that was made before the receipt was here does not count, also when both are learned at once", async () => {
    service.turn = () => "lose"; await next(ad(1)); const early = base.pay(); await next(ad(1)); w.later(5); says({ answer: "accepted", payment: base.pay() }); expect(await next()).toEqual(report({ delivered: 1, accepted: 1, unpaid: { too_early: 1 } }));
    says({ payment: early }); expect(await next()).toEqual(report({ unpaid: { too_early: 1 } })); w.later(5); says({ payment: base.pay() }); expect(await next()).toEqual(report({ paid: 1 }));
  });
  it("pays one job, whichever names it first", async () => {
    await arrive(1, 2); const payment = base.pay(); says({ payment }); says({ payment }, 2); expect(await next()).toEqual(report({ paid: 1, unpaid: { used: 1 } })); expect(await next()).toEqual(report({ unpaid: { used: 1 } })); expect(w.registry.sendings().filter(each => each.state === "paid")).toHaveLength(1);
    after = new FollowUp(base.income()); expect(await next()).toEqual(report({ unpaid: { used: 1 } })); expect(base.node.asked).toHaveLength(4);
  });
  it("is never called paid without a wallet or without a payer in the receipt, and the node is not asked", async () => {
    service.more = { payer: null, cents: null }; await arrive(1); says({ payment: base.pay() }); expect(await next()).toEqual(report({ unpaid: { no_payer: 1 } })); after = new FollowUp(null); expect(await next()).toEqual(report({ unpaid: { no_wallet: 1 } })); expect(base.node.asked).toEqual([]);
  });
  it.each([["the own wallet", WALLET], ["the address that new coins come from", `0x${"0".repeat(40)}` as const]])("is none when the receipt names %s as the payer", async (_name, from) => {
    service.more = { payer: from, cents: 1 }; await arrive(1); says({ payment: base.pay({ from }) }); expect(await next()).toEqual(report({ unpaid: { no_payer: 1 } })); expect(base.node.asked).toEqual([]); expect(s.course()).toEqual(["sending", "delivered"]);
  });
  it("costs one question a round when the node is silent, and an odd one spoils only itself", async () => {
    await arrive(1, 2, 3); for (const n of [1, 2, 3]) says({ payment: base.pay() }, n); base.instead = () => ({ status: 503, content: {} }); expect(await next()).toEqual(report({ unpaid: { no_node: 3 } })); expect(base.node.asked).toHaveLength(1);
    base.instead = () => null; const [odd, huge] = [0, 1].map(base.node.hash); base.change = given => given.transactionHash === odd ? { ...given, logs: "?" } : given.transactionHash === huge ? { ...given, more: "x".repeat(8_500_000) } : given;
    const chance = vi.spyOn(Math, "random").mockReturnValue(0.5); try { expect(await next()).toEqual(report({ paid: 1, unpaid: { no_node: 2 } })); } finally { chance.mockRestore(); } // So both odd ones come first.
    base.change = given => given; expect(await next()).toEqual(report({ paid: 2 }));
  });
  it("is left alone when the program is told to end or the owner stops it, and comes in after the next start", async () => {
    await arrive(1, 2); says({ answer: "accepted", payment: base.pay() }); says({ payment: base.pay() }, 2); const end = new AbortController(); base.instead = () => { end.abort(); return "never"; }; w.later(15);
    expect(await round(end.signal)).toEqual(report({ accepted: 1 })); expect(base.node.asked).toHaveLength(1); expect(after.found.size).toBe(0);
    base.instead = ({ method }) => { if (method === "eth_getTransactionReceipt") requestWorkStop(w.place); return null; }; w.later(15); await round(); expect(base.methods().filter(each => each === "eth_getTransactionReceipt")).toHaveLength(1); expect(s.course()).not.toContain("paid");
    base.instead = () => null; w.registry.enable(); after = new FollowUp(base.income()); expect(await next()).toEqual(report({ paid: 2 }));
  });
  it("is looked up when everything else of the round is done", async () => {
    await arrive(1); await next(ad(2)); says({ payment: base.pay() }); const order: string[] = [], [job] = w.model.seen.splice(0); expect(job).toBeDefined();
    service.turn = () => { order.push("package"); return null; }; base.instead = () => { order.push("node"); return null; }; expect(await next(ad(2), ad(3))).toEqual(report({ sent: 1, delivered: 1, paid: 1 }));
    expect(order).toEqual(["package", "node", "node", "node", "node"]); expect(w.registry.waiting()).toHaveLength(1); // The new job of this round is done as well.
  });
});

describe("the question", () => {
  const rows = (count: number, change: (i: number) => object = () => ({})): Arrived[] => { const [row] = w.registry.arrived(); return Array.from({ length: count }, (_, i) => ({ ...row, execution: 1_000 + i, recipient: `o0001:${hash(String(i))}`, at_ms: w.now.ms, ...change(i) })); };
  it("names open packages first and then up to fifty in all, asked longest ago first, until each has had its turn", async () => {
    await arrive(1); const many = rows(120), [way] = w.registry.ways(), open = Array.from({ length: 3 }, (_, i) => ({ ...way, state: "sending" as const, execution: 9_000 + i, recipient: `o0001:${hash(`open ${i}`)}`, at_ms: w.now.ms })), keys = (list: readonly { recipient: string }[]) => list.map(each => w.registry.key(each.recipient));
    vi.spyOn(w.registry, "arrived").mockReturnValue(many); vi.spyOn(w.registry, "ways").mockReturnValue(open); vi.spyOn(w.registry, "settleSending").mockReturnValue(way); service.asked.length = 0; for (let n = 0; n < 3; n++) await next();
    expect(service.asked.map(each => each.length)).toEqual([50, 50, 50]); for (const each of service.asked) expect(each.slice(0, 3)).toEqual(keys(open)); const [a, b, c] = service.asked.map(each => each.slice(3)); expect(new Set([...a, ...b, ...c])).toEqual(new Set(keys(many))); expect(new Set([...a, ...b]).size).toBe(94); expect(c.filter(key => !a.includes(key) && !b.includes(key))).toHaveLength(26);
  });
  it("leaves out what is complete, older than 90 days or of another source, and forgets what it knew of it", async () => {
    await arrive(1); const many = rows(6, i => [{}, { answer: "accepted", paid: `0x${"1".repeat(64)}:0` }, { answer: "accepted" }, { paid: `0x${"2".repeat(64)}:0` }, { at_ms: w.now.ms - 90 * DAY }, { recipient: `o0002:${hash("5")}` }][i]);
    vi.spyOn(w.registry, "arrived").mockReturnValue(many); for (const each of many) { after.asked.set(each.execution, 1); after.found.set(each.execution, { payment: "", code: "used" }); }
    expect(after.due(many).map(each => each.execution).sort()).toEqual([1_000, 1_002, 1_003, 1_005]); expect([...after.asked.keys()]).toEqual([1_000, 1_002, 1_003, 1_005]); expect([...after.found.keys()]).toEqual([1_000, 1_002, 1_003, 1_005]);
    await next(); expect(new Set(service.asked.at(-1))).toEqual(new Set([0, 2, 3].map(i => w.registry.key(many[i].recipient))));
  });
  it("starts anywhere after a start, so that a program started for each round forgets nobody", async () => {
    await arrive(1); const many = rows(60), seen = new Set<number>(); for (let n = 0; n < 20; n++) for (const each of new FollowUp(null).due(many).slice(0, 50)) seen.add(each.execution); expect(seen.size).toBe(60);
  });
});

describe("the program and the owner", () => {
  const config = (income?: unknown, more: object = {}) => { const file = path.join(w.root, "config.json"); fs.writeFileSync(file, JSON.stringify({ version: 1, ...w.place, ...(income === undefined ? {} : { income }), ...more }), { mode: 0o600 }); return file; };
  it("says each step once, a payment that does not count again only when that changes, and nothing about whose it is", async () => {
    w.seemsForeign(); w.page.ads = [ad(1), ad(2), ad(3)]; const run = { deliver: true, income: base.income() }; service.turn = post => post.request === "job-3" ? "lose" : null; await s.program(17, run); expect(service.posts).toHaveLength(3); w.page.ads = [];
    says({ answer: "accepted", payment: base.pay({ from: STRANGER }) }); says({ answer: "rejected" }, 2); says({ receipt: { ...(service.word(service.posts.find(each => each.request === "job-3")!.key) as { receipt: object }).receipt, request: "job-9" } }, 3); // So nobody knows about the third.
    const lines = (await s.program(50, run, n => { if (n === 25) says({ payment: base.pay({ to: STRANGER }) }); })).flatMap(each => each.sending ?? []); expect(lines).toEqual([report({ accepted: 1, rejected: 1, open: 1, unpaid: { other_payer: 1 } }), report({ open: 1, unpaid: { not_final: 1 } }), report({ open: 1, unpaid: { not_ours: 1 } })]); // The other one is only final at the read after.
    says({ payment: base.pay() }); const more = (await s.program(50, run)).flatMap(each => each.sending ?? []); expect(more).toEqual([report({ paid: 1, open: 1 })]); expect(JSON.stringify([lines, more])).not.toMatch(/job-|0x|[0-9a-f]{40}/); expect(service.posts).toHaveLength(3);
  });
  it("says a payment that does not count also when nothing else happened", async () => {
    await arrive(1); says({ answer: "accepted" }); await next(); says({ payment: base.pay({ from: STRANGER }) }); w.seemsForeign(); w.page.ads = [];
    const run = { deliver: true, income: base.income() }; expect((await s.program(50, run)).flatMap(each => each.sending ?? [])).toEqual([report({ unpaid: { other_payer: 1 } })]);
  });
  it("shows nothing of an older registry, which has no such record yet", () => {
    const old = { ...w.place, root: path.join(w.root, "old"), witness: path.join(w.root, "old-witness") }; WorkRegistry.init(old).close(); const db = new Database(path.join(old.root, "work.db"));
    db.exec(`DROP TABLE sendings; DROP TABLE deliveries; DROP TRIGGER execution_fixed; DROP TRIGGER taken_next; ${REGISTRY_VERSIONS[3].match(/CREATE TRIGGER (execution_fixed|taken_next) .*?END;/gs)!.join(" ")} PRAGMA user_version = 4;`); db.close();
    const view = WorkRegistry.view(old); try { expect(view.arrived()).toEqual([]); } finally { view.close(); }
  });
  it("shows the owner how many were accepted, rejected and paid", async () => {
    await arrive(1, 2); says({ answer: "accepted", payment: base.pay() }); says({ answer: "rejected" }, 2); await next(); w.registry.close();
    try { expect(await runWorkCommand(parseWorkCommand(["status", config(base.income())]))).toMatchObject({ packages: { delivered: 2, open: 0, accepted: 1, rejected: 1, paid: 1 } }); } finally { w.registry = WorkRegistry.open(w.place); }
  });
  it("takes the wallet and the node from the private config, and nothing that is not exactly that", () => {
    const good = base.income(), read = (income?: unknown) => readWorkConfig(config(income)); expect(read()).toEqual(w.place); expect(read({ ...good, wallet: good.wallet.toUpperCase().replace("0X", "0x") })).toEqual({ ...w.place, income: good });
    for (const bad of [null, {}, [], "x", { wallet: good.wallet }, { node: good.node }, { ...good, more: 1 }, { ...good, wallet: good.wallet.slice(0, -1) }, { ...good, wallet: `${good.wallet}0` }, { ...good, wallet: 1 }, { ...good, node: "https://mainnet.example" }, { ...good, node: "http://10.0.0.1:8545" }, { ...good, node: `${good.node}/` }]) expect(() => read(bad), JSON.stringify(bad)).toThrow();
    expect(() => readWorkConfig(config(good, { more: 1 }))).toThrow();
  });
  it("uses that setting only where packages go out", async () => {
    await arrive(1); says({ payment: base.pay() }); w.seemsForeign(); w.registry.close(); const said: Line[] = [], run = (kind: string) => { w.later(15); return workProgram([kind, config(base.income()), w.file], new AbortController().signal, line => said.push(line)); };
    try { for (const kind of ["once", "execute-once"]) await run(kind); expect(base.node.asked).toEqual([]); expect(await run("deliver-once")).toEqual({ ended: "once" }); } finally { w.registry = WorkRegistry.open(w.place); }
    expect(said.at(-1)!.sending).toEqual(report({ paid: 1 })); expect(last()).toMatchObject({ state: "paid" });
  });
});
