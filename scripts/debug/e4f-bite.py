#!/usr/bin/env python3
"""
Purpose: takes away each guard of E4f once and runs the tests that must notice it. So far: the record of sendings (E4f.1).
A disposable checkout only; every file is put back. No case counts by the pin of the registry's versions, which would notice any change.
This is a list of named guards, not proof that every expression has a test.
Introduced: HANDOFF.md, note 37.18 (28.12.2026).
Run from the repository root:
  python3 scripts/debug/e4f-bite.py [part of a name] [shard/shards]     --check only looks whether each guard is still found once
"""
import json, pathlib, subprocess, sys
root = pathlib.Path(__file__).resolve().parents[2]
W = "src/economy/work/"
E, D, P, N, S = (W + name for name in ("execute.ts", "delivery.ts", "protected-store.ts", "decide.ts", "sending-records.ts"))
V6 = P + "#6"  # Only the text of version 6. The versions before it hold many of the same words.
sto, rou, old5 = "work-sending-store", "work-sending-rounds", "work-delivery-store"
COURSE = "sendings WHERE execution = NEW.execution AND state"
cases = [
 # The database: the next step of a sending.
 ("number", V6, "NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM sendings) OR", "", sto),
 ("link", V6, "NEW.previous_sha256 IS NOT (SELECT sha256 FROM sendings ORDER BY sequence DESC LIMIT 1) OR", "", sto),
 ("one-request-one-sending", V6, "EXISTS (SELECT 1 FROM sendings WHERE recipient = NEW.recipient AND execution IS NOT NEW.execution) OR", "", sto),
 ("newest-package", V6, "sequence = (SELECT max(sequence) FROM deliveries WHERE execution = NEW.execution AND state = 'packed') AND", "execution = NEW.execution AND state = 'packed' AND", sto),
 ("its-job", V6, "taken_id = NEW.taken_id AND recipient = NEW.recipient AND package", "recipient = NEW.recipient AND package", sto),
 ("its-way-back", V6, "taken_id = NEW.taken_id AND recipient = NEW.recipient AND package", "taken_id = NEW.taken_id AND package", sto),
 ("its-package", V6, "package_sha256 = NEW.package_sha256 AND package_bytes = NEW.package_bytes)", "package_bytes = NEW.package_bytes)", sto),
 ("its-size", V6, "package_sha256 = NEW.package_sha256 AND package_bytes = NEW.package_bytes)", "package_sha256 = NEW.package_sha256)", sto),
 ("word-of-the-service", V6, "(NEW.receipt_sha256 IS NULL) = (NEW.state IN ('delivered','refused','accepted','rejected')) OR", "", sto),
 ("transfer-of-a-payment", V6, "(NEW.payment IS NULL) = (NEW.state = 'paid') OR", "", sto),
 ("payer-with-sum", V6, "(NEW.payer IS NULL) != (NEW.cents IS NULL) OR", "", sto),
 ("payer-only-where-named", V6, "(NEW.payer IS NOT NULL AND NEW.state NOT IN ('delivered','paid')) OR", "", sto),
 ("sending-reason", V6, "WHEN 'sending' THEN NEW.reason IS NULL AND", "WHEN 'sending' THEN", sto),
 ("never-while-open", V6, "coalesce(${LAST}, 'absent') = 'absent' AND NOT", "NOT", sto),
 ("tries-end", V6, "AND NOT ${SPENT} AND", "AND", sto),
 ("not-a-cancelled-job", V6, "(SELECT state FROM taken WHERE id = NEW.taken_id) = 'completed' AND", "", sto),
 ("before-the-deadline", V6, "coalesce(NEW.at_ms < (SELECT dueMs FROM taken WHERE id = NEW.taken_id), 1) AND", "", sto),
 ("not-a-deleted-result", V6, "NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND state = 'withdrawn')\n", "1\n", sto),
 ("absent-reason", V6, "NEW.reason IN ('not_sent','not_there') AND ${LAST} = 'sending'", "${LAST} = 'sending'", sto),
 ("absent-after-sending", V6, "NEW.reason IN ('not_sent','not_there') AND ${LAST} = 'sending'", "NEW.reason IN ('not_sent','not_there')", sto),
 ("delivered-reason", V6, "(NEW.reason IS NULL OR NEW.reason = 'other_package') AND", "", sto),
 ("delivered-after-sending", V6, "NEW.reason = 'other_package') AND ${LAST} IN ('sending','absent')", "NEW.reason = 'other_package')", sto),
 ("refused-reason", V6, "WHEN 'refused' THEN NEW.reason IS NULL AND", "WHEN 'refused' THEN", sto),
 ("refused-after-sending", V6, "WHEN 'refused' THEN NEW.reason IS NULL AND ${LAST} IN ('sending','absent')", "WHEN 'refused' THEN NEW.reason IS NULL", sto),
 ("paid-the-agreed-sum", V6, "NEW.cents = (SELECT netCents FROM taken WHERE id = NEW.taken_id) AND", "", sto),
 ("paid-by-the-named", V6, f"NEW.payer = (SELECT payer FROM {COURSE} = 'delivered') AND", "", sto),
 ("paid-once", V6, f"NOT EXISTS (SELECT 1 FROM {COURSE} = 'paid')", "1", sto),
 ("answer-known", V6, "ELSE NEW.state IN ('accepted','rejected') AND", "ELSE", sto),
 ("answer-after-delivery", V6, f"EXISTS (SELECT 1 FROM {COURSE} = 'delivered') AND", "", sto),
 ("answer-once", V6, f"NOT EXISTS (SELECT 1 FROM {COURSE} IN ('accepted','rejected'))", "1", sto),
 ("one-transfer-one-job", V6, "payment TEXT UNIQUE", "payment TEXT", sto),
 ("transfer-spelling", V6, "AND (length(payment) = 68 OR substr(payment, 68, 1) != '0')", "", sto),
 ("transfer-place", V6, "substr(payment, 67, 1) = ':' AND", "", sto),
 ("transfer-letters", V6, "AND substr(payment, 3, 64) NOT GLOB '*[^0-9a-f]*'", "", sto),
 ("address-letters", V6, "AND substr(payer, 3) NOT GLOB '*[^0-9a-f]*'", "", sto),
 ("sum-above-nothing", V6, "cents IS NULL OR cents BETWEEN 1 AND 999999999", "1", sto),
 ("steps-never-change", V6, "CREATE TRIGGER sending_fixed BEFORE UPDATE ON sendings BEGIN SELECT RAISE(ABORT, 'sendings never change'); END;", "", sto),
 ("steps-are-kept", V6, "CREATE TRIGGER sending_kept BEFORE DELETE ON sendings BEGIN SELECT RAISE(ABORT, 'sendings are kept'); END;", "", sto),
 # The database: packing and deleting. The first seven stood in version 5 before.
 ("way-back-known", V6, "NEW.recipient IS (SELECT request FROM seen WHERE basis = (SELECT basisSha256 FROM taken WHERE id = NEW.taken_id)) AND", "", old5),
 ("one-ad-per-result", V6, "NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND ad_sha256 IS NOT NEW.ad_sha256) AND", "", old5),
 ("only-completed-jobs", V6, "(SELECT state FROM taken WHERE id = NEW.taken_id) IS 'completed' AND", "", old5),
 ("only-verified-results", V6, "NOT EXISTS (SELECT 1 FROM executions WHERE sequence = NEW.execution AND taken_id = NEW.taken_id AND state = 'verified') OR", "", old5),
 ("nothing-after-withdrawal", V6, "    EXISTS (SELECT 1 FROM deliveries WHERE execution = NEW.execution AND state = 'withdrawn') OR\n", "", old5),
 ("gone-cancelled", V6, "WHEN 'cancelled' THEN (SELECT state FROM taken WHERE id = NEW.taken_id) = 'cancelled'", "WHEN 'cancelled' THEN 1", old5),
 ("gone-without-a-package", V6, "coalesce(NEW.recipient, NEW.ad_sha256, NEW.package_sha256, NEW.package_bytes) IS NULL AND", "", old5),
 ("no-new-package-once-sent", V6, "NEW.ad_sha256) AND\n        NOT EXISTS (SELECT 1 FROM sendings WHERE recipient = NEW.recipient)) OR", "NEW.ad_sha256)) OR", sto),
 ("gone-too-late", V6, "WHEN 'too_late' THEN coalesce(${LAST}, 'absent') = 'absent'", "WHEN 'too_late' THEN 1", sto),
 ("gone-for-room", V6, "WHEN 'room' THEN coalesce(${LAST}, 'absent') = 'absent'", "WHEN 'room' THEN 1", sto),
 ("gone-delivered", V6, "WHEN 'delivered' THEN ${LAST} = 'delivered'", "WHEN 'delivered' THEN 1", sto),
 ("gone-refused", V6, "WHEN 'refused' THEN ${LAST} = 'refused'", "WHEN 'refused' THEN 1", sto),
 ("gone-not-received", V6, "WHEN 'not_received' THEN ${LAST} = 'absent' AND ${SPENT}", "WHEN 'not_received' THEN ${LAST} = 'absent'", sto),
 ("gone-duplicate", V6, "WHEN 'duplicate' THEN EXISTS (SELECT 1 FROM sendings WHERE execution IS NOT NEW.execution AND", "WHEN 'duplicate' THEN EXISTS (SELECT 1 FROM sendings WHERE", sto),
 # The database and the registry: what is never taken again.
 ("never-again-in-the-table", V6, "(state = 'failed' OR (state = 'completed' AND\n      NOT EXISTS (SELECT 1 FROM deliveries WHERE taken_id = taken.id AND reason = 'room')))", "0", sto),
 ("failed-in-the-table", V6, "(state = 'failed' OR (state = 'completed' AND", "((state = 'completed' AND", sto),
 ("room-once-in-the-table", V6, "OR (SELECT count(*) FROM taken WHERE basisSha256 = NEW.basisSha256 AND state = 'completed') > 1", "", sto),
 ("no-job-of-a-sent-request", V6, "OR EXISTS (SELECT 1 FROM sendings WHERE recipient = (SELECT request FROM seen WHERE basis = NEW.basisSha256))", "", sto),
 ("never-again", P, 'if (over.has(job.basisSha256)) return withheld("active", job.ref);', "", sto),
 ("room-once", P, "HAVING count(*) > 1 OR max(", "HAVING max(", sto),
 ("room-is-the-exception", P, "max(state = 'failed' OR id NOT IN (SELECT taken_id FROM deliveries WHERE reason = 'room'))", "1", rou),
 ("sent-is-over", P, "\n      UNION SELECT basis FROM seen WHERE request IN (SELECT recipient FROM sendings)", "", sto),
 ("sent-is-done", P, "EXISTS (SELECT 1 FROM sendings WHERE recipient = @request) OR", "", sto),
 ("done-twice", P, "count(DISTINCT execution) > 1 OR", "", sto),
 ("plan-again", N, "!over.has(basis(each)) &&", "", rou),
 ("watch-again", E, "    if (over.has(basis)) return;\n", "", rou),
 # The registry: what it checks and does by itself.
 ("log-full", P, 'if (logFull(this.#db)) return withheld("log_full");', "", sto),
 ("log-margin", P, "LOG_LEFT = 1_000", "LOG_LEFT = 999", sto),
 ("send-while-on", P, "if (!on || !open ||", "if (!open ||", sto),
 ("send-in-the-hours", P, "if (!on || !open ||", "if (!on ||", sto),
 ("send-the-noted-package", P, "packed?.package_sha256 !== made || packed.package_bytes !== bytes) return", "!packed) return", sto),
 ("delete-duplicates", P, 'for (const other of all) if (other.request === request && other.execution !== execution) this.#end(now, other.execution, "duplicate");', "", sto),
 ("end-what-is-taken", P, """this.#db.prepare("UPDATE taken SET state = 'expired', endedMs = ? WHERE state = 'active' AND basisSha256 IN (SELECT basis FROM seen WHERE request = ?)").run(now, request);""", "", sto),
 ("begin-only-one-way", P, 'if ((outcome.state as string) === "sending") workRefusal();', "", sto),
 ("delete-what-arrived", P, 'row.state === "delivered" || row.state === "refused" ? row.state :', "", sto),
 ("end-after-three", P, "|| tries - all.filter(each => each.reason === \"not_sent\").length >= MAX_LEFT", "", sto),
 ("end-after-twenty", P, "spent = tries >= MAX_TRIES ||", "spent =", sto),
 ("open-is-not-late", P, "now >= job.dueMs && settled, kept", "now >= job.dueMs, kept", "both-late"),
 ("open-is-not-room", P, "this.room() < 1 && settled,", "this.room() < 1,", "both-room"),
 ("open-is-not-overdue", D, "now >= job.dueMs && settled ?", "now >= job.dueMs ?", sto),
 ("open-is-held", D, '  if (sending?.state === "sending") return "sending";', "", rou),
 ("history-at-the-start", P, "if (version > 5) sendingsOf(db);", "", sto),
 # The replay.
 *[(f"replay-{name}", S, text, new, sto) for name, text, new in [
  ("tries", "way.tries < MAX_TRIES &&", ""), ("left", "way.left < MAX_LEFT &&", ""), ("open", 'case "sending": return way.state === "absent" &&', 'case "sending": return'), ("deadline", "(job.dueMs === null || at_ms < job.dueMs)", "true"),
  ("absent", 'case "absent": return way.state === "sending";', 'case "absent": return true;'), ("begun", '(way.state === "absent" && way.tries > 0)', 'way.state === "absent"'), ("answer", 'return way.state === "delivered" && !way.answered;', "return !way.answered;"), ("answer-once", "&& !way.answered;", ";"),
  ("paid-once", "!way.paid &&", ""), ("payer", "payer === way.payer &&", ""), ("sum", "&& cents === job.netCents;", ";"), ("columns", "Object.keys(row).length !== SENDING_FIELDS.length + 1 ||", ""), ("number", "row.sequence !== (previous?.sequence ?? 0) + 1 ||", ""),
  ("link", "row.previous_sha256 !== (previous?.sha256 ?? null) ||", ""), ("digest", "row.sha256 !== sendingDigest(row) ||", ""), ("job", "row.taken_id !== job.taken_id ||", ""), ("time", "|| row.at_ms < 0 ||", "||"), ("request", "recipient !== job.request ||", ""),
  ("one-sender", "(sender.get(recipient) ?? row.execution) !== row.execution ||", ""), ("package", "row.package_sha256 !== made?.package_sha256 ||", "!made ||"), ("size", "|| row.package_bytes !== made.package_bytes ||", "||"), ("states", "!Object.hasOwn(REASONS, state) || !(REASONS[state] as readonly unknown[]).includes(reason) ||", ""),
  ("word", "(said ? !digest(receipt_sha256) : receipt_sha256 !== null) ||", ""), ("pair", "(payer === null) !== (cents === null) ||", ""), ("payer-place", '(payer !== null ? state !== "delivered" && state !== "paid" : state === "paid") ||', ""),
  ("address", "!/^0x[0-9a-f]{40}$/.test(payer) ||", ""), ("cents", "|| cents! < 1 ||", "||"), ("transfer", '!/^0x[0-9a-f]{64}:(0|[1-9][0-9]{0,8})$/.test(payment ?? "") ||', ""), ("arrived-is-gone", '(state === "delivered" || state === "refused") && !gone.has(execution)', "false"),
  ("gone-has-arrived", '(reason === "delivered" || reason === "refused") && way?.state !== reason', "false"), ("gone-after-tries", 'reason === "not_received" && !(way && (way.left >= MAX_LEFT || way.tries >= MAX_TRIES))', "false"), ("gone-as-duplicate", 'reason === "duplicate" && (other === undefined || other === execution)', "false")]],
]
# Two guards stand behind each other here, in the program and in the table. Either alone is enough, so both are taken away together.
both = {"both-late": ("WHEN 'too_late' THEN coalesce(${LAST}, 'absent') = 'absent'", "WHEN 'too_late' THEN 1"), "both-room": ("WHEN 'room' THEN coalesce(${LAST}, 'absent') = 'absent'", "WHEN 'room' THEN 1")}
def parts(name: str) -> tuple[pathlib.Path, str, str, str]:
    path = root / name.split("#")[0]; text = path.read_text()
    if "#" not in name: return path, "", text, ""
    start = text.index("PRAGMA user_version = 5;"); end = text.index("PRAGMA user_version = 6;"); return path, text[:start], text[start:end], text[end:]
