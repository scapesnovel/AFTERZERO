"""Independent E4c.1 mutation review. Run from an AFTERZERO checkout.

Temporarily weakens every new table CHECK, every trigger body, and each independent
insert-guard clause, plus coordination/recovery checks. A surviving mutation is a
test-coverage gap, not permission to remove the protection. Restores files always.
Uses only the candidate's shipped tests; no reviewer-only assertions hide gaps.
"""
import os
import pathlib
import re
import subprocess
import sys
import tempfile

SCHEMA = pathlib.Path("src/state/schema.ts")
COMMANDS = pathlib.Path("src/economy/work/commands.ts")
CHECKPOINT = pathlib.Path("src/state/checkpoint-db.ts")
TESTS = [str(path) for path in sorted(pathlib.Path("src/__tests__").glob("work-command*.test.ts"))]
TESTS += ["src/__tests__/work-coordination-schema.test.ts"]
cases = []
text = SCHEMA.read_text()
start = text.index("export const MIGRATION_V24")
section = text[start:]

# Balanced-parenthesis extraction: CAST/length/substr expressions nest inside CHECK.
for match in re.finditer(r"\bCHECK \(", section):
    left = start + match.start()
    opening = text.index("(", left)
    depth, end = 1, opening + 1
    while depth:
        depth += (text[end] == "(") - (text[end] == ")")
        end += 1
    table = re.findall(r"CREATE TABLE (\w+)", text[start:left])[-1]
    column = text[text.rfind("\n", start, left) + 1:left].strip().split()[0]
    anchor = text.rfind("CREATE TABLE ", start, left)
    cases.append((f"CHECK {table}.{column}", SCHEMA, text[anchor:end], text[anchor:left] + "CHECK (1)", False))

for trigger in re.finditer(r"CREATE TRIGGER (work_(?:epoch|command|result)_\w+)[\s\S]*?END;", section):
    old = trigger.group(0)
    weakened = re.sub(r"SELECT RAISE\(ABORT, '[^']*'\);", "SELECT 1;", old)
    cases.append((f"trigger {trigger.group(1)}", SCHEMA, old, weakened, "_next" in trigger.group(1)))

for label, old in [
    ("epoch sequence", "NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_epochs)"),
    ("epoch unique", "EXISTS (SELECT 1 FROM work_epochs WHERE epoch = NEW.epoch)"),
    ("command cap", "NEW.sequence > 100000"),
    ("command sequence", "NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_commands)"),
    ("command call unique", "EXISTS (SELECT 1 FROM work_commands WHERE turn_id = NEW.turn_id AND call_sha256 = NEW.call_sha256)"),
    ("command owner", "NEW.owner IS NOT (SELECT value FROM identity WHERE key = 'localId')"),
    ("command epoch", "NEW.epoch IS NOT (SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1)"),
    ("result sequence", "NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_results)"),
    ("result command unique", "EXISTS (SELECT 1 FROM work_results WHERE command = NEW.command)"),
    ("result command epoch", "NOT EXISTS (SELECT 1 FROM work_commands WHERE sequence = NEW.command AND epoch = NEW.epoch)"),
    ("result code", "NEW.code NOT IN (1, 2, 3, 4)"),
    ("result paired outcome", "(NEW.outcome_sha256 IS NULL) IS NOT (NEW.outcome_digest IS NULL)"),
    ("result total cap", "NEW.total > 100000"),
    ("result count conservation", "NEW.accepted + NEW.held + NEW.deferred > NEW.total"),
    ("find closed arguments", "NEW.source IS NOT NULL AND (NEW.ref, NEW.revision, NEW.last_step) IS (NULL, NULL, NULL)"),
    ("assess closed arguments", "NEW.source IS NULL AND NEW.ref IS NOT NULL AND NEW.revision BETWEEN 1 AND 256 AND NEW.last_step IS NOT NULL"),
    ("plan closed arguments", "(NEW.source, NEW.ref, NEW.revision, NEW.last_step) IS (NULL, NULL, NULL, NULL)"),
]:
    if label == "command cap":
        # First occurrence is command, second is result: separately target both full lines.
        for table in ("work_commands", "work_results"):
            full = f"NEW.sequence > 100000 OR NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM {table})"
            cases.append((f"{table} cap", SCHEMA, full, full.replace("NEW.sequence > 100000", "0"), True))
    else:
        cases.append((label, SCHEMA, old, "1" if "closed arguments" in label else "0", False))

