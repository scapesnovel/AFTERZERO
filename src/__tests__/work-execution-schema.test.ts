import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createDatabase, applyMigrations, requireWorkExecutionSchema } from "../state/database.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { rotateWorkEpoch } from "../economy/work/commands.js";
import { checkExecutionViews, executionView } from "../economy/work/execution-views.js";
import { prepareRecoveredDatabase } from "../state/checkpoint-db.js";

it("upgrades schema 24 preserving all pre-existing records and adds guarded STRICT metadata", () => {
  const db = createDatabase(":memory:");
  try {
    getOrCreateLocalIdentity(db);
    db.raw.exec("DROP TABLE work_delivery_views; DROP TABLE work_execution_views; DELETE FROM schema_version WHERE version > 24;");
    const before = db.raw.prepare("SELECT * FROM identity ORDER BY key").all();
    applyMigrations(db.raw);
    expect(db.raw.prepare("SELECT max(version) FROM schema_version").pluck().get()).toBe(26);
    expect(db.raw.prepare("SELECT * FROM identity ORDER BY key").all()).toEqual(before);
    requireWorkExecutionSchema(db.raw);
    expect(db.raw.prepare<[], string>("SELECT sql FROM sqlite_schema WHERE name='work_execution_views'").pluck().get()).toContain("STRICT");
    expect(checkExecutionViews(db.raw)).toEqual([]);
  } finally { db.close(); }
});
it("validates schema 25 during checkpoint recovery and rotates its epoch", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "execution-schema-")), file = path.join(root, "state.db");
  let db = createDatabase(file);
  try {
    const identity = getOrCreateLocalIdentity(db), owner = `${identity.id}/${identity.createdAt}`, old = db.raw.transaction(() => rotateWorkEpoch(db.raw).epoch).immediate();
    db.close();
    expect(prepareRecoveredDatabase(file, { backend: "local", subject: owner })).toBe(0);
    db = createDatabase(file);
    expect(db.raw.prepare("SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1").pluck().get()).not.toBe(old);
    expect(executionView(db.raw).total).toBe(0);
  } finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
