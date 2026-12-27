"""Shared by the scripts that take away one protection at a time: each must be noticed by the shipped tests. Every file is put back."""
import os
import subprocess
import sys
import tempfile


def bite(cases, tests, args):
    """`cases`: (label, path, old text, new text). `args`: [--part I/N] [word ...]. Exits with an error when one survives."""
    part, parts = 0, 1
    if args[:1] == ["--part"]:
        part, parts = (int(each) for each in args[1].split("/"))
        part -= 1
        args = args[2:]
    wrong = [f"{label} ({path.read_text().count(old)} matches)" for label, path, old, _new in cases if path.read_text().count(old) != 1]
    if wrong:
        sys.exit("The code changed, so these cases must too: " + "; ".join(wrong))
    chosen = [case for i, case in enumerate(cases) if i % parts == part and (not args or any(word.lower() in case[0].lower() for word in args))]
    survived = []
    for label, path, old, new in chosen:
        original = path.read_text()
        changed = original.replace(old, new)
        if "fs." in new and 'import fs from "node:fs";' not in original:
            changed = 'import fs from "node:fs";\n' + changed
        try:
            path.write_text(changed)
            with tempfile.TemporaryDirectory() as home:
                run = subprocess.run(["pnpm", "exec", "vitest", "run", "--bail=1", *tests], capture_output=True, text=True, env={**os.environ, "HOME": home})
        finally:
            path.write_text(original)
        output = run.stdout + run.stderr
        broken = any(word in output for word in ("Transform failed", "SyntaxError", "ReferenceError", "PARSE_ERROR", "No test files found"))
        # With --bail a run can end before the failed test is printed. The summary shows that the tests did run.
        noticed = run.returncode != 0 and not broken and "Test Files" in output
        print("noticed " if noticed else "BROKEN  " if broken else "SURVIVED", label, flush=True)
        if not noticed:
            survived.append(label)
    print(f"{len(chosen) - len(survived)} of {len(chosen)} noticed", flush=True)
    if survived:
        print("Gaps: " + "; ".join(survived), flush=True)
    sys.exit(bool(survived))
