# E4d closed — 28 December 2026

Last code: [`262e154`](https://github.com/scapesnovel/AFTERZERO/commit/262e1540f34565172cf3644537ebf28601e79709).
E4d.1, E4d.2 and E4d.3 are implemented and checked. This is a **synthetic local capability**, not live work,
delivery, customer acceptance, settlement, spend or income. Next: the E4e plan.

## Final checks on the last code

| Check | Local Node 20.20.2 | Local Node 22.23.5 |
|---|---|---|
| `pnpm run typecheck` | Passed | Passed |
| `pnpm run typecheck:tests` | Passed | Passed |
| Unfiltered full Vitest suite | **5,961/5,961**, 283 files | **5,961/5,961**, 283 files |
| Failed / pending | 0 / 0 | 0 / 0 |
| `pnpm build` | Passed | Passed |
| `pnpm audit` | No known vulnerabilities found | No known vulnerabilities found |

Each full suite ran once after the final input-backed acceptance fix. Native dependencies were rebuilt for the runtime;
root/package node_modules were deleted before switching between Node majors. Identical test-file inventory below.
Only the three authorized baseline-test edits changed: one local-work assertion, the named work-views test,
and one new literal registry-version hash. The 93 added tests cover E4d in six new test files.

GitHub [run 52272812247](https://github.com/scapesnovel/AFTERZERO/actions/runs/52272812247) of that exact last-code commit
completed **success**. All three job logs were opened and read: security-audit, build-and-test (20), build-and-test (22).
Hosted Node 20 and 22 each show the full **5,961/5,961 in 283 files**; audit reports no known vulnerabilities.
Additional filtered security runs are separate from the preceding unfiltered full run.
GitHub's existing Node-20 action-runtime deprecation warning does not change those passing results; no workflow changed.
The closing commit is documents only with `[skip ci]`; no code follows the checked commit.

## Independent review and final narrow repair

The separate reviewer confirmed faults 1–7 repaired through `07bb0b8`, including slow CPU-model rounds.
It also measured agreement on 24,000 random files and rejection of all 35,055 altered results.
Those are reviewer measurements, not another builder run.

After that confirmation the reviewer found fault 8: ready jobs whose file was not kept in the current round could
book every place and starve current doable work. A new regression was red before the repair. The last code adds
one optional in-memory predicate to initial and freed-capacity acceptance planning in execute modes only.
Only source/request digests present in that round's bounded capture book a place. Omitted/gone records remain ready
without consuming capacity. Old acceptance-only once/run behavior is unchanged.

Before pushing: both strict checks and 176/176 affected tests in nine files passed. Removing that new predicate made
the new regression fail: **1/1 targeted guard group caught**. The reviewer's uncommitted probe was run and removed;
its four scenarios passed, with these exact output lines:

```text
T1 30 s, 24 new a round: taken 128 done 128 active 0
   asked/taken/done 24/16/16 {"inputs_omitted":8} | 24/16/16 {"inputs_omitted":16} | 24/16/16 {"inputs_omitted":24} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31}
T1 90 s, 24 new a round: taken 128 done 128 active 0
   asked/taken/done 24/16/16 {"inputs_omitted":8} | 24/16/16 {"inputs_omitted":16} | 24/16/16 {"inputs_omitted":24} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31} | 24/16/16 {"inputs_omitted":31}
T1 90 s, 12 new a round: taken 97 done 97 active 0
   asked/taken/done 13/13/13 {} | 12/12/12 {} | 12/12/12 {} | 12/12/12 {} | 12/12/12 {} | 12/12/12 {} | 12/12/12 {} | 12/12/12 {}
T2 0.0 h: 0 active, new ones taken 2 done 2 {}
   planned window h 8 due h null
```

T1 completes captured work in every round, with no accepted job left active. T2 shows no stretch of booked places
preventing newly arriving doable ads from completing during open hours. The final fault-8 repair was checked by
these regressions/probes and both runtime suites; it is **not described as another independent code review**.

## Earlier process/guard evidence and scope

On `07bb0b8`'s runtime, the focused full guard script caught **23/23 grouped mutations** by behavioral assertions,
excluding migration pins. After fault 8 only its new acceptance group was rerun, as the closing scope required.
The current script contains both inventories; no claim is made that its entire 24-group inventory was rerun on
the last code, or that grouped coverage is exhaustive per-condition proof.

The unchanged child/stop path was previously proved on Node 20 and 22 with two actual Linux UIDs:
actual compiled execute-once verified one result and did not restart it; real standing execute received SIGTERM
while its first producer child was SIGSTOPped, then resumed it, and recorded one interrupted/stopped attempt with
no verified payload or later job. Four actual SIGKILL/restart boundaries (before claim, after claim, after verified
commit, after publication) each ended with exactly one verified private result. Per runtime, 64 hostile model-user
private-file operations were denied, books stayed unchanged, and no payload/ad text was printed.
Those compiled kill/user proofs were not rerun after the narrow acceptance-filter change; the final full suites were.
The reviewer later read that change and reran both on the last code, Node 22.23.5: the compiled proof passed and the
whole guard script caught 24 of 24 groups (HANDOFF 36.39).
Fresh random decision worlds 3001–3004 with nonsense enabled passed 4/4 on the earlier repaired runtime.

Commands: `python3 scripts/debug/e4d-bite.py [group]`; after `pnpm build`, on a disposable Linux root machine only,
`bash scripts/debug/e4d-two-users.sh`.

## E4e plan must settle before real intake/delivery

1. Cells starting with `- + = @`, including negative returns or dash blanks: acceptance currently tries only the
   cleaner and may accept a file the verifier refuses. Reviewer's pick: send safely invalid rows to exceptions,
   retaining strict output safety; otherwise reject before acceptance. Existing tool-run-count test changes need
   their own named decision.
2. Exception output over 200,000 bytes (for example nearly all-invalid 1,000-row files with 90-letter descriptions):
   acceptance/verifier domains must match without weakening the verifier.
3. Look at the ad again immediately before sending. A same-round input observation is not an external reservation
   or customer acceptance.
4. Define retention/deletion and permitted private-data backup. Synthetic verified payloads cap at 16 MiB including
   the next 1 MiB slot; once full, no job starts. E4d deliberately has no automatic deletion.

Nothing in these proofs authorizes live providers, deployment, real customer intake, external delivery, payment or income.

## Exact full-suite file inventory

283 sorted relative paths, one LF per path including final LF. SHA-256 `133830cd800ec76580dad8c801eb860688389a2774ba5d3feeccd4310736d9e3`.
Both final runtimes ran the same inventory with no pending test.

```text
src/__tests__/accounts-boundary.test.ts
src/__tests__/accounts-create.test.ts
src/__tests__/accounts-dispatch.test.ts
src/__tests__/accounts-http.test.ts
src/__tests__/accounts-initialization.test.ts
src/__tests__/accounts-installation-temp.test.ts
src/__tests__/accounts-integration-command.test.ts
src/__tests__/accounts-integration-mismatch.test.ts
src/__tests__/accounts-integration-process.test.ts
src/__tests__/accounts-integration-ref-guard.test.ts
src/__tests__/accounts-named-read-races.test.ts
src/__tests__/accounts-owner.test.ts
src/__tests__/accounts-policy.test.ts
src/__tests__/accounts-recovery-preflight.test.ts
src/__tests__/accounts-registry-round1.test.ts
src/__tests__/accounts-registry.test.ts
src/__tests__/accounts-retired-cleanup.test.ts
src/__tests__/accounts-review-marker.test.ts
src/__tests__/accounts-review-mismatch-replay.test.ts
src/__tests__/accounts-review-owner.test.ts
src/__tests__/accounts-review-p2.test.ts
src/__tests__/accounts-review-registry.test.ts
src/__tests__/accounts-review-revoked-token.test.ts
src/__tests__/accounts-review-round4.test.ts
src/__tests__/accounts-review-secrets.test.ts
src/__tests__/accounts-review-unsafe-ref.test.ts
src/__tests__/accounts-revocation.test.ts
src/__tests__/accounts-secrets.test.ts
src/__tests__/accounts-signals.test.ts
src/__tests__/accounts-token-recovery.test.ts
src/__tests__/agent/base-harness.integration.test.ts
src/__tests__/agent/coding-harness.test.ts
src/__tests__/agent/general-harness.test.ts
src/__tests__/agent/harness-registry.test.ts
src/__tests__/agent/harness-types.test.ts
src/__tests__/agent/loop-detector.test.ts
src/__tests__/agent/orchestrator-harness.test.ts
src/__tests__/agent/worker-inference-bridge.test.ts
src/__tests__/approval-command.test.ts
src/__tests__/approval-policy.test.ts
src/__tests__/approval-queue.test.ts
src/__tests__/authority-rules.test.ts
src/__tests__/automatic-answers.test.ts
src/__tests__/automatic-duplicates.test.ts
src/__tests__/automatic-enable.test.ts
src/__tests__/automatic-installation.test.ts
src/__tests__/automatic-intake.test.ts
src/__tests__/automatic-lifelike.test.ts
src/__tests__/automatic-lock.test.ts
src/__tests__/automatic-mirror.test.ts
src/__tests__/automatic-order.test.ts
src/__tests__/automatic-owner.test.ts
src/__tests__/automatic-path-refusals.test.ts
src/__tests__/automatic-policy.test.ts
src/__tests__/automatic-process.test.ts
src/__tests__/automatic-queue.test.ts
src/__tests__/automatic-recovery.test.ts
src/__tests__/automatic-release.test.ts
src/__tests__/automatic-restore-order.test.ts
src/__tests__/automatic-resume.test.ts
src/__tests__/automatic-schema21.test.ts
src/__tests__/automatic-soak.test.ts
src/__tests__/automatic-stall.test.ts
src/__tests__/backend-capabilities.test.ts
src/__tests__/backend-config.test.ts
src/__tests__/branding.test.ts
src/__tests__/chain.test.ts
src/__tests__/checkpoint-archive.test.ts
src/__tests__/checkpoint-db.test.ts
src/__tests__/checkpoint-files.test.ts
src/__tests__/checkpoint-git.test.ts
src/__tests__/checkpoint-resume.test.ts
src/__tests__/checkpoint.test.ts
src/__tests__/cli-backend.test.ts
src/__tests__/command-injection.test.ts
src/__tests__/context-hardening.test.ts
src/__tests__/conway-credit-balance.test.ts
src/__tests__/credit-cache.test.ts
src/__tests__/data-layer.test.ts
src/__tests__/database-search-wildcard.test.ts
src/__tests__/database-transactions.test.ts
src/__tests__/discovery-abi.test.ts
src/__tests__/discovery-data-uri.test.ts
src/__tests__/earn-cash.test.ts
src/__tests__/earn-command.test.ts
src/__tests__/earn-places.test.ts
src/__tests__/earn-register.test.ts
src/__tests__/earn-samples.test.ts
src/__tests__/earn-select.test.ts
src/__tests__/entry-proposals.test.ts
src/__tests__/financial.test.ts
src/__tests__/funding.test.ts
src/__tests__/guarded-call.test.ts
src/__tests__/heartbeat-balance.test.ts
src/__tests__/heartbeat-scheduler.test.ts
src/__tests__/heartbeat.test.ts
src/__tests__/hosting-command.test.ts
src/__tests__/hosting-compare.test.ts
src/__tests__/hosting-earnings.test.ts
src/__tests__/hosting-review.test.ts
src/__tests__/http-client.test.ts
src/__tests__/inbox-processing.test.ts
src/__tests__/inference-router.test.ts
src/__tests__/inference/agent-client.test.ts
src/__tests__/inference/anthropic.test.ts
src/__tests__/inference/inference-client.test.ts
src/__tests__/inference/native-provider.test.ts
src/__tests__/inference/provider-error.test.ts
src/__tests__/inference/provider-registry.test.ts
src/__tests__/inference/quota.test.ts
src/__tests__/inference/signed-profile.test.ts
src/__tests__/inference/signed-registry.test.ts
src/__tests__/inference/signed-runtime.test.ts
src/__tests__/injection-defense.test.ts
src/__tests__/integration/approval-dispatch.test.ts
src/__tests__/integration/compression-cascade.test.ts
src/__tests__/integration/inference-failover.test.ts
src/__tests__/integration/memory-retrieval.test.ts
src/__tests__/integration/multi-agent-coordination.test.ts
src/__tests__/integration/plan-execute-flow.test.ts
src/__tests__/ledger-command.test.ts
src/__tests__/ledger-holds.test.ts
src/__tests__/ledger-journal.test.ts
src/__tests__/ledger-reports.test.ts
src/__tests__/ledger-runway.test.ts
src/__tests__/ledger-schema.test.ts
src/__tests__/ledger-tools.test.ts
src/__tests__/lifecycle.test.ts
src/__tests__/local-books.test.ts
src/__tests__/local-cycle.test.ts
src/__tests__/local-heartbeat.test.ts
src/__tests__/local-identity.test.ts
src/__tests__/local-inference.test.ts
src/__tests__/local-payments.test.ts
src/__tests__/local-runtime.test.ts
src/__tests__/local-tools.test.ts
src/__tests__/local-work-boundary.test.ts
src/__tests__/local-work.test.ts
src/__tests__/loop.test.ts
src/__tests__/low-compute.test.ts
src/__tests__/memory.test.ts
src/__tests__/memory/agent-context-aggregator.test.ts
src/__tests__/memory/bounded-token-count.test.ts
src/__tests__/memory/compression-engine.test.ts
src/__tests__/memory/context-manager.test.ts
src/__tests__/memory/enhanced-retriever.test.ts
src/__tests__/memory/event-stream.test.ts
src/__tests__/memory/knowledge-store.test.ts
src/__tests__/observability.test.ts
src/__tests__/offline.test.ts
src/__tests__/opportunity-cli.test.ts
src/__tests__/opportunity-command.test.ts
src/__tests__/opportunity-discovery.test.ts
src/__tests__/opportunity-review.test.ts
src/__tests__/opportunity-schema.test.ts
src/__tests__/opportunity-store.test.ts
src/__tests__/orchestration/attention.test.ts
src/__tests__/orchestration/health-monitor.test.ts
src/__tests__/orchestration/local-worker-harness.test.ts
src/__tests__/orchestration/local-worker-security.test.ts
src/__tests__/orchestration/messaging.test.ts
src/__tests__/orchestration/orchestrator.test.ts
src/__tests__/orchestration/plan-mode.test.ts
src/__tests__/orchestration/planner-context.test.ts
src/__tests__/orchestration/planner.test.ts
src/__tests__/orchestration/simple-tracker.test.ts
src/__tests__/orchestration/task-graph.test.ts
src/__tests__/orchestration/workspace.test.ts
src/__tests__/own-wallet-history.test.ts
src/__tests__/own-wallet-record.test.ts
src/__tests__/own-wallet-sync.test.ts
src/__tests__/own-wallet.test.ts
src/__tests__/owner-rules.test.ts
src/__tests__/path-protection.test.ts
src/__tests__/pilot-read.test.ts
src/__tests__/pilot-sample.test.ts
src/__tests__/policy-engine.test.ts
src/__tests__/private-path-refusals.test.ts
src/__tests__/private-read-races.test.ts
src/__tests__/private-write-publish.test.ts
src/__tests__/proposals-command.test.ts
src/__tests__/replication.test.ts
src/__tests__/runtime-command.test.ts
src/__tests__/runtime-dispatch.test.ts
src/__tests__/runtime-env.test.ts
src/__tests__/scout-command.test.ts
src/__tests__/scout-reconcile.test.ts
src/__tests__/scout-replay.test.ts
src/__tests__/scout-report.test.ts
src/__tests__/scout-screen.test.ts
src/__tests__/scout-source.test.ts
src/__tests__/signed-balance.test.ts
src/__tests__/signed-setup.test.ts
src/__tests__/siws.test.ts
src/__tests__/skills-hardening.test.ts
src/__tests__/social.test.ts
src/__tests__/solana-balance.test.ts
src/__tests__/soul.test.ts
src/__tests__/spend-tracker.test.ts
src/__tests__/stage-away.test.ts
src/__tests__/state-dir-git.test.ts
src/__tests__/state-dir-runtime.test.ts
src/__tests__/state-dir-startup.test.ts
src/__tests__/state-dir-wallet-config.test.ts
src/__tests__/state-dir.test.ts
src/__tests__/store-snapshot-pair.test.ts
src/__tests__/survival-balance.test.ts
src/__tests__/survival-local.test.ts
src/__tests__/survival-operating.test.ts
src/__tests__/survival-unknown-balance.test.ts
src/__tests__/system-prompt-balance.test.ts
src/__tests__/tool-capabilities.test.ts
src/__tests__/tools-security.test.ts
src/__tests__/trial-cleanup.test.ts
src/__tests__/trial-command.test.ts
src/__tests__/trial-isolate.test.ts
src/__tests__/trial-orders.test.ts
src/__tests__/trial-package.test.ts
src/__tests__/trial-recovery.test.ts
src/__tests__/trial-schema.test.ts
src/__tests__/trial-store.test.ts
src/__tests__/trial-verify.test.ts
src/__tests__/wallet-atomic-init.test.ts
src/__tests__/wallet-init-probe.test.ts
src/__tests__/wallet-payments.test.ts
src/__tests__/wallet-private-read-race.test.ts
src/__tests__/wallet-recovery.test.ts
src/__tests__/wallet-send.test.ts
src/__tests__/wallet-settlement.test.ts
src/__tests__/wallet-solana.test.ts
src/__tests__/work-check.test.ts
src/__tests__/work-command-adversarial.test.ts
src/__tests__/work-command-concurrency.test.ts
src/__tests__/work-command-guards.test.ts
src/__tests__/work-command-recovery.test.ts
src/__tests__/work-command-store-checks.test.ts
src/__tests__/work-commands.test.ts
src/__tests__/work-coordination-schema.test.ts
src/__tests__/work-database-open.test.ts
src/__tests__/work-decide-random.test.ts
src/__tests__/work-decide-review.test.ts
src/__tests__/work-decide-turns.test.ts
src/__tests__/work-decide.test.ts
src/__tests__/work-execution-recovery.test.ts
src/__tests__/work-execution-schema.test.ts
src/__tests__/work-execution-service.test.ts
src/__tests__/work-execution-store.test.ts
src/__tests__/work-execution-verify.test.ts
src/__tests__/work-execution-views.test.ts
src/__tests__/work-facts.test.ts
src/__tests__/work-find-boundary.test.ts
src/__tests__/work-find-process.test.ts
src/__tests__/work-find.test.ts
src/__tests__/work-judge-cancel.test.ts
src/__tests__/work-judge.test.ts
src/__tests__/work-output-pipe.test.ts
src/__tests__/work-owner.test.ts
src/__tests__/work-policy.test.ts
src/__tests__/work-process.test.ts
src/__tests__/work-questions-readable.test.ts
src/__tests__/work-reads-schema.test.ts
src/__tests__/work-reads.test.ts
src/__tests__/work-recovery.test.ts
src/__tests__/work-registry-history.test.ts
src/__tests__/work-registry-judged.test.ts
src/__tests__/work-registry-poll.test.ts
src/__tests__/work-registry-review.test.ts
src/__tests__/work-registry-seen.test.ts
src/__tests__/work-registry-versions.test.ts
src/__tests__/work-registry.test.ts
src/__tests__/work-request.test.ts
src/__tests__/work-review.test.ts
src/__tests__/work-rules.test.ts
src/__tests__/work-schema.test.ts
src/__tests__/work-service-guards.test.ts
src/__tests__/work-service-lifecycle.test.ts
src/__tests__/work-service-races.test.ts
src/__tests__/work-service.test.ts
src/__tests__/work-source.test.ts
src/__tests__/work-view-encoding.test.ts
src/__tests__/work-view-guards.test.ts
src/__tests__/work-view-limits.test.ts
src/__tests__/work-views.test.ts
```
