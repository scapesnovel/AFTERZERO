import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AutomatonDatabase } from "../types.js";
import { createLocalHeartbeat, LOCAL_HEARTBEAT, LOCAL_INTERVAL_MS } from "../heartbeat/local.js";
import * as tick from "../heartbeat/tick-context.js";
import {
  createDatabase, getHeartbeatHistory, getHeartbeatTask, getUnconsumedWakeEvents, updateHeartbeatSchedule,
} from "../state/database.js";

let db: AutomatonDatabase;
let home: string;
const clock = new Date("2026-05-01T12:20:00.000Z");

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "local-tick-"));
  db = createDatabase(path.join(home, "db"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
  vi.spyOn(tick, "buildTickContext").mockRejectedValue(new Error("Unexpected signed tick"));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected network")));
});

afterEach(() => {
  const signedCalls = vi.mocked(tick.buildTickContext).mock.calls.length;
  const requests = vi.mocked(fetch).mock.calls.length;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  if (db.raw.open) db.close();
  fs.rmSync(home, { recursive: true, force: true });
  expect(signedCalls).toBe(0);
  expect(requests).toBe(0);
});

it("records liveness, not a model turn, balance or wake event", async () => {
  const heartbeat = createLocalHeartbeat(db);
  expect(await heartbeat.tick()).toBe(true);
  expect(db.getKV("local_last_heartbeat")).toBe(clock.toISOString());
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)).toMatchObject({
    runCount: 1, lastResult: "success", leaseOwner: null, lastRunAt: clock.toISOString(),
  });
  expect(getHeartbeatHistory(db.raw, LOCAL_HEARTBEAT)).toHaveLength(1);
  expect(getUnconsumedWakeEvents(db.raw)).toEqual([]);
  expect(db.getTurnCount()).toBe(0);
  expect(db.getKV("last_known_balance")).toBeUndefined();
  expect(db.getKV("zero_credits_since")).toBeUndefined();
});

it("does not touch signed handlers, leases, cached balances, timers or state", async () => {
  const old = ["check_credits", "check_usdc_balance", "check_social_inbox", "heartbeat_ping", "report_metrics"];
  for (const name of old) {
    db.raw.prepare(`INSERT INTO heartbeat_schedule (task_name, cron_expression, lease_owner, lease_expires_at)
      VALUES (?, '* * * * *', 'previous', '2020-01-01T00:00:00.000Z')`).run(name);
  }
  db.setAgentState("sleeping");
  db.setKV("zero_credits_since", "2020-01-01T00:00:00.000Z");
  db.setKV("last_known_balance", "old");
  const before = old.map((name) => getHeartbeatTask(db.raw, name));
  expect(await createLocalHeartbeat(db).tick()).toBe(true);
  expect(old.map((name) => getHeartbeatTask(db.raw, name))).toEqual(before);
  expect(db.getAgentState()).toBe("sleeping");
  expect(db.getKV("last_known_balance")).toBe("old");
  expect(db.getKV("zero_credits_since")).toBe("2020-01-01T00:00:00.000Z");
});

it("preserves history and due time across a database restart", async () => {
  expect(await createLocalHeartbeat(db).tick()).toBe(true);
  db.close();
  db = createDatabase(path.join(home, "db"));
  const heartbeat = createLocalHeartbeat(db);
  vi.setSystemTime(clock.getTime() + LOCAL_INTERVAL_MS - 1);
  expect(await heartbeat.tick()).toBe(false);
  vi.setSystemTime(clock.getTime() + LOCAL_INTERVAL_MS);
  expect(await heartbeat.tick()).toBe(true);
  expect(getHeartbeatHistory(db.raw, LOCAL_HEARTBEAT)).toHaveLength(2);
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)?.runCount).toBe(2);
});

it("does not register a disabled row again", async () => {
  createLocalHeartbeat(db);
  updateHeartbeatSchedule(db.raw, LOCAL_HEARTBEAT, { enabled: 0 });
  expect(await createLocalHeartbeat(db).tick()).toBe(false);
  expect(db.getKV("local_last_heartbeat")).toBeUndefined();
});

it("lets only one of two simultaneous ticks write", async () => {
  const a = createLocalHeartbeat(db);
  const b = createLocalHeartbeat(db);
  expect(await Promise.all([a.tick(), b.tick()])).toEqual([true, false]);
  expect(getHeartbeatHistory(db.raw, LOCAL_HEARTBEAT)).toHaveLength(1);
});

it("honors a live lease and recovers an expired one on the same day", async () => {
  const heartbeat = createLocalHeartbeat(db);
  updateHeartbeatSchedule(db.raw, LOCAL_HEARTBEAT, {
    leaseOwner: "stopped", leaseExpiresAt: new Date(clock.getTime() + 1).toISOString(),
  });
  expect(await heartbeat.tick()).toBe(false);
  vi.setSystemTime(clock.getTime() + 2);
  expect(await heartbeat.tick()).toBe(true);
  expect(getHeartbeatTask(db.raw, LOCAL_HEARTBEAT)?.leaseOwner).toBeNull();
});
