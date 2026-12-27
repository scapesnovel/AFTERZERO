# AFTERZERO

> [!CAUTION]
> **Working on this repository, as a person or an AI assistant? Push every small change to `main` the
> moment you make it, then continue.** Do not wait until everything is finished. Tests, scripts and
> notes count too. If it is not on GitHub, it does not exist. The rules are in [HANDOFF.md](HANDOFF.md).
>
> **AFTERZERO decides by itself.** Never plan or build a step where the owner approves a single job.

AFTERZERO is a private fork of [Conway Research's Automaton](https://github.com/Conway-Research/automaton).
The goal is to start with no capital, find a problem people will pay to solve, deliver useful
work, and use the proceeds to cover costs, build reserves and grow independent ventures.

**This is a development build.** A fresh installation starts locally with no accounts,
wallet, API key or funds. It keeps a heartbeat and a stable ID in SQLite. A configured
local model can keep notes, read its books and wallet and
[propose entries and payments](DOCUMENTATION.md#proposed-entries), not run shell commands, contact customers or
spend money.
The optional signed Conway path can run tools and spend funds automatically. Only the
operator writes to the business journal. The agent can get [its own wallet](DOCUMENTATION.md#own-wallet)
offline and without Conway; the operator keeps the key, reads its balance and can
[release an exact proposed Base USDC payment](DOCUMENTATION.md#paying-by-operator-approval).
The model never signs or sends money. A successful local turn can run at $0 in `bootstrap`; the
[local operating tiers](DOCUMENTATION.md#local-operating-tiers) pace work using parent
runway, heartbeat and observed capacity.

Use [first-income review](docs/EARN.md) to compare small requests across services without spending.
`node dist/index.js --earn demo` shows the time-to-payment tradeoff on fictional inputs;
`node dist/index.js --earn samples` produces six independently checked fictional outputs.
Neither uses an account or installation state. Nothing is earned, accepted or sent.

The [offline opportunity commands](DOCUMENTATION.md#offline-opportunities) group coded
observations, rank reviewed needs and draft zero-cash prototypes. They do not fetch leads,
accept work, post income or start a worker. A separate [operator trial](DOCUMENTATION.md#offline-cleanup-trial)
can turn a reviewed retail cleanup draft into a verified, local ZIP on 1,000 **synthetic**
order lines. No customer file, external service, sale or delivery. See [Phase 2 scope](docs/PHASE2.md).

The [approval queue](DOCUMENTATION.md#operator-approvals) gates signed agent and worker tool
calls, not startup, background services or direct operator actions. An approval allows one
matching retry. It never overrides a disabled tool or a policy refusal. Keep signed mode off
unless its separate effects are authorized.

[Vision](docs/VISION.md) · [Current plan and results](HANDOFF.md) · [Runtime guide](DOCUMENTATION.md) · [Architecture](ARCHITECTURE.md)

## Build without starting the agent

Use an isolated Linux environment, Git, Node.js 22 and pnpm 10.28.1. The repository is private;
use a GitHub account with access. Do not put a token in the clone URL.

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

These commands build both workspace packages and show usage. They do not start a business,
provision an account or fund a wallet. The upstream installer installs a different program.

## Try an offline review

After building, run `node dist/index.js --scout` for the decisions, `--scout source` for the
fictional input or `--scout report` for a printable HTML review. [Save all three outputs](DOCUMENTATION.md#offline-scout)
without initializing the agent. Compare the two days: a cancellation and a larger order
remove two apparently suitable requests. These are simulated tenders, not leads or bids.

A [separate, one-time UK public data study](docs/FIND_A_TENDER_PILOT.md) found no verified
match and exposed limits in applying these rules to real notices. No live CLI or collection schedule.

## Run the tests

`pnpm typecheck` checks the runtime, not the test files. Run `pnpm run typecheck:tests`
to check the entire `src/` tree, including Vitest fixtures, without emitting files. This is
an additional check, not a substitute for running the tests. CI does not run it.

Use a disposable home and an isolated test environment with no real credentials. Vitest
blocks external fetch and socket hosts in test workers, not every process or transport.
Some tests create workspaces under `HOME`. The test script also needs Python 3.

```bash
(
  set -eu
  test_home=$(mktemp -d)
  trap 'rm -rf -- "$test_home"' EXIT
  export HOME="$test_home"
  pnpm run typecheck:tests
  bash scripts/colab/test.sh
)
```

Read the **Typecheck**, **Build** and **Tests** results in `colab-reports/REPORT-latest.md`.
For a focused run, append a file filter such as `src/__tests__/state-dir` to the script.
See [the testing guide](docs/COLAB_TESTING.md) for the optional Colab bench. Its old delta
packaging instructions no longer apply.

## Start locally

From this checkout, `node dist/index.js` is `afterzero` and `node packages/cli/dist/index.js`
is `afterzero-cli`. On a fresh installation no setup step is required. Use an isolated home:

```bash
node dist/index.js --run --backend local
```

The explicit `--backend local` prevents accidentally starting a saved signed profile.
On an empty home, plain `--run` does the same thing. Without a model it prints a setup hint,
records a heartbeat and waits. **No model means no turns or earnings.** Stop with Ctrl+C.
To enable notes, save both `inferenceModel` and a loopback `ollamaBaseUrl` in the local
`automaton.json`, then restart. See [local setup](DOCUMENTATION.md#local-setup).

| Operation | What to expect |
| --- | --- |
| `afterzero --help` or `--version` | No state migration. Output is a structured log message. |
| `afterzero --init` or `--setup` | Create or reuse a local profile and ID, then exit. No wallet or model request. |
| `afterzero --run` | Use the saved backend. Default to local only on a fresh installation. Never launch the signed wizard. |
| `afterzero --status` | Show the backend, recorded state and (locally) last operating tier. Can migrate state and open the configured database. |
| `afterzero --snapshot /archive --key-file /key` | [Offline checkpoint](DOCUMENTATION.md#portable-checkpoints) of SQLite and local state, including supported Git history. |
| `afterzero --restore /archive --key-file /key` | Recover into a fresh HOME without restoring wallet or provider credentials. |
| `afterzero --hosting` | [Review local hosting pressure and compare options](docs/HOSTING.md). No live lookup, signup, spending or automatic move. |
| `afterzero --earn` | [Review parent cash and grouped demand](docs/EARN.md). `batch MINUTES` compares independent coded requests; `demo` and `samples` are state-free. |
| `afterzero --scout` | [Replay fictional tenders](DOCUMENTATION.md#offline-scout) for human review only. No profile, network or state changes. |
| `afterzero --opportunities` | List local evidence and reasons. [Import, assess and draft](DOCUMENTATION.md#offline-opportunities) without starting either backend. |
| `afterzero --trial` | Inspect [trial history, run or export](DOCUMENTATION.md#offline-cleanup-trial) without starting either backend. |
| `afterzero --ledger` | Show the parent book on an initialized local installation. [Offline ledger commands](DOCUMENTATION.md#offline-ledger) record entries, not payments. |
| `afterzero --own-wallet` | Show the own wallet and payment proposals. [Create, verify or restore](DOCUMENTATION.md#own-wallet) offline; `sync` reads a named Base node and settles final payments. Only the operator can [pay an exact proposal](DOCUMENTATION.md#paying-by-operator-approval) with the private key file, or reject it offline. |
| `afterzero --proposals` | Show the [book entries that the agent proposes](DOCUMENTATION.md#proposed-entries). `accept NUMBER` books one, `reject NUMBER` books nothing. No payments. |
| `afterzero pending /absolute/path/to/state.db` | List active requests in an existing database. [Review, approve or deny](DOCUMENTATION.md#operator-approvals) with the root CLI. |
| `afterzero-cli status` or `logs` | Read the selected history. Neither command migrates the directory. |
| `afterzero --init --wallet` | The older Conway signer, not the own wallet. Only in a separate installation without a profile or database. Not a setup prerequisite. |
| `afterzero --setup --backend conway --wallet` | Fresh installation only. Creates a wallet, attempts signed provisioning, saves both opt-ins and exits. |
| `afterzero --provision` | Explicit signed request using a matching existing wallet. Saves a key without printing it. |
| `afterzero-cli send` or `fund` | External actions. Both require explicit Conway and wallet opt-ins and a matching wallet. `send` is EVM-only; `fund` needs a saved key. |

Do not use real credentials, sensitive data, funded wallets or production systems for
development. On the signed path a missing sandbox blocks the adapter's command, file and
port operations, **not** payments. The current child installer fetches upstream Automaton,
so replication is not ready for this fork.

## Upgrading an existing installation

Stop other instances first. New installations use `~/.afterzero/`. If only `~/.automaton/`
exists, normal startup or `--status` tries to rename it and leave a relative link at the old
name. Approval, ledger, wallet, opportunity and checkpoint commands do not perform this move. **Keep the link.** Existing database, skills and heartbeat paths may
still use it. No wallet copy is needed.

If both directories exist and only the old one has a wallet, the runtime stops rather than
creating a second identity. Read the diagnostic and identify the intended installation before
retrying. See [file locations and migration](DOCUMENTATION.md#file-locations-after-setup).

If a profile has no `backend`, status reports `legacy` and startup stops. Back up the state
and review paths, model settings and credentials before [choosing a backend](DOCUMENTATION.md#existing-profiles).
CLI options never rewrite an existing profile. With files but no profile, restore the original
or, after inspection, explicitly choose local mode with `--setup --backend local`.

The signed runtime reads `AFTERZERO_CREDITS_BALANCE`, `AFTERZERO_INFERENCE_TASK_TYPE` and
`AFTERZERO_RPC_URL`. The corresponding `AUTOMATON_` setting is used if the new one is empty
or absent. Provider-specific names have not changed. Local mode uses only `AFTERZERO_RPC_URL`, and only
for `--own-wallet sync` and `pay`. See [environment variables](DOCUMENTATION.md#environment-variables).

## Operating principles and development

The [constitution](constitution.md) puts avoiding harm first, earning through genuine value
second, and honesty with legitimate oversight third. The [governance rules](docs/VISION.md)
require human authorization for financial account access, significant spending, legal
commitments, sensitive personal information, hiring, regulated activity and critical security
changes. A spending limit is not authorization.

Before contributing, read [HANDOFF.md](HANDOFF.md) and the [Phase 1 audit](docs/PHASE1_AUDIT.md).
Record the plan before coding. Keep changes small, test them, and update the handoff in the
same commit. The code is authoritative when a reference guide disagrees.

## License

The original work by Conway Research and this fork's changes are under the [MIT license](LICENSE).
See [NOTICE](NOTICE) for attribution. AFTERZERO is independent of Conway Research.
