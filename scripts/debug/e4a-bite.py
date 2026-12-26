"""Purpose: show that the tests of E4a (26.12.2026) bite. Each case undoes or weakens one protection of the code, runs the
tests that should notice, and puts the file back. A case that survives is a gap in the tests.
Run in a clone with nothing uncommitted under src/: python3 scripts/debug/e4a-bite.py
"""
import os, pathlib, subprocess, sys, tempfile
STORE, REQUEST, CHECKPOINT, DATABASE = ("src/economy/work/store.ts", "src/economy/work/request.ts", "src/state/checkpoint-db.ts", "src/state/database.ts")
CASES = [
 ("a check looks at its own request only", STORE, "const history = known(histories(db, owner).get(ref)), { request, last } = history;", "const history = known(loader(db, owner)(ref) as History), { request, last } = history;"),
 ("duplicates are not looked for", STORE, "pluck().get(kind, termsSha256, taskSha256, ref) ?? null", "pluck().get(kind, termsSha256, taskSha256, 'r000000') ?? null"),
 ("an excluded request still blocks its twin", STORE, "IS NOT 'excluded'", "IS NOT 'nothing'"),
 ("a check does not name the last step", STORE, "    expect(history, step);\n    const record", "    const record"),
 ("a revision does not name the last step", STORE, "    expect(history, step);\n    if (request.source", "    if (request.source"),
 ("a late copy counts as changed facts", STORE, "history.revisions.some(row => same(row, facts))", "same(history.request, facts)"),
 ("a recorded ready is believed", STORE, 'ready: last.state === "ready" && found.state === "ready"', 'ready: last.state === "ready"'),
 ("the digest of a request is not compared", STORE, "|| row.digest !== requestDigest(row)) damaged();", ") damaged();"),
 ("the digest of a step is not compared", STORE, "step.linkSha256 !== null ||\n          step.digest !== stepDigest(step, request, last)) damaged();", "step.linkSha256 !== null) damaged();"),
 ("another owner is accepted", STORE, "row.owner !== owner || ", ""),
 ("a stored real request is accepted", STORE, 'row.kind !== "synthetic" || ', ""),
 ("an unchanged answer adds a step", STORE, "|| (last.state === state && last.reasons === text)) return record;", ") return record;"),
 ("a revision may change its source", STORE, "if (request.source !== facts.source || request.sourceRefSha256 !== facts.sourceRefSha256) {", "if (false) {"),
 ("real requests are accepted", REQUEST, 'if (facts.kind === "real") throw', 'if (false) throw'),
 ("extra fields are accepted", REQUEST, "Reflect.ownKeys(input).length !== FACTS.length ||\n", "\n"),
 ("denied AI only holds", REQUEST, 'earn.excluded || ai === "denied" ? "excluded"', 'earn.excluded ? "excluded"'),
 ("unknown AI is fine", REQUEST, 'if (ai === "unknown") reasons.push("need_ai");', ""),
 ("the time limit is one minute late", REQUEST, "minutes > maxMinutes)", "minutes > maxMinutes + 1)"),
 ("missing terms are fine", REQUEST, 'if (facts.termsSha256 === null) reasons.push("need_exact_terms");', ""),
 ("missing task is fine", REQUEST, 'if (facts.taskSha256 === null) reasons.push("need_exact_task");', ""),
 ("a backup does not check the requests", CHECKPOINT, "    checkWork(db);\n", ""),
 ("a restore holds nothing", CHECKPOINT, "      holdRestoredWork(db);\n", ""),
 ("a guard is known by its name only", DATABASE, "  if (found.some(sql => !MIGRATION_V22.includes(sql))) throw new Error(refusal);\n", ""),
]
survived = []
for name, path, old, new in CASES:
    file = pathlib.Path(path); text = file.read_text()
    if text.count(old) != 1: sys.exit(f"The code changed, update this case: {name}")
    try:
        file.write_text(text.replace(old, new))
        with tempfile.TemporaryDirectory() as home:
            run = subprocess.run(["pnpm", "exec", "vitest", "run", "--bail=1", "src/__tests__/work-check.test.ts", "src/__tests__/work-review.test.ts",
                "src/__tests__/work-request.test.ts", "src/__tests__/work-recovery.test.ts", "src/__tests__/work-schema.test.ts", "-t", "^(?!.*(10000|10,000))"],
                env={**os.environ, "HOME": home}, capture_output=True, text=True)
    finally: file.write_text(text)
    caught = run.returncode != 0 and "failed" in run.stdout
    print("caught  " if caught else "SURVIVED", name, flush=True)
    if not caught: survived.append(name)
print(f"{len(CASES) - len(survived)} of {len(CASES)} caught")
sys.exit(1 if survived else 0)
