# AFTERZERO

AFTERZERO is a private fork of [Conway Research's Automaton](https://github.com/Conway-Research/automaton).
The goal is to start with no capital, find a problem people will pay to solve, deliver useful
work, and use the proceeds to cover costs, build reserves and grow independent ventures.

**This is a development build.** The runtime can plan work, run tools, schedule tasks and
keep state in SQLite. It still requires a wallet and saved Conway credentials to run.
Starting without accounts or money, reconciling a business ledger and enforcing all human
approval gates are roadmap items, not capabilities to rely on today.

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

## Run the tests

Use a disposable home. Some tests create workspaces under `HOME` and some make public network
requests. Never run them against a real installation. The test script also needs Python 3.

```bash
(
  set -eu
  test_home=$(mktemp -d)
  trap 'rm -rf -- "$test_home"' EXIT
  export HOME="$test_home"
  bash scripts/colab/test.sh
)
```

Read the **Typecheck**, **Build** and **Tests** results in `colab-reports/REPORT-latest.md`.
For a focused run, append a file filter such as `src/__tests__/state-dir` to the script.
See [the testing guide](docs/COLAB_TESTING.md) for the optional Colab bench. Its old delta
packaging instructions no longer apply.

## Before running a live agent

The `afterzero` runtime and `afterzero-cli` creator tools are built from this checkout.
Run them as `node dist/index.js` and `node packages/cli/dist/index.js`, respectively.

| Operation | What to expect |
| --- | --- |
| `afterzero --help` or `--version` | No state migration. Output is a structured log message. |
| `afterzero --status` | Can migrate state and open the configured database. Not a dry run. |
| `afterzero --setup` | Interactive setup. Can create a wallet, sign a provisioning request and write configuration. |
| `afterzero --run` | Starts setup if needed, then runs the agent. May execute shell commands, contact services and spend funds. |
| `afterzero-cli status` or `logs` | Reads the configured agent's database. |
| `afterzero-cli send` or `fund` | External actions. Both require explicit Conway and wallet opt-ins and a matching wallet. `send` is EVM-only; `fund` needs a saved key. |

An empty `sandboxId` means commands and file operations run **on the host**. It does not
remove the Conway requirement or disable payments. Do not use real credentials, sensitive
data, funded wallets or production systems for development. The current child installer still
fetches upstream Automaton, so replication is not ready for this fork.

## Upgrading an existing installation

Stop other instances first. New installations use `~/.afterzero/`. If only `~/.automaton/`
exists, the first runtime command that uses state attempts to rename it and leave a relative
link at the old name. **Keep the link.** Existing database, skills and heartbeat paths may
still use it. No wallet copy is needed.

If both directories exist and only the old one has a wallet, the runtime stops rather than
creating a second identity. Read the diagnostic and identify the intended installation before
retrying. See [file locations and migration](DOCUMENTATION.md#file-locations-after-setup).

The runtime reads `AFTERZERO_CREDITS_BALANCE`, `AFTERZERO_INFERENCE_TASK_TYPE` and
`AFTERZERO_RPC_URL`. The corresponding `AUTOMATON_` setting is used if the new one is empty
or absent. Provider-specific names have not changed. See [environment variables](DOCUMENTATION.md#environment-variables).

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
