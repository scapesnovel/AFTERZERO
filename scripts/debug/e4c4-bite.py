"""E4c.4 closing check: remove one guard at a time; the shipped tests must notice.

Run from the checkout: python3 scripts/debug/e4c4-bite.py [--part I/N] [label ...].
Use independent checkouts for parallel parts: bite temporarily changes production files.
--list validates every exact mutation and lists the documented equivalent/unreachable cases.
The shared bite.py restores every file and fails on surviving or broken mutations.
"""
import pathlib
import sys
from bite import bite

WORK = pathlib.Path("src/economy/work")
SERVICE, VIEWS, REGISTRY = [WORK / name for name in ("service.ts", "views.ts", "protected-store.ts")]
TOOLS = pathlib.Path("src/agent/local-tools.ts")
APPROVAL = pathlib.Path("src/approvals/policy-rule.ts")
MAIN, DECIDE, JUDGE, QUESTIONS = [WORK / name for name in ("main.ts", "decide.ts", "judge.ts", "questions.ts")]
groups = {}


def add(group, file, mutations):
    groups.setdefault(group, []).extend((label, file, old, new) for label, old, new in mutations)


add("service", SERVICE, [
    ("service regular file", "!stat.isFile() || ", ""),
    ("service one file name", "stat.nlink !== 1 || ", ""),
    ("service model owner", "stat.uid !== this.modelUid || ", ""),
    ("service real parent", " || fs.realpathSync(folder) !== folder", ""),
    ("service inode identity", "`${stat.dev}:${stat.ino}`", '"same-file"'),
    ("service reopen changed file", "if (this.#open?.file !== file)", "if (!this.#open)"),
    ("service installation-only open", '"all", "existing-local", 500', '"all", "create", 500'),
    ("service bounded SQLite wait", '"all", "existing-local", 500', '"all", "existing-local", 5000'),
    ("service nonzero SQLite wait", '"all", "existing-local", 500', '"all", "existing-local", 0'),
    ("service replaced while opening", "if (this.#file() !== file)", "if (false)"),
    ("service database closed", "open?.state.close();", "void open;"),
    ("service signal before round", "while (!ending.signal.aborted && !off())", "while (!off())"),
    ("service owner switch before round", "while (!ending.signal.aborted && !off())", "while (!ending.signal.aborted)"),
    ("service transient errors only", "if (!passes(error)) throw error;", ""),
    ("service busy is transient", "SQLITE_BUSY|", ""),
    ("service moved is transient", "SQLITE_READONLY_DBMOVED|", ""),
    ("service missing is transient", "|ENOENT", ""),
    ("service projection of taken jobs", ".map(({ id, ref, source, minutes, netCents }) => ({ id, ref, source, minutes, netCents }))", ""),
    ("service no cut-off line or once-success", "if (ending.signal.aborted) break;", "if (false) break;"),
    ("service say only changed wait or jobs", "if (taken.length || now !== before) say(line);", "say(line);"),
    ("service say every taken job", "if (taken.length || now !== before) say(line);", "if (now !== before) say(line);"),
    ("service say changed wait", "if (taken.length || now !== before) say(line);", "if (taken.length) say(line);"),
    ("service once only", 'if (once) return { ended: "once" };', ""),
    ("service signal while resting", "waited < everyMs && !ending.signal.aborted && !off()", "waited < everyMs && !off()"),
    ("service owner switch while resting", "waited < everyMs && !ending.signal.aborted && !off()", "waited < everyMs && !ending.signal.aborted"),
    ("service registry finally closed", "registry.close();", "void registry;"),
    ("service exact command count", "options.length !== 3 || ", ""),
    ("service absolute config", "!absolute(config) || ", ""),
    ("service absolute database", " || !absolute(database)", ""),
    ("service fixed refusal", "catch { throw new WorkControlError(ENDED); }", "catch (error) { throw error; }"),
    ("service forward combined signal", "decideRound(agent.raw(), registry, ending.signal)", "decideRound(agent.raw(), registry, signal)"),
    ("service owner monitor", "if (off()) stop();", "if (false) stop();"),
    ("service monitor bounds", "Math.min(lookMs, 200)", "2000"),
    ("service initial system cancellation", "if (signal.aborted) stop();", ""),
    ("service later system cancellation", 'signal.addEventListener("abort", stop, { once: true });', ""),
    ("service monitor fault cancels round", "fault = error; stop();", "fault = error;"),
    ("service monitor fault propagated", "if (fault) throw fault;", ""),
    ("service monitor cleared", "clearInterval(monitor);", ""),
    ("service signal listener removed", 'signal.removeEventListener("abort", stop);', ""),
])
add("service", REGISTRY, [
    ("poll validates private files and witness",
     "off(): Off | null { return guarded(() => { this.#fresh(); return this.#off(); }); }",
     "off(): Off | null { return guarded(() => { return this.#off(); }); }"),
    ("poll reads the owner switch",
     "off(): Off | null { return guarded(() => { this.#fresh(); return this.#off(); }); }",
     "off(): Off | null { return guarded(() => { this.#fresh(); return null; }); }"),
])
add("views", VIEWS, [
    ("views reject non-object arguments", '!input || typeof input !== "object" || ', ""),
    ("views reject arrays", " || Array.isArray(input)", ""),
    ("views exact source arguments", 'keys.length === 1 && keys[0] === "source" &&', ""),
    ("views exact request arguments", 'keys.length === 1 && keys[0] === "ref" &&', ""),
    ("views bounded source code", "/^o[0-9]{4}$/.test(args.source)", "true"),
    ("views bounded request reference", "/^r[0-9]{6}$/.test(args.ref)", "true"),
    ("views other tools argument-free", "return keys.length === 0;", "return true;"),
    ("views enforce direct validation", 'if (!workArguments(name, args)) throw new Error("Invalid paid-work arguments.");', ""),
    ("views execution and delivery are stubs", 'if (name === "run_work" || name === "prepare_delivery")', "if (false)"),
    ("views require local identity", "!owner || ", ""),
    ("views require current version", 'db.prepare("SELECT max(version) FROM schema_version").pluck().get() !== SCHEMA_VERSION', "false"),
    ("views require work schema", "requireWorkSchema(db); ", ""),
    ("views require read schema", "requireWorkReadsSchema(db);", ""),
    ("views check both logs even for empty answer", 'const source = lastRead(db, owner, name === "find_work" ? String(args.source) : null);', 'const source = { status: "never_read", nextMs: null };'),
    ("views correct state counts", "counts[record.state]++", "counts.received++"),
    ("views newest first", "b.receivedMs - a.receivedMs || b.ref.localeCompare(a.ref)", "a.receivedMs - b.receivedMs || a.ref.localeCompare(b.ref)"),
    ("views at most fifty requests", ".slice(0, 50)", ""),
    ("views bounded read JSON", "JSON.stringify(result).length > WORK_VIEW_LIMIT && newest.length", "false"),
    ("views count read omissions", "newest.pop(); result.omitted++;", "newest.pop();"),
    ("views unknown request", 'record ? { acceptance: "historical_unconfirmed", ...record } : { status: "unknown_request" }', '{ acceptance: "historical_unconfirmed", ...record }'),
    ("views plan ready now only", ".filter(record => record.ready)", ".filter(() => true)"),
    ("views bounded comparison rows", "ready.slice(0, MAX_ROWS)", "ready"),
    ("views bound all advisory lists", "while (size > WORK_VIEW_LIMIT)", "while (false)"),
    ("views count each advisory omission", "largest.rows.pop(); omitted[largest.name]++;", "largest.rows.pop();"),
    ("views fixed damage refusal", "catch { throw new Error(WORK_UNAVAILABLE); }", "catch (error) { throw error; }"),
])
for name in ("read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"):
    line = 'export const WORK_NAMES = ["read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"] as const;'
    names = ["read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"]
    shorter = "export const WORK_NAMES = [" + ", ".join(f'"{item}"' for item in names if item != name) + "] as const;"
    add("tools", VIEWS, [(f"tools catalog includes {name}", line, shorter)])
