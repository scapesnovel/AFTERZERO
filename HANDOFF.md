# HANDOFF — AFTERZERO (fork of Conway-Research/automaton)

> **Living document. Updated with every change, without exception.**
> It is the single source of truth for resuming this project in a new assistant session.
> If this file and memory disagree, this file wins. If this file and the code disagree, the code
> wins and this file is corrected in the next commit.

| | |
|---|---|
| Project | **AFTERZERO** |
| Repository | `https://github.com/scapesnovel/AFTERZERO` (private, single branch `main`) |
| Owner | wisdom sifa (makey) |
| Last updated | 13.12.2026 11:05 UTC, session 2 |
| Delivery | Direct commits pushed to `main` (delta zips retired on 13.12.2026, see §1 and §2) |
| Current phase / step | Phase 1, Step 0 (baseline), then Step 3 (K1) and Step 1 (rename) |
| Where to continue | §5 "Session 2 work plan": the first row that is not `done` |

---

## 0. Resuming in a new session (read this first)

**User:** nothing to upload. Say what to work on, or just "continue".

**Assistant, before doing anything else:**
1. Get the current code: clone `https://github.com/scapesnovel/AFTERZERO.git`, or run
   `git pull --ff-only` in an existing clone.
2. Read this file completely, then `docs/VISION.md` and `docs/PHASE1_AUDIT.md` as needed.
3. Run `git log --oneline -20` and compare it with §10. If they disagree, the repo wins: correct
   this file first.
4. Prepare the toolchain with `bash scripts/colab/setup.sh` (Node 22, pnpm 10.28.1, frozen
   install). Despite the folder name it works on any Linux machine.
5. Continue from the work plan in §5 and from §9. Do not redo completed work, and do not change
   agreed rules.

---

## 1. Golden rules (non-negotiable)

1. **HANDOFF.md is updated with every change.** A commit that changes status, results, decisions
   or next actions carries the handoff edit in the same commit. This is the golden rule.
2. **Plan first.** Before any code is changed, the plan for the work is written into §5 and
   pushed. Work then follows the plan. A change of plan is written here before it is acted on.
3. **Small commits, pushed immediately.** One logical change per commit, pushed to `main` straight
   away, so an interruption loses at most the change in progress. Pushed commits are never
   rewritten (no force-push, no amend). A bad commit is followed by a fix commit.
4. **`main` stays healthy.** Every code commit is typechecked and has its affected tests run on
   the assistant's workbench before it is pushed. The full suite runs at the end of each plan
   step. A result is only reported as passing when it was actually observed.
5. **Stick to the goals.** `docs/VISION.md` defines the goals and `docs/PHASE1_AUDIT.md` §6 the
   order of work. Anything outside the current plan step is written down as a proposal, not done.
6. **The GitHub repo is the source of truth.** The assistant's workbench is temporary.
7. **Professional standard throughout** (see §3).

Rules 2 and 3 were set by the user on 13.12.2026, together with direct pushes to `main`. They
replace the delta-zip delivery of session 1 (decisions R1, R2, R4, R7, R8 and R9 in §6).

---

## 2. Workflow

```
plan in §5 -> one small change -> typecheck + affected tests -> update HANDOFF.md -> commit -> push to main -> next
```

- **Where the work happens:** a cloud Linux workbench with internet access that holds a clone of
  the repo. It uses the same scripts as the Colab bench (`scripts/colab/setup.sh`,
  `scripts/colab/test.sh`). The GitHub token is added to requests outside the workbench, so it is
  never in the clone, in the shell environment or in any file.
- **Commits:** authored as `scapesnovel <scapesnovel@gmail.com>`, Conventional Commits, one logical
  change each.
- **CI:** `.github/workflows/ci.yml` runs on every push. A run currently takes about 8.5 minutes
  per Node version (§7, K2), so a commit that changes only documentation carries `[skip ci]` in
  its message. Code commits always run CI.
- **Workflow files:** the user listed the token's permissions as Actions, Contents and Pull
  requests (read and write). GitHub's separate "Workflows" permission was not listed, so files
  under `.github/workflows/` are not changed unless the user agrees to it first.
- **Debugging:** done directly on the workbench. Diagnostic scripts worth keeping go in
  `scripts/debug/`.
- **Colab** stays available as an independent check (`docs/COLAB_TESTING.md`). It is no longer the
  only test environment.
