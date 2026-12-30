#!/usr/bin/env python3
"""
Purpose: takes away each guard of E4f once and runs the tests that must notice it. So far: the record of sendings (E4f.1), the two modes that send (E4f.2), the customer's answer and the payment (E4f.3), what the separate review showed, and what the model sees (E4f.4).
A disposable checkout only; every file is put back. No case counts by the pin of the registry's versions, which would notice any change.
This is a list of named guards, not proof that every expression has a test.
Introduced: HANDOFF.md, note 37.18 (28.12.2026). E4f.2: note 38.6, E4f.3: note 38.17, the review: note 38.21 (29.12.2026), the view: session 39 (30.12.2026).
Run from the repository root:
  python3 scripts/debug/e4f-bite.py [part of a name] [shard/shards]     --check only looks whether each guard is still found once
"""
import json, pathlib, subprocess, sys
root = pathlib.Path(__file__).resolve().parents[2]
W = "src/economy/work/"
E, D, P, N, S = (W + name for name in ("execute.ts", "delivery.ts", "protected-store.ts", "decide.ts", "sending-records.ts"))
V6 = P + "#6"  # Only the text of version 6. The versions before it hold many of the same words.
sto, rou, old5 = "work-sending-store", "work-sending-rounds", "work-delivery-store"
O, H, T, F, M, C = (W + name for name in ("sending.ts", "deliveries-http.ts", "sent-files.ts", "find.ts", "service.ts", "owner.ts"))
ser, form, chance, pay, review = "work-sending-service", "work-deliveries-http", "work-sending-random", "work-sending-paid", "work-sending-review"
Q = W + "payment.ts"
V, K, X = W + "delivery-views.ts", "src/state/checkpoint-db.ts", "src/state/schema.ts"
view = "work-delivery-views"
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
 # The form of the way back (E4f.2).
 *[(f"form-{name}", H, text, new, form) for name, text, new in [
  ("only-a-200", "if (status !== 200) return { json: null, waitMs };", ""), ("real-utf8", '"utf-8", { fatal: true }', '"utf-8", { fatal: false }'), ("wait-when-asked", "status === 429 || status === 503 ? waitOf(retryAfter) : 0", "waitOf(retryAfter)"), ("wait-counts", "status === 429 || status === 503 ? waitOf(retryAfter) : 0", "0"),
  ("as-many-as-asked", "value.length === keys.length && value.every(isSaid)", "value.every(isSaid)"), ("each-in-its-form", "value.length === keys.length && value.every(isSaid)", "value.length === keys.length"), ("each-once", "named.size === keys.length && keys.every(key => named.has(key)) ? said : null", "said"), ("all-of-them", "&& keys.every(key => named.has(key)) ? said", "? said"),
  ("our-key", "isSaid(json) && json.key === key && json.state", "isSaid(json) && json.state"), ("unknown-is-no-receipt", '&& json.state !== "unknown" ? json', "? json"), ("left-when-connected", 'left: answer.kind !== "not-sent",', "left: true,"), ("left-is-said", 'left: answer.kind !== "not-sent",', "left: false,"), ("withheld", '(answer.reason === "dispatch-withheld" || answer.reason === "stopped")', "true"),
  ("our-request", "!sent.recipient.endsWith(`:${refSha256(receipt.request)}`) ||", ""), ("possible-size", "(same && receipt.bytes !== sent.package_bytes)", "false"), ("other-package", "...(same ? {} : { reason: \"other_package\" as const }),", ""), ("payer-with-sum", "&& (value.payer === null) === (value.cents === null)", ""), ("who-pays", "...(payer !== null && cents !== null ? { payer, cents } : {})", ""),
  ("any-name-of-a-request", "encodeURIComponent(request)", "request"), ("digest-of-the-refusal", '"work-refusal-1", said.key, said.reason]', '"work-refusal-1", said.key]'), ("receipt-of-this-key", '"work-receipt-1", said.key, ...', '"work-receipt-1", ...')]],
 # The files as they went out.
 ("file-exactly-this", T, '=== made ? archive : null', '.length ? archive : null', ser), ("file-private-folder", T, "files.privateDirectory(this.#folder);", "fs.mkdirSync(this.#folder, { recursive: true });", ser), ("file-half-written", T, "UNFINISHED.test(name) || ", "", ser),
 ("file-unknown-name", T, "PACKAGE.test(name) && !kept", "!kept", ser), ("file-still-of-use", T, "(PACKAGE.test(name) && !kept.has(name.slice(0, 64)))", "PACKAGE.test(name)", ser), ("file-without-a-use", T, "|| (PACKAGE.test(name) && !kept.has(name.slice(0, 64)))", "", ser),
 # What the registry says of them.
 ("key-of-this-registry", P, '"work-delivery-key-1", store, request', '"work-delivery-key-1", request', ser), ("key-nobody-can-work-out", P, '"work-delivery-key-1", store, request', '"work-delivery-key-1", sha256(["work-store-1", store]), request', ser), ("key-of-this-request", P, '"work-delivery-key-1", store, request', '"work-delivery-key-1", store', ser),
 ("ways-of-an-older-registry", P, "versionOf(this.#db) < 6 ? [] : this.#db.prepare<[], Sending>", "this.#db.prepare<[], Sending>", ser), ("arrived-of-an-older-registry", P, "versionOf(this.#db) < 6 ? [] : this.#db.prepare<[], Arrived>", "this.#db.prepare<[], Arrived>", pay), ("ways-whatever-is-said-later", P, "WHERE state IN ('sending', 'absent', 'delivered', 'refused') GROUP BY execution", "GROUP BY execution", ser), ("kept-never-after-a-cancel", P, "WHERE taken.state = 'completed' AND\n      (NOT EXISTS", "WHERE\n      (NOT EXISTS", ser),
 ("kept-while-it-may-go-again", P, "(NOT EXISTS (SELECT 1 FROM deliveries WHERE execution = sendings.execution AND state = 'withdrawn') OR", "(", ser), ("kept-for-30-days", P, "(sendings.state = 'delivered' AND at_ms > ?)", "(sendings.state = 'delivered' AND at_ms > ? - 1)", ser), ("kept-only-what-arrived", P, "(sendings.state = 'delivered' AND at_ms > ?)", "at_ms > ?", ser),
 # The read that lets it out.
 ("read-waits-as-asked", F, "waitMs = Math.max(waitMs, await hooks.arrived(", "waitMs = Math.max(waitMs, 0 * await hooks.arrived(", ser), ("read-keeps-the-longer-wait", F, "waitMs = Math.max(waitMs, page.waitMs); break;", "waitMs = page.waitMs; break;", ser), ("read-is-asked-again-after", F, "if ((judge || hooks) && (end = inTheWay())) break;", "", ser),
 ("clear-comes-out", D, "clear.push({ execution, job, request: each.request!, found });", "", ser), ("question-before-the-look", E, "const asked = await outbox?.ask(rules, source) ?? 0, clear = looks.page(rules, page, receivedMs);", "const clear = looks.page(rules, page, receivedMs), asked = await outbox?.ask(rules, source) ?? 0;", ser),
 ("no-service-no-job", E, "if (ready && outbox && !outbox.serves(facts.source)) {", "if (false) {", ser), ("open-is-counted", E, "outbox?.finish();", "", ser),
 # The question and the sending.
 *[(f"out-{name}", O, text, new, ser) for name, text, new in [
  ("one-question-a-read", "if (this.#asked.has(rules.source)) return 0;", ""), ("ask-only-open", 'each.state === "sending" && Date.now()', "Date.now()"), ("ask-only-there", "open = all.filter(there)", "open = all"), ("ask-90-days", " && Date.now() - each.at_ms < ASK_MS)", ")"), ("ask-fifty", ".slice(0, PER_QUESTION)", ""), ("ask-only-when-allowed", "() => this.#may(rules)", "() => true"),
  ("ask-in-the-hours", "return on && open && today", "return on && today"), ("ask-while-on", "return on && open && today", "return open && today"), ("no-answer-no-service", 'said ? null : "no_service"', "null"), ("not-about-this-one", "if (outcome) this.#settle(execution, outcome); // Otherwise", "this.#settle(execution, outcome!); // Otherwise"), ("sweep-after-the-question", "if (said?.length) this.#files.sweep(registry);", ""),
  ("nothing-once-told-to-end", "this.signal?.aborted ? [] : [...clear]", "[...clear]"), ("least-tried-first", "tried(a) - tried(b) || ", ""), ("nearest-deadline", "(a.job.dueMs ?? Infinity) - (b.job.dueMs ?? Infinity) || ", ""), ("only-where-served", 'closed === null ? each ? inTheWay(each) : "cancelled" : closed ?? "no_service"', 'each ? inTheWay(each) : "cancelled"'),
  ("looked-again-before-the-note", 'each ? inTheWay(each) : "cancelled"', 'each ? null : "cancelled"'), ("asked-right-before", "() => inTheWay({ ...each, sending: null }) === null", "() => true"), ("noted-before-it-goes", "try { registry.startSending(execution, parcel); } catch", "try { /* nothing */ } catch"), ("wait-of-the-reply", "waitMs = Math.max(waitMs, asks);", ""),
  ("never-left-is-absent", '!left ? { state: "absent", reason: "not_sent" } as const : said', "said"), ("refused-file-goes", "if (outcome) this.#files.sweep(registry);", ""), ("nothing-after-no-answer", 'if (!withheld && (!left || !outcome)) this.#asked.set(rules.source, "no_answer");', ""), ("held-for-the-real-reason", "if (!withheld && (!left", "if ((!left"),
  ("nothing-noted-at-the-end", "if (this.signal?.aborted) break;", ""), ("same-file-again", "sending ? this.#files.read(key, noted!) : null", "null"), ("other-package-is-noted", "this.registry.pack(execution, ad!, made); }", "}"), ("file-before-the-note", "this.#files.write(key, made.archive);", ""), ("full-disk-ends-nothing", "catch { return null; } // A full disk", "finally { /* nothing */ } // A full disk"),
  ("last-try-is-said", "if (was && !here()) report.not_received++;", ""), ("deleted-twin-is-said", "report.duplicate += twins;", ""), ("other-package-is-said", "if (outcome.reason) report.other_package++;", "")]],
 # The program and the owner.
 ("only-the-modes-that-send", M, "deliver ? new Outbox(registry, place, sending, ending.signal, after) : undefined", "new Outbox(registry, place, sending, ending.signal, after)", ser), ("sweep-at-every-start", M, "    files.sweep(registry);\n    for (", "    for (", ser), ("sweep-in-every-round", M, "      files.sweep(registry); // Here", "      // Here", ser), ("say-an-open-one-once", M, "&& open !== onTheWay)", ")", ser),
 ("say-what-went", M, "went = happened(sending) || ", "went = ", ser), ("say-it-at-the-end", M, "|| delivery.withdrawn || happened(sending)) say(", "|| delivery.withdrawn) say(", ser), ("say-that-one-may-be-out", M, "mode.deliver ? ENDED_SENDING : ENDED", "ENDED", ser), ("cancel-deletes-the-file", C, "new SentFiles(place).sweep(registry); }", "}", ser),
 ("status-names-the-open", C, "    ...packages(registry),\n", "", ser),
 # The payment at the node.
 *[(f"pay-{name}", Q, text, new, pay) for name, text, new in [
  ("wallet-is-an-address", 'typeof each === "string" && /^0x(?!0{40}$)[0-9a-fA-F]{40}$/.test(each)', "true"), ("node-on-this-machine", "node: sourceOrigin }", 'node: each => typeof each === "string" }'), ("wallet-in-one-spelling", "String(value.wallet).toLowerCase()", "String(value.wallet)"),
  ("silent-node-is-left-alone", "if (this.#closed) return this.#closed;", ""), ("on-base", "if (whole(await this.#ask(\"eth_chainId\")) !== BASE.chainId) return", "if (whole(await this.#ask(\"eth_chainId\")) < 0) return"), ("known", 'if (receipt === null) return "not_found";', ""),
  ("of-this-transaction", "if (hex(receipt.transactionHash) !== transaction) broken();", ""), ("final", 'if (number > this.#final) return "not_final";', ""), ("in-the-final-block", 'if (block.hash !== hex(receipt.blockHash)) return "not_final";', ""),
  ("succeeded", 'if (whole(receipt.status) !== 1) return "failed";', ""), ("at-its-place", "whole(each?.logIndex) === Number(place)", "whole(each?.logIndex) >= 0"), ("is-usdc", "hex(log.address) !== USDC || ", ""), ("two-parties", "log.topics.length !== 3 || ", ""),
  ("is-a-transfer", " || hex(log.topics[0]) !== TRANSFER) return", ") return"), ("to-the-own-wallet", 'if (hex(log.topics[2]) !== padded(this.income.wallet)) return "not_ours";', ""), ("from-the-payer", 'if (hex(log.topics[1]) !== padded(payer)) return "other_payer";', ""),
  ("exactly-the-pay", 'if (BigInt(hex(log.data)) !== BigInt(cents) * UNITS_PER_CENT) return "other_amount";', ""), ("not-too-small", "!== BigInt(cents) * UNITS_PER_CENT", "< BigInt(cents) * UNITS_PER_CENT"), ("not-too-large", "!== BigInt(cents) * UNITS_PER_CENT", "> BigInt(cents) * UNITS_PER_CENT"),
  ("after-the-receipt", 'block.ms > afterMs ? null : "too_early"', "null"), ("later-than-the-receipt", "block.ms > afterMs", "block.ms >= afterMs"),
  ("own-wallet-is-no-payer", "due.payer === this.income.wallet || ", ""), ("new-coins-are-no-payer", " || due.payer === NOBODY) return", ") return"), ("thirty-seconds-a-round", "if (Date.now() >= this.#untilMs) {", "if (false) {"), ("odd-one-spoils-only-itself", 'answer.reason !== "oversized-answer"', "true"), ("status-200", '    if (answer.kind !== "answer" || answer.status !== 200) return broken();', '    if (answer.kind !== "answer") return broken();'), ("version", 'said?.jsonrpc === "2.0" && ', "said && "), ("our-question", " && said.id === id", ""),
  ("no-error-beside-it", " && said.error === undefined", ""), ("lasting-codes", 'new Set<Unpaid>(["failed", "no_transfer", "not_ours", "other_payer", "other_amount", "too_early"])', "new Set<Unpaid>()")]],
 *[(f"after-{name}", O, text, new, pay) for name, text, new in [
  ("90-days", "Date.now() - each.at_ms < ASK_MS && (each.answer", "(each.answer"), ("only-what-is-missing", " && (each.answer === null || each.paid === null)", ""), ("still-without-a-payment", "(each.answer === null || each.paid === null)", "each.answer === null"), ("still-without-an-answer", "(each.answer === null || each.paid === null)", "each.paid === null"),
  ("forgets-what-is-over", "if (!left.has(execution)) known.delete(execution);", ""), ("longest-ago-first", "a.last - b.last || ", ""), ("chance-after-a-start", "a.chance - b.chance", "0"), ("only-there", ".filter(there) ?? []", " ?? []"), ("open-ones-first", "[...open.filter(each => turn.has(each)), ...arrived]", "[...arrived, ...open.filter(each => turn.has(each))]"),
  ("remembers-when", "after?.asked.set(execution, Date.now());", "{}"), ("settled-once", 'noted.state === "sending" ? outcomeOf(word, noted) : null', "outcomeOf(word, noted)"), ("about-this-package", ' || outcome?.state !== "delivered") {', ") {"), ("first-receipt-stays", "const same = outcome.receipt_sha256 === each.receipt_sha256,", "const same = true,"),
  ("answer-only-with-it", "if (same && answer && !each.answer)", "if (answer && !each.answer)"), ("first-answer-stays", "if (same && answer && !each.answer)", "if (same && answer)"), ("named-no-longer", "if (!payment) this.after?.found.delete(each.execution); else if", "if (payment && "[:0] + "if (payment) if"), ("paid-once", "else if (!each.paid) this.#named", "else this.#named"),
  ("own-witness-by-its-port", "port(each.origin) === port(income?.node)", "each.origin === income?.node"), ("own-witness", "() => !own && registry.off() === null", "() => registry.off() === null"), ("asked-while-on", "() => !own && registry.off() === null", "() => !own"), ("payment-only-with-it", '!same ? "other_receipt" : ', ""), ("payer-was-named", 'payer === null ? "no_payer" : ', ""), ("one-pays-one", 'used.has(payment) ? "used"\n        : ', ""),
  ("not-asked-twice", "before?.payment === payment && LASTING.has(before.code) ? before.code : ", ""), ("another-one-is-new", "before?.payment === payment && LASTING", "before && LASTING"), ("nothing-at-the-end", "      if (signal?.aborted) return; // The program ends.", "      //"), ("used-in-this-round", " used.add(payment);", ""),
  ("no-code-once-paid", "used.add(payment); after.found.delete(execution);", "used.add(payment);"), ("codes-are-said", "for (const { code } of after.found.values()) report.unpaid[code] = (report.unpaid[code] ?? 0) + 1;", ""), ("only-after-a-question", "if (!after || !this.worked) return;", "if (!after) return;")]],
 ("payments-are-looked-at", M, " await outbox?.payments();", "", pay), ("say-a-new-code", M, "[sending.open, sending.waits, sending.unpaid]", "[sending.open, sending.waits]", pay), ("say-a-code-alone", M, "Object.keys({ ...sending.waits, ...sending.unpaid })", "Object.keys(sending.waits)", pay), ("income-reaches-the-program", M, "{ ...mode, income, signal, say }", "{ ...mode, signal, say }", pay),
 ("income-exactly", C, "incomeOf(value.income) ?? workRefusal()", "incomeOf(value.income)", pay), ("no-other-field", C, 'filter(key => key !== "income")', 'filter(key => key !== "income" && key !== "more")', pay), ("status-accepted", C, 'accepted: answered("accepted"), ', "", pay), ("status-paid", C, "arrived.filter(each => each.paid !== null).length", "0", pay),
 ("arrived-answer", P, "AND later.state IN ('accepted', 'rejected')) AS answer", ") AS answer", pay), ("arrived-payment", P, "AND later.state = 'paid') AS paid", ") AS paid", pay), ("arrived-only", P, "WHERE sendings.state = 'delivered' ORDER BY sequence`).all(); });\n  }\n  /** The keys", "ORDER BY sequence`).all(); });\n  }\n  /** The keys", pay),
 # What the separate review of E4f.1 to E4f.3 showed.
 *[(f"review-{name}", file, text, new, review) for name, file, text, new in [
  ("room-only-what-is-here", D, " || !here.has(execution)", ""), ("open-ones-take-turns", O, "after?.turns(open).slice(", "open.slice("), ("places-for-what-arrived", O, "PER_QUESTION - Math.min(arrived.length, FOR_ARRIVED)", "PER_QUESTION"),
  ("no-place-stays-empty", O, "Math.min(arrived.length, FOR_ARRIVED)", "FOR_ARRIVED"), ("remembers-open-ones", O, "new Set([...open, ...due].map(", "new Set(due.map("), ("remembers-them-elsewhere", O, "after?.due(registry.arrived(), all)", "after?.due(registry.arrived(), open)"),
  ("oldest-open-first", O, "...open.filter(each => turn.has(each))", "...turn"), ("code-goes-with-the-name", O, "{ this.after?.found.delete(each.execution); continue; }", "continue;"), ("file-goes-with-the-last-try", O, "if (outcome) this.#files.sweep(registry);", 'if (outcome?.state === "refused") this.#files.sweep(registry);'),
  ("sweep-after-the-round", M, "      files.sweep(registry); // Here", "      if (!once) files.sweep(registry); // Here"), ("block-that-was-asked-for", Q, 'if (typeof at === "number" && number !== at) broken();', ""), ("not-taken-back", Q, 'if (log.removed) return "not_final";', ""),
  ("topics-in-a-list", Q, "if (!Array.isArray(log.topics)) broken();", ""), ("nobody-has-no-wallet", Q, "(?!0{40}$)", ""), ("an-error-is-an-end", Q, 'this.#closed = "no_node"; // These', "// These"), ("open-when-both-are-right", Q, "      this.#closed = null;\n", ""),
  ("silence-is-kept", Q, '=== "answer" ? answer.status !== 200 : answer.reason !== "oversized-answer") this.#closed = "no_node";', '!== "answer") void 0;')]],
 # What the model sees (E4f.4).
 *[(f"shown-{name}", file, text, new, view) for name, file, text, new in [
  ("number", V, "row.sequence !== (previous?.sequence ?? 0) + 1 ||", ""), ("link", V, "row.previous_sha256 !== (previous?.digest ?? null) ||", ""), ("digest", V, "row.digest !== viewDigest(row) ||", ""), ("place", V, "row.log_sequence <= (last.get(log) ?? 0) ||", ""),
  ("one-job", V, "(jobs.get(result) ?? job) !== job", "false"), ("owner", V, "row.owner !== owner ||", ""), ("epoch-known", V, "!epochs.has(row.epoch) ||", ""), ("step", V, "!deliveryEvent(row) ||", ""), ("schema", V, "  requireWorkDeliverySchema(db); checkCommands(db);", "  checkCommands(db);"),
  ("conflict", V, 'if (EVENT.some(key => old[key] !== event[key])) throw new Error("Conflicting delivery metadata.");', ""), ("once", V, " continue; }", " }"), ("other-registry", V, "&& row.store_sha256 === head.store", ""), ("in-time", V, "of inTime(events)", "of events"),
  ("own-order", V, "made.push(j >= sent.length || (i < ours.length && ours[i].at_ms <= sent[j].at_ms) ? ours[i++] : sent[j++]);\n", "made.push(j >= sent.length || (i < ours.length && ours[i].at_ms <= sent[j].at_ms) ? ours[i++] : sent[j++]);\n  made.sort((a, b) => a.at_ms - b.at_ms);\n"),
  ("current-epoch", V, "if (row.epoch !== epoch) continue;", ""), ("open-stays-open", V, '&& (!sent || sent.state === "absent")', ""), ("fifty", V, "newest.splice(50);", ""), ("omitted", V, "omitted: total - newest.length", "omitted: 0"), ("limit", V, "while (JSON.stringify(result).length > limit && newest.length) { newest.pop(); result.omitted++; }", ""),
  ("newest-first", V, "b.sequence - a.sequence", "a.sequence - b.sequence"), ("answer-besides", V, 'else if (row.state === "accepted" || row.state === "rejected") way.answer = row.state;', ""), ("paid-besides", V, 'else if (row.state === "paid") way.paid = true;', ""),
  ("this-installation", P, "executions.owner = ? AND executions.epoch = ?", "executions.owner = ? AND ? <> ''"), ("every-mode", M, "        publishDeliveries(agent.raw(), registry); // In", "        if (execute) publishDeliveries(agent.raw(), registry); // In"),
  ("recovery", K, "  if (version >= 26) checkDeliveryViews(db);\n", ""), ("table-order", X, "NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM work_delivery_views) OR", ""), ("table-link", X, "NEW.previous_sha256 IS NOT (SELECT digest FROM work_delivery_views ORDER BY sequence DESC LIMIT 1) OR", ""),
  ("table-once", X, "    UNIQUE(owner, epoch, store_sha256, log, log_sequence),\n", ""), ("table-reason", X, "(log = 'sendings' AND state = 'absent' AND reason IS NOT NULL AND", "(log = 'sendings' AND state = 'absent' AND"),
  ("table-no-update", X, "CREATE TRIGGER work_delivery_view_no_update BEFORE UPDATE ON work_delivery_views\n    BEGIN SELECT RAISE(ABORT, 'delivery metadata is immutable'); END;", "CREATE TRIGGER work_delivery_view_no_update BEFORE UPDATE ON work_delivery_views\n    BEGIN SELECT 1; END;"),
  ("table-no-delete", X, "CREATE TRIGGER work_delivery_view_no_delete BEFORE DELETE ON work_delivery_views\n    BEGIN SELECT RAISE(ABORT, 'delivery metadata is immutable'); END;", "CREATE TRIGGER work_delivery_view_no_delete BEFORE DELETE ON work_delivery_views\n    BEGIN SELECT 1; END;")]],
 # Broken rules that chance must notice by itself, by the count of the service and its own books.
 *[(f"world-{name}", file, text, new, chance) for name, file, text, new in [
  ("one-key-for-good", P, "return deliveryKey(metaOf(this.#db).store, request); });", "return deliveryKey(`${headOf(this.#db)}`, request); });"), ("never-on-a-guess", O, ": said && outcomeOf(said, {", ': !said ? { state: "absent", reason: "not_there" } as const : outcomeOf(said, {'),
  ("only-for-the-ad-as-it-stands", D, '  if (found.some(({ request }) => request?.status === "closed")) return "closed";\n  if (!found.every(same)) return "changed";\n', ""), ("open-ones-are-asked", O, 'each.state === "sending" && Date.now()', 'each.state === "absent" && Date.now()'),
  ("what-is-not-there-goes-again", H, 'if (said.state === "unknown") return { state: "absent", reason: "not_there" };', 'if (said.state === "unknown") return null;'), ("receipt-of-this-request", H, "!sent.recipient.endsWith(`:${refSha256(receipt.request)}`) ||", ""),
  ("a-refusal-is-an-end", H, 'if (said.state === "refused") return { state: "refused",', 'if (said.state === "refused") return { state: "delivered",')]],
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