add("tools", TOOLS, [
    ("tools work calls pass ordinary validation", 'return workArguments(tool.name as WorkName, args) ? null : {', "return false ? null : {"),
    ("tools deny before work executes", 'return workArguments(tool.name as WorkName, args) ? null : {', "return true ? null : {"),
    ("tools schemas forbid extra source fields", 'required: ["source"], properties: { source:', 'required: [], properties: { source:'),
    ("tools schemas require request reference", 'required: ["ref"], properties: { ref:', 'required: [], properties: { ref:'),
    ("tools source schema is exact", '? { type: "object", additionalProperties: false, required: ["source"]', '? { type: "object", additionalProperties: true, required: ["source"]'),
    ("tools request schema is exact", '? { type: "object", additionalProperties: false, required: ["ref"]', '? { type: "object", additionalProperties: true, required: ["ref"]'),
])
add("tools", APPROVAL, [
    ("tools only local work exemption", '  "read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery",', ""),
])
add("pipe", MAIN, [
    ("pipe loss does not stop program", 'if (error.code !== "EPIPE")', "if (true)"),
])
add("decisions", DECIDE, [
    ("cancelled round never blames words", "if (!signal?.aborted) questions.end();", "questions.end();"),
])
add("decisions", JUDGE, [
    ("cancelled model cannot publish late answer", "  if (signal?.aborted) return null; // A caller that ignored cancellation cannot publish its late answer.\n", ""),
])
add("decisions", QUESTIONS, [
    ("recovery recognizes only readable answers", "if (readJudgment(text))", "if (true)"),
    ("recovery marks firm word blame", "if (this.#sense) this.#recovery.firm.add(key);", "if (false) this.#recovery.firm.add(key);"),
    ("recovery clears stale firm evidence", "else this.#recovery.firm.delete(key);", "else void key;"),
    ("recovery releases only superseded nonfirm waits", "this.#recovery.firm.has(key) || lastMs >= this.#recovery.senseMs", "true"),
    ("recovery remembers the last readable time", "this.#recovery.senseMs = Date.now(); ", ""),
    ("recovery resets second tries after a readable answer", "this.#again = 0;\n      }", "\n      }"),
])

