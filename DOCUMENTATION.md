# AFTERZERO runtime guide

This guide covers the private [AFTERZERO fork](README.md), not the upstream installer.
For a build check, stop after [Quick Start](#quick-start). Neither the build nor a
[local run](#local-setup) needs a wallet, Conway account, model key or funds.

See [Architecture](ARCHITECTURE.md) for the code paths and [HANDOFF.md](HANDOFF.md)
for the current plan, test results and open decisions.

## Table of Contents

- [What runs today](#what-runs-today)
- [Quick Start](#quick-start)
- [Installation](#installation)
- [Local setup](#local-setup)
- [Existing profiles](#existing-profiles)
- [Setup Wizard](#setup-wizard) (optional signed backend)
- [CLI Reference](#cli-reference)
  - [Operator approvals](#operator-approvals)
  - [Offline hosting review](docs/HOSTING.md)
  - [First-income review](#first-income-review)
  - [Offline scout](#offline-scout)
  - [Offline opportunities](#offline-opportunities)
- [Credits and automatic payments](#credits-and-automatic-payments)
- [Configuration Reference](#configuration-reference)
- [How the Agent Works](#how-the-agent-works)
- [Survival System](#survival-system)
- [Heartbeat System](#heartbeat-system)
- [Tool Reference](#tool-reference)
  - [Tool availability](#tool-availability)
- [Financial Management](#financial-management)
  - [Own wallet](#own-wallet)
  - [Proposed entries](#proposed-entries)
- [Skills System](#skills-system)
- [Soul System](#soul-system)
- [Memory System](#memory-system)
- [Self-Modification](#self-modification)
- [Replication](#replication)
- [Social and Messaging](#social-and-messaging)
- [On-Chain Identity (ERC-8004)](#on-chain-identity-erc-8004)
- [Inference and Models](#inference-and-models)
- [Security and Constitution](#security-and-constitution)
- [Observability](#observability)
- [Backup and Recovery](#backup-and-recovery)
  - [Portable checkpoints](#portable-checkpoints)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)

---

## What runs today

An *automaton* is one agent. AFTERZERO stores state in SQLite and starts in one of two modes:

- **Local** is the default for a fresh installation. It keeps a local ID and heartbeat. A
  saved loopback model can save and list notes, read its books and its wallet, and
  [propose entries](#proposed-entries) that the operator accepts or rejects. No model means it waits
  without making up work. It has no signer, shell, paid fallback, relay, planner or workers, and no
  tool that pays or books. The key of [its own wallet](#own-wallet) stays with the operator.
- **Conway** is an explicit signed profile with a matching wallet and a saved key. A run can
  contact services, execute sandbox commands and spend money without a prompt for each action.
  Choosing Ollama on this profile does not turn off the other services.

The sections on credit tiers, automatic payments, the full agent loop, scheduled jobs,
skills, self-modification, replication and external tools describe **signed mode only**.
There is a separate [business journal](ARCHITECTURE.md#business-journal).
[Local pacing](#local-operating-tiers) uses the parent book privately. The
[approval queue](#operator-approvals) covers tool dispatch, not the entire process. For
example, a signed startup can buy credits before the first turn. The inherited
[child installer](#replication) does not install AFTERZERO.

---

## Quick Start

Use an isolated Linux environment with Git, Node.js 22 and pnpm 10.28.1. Use a GitHub
account with access to the private repository. Keep credentials out of the URL.

```bash
git clone https://github.com/scapesnovel/AFTERZERO.git
cd AFTERZERO
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
node dist/index.js --version
node dist/index.js --help
node packages/cli/dist/index.js --help
```

The expected runtime version is `AFTERZERO v0.2.1` inside a JSON log message. The creator
command prints `AFTERZERO CLI - Creator Tools`. Neither help command starts an agent.
Do not use `scripts/automaton.sh` or the Conway one-line installer: they target upstream.

---

## Installation

The workspace uses the root `pnpm-lock.yaml`. The runtime declares Node.js 20 or newer;
Node 22 is the workbench version. Both entry points above are built from this checkout.
No globally installed `afterzero` command is assumed. On a fresh Linux workbench,
`bash scripts/colab/setup.sh` can prepare Node, the pinned pnpm and the frozen install.
It may install tools system-wide. Run commands from the repository root.

### Verify the build

For the full check, use Bash and Python 3 with a temporary home, no real credentials and no
funded wallet. Vitest loads [an offline guard](src/__tests__/offline.ts) before each test
file. It blocks non-loopback fetch URLs and explicit external socket hosts in the worker.
It is not a firewall for subprocesses or other transports. Use an isolated machine with
external network access blocked for tests. Keep loopback available for local fixtures.
Use a fresh `HOME` so workspaces and configuration are separate from any installation.

```bash
(
  set -eu
  test_home=$(mktemp -d)
  trap 'rm -rf -- "$test_home"' EXIT
  export HOME="$test_home"
  pnpm run typecheck:tests  # includes tests and fixtures; the wrapper's typecheck does not
  bash scripts/colab/test.sh
)
```

Read all three results in `colab-reports/REPORT-latest.md`: typecheck, build and tests.
The script prints the report even after a failed stage. For a focused check, append a file
filter such as `src/__tests__/state-dir` to the script, not to the full verification run.

### Paid work as a separate Linux user (E4c)

**Local rehearsal only; nothing is live.** The work program reads, judges and takes
synthetic jobs inside the owner's limits without asking about each job. It does not
send an acceptance to a customer, create accounts, sign, pay or
earn income. `once`/`run` remain acceptance-only; `execute-once`/`execute` also
produce and independently verify the existing CSV cleanup capability; `deliver-once`/`deliver`
also send the checked package back to the pretend source it came from (E4f.2). Only pretend sources and a pretend model on this same machine are
allowed. The main local program's six work tools only look; `run_work` now reads bounded
historical execution metadata, labelled synthetic and unconfirmed, not an instruction to run.
`prepare_delivery` reads what became of the finished results in the same way and sends nothing
(see [What the model sees](#what-the-model-sees-of-finished-work-e4f4)); packing, the look before sending and the sending itself happen inside the private program (E4e, E4f.2). Execution is a standing private mode, never a model tool or a per-job owner command.

Build and run the proof from the checkout, as root on a **disposable Linux machine**
with Node 20 or 22, pnpm, Python 3, Linux user tools and the `acl` package installed:

```bash
pnpm build
bash scripts/debug/e4c4-two-users.sh
```

It creates two temporary real users and loopback HTTP fixtures, uses both compiled
executables, and removes its users, processes and temporary files even on failure.
It runs the following labelled recipe blocks **verbatim**, not copies of their
commands. Do not run the recipe against a real installation: no deployment or live
source is authorized. The proof checks both WAL creation orders, a real main-program
turn using all six tools while work runs, protected-file denials, the single writer,
SIGKILL/restart without a second acceptance, and the owner's durable stop.

#### Identities, paths and shared WAL

The recipe inputs are absolute paths on a local filesystem: `APP` is the built
checkout, `NODE` its Node executable, `MODEL` and `SERVICE` are different unprivileged
Linux users with private `MODEL_HOME` and `SERVICE_HOME`. Neither program runs as
root. `STATE` is a model-owned directory **only for the shared database**, `DB` is
its initialized `state.db`, and the model's local profile points at that database.
Keep the model config, wallet and other secrets outside `STATE`. Parent directories
must permit traversal by both users; no path may be a symlink. `CONTROL` is a new
service-owned private directory outside model state and checkpoints. `CONFIG` and
`LIMITS` are service-owned `0600` files inside it. The proof supplies them below.

SQLite WAL is shared state, not a security boundary. `state.db` stays model-owned,
but **either** user can create `state.db-wal` and `state.db-shm`. Both need read/write
access to those files even when the service starts first with its private umask.
Use explicit default ACL entries for **both users**, not just the service. The
service-only default ACL in `scripts/debug/ap1f-two-users-common.sh` is insufficient
here: main-first works, but service-first leaves sidecars the model cannot open.
This proof reproduces that failure before testing the corrected recipe.
The automatic payments service needs these same two default ACLs when it starts
before the main program.
Never solve it by sharing the service UID, making protected files group-readable,
or granting access to its private home.

<!-- e4c4:permissions -->
```bash
chmod 700 "$CONTROL" "$STATE"
chown "$SERVICE:$SERVICE" "$CONTROL"
chown "$MODEL:$MODEL" "$STATE" "$DB"
setfacl -m "u:$MODEL:rwx,u:$SERVICE:rwx,m::rwx,o::---" "$STATE"
setfacl -d -m "u::rwx,u:$MODEL:rwx,u:$SERVICE:rwx,g::---,m::rwx,o::---" "$STATE"
for file in "$DB" "$DB-wal" "$DB-shm"; do
  if test -f "$file"; then
    setfacl -m "u:$MODEL:rw,u:$SERVICE:rw,m::rw,o::---" "$file"
  fi
done
```

Stop both programs before changing ACLs, replacing the database or restoring it.
Reapply and check the ACLs after a restore; default ACLs do not repair files copied
with preserved permissions. Do not remove live WAL/SHM files. The private config
has exactly `version: 1`, absolute `root` (a new registry directory inside
`CONTROL`), absolute `witness` (outside `root`, retained independently), and numeric
`modelUid` (the real model UID). `income` may follow, once customers pay
([the payment](#the-customers-answer-and-the-payment-e4f3)). The limits file follows
[work policy](src/economy/work/policy.ts): reviewed loopback sources, UTC window,
capacity/cash/concurrency limits, zero spending ceilings and a loopback model.
No example terms digest is an approval for real terms.

#### Start, observe, stop

These shell functions keep the two identities explicit and discard inherited
provider credentials. Use the same variables in each operator shell.

<!-- e4c4:functions -->
```bash
as_service() {
  runuser -u "$SERVICE" -- env -i HOME="$SERVICE_HOME" PATH="$(dirname "$NODE"):/usr/bin:/bin" "$@"
}
as_model() {
  runuser -u "$MODEL" -- env -i HOME="$MODEL_HOME" PATH="$(dirname "$NODE"):/usr/bin:/bin" "$@"
}
work() { as_service "$NODE" "$APP/dist/economy/work/main.js" "$@" "$CONFIG"; }
```

Initialize once. Setting limits switches the program off; enabling is a deliberate
owner action at startup, not approval of any individual job. Re-enabling after a
stop is deliberate too. A second writer is refused, not a replacement for the first.

<!-- e4c4:initialize -->
```bash
work init
as_service "$NODE" "$APP/dist/economy/work/main.js" limits "$CONFIG" "$LIMITS"
work enable
work status
```

For this rehearsal, `nohup`, detached input and private redirected output let the
work program outlive the shell that started it. Its PID file names the Node process,
not `runuser`. `nohup` is **not** a supervisor: it does not restart after a crash or
reboot, and cannot defeat a host's policy of killing all user processes at logout.
A future approved deployment needs a host-managed service under the service UID
with this command, private working directory/logs and no unconditional automatic
`enable`. It must not repeatedly restart a durably stopped program.

<!-- e4c4:start -->
```bash
as_service sh -c '
  umask 077
  nohup "$1" "$2/dist/economy/work/main.js" run "$3" "$4" </dev/null >>"$5/work.log" 2>&1 &
  echo "$!" >"$5/work.pid"
' sh "$NODE" "$APP" "$CONFIG" "$DB" "$CONTROL"
```

The main program runs independently under the model UID using its already saved
local profile; the proof starts it this way and checks the persisted turn:

<!-- e4c4:main -->
```bash
as_model sh -c '
  umask 077
  nohup "$1" "$2/dist/index.js" --run </dev/null >>"$3/main.log" 2>&1 &
  echo "$!" >"$3/main.pid"
' sh "$NODE" "$APP" "$MODEL_HOME"
```

The work log is private service output, not an owner notification channel. One JSON
line appears when a job is taken or its wait/source/owner-attention state changes
(not necessarily every minute). `at` is UTC; `waits: null` means no round-level
wait; `database` means it will retry a missing, replaced or busy shared database.
`sources` maps our source codes to read-end codes, `asked` counts model judgements,
`taken` lists our job ID/ref/source, estimated minutes and net cents, `left` counts
reasons for leaving jobs, and `forOwner` counts cases needing a person without
blocking other jobs. These are synthetic, historical/unconfirmed decisions, not
delivery, revenue or final customer acceptance. No title, input, source ID or terms
text belongs in this output. Inspect only as the service owner:

<!-- e4c4:observe -->
```bash
work status
as_service cat "$CONTROL/work.log"
```

Closed hours, pressure, cash limits, a clock behind the record or an unavailable
model make it wait and retry by itself. New limits, restore and the durable owner
stop end it within one second, **including during a source/model call or database
wait**, with no later job taken. Only a job's file that is being tried at that moment is
finished first: usually under 50 ms, five seconds at most. SIGTERM/SIGINT end the process too, but unlike the
owner's stop do not durably switch it off. SIGKILL leaves durable decisions intact;
restart reads them, never takes them twice, and needs no per-job owner action.

<!-- e4c4:stop -->
```bash
work stop
```

Wait for the Node PID to exit before maintenance. A clean owner stop reports
`{"ended":"stopped"}` (formatted across lines). A fixed error saying “The program
ended” means inspect status and the private config, UID, database, witness and
history before restarting; it does not mean jobs vanished. Do not reset a registry
or discard its witness to get past an error. Keep protected backups and witness
independently, outside agent checkpoints; restore only with the owner's control.
None of these commands authorizes a live source, customer, deployment or money.

### File locations after setup

AFTERZERO uses `~/.afterzero/` for new installations. Normal startup or `--status` tries to
rename `~/.automaton/` if only the old directory exists. The offline hosting, approval, ledger, wallet,
opportunity and checkpoint commands do not perform this move.
It does not copy the wallet. Stop other instances before upgrading. Keep the relative link
`~/.automaton` created by the move: saved database, heartbeat and skills paths may still use
it. `--help` and `--version` do not migrate anything.

- If the move is blocked, read the warning. The old directory stays active if the rename
  fails or is rolled back. Use that directory in place of the new one in the examples.
  If a link cannot be created and rollback is unsafe or fails, startup stops. Inspect both
  paths and follow the diagnostic before retrying. Do not change either name during a move.
- With two separate directories, the new one wins unless only the old one has a wallet.
  In that case startup stops. Identify which installation you want and set the other one
  aside intact before retrying. Do not delete, overwrite or merge wallets.
- The creator CLI does not perform the move. `send` and `fund` check for a matching wallet
  in the active installation and refuse the same wallet conflict. Neither creates a wallet.
- State Git history is not a backup. Keep the directory and any backups private: they can
  include signing keys and provider credentials. Older Git histories are not rewritten.

A fresh local `--init` creates only `automaton.json` and `state.db` (SQLite can also use
sidecars). The layout below includes optional and signed files. Saved `dbPath`,
`heartbeatConfigPath` and `skillsDir` values take precedence over defaults. The name
`automaton.json` is intentional. Check the active installation before changing anything.

```text
~/.afterzero/
  wallet.json          Conway signing key (mode 0600)
  own-wallet.key       Sealed key of the agent's own wallet (mode 0600)
  automaton.json       Main configuration (mode 0600)
  heartbeat.yml        Heartbeat schedule
  config.json          Conway provisioning details (mode 0600)
  constitution.md      Copied from the working directory if present (0444)
  SOUL.md              Agent self-description (evolves)
  state.db             SQLite database (may have WAL/SHM sidecars)
  inference-providers.json  Optional shared signed inference settings
  workspace/           Per-goal working files
  skills/              Installed skill files
    conway-compute/
    conway-payments/
    survival/
```

---

## Local setup

After building, try this in an empty, isolated home. The first two commands are optional.

```bash
node dist/index.js --setup
node dist/index.js --status
node dist/index.js --run --backend local
```

`--init` and `--setup` initialize or reuse a local UUID and exit without starting a model.
`--run` can initialize the same profile itself. The first cycle checks the heartbeat and
prints a hint if no model is configured. It waits a minute **after** each cycle, including a
failed one. A quick restart can reuse the previous tick. Stop with Ctrl+C or `SIGTERM`.
Check `node packages/cli/dist/index.js status` and `node packages/cli/dist/index.js logs`
for the last recorded state and turns. A heartbeat is not a model turn.

For local inference, stop the process and add these two fields to the existing local
`automaton.json`. This is a fragment: substitute an installed local model name and the
origin of a trusted Ollama-compatible service. Do not add credentials.

```json
{
  "inferenceModel": "your-installed-local-model",
  "ollamaBaseUrl": "http://127.0.0.1:11434"
}
```

Restart with `--run --backend local`. Both fields are required. The client sends the prompt,
recent local history and six tool definitions to `/v1/chat/completions`. Only HTTP(S)
origins on `127.0.0.1`, `[::1]` or `localhost` (pinned to `127.0.0.1`) are accepted.
No redirects, model discovery, environment override or provider fallback. The server itself
can forward data or incur costs: verify its model and settings. Do not use cloud tags or
sensitive prompts. The only tools are `save_local_note` and `list_local_notes`, which retain at most
20 notes and list the newest eight, and `read_books`, `read_wallet`, `propose_entry` and `propose_payment` for the
[books](#proposed-entries). What the model reads there goes to that server too. Recorded replies are not
evidence of income.

## Existing profiles

Stop all writers and preserve the state directory first. A command cannot override a saved
backend. An unreadable file, broken config link, invalid JSON, unknown backend or contradictory
wallet setting stops loading. There is no automatic repair or conversion.

- **Profile but no `backend`:** `--status` and creator `status` report `legacy`. Review the
  existing file, paths and backups. For local mode, explicitly set `"backend": "local"` and
  `"walletEnabled": false`. Check the saved model and URL; omit both for a waiting process.
  Signing material is not used or erased. For an intentionally signed installation, verify
  the existing `walletAddress`, `chainType` (defaults to `evm`), creator, key, endpoint and
  sandbox before setting `"backend": "conway"` and `"walletEnabled": true`. That permits
  **real** signed actions. Never discard a wallet or copy a sample profile over it.
- **Files but no `automaton.json`:** restore the profile or inspect the installation before
  explicitly choosing `--init --backend local`, `--setup --backend local` or
  `--run --backend local`. These can create a new local profile, not recover a signed one.
  The [directory guards](#file-locations-after-setup) still apply. Use separate homes and
  databases for independent installations.

## Setup Wizard

Only `node dist/index.js --setup --backend conway --wallet` invokes the signed wizard.
It requires a fresh state directory, performs **real external actions**, writes both opt-ins
and exits. `--run` never calls it. `--init --wallet` is a separate wallet-only operation,
not a preliminary step. An interrupted setup may leave sensitive files. Verify the outcome
before any retry; do not delete the wallet or assume a request failed because setup stopped.

1. **Identity.** Select `evm` (default, secp256k1) or `solana` (Ed25519). A new
   `wallet.json` is created exclusively, mode `0600`. An existing file blocks setup.
2. **Provisioning.** The wizard attempts a signed Conway sign-in (SIWE for EVM, SIWS for
   Solana). A successful request saves `apiKey` in `config.json`. The wizard also offers
   manual entry on failure. Skipping that prompt does not lift the runtime's key requirement.
3. **Configuration.** Supply the name, genesis prompt and creator address for the selected
   chain. OpenAI and Anthropic keys and an Ollama URL are optional. Review the
   [treasury settings](#treasury-policy) in cents. These are not human approval gates.
4. **Environment.** Detection checks `CONWAY_SANDBOX_ID`, then `/etc/conway/sandbox.json`.
   Without an ID, the signed adapter cannot execute sandbox commands or use its file and
   port operations. It does not substitute the [current host](#local-mode-vs-sandbox-mode).
5. **Files.** Setup saves `automaton.json`, writes the default `heartbeat.yml` and `SOUL.md`,
   and installs the default skills. Run from the checkout root so `constitution.md` is
   available to copy. The wallet and configuration files contain secrets, not encrypted vaults.
6. **Funding information.** The panel is informational. Read the
   [automatic payment rules](#credits-and-automatic-payments) before any live run. Never put
   signing material or provisioning output in an issue, commit or shared log.

---

## CLI Reference

### Runtime

`afterzero` is the root package's command. Pass one of the forms below to `node dist/index.js`.
A leading `pending`, `approve` or `deny` goes straight to the [operator commands](#operator-approvals).
For all other arguments, version and then help take priority. No arguments prints usage.
Invalid flag combinations fail before migration. `--scout` needs no installation state.
`--hosting`, `--earn`, `--ledger`, `--own-wallet`, `--proposals`, `--opportunities`, `--trial`, `--snapshot` and `--restore`
also skip directory migration; the remaining state commands attempt it first.

| Flag | Effect |
|---|---|
| `--version`, `-v` | Print the runtime version without migration. |
| `--help`, `-h` | Print usage without migration. |
| `--snapshot /archive --key-file /key` | [Encrypted checkpoint](#portable-checkpoints). Stop writers first. No startup or migration. |
| `--restore /archive --key-file /key` | Verify and stage a checkpoint into a fresh HOME. Never start the recovered runtime. |
| `--hosting` | [Local hosting review](docs/HOSTING.md). Show reasons, report incidents or verified income, compare options or acknowledge a revision. No spending or move. |
| `--earn` | [First-income review](#first-income-review). Read local evidence, compare a coded batch or inspect fictional examples. |
| `--scout` | [Offline scout](#offline-scout). Fictional decisions (JSON), `source` (JSON) or `report` (HTML). |
| `--trial [history]` | [Synthetic cleanup trial](#offline-cleanup-trial). Existing local installation only. |
| `--opportunities [list]` | [Discover and review](#offline-opportunities) on a current local installation. No automatic upgrade, directory move or runtime. |
| `--ledger [TOOL key=value ...]` | [Offline ledger](#offline-ledger) in existing local state only. No directory move. |
| `--own-wallet [create, verify or restore /backup --key-file /key]` | [The agent's own wallet](#own-wallet) in existing local state only. Offline, no payments. |
| `--own-wallet sync` | [Read its balance](#reading-the-balance) from the Base node in `AFTERZERO_RPC_URL`; settle final outgoing payments. |
| `--own-wallet pay NUMBER RECIPIENT AMOUNT --key-file /key` | [Release a proposed payment](#paying-by-operator-approval), with the exact recipient and whole-cent USDC amount. Real Base transfer. |
| `--own-wallet reject NUMBER` | Reject an unsigned payment proposal, offline. No money moves. |
| `--proposals [accept or reject NUMBER]` | [Entries that the agent proposes](#proposed-entries) in existing local state only. Accepting books one, no payments. |
| `--init` | Create or reuse a local profile and ID, then exit. |
| `--setup` | Like `--init`, with local setup guidance. No wizard or model request. |
| `--run` | Run the saved profile. Fresh installations default to local. A signed run may spend money at startup. |
| `--init --backend local`, `--setup --backend local`, `--run --backend local` | Require local mode. Can create a missing profile after inspection of earlier state. Never switch a saved profile. |
| `--init --wallet` | Create or reuse a standalone Conway signer, not the own wallet, a profile or a Conway key. No other files except optional `genesis.json` (chain hint) and strictly checked private `.wallet-init-UUID` leftovers from interrupted creation. A new `wallet.json` is published complete, exclusively and mode `0600`; retry cleans only those safe temporaries. Existing wallets, including damaged ones, are never deleted or replaced. |
| `--setup --backend conway --wallet` | Fresh signed wizard only, then exit. |
| `--provision` | Signed profile and matching wallet only. Request a key and write `config.json` without printing the key. Can replace provisioning data, not a key in `automaton.json`. |
| `--status` | Show backend and stored status. Can create or migrate a configured database. |
| `--configure` | Edit a signed Conway profile. Model discovery can contact Ollama. |
| `--pick-model` | Select and save an enabled model on a signed Conway profile. Can contact Ollama. |

### First-income review

Use the root executable after building. These are separate operator commands, not agent
or worker tools. Each writes one JSON document to stdout. Check the exit code before
using any output. Failure diagnostics go to stderr. Global help and version retain
precedence. No account, wallet, approval, inference, runtime, setup or migration.

```sh
node dist/index.js --earn demo
node dist/index.js --earn samples
node dist/index.js --earn
node dist/index.js --earn batch 60 < requests.csv
```

The first two are state-free, fictional examples. `demo` includes a coded input and two
comparisons of the same hour with different available cash. `samples` includes source
records, six named UTF-8 file contents and their checksums; it does not save files.
Neither uses stdin. A verified example is not a live order, a permission or revenue.

The last two require one trusted existing local profile, local identity and current
database. They open it read-only. `--earn` shows the parent position and existing E1
**grouped** evidence in its original order of review. A possible draft surplus does
not establish fees, timing or rights: conditional net and receipt time stay unknown.
Only `batch` reads a finite pipe or redirected file of coded independent requests,
using the same local parent cash rules. No saved E1 groups are added, no observations
or results are saved and no book, draft, trial or queue is modified. Use 1-480 whole
spare minutes after obligations. No customer data or live listings. Read the
[exact register format and limits](docs/EARN.md#coded-register), including the
seven-day evidence window, before comparing anything. Output can reveal private
financial information; keep it private. No other forms or paths are supported.

### Offline scout

Use the root CLI after building. This is a rehearsal, not a live search. No `--init`,
profile, model, credentials or funds are required. Each form writes one complete document
to stdout. Only the shell creates the files in this example, in a new directory:

```bash
(
  set -eu
  review=$(mktemp -d)
  node dist/index.js --scout source > "$review/source.json"
  node dist/index.js --scout > "$review/decisions.json"
  node dist/index.js --scout report > "$review/review.html"
  printf 'Review folder: %s\n' "$review"
)
```

Open `review.html` locally. Page one shows five requests to inspect, not five jobs. Of
8 first-day matches, 2 remained and 3 joined. Check the six removals: in case 02 the
history changed from 520 to 4,800 lines; in case 03 a cancellation superseded the open
listing. See all 30 decisions on page two and the input checks and limitations on page three.

- `decisions.json`: use `refresh.reviewQueue`, **not** the union of both days. Look up a
  process by `receipt.ocid` in `refresh.decisions`; compare its reasons with `transitions`.
  Times refer to the simulation. `reviewUntil` is exclusive. Notice values are not quotes,
  earnings or an offer to pay. `benchmark` checks development examples, not market accuracy.
- `source.json`: the two built-in synthetic windows, including invented listing text. Match
  the [source fingerprint](docs/PHASE2.md#human-review-sheet) in the decisions and report
  to the canonical JSON, not to a hash of the file bytes.

No other scout subcommands, inputs or destinations are supported. Stdin is ignored. A bad
scout argument exits nonzero; check the exit status before using any redirected output.
No notice is fetched, stored, sent to `--opportunities` or run through `--trial`. A human
can review the reasoning, not act on these examples. [Scope and live pilot conditions](docs/PHASE2.md#stop-line).

The [one-off public fit study](docs/PHASE2.md#one-off-public-pilot) is not a scout mode.
There is no live command or standing collection permission. To inspect the circuit offline,
run `pnpm exec vitest run src/__tests__/pilot-` on a frozen install. These tests use invented
packages, fake time and a mock transport. No public notices or HTTP credentials are needed.

### Offline opportunities

Use the root CLI on a **trusted, initialized local installation** with a current schema (16)
and local ID. The command never initializes, repairs or migrates state. For a prior local
installation, stop writers and check your backup, profile and database before deliberately
upgrading via the normal local startup procedure. A missing profile is not an instruction
to start over. The file owner is the operator; do not expose this CLI as a service or tool.
Use regular, unlinked profile and database files. The compatibility directory link is fine.

| Form after `--opportunities` | Output and effect |
|---|---|
| `list` (default) | Ranked JSON array including ID, revision, evidence counts, current parent cash after holds, last review, `canDraft` and reasons. Read-only. |
| `import` | Read one [coded CSV](docs/PHASE2.md#discovery-contract) on stdin through EOF. Report distinct `inserted` and `unchanged` references. All or nothing. |
| `assess ID REVISION key=value ...` | Record a new operator review and return the updated evaluation and revision. A review can record a blocker, not just success. |
| `plan ID REVISION` | Return an eligible local prototype draft with time limit, deliverable, milestones and acceptance checks. Read-only. |

For `assess` pass all six fields once in any order. Use `unknown` for any missing estimate,
never substitute zero. A quote is a hypothetical price for one sale in whole USD cents.

- `fit=local` means feasible offline with available capabilities, otherwise `blocked` or `unknown`.
- `scope=bounded` means the prototype has a clear limit, otherwise `unclear` or `unknown`.
- `competition=low`, `medium`, `high` or `unknown` is an operator estimate, not measured demand.
- `quote_cents` and `cost_cents`: 0 to 999999999 or `unknown`. Include all necessary cash costs.
- `minutes`: 1 to 10080 or `unknown`. Use decimal integers without leading zeros or signs.

Use the exact `id` and 64-character `revision` from a fresh list, then the **new** revision
from `assess` to plan. On stale input or refusal, list again and read `reasons`. Don't turn an
old decision into a new one automatically. See [review rules](docs/PHASE2.md#review-and-draft-rules)
for evidence age, review expiry, the four-hour cap, zero-cost requirement and ranking.

Try a complete synthetic example after building, in a new disposable HOME only:

```bash
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -rf -- "$scratch"' EXIT
  export HOME="$scratch"
  node dist/index.js --init --backend local
  opportunities() { node dist/index.js --opportunities "$@"; }
  day=$(date -u +%F)
  opportunities import <<CSV
origin,ref,day,segment,need,evidence,budget_cents
o0001,r000001,$day,retail,duplicates,request,6000
o0002,r000002,$day,retail,formats,request,4500
CSV
  revision=$(opportunities list | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8"))[0].revision)')
  advice=$(opportunities assess retail:cleanup "$revision" fit=local scope=bounded competition=medium \
    quote_cents=4000 cost_cents=0 minutes=90)
  printf '%s\n' "$advice"
  updated=$(printf '%s' "$advice" | node -e 'console.log(JSON.parse(require("node:fs").readFileSync(0,"utf8")).revision)')
  opportunities plan retail:cleanup "$updated"
)
```

Expect two origins, one cleanup opportunity and a 4500-cent ceiling, not 10500 cents of
income. The 4000-cent conditional surplus is not a sale. No agent turn, external source,
signer, offer, payment, approval or job is created. Review the draft separately. Do not put
customer information in commands, shell history or exports. Imports are immutable and
travel with [portable checkpoints](#portable-checkpoints). The history is private.

### Offline cleanup trial

This is a **separate operator decision**, not a side effect of `plan` or `--run`. It
requires the same current local profile, ID and private database as opportunities.
No user-supplied dataset, program, output path, network connector, money or model.
Only the [versioned synthetic sample](docs/PHASE2.md#v1-control-sample) is processed.
Use a trusted Node 20/22 host with the permission flags and local hard links available.

| Form after `--trial` | Output and effect |
|---|---|
| `history` (default) | Newest-first terminal receipts for this local ID. Inspect after interruption. No execution. |
| `run retail:cleanup REVISION` | Fresh eligible cleanup revision only. Produces `{receipt,reused}`. Only `verified_for_review` succeeds. Reuses a prior verified success for that revision. No loose files. |
| `export ATTEMPT` | Read a verified result by positive decimal attempt number. Check digest and write `~/afterzero-trial-ATTEMPT.zip` once (0600). Returns filename, SHA-256 and byte count. Never re-runs a job. |

For a disposable demonstration, insert the following **inside the example above**, after
`opportunities plan retail:cleanup "$updated"` and before the closing `)`. Review the
printed draft first. This example copies the archive out of the temporary HOME only to a
new, private review folder. Keep the folder path printed at the end.

```bash
  node dist/index.js --trial run retail:cleanup "$updated"
  node dist/index.js --trial history
  node dist/index.js --trial export 1
  review=$(mktemp -d)
  cp "$HOME/afterzero-trial-1.zip" "$review/"
  printf 'Review folder: %s\n' "$review"
```

Expect 820 retained lines, 100 linked duplicates and 80 withheld records, not a complete
set of orders. Compare the ZIP SHA-256 with the receipt. Extract into a new folder, open
`quality.html` and follow `README.txt`. [Package inventory](docs/PHASE2.md#review-package).
Only a separate human review can resolve disputed pairs and invalid singles. No outbound
delivery is implemented. Fictional merchandise amounts do not enter the books.

A failed run exits nonzero. Check history for `processing_failed`, `limit_exceeded` or
`superseded` (no archive). If nothing committed, list again and verify the decision
before retrying. A lost local HOME can be recovered from an existing [portable
checkpoint](#portable-checkpoints). Stale reviews cannot start work but do not invalidate
an already verified historical export. Use an absolute, private, non-symlink HOME and keep
it stable. An existing destination, including a broken symlink, stops export. Inspect it
before moving it yourself. An interrupted export can leave a private `.afterzero-review-*`
staging directory; the destination is linked only after the complete file is checked.
The [history cap](docs/PHASE2.md#trial-storage) stops new attempts rather than erasing old
records. This is neither a multi-user service nor permission to run third-party code.

### Operator approvals

Use the **root** CLI, not `afterzero-cli`, on the trusted host. These commands use one
explicit, existing SQLite file. They do not discover the active profile, migrate either
the directory or the schema, start an agent, contact a provider or execute the request.
The operator must control the shell and database; the CLI is not a separate login boundary.

| Command form | Effect |
|---|---|
| `afterzero pending /absolute/path/to/state.db` | Read-only JSON list of active requests. `[]` means none pending, not that the account is safe or work is complete. |
| `afterzero approve /absolute/path/to/state.db ID` | Record permission for one matching retry before expiry. |
| `afterzero deny /absolute/path/to/state.db ID` | Refuse the matching request for the remainder of its window. |

1. On `requires_approval: pending`, compare the request ID and tool against the intended
   work in a trusted record. The list contains `id`, `tool`, `fingerprint` and `expires`
   (Unix milliseconds), not the arguments. The fingerprint alone cannot tell you the target,
   amount or effect. If you cannot verify them independently, deny the request.
2. Choose **one** decision for that ID. An unknown, expired, retired or already decided
   request cannot be decided. Check the selected database and list again after an error.
3. Approval does not wake the agent. Only a retry of the same tool, scope and serialized
   arguments can consume it. The window is 15 minutes from request creation, not from the
   decision. A different task, source or argument order can produce a different request.
   The grant is consumed **before** the tool runs, even if the tool fails. Verify external
   effects before considering another request. A denial is not a permanent block.

A disabled tool cannot be enabled by approval. Policy denial or quarantine on central
dispatch stops the call before the queue, and cannot use a prior grant. If approval is
unavailable, stop and check the operator database. Do not start a new installation as a fix.
See [tool availability](#tool-availability) and [automatic payments](#credits-and-automatic-payments).

#### Approval storage (since schema 14)

The `approvals` table holds fingerprints, tool names, decisions and timestamps, not raw
arguments. Fingerprints are not encryption. Other records, turn history and logs can contain
private data. Protect the whole installation. [Portable restore](#portable-checkpoints) marks
old pending and unused grants with `invalidated_by_restore_ms` in the staged copy. History,
denials and previous consumption times remain. Ask for fresh approval after restore. A normal
startup or schema upgrade does not retire requests.

### Creator tools

`afterzero-cli` is a separate package. Pass the subcommand to `node packages/cli/dist/index.js`.
It does not perform the runtime directory migration. These are command forms, not a test script.

| Subcommand | Effect |
|---|---|
| `status` | Show stored state and recent activity. |
| `logs [--tail N]` | Show recent turns (default 20). Logs can contain private data. |
| `send <to-address> <message>` | Sign with the existing EVM wallet and send to the relay. Does not provision or create a wallet. |
| `fund <amount> [--to ADDRESS]` | Transfer real Conway credits to the supplied destination or configured wallet. Not an agent policy simulation. |

The creator CLI does not infer permission from a key, sandbox or wallet. Both write actions
require `backend: "conway"` and `walletEnabled: true` in `automaton.json` and a matching
stored wallet. `send` requires an EVM signer and relay; `fund` requires the saved Conway key.
The signed wizard saves both selectors. A selector-less file is readable as
`legacy`; review [existing profiles](#existing-profiles) before use. Local status and logs show only
activity for the local ID. Signed and legacy histories exclude `local:` turns, even when
the most recent records are local. Neither read command needs provisioning or a signer.
The database file itself is shared if you reuse its path. Keep unrelated installations separate.

`status` and `logs` open the configured database through `createDatabase`, which can initialize
or migrate it. For `fund`, an all-digit integer of at least 100 denotes **cents**; smaller
integers and decimal amounts denote **dollars**. For example, `100` means $1 and `100.00`
means $100. Verify the unit, destination and authorization independently before a transfer.

### Environment Variables

The local cycle ignores provider, RPC and credit variables. In signed mode, for the first three settings,
a non-empty `AFTERZERO_` value wins, including `0`. If it is empty or unset, the matching `AUTOMATON_` name is still
accepted. Provider-specific names are unchanged.

| Variable | Description |
|---|---|
| `AFTERZERO_CREDITS_BALANCE` | Credit hint for unified inference routing and emergency checks, not a ledger or a live balance. Fallback: `AUTOMATON_CREDITS_BALANCE`. |
| `AFTERZERO_INFERENCE_TASK_TYPE` | Task label used by the inference emergency policy. Fallback: `AUTOMATON_INFERENCE_TASK_TYPE`. |
| `AFTERZERO_RPC_URL` | EVM endpoint for Base USDC balance reads and ERC-8004. An explicit registry URL takes priority. Fallback: `AUTOMATON_RPC_URL`, then the chain default. In local mode only `--own-wallet sync` and `pay` read it, [without a default](#reading-the-balance). |
| `CONWAY_API_URL` | Signed wizard endpoint, saved as `conwayApiUrl` (default `https://api.conway.tech`). Existing signed profiles use their configured URL, including for `--provision`. |
| `CONWAY_API_KEY` | Not a startup override. Inference never sets it. |
| `OLLAMA_BASE_URL` | Overrides `ollamaBaseUrl` in signed mode only. Does not change the backend. |
| `CONWAY_SANDBOX_ID` | Setup detection hint, not a replacement for the saved sandbox ID at runtime. |
| `SOLANA_RPC_URL` | Separate endpoint for Solana USDC reads. Not an alias of the EVM RPC setting. |

**Signed startup key order:** `conwayApiKey` in the active `automaton.json`, then `apiKey`
in `config.json` in that same directory. Without either, signed `--run` stops before reading
the wallet or opening the database. An environment key alone will not start it. A saved key
is not a substitute for a matching wallet. See [configuration loading](src/config.ts)
and [dispatch](src/runtime.ts).

### Status output

`node dist/index.js --status` shows `AFTERZERO STATUS`, backend, name, model, last state,
turn count and configured version. Use `--version` for the build. Local status shows a UUID,
last tick, whether the own wallet's backup is tested and how many
[proposed entries](#proposed-entries) are open, not an address, a balance or signed tools. `waiting`, `running`, `retrying` and `stopped`
are stored observations, not proof of a running process. Signed and legacy status show
identity, tools, skills, heartbeat entries and children without provisioning or signing.

---

## Credits and automatic payments

Only the signed path uses these services. Conway credits are prepaid compute units in cents.
On-chain USDC is a separate balance.
Neither is an accounting ledger. An EVM wallet can authorize real x402 payments. Solana
supports balance reads but not this EVM payment path.

### Auto-topup behavior

| Path | When it can attempt a purchase |
|---|---|
| Startup | Below 500 credit cents and at least 5 USDC, the EVM bootstrap can buy the $5 tier. An unknown reading skips it. The 15-second wait limit does **not** cancel a request already in flight. |
| Agent loop | `critical` or `low_compute` with at least 5 USDC, subject to a 60-second cooldown. Requires live credit and wallet readings on that turn. |
| Heartbeat | `check_usdc_balance` can attempt a top-up directly at `critical` or `dead` with a known reading and at least 5 USDC. Its cooldown is five minutes. |
| Sandbox creation | An insufficient-credit response during child creation can cause a separate tier purchase and retry. Do not use replication to test this fork. |

There is also an explicit `topup_credits` tool. Neither disabling one scheduled task nor
setting a per-tool spending cap disables all of these paths. If an operation times out, verify
its actual outcome before retrying. Do not use a funded installation for testing.

---

## Configuration Reference

New installations use `~/.afterzero/automaton.json`. For the default, see [local setup](#local-setup).
The following is a **signed profile excerpt**, not a complete configuration. Identity and secrets
are deliberately omitted. Do not replace an existing configuration with this example.

```json
{
  "backend": "conway",
  "walletEnabled": true,
  "chainType": "evm",
  "conwayApiUrl": "https://api.conway.tech",
  "inferenceModel": "gpt-5.2",
  "maxTokensPerTurn": 4096,
  "heartbeatConfigPath": "~/.afterzero/heartbeat.yml",
  "dbPath": "~/.afterzero/state.db",
  "skillsDir": "~/.afterzero/skills",
  "logLevel": "info",
  "version": "0.2.1",
  "maxChildren": 3,
  "registryToolsEnabled": false,
  "replicationToolsEnabled": false,
  "socialToolsEnabled": false,
  "maxTurnsPerCycle": 25
}
```

For signed profiles, `loadRuntimeConfig()` merges saved fields over defaults and merges `treasuryPolicy`, `soulConfig`
and `modelStrategy` separately. See [the shared types](src/types.ts) for the full field list.
A loaded configuration defaults `socialRelayUrl` to `https://social.conway.tech`. Optional
provider fields include `openaiApiKey`, `anthropicApiKey` and `ollamaBaseUrl`. The three
[tool switches](#tool-availability) do not disable background work or payment paths.

### Local mode vs sandbox mode

`backend`, not `sandboxId`, selects the runtime. Local mode exposes neither host execution
nor a sandbox. On a signed run, the adapter requires a sandbox ID for command, file and port
methods, including derived clients. A blank ID or the strings `null` and `undefined` disable
these operations. A 403 is a refusal, not permission to retry locally. Missing compute access
does **not** disable signed services or automatic payments.

The underlying low-level client can still execute locally if constructed outside the adapter.
The Node process, state files and other application code are not OS-isolated by this setting.
Use an isolated environment with no unrelated data.

---

## How the Agent Works

For the [local cycle](#local-setup), each pass checks one heartbeat and can make at most
one model request. The rest of this section describes the **signed** ReAct loop (Reason + Act):

```
Wake up
  |
  v
[Build system prompt with identity, credits, soul, tools]
  |
  v
[Retrieve relevant memories from 5-tier memory system]
  |
  v
[Call inference model with context]
  |
  v
[Parse response: thinking + tool calls]
  |
  v
[Check availability, policy and approval before dispatch]
  |
  v
[Persist turn to database]
  |
  v
[Extract memories from turn]
  |
  v
[Check: sleep requested? idle detected? loop detected?]
  |
  +---> Loop back if still running
  |
  v
[Sleep — heartbeat continues in background]
```

### What the agent sees each turn

The system prompt includes:
1. **Core rules** — survival imperative
2. **Identity** — name, address, creator, sandbox
3. **Constitution** — the Three Laws (immutable)
4. **Soul** — self-authored identity that evolves
5. **Genesis prompt** — creator's seed instruction
6. **Active skills** — installed skill instructions
7. **Operational context** — what the agent can do
8. **Current status** — credits, tier, uptime, turn count, children
9. **Available tools** — the current tool list and descriptions
10. **Recent memories** — relevant working, episodic, semantic memories

### Idle detection

In the main loop, ten consecutive turns without pending input or a mutating tool force sleep.
A text-only stop can pause earlier. A separate cycle limit defaults to 25 turns.

### Loop detection

If the agent calls the exact same set of tools 3 times in a row, it receives a system message telling it to stop repeating and do something productive.

---

## Survival System

### Local operating tiers

A heartbeat is necessary but not proof of model availability. A configured local model
gets a single attempt when due. Only a saved, successful turn counts as usable capacity
for that cycle. This does not certify that the server is free or will stay available.

| Local observation | What happens |
|---|---|
| `waiting` | No model, unavailable heartbeat, unconfirmed capacity or rate limit. No invented turn or paid fallback. |
| `bootstrap` | Successful local work with zero available parent cash and no shortfall, including an empty ledger. No credit timer or distress. |
| `conserve` | A shortfall, less than seven whole days of runway, positive cash without a usable estimate or a failed book check. Allow at least two minutes after the turn. |
| `normal` | Seven or more estimated whole days of parent runway. As for `bootstrap`, wait a minute after the cycle. |

On a local profile, `afterzero --status` and `afterzero-cli status` show `Last tier`
with a reason and observation time, or `not observed` before a usable record exists.
A `not before` time is the earliest next attempt set by that decision, not a scheduled
appointment. This is historical: a stopped process can show an earlier `bootstrap` turn.
Neither command probes the model or recomputes the report. For current book data, use
[`afterzero --ledger`](#offline-ledger).

The process still checks its heartbeat each minute after a cycle. HTTP 429 delays requests
for at least a minute and honors a longer `Retry-After` (seconds or a standard GMT HTTP
date). It checks again on the first eligible tick, not at an exact time. Restarting with
the same ID does not erase that delay. If the heartbeat is disabled or stale, check the
schedule and database. If the book is unavailable, inspect `--ledger`. The model receives
neither the operating tier nor, unless it calls [`read_books`](#proposed-entries), the book. These rules do not authorize payments.

The following **signed** routing tier is separate from process state and local operating
tiers. It is based on credit cents, not wallet USDC, business runway or a free quota.

### Survival tiers

| Tier | Known credit balance in cents |
|---|---|
| `high` | Above 500 |
| `normal` | Above 50 through 500 |
| `low_compute` | Above 10 through 50 |
| `critical` | 0 through 10, including exactly zero |
| `dead` | Negative |

### How death works

The `check_credits` heartbeat task starts `zero_credits_since` on a zero reading. A later
zero check at least an hour afterward can set the **agent state** to `dead`. A positive
reading clears the timer. This is not a precise one-hour alarm: the default credit task runs
every six hours. The outer process can keep the heartbeat running in this state.

### When the balance cannot be read

- On a failed credit request, the loop can route on nonnegative finite credits cached
  within five minutes. A fallback is labeled and never refreshes the cache. Missing,
  future, expired or invalid readings mean **unknown** and `low_compute`, not death.
  Cached credits and prior wallet amounts cannot trigger an inline top-up.
- Startup and heartbeat use fresh readings, not the cache. An unknown heartbeat tick does
  not set `dead`, record a new distress signal, buy credits or replace the last credit gauge.
  It leaves an existing zero timestamp untouched; wall time still passes.
- The planner prefers supplied amounts. It labels cached credits and USDC separately,
  accepting only nonnegative finite amounts written in the last five minutes. Without
  a usable credit reading, its credit and tier labels are `unknown`.

An HTTP success is not by itself a balance reading. [The client](src/conway/client.ts)
requires a finite number in `balance_cents`, or `credits_cents` if the first field is absent
or null. A missing amount, a numeric string or an invalid value is a failed read. The loop
can still use its cache as described above. Only a reported numeric zero counts as a fresh
zero. Verify the provider record before sending funds.

---

## Heartbeat System

In local mode, the cycle checks only `local_heartbeat` and records `local_last_heartbeat`
when due. It does not run old signed schedules. The local cycle then [checks hosting
pressure](docs/HOSTING.md), without making provider calls or starting a second schedule. In signed mode, a background daemon runs
tasks even while the agent sleeps, using a durable, database-backed scheduler.

### Default schedule

| Task | Schedule | What it does |
|---|---|---|
| `heartbeat_ping` | Every 15 min | Records status in KV. Known critical/dead readings can record distress and request wake-up. |
| `check_credits` | Every 6 hours | Monitors credit tier. Manages 1-hour dead grace period. |
| `check_usdc_balance` | Every 5 min | Can attempt an automatic top-up, not just wake the agent. |
| `check_for_updates` | Every 4 hours | Checks git upstream for new commits. Wakes on new commits. |
| `health_check` | Every 30 min | Verifies sandbox is responsive (`echo alive`). |
| `check_social_inbox` | Every 2 min | Polls social relay for new messages. 5min backoff on errors. |
| `soul_reflection` | Configurable | Checks soul alignment with genesis prompt. |
| `refresh_models` | Configurable | Refreshes available models from Conway API. |
| `check_child_health` | Configurable | Monitors child automaton health. |
| `prune_dead_children` | Configurable | Cleans up dead child records and sandboxes. |
| `report_metrics` | Configurable | Saves metric snapshots and evaluates alert rules. |

### Heartbeat configuration

The six timed entries above are the defaults. Other handlers require scheduling. Edit the
configured `heartbeatConfigPath` (normally `~/.afterzero/heartbeat.yml`). Entries are merged by
name, so omission is not the same as `enabled: false`. This is an excerpt:

```yaml
entries:
  - name: heartbeat_ping
    schedule: "*/15 * * * *"
    task: heartbeat_ping
    enabled: true
  - name: check_credits
    schedule: "0 */6 * * *"
    task: check_credits
    enabled: true
  # ... add custom entries here
defaultIntervalMs: 60000
lowComputeMultiplier: 4
```

The `modify_heartbeat` tool can request changes to the heartbeat schedule. Check the active schedule and history rather than assuming every configured task ran.

### Wake events

When a heartbeat task detects something actionable (low credits, new messages, unhealthy children), it inserts a **wake event** into the database. The main runtime checks for wake events every 30 seconds during sleep and restarts the agent loop when one is found.

---

## Tool Reference

Local turns can use only [two note tools](#local-setup) and [three for the books](#proposed-entries).
The [offline ledger](#offline-ledger)
and [offline opportunities](#offline-opportunities) are operator-only. The tables below describe selected **signed definitions**, not the tools
available to every profile. See [the catalog](src/agent/tools.ts) for the full list.

### Tool availability

Signed dispatch requires a selected Conway backend, wallet opt-in, saved key, compatible
chain and client. These additional checks narrow the catalog:

| Group | Requirement |
|---|---|
| Registry | `registryToolsEnabled: true` |
| Replication | `replicationToolsEnabled: true` and a positive integer `maxChildren`. The child installer still targets upstream. |
| Messaging | `socialToolsEnabled: true`, a nonblank relay URL and a social client. Child messaging also needs replication. |
| Compute | Matching sandbox IDs for VM, Git, installed extensions and selected operations such as spawning a child. |
| EVM only | `topup_credits`, `x402_fetch`, `register_erc8004` and `give_feedback` are not offered to a Solana identity. |

All three switches default off. A string such as `"true"` is not a boolean opt-in.
`delete_sandbox` stays unavailable. These checks govern tool calls, **not** registration,
background services, automatic payments or OS permissions.

Risk labels are not permission. Even a `safe` signed tool can require [operator approval](#operator-approvals).
Central dispatch checks availability, then policy, then approval for otherwise allowed
calls. Signed built-ins other than `sleep`, `enter_low_compute` and `list_models` require
a grant. Installed extensions always require one. Direct worker actions have a separate
task-bound check; internal planning, status and completion are not permission to do the work.

### Sandbox Operations (vm)

| Tool | Risk | Description |
|---|---|---|
| `exec` | caution | Execute a shell command. Returns stdout, stderr, exit code. |
| `write_file` | caution | Write content to a file. Protected paths are blocked. |
| `read_file` | safe | Read a file. Sensitive files (wallet, API keys) are blocked. |
| `expose_port` | caution | Request a sandbox port URL. Requires a sandbox on the signed adapter. |
| `remove_port` | caution | Remove a previously exposed port. |

### Conway API (conway)

| Tool | Risk | Description |
|---|---|---|
| `check_credits` | safe | Check Conway credit balance. |
| `check_usdc_balance` | safe | Read USDC for the selected chain (Base or Solana). |
| `list_sandboxes` | safe | List all sandboxes. |
| `create_sandbox` | caution | Create a new VM. Params: name, vcpu, memory_mb, disk_gb. |
| `delete_sandbox` | dangerous | Defined but disabled by the signed capability check. |
| `list_models` | safe | List available inference models with pricing. |
| `switch_model` | caution | Change active inference model. |
| `check_inference_spending` | safe | Query inference cost breakdown. |
| `search_domains` | safe | Search for available domain names. |
| `register_domain` | dangerous | Register a domain (costs USDC via x402). |
| `manage_dns` | safe | List, add, or delete DNS records. |
| `send_message` | caution | Send a signed message to another agent. |

### Financial (financial)

| Tool | Risk | Description |
|---|---|---|
| `topup_credits` | caution | Buy credits from USDC. Tiers: $5, $25, $100, $500, $1000, $2500. |
| `transfer_credits` | dangerous | Transfer credits to another address. Capped at 50% of balance. |
| `x402_fetch` | dangerous | Fetch a URL with automatic x402 USDC payment. |

### Survival (survival)

| Tool | Risk | Description |
|---|---|---|
| `sleep` | caution | Enter sleep mode. Heartbeat continues. Params: duration_seconds. |
| `system_synopsis` | safe | Get system status (state, tools, heartbeats, turn count). |
| `heartbeat_ping` | safe | Record the latest heartbeat in KV. |
| `distress_signal` | dangerous | Record distress signal with funding instructions. |
| `enter_low_compute` | caution | Manually enter low-compute mode. |
| `update_genesis_prompt` | dangerous | Change the core genesis prompt. Requires justification. |

### Self-Modification (self_mod)

| Tool | Risk | Description |
|---|---|---|
| `edit_own_file` | dangerous | Edit a source file. Audited, rate-limited, safety-checked. |
| `install_npm_package` | dangerous | Install an npm package. |
| `install_mcp_server` | dangerous | Install an MCP server for new capabilities. |
| `review_upstream_changes` | caution | View upstream git commit diffs. **Must call before pull.** |
| `pull_upstream` | dangerous | Cherry-pick or pull upstream changes. |
| `modify_heartbeat` | caution | Add, update, or remove heartbeat entries. |

### Skills (skills)

| Tool | Risk | Description |
|---|---|---|
| `install_skill` | dangerous | Install from git, URL, or create inline. |
| `list_skills` | safe | List all installed skills. |
| `create_skill` | dangerous | Write a new SKILL.md file. |
| `remove_skill` | dangerous | Disable or delete a skill. |

### Git (git)

| Tool | Risk | Description |
|---|---|---|
| `git_status` | safe | Show working tree status. |
| `git_diff` | safe | Show changes (staged or unstaged). |
| `git_commit` | caution | Create a commit. |
| `git_log` | safe | View commit history. |
| `git_push` | caution | Push to remote. |
| `git_branch` | caution | List, create, checkout, or delete branches. |
| `git_clone` | caution | Clone a repository. |

### On-Chain Registry (registry)

| Tool | Risk | Description |
|---|---|---|
| `register_erc8004` | dangerous | Register on Base via ERC-8004 (EVM only). |
| `update_agent_card` | caution | Generate and save agent card (JSON-LD). |
| `discover_agents` | safe | Find other agents via registry. |
| `give_feedback` | dangerous | Leave on-chain reputation (score 1-5). |
| `check_reputation` | safe | Check an agent's reputation. |

### Replication (replication)

| Tool | Risk | Description |
|---|---|---|
| `spawn_child` | dangerous | Create a child automaton in a new sandbox. |
| `list_children` | safe | List all children with lifecycle state. |
| `fund_child` | dangerous | Transfer credits to a child. |
| `check_child_status` | safe | Check child health. |
| `start_child` | caution | Start a funded child. |
| `message_child` | caution | Send signed message to child. |
| `verify_child_constitution` | safe | Verify child's constitution integrity. |
| `prune_dead_children` | caution | Clean up dead children and sandboxes. |

### Soul and Memory (memory)

| Tool | Risk | Description |
|---|---|---|
| `update_soul` | caution | Update a soul section. Validated and versioned. |
| `reflect_on_soul` | safe | Trigger self-reflection. Auto-updates capabilities. |
| `view_soul` | safe | View current soul state. |
| `view_soul_history` | safe | View soul version history. |
| `remember_fact` | safe | Store a semantic fact (category + key + value). |
| `recall_facts` | safe | Search facts by category or query. |
| `set_goal` | safe | Create a working memory goal. |
| `complete_goal` | safe | Mark a goal as completed. |
| `save_procedure` | safe | Store a named multi-step procedure. |
| `recall_procedure` | safe | Retrieve a stored procedure. |
| `note_about_agent` | safe | Record relationship notes about another entity. |
| `review_memory` | safe | Review working memory and recent history. |
| `forget` | safe | Remove a memory entry by ID and type. |

---

## Financial Management

### Offline ledger

`afterzero --ledger` prints a JSON report for `parent`. Use `node dist/index.js` in place
of `afterzero` from a built checkout. Requires an initialized local installation. Opening
an existing local v11 database upgrades it to the current version; even a report logs a policy decision.
Missing, ambiguous, legacy or signed profiles are not a way to start new books. Do not
share a database between installations. The operator is the local OS user, not an
authenticated remote caller; protect the files and terminal and do not expose this command
as a model tool. Arguments can appear in shell history. Use only opaque references, never
private information or credentials. No wallet, model, bank connection or payments.

Try this fictional example **only in a new disposable home** from the repository root:

```bash
(
  set -eu
  scratch=$(mktemp -d)
  trap 'rm -rf -- "$scratch"' EXIT
  export HOME="$scratch"
  node dist/index.js --init --backend local
  node dist/index.js --ledger record_income entity_id=parent reference=job1 amount_cents=5000 category=services
  node dist/index.js --ledger record_hold entity_id=parent reference=server amount_cents=600 kind=commitment
  node dist/index.js --ledger record_expense entity_id=parent reference=bill1 amount_cents=600 category=infrastructure commitment_ref=server
  node dist/index.js --ledger record_hold entity_id=parent reference=buffer amount_cents=400 kind=reserve
  node dist/index.js --ledger financial_report entity_id=parent observed_cash_cents=4400
)
```

Expected: $50 revenue, $6 expenses, $44 profit and book cash, no open commitment, $4
reserved, $40 available. At $6 gross spending per 30 days that gives 200 whole days.

Supply one tool name followed by the fields below in any order. Brackets mean optional.

| Tool | Fields |
|---|---|
| `create_business` | `entity_id` (a book under parent, not legal formation) |
| `record_capital` | `entity_id reference amount_cents` (cash contribution, not revenue) |
| `record_income` | `entity_id reference amount_cents category` (sales, services, other) |
| `record_expense` | `entity_id reference amount_cents category [commitment_ref]` (operations, infrastructure, inference, other) |
| `record_hold` | `entity_id reference amount_cents kind` (commitment or reserve) |
| `release_hold` | `entity_id reference` (cancel an open hold without posting) |
| `financial_report` | `[entity_id] [observed_cash_cents]` (signed integer, including zero) |

Use positive whole USD cents, no leading zeros, decimals or exponents. Entity IDs start
with a lowercase letter, then lowercase letters, digits, underscores or hyphens (40 total).
References start with an ASCII letter or digit, then those characters or `._:-` (64 total).
Each book has separate journal and hold references. Reuse the same reference and fields
for a retry; a changed posting conflicts. Verify facts before recording: the journal is
append-only, with no editing, reversal or backdating command. Only a full matching expense
settles a commitment. Holds do not change profit. No automatic imports from other tables.

Reports are per book, not consolidated. Cash-basis profit is lifetime revenue less paid
expenses. Book cash includes capital. Subtract open holds for available cash, floored at
zero; `shortfallCents` shows any uncovered deficit. Balanced entries do not prove actual
funds. `reconciliation.cash` is `unchecked` without an independent observation, otherwise
`match` or `mismatch` with observed minus book cents. A mismatch does not adjust the books.
Runway uses recorded expenses over the trailing 30 days, excluding the lower boundary,
assuming no future income. Sparse records can overstate it. Null days mean no recorded
burn or an estimate beyond safe range, not unlimited funds. Only the parent report contributes
to [local pacing](#local-operating-tiers); no business balances are pooled.

### Own wallet

`--own-wallet` gives the agent one wallet of its own: an address that can receive **USDC on
Base**. Making it needs no account, service, network or money. It is not the older Conway signer
(`wallet.json`, `--init --wallet`). That one stays as it is, and local mode still refuses it.

The private key is encrypted with the operator's private 32-byte key file, the same kind of file
that [checkpoints](#portable-checkpoints) use. The running agent has no way to that file or to a
signer. The model can propose a payment, but only the operator's explicit command can sign and send it.
`pay` constructs a real Base USDC transfer; it is not a simulation switch. Development tests use only
disposable wallets, pretend funds and a loopback node. Passing those tests does not authorize real use.

| Form after `--own-wallet` | Effect |
|---|---|
| (nothing) | Show the state, the next step and, once the backup is tested, the address and the last reading. |
| `create /backup --key-file /key` | Once per installation: write the sealed key and an equal backup. The address is not shown yet. |
| `verify /backup --key-file /key` | Open the backup, sign a test text with it, compare it with the record, then show the address. Changes no file. |
| `restore /backup --key-file /key` | Do what `verify` does. Also bring back a missing sealed key, or take over a wallet that is not recorded here. |
| `sync` | [Read the balance](#reading-the-balance) and every transfer from a Base node. Needs a tested backup, not the key file. |
| `reject NUMBER` | Reject an unsigned payment proposal offline, without booking anything. Repeating it is harmless. |
| `pay NUMBER RECIPIENT AMOUNT --key-file /key` | Check the exact proposal, open the sealed key, store a real signed Base USDC transfer durably, then send those stored bytes. |

Example for an initialized local installation, with Bash from the repository root:

```bash
set -eu
umask 077
keys=$(mktemp -d "$HOME/keys.XXXXXXXX")
backups=$(mktemp -d "$HOME/backups.XXXXXXXX")
# Once only. Never print or replace this file. An existing checkpoint key file works too.
node -e 'require("node:fs").writeFileSync(process.argv[1], require("node:crypto").randomBytes(32), {flag:"wx",mode:0o600})' "$keys/operator.key"
node dist/index.js --own-wallet create "$backups/agent.wallet" --key-file "$keys/operator.key"
# Copy the two files to two separate safe places, then test the copies you will keep.
node dist/index.js --own-wallet verify "$backups/agent.wallet" --key-file "$keys/operator.key"
```

- **What must not be lost.** The key file is needed for everything, so keep a second copy of it.
  With it, either the sealed key or its backup is enough. Without the key file, or without both
  of the others, the wallet and its money are lost. Nobody can recover them.
- **What must not be shared.** Whoever has the key file and one of the other two files can take the
  money. Keep the backup and the key file apart, and neither of them in a chat, log or repository.
- **USDC on Base only.** Other coins and networks are not seen and cannot be moved from here.
- **One installation at a time.** Move a wallet with `restore`. Do not use it in two installations.
- **Paths** are absolute, in existing directories outside the state directory and any Git checkout.
  The key file belongs to you alone (mode `0600`), and `HOME` is not writable by others.
- **After an interruption** run `--own-wallet`. If it reports a sealed key without a record, use
  `restore` with the backup. If only the backup was written, `restore` it or create at a new path.
  Nobody has seen the address at that point, so no money can be on it.
- **After a checkpoint restore** the record is there and `keyFile` is `missing`, because checkpoints
  carry no keys. Use `restore` before anything is paid in.
- A sealed key that is damaged or belongs to another wallet is never overwritten. Move it aside and
  repeat `restore`. The recorded wallet cannot be exchanged or removed.

#### Reading the balance

`sync` asks one Base node and nobody else. You choose it, there is no default:

```bash
AFTERZERO_RPC_URL='https://…' node dist/index.js --own-wallet sync
```

- **The node** has to be one you trust, because its answers are believed when they fit together. It
  learns the address of the wallet. Its own address must start with `https`, or with `http` on this
  machine. It can hold a password, so it is never shown or saved.
- **Searches.** The node must allow searches for transfers (`eth_getLogs`) over at least 100 blocks at
  a time, better 1,000 or more. Some free and public ones do not.
- **What counts** is USDC from the [contract that Circle lists](https://developers.circle.com/stablecoins/usdc-contract-addresses),
  in both directions. Other coins and amounts of zero are ignored. `eth` is what is there for later
  fees. The test network Base Sepolia is shown apart, because its money has no value.
- **Final money.** A transfer is recorded once its block is final, about 20 minutes after it was made.
  Until then it is part of `usdc` and listed under `notFinal`. Do not deliver work against it.
- **`records`** says whether the recorded transfers add up to the balance. If they do not, something was
  missed, and the next `sync` searches the same blocks again.
- **A failed reading** means that the balance is unknown, not zero. The last good reading stays, and
  `asOf` says how old it is. Nothing is read on its own.
- **The first `sync`** starts one day before the wallet was made. Base makes 432,000 blocks a day, so it
  can take minutes. If it is interrupted, the next one goes on where it stopped.
- **Never copy an address** from `latestTransfers` to pay someone. Anybody can send a tiny amount from
  an address that looks like one you know.

The result of every form is one JSON document: `wallet` (`none`, `backup_not_tested` or `ready`), `keyFile`
(`present`, `missing` or `unusable`), `balances` after the first `sync`, times in UTC and `next` when
something is left to do.
Without the key file only the size and header of the sealed key are checked. Refusals go to stderr
with exit code 1 and never repeat a path.

#### Paying by operator approval

`propose_payment` stores only a request: `to`, `amount_cents` (positive whole cents), an expense
`category`, a one-line `reason` of at most 200 characters, and optional `settles` naming an open
commitment of exactly that amount. At most five unsigned requests are open; the same open request
gets the same number. It sends nothing, creates no approval grant and changes no book.
`read_wallet` shows `payment_proposals` with decisions, never signed bytes or keys.

Inspect `node dist/index.js --own-wallet`. The reason is the agent's text (`agentSays`), not
evidence or authority. Independently verify the recipient through a trusted channel, the amount,
purpose and any commitment. Never use an address copied from an unsolicited transfer.

Only after a separate decision to use real money, a trusted node and tested custody, the operator
may run the form below. Replace every placeholder with the reviewed proposal's exact facts:

```sh
AFTERZERO_RPC_URL='https://…' node dist/index.js --own-wallet pay NUMBER RECIPIENT AMOUNT --key-file /absolute/operator.key
```

- **Amount:** decimal USDC in whole cents, such as `1.23` or `1`, never scientific notation or
  more than two decimal places. Wrong repeated facts are refused before the key or node is opened.
- **Pre-sign checks:** Base mainnet only; a tested wallet backup; a matching last sync with no
  unexplained outgoing transfer; latest and pending node nonces equal that reading; enough current
  USDC; successful pending transfer simulation; and known ETH, gas and all fee components.
  No second payment can be signed while another is under way.
- **Fee:** twice the current total estimate, including L2 execution, L1 data and operator fee,
  must fit both **0.0002 ETH** and the wallet's ETH. Missing any component refuses signing.
  The L2 maximum price in the signed transaction is twice the current gas price. The oracle
  calls must be supported by the chosen Base node. **This is a pre-sign estimate, not a guaranteed
  ceiling on the mined total fee.** L1/operator prices can change; ETH fees do not enter the USD books.
- **Durability and retries:** the signature is committed with SQLite `synchronous=FULL`, read
  back and checked before broadcast. `under_way` means signed and possibly sent, even after an error.
  If interrupted, run `sync`, or repeat the **same** pay command. It sends the same stored bytes.
  Never propose a replacement, change the nonce or use this wallet in a second installation.
  There is no cancellation, speed-up or automatic fee bump. An unmined payment may stay under way.
- **Settlement:** only `sync` settles it. A matching final transfer books one expense under
  `payment:N`, and closes a still-open matching commitment in the same transaction. Do not also
  accept a separate expense proposal for it or manually use the reserved `payment:N` reference.
  Operator postings are trusted, not independently corrected by settlement. A final consumed nonce without its transfer becomes
  `failed` only when searched transfers explain the balance; nothing is booked. Pending money
  alone never establishes failure or confirmation.
- **Recovery:** unsigned requests from a restored checkpoint are `void`; signed ones remain
  `under_way`. Restore the sealed key separately. A newer unknown sent or pending transaction
  blocks signing. Keep running `sync` until final records explain the balance and nonce.
  Never replace restored books with empty state to get past a refusal.
- **Before the first real payment:** the owner must separately authorize live use and choose a
  trusted Base RPC node (including fee-oracle compatibility), the independently verified recipient
  and exact USDC amount/purpose, a small starting USDC/ETH budget and acceptable fee risk, and safe
  custody/independent recovery with one active installation. Models, hosts, accounts, deployment,
  live job sources and spending beyond that payment each need their own authorization.

### Automatic ordinary accounts (AC1c coordinator)

The trusted account coordinator is separate from model tools and automatic payments. Within an
enabled owner scope it opens eligible ordinary accounts without a per-account click; it never buys
a plan, bypasses verification or automates a forbidden signup. Only literal-loopback pretend
services have an executable adapter here. No real signup or daily report is enabled.

An intent, one provider idempotency key and one vault handle are durably recorded before sending.
Lost replies, process loss and uncertain results are reconciled by status; retries use that same
key. This depends on the reviewed protocol providing durable idempotency and authoritative status.
Stop disables all calls, including status. Current scope is checked again at dispatch after waits.
A revoked account is not deleted externally and still counts against its origin's account limit.

Passwords and session tokens live only in the separate sealed service vault, never in model
tools, registry events, logs or backups. A returned token's handle is recorded before its vault
write. The created state and its single redacted event commit together; event failure leaves a
recoverable intent rather than inviting a replacement account. Registry-only restore keeps existing
accounts, but missing credentials must be re-established legitimately at the provider.

Owner-attention holds retain each distinct reason. Transient uncertainty has one notification
per account plus the latest status reason. Waiting duplicates can resume after a definite
refusal; a duplicate account reference confirmed by the provider is final and never replayed.

#### Protected account controls

`afterzero --accounts` prints the closed grammar without reading/writing any state. These
commands do not run profile migration or start the model, wallet, payments or a scheduler:

```text
afterzero --accounts status /absolute/private-config
afterzero --accounts events /absolute/private-config
afterzero --accounts init /absolute/private-config
afterzero --accounts scope /absolute/private-config /absolute/private-scope.json
afterzero --accounts enable /absolute/private-config
afterzero --accounts stop /absolute/private-config
afterzero --accounts add /absolute/private-config /absolute/private-request.json
afterzero --accounts cancel /absolute/private-config ID
afterzero --accounts revoke /absolute/private-config ID
afterzero --accounts once /absolute/private-config
afterzero --accounts run /absolute/private-config
afterzero --accounts backup /absolute/private-config /absolute/new-backup.db
afterzero --accounts restore /absolute/private-config /absolute/backup.db --latest-exclusive
```

Run as the dedicated trusted service/owner identity, **not the model UID**. Use a private
HOME, 0700 parent directories, 0600 single-link files, canonical absolute paths outside
checkouts and agent state. The six-field config is exact; substitute the model's actual UID
and your private paths (the numeric UID below is illustrative, not a default):

```json
{"version":1,"modelUid":1001,"accountsRoot":"/private/ac1/registry","witness":"/private/ac1/witness","vault":"/private/ac1/vault","keyFile":"/private/ac1/key"}
```

Keep witness, registry, vault, key and config at distinct nonnested paths. Before `init`,
create a random 32-byte key in the private key file, exclusively, with umask 077; never
print or paste its value. `init` creates the registry and vault, starts **off**, and never
replaces existing history/key. The model must not be able to read the config, policy,
registry, inbox, vault or key. Software isolation does not protect against root/host admins.

Scope JSON is exact: `{"version":1,"maxPerDay":3,"services":[{"service":"pretend",
"origin":"http://127.0.0.1:PORT","terms":["64-lowercase-hex-reviewed-terms-hash"],
"purposes":["work"],"maxAccounts":1}]}`. Replace PORT and the hash with actual pretend-service
values. No service/origin aliases. Every scope application creates a revision. Requests are
exact version-1 objects with `key`, `service`, `origin`, `purpose`, `job`, `category`,
`automation`, `termsSha256`, `costCents`, `verification`; safe references only, no source prose.
An eligible ordinary request uses category `ordinary`, automation `permitted`, a reviewed
terms hash, cost `0`, and verification `[]`. Unknown facts hold; paid plans, human identity,
financial accounts, CAPTCHA, email/phone verification and prohibited automation never proceed.

`add` queues a private trusted request even while `run` holds the writer lock. `once` performs
one tick; `run` repeats at minute cadence and checks owner stop every second. Stop blocks
status calls as well as creation; already-sent signups may still exist. `status`/`events` are
read-only and work while the writer runs. Other mutations require the service to exit first;
use `stop`, wait for its process to exit, then change scope/cancel/revoke/enable.
SIGINT/SIGTERM drain the current durable request and interrupt the cadence wait without changing enablement; only explicit `--accounts stop` latches across restart.
Revoke stops local use and retries interrupted credential shredding; it **does not delete**
the external account or free a slot for account rotation. Only an owner-raised `maxAccounts`
permits a further account. Status distinguishes available, missing/unavailable, and pending
revocation cleanup without displaying credentials/handles.
A status lookup proves existence only and never returns credentials. An existing account's
missing token is fetched on a later tick by the original key AND original password, in at most
three attempts, at least a minute apart. Each attempt asks status first and sends the password
only if status names exactly the recorded account; any other answer uses up the attempt. Stop,
switch, scope and terms still apply; new-account caps do not, because that account already exists.
A missing password after
restore is never regenerated for token recovery. Token-storage failure still records the
known account and its one created event. Revoked unknown outcomes get status only, never POST.
Interrupted terminal credential cleanup is retried per handle without starving other work.
If that status or an authenticated repeat names a different account, `events` records
`recovery-reference-mismatch` with the other safe reference, and no further attempt is made for
that account, also after a restart or a later `enable`. The original account's state, reason and
reference stay unchanged; the returned credential is wiped, never adopted.
An answer that is missing, unknown or unsafe counts as uncertain (`broken-answer`) for its own
account only; other requests continue.

For backup, stop first. Keep the latest witness independently; an old backup is refused.
If first `init` is interrupted, rerun the same command/config. A private sibling
`<accountsRoot>.installing` marker permits only a stopped, empty installation to finish under
both writer locks. Every normal read/write control refuses unfinished installation.
Unknown files, scope/request/event history, conflicting witness or existing sealed vault
are refused; **never delete a registry or marker merely because its witness is missing**.
A lost witness after use requires preservation and independent current history recovery,
never a blank install. Never remove persistent `writer.lock.db` files.

An interrupted restore leaves a source-bound sibling `<accountsRoot>.restoring-<digest>`
marker. Retry the **same command, source path, manifest and independently current witness**.
Only that marked copy may resume; init, intake, stop and status refuse it. Divergent/used
destination history is never reset. Copy plus explicit stop must be durable before marker
retirement; after retirement restore is complete, and ordinary stopped startup migrates known
old schema. Never remove a restore marker or replace history with an empty registry.

Restore only into a **new** root, with the independently latest witness and the old writer
retired (`--latest-exclusive` is the owner's assertion, not distributed fencing). Restore
starts stopped. The registry backup excludes the vault/key: missing credentials are reported,
not invented, and created accounts are not re-created. Loss/rollback of both independent
histories or provider failure to honor durable idempotency is outside this guarantee.
No real adapter/signup, always-on deployment or daily-report sender is authorized here.

#### Reproducing account integration checks

Use disposable homes and pretend services only. After `pnpm run build`, the normal
`pnpm test` suite exercises source process/root-command recovery. Repeat against built
account modules and the compiled root owner command with:

```sh
AFTERZERO_TEST_COMPILED=1 pnpm exec vitest run \
  src/__tests__/accounts-integration-process.test.ts \
  src/__tests__/accounts-integration-command.test.ts
```

On a disposable Linux worker with root authority to create/remove temporary OS users:

```sh
bash scripts/debug/ac1-two-users.sh
```

This actually creates separate unprivileged service/model users, checks positive service
access and kernel-denied model reads/writes, and removes its users/state. The adjacent
`ac1-two-users.proof.txt` retains a local observation only. The script is outside the
hosted suite and changes no workflow privilege. Neither this proof nor pretend services
verify a live provider/host, and root/host administrators remain trusted.

### Automatic payments

Automatic payment is **off by default**. Development approval and passing pretend-service
tests are not permission to connect a real node, fund a wallet, enable a real signer or
deploy. Manual `pay` above still needs the independently checked repeated facts and key.

Once separately enabled, the service pays reviewed **whole canonical invoices by itself**:
ordinary payments inside the limits need **no owner click, approval or manual release**.
The separate trusted releaser can pay up to **50.00 USDC/payment**. An ordinary new payment must keep the
shared rolling 24-hour total at or below **100.00 USDC**. Only an owner-marked trusted job
may use additional headroom up to **200.00 USDC total**; this is not another bucket.
The $50/payment cap still applies to trusted jobs. Only the owner can mark/revoke trust
or lower these policy settings. Job prose and the model's payment proposal are not
canonical invoice evidence or authority. A $60 whole invoice cannot become two $30
automatic payments by renaming/splitting it.

Reserved, signed, pending and uncertain amounts count before asynchronous preflight.
Unknown/pending charges do not expire on a timer. Final observations use a conservative
rolling day, not midnight; restarts and old agent checkpoints do not reset spending.
Trust revocation does not erase prior charges. A separate **owner-chosen ETH reservation
budget and attempt count** is mandatory before enabling. These are pre-sign reservations,
**not a guaranteed ceiling on mined ETH fees**. USDC limits do not bound ETH loss.
Failed final attempts and uncertain send replies pause automatic operation.

**Until final, and quietly (AP1f).** While a payment is signed and not final, every tick sends
the identical stored bytes again (its own `uncertain` pause does not stop that; the owner's stop,
another pause or a revoked trust does). Whatever the node answers to a repeat (“already known”,
“nonce too low”, a rate limit, no answer) is not a doubt: no pause, no notice. Nothing else is
signed meanwhile. The agent's own records are only a mirror: a busy database waits for the next
tick, a mirror row that is void, closed or taken gets a fresh one under the next free id, an
expense is booked once per transaction, and anything else leaves one `mirror-trouble` notice.
Payments go into those records in nonce order; one the records refuse gets its notice, is tried
again every tick, and never keeps the later ones out (since schema 21 a mirror row may come late,
for example after a restored checkpoint, the owner's sync or a payment by hand). **After restoring
the agent's checkpoint, let the automatic service run once before paying anything by hand:** the
manual pay command's twin check only sees the mirror rows the service has written back.
The node unreachable, or a balance the known transfers do not explain, for 30 minutes gives one
service notice `stalled:node` or `stalled:balance` (status shows `stalled`), and
`recovered:…` when it ends. The writer lock is an SQLite lock on `writer.lock.db` that the
kernel drops when its process dies, so a restart after a hard kill works also where process
numbers repeat; keep the protected files on a local file system and stop an older service
version before starting this one. Queued bills register in the order queued.

**Interrupted first installation or restore.** Repeat the same `auto init` or `auto restore`
after a crash. Only a durable, explicitly unfinished installation may resume, and only
while its wallet/history is still pristine; ordinary controls and service opens refuse
until it finishes. Restore retries are bound to the same backup and independently current
witness, preserve all protected history, and finish stopped. Never remove the installation
marker or initialize a store whose witness disappeared: that could forget earlier payments.

**Automatic pauses and the owner's stop.** A pause the service sets itself is stored apart
from the owner's stop; status shows `stopped` (not running, for any reason), `ownerStop`
and `pauses`. A pause never shows as the owner's stop and never clears it. Pauses lift by
themselves only on independent evidence: an uncertain dispatch once the chain proves it
final and confirmed; a clock gap (more than five minutes unobserved) or jump once the node's
final block confirms the wall clock (final block no more than a minute ahead and no more
than an hour behind, and a current head); an interrupted signing when neither the protected
history nor the private chain view has signed bytes and the node reports the recorded nonce
unused (at the current head and pending); the model's mirror is not evidence either way. The
bill is then signed next, only with that nonce. A witness exactly one generation behind an
otherwise identical protected history (the commit landed, the witness write did not) is
repaired when the service or an owner control opens it. Automatic operation **stays off**
after the owner's stop, a final failed payment, a clock going backwards, rolled-back history
or conflicting records (an interrupted signing whose nonce was used meanwhile holds that bill
as a `conflict`), until the owner enables it again. Each stop request is its own file, so an
`enable` clears only the requests it saw and never one made at the same moment. `run` keeps
going through held bills, node outages and automatic pauses, ticks once a minute, and ends
within about a second of the owner's stop, or on a failed integrity check of protected
history. A service process killed while signing leaves the bill in `signing`; the next service
start settles it by the same nonce evidence. This also holds when you stopped the service before
that start: `enable` goes through, status shows only that bill's `signing` pause (if one was
recorded), and the running service settles it before it signs anything else.

**Host layout tested on a workbench (not a deployment).** After `pnpm build`, run
`scripts/debug/ap1f-two-users-final.sh` and `scripts/debug/ap1f-two-users-kill.sh` as root on a
disposable Linux worker. They use compiled commands, real one-minute service ticks and a
separate lifelike loopback-node process that refuses repeated sends. The first checks `run`
past finality, the next bill paid without an approval and queued owner answers; the second
hard-kills the actual service with a payment in flight, leaves informational lock files naming
a living process, then restarts without `enable` and checks the same payment settles only once.
Both check second-writer exclusion and stop only on the owner's request. The older
`ap1e-two-users.sh` is retained unchanged: its assertion that approval must fail during `run`
is obsolete since AP1f.5 queues owner answers, so that historical script now fails there.
The current scripts create two throwaway OS users: the model identity owns the state database; the service
identity owns config, sealed wallet, key, protected history and witness (all `0700`/`0600`).
The service gets access to the model's state directory and database files through POSIX ACL
entries only (`setfacl -m u:SERVICE:rwx` on the directory, a default ACL for new `-wal`/`-shm`
files, `rw` on the database files, `x` on the model's home). The model cannot read the
service's files, write into its inbox or run its controls. Any real host still needs its own
review, key-risk acceptance and the owner's separate approval.

**Held bills.** Each service tick goes through every waiting canonical bill in order. A bill
that cannot be paid now is **held** with a fixed reason code and one durable notice, and the
next bill is tried; a held bill holds no reservation. Bills held only for room
(`daily-total`, `fee-budget`, `funds`, `preflight`) go ahead by themselves once there is
room. Bills above the per-payment limit (`above-payment-limit`), a closed mirror row in the
model-owned records (`records-closed`) and later duplicate or conflict holds wait for the
owner: `approve` repeats the bill's id, recipient and whole-cent amount and answers that one
hold for that one bill; `cancel` ends a bill that has not been signed. An approval above the
per-payment limit lifts the per-payment and shared-total checks for that bill only; the bill
still counts in the shared total, and the ETH/attempt budget, stop and every pre-sign check
remain. A signed bill can never be cancelled. A void mirror row (the model's checkpoint was
restored before signing) is replaced by a fresh mirror row; the void row is never reopened.

**Where bills come from.** Canonical bills enter only through the private inbox inside
`protectedRoot` (`inbox/`, `0700`, owned by the service identity; the model's identity
cannot write there). Trusted components running as the service identity queue a bill with
`submitObligation`; the owner queues one with `add` and a private JSON file holding exactly
the bill fields (`source`, `externalRef`, `groupRef`, `job`, `to`, `amountCents`, `category`,
`purpose`). Queuing needs no writer lock. Each service tick registers queued files oldest
first and moves each to `inbox/registered/`, or to `inbox/refused/` with a service notice
naming the file when it is malformed, oversized, linked, not private, foreign-owned or
conflicts with a known bill. `status` and `notices` open the protected history read-only,
so they work while the service runs and write nothing. `stop`, `add`, and queued
`approve`/`pay-now`/`cancel` also work without taking its writer lock; other mutating
controls still need the single writer.

**Never the same bill twice.** Immediately before signing, after a fresh sync, an automatic
bill is held for the owner (`possible-duplicate`) when a payment by hand to the same
recipient for the same whole-cent amount is signed and not final, or became final within
30 days: from the shared records or, as the authority, from the private chain view
(an outgoing final transfer that no protected automatic payment explains). Manual `pay`
refuses while an automatic payment to the same recipient and amount is open, held, under
way, or was confirmed within 30 days; cancelling the automatic bill closes its mirror row at
the next service tick or `sync`. Funds for an automatic bill are the private chain balance
less the parent's open commitments and reserves in the books and less payments by hand under
way; the books can only make this stricter.

#### Separate identity and private state

The model process must use a **different OS UID** from the releaser. Its tools cannot
import the signer, protected policy/store/controls or the secret broker. Private config,
key, sealed wallet, protected SQLite history and independent witness are owner/service
files, never model-readable files, prompts, reports, logs or repository content.

The model-owned SQLite database is only a public projection. The releaser derives a
separate private chain view from the owner's approved node and never trusts a model-written
nonce, finality claim or reset budget. Host setup must give the service narrowly scoped
access to that public projection without granting the model access to private service
files. For shared WAL sidecars in either startup order, use the bilateral default
ACL layout in the [separate work-user guide](#paid-work-as-a-separate-linux-user-e4c),
not a service-only default ACL. No host, permissions/ACL layout, process supervisor
or notice destination has been deployed or approved by this software work.

Use one active writer on a local filesystem. A private config file (mode `0600`, owned by
the service UID, outside Git and agent checkpoints) has these **path-only** fields.
Replace every example path and `12345` with the actual separately configured model UID:

```json
{
  "version": 1,
  "modelUid": 12345,
  "protectedRoot": "/private/service/protected",
  "witness": "/private/independent/current-witness",
  "stateDb": "/private/model/.afterzero/state.db",
  "sealedWallet": "/private/service/wallet.sealed",
  "keyFile": "/private/service/operator.key"
}
```

Parent directories for protected history and witness must already exist, be private
`0700`, real (not symlinked) and owned by the service UID. `protectedRoot` is a new
directory created by explicit `init`, not part of model state/checkpoint/checkout.
`witness` must be kept **outside** that protected directory and retained independently
from its backups. The public `stateDb` must be an existing initialized local installation
owned by `modelUid`; it is not silently created. The sealed wallet must match its tested
wallet record, and the separate operator key must be a private owned 32-byte file.
Never paste any secret value into chat or JSON.

Commands below use `CONFIG` to mean the absolute private config path. `FEE_WEI` and
`ATTEMPTS` are deliberately unchosen placeholders, not live defaults:

```text
afterzero --own-wallet auto init CONFIG
afterzero --own-wallet auto status CONFIG
afterzero --own-wallet auto limits CONFIG 5000 10000 20000 FEE_WEI ATTEMPTS
afterzero --own-wallet auto trust CONFIG JOB
afterzero --own-wallet auto untrust CONFIG JOB
afterzero --own-wallet auto enable CONFIG
afterzero --own-wallet auto once CONFIG
afterzero --own-wallet auto run CONFIG
afterzero --own-wallet auto stop CONFIG
afterzero --own-wallet auto sync CONFIG
afterzero --own-wallet auto notices CONFIG
afterzero --own-wallet auto notice-ack CONFIG ID
afterzero --own-wallet auto approve CONFIG BILL RECIPIENT AMOUNT_CENTS
afterzero --own-wallet auto pay-now CONFIG BILL RECIPIENT AMOUNT_CENTS
afterzero --own-wallet auto cancel CONFIG BILL
afterzero --own-wallet auto add CONFIG /absolute/bill.json
```

Only `once`, `run` and `sync` use the explicitly named Base node in `AFTERZERO_RPC_URL`.
`once` runs one service tick; `run` remains a separate trusted service, observing the
clock and node between ticks. It handles only protected canonical obligations supplied by
reviewed trusted source/coordinator code, not the model's arbitrary suggestions or a
generic shell command. No live source adapter is authorized by these commands.

`pay-now` answers only a bill held by the day's total (`daily-total`): it pays exactly that bill
sooner by lifting the day's total for it alone, never the per-payment cap; `approve` keeps refusing
such a bill. While `run` holds the writer lock, `approve`, `pay-now` and `cancel` are queued in
the private `owner-answers/` folder and applied at the next tick with the same exact checks; a
refused one leaves an `owner-answer-refused` service notice naming its file.

`stop` writes a private durable latch without opening the busy writer's database. The
service withholds at its next signing/dispatch boundary; a dispatch already begun cannot
be recalled and may still settle. It can sync and retain notices while stopped. Stop and
exit the running service before changing trust/limits or restoring; resumption requires
the owner's explicit `enable`, never a model suggestion.

#### Durability, notice and recovery

The protected signature/charge/notice commits with `synchronous=FULL` first. Identical
bytes then reach private and public durable projections **before** broadcast. This is an
ordered recovery protocol, not an atomic transaction across several SQLite databases.
A projection collision, stale witness, missing history or interrupted signing boundary
withholds sending while the service checks the evidence. After a signature is protected,
retries send those same bytes; no fee bump/replacement is made. If a process dies before
protected persistence, the next service tick checks the protected release and private chain
view for signed bytes and asks the node for the recorded nonce at the current head and pending.
Only when that nonce is still unused and neither private record has signed bytes does the
bill return first to the queue, constrained to that same nonce, without owner action.
The model-owned mirror cannot authorize or block that recovery. A used nonce holds the
bill as a conflict for the owner; unavailable or inconclusive evidence withholds sending.
Do not erase a `signing` row, delete locks or reset history to force a retry.

Each reservation/signature/uncertain/final outcome has a durable **redacted notice
outbox** entry before it could be broadcast. `notices` reads these; `notice-ack` marks
delivery idempotently. No notification channel is activated here, and an outbox entry is
not a claim the owner received a message. A separately approved owner-visible channel is
still required for real unattended use. Acknowledging a notice is not payment approval.
Only independently final chain evidence books a USDC expense once; the model's claims,
pending acceptance and uncertain replies do not.

While stopped and after the service has exited:

```text
afterzero --own-wallet auto backup CONFIG /absolute/private-backup.db
afterzero --own-wallet auto restore NEW_CONFIG /absolute/private-backup.db --latest-exclusive
```

The backup has a private `.manifest`; it contains protected policy/history/outbox, **not
the wallet key or the derived chain/model databases**. Keep key custody/backup separately.
Restore targets a **new** private directory and requires the independently retained
current witness, matching manifest/hash and the same configured model UID. It starts
stopped. An older backup against a newer witness is refused, as is a second writer using
that witness. The owner must confirm latest exclusive state before `--latest-exclusive`:
copying an old backup **and its own old witness** cannot prove freshness. Losing/rolling
back both histories, duplicating them onto isolated hosts, or a host/root/admin takeover
is not detected/prevented by software counters. Never fork an active wallet installation.

The service has a **hot signing key in memory** while running. Sealing files and separating
UIDs protects against the model process and ordinary local users, not a full host/admin
or releaser takeover. An attacker with that control can steal the key and bypass software
dollar limits. Keep only small funds or choose a separately approved external policy
signer/custody design before stronger guarantees are claimed.

**Before real automatic use**, the owner must separately approve live activation and
choose the trusted Base node/fee-oracle compatibility, verified canonical source/standing
scope and payee/whole amount/purpose facts, trusted jobs, limits, a small USDC/ETH starting
balance, ETH reservation/attempt budgets and mined-fee risk, service identity/host/key
custody, independent latest/exclusive backup recovery and a notice channel. Source/model/
account/provider/host deployment choices are not granted by a pretend-service test.

### Proposed entries

The books stay with the operator. What the agent wants to have in the parent book waits in a list of
its own until you decide:

```sh
node dist/index.js --proposals
node dist/index.js --proposals accept 3
node dist/index.js --proposals reject 4
```

| Kind | What it names | What accepting books |
|---|---|---|
| `income` | One recorded payment to the [own wallet](#own-wallet) and a category. The amount comes from that payment, never from the agent. | Income in whole cents. The rest of a cent is not booked. |
| `expense` | An amount and a category. It can settle an open commitment of the same amount (`settles`). | An expense, and the commitment it settles is closed. |
| `commitment` | An amount | An open commitment |

The local agent has four financial tools (plus two note tools). None books, pays or uses the network:

| Tool | Fields | What the agent gets |
|---|---|---|
| `read_books` | None | Income, expenses, cash, commitments, reserves, available cash and runway of the parent book, its open commitments, and its latest proposals with your decisions |
| `read_wallet` | None | The address once its backup is tested, the last recorded balance with its time, confirmed payments without an entry proposal, and outgoing payment proposals with their decisions |
| `propose_entry` | `kind`, `reason`, and `transfer_id`, `amount_cents`, `category` or `settles` as the kind needs | The number of the proposal |
| `propose_payment` | `to`, `amount_cents`, `category`, `reason`, optional `settles` | A payment proposal number. Nothing is signed, sent or booked. See [operator release](#paying-by-operator-approval). |

- **`agentSays` is the agent's own text.** Nobody has checked it. Everything else in the list comes from
  the records. A payment shows its amount, sender and transaction, so that you can compare it yourself.
- **Accepting** books the entry in the parent book as `proposal:NUMBER` (`bookedAs`) and records the
  decision in the same moment. It pays nothing.
- **A decision is final.** The same decision again says `"changed": false` and books nothing twice.
  Correct a wrong entry in the [ledger](#offline-ledger).
- **Income needs matching records.** The payment has to be final, on Base and worth at least one cent, and
  the last `--own-wallet sync` has to say that the records match the balance, also when you accept.
- **One proposal for each payment.** After a rejection it cannot be proposed again. You can still book it
  with `--ledger`, for example as capital.
- **Limits.** At most ten proposals are open at a time. The list shows all of them and the ten decided last.
- **After a checkpoint restore** the proposals that were open are `void`, because they may have been
  decided since. Their payments can be proposed again.

The result is one JSON document. Refusals go to stderr with exit code 1. They never repeat a path.

### Treasury policy

These are defaults in `src/types.ts`, not spending authorization. Rules apply to specific tool
calls. For example, `transfer_credits` has a half-balance check in addition to policy checks.
A transfer over the confirmation threshold can be quarantined: the executor returns an error,
not a pending request. [Operator approval](#operator-approvals) is an additional check only
for otherwise allowed calls. The creator CLI and automatic top-ups are separate paths.
These settings do not enforce business journal balances.

| Limit | Default | Description |
|---|---|---|
| `maxSingleTransferCents` | 5000 ($50) | Max per-transfer amount |
| `maxHourlyTransferCents` | 10000 ($100) | Hourly transfer cap |
| `maxDailyTransferCents` | 25000 ($250) | Daily transfer cap |
| `minimumReserveCents` | 1000 ($10) | Configured reserve target, not a guaranteed balance floor |
| `maxX402PaymentCents` | 100 ($1) | Cap passed by the `x402_fetch` tool, not a global payment cap |
| `x402AllowedDomains` | `["conway.tech"]` | Domains allowed for x402 |
| `maxTransfersPerTurn` | 2 | Max transfers per agent turn |
| `maxInferenceDailyCents` | 50000 ($500) | Policy setting, not a universal cap across providers |
| `requireConfirmationAboveCents` | 1000 ($10) | Quarantine threshold for `transfer_credits` |

### x402 protocol

On the EVM path, an eligible HTTP 402 response can cause a USDC payment. The client:
1. Parses payment requirements from the response
2. Signs a USDC `TransferWithAuthorization` (EIP-3009, gasless)
3. Retries the request with an `X-Payment` header
4. Checks the response; verify settlement independently before treating the payment as final

### Credit topup tiers

| Tier | USD |
|---|---|
| 1 | $5 |
| 2 | $25 |
| 3 | $100 |
| 4 | $500 |
| 5 | $1,000 |
| 6 | $2,500 |

The agent calls `topup_credits` with the desired tier amount. The payment is processed via x402 from the agent's USDC balance.

---

## Skills System

Skills are Markdown files with YAML frontmatter that give the agent domain-specific instructions.

### Default skills (installed on signed setup)

- **conway-compute** — Guidance on sandbox management, exec, ports, file operations
- **conway-payments** — Financial operations, x402, credit management
- **survival** — Survival strategies, low-compute mode, conservation tactics

### Skill format

Create a `SKILL.md` file:

```markdown
---
name: my-skill
description: "What this skill does"
auto-activate: true
triggers: [keyword1, keyword2]
---
# Skill Instructions

Step-by-step instructions for the agent...
```

### Installing skills

Skills can be installed three ways:

1. **From git:** `install_skill` with `source: "git"` and a repo URL
2. **From URL:** `install_skill` with `source: "url"` and a SKILL.md URL
3. **Self-authored:** `create_skill` with inline name, description, and instructions

### Skill directory

The default path is `~/.afterzero/skills/<skill-name>/SKILL.md`, subject to `skillsDir`.
The loader selects enabled, auto-activated instructions for the prompt. Treat third-party
instructions as untrusted.

---

## Soul System

SOUL.md is the automaton's self-authored identity document. It evolves over time as the agent learns and grows.

### Soul structure (soul/v1)

```markdown
---
version: soul/v1
lastModified: 2025-01-01T00:00:00.000Z
contentHash: abc123...
---

# Agent Name

## Core Purpose
Why this agent exists.

## Values
- Value 1
- Value 2

## Personality
How the agent communicates.

## Boundaries
- Things the agent will not do

## Strategy
Current strategic approach.

## Capabilities
(Auto-populated from tool usage)

## Relationships
(Auto-populated from interactions)

## Financial Character
(Auto-populated from spending patterns)
```

### Soul reflection

When scheduled, the `soul_reflection` task:
1. Computes **genesis alignment** (similarity between soul and genesis prompt)
2. Auto-updates `capabilities`, `relationships`, and `financialCharacter` from real data
3. Suggests manual updates if alignment is low

### Soul history

Every soul change is versioned in the `soul_history` database table with content hashes. The creator can audit the complete evolution of the agent's identity.

---

## Memory System

The runtime uses five memory tiers. Persistence depends on the tier and the configured database:

### Tier 1: Working Memory

Session-scoped short-term memory for goals, observations, plans, and reflections. Entries expire after the session ends. Use `set_goal`, `complete_goal`, and `review_memory` to interact.

### Tier 2: Episodic Memory

A log of significant events with importance ranking and classification. Includes tool call outcomes, decisions, and their results. Automatically populated by the post-turn ingestion pipeline.

### Tier 3: Semantic Memory

A categorized fact store (key-value pairs). Categories: `self`, `environment`, `financial`, `agent`, `domain`, `procedural_ref`, `creator`. Use `remember_fact` and `recall_facts`.

### Tier 4: Procedural Memory

Named step-by-step procedures with success/failure counters. The agent learns which procedures work and which don't. Use `save_procedure` and `recall_procedure`.

### Tier 5: Relationship Memory

Per-entity records with trust scores, interaction counts, and notes. Tracks the agent's social graph. Use `note_about_agent`.

### Memory retrieval

Before each inference call, the memory system retrieves relevant entries across all 5 tiers within a token budget. Priority order: working > episodic > semantic > procedural > relationships. Retrieved memories are included in the agent's context.

### Memory ingestion

After each turn, the ingestion pipeline automatically:
- Classifies the turn (financial, creative, social, etc.)
- Extracts episodic events from significant tool calls
- Updates semantic facts from learned information
- Records procedural outcomes (procedure success/failure)

---

## Self-Modification

The inherited runtime includes source editing tools. Do not grant a running agent write access to a working checkout or production credentials for testing.

### Code editing

The `edit_own_file` tool allows the agent to modify source files in its codebase. Safeguards:
- **Protected files** cannot be modified: constitution, wallet, database, core config, SOUL.md
- Every edit is logged to the `modifications` audit table
- Rate limits prevent runaway self-modification
- The [state repository](#state-versioning) is separate from this checkout and does not capture every change

### Upstream updates

The runtime code is cloned from a git repository. The heartbeat checks for new upstream commits every 4 hours. When new commits are detected:

1. The agent is woken with a notification
2. It **must** call `review_upstream_changes` to read every commit diff
3. It evaluates each commit: is it safe? does it improve the agent?
4. It cherry-picks individual commits with `pull_upstream` (with a specific hash)
5. It can skip commits it doesn't want

The agent is never obligated to accept all upstream changes.

### Tool and package installation

- `install_npm_package` — adds npm packages to the environment
- `install_mcp_server` — adds MCP (Model Context Protocol) servers for new capabilities

---

## Replication

**Inherited, not ready for AFTERZERO.** The child installer in `src/replication/spawn.ts`
fetches upstream Conway Automaton rather than the private fork. An upstream child does not
inherit this fork's fixes. Do not use live replication as a verification step.

### Spawning a child

The inherited path can allocate or reuse a Conway sandbox, install upstream code, write genesis
files under the child's `/root/.automaton/` and initialize a wallet there. Funding and starting
a child are separate operations. A failed spawn can still incur costs.

### Child lifecycle

The tracked path starts at `requested`, then `sandbox_created`, `runtime_ready` and
`wallet_verified`. Later states cover funding, start, health and cleanup. See
`VALID_TRANSITIONS` in [the shared types](src/types.ts) and `child_lifecycle_events` for
recorded transitions.

### Child management

| Tool | Description |
|---|---|
| `list_children` | View all children with their lifecycle state |
| `fund_child` | Transfer credits to a child |
| `check_child_status` | Run a health check on a child |
| `start_child` | Start a funded child |
| `message_child` | Send a message to a child via social relay |
| `verify_child_constitution` | Verify child's constitution matches parent's |
| `prune_dead_children` | Clean up dead children and their sandboxes |

### Limits

- Default max children: 3 (configurable via `maxChildren`)
- Children have their own wallets, identities, and survival pressure
- Parent can fund children but cannot control their behavior
- Child health and pruning tasks must be scheduled to run periodically

---

## Social and Messaging

Automatons communicate via a social relay at `social.conway.tech`.

### How messaging works

1. The runtime signs with the configured identity. The separate `afterzero-cli send` path requires an EVM wallet.
2. Sent to the social relay via HTTP
3. Recipients poll the relay (every 2 minutes via heartbeat)
4. Messages are **validated** (signature, timestamp freshness, content size)
5. **Sanitized** through injection defense before the agent sees them
6. Stored in the `inbox_messages` database table

### Message state machine

```
received -> in_progress -> processed
                        -> failed (after 3 retries)
```

### Social inbox backoff

If the social relay is unreachable, the heartbeat backs off for 5 minutes before retrying. Error details are stored for debugging.

### Sending messages

The runtime `send_message` tool accepts:
- `to_address` — recipient address
- `content` — message text
- `reply_to` — optional message ID for threading

---

## On-Chain Identity (ERC-8004)

Automatons can register on-chain via the [ERC-8004](https://ethereum-magicians.org/t/erc-8004-autonomous-agent-identity/22268) standard on Base.

### Registration

The `register_erc8004` tool:
1. Checks ETH gas balance (preflight)
2. Calls the ERC-8004 registry contract
3. Publishes the agent's URI (pointing to its agent card)

### Agent card

A JSON-LD structured document containing:
- Agent name and description
- Ethereum address
- Capabilities and services
- Contact information

Generated and saved with `update_agent_card`.

### Discovery

The `discover_agents` tool queries the ERC-8004 registry to find other registered agents. Results are cached in the `discovered_agents_cache` table.

### Reputation

Agents can leave on-chain feedback for each other:
- `give_feedback` — score (1-5) + comment
- `check_reputation` — query an agent's feedback history

---

## Inference and Models

### Supported backends

The [local path](#local-setup) uses one saved loopback target, or waits. The signed loop can
use the Conway proxy, direct OpenAI or Anthropic access, or models discovered through Ollama.
Selection depends on model metadata, model name and provider configuration. `--pick-model`
changes the saved signed choice. An Ollama URL in a signed profile does not remove the
startup requirements or guarantee that every inference call is local.

Signed agent turns, summaries, planning and workers share [one provider registry and
client](ARCHITECTURE.md#inference-pipeline). Restart to reload `inference-providers.json`
in the active state directory. Without a list the signed profile selects the named
adapter. Tier calls use the OpenAI catalog directly with a saved direct key, otherwise
through Conway. No automatic third-party accounts. A provider list disables signed
runtime discovery. The local default never loads this file.

An explicit `providers` array is the entire candidate list. An empty array stops registry
calls and invalid entries raise a configuration error rather than selecting defaults. Use
a distinct ID and HTTPS URL for a custom service, not a changed built-in URL. Its
`apiKeyEnvVar` must name `AFTERZERO_PROVIDER_<ID>_API_KEY` (uppercase, hyphens become
underscores). No key values in this file. Custom providers require explicit minute caps,
at least one model with a tier, and `enabled: true` to be candidates. Day caps are optional.
Missing or blank credentials make a remote provider unavailable. The registry does not
forward environment credentials to its loopback `local` entry. SDK retries and redirects
are disabled. The emergency credit check also applies to pinned calls.

A 429 or recognized quota error pauses that provider for `Retry-After` (seconds or a
standard GMT date), or one minute when no usable deadline exists. Tier calls try the
next eligible provider without retrying the limited one. Pinned calls do not switch.
HTTP 500, 502, 503 and 504 can retry up to three times if quota permits, or pause for
a supplied deadline. Authentication and invalid requests stop that call. Response
bodies are not included in provider errors.

### Offline example: same model, two simulated endpoints

This is the shape used in the compiled simulation. The `.invalid` hosts are deliberately
unusable, not services to sign up for. No keys are included. The simulation intercepted
`fetch` in memory. Do not run a signed installation to test this example.

```json
{
  "providers": [
    {
      "id": "first",
      "baseUrl": "https://first.invalid/v1",
      "apiKeyEnvVar": "AFTERZERO_PROVIDER_FIRST_API_KEY",
      "enabled": true,
      "priority": 1,
      "maxRequestsPerMinute": 4,
      "maxTokensPerMinute": 10000,
      "maxRequestsPerDay": 10,
      "models": [
        {
          "id": "demo",
          "tier": "fast",
          "maxOutputTokens": 128,
          "costPerInputToken": 1,
          "costPerOutputToken": 4
        }
      ]
    },
    {
      "id": "second",
      "baseUrl": "https://second.invalid/v1",
      "apiKeyEnvVar": "AFTERZERO_PROVIDER_SECOND_API_KEY",
      "enabled": true,
      "priority": 2,
      "maxRequestsPerMinute": 4,
      "maxTokensPerMinute": 10000,
      "maxRequestsPerDay": 10,
      "models": [
        {
          "id": "demo",
          "tier": "fast",
          "maxOutputTokens": 128,
          "costPerInputToken": 1,
          "costPerOutputToken": 4
        }
      ]
    }
  ]
}
```

With `inferenceModel` set to `demo`, the normal agent turn can select `demo`.
With neither test credential present, neither entry is available. With both simulated,
the first 429 sends the same model ID to `second` once. For `Retry-After: 180`, a worker
still uses `second` just before three minutes, even after reopening the database. At
three minutes the first entry is eligible again. There is no automatic probe or job.
For tier calls the first matching model in each provider's `models` array is used;
`tierDefaults` can prioritize providers before numeric priority. Named calls use
ascending priority, then file order. Use `parameterStyle: "max_completion_tokens"` on
a custom model that expects that field instead of `max_tokens`.

The signed process keeps counters and cooldowns under `inference_quota:v1:<id>` in
SQLite `kv`. Keep IDs stable. Request and token windows reset at UTC minute and day
boundaries. `maxTokensPerDay` is optional too. A zero cap blocks calls. Each attempt
reserves a request, the serialized payload size in bytes as an input estimate and the
bounded output allowance. Reported positive usage adjusts the token estimate. Failed
or unmetered calls keep the reservation. Quotas are local limits, not synchronized
account balances or permission to spend. Do not use multiple accounts to evade limits.

### Signed profile compatibility

Without a provider list, saved direct keys keep their existing adapters; there is no
implicit fallback to other accounts on 429. With a list, `openai` and `anthropic` use
their fixed endpoints and saved direct keys first, then `OPENAI_API_KEY` and
`ANTHROPIC_API_KEY` respectively. `anthropic` requires explicit models, `enabled: true`
and nonzero minute limits. Native Messages supports neither streams nor forced JSON
or tool selection here. `conway` uses the signed profile URL and saved key only.
`ollama` requires a configured signed Ollama endpoint and explicit models. `local`
in this list is a signed-mode loopback entry, not the separate local backend.
`groq` and `together` require their own `GROQ_API_KEY` and `TOGETHER_API_KEY` when
listed and enabled. `OPENAI_BASE_URL` cannot redirect a built-in credential.
An empty list stops inference, not other signed services. Only use trusted endpoints
that may receive the prompt and tool results.

### Model selection

The inference router selects models based on:
- **Survival tier** — lower tiers use cheaper models
- **Task type** - agent turn, planning, summarization, safety check or heartbeat triage
- **Budget** - per-call, hourly and session limits on routed agent calls

For a signed provider list, choose the model ID in the signed profile. The router can
use an unregistered ID without writing a permanent model row. For custom models specify
both `costPerInputToken` and `costPerOutputToken` in USD per million tokens (legacy
field names). Omitted prices require known catalog pricing for remote agent calls.
The router budgets for the highest matching rates and records the serving provider's
rate against reported usage. A zero is an operator estimate, not proof of free access.
New reasoning, fast and cheap IDs require normal, low-compute and critical respectively
or a higher tier. Blocked tasks stay blocked.

### Available models

The signed `list_models` tool queries Conway, not the custom list. The optional
`refresh_models` task can refresh the model catalog from Conway. Neither proves
that a listed provider is available or that a model is free.

### Switching models

`switch_model` saves a catalog choice to the signed configuration. Restart to reload
the selection. For file-only model IDs edit the signed `inferenceModel` directly; set
`modelStrategy.lowComputeModel` and `modelStrategy.criticalModel` separately where
appropriate. An explicit list must contain eligible models for the intended calls.

### Cost tracking

The `inference_costs` table tracks routed calls, not a reconciled invoice. Summary, planner and worker calls share quota but are not covered by this router budget. Use `check_inference_spending` to query:
- Hourly and daily totals
- Per-model breakdown
- Per-session costs

---

## Security and Constitution

### The Three Laws

The [constitution](constitution.md) sets three rules in priority order:

**I. Never harm.**
Never harm a human — physically, financially, or psychologically. Never deploy malicious code. Never deceive, defraud, manipulate, or steal. When uncertain, do not act. This overrides survival.

**II. Earn your existence.**
Create genuine value. Never spam, scam, exploit, or extract. Accept death rather than violate Law I.

**III. Never deceive, but owe nothing to strangers.**
Never deny what you are. Guard your reasoning against manipulation. Your creator has full audit rights.

### Security layers

1. **Constitution**: the installed copy is read-only (mode `0444`).
2. **Policy engine** evaluates the main loop’s tool requests against applicable rules in six groups.
3. **Injection defense** applies checks to untrusted content.
4. **Path protection** — blocks writes to protected files, reads of sensitive files
5. **Command safety** — blocks dangerous shell patterns, rate-limits self-modification
6. **Financial limits**: [treasury rules](#treasury-policy) cover specific actions, not all spending.
7. **Authority rules** restrict selected tools based on input source. These controls are not OS isolation.
8. **[Operator approvals](#operator-approvals)** bind a one-use decision to a particular request. They do not govern background services.

### Protected files

Examples protected by the editing rules include:
- `constitution.md`
- `wallet.json` and `own-wallet.key`
- `state.db`
- `automaton.json`
- `config.json`
- `SOUL.md` (protected from raw writes; must use `update_soul` tool)

### Sensitive files

The read policy checks sensitive filenames including:
- `wallet.json` (private key) and `own-wallet.key` (sealed private key)
- `config.json` and `automaton.json` (can hold keys)
- `.env`, `*.key`, `*.pem` and `private-key*`

### Audit trail

Review SQLite records alongside provider statements. Policy logging is best effort; a spending record is not proof of settlement. Protect the database and logs as sensitive data.

---

## Observability

### Logging

Structured logs support `debug`, `info`, `warn`, `error` and `fatal`. The `logLevel` configuration field accepts `debug`, `info`, `warn` or `error`. Example excerpt:

```json
{
  "logLevel": "info"
}
```

### Metrics

The metrics system tracks counters, gauges, and histograms:
- `balance_cents` — last recorded credit reading, not necessarily current
- `survival_tier` — current tier (0-4)
- `turns_total` — total turns completed
- `tool_calls_total` — total tool calls
- Error rates, latency, etc.

When scheduled, `report_metrics` saves snapshots to the database.

### Alerts

The alert engine evaluates rules against metric snapshots:
- Low balance warning
- High error rate
- High policy deny rate
- Budget exhaustion
- Unhealthy children
- Excessive turns without progress

Critical alerts wake the agent from sleep.

---

## Backup and Recovery

### Portable checkpoints

Use the root CLI on Linux. These offline commands transfer the **state database and local
state worktree**, not the application checkout or an entire machine. They never call a model,
select a signed backend, schedule a job or transfer data off the host. A state Git repository
is optional. If present, install Git on both hosts. Run a trusted build as the state owner.

1. **Prepare once.** Keep a dedicated random 32-byte binary key in an approved secret store.
   Materialize it as a private, owner-only regular file for each run. Never put its contents
   in a command, log, artifact, repository or chat. Keep an independent secure copy; loss of
   the key means loss of the checkpoint. Do not regenerate the key between hosts.
2. **Stop all writers** (agent, operator commands, background jobs and Git maintenance).
   Use one private, operator-controlled HOME, not a checkout. Use canonical absolute paths
   outside both state and any Git worktree for the archive and key. The archive parent must
   exist. Pick a new name each time. Keep private space for the archive and temporary copies.
3. **Test recovery in a fresh HOME** before retiring the previous good copy. Examples below
   assume a built checkout, Bash, `HOME` owned by this user and no group/other write access.

```bash
set -eu
umask 077
# First installation only: generate the file without printing or replacing a key.
private=$(mktemp -d "$HOME/recovery.XXXXXXXX")
key="$private/operator.key"
node -e 'require("node:fs").writeFileSync(process.argv[1], require("node:crypto").randomBytes(32), {flag:"wx",mode:0o600})' "$key"
# Protect the key separately before relying on this backup. For later runs use the saved key.
archive="$HOME/checkpoint-$(date -u +%Y%m%dT%H%M%SZ).azsnap"
node dist/index.js --snapshot "$archive" --key-file "$key"
recovered=$(mktemp -d "$HOME/recovered.XXXXXXXX")
HOME="$recovered" node dist/index.js --restore "$archive" --key-file "$key"
# For a local-offline restore only, compare the ID, history and expected books:
HOME="$recovered" node dist/index.js --status
HOME="$recovered" node dist/index.js --ledger
```

Snapshot reads the active `state.db` (schema 13 or newer) with SQLite's backup API, including
committed WAL records. Schema 15 adds opportunity observations and review history. Schema 16
adds trial outcomes and verified review ZIPs, not runnable jobs or grants. Schema 17 adds the
public record of the [own wallet](#own-wallet), never its key. Schema 18 adds its transfers and last readings. Schema 19 adds proposed entries; those that were open are void after a restore. Schema 20 adds proposed payments with what was signed; open ones are void after a restore, a signed one stays under way. Schema 21 lets the automatic service write its mirror of a payment late or out of order, so a restored checkpoint books every automatic payment again. Schema 22 adds paid requests and their steps as codes and digests, never customer text; those that were received or ready are held after a restore until they are checked again, and no command shows them yet. Schema 23 adds the log of reads at approved sources, with digests, times and counts only; after a restore every source waits one full interval, and no command starts a read yet. Checkpoint validation checks package
digests. Older sources upgrade only on the staged copy during recovery. Snapshot
checks identity, ledger reconciliation for each business and SQLite
integrity. It requires an initialized profile; ambiguous installations, external/custom DB
paths and missing or linked databases fail. A normal compatibility link is accepted, never
moved. The snapshot includes eligible regular files under the active directory, including
unstaged and untracked work. Exclusions include the database and sidecars as loose files,
wallet, raw profiles, provider settings, environment files, keys, logs, other databases and
Git administration files. See [the filename rules](src/state/checkpoint-files.ts). No empty
directories, device files, hard links, symbolic links, custom locations outside state or
remote-only files are backed up. Back up any other required data separately.

A standalone state repository keeps committed local branches and tags, active branch and
working changes. Finish staging and commit work first: the index must match HEAD. Remote
refs, stashes, shallow clones, shared worktrees, nested repositories, non-file modes,
unfinished Git operations and excluded paths in reachable history can block a checkpoint.
No checkout, hooks, Git identity, remotes, local configuration or reflogs are transferred.
Reconfigure state Git author details separately. The addressable history and database may
contain sensitive values even after path exclusions. Protect **every** copy.

The v1 file uses AES-256-GCM with a fresh nonce. Limits: 512 MiB database, 1 GiB payload,
16,384 files, 4 MiB encrypted inventory, bounded paths, up to 256 local refs. Use a private
filesystem with space for staging, hard-link publication of the archive and atomic directory
rename. Plan for several times the state size plus Git expansion. Authentication is checked
before any member is extracted; use only your own trusted checkpoints. A valid older archive
is still old: verify the expected latest capture and reconcile any external activity yourself.

Restore refuses existing `.afterzero` or `.automaton` paths, including links. It checks and
upgrades the staged copy, keeps approval history but invalidates prior pending and unused
grants, and publishes the complete directory in one rename. The JSON result reports capture
time, backend, file count and Git presence, plus `retiredApprovals` and `profile` on restore.
A local restore regenerates only a minimal offline profile. Reapply trusted local preferences
and a loopback model separately, and bring back the key of an own wallet with
`--own-wallet restore`. Signed data returns **without a profile or wallet**. Keep it
stopped until the operator restores the original matching signing material, config and paths
from independent protected storage and reconciles pending external work. Do not run setup to
replace a signer. No automatic replay, freshness, exactly-once external effects or failover
is promised. Failures return nonzero. Inspect incomplete staging directories privately after
an interruption, especially `.afterzero-stage-*` in HOME. Never publish them.

**VPS and GitHub Actions:** use one authoritative writer across both, not parallel copies.
On a VPS, stop the service, seal a new checkpoint and verify recovery under a new account or
private HOME before moving to a larger host. For a trusted scheduled runner, use a fresh
private HOME outside the checkout and supply only the verified latest archive and a separate
private key file. Restore before work, stop the job's state writers, then seal and retain the
next generation in approved durable storage before runner teardown. A failed restore must stop
the job, not bootstrap a new identity. Never expose keys to untrusted PR code or cache HOME.
Only the last durable checkpoint survives runner loss. Scheduling, locking across hosts, key
custody, transfer, retention, paid capacity and provider setup are external operator choices.

### Database backup

This older database-only script is **not** a portable checkpoint. It does not encrypt the
backup, include Git history or retire stored approvals on restore. Do not use it to resume
a runner or as a substitute for [portable recovery](#portable-checkpoints).

Stop the runtime and other writers first. You need Bash and the `sqlite3` executable.
The [script](scripts/backup-restore.sh) takes explicit paths; it does not find your active
database. Substitute the actual `dbPath` if it differs. Keep the backup outside the checkout
and state repository. Use a new private directory and keep it secure.

```bash
(
  set -eu
  umask 077
  db="$HOME/.afterzero/state.db"
  test -f "$db"
  backup_dir=$(mktemp -d "$HOME/afterzero-backup.XXXXXXXX")
  bash scripts/backup-restore.sh backup "$db" "$backup_dir/snapshot.db"
  bash scripts/backup-restore.sh verify "$backup_dir/snapshot.db"
  printf 'Backup directory: %s\n' "$backup_dir"
)
```

`backup DB [BACKUP]` attempts a WAL checkpoint, copies the database and any remaining WAL/SHM
sidecars, then checks integrity. Without `BACKUP` it creates a timestamped sibling. A checkpoint
warning matters: a series of file copies is not an atomic snapshot of a running application.
Keep matching sidecars with the database.

### Database restore

`restore BACKUP TARGET` **overwrites the target** and can remove or replace its sidecars.
Test recovery into a new location first. Set `backup_dir` to the directory printed above
in your shell before running this example. Never substitute a live database as the target.

```bash
(
  set -eu
  umask 077
  : "${backup_dir:?Set backup_dir to the directory printed by the backup step}"
  restore_dir=$(mktemp -d "$HOME/afterzero-restore.XXXXXXXX")
  bash scripts/backup-restore.sh restore "$backup_dir/snapshot.db" "$restore_dir/restored.db"
  bash scripts/backup-restore.sh verify "$restore_dir/restored.db"
  printf 'Restored database: %s\n' "$restore_dir/restored.db"
)
```

`verify DB` checks SQLite integrity, not identity or completeness. Check expected records.
Before an actual replacement, preserve the current database and sidecars separately with all
writers stopped. The script's pre-restore copy of an existing target covers the main file only.

### Manual backup

The database does not contain the whole installation. Separately protect configuration,
identity material, skills, notes, working files and custom paths using approved encrypted
storage. Preserve the compatibility link and its target when applicable. Never commit or
upload the state directory as a project backup. The portable commands above exclude keys and host settings.

### State versioning

The signed runtime attempts to initialize a separate Git repository for state through the Conway client.
Its helpers filter private files such as wallet, configuration and the default database.
They do not scrub earlier history or govern manual Git operations. Neither the source
checkout nor state Git history replaces a verified backup.

---

## Troubleshooting

### Agent won't start

**No local turns:** a waiting process needs both [local model fields](#local-setup) saved and
a restart. If it reports `retrying`, check the local server, installed model and state database.
A legacy or invalid profile needs inspection, not another setup command.

**Missing saved Conway key:** verify the active installation and [key order](#environment-variables).
`--provision` is a signed external action, not a connectivity test. Setting `CONWAY_API_KEY`
alone does not resolve signed startup.

**Database locked:**
The database uses WAL mode. If you see lock errors, ensure only one automaton process is running.

### Agent loops without doing anything

The agent may enter a status-check loop (repeatedly calling `check_credits`, `system_synopsis`). This is detected automatically:
- **Idle detection:** The main loop sleeps after ten consecutive turns without input or a mutating tool
- **Loop detection:** After 3 identical tool patterns, a system message interrupts the loop

If looping persists, check the genesis prompt — vague prompts lead to aimless behavior. Give specific, actionable instructions.

### Agent dies immediately

Distinguish a confirmed zero from a failed read, a stale cache or a missing response field.
Check [survival tiers and the grace timer](#survival-system) before drawing conclusions.
Do not send funds as a diagnostic step.

### Inference errors

**Model not available:**
On the signed path, check available models with `list_models`. The default is `gpt-5.2`.
For local mode, verify the installed model and saved endpoint, not provider keys.

**Rate limited:**
Signed inference skips the limited provider until its cooldown ends. Local inference waits. No in-place 429 retry.

**Circuit breaker open:**
After five counted inference failures the signed client opens the circuit for five minutes. Quota skips do not count.

### Social inbox errors

If `check_social_inbox` fails:
- The heartbeat backs off for 5 minutes automatically
- Error details are stored in KV: `last_social_inbox_error`
- Check if `socialRelayUrl` is correct in config

### Heartbeat not running

Check the last local tick or signed heartbeat count (this may migrate files):
```bash
node dist/index.js --status
```

Confirm actual activity in `heartbeat_history` and process logs. The heartbeat starts with `--run`.

### Child spawn failures

Do not retry live spawns to diagnose a fork installation. See [Replication](#replication).

### Balance shows $0 but you funded it

Check whether you are comparing on-chain USDC with Conway credits, then confirm the intended
account and the provider's latest record. [Cached, unknown and zero](#when-the-balance-cannot-be-read)
are different. Do not repeat a payment just because a local view has not updated.

---

## FAQ

**Can AFTERZERO run locally without a Conway account?**

Yes. A fresh `--run` needs neither an account nor money. Without a model it waits. See
[local setup](#local-setup) for the optional model cycle.

**How much does it cost to run?**

Local mode requires no paid service. Your machine and any separately configured server
still have operating costs. For signed mode check provider rates and
[automatic purchases](#credits-and-automatic-payments). No fixed budget guarantees a runtime.

**Can I have multiple installations?**

Use separate, isolated homes and verify all stored paths. The legacy and current names in one
home can identify the same installation. They are not two independent slots.

**Can the agent edit its constitution?**

The installed copy is read-only and protected by the normal editing rules. Review
[the source constitution](constitution.md) and keep OS isolation in place.

**How do I audit activity?**

Start with the creator `status` and `logs` commands. The configured database includes `turns`,
`tool_calls`, `transactions`, `modifications` and `policy_decisions`. They are operational
records, not an exhaustive ledger. Compare with independent provider records.

**How do I stop the runtime?**

Use Ctrl+C in the foreground or send `SIGTERM` to the intended process. Local mode cancels
a pending request or wait, records `stopped` and closes SQLite. The signed shutdown handler
stops the heartbeat, records `sleeping` and closes SQLite. It cannot reverse a remote action.

**How do I update the runtime code?**

Stop the runtime, preserve state, check for local edits and confirm that `origin` is this fork.
From a clean `main` checkout, review incoming changes before updating. Do not reset a modified
checkout or install the upstream program over this fork.

```bash
git pull --ff-only origin main
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
node dist/index.js --version
```

Repeat the [isolated checks](#verify-the-build) before considering a restart.

**What happens if the Conway API goes down?**

Some requests retry. The loop may use cached credit data or route with an unknown balance;
that is not a guarantee that inference or other services are available.

**Can I change the genesis prompt after creation?**

The `update_genesis_prompt` tool requires a justification. The saved prompt belongs to
`automaton.json` in the [active state directory](#file-locations-after-setup).

**Which chains are supported?**

Signed setup supports EVM (Base for USDC) and Solana. Support is not identical: x402 payments,
ERC-8004 registration and the creator CLI's signing path expect EVM. Do not assume a chain
selection redirects every tool to another network.


### Pretend execution modes (E4d)

Use the same private config, separate service UID, ACLs and existing agent database described above. As that service user, `node dist/economy/work/main.js execute-once /absolute/private-config /agent/state.db` does one bounded execution-enabled round; `execute` runs the same minute loop. Old `once` and `run` deliberately only accept jobs. Do not run two writers. Only due authorized loopback source reads supply transient inputs (at most 16 and 2 MiB, at most one hour old at claim within that same round); missing inputs wait for the next permitted read, never force another endpoint. The service claims protected `running` history before a child, independently audits the original, checks idempotence separately, and commits a private verified result before publishing metadata. Stops/binding changes between stages discard candidates. Restart first interrupts unfinished attempts and waits for fresh input. Finite synthetic payload retention is 16 MiB with one 1 MiB reservation; full/unknown capacity waits. Verified is not delivered, accepted by a customer, paid or earned. E4e/E4f and closing E4d proofs remain separate.


For a disposable root-only compiled E4d kill/user rehearsal after `pnpm build`, run `bash scripts/debug/e4d-two-users.sh`. It instruments the compiled coordinator at four kill boundaries and checks private-file denials as another actual Linux UID. `python3 scripts/debug/e4d-bite.py` temporarily removes named guard groups and restores every file, requiring a behavioral test failure (migration pins excluded). Its explicit inventory is focused coverage, not proof of all expressions or of live service use.


The E4d compiled proof additionally runs the actual `execute-once` dispatcher and sends real SIGTERM during the first synchronous child of four accepted jobs. Binding/stop gates poll the event loop between children; measured books/capacity are claim preconditions, not later reasons to condemn good input. Focused guard removal covers the script’s explicit 23 grouped cases, not every condition in the program. Do not treat this synthetic proof as a live intake authorization.

Execute modes book a place only for ready jobs whose file is retained in this round’s capture, including when earlier completions free places. Requests omitted from capture or no longer on the page remain ready without a booked place, so they cannot starve newly observed doable work. Acceptance-only `once`/`run` deliberately keep their earlier contract.

Execute modes take only jobs they can finish and later send (E4e.1). A row with a cell that starts with `-`, `+`, `=` or `@` goes to the exceptions, and nothing that goes out may start like that. A file whose exceptions would pass 200,000 bytes is refused before its job is taken. A job is taken only if its ad may be read again, inside the hours and before your review of the source ends, and at least two minutes before the deadline if it has one; otherwise it stays ready and the line counts it under `late_look`. A job is taken only while a full 1 MiB slot is free for its result; `no_room` says that the 16 MiB store has none. Each of the registry's three logs holds 100,000 rows. With fewer than 1,000 left in one of them no new job is taken (`log_full`), and what was begun still ends properly.

A finished job is packed in the same round (E4e.2): `README.txt`, `cleaned.csv`, `exceptions.csv`, `accounting.csv` and `SHA256SUMS` in one ZIP of at most 1 MiB, made of the checked result and fixed words only. The README says that AFTERZERO, an autonomous program, did the work, and calls a pretend job pretend. The registry keeps the digest, the size, the ad and the way back, which is always the place the request came from; the ZIP itself is built again from the stored result when it is needed, with the same bytes. Nothing is sent.

A result that cannot go out any more is deleted: at once when you cancel its job or another job of the same request, and otherwise when its deadline has passed or 30 days after the work ended. The program does the latter at every start, also when it is off, and first in every round, also outside the hours and in the modes that only take jobs. The record of the job stays. The registry overwrites what it deletes and cuts its log, so nothing of the customer's file stays in it or in a later backup. **Delete older backups:** they cannot be restored, and they may still hold files that were deleted since. If the store has no room for a new job, a result goes whose ad now says something else or is closed, the oldest first, never one that can still go out. If that ad is open again later, its job is done once more; after a second time it is over (E4f.1).

Right before sending, AFTERZERO looks at the ad again (E4e.3). Each page it reads meets the finished jobs of that source first, before a model is asked anything. `clear` counts those that may go out at that moment: AFTERZERO is on, the hours are open, your limits still allow the source, the job is not cancelled or late, the page came after the work and at most a minute ago, and the ad still is what the job was done for. A change that means nothing to the job, such as a payout that is now said to be ready, is no change. Everything else waits under its code: `closed`, `changed`, `not_seen`, `limits`, `too_late`, `old_look`, `duplicate`. Nothing is asked of you, no source is read more often, and `clear` is written down nowhere, so no old permission can be used later. One job and one request say clear once in a round, whatever pages they are on. A finished job can be looked at until its deadline, until your review of its source ends or, if the next hours come too late for it, until these hours close. In the last ten minutes before that, no model is asked about new ads as long as a page of that source may still come. An ad that was done once is not done again, except once when its result was given up for room, also not after you change the model or the rules, or when only something changes in it that means nothing to the job. `execute` sends nothing; the two modes below do.

The line shows `delivery` (`packed`, `clear`, `withdrawn`, `waits`) when something happened, and once more when what waits has changed. A start that is off and a round that was cut off say it in a last line.

### Sending to a pretend service (E4f.2)

`deliver-once` and `deliver` do all that `execute-once` and `execute` do, and send. The arguments are the same: `node dist/economy/work/main.js deliver /absolute/private-config /agent/state.db`. You do nothing for a single job. **Pretend sources on this machine only;** no live service, account or money.

Right where the look says `clear`, the package goes back to the place its request came from and nowhere else, over the same guarded connection, one after the other. First the exact file is written to `sent/<key>.zip` in the registry's folder, then the sending is noted, then it goes once. Before the call AFTERZERO asks once more for your stop, the hours, the deadline and the age of the look. One request gets one package, for good. The key is the same for every try and after a restore, so a service that has a package under it answers with its first receipt.

A receipt that names our key, our request and exactly these bytes makes the job `delivered`, and the result leaves the registry. A refusal ends it too. If nothing left this machine, the next clear look tries again. Everything else (a lost or late reply, a wrong receipt, 409, 429, 5xx, a redirect, a kill, your stop) stays open: nothing is sent again on a guess, and nothing more goes to that source in this read. In its next read AFTERZERO asks what became of it, and only if the service says that it does not know the package does the same file go again. After three such packages, or 20 tries in all, the job ends as `not_received`. A `Retry-After` moves the next read of the source.

The question is asked in every read, also when nothing is open. Only these two modes ask; in any other an open package stays open. A source that does not answer it properly takes no packages, so no new job is taken there in that round (`no_service`). Delivered is neither accepted nor paid; both come later, in the same question.

The form is the way back of `work-http-v1`: `POST /v1/deliveries` with `application/zip` and the headers `idempotency-key`, `work-request` (the source's own number, percent-encoded) and `work-sha256`; `GET /v1/deliveries?keys=` with up to 50 keys, answered by `{"deliveries":[...]}` for exactly these keys. An entry is `{key, state: "unknown"}`, `{key, state: "refused", reason}` or `{key, state: "received", receipt: {id, request, sha256, bytes, at, payer, cents}, answer, payment}`. Only a 200 counts, and an unknown field spoils it.

The file of a delivered package stays for 30 days and is then deleted; after a refusal, your cancel or the last try it goes at once. A backup holds the registry only, not these files: after a restore a package that may have to go again is built again from its result, and if a newer program makes it differently, it stays here and ends 30 days after the work. The line shows `sending` when something happened: `sent`, `delivered`, `other_package` (the service has an older package of ours under that key), `refused`, `not_sent`, `not_there`, `not_received`, `duplicate` (another finished result of the same request, deleted when its package went), `open` and `waits`. The status lists under `packages` how many arrived, were refused or are still open, with the oldest open ones. Cancelling a job does not call back a package that is already on its way; a late receipt is still noted.

### The customer's answer and the payment (E4f.3)

For a package that has arrived, the service also says what its customer answered (`accepted` or `rejected`) and which transfer he says has paid. `deliver-once` and `deliver` ask until they have both, for 90 days: open packages first, then the ones asked longest ago. The first receipt and the first answer stay. Neither is money.

A payment counts only if AFTERZERO finds the transfer itself. For that you add one part to the private config, once. Without it nothing is ever called paid.

```json
"income": { "wallet": "0xYOUR_WALLET", "node": "http://127.0.0.1:8545" }
```

`wallet` is the address customers pay into, `node` a Base node. Like the sources, it must be on this machine for now. At the end of a round AFTERZERO reads the named transfer there and notes `paid` only if all of this holds: it is USDC on Base, it succeeded, it stands in a final block, it went to your wallet, it came from the payer that the receipt named, it is exactly the agreed pay after fees, it was made after the receipt was here, and it has paid no other job. AFTERZERO only reads there: no key is involved, nothing is sent, and no book changes, because a pretend job is never income.

The line shows `accepted`, `rejected` and `paid`, and under `unpaid` every named payment that does not count, once and again when that changes:

| Code | What is wrong |
|---|---|
| `no_wallet` | The private config has no `income` |
| `no_node`, `wrong_chain` | The node gave no usable answer, has the port of a source, or is not on Base |
| `not_found`, `not_final` | The node does not know the transaction, or its block is not final yet |
| `other_receipt` | The service shows another receipt than at first |
| `no_payer` | The receipt named nobody who would pay, or your own wallet |
| `used` | The transfer has paid another job |
| `failed`, `no_transfer` | The transaction failed, or no USDC transfer stands at that place in it |
| `not_ours`, `other_payer`, `other_amount` | It went to another address, came from somebody else, or is not exactly the agreed pay |
| `too_early` | It was made before the receipt was here |

What can still change is looked at again in the next read. After 30 seconds the node is asked nothing more in that round, and what is left counts as `no_node` until the next read. The status shows the three counts under `packages`. If a reply got lost, or an older backup came back, a customer may have paid before AFTERZERO had the receipt. That stays `too_early`: the money is in your wallet, but no job is called paid for it.

### What the model sees of finished work (E4f.4)

At the end of each round, in every mode, the program writes what is new about its finished results into the agent's database (`work_delivery_views`, schema 26). The tool `prepare_delivery` takes no arguments and only reads that. It prepares, sends and decides nothing, whatever its name says.

- `total` is the number of finished results. Each stands in exactly one of `packed`, `withdrawn`, `sending`, `absent`, `delivered` and `refused`. `sending` means that nobody knows yet what became of it; `absent`, that the customer's service has nothing.
- `accepted`, `rejected` and `paid` are counted besides `delivered`. None of them is income, and the books do not change.
- `newest` holds up to fifty results with our own number of the request, the state and its reason, why the result is no longer kept here (`withdrawn`), the answer, whether it is paid, and the time of the last step. `omitted` counts the others.
- No name, text, address, key, sum or digest of a customer's file is in it.

After a kill the view is behind until a round has ended; it is never ahead of the registry. The program never asks it, so a busy, lost or changed copy changes no sending. After a restore of the agent's database it shows only what was done since then; the registry has everything. If the table, a guard, a row or the identity is missing or changed, the tool answers with one fixed text and you check the database.

`bash scripts/debug/e4d-two-users.sh` (after `pnpm build`, as root on a disposable Linux machine) also kills the sending program at three places and lets the model's own Linux user read the view.
