"""Purpose: show that the tests of E4b (26.12.2026) bite. Each case undoes or weakens one protection of the code, runs the tests
that should notice, and puts the file back. A case that survives is a gap in the tests.
Run in a clone with nothing uncommitted under src/: python3 scripts/debug/e4b-bite.py [log|connection|rules|read ...]
"""
import pathlib, subprocess, sys, tempfile
SCHEMA, DATABASE, CHECKPOINT = "src/state/schema.ts", "src/state/database.ts", "src/state/checkpoint-db.ts"
STORE, REQUEST, READS = "src/economy/work/store.ts", "src/economy/work/request.ts", "src/economy/work/reads.ts"
CALL, SOURCE, RULES, FIND = "src/net/guarded-call.ts", "src/economy/work/source.ts", "src/economy/work/rules.ts", "src/economy/work/find.ts"
# Section: the test files that should notice, and its cases as (what is weakened, file, old text that stands there once, new text).
CASES = {
 "log": (["work-reads-schema", "work-reads"], [
  ("gap accepted", SCHEMA,
   "NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_reads) OR",
   "0 OR"),
  ("updates accepted", SCHEMA,
   "CREATE TRIGGER work_read_no_update BEFORE UPDATE ON work_reads\n    BEGIN SELECT RAISE(ABORT, 'The log of reads is immutable'); END;",
   "CREATE TRIGGER work_read_no_update BEFORE UPDATE ON work_reads\n    BEGIN SELECT 1; END;"),
  ("task index no longer required", DATABASE,
   '  requireObjects(db, "work_requests", ["index:work_request_task"], refusal);', ""),
  ("row 100001 accepted", SCHEMA, "NEW.sequence > 100000 OR", "NEW.sequence > 100001 OR"),
  ("wrong failure count accepted", SCHEMA,
   "NEW.failures IS CASE WHEN NEW.reason IS NULL", "NEW.failures IS NEW.failures OR CASE WHEN NEW.reason IS NULL"),
  ("schema alterations accepted", DATABASE,
   "if (found.some(sql => !MIGRATION_V23.includes(sql))) throw new Error(refusal);", "void found;"),
  ("backup skips row verification", CHECKPOINT, "    checkReads(db);", "    void db;"),
  ("changed field accepted", READS, "row.digest !== digestOf(row, last) ||", ""),
  ("backward clock accepted", READS,
   'if (now < seenMs) return { refused: "clock", nextMs };', "void seenMs;"),
  ("longer changed interval ignored", READS, "start ? start.atMs + everyMs : 0", "0"),
  ("failures no longer double wait", READS, "everyMs * 2 ** failures", "everyMs"),
  ("failure cap grows beyond one day", READS,
   "Math.min(everyMs * 2 ** failures, DAY)", "Math.min(everyMs * 2 ** failures, 2 * DAY)"),
  ("source wait shortened to one day", READS, "Math.min(waitMs, LONGEST_WAIT)", "Math.min(waitMs, DAY)"),
  ("stale reader still newest", READS,
   "return newest?.sequence === read.sequence && newest.digest === read.digest && restored < read.sequence;", "return true;"),
  ("restore barrier omitted", READS,
   "if (!owner || (last?.sequence ?? 0) >= MAX_ROWS) return;", "if (true) return;"),
 ]),
 "connection": (["guarded-call", "work-source"], [
  ("private DNS answer", CALL, 'if (found.some(each => privateAddress(each.address)))', 'if (false)'),
  ("last authorization", CALL, 'if (!authorize())', 'if (false && !authorize())'),
  ("exact host header", CALL, 'host: this.#origin.host', 'host: "wrong.invalid"'),
  ("pace before dispatch", CALL, 'if (wait > 0)', 'if (false && wait > 0)'),
  ("response byte ceiling", CALL, 'if (size > this.#limits.maxBytes)', 'if (false && size > this.#limits.maxBytes)'),
  ("stop before lookup", CALL, 'if (signal?.aborted) return { kind: "not-sent", reason: "stopped" };\n    const secure', 'if (false && signal?.aborted) return { kind: "not-sent", reason: "stopped" };\n    const secure'),
  ("stop during response", CALL, 'signal?.addEventListener("abort", stop, { once: true });', ''),
  ("remove abort listener", CALL, 'signal?.removeEventListener("abort", stop);', ''),
  ("exact page shape", SOURCE, 'Object.keys(json).sort().join() !== "next,requests"', 'false'),
  ("fifty per page", SOURCE, 'requests.length > PER_PAGE', 'requests.length > PER_PAGE + 1'),
  ("exact request shape", SOURCE, 'Object.keys(rest).length === NAMES.length &&', ''),
  ("fatal UTF-8", SOURCE, '{ fatal: true }', '{ fatal: false }'),
  ("stop hung lookup", CALL, 'const quit = () => done(null);', 'const quit = () => {};'),
  ("loopback only", SOURCE, 'if (!sourceOrigin(origin))', 'if (false && !sourceOrigin(origin))'),
  ("retry after seconds", SOURCE, 'return Number(header) * 1_000;', 'return Number(header);'),
 ]),
 "rules": (["work-rules", "work-facts"], [
  ("allow extra rule fields", RULES, "Reflect.ownKeys(value).length === names.length", "Reflect.ownKeys(value).length >= names.length"),
  ("allow fractions in rule limits", RULES, "Number.isSafeInteger(value) && Number(value) >= min", "typeof value === \"number\" && Number(value) >= min"),
  ("allow fifty-one entries", RULES, "value.length <= RULE_LIMITS.entries", "value.length <= RULE_LIMITS.entries + 1"),
  ("allow duplicate entries", RULES, "new Set(value.map(each => (each as Record<string, unknown>)[key])).size === value.length", "true"),
  ("allow review longer than ninety days", RULES, "length > REVIEW", "length > REVIEW + 60_000"),
  ("allow expired rules at boundary", RULES, "now >= Date.parse(rules.validUntil)", "now > Date.parse(rules.validUntil)"),
  ("do not freeze nested entries", RULES, "list.forEach(each => Object.freeze(each));", ""),
  ("omit source from rules digest", RULES, "...RULES.map(name => {", "...RULES.filter(name => name !== \"source\").map(name => {"),
  ("trust source over denied rights", RULES, 'ours === "denied" || said === "denied"', 'said === "denied"'),
  ("take smaller cash requirement", RULES, "Math.max(ours, said)", "Math.min(ours, said)"),
  ("ignore worse source costs", RULES, "agreed?.[name] ?? 0, said ?? 0", "agreed?.[name] ?? 0, 0"),
  ("allow unreviewed task scope", RULES, 'scope: known ? "match" : "unclear"', 'scope: "match"'),
  ("trust request alone for funded evidence", RULES, 'rules.holdsMoney === "yes" && request.reserved === true', 'request.reserved === true'),
  ("ignore input when hashing a job", RULES, 'sha256(["work-task-1", text, input])', 'sha256(["work-task-1", text])'),
  ("log source text instead of dropping it", RULES, "const { title, task, input, terms } = request,", "console.log(request.title); const { title, task, input, terms } = request,"),
 ]),
 "read": (["work-find", "work-find-process", "work-find-boundary"], [
  ("changed rules", FIND, "rulesSha256(current) === digest", "true"),
  ("drop in-flight page", FIND, "if ((end = inTheWay())) break;", "if (false) break;"),
  ("repeated cursor", FIND, "page.next !== null && asked.has(page.next)", "false"),
  ("page ceiling", FIND, "counts.pages >= approved.pages", "false"),
  ("report capacity limit", FIND, "if (recorded.limit) { end = recorded.limit; break; }", "if (false) { end = recorded.limit; break; }"),
  ("newest read before call", FIND, 'inside(db, false, () => isNewest(db, read)) ? null : "superseded"', 'true ? null : "superseded"'),
  ("three day refresh", STORE, "const NOT_OURS = [\"skill_gap\", \"closed\", \"past_due\"], REFRESH = 3 * DAY;", "const NOT_OURS = [\"skill_gap\", \"closed\", \"past_due\"], REFRESH = 4 * DAY;"),
  ("future sighting", STORE, "seen < 0 || seen >= REFRESH", "seen >= REFRESH"),
  ("last reserved revision", STORE, "request.revision < MAX_REVISIONS - 1", "request.revision < MAX_REVISIONS"),
  ("day allowance includes crashes", STORE, ".get(source, now - DAY)", ".get(source, now)"),
  ("E3 batch ceiling", STORE, "ready.slice(0, MAX_ROWS)", "ready.slice(0, MAX_ROWS + 1)"),
  ("unchanged page idempotency", STORE, "if (alike(request, facts ?? unknown) && !old)", "if (false)"),
  ("clock during answer", FIND, 'if (Date.now() < read.atMs) return "clock";', 'if (false) return "clock";'),
  ("production intake boundary", CHECKPOINT, 'import { checkReads, markRestored } from "../economy/work/reads.js";',
   'import { checkReads, markRestored } from "../economy/work/reads.js";\nimport "../economy/work/find.js";'),
  ("backup network boundary", READS, 'import type Database from "better-sqlite3";',
   'import type Database from "better-sqlite3";\nimport "node:net";'),
 ]),
}
survived, count = [], 0
for section in sys.argv[1:] or CASES:
    tests, cases = CASES[section]
    for name, path, old, new in cases:
        file = pathlib.Path(path); text = file.read_text(); count += 1
        if text.count(old) != 1: sys.exit(f"The code changed, update this case: {name}")
        try:
            file.write_text(text.replace(old, new))
            with tempfile.TemporaryDirectory() as home:
                run = subprocess.run(["pnpm", "exec", "vitest", "run", "--bail=1", *[f"src/__tests__/{test}.test.ts" for test in tests]],
                    capture_output=True, text=True, env={**__import__("os").environ, "HOME": home})
        finally: file.write_text(text)
        print("noticed " if run.returncode else "SURVIVED", section, "-", name, flush=True)
        if not run.returncode: survived.append(name)
print(f"{count - len(survived)} of {count} noticed"); sys.exit(bool(survived))
