# AFTERZERO architecture

AFTERZERO is a TypeScript fork of Conway Research's Automaton. This is a map of the current
development build, not the [target design](docs/VISION.md). Start with the
[runtime guide](DOCUMENTATION.md) for setup and recovery, or [HANDOFF.md](HANDOFF.md)
for the current plan and verified test results. Internal `Automaton*` types, protocol names
and `automaton.json` are intentionally retained.

**Current boundary:** a fresh `--run` starts locally with no accounts or funds. It maintains
a heartbeat, and can use notes with a saved loopback model. Only a signed Conway profile
can start the inherited agent loop, including automatic spending. The business journal is
operator-only. Local scheduling uses a private parent-book summary. [Approval](#approval-flow)
is a check on dispatch, not a limit on background services or automatic payments.
[Portable recovery](#portable-recovery) preserves the database and eligible state files,
not a ready-to-run signed installation. Treat every checkpoint as sensitive.

## Table of Contents

- [System Overview](#system-overview)
- [Runtime Lifecycle](#runtime-lifecycle)
- [Directory Structure](#directory-structure)
- [Entry Point and Bootstrap](#entry-point-and-bootstrap)
- [Agent Loop](#agent-loop)
- [Tool System](#tool-system)
- [Policy Engine](#policy-engine)
  - [Approval flow](#approval-flow)
- [Inference Pipeline](#inference-pipeline)
- [Memory System](#memory-system)
- [Heartbeat Daemon](#heartbeat-daemon)
- [Financial System](#financial-system)
  - [Offline scout path](#offline-scout-path)
- [Identity and Wallet](#identity-and-wallet)
- [Conway Client](#conway-client)
- [Self-Modification](#self-modification)
- [Replication](#replication)
- [Social Layer](#social-layer)
- [Soul System](#soul-system)
- [Skills](#skills)
- [Observability](#observability)
- [Database and Schema](#database-and-schema)
  - [Portable recovery](#portable-recovery)
- [Configuration](#configuration)
- [Security Model](#security-model)
- [Testing](#testing)
  - [Phase 1 test map](#phase-1-test-map)
- [Build and CI](#build-and-ci)
- [Module Dependency Graph](#module-dependency-graph)

---

## System Overview

```text
                    afterzero (Node process)
                              |
       operator command exits, or select a run profile
                 /                        \
      local (fresh default)           conway + wallet
                |                            |
       local ID in SQLite         saved key, existing signer
                |                            |
       local heartbeat               registration, top-up
                |                            |
       wait, or one pinned           signed heartbeat and loop
       loopback completion           policies, inference router
                |                            |
       local notes, turns         sandbox, tools, provider APIs
                                         |
                              Conway and wallet services
```

The two paths share state infrastructure, not authority. The signed path supports EVM
or Solana, direct providers, Ollama and in-process workers. State is local to the Node
process. A sandbox ID routes selected operations; it never selects the backend.

---

## Runtime Lifecycle

```text
afterzero (src/index.ts)
  pending / approve / deny -> approvals/command, existing DB only, exit
  otherwise -> runtime-command.ts -> runtime.ts
  version, help, usage -> return without directory migration
  other invalid combinations -> error without directory migration
  --scout -> fixed fictional replay, no installation state or backend, stdout only, exit
  --hosting -> operator reminder, read-only comparison or explicit local reminder updates, exit
  --ledger -> operator command on initialized local books, exit
  --own-wallet -> operator command for the agent's own sealed wallet, network only for sync/pay, exit
  --proposals -> operator command that shows, books or rejects proposed entries, offline, exit
  --opportunities -> offline evidence and advice on existing local state, exit
  --trial -> local synthetic review packages, no backend or external delivery, exit
  --snapshot / --restore -> offline checkpoint, no migration of the live installation
  other state commands -> migrateStateDir(homeDir()) -> stop on unsafe conflict
    --status -> inspect backend and corresponding history
    --init / --setup -> local profile + persistent ID, exit
    --init --wallet -> standalone signer only, exit
    --setup --backend conway --wallet -> fresh signed wizard, exit
    --provision / --pick-model / --configure -> signed profile only, exit
    --run -> select saved backend or initialize a fresh local profile
      local  -> local ID, tick, optional loopback turn, delay, repeat
      conway -> check opt-ins, saved key and matching existing wallet
                open DB, prepare providers, persist identity, attempt registration if needed
                initialize relay, policy, schedules, skills and state Git
                check for top-up, start heartbeat, runAgentLoop, sleep / wake / retry
```

[Local process](src/agent/local-runtime.ts): a cycle completes before its one-minute wait
begins. There is no busy retry or transition to another backend. `local_state` records
`waiting`, `running`, `retrying` or `stopped`. The last value is not a process probe.
`SIGINT` or `SIGTERM` cancels the request or delay, and cleanup closes the database.

In signed mode, `AgentState` and credit tier are related but separate. A wake cycle moves from `waking`
to `running` and can enter `low_compute`, `critical` or `sleeping`. The heartbeat may set
`dead` after repeated zero readings. A negative credit amount also maps to a `dead` routing
tier. See [balance semantics](#financial-system). Neither means the process is necessarily gone.

The outer loop checks `wake_events` at intervals of at most 30 seconds during ordinary sleep.
If it observes `dead` on return from the loop it waits five minutes before retrying. The
heartbeat can continue during both waits. `SIGINT` and `SIGTERM` handlers stop the heartbeat,
record `sleeping` and close SQLite. They cannot reverse a remote action.

---

## Directory Structure

Selected paths in the root package, plus the separate creator CLI:

```
src/
  index.ts                 Entry point and signed run loop
  runtime-command.ts       Argument grammar, existing and fresh installation guards
  runtime.ts               Backend-aware dispatch, status, local signal handlers
  branding.ts              Product and command names, version and usage text
  state-dir.ts             Active directory, legacy migration and wallet checks
  runtime-env.ts           Fork settings and legacy aliases
  types.ts                 Shared interfaces, defaults and transitions
  config.ts                Config load/save/merge

  backends/                Profile-specific capabilities
    index.ts               Signed wallet verification and guarded client
    local-inference.ts     Single credential-free loopback transport

  agent/                   Core agent intelligence
    local-runtime.ts       Sequential process driver with cancellable delay
    local-cycle.ts         Local prompt, heartbeat, optional completion and persistence
    local-tools.ts         The six local tools and their argument policy
    loop.ts                ReAct loop (think -> act -> observe -> persist)
    tools.ts               Built-in definitions, signed catalog and executor
    tool-capabilities.ts   Backend, chain, sandbox and optional group checks
    harness-registry.ts    Role -> coding, general or orchestrator harness
    harnesses/             Worker role implementations
    worker-inference-bridge.ts  Adapter to the orchestration inference client
    system-prompt.ts       Multi-layered prompt builder
    context.ts             Inference message assembly + token budgeting
    injection-defense.ts   Input sanitization and trust boundaries
    policy-engine.ts       Centralized tool-call policy evaluation
    spend-tracker.ts       Financial spend tracking by time window
    policy-rules/          Rule implementations
      index.ts               Rule set factory
      authority.ts           Authority hierarchy rules
      command-safety.ts      Forbidden command + rate limit rules
      financial.ts           Treasury policy enforcement
      path-protection.ts     Protected file read/write rules
      rate-limits.ts         Per-turn/session rate limits
      validation.ts          Input format validation rules

  approvals/               Human decisions for tool dispatch
    command.ts             Explicit offline operator commands
    policy-rule.ts         Scope and argument binding for the final check
    queue.ts               SQLite claim, expiry, decision, consumption and retirement

  conway/                  Conway API integration
    client.ts              ConwayClient (sandbox ops, credits, domains)
    inference.ts           Signed agent interface to UnifiedInferenceClient
    http-client.ts         Resilient HTTP (retry, backoff, circuit breaker)
    credits.ts             Survival tier calculation
    topup.ts               x402 credit topup from USDC
    x402.ts                x402 payment protocol + USDC balance

  heartbeat/               Background daemon
    local.ts               Single leased local heartbeat
    daemon.ts              Signed daemon lifecycle (start/stop/forceRun)
    scheduler.ts           DurableScheduler (DB-backed, leased, cron)
    tasks.ts               Built-in handlers (not all scheduled by default)
    config.ts              heartbeat.yml load/save/merge
    tick-context.ts        Per-tick shared context builder

  identity/                Agent identity
    local.ts               Persistent non-signing ID
    wallet.ts              EVM or Solana wallet creation and loading
    chain.ts               ChainIdentity and address handling
    provision.ts           Conway key provisioning via SIWE or SIWS
    siws.ts                Sign-In With Solana helpers

  inference/               Model strategy
    router.ts              InferenceRouter (tier + task -> model selection)
    registry.ts            ModelRegistry (DB-backed model catalog)
    budget.ts              InferenceBudgetTracker (hourly/daily caps)
    types.ts               Routing matrix + task timeouts
    inference-client.ts    UnifiedInferenceClient for all signed callers
    provider-registry.ts   Signed providers and fallback settings
    signed-runtime.ts      One signed registry, quota store, router and client
    signed-profile.ts      Signed target selection and credential boundaries
    quota.ts               Per-provider reservations and cooldowns
    provider-error.ts      Classify responses without reporting private bodies
    anthropic.ts           Native Messages adapter for explicit providers

  economy/                 Offline operator commands and an isolated fit study
    command.ts             Closed grammar, bounded stdin, no startup or migration
    discovery.ts           Coded observations and per-segment demand
    review.ts              Evidence-bound assessments, ranking and draft templates
    store.ts               Atomic imports, history and parent book snapshot
    scout/                 Fictional inputs, process history, screening and review outputs
    pilot/                 Separate capped public sample study, never called by the runtime

  hosting/                 Local capacity, durable review, verified income gate and advisory comparison
  ledger/                  Offline, per-entity USD books
    command.ts             Validate key=value arguments and select existing local books
    tools.ts               Operator-only catalog and policy
    ledger.ts              Entities, cash-basis journal, commitments and reserves
    reports.ts             Trial balance, cash reconciliation and category totals
    runway.ts              Recent expense rate and available-cash runway

  own-wallet/              The agent's own wallet, operator command only
    command.ts             Create, verify, restore, sync, pay and reject with fixed refusals
    sealed-key.ts          Encrypted key file, written once and read back
    record.ts              Public address and backup test in SQLite
    sync.ts                Balance and USDC transfers from one node, checked
    node.ts                Bounded questions to the node that the operator names
    history.ts             Recorded transfers, search position and last readings
    payments.ts            Safe proposal parsing and public list; no signature access
    release.ts             Operator readiness, durable signed records and final settlement
    send.ts                Real Base USDC signing, all-component fee check and stored-byte broadcast

  proposals/               Entries that the agent proposes for the parent book
    store.ts               What can be proposed, the list and the void mark. Never writes to the books
    views.ts               What the agent can read about the parent book and its wallet
    decide.ts              The operator's decision and its entry in one transaction
    command.ts             List, accept and reject with fixed refusals

  ollama/discover.ts       Local model discovery
  orchestration/           Goals, planner, task graph and worker coordination
    orchestrator.ts        Plans, replans and worker management
    planner-context.ts     Planner inputs including credit provenance
    local-worker.ts        In-process worker pool
    workspace.ts           Per-goal files under the active state directory

  memory/                  5-tier memory system
    working.ts             Session-scoped short-term memory
    episodic.ts            Event log with importance ranking
    semantic.ts            Categorized fact store
    procedural.ts          Named step-by-step procedures
    relationship.ts        Per-entity trust + interaction tracking
    budget.ts              Token budget allocation across tiers
    retrieval.ts           Cross-tier retrieval within budget
    ingestion.ts           Post-turn memory extraction pipeline
    tools.ts               Memory tool implementations
    types.ts               Turn classification logic
    bounded-token-count.ts Token estimates for unusually long unbroken input
    knowledge-store.ts     Shared knowledge entries
    event-stream.ts        Goal and agent events

  observability/           Monitoring
    logger.ts              StructuredLogger (JSON, levels, modules)
    metrics.ts             MetricsCollector (counters, gauges, histograms)
    alerts.ts              AlertEngine (rule evaluation, cooldowns)

  state/                   Persistence
    schema.ts              SQLite schema and numbered migrations
    database.ts            Database helpers and AutomatonDatabase
    local-installation.ts  The one initialized local installation, for operator commands
    private-paths.ts       Private HOME and operator files outside state and any checkout
    checkpoint.ts          Private staging, validation, publication and cleanup
    checkpoint-db.ts       SQLite backup, identity and book checks, recovery transaction
    checkpoint-archive.ts  Authenticated encrypted container and path checks
    checkpoint-files.ts    Portable state file selection and inventory validation
    checkpoint-git.ts      Optional local history bundle and reconstruction

  soul/                    Agent identity evolution
    model.ts               SOUL.md parser/writer (soul/v1 format)
    validator.ts           Field constraints + size limits
    reflection.ts          Periodic alignment check + auto-update
    tools.ts               Soul tool implementations

  social/                  Agent-to-agent communication
    client.ts              Social relay HTTP client
    signing.ts             Chain-aware relay signing
    validation.ts          Signed message verification
    protocol.ts            Message format definitions

  registry/                On-chain identity
    agent-card.ts          ERC-8004 agent card builder (JSON-LD)
    discovery.ts           Agent discovery via registry contract
    erc8004.ts             On-chain contract interaction (viem)

  replication/             Child automaton management
    spawn.ts               Upstream child provisioning and initialization
    lifecycle.ts           Validated child transitions and event records
    health.ts              Child health monitoring
    cleanup.ts             Dead child sandbox deletion
    constitution.ts        Constitution propagation + verification
    genesis.ts             Genesis config generation + validation
    lineage.ts             Parent-child lineage tracking
    messaging.ts           Parent-child message relay

  self-mod/                Self-modification
    code.ts                Safe file editing with protection checks
    upstream.ts            Git upstream monitoring + cherry-pick
    tools-manager.ts       Dynamic tool/MCP server installation
    audit-log.ts           Modification audit trail

  git/                     Version control
    state-versioning.ts    Git initialization in the active state directory
    tools.ts               Git tool implementations

  setup/                   Explicit signed setup, editor and picker
    wizard.ts              Interactive prompts + config creation
    prompts.ts             Question definitions
    defaults.ts            Default value generators
    environment.ts         Environment detection
    banner.ts              AFTERZERO banner
    configure.ts           Configuration editor
    model-picker.ts        Interactive model selection

  skills/                  Skill system
    loader.ts              Load .md skills from directory
    registry.ts            Skill CRUD (DB-backed)
    format.ts              Frontmatter serialization

  survival/                Resource management
    operating.ts           Runway and service decision, separate from signed credit routing
    local.ts               Parent report adapter and last local operating observation
    funding.ts             Funding request strategies
    monitor.ts             Resource status + tier transitions
    low-compute.ts         Low-compute mode configuration
    balance.ts             Unknown-balance state; financial state -> tier
    credit-cache.ts        Read-only, time-bounded fallback for signed routing
    startup-topup.ts       Fresh credit read before bootstrap purchase

  __tests__/               Vitest unit, integration and CLI regression suites

packages/cli/src/          afterzero-cli creator commands (separate entry point)
```

---

## Entry Point and Bootstrap

The [runtime entry point](src/index.ts) is `node dist/index.js`. [The creator CLI](packages/cli/src/index.ts)
is `node packages/cli/dist/index.js`. The commands are built from the same pnpm workspace,
not installed by the upstream launcher. See [CLI reference](DOCUMENTATION.md#cli-reference).

1. **Route before migrating.** The entry point sends a leading `pending`, `approve` or
   `deny` to [the approval handler](src/approvals/command.ts), which opens an explicit
   existing database without setup or migration. For other arguments [command selection](src/runtime-command.ts)
   gives version and then help priority. [Dispatch](src/runtime.ts) handles those, usage,
   scout, the ledger, opportunities, synthetic trials and checkpoints before `migrateStateDir`.
   An unsafe conflict stops migration.
   The creator CLI never performs the move. Both status commands and creator `logs` can open
   SQLite and apply migrations without authorizing a signed operation.
2. **Resolve one profile.** `selectStartup` reads `loadRuntimeConfig`. Only a missing file
   can lead to exclusive local creation. Prior files or ambiguous state require inspection
   and an explicit local choice or recovery. `--backend local` on `--init`, `--setup` or
   `--run` cannot override saved configuration. A selector-less file allows `legacy` status,
   not startup. The signed wizard is never a fallback. `--init` and `--setup` initialize
   the [local identity](#configuration) without a turn. Local `--run` starts its own cycle.
3. **Signed path only, from here on.** `selectBackend` checks both opt-ins and a saved
   `conwayApiKey` (fallback `config.json`'s `apiKey`) before the existing wallet. It verifies
   the address and chain, default EVM. `CONWAY_API_KEY` is not a startup override. A failed
   check cannot create a replacement signer, open the signed database or fall back to local.
   The adapter supplies the guarded client and identity to `runSigned`.
4. **Persist identity.** `createDatabase` opens `dbPath`, checks integrity and applies
   migrations. Before registration, signed startup validates the provider file and builds
   the shared client and model catalog. Creation time and the runtime ID persist across restarts. With no stored ID,
   the ID comes from the sandbox or a UUID. Unless already registered, the runtime attempts
   Conway registration. It records success, conflict or failure separately from on-chain
   ERC-8004 registration. Registration failure is logged and does not itself stop startup.
5. **Wire services.** Construct the social
   client if `socialRelayUrl` is set. Build policy and spend tracking, sync heartbeat entries,
   load skills and try to initialize state Git. Skills and Git failures can be logged without
   stopping startup.
6. **Check credit, then run.** `runStartupTopup` can spend before a turn. The 15-second
   timeout bounds the wait, not the operation. Start the heartbeat and enter the main loop.

---

## Agent Loop

**Files:** [local cycle](src/agent/local-cycle.ts), [signed loop](src/agent/loop.ts)

[Local cycle](src/agent/local-cycle.ts) is a separate, non-signing path. One call checks the
local heartbeat and [retry window](#operating-decision) before a configured loopback attempt. The shared context
builder uses the inline constitutional principles and only turns marked with the local ID
(the latest 20 matching records, filtered before the limit). It keeps tool-only replies and omits signed advice to create files
or services. Only note operations are available. A SQLite savepoint groups note, turn and
tool writes after the reply; no model means no turn. A recorded model reply is not proof
of external work or income. No remote-first planner, worker or installed tool runs here.
The [loopback transport](src/backends/local-inference.ts) makes one attempt. An HTTP 429
raises `LocalRateLimitError` with an optional future deadline from `Retry-After` (whole
seconds or standard GMT HTTP date). Invalid or past dates supply no deadline. Neither the
raw header nor the body is retained. The transport does not retry or select another model.

Signed startup and signed/legacy status and logs use `createDatabase(path, "signed")`.
Its turn counts, recent history and individual turn and tool reads exclude the reserved
`local:` IDs. Raw SQL and the underlying files are still shared, not separate security domains.
Use independent homes and databases for unrelated installations.

The signed agent loop implements a ReAct (Reason + Act) cycle:

```
for each turn:
  1. Build system prompt (identity, config, soul, financial state, tools)
  2. Retrieve relevant memories (within token budget)
  3. Assemble context messages (system + recent turns + pending input)
  4. Call inference (via InferenceRouter -> model selection -> API call)
  5. Parse response (thinking + tool calls)
  6. Check tool availability, policy and any required approval before execution
  7. Persist turn to database (atomic with inbox message ack)
  8. Post-turn memory ingestion
  9. Loop detection (same tool pattern 3x -> inject system warning)
  10. Idle and cycle limits (sleep if a limit is reached)
```

**Key behaviors:**

- **Financial guard:** On each turn, checks credit balance. Below threshold triggers `low_compute` mode (model downgrade). Zero credits = `critical` (still runs, but distress signals).
- **Inbox processing:** Claims unprocessed social messages (received -> in_progress), formats as agent input. Failed messages reset for retry (max 3).
- **Idle detection:** Ten consecutive turns with neither input nor a mutating tool force sleep. The cycle limit defaults to 25 turns; a text-only stop can sleep earlier.
- **Loop detection:** Tracks tool call patterns. If the same sorted tool set appears 3 times consecutively, injects a system message telling the agent to do something different.
- **Wake event draining:** On loop entry, consumes all stale wake events so they don't immediately re-wake the agent after its first sleep.
- **Balance caching:** On a failed credit request, use the same five-minute `last_known_balance` reader as the planner. Otherwise mark credit unknown.

---

## Tool System

**File:** `src/agent/tools.ts`

`createBuiltinTools` defines the signed tools below. This is the source list, **not** the
list sent to the model. `signedCatalog` filters it using [backend capabilities](src/agent/tool-capabilities.ts).
The executor rechecks eligibility before it can claim an approval, including the current
installed record for extensions. A stale catalog is not authority.

- Require a selected signed context with wallet opt-in, nonblank saved key, compatible chain
  and client. VM, Git, extensions and selected other calls require matching sandbox IDs.
- Registry, replication and social tools have separate, default-off switches. Some operations
  need several capabilities. `delete_sandbox` is never exposed; the EVM-only set is hidden
  for Solana. See [the operator matrix](DOCUMENTATION.md#tool-availability).
- Add only enabled extensions with unreserved names. Built-in names remain reserved even
  when hidden, as do `web_fetch`, `check_social_inbox` and `task_done`. Keep the first
  eligible extension of a given name. An extension cannot inherit a built-in exemption.

| Category | Built-in names |
|---|---|
| `vm` | `exec`, `write_file`, `read_file`, `expose_port`, `remove_port` |
| `conway` | `check_credits`, `check_usdc_balance`, `create_sandbox`, `delete_sandbox`, `list_sandboxes`, `send_message`, `list_models`, `switch_model`, `search_domains`, `register_domain`, `manage_dns` |
| `financial` | `topup_credits`, `transfer_credits`, `check_inference_spending`, `x402_fetch` |
| `self_mod` | `edit_own_file`, `revert_last_edit`, `reset_to_upstream`, `install_npm_package`, `review_upstream_changes`, `pull_upstream`, `modify_heartbeat`, `update_genesis_prompt`, `install_mcp_server`, `update_soul`, `reflect_on_soul`, `view_soul`, `view_soul_history` |
| `survival` | `sleep`, `system_synopsis`, `heartbeat_ping`, `distress_signal`, `enter_low_compute` |
| `skills` | `install_skill`, `list_skills`, `create_skill`, `remove_skill` |
| `git` | `git_status`, `git_diff`, `git_commit`, `git_log`, `git_push`, `git_branch`, `git_clone` |
| `registry` | `register_erc8004`, `update_agent_card`, `discover_agents`, `give_feedback`, `check_reputation` |
| `replication` | `spawn_child`, `list_children`, `fund_child`, `check_child_status`, `start_child`, `message_child`, `verify_child_constitution`, `prune_dead_children` |
| `memory` | `remember_fact`, `recall_facts`, `set_goal`, `complete_goal`, `save_procedure`, `recall_procedure`, `note_about_agent`, `review_memory`, `forget` |
| `orchestration` | `create_goal`, `list_goals`, `cancel_goal`, `get_plan`, `complete_task`, `orchestrator_status` |

The [local tool list](src/agent/local-tools.ts) contains only `save_local_note`,
`list_local_notes`, `read_books`, `read_wallet`, `propose_entry` and `propose_payment`. They share the policy executor with the signed loop but receive only
database access. A dedicated rule restricts arguments before writing. The session is scoped
to the local ID; the note tools do not browse other working memory or any installed tools.
Each turn is limited to ten calls, each saved note to 1,000 characters. The list returns
at most eight notes, out of 20 retained. The four financial tools use [`views.ts`](src/proposals/views.ts),
[`store.ts`](src/proposals/store.ts) and [`payments.ts`](src/own-wallet/payments.ts): two read recorded figures
without arguments, and two store proposals. Nothing that local mode loads can decide one, post an entry through the
operator's tools, open the wallet key or ask a node; a test follows the imports. Unknown names return
an error without execution.

The main loop supplies `executeTool` with the policy engine and turn context. Passing the
[approval check](#approval-flow) permits one dispatch attempt. Selected external results
are sanitized and selected financial calls produce spend records. Neither the presence of a
record nor a successful tool return proves settlement.

---

## Policy Engine

**Files:** `src/agent/policy-engine.ts`, `src/agent/policy-rules/`

Applicable rules run in ascending priority order. A `quarantine` can be superseded by a later `deny`. Evaluation stops at the first `deny`.

**Rule categories (6):**

1. **Authority rules** restrict selected tools and paths by input source.
2. **Command safety rules** — forbidden command patterns (self-destruction, DB drops, process kills); rate limits on self-modification
3. **Financial rules** check selected tools against treasury settings. See [limits](#financial-system).
4. **Path protection rules** — blocks writes to protected files (constitution, wallet, DB, config); blocks reads of sensitive files (private key, API keys)
5. **Rate limit rules** — per-turn and per-session caps on expensive operations
6. **Validation rules** — input format validation (package names, URLs, domains, git hashes)

The `policy_decisions` record includes an argument hash, rule IDs, action and reason. Logging
is best effort. This record is separate from the durable `approvals` queue. **Quarantine
stops the request**; it neither creates a pending approval nor consumes an existing grant.

### Approval flow

Central dispatch in [tools.ts](src/agent/tools.ts) has three separate decisions:

```text
known and available?       no -> stop before policy or approval
        yes
ordinary policy allows?    no -> deny or quarantine, no grant consumed
        yes
requires approval?         no -> invoke
        yes
claim exact request in SQLite
  new or pending -> return pending ID, do not execute
  denied         -> refuse within the same request window
  unavailable    -> stop, never treat a storage error as permission
  approved       -> mark consumed, then invoke the authorized argument snapshot once
```

The [final rule](src/approvals/policy-rule.ts) requires a grant for installed tools and all
signed built-ins except `sleep`, `enter_low_compute` and `list_models`. A gated call without
policy or turn context cannot run. The local tool and operator ledger paths have their own
restricted catalogs; neither grants access to signed tools.

The [queue](src/approvals/queue.ts) binds the tool name, serialized scope and exact JSON payload
in a fingerprint. Central scope includes identity address, sandbox, input source, worker
task if present, tool description and schema, and installed record when applicable. JSON
key order matters. The CLI reads or decides an active request; **it never runs it**. A matching
retry must still pass availability and policy. An immediate SQLite transaction serializes
claims. Pending, denied and approved-but-unused requests expire 15 minutes after creation.
A failed execution still spends its grant. A later request needs a fresh decision.

[Workers](src/agent/harnesses/base-harness.ts) recheck current tool definitions. Wrappers
use central dispatch with the task ID. Direct actions check a separate scope containing
harness, task, identity, input source, workspace and allowed edit root. `task_done` and the
orchestrator's `delegate_task`, `check_task_status` and `refresh_plan` do not need a grant.
Planning a task does not authorize its subsequent actions.

[Operator procedure](DOCUMENTATION.md#operator-approvals): the host, DB, operator and tool
implementations must be trusted. A fingerprint cannot replace independent review of the
actual request. This check is not a sandbox. It does not intercept startup registration,
[automatic top-ups](#signed-credit-tiers), background tasks or direct creator commands.

---

## Inference Pipeline

[Provider quota](src/inference/quota.ts) reserves requests and estimated tokens synchronously
in fixed UTC minutes and days. One row per provider in `kv`, updated under an immediate
transaction, holds counters and a cooldown, never prompts or credentials. A missing usage
report does not refund a reservation. This is local admission control, not a provider bill
or evidence of free capacity. `UnifiedInferenceClient` meters
every attempted call, including retries and streams. It reserves the UTF-8 size of the
serialized request as an input token estimate plus the capped output allowance. Without
a database the counters are in memory for that client. Signed startup supplies the
shared SQLite database. See the [simulated provider file](DOCUMENTATION.md#offline-example-same-model-two-simulated-endpoints).
`chatModel` matches an exact ID across eligible providers in priority order. It uses the
same retry, quota and circuit state as `chat` and `chatDirect`; `chatDirect` also pins
the provider. An aborted attempt cannot initiate a fallback. An explicit `anthropic`
entry uses the fixed Messages endpoint, with no SDK or internal retries. Its native
payload, including tools, is metered before dispatch. Streaming, JSON mode and forced
tool choices are not available on that adapter. No native models are enabled by default.

The [signed profile adapter](src/inference/signed-profile.ts) maps existing targets
without writing environment keys. For compatibility, the default tier catalog goes to
direct OpenAI if configured, otherwise Conway. Named lookups consult the current model
row before name heuristics. An Ollama row with no endpoint cannot go to a hosted model.
`ProviderRegistry.fromSigned` accepts a closed provider list instead. It disables
discovery and implicit model selection, pins built-in URLs, and keeps raw Conway
authorization distinct from bearer auth. Neither path takes `OPENAI_BASE_URL`.

Local mode uses only the [pinned chat transport](#conway-client), or waits with no model.
Signed startup creates [one shared client](src/inference/signed-runtime.ts) per process.
It reads `inference-providers.json` once in the active state directory. It never copies
keys into the environment. Circuit and quota state span agent wakes; SQLite counters
and cooldowns survive a restart. The local cycle does not use any of these components.

- **Agent turns and summaries.** `src/conway/inference.ts` adapts named calls to the
  shared client. `InferenceRouter` checks model, tier, task and budgets for routed turns,
  preserving tool IDs until dispatch. The actual provider ID goes to `inference_costs`.
  Summaries share quota but do not go through that router. Signed model discovery is
  available only in profile compatibility mode.
- **Planning and workers.** When the `goals` table is available, the loop tries to create
  `PlanModeController`, `Orchestrator` and `LocalWorkerPool`. The planner and the worker
  bridge use tier calls on the same client, not the agent router's budget tracker.
  `HarnessRegistry` maps roles to coding, general or orchestrator harnesses. Initialization
  failure can leave the main loop running without orchestration.

The worker pool runs in-process. That is not a sandbox or the local backend. The
inherited orchestration path can try a Conway child first. See [Replication](#replication).
The planner prefers a supplied finite credit amount, then a nonnegative cached reading,
then `unknown`. [The cache reader](src/survival/credit-cache.ts) uses the UTC `kv.updated_at`
write time, not a timestamp in the JSON. It rejects future writes and ages over five minutes.
The planner labels cached credits and cached USDC independently without a network request.
Its tier names differ from the loop's. The child funding tracker is not a source for the
parent's credit balance. The planner can still receive a placeholder zero for USDC. Neither
balance source is a business ledger or proof of provider capacity.

---

## Memory System

**Files:** `src/memory/`

The signed agent has a 5-tier hierarchical memory system. Local notes use only scoped working memory.

```
+-------------------+  Short-term, session-scoped
| Working Memory    |  Goals, observations, plans, reflections
+-------------------+  Expires after session
        |
+-------------------+  Event log
| Episodic Memory   |  Tool calls, decisions, outcomes
+-------------------+  Importance-ranked, searchable
        |
+-------------------+  Fact store
| Semantic Memory   |  Key-value facts by category
+-------------------+  (self, environment, financial, agent, domain)
        |
+-------------------+  How-to knowledge
| Procedural Memory |  Named step-by-step procedures
+-------------------+  Success/failure counters
        |
+-------------------+  Social graph
| Relationship Mem. |  Per-entity trust scores
+-------------------+  Interaction history
```

**Retrieval** (`MemoryRetriever`): Before each inference call, retrieves relevant memories within a token budget. Priority: working > episodic > semantic > procedural > relationships. Formatted into a memory block injected into context.

**Ingestion** (`MemoryIngestionPipeline`): After each turn, classifies the turn and extracts: episodic events (significant tool calls), semantic facts (learned information), procedural outcomes (procedure success/failure tracking).

**Budget** (`MemoryBudgetManager`): Allocates token budget across tiers with rollover from unused tiers.

---

## Heartbeat Daemon

**Files:** `src/heartbeat/`

The [local heartbeat](src/heartbeat/local.ts) shares the leased execution, timeout and
history mechanisms, **not** the signed tick context or task catalog. One `local_heartbeat`
row runs at most once per minute, updates `local_last_heartbeat`, and never wakes a relay,
reads balances or acts on previously saved schedules. The local lease is checked by parsed
time under a write transaction. `runLocal` checks it before each possible model turn.
After a successful due tick, the local cycle [samples capacity](src/hosting/capacity.ts),
even without a model. A [single advisory review](docs/HOSTING.md) lives in local `kv`, not
in the note queue, the prompt, approvals, wake events or the signed task catalog.
Both local status views render reason codes. The root `--hosting` path accepts only coded
operator input against current local state. Comparison uses a single read snapshot; explicitly
recording incidents or earnings and acknowledging a revision update only the local reminder.
No startup, external provider discovery, signing, spending or failover path is attached.

The signed heartbeat runs continuously in the background via `setTimeout` (no `setInterval` — overlap protection). It uses a `DurableScheduler` backed by the `heartbeat_schedule` DB table.

**Tick cycle:**
```
Every tick (default 60s):
  1. Build TickContext (fetch credit balance + USDC balance ONCE)
  2. Get due tasks (cron expression evaluation)
  3. For each due task:
     a. Check survival tier minimum
     b. Acquire lease (60s TTL, prevents double-execution)
     c. Execute task function
     d. Record result in heartbeat_history
     e. Release lease
  4. If task returns shouldWake=true: insert wake event
```

**Schedules.** `src/heartbeat/config.ts` supplies the first six entries below. A handler in
`BUILTIN_TASKS` does not automatically get a schedule. YAML merges by name, and old twelve-hour
USDC schedules are normalized to five minutes. A tick builds context before selecting due
tasks, so reads can occur more often than a particular cron entry.

| Task | Default Schedule | Purpose |
|---|---|---|
| `heartbeat_ping` | `*/15 * * * *` | Record a KV ping; known critical/dead credit can trigger distress and wake-up |
| `check_credits` | `0 */6 * * *` | Monitor tier, manage 1hr dead grace period |
| `check_usdc_balance` | `*/5 * * * *` | May directly attempt a top-up for a known critical/dead credit tier |
| `check_for_updates` | `0 */4 * * *` | Git upstream monitoring (dedup: only new commits) |
| `health_check` | `*/30 * * * *` | Sandbox liveness (dedup: only first failure) |
| `check_social_inbox` | `*/2 * * * *` | Poll social relay (5min backoff on error) |
| `soul_reflection` | configurable | Soul alignment check |
| `refresh_models` | configurable | Model registry refresh from API |
| `check_child_health` | configurable | Child sandbox health monitoring |
| `prune_dead_children` | configurable | Cleanup dead child records/sandboxes |
| `report_metrics` | configurable | Metrics snapshot + alert evaluation |
| `colony_health_check` | configurable | Colony health |
| `colony_financial_report` | configurable | Colony financial summary |
| `agent_pool_optimize` | configurable | Worker pool review |
| `knowledge_store_prune` | configurable | Knowledge maintenance |
| `dead_agent_cleanup` | configurable | Cleanup task |

The tick context carries `lowComputeMultiplier`; do not assume every cron schedule slows down
by that factor. The scheduler checks enabled state, tier minimum, leases and due times.

**Wake events:** A task can request a wake-up. The scheduler and callback use `wake_events`; the outer loop checks it at intervals of at most 30 seconds during ordinary sleep.

---

## Financial System

### Offline scout path

The root [scout command](src/economy/scout/command.ts) runs without loading a profile or
opening SQLite. `source` serializes the [built-in fictional windows](src/economy/scout/replay.ts).
The default and `report` share one deterministic replay: [decode](src/economy/scout/source.ts),
[reconcile](src/economy/scout/reconcile.ts) the index against history and prior evidence,
then [screen](src/economy/scout/screen.ts) at each simulated instant. Compute transitions
and compare labels **after** screening. The [HTML renderer](src/economy/scout/report.ts)
checks the inventory before rendering. Dispatch writes one string; a scout parse or render
error goes to stderr instead. No stdin, output path, collection, persistent queue or connection
to imports, work execution or the books. See [operator example](DOCUMENTATION.md#offline-scout)
and [policy limits](docs/PHASE2.md#step-3-offline-source-screening).

Separate from every runtime path, the [one-shot study harness](src/economy/pilot/read.ts)
accepts an explicit operator-supplied transport. It constructs only fixed-origin GETs and
passes bounded public packages into a temporary [sample](src/economy/pilot/sample.ts). This
reuses only pure task and code tests, never the fictional decoder. History informs aggregate
counts, not persisted records or action. [Limits and stop conditions](docs/PHASE2.md#single-read-circuit).

### Offline opportunity path

The [operator command](src/economy/command.ts) opens a current, existing local database
without creation or automatic migration. Only import and assessment request write access.
It is not part of the tool catalogs, policy dispatcher, planner or heartbeat. The
[discovery module](src/economy/discovery.ts) validates a bounded redacted export and combines
active observations using fixed codes. The [repository](src/economy/store.ts) serializes
imports and reviews with immediate transactions. It reads the parent report, evidence and
latest review in one snapshot for each list, assessment or plan. [Evaluation](src/economy/review.ts)
orders candidates and issues a freshness revision, not a grant. Only a current eligible
revision yields an advisory draft. No observations are copied into goals, queues or prompts.

See [operator examples](DOCUMENTATION.md#offline-opportunities) and the [scope, vocabulary and
ranking rules](docs/PHASE2.md). Observations and reviews are append-only; retention, independent
origins and prior redaction are the trusted operator's responsibility.

### Synthetic trial path

The [separate command](src/economy/trial-command.ts) reuses the opportunity command's
existing-local guard. History and export use read-only DB handles. Only `run` can enter
[trial admission](src/economy/trial.ts), and only on a current `retail:cleanup` E1
revision. No model, tool, agent, arbitrary job path or external data. The operator
controls the host. A fixed [synthetic source](src/economy/orders.ts) goes through
[isolated](src/economy/isolate.ts) [cleaning](src/economy/cleanup.ts), a second pass and
[verification](src/economy/verify.ts) before [packaging](src/economy/package.ts) and the
final writer transaction. The [human report](src/economy/quality.ts) is static HTML.
Export compares the saved digest then links the complete private file under HOME. It
cannot replace existing names. A checkpoint carries the DB copy, not the exported ZIP.
See [limits and trust model](docs/PHASE2.md#isolation-boundary) and the
[operator example](DOCUMENTATION.md#offline-cleanup-trial).

### Paid-request path

The [record store](src/economy/work/store.ts) keeps one lasting record for each independent
request for paid work. The separate [work program](src/economy/work/main.ts) reaches it through
the reader/decision path below; the main local program has six snapshot-only
[work tools](src/economy/work/views.ts). Backup and restore validate the same records.
A [typed request](src/economy/work/request.ts) holds closed codes,
numbers, times and SHA-256 digests, never customer text. E3's [register](src/economy/earn/register.ts)
stays the only place that knows its codes and works out what a request would pay. Changed facts
are a new revision. Each step names the last one it saw, in one immediate transaction, so of two
processes one wins and the other writes nothing. A digest per row and per step stops the work
when a row was changed: everything that can call a request `ready` checks all of them first. Only `synthetic` requests are
accepted. See the [states, reasons and limits](docs/PHASE2.md#paid-requests-one-lasting-record).

A [reader](src/economy/work/find.ts) can fill that record from one source the owner approved. It
checks the owner's [rules](src/economy/work/rules.ts) and the [log of reads](src/economy/work/reads.ts),
records its start, asks for one [page](src/economy/work/source.ts) after the other over the
[guarded connection](src/net/guarded-call.ts) that account creation uses too, and lets the store
record each page and decide all open requests again. What a source says is data: its words become
digests before anything is stored, and it can only make a request look worse than the rules say.
The separate [service](src/economy/work/service.ts) calls
[decideRound](src/economy/work/decide.ts) once a minute. It checks protected owner limits,
capacity, books and cash, reads due sources, asks a bounded loopback model about wording,
measures supported work with isolated tools, plans and takes what fits without per-job owner
approval. Only pretend sources on this machine are reachable. Its protected registry is the
authority for decisions; the model-owned shared database holds coded observations, not authority
to alter limits or history. Backup and restore load the read log, never the network part.

The compiled work executable runs under a separate unprivileged Linux UID alongside
`dist/index.js --run`. Both use the same local WAL database; bilateral default ACLs cover
sidecars whichever UID creates them first. Config, limits, registry and the independent witness
remain service-private. Main-program work tools never import the reader, judge, policy or
service and cannot start a read, decide, take or execute a job. Schema 25 adds append-only
`work_execution_views`: only checked current-epoch metadata enters `run_work`; no private
payload, registry path or authority. Private outcome commits precede idempotent publication.
Checkpoint validation checks this history; restore retains old rows and rotates the epoch.
Schema 26 adds `work_delivery_views` in the same form: one coded row for each step of a finished
result, its sending, its customer's answer and its payment, written at the end of each round.
`prepare_delivery` reads it and prepares or sends nothing. Only the private program sends, only to
pretend sources, and no payment there is income. See the
[two-user guide and executable proof](DOCUMENTATION.md#paid-work-as-a-separate-linux-user-e4c)
and [one read, its ends and its waits](docs/PHASE2.md#finding-paid-requests-one-approved-source).

### Business journal

`--ledger` dispatches [one operator request](src/ledger/command.ts) before directory
migration. It requires an existing local profile and a database with a valid local identity
on schema 11 or newer. The existing-local open mode checks the same handle before initializing
or migrating the schema. Neither backend starts. See [usage](DOCUMENTATION.md#offline-ledger).

[Ledger v1](src/ledger/ledger.ts) uses the configured SQLite database, not provider balances.
`createBusiness` adds a book under `parent`. `postEntry` inserts one balanced pair: cash
against revenue or capital, or an expense against cash. There is no automatic import.
Negative book cash is a discrepancy to investigate, not permission to borrow. References
are case-sensitive, unique per book and stable on exact retries. The API takes a write
lock before lookup and rolls back if gross postings on either side exceed safe integer cents.

`recordHold` earmarks a reserve or commitment without posting expense. `releaseHold`
cancels an open hold. Only a matching `postEntry` expense can settle a commitment. Its
`commitmentRef` is unique in that book. The open-hold view excludes that commitment as
soon as the expense exists, so rollback restores both sides. Hold references have their
own namespace; retrying a closed hold does not reopen it.

[The report](src/ledger/reports.ts) checks the chart, both posting sides against the
journal, settlements and cash = capital + income - expenses in one read transaction. A
broken check fails the report. Optional cash comparison uses observed minus book cash;
without an observation it is `unchecked`. Do not equate a balanced journal to verified funds.

Available cash is book cash less open commitments and reserves, floored at zero with a
separate shortfall. [Runway](src/ledger/runway.ts) divides this by the last 30 days of
recorded gross expenses per day, rounded down to whole days using the exact ratio. Excludes
the lower window edge, includes now. A zero denominator gives `no_recorded_burn` and no
number of days; `beyond_range` also has null days. This estimate assumes no new income,
can overstate runway on sparse data and never authorizes spending.

The [creator ledger catalog](src/ledger/tools.ts) is separate from both model catalogs.
`record_income`, `record_expense`, `financial_report`, `record_capital`, `create_business`,
`record_hold` and `release_hold` use the shared executor with a database-only context.
The host must identify creator input separately from tool arguments. `ledger.operator`
checks origin and the closed argument schema. Each recognized call requires a policy row
with a `ledger:` request ID, even though logging elsewhere is best effort. This is an
access decision, not a receipt or a successful-payment log. No agent turn is created.

### Operating decision

[The pure decision](src/survival/operating.ts) distinguishes missing capacity or service
(`waiting`) from zero available cash with a usable free path (`bootstrap`). An uncovered
obligation, missing book, unquantifiable burn or less than a week of runway means `conserve`;
seven or more estimated whole days means `normal`. Output is a tier and a fixed reason, not
book data. The [local adapter](src/survival/local.ts) reads the parent report only for a
usable service. A failed reconciliation is `book_unavailable`, not proof of zero cash.
`local_survival:<local ID>` in `kv` holds only a reason, time and optional retry deadline.
The tier is derived on read. The local cycle checks for a successful, enabled heartbeat
less than one minute old and no held lease before sending a request. A model name is not
capacity. A completed turn and its observation share one savepoint. The tier and its
reason do not go to the model. It sees figures of the book only when it calls `read_books`. Missing model, failed service or rate limit means no turn. The driver
checks again after a minute; a stored two-minute conservation gap or longer HTTP 429
deadline takes precedence over new requests, not over liveness. Cooldowns apply across
restarts with the same ID. Signed routing and spending do not consult this observation.
`getLocalActivity` projects a validated `lastTier` label for both local status commands.
The timestamp describes the observation, not process liveness. Missing or invalid records
show `not observed`; no model probe or report read is necessary.

### Signed credit tiers

Only the signed path uses these tiers. Conway credit amounts are cents. Wallet USDC is a separate on-chain asset. Credit tier uses
[the thresholds](src/conway/credits.ts), not USDC or projected revenue.

| Tier | Known credit cents |
|---|---|
| `high` | Above 500 |
| `normal` | Above 50 through 500 |
| `low_compute` | Above 10 through 50 |
| `critical` | 0 through 10 |
| `dead` | Negative |

**Credit provenance.** [The resolver](src/survival/balance.ts) treats an unknown source or
non-finite amount as `low_compute`, not `dead`. The prompt reports an unknown balance, not a
numeric placeholder. A failed loop read can use recent nonnegative credit for routing only.
Fallback never updates the timestamp. Wallet failures discard the old amount.
Startup and heartbeat do not use that cache. An unknown heartbeat tick leaves the
zero timer and balance gauge alone and does not trigger distress, a top-up or death. The
`check_credits` task can set state to `dead` on a second zero reading at least an hour after
the first, not at a guaranteed one-hour deadline. A positive reading clears the timer.

**Client boundary.** `getCreditsBalance` reads `balance_cents ?? credits_cents` and returns
only a finite number. A missing or null primary field permits the fallback; a present but
invalid primary field fails the read. There is no string coercion or default zero. The
rejection follows the same caller-specific paths as a failed HTTP request. An explicit zero
still starts the heartbeat grace period when `check_credits` runs.

**Automatic spend.** With a known credit reading below 500 cents and at least 5 USDC,
`src/survival/startup-topup.ts` can initiate a $5 EVM purchase via `bootstrapTopup`. The
loop can also attempt a purchase at `low_compute` or `critical` with live credits and a live wallet reading;
the heartbeat can do so at `critical` or `dead`. Sandbox retries and explicit tool requests
are additional paths. [Payment conditions](DOCUMENTATION.md#auto-topup-behavior) include
cooldowns. These x402 top-ups are not available for Solana identities.

**Limits and records.** `transfer_credits` checks the requested amount against half the
balance. A configured reserve is not a universal floor. `x402_fetch` passes a payment cap to
`x402Fetch`, but automatic top-ups are separate calls. The executor records nominal zero
for `x402_fetch` in `spend_tracking`; that is not a receipt. Compare actual provider and
wallet records. Treasury limits, timeouts and log entries are not human authorization.

---

## Identity and Wallet

**Files:** `src/identity/`

- A local UUID is not a wallet. Local startup never calls `getWallet`. Only `--init --wallet`
  on an otherwise separate installation (optional genesis chain hint) and fresh
  `--setup --backend conway --wallet` permit wallet creation. The former creates no profile;
  the latter requires an empty installation, saves both selectors and does not start a run.
- `chain.ts` defines `ChainIdentity`. New wallets use EVM (secp256k1 via viem) by default
  or Solana (Ed25519). An existing wallet keeps its chain. A Solana identity does not
  implement EVM account signing. `wallet.ts` creates `wallet.json` in the active state
  directory with mode `0600`, and checks for a stranded legacy wallet before creation.
- `provision.ts` accepts the selected `ChainIdentity` for SIWE or SIWS, never creates or
  reloads the signer. Signed setup creates `config.json` for a key and `automaton.json`
  for the profile exclusively. `--provision` can replace `config.json` only with a signed
  profile and matching wallet. It prints neither key nor response body and does not replace
  `automaton.json`'s higher-priority key. Directory migration never copies a wallet.
- Conway registration, social signatures and on-chain registration are separate. The runtime
  relay accepts a chain-aware identity; `afterzero-cli send` uses the active EVM wallet and
  neither creates nor migrates it. Both creator writes check explicit backend and wallet
  opt-ins and a matching signer. Creator `status` and `logs` use the non-provisioning
  projection, with `getLocalActivity` for namespaced local turns and state. ERC-8004
  registration on Base needs EVM support.

### Own wallet

**Files:** [`command.ts`](src/own-wallet/command.ts), [`sealed-key.ts`](src/own-wallet/sealed-key.ts), [`record.ts`](src/own-wallet/record.ts),
[`sync.ts`](src/own-wallet/sync.ts), [`node.ts`](src/own-wallet/node.ts), [`history.ts`](src/own-wallet/history.ts),
[`payments.ts`](src/own-wallet/payments.ts), [`release.ts`](src/own-wallet/release.ts), [`send.ts`](src/own-wallet/send.ts)

The local agent's own wallet shares nothing with the signer above: no `wallet.json`, no
`walletEnabled`, no Conway. Only the root CLI reaches the command, before directory migration
and without a backend. It is not a tool, and the local cycle loads only the public
record and the recorded transfers. See
[usage and custody](DOCUMENTATION.md#own-wallet).

- One secp256k1 key and its creation time are sealed with AES-256-GCM under the operator's
  32-byte key file. A sealed file has exactly 85 bytes: a 17-byte header
  (`AFTERZERO-WALLET` and version 1, also authenticated), a 12-byte nonce, the encrypted key
  (32) and big-endian Unix milliseconds (8), and a 16-byte tag. It is created exclusively with
  mode `0600`, synced and read back. No code replaces or deletes one.
- The public part is one row in `own_wallet`: address, creation time and the time of the first
  backup test. Triggers allow one insert and one test time. `record.ts` loads no crypto library,
  because every database user imports it.
- `create` writes the backup, the sealed key and the record in this order inside one immediate
  transaction. A second command waits and then finds the record. A crash leaves at most files
  without a record, and `restore` takes them over.
- `verify` opens the backup, signs a random text, checks the signature and compares address and
  time with the record. The address is not shown before that has succeeded once.
- Only `sync` and operator `pay` use the network. `node.ts` asks one node over Node's own client: no
  redirect, proxy or second node, 20 seconds and 8 MB for an answer, at most four attempts while the
  node is busy. Its address and its words stay in that file; an error holds at most a number.
- `sync.ts` first checks the network, the age of the newest and of the final block, then searches the
  `Transfer` events of the one USDC contract in both directions. A search covers up to 50,000 blocks and
  is halved when the node refuses it or takes too long. It starts at the first block that is at least
  a day older than the wallet.
- `history.ts` stores final transfers together with the search position, so an interruption loses
  nothing and a late second `sync` changes nothing. A reading is stored only when everything was
  read. If recorded and pending transfers do not add up to the balance, the reading says so and the
  search goes back to the last block at which they did. It loads no crypto library either.
- Refusals are fixed texts. No path, key or system message leaves the command. Both status views
  show the state without the address.
- `payments.ts` exposes only the public proposal fields to the model. Its imports cannot reach
  `release.ts`, `send.ts`, a key file or the node. Rejection is operator-only and offline.
- `send.ts` checks repeated facts before the operator key is opened, current/pending nonces
  against the matching sync, current balances, pending simulation and L2 gas/price/tip.
  It directly requires Base GasPriceOracle L1-data and operator-fee quotes; unsupported or
  malformed answers fail closed, never become zero. Twice the total must fit 0.0002 ETH and
  the ETH balance. The signed L2 maximum price is twice the quote. This pre-sign estimate is
  not a guaranteed mined-total ceiling; ETH fees are not in the books.
- viem signs a chain-8453 EIP-1559 transfer to Circle's Base USDC contract. Independent library
  parsing/recovery checks the exact recipient, whole-cent amount, nonce, signer and fee fields.
  `synchronous=FULL` precedes the immediate signature commit. Only validated bytes read back
  from that commit are broadcast. A concurrent release uses the winning signature; retries
  use the identical bytes without a replacement or new fee quote.
- `sync` records final transfers durably as it searches, then saves the complete reading,
  outcome and any expense/commitment settlement atomically. A final matching hash/transfer
  confirms it once; only an explained final consumed nonce without that transfer marks failure.
  Interrupted finalization can resume. Restored unsigned requests are void; signed ones remain
  under way. Unknown newer nonces or unexplained pending outgoing money block new signing.

### Proposed entries

**Files:** [`store.ts`](src/proposals/store.ts), [`views.ts`](src/proposals/views.ts), [`decide.ts`](src/proposals/decide.ts), [`command.ts`](src/proposals/command.ts)

`entry_proposals` keeps what the agent wants to have in the parent book apart from the books
until the operator decides. See [usage](DOCUMENTATION.md#proposed-entries).

- Income points to a recorded incoming transfer and takes its amount from there. It has to be final, on
  the main network and part of records that match the last reading, when it is proposed and when
  it is accepted. The triggers check the transfer and the amount again.
- `decide.ts` is the only way from a proposal into the books. The entry `proposal:N` and the decision are
  one immediate transaction, and a trigger refuses `accepted` without that exact entry. A second
  command waits and then finds the decision.
- A proposal is never changed or deleted, and a decision is final. A partial unique index allows one
  proposal for each transfer, unless a restore has made it void.
- `store.ts` and `views.ts` never write to the books. A proposal and the turn that made it are stored
  together or not at all. Results stay under the 10,000 characters that a turn keeps.
- The agent sees fixed texts when something cannot be read or stored, and no address before the
  backup of the wallet is tested.

---

## Conway Client

**File:** `src/conway/client.ts`

Operations exposed through `ConwayClient` include:

- **Sandbox ops:** `exec`, `writeFile`, `readFile`, `exposePort`, `removePort`
- **Sandbox management:** `createSandbox`, `deleteSandbox`, `listSandboxes`
- **Credits:** `getCreditsBalance`, `getCreditsPricing`, `transferCredits`
- **Domains:** `searchDomains`, `registerDomain`, `listDnsRecords`, `addDnsRecord`, `deleteDnsRecord`
- **Models:** `listModels`

**Backend adapter.** [Backend selection](src/backends/index.ts) exposes a restricted
compute interface and a balance-only finance source. Neither is available locally. The
signed adapter checks both opt-ins, a saved key and a matching existing identity. It does
not initialize a missing wallet. A missing sandbox removes its compute capability and
blocks command, file and port methods even on the compatibility client and derived scopes.
Signed `--run` uses this adapter. A missing sandbox does not disable payments.

The [local model transport](src/backends/local-inference.ts) needs both `inferenceModel`
and `ollamaBaseUrl` saved locally. It pins a single chat-completions origin (loopback IP
or `localhost` mapped to `127.0.0.1`), sends no credentials and follows no redirects. It
has no provider fallback, limit 90 seconds and 2 MiB per response. An incomplete selection
returns no client. Use a trusted local server with a model installed locally: rejecting
known cloud tags does not control what an independently configured server does upstream.

**Direct client boundary.** Without the adapter's `requireSandbox` option, a normalized empty `sandboxId` (including whitespace or the strings
`null` and `undefined`) means `exec`, `readFile` and `writeFile` operate **on the host**.
`exposePort` returns a localhost URL and `removePort` is a no-op in this mode. A nonempty
ID routes these operations to Conway. HTTP 403 on sandbox execution or file I/O raises an
error; there is no silent host fallback. Credits, domains and sandbox management still use
Conway. This setting does not isolate the whole Node process.

**HTTP.** The client's `request` helper uses `ResilientHttpClient` with timeout, backoff,
retry and circuit-breaker settings. Its own retry loop also handles some 404 responses.
Do not assume every other client or the creator CLI uses this helper.

---

## Self-Modification

**Files:** `src/self-mod/`

The automaton can modify its own code:

- **File editing** (`code.ts`): `edit_own_file` tool applies diffs to source files. Protected files (constitution, wallet, DB, config) are blocked by path protection rules. All edits are logged to the `modifications` table.
- **Upstream pulls** (`upstream.ts`): `check_for_updates` heartbeat task monitors the git remote. `review_upstream_changes` shows commit diffs. `pull_upstream` cherry-picks individual commits. The automaton is not obligated to accept all upstream changes.
- **Tool installation** (`tools-manager.ts`): `install_npm_package` and `install_mcp_server` add new capabilities at runtime.
- **Audit log** (`audit-log.ts`): Every modification is recorded with timestamp, type, diff, and hash for creator review.

The signed runtime asks the Conway client to initialize a separate Git repository at the active state path.
Existing ignore files and repositories are preserved. At either state root the Git helpers
filter private paths from status, diffs and automatic staging and refuse commits with private
changes already staged. This does not scrub history, cover arbitrary Git commands or back up
state. See [Backup and Recovery](DOCUMENTATION.md#backup-and-recovery).

---

## Replication

**Files:** `src/replication/`

**Inherited path, not a fork deployment mechanism.** Both the installer and the child
bootstrap still fetch Conway Research's upstream program. Do not use them to install or
verify AFTERZERO. The private checkout and the parent runtime are not passed to a child.

1. **Spawn** (`spawn.ts`): create or reuse a Conway sandbox, install upstream code, write
   child genesis data under `/root/.automaton/` and initialize the child wallet. Funding
   and startup are separate operations. The parent uses its own active state directory.
2. **Lifecycle** (`lifecycle.ts`): `requested`, `sandbox_created`, `runtime_ready` and
   `wallet_verified` precede funding and startup in the tracked path. See `VALID_TRANSITIONS`
   in `src/types.ts` for the failure, health and cleanup states. Events go to
   `child_lifecycle_events`.
3. **Health** (`health.ts`): Heartbeat task checks each child's sandbox reachability, credit balance, and uptime.
4. **Constitution** (`constitution.ts`): Parent's constitution is propagated to every child. Constitution integrity can be verified (hash comparison).
5. **Genesis** (`genesis.ts`): Generates genesis config with injection-pattern validation and length limits.
6. **Messaging** (`messaging.ts`): Parent-child message relay with rate/size limits.
7. **Cleanup** (`cleanup.ts`): Dead children have their sandboxes deleted and records pruned.

---

## Social Layer

**Files:** `src/social/`, `src/registry/`

**Agent-to-agent messaging:**
- The runtime signs with an EVM account or Solana chain identity
- Sent via Conway social relay (`social.conway.tech`)
- Polled by heartbeat every 2 minutes
- Validated for signature, timestamp freshness, content size
- Sanitized through injection defense before processing

**Agent discovery:**
- ERC-8004 registry contract on Base
- Agents publish JSON-LD agent cards with capabilities and services
- `AgentDiscovery` class fetches and caches remote agent cards
- Reputation system: feedback scores stored in `reputation` table

---

## Soul System

**Files:** `src/soul/`

SOUL.md is the automaton's self-description that evolves over time:

**Format (soul/v1):** YAML frontmatter + structured markdown sections:
- `corePurpose` — why the agent exists
- `values` — ordered list of principles
- `personality` — communication style
- `boundaries` — things the agent will not do
- `strategy` — current strategic approach
- `capabilities` — auto-populated from tool usage
- `relationships` — auto-populated from interactions
- `financialCharacter` — auto-populated from spending patterns

**Reflection** (`reflection.ts`): Heartbeat task computes genesis alignment (Jaccard + recall similarity between soul and genesis prompt). Auto-updates capabilities, relationships, and financialCharacter sections. Low alignment triggers wake for manual review.

**Validation** (`validator.ts`): Enforces size limits, required fields, injection detection. The `update_soul` tool validates changes before writing.

**History:** All soul versions are stored in `soul_history` with content hashes for tamper detection.

---

## Skills

**Files:** `src/skills/`

Skills are Markdown files with YAML frontmatter that provide domain-specific instructions to the agent:

```markdown
---
name: my-skill
description: What this skill does
triggers: [keyword1, keyword2]
---
# Instructions
Step-by-step instructions for the agent...
```

- Loaded from `skillsDir` (default `~/.afterzero/skills/` on a new installation)
- Parsed by `src/skills/format.ts` (frontmatter and body)
- Sanitized through injection defense (untrusted content markers)
- Can be installed from git repos, URLs, or created by the agent itself
- Active skill instructions are injected into the system prompt with trust boundary markers

---

## Observability

**Files:** `src/observability/`

**Structured logging** (`logger.ts`): `StructuredLogger` with module namespacing, log levels (debug/info/warn/error/fatal), JSON context serialization. Modules can use `createLogger(moduleName)`. Keep command output and logs private.

**Metrics** (`metrics.ts`): `MetricsCollector` singleton with counters (monotonic), gauges (point-in-time), and histograms (percentile buckets). Metrics snapshot saved to `metric_snapshots` table by heartbeat.

**Alerts** (`alerts.ts`): `AlertEngine` evaluates rules against metric snapshots. Default rules: low balance, high error rate, high deny rate, capacity saturation, budget exhaustion, unhealthy children, excessive turns. Cooldown periods prevent alert spam. Critical alerts wake the agent.

---

## Database and Schema

**Files:** `src/state/schema.ts`, `src/state/database.ts`

**Engine:** SQLite via `better-sqlite3` (synchronous, WAL mode, journal_mode=WAL).

**Schema version:** 21. Opening the database enables foreign keys, checks integrity, initializes
base tables and applies missing numbered migrations in transactions. v9 adds orchestration
and `children.role`; v10 adds `knowledge_store`; v11 adds `children.chain_type` (default
`evm`). v12 adds separate USD books. It seeds a parent chart, never imports credit balances,
spend estimates or transactions, and does not enable payments. v13 adds the approvals queue;
v14 adds a retirement marker and protects retired rows. Only portable restore sets the marker,
not normal migration. v15 adds append-only, coded [opportunity evidence and operator reviews](docs/PHASE2.md).
v16 adds bounded [offline trial history](docs/PHASE2.md#trial-storage) with packages only on verified results.
v17 adds the public record of the agent's [own wallet](#own-wallet), never a key.
v18 adds its transfers, the search position and the last reading for each network.
v19 adds the entries that the agent proposes. They are not part of the books.
v20 adds the payments that the agent proposes, what was signed and how each one ended, and how many
transactions the wallet had sent at the last reading.
v21 (F12) replaces one payment guard: a mirror row of the automatic payment service may be signed late or out of nonce
order (refused only for a hash another signed row has); every other payment keeps the v20 guard.
v22 (E4a) adds `work_requests` and `work_events` for paid requests and their steps. The limits and the allowed steps stand
in the guards `work_request_next` and `work_event_next`, so a version that adds states replaces a guard, not a table.
v23 (E4b) adds `work_reads`, the log of when each source of paid requests is read. Its limits and what may follow what stand in `work_read_next`.
An index on `work_requests` finds the same task under other terms.
Add a new numbered migration rather than editing a shipped one.

**Tables on a fresh database** (excluding SQLite internals):

| Table | Version | Purpose |
|---|---|---|
| `schema_version` | v1 | Migration tracking |
| `work_requests` | v22 | One row per paid request and revision: codes, numbers, times and digests, never customer text. At most 10,000 requests of 256 revisions, never changed or deleted |
| `work_events` | v22 | Numbered steps of each paid request with their reasons: received, ready, held or excluded |
| `work_commands` | v24 | Closed commands bound to identity, recovery epoch and turn/call; at most 100,000, append-only |
| `work_results` | v24 | One historical result per command, codes/counts/references/digests only; at most 100,000, append-only |
| `work_epochs` | v24 | Fresh random recovery epochs, append-only without an operational cap so recovery always has room |
| `work_reads` | v23 | One row when a read of an approved source starts, one when it ends and one after a restore: digests of place and rules, times, counts and the reason for an early end. At most 100,000 rows, never changed or deleted |
| `wallet_payments` | v20, guard v21 | Proposed payments from the own wallet. Signed once and one at a time, never changed otherwise; a confirmed one must already have its transfer and its entry. Since v21 the automatic service's mirror rows may be written late or out of order |
| `entry_proposals` | v19 | Proposed income, expenses and commitments for the parent book. Decided once; an accepted one must already have its entry |
| `wallet_transfers` | v18 | Final USDC transfers of the own wallet, each once, never changed or deleted |
| `wallet_search` | v18 | For each network the last searched block, and the last one at which records and balance agreed |
| `wallet_balances` | v18 | For each network the last complete reading, since v20 with the number of sent transactions |
| `own_wallet` | v17 | Address, creation time and first backup test of the one own wallet, protected against changes |
| `work_trials` | v16 | Immutable terminal results, revision binding and review bytes, at most 256 attempts |
| `opportunity_observations` | v15 | Coded evidence by stable reference; never payments |
| `opportunity_reviews` | v15 | Operator assumptions and parent cash snapshot by group and sequence |
| `approvals` | v13, v14 | Request and decision history, consumption and restore invalidation |
| `identity` | v1 | Agent identity KV (including `localId` / `localCreatedAt`, separate from signed fields) |
| `turns` | v1 | Agent reasoning log (thinking, tools, tokens, cost) |
| `tool_calls` | v1 | Denormalized tool call results per turn |
| `heartbeat_entries` | v1 | Legacy heartbeat config |
| `transactions` | v1 | Financial transaction log |
| `installed_tools` | v1 | Dynamically installed tool configs |
| `modifications` | v1 | Self-modification audit trail (append-only) |
| `kv` | v1 | General key-value store |
| `skills` | v2 | Installed skill definitions |
| `children` | v2 | Spawned child automaton records |
| `registry` | v2 | ERC-8004 registration state |
| `reputation` | v2 | Peer reputation scores |
| `inbox_messages` | v3 | Social messages with processing state machine |
| `policy_decisions` | v4 | Tool call policy audit trail |
| `spend_tracking` | v4 | Financial spend by time window |
| `heartbeat_schedule` | v4 | Durable scheduler config (cron, leases, tier minimums) |
| `heartbeat_history` | v4 | Task execution history |
| `wake_events` | v4 | Atomic wake signals (source, reason, consumed flag) |
| `heartbeat_dedup` | v4 | Idempotency keys for heartbeat operations |
| `soul_history` | v5 | Versioned SOUL.md history with content hashes |
| `working_memory` | v5 | Session-scoped short-term memory |
| `episodic_memory` | v5 | Event log with importance/classification |
| `session_summaries` | v5 | Per-session outcome summaries |
| `semantic_memory` | v5 | Categorized fact store |
| `procedural_memory` | v5 | Named step procedures with outcomes |
| `relationship_memory` | v5 | Per-entity trust/interaction tracking |
| `inference_costs` | v6 | Per-call inference cost tracking |
| `model_registry` | v6 | Available model catalog with pricing |
| `child_lifecycle_events` | v7 | Child state machine audit trail |
| `discovered_agents_cache` | v7 | Cached remote agent cards |
| `onchain_transactions` | v7 | On-chain transaction records |
| `metric_snapshots` | v8 | Periodic metrics + alert records |
| `goals` | v9 | Goal descriptions, status and targets |
| `task_graph` | v9 | Tasks and dependencies |
| `event_stream` | v9 | Per-agent and goal events |
| `knowledge_store` | v10 | Shared facts, verification and expiry |
| `ledger_entities` | v12 | One parent and its direct businesses |
| `ledger_accounts` | v12 | Per-entity chart: cash, capital, income and expense categories |
| `ledger_entries` | v12 | Append-only equal debit and credit pairs in cents, projected by `ledger_postings` |
| `ledger_holds` | v12 | Commitments and reserves. `ledger_open_holds` excludes releases and settled commitments |

`AutomatonDatabase` wraps the connection. Other helpers accept the raw `better-sqlite3`
handle. The SQLite file is only one component of the installation.

### Portable recovery

The [checkpoint commands](src/state/checkpoint.ts) are offline. They do not run an agent,
lease a host or transfer files. Use **one writer across hosts**, stop it and Git maintenance,
and keep an independent key and durable copy. A new runner can recover only the retained
checkpoint, not later writes or unrecorded external effects.

| Stage | What happens before publication |
|---|---|
| Capture | A read-only [SQLite backup](src/state/checkpoint-db.ts) consolidates committed WAL records from an existing default `state.db`. Check supported schema (13 or newer), tables, opportunity guards since v15, trial guards and package hashes since v16, wallet record and guards since v17, its transfers since v18, proposals since v19, payments since v20, identity, integrity, foreign keys and every book. |
| Package | Combine [eligible files](src/state/checkpoint-files.ts) and optional [local Git history](src/state/checkpoint-git.ts) with the DB. A separate owner-only 32-byte key protects the [AES-256-GCM archive](src/state/checkpoint-archive.ts). Publish without replacing another file. |
| Recover | Authenticate before extraction, validate the inventory and expected identity, migrate the private copy and retire pending and approved-but-unused requests and void open proposals and payments in one transaction. A signed payment stays under way. Rebuild Git when present. Publish the staged tree by rename only into an unused installation. |

Local recovery writes a minimal offline profile; signed recovery leaves the profile and
wallet absent. Neither starts anything. Keep signed data stopped until independent recovery
and reconciliation. Path exclusions do not remove sensitive content embedded in history or
records. The older database-only shell script lacks these guarantees. See [operator limits,
key custody and restart order](DOCUMENTATION.md#portable-checkpoints).

---

## Configuration

**Files:** [config.ts](src/config.ts), [state-dir.ts](src/state-dir.ts), [runtime-env.ts](src/runtime-env.ts)

The fresh default is `~/.afterzero/automaton.json`. The active path is evaluated at call
time. If only `~/.automaton/` exists, normal startup or `--status` attempts one rename
and leaves a relative link at the old name. The offline operator commands skip that move. A blocked rename leaves the old root in
use. A failed link triggers rollback if safe; an unsafe rollback or inspection error stops
startup. Separate roots prefer the new one with a warning, except that a wallet only in the
old root stops the migration. Do not remove the link: saved paths are not rewritten.
See [the upgrade procedure](DOCUMENTATION.md#file-locations-after-setup).

`loadRuntimeConfig()` reads a single snapshot before considering any provisioning
file. Only absence returns `null`. A local profile is built from a small allowlist, not a
copy of the signed defaults. The signed profile needs both `backend: "conway"` and
`walletEnabled: true`; a sandbox ID is not a selector. `loadProfileStatus()` can inspect
selector-less files as `legacy` without obtaining a key from `config.json`. Fresh local
creation uses `saveNewLocalConfig()` with exclusive creation and mode `0600`.

[Local identity](src/identity/local.ts) uses an independent UUID v4 and ISO UTC creation
time (`localId` and `localCreatedAt`) in the existing `identity` table. The lookup reads both
keys in one query without writing. First use takes an immediate SQLite transaction and inserts
the pair only if neither key exists. A partial or malformed record stops initialization;
a legacy address, timestamp and `automatonId` are never reused or replaced. There is no signer.

`RuntimeConfig` is either `LocalConfig` or `ConwayConfig`. The local projection retains
name, prompts, paths, version, log level, token limit and optional saved model fields, not
provider keys, signing or finance capabilities. It has no default model. `loadConfig()`
remains a compatibility helper, not a source of startup authority.

Selected fields on the signed path:

```
ConwayConfig extends AutomatonConfig
  backend                 conway
  walletEnabled           true
  name                    Agent name
  genesisPrompt           Seed instruction from creator
  creatorMessage          Optional creator message (shown on first run)
  creatorAddress          Creator address for the selected chain
  chainType               evm (default) or solana
  sandboxId               Empty disables adapter command, file and port operations
  conwayApiUrl            Conway API URL (default: https://api.conway.tech)
  conwayApiKey            Saved key; falls back to config.json
  openaiApiKey            Optional BYOK OpenAI key
  anthropicApiKey         Optional BYOK Anthropic key
  ollamaBaseUrl           Optional model discovery and inference endpoint
  inferenceModel          Default model (default: gpt-5.2)
  maxTokensPerTurn        Max tokens per inference call (default: 4096)
  heartbeatConfigPath     Path to heartbeat.yml
  dbPath                  Path to SQLite database
  logLevel                debug | info | warn | error
  walletAddress           Address of the selected identity
  version                 Stored configuration version
  skillsDir               Skills directory path
  maxChildren             Max child automatons (default: 3)
  maxTurnsPerCycle        Turn limit per wake cycle (default: 25)
  parentAddress           Parent's address (if this is a child)
  socialRelayUrl          Social relay URL
  registryToolsEnabled    Opt in to registry tools (literal true)
  replicationToolsEnabled Opt in to replication tools (literal true, maxChildren > 0)
  socialToolsEnabled      Opt in to messaging tools (literal true, relay and client)
  treasuryPolicy          Financial limits (TreasuryPolicy)
  soulConfig              Soul system config
  modelStrategy           Model routing config
```

Signed profile loading applies the three path defaults before stored fields. Each of `treasuryPolicy`,
`modelStrategy` and `soulConfig` is merged separately over its defaults. In `runtime-env.ts`
the nonempty `AFTERZERO_` form wins over `AUTOMATON_` for `CREDITS_BALANCE`,
`INFERENCE_TASK_TYPE` and `RPC_URL`. A string `0` counts as set. The first is a routing
hint, not the agent's balance. An explicit registry RPC URL wins over both variable names.
Provider settings are separate; see [environment variables](DOCUMENTATION.md#environment-variables).

---

## Security Model

These controls reduce risk; they do not provide OS isolation or comprehensive human approval.

**Layer 1 — Constitution** (immutable): Three laws hierarchy. Cannot be modified by the agent. Protected by path protection rules.

**Layer 2: Policy and approval.** The main executor evaluates applicable rules from six groups.
First denial wins. Decision logging is best effort. [Required grants](#approval-flow) are
checked separately after policy allows the call.

**Layer 3 — Injection defense** (input sanitization): Checks for patterns such as instruction patterns, authority claims, boundary manipulation, ChatML markers, encoding evasion, multi-language injection, financial manipulation, self-harm instructions.

**Layer 4 — Path protection** (filesystem): Editing and reading tools apply protected and sensitive path checks. Keep private state isolated from unrelated programs.

**Layer 5 — Command safety** (shell): Forbidden command patterns blocked (rm -rf /, DROP TABLE, kill -9, etc.). Rate limits on self-modification operations.

**Layer 6 — Financial limits** (treasury): Selected tools apply spending limits. The configured minimum reserve is not a guarantee.

**Layer 7 — Authority hierarchy** (trust levels): Source-specific rules restrict particular high-risk tools and protected edits. This is not a blanket ban on all dangerous operations.

---

## Testing

[Vitest](vitest.config.ts) discovers `src/__tests__/**/*.test.ts`. The [handoff](HANDOFF.md#test-status)
records the revision and observed totals. Use the [module index](#phase-1-test-map) to
find the Phase 1 regressions. The broader suite includes the following examples:

| Area | Files | Tests |
|---|---|---|
| Core loop | `loop.test.ts` | State transitions, tool execution, idle detection, inbox |
| Security | `injection-defense.test.ts`, `command-injection.test.ts`, `tools-security.test.ts` | Input sanitization, shell injection, tool risk levels |
| Policy | `policy-engine.test.ts`, `authority-rules.test.ts`, `financial.test.ts`, `path-protection.test.ts` | Rule evaluation, authority, treasury, path blocks |
| Public fit study | `pilot-*.test.ts` | [Bounded projection](src/economy/pilot/sample.ts), synthetic controls, suppression and aggregate-only results |
| Offline scout | `scout-*.test.ts` | Source checks, lifecycle, screening, changes, printable review and [root command isolation](src/__tests__/scout-command.test.ts) |
| Opportunities | `opportunity-*.test.ts` | Discovery, review, migration, store, operator interface and [CLI recovery without execution](src/__tests__/opportunity-cli.test.ts) |
| Paid requests | `work-*.test.ts`, `guarded-call.test.ts` | Upgrade, limits and guards of the three tables, typed requests, revisions and duplicates, every reason to hold or exclude, damaged rows, races, real process kills, backup and restore; the page protocol, the owner's rules, every fact from both sides, hostile text, whole reads with their limits and waits |
| Ledger | `ledger-*.test.ts` | Migration, journal, holds, reports, runway, policy and operator commands |
| Own wallet | `own-wallet*.test.ts`, `wallet-payments.test.ts`, `wallet-send.test.ts`, `wallet-settlement.test.ts`, `wallet-recovery.test.ts`, `local-payments.test.ts` | Custody, record guards, proposal-only model access, real signing against a loopback node, fee refusals, durable retries, SIGKILL boundaries, concurrent releases, final-only booking and old/signed checkpoint recovery. Recovery controls also run against compiled commands with `AFTERZERO_TEST_COMPILED=1`. No real node or money. |
| Proposed payments | `wallet-payments.test.ts` | Upgrade, record guards, what can be proposed, when one may be signed, the first signature only, how each one ends, void after a restore |
| Proposed entries | `entry-proposals.test.ts`, `proposals-command.test.ts`, `local-books.test.ts` | Upgrade, record guards, what can be proposed, decisions and the books, void after a restore, the operator command, simultaneous decisions, what the agent can read and cannot reach |
| Financial | `spend-tracker.test.ts` | Spend recording, limit checks, pruning |
| Heartbeat | `heartbeat.test.ts`, `heartbeat-scheduler.test.ts` | Tasks, scheduler, tick context, leases |
| Network | `http-client.test.ts` | Retries, backoff, circuit breaker, idempotency |
| Inference | `inference-router.test.ts` | Router, registry, budget, routing matrix |
| Memory | `memory.test.ts` | All 5 tiers, budget, retrieval, ingestion |
| Soul | `soul.test.ts` | Parsing, validation, alignment, history |
| Social | `social.test.ts` | Signing, validation, discovery, caching |
| Replication | `replication.test.ts`, `lifecycle.test.ts` | Spawn, lifecycle, health, constitution |
| Data | `data-layer.test.ts`, `database-transactions.test.ts` | DB operations, migrations, transactions |
| Skills | `skills-hardening.test.ts` | Name validation, frontmatter, sanitization |
| Context | `context-hardening.test.ts` | Token budget, truncation, trust boundaries |
| Inbox | `inbox-processing.test.ts` | Message state machine |
| Observability | `observability.test.ts` | Logger, metrics, alerts |
| Startup and signed setup | `runtime-command.test.ts`, `runtime-dispatch.test.ts`, `signed-setup.test.ts`, `cli-backend.test.ts` | Command grammar, guarded profiles, signed test doubles, creator reads and writes |
| Local runtime | `local-runtime.test.ts`, `local-cycle.test.ts`, `local-heartbeat.test.ts`, `local-tools.test.ts`, `local-inference.test.ts` | Lifecycle, restart, model calls, state-only scheduling and notes |
| Fork and migration | `branding.test.ts`, `runtime-env.test.ts`, `state-dir-startup.test.ts`, `state-dir-git.test.ts` | Command names, environment aliases, filesystem and Git behavior |
| Credit handling | `conway-credit-balance.test.ts`, `heartbeat-balance.test.ts`, `survival-unknown-balance.test.ts`, `orchestration/planner-context.test.ts` | HTTP decoding, failed reads, cached and zero balances, planner labels |
| Planning | `integration/plan-execute-flow.test.ts`, `integration/inference-failover.test.ts` | Goals, execution and provider fallback |

### Phase 1 test map

These 37 production TypeScript modules were added between the initial tree `43ef803` and
`069ad6e`. Each row links one directly importing Vitest suite and names a behavior it
checks. Links are relative to this checkout. This is a regression index, not a claim of
complete branch coverage. The original modules also have tests, including those above.

To reproduce the file inventory in a checkout with history:

```bash
git diff --no-renames --diff-filter=A --name-only 43ef803 069ad6e -- src packages \
  | grep -E '\.ts$' | grep -v '/__tests__/'
```

#### Startup and local runtime

| Module under `src/` | Test under `src/__tests__/` | Behavior checked |
|---|---|---|
| [`branding.ts`](src/branding.ts) | [`branding.test.ts`](src/__tests__/branding.test.ts) | Help, version and package commands agree. |
| [`runtime-env.ts`](src/runtime-env.ts) | [`runtime-env.test.ts`](src/__tests__/runtime-env.test.ts) | Current settings take priority over legacy names. |
| [`state-dir.ts`](src/state-dir.ts) | [`state-dir.test.ts`](src/__tests__/state-dir.test.ts) | Select the active root and detect a wallet left behind. |
| [`runtime-command.ts`](src/runtime-command.ts) | [`runtime-command.test.ts`](src/__tests__/runtime-command.test.ts) | Reject invalid combinations and preserve saved profiles. |
| [`runtime.ts`](src/runtime.ts) | [`runtime-dispatch.test.ts`](src/__tests__/runtime-dispatch.test.ts) | A fresh run selects local; failed startup removes signal handlers. |
| [`backends/index.ts`](src/backends/index.ts) | [`backend-capabilities.test.ts`](src/__tests__/backend-capabilities.test.ts) | Check a saved signer without creating a missing one. |
| [`backends/local-inference.ts`](src/backends/local-inference.ts) | [`local-inference.test.ts`](src/__tests__/local-inference.test.ts) | Pin the loopback model and refuse redirects and retries. |
| [`identity/local.ts`](src/identity/local.ts) | [`local-identity.test.ts`](src/__tests__/local-identity.test.ts) | Persist one non-signing ID and roll back incomplete creation. |
| [`heartbeat/local.ts`](src/heartbeat/local.ts) | [`local-heartbeat.test.ts`](src/__tests__/local-heartbeat.test.ts) | Honor active leases and allow only one concurrent tick. |
| [`agent/local-runtime.ts`](src/agent/local-runtime.ts) | [`local-runtime.test.ts`](src/__tests__/local-runtime.test.ts) | Interrupt a wait and reuse identity on restart. |
| [`agent/local-cycle.ts`](src/agent/local-cycle.ts) | [`local-cycle.test.ts`](src/__tests__/local-cycle.test.ts) | Roll back note and decision writes if the turn fails to persist. |
| [`agent/local-tools.ts`](src/agent/local-tools.ts) | [`local-tools.test.ts`](src/__tests__/local-tools.test.ts) | Only two note tools and three for the books, notes limited to the current local identity. |
| [`memory/bounded-token-count.ts`](src/memory/bounded-token-count.ts) | [`memory/bounded-token-count.test.ts`](src/__tests__/memory/bounded-token-count.test.ts) | Bound long encoder inputs without splitting surrogate pairs. |

#### Books and operating decisions

| Module under `src/` | Test under `src/__tests__/` | Behavior checked |
|---|---|---|
| [`ledger/command.ts`](src/ledger/command.ts) | [`ledger-command.test.ts`](src/__tests__/ledger-command.test.ts) | Reject malformed input; never initialize missing books. |
| [`ledger/ledger.ts`](src/ledger/ledger.ts) | [`ledger-journal.test.ts`](src/__tests__/ledger-journal.test.ts) | Isolate entity references and reject a changed journal retry. |
| [`ledger/reports.ts`](src/ledger/reports.ts) | [`ledger-reports.test.ts`](src/__tests__/ledger-reports.test.ts) | Separate profit, capital and spendable cash without double counting. |
| [`ledger/runway.ts`](src/ledger/runway.ts) | [`ledger-runway.test.ts`](src/__tests__/ledger-runway.test.ts) | Count whole days without inventing runway at zero burn. |
| [`ledger/tools.ts`](src/ledger/tools.ts) | [`ledger-tools.test.ts`](src/__tests__/ledger-tools.test.ts) | Reject non-operator sources before touching the books. |
| [`survival/balance.ts`](src/survival/balance.ts) | [`survival-balance.test.ts`](src/__tests__/survival-balance.test.ts) | Unknown credit is not zero or a known debt. |
| [`survival/credit-cache.ts`](src/survival/credit-cache.ts) | [`credit-cache.test.ts`](src/__tests__/credit-cache.test.ts) | Honor the five-minute limit without renewing the timestamp. |
| [`survival/startup-topup.ts`](src/survival/startup-topup.ts) | [`survival-unknown-balance.test.ts`](src/__tests__/survival-unknown-balance.test.ts) | A failed credit reading cannot trigger a startup purchase. |
| [`survival/operating.ts`](src/survival/operating.ts) | [`survival-operating.test.ts`](src/__tests__/survival-operating.test.ts) | Allow zero-cash bootstrap only with usable capacity and services. |
| [`survival/local.ts`](src/survival/local.ts) | [`survival-local.test.ts`](src/__tests__/survival-local.test.ts) | Read parent cash only; retain the local cooldown across restart. |

#### Signed inference and tool access

| Module under `src/` | Test under `src/__tests__/` | Behavior checked |
|---|---|---|
| [`inference/anthropic.ts`](src/inference/anthropic.ts) | [`inference/anthropic.test.ts`](src/__tests__/inference/anthropic.test.ts) | Translate native tool calls and preserve result IDs. |
| [`inference/provider-error.ts`](src/inference/provider-error.ts) | [`inference/provider-error.test.ts`](src/__tests__/inference/provider-error.test.ts) | Distinguish quota failures from billing and authentication errors. |
| [`inference/quota.ts`](src/inference/quota.ts) | [`inference/quota.test.ts`](src/__tests__/inference/quota.test.ts) | Share reservations across clients without crossing providers. |
| [`inference/signed-profile.ts`](src/inference/signed-profile.ts) | [`inference/signed-profile.test.ts`](src/__tests__/inference/signed-profile.test.ts) | Do not replace a missing local endpoint with a hosted target. |
| [`inference/signed-runtime.ts`](src/inference/signed-runtime.ts) | [`inference/signed-runtime.test.ts`](src/__tests__/inference/signed-runtime.test.ts) | Share one provider snapshot across agent, planner and worker. |
| [`agent/tool-capabilities.ts`](src/agent/tool-capabilities.ts) | [`tool-capabilities.test.ts`](src/__tests__/tool-capabilities.test.ts) | Reject stale eligibility before queuing an approval. |
| [`approvals/command.ts`](src/approvals/command.ts) | [`approval-command.test.ts`](src/__tests__/approval-command.test.ts) | Only decide pending rows; never create the database. |
| [`approvals/policy-rule.ts`](src/approvals/policy-rule.ts) | [`approval-policy.test.ts`](src/__tests__/approval-policy.test.ts) | Bind worker grants to a task and stop on missing storage. |
| [`approvals/queue.ts`](src/approvals/queue.ts) | [`approval-queue.test.ts`](src/__tests__/approval-queue.test.ts) | Consume once across connections; preserve denials on restore. |

#### Portable state

| Module under `src/` | Test under `src/__tests__/` | Behavior checked |
|---|---|---|
| [`state/checkpoint.ts`](src/state/checkpoint.ts) | [`checkpoint.test.ts`](src/__tests__/checkpoint.test.ts) | Restore local data offline, keep signed data dormant and refuse collisions. |
| [`state/checkpoint-db.ts`](src/state/checkpoint-db.ts) | [`checkpoint-db.test.ts`](src/__tests__/checkpoint-db.test.ts) | Include committed WAL data and upgrade only the staged copy. |
| [`state/checkpoint-archive.ts`](src/state/checkpoint-archive.ts) | [`checkpoint-archive.test.ts`](src/__tests__/checkpoint-archive.test.ts) | Reject a wrong key or modified archive before extraction. |
| [`state/checkpoint-files.ts`](src/state/checkpoint-files.ts) | [`checkpoint-files.test.ts`](src/__tests__/checkpoint-files.test.ts) | Omit private names and reject links and nested repositories. |
| [`state/checkpoint-git.ts`](src/state/checkpoint-git.ts) | [`checkpoint-git.test.ts`](src/__tests__/checkpoint-git.test.ts) | Keep branches, tags and dirty files without moving Git configuration. |

**Cross-module checks.** The [dispatch integration](src/__tests__/integration/approval-dispatch.test.ts)
uses two connections to a temporary SQLite database. It sends the request through real
capability and policy checks and the operator command handler, but the only tool is a spy.
The [restart test](src/__tests__/checkpoint-resume.test.ts) kills a disposable local process,
uses the surviving files to take a checkpoint, deletes the source home and resumes from
that checkpoint. It cannot recover work lost before a durable snapshot. The [offline setup
check](src/__tests__/offline.test.ts) covers fetch and socket refusal, not OS-level isolation.

---

## Build and CI

Use the fork's [source build](DOCUMENTATION.md#quick-start) from the repository root. The
workspace pins pnpm 10.28.1; use Node 22. Strict TypeScript targets ES2022 with NodeNext
resolution and ESM. [Install frozen dependencies](DOCUMENTATION.md#quick-start) before the
checks below. Use a disposable Linux environment, Git and no real credentials. The
[Vitest setup](src/__tests__/offline.ts) blocks external fetch URLs and explicit external
socket hosts in workers. Some tests start subprocesses or use loopback fixtures. Block
outside traffic separately and do not run in a real installation.

```bash
(
  set -eu
  work_home=$(mktemp -d)
  trap 'rm -rf -- "$work_home"' EXIT
  export HOME="$work_home"
  pnpm typecheck            # root sources, not tests
  pnpm run typecheck:tests  # strict root sources and tests, no emit
  pnpm build                # runtime and workspace CLI
  pnpm test                 # unfiltered Vitest suite
)
```

For a focused check use `pnpm exec vitest run src/__tests__/integration/approval-dispatch.test.ts`
inside the same isolation. For a time-limited bench use `pnpm exec vitest run --shard=1/6`
through `--shard=6/6`, each against the same tree with a fresh home. Check every exit and
sum the per-file totals. A subset, a typecheck or a report alone cannot establish a full pass.

- `bash scripts/colab/setup.sh` prepares the toolchain and frozen install on Linux.
  `bash scripts/colab/test.sh` runs the ordinary typecheck, build and Vitest. Inspect the stage results and
  totals, not just the wrapper's exit code. `pnpm run test:security` and `pnpm run test:financial`
  select tests by name with `-t`.
- [CI](.github/workflows/ci.yml) runs on pushes and pull requests for Node 20 and 22. It
  installs with a frozen lockfile and runs the ordinary typecheck, not `typecheck:tests` or the
  build. The first test step runs the whole suite. The second one selects the security, policy and
  money tests by name with `-t`. A step that runs longer than its `timeout-minutes` fails. The
  audit job is non-blocking, so read its log.
- [Release checks](.github/workflows/release.yml) on `v*` tags typecheck, test and build.
  They are not a package publishing step. The upstream `scripts/automaton.sh` installer is
  not an AFTERZERO installation path. The soak script is not a routine verification command.

---

## Module Dependency Graph

```
index.ts
  |
  +-> approvals/command -> approvals/queue
  +-> runtime-command -> runtime (dispatch)
  |     +-> ledger/command -> ledger/{tools, ledger, reports, runway}
  |     +-> own-wallet/command -> own-wallet/{sealed-key, record, sync, node, history, payments, release, send}, state/{local-installation, private-paths}
  |     +-> proposals/command -> proposals/{store, decide}, own-wallet/history, state/local-installation
  |     |     +-> proposals/decide -> ledger/ledger
  |     +-> state/checkpoint -> checkpoint-{archive, db, files, git}
  |     |     +-> approvals/queue, ledger/reports, state/database
  |     +-> agent/local-runtime -> agent/local-cycle
  |     |     +-> identity/local, heartbeat/local, agent/local-tools -> proposals/{store, views}
  |     |     +-> backends/local-inference, agent/context, state/database
  |     |     +-> survival/{local, operating}, ledger/reports
  |     +-> backends/index -> signed run, or explicit signed setup and maintenance
  +-> branding, state-dir
  +-> identity/{wallet, chain, provision, siws}
  +-> config
  +-> state/{database, schema}
  +-> conway/{client, inference}
  +-> inference/signed-runtime -> inference/{signed-profile, provider-registry, inference-client}
  |     +-> inference/{quota, provider-error, anthropic}
  +-> survival/startup-topup -> survival/balance, conway/topup
  +-> heartbeat/{daemon, config}
  |     +-> heartbeat/{scheduler, tasks, tick-context}
  |           +-> conway/{credits, x402}
  |           +-> soul/reflection
  |           +-> inference/registry
  |           +-> replication/{lifecycle, health, cleanup, lineage}
  |           +-> observability/{metrics, alerts}
  +-> agent/loop
  |     +-> agent/{tools, system-prompt, context, injection-defense}
  |     +-> agent/{tool-capabilities, policy-engine, spend-tracker}
  |     |     +-> approvals/policy-rule -> approvals/queue
  |     |     +-> agent/policy-rules/{authority, command-safety, financial, path-protection, rate-limits, validation}
  |     +-> survival/{balance, credit-cache}
  |     +-> inference/{router, registry, budget}, ollama/discover
  |     +-> orchestration/{orchestrator, local-worker, planner-context}
  |     |     +-> inference/{inference-client, provider-registry}
  |     |     +-> agent/{harness-registry, worker-inference-bridge}
  |     +-> memory/{retrieval, ingestion}
  |     |     +-> memory/{working, episodic, semantic, procedural, relationship, budget}
  |     +-> conway/{credits, x402}
  |     +-> state/database
  +-> social/client
  +-> skills/loader
  +-> git/state-versioning
  +-> observability/logger
```

This is a map of the main runtime paths, not every import. The creator CLI is a separate consumer of the root package exports.


E4d adds [executeRound](src/economy/work/execute.ts) to that same private service, only in `execute`/`execute-once` modes. The optional reader observation hook retains this round’s successful source pages in bounded memory, never prompts or public storage. It recomputes facts with protected closed judgments, checks the acceptance basis and current request revision/step, current local identity/epoch, policy, source rights/AI/terms, actual deadline/hours, books/cash and capacity before claim and between children. Children never hold the agent writer lock. Registry v4 claims precede execution; verified/failed outcomes and terminal capacity release share a protected transaction. Public metadata publication retries separately. Completed bases are removed from future planning, including after public DB replacement; genuinely revised bases may be judged anew. Only the existing reviewed CSV cleaner and independent audit run. No shell, customer program, delivery or external operation is dispatched. In these modes E4e.1 narrows what is taken: `canTake` also asks the read log (`nextReads`) and the hours for a possible second look before the deadline, and `WorkRegistry.room()` limits the places to the free result slots. E4e.2 adds [delivery.ts](src/economy/work/delivery.ts), a pure builder of the package, and [delivery-records.ts](src/economy/work/delivery-records.ts) with registry version 5: the append-only `deliveries` chain (`packed`, `withdrawn`). A withdrawal and the deletion of its result are one transaction; the row of the execution then holds `{"removed":true}` and is checked by the digest of its other fields. E4e.3 gives [readSource](src/economy/work/find.ts) the hook `arrived`, called with a page before any question to the model. `Looks` and `hold` in delivery.ts decide there, from the registry, today's limits and the ad, whether a package may go out now, once for each job and request in a round. They store nothing. The hook `observe` keeps a file only for an ad that may be taken, and `urgent` holds the questions back in the last ten minutes in which a finished job can still be looked at, if a page of its source may still come by then. E4f.1 adds registry version 6 and [sending-records.ts](src/economy/work/sending-records.ts): the append-only `sendings` chain (`sending`, then `absent`, `delivered` or `refused`; after a delivery `accepted` or `rejected`, and `paid`). `startSending` notes a package before it leaves and binds its request to that one result for good. `settleSending` notes what is known of it, and a receipt or a refusal deletes the result in the same transaction. The order of the steps is checked twice, by the trigger `sending_next` and by the replay. `over()` says what is never taken again, for the look, the plan and `take` alike. E4f.2 adds the way out, only in `deliver`/`deliver-once`. The hook `arrived` is waited for, and `readSource` hands it the source it reads, so what goes back uses the same `GuardedOrigin`, origin and pace. [sending.ts](src/economy/work/sending.ts) has one `Outbox` for each round: `ask` puts the question once in a read, before `Looks` decides, and `send` takes what `Looks.page` lets out. For each package it writes the file, calls `startSending`, asks `hold` once more as the last thing before the call, and notes with `settleSending` only what is certain. [deliveries-http.ts](src/economy/work/deliveries-http.ts) holds the closed form of both calls and turns a word of the service into an outcome or into nothing. [sent-files.ts](src/economy/work/sent-files.ts) keeps the packages as they went out; `kept()` of the registry says which still have a use, and every start and every round deletes the others. The key comes from the registry's own number, which is published nowhere, only as a digest for another purpose. `canTake` takes no job of a source that did not answer the question in this round (`no_service`). What comes after a receipt (E4f.3) belongs to `FollowUp`: one lives as long as the program and is handed to the `Outbox` of each round; without it an outbox asks about open packages only. `Outbox.payments` runs when everything else of the round is done. [payment.ts](src/economy/work/payment.ts) reads one named transfer over `GuardedOrigin` and answers with null or one code. A node on the port of a source is not asked, because nobody is a witness for his own payment, and after 30 seconds the round asks it nothing more. The registry checks payer, sum and single use once more when `paid` is noted.
