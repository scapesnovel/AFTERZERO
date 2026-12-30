# Plans of sessions 2 to 15

Moved word for word from HANDOFF.md, §5, on 30.12.2026 (38.23). HANDOFF.md stays the authority, and "§" here means
its sections. What is open now stands there, in START HERE and §9.

---

### Work plan (sessions 2 to 15)

Each row is one small change, or a few commits where noted. Every commit is pushed as soon as it
is made, and it updates the Status column of its row. Status values: `todo`, `in progress`, `done`.

Step 3 comes before Step 1 because the K1 fix is small and isolated, while the rename touches
many files. The baseline comes first so that later failures can be told apart from failures
that were already there.

**Plan change, session 3 (13.12.2026).** Session 2 was cut off after A1 by errors on the
assistant's side; nothing was lost except the baseline run that was in flight, which session 3
ran again. The baseline and A3 found two problems that have to be fixed before the suite can
prove anything, so rows A4, A5 and A6 are added and come before B1:
- A3 allowed a fix only if the cause was in the test setup. The cause of K2 is in runtime code
  (token counting), and it is also a way to stall the running agent. It is fixed now, as A5,
  because without it neither the workbench nor CI can complete the suite, and every later step
  depends on a suite that completes.
- A4 is a test whose fixed date has passed (K3). Test data only.

**Session 4 (13.12.2026): the plan is unchanged.** Session 3 ended after pushing A5. Session 4
is a new assistant session on a new workbench (§7, Gotchas). It cloned the repo at `a32d353`,
found `git log` and §10 in agreement, and set up the toolchain with `scripts/colab/setup.sh`.
No row is added, removed or reordered. The order of work for this session:
1. A5: run the full suite on the workbench, record the result under "Test status", close the row.
2. A6: read the CI run for the A5 commit, record it, and write the `ci.yml` proposal (no
   workflow file is changed).
3. B1, B2, B3 (K1): the design note first, then the code, each change with its tests.
4. C1 to C6 (rename to AFTERZERO), ending with the full suite.

This note is pushed before any other change of the session (rule 2). Each row is at least one
commit, pushed as soon as it is made (rule 3).

**Plan change, session 4 (13.12.2026).** A6 found that the scripts `test:security` and
`test:financial` in `package.json` stop with an error before running any test, and that the CI
step "Run security tests" runs the whole suite a second time instead of a subset (§7, K4). Row
A7 is added to repair the two scripts, which are not workflow files. The CI step is part of
proposal P1 (§7) and is not touched.

**Plan detail, session 4 (13.12.2026), written in B1 before any K1 code.** Reading every place
that uses the balance (§7, "K1") showed more readers than rows B2 and B3 named. No row is added;
the two rows are split into small commits so that each can be pushed and checked on its own:
- B2a: the type and the new module `src/survival/balance.ts`, with unit tests.
- B2b: `agent/loop.ts` and its regression test.
- B3a: the status block and the wake-up prompt (`agent/system-prompt.ts`).
- B3b: the heartbeat (`heartbeat/tick-context.ts`, `heartbeat/tasks.ts`).
- B3c: the start-up top-up (`index.ts`), `survival/funding.ts` and `survival/monitor.ts`.
- B3d: the planner (`orchestration/planner-context.ts`, `orchestration/planner.ts`).

`heartbeat/tasks.ts`, `index.ts` and `survival/funding.ts` were not named in row B3. They fall
under its wording "wherever else the balance is read" and are now listed in the row.

**Session 5 (13.12.2026): the order of work is unchanged, and one row is added.** Session 4
ended after pushing B3a. Session 5 is a new assistant session on a new workbench (§7, Gotchas).
It cloned the repo at `13593bd`, read this file, `docs/VISION.md` and `docs/PHASE1_AUDIT.md`,
found `git log` and §10 in agreement, and set up the toolchain with `scripts/colab/setup.sh`.
It read the CI runs for the three commits that session 4 pushed last (B2a, B2b, B3a): all three
are green and their tests finished on their own ("Test status" below).

The user opened the session by sending the standing rules again (push straight to `main`, plan
first, push every small change, professional standard, stick to the goals) and asked that the
rules and the goals be written down, so that the prompt does not have to be sent again. All of
them already are: §1 (rules 2, 3, 5 and 7), §6 (R10 to R12) and `docs/VISION.md`. No rule is
changed. What was missing is on the assistant's side: a new assistant session does not know
that this repository exists until it is told. Row A8 closes that gap.

The user's message said that the goals document was attached. No attachment reached the
assistant in this session, so the comparison with `docs/VISION.md` could not be repeated.
`docs/VISION.md` stands as checked in sessions 3 and 4.

The order of work for this session:
1. A8: the pointer note for new assistant sessions.
2. B3b, B3c, B3d (K1), as designed in §7, each change with its tests.
3. C1 to C6 (rename to AFTERZERO), ending with the full suite.

This note is pushed before any other change of the session (rule 2).

**Plan change before B3d (13.12.2026, session 5).** Before writing B3d, what the planner is
told was measured. The result is that the design recorded for B3d would not have fixed the path
that matters: in the orchestrator the planner is told "0 cents" and "critical" on every plan,
with the balance service up (new known issue K5). The B3d row in §7 was rewritten and the
measurements are recorded under it ("B3d finding"). B3d now also changes
`src/orchestration/orchestrator.ts`. The order of work is unchanged. This note and the new
design are pushed before any B3d code (rule 2).

