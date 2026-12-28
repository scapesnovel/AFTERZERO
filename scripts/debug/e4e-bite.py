#!/usr/bin/env python3
"""
Purpose: takes away each guard of E4e (finish, pack, look again, delete) once and runs the tests that must notice it.
A disposable checkout only; every file is put back. No case counts by the pin of the registry's versions, which would notice any change.
This is a list of named guards, not proof that every expression has a test.
Introduced: HANDOFF.md, notes 37.12 and 37.13 (28.12.2026).
Run from the repository root:
  python3 scripts/debug/e4e-bite.py [part of a name] [shard/shards]     --check only looks whether each guard is still found once
"""
import json, pathlib, subprocess, sys
root = pathlib.Path(__file__).resolve().parents[2]
C, V, W = "src/economy/cleanup.ts", "src/economy/verify.ts", "src/economy/work/"
E, D, L, P, R, N, F, S = (W + name for name in ("execute.ts", "delivery.ts", "delivery-records.ts", "protected-store.ts", "execution-records.ts", "decide.ts", "find.ts", "service.ts"))
fin, ser, sto, pac, ran, rev = "work-finishable", "work-delivery-service", "work-delivery-store", "work-delivery-package", "work-delivery-random", "work-delivery-review"
many = lambda value: value if isinstance(value, list) else [value]
cases = [
 # Take only what can be finished and sent. (The formula test of what goes out has no line here: the check compares every cell anyway.)
 ("output-size", C, "if (Object.values(made).some(text => text.length > 200_000)) reject();", "", fin),
 ("look-margin", E, "look = LOOK_MARGIN_MS + (hours", "look = 0 + (hours", fin),
 ("look-hours", E, "(hours && nextMs + LOOK_MARGIN_MS < hours.endMs ? nextMs : nextHours(policy, nextMs).startMs)", "nextMs", fin),
 ("look-last-minutes", E, "hours && nextMs + LOOK_MARGIN_MS < hours.endMs ? nextMs", "hours ? nextMs", rev),
 ("look-review-end", E, "look <= Date.parse(rules.validUntil) && (", "(", fin),
 ("look-before-deadline", E, '(due === "open" || look <= Date.parse(due))', "true", fin),
 ("room-in-plan", N, "executing?.room() ?? Infinity", "Infinity", fin),
 ("room-of-active-jobs", P, "/ RESULT_BYTES) - held;", "/ RESULT_BYTES);", sto),
 ("never-twice", E, "if (done || !possible) {", "if (!possible) {", ser),
 ("never-twice-same-job", E, " || registry.waiting().some(each => each.request === request && sameJob(listed, each.job, receivedMs))", "", rev),
 ("give-the-place-back", E, "if (active) registry.release([active.id]);", "", rev),
 ("no-place-for-cheap-ads", E, "pastLimit(policy, jobOf(\"r000001\", 1, facts, found.netIfPaidCents, basis), now, endMs)", "false", rev),
 ("no-place-for-too-long", E, "if (!hours || endMs > hours.endMs) return; // Too long", "// Too long", rev),
 ("no-place-for-cancelled", E, "registry.cancelled(request) ||", "", rev),
 ("no-place-for-copies", E, 'record.now.state !== "ready" ||', "", rev),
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
 ("reason-cancelled", P, ['cancelled: job.state === "cancelled",', "(NEW.reason != 'cancelled' OR (SELECT state FROM taken WHERE id = NEW.taken_id) IS 'cancelled')"], ["cancelled: true,", "1"], sto),
 ("reason-too-late", P, "too_late: job.dueMs !== null && now >= job.dueMs,", "too_late: true,", sto),
 ("reason-kept-too-long", P, "kept_too_long: now >= doneMs + KEEP_MS,", "kept_too_long: true,", sto),
 ("reason-room-full", P, "&& this.room() < 1 }[reason]", "}[reason]", sto),
 ("reason-room-other-ad", P, "adNow !== packed.ad_sha256", "true", sto),
 ("thirty-days", L, "KEEP_MS = 30 * 86_400_000", "KEEP_MS = 31 * 86_400_000", ser),
 ("overwrite-deleted", P, 'this.#db.pragma("secure_delete = ON");', "", sto),
 ("cut-the-log", P, "const step = this.#write(now => this.#end(now, execution, reason, adNow));\n    guarded(() => this.#cut());", "const step = this.#write(now => this.#end(now, execution, reason, adNow));", sto),
 ("cut-the-log-after-cancel", P, 'this.#end(now, execution, "cancelled");\n    });\n    guarded(() => this.#cut());', 'this.#end(now, execution, "cancelled");\n    });', sto),
 ("cut-at-opening", P, "      if (release) this.#cut(); // A kill may have come between a deletion and this.\n", "", sto),
 ("cut-again-next-round", P, "if (this.#uncut && !this.#db.inTransaction) this.#cut();", "", sto),
 ("results-never-change", P, "CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN NOT (", "CREATE TRIGGER execution_fixed BEFORE UPDATE ON executions WHEN 0 AND NOT (", sto),
 ("deletion-needs-a-record", P, "EXISTS (SELECT 1 FROM deliveries WHERE execution = OLD.sequence AND rest_sha256 IS NOT NULL) AND", "1 AND", sto),
 ("rest-of-a-deleted-row", R, "removed.get(row.sequence) !== restDigest(row)", "false", sto),
 ("delivery-chain-hash", L, "row.sha256 !== deliveryDigest(row)", "false", sto),
 ("deliveries-never-change", P, "CREATE TRIGGER delivery_fixed BEFORE UPDATE ON deliveries BEGIN", "CREATE TRIGGER delivery_fixed BEFORE UPDATE ON deliveries WHEN 0 BEGIN", sto),
 ("deliveries-are-kept", P, "CREATE TRIGGER delivery_kept BEFORE DELETE ON deliveries BEGIN", "CREATE TRIGGER delivery_kept BEFORE DELETE ON deliveries WHEN 0 BEGIN", sto),
 ("cancel-deletes", P, 'for (const { execution, job } of this.waiting()) if (job.state === "cancelled") this.#end(now, execution, "cancelled");', "", sto),
 ("cancel-covers-finished", P, "jobs.state IN ('active', 'completed')", "jobs.state = 'active'", ser),
 ("overdue-first", E, "  withdrawOverdue(registry, delivery);\n", "", ser),
 ("overdue-at-every-start", S, "    withdrawOverdue(registry, delivery); // Also when it is off and ends right here.\n", "", rev),
 ("overdue-in-every-mode", S, "      withdrawOverdue(registry, delivery);\n      try {", "      try {", rev),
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
 ("look-changed-ad", D, 'if (!found.every(same)) return "changed";', "", ran),
 ("look-unreadable-ad", D, "listed.request !== null && (adSha256(", "listed.request === null || (adSha256(", ser),
 ("look-every-listing", D, 'if (!found.every(same)) return "changed";', 'if (!same(found[0])) return "changed";', ser),
 ("look-same-ad", D, "adSha256(listed.request) === each.packed?.ad_sha256 || ", "", ser),
 ("look-same-job", D, " || this.sameJob(listed, job, receivedMs)", "", rev),
 ("look-note-needed", D, 'if (!packed) return "not_packed";', "", ser),
 ("look-rights", D, 'facts?.rights === "clear" &&', "facts &&", ser),
 ("look-ai", D, 'facts.ai === "allowed" &&', "", ser),
 ("look-access", D, 'facts.access === "ready" &&', "", ser),
 ("look-payout", D, '&& facts.payout === "verified" ? null', "? null", ser),
 ("one-clear-per-job", D, "|| this.#holds.get(execution) === null) continue;", ") continue;", rev),
 ("one-clear-per-request", D, '(this.#cleared.has(each.request!) ? "duplicate" : null)', "null", rev),
 ("lost-note-same-job", D, "if (!each.packed && found.every(same)) {", "if (!each.packed) {", ser),
 ("lost-note-old-limits", E, "registry.limitsAt(job.policy)", "registry.status().limits?.policy", ser),
 ("lost-note-ends-nothing", D, "} catch { /* It says not_packed below. */ }", "} catch (error) { throw error; }", ser),
 ("room-needs-a-note", D, "if (now && each.packed) this.#gone", "if (now) this.#gone", rev),
 ("room-after-all-pages", D, "      if (this.#holds.get(execution) !== kind) continue;\n", "", rev),
 ("room-changed-first", D, '["changed", "closed"] as const', '["closed", "changed"] as const', rev),
 ("room-only-for-a-new-job", N, ["    const places = Math.min(policy.maxOutstanding - active.length, executing?.room() ?? Infinity); // Asked only now: it may delete old results for a new job.\n", "- booked, gone = registry.gone();"],
  ["", "- booked, places = Math.min(policy.maxOutstanding - active.length, executing?.room() ?? Infinity), gone = registry.gone();"], rev),
 ("room-stops-in-time", D, "if (this.registry.room() >= 1) return;", "", ser),
 ("page-before-questions", F, "hooks?.arrived(approved, page.requests, seenMs, page.next === null || counts.pages + 1 >= approved.pages ? read.nextMs : seenMs);\n    const facts", "const facts", ser),
 ("deadline-before-questions", N, "!executing?.urgent() &&", "", rev),
 ("deadline-ten-minutes", E, "URGENT_MS = 10 * 60_000", "URGENT_MS = 2 * 60_000", rev),
 ("deadline-not-an-hour", E, "URGENT_MS = 10 * 60_000", "URGENT_MS = 40 * 60_000", rev),
 ("deadline-of-the-hours", E, "last = Math.min(end, hours.endMs);", "last = end;", rev),
 ("deadline-of-the-review", E, "const end = Math.min(dueMs ?? Infinity, Date.parse(rules.validUntil))", "const end = dueMs ?? Infinity", rev),
 ("questions-with-time-tomorrow", E, "return later > end && now < last", "return now < last", rev),
 ("questions-when-it-is-too-late", E, "later > end && now < last &&", "later > end &&", rev),
 ("questions-for-a-closed-source", E, "if (!rules || whyNot(rules, now)) return false;", "if (!rules) return false;", rev),
 ("questions-if-no-page-comes", E, " && (nextPage.get(source) ?? Infinity) < last;", ";", rev),
 ("pages-still-to-come", F, ">= approved.pages ? read.nextMs : seenMs);", ">= approved.pages ? read.nextMs : read.nextMs);", rev),
 ("questions-after-the-last-page", E, "nextPage.set(rules.source, moreMs); looks.page", "looks.page", rev),
 ("questions-after-a-failed-read", E, "if (source) nextPage.set(source, nextMs ?? Infinity);", "", rev),
 ("say-a-closed-source", D, '? ["limits"] : [];', "? [] : [];", rev),
 ("say-a-clear-at-once", D, ["{ this.#cleared.add(each.request!); this.report.clear++; }", "for (const why of holds) if (why) this.report.waits[why] = (this.report.waits[why] ?? 0) + 1;"],
  ["this.#cleared.add(each.request!);", "for (const why of holds) if (why) this.report.waits[why] = (this.report.waits[why] ?? 0) + 1; else this.report.clear++;"], rev),
 ("say-without-a-round", S, "if (delivery.packed || delivery.clear || delivery.withdrawn) say(", "if (false) say(", rev),
 ("say-only-changes", S, "(looked && holding !== held)", "looked", ser),
]
args = [each for each in sys.argv[1:] if each != "--check"]
shard, shards = map(int, args.pop().split("/")) if args and "/" in args[-1] else (1, 1)
chosen = [case for i, case in enumerate(case for case in cases if not args or args[0] in case[0]) if i % shards == shard - 1]
for name, file, old, _, _ in chosen:
    for each in many(old): assert (root / file).read_text().count(each) == 1, (name, (root / file).read_text().count(each))
