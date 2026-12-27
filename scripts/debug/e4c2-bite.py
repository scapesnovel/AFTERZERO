"""E4c.2: takes away one protection of the owner's limits at a time and expects the shipped tests to notice.

Run from an AFTERZERO checkout: python3 scripts/debug/e4c2-bite.py [--part I/N] [word ...]. A survivor is a gap in the tests, never a
reason to drop the protection. Every file is put back, also after an error.
"""
import os
import pathlib
import subprocess
import sys
import tempfile

WORK = pathlib.Path("src/economy/work")
POLICY, STORE, OWNER = WORK / "policy.ts", WORK / "protected-store.ts", WORK / "owner.ts"
TESTS = [f"src/__tests__/{name}.test.ts" for name in ("work-policy", "work-registry", "work-registry-history", "work-registry-review", "work-owner", "owner-rules")]
cases = []


def take(path, label, old, new=""):
    cases.append((label, path, old, new))


# The limits themselves.
for label, old, new in [
    ("plain JSON only", "if (!isDeepStrictEqual(given, input)) throw new Error();", ""),
    ("size", 'if (Buffer.byteLength(text) > POLICY_LIMITS.bytes) refuse("their size: at most 1 MiB");', ""),
    ("no extra field", "if (Object.keys(value).length !== Object.keys(checks).length) refuse(", "if (false) refuse("),
    ("number of sources", "Array.isArray(value) && value.length <= POLICY_LIMITS.sources", "Array.isArray(value)"),
    ("places at most 250", "maxOutstanding: whole(1, POLICY_LIMITS.outstanding)", "maxOutstanding: whole(1, 9_999)"),
    ("at least one cent", "minNetCents: whole(1, 999_999_999)", "minNetCents: whole(0, 999_999_999)"),
    ("percent below 90", "const percent = whole(1, POLICY_LIMITS.percent)", "const percent = whole(1, 100)"),
    ("start of the hours", "startMinuteUtc: whole(0, 1_439)", "startMinuteUtc: whole(0, 1_440)"),
    ("length of the hours", "minutes: whole(1, POLICY_LIMITS.windowMinutes) }", "minutes: whole(1, 1_440) }"),
    ("model on this machine", 'origin: value => sourceOrigin(value) && !value.endsWith(":0")', 'origin: value => typeof value === "string"'),
    ("model port", '&& !value.endsWith(":0")', ""),
    ("no cloud model", "&& !/[-:]cloud$/i.test(value)", ""),
    ("model name", "/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value)", "value.length > 0"),
    ("source rules", "try { rules = parseRules(each); } catch { return refuse(`sources[${i}]`); }", "rules = each as SourceRules;"),
    ("paid reading", 'rules.reading === "paid" || ', ""),
    ("upfront cost", "rules.upfrontCents || ", ""),
    ("deposit", " || rules.depositCents) refuse", ") refuse"),
    ("model is no source", "if (rules.origin === policy.model.origin) refuse(`sources[${i}].origin: it is the model's address`);", ""),
    ("no source twice", "if (new Set(sources.map(each => each[key])).size !== sources.length)", "if (false)"),
    ("frozen", "return freeze({ ...policy, sources });", "return { ...policy, sources };"),
    ("one text for the same limits", "JSON.stringify(sorted(policy))", "JSON.stringify(policy)"),
    ("hours after midnight", "for (const startMs of [today, today - DAY])", "for (const startMs of [today])"),
    ("hours end", "if (startMs <= now && now < endMs) return { startMs, endMs };", "if (startMs <= now && now <= endMs) return { startMs, endMs };"),
    ("known source", 'if (!rules) return "no_source";', "if (!rules) return null;"),
    ("source review", 'if (whyNot(rules, now)) return "source_not_open";', ""),
    ("left alone", 'if (job.special.some(each => (LEFT_ALONE as readonly Special[]).includes(each))) return "left_alone";', ""),
    ("for the owner", 'if (job.special.length) return "for_owner";', ""),
    ("no cost", 'if (job.costCents > 0) return "costs";', ""),
    ("least pay", 'if (job.netCents < policy.minNetCents) return "pays_too_little";', ""),
    ("minutes of a job", "job.minutes > (rules.maxMinutes ?? 0)", "false"),
    ("minutes of a job not known", "rules.maxMinutes ?? 0", "rules.maxMinutes ?? 99_999"),
    ("deadline", 'if (job.dueMs !== null && doneMs > job.dueMs) return "too_late";', ""),
]:
    take(POLICY, label, old, new)

