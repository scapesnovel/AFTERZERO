#!/usr/bin/env python3
"""
Purpose: takes away each guard of E4e (finish, pack, look again, delete) once and runs the tests that must notice it.
A disposable checkout only; every file is put back. No case counts by the pin of the registry's versions, which would notice any change.
This is a list of named guards, not proof that every expression has a test.
Introduced: HANDOFF.md, note 37.12 (28.12.2026).
Run from the repository root:
  python3 scripts/debug/e4e-bite.py [part of a name] [shard/shards]     --check only looks whether each guard is still found once
"""
import json, pathlib, subprocess, sys
root = pathlib.Path(__file__).resolve().parents[2]
C, V, W = "src/economy/cleanup.ts", "src/economy/verify.ts", "src/economy/work/"
E, D, L, P, R, N, F, S = (W + name for name in ("execute.ts", "delivery.ts", "delivery-records.ts", "protected-store.ts", "execution-records.ts", "decide.ts", "find.ts", "service.ts"))
fin, ser, sto, pac, ran = "work-finishable", "work-delivery-service", "work-delivery-store", "work-delivery-package", "work-delivery-random"
cases = [
 # Take only what can be finished and sent.
 ("output-formula", V, "if (!(original && general)) requireMatch(", "if (false) requireMatch(", fin),
 ("output-size", C, "if (Object.values(made).some(text => text.length > 200_000)) reject();", "", fin),
 ("look-margin", E, "nextLook(facts.source) + LOOK_MARGIN_MS <=", "nextLook(facts.source) <=", fin),
 ("look-hours", E, "|| openHours(policy, next) ? next : nextHours(policy, next).startMs", "|| true ? next : nextHours(policy, next).startMs", fin),
 ("look-review-end", E, "at = Infinity; // The owner's review ends first.", ";", fin),
 ("look-without-deadline", E, 'facts.due === "open" ? Number.MAX_SAFE_INTEGER', 'facts.due === "open" ? Infinity', fin),
 ("room-in-plan", N, "executing?.room() ?? Infinity", "Infinity", fin),
 ("room-of-active-jobs", P, "/ RESULT_BYTES) - held;", "/ RESULT_BYTES);", sto),
 ("never-twice", E, "if (registry.done(`${rules.source}:${facts.sourceRefSha256}`, adSha256(listed.request!))) return;", "", ser),
 # The package and its note.
 ("package-size", D, "storedZip(files, PACKAGE_BYTES)", "storedZip(files)", pac),
 ("who-did-it", D, "AFTERZERO is an autonomous program. No person", "AFTERZERO is a careful team. A person", pac),
 ("pretend-is-said", D, 'kind === "synthetic" ? "PRETEND JOB.', 'kind === "real" ? "PRETEND JOB.', pac),
 ("ad-whole", D, "...Object.entries(request).sort(", '...Object.entries(request).filter(([name]) => name !== "reserved").sort(', pac),
 ("same-note-is-no-step", P, "if (packed && packed.ad_sha256 === ad && packed.package_sha256 === made && packed.package_bytes === bytes) return packed;", "", sto),
 ("way-back-known", P, "NEW.recipient IS (SELECT request FROM seen WHERE basis = (SELECT basisSha256 FROM taken WHERE id = NEW.taken_id)) AND", "1 AND", sto),
 ("one-ad-per-result", P, "NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND ad_sha256 IS NOT NEW.ad_sha256)", "1", sto),
 ("only-completed-jobs", P, "(SELECT state FROM taken WHERE id = NEW.taken_id) IS 'completed' AND", "1 AND", sto),
 ("only-verified-results", P, "NOT EXISTS (SELECT 1 FROM executions WHERE sequence = NEW.execution AND taken_id = NEW.taken_id AND state = 'verified') OR", "", sto),
 ("nothing-after-withdrawal", P, "    EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND state = 'withdrawn') OR\n", "", sto),
 # Deleting.
 ("reason-cancelled", P, 'cancelled: job.state === "cancelled",', "cancelled: true,", sto),
 ("reason-too-late", P, "too_late: job.dueMs !== null && now >= job.dueMs,", "too_late: true,", sto),
 ("reason-kept-too-long", P, "kept_too_long: now >= doneMs + KEEP_MS,", "kept_too_long: true,", sto),
 ("reason-room-full", P, "&& this.room() < 1 }[reason]", "}[reason]", sto),
 ("reason-room-other-ad", P, "adNow !== packed.ad_sha256", "true", sto),
 ("thirty-days", L, "KEEP_MS = 30 * 86_400_000", "KEEP_MS = 31 * 86_400_000", ser),
 ("overwrite-deleted", P, 'this.#db.pragma("secure_delete = ON");', "", sto),
 ("cut-the-log", P, "    guarded(() => this.#cut());\n", "", sto),
 ("cut-at-opening", P, "      if (release) this.#cut(); // A kill may have come between a deletion and this.\n", "", sto),
 ("cut-again-next-round", P, "if (this.#uncut && !this.#db.inTransaction) this.#cut();", "", sto),
 ("results-never-change", P, "CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN NOT (", "CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN 0 AND NOT (", sto),
 ("deletion-needs-a-record", P, "EXISTS (SELECT 1 FROM deliveries WHERE execution = OLD.sequence AND rest_sha256 IS NOT NULL) AND", "1 AND", sto),
 ("rest-of-a-deleted-row", R, "removed.get(row.sequence) !== restDigest(row)", "false", sto),
 ("delivery-chain-hash", L, "row.sha256 !== deliveryDigest(row)", "false", sto),
 ("deliveries-never-change", P, "CREATE TRIGGER delivery_fixed BEFORE UPDATE ON deliveries BEGIN", "CREATE TRIGGER delivery_fixed BEFORE UPDATE ON deliveries WHEN 0 BEGIN", sto),
 ("deliveries-are-kept", P, "CREATE TRIGGER delivery_kept BEFORE DELETE ON deliveries BEGIN", "CREATE TRIGGER delivery_kept BEFORE DELETE ON deliveries WHEN 0 BEGIN", sto),
 ("overdue-first", E, "  withdrawOverdue(registry, delivery);\n", "", ser),
 ("cancel-covers-finished", P, "jobs.state IN ('active', 'completed')", "jobs.state = 'active'", ser),
 # The look right before sending.
 ("look-off", D, 'if (!on) return "off";', "", ser),
 ("look-closed-hours", D, 'if (!open) return "hours";', "", ser),
 ("look-cancelled", D, 'if (job.state !== "completed") return "cancelled";', "", ser),
 ("look-deadline", D, 'if (job.dueMs !== null && now >= job.dueMs) return "too_late";', "", ser),
 ("look-same-rules", D, "rulesSha256(today) !== rulesSha256(rules) ||", "", ser),
 ("look-too-old", D, "now - receivedMs > LOOK_MAX_AGE_MS", "false", ser),
 ("look-from-the-future", D, "now < receivedMs ||", "", ser),
 ("look-after-the-work", D, 'if (receivedMs <= doneMs) return "before_done";', "", ser),
 ("look-closed-ad", D, 'request?.status === "closed"', "false", ser),
 ("look-unreadable-ad", D, "!request || adSha256(request) !== packed.ad_sha256", "request && adSha256(request) !== packed.ad_sha256", ser),
 ("look-changed-ad", D, "adSha256(request) !== packed.ad_sha256)) return", "false)) return", ran),
 ("look-every-listing", D, "found.some(({ request }) => !request ||", "found.slice(0, 1).some(({ request }) => !request ||", ser),
 ("look-rights", D, 'facts?.rights === "clear" &&', "facts &&", ser),
 ("look-ai", D, 'facts.ai === "allowed" &&', "", ser),
 ("look-access", D, 'facts.access === "ready" &&', "", ser),
 ("look-payout", D, '&& facts.payout === "verified" ? null', "? null", ser),
 ("one-result-per-request", D, '(cleared.has(each.request!) ? "duplicate" : null)', "null", ser),
 ("lost-note-same-job", D, "one.request && sameJob(one, each.job)", "one.request", ser),
 ("lost-note-old-limits", E, "registry.limitsAt(job.policy)", "registry.status().limits?.policy", ran),
 ("lost-note-ends-nothing", D, "} catch { /* It says not_packed below. */ }", "} catch (error) { throw error; }", ser),
 ("room-stops-in-time", D, "if (registry.room() >= 1) break;", "", ser),
 ("page-before-questions", F, "hooks?.arrived(approved, page.requests, seenMs);\n    const facts", "const facts", ser),
 ("say-only-changes", S, "(looked && holding !== held)", "looked", ser),
]
args = [each for each in sys.argv[1:] if each != "--check"]
shard, shards = map(int, args.pop().split("/")) if args and "/" in args[-1] else (1, 1)
chosen = [case for i, case in enumerate(case for case in cases if not args or args[0] in case[0]) if i % shards == shard - 1]
for name, file, old, _, _ in chosen:
    assert (root / file).read_text().count(old) == 1, (name, (root / file).read_text().count(old))