args = [each for each in sys.argv[1:] if each != "--check"]
shard, shards = map(int, args.pop().split("/")) if args and "/" in args[-1] else (1, 1)
chosen = [case for i, case in enumerate(case for case in cases if not args or args[0] in case[0]) if i % shards == shard - 1]
for name, file, old, _, _ in chosen: count = parts(file)[2].count(old); assert count == 1, (name, count)
if "--check" in sys.argv: print(f"{len(chosen)} guards found once each"); sys.exit(0)
unnoticed = []
for name, file, old, new, test in chosen:
    path, before, text, after = parts(file); whole = before + text + after; changed = before + text.replace(old, new) + after
    if test in both: assert changed.count(both[test][0]) == 1; changed = changed.replace(*both[test]); test = sto
    try:
        path.write_text(changed)
        run = subprocess.run(["corepack", "pnpm", "exec", "vitest", "run", f"src/__tests__/{test}.test.ts"], cwd=root, capture_output=True, text=True)
        log = run.stdout + run.stderr; failed = [line.strip()[:150] for line in log.splitlines() if " FAIL " in line]
        noticed = run.returncode != 0 and bool(failed) and "Transform failed" not in log and "No test suite found" not in log
        print(json.dumps({"guard": name, "noticed": noticed, "tests": len(failed), "by": failed[:1]}), flush=True)
        if not noticed: unnoticed.append(name)
    finally: path.write_text(whole)
print(json.dumps({"guards": len(chosen), "unnoticed": unnoticed})); sys.exit(1 if unnoticed else 0)