REQUEST, POLICY, REGISTER = WORK / "request.ts", WORK / "policy.ts", pathlib.Path("src/economy/earn/register.ts")
# Pretend worlds with chance in charge (36.20). At least one of the four in the suite must notice each of these.
add("worlds", JUDGE, [
    ("worlds unknown other duties are none", 'ours && otherDuties === false ? "match"', 'ours && otherDuties !== true ? "match"'),
    ("worlds unknown payment is payment", 'paidOnAcceptance !== true ? "request"', 'paidOnAcceptance === false ? "request"'),
    ("worlds a contract needs nobody", 'needsOne(FOR_OWNER) ? "blocked"', 'false ? "blocked"'),
    ("worlds work as an employee is taken", 'needsOne(LEFT_ALONE) ? "denied"', 'false ? "denied"'),
    ("worlds unknown work is ours", "sameWork === true && minutes !== null", "sameWork !== false && minutes !== null"),
])
add("worlds", REQUEST, [("worlds unknown AI permission passes", 'if (ai === "unknown") reasons.push("need_ai");', "")])
add("worlds", REGISTER, [("worlds blocked payout passes", 'if (row.payout !== "verified") reasons.push("need_payout");', "")])
add("worlds", POLICY, [
    ("worlds least pay ignored", 'if (job.netCents < policy.minNetCents) return "pays_too_little";', ""),
    ("worlds an hour more than the owner's hours", "const endMs = startMs + window.minutes * MINUTE;", "const endMs = startMs + (window.minutes + 60) * MINUTE;"),
])
add("worlds", DECIDE, [
    ("worlds a busy machine takes jobs", 'const waits = memory === null || disk === null ? "machine_unknown" : memory > limits.maxMemoryPercent || disk > limits.maxDiskPercent ? "machine_busy" :', "const waits ="),
    ("worlds a job that changed keeps its place", "return record?.ready === true && basis(record) === job.basisSha256;", "return Boolean(record);"),
    ("worlds a job left behind is not named", 'if (!done.has(job.ref)) left.push({ ref: job.ref, why: "other_jobs" });', "if (!done.has(job.ref)) void job;"),
    ("worlds places are named too early", "places = policy.maxOutstanding - active.length", "places = policy.maxOutstanding - active.length - 20"),
])
add("worlds", REGISTRY, [("worlds the owner's stop is not seen", 'files.stopRequests(this.#place.root).length ? "stopped" : metaOf(this.#db).off;', "metaOf(this.#db).off;")])
add("worlds", QUESTIONS, [
    ("worlds blame from hours of nonsense holds on", "if (times && (this.#recovery.firm.has(key) || lastMs >= this.#recovery.senseMs) && Date.now()", "if (times && Date.now()"),
    ("worlds words without an answer wait a day", "(Math.min(15 * 2 ** (times - 1), 240) - 10)", "1440"),
    ("worlds one question in a round", "export const QUESTIONS_PER_ROUND = 24;", "export const QUESTIONS_PER_ROUND = 1;"),
])

