# Automaton Fork — Phase 1 Codebase Audit & Plan

Source reviewed: `automaton-main.zip` (Conway-Research/automaton, v0.2.1, MIT license)
Prepared for: wisdom sifa (makey) · 10.12.2026

---

## 1. Snapshot

| Item | Finding |
|---|---|
| Language / runtime | TypeScript (strict, ESM), Node ≥ 20, pnpm workspace |
| Size | ~39,000 lines of source, ~28,000 lines of tests (~1,500 test cases, vitest) |
| Storage | SQLite (`better-sqlite3`, WAL), ~30 tables, migration runner |
| Key deps | `openai`, `viem` (EVM), `@solana/web3.js`, `siwe`, `simple-git`, `cron-parser` |
| License | MIT, so forking and commercial use are allowed. Keep `LICENSE` and the copyright notice. |
| Docs | `ARCHITECTURE.md` is partly out of date. It doesn't cover `inference/provider-registry.ts`, `ollama/`, `orchestration/`, agent harnesses or Solana wallets. |

**Verdict:** this is a solid base. Most of the Phase 1 infrastructure you described already exists. The main job is **separating it from Conway**: today the runtime assumes Conway credits are its only source of money and existence.

---

## 2. What already matches your vision (keep)

| Your vision section | Existing module | Status |
|---|---|---|
| 3.3 Adaptive resources / 7.1 Multi-model | `inference/router.ts`, `inference/provider-registry.ts` (OpenAI, Groq, Together, local), `ollama/discover.ts`, `inference/budget.ts` | Strong base. Needs unifying (see 3.3). |
| 3.3 Survive restarts | `state/` SQLite, `git/state-versioning.ts`, `scripts/backup-restore.sh`, cached balances | Good |
| 3.5 Work execution | `agent/loop.ts` (ReAct), `orchestration/` (planner, task graph, local workers), coding/general harnesses | Good, and more advanced than the README says |
| 4.2 Spending discipline | `agent/policy-rules/financial.ts`, `agent/spend-tracker.ts`, `TreasuryPolicy` | Good guardrails. The accounting model is too thin (see 3.4). |
| 7.2 Persistent memory | `memory/` with 5 tiers (working, episodic, semantic, procedural, relationship) plus retrieval/compression | Strong |
| 7.3 Learning from evidence | Procedural memory success/failure counters, `soul/reflection.ts` | Partial |
| 8 Controlled self-improvement | `self-mod/` (audit log, protected paths, rate limits), git versioning | Good base |
| 10 Security | Policy engine (6 rule groups), injection defense (8 checks), path protection, command safety, authority hierarchy | Strong. Keep it all. |
| 11 Oversight | Creator authority level, audit trails, `policy_decisions` table | Partial: no human-approval queue yet |
| Scheduling | `heartbeat/` durable cron scheduler with leases and wake events | Good |

---

## 3. Conway coupling: what blocks zero-capital operation

### 3.1 Hard startup blockers
- `src/index.ts`: the process **exits if there is no Conway API key** (`"No API key found. Run: automaton --provision"`).
- Startup also registers with Conway, attempts a USDC→credits top-up and connects to `social.conway.tech`.
- Hardcoded URLs: `api.conway.tech`, `inference.conway.tech`, `social.conway.tech`, `app.conway.tech` (in `config.ts`, `types.ts`, `identity/provision.ts`, `conway/client.ts`, `setup/wizard.ts`).

### 3.2 Survival logic depends only on Conway credits
- `getSurvivalTier(creditsCents)` in `conway/credits.ts` uses only the Conway credit balance (thresholds in `types.ts`: high > $5, normal > $0.50, low_compute > $0.10).
- With $0 and only free providers, the agent would be stuck in `critical` permanently. It also gets nagged to buy credits and spams distress signals.
- **Bug:** in `agent/loop.ts → getFinancialState()`, a failed balance call with no cache returns `creditsCents: -1`, which `getSurvivalTier` maps to **`dead`**. The comment says "conservative non-zero sentinel", but the code does the opposite. If there is no Conway account, this path runs every time.

### 3.3 Two separate inference stacks
- Main loop: `conway/inference.ts` (Conway proxy / OpenAI / Anthropic / Ollama, chosen by model-name heuristics).
- Orchestration/planner: `inference/inference-client.ts` + `provider-registry.ts`. Reads `~/.automaton/inference-providers.json` and falls back to pointing "openai" at Conway.
- Consequence: two places to configure providers, two cost-tracking paths and inconsistent failover.

### 3.4 Finance model is a balance check, not accounting
- The `transactions` table only has type, amount, balance_after and description. There are no accounts, no per-business entity, no commitments, no reserves and no revenue categories.
- `spend_tracking` only covers outflows (transfer, x402, inference, other).
- There is no concept of runway (days left at the current burn rate).

### 3.5 Tools and subsystems tied to Conway
- `agent/tools.ts` (88 Conway references): sandbox create/delete, port exposure, domains/DNS, credits top-up/transfer, model listing.
- Local mode already exists: with an empty `sandboxId`, exec and file operations run locally. This is the path we build on.
- `replication/` assumes Conway sandboxes plus a funded child wallet.
- `registry/` (ERC-8004 on Base) and `social/` (Conway relay) are optional but switched on by default.

### 3.6 Files that import `conway/*` (non-test)
`agent/loop.ts`, `heartbeat/tasks.ts`, `heartbeat/tick-context.ts`, `identity/provision.ts`, `index.ts`, `social/client.ts`, `survival/funding.ts`, `survival/monitor.ts`. There are 74 references to the `ConwayClient` interface in total.

---

## 4. Module decisions