**Session 6 (13.12.2026): the order of work is unchanged, and one row is added.** Session 5
ended after pushing the changed B3d design (`201c0f2`). Session 6 is a new assistant session in
a workspace that held neither a workbench nor the pointer note (see below). It cloned the repo
at `201c0f2`, read this file, `docs/VISION.md` and `docs/PHASE1_AUDIT.md`, found `git log` and
§10 in agreement, and set up the toolchain with `scripts/colab/setup.sh`. It read the CI run
for the last code commit of session 5 (B3c): green, and the tests finished on their own ("Test
status" below).

The user opened the session by sending the standing rules again (push straight to `main`, plan
first, push every small change, professional standard, stick to the goals) with the goals
document attached, and asked again that the rules and the goals be written down so that the
prompt does not have to be sent again. All of them already are: §1 (rules 2, 3, 5 and 7), §6
(R10 to R12) and `docs/VISION.md`. No rule is changed. The user listed the token's permissions
again as Actions, Contents and Pull requests (read and write). "Workflows" is not among them, so
D8 stays open and no workflow file is touched.

This time the attachment reached the assistant. With its Windows line endings removed it is
byte-identical to `docs/VISION.md` (28691 bytes, sha256
`b67b9f7609a7455904ebd5475feb6a1b5ce116c51292de32ab2c33ab4bcc3909`).

Three things were not as this file described them:
- **The pointer note was not there.** The workspace this session runs in had no
  `/workspace/AFTERZERO/START_HERE.md`, a workspace search for "AFTERZERO" found nothing, and
  its trash was empty. That is why the user had to send the prompt again. Why the note of
  session 5 is not in this workspace is not known. Row A9 writes it again.
- **There was no workbench.** A new one was built (§7, Gotchas).
- **The token could not reach this repository at first.** It signed in as `scapesnovel`, but
  GitHub refused access to this repository (HTTP 403, "Write access to repository not
  granted"). The token is a fine-grained one and the repository was not on its list. The user
  added it, and since then reading works and GitHub reports push access (§7, Gotchas).

The order of work for this session:
1. A9: the pointer note, written again.
2. B3d (K1 and K5), as designed in §7, with its tests.
3. C1 to C6 (rename to AFTERZERO), ending with the full suite.

This note is pushed before any other change of the session (rule 2).

**Session 7 (13.12.2026): the order of work is unchanged, and one row is added.** Session 6
ended after pushing the C2 detail (`ac3d394`). Session 7 is a new assistant session in a
workspace that, once more, held neither a workbench nor the pointer note (see below). It built a
workbench, cloned the repo at `ac3d394`, read this file, `docs/VISION.md` and
`docs/PHASE1_AUDIT.md`, and set up the toolchain with `scripts/colab/setup.sh`. `git log` and
§10 name the same 25 commits in the same order. One detail differed: the subjects of the last
four commits of session 6 end with their plan ID in brackets (for example `… [skip ci] (C2)`),
and §10 showed them without it. The four rows in §10 now show the subjects as they are in the
repository. From this session on a subject carries no such ending again; §10 is what links a
commit to its plan row.

The user opened the session with the same message as in sessions 5 and 6: the standing rules
(push straight to `main`, plan first, push every small change, professional standard, stick to
the goals), the goals document attached, and the request that the rules and the goals be written
down so that the prompt does not have to be sent again. All of them already are: §1 (rules 2, 3,
5 and 7), §6 (R10 to R12) and `docs/VISION.md`. No rule is changed. The token's permissions were
listed again as Actions, Contents and Pull requests (read and write). "Workflows" is not among
them, so D8 stays open and no workflow file is touched.

The attachment, with its Windows line endings removed, is byte-identical to `docs/VISION.md`
(28691 bytes, sha256 `b67b9f7609a7455904ebd5475feb6a1b5ce116c51292de32ab2c33ab4bcc3909`), as it
was in sessions 3, 4 and 6.

What was, and what was not, as this file describes it:
- **The pointer note was missing again.** The workspace had no
  `/workspace/AFTERZERO/START_HERE.md`; both of its Knowledge folders were empty, a search for
  "AFTERZERO" found nothing and the trash was empty. Its list of machines, which also shows
  destroyed ones, held no machine from before this session. So neither the note nor the
  workbench of session 6 has left a trace here. That is how it would look if the sessions ran
  in different workspaces; whether that is so cannot be seen from inside a session. This is
  the second time: the note of A8 was gone in session 6, and the note of A9 is gone in session 7.
  The conclusion is that a note in the assistant's workspace cannot be relied on. The one place
  that has held from every session to the next is this repository. Row A10 deals with it.
- **There was no workbench.** A new one was built (§7, Gotchas).
- **The token reached the repository at the first try.** GitHub reports admin and push access.

The order of work for this session:
1. A10: the pointer note, and what to do when it is missing.
2. C2 to C5 (rename to AFTERZERO). The C2 detail is below; the detail of each later row is
   written here and pushed before its change.
3. C6: the full suite, and the formal close of Steps 0, 1 and 3. Then the plan for Step 2.

This note is pushed before any other change of the session (rule 2).

**Session 8 (13.12.2026): the order of work is unchanged, and one row is added.** Session 7
ended after pushing C3a (`7b44a8a`). Session 8 is a new assistant session in a workspace that
held neither a workbench nor the pointer note, for the third time (see below). It built a
workbench, cloned the repo at `7b44a8a`, read this file, `docs/VISION.md` and
`docs/PHASE1_AUDIT.md`, and set up the toolchain with `scripts/colab/setup.sh`. `git log` and
§10 name the same 30 commits in the same order and with the same subjects.

The user opened the session with the same message as in sessions 5, 6 and 7: the standing rules
(push straight to `main`, plan first, push every small change, professional standard, stick to
the goals), the goals document attached, and the request that the rules and the goals be written
down so that the prompt does not have to be sent again. All of them already are: §1 (rules 2, 3,
5 and 7), §6 (R10 to R12) and `docs/VISION.md`. No rule is changed. The token's permissions were
listed again as Actions, Contents and Pull requests (read and write). "Workflows" is not among
them, so D8 stays open and no workflow file is touched.

The attachment, with its Windows line endings removed, is byte-identical to `docs/VISION.md`
(28691 bytes, sha256 `b67b9f7609a7455904ebd5475feb6a1b5ce116c51292de32ab2c33ab4bcc3909`), as it
was in sessions 3, 4, 6 and 7.

What was, and what was not, as this file describes it:
- **The pointer note was missing again, and this time the reason can be seen.** Row A10 recorded
  the workspace its note was written in: "mmj" (ID `wsp_N80joTJLCOtgAYlV`). Session 8 runs in a
  different workspace of the same user: "malin40068" (ID `wsp_ZFhTnotvImwOQvPh`). Both of its
  Knowledge folders were empty and a search for "AFTERZERO" found nothing. So the notes of the
  earlier sessions were not lost; they are in workspaces that this session does not run in. A
  note helps only a session that starts in the workspace that holds it. Row A11 writes one here
  as well. What holds from every session to the next is still this repository and the one line
  in §0.
- **There was no workbench.** The workspace had no machine and no machine image. A new one was
  built (§7, Gotchas).
- **The token reached the repository at the first try.** GitHub reports admin and push access.
- **The CI run for C3a had not been read.** It is read and recorded now ("Test status"): success,
  1828 of 1828 tests on both Node versions.

The order of work for this session:
1. A11: the pointer note in this workspace.
2. C3b and C3c (the detail is under "C3 in detail" below and is unchanged), then C4 and C5. The
   detail of C4 and of C5 is written here and pushed before its change.
3. C6: the full suite, and the formal close of Steps 0, 1 and 3. Then the plan for Step 2.

This note is pushed before any other change of the session (rule 2).

**Session 9 (18.12.2026): finish C3, in order.** Resumed at `59e021e`. The checked-out
files match GitHub's tree and `git log --oneline -20` agrees with §10. The last CI run is
recorded below. The plan stays C3b-3, C3b-4, C3c. This detail is pushed before any code.

- **C3b-3.** Use the shared resolver at call time in the places listed below. Keep explicit
  overrides, stored paths and the upstream child's paths. Build the operational prompt at turn
  time. Show the short path in the four Git descriptions but pass the absolute default to Git:
  its helper quotes arguments, and a quoted `~` is literal. Quote the state path consistently,
  including in homes with spaces. Exercise fresh, old-only, moved and separate directories
  with disposable homes, including the two workspace expectations and actual Git commands.
- **Guard on the new Git default (part of C3b-3).** The state repo uses `git add -A`. In a
  temporary repo with its current ignore list, empty `automaton.json` and `.env` fixtures
  appeared in `git status`; the former can hold API keys. Directing Git to the active state
  must not put these files in a new commit (§3). Include them in the generated ignores, keep
  sensitive files out of automatic state staging even with older ignores and refuse a state
  commit if private changes are already staged. Test with inert fixtures. Do not edit existing
  histories or replace an existing repo's rules. Ordinary project repositories are unaffected.
- **C3b-4.** Run the existing migration once before any of the seven state-using commands.
  Leave help, version (including short forms), no flag and unknown flags alone. Keep notices
  and warnings off command stdout. Exercise dispatch, conflict stops, link compatibility and
  repeated startup; run the full suite. No changes to stored values or to the wallet format.
- **C3c.** Expose the runtime's existing wallet-path lookup through the configuration export
  for `afterzero-cli send`, and name the active path in the missing-wallet diagnostic. Do not
  migrate or create a wallet from the creator CLI. Keep signing and relay behavior unchanged.
  Refresh remaining path comments outside the upstream installer and child. Test in temporary
  homes without a live relay, then typecheck, build and run the full suite. Record C3 results
  and return to §9 for the two decisions after C3. No other proposals or CI edits in C3.

Workbench: Node 22.24.0, pnpm 10.28.1, fresh temporary `HOME` per check (K6). First setup
stopped at the esbuild postinstall with `Error: spawn EPERM` (the sandbox cannot switch uid).
A clean retry with pnpm's built-in shell (`npm_config_shell_emulator=true`) passed
`bash scripts/colab/setup.sh` with the frozen lockfile, including esbuild and better-sqlite3.
No repository settings changed. The baseline typecheck and 87 tests in the four state-dir,
wallet/config, workspace and local-worker harness files passed.

**C3b-4 refinement (18.12.2026, before activation).** A real directory cannot be renamed
onto a file on Linux, but a symbolic link can. In a disposable home at `9dfafcc`, an old
name linked to a directory caused the existing move to replace an unrelated file or a dangling
link at the new name. A simulated link failure with a new occupant at the old name also let
the undo replace that occupant. This contradicts the no-overwrite rule in the C3 table.

1. **C3b-4a:** before a rename, check the destination entry itself, without following links.
   Keep the old directory in use with a warning when the new name is already occupied by a
   non-directory. Do not treat inspection errors as absence. If the old name becomes occupied
   before rollback, stop and leave both entries intact rather than undoing over it. Cover both
   cases with temporary filesystem tests. Keep the single rename, relative link, normal
   rollback, and the successful move of an old link when the new name is free. This is a
   preflight check, not a filesystem lock: do not modify either name during migration.
2. **C3b-4b:** wire the checked migration into the entry point, as planned. Verify it with the
   real command dispatcher and isolated home directories, then run the full suite. C3c follows.

**C4 in detail (18.12.2026, after C3).** All four C3 code pushes are verified. P4 and P5
remain user decisions, not requirements for C4. Do not implement either or change CI here.

- Add one typed, call-time lookup in `src/runtime-env.ts` for the three prefixed runtime
  settings found at `e8d6573`. Read a non-empty `AFTERZERO_` value first, then the matching
  `AUTOMATON_` value, else use the current default. Preserve the string `"0"` as a reading.
  Do not mutate the environment, log values or change parsing, thresholds or policies.
- `CREDITS_BALANCE`: the unified inference client and the registry. `INFERENCE_TASK_TYPE`:
  the registry's emergency policy. `RPC_URL`: the Base USDC read and the ERC-8004 registry,
  keeping an explicit RPC argument ahead of either variable. Provider-owned keys, URLs and
  `SOLANA_RPC_URL` keep their names. The installer (`AUTOMATON_DIR`) belongs to P2 and is
  unchanged. `AUTOMATON_PID` is a private shell variable in the soak script, not a setting.
- Document the settings in `--help` (keep columns aligned) and `DOCUMENTATION.md`. Test both
  spellings, conflicts, empty and missing values, zero, actual model routing with mocks, and
  RPC precedence without contacting a chain. Clear both prefixes in the affected test fixtures.
  Run typechecks, both builds and the full suite; the workbench may use a loopback JSON-RPC
  stub for existing balance tests (P6). No changes to CI or production providers.
- Next: C5 docs, then C6 verification. Write the detail before each. P4/P5 stay opt-in,
  and Step 2 is blocked on D3/D4.

**C5 and C6 in detail (18.12.2026).** The last code commit for the rename is `29c7f6f`.
Its CI logs have been checked (Test status). These are the remaining rows before Step 2:

- **C5a**: replace the upstream README with a fork-specific overview. Distinguish the
  zero-capital goal from what works today, preserve attribution, give reproducible source
  build and isolated test commands, and document the directory migration, aliases, CLI,
  project rules and operational limits. No live setup, registration, top-up or replication
  is needed to verify a build.
- **C5b**: update `DOCUMENTATION.md` and `ARCHITECTURE.md` for AFTERZERO. Correct the old
  checkout/installer, commands, paths, backup arguments and test references. In the affected
  setup sections align key loading, sandbox isolation, wallet options, spending caveats,
  unknown balances and schema references with the code. Distinguish inherited behavior from
  planned features. Leave unrelated subsystems, historical documents, `NOTICE`, `LICENSE`,
  `constitution.md` and CI alone. Check relative links, headings and command examples; use
  only disposable files for backup checks.
- **C6**: verify the checkout and lockfile, run the full workbench script on the final tree
  with a new temporary home and loopback RPC fixture, check both compiled commands, check
  changed files and handoff history, and record results. Formally close Steps 0, 1 and 3 if
  they pass. Keep D8/P1 explicitly open and separate from the baseline. Write the conditional
  Step 2 plan before coding; do not decide D3/D4, P2, P4 or P5 on the user's behalf.

**Session 10 (18.12.2026).** Continued the C5/C6 plan already pushed in `66bb531`.
The checkout at `2764a7c` was current: all 247 tracked files matched the GitHub tree,
and all 45 direct-push subjects since session 2 matched §10 in order. Each commit
included this file. The two original commits are accounted for under §7.

- C5b: updated both guides against the compiled entry points and source. The real
  bootstrap still requires the saved Conway key and a wallet. No runtime or CI changes.
- A check of the guide's credit examples exposed K7 (§7). An HTTP error and a successful
  response with no amount were not equivalent at C5b. Keep the result separate from the
  existing Vitest count and check it against the Step 3 criterion in C6. No fix in C5b.
- Workbench: Linux, Node 22.24.0 and pnpm 10.28.1. The first Node extraction could not
  preserve archive ownership in this sandbox. A clean retry of `bash scripts/colab/setup.sh`
  with `TAR_OPTIONS=--no-same-owner` and `npm_config_shell_emulator=true` passed with
  the frozen lockfile. Builds and checks use temporary checkouts and disposable homes.

**C6a result and plan refinement, session 10 (18.12.2026, before any B4 code).**
At `f2c80b8` every existing test passed. This verifies the baseline and rename, not all of
Step 3. Its criterion is *failed balance lookup never yields `dead`*. K7 reproduces exactly
that failure through the real client, upstream of the mocks. A successful HTTP request that
returns no balance is not a successful balance lookup. Split the final check into C6a and
C6b and finish this one missing Step 3 case between them. This does not start Step 2.

- **B4, Step 3 only.** Cover `createConwayClient().getCreditsBalance()` with mocked fetch,
  not a mock of the method. Prove the regression on `f2c80b8`. In `src/conway/client.ts`
  replace the invented zero with a failed read when neither field supplies an amount.
  Keep `balance_cents` first and `credits_cents` as the nullish fallback. Require a finite
  number, without parsing strings or logging response bodies. Preserve genuine zero, negative
  and positive amounts and the existing `Promise<number>` contract. Callers already handle
  a rejected read. Do not change the cache age or fallback rules, thresholds, payment
  behavior for valid readings, other endpoints, the schema, provider selection or CI.
- Exercise empty and null replies, wrong types, precedence and both field names. Through
  the real reader, startup guard and heartbeat verify that a missing amount is unknown, does not
  start or expire the zero timer, does not cause distress and does not request a top-up.
  Compare with explicit zero. Use an in-memory database, fake time and payment doubles only.
  Add Vitest coverage, typecheck new tests separately and update both guides in the same
  commit. Run the affected tests, both builds and full isolated suite before pushing.
- **C6b.** Recheck the final revision, handoff and compiled commands. Inspect actual totals
  for the full suite and both Node jobs, not just CI status. Close Step 3 only if the failed
  acceptance example is now covered and passes. Write the conditional Step 2 plan before
  touching any Step 2 code. D3 and D4 remain user decisions. D8/P1 stays open.

| ID | Plan step | Change | Status |
|---|---|---|---|
| A1 | 0 | Record the new workflow (direct pushes, plan first, small commits), correct the repo facts from session 1, and write this plan | done |
| A2 | 0 | Baseline on the workbench: typecheck, build and the full test suite on the unmodified code; results in "Test status" below | done |
| A3 | 0 | Find out why the CI test steps run into their time limits (K2). Fix it if the cause is in the test setup and the fix changes no runtime behaviour; otherwise write it up as a proposal | done: cause found and measured (§7, K2). It is in runtime code, so the fix is its own row, A5 |
| A4 | 0 | K3: `knowledge-store.test.ts` uses a fixed expiry date that has passed. Replace it with a date far in the future, and check the other tests for fixed dates that are about to pass. Test files only | done. The only other fixed expiry date in the tests (`orchestration/messaging.test.ts`, `2026-12-31`) is stored and read back without an expiry check, so it does not depend on the current date and was left alone |
| A5 | 0 | K2: make token counting take time proportional to the text length. `createTokenCounter()` never gives the encoder an unbroken run longer than a fixed chunk size; longer runs are split and their counts added. Text without such runs is counted exactly as before. Unit tests for correctness and for a time bound; then `context-hardening.test.ts` and the full suite must run to completion | done. The full suite runs to completion on the workbench with nothing left out: 1673 of 1673 tests pass in 65 files ("Test status" below) |
| A6 | 0 | After A5 is pushed, read the CI run and record whether both test steps now finish on their own inside their limits. Write the proposal for `ci.yml` (stop turning a timeout into a pass). No workflow file is changed without the user's agreement and the token's "Workflows" permission | done. With the K2 fix both test steps finish on their own on Node 20 and on Node 22, and all 1673 tests pass ("Test status" below; §7, "CI after the K2 fix"). The proposal is P1 in §7 and waits for the user (D8) |
| A7 | 0 | K4: make the `test:security` and `test:financial` scripts in `package.json` work. vitest has no `--grep` option; its test-name filter is `-t`. Check that each script runs a subset and that the subset passes. No workflow file is changed | done. `test:security` runs 122 tests in 16 files and `test:financial` 37 tests in 8 files; all pass |
| A8 | 0 | Make the handoff reachable for a new assistant session without a prompt from the user. A short pointer note in the assistant's workspace (Zo Knowledge, outside this repo) names the repo, the GitHub connection and the workbench, and tells a new session to read this file first. §0 and §2 describe it. No code is changed. **Result:** the note is `/workspace/AFTERZERO/START_HERE.md`, written on 13.12.2026 and found by a workspace search for "AFTERZERO". It is not loaded into new sessions automatically: attaching it to the assistant's standing instructions changes the assistant's configuration and is left for the user to decide | done |
| A9 | 0 | Write the pointer note again. Session 6 found no note in the assistant's workspace (see the session 6 note above), so the result of A8 did not hold in the workspace the user works in. The note goes to the same path, `/workspace/AFTERZERO/START_HERE.md`, with the content that §0 and §2 describe: the repository, the GitHub connection, the workbench and how to rebuild it, the standing rules in short form, and "read `HANDOFF.md` first". No code is changed. **Result:** written on 13.12.2026 at that path. A workspace search for "AFTERZERO" finds it. The stopgap note that this session had left in the same folder before it could read the repository became this note, so the folder holds one file. As in A8, the note is not loaded into new sessions automatically: a new session finds it when it searches the workspace, which the assistant is told to do before it starts work. Attaching the note to the assistant's standing instructions would make that certain; it changes the assistant's configuration and is offered to the user again | done |
| A10 | 0 | Write the pointer note a third time, and stop depending on it. Session 7 found the note of A9 missing (see the session 7 note above). The note goes to the same path, `/workspace/AFTERZERO/START_HERE.md`, with the same content. Two things are added, because a note that has been lost twice is not enough: §0 tells the user the one line that starts a session when the assistant does not know the project, and this row records which workspace the note is in, so that the next session can tell whether it runs in the same one. No code is changed. **Result:** written on 13.12.2026 at that path, in the workspace named "mmj" (ID `wsp_N80joTJLCOtgAYlV`); a search of that workspace for "AFTERZERO" finds it and the folder holds this one file. The note names the workbench of this session and says how to rebuild it. §0 now carries the one line for the user. As in A8 and A9, the note is not loaded into new sessions automatically. Attaching it to the assistant's standing instructions would do that inside this workspace; it changes the assistant's configuration and is put to the user as a yes or no question (§9) | done |
| A11 | 0 | Write the pointer note in the workspace that session 8 runs in. Session 8 found no note, and row A10 shows why: its note is in the workspace "mmj" (ID `wsp_N80joTJLCOtgAYlV`), and session 8 runs in "malin40068" (ID `wsp_ZFhTnotvImwOQvPh`) (see the session 8 note above). The note goes to the same path, `/workspace/AFTERZERO/START_HERE.md`, with the same content: the repository, the GitHub connection, the workbench of this session and how to rebuild it, the standing rules in short form, and "read `HANDOFF.md` first". It holds no secrets. No code is changed. **Result:** written on 13.12.2026 at that path in the workspace "malin40068"; a search of that workspace for "AFTERZERO" finds it and the folder holds this one file. The note names the connection, the workbench and the image of this session and says how to rebuild the workbench. As before, the note is not loaded into new sessions automatically, and it helps only a session that starts in this workspace. Attaching it to the assistant's standing instructions changes the assistant's configuration and stays a yes or no question for the user (§9) | done |
| B1 | 3 | K1: record the exact failure path and the chosen design in §7 before touching code | done. §7, "K1 as read from the code and measured" and "K1 design" |
| B2 | 3 | K1: make "balance unknown" an explicit state. `getFinancialState()` stops returning the `-1` sentinel, and an unknown balance can never resolve to the `dead` tier. Unit tests included. Two commits: B2a (type and `src/survival/balance.ts`), B2b (`agent/loop.ts`) | done. With a failing balance fetch and no cache the loop now asks the router for `low_compute`, calls the model once and records one turn (before: tier `dead`, 0 model calls, 11 empty turns) |
| B3 | 3 | K1: apply the same rule wherever else the balance is read (`heartbeat/tick-context.ts`, `heartbeat/tasks.ts`, `survival/monitor.ts`, `survival/funding.ts`, the start-up top-up in `index.ts`, `orchestration/planner-context.ts`, the status block and the wake-up prompt), each with a regression test. Four commits: B3a to B3d (see the plan detail above) | done. B3a done (the status block and the wake-up prompt). B3b done (the heartbeat: with the balance service down for three hours and 25 USDC in the wallet, no `dead` state, no distress record, no top-up and no balance metric). B3c done (the funding notices, the resource monitor and the top-up at start-up: with the balance service down and 25 USDC in the wallet nothing is bought at start-up, no notice says "$0.00 remaining", and the monitor reports no tier change). B3d done (the planner: on the orchestrator's plan and replan path with a cached balance of 10 000 cents the planner is told "10000 cents credits" and `comfortable`, where it was told "0 cents credits" and `critical`; with no balance read yet it is told that the balance and the tier are unknown). Full suite after B3d on the workbench: 1776 of 1776 tests pass in 70 files |
| C1 | 1 | `NOTICE` file crediting Conway Research; `LICENSE` unchanged | done. `NOTICE` names the original work (Conway Automaton, Conway Research, its repository, version 0.2.1, MIT), says that `LICENSE` stays unchanged, puts the changes of this fork under the same license, and says that the fork is not affiliated with Conway Research. The copyright line for the changes reads "the AFTERZERO authors"; the user can put a name there (§9) |
| C2 | 1 | Package and CLI renamed to `afterzero` (`package.json`, `packages/cli`, `--help` and `--version` output). Two commits: C2a (the names and the version in one module, the messages of the runtime and the banner), C2b (the two packages, the lockfile and the texts of the CLI package) | done. `--version` prints "AFTERZERO v0.2.1", `--help` lists every flag as `afterzero --…`, and the hints that tell the user which command to run name `afterzero`. The packages are `afterzero` and `afterzero-cli`, each with one command of the same name |
| C3 | 1 | Config directory `~/.afterzero/`, with a one-time automatic migration from `~/.automaton/`. Three parts: C3a (the rules that protect the directory cover both names), C3b (the directory and the migration, in four commits C3b-1 to C3b-4), C3c (the CLI package and the remaining texts). Detail below | done. C3a: both names protected. C3b: active directory, wallet guard, defaults and startup migration. C3c: creator CLI follows the same directory without migrating. Full suite 1920/1920 in 76 files. P4 and P5 remain proposals (§9) |
| C4 | 1 | Environment prefix `AFTERZERO_`; the old `AUTOMATON_` names keep working as fallbacks | done. Three settings read at call time. Explicit RPC URL wins; new names precede old names; empty values fall back. Help and reference updated. 1933/1933 tests passed locally |
| C5 | 1 | README rewritten for AFTERZERO; naming updated in `DOCUMENTATION.md` and `ARCHITECTURE.md` | done. C5a: fork README. C5b: runtime and architecture guides aligned with the checkout, CLI, migration, key loading, isolation, credit handling, schema, recovery and verification procedures. |
| C6a | 0, 1, 3 | Verify the checkout after C5b and compare with the acceptance criteria | done. 1933/1933 in 77 files, typecheck and both builds passed. Steps 0 and 1 closed. K7 blocked Step 3 despite the passing suite. |
| B4 | 3 | K7: do not report a missing credit amount as a live zero. Test through the client, startup and heartbeat; update guides | done. Missing or invalid credit amounts reject at the client boundary. 14 new tests, 305/305 focused, 1947/1947 full. |
| C6b | 3 | Recheck the result, close Step 3 if it passes, then record the conditional Step 2 plan | done. Verified `a7c5ef8` locally and on both CI versions. Step 3 closed. No Step 2 implementation or user decisions in this change. |

**Scope of Step 1.** It is exactly what D7 and the audit list: package name, CLI name, config
directory, environment prefix, `NOTICE` and README. It does not rename internal identifiers such
as `AutomatonConfig` and `AutomatonDatabase`, the word "automaton" in the prompts and in
`constitution.md`, or the `src/conway/` modules. The first two are not user-facing names, and
renaming them would touch about 400 places and make later upstream merges harder. `src/conway/`
moves behind a backend adapter in Step 2.

**C2 in detail** (written on 13.12.2026 before the change, rule 2).

| Item | Before | After |
|---|---|---|
| Root package name | `@conway/automaton` | `afterzero` |
| Root `bin` | `automaton` and `conway-automaton` | `afterzero` only. No alias for the old names: nothing has been installed from this fork under them, and a command called `automaton` would collide with an upstream install on the same computer |
| Root metadata | Description "Conway Automaton - Sovereign AI Agent Runtime", repository and homepage at Conway | Description "AFTERZERO - Sovereign AI Agent Runtime", repository and homepage at `scapesnovel/AFTERZERO`. The keyword `conway` stays (the Conway backend is still in the code). The version stays `0.2.1`, the upstream version this fork starts from; a version scheme for the fork is a later decision |
| CLI package | `@conway/automaton-cli`, command `automaton-cli`, depends on `@conway/automaton` | `afterzero-cli`, command `afterzero-cli`, depends on `afterzero`. Its four imports and `runtime-shims.d.ts` follow |
| `pnpm-lock.yaml` | Names the old workspace dependency | Written again by `pnpm install`; checked with `pnpm install --frozen-lockfile`, which is what CI runs |
| New module `src/branding.ts` | The name and the version are spelled out in each message | One place for the product name (`AFTERZERO`), the command name (`afterzero`), the version, the `--version` line and the `--help` text. `src/index.ts` and the banner read them from there |
| Messages that name the product or the command | "Conway Automaton v…" in `--version`, `--help` and the start-up line; "Run: automaton --setup" and similar hints in `src/index.ts`, `src/setup/model-picker.ts`, `src/setup/configure.ts` and the CLI package | The new names |
| Banner of the setup wizard (`src/setup/banner.ts`) | "CONWAY AUTOMATON" in block letters and a fixed "v0.2.0" (the package is at 0.2.1) | "AFTERZERO" in the same block letters; the version comes from `src/branding.ts`. The line under it is unchanged |
| Tests | None check a name | New `src/__tests__/branding.test.ts`: the `--help` text names every command with the new command name and the old names appear nowhere in it; the version constant equals the version in `package.json`; both `package.json` files carry the new names |

Left as it is in C2, with the reason:

| Place | Reason |
|---|---|
| The word "automaton" for the agent itself ("Start the automaton", "Automaton is not configured"), internal identifiers, `constitution.md`, `src/conway/` | Outside Step 1 (see the scope above) |
| `~/.automaton` paths and `AUTOMATON_…` environment names, in the code and in `scripts/` | C3 and C4 |
| README, `DOCUMENTATION.md`, `ARCHITECTURE.md` | C5 |
| `src/identity/provision.ts`: the key name `conway-automaton` sent to the Conway API | It is a value in the Conway protocol, not a name of this project. It moves with the Conway backend in Step 2 |
| `src/replication/spawn.ts` and `src/agent/tools.ts`: a child is installed by cloning `Conway-Research/automaton.git` into `/root/automaton` | Changing the address changes what a child runs, and this repository is private, so a child could not clone it. Written up as proposal P2 (§7); not changed |
| `scripts/automaton.sh` (the upstream installer; it clones the upstream repository) | Same reason as the line above; part of P2 |
| `src/__tests__/tools-security.test.ts` line 662 (`@conway/automaton` as the package a tool is asked to install) | Test data for the install tool; any package name serves |
| The stray `package-lock.json` (name `automaton`) | Not used by pnpm or CI; left alone as before (§7, Gotchas) |
| File header comments such as "Conway Automaton Runtime" in files that are not otherwise touched | Not shown to a user; leaving them keeps later upstream merges small |

**C2 as it is delivered** (session 7). Two commits, so that each can be pushed and checked on its
own. Nothing is added to the scope above.
- **C2a (done):** the new module `src/branding.ts`, the messages in `src/index.ts`,
  `src/setup/model-picker.ts` and `src/setup/configure.ts`, the banner, and
  `src/__tests__/branding.test.ts`. The `--help` text is now built from one list of flags in
  `src/branding.ts`, and a test compares that list with the flags `src/index.ts` handles, so a
  flag cannot be added to one and forgotten in the other. The text itself is the upstream text
  with the new names: "afterzero" has as many letters as "automaton", so even the columns are
  the same. The new banner is 76 columns wide (the upstream one was 84).
- **C2b (done):** both `package.json` files, `pnpm-lock.yaml`, the imports and
  `runtime-shims.d.ts` of the CLI package, and its texts. In the lockfile one line changes: the
  name of the workspace dependency of `packages/cli`. The tests for the package names are in the
  same test file (16 more, 35 in all). They also check that the CLI package imports the runtime
  by its new name and imports only what the root package exports.
  - The CLI package cannot read `src/branding.ts`: the root package exports only `.`,
    `./config.js` and `./state/database.js`. So its names are spelled out in its own sources,
    and the tests read those sources.
  - One text leaves the computer: `afterzero-cli fund` sends a note with the transfer, and it
    now reads `fund via afterzero-cli (<name>)`. It is free text for the receiver's records.
  - Not changed in the CLI package: "Transfer Conway credits" (it is what the command does),
    the `Conway:send:` text that `send` signs (the relay checks it), and the path
    `~/.automaton/wallet.json` in `send` (C3).
  - Seen and left alone: the CLI package is at version 0.2.0 and the root package at 0.2.1, as
    upstream.
  - `https://registry.npmjs.org/afterzero` and `.../afterzero-cli` both answered 404 on
    13.12.2026, so both names were free on npm that day. Nothing is published, and publishing
    is not planned in Phase 1.

Seen while checking C2a, and left alone: `DEFAULT_CONFIG.version` in `src/types.ts` and a
fallback in `src/config.ts` spell out "0.2.1" too. They are the version written into a new
configuration file, not a message. They are not changed; a test now fails if that version and
the one in `src/branding.ts` differ. Also seen: `--help` and `--version` come out as one JSON
log line. That is upstream behaviour and is written up as proposal P3 (§7).

**C3 in detail** (written on 13.12.2026 before the change, rule 2).

The directory holds the wallet (the private key), the configuration with its API keys, the
database, the skills and the agent's own notes. So the rule for this step is: **a wallet is never
copied, never deleted, and never replaced by a new one without the user seeing why.**

What the survey found (13.12.2026, `3b5c9a3`):
- The directory is named in 22 source files. `src/identity/wallet.ts` builds the path once, when
  the module is loaded, and `getAutomatonDir()` returns it. Five modules call that function; the
  others spell `.automaton` out again.
- `getWallet()` creates a new wallet when it finds none. So a program that looked into an empty
  new directory while the funded wallet sat in the old one would start as a new identity. The
  design below is built to make that impossible without a stop.
- Two rules stop a command that deletes the directory (`src/agent/tools.ts` line 66 and
  `src/agent/policy-rules/command-safety.ts` line 39). Both name `.automaton` only. The rules
  that protect single files (`wallet.json`, `automaton.json`, `config.json` and others, in
  `policy-rules/path-protection.ts` and `policy-rules/authority.ts`) go by file name and need no
  change.
- A configuration file written before this step holds paths such as `~/.automaton/state.db`,
  and so may the database and the agent's own notes and scripts.

| Commit | Content |
|---|---|
| C3a | The two directory names in `src/branding.ts`. The two rules that stop deleting the directory cover `.afterzero` as well as `.automaton`. `.gitignore` covers both. Tests for both names in both rules. Nothing else changes, so the new directory is protected before anything is stored in it. **Added to C3a on 13.12.2026, before the change:** the same two lists stop `kill`, `pkill` and `systemctl stop` only when the command names `automaton`. Since C2 the command is `afterzero`, so `pkill afterzero` is not stopped today. The three rules get the new name next to the old one, in both lists, with tests |
| C3b | New module `src/state-dir.ts`: which directory is in use, and the migration. `getAutomatonDir()` and every place that spelled the path out use it. New installs get `~/.afterzero/` in their default paths. The system prompt and the tool descriptions name the directory that is in use. `src/index.ts` runs the migration first, for every command except `--help` and `--version`. Tests in a temporary home directory |
| C3c | `afterzero-cli send` finds the wallet in the directory in use. Remaining messages and comments in the files touched |

The migration, as designed:

| Found at start-up | What happens |
|---|---|
| Neither directory | `~/.afterzero/` is created when first needed, as `~/.automaton/` was |
| Only `~/.automaton/` | It is renamed to `~/.afterzero/` (one `rename`, nothing is copied), and a link `~/.automaton` that points to the new directory is left in its place, so that every path stored before still leads to the same files. If the link cannot be made, the rename is undone |
| The rename cannot be done | Nothing is changed. The old directory is used where it is, and a warning says so at each start |
| Only `~/.afterzero/`, or `~/.automaton` is already the link | Nothing to do |
| Both are real directories | `~/.afterzero/` is used, `~/.automaton/` is left alone (it may belong to an upstream install), and a warning says so |
| Both are real directories, the new one has no `wallet.json` and the old one has | The program stops and names both directories. It does not guess which one is meant, and it does not create a new wallet |

Rules for the code:
- The migration is a function that is given the home directory. Only `src/index.ts` calls it
  with the real one. Nothing happens when a module is loaded, so running the tests can never
  move a directory of the person who runs them.
- Internal names stay (`getAutomatonDir`, `automaton.json`), as the scope of Step 1 says.
- Not changed: the paths inside a **child's** computer (`/root/.automaton/…` in
  `src/replication/spawn.ts`, `src/replication/constitution.ts` and two lines of
  `src/agent/tools.ts`). A child runs the upstream program today (proposal P2), and that
  program reads `/root/.automaton`. Once a child runs this code, its first start migrates the
  directory, so the files its parent wrote are found either way.
- Not changed: `scripts/automaton.sh` (the upstream installer, part of P2).

**C3b in detail** (written on 13.12.2026 in session 8, before the change, rule 2). C3b is made
in four commits instead of one, so that each is small and the program works after each one
(rule 3). The design of the migration in the table above is unchanged.

| Commit | Content | Status |
|---|---|---|
| C3b-1 | New module `src/state-dir.ts` with its tests. Nothing uses it yet. It holds: which directory is in use (`~/.afterzero` if it exists, otherwise `~/.automaton` if it exists, otherwise `~/.afterzero`); the same written with a tilde, for texts and for paths that are stored; the default paths of the heartbeat file, the database and the skills inside it; the migration, case by case as in the table above; and the check for a wallet that sits in the old directory while the directory in use has none | done |
| C3b-2 | `src/identity/wallet.ts`: `getAutomatonDir()` and `getWalletPath()` ask `state-dir.ts` at the time of the call (today the path is fixed when the module is loaded). `getWallet()` refuses to create a new wallet while the old directory holds one that the directory in use does not have. `src/config.ts` and `src/types.ts`: the three default paths of a new configuration come from the directory in use | done |
| C3b-3 | The places that spell the directory out use the directory in use: `agent/loop.ts`, `agent/system-prompt.ts` (three paths and two sentences of the prompt), `soul/model.ts`, `soul/tools.ts`, `git/state-versioning.ts`, `orchestration/workspace.ts`, `registry/agent-card.ts`, the parent's own path in `replication/constitution.ts`, the default skills path in `index.ts`, `setup/wizard.ts` and `agent/tools.ts`, and the default path of the four git tools with its description. Two tests that expect `.automaton` in a new home directory are updated | done |
| C3b-4 | `src/index.ts` runs the migration before every command that uses the directory (`--init`, `--provision`, `--status`, `--setup`, `--pick-model`, `--configure`, `--run`), prints what was done, and stops with exit code 1 where the table says the program stops. Full suite at the end | done: 4a and 4b |

Decided during the survey for C3b:
- "In use" is decided at each call from what is on the disk. It costs two `stat` calls and is not
  cached, so a test in a temporary home directory and a move during a session both see the truth.
- Until C3b-4 nothing calls the migration. An install with `~/.automaton` keeps working there,
  because the directory in use is then the old one, and a new install gets `~/.afterzero`.
- The link that is left behind is relative (`.automaton` points to `.afterzero`), so it still
  works after the home directory is moved or restored somewhere else.
- A `~/.automaton` that is itself a link is renamed like a directory: the link is renamed, not
  what it points to.
- Two names that lead to the same directory (compared by real path) count as one directory.
- If the link cannot be made **and** the rename cannot be undone, the program stops and says
  what to do by hand. The files are then complete under the new name.
- When the rename cannot be done because `~/.automaton` is a mount point (a Docker volume, for
  example), the warning at each start also names the one command that ends it: a link
  `~/.afterzero` that points to `.automaton`. The program does not make that link itself; the
  design above says that nothing is changed in this case.
- The migration is a function that is given the home directory and has no default for it. Only
  `src/index.ts` will pass the real one (C3b-4), so running the tests can never move a
  directory of the person who runs them. The tests work in temporary home directories.
- An old name that leads nowhere (a link whose target is gone) counts as no directory: the
  install is treated as new and the link is left alone.
- A plain file or broken link at the new name keeps the old directory in use with a warning.
  Since C3b-4a this is checked before renaming, even if the old name is a link. Inspection
  errors other than a missing path stop the operation. A newly occupied old name blocks undo:
  if it already points to the moved directory the operation is complete; otherwise stop and
  leave the two entries intact for inspection.
- The message for two directories of which only the old one holds a wallet says what to do in
  both cases: move the new directory away to keep the wallet, or move the old one away to start
  with a new wallet on purpose. No message prints a key or the content of a file.
- `DEFAULT_CONFIG` in `src/types.ts` no longer holds the three paths, because a constant cannot
  follow the directory in use. `loadConfig()` and `createConfig()` take them from
  `defaultStatePaths()`. No other code read them from `DEFAULT_CONFIG`. A path that is stored
  in `automaton.json` is never replaced.
- The check in `getWallet()` runs only at the point where a new wallet would be written.
  Loading an existing wallet is unchanged.
- Found while running the full suite for C3b-2: the suite writes into the real home directory
  (K6, with proposal P5, §7). It does not touch a wallet and does not call the migration.
- Known limit, written up as proposal P4 (§7): a path stored before the rename, such as
  `~/.automaton/state.db` in `automaton.json`, leads to the files only as long as the link is
  there.

**C3b-3 as delivered (18.12.2026).** Defaults resolve when used, not at import. The workspace
and inference config now use the same home fallback as the wallet. Git descriptions use the
short name and commands pass the quoted absolute path. Only the parent reads its constitution
from the active directory; the files written to the upstream child stay under the old name.
`initStateRepo` respects existing repositories and ignore files. At either state root, the Git
helpers filter private state out of status, diff and automatic staging, including already
tracked config changes, and refuse a commit with private changes already in the index. These
checks do not remove anything from earlier history or apply to arbitrary external Git commands.
The workbench tests use local Git repositories, disposable homes and inert file contents.

**C3b-4 as delivered (18.12.2026).** The runtime now calls `migrateStateDir(homeDir())`
once before any state-using command. Help, version, their short forms and usage hints return
first. A move, warning or `StateDirError` is reported on stderr, leaving stdout for command
output. A conflict stops the command with exit 1. The creator CLI does not run migration. Old
paths still depend on the relative link (P4); keep it in place. Do not run multiple migrations
or change the two directory entries during the move. Only temporary test homes were migrated.

**C3c as delivered (18.12.2026).** The existing `afterzero/config.js` export now provides
`getSigningWalletPath()`: the same wallet lookup, guarded against a stranded wallet. `send`
uses it for the file and the error message. No signing or relay protocol change. The CLI does
not create, copy or migrate state. `DOCUMENTATION.md` covers the move and the compatibility
link under “File locations after setup”. The general name and example refresh remains C5.

**C6b sign-off (18.12.2026).** Steps 0, 1 and 3 are now closed. At `a7c5ef8` the
248 tracked files and modes matched GitHub tree `2838456`; all 48 direct commits before
this entry matched §10, in order, and included this file. Compared with `2764a7c`, only the
two guides, this handoff, the client and its new test changed. The lockfile stayed at blob
`e32ac9b`. `LICENSE`, `NOTICE`, `constitution.md` and `.github/workflows/` were untouched.
The clean workbench run and [CI logs](https://github.com/scapesnovel/AFTERZERO/actions/runs/50330381713)
confirm the new tests ran and the suite completed (Test status below). D8/P1 is **not**
closed: a future timeout could still report success. These results do not verify a live
wallet, provider, payment or production installation.

### Step 2 conditional plan

**Condition met, 18.12.2026 (S2a).** The user chose to keep both integrations optional,
off by default (D3 and D4, recorded under R17 and R18). These choices do not authorize a
live provider call, signing, spending, a launch on a real installation or any other open
proposal. The acceptance criterion in `docs/PHASE1_AUDIT.md` §6 is that `--run` starts with
zero accounts and zero money. Startup without a model must not claim to have done work.

| ID | Change and evidence required before the next row | Status |
|---|---|---|
| S2a | Record D3 and D4 in §6 and settle compatibility in this plan. Confirm the enabled combinations, legacy config handling and the test matrix below. Push the decisions before code. | done: R17 and R18; implementation detail below. |
| S2b | Separate backend choice from `sandboxId` in `src/types.ts` and `src/config.ts`. Use `backend: "local"` or `"conway"`. Add a stable local identity that is not a signing wallet. Test new, saved, invalid and legacy configurations and restarts. | done: typed profiles, read-only status and persistent local identity; 1998/1998 locally. |
| S2c | Introduce narrow compute and finance interfaces in `src/backends/`. Isolate Conway access behind the selected adapter and separate wallet-dependent operations. Give local mode only the operations it can actually perform. Test unsupported actions and 403 behavior without a remote service. | done: narrow capabilities and pinned chat. 2050/2050 locally. |
| S2d | Prepare local loop, heartbeat, planner, worker and inference paths before enabling startup. Keep cloud and wallet side effects off, suppress misleading prompts and test a turn plus a heartbeat with external calls denied. | done: state-only tick, tools, persisted local turn and no-model wait. 2081/2081 locally. |
| S2e | Wire `src/index.ts`, setup and both command interfaces. A fresh local `--run` must not ask for a wallet, creator chain address or provider key. Explicit live operations must fail closed when unavailable. Update the help and operating guides alongside behavior. | done: creator CLI, runtime defaults, signed-only paths, help and guides switched. P7 resolved. |
| S2f | Verify compiled entry points with disposable homes, no accounts, zero funds and a loopback model fixture. Repeat after a restart, check old installations, run the full isolated suite and read CI logs before closure. | done: `03f7402` verified, 2159/2159 on the workbench and in all four CI summaries. Step 2 closed. |

**Implementation detail recorded before code.** Each row is a separate commit or a small
sequence of commits with tests. Do not route a new profile through a partly adapted live path.

- S2b: use a discriminated local configuration alongside the existing signed configuration.
  Keep the name `automaton.json`. Check the selector before any provisioning-file lookup;
  parse failures and unknown selectors must not be mistaken for a new home. Save a fresh
  local file exclusively. Store a separate UUID and creation time in the existing `identity`
  table, without a schema change. Do not overwrite a former wallet identity. No dispatcher
  activation until S2e. Keep status available for legacy configurations without granting
  authority to run. Never migrate or delete stored paths as part of backend selection.
- S2c: use typed backend capabilities. The signed Conway provider remains behind explicit
  `backend: "conway"` and `walletEnabled: true` because the current service uses a signer.
  No enabled wallet means no signed backend. Keep wallet-only initialization available as
  an explicit `--init --wallet` operation independent of Conway. In local mode the ordinary
  run has no wallet, no finance source and no remote compute client. With a saved model name
  and loopback Ollama base URL, use a pinned, credential-free chat completion path; no
  redirects or environment-only providers. Without both, wait. Do not enable a host shell.
- S2d: the inherited loop, worker harnesses and heartbeat currently require a signed
  identity. Use a local cycle with the existing context, memory, database, policy executor
  and durable scheduler, not placeholder keys or accounts. Restrict the local tool list to
  selected state-only operations; do not start the remote-first orchestrator, run installed
  tools or poll a relay. Add a local-only heartbeat that performs no credit or RPC reads,
  even with old schedules. Test missing models, a completed model turn and state-only tools,
  policy rejection, scheduling and restarts with mocked transports. No general tool
  reclassification, new ledger or provider routing redesign.
- S2e: fresh `--init`, `--setup` and `--run` default to the local profile. Write clear
  configuration guidance and report the actual backend with `--status` and creator `status`.
  Retain signed setup as `--setup --backend conway --wallet` on a fresh installation only.
  For existing installations with no backend, require explicit config edits before running
  signed operations. Preserving the old signed behavior means keeping both opt-ins.
  Do not take `CONWAY_API_KEY` as a startup override (P7); retain saved key then provisioning
  file and fix the help. Gate provisioning and creator `send`/`fund` before signing, wallet
  reads or requests. No key output from the provisioning command. Keep current help/version
  and C3 migration guards. Document activation and limitations in the same commit.
- S2f: use isolated homes and a loopback fixture to exercise the compiled CLI paths,
  including signals, restart and persisted identity. Check the full suite, exact GitHub tree,
  handoff order and actual CI summaries. Leave later work separate.

**Boundaries and tests:**

- A new installation defaults to local. An existing file without a backend selector is
  not permission to run old sandbox commands on the host. Preserve old paths, wallet files,
  database identity and the compatibility link. Require an explicit choice when ambiguous;
  invalid settings must not fall through to setup that overwrites existing state. Keep help
  and version free of state writes. Do not infer authority from the presence of a key.
- Reuse or persist a local ID across restarts without inventing an EVM address or a signer.
  Resolve backend before loading provider credentials. Keep the policy engine and protected
  paths. A local process is not a sandbox: test in a disposable workspace, without silently
  granting arbitrary host access. Do not fall back from a refused sandbox request to local.
- Local startup must skip provisioning, registration, credit and USDC reads, payments,
  relay and registry calls, child spawning and automatic updates over the network. Check
  background tasks as well as `--run`: the scheduler builds tick context before selecting
  tasks. Check both the main loop and planner/worker fallbacks. Do not reuse Conway credit
  cache, invent a balance or start distress, death or top-up behavior for a missing service.
  `send` and `fund` must not sign or transfer when unavailable. Defer the general tool
  catalog redesign to Step 8 and child program sourcing to the separate P2 decision.
- Use only explicitly configured local inference in the account-free checks. A missing
  model should give actionable status and wait without paid fallback, fake success or a
  tight retry loop. With a loopback stub, verify an actual turn is stored, a heartbeat runs,
  the process can stop and resume with the same ID, and no wallet or provider key is created.
  Assert no unexpected external calls, including with inherited provider variables present.
  Test the retained Conway path separately with mocks and align key precedence with help
  and tests (P7). No funded wallet or live provisioning in these checks.
- Each code change gets strict typechecks, relevant Vitest tests, a handoff update and its
  own push. Finish with the full script in a fresh home. The ledger, new survival model,
  quota/failover work, approval queue and snapshot command stay in their later steps. No
  change to CI, P2, P4 or P5 is authorized by this plan.

**Session 11, S2b in detail (18.12.2026, before code).** Fast-forward check at
`131d32d`: all 248 tracked files and modes match GitHub, including the frozen lockfile.
All 50 direct-push subjects match §10 in order; each changed this file. The new workbench
uses disposable Linux checkouts, Node 22.24.0 and pnpm 10.28.1 with `scripts/colab/setup.sh`
(frozen, same two environment adjustments as session 10). Keep the setup home separate
from each test home. Typecheck and both builds passed on the unchanged checkout, as did
31/31 in `state-dir-wallet-config` and `state-dir-startup` (two files, not a full run).

- **S2b-1, configuration.** Add a typed profile reader to `src/config.ts` and `src/types.ts`.
  Only a missing `automaton.json` means unconfigured. Read the backend before looking up
  provisioning, never from `sandboxId`, a key or the environment. Project local settings
  from allowed fields only, keep saved paths, and provide an exclusive mode-0600 writer for
  fresh defaults without provider settings or a wallet. Local runs have no wallet; the separate
  wallet-only command belongs to S2e. An existing selector-less file can supply status, not
  permission to run. Require literal `conway` and `walletEnabled: true` for the new signed
  loader, saved key before provisioning file. Reject conflicting or malformed settings
  without echoing private input. Guard the old loader against invalid or local profiles;
  its existing legacy callers switch over together in S2e, not in this change. Document
  that boundary. Test with temporary homes and inert fixtures, including failed reads,
  explicit opt-ins, no credential lookup for local/legacy status and no overwrites.
- **S2b-2, identity.** Add `src/identity/local.ts` with a read-only lookup and an atomic
  get-or-create for separate `localId` and `localCreatedAt` keys. Use the existing SQLite
  table and a transaction, not an address or a signer. Preserve old identity data and stop
  on incomplete or invalid local records instead of replacing them. Test creation, rollback,
  persistence after reopening, separate installations and coexistence with legacy data.
- For each commit typecheck source and new tests separately, build both packages, run the
  affected tests and update the architecture notes here and in `ARCHITECTURE.md` as relevant.
  Finish S2b with the full unfiltered script, disposable HOME and loopback RPC fixture. Inspect
  stage exits, Vitest JSON and job logs. S2c follows the existing plan; no change to the CLI
  dispatch, database schema, live services, pending proposals or CI in S2b.

**S2b-1 delivered.** `loadRuntimeConfig()` separates a missing file, a local allowlist
and an explicit signed profile. `loadProfileStatus()` projects legacy or selected status
without a provisioning lookup. Local defaults are written only on an exclusive create.
`loadConfig()` still serves pre-cutover legacy callers. It now stops on unreadable files,
non-objects, invalid selectors or a local profile, rather than handing them to the wizard
or signed runtime. Neither command interface has switched to local startup yet. No live
operation was exercised.

**S2b-2 delivered.** `readLocalIdentity()` reads both keys in one query. First use
of `getOrCreateLocalIdentity()` takes an immediate transaction and inserts the pair in one
statement. It neither reuses a wallet identifier nor writes any other row. Existing partial
or invalid records stop the operation. Reopening the profile and database returned the
same UUID and timestamp. Schema version 11 is unchanged. This completes S2b, not `--run`.
See the two S2b rows and the CI check below.

**Session 11, S2c detail before code.** Both jobs on `1303d24` verified. The inherited
client interprets a missing sandbox as the host and the inherited inference router can
fall back to Conway. Neither is an implementation of a local backend.

- **S2c-1.** In `src/backends/` introduce compute and read-only finance capabilities.
  Narrow the signed services behind both opt-ins; check the key before opening a stored
  wallet. Factor out an existing-wallet reader for the signed path: never generate a new
  signing identity on a normal run. Refuse a mismatched wallet or chain, without including
  wallet material in diagnostics. Creation stays separate for explicit initialization and
  signed setup. Keep the client for the existing signed subsystems, but on the new adapter
  require a sandbox for command, file and port operations, including scoped clients. A missing
  sandbox must not grant a host shell. Retain previous behavior for direct low-level callers
  until the switch. Local selection provides no wallet, finance, sandbox or client. Test
  absence, unsupported operations, missing and mismatched identities and HTTP 403 with
  disposable fixtures and mocked transports only. No change to CLI dispatch here.
- **S2c-2.** Add a narrow local chat transport, not a second router. Only a saved model plus
  an explicit loopback Ollama origin enables it. Pin localhost to a literal loopback address,
  reject user info and non-origin URLs, do not follow redirects, use no authorization, proxy
  or environment fallback, and bound wait and response size. Return a validated chat response
  including structured calls and usage; fail on unusable replies. No model means no request.
  Test the actual wire format on loopback, including refusal and cancellation. No live
  models or external providers. Keep model quotas and failover for Step 6.
- Document both interfaces, test each separately, then run the full isolated script and
  inspect actual CI counts as in S2b. Activation is still S2e after the S2d cycle tests.

**S2c-1 delivered.** The local selection has no remote client, signer, finance or host
compute. Signed selection checks the key and requires the configured chain and address
on an existing wallet. The separately callable wallet initializer creates exclusively and
refuses malformed or dangling files. `requireSandbox` stays set on scoped signed clients;
all five host fallbacks refuse when the sandbox is absent. Direct low-level callers are
unchanged by default. The runtime dispatcher still uses the old path pending S2e.

**S2c-2 delivered.** A local client is built only from an explicit saved model and
loopback origin, never from an environment key. Node sends one direct HTTP(S) request
with no authentication, redirects or provider retry. The 90-second deadline, cancellation
signal and 2 MiB read cap bound the request. Empty and malformed completions fail. The
transport rejects known cloud tags but cannot police a separate server; use a trusted local
server with a locally installed model. The tests use a disposable loopback fixture only.

**Session 11, S2d detail before code.** Both S2c-2 jobs verified. The signed scheduler
reads balances before choosing tasks. The signed tool context requires an account even for
a memory operation. Neither can be safely reused in full, and a dummy signer is not a fix.

- **S2d-1, local heartbeat.** Share the durable scheduler's leased task execution, timeouts
  and history with a single state-only `local_heartbeat` task. The local tick needs no
  finance context or tier decision. Never evaluate signed schedules, run their handlers,
  fetch balances or clear unrelated state. Preserve its own schedule and run count across
  restarts. Test with existing signed schedules, a running timer and old balance data,
  a held/expired lease and external reads denied. Do not change global lease semantics.
- **S2d-2, policy and memory.** Allow the shared `executeTool` path to take a database-only
  context when the supplied tools require nothing else. Keep signed callers, policies and
  protected paths intact. Expose only two small local note operations scoped by local ID,
  with bounded input and output, policy validation, a tool count limit and decision logging.
  No installed tools, shell, file access, networking or money tools. Test success, denial,
  unknown actions and separation from pre-existing data. No broad tool reclassification.
- **S2d-3, one cycle.** Put these together using the S2b identity, S2c client, existing
  context builder and SQLite turn/tool storage. Use the built-in constitutional principles,
  report only local capabilities, include only recent local history and suppress host or
  funding advice. The signed planner, workers, relay, updater and balance code are never
  started. No model means wait, no fabricated turn. Test a real loopback reply, persistence,
  tool results, cancellation, failed requests and waiting with no model. Keep the process
  timer and signal wiring for S2e. Finish with the full isolated suite and both CI logs.

Observation for later (P9, not part of the signed-path change): the shared lease SQL compares
an ISO timestamp with SQLite `datetime('now')` using two different separators. Check same-day
expiry for signed tasks separately. Local recovery will only inspect its own row.

**S2d-1 delivered.** `LeasedTasks` now holds the shared execution and history methods.
The signed scheduler still builds its own context. `createLocalHeartbeat` considers only
`local_heartbeat`, records `local_last_heartbeat` at most once per minute and uses the
existing lease and history tables. Neither a signed context nor a model turn is needed.
Disabled rows, counters, live leases and old signed state are preserved.

**S2d-2 delivered.** `AutomatonTool` and `executeTool` now permit a narrower context;
signed tools still default to the full one. Local calls use the common executor and policy
rules plus a note-only argument rule. The two allowed names are `save_local_note` and
`list_local_notes`. Notes live under the local UUID in working memory, not the signed
session. A batch over ten or with malformed encoded arguments stops before a write. Unknown
tools cannot run. The shared policy logger remains best effort, not an approval queue.

**S2d-3 delivered.** `createLocalCycle()` obtains the persistent identity and returns a
single-cycle function. No inference settings means a liveness tick but no turn. A configured
cycle uses a bounded window of local-only history, the shared constitutional text, the
loopback transport and the two note tools. Tool-only history is available on the next turn,
without the signed reminder suggesting host work. A savepoint after inference groups local
changes. No signed planner, orchestration worker, background service or installed tool is
started. The CLI has not switched yet.

**Session 11, S2e and S2f detail before command changes.** S2d-3 job logs verified.
The creator command currently reads the signing wallet before the profile. The inherited
wizard and `--provision` can create a signer and the latter prints the key. Close the
creator path before the runtime can save local profiles. No live operation in verification.

- **S2e-1, creator CLI.** Move `status` and `logs` onto the non-provisioning projection.
  Use a shared local activity reader for the local ID, last recorded state, tick and
  namespaced turns. Do not report old signed state as local activity. Gate `send` and
  `fund` before signing, wallet reads or fetch. Require explicit Conway and wallet opt-ins,
  existing matching identity, EVM for `send`, and a saved key for `fund`. Keep the current
  wallet path guard and wire formats, with no printing of provider error bodies or keys.
  No CLI migration or wallet creation. Verify the compiled commands offline. Until S2e-2
  the old wizard still writes selector-less profiles; creator writes require explicit edits.
- **S2e-2, runtime command switch.** Switch `--init`, `--setup`, `--run` to the local
  default together, not one flag at a time. Only save defaults when `automaton.json` is
  missing. On ambiguous prior state require an explicit local choice or manual recovery,
  never replace a profile. Reuse the local ID. Wire local cycles to an abortable wait
  between turns (one minute), idle honestly with no model, retry without a tight loop and
  close cleanly on SIGINT/SIGTERM. Keep local state separate from signed state. Both status
  commands must report the backend. Keep usage, help and version free of migration.
- **Same cutover, signed commands.** Reject mixed/invalid options. Only an explicit
  `--init --wallet` initializes a wallet alone. Only `--setup --backend conway --wallet`
  in a fresh state directory starts signed setup, and saves both opt-ins. The wizard is
  never a fallback. Use the verified existing signer for `--provision` without key output,
  the signed adapter for Conway runs, and restrict the inherited model picker and editor
  to explicitly signed profiles. Keep saved key precedence and all C3 guards. Test both
  paths with temporary homes and mocks. Update help, README and both guides with actual
  behavior, upgrade instructions and limits including P7. Full script before push.
- **S2f.** Check the final committed checkout against GitHub, §10, lockfile and protected
  files. Rebuild and rerun the complete suite with fresh home and RPC fixture. Drive both
  compiled entry points with disposables: no model, loopback reply with stored notes,
  heartbeat, both stop signals, restart, old state, invalid selectors, migration, help,
  refusal paths and signed doubles. Verify job log totals on both Node versions. Record
  evidence and limitations before closing Step 2. No live accounts, payments, external
  model traffic, CI edits, Step 4 implementation or unrelated proposals.

**S2e-1 delivered.** Creator reads use `loadProfileStatus()` and scoped `getLocalActivity()`.
Both write commands require the two explicit switches before checking a signing wallet.
Neither migrates nor creates one. `send` requires a matching EVM signer and `fund` verifies
a matching wallet after checking the saved key. These are real actions on a live signed
installation. No automatic conversion of a legacy file. Runtime switch still pending.

**Session 12, S2e-2 in detail (19.12.2026, before code).** The previous plan stands.
The 262 tracked files and modes matched GitHub tree `a9e9d8f`. All 62 direct subjects
match §10 in order and each commit includes this handoff. Linux workbench: Node 22.24.0,
pnpm 10.28.1, frozen `scripts/colab/setup.sh`, temporary checkouts and fresh test homes.
Split the work for small, independently tested pushes, without turning on a partial CLI:

1. **S2e-2a, local process (inactive).** Drive `createLocalCycle` sequentially. Keep the
   local ID and `local_state` separate from signed state. No model: tick and give the setup
   hint without a turn. Wait one minute after a reply, idle result or error, with cancellation
   of both the request and wait. Close the database on exit. Test timing, waiting, stop,
   retry, restart and state isolation without real services.
2. **S2e-2b, command selection (inactive).** Validate the command and modifiers before
   migration. Keep help/version precedence. Refuse conflicting options and profile overrides.
   Default only missing, fresh profiles to local. If files remain without a profile, require
   an explicit `--backend local` on `--init`, `--setup` or `--run`, or manual recovery.
   A legacy profile needs an explicit edit, not replacement. Restrict wallet-only initialization
   to `--init --wallet` without a profile; never regenerate a missing signed identity. Require
   an empty installation for `--setup --backend conway --wallet`. Exercise the matrix in
   disposable homes. Neither preparation changes the user-facing commands.
3. **S2e-2c, one cutover.** Use the prepared paths together in the runtime. Both local setup
   commands initialize without a model request. Handle SIGINT/SIGTERM. Project status by backend.
   Use the signed adapter only on saved opt-ins. Pass the verified signer to provisioning,
   never create one there or print credentials. Save both selectors exclusively in the explicit
   signed wizard. Gate the editor and picker. Test dispatch and signed doubles, update help,
   README and both operating guides in this commit. Run the full isolated script before push.
4. **S2f.** Repeat the clean full run, drive both compiled commands in disposable homes and
   check the GitHub tree, §10, protected files and actual CI totals as specified above. Record
   the result before closure. No real account, external model, payment, CI or Step 4 changes.

**S2e-2a delivered.** `runLocal` opens the selected database and runs one cycle at a time.
`local_state` records waiting, running, retrying or stopped; these are last observations, not a
live process check. Cancellation reaches both the request and the delay. No registration,
wallet, planner or signed state writes. The dispatcher is unchanged until S2e-2c.

**S2e-2b delivered.** Added the command grammar, preconditions for fresh signed setup,
wallet-only initialization and startup profile selection. Conflicts stop before reading the
provisioning fallback. A CLI selector can constrain but never rewrite an existing profile.
Existing unconfigured files require a conscious local choice or manual recovery. The
runtime still uses the old entry point until S2e-2c.

**S2e-2c refinement before activation (19.12.2026).** Keeping local state separate
also matters if the operator later selects the signed backend on the same database. At
`260aa91`, one signed and one local fixture turn gave a count of two and a local result in
the unscoped history used by the old signed loop. In the opposite direction, twenty newer
signed fixtures hid the one local turn because the cycle filtered *after* taking twenty.
A scoped query found the turn. No model or signing operation was involved.

- **S2e-2c.1, before the command switch:** filter local turns by the current UUID before
  limiting them. Provide signed history reads excluding the reserved `local:` namespace
  for signed startup, signed/legacy status and creator reads. Test with interleaved rows,
  retain unscoped low-level database access, update the guides and check both packages.
  No schema migration, data rewrite or change to global leases. These are logical views,
  not an OS boundary; keep unrelated installations in separate homes.
- **S2e-2c.2:** the single activation and full verification as agreed above. Use the signed
  view for the inherited loop. No change to the flag combinations, behavior of the old
  installer, automatic spending rules or approval requirements. S2f still follows.

**S2e-2c.1 delivered.** Local context now selects the latest twenty matching turns.
Signed runtime history and signed/legacy status and logs exclude the reserved `local:`
namespace, including in counts and per-turn reads. Direct low-level database access is
unchanged by default. Tests cover both directions and preservation of all rows. Separate
installations should still use different homes. The startup flags switch in S2e-2c.2.

**S2e-2c.2 delivered.** The dispatcher now selects both runtime paths. Fresh `--init` and
`--setup` create or reuse a local ID without a model call. A fresh `--run` starts the
local process with no accounts or funds. Without both saved model settings, it ticks and
waits. No automatic wizard, shell, registration or balance lookup in this path. Existing
selector-less profiles still require an edit; `--backend local` does not rewrite one.
Status on both commands reports the backend. See the updated README and operating guides.

`--init --wallet` is independent of setup. `--setup --backend conway --wallet` checks for
a fresh installation before and after chain selection; the wizard creates the profile and
provisioning file exclusively and exits. `--provision` uses the matching signer, does not
print a key and can replace provisioning data, not the primary profile. P7 is settled in §7.
Only an explicit signed profile reaches the picker or editor. The signed loop receives the
checked adapter and uses signed history. No sandbox means no adapter shell, file or port
operations, **not** no spending. Existing services, automatic purchases and approval limits
on that path still apply. No live operation was used to verify them.

Before push the four prior CI summaries were checked. A first focused run exposed a test
signer that supplied a lowercase address where SIWE requires a checksummed address. Corrected
the fixture with viem, not the production checks. Tested missing reply fields and competing
files. The full workbench run used the frozen installation in a clean copy with fresh HOME;
all stage exits were zero and all JSON results matched discovery. The inherited suite made
six example.com GETs, so this is not a claim of network isolation for the whole suite. A
separate compiled-command smoke test denied socket, fetch and subprocess attempts, with
inert provider settings. It observed a tick, zero turns, clean SIGTERM, ID reuse, status,
empty logs and refused signed actions. Repeat on the committed tree in S2f before closure.

**S2f delivered, 19.12.2026. Phase 1 Step 2 closed.** The audit criterion is met:
`node dist/index.js --run` started on a fresh, disposable home with zero accounts and
zero money. No wallet, creator address, API key or model was needed. The separate signed
path is opt-in, not an automatic fallback. Verification at `03f7402`:

- GitHub tree `049b536` matched all 269 checkout files and modes. All 68 direct subjects
  matched §10 in order, each with this handoff. Clean worktree, `git fsck` and whitespace
  check passed. No changes since `131d32d` to CI, dependency manifests or lockfiles,
  `LICENSE`, `NOTICE`, `constitution.md`, vision, audit, installer, spawn, workbench runner
  or schema (still v11). The pnpm lock blob is `e32ac9b`.
- Rebuilt from the clean commit with fresh HOME, the frozen dependency set, Node 22.24.0
  and pnpm 10.28.1. Checked seven affected test files separately under strict TypeScript.
  `bash scripts/colab/test.sh` had an empty filter and three zero stage exits. Vitest JSON
  matched every discovered file, with no failed, skipped or pending assertions. The RPC
  fixture handled 96 balance reads and 3 unsupported block queries. A workbench-only socket
  guard blocked 12 attempts to example.com from the inherited suite. No CI or test-runner
  changes. Checked both test steps on each Node version in the actual job logs, not just
  the workflow result (D8/P1 remains unresolved).
- **14 local lifecycle invocations.** With inert provider variables, the first two real
  ticks were 60.003 seconds apart with zero turns. A model name alone still waited. Only
  the pinned loopback fixture received requests, with no credentials and only the two note
  tools. Saved a note and listed it across a process restart. SQLite held two zero-cost
  turns, the same UUID and creation time, and no signed identity or financial activity.
  Checked both status commands, creator logs and SQLite integrity. SIGINT and SIGTERM
  stopped cleanly, including cancellation during a pending request. A 503 gave a retry
  delay, no extra turn and no response body in the log.
- **55 installation and refusal invocations.** Tested fresh local setup and initialization,
  help/version precedence, bad options, old and conflicting roots, preserving the relative
  link and wallet/database files, a deliberate legacy edit, old schedules and signed cache,
  missing or malformed profiles and wallets, invalid model origin and refused writes. The
  first scratch schedule lacked its required cron field. Corrected the fixture only and
  reran the whole matrix. Both local and signed histories remained scoped in the tests.
- **28 signed-path invocations with doubles only.** Used inert identities, prompts and
  transport, and replaced the top-up, signed heartbeat and loop with test doubles. Checked
  wallet-only selection, exclusive EVM and Solana setup, provisioning without key output,
  mismatch refusals, signed key precedence, command and creator routing, host refusal
  without a sandbox, and shutdown. These checks demonstrate dispatch, not live service
  compatibility. No real credentials, account, signing service, model provider, payment,
  relay or sandbox was used. The 97 compiled command checks across 10 temporary homes
  recorded no unexpected socket, fetch, DNS or subprocess attempts.

The local path is a limited bootstrap, not economic autonomy. It does not reconcile
accounts, run arbitrary tools or implement approval queues. The signed path can still
spend automatically; its startup timeout does not cancel an in-flight purchase. Keep
independent installations in separate homes. Step 4 (Ledger v1) is the next planning
boundary. No Step 4 work or unrelated proposals are implemented in this change.

### Step 4 plan (session 13, 19.12.2026)

Start from `34e3524`. GitHub and the clean clone agreed on all 269 files and modes,
all 69 direct pushes in §10 and the handoff in every one of them. Baseline: schema 11,
Node 22.24.0, pnpm 10.28.1, frozen install, SQLite 3.49.2. Step 4 is the bookkeeping
part of `docs/PHASE1_AUDIT.md` §6, not permission to access an account or move money.

| ID | Single change and acceptance check | Status |
|---|---|---|
| S4a | Inspect the current financial paths, migration runner and vision. Push this plan before code. | done: baseline and scope checked. |
| S4b | Append `MIGRATION_V12`, bump the version and register it with the transactional runner. Test fresh, v11 upgrade, collision rollback, reopen, chart, constraints and old data. | done: v12 installed; upgrade and rollback tested. |
| S4c.1 | Entity and journal API in `src/ledger/ledger.ts`. Test paired entries, income vs capital, expenses, entity boundaries, validation, exact retries, conflicts and rollback. | done: separate books, capital, income and expenses; 18 journal tests. |
| S4c.2 | Reserve and commitment lifecycle. Test holds, release, exact expense settlement, retries, failure atomicity and isolation. | done: hold lifecycle and one matching expense tested. |
| S4d | `src/ledger/runway.ts` and `reports.ts`. Check balanced books, optional cash comparison, P&L, restricted cash, categories, deficits, window edges, zero burn, bad data and precision. | done: per-book reporting, optional comparison and gross 30-day burn tested. |
| S4e | Implement the three financial tools and supporting book operations in a separate, policy-checked creator tool set. Test registration, authorization, strict arguments and no financial side effects. | done: seven tools, closed schemas, origin and policy log checks. |
| S4f | Make this tool set usable offline via `afterzero --ledger` on an initialized local profile. Test parsing, profile guards, persistence and end-to-end results. Update help and guides. | done: offline CLI and guides delivered; 34 command tests. |
| S4g | Clean checkout verification, compiled offline exercises, full unfiltered workbench run, actual job logs, history and protected files. Record results and close only on evidence. | done: 2283/2283, 21 compiled checks, hosted summaries verified. |

**Accounting contract before implementation**

- One installation's books, one currency (USD), safe integer cents. Seed the zero-balance
  `parent` and a fixed chart; a business has its own chart and a direct link to the parent.
  No business formation or bank accounts. One immutable journal row records both account
  keys and one positive amount. Project both legs for trial balances. Enforce same-entity
  keys, allowed account pairs and non-empty bounded identifiers in the database. Cash debits
  against revenue (sales, services, other) or capital; cash credits against operations,
  infrastructure, inference or other expense. Opening funds are capital, never income.
- Only explicit operator records. No backfill from `transactions`, `spend_tracking`,
  inference costs, turns, wallet readings, colony summaries or Conway credit caches. These
  sources overlap, can be stale, estimated or in non-cash units, and do not prove settlement.
  Time is the local recording instant (epoch ms); no user-supplied dates or exchange rates.
  Opaque references, no payer details, secrets, free-form narratives or model-made receipts.
  Idempotent per entity and reference within each of journal and hold namespaces: identical
  retries have no further effect; conflicts fail. Serialize check/write, and fail closed on
  invalid money, unknown entities, ignored writes or unsafe totals.
- Track reserves and commitments as earmarks, not expenses. Allow cancellation/release.
  Only an expense for the same entity and full amount can settle an open commitment, once,
  in the same transaction. Do not subtract it again. Neither a hold nor a posting transfers
  funds. Record actual outflows even when the books show a shortfall; do not invent revenue.
- Per-entity report in one SQLite snapshot, **not** a consolidated balance. Reconcile
  debits, credits, chart and cash movement. Optionally compare with a separately supplied
  amount; without it explicitly say cash is unchecked. Internal balance is not proof of a
  bank balance. Show lifetime revenue, expenses, cash-basis profit, capital, book cash,
  outstanding commitments, held reserves, spendable cash and uncovered shortfall. Keep the
  signed cash value even when available cash is floored at zero. Use gross **recorded**
  expenses in `(now - 30 days, now]` divided by 30 for daily burn. Estimate whole days
  from available cents and that exact ratio, without rounding daily burn first. Zero burn
  gives no finite estimate, not infinity or a dead signal. State limitations of sparse data.
- The model loops do not authenticate a creator instruction: local inputs are heartbeats
  and signed inbox messages arrive as `agent`. Do not let either certify earnings, or give
  a model access to private books by default. Implement `record_income`, `record_expense`
  and `financial_report` as actual typed tools through the shared executor and policy log,
  in an operator-only catalog with the entity, capital and hold operations. Expose only
  this catalog through a closed command grammar; plain `--ledger` reports the parent.
  Require existing local state, no implicit setup, wallet, signed service, model, worker,
  external request or spending. Do not change the two note tools or signed agent catalog.
- Leave survival and routing (Steps 5 and 6), human approval queues (7), general tool
  gating (8), real imports, FX, accruals and consolidated accounts out. No CI, dependency,
  attribution, constitution or unrelated proposal changes. D5 and D2 retain their deadlines.

**Checks per push.** Follow §§1-3, including relevant docs. For each code slice use a
fresh isolated copy with frozen dependencies, strict-check changed test files separately,
typecheck source, build both packages and run focused Vitest. Read both test summaries
for both Node versions in the actual job logs, including timeout warnings. At closure run
`bash scripts/colab/test.sh` without filters, inspect stage exits and Vitest JSON against
file discovery. Exercise compiled commands across restarts (including a known mismatch,
duplicate, failed settlement and zero capital). Use disposable homes, SQLite, loopback
fixtures and mocks only. Check older migrations byte-for-byte, GitHub tree, subjects and
handoff coverage before declaring success. Record plan changes here before implementation.

#### S4b verification

`88969f3` was on GitHub before the first code change. Preserved the old schema text except
for the version constant. Registered v12 with the existing transaction and version insert;
no catch around v12. The seeded chart has nine accounts. A hold is a commitment or reserve,
not a posting; settlement is derived from one matching expense. Reconstructed v11 from the
shipped SQL with old transfer, spend and identity rows. Reopening preserved those rows,
with no money in the new books. A deliberate name collision rolled back to v11 with the
unrelated table intact. Tested composite keys, journal immutability (including REPLACE),
paired projections, amount/identifier validation and single settlement. Architecture schema
inventory updated. Hosted tests pending the push.

#### S4c.1 verification

`createBusiness` and `postEntry` operate only on the given SQLite connection. Business
charts come from v12. `parent` is not the sum of the businesses. A receipt reports the
original timestamp on retry. Checked category pairs, conflicts, shortfall recording, an
ignored insert, incomplete chart, overflow rollback, nested rollback, independent connections
and reopening. No CLI or model access in this slice. Updated the three guides to distinguish
the new journal from old operational records. Both S4b test steps finished on both Nodes.

#### S4c.2 verification

A separate hold reference cannot be recycled after cancellation or settlement. An expense
and the end of a commitment take effect in the same SQLite insert. A failed insert or failed
post-write range check leaves the commitment open. Exercised all of these transitions,
wrong amount, wrong entity, non-expense, missing and duplicate requests, ignored writes,
unsafe sums of open holds and unsafe shortfall in both write orders. Confirmed the previous
push in the four completed CI summaries.

#### S4d verification

One SQLite snapshot checks the chart, posting sides, counts, journal totals, settlement
links and cash equation. The comparison is optional: `match`, `mismatch` (observed minus
book), or `unchecked`; internal balance is a separate property. A fixture with 1,000 cents
capital, 5,100 revenue, 601 expenses, 300 committed and 500 reserved yielded 4,499 profit,
5,499 cash, 4,699 available and 234 complete days at 601/30 cents per day. Also checked
old operational rows, no-burn and negative cash, exact window edges, missing projected legs,
future data, large ratios and unsafe totals. No survival behaviour changed.

#### S4e verification

Seven `AutomatonTool` definitions use the shared executor with only the database. Checked
all non-creator sources, argument shapes and ranges, a failed or ignored policy log, retry
and conflict handling and a complete cash/expense/report sequence. Neither model catalog
contains the tools. The ledger path created no operational spend, turns or identity and the
new tests asserted zero fetches. The **inherited** general harness test made two public
`example.com` GETs in the first focused run; reran all 14 files with an external socket
block in the workbench only (eight attempts blocked, no external traffic). Both passed;
no signed service, provider, payment or real account used. Keep the block for the full run.

#### S4f verification

`--ledger` validates before dispatch and uses an existing local database without directory
migration, model startup or wallet selection. The existing-local database mode checks the
identity and schema on the same handle before initialization. Checked profile refusals,
custom paths, wrong databases, conflicting directories, command precedence, exact integer
syntax and persisted results. Successful calls print one JSON object. See DOCUMENTATION.md
for the isolated example. Hosted S4f, compiled acceptance and full script pending.

#### S4g verification and Step 4 closure

`27297a3` matched GitHub tree `ec9d18328ea3e8a0b5a38891432ed6ece8068c15` (281 files
and modes). All 76 direct subjects through S4f matched §10 and every push included this
file. Verified author, diff whitespace, protected paths and earlier migration bytes. No
schema edits after S4b. CI logs checked for every code push, including the repeated suite.

The unfiltered `bash scripts/colab/test.sh` on a clean isolated copy returned zero, as
did typecheck, build and tests individually. All seven new test files passed separate
strict compilation. Vitest JSON matched all 97 discovered files and 2283 assertions, no
failures, pending or skipped tests. A loopback RPC fixture handled 96 balance calls and
three unsupported block queries, with external socket guard enabled. After all checks the
external workbench helper failed to write its optional checksum cache on a read-only mount;
this was outside the test script and did not change the checkout or results.

21 compiled invocations in a disposable home with transport and subprocess guards checked
startup refusal, zero capital, persistence, duplicate and conflicting references, partial
settlement refusal, exact settlement, reserve and release, independent cash match and
mismatch, isolated business capital and bad inputs. The guide example produced 4400 cents
profit and cash, 400 reserved, 4000 available and 200 days. Integrity and foreign keys
passed. No wallet, turns, operational spend, inference costs or external calls in this
exercise. These are fixtures, not actual earnings. The operator records facts; autonomous
verification, money movement, survival integration and approvals are not part of Ledger v1.
Step 4 closed. Step 5 had not started at that checkpoint.

### Step 5 plan (session 14, 19.12.2026)

Start at `4a708ea`. All 281 files and modes matched GitHub, all 77 direct subjects
matched §10 in order, and each commit included this file. The acceptance condition in
`docs/PHASE1_AUDIT.md` §6 is useful operation at $0 without distress loops. See also
`docs/VISION.md` §§3.2, 3.3, 4.3 and 11. The existing local loop is the account-free
path. Its only candidate for work without a provider charge is an explicitly selected
loopback model. Neither a saved name, a key, a token price nor a credit balance proves
available free quota. No other free quota source exists yet.

| ID | Change and checks, in push order | Status |
|---|---|---|
| S5a | Audit the signals, signed fallback and operator boundary. Verify baseline and push this plan before implementation. | done: clean checkout and 147 focused tests. |
| S5b | Pure operating tiers in `src/survival/` with table tests for capacity, service failure, shortfall, runway boundaries and missing evidence. | done: 15 new tests; no runtime wiring yet. |
| S5c | Read the parent report internally and persist only a bounded, local-ID-scoped last observation. Test real ledger changes, book isolation, untrusted records and reopen. | done: 11 new ledger and storage cases. |
| S5d.1 | Distinguish HTTP 429 and safe Retry-After timing on the pinned local transport. Keep a single request and cover it on loopback. | done: 12 new transport cases. |
| S5d.2 | Activate the decision in the local cycle and driver. Test heartbeat readiness, waiting, success, recovery, pacing, rollback and cancellation. Update operating guides. | done: $0 turns, pauses, restart and time boundaries verified. |
| S5e | Show the last observation in both local status commands, never as a live probe. Test legacy, signed, uninitialized and local views. | done: historical label and compiled commands verified. |
| S5f.1 | Give the signed balance cache a shared five-minute freshness limit. Switch the planner first. Test timestamps, bad data, precedence and the existing planner callers. | done: shared reader and planner, six new tests. |
| S5f.2 | Use the same limit on signed loop fallback. No inline purchase from a cached reading or stale wallet value. Label cached context and test against signed doubles. | done: live-only inline eligibility and labeled fallback. |
| S5g | Verify the committed tree, clean full script, both CLIs, repeated $0 cycles, service recovery, history and actual hosted logs. Close only on evidence. | done: full local and hosted checks, recovery and history verified. |

**Operating contract before code**

- Separate the operating decision from process state and from the signed, credit-only
  routing matrix. The new decision never chooses a paid model, changes tools, moves money,
  sends distress or sets `dead`. Local mode ignores credit caches, credit variables,
  wallet data, old signed schedules and business balances. No switch to Conway on failure.
- An enabled, successful current or recent local heartbeat and working state are essential.
  No model means wait and tick without a turn. A configured, untested model permits the
  existing single bounded request, not a claim of availability. A committed local reply is
  evidence for that cycle only. A rate limit or failed cycle pauses model work for retry;
  do not log a response body, fabricate work, follow redirects or infer a permanent quota.
  Keep the interruptible one-minute tick. Respect longer valid Retry-After on rate limits
  across ticks and restart, without polling the provider during the cooldown.
- With working local capacity, use the reconciled `parent` snapshot only. No available
  cents and no uncovered shortfall means `bootstrap`, including on an empty ledger or
  fully earmarked cash. A shortfall, fewer than seven complete runway days, a positive
  balance with no usable estimate or an unreadable book means `conserve`. Seven or more
  estimated days means `normal`. Seven days is a first scheduling policy, not a forecast
  or spending authority. Use Step 4's exact calculation. Conserve leaves a two-minute gap
  after a turn instead of one; continue checking liveness during the gap. Report distinct
  reasons, not invented amounts. The server is operator-controlled; a loopback response
  cannot prove that the server itself has no costs.
- Keep the observation separate from `local_state`. Store only a closed reason/tier,
  observation time and any retry timing needed for pacing. Do not put the ledger, amounts,
  references or tier into model context. No additional catalog, provider discovery,
  credential, paid service, quota accounting or cross-provider failover (Step 6, needs D5).
  Limit meaningful state changes to completed work; cancellation must not invent success.
- Signed boundary (§7, K1): the loop and planner currently accept unbounded cached values.
  Use the SQLite write time in UTC; missing, unreadable, future or expired data is not a
  reading. Do not renew age on a fallback or treat cached debt as a live death decision.
  Preserve a fresh usable fallback for routing, distinguish it from live data and require
  fresh reads for inline top-up. Do not add a planner network call. Keep signed service
  limits, live thresholds and opt-ins; neither the operator ledger nor local observations
  can fund a signed request. This is not the Step 7 approvals implementation.

**Verification.** Each code push: strict source and separate affected test compilation,
both builds, focused Vitest, current docs and handoff. Use fresh homes, frozen dependencies,
loopback RPC/model fixtures and mocks. Inspect both test summaries on both CI Node versions;
D8/P1 still applies. Finish the step with unfiltered `bash scripts/colab/test.sh`, all
stage exits and JSON matched to discovery, compiled smoke tests and GitHub comparison.
No live account, chain, model, financial action, CI file, schema, lockfile, constitutional
or other proposal change. Record any plan revision here and push before acting on it.

Workbench: initial Node extraction could not restore archive ownership. A clean setup with
`TAR_OPTIONS=--no-same-owner` and `npm_config_shell_emulator=true` passed the frozen
`scripts/colab/setup.sh` (Node 22.24.0, pnpm 10.28.1, SQLite 3.49.2). Reuse only the
matching frozen install in disposable copies. External Node sockets blocked during checks.

#### S5b verification

`decideOperation` returns only a tier and reason. Verified zero available with and without
burn, one cent of shortfall, fractional daily burn, below/at/above one week and missing
or unquantifiable data. Free capacity cannot override a service failure. No runtime change
until S5d.2. See the new architecture note.

#### S5c verification

With a real v12 book, a fully reserved balance was `bootstrap` and another cent of
obligation was `conserve`. A business entry and stale signed data had no effect. Checked
seven days, an intervening hold, the 30-day edge, broken projection, write refusal,
reopen and malformed records. Only an allowlisted reason, observation time and optional
deadline are saved. Signed KV and the journal are unchanged by the adapter.

#### S5d.1 verification

An HTTP 429 now carries a typed error and, when usable, the future deadline. Tested seconds,
standard HTTP dates, past, malformed and out-of-range input. The wire test counted one
request per attempt; no redirect, extra probe or response content in the error. A 503 is
not a quota report. S5c hosted logs still to be checked. The driver has not changed yet.

#### S5d.2 verification

Four recorded turns across three simulated hours at zero on a loopback fixture. No signed
timer change, wake event, distress, funding message or top-up. Tested disabled and recent
heartbeat, no model, rollback and abort. A 429 with 180 seconds postponed the next request
through reopen and an intervening no-model tick. A 503 did not claim available capacity.
A constrained book skipped the middle request while keeping liveness, then recovered to
`normal`. Cooling ticks do not replace the last decision or extend the deadline. Repeated
identical waits or errors no longer produce a notice each minute. No signed-path switch.
The guides describe the new behavior. S5e adds the two status displays.

#### S5e verification

Both compiled status commands showed `not observed` after initialization. Tests cover a
stopped local process, malformed history, a stored rate limit and signed profile isolation.
Dropping the ledger view after recording a turn did not change historical status.

#### S5f.1 verification

Read the write timestamp and both amounts in one query. Tests include exactly five
minutes, one millisecond beyond, future writes, calendar rollover, malformed amounts,
missing schema, independent wallet fallback and live precedence. Cached labels are
independent. The signed loop still needs S5f.2.

#### S5f.2 verification

The loop uses `readCreditBalance` and the same five-minute cache as the planner. It does
not refresh failed credit reads or reuse process-wide amounts. A wallet failure leaves the
fresh credit amount usable and the wallet unknown. The EVM path checks the detailed read
status. Doubles covered expired high credit, fresh high, low and zero, cached debt, invalid
live numbers, wallet failure after a funded wake, and the existing live threshold with a
stubbed purchase. No real wallet or payment. Both wake prompts and the status block identify
cached readings. Startup and heartbeat purchase policy unchanged.

#### S5g verification and closure

At `8937a48`, all 288 tracked files and modes matched GitHub and all 85 direct subjects
matched §10 in order with a handoff in every commit. Clean tree, full Git object check,
diff check and protected-path comparison against `4a708ea` passed. No schema, dependency,
CI, constitution, attribution or proposal changes. The unfiltered script on a fresh copy
returned zero for typecheck, build and tests. The JSON matched all 101 discovered files
and all 2,345 assertions passed. The loopback RPC fixture saw 96 reads and three unsupported
block queries. The workbench guard denied 12 non-loopback socket attempts in the full suite.
All seven code pushes have both complete hosted summaries on each Node version in the table.

Separate compiled exercise: fresh home, disposable loopback server, stepped clock, seven
`--run` processes terminated with SIGTERM and exit zero. Checked both status commands after
each stop. No model, two $0 turns, HTTP 429, a restart with the same deadline and no new
request, HTTP 503 after the deadline, then successful recovery. Five requests, two note
tools offered each time, three persisted turns, no wallet file, RPC or blocked connections.
This tests the runtime contract, not a real model's usefulness or a provider's free quota.

Step 5 closed. At this checkpoint Step 6 awaited D5, now resolved below.

### Step 6 plan (session 15, 19.12.2026)

Start `698206b`, fast-forward refresh, 288 files and modes checked, 86 direct subjects
matched §10 with a handoff in every commit. D5 is settled in R19. No account or provider
quota has been verified. Do not add a live provider, collect credentials or run a signed
installation. See `docs/PHASE1_AUDIT.md` §§3.3, 6 and `docs/VISION.md` §§3.2, 3.3 and 11.

**What changes.** Today signed agent turns and summaries use a separate client. Planning
and workers use `ProviderRegistry` but the loop copies credentials into process variables,
limits in the file do not gate requests and the SDK can retry inside another retry loop.
Target one signed provider file and one registry/client for these callers. Keep the local
bootstrap independent: one pinned, credential-free loopback model or wait, two note tools,
no provider file, discovery, signed fallback or external switch. No live tests, credential
setup, dependency, schema, CI, approval, ledger, constitution or open proposal changes.

| ID | Push order and verification | Status |
|---|---|---|
| S6a | Record D5, audit both call paths and verify baseline. Push this plan first. | done: 264/264 baseline. |
| S6b | Per-provider request and token windows, reservation and settlement, persistent cooldowns. Test boundaries, overlap, restart and bad state. | done: eight quota tests; no runtime wiring yet. |
| S6c.1 | Validate provider inputs; keep explicit lists closed. Test file loading and overrides. | done: validation, custom routing entries and four new tests. |
| S6c.2 | Check eligibility; no placeholder remote keys or hidden SDK retries. Test selection. | done: eligibility and SDK options verified. |
| S6d.1 | Apply quota to each unified attempt, including retries, direct and streamed calls. Test with mocks. | done: five additional integration cases. |
| S6d.2 | Fail over on remote quota, honor Retry-After and bound transient failures. Test with mocks. | done: immediate 429 switch, structured codes, cooldown and safe errors. |
| S6e.1 | Preserve native Anthropic message and tool conversion in an adapter. Test fixture requests, replies and failures. | done: four native conversion tests. |
| S6e.2a | Add exact model dispatch through the unified client. Test shared limits, cancellation and model boundaries. | done: exact-match failover, cancellation, shared capacity and response metadata. |
| S6e.2b | Dispatch native messages with the same limits and retry policy. Test simulated cross-adapter failover. | done: four native transport and failover tests. |
| S6e.2c | Map the signed profile to descriptors and live model lookups. Test compatibility and isolation. | done: five isolated signed profile tests. |
| S6e.2d | Load signed targets through the provider registry. Test URLs, credentials, limits and caller boundaries. | done: six signed registry tests, including SDK requests intercepted by a fetch double. |
| S6f.1 | Retire duplicate signed dispatch. Test the compatibility API against the shared client. | done: five compatibility tests and 60 affected suites. |
| S6f.2a | Preserve tool IDs, budget before dispatch and attribute served requests. Test refusal and accounting. | done: provider attribution, timeout and budget refusal with strict types. |
| S6f.2b | Select models in the closed provider list and test cost bounds and tier gates. | done: custom selection, tier and provider-specific price checks. |
| S6f.3 | Wire one client through signed startup, loop, planner and workers. Remove environment writes. Test runtime sharing and local independence. | done: one runtime client, three new tests, local and signed caller checks. |
| S6g | Check simulated end-to-end failover, update operating guides and examples, run all checks and compare GitHub. Close only on evidence. | done: unfiltered, compiled, hosted and repository checks passed. |

**Contract.** Split a row into small pushes when needed. `inference-providers.json` in
active state is the sole provider list. Existing signed identity, model selection and
budget settings are not a second failover list. Missing file: preserve the explicitly
signed profile and its existing adapters, never infer new service access. A supplied list
must not silently fall back to defaults. Use provider-specific credentials only at the
intended endpoint. No secrets in examples, state, errors or logs. No aliasing a Conway
key as an OpenAI key. Keep router task/tier checks, cost tracking, emergency restrictions,
low-compute mode and model boundaries. Tier callers can switch models within the selected
tier; named agent calls stay on the requested model across eligible configured providers.
Pinned direct calls must not switch. No automatic expansion to unlisted accounts.

Reserve before each attempt, per provider across models, with UTC minute and optional
day caps. Count requests even on failure. Estimate input plus bounded output for admission,
reconcile usable reported usage, retain a reservation if unknown. Store only counters,
windows and cooldowns in scoped KV in the signed runtime. Do not mistake estimates, keys,
low cost or quotas for an entitlement or spending authority. Skip exhausted providers,
avoid retrying a 429 in place and honor longer server waits. Keep bounded transient retry
and circuit protection; do not fail over authentication or bad requests. Update old retry
expectations deliberately and retain coverage of the retry budget with transient errors.

**Checks.** Frozen workbench, isolated homes, synthetic providers and loopback fixtures.
Strict source and changed-test checks, both builds, focused Vitest and docs with each code
push. Check both hosted summaries on both Node versions (D8). Finish with the unfiltered
script, JSON versus discovery, compiled smoke checks, tree, history and protected paths.
Record and push any plan change first.

#### S6b verification

With SQLite and an in-memory double: overlapping holds, late and repeated settlements,
minute and day rollover, reported overages, zero caps, refused writes, corrupt state and
clock rollback. A second client saw the original deadline. No runtime wiring yet.

#### S6c.1 verification

S6b CI verified. Split S6c into file validation and runtime eligibility. Missing files
retain the compatibility catalog. Invalid JSON and malformed provider lists now fail
closed; the two old tests expecting defaults were changed to assert rejection. Checked
custom endpoint and quota parsing, duplicates and built-in credential isolation in the
file loader. The old loop override remains until the runtime integration.

#### S6c.2 verification

SDK constructor doubles verified single-attempt settings, redirect refusal and no
ambient organization or project headers. Missing keys yielded no remote candidates;
explicit local selection used no environment key. Direct model resolution also checks
the emergency stop. Existing mock callers now declare synthetic availability.

#### S6d.1 verification

Split local admission from remote quota handling. Tested concurrent callers, day limits,
different tiers, direct calls, a transient retry, successful settlement and streams without
usage. A quota skip cannot trip the circuit breaker. Client-local until signed startup
supplies the shared SQLite store. Remote 429 policy is next.

#### S6d.2 verification

Verified S6c.2 CI. A mocked 429 triggered exactly one primary attempt and one fallback.
Checked a 180-second deadline across calls to other models, provider recovery, all full,
quota code vs. billing refusal, 401 and text containing 429. Changed old 429 retry and
raw error expectations; bounded 5xx retries and circuit-breaker tests remain in place.

#### S6e.1 verification

Checked S6d.1 hosted results. Four pure adapter tests cover message order, system
separation, tool IDs, cached input usage, empty messages and invalid tools. No SDK,
dependency, endpoint or account added; the old signed client now imports this conversion.

#### S6e.2a verification

S6d.2 and S6e.1 CI verified. Tested exact-model selection by priority after a 429,
quota shared with tier callers, absent models, the emergency stop and cancellation
before and during an attempt. No signed caller has switched over yet.

#### S6e.2b verification

S6e.2a CI verified. Simulated native replies, tools and cached tokens, a shared
request cap and a native 429 followed by one compatible call. Verified distinct
headers, endpoint pinning and refusal on missing key or 401. No network or real keys.

#### S6e.2c verification

S6e.2b CI verified. Isolated profile adapter tests cover direct vs. proxy,
remote URLs and loopback IPv6, disabled models and live changes to an Ollama
row. No implicit account discovery. Wiring follows in S6e.2d and S6f.

#### S6e.2d verification

Simulation through the frozen SDK verified raw proxy vs. direct bearer auth, model
output keys and caps, dynamic Ollama hints, discovery suppression, empty and invalid
lists and shared tier limits. Neither ambient URL overrides nor saved keys are copied
to the environment. Runtime still uses the old loop until S6f.

#### S6f.1 verification

S6e.2d CI verified. Compatibility tests exercised the existing API, ceilings,
malformed tool replies and cancellation. One mock 429 held off both a subsequent
summary and a planner call on the same client. Runtime instance sharing is S6f.3.

#### S6f.2a verification

S6f.1 CI verified. The old router test expected tool results to turn into text;
it now checks preservation of both IDs for the adapter. Tested actual provider ID in
SQLite, timeout and budget refusal with no cost rows. No spending or ledger changes.

#### S6f.2b verification

Verified empty lists, tool support, missing prices, custom model choice and a
higher-priced backup. A zero price cannot reopen dead or restricted tasks. Rates
use the catalog conversion (USD per million times ten to hundredths of cents per
thousand). These remain estimates, not account verification. Runtime wiring next.

#### S6f.3 verification

A simulated runtime test passed one request through the router, a 429 and a
same-model fallback, then exercised planner and worker calls. A fresh instance on
the same SQLite handle saw the existing cooldown and day cap. No environment bridge,
reload during a wake, implicit fallback on bad lists, or discovery with a list. The
standalone injected loop retains its state-directory seam. Local runtime unchanged.

#### S6g verification and closure

Code at `25ac1cc`. Unfiltered `scripts/colab/test.sh` on frozen Node 22.24.0 and
pnpm 10.28.1: source and all 12 changed test files strict-checked, both builds passed,
2411/2411 in exactly 109 discovered files, no pending or skipped tests. The wrapper,
typecheck, build and test exit statuses were zero. Isolated HOME, loopback RPC fixture,
offline guard blocked 12 connections. Hosted run 50513372315: both summaries on
both Node versions confirmed, no timeout. All 14 Step 6 code pushes have hosted rows.

The compiled client used the two `.invalid` entries in DOCUMENTATION.md and a fetch
double. Missing scoped keys: no dispatch. One 429, one same-model fallback and the
second provider recorded in SQLite. Closed and reopened the file database. Worker at
179999 ms used the second provider; a tier call at 180000 ms used the first. The
compiled local cycle with no model and malformed signed provider JSON paused for
service unavailability without a provider call or quota row. No live service, account,
real key, signed installation or financial action. No free allowance verified.

Compared all 301 GitHub files and modes at the code tip, 101 direct subjects in §10
and handoff coverage. Diff from `698206b` confined to inference, runtime wiring,
shared types, affected tests and guides. No change to local runtime, CI, dependencies,
schema, constitution, attribution, approvals or ledger. This final push is docs only.
Step 6 closed. Step 7 requires a separate go-ahead and a plan pushed before code.