if "--check" in sys.argv: print(f"{len(chosen)} guards found once each"); sys.exit(0)
unnoticed = []
for name, file, old, new, test in chosen:
    path = root / file; before = path.read_text()
    after = before
    for this, that in zip(many(old), many(new)): after = after.replace(this, that)
    if name == "page-before-questions":  # The same call, only after the model was asked.
        late = "    if (judge && (end = inTheWay())) break; // Judging takes time. What changed meanwhile counts.\n"
        assert after.count(late) == 1; after = after.replace(late, late + "    hooks?.arrived(approved, page.requests, seenMs, page.next === null ? read.nextMs : seenMs);\n")
    try:
        path.write_text(after)
        run = subprocess.run(["corepack", "pnpm", "exec", "vitest", "run", f"src/__tests__/{test}.test.ts"], cwd=root, capture_output=True, text=True)
        log = run.stdout + run.stderr; failed = [line.strip()[:150] for line in log.splitlines() if " FAIL " in line]
        noticed = run.returncode != 0 and bool(failed) and "Transform failed" not in log and "No test suite found" not in log
        print(json.dumps({"guard": name, "noticed": noticed, "by": failed[:2]}), flush=True)
        if not noticed: unnoticed.append(name)
    finally: path.write_text(before)
print(json.dumps({"guards": len(chosen), "unnoticed": unnoticed})); sys.exit(1 if unnoticed else 0)