- **Retired:** delta zips, the `AFTERZERO-V1/` wrapper folder and per-delta push lines.
  `.deltas/`, `scripts/dev/make_delta.py` and `scripts/colab/apply_delta.sh` stay in the repo as
  history and are no longer used.

---

## 3. Engineering standards

- **Language:** TypeScript strict, ESM, `.js` import suffixes (match existing style). Avoid `any` in
  new code; justify it in a comment where unavoidable.
- **Tests:** every new module ships with vitest tests. Existing tests must keep passing, or each
  regression is explained here and fixed in a following commit.
- **Schema changes:** only through new numbered migrations in `src/state/schema.ts`. Existing
  migrations are never edited.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
- **Secrets:** never in code, commits, reports or this file.
- **Attribution:** keep upstream `LICENSE` (MIT, Conway Research) and add a `NOTICE` file.
- **Compliance:** follow provider terms (no multi-account quota farming). Approval gates for
  financial, legal, credential and personal-data actions, per `docs/VISION.md` §11.
- **Documentation:** behaviour changes update the relevant docs in the same commit.
- **Honesty:** record only results actually observed. Unverified items are marked unverified.

---

## 4. Project overview

- **Goal:** fork Conway-Research/automaton into AFTERZERO, an autonomous, self-sustaining digital
  venture system that can start from $0 (full vision: `docs/VISION.md`).
- **Upstream baseline:** `automaton-main.zip` supplied by the user, package version 0.2.1, 213 files,
  sha256 `224209e3d919e4713a6487a9d82752342fec03e2b2ec1a566154ba31d259b113`. The exact upstream
  commit is unknown (the zip had no `.git`).
- **Stack:** TypeScript / Node ≥ 20 / pnpm 10.28.1 / SQLite (better-sqlite3) / vitest.
- **Size:** ~39k lines of source, ~28k lines of tests (~1,500 test cases).
- **Docs:** `docs/VISION.md` (goals; on 13.12.2026 the user re-sent the original goals document
  and it is byte-identical to this file), `docs/PHASE1_AUDIT.md` (codebase audit and Phase 1 plan),
  `docs/COLAB_TESTING.md` (Colab test bench; its delivery part is historical), upstream
  `ARCHITECTURE.md` (partly out of date).

---

## 5. Status

### Phase 1 plan (details in `docs/PHASE1_AUDIT.md` §6)

| # | Step | Status |
|---|---|---|
| 0 | Test bench, handoff, delivery layout, baseline test run | Bench and handoff in the repo. **Baseline run in progress (A2)** |
| 1 | Fork setup: rename to AFTERZERO, `NOTICE`, README | Planned for this session (C1–C5), after Step 3 |
| 2 | Conway-optional bootstrap (`backend: local \| conway`) | Not started (depends on D3 and D4) |
| 3 | Fix the dead-state sentinel bug (§7, K1) | Planned for this session (B1–B3) |
| 4 | Ledger v1 (double-entry, entities, runway) | Not started |
| 5 | Survival model based on runway and free quota | Not started |
| 6 | Unify inference on provider-registry; quota tracking and failover | Not started (needs D5) |
| 7 | Human approval gates | Not started |
| 8 | Tool gating by enabled backends | Not started |
| 9 | Snapshot/restore for temporary environments | Not started |
| 10 | Docs and tests update | Ongoing |

### Session 2 work plan

Each row is one small change, or a few commits where noted. Every commit is pushed as soon as it
is made, and it updates the Status column of its row. Status values: `todo`, `in progress`, `done`.

Step 3 comes before Step 1 because the K1 fix is small and isolated, while the rename touches
many files. The baseline comes first so that later failures can be told apart from failures
that were already there.

