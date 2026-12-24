import type Database from "better-sqlite3";
import * as schema from "../state/schema.js";

/** Apply the shipped DDL to an empty database, without running the current startup path. */
export function installThrough(old: Database.Database, version: 11 | 13 | 14 | 15 | 16 | 17 | 18 | 19): void {
  old.exec(schema.CREATE_TABLES);
  for (const [i, migration] of [
    schema.MIGRATION_V2, schema.MIGRATION_V3,
    [schema.MIGRATION_V4, schema.MIGRATION_V4_ALTER, schema.MIGRATION_V4_ALTER2,
      schema.MIGRATION_V4_ALTER_INBOX_STATUS, schema.MIGRATION_V4_ALTER_INBOX_RETRY,
      schema.MIGRATION_V4_ALTER_INBOX_MAX_RETRIES].join("\n"),
    schema.MIGRATION_V5, schema.MIGRATION_V6, schema.MIGRATION_V7, schema.MIGRATION_V8,
    schema.MIGRATION_V9 + schema.MIGRATION_V9_ALTER_CHILDREN_ROLE,
    schema.MIGRATION_V10, schema.MIGRATION_V11, schema.MIGRATION_V12,
    schema.MIGRATION_V13, schema.MIGRATION_V14, schema.MIGRATION_V15, schema.MIGRATION_V16,
    schema.MIGRATION_V17, schema.MIGRATION_V18, schema.MIGRATION_V19,
  ].slice(0, version - 1).entries()) {
    old.exec(migration);
    old.prepare("INSERT INTO schema_version(version) VALUES (?)").run(i + 2);
  }
}

/** The current dispatcher expects a migrated DB. Seed the original v13 columns directly. */
export function priorRequest(db: Database.Database, id: string): void {
  const now = Date.now();
  db.prepare(`INSERT INTO approvals(id,tool,fingerprint,created,expires) VALUES (?,?,?,?,?)`)
    .run(id, "placeholder", id, now, now + 60_000);
}
