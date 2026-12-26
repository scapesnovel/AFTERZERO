"""Purpose: before a database version is pushed, see whether the one after it would break a test that is already there (26.12.2026,
E4b; decided after E4a, where that was only noticed later). Adds an empty next migration, which is never committed.
Run in a throwaway clone: python3 scripts/debug/next-schema-trial.py && pnpm typecheck && pnpm exec vitest run
"""
import pathlib, re
schema, database = pathlib.Path("src/state/schema.ts"), pathlib.Path("src/state/database.ts")
def swap(text, old, new):
    if text.count(old) != 1: raise SystemExit(f"Stands there {text.count(old)} times, update this script: {old!r}")
    return text.replace(old, new)
text = schema.read_text(); now = int(re.search(r"export const SCHEMA_VERSION = (\d+);", text)[1]); then = now + 1
schema.write_text(swap(text, f"export const SCHEMA_VERSION = {now};", f"export const SCHEMA_VERSION = {then};") + f"""
/** V{then} (trial): one more table that only grows. */
export const MIGRATION_V{then} = `
  CREATE TABLE schema_trial (sequence INTEGER PRIMARY KEY, at_ms INTEGER NOT NULL) STRICT;
  CREATE TRIGGER schema_trial_no_update BEFORE UPDATE ON schema_trial BEGIN SELECT RAISE(ABORT, 'immutable'); END;
`;
""")
text = swap(database.read_text(), f"  MIGRATION_V{now},\n", f"  MIGRATION_V{now},\n  MIGRATION_V{then},\n")
last = f"      apply: () => db.exec(MIGRATION_V{now}),\n    }},\n"
database.write_text(swap(text, last, last + f"    {{\n      version: {then},\n      apply: () => db.exec(MIGRATION_V{then}),\n    }},\n"))
print(f"Trial version {then} added. Never commit it.")
