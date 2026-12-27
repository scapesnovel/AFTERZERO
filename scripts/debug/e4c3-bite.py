"""E4c.3: takes away one protection of AFTERZERO's own decisions at a time and expects the shipped tests to notice.

Run from an AFTERZERO checkout: python3 scripts/debug/e4c3-bite.py [--part I/N] [word ...]. A survivor is a gap in the tests, never a
reason to drop the protection.
"""
import pathlib
import sys

from bite import bite

WORK = pathlib.Path("src/economy/work")
JUDGE, DECIDE, FIND, STORE = WORK / "judge.ts", WORK / "decide.ts", WORK / "find.ts", WORK / "protected-store.ts"
TESTS = [f"src/__tests__/{name}.test.ts" for name in ("work-judge", "work-registry-judged", "work-decide")]
cases = [(label, path, old, new) for path, group in {
    JUDGE: [
        ("length of an answer", "if (text.length > JUDGE_LIMITS.answer) return null;", ""),
        ("exact answer", " || Object.keys(given).sort().join() !== [...FIELDS].sort().join()", ""),
        ("answers are true, false or null", "![sameWork, otherDuties, paidOnAcceptance].every(said) || ", ""),
        ("known cases", " || !needs.every(each => SPECIAL.includes(each as string))", ""),
        ("no case twice", " || new Set(needs).size !== needs.length", ""),
        ("the tool tries the file", "try { runStage(cleanOrders, input); } catch { return null; }", ""),
        ("a closed job stays closed", '!request || facts.evidence === "closed"', "!request"),
        ("the tool and the words agree", "const ours = sameWork === true && minutes !== null;", "const ours = sameWork === true;"),
        ("the words say it is this work", "const ours = sameWork === true && minutes !== null;", "const ours = minutes !== null;"),
        ("other work is not ours", 'sameWork === false || minutes === null ? "other"', 'minutes === null ? "other"'),
        ("other duties hold", 'ours && otherDuties === false ? "match"', 'ours && otherDuties !== null ? "match"'),
        ("unclear duties hold", 'ours && otherDuties === false ? "match"', 'ours && otherDuties !== true ? "match"'),
        ("unusual terms hold", 'paidOnAcceptance !== true ? "request"', 'paidOnAcceptance === null ? "request"'),
        ("unclear terms hold", 'paidOnAcceptance !== true ? "request"', 'paidOnAcceptance === false ? "request"'),
        ("money is held by the source", 'rules.holdsMoney === "yes" && request.reserved === true', "request.reserved === true"),
        ("money is held for this job", 'rules.holdsMoney === "yes" && request.reserved === true', 'rules.holdsMoney === "yes"'),
        ("left alone", 'rights: needsOne(LEFT_ALONE) ? "denied" : facts.rights,', "rights: facts.rights,"),
        ("for the owner", 'access: needsOne(FOR_OWNER) ? "blocked" : facts.access,', "access: facts.access,"),
        ("no file yet", "request.input === null || ", ""),
        ("known words need no model", ' || (facts.scope === "match" && facts.evidence !== "request")', ""),
        ("code goes first", 'if (assess("r000001", made(BEST)(facts), now, false).state !== "ready") return null;', ""),
        ("other questions are other judgments", "QUESTIONS_SHA256, model, taskText", "model, taskText"),
        ("another model judges again", "QUESTIONS_SHA256, model, taskText", "QUESTIONS_SHA256, taskText"),
        ("other terms are judged again", "taskText(title, task), termsText(terms)]", "taskText(title, task)]"),
        ("the same words are judged once", "let judgment = memory.get(key);", "let judgment: Judgment | null = null;"),
        ("number of words", "title.length + task.length + terms.length > JUDGE_LIMITS.words || ", ""),
        ("may ask", " || !may()) return null;", ") return null;"),
        ("no answer changes nothing", "    if (!judgment) return null;\n", "    judgment ??= BEST;\n"),
        ("a judgment is kept", "    memory.put(key, judgment);\n", ""),
    ],
    FIND: [
        ("what changed while judging counts", "      if ((end = inTheWay())) break; // Judging takes time. What changed meanwhile counts.\n", ""),
        ("the judgment is recorded", "(made[i]?.(found.facts) ?? found.facts)", "found.facts"),
    ],
    STORE: [
        ("words are judged once in the registry", "SELECT RAISE(ABORT, 'words are judged once');", "SELECT 1;"),
        ("judgments never change", "SELECT RAISE(ABORT, 'judgments never change');", "SELECT 1;"),
        ("judgments are kept", "SELECT RAISE(ABORT, 'judgments are kept');", "SELECT 1;"),
        ("next judgment", "WHEN NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM judged)\n      OR EXISTS", "WHEN EXISTS"),
        ("one judgment per key", "key TEXT NOT NULL UNIQUE, judgment", "key TEXT NOT NULL, judgment"),
        ("digest of a judgment", "row.sha256 === judgedSha256(row) ? JSON.parse(row.judgment) as Judgment : workRefusal()", "JSON.parse(row.judgment) as Judgment"),
        ("a new version is a step", """        this.#db.prepare("UPDATE meta SET lastMs = lastMs").run(); // A new version is a step of its own.\n""", ""),
        ("upgrade", "if (release && versionOf(this.#db) < VERSION) this.#write", "if (false) this.#write"),
        ("release only what is active", "WHERE id = ? AND state = 'active'\");\n      for (const id of ids) if (end.run(now, id).changes !== 1) workRefusal();", "WHERE id = ?\");\n      for (const id of ids) end.run(now, id);"),
        ("cancelled requests are gone", "WHERE state IN ('active', 'cancelled')\").pluck", "WHERE state IN ('active')\").pluck"),
        ("taken requests are gone", "WHERE state IN ('active', 'cancelled')\").pluck", "WHERE state IN ('cancelled')\").pluck"),
    ],
    DECIDE: [
        ("books are read", 'catch { return { waits: "books", basis: [], book: null }; }', "catch { /* Taken as fine. */ }"),
        ("a consistent book", "book = financialReport(db); liquidity(book);", "book = financialReport(db);"),
        ("a measured machine", 'memory === null || disk === null ? "machine_unknown" : ', ""),
        ("memory limit", "memory > limits.maxMemoryPercent || ", ""),
        ("disk limit", " || disk > limits.maxDiskPercent", ""),
        ("shortfall", "book.shortfallCents > 0 || ", ""),
        ("least cash", " || book.availableCents < limits.minCashCents", ""),
        ("off", '  if (!on || !limits) return wait(off ?? "no_limits");\n', '  if (!limits) return wait("no_limits");\n'),
        ("closed", '  if (!open) return wait("closed");\n', ""),
        ("machine before reading", "  if (busy) return wait(busy);\n", ""),
        ("off before taking", "if (!on || !limits || !hours) return nothing", "if (!limits || !hours) return nothing"),
        ("machine before taking", 'if (waits || !book) return nothing(waits ?? "books");', 'if (!book) return nothing("books");'),
        ("questions per round", "() => asked < QUESTIONS_PER_ROUND && ++asked > 0", "() => ++asked > 0"),
        ("the owner's stop while reading", "return now.on && now.open && now.limits?.number === number ?", "return now.limits?.number === number ?"),
        ("changed jobs free their place", "    registry.release(counting.filter(each => !holds(each)).map(each => each.id));\n", ""),
        ("a job holds for its own revision", " && current.get(job.ref)!.revision === job.revision", ""),
        ("a job holds while it is ready", "current.get(job.ref)?.ready === true && ", ""),
        ("booked minutes", "Math.floor((hours.endMs - now) / MINUTE) - booked", "Math.floor((hours.endMs - now) / MINUTE)"),
        ("booked jobs come first", "asOfMs: now + booked * MINUTE", "asOfMs: now"),
        ("places", ".plan.rows.slice(0, places)", ".plan.rows"),
        ("only ready jobs", "records.filter(each => each.ready && !gone.has(each.ref))", "records.filter(each => each.facts.minutes !== null && !gone.has(each.ref))"),
        ("no job twice", "each.ready && !gone.has(each.ref)", "each.ready"),
        ("limits before the plan", "      if (why) left.push({ ref: job.ref, why });\n      return !why;", "      return true;"),
        ("the others go on", "jobs = jobs.filter(job => job.ref !== answer.ref); // The others go on.", "break;"),
        ("the program ends", "return signal?.aborted ? { ...wait(null), reads, asked } : ", "return "),
    ],
}.items() for label, old, new in group]
bite(cases, TESTS, sys.argv[1:])