for label, path, old, new in [
    ("restore rotates epoch", CHECKPOINT, "      rotateWorkEpoch(db);", ""),
    ("restore validates coordination", CHECKPOINT,
     "  if (version >= 24) { requireWorkCommandSchema(db); checkCommands(db); }", ""),
    ("epoch entropy", COMMANDS, 'epoch: randomBytes(32).toString("hex")', 'epoch: "a".repeat(64)'),
    ("epoch transaction", COMMANDS, 'if (!db.inTransaction) throw new Error("Recovery epoch requires a transaction.");', ""),
    ("chain digest", COMMANDS,
     'if (row.sequence !== (before?.sequence ?? 0) + 1 || row.digest !== digestOf(tag, fields, row, before))',
     'if (row.sequence !== (before?.sequence ?? 0) + 1)'),
    ("chain sequence", COMMANDS,
     'if (row.sequence !== (before?.sequence ?? 0) + 1 || row.digest !== digestOf(tag, fields, row, before))',
     'if (row.digest !== digestOf(tag, fields, row, before))'),
    ("committed turn", COMMANDS, 'JOIN turns t ON t.id = c.turn_id WHERE t.id = ?', 'JOIN turns t ON 1=1 WHERE t.id = ?'),
    ("committed call digest", COMMANDS, 'callDigest(call.id) === row.callSha256', "true"),
    ("committed tool name", COMMANDS,
     'call.name === ({ 1: "find_work", 2: "assess_work", 3: "plan_work" } as const)[row.kind]', "true"),
    ("historical result excludes drain", COMMANDS,
     'AND NOT EXISTS (SELECT 1 FROM work_results WHERE command = work_commands.sequence)', ""),
    ("drain current epoch", COMMANDS, 'WHERE epoch = ? AND NOT EXISTS', 'WHERE (epoch = ? OR 1=1) AND NOT EXISTS'),
    ("result retry matches", COMMANDS,
     'RESULT.filter(key => key !== "sequence").some(key => old[key] !== values[key])', "false"),
    ("result display bounded", COMMANDS, 'limit > 50', 'limit > 51'),
    ("command read bounded", COMMANDS, 'limit > 250', 'limit > 251'),
    ("command requires identity", COMMANDS, 'if (!owner) throw new Error("Work commands require a local identity.");', ""),
    ("API command cap", COMMANDS, 'if ((before?.sequence ?? 0) >= 100000) throw new Error("Work command log is full.");', ""),
    ("result read integral", COMMANDS, 'if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)', 'if (limit < 1 || limit > 50)'),
    ("command read integral", COMMANDS, 'if (!Number.isSafeInteger(limit) || limit < 1 || limit > 250)', 'if (limit < 1 || limit > 250)'),
    ("result read minimum", COMMANDS, 'if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)', 'if (!Number.isSafeInteger(limit) || limit > 50)'),
    ("command read minimum", COMMANDS, 'if (!Number.isSafeInteger(limit) || limit < 1 || limit > 250)', 'if (!Number.isSafeInteger(limit) || limit > 250)'),
    ("drain refuses uncommitted transaction", COMMANDS,
     'if (db.inTransaction) throw new Error("Drain work commands outside the turn transaction.");', ""),
    ("drain single snapshot", COMMANDS,
     'throw new Error("Drain work commands outside the turn transaction.");\n  return db.transaction(() => {',
     'throw new Error("Drain work commands outside the turn transaction.");\n  return (() => {'),
    ("touched row exact sequence", COMMANDS,
     'if (sequence !== undefined && row?.sequence !== sequence) return damaged();', ""),
    ("touched row sequence", COMMANDS,
     'row && (row.sequence !== (before?.sequence ?? 0) + 1 || row.digest !== digestOf(tag, fields, row, before))',
     'row && (row.digest !== digestOf(tag, fields, row, before))'),
    ("touched row digest", COMMANDS,
     'row && (row.sequence !== (before?.sequence ?? 0) + 1 || row.digest !== digestOf(tag, fields, row, before))',
     'row && (row.sequence !== (before?.sequence ?? 0) + 1)'),
    ("newest command owner", COMMANDS, 'if (before && before.owner !== owner) return damaged();', ""),
    ("result touched command relation", COMMANDS,
     'if (!command || command.epoch !== input.epoch || command.owner !== readLocalIdentity({ raw: db })?.id) return damaged();', ""),
    ("idempotent result digest", COMMANDS,
     'checkedRow<Result>(db, "work_results", RESULT, "work-result-1", old.sequence);', ""),
]:
    cases.append((label, path, old, new, label == "API command cap"))

filters = sys.argv[1:]
survived, count = [], 0
for name, path, old, new, needs_cap in cases:
    if filters and not any(token.lower() in name.lower() for token in filters):
        continue
    original = path.read_text()
    if original.count(old) != 1:
        sys.exit(f"Update mutation for changed source ({original.count(old)} matches): {name}")
    count += 1
    try:
        path.write_text(original.replace(old, new))
        with tempfile.TemporaryDirectory() as home:
            command = ["pnpm", "exec", "vitest", "run", "--bail=1", *TESTS]
            if not needs_cap:
                command += ["-t", "^(?!.*100000 commands)"]
            run = subprocess.run(command, capture_output=True, text=True, env={**os.environ, "HOME": home})
    finally:
        path.write_text(original)
    print(("noticed " if run.returncode else "SURVIVED"), name, flush=True)
    if run.returncode == 0:
        survived.append(name)
print(f"{count - len(survived)} of {count} noticed", flush=True)
if survived:
    print("Coverage gaps: " + "; ".join(survived), flush=True)
sys.exit(bool(survived))
