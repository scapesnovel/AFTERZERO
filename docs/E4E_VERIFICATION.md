# E4e closed — 28 December 2026

Last code: [`25388e4`](https://github.com/scapesnovel/AFTERZERO/commit/25388e45617c378faa2275021272b2c36c5e06ca).
E4e.1 to E4e.4 are built and checked: AFTERZERO takes only jobs it can finish and send, packs each checked result, looks at the ad
again right before it may go out, and deletes what cannot go out any more. The owner does nothing for a job. This is a
**local capability with pretend jobs**: nothing is sent, live, accepted by a customer, paid or earned. Next: the E4f plan.

## Checks on the last code

| Check | Node 20.20.2 | Node 22.23.5 |
|---|---|---|
| `pnpm run typecheck` and `typecheck:tests` | Passed | Passed |
| Full Vitest suite, no filter | **6,131/6,131**, 290 files | **6,131/6,131**, 290 files |
| Failed / pending | 0 / 0 | 0 / 0 |
| `pnpm build` | Passed | Passed |
| `pnpm audit` | No known vulnerabilities | No known vulnerabilities |
| Compiled program with two Linux users | Passed | Passed |

GitHub's [run 52315869929](https://github.com/scapesnovel/AFTERZERO/actions/runs/52315869929) of the same commit is green on Node 20 and 22, each with
6,131 of 6,131 tests in 290 files. The logs of all its jobs were read, and its audit found no known vulnerability. The runs of the
six code commits before it (`0781229` to `045457d`) were green too. The closing commit changes documents only and has `[skip ci]`.

170 new tests in seven new files. Of the tests that existed at `0635aa9` three lines changed, each named and approved by the owner (R48):
one version hash, one step name and one time limit. No workflow file changed.

## What the other checks showed

- **Guards:** each of the 93 guards in `scripts/debug/e4e-bite.py` was taken away once, and a test noticed every one. So did the 23 of E4d in
  `scripts/debug/e4d-bite.py`. The lists are written by hand and are no proof that nothing is missing in them.
- **Chance:** 100 random worlds of 30 looks each. Ads change, close, vanish and come back, the owner stops, cancels and sets new limits, and notes are lost. A
  count of its own said the same at every look (`WORK_WORLDS=1-100`, `work-delivery-random.test.ts`).
- **The compiled program** (`scripts/debug/e4d-two-users.sh`): packed, clear at the next look, held while the ad was closed, clear again, deleted after 30 days with no
  customer text left in the database or its log. Real kills before and after the claim, after the
  result, after its publication and around the deletion each ended with exactly one result, or with the deletion done once. The model's user was refused in all its 64 tries at private files.
- **Speed:** a round with 100 ads and 16 jobs takes 13 to 17 s, and 31 s with ten large results in the store, the same before and after the last repairs.

## The separate review

A separate reviewer read the code twice and wrote tests of its own. In both looks it found no case in which `clear` was said against the ad, the limits, the hours or the deadline of that moment.

- **First look, `454a49e`:** eleven defects, ten repaired in `045457d` (37.12).
- **Second look, `045457d`:** six more, all repaired in `25388e4` (37.13). Its nine cases pass there word for word.
- **Not done:** nobody but the builder has read the last repairs.

**One known loss stays.** If an ad is closed for a moment while the store is full and a new job wants the place, its result is deleted, and that job is not done again. The repair needs registry version 6, so it belongs to E4f. **Repaired in E4f.1** (HANDOFF.md, 37.18 and 37.19): such a job is done once more when its ad is open again.

## What the E4f plan must settle

1. A finished job whose result was given up for room can be done again (registry version 6). Built in E4f.1.
2. Once a package was sent, no ad that means the same job of that request is taken again, also when its result has left the store. `duplicate` must also look at what was delivered.
3. A result whose sending is not settled is not overdue. Nothing may follow `withdrawn`, so a late receipt needs a place of its own.
4. The package is built again right before sending. A new README makes a new row, as long as nothing was sent.
5. The 100,000 rows of `deliveries` are shared by all states.
6. A result without a note about its package is never given up for room; only a cancel, its deadline or 30 days end it (read, not tried).
7. The package as sent is kept in a private file for 30 days, held against the owner's disk limit.

The order form (R43) must fill its pages by size, because one page over 256 KiB stops the reading of its source (37.8). Older registry backups cannot be restored and may hold files deleted since: delete them.
Nothing here allows live providers, deployment, real customers, sending, payment or income.

## Test files of the full suite

290 sorted relative paths, one line each, with a line end after the last. SHA-256 `c6ef4d39095ba3220749d8f8acde4680709af1393f97c3080ea3963865a95af3`. Both Node versions ran the same list.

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
src/__tests__/work-delivery-package.test.ts
src/__tests__/work-delivery-random.test.ts
src/__tests__/work-delivery-review.test.ts
src/__tests__/work-delivery-service.test.ts
src/__tests__/work-delivery-store.test.ts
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
src/__tests__/work-finishable.test.ts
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
src/__tests__/work-told.test.ts
src/__tests__/work-view-encoding.test.ts
src/__tests__/work-view-guards.test.ts
src/__tests__/work-view-limits.test.ts
src/__tests__/work-views.test.ts
```