| Module | Decision | Notes |
|---|---|---|
| `agent/` loop, policy, injection defense | **Keep**, then modify | Loop gets finance state from the new Ledger. Add an approval rule. |
| `agent/tools.ts` | **Modify** | Group tools by backend. Conway tools load only when the Conway backend is on. |
| `conway/` | **Move behind adapter** | Becomes `backends/conway/`, one optional backend. Keep `http-client.ts` (generic retry/circuit breaker) in a shared location. |
| `inference/` | **Keep as the single stack** | Merge `conway/inference.ts` behaviour (Anthropic format, Ollama) into the provider registry. Add free-tier quota tracking. |
| `ollama/` | **Keep** | Core of the "$0 local" path |
| `memory/`, `soul/`, `skills/`, `observability/`, `heartbeat/`, `git/`, `state/` | **Keep** | Small changes only (new heartbeat tasks, new tables) |
| `survival/` | **Rewrite core** | Tiers based on ledger runway plus free-quota availability, not credits |
| `identity/` (wallets, SIWE) | **Make optional** | Default identity becomes a local keypair/UUID. Crypto wallet becomes an opt-in plugin. |
| `registry/` (ERC-8004), `social/` | **Disable by default** | Keep code. Revisit in Phase 5. |
| `replication/` | **Repurpose later** | Lineage and lifecycle state machine become the basis of `ventures/` (Phase 4–5). Freeze for now. |
| `self-mod/upstream.ts` | **Keep** | Lets us cherry-pick future upstream fixes |
| `setup/` wizard | **Modify** | Ask for backend (local / Conway), providers and keys. No wallet required. |

---

## 5. New modules to add

```
src/
  backends/
    types.ts            ComputeBackend interface (exec, files, ports) + FinanceSource interface
    local/              Local machine backend (wraps existing local exec)
    conway/             Existing Conway client, moved here, optional
  ledger/
    ledger.ts           Double-entry ledger: accounts, entries, entities (parent + businesses)
    runway.ts           Burn rate, runway, reserves, committed spend
    reports.ts          P&L / cash position per entity
  resources/
    catalog.ts          Registry of free / low-cost resources (inference, hosting, DB), quotas, expiry
    quota-tracker.ts    Per-provider usage vs. limits, reset windows
  approvals/
    queue.ts            Pending human approvals (DB-backed)
    policy-rule.ts      "requires_approval" rule plugged into the policy engine
  ventures/             (Phase 4+) built on replication lifecycle and lineage code
```

---

## 6. Phase 1 work plan (in order)

Each step should leave the project building and the tests passing.

| # | Step | Acceptance criteria |
|---|---|---|
| 1 | **Fork setup:** rename package and CLI, add `NOTICE` crediting Conway Research, update README | Builds. `--help` shows the new name. MIT notice kept. |
| 2 | **Conway-optional bootstrap:** add config `backend: "local" \| "conway"`; skip API key requirement, registration, top-up and social relay in local mode | `--run` starts with zero accounts and zero money |
| 3 | **Fix the dead-state sentinel bug**, plus separate "balance unknown" from "balance zero" | Failed balance lookup never yields `dead` |
| 4 | **Ledger v1** (schema migration): accounts, ledger entries, entities, commitments, reserves; tools `record_income`, `record_expense`, `financial_report` | Ledger reconciles; runway computed; tests added |
| 5 | **New survival model:** tier = f(runway, free-quota availability, essential services up). The $0 + free providers case becomes a valid `bootstrap` tier. | Agent runs at $0 without distress loops |
| 6 | **Unify inference** on `provider-registry`; add OpenAI-compatible provider entries configured by the user; per-provider quota tracking and failover on 429/quota errors | One config file; failover tested with mocks |
| 7 | **Approval gates:** `approvals` table, policy rule, CLI `approve` / `deny` / `pending`; covers the Section 11 list (payments, contracts, credentials, legal, hiring, personal data, security changes) | Gated tool calls pause until approved |
| 8 | **Tool gating:** Conway, registry, replication and social tools hidden unless enabled | Local agent's tool list contains only usable tools |
| 9 | **Persistence for temporary environments:** snapshot/restore command (DB + state repo) for scheduled runs (e.g. CI runners) | Kill-and-resume test passes |
| 10 | **Docs and tests:** update ARCHITECTURE.md; tests for every new module | CI green |

The free-tier resource catalog is filled with providers you actually have accounts for. Quotas and terms change often, so each entry is checked when we add it. Nothing is hardcoded as permanently free.

---

## 7. Decisions needed before coding

1. **Project name.** Used for the package, CLI command and config directory (default `~/.automaton/`).
2. **First runtime environment.** Your own PC (OS, RAM, GPU for Ollama?), a free/cheap VPS, or scheduled CI runs.
3. **Crypto.** Keep wallets/USDC as an optional plugin (recommended) or remove them entirely.
4. **Conway.** Keep as an optional backend (recommended: also keeps upstream merges easier) or remove it.
5. **Inference access today.** Which keys or local models you have now (e.g. Ollama installed, any API keys). Free tiers count.

---

## 8. Working constraints

> Superseded on 13.12.2026. The assistant now has a workbench with internet access, runs the build
> and the tests itself and pushes commits straight to `main` (`HANDOFF.md` §1 and §2). The text
> below is kept as written in session 1.

- My workspace has no internet, so I can't run `pnpm install`, the TypeScript build or the test suite here. I write and change code and tests. You run `pnpm install && pnpm typecheck && pnpm test` locally and send me any errors.
- Changes come back as a zip of the modified repo plus a change list, one plan step (or a few small ones) at a time, so each step can be built and tested before the next.