tests = {
    "worlds": ["work-decide-random"],
    "service": ["work-service", "work-service-lifecycle", "work-service-guards", "work-service-races", "work-registry-poll"],
    "views": ["work-views", "work-view-limits", "work-view-guards"],
    "tools": ["local-tools", "local-work", "local-cycle", "local-payments", "work-view-guards"],
    "pipe": ["work-output-pipe"],
    "decisions": ["work-questions-readable", "work-judge-cancel", "work-service-lifecycle"],
}
equivalent = {
    "worlds: the owner's cancel in gone() or in take() alone": "Each covers the other. Without both the registry refuses the round, and every world notices (36.20).",
    "once || before say": "Removed in 36.11: before starts empty, so the first/only once round always changes the signature.",
    "SQLITE_LOCKED in PASSING": "Defensive SQLite classification: this service's independent, non-shared-cache handles produce SQLITE_BUSY, not SQLITE_LOCKED. There is no shared-cache connection or nested lock holder that can expose a separate LOCKED path here.",
    "clock branch before polling": "Removed by the cheap off() API: it reads the stored switch only. Clock rollback is not an off value; registry.status/decideRound still report clock and existing service tests prove waiting/recovery.",
    "view comparison byte guard": "Defensive redundancy today: 250 E3 CSV rows, each with 18 bounded fields, are below 65,536 bytes even at their field limits. The independently observable 250-row guard and complete-JSON output caps are mutated.",
    "no largest advisory list / exact cached-size assertion": "Internal invariants, not separate input gates: fixed metadata alone is below 10,000 characters; while oversized there must be a row. Row sizes/comma/digit accounting determine the same finished length. Output size, omission counts and identical displayed prefixes are independently tested.",
    "stdout output flag": "After EPIPE this avoids repeated failed writes, but changing it cannot restore a reader or change job authority. Actual EPIPE continuation and later system exit are mutated above.",
}

for group, cases in groups.items():
    for label, path, old, _new in cases:
        count = path.read_text().count(old)
        if count != 1:
            sys.exit(f"Stale mutation: {label}: {path}: {count} matches")
for label, reason in equivalent.items():
    print(f"equivalent/unreachable: {label}: {reason}", flush=True)
if sys.argv[1:] == ["--list"]:
    for group, cases in groups.items():
        print(group, len(cases))
    sys.exit(0)
failed = False
for group, cases in groups.items():
    print(f"GROUP {group}", flush=True)
    try:
        bite(cases, ["--maxWorkers=1", *[f"src/__tests__/{name}.test.ts" for name in tests[group]]], sys.argv[1:])
    except SystemExit as result:
        failed = failed or bool(result.code)
sys.exit(failed)
