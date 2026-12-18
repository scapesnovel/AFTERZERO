/** Durable local liveness only. Do not enumerate, run or clean up any signed schedule. */
import type { AutomatonDatabase } from "../types.js";
import { getHeartbeatTask, updateHeartbeatSchedule } from "../state/database.js";
import { LeasedTasks } from "./scheduler.js";

export const LOCAL_HEARTBEAT = "local_heartbeat";
export const LOCAL_INTERVAL_MS = 60_000;

class LocalHeartbeat extends LeasedTasks {
  constructor(private readonly state: AutomatonDatabase) {
    super(state.raw);
    this.db.prepare(`INSERT OR IGNORE INTO heartbeat_schedule
      (task_name, cron_expression, interval_ms, max_retries) VALUES (?, '', ?, 0)`)
      .run(LOCAL_HEARTBEAT, LOCAL_INTERVAL_MS);
  }

  override acquireLease(taskName: string): boolean {
    // Recheck due time inside the write lock. A second process may already have ticked.
    return this.db.transaction(() => {
      const row = getHeartbeatTask(this.db, taskName);
      if (!row?.enabled) return false;
      const now = Date.now();
      if (row.lastRunAt && now - Date.parse(row.lastRunAt) < LOCAL_INTERVAL_MS) return false;
      if (row.leaseOwner) {
        if (!row.leaseExpiresAt || !(Date.parse(row.leaseExpiresAt) <= now)) return false;
        updateHeartbeatSchedule(this.db, taskName, { leaseOwner: null, leaseExpiresAt: null });
      }
      return super.acquireLease(taskName);
    }).immediate();
  }

  tick(): Promise<boolean> {
    return this.runLeased(LOCAL_HEARTBEAT, async () => {
      this.state.setKV("local_last_heartbeat", new Date().toISOString());
      return { shouldWake: false };
    });
  }
}

/** Only a local tick is exposed, never the generic task runner. */
export function createLocalHeartbeat(db: AutomatonDatabase): { tick(): Promise<boolean> } {
  const heartbeat = new LocalHeartbeat(db);
  return { tick: () => heartbeat.tick() };
}
