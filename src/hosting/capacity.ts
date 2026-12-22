/** Synchronous local measurements only. Missing, inconsistent or unsupported readings stay unknown. */
import fs from "node:fs";
import os from "node:os";
import type Database from "better-sqlite3";
import type { Capacity } from "./review.js";

function used(read: () => [number, number]): number | null {
  try {
    const [available, total] = read();
    if (Number.isSafeInteger(available) && Number.isSafeInteger(total) &&
        total > 0 && available >= 0 && available <= total) {
      return Number((BigInt(total - available) * 100n) / BigInt(total));
    }
  } catch { /* No inference from a failed local probe. */ }
  return null;
}

export function measureCapacity(db: Database.Database): Capacity {
  return {
    memoryUsedPct: used(() => {
      const limit = process.constrainedMemory?.();
      if (limit && limit < os.totalmem()) return [process.availableMemory(), limit];
      return [os.freemem(), os.totalmem()];
    }),
    diskUsedPct: db.memory ? null : used(() => {
      const { bavail, blocks } = fs.statfsSync(db.name);
      return [bavail, blocks];
    }),
  };
}