# The registry: its schema, files, history and switch.
text = STORE.read_text()
schema = text[text.index("const SCHEMA = `"):text.index("PRAGMA user_version")]
for part in schema.split("CREATE TRIGGER ")[1:]:
    trigger = "CREATE TRIGGER " + part[:part.index("END;") + 4]
    message = trigger[trigger.index("RAISE("):trigger.index(");", trigger.index("RAISE(")) + 1]
    take(STORE, "guard " + part.split()[0], trigger, trigger.replace(message, "1"))
for label, old, new in [
    ("next job number", "NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM taken) OR ", ""),
    ("a job starts active", " OR NEW.state IS NOT 'active'", ""),
    ("newest limits", "\n      OR NEW.policy IS NOT (SELECT max(number) FROM policies)", ""),
    ("one place per request", " OR EXISTS (SELECT 1 FROM taken WHERE ref = NEW.ref AND state IN ('active', 'cancelled'))", ""),
    ("known ends", " OR NEW.state NOT IN ('expired', 'cancelled', 'new_limits', 'restored')", ""),
    ("ends once", "WHEN OLD.state IS NOT 'active' OR NEW.state NOT IN", "WHEN NEW.state NOT IN"),
    ("one active row", "CREATE UNIQUE INDEX taken_active", "CREATE INDEX taken_active"),
    ("minutes above zero", " CHECK (minutes > 0)", ""),
    ("end and state agree", ", CHECK ((state = 'active') = (endedMs IS NULL))", ""),
    ("limits digest", "return row && row.sha256 === policySha256(row.policy) ? row.policy : workRefusal();", "return row ? row.policy : workRefusal();"),
    ("job digest", "digest === takenSha256(row) && ", ""),
    ("version", 'db.pragma("user_version", { simple: true }) !== VERSION || ', ""),
    ("exact schema", "shape(db) !== expectedShape() ||", ""),
    ("model user of the registry", "written !== modelUid || ", ""),
    ("every limit is checked", "for (let number = newest(db); number > 0; number--) limitsText(db, number);", ""),
    ("old limits need not fit today", "number--) limitsText(db, number);", "number--) limitsOf(db, number);"),
    ("every job is checked", "  takenOf(db);\n}", "}"),
    ("foreign keys are checked", ' || (db.pragma("foreign_key_check") as unknown[]).length', ""),
    ("a user of its own", " || modelUid === uid", ""),
    ("whole model user", "!Number.isSafeInteger(modelUid) || modelUid < 0 || ", ""),
    ("whole paths", "!absolute(root) || !absolute(witness) ||\n", "\n"),
    ("registry is not the witness", "root === witness || ", ""),
    ("witness not inside the registry", " || witness.startsWith(root + path.sep)) workRefusal();\n  for", ") workRefusal();\n  for"),
    ("outside the state folder", "external(file, home); files.directory(path.dirname(file)); }", "files.directory(path.dirname(file)); }"),
    ("private parent", "external(file, home); files.directory(path.dirname(file)); }", "external(file, home); }"),
    ("lock on the witness", 'const notes = [path.join(root, LOCK), witness + ".writer-lock"]', "const notes = [path.join(root, LOCK)]"),
    ("lock on the registry", 'const notes = [path.join(root, LOCK), witness + ".writer-lock"]', 'const notes = [witness + ".writer-lock"]'),
    ("unknown files stay", "&& !UNPUBLISHED.test(name)) workRefusal();", "&& !UNPUBLISHED.test(name)) continue;"),
    ("private leftovers", "    files.regular(path.join(root, name));\n  }", "  }"),
    ("leftovers are cleared", "if (UNPUBLISHED.test(name)) fs.unlinkSync(path.join(root, name));", "if (UNPUBLISHED.test(name)) continue;"),
    ("fixed text", "try { return work(); } catch { return workRefusal(); }", "try { return work(); }"),
    ("history before the witness", """      checkHistory(this.#db, place.modelUid);
      // A witness exactly one step behind is a write that was cut off after its commit. Anything else is another history.
      if (release && this.#behind() === 1) files.privateWrite(place.witness, headOf(this.#db), true);""",
     """      if (release && this.#behind() === 1) files.privateWrite(place.witness, headOf(this.#db), true);
      checkHistory(this.#db, place.modelUid);"""),
    ("repair one step", "if (release && this.#behind() === 1) files.privateWrite", "if (false) files.privateWrite"),
    ("repair only one step", "if (release && this.#behind() === 1) files.privateWrite", "if (release && this.#behind()! >= 1) files.privateWrite"),
    ("history is checked on opening", "      checkHistory(this.#db, place.modelUid);\n      // A witness", "      // A witness"),
    ("no first installation beside a witness", "checkPlace(place); notRetired(place);\n      if (present(place.witness)) workRefusal();", "checkPlace(place); notRetired(place);"),
    ("only an unused registry is new", 'if (generation !== 1 || off !== "new" || newest(db)) workRefusal();', ""),
    ("unused: first step", "generation !== 1 || ", ""),
    ("unused: never enabled", 'off !== "new" || newest(db)', "newest(db)"),
    ("unused: no limits", ' || newest(db)) workRefusal();', ") workRefusal();"),
    ("note of the backup", 'if (files.readText(backup + ".manifest") !== manifest(head, bytes)) workRefusal();', ""),
    ("private backup", "files.readPrivate(backup, Infinity)", "fs.readFileSync(backup)"),
    ("restore ends every job", """db.prepare("UPDATE taken SET state = 'restored', endedMs = ? WHERE state = 'active'").run(Date.now());""", ""),
    ("restore starts off", "UPDATE meta SET off = 'restored', generation = generation + 1", "UPDATE meta SET off = NULL, generation = generation + 1"),
    ("restore retires the old place", "UPDATE meta SET off = 'restored', generation = generation + 1", "UPDATE meta SET off = 'restored'"),
    ("restore into a new place", """      vacant(place.root, false);
      const release = lock(place);
      try {
        vacant(place.root, false);""", """      files.privateDirectory(place.root);
      const release = lock(place);
      try {"""),
    ("witness of another history", "given.store !== store || ", ""),
    ("witness has two fields", 'Object.keys(given).sort().join() !== "generation,store" || ', ""),
    ("witness counts in whole steps", " || !Number.isSafeInteger(given.generation)", ""),
    ("private while in use", "    files.directory(this.#place.root); files.regular(path.join(this.#place.root, FILE));\n    for", "    for"),
    ("a retired place writes nothing", "    notRetired(place); // Before anything is written, also the witness.\n", ""),
    ("no first installation in a retired place", "checkPlace(place); notRetired(place);\n      if", "checkPlace(place);\n      if"),
    ("only one place after a restore ended", "[restoring(witness), restored(witness)].find(present)", "[restoring(witness)].find(present)"),
    ("a lost new place gives way", "if (begun !== root && present(path.join(begun, FILE))) workRefusal();", "if (begun !== root) workRefusal();"),
    ("a new place with its copy does not give way", "if (begun !== root && present(path.join(begun, FILE))) workRefusal();", ""),
    ("no folder for a restore that is refused", "outside(place, backup); notElsewhere(place);", "outside(place, backup);"),
    ("two restores at once", "        notElsewhere(place);\n", ""),
    ("a stop is confirmed only where it counts", "    WorkRegistry.view(place).close();\n", ""),
    ("no change is no step", "if (changes.get() !== start) this.#db", "this.#db"),
    ("known states of a job", ' && ["active", ...ENDED].includes(row.state)', ""),
    ("known reasons to be off", " || (off !== null && !OFF.includes(off))", ""),
    ("waits for somebody who is looking", "timeout: 1_000 });", "timeout: 0 });"),
    ("a place in use learns that it was retired", "    notRetired(this.#place);\n", ""),
    ("the place is named", "files.readText(note) !== root", "false"),
    ("a restore names its place", "        files.privateWrite(restoring(place.witness), place.root, true);\n", ""),
    ("the name goes when nothing came of it", "if (!present(path.join(place.root, FILE))) fs.rmSync(restoring(place.witness), { force: true });", ""),
    ("the name goes when the restore is done", "      if (release && present(restoring(place.witness))) fs.renameSync(restoring(place.witness), restored(place.witness));\n", ""),
    ("no backup under those names", '[witness + ".writer-lock", restoring(witness), restored(witness)]', '[witness + ".writer-lock"]'),
    ("fresh before a write", "      this.#fresh();\n      const changes", "      const changes"),
    ("writer needs the exact witness", "if (behind === 0 || (behind === 1 && !this.#release)) return;", "if (behind === 0 || behind === 1) return;"),
    ("a view looks again", "behind < 0 || this.#release || attempt === 4", "behind < 0 || this.#release || attempt === 1"),
    ("a view stops looking", "|| attempt === 4) workRefusal();", "|| attempt === 40) workRefusal();"),
    ("a view never goes back", "behind === null || behind < 0 || ", "behind === null || "),
    ("a view only reads", "readonly: release === null", "readonly: false"),
    ("every change is a step", """if (changes.get() !== start) this.#db.prepare("UPDATE meta SET generation = generation + 1").run();""", ""),
    ("the witness follows", "      if (headOf(this.#db) !== before) files.privateWrite(this.#place.witness, headOf(this.#db), true);\n", ""),
    ("stop from outside", 'return files.stopRequests(this.#place.root).length ? "stopped" : metaOf(this.#db).off;', "return metaOf(this.#db).off;"),
    ("new limits end every job", """this.#db.prepare("UPDATE taken SET state = 'new_limits', endedMs = ? WHERE state = 'active'").run(now);""", ""),
    ("new limits switch off", """this.#db.prepare("UPDATE meta SET off = 'new_limits'").run();""", ""),
    ("enable needs limits", "limitsOf(this.#db, newest(this.#db)); // There are limits, and they can still be read.", ""),
    ("enable accepts the clock", """UPDATE meta SET off = NULL, lastMs = ?").run(now)""", """UPDATE meta SET off = NULL, lastMs = max(lastMs, ?)").run(now)"""),
    ("enable ends other hours", "        this.#expire(now);\n      });\n      for", "      });\n      for"),
    ("enable takes back only stops it saw", "for (const file of seen) fs.unlinkSync(file);", "for (const file of files.stopRequests(this.#place.root)) fs.unlinkSync(file);"),
    ("form of a decision", "if (!Array.isArray(jobs) || !jobs.length || !jobs.every(isDecided)) workRefusal();", ""),
    ("off takes nothing", "      if (off) return withheld(off);\n", ""),
    ("clock set back", 'if (now < metaOf(this.#db).lastMs) return withheld("clock");', ""),
    ("clock is remembered", """      this.#db.prepare("UPDATE meta SET lastMs = ?").run(now);\n""", ""),
    ("jobs end with their hours", "      this.#expire(now);\n      const number", "      const number"),
    ("outside the hours", 'if (!hours) return withheld("closed");', "if (!hours) return { taken: [] };"),
    ("places", 'if (before.length + jobs.length > limits.maxOutstanding) return withheld("places");', ""),
    ("minutes already booked", "let doneMs = now + before.reduce((sum, each) => sum + each.minutes, 0) * MINUTE", "let doneMs = now"),
    ("each limit of a job", "if (past) return withheld(past, job.ref);", ""),
    ("minutes left", 'if (doneMs > hours.endMs) return withheld("time", job.ref);', ""),
    ("twice in one call", "rows.some(each => each.ref === job.ref) || ", ""),
    ("cancelled for good", """if (takenOf(this.#db, "WHERE ref = ? AND state = 'cancelled'", job.ref).length) return withheld("cancelled", job.ref);""", ""),
    ("cancel only what is active", "WHERE id = ? AND state = 'active'\").run(now, id).changes !== 1", "WHERE id = ? AND state = 'active'\").run(now, id).changes > 1"),
    ("counts only while on", 'counts: off === null && row.state === "active"', 'counts: row.state === "active"'),
    ("counts only while active", 'off === null && row.state === "active" && row.startMs', "off === null && row.startMs"),
    ("counts only in its hours", " && row.startMs <= now && now < row.endMs", ""),
    ("status names the clock", '(now < metaOf(this.#db).lastMs ? "clock" : null)', "null"),
    ("backup only while off", "if (!this.#release || !this.#off()) workRefusal();", "if (!this.#release) workRefusal();"),
    ("backup only by the writer", "if (!this.#release || !this.#off()) workRefusal();", "if (!this.#off()) workRefusal();"),
    ("backup never over a file", 'if (present(file) || present(file + ".manifest")) workRefusal();', ""),
    ("backup beside neither", "[root, witness].some(each => file === each || file.startsWith(each + path.sep))", "false"),
    ("backup is no lock", '[witness + ".writer-lock", restoring(witness), restored(witness)]', "[restoring(witness), restored(witness)]"),
    ("backup outside the state folder", "external(file, privateHome()); files.directory(path.dirname(file));\n}", "files.directory(path.dirname(file));\n}"),
    ("stop needs a registry", "files.regular(path.join(place.root, FILE)); files.readText(place.witness); files.requestStop", "files.requestStop"),
]:
    take(STORE, label, old, new)

