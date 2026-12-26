import Database from "better-sqlite3";
import { expect, it } from "vitest";
import { createDatabase, requireWorkCommandSchema } from "../state/database.js";
import { MIGRATION_V24 } from "../state/schema.js";

it("fresh migration 24 installs the three logs without writing a recovery epoch", () => {
  const state = createDatabase(":memory:");
  try {
    requireWorkCommandSchema(state.raw);
    for (const table of ["work_epochs", "work_commands", "work_results"]) {
      expect(state.raw.prepare(`SELECT * FROM ${table}`).all()).toEqual([]);
    }
  } finally { state.close(); }
});
for (const name of ["epoch", "command", "result"]) {
  for (const action of ["next", "no_update", "no_delete"]) {
    it(`migration includes exact independent work_${name}_${action} protection`, () => {
      const db = new Database(":memory:");
      try {
        db.exec(MIGRATION_V24);
        const trigger = `work_${name}_${action}`;
        const sql = db.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name=?").pluck().get(trigger);
        expect(sql).toBeTruthy(); expect(MIGRATION_V24).toContain(sql);
        db.exec(`DROP TRIGGER ${trigger}`);
        expect(() => requireWorkCommandSchema(db)).toThrow();
      } finally { db.close(); }
    });
  }
}