if "--check" in sys.argv: print(f"{len(chosen)} guards found once each"); sys.exit(0)
unnoticed = []
for name, file, old, new, test in chosen:
    path = root / file; before = path.read_text()
    after = before.replace(old, new)
    if name == "page-before-questions":  # The same call, only after the model was asked.
        late = "    if (judge && (end = inTheWay())) break; // Judging takes time. What changed meanwhile counts.\n"
        assert after.count(late) == 1; after = after.replace(late, late + "    hooks?.arrived(approved, page.requests, seenMs);\n")
    try:
        path.write_text(after)
        run = subprocess.run(["corepack", "pnpm", "exec", "vitest", "run", f"src/__tests__/{test}.test.ts"], cwd=root, capture_output=True, text=True)
        log = run.stdout + run.stderr; failed = [line.strip()[:150] for line in log.splitlines() if " FAIL " in line]
        noticed = run.returncode != 0 and bool(failed) and "Transform failed" not in log and "No test suite found" not in log
        print(json.dumps({"guard": name, "noticed": noticed, "by": failed[:2]}), flush=True)
        if not noticed: unnoticed.append(name)
    finally: path.write_text(before)
print(json.dumps({"guards": len(chosen), "unnoticed": unnoticed})); sys.exit(1 if unnoticed else 0)
