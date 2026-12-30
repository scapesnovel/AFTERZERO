/** What the model sees of finished work (E4f.4): codes in the agent's database, written by the private program and only read by the tool. Every name, service and payment here is pretended. */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { checkDeliveryViews, deliveryView, publishDeliveryBatch } from "../economy/work/delivery-views.js";
import { WITHDRAW_REASONS } from "../economy/work/delivery-records.js";
import { publishDeliveries } from "../economy/work/execute.js";
import { deliveryEvent, type DeliveryEvent } from "../economy/work/sending-records.js";
import { sha256 } from "../economy/work/store.js";
import { workView, WORK_UNAVAILABLE } from "../economy/work/views.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { financialReport } from "../ledger/reports.js";
import { prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { createDatabase } from "../state/database.js";
import { MIGRATION_V26 } from "../state/schema.js";
import { ad } from "./work-round-fixture.js";
import { sendingWorld } from "./work-sending-fixture.js";

vi.mock("../hosting/capacity.js", () => ({ measureCapacity: () => ({ memoryUsedPct: 10, diskUsedPct: 10 }) }));
vi.mock("node:timers/promises", async original => { const { clock } = await import("./work-clock.js"); return { ...await original<object>(), setTimeout: async (ms: number) => { clock.pass(ms); } }; });
const none = { packed: 0, withdrawn: 0, sending: 0, absent: 0, delivered: 0, refused: 0, accepted: 0, rejected: 0, paid: 0 };
const PAYER = `0x${"a".repeat(40)}`, RECEIPT = "c".repeat(64);

describe("the history in the agent's database", () => {
  const head = { store: "a".repeat(64), generation: 4 };
  let state: ReturnType<typeof createDatabase>, numbers: { deliveries: number; sendings: number }, said: DeliveryEvent[];
  beforeEach(() => { state = createDatabase(":memory:"); getOrCreateLocalIdentity(state); newEpoch(); numbers = { deliveries: 0, sendings: 0 }; said = []; });
  afterEach(() => state.close());
  const newEpoch = () => state.raw.transaction(() => rotateWorkEpoch(state.raw).epoch).immediate();
  /** The next step of result `n`, as `log state` or `log state:reason`. */
  const step = (n: number, what: string): DeliveryEvent => {
    const [log, rest] = what.split(" ") as ["deliveries" | "sendings", string], [name, reason = null] = rest.split(":");
    return { log, log_sequence: ++numbers[log], execution_sequence: n, taken_id: n, ref: `r${String(n).padStart(6, "0")}`, state: name as DeliveryEvent["state"], reason, at_ms: 1_000 + said.length };
  };
  const publish = (events = said, at = head) => publishDeliveryBatch(state.raw, at, events);
  const tell = (n: number, ...steps: string[]) => { for (const each of steps) said.push(step(n, each)); publish(); };
  const seen = () => JSON.parse(workView(state.raw, "prepare_delivery", {})) as ReturnType<typeof deliveryView>;

  it.each<[string[], object, object]>([
    [["deliveries packed"], { packed: 1 }, { state: "packed", reason: null, withdrawn: null, answer: null, paid: false }],
    [["deliveries packed", "deliveries withdrawn:too_late"], { withdrawn: 1 }, { state: "withdrawn", reason: "too_late", withdrawn: "too_late" }],
    [["deliveries withdrawn:kept_too_long"], { withdrawn: 1 }, { state: "withdrawn", reason: "kept_too_long" }],
    [["deliveries packed", "sendings sending"], { sending: 1 }, { state: "sending", reason: null, withdrawn: null }],
    [["deliveries packed", "sendings sending", "sendings absent:not_there"], { absent: 1 }, { state: "absent", reason: "not_there", withdrawn: null }],
    [["deliveries packed", "sendings sending", "sendings absent:not_sent", "deliveries packed"], { absent: 1 }, { state: "absent", reason: "not_sent" }],
    [["deliveries packed", "sendings sending", "sendings absent:not_there", "deliveries withdrawn:not_received"], { withdrawn: 1 }, { state: "withdrawn", reason: "not_received" }],
    [["deliveries packed", "sendings sending", "deliveries withdrawn:cancelled"], { sending: 1 }, { state: "sending", reason: null, withdrawn: "cancelled" }],
    [["deliveries packed", "sendings sending", "deliveries withdrawn:delivered", "sendings delivered"], { delivered: 1 }, { state: "delivered", reason: null, withdrawn: "delivered" }],
    [["deliveries packed", "sendings sending", "sendings delivered:other_package", "deliveries withdrawn:delivered"], { delivered: 1 }, { state: "delivered", reason: "other_package" }],
    [["deliveries packed", "sendings sending", "sendings refused", "deliveries withdrawn:refused"], { refused: 1 }, { state: "refused", withdrawn: "refused" }],
    [["deliveries packed", "sendings sending", "sendings delivered", "sendings accepted", "sendings paid"], { delivered: 1, accepted: 1, paid: 1 }, { state: "delivered", answer: "accepted", paid: true }],
    [["deliveries packed", "sendings sending", "sendings delivered", "sendings paid", "sendings rejected"], { delivered: 1, rejected: 1, paid: 1 }, { state: "delivered", answer: "rejected", paid: true }],
  ])("shows a result once, where it stands now: %j", (steps, counts, row) => {
    tell(1, ...steps); const view = seen();
    expect(view).toMatchObject({ kind: "synthetic-only", delivery: "historical_unconfirmed", total: 1, omitted: 0 }); expect(view.counts).toEqual({ ...none, ...counts });
    expect(view.newest).toEqual([expect.objectContaining({ ref: "r000001", execution: 1, atMs: said.at(-1)!.at_ms, ...row })]);
  });
  it("adds only what is new, says the same after the same history, and refuses another story about a step", () => {
    tell(1, "deliveries packed"); tell(2, "deliveries packed", "sendings sending"); const rows = checkDeliveryViews(state.raw); expect(rows).toHaveLength(3);
    const before = state.raw.serialize(); publish(said, { ...head, generation: 9 }); expect(seen().total).toBe(2); expect(state.raw.serialize()).toEqual(before);
    for (const change of [{ execution_sequence: 3 }, { taken_id: 3 }, { ref: "r000003" }, { state: "absent" as const, reason: "not_there" }, { at_ms: 7 }]) {
      expect(() => publish([said[0], said[1], { ...said[2], ...change }, step(1, "sendings sending")])).toThrow("Conflicting"); numbers.sendings--;
    }
    expect(state.raw.serialize()).toEqual(before);
    publish(said, { store: "b".repeat(64), generation: 1 }); expect(checkDeliveryViews(state.raw)).toHaveLength(6); expect(seen().total).toBe(4); // Another registry has numbers of its own.
  });
  it("shows only what belongs to this installation since its last restore, and keeps the rest", () => {
    tell(1, "deliveries packed"); newEpoch(); expect(seen()).toMatchObject({ total: 0, newest: [] }); expect(checkDeliveryViews(state.raw)).toHaveLength(1);
    tell(2, "deliveries packed"); expect(seen().total).toBe(2); // The registry gives only its own epoch, so the first one is given here by hand.
  });
  it("names the newest fifty and counts the others, also when every row is as long as it can be", () => {
    for (let n = 1; n <= 65; n++) said.push({ ...step(99_000 + n, "deliveries packed"), ref: `r${String(n).padStart(6, "0")}` });
    for (let n = 1; n <= 65; n++) said.push({ ...step(99_000 + n, "deliveries withdrawn:kept_too_long"), ref: `r${String(n).padStart(6, "0")}`, at_ms: Date.now() });
    publish(); const view = seen(); expect(view).toMatchObject({ total: 65, omitted: 15, counts: { ...none, withdrawn: 65 } }); expect(view.newest).toHaveLength(50);
    expect(view.newest.map(row => row.execution)).toEqual(Array.from({ length: 50 }, (_, i) => 99_065 - i)); expect(JSON.stringify(view).length).toBeLessThanOrEqual(10_000);
    const short = deliveryView(state.raw, 1_000); expect(JSON.stringify(short).length).toBeLessThanOrEqual(1_000); expect(short.newest.length).toBeGreaterThan(0); expect(short.newest.length + short.omitted).toBe(65);
  });
  it("puts both logs in the order in which things happened, and never turns one around", () => {
    const at = (n: number, what: string, at_ms: number) => ({ ...step(n, what), at_ms }), old = [at(1, "deliveries packed", 100), at(1, "deliveries withdrawn:cancelled", 120)];
    for (let n = 2; n <= 51; n++) old.push(at(n, "deliveries packed", 200 + n));
    publish([...old, at(1, "sendings sending", 110)]); const view = seen(); expect(view.newest.map(row => row.execution)).toEqual(Array.from({ length: 50 }, (_, i) => 51 - i));
    expect(checkDeliveryViews(state.raw).slice(0, 3).map(row => row.state)).toEqual(["packed", "sending", "withdrawn"]);
    publish([at(52, "deliveries packed", 900), at(52, "deliveries packed", 50), at(52, "sendings sending", 60)]); expect(checkDeliveryViews(state.raw).slice(-3).map(row => row.at_ms)).toEqual([60, 900, 50]);
  });
  it("knows only the steps of the two logs, in the table as in the check", () => {
    const states = ["packed", "withdrawn", "sending", "absent", "delivered", "refused", "accepted", "rejected", "paid", "other"], reasons = [null, ...WITHDRAW_REASONS, "not_sent", "not_there", "other_package", "word"];
    tell(1, "deliveries packed"); const row = checkDeliveryViews(state.raw)[0], keys = Object.keys(row);
    const insert = state.raw.prepare(`INSERT INTO work_delivery_views (${keys.join(",")}) VALUES (${keys.map(key => `@${key}`).join(",")})`); let good = 0;
    for (const log of ["deliveries", "sendings", "other"]) for (const name of states) for (const reason of reasons) {
      const known = deliveryEvent({ log, state: name, reason } as DeliveryEvent); if (known) good++;
      const add = () => state.raw.transaction(() => { insert.run({ ...row, sequence: 2, log_sequence: 2, previous_sha256: row.digest, log, state: name, reason }); throw new Error("fits"); })();
      expect(add, `${log} ${name} ${reason}`).toThrow(known ? "fits" : /CHECK constraint/);
    }
    expect(good).toBe(1 + WITHDRAW_REASONS.length + 9);
  });
  it("takes no row out of order, of another installation or changed later", () => {
    tell(1, "deliveries packed"); const row = { ...checkDeliveryViews(state.raw)[0], sequence: 2, log_sequence: 2 }, next = { ...row, previous_sha256: row.digest }, keys = Object.keys(row);
    const insert = state.raw.prepare(`INSERT INTO work_delivery_views (${keys.join(",")}) VALUES (${keys.map(key => `@${key}`).join(",")})`);
    for (const change of [{ sequence: 3 }, { previous_sha256: null }, { previous_sha256: "f".repeat(64) }, { owner: "x".repeat(36) }, { epoch: "f".repeat(64) }]) expect(() => insert.run({ ...next, ...change })).toThrow("expected current delivery metadata");
    expect(() => insert.run({ ...next, log_sequence: 1 })).toThrow("UNIQUE");
    expect(() => state.raw.exec("UPDATE work_delivery_views SET at_ms = 5")).toThrow("immutable"); expect(() => state.raw.exec("DELETE FROM work_delivery_views")).toThrow("immutable");
    expect(() => publishDeliveryBatch(state.raw, head, [step(3, "deliveries packed"), { ...step(3, "sendings sending"), ref: "r1" }])).toThrow(); expect(checkDeliveryViews(state.raw)).toHaveLength(1);
  });
  it.each(["table", "guard", "digest", "link", "place", "job", "identity"])("answers with the one fixed text when this is damaged: %s", kind => {
    tell(1, "deliveries packed", "sendings sending"); const good = checkDeliveryViews(state.raw);
    if (kind === "table") state.raw.exec("DROP TABLE work_delivery_views");
    else if (kind === "guard") state.raw.exec("DROP TRIGGER work_delivery_view_next");
    else if (kind === "identity") state.raw.exec("DELETE FROM identity");
    else if (kind === "place") { said.push({ ...step(2, "deliveries packed"), log_sequence: 5 }, { ...step(2, "deliveries packed"), log_sequence: 4 }); publish(); }
    else if (kind === "job") { said.push({ ...step(1, "deliveries packed"), ref: "r000009" }); publish(); }
    else {
      const sql = state.raw.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name = 'work_delivery_view_no_update'").pluck().get()!;
      state.raw.exec(`DROP TRIGGER work_delivery_view_no_update; ${kind === "digest" ? "UPDATE work_delivery_views SET at_ms = at_ms + 1 WHERE sequence = 2" : "UPDATE work_delivery_views SET previous_sha256 = NULL WHERE sequence = 2"};`); state.raw.exec(sql);
    }
    expect(good).toHaveLength(2); expect(() => workView(state.raw, "prepare_delivery", {})).toThrow(new Error(WORK_UNAVAILABLE)); expect(() => publish()).toThrow();
  });
  it.each<[string, object]>([["number", { sequence: 3 }], ["link", { previous_sha256: null }], ["owner", { owner: "x".repeat(36) }], ["epoch", { epoch: "f".repeat(64) }], ["step", { reason: "room" }]])("does not believe a row that was put in past the guards with a digest of its own: %s", (_, change) => {
    tell(1, "deliveries packed", "sendings sending"); const good = checkDeliveryViews(state.raw)[1], row: Record<string, unknown> = { ...good, ...change }; delete row.digest;
    const fields = ["sequence", "owner", "epoch", "store_sha256", "generation", "log", "log_sequence", "execution_sequence", "taken_id", "ref", "state", "reason", "at_ms", "previous_sha256"], own = (each: Record<string, unknown>) => sha256(["work-delivery-view-1", ...fields.map(key => each[key])]);
    expect(own({ ...good })).toBe(good.digest);
    const guards = state.raw.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'work_delivery_views'").pluck().all();
    for (const name of ["next", "no_update", "no_delete"]) state.raw.exec(`DROP TRIGGER work_delivery_view_${name}`);
    state.raw.pragma("ignore_check_constraints = ON"); state.raw.exec("DELETE FROM work_delivery_views WHERE sequence = 2");
    state.raw.prepare(`INSERT INTO work_delivery_views (${[...fields, "digest"].join(",")}) VALUES (${[...fields, "digest"].map(key => `@${key}`).join(",")})`).run({ ...row, digest: own(row) });
    for (const sql of guards) state.raw.exec(sql); expect(() => checkDeliveryViews(state.raw)).toThrow("Invalid delivery metadata."); expect(seen).toThrow(WORK_UNAVAILABLE);
  });
});
it("comes to an older database without touching what is there, and a damaged one is no recovery", () => {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "delivery-schema-")), file = path.join(root, "state.db");
  try {
    let db = createDatabase(file); const { id, createdAt } = getOrCreateLocalIdentity(db), owner = { backend: "local" as const, subject: `${id}/${createdAt}` };
    db.raw.exec("DROP TABLE work_delivery_views"); const all = () => db.raw.prepare("SELECT * FROM identity ORDER BY key").all(), before = all();
    db.raw.exec(MIGRATION_V26); expect(all()).toEqual(before); expect(checkDeliveryViews(db.raw)).toEqual([]); db.close();
    expect(prepareRecoveredDatabase(file, owner)).toBe(0); const raw = new Database(file); raw.exec("DROP TRIGGER work_delivery_view_no_delete"); raw.close();
    expect(() => prepareRecoveredDatabase(file, owner)).toThrow("missing protections"); db = createDatabase(file); db.close();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

describe("the private program writes it", () => {
  let s: Awaited<ReturnType<typeof sendingWorld>>, w: typeof s["w"], service: typeof s["service"];
  beforeEach(async () => { s = await sendingWorld(); ({ w, service } = s); w.seemsForeign(); service.more = { payer: PAYER, cents: 1 }; });
  afterEach(() => s.close());
  const seen = () => JSON.parse(workView(w.state.raw, "prepare_delivery", {})) as ReturnType<typeof deliveryView>;

  it("round by round, from the package to its receipt, with no word of the customer in it", async () => {
    w.page.ads = [ad(1), ad(2)]; await s.program(1); expect(seen()).toMatchObject({ total: 2, counts: { ...none, packed: 2 } }); expect(service.posts).toHaveLength(0);
    let turns = 0; service.turn = () => ++turns === 1 ? null : "lose"; service.question = keys => keys.length ? { status: 500, body: "" } : null; const books = { ...financialReport(w.state.raw), asOfMs: 0 };
    await s.program(17); expect(seen()).toMatchObject({ total: 2, counts: { ...none, delivered: 1, sending: 1 } });
    service.question = () => null; service.turn = () => null; await s.program(17); const view = seen(); expect(view.counts).toEqual({ ...none, delivered: 2 });
    for (const { sequence, state } of w.registry.sendings()) if (state === "delivered") w.registry.settleSending(w.registry.sendings()[sequence - 1].execution, { state: "accepted", receipt_sha256: RECEIPT });
    const [{ execution }] = w.registry.sendings(); w.registry.settleSending(execution, { state: "paid", payer: PAYER, cents: 1, payment: `0x${"d".repeat(64)}:7` });
    publishDeliveries(w.state.raw, w.registry); expect(seen().counts).toEqual({ ...none, delivered: 2, accepted: 2, paid: 1 }); expect({ ...financialReport(w.state.raw), asOfMs: 0 }).toEqual(books);
    const everything = JSON.stringify([w.state.raw.prepare("SELECT * FROM work_delivery_views").all(), seen()]), secret = [...w.registry.sendings(), ...w.registry.deliveries()].flatMap(row => [row.recipient, row.package_sha256, "receipt_sha256" in row ? row.receipt_sha256 : null]);
    for (const word of [...secret, PAYER, "job-1", "ORD-", "Orders", "Paper pad", w.source.origin, w.root, ...w.registry.executions().map(row => row.result_sha256), "d".repeat(64)]) if (word) expect(everything).not.toContain(word);
    const before = w.state.raw.serialize(); seen(); expect(w.state.raw.serialize()).toEqual(before);
  });
  it("also in the mode that sends nothing, and the owner's cancel is seen after the next round", async () => {
    w.page.ads = [ad(1)]; await s.program(1, { execute: true }); expect(seen().counts).toEqual({ ...none, packed: 1 }); w.registry.cancel(1); expect(seen().counts.packed).toBe(1);
    await s.program(1, { execute: true }); expect(seen()).toMatchObject({ counts: { ...none, withdrawn: 1 }, newest: [{ reason: "cancelled" }] });
  });
  it("also after a round that only takes jobs, where a result was cancelled", async () => {
    w.page.ads = [ad(1)]; await s.program(1, { execute: true }); w.registry.cancel(1); await s.program(1, { execute: false }); expect(seen()).toMatchObject({ counts: { ...none, withdrawn: 1 }, newest: [{ reason: "cancelled" }] });
  });
  it("with the time of what happened last, when a kill kept it from being written for a while", async () => {
    w.page.ads = [ad(1)]; await s.program(1, { execute: true }); w.later(15); const [{ execution, packed }] = w.registry.waiting();
    w.registry.startSending(execution, { sha256: packed!.package_sha256!, bytes: packed!.package_bytes! }); w.later(1); w.registry.cancel(1); const { at_ms } = w.registry.deliveries().at(-1)!;
    await s.program(1, { execute: true }); expect(seen().newest).toEqual([expect.objectContaining({ state: "sending", withdrawn: "cancelled", atMs: at_ms })]);
  });
  it("later when the agent's database is busy: the package goes out all the same, once", async () => {
    w.page.ads = [ad(1)]; await s.program(1); w.later(15); const other = new Database(w.file, { timeout: 0 });
    service.turn = () => { other.exec("BEGIN IMMEDIATE"); return null; }; await s.program(1); expect(s.course()).toEqual(["sending", "delivered"]); expect(seen().counts).toEqual({ ...none, packed: 1 });
    other.exec("ROLLBACK"); other.close(); service.turn = () => null; await s.program(1); expect(seen().counts).toEqual({ ...none, delivered: 1 }); expect(service.posts).toHaveLength(1);
  }, 30_000);
  it("not for the results from before a restore of the agent's database", async () => {
    w.page.ads = [ad(1)]; await s.program(1); w.state.raw.transaction(() => rotateWorkEpoch(w.state.raw)).immediate(); await s.program(17);
    expect(s.course()).toEqual(["sending", "delivered"]); expect(seen().total).toBe(0);
  });
});
