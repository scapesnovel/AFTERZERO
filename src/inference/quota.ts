import type { Database } from "better-sqlite3";

export interface QuotaLimits {
  maxRequestsPerMinute: number;
  maxTokensPerMinute: number;
  maxRequestsPerDay?: number;
  maxTokensPerDay?: number;
}

interface Counters {
  minute: number;
  requests: number;
  tokens: number;
  day: number;
  dailyRequests: number;
  dailyTokens: number;
  retryAt: number;
}

function count(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
}

/** Fixed UTC windows. A missing cap is not evidence that a service is free. */
export class ProviderQuota {
  private readonly memory = new Map<string, string>();

  constructor(private readonly db?: Database) {}

  // Reserve synchronously before yielding to a transport. No credit for a failed or
  // unmetered attempt. A late reply may adjust its own day, never a new minute.
  reserve(id: string, limits: QuotaLimits, estimate: number): ((actual: number) => void) | undefined {
    if (!count(estimate) || !estimate) throw new Error("Invalid token reservation");
    return this.update(id, (row, now) => {
      const { maxRequestsPerMinute: rpm, maxTokensPerMinute: tpm,
        maxRequestsPerDay: rpd = Number.MAX_SAFE_INTEGER,
        maxTokensPerDay: tpd = Number.MAX_SAFE_INTEGER } = limits;
      if (![rpm, tpm, rpd, tpd].every(count)) throw new Error("Invalid provider limits");
      if (now < row.retryAt || row.requests >= rpm || row.dailyRequests >= rpd ||
          estimate > tpm - row.tokens || estimate > tpd - row.dailyTokens) return;

      row.requests++;
      row.dailyRequests++;
      row.tokens += estimate;
      row.dailyTokens += estimate;
      const { minute, day } = row;
      let settled = false;
      return (actual: number) => {
        if (settled || !count(actual) || actual === 0) return;
        this.update(id, (current) => {
          const adjust = (total: number) => Math.min(Number.MAX_SAFE_INTEGER, total - estimate + actual);
          if (current.minute === minute) current.tokens = adjust(current.tokens);
          if (current.day === day) current.dailyTokens = adjust(current.dailyTokens);
        });
        settled = true;
      };
    });
  }

  coolDown(id: string, retryAt?: number): void {
    this.update(id, (row, now) => {
      const until = count(retryAt) && retryAt > now ? retryAt : now + 60_000;
      row.retryAt = Math.max(row.retryAt, until);
    });
  }

  private update<T>(id: string, change: (row: Counters, now: number) => T): T {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id)) throw new Error("Invalid provider ID");
    const key = `inference_quota:v1:${id}`;
    const db = this.db;
    const apply = (): T => {
      const now = Date.now();
      const minute = Math.floor(now / 60_000);
      const day = Math.floor(now / 86_400_000);
      const saved = db ? db.prepare("SELECT value FROM kv WHERE key = ?").pluck().get(key) : this.memory.get(key);
      const row: Counters = { minute, requests: 0, tokens: 0, day, dailyRequests: 0, dailyTokens: 0, retryAt: 0 };
      if (saved !== undefined) {
        let data: unknown;
        try { data = typeof saved === "string" ? JSON.parse(saved) : null; } catch { data = null; }
        if (!data || typeof data !== "object") throw new Error("Invalid quota state");
        for (const field of Object.keys(row) as (keyof Counters)[]) {
          const value = (data as Record<string, unknown>)[field];
          if (!count(value)) throw new Error("Invalid quota state");
          row[field] = value;
        }
        if (row.minute > minute || row.day !== Math.floor(row.minute / 1440)) {
          throw new Error("Invalid quota window");
        }
        if (row.minute !== minute) Object.assign(row, { minute, requests: 0, tokens: 0 });
        if (row.day !== day) Object.assign(row, { day, dailyRequests: 0, dailyTokens: 0 });
      }
      const result = change(row, now);
      const value = JSON.stringify(row);
      if (value !== saved) {
        if (db) {
          const written = db.prepare("INSERT OR REPLACE INTO kv (key, value, updated_at) VALUES (?, ?, datetime('now'))")
            .run(key, value);
          if (written.changes !== 1) throw new Error("Quota write failed");
        } else this.memory.set(key, value);
      }
      return result;
    };
    return db ? db.transaction(apply).immediate() : apply();
  }
}