# The owner's controls.
for label, old, new in [
    ("whole path of the config", "if (absolute(config)) {", "if (config) {"),
    ("no words after a control", 'kind === "stop") && count === 2', 'kind === "stop")'),
    ("whole path of a file", 'kind === "backup") && count === 3 && absolute(value)', 'kind === "backup") && count === 3'),
    ("restore says latest", '&& latest === "--latest-exclusive"', ""),
    ("number of a job", "/^[1-9][0-9]{0,14}$/.test(value)", "true"),
    ("exact config", 'Object.keys(value).sort().join() !== "modelUid,root,version,witness" || ', ""),
    ("config version", " || value.version !== 1) return workRefusal();", ") return workRefusal();"),
    ("size of the config", "privateJson(file, 4_096)", "privateJson(file, 4_096_000)"),
    ("private config", "return JSON.parse(files.readText(file, max)) as unknown;", 'return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;'),
    ("fixed message", "error instanceof WorkPolicyError ? error.message : FAILED", "(error as Error).message + control.config"),
]:
    take(OWNER, label, old, new)

args = sys.argv[1:]
part, parts = 0, 1
if args[:1] == ["--part"]:
    part, parts = (int(each) for each in args[1].split("/")); part -= 1; args = args[2:]
chosen = [case for i, case in enumerate(cases) if i % parts == part and (not args or any(word.lower() in case[0].lower() for word in args))]
for label, path, old, _new in cases:
    if path.read_text().count(old) != 1:
        sys.exit(f"The code changed, so this case must too ({path.read_text().count(old)} matches): {label}")
survived = []
for label, path, old, new in chosen:
    original = path.read_text()
    changed = original.replace(old, new)
    if path == OWNER and "fs.readFileSync" in new:
        changed = 'import fs from "node:fs";\n' + changed
    try:
        path.write_text(changed)
        with tempfile.TemporaryDirectory() as home:
            run = subprocess.run(["pnpm", "exec", "vitest", "run", "--bail=1", *TESTS], capture_output=True, text=True, env={**os.environ, "HOME": home})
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