| ID | Plan step | Change | Status |
|---|---|---|---|
| A1 | 0 | Record the new workflow (direct pushes, plan first, small commits), correct the repo facts from session 1, and write this plan | done |
| A2 | 0 | Baseline on the workbench: typecheck, build and the full test suite on the unmodified code; results in "Test status" below | in progress |
| A3 | 0 | Find out why the CI test steps run into their time limits (K2). Fix it if the cause is in the test setup and the fix changes no runtime behaviour; otherwise write it up as a proposal | todo |
| B1 | 3 | K1: record the exact failure path and the chosen design in §7 before touching code | todo |
| B2 | 3 | K1: make "balance unknown" an explicit state. `getFinancialState()` stops returning the `-1` sentinel, and an unknown balance can never resolve to the `dead` tier. Unit tests included | todo |
| B3 | 3 | K1: apply the same rule wherever else the balance is read (`heartbeat/tick-context.ts`, `survival/monitor.ts`, `orchestration/planner-context.ts`, the wake-up prompt), each with a regression test | todo |
| C1 | 1 | `NOTICE` file crediting Conway Research; `LICENSE` unchanged | todo |
| C2 | 1 | Package and CLI renamed to `afterzero` (`package.json`, `packages/cli`, `--help` and `--version` output) | todo |
| C3 | 1 | Config directory `~/.afterzero/`, with a one-time automatic migration from `~/.automaton/` | todo |
| C4 | 1 | Environment prefix `AFTERZERO_`; the old `AUTOMATON_` names keep working as fallbacks | todo |
| C5 | 1 | README rewritten for AFTERZERO; naming updated in `DOCUMENTATION.md` and `ARCHITECTURE.md` | todo |
| C6 | 0, 1, 3 | Full suite on the result; record it below; close Steps 0, 1 and 3 in the table above | todo |

**Scope of Step 1.** It is exactly what D7 and the audit list: package name, CLI name, config
directory, environment prefix, `NOTICE` and README. It does not rename internal identifiers such
as `AutomatonConfig` and `AutomatonDatabase`, the word "automaton" in the prompts and in
`constitution.md`, or the `src/conway/` modules. The first two are not user-facing names, and
renaming them would touch about 400 places and make later upstream merges harder. `src/conway/`
moves behind a backend adapter in Step 2.

**After this plan:** Step 2 (Conway-optional bootstrap). It needs D3 and D4 (§6).

### Test status

| Run | Commit | Typecheck | Build | Tests | Notes |
|---|---|---|---|---|---|
| Baseline, workbench | `505fc7c` (no runtime code changes since upstream) | pending | pending | pending | Run in progress (A2). Records which upstream tests already fail before any change |
| GitHub Actions CI | `43ef803`, `505fc7c` | pass | not run by CI | **not proven** | Both runs are green, but see K2: the test steps ended at their time limits and the workflow reports that as a pass |

---

## 6. Decisions

