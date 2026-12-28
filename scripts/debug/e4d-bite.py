#!/usr/bin/env python3
"""Focused E4d guard-removal evidence. Disposable checkout only; restores every edited file.
No migration-pin test: each failed run must name a behavioral assertion.
Run: python3 scripts/debug/e4d-bite.py [name-substring].
This inventory is explicit, not a claim that every expression is an independent guard.
"""
import json, pathlib, subprocess, sys
root = pathlib.Path(__file__).resolve().parents[2]
V = "src/economy/verify.ts"
P = "src/economy/work/protected-store.ts"
E = "src/economy/work/execute.ts"
D = "src/economy/work/decide.ts"
R = "src/economy/work/execution-records.ts"
W = "src/economy/work/execution-views.ts"
cases = [
 ("input-digest", V, 'createHash("sha256").update(JSON.stringify(["work-input-1", source])).digest("hex") !== expectedInputSha256', "false", "verify"),
 ("independent-audit", V, 'const evidence: Evidence = JSON.parse(yield { stage: auditOrders, text: input });', 'const evidence: Evidence = { kept: 1, records: 1, units: 3, valueCents: 30 } as Evidence;', "verify"),
 ("idempotence", V, 'if (again.cleaned !== candidate.cleaned) throw new Error();', 'if (false) throw new Error();', "verify"),
 ("protected-claim-CAS", P, '(before?.sequence ?? 0) !== expected || !status.on', 'false || !status.on', "store"),
 ("protected-finish-CAS", P, '(before?.sequence ?? 0) !== expected || latest?.sha256', 'false || latest?.sha256', "store"),
 ("protected-result-hash", R, 'row.result_sha256 !== resultDigest(row.payload)', 'false', "store"),
 ("protected-append-only", P, "CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN NOT (", "CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN 0 AND NOT (", "store"),
 ("protected-terminal-no-retake", P, 'if (this.#db.prepare("SELECT 1 FROM taken WHERE basisSha256 = ? AND state IN (\'completed\',\'failed\')").get(job.basisSha256)) return withheld("active", job.ref);', '', "store"),
 ("fresh-observation", E, 'now - observation.receivedMs > OBSERVATION_MAX_AGE_MS', 'false', "service"),
 ("capture-bound", E, 'observations.size >= 16', 'observations.size >= 9999', "service"),
 ("completed-bases-free-capacity", D, '!completed.has(basis(each)) && ', '', "service"),
 ("near-deadline-running", D, '(running.has(job.id) && record?.now.reasons.every(why => why === "too_late"))', 'false', "service"),
 ("epoch-binding", E, 'epoch, revision: record.revision', 'epoch: expected?.epoch ?? epoch, revision: record.revision', "service"),
 ("publication-idempotence", W, "continue;", "/* removed idempotent continuation */", "views"),
 ("public-row-hash", W, 'row.digest !== viewDigest(row)', 'false', "views"),
 ("public-current-epoch", W, 'row.owner === owner && row.epoch === epoch', 'row.owner === owner', "views"),
 ("protected-transition", P, "CREATE TRIGGER execution_next BEFORE INSERT ON executions WHEN", "CREATE TRIGGER execution_next BEFORE INSERT ON executions WHEN 0 AND", "store"),
 ("protected-chain-hash", R, "row.sha256 !== executionDigest(row)", "false", "store"),
 ("atomic-capacity-release", P, 'if (state !== "interrupted") this.#db.prepare("UPDATE taken SET state = ?, endedMs = ? WHERE id = ? AND state = \'active\'")', 'if (false) this.#db.prepare("UPDATE taken SET state = ?, endedMs = ? WHERE id = ? AND state = \'active\'")', "store"),
 ("start-retry-limit", P, 'row.at_ms >= job.startMs).length >= 2', 'row.at_ms >= job.startMs).length >= 999', "recovery"),

 ("event-loop-stop", E, 'const poll = async () => { await turn(); await turn(); };', 'const poll = async () => {};', "service"),
 ("accepted-input-priority", E, 'const accepted = registry.status().taken.some(job => job.state === "active" &&\n      job.basisSha256 === basisOf(rulesSha256(rules), policy.model.name, facts));', 'const accepted = false;', "service"),
 ("gate-interruptions", V, '    await gate(); // Intentionally outside the refusal mask: passing faults remain interruptions.', '    try { await gate(); } catch {}', "service"),
 ("input-backed-acceptance", E, "if (!observations.has(`${facts.source}:${facts.sourceRefSha256}`)) return false;", "", "service"),
]
chosen = [c for c in cases if len(sys.argv) < 2 or sys.argv[1] in c[0]]
results = []
for name, file, old, new, test in chosen:
    p = root / file
    before = p.read_text()
    # The trial wrapper has one intentionally identical audit call; only mutate the general wrapper.
    if name == "independent-audit":
        assert before.count(old) == 1
        after = before.replace(old, new)
    else:
        assert before.count(old) == (2 if name == "capture-bound" else 1), (name, before.count(old))
        after = before.replace(old, new)
    if name == "protected-transition":
        a = after.index("CREATE TRIGGER execution_next")
        b = after.index("    BEGIN SELECT RAISE(ABORT, 'invalid execution transition')", a)
        after = after[:a] + "CREATE TRIGGER execution_next BEFORE INSERT ON executions WHEN 0\\n" + after[b:]
    if name in ("protected-claim-CAS", "protected-finish-CAS"):
        after = after.replace("sequence: expected + 1", "sequence: (before?.sequence ?? 0) + 1")
    try:
        p.write_text(after)
        cmd = ["pnpm", "exec", "vitest", "run", f"src/__tests__/work-execution-{test}.test.ts"]
        run = subprocess.run(cmd, cwd=root, capture_output=True, text=True)
        log = run.stdout + run.stderr
        failed = [line.strip() for line in log.splitlines() if " FAIL " in line]
        caught = run.returncode != 0 and bool(failed) and "Transform failed" not in log
        print(json.dumps({"name": name, "caught": caught, "failed": failed[:4]}), flush=True)
        results.append({"name": name, "caught": caught})
    finally:
        p.write_text(before)
print(json.dumps({"caught": sum(r["caught"] for r in results), "total": len(results),
  "unnoticed": [r["name"] for r in results if not r["caught"]]}))
sys.exit(0 if all(r["caught"] for r in results) else 1)
