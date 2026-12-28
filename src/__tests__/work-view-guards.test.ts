import { beforeEach, afterEach, expect, it } from "vitest";
import { createDatabase } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { createLocalTools } from "../agent/local-tools.js";
import { workView, WORK_UNAVAILABLE } from "../economy/work/views.js";
import { receiveRequest, checkRequest } from "../economy/work/store.js";
import { nothingKnown } from "../economy/work/request.js";

let db: ReturnType<typeof createDatabase>;
beforeEach(() => { db = createDatabase(":memory:"); getOrCreateLocalIdentity(db); });
afterEach(() => db.close());
it.each(["identity", "version"])("refuses an empty work history when the local %s is missing or unsupported", what => {
  if (what === "identity") db.raw.exec("DELETE FROM identity");
  else db.raw.exec("UPDATE schema_version SET version = 999 WHERE version = (SELECT max(version) FROM schema_version)");
  for (const name of ["read_work", "find_work", "assess_work", "plan_work"] as const) {
    expect(() => workView(db.raw, name, name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {})).toThrow(WORK_UNAVAILABLE);
  }
});
it("keeps the historical/unconfirmed label on every request or plan view", () => {
  const received = receiveRequest(db.raw, nothingKnown("o0001", "a".repeat(64)));
  for (const name of ["read_work", "assess_work", "plan_work"] as const) {
    expect(JSON.parse(workView(db.raw, name, name === "assess_work" ? { ref: received.ref } : {})).acceptance).toBe("historical_unconfirmed");
  }
});
it("advertises exact source/ref schemas and argument-free execution/delivery stubs", () => {
  const definitions = createLocalTools(db, getOrCreateLocalIdentity(db)).definitions;
  const of = (name: string) => definitions.find(each => each.function.name === name)!.function.parameters;
  expect(of("find_work")).toEqual({ type: "object", additionalProperties: false, required: ["source"], properties: { source: { type: "string", pattern: "^o[0-9]{4}$" } } });
  expect(of("assess_work")).toEqual({ type: "object", additionalProperties: false, required: ["ref"], properties: { ref: { type: "string", pattern: "^r[0-9]{6}$" } } });
  for (const name of ["read_work", "plan_work", "run_work", "prepare_delivery"]) expect(of(name)).toEqual({ type: "object", additionalProperties: false, properties: {} });
});
it("never compares more than E3's 250-row bound and reports the ready row left out", () => {
  const now = Date.now(), observed = new Date(now).toISOString().slice(0, 16) + "Z";
  for (let n = 1; n <= 251; n++) {
    const hash = n.toString(16).padStart(64, "0");
    const row = receiveRequest(db.raw, {
      ...nothingKnown("o0001", hash), evidence: "terms", termsSha256: hash, taskSha256: hash, observed,
      skill: "cleanup", scope: "match", rights: "clear", ai: "allowed", access: "ready", due: "open",
      minutes: 1, maxMinutes: 1, grossCents: 100, feeBps: 0, feesCents: 0, minimumCents: 0,
      delayMinutes: n, payout: "verified", upfrontCents: 0, balanceCents: 0,
    });
    checkRequest(db.raw, row.ref, row.step);
  }
  expect(JSON.parse(workView(db.raw, "plan_work", {}))).toMatchObject({ compared: 250, left: 1 });
});

it("refuses a missing read-log guard even when both histories are empty", () => {
  db.raw.exec("DROP TRIGGER work_read_no_update");
  expect(() => workView(db.raw, "read_work", {})).toThrow(WORK_UNAVAILABLE);
});
