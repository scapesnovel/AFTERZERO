import type { Database } from "better-sqlite3";

const MAX_AGE_MS = 5 * 60_000;

interface CachedBalance {
  lastChecked: string;
  creditsCents?: number;
  usdcBalance?: number;
}

function usable(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** Routing context only. Read both fields atomically; never renew the write time. */
export function readCachedBalance(db: Database, now = Date.now()): CachedBalance | undefined {
  try {
    const row = db.prepare("SELECT value, updated_at FROM kv WHERE key = ?")
      .get("last_known_balance") as { value: unknown; updated_at: unknown } | undefined;
    if (!row || typeof row.value !== "string" || typeof row.updated_at !== "string") return;

    // setKV uses SQLite datetime('now'), UTC to whole seconds. Reject date rollover.
    const lastChecked = row.updated_at.replace(" ", "T") + ".000Z";
    const written = Date.parse(lastChecked);
    const age = now - written;
    if (!Number.isFinite(age) || age < 0 || age > MAX_AGE_MS ||
        new Date(written).toISOString().slice(0, 19).replace("T", " ") !== row.updated_at) return;

    const data: unknown = JSON.parse(row.value);
    if (!data || typeof data !== "object") return;
    const { creditsCents, usdcBalance } = data as Record<string, unknown>;
    if (!usable(creditsCents) && !usable(usdcBalance)) return;
    return {
      lastChecked,
      creditsCents: usable(creditsCents) ? creditsCents : undefined,
      usdcBalance: usable(usdcBalance) ? usdcBalance : undefined,
    };
  } catch {
    return undefined;
  }
}
