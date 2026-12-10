# HANDOFF — AFTERZERO (fork of Conway-Research/automaton)

> **Living document. Updated in every delta, without exception.**
> It is the single source of truth for resuming this project in a new assistant session.
> If this file and memory disagree, this file wins. If this file and the code disagree, the code
> wins and this file is corrected in the next delta.

| | |
|---|---|
| Project | **AFTERZERO** (repo folder / GitHub repo: `AFTERZERO-V1`) |
| Owner | wisdom sifa (makey) |
| Last updated | 10.12.2026 11:30 (Europe/Berlin), session 1 |
| Latest delta | **delta-003** (`joined-push-commands`) |
| Current phase / step | Phase 1, Step 0 (test bench + baseline) |
| Next delta | delta-004 |

---

## 0. Resuming in a new session (read this first)

**User uploads, at the start of every new session:**
1. `HANDOFF.md` (this file, latest version from the repo).
2. A full zip of the current repo (GitHub, then Code, then Download ZIP). Note: GitHub wraps it in
   `AFTERZERO-V1-main/`.
3. The latest `colab-reports/REPORT-latest.md`, if a test run happened since the last delta.

**Assistant, before doing anything else:**
1. Read this file completely, then `docs/VISION.md`, `docs/PHASE1_AUDIT.md` and
   `docs/COLAB_TESTING.md` as needed.
2. Unpack the repo zip and create the change-tracking baseline:
   `python3 scripts/dev/make_delta.py snapshot <repo-dir> <state-dir>/snapshot-<latest-delta-id>.json`
3. Check that the latest `.deltas/delta-NNN.txt` in the repo matches "Latest delta" above. If not,
   ask the user which deltas were applied and pushed.
4. Continue from **§9 Next actions**. Do not redo completed work, and do not change agreed rules.

---

## 1. Golden rules (non-negotiable)

1. **HANDOFF.md is updated in every delta.** No delta ships without an updated handoff: status,
   decisions, test results, next actions, push commands and the delta log. This is the golden rule.
2. **Deltas contain only added or modified files**, never the full repo.
   - Name: `delta-NNN-<kebab-slug>.zip` (NNN zero-padded, sequential, never reused).
   - **Wrapper folder:** every zip contains a single top-level folder `AFTERZERO-V1/` (from
     delta-002 on). "Extract here" in the folder that **contains** `AFTERZERO-V1` merges and
     overwrites in place. (Only delta-001 has no wrapper.)
   - Every delta has a manifest `.deltas/delta-NNN.txt`: header with the commit message, then
     `A <path>` (added), `M <path>` (modified), `D <path>` (to delete).
3. **Every delta comes with ONE copy-paste push line**: commands joined with `&&`, run from the
   folder that contains `AFTERZERO-V1` (`cd AFTERZERO-V1 && [git rm ...] && git add -A && git commit
   -m "..." && git push`). Given in the chat and recorded in §10. `&&` works in Git Bash, macOS/Linux
   terminals and PowerShell 7+. In Windows PowerShell 5.1, replace `&&` with `;`.
4. **Colab is the test environment.** The assistant has no internet and cannot install, build or
   test. A test is only reported as passing when a Colab report shows it.
5. **Debugging is done with scripts.** When something needs investigating, the assistant ships
   diagnostic scripts in `scripts/debug/` (rules in `scripts/debug/README.md`). The user runs them on
   Colab and sends back the output, and work continues from there.
6. **The GitHub repo is the source of truth.** The assistant's workspace is temporary.
7. **Professional standard throughout** (see §3).

---

## 2. Delta workflow

```
Assistant: implement -> update HANDOFF.md -> build delta zip (AFTERZERO-V1/ wrapper) + manifest + push commands
User:      "Extract here" next to AFTERZERO-V1 -> run push commands -> Colab test bench -> send REPORT-latest.md
Assistant: record results in HANDOFF.md -> fix or proceed -> next delta
```

- One plan step per delta (or a few small related ones), so failures are easy to trace.
- If a delta fails tests, the next delta is a fix delta. Pushed commits are never rewritten.
- Full procedure: `docs/COLAB_TESTING.md`. Notebook: `scripts/colab/colab_test_bench.ipynb`.
- Assistant-side packaging:
  `python3 scripts/dev/make_delta.py delta <tree> <prev-snapshot> <NNN> <slug> <out-dir> "<commit msg>"`.
  It writes the zip, the manifest, a `.push.txt` with the git commands, and the next snapshot.

---

## 3. Engineering standards

- **Language:** TypeScript strict, ESM, `.js` import suffixes (match existing style). Avoid `any` in
  new code; justify it in a comment where unavoidable.
