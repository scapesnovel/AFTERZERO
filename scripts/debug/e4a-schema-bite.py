"""Purpose: show that work-schema.test.ts (E4a, 26.12.2026) bites. Each case removes one guard or check of migration 22, or
loosens one limit by one, runs the tests that should notice, and puts the file back. A case that survives is a gap.
Run in a clone with nothing uncommitted under src/: python3 scripts/debug/e4a-schema-bite.py
"""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

path = Path("src/state/schema.ts")
original = path.read_text()
start = original.index("export const MIGRATION_V22")
prefix, sql = original[:start], original[start:]
mutations = []
for match in re.finditer(r"CREATE TRIGGER (\w+)[\s\S]*?END;", sql):
    name = match[1]
    target = ("refuses updates, deletes, replacement" if "no_" in name else
              "refuses gaps, changed ownership" if "request" in name else
              "permits exactly the planned step|refuses gaps, changed ownership")
    mutations.append((f"remove guard {name}", sql[:match.start()] + sql[match.end():], target))
for match in re.finditer(r"\bCHECK \(", sql):
    begin = match.start()
    depth, end = 1, match.end()
    while depth:
        if sql[end] == "(": depth += 1
        elif sql[end] == ")": depth -= 1
        end += 1
    line = sql[sql.rfind("\n", 0, begin) + 1:begin].strip()
    column = line.split()[0]
    table = list(re.finditer(r"CREATE TABLE (\w+)", sql[:begin]))[-1][1]
    target = rf"{table}\.{column} accepts both edges"
    expression = sql[begin:end]
    mutations.append((f"remove CHECK {table}.{column}", sql[:begin] + "CHECK (1)" + sql[end:], target))
    for bound in re.finditer(r"BETWEEN (\d+) AND (\d+)", expression):
        for group, delta in [(1, -1), (2, 1)]:
            lo, hi = begin + bound.start(group), begin + bound.end(group)
            number = int(bound[group]) + delta
            changed = sql[:lo] + str(number) + sql[hi:]
            label = f"loosen {'lower' if group == 1 else 'upper'} {table}.{column}"
            if column == "reasons" and group == 1:
                # >=1 is redundant with the wrapped empty-token check. To weaken
                # the effective lower limit, both rejections of "" must be relaxed.
                changed = changed.replace("',' || reasons || ',' NOT GLOB '*,,*'", "reasons NOT GLOB '*,,*'", 1)
                label += " (both redundant empty-string protections)"
            mutations.append((label, changed, target))
for before, after in [("NEW.ref > 'r010000'", "NEW.ref > 'r010001'"),
                      ("NEW.revision > 256", "NEW.revision > 257")]:
    assert before in sql
    mutations.append((f"loosen guard cap {before}", sql.replace(before, after, 1), "retains all 10000"))
results = []
try:
    for label, changed, target in mutations:
        path.write_text(prefix + changed)
        with tempfile.TemporaryDirectory(prefix="work-mutant-home-") as home:
            result = subprocess.run(["pnpm", "exec", "vitest", "run", "src/__tests__/work-schema.test.ts",
                                     "-t", target], env={**os.environ, "HOME": home},
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        killed = result.returncode != 0 and "AssertionError" in result.stdout
        results.append({"mutation": label, "killed_by_assertion": killed, "exit": result.returncode})
        print(json.dumps(results[-1]), flush=True)
        if not killed:
            print(result.stdout, flush=True)
finally:
    path.write_text(original)
assert all(r["killed_by_assertion"] for r in results), "A case survived, or failed for another reason"
print(f"All {len(results)} cases caught", flush=True)
