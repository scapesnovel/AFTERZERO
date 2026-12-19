/** Local process lifetime. Never enter the signed loop, even on an inference error. */
import { setTimeout as delay } from "node:timers/promises";
import type { LocalConfig } from "../types.js";
import { resolvePath } from "../config.js";
import { LOCAL_INTERVAL_MS } from "../heartbeat/local.js";
import { createLogger } from "../observability/logger.js";
import { createDatabase } from "../state/database.js";
import { createLocalCycle, LOCAL_WAIT_HINT } from "./local-cycle.js";

const logger = createLogger("local");

export async function runLocal(config: LocalConfig, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  const db = createDatabase(resolvePath(config.dbPath));
  try {
    const cycle = createLocalCycle(config, db);
    logger.info(`Backend: local. Local ID: ${cycle.identity.id}`);
    let lastPause: string | undefined;
    while (!signal.aborted) {
      db.setKV("local_state", cycle.model ? "running" : "waiting");
      try {
        const result = await cycle.runOnce(signal);
        if (result.status === "waiting") {
          if (lastPause !== "no_model") logger.info(LOCAL_WAIT_HINT);
          lastPause = "no_model";
        } else if (result.status === "paused") {
          db.setKV("local_state", "waiting");
          if (result.reason !== lastPause && result.reason !== "conserve") {
            logger.info(result.reason === "rate_limited"
              ? "Local model rate limited. Waiting for the retry window."
              : "Local heartbeat unavailable. Check its schedule and the state database.");
          }
          lastPause = result.reason;
        } else if (result.status === "recorded") {
          lastPause = undefined;
          logger.info(`Recorded local turn ${result.turn.id} (${result.turn.toolCalls.length} tool calls).`);
        }
      } catch {
        if (signal.aborted) break;
        // An upstream error can contain a prompt or the response body. Do not echo it.
        db.setKV("local_state", "retrying");
        if (lastPause !== "retrying") {
          logger.warn("Local cycle failed. Check the model server and database. Retrying in one minute.");
        }
        lastPause = "retrying";
      }

      // Delay *after* completion: a slow model must never overlap the next request.
      try {
        await delay(LOCAL_INTERVAL_MS, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
    db.setKV("local_state", "stopped");
  } finally {
    db.close();
  }
}