### Made
| ID | Decision | Date | Status |
|---|---|---|---|
| R1 | Colab is the test environment | 10.12.2026 | Superseded by R13 |
| R2 | Delivery is delta zips of changed files only | 10.12.2026 | Superseded by R10 |
| R3 | HANDOFF.md is updated in every delta (golden rule) | 10.12.2026 | In force, now per commit |
| R4 | Debugging is done with scripts the user runs on Colab | 10.12.2026 | Superseded by R13 |
| R5 | The user creates a new GitHub repo; first commit = unmodified upstream | 10.12.2026 | Done |
| R6 | **D1 answered:** project name **AFTERZERO**; repo folder / GitHub repo **AFTERZERO-V1** | 10.12.2026 | Name in force. The repo was created as `AFTERZERO` (R15) |
| R7 | Delta zips use the wrapper folder `AFTERZERO-V1/` and are extracted next to the repo folder | 10.12.2026 | Superseded by R10 |
| R8 | Every delta ships with exact push commands | 10.12.2026 | Superseded by R10 |
| R9 | Push commands are a single `&&`-joined line for one copy-paste | 10.12.2026 | Superseded by R10 |
| R10 | The assistant is connected to the repo and pushes straight to `main` (user's rule) | 13.12.2026 | In force |
| R11 | Work starts by documenting the plan in this file (user's rule) | 13.12.2026 | In force |
| R12 | Every small change is pushed, so an interruption does not lose the work (user's rule) | 13.12.2026 | In force |
| R13 | Tests and debugging run on the assistant's workbench; Colab stays as an optional independent check. Follows from R10. Proposed to the user on 13.12.2026, no objection | 13.12.2026 | In force |
| R14 | Commits are authored as `scapesnovel <scapesnovel@gmail.com>`, matching the existing history. Proposed to the user on 13.12.2026, no objection | 13.12.2026 | In force |
| R15 | **D6 answered:** the repo is `https://github.com/scapesnovel/AFTERZERO` | 13.12.2026 | In force |
| R16 | **D7:** naming applied as recommended (package `afterzero`, CLI `afterzero`, config dir `~/.afterzero/` with auto-migration from `~/.automaton/`, env prefix `AFTERZERO_`). Asked again on 13.12.2026; the user's answer was to pick up from where we are, with no objection | 13.12.2026 | In force |

### Open (needed from the user)
| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| D2 | Production runtime once tests pass (own PC / VPS / scheduled CI) | Decide before Step 9 | Step 9 |
| D3 | Crypto wallets/USDC: optional plugin or remove | Optional plugin, off by default | Step 2 |
| D4 | Conway: optional backend or remove | Optional backend (easier upstream merges) | Step 2 |
| D5 | Inference available now (Ollama? which API keys, incl. free tiers?) | — | Step 6 |

---

## 7. Technical knowledge base

### Conway coupling (from the audit)
- `src/index.ts` exits without a Conway API key. It also registers with Conway, attempts a USDC
  top-up and connects to `social.conway.tech` at startup.
- Hardcoded Conway URLs in `config.ts`, `types.ts`, `identity/provision.ts`, `conway/client.ts`,
  `setup/wizard.ts`.
- Survival tier = `getSurvivalTier(creditsCents)` (`conway/credits.ts`); thresholds in
  `types.ts → SURVIVAL_THRESHOLDS`.
- Non-test files importing `conway/*`: `agent/loop.ts`, `heartbeat/tasks.ts`,
  `heartbeat/tick-context.ts`, `identity/provision.ts`, `index.ts`, `social/client.ts`,
  `survival/funding.ts`, `survival/monitor.ts`.
- Local mode already exists: an empty `sandboxId` makes `ConwayClient` exec and file operations run
  locally (`conway/client.ts`).

### Two inference stacks (to be unified, Step 6)
- Main loop: `src/conway/inference.ts` (Conway / OpenAI / Anthropic / Ollama via model-name
  heuristics plus the registry provider field).
- Orchestration: `src/inference/inference-client.ts` + `provider-registry.ts`, config at
  `~/.automaton/inference-providers.json`. Built in `agent/loop.ts` around lines 150–175; it
  falls back to pointing "openai" at Conway.

### Gotchas
- Upstream CI wraps `pnpm test` in `timeout 300` because vitest can hang after completing (K2).
- `ARCHITECTURE.md` is partly out of date (no provider-registry, orchestration, harnesses or Solana).
- `packages/cli` depends on the root package through the workspace (`@conway/automaton`), so the
  package rename (C2) has to change both `package.json` files and the lockfile together.
- A stray `package-lock.json` (name `automaton`, version 0.1.0) sits next to `pnpm-lock.yaml`.
  pnpm ignores it. Left alone for now.

### Corrections to the session 1 records (checked against the repo on 13.12.2026)
- The GitHub repo is `AFTERZERO`, not `AFTERZERO-V1`.
- Deltas 001, 002 and 003 are in the repo as **one** commit, `505fc7c`, under the delta-001
  message. §10 lists three commit messages because that is what was planned.
- The first commit, `43ef803`, has the message "Initial AFTERZERO commit", not the planned
  `chore: import upstream Conway-Research/automaton v0.2.1`.

### Known issues
| ID | Issue | Location | Planned fix |
|---|---|---|---|
| K1 | A failed balance fetch with no cached value returns `creditsCents: -1`, which `getSurvivalTier` maps to `dead` (the comment says the opposite). Details below | `src/agent/loop.ts → getFinancialState()` | B1–B3 |
| K2 | CI is green without a completed test run. In both CI runs so far, on Node 20 and on Node 22, "Run tests" ended at exactly 300 s and "Run security tests" at exactly 180 s. Those are the `timeout` limits in `ci.yml`, and the workflow turns the timeout exit code into a pass. Whether the tests finish and then hang, or never finish in time, is not known yet | `.github/workflows/ci.yml`, vitest setup | A3 |

**K1 as found in the code at `505fc7c`** (line numbers approximate):
- `getFinancialState()` uses the cached `last_known_balance` when the credits lookup fails. With
  no cached value it returns `creditsCents: -1` and `usdcBalance: -1`.
- `getSurvivalTier(-1)` (`src/conway/credits.ts`) returns `dead`.
- The main loop already has one guard that session 1 did not record: where it sets the agent
  state (`loop.ts` ~434) it treats `creditsCents === -1` as "API unreachable", switches to
  low-compute mode and does not set the state to `dead`.
- Still wrong: the inference routing call (`loop.ts` ~599) computes
  `getSurvivalTier(financial.creditsCents)` again and passes `dead` to the router, and the
  wake-up prompt is given `-1` as the balance.
- Other places treat an unknown balance differently: `heartbeat/tick-context.ts` falls back to 0
  (tier `critical`), while `survival/monitor.ts` and `orchestration/planner-context.ts` work
  from the raw number.
- No test covers this path.

---

## 8. Repository additions by this fork

| Path | Purpose | Added in |
|---|---|---|
| `HANDOFF.md` | This file | Session 1 (deltas 001–003), updated in every commit since |
| `docs/VISION.md` | Project vision (the user's AUTOMATON document) | Delta 001 |
| `docs/PHASE1_AUDIT.md` | Codebase audit and Phase 1 plan | Delta 001 |
| `docs/COLAB_TESTING.md` | Colab test bench procedure (delivery part is historical) | Deltas 001–003 |
| `scripts/colab/*` | Setup, test runner, report summarizer, notebook; `apply_delta.sh` is unused | Deltas 001, 002 |
| `scripts/dev/make_delta.py` | Delta packaging. Unused since 13.12.2026 | Deltas 001–003 |
| `scripts/debug/README.md` | Rules for diagnostic scripts | Delta 001 |
| `.deltas/` | Delta manifests 001–003. History only | Deltas 001–003 |
| `.gitignore` | Added `colab-reports/`, `__pycache__/` | Delta 001 |

---

## 9. Next actions

**Assistant**
1. Work through the session 2 plan in §5 in order, starting at the first row that is not `done`.
2. If the baseline (A2) shows failures, diagnose them before changing any behaviour.
3. When the plan is complete, write the plan for Step 2 here before starting it.

**User**
1. D3 and D4 before Step 2 starts. The recommendations in §6 keep both Conway and the wallets as
   optional parts that are off by default, and remove nothing.
2. D5 before Step 6, D2 before Step 9.
3. Optional: give the token GitHub's "Workflows" permission if changes to the CI workflow are
   wanted (see K2).

---

## 10. Change log

### Commits pushed directly to `main` (from session 2)

`git log` is the authority for hashes and times. This table links each commit to its plan row.

| Date | Plan ID | Commit message | Checked before push |
|---|---|---|---|
| 13.12.2026 | A1 | `docs(handoff): record direct-push workflow and session 2 plan [skip ci]` | Docs only |

### Session 1 delta log (historical)

All three deltas reached the repo in the single commit `505fc7c` (see §7, corrections).

| Delta | Date | Summary | Planned commit message | Test result |
|---|---|---|---|---|
| 001 | 10.12.2026 | Colab test bench, living handoff, vision and audit docs, delta tooling. No runtime code changes. | `chore(dev): add Colab test bench, living handoff and Phase 1 docs` | Never run on its own |
| 002 | 10.12.2026 | AFTERZERO-V1 wrapper layout, auto-generated push commands, wrapper-aware `apply_delta.sh`, notebook and docs updated. No runtime code changes. | `chore(dev): adopt AFTERZERO-V1 delivery layout and per-delta push commands` | Never run on its own |
| 003 | 10.12.2026 | Push commands become a single `&&`-joined line (tool, docs, handoff). No runtime code changes. | `chore(dev): generate single-line push commands` | Never run on its own |

The per-delta push lines that used to be listed here are retired with the delta workflow. They
remain in the git history of this file (`git show 505fc7c:HANDOFF.md`).

---

## 11. Session log

| Session | Date | Work done |
|---|---|---|
| 1 | 10.12.2026 | Reviewed upstream repo; wrote Phase 1 audit; agreed workflow rules; delivered delta-001; name decided (AFTERZERO); delivered delta-002 (wrapper layout, push commands); delivered delta-003 (single-line push commands) |
| 2 | 13.12.2026 | Assistant connected to the repo with direct push to `main`. Read the repo and checked it against this file (corrections in §7). Workflow changed to plan first and small pushed commits (R10–R16). Wrote the session 2 plan (§5). Work continues row by row in §5 |
