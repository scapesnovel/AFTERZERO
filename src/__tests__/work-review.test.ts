/** The separate review of E4a (34.9), by someone who did not write the code: its four findings first, then what held. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDatabase, requireWorkSchema } from "../state/database.js";
import { checkpointDatabase, prepareRecoveredDatabase } from "../state/checkpoint-db.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { receiveRequest, reviseRequest, checkRequest, readRequest, listRequests } from "../economy/work/store.js";
import { FACTS, type WorkFacts } from "../economy/work/request.js";
import { installThrough } from "./schema-fixture.js";
import { MIGRATION_V20, MIGRATION_V21 } from "../state/schema.js";

let db: Database.Database, folder: string, file: string;
const now = Date.parse("2026-12-26T11:00Z");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const facts: WorkFacts = {
  kind: "synthetic", source: "o0001", sourceRefSha256: hash("request"), evidence: "terms",
  termsSha256: hash("terms"), observed: "2026-12-26T10:00Z", skill: "cleanup", scope: "match",
  taskSha256: hash("task"), inputSha256: null, rights: "clear", ai: "allowed", access: "ready",
  due: "open", minutes: 10, maxMinutes: 20, grossCents: 1000, feeBps: 0, feesCents: 0,
  minimumCents: 0, delayMinutes: 0, payout: "verified", upfrontCents: 0, balanceCents: 0,
};
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "work-review-"));
  file = join(folder, "state.db");
  const state = createDatabase(file);
  db = state.raw;
  getOrCreateLocalIdentity(state);
  vi.spyOn(Date, "now").mockReturnValue(now);
});
afterEach(() => {
  vi.restoreAllMocks();
  if (db.open) db.close();
  rmSync(folder, { recursive: true, force: true });
});

it("finding: a guard replaced by one that does nothing is refused on read, backup and restore", async () => {
  const record = receiveRequest(db, facts);
  const copy = join(folder, "copy.db");
  const owner = await checkpointDatabase(file, copy, { backend: "local" });
  const corruption = "DROP TRIGGER work_request_no_update; CREATE TRIGGER work_request_no_update BEFORE UPDATE ON work_requests BEGIN SELECT 1; END";
  db.exec(corruption);
  const staged = new Database(copy);
  staged.exec(corruption);
  staged.close();
  const refused = (run: () => unknown) => { try { run(); return false; } catch { return true; } };
  const schema = refused(() => requireWorkSchema(db)), read = refused(() => readRequest(db, record.ref));
  const restore = refused(() => prepareRecoveredDatabase(copy, owner));
  let backup = false;
  try { await checkpointDatabase(file, join(folder, "damaged-copy.db"), { backend: "local" }); } catch { backup = true; }
  expect({ schema, read, backup, restore }).toEqual({ schema: true, read: true, backup: true, restore: true });
});

it("finding: damage to the older request never releases its duplicate as ready", () => {
  const first = receiveRequest(db, facts);
  checkRequest(db, first.ref, first.step);
  const second = receiveRequest(db, { ...facts, sourceRefSha256: hash("second") });
  expect(readRequest(db, second.ref).reasons).toEqual(["duplicate"]);
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_request_no_update'").pluck().get()!;
  db.exec(`DROP TRIGGER work_request_no_update; UPDATE work_requests SET task_sha256='${hash("damage")}' WHERE ref='${first.ref}'; ${sql}`);
  const before = db.prepare("SELECT * FROM work_events").all();
  expect(() => checkRequest(db, second.ref, second.step)).toThrow(/Damaged/);
  expect(db.prepare("SELECT * FROM work_events").all()).toEqual(before);
});

it("finding: a late copy of the first facts after a revision returns the record that exists", () => {
  const first = receiveRequest(db, facts);
  reviseRequest(db, first.ref, first.step, { ...facts, inputSha256: hash("input") });
  expect(receiveRequest(db, facts).created).toBe(false);
});

it("a damaged exclusion frees no duplicate, and stops unrelated requests too", () => {
  const first = receiveRequest(db, facts);
  checkRequest(db, first.ref, first.step);
  const second = receiveRequest(db, { ...facts, sourceRefSha256: hash("second") });
  const third = receiveRequest(db, { ...facts, sourceRefSha256: hash("third"), taskSha256: hash("different") });
  checkRequest(db, third.ref, third.step);
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_event_no_update'").pluck().get()!;
  db.exec(`DROP TRIGGER work_event_no_update; UPDATE work_events SET state='excluded',reasons='closed'
    WHERE ref='${first.ref}' AND sequence=2; ${sql}`);
  const before = db.prepare("SELECT * FROM work_events").all();
  expect(() => checkRequest(db, second.ref, second.step)).toThrow(/Damaged/);
  expect(() => readRequest(db, third.ref)).toThrow(/Damaged/);
  expect(() => listRequests(db)).toThrow(/Damaged/);
  expect(db.prepare("SELECT * FROM work_events").all()).toEqual(before);
});

it("finding: no revision can follow one that has no step", () => {
  receiveRequest(db, facts);
  const original = db.prepare<[], Record<string, string | number | null>>("SELECT * FROM work_requests").get()!;
  const names = Object.keys(original);
  const add = (revision: number) => {
    const row = { ...original, revision, digest: hash(JSON.stringify(["work-request-1",
      original.ref, revision, original.owner, original.received_ms,
      ...FACTS.map(name => original[name.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase())]),
    ])) };
    db.prepare(`INSERT INTO work_requests (${names.join(",")}) VALUES (${names.map(name => "@" + name).join(",")})`).run(row);
  };
  add(2);
  expect(() => add(3)).toThrow(/next revision/);
});

it("readiness expires, a clock set back holds, a missing input does not, and exclusion is final", () => {
  const first = receiveRequest(db, facts);
  const ready = checkRequest(db, first.ref, first.step);
  expect(ready.ready).toBe(true);
  vi.mocked(Date.now).mockReturnValue(now + 8 * 86400000);
  expect(readRequest(db, first.ref).ready).toBe(false);
  vi.mocked(Date.now).mockReturnValue(now - 2 * 3600000);
  expect(readRequest(db, first.ref).now.reasons).toContain("future");
  vi.mocked(Date.now).mockReturnValue(now);
  const changed = reviseRequest(db, first.ref, ready.step, { ...facts, rights: "denied" });
  const excluded = checkRequest(db, first.ref, changed.step);
  expect(excluded.state).toBe("excluded");
  expect(checkRequest(db, first.ref, excluded.step).step).toBe(excluded.step);
});

it("a duplicate is held, and so is a ready request after a restore", async () => {
  const first = receiveRequest(db, facts);
  checkRequest(db, first.ref, first.step);
  const second = receiveRequest(db, { ...facts, sourceRefSha256: hash("second") });
  expect(readRequest(db, second.ref).reasons).toEqual(["duplicate"]);
  const copy = join(folder, "copy.db");
  const owner = await checkpointDatabase(file, copy, { backend: "local" });
  prepareRecoveredDatabase(copy, owner);
  const restored = new Database(copy);
  try {
    expect(readRequest(restored, first.ref).reasons).toEqual(["restored"]);
    expect(readRequest(restored, first.ref).ready).toBe(false);
  } finally { restored.close(); }
});

it("a missing guard and a changed row are refused on read", () => {
  const first = receiveRequest(db, facts);
  const sql = db.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_request_no_update'").pluck().get()!;
  db.exec("DROP TRIGGER work_request_no_update");
  expect(() => readRequest(db, first.ref)).toThrow();
  db.exec(`UPDATE work_requests SET gross_cents=1; ${sql}`);
  expect(() => readRequest(db, first.ref)).toThrow(/Damaged/);
});

it.each([13, 14, 15, 16, 17, 18, 19, 20, 21] as const)("a local checkpoint of schema %i restores without paid work", async version => {
  db.close();
  rmSync(file, { force: true });
  db = new Database(file);
  installThrough(db, version > 19 ? 19 : version as 13 | 14 | 15 | 16 | 17 | 18 | 19);
  if (version >= 20) db.exec(`${MIGRATION_V20}; INSERT INTO schema_version(version) VALUES(20)`);
  if (version >= 21) db.exec(`${MIGRATION_V21}; INSERT INTO schema_version(version) VALUES(21)`);
  db.prepare("INSERT INTO identity(key,value) VALUES ('localId',?),('localCreatedAt',?)")
    .run("12345678-1234-4234-8234-123456789012", "2026-12-26T10:00:00.000Z");
  const copy = join(folder, "copy.db");
  const owner = await checkpointDatabase(file, copy, { backend: "local" });
  expect(() => prepareRecoveredDatabase(copy, owner)).not.toThrow();
});

it("a signed checkpoint without a local identity restores", async () => {
  db.exec("DELETE FROM identity");
  const address = "0x1111111111111111111111111111111111111111";
  db.prepare("INSERT INTO identity(key,value) VALUES ('address',?),('chainType','evm')").run(address);
  const copy = join(folder, "copy.db");
  const owner = await checkpointDatabase(file, copy, { backend: "conway", walletAddress: address });
  expect(() => prepareRecoveredDatabase(copy, owner)).not.toThrow();
});

it.each([
  { ai: "unknown" }, { rights: "unknown" }, { access: "blocked" }, { upfrontCents: null },
  { upfrontCents: 1 }, { balanceCents: null }, { balanceCents: 1 }, { payout: "unknown" },
  { due: "unknown" }, { due: "2026-12-26T11:01Z" }, { maxMinutes: null },
] satisfies Partial<WorkFacts>[])("the unsafe or unknown fact %j is never ready", patch => {
  const first = receiveRequest(db, { ...facts, ...patch });
  expect(checkRequest(db, first.ref, first.step).ready).toBe(false);
});

it("a stale writer and revision 257 are refused without losing history", () => {
  let current: { readonly ref: string; readonly step: number; readonly revision: number } = receiveRequest(db, facts);
  current = checkRequest(db, current.ref, current.step);
  expect(() => reviseRequest(db, current.ref, current.step - 1, { ...facts, inputSha256: hash("stale") })).toThrow(/Another/);
  for (let revision = 2; revision <= 256; revision++) {
    current = reviseRequest(db, current.ref, current.step, { ...facts, inputSha256: hash(String(revision)) });
  }
  expect(() => reviseRequest(db, current.ref, current.step, { ...facts, inputSha256: hash("257") })).toThrow(/full/);
  expect(readRequest(db, current.ref).revision).toBe(256);
});