- **Tests:** every new module ships with vitest tests. Existing tests must keep passing, or each
  regression is explained here and fixed in a following delta.
- **Schema changes:** only through new numbered migrations in `src/state/schema.ts`. Existing
  migrations are never edited.
- **Commits:** Conventional Commits (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`).
- **Secrets:** never in code, zips, reports or this file. Colab secrets or local env only.
- **Attribution:** keep upstream `LICENSE` (MIT, Conway Research) and add a `NOTICE` file.
- **Compliance:** follow provider terms (no multi-account quota farming). Approval gates for
  financial, legal, credential and personal-data actions, per `docs/VISION.md` §11.
- **Documentation:** behaviour changes update the relevant docs in the same delta.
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
- **Docs:** `docs/VISION.md` (goals), `docs/PHASE1_AUDIT.md` (codebase audit and Phase 1 plan),
  `docs/COLAB_TESTING.md` (delivery and test procedure), upstream `ARCHITECTURE.md` (partly out of
  date).

---

## 5. Status

### Phase 1 plan (details in `docs/PHASE1_AUDIT.md` §6)

| # | Step | Status |
|---|---|---|
| 0 | Colab test bench, handoff, delivery layout, baseline test run | **Deltas 001–003 delivered. Baseline run pending** |
| 1 | Fork setup: rename to AFTERZERO, `NOTICE`, README | Ready (D1 answered); planned for delta-004 after the baseline |
| 2 | Conway-optional bootstrap (`backend: local \| conway`) | Not started (depends on D4) |
| 3 | Fix the dead-state sentinel bug (§7, K1) | Planned for delta-004 |
| 4 | Ledger v1 (double-entry, entities, runway) | Not started |
| 5 | Survival model based on runway and free quota | Not started |
| 6 | Unify inference on provider-registry; quota tracking and failover | Not started (needs D5) |
| 7 | Human approval gates | Not started |
| 8 | Tool gating by enabled backends | Not started |
| 9 | Snapshot/restore for temporary environments | Not started |
| 10 | Docs and tests update | Ongoing |

### Test status

| Run | Delta | Typecheck | Build | Tests | Notes |
|---|---|---|---|---|---|
| Baseline | 003 (no runtime code changes since upstream) | pending | pending | pending | Records which upstream tests already fail before any change |

---

## 6. Decisions

### Made
| ID | Decision | Date |
|---|---|---|
| R1 | Colab is the test environment | 10.12.2026 |
| R2 | Delivery is delta zips of changed files only | 10.12.2026 |
| R3 | HANDOFF.md is updated in every delta (golden rule) | 10.12.2026 |
| R4 | Debugging is done with scripts the user runs on Colab | 10.12.2026 |
| R5 | The user creates a new GitHub repo; first commit = unmodified upstream | 10.12.2026 |
| R6 | **D1 answered:** project name **AFTERZERO**; repo folder / GitHub repo **AFTERZERO-V1** | 10.12.2026 |
| R7 | Delta zips use the wrapper folder `AFTERZERO-V1/` and are extracted next to the repo folder | 10.12.2026 |
| R8 | Every delta ships with exact push commands | 10.12.2026 |
| R9 | Push commands are a single `&&`-joined line for one copy-paste | 10.12.2026 |

### Open (needed from the user)
| ID | Question | Recommendation | Blocks |
|---|---|---|---|
| D2 | Production runtime once tests pass (own PC / VPS / scheduled CI). Colab is test-only. | Decide before Step 9 | Step 9 |
| D3 | Crypto wallets/USDC: optional plugin or remove | Optional plugin, off by default | Step 2 |
| D4 | Conway: optional backend or remove | Optional backend (easier upstream merges) | Step 2 |
| D5 | Inference available now (Ollama? which API keys, incl. free tiers?) | — | Step 6 |
| D6 | GitHub repo URL (for the notebook and this file) | — | — |
| D7 | Step 1 naming details | package `afterzero`, CLI `afterzero`, config dir `~/.afterzero/` (auto-migrate from `~/.automaton/`), env prefix `AFTERZERO_`. Applied in delta-004 unless the user objects. | Step 1 |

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
- Upstream CI wraps `pnpm test` in `timeout 300` because vitest can hang after completing.
- `ARCHITECTURE.md` is partly out of date (no provider-registry, orchestration, harnesses or Solana).
- delta-001 has no wrapper folder (it is extracted inside the repo). All later deltas use
  `AFTERZERO-V1/`. `apply_delta.sh` (delta-002 version) handles both.
- delta-002 itself must be applied by "Extract here" (or in Colab cell 2 *after* cell 1 pulled a
  repo that already contains delta-002). The delta-001 version of `apply_delta.sh` does not
  understand wrapper folders. Verified in the assistant workspace on 10.12.2026.

### Known issues
| ID | Issue | Location | Planned fix |
|---|---|---|---|
| K1 | A failed balance fetch with no cache returns `creditsCents: -1`, which `getSurvivalTier` maps to `dead` (the comment says the opposite) | `src/agent/loop.ts → getFinancialState()` | delta-004 |

---

## 8. Repository additions by this fork

| Path | Purpose | Delta |
|---|---|---|
| `HANDOFF.md` | This file | 001, 002, 003 |
| `docs/VISION.md` | Project vision (from the user's AUTOMATON document) | 001 |
| `docs/PHASE1_AUDIT.md` | Codebase audit and Phase 1 plan | 001 |
| `docs/COLAB_TESTING.md` | Delivery and test procedure | 001, 002, 003 |
| `scripts/colab/*` | Setup, test runner, report summarizer, delta applier, notebook | 001, 002 |
| `scripts/dev/make_delta.py` | Delta packaging (snapshot, diff, wrapper zip, one-line push command) | 001, 002, 003 |
| `scripts/debug/README.md` | Rules for diagnostic scripts | 001 |
| `.deltas/` | Delta manifests | 001, 002, 003 |
| `.gitignore` | Added `colab-reports/`, `__pycache__/` | 001 |

---

## 9. Next actions

**User**
1. One-time repo setup (`docs/COLAB_TESTING.md` → "One-time repository setup"): unpack the original
   `automaton-main.zip`, rename the folder to `AFTERZERO-V1`, create an empty GitHub repo
   `AFTERZERO-V1`, then commit and push the unmodified upstream code.
2. Apply delta-001, delta-002 and delta-003 in order, each followed by its push line (§10).
3. In Colab, open `scripts/colab/colab_test_bench.ipynb`, set `REPO_URL`, and run cells 1, 3, 4 and 5
   (full suite).
4. Send `REPORT-latest.md` and answers to D2–D7.

**Assistant (next session or turn)**
1. Record the baseline test results in §5.
2. If the baseline has failures: diagnose (add debug scripts if needed) before changing behaviour.
3. Delta-004: Step 1 (rename to AFTERZERO per D7, `NOTICE`, README) + Step 3 (K1 fix with
   regression tests).

---

## 10. Delta log and push commands

| Delta | Date | Summary | Commit message | Test result |
|---|---|---|---|---|
| 001 | 10.12.2026 | Colab test bench, living handoff, vision and audit docs, delta tooling. No runtime code changes. | `chore(dev): add Colab test bench, living handoff and Phase 1 docs` | Pending (baseline) |
| 002 | 10.12.2026 | AFTERZERO-V1 wrapper layout, auto-generated push commands, wrapper-aware `apply_delta.sh`, notebook and docs updated. No runtime code changes. | `chore(dev): adopt AFTERZERO-V1 delivery layout and per-delta push commands` | Pending (baseline) |
| 003 | 10.12.2026 | Push commands become a single `&&`-joined line (tool, docs, handoff). No runtime code changes. | `chore(dev): generate single-line push commands` | Pending (baseline) |

### Push commands (one line each)

**Initial import** (inside the freshly renamed `AFTERZERO-V1` folder, before any delta):
```bash
git init -b main && git add -A && git commit -m "chore: import upstream Conway-Research/automaton v0.2.1" && git remote add origin https://github.com/<your-github-user>/AFTERZERO-V1.git && git push -u origin main
```

**delta-001** (exception: no wrapper; extract **inside** `AFTERZERO-V1`, run from inside it):
```bash
git add -A && git commit -m "chore(dev): add Colab test bench, living handoff and Phase 1 docs" && git push
```

**delta-002** ("Extract here" in the folder that **contains** `AFTERZERO-V1`, run from there):
```bash
cd AFTERZERO-V1 && git add -A && git commit -m "chore(dev): adopt AFTERZERO-V1 delivery layout and per-delta push commands" && git push
```

**delta-003** ("Extract here" in the folder that **contains** `AFTERZERO-V1`, run from there):
```bash
cd AFTERZERO-V1 && git add -A && git commit -m "chore(dev): generate single-line push commands" && git push
```

---

## 11. Session log

| Session | Date | Work done |
|---|---|---|
| 1 | 10.12.2026 | Reviewed upstream repo; wrote Phase 1 audit; agreed workflow rules; delivered delta-001; name decided (AFTERZERO); delivered delta-002 (wrapper layout, push commands); delivered delta-003 (single-line push commands) |
