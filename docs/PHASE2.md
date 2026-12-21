# Phase 2: autonomous economic activity

[Vision](VISION.md), sections 3.4, 3.5, 4, 5, 11 and 13, defines the goal. The active
implementation plan and observed results are in [HANDOFF.md](../HANDOFF.md). The Phase 1
[audit](PHASE1_AUDIT.md) remains a historical record, not a Phase 2 specification.

## Step 1: from observations to a proposed job

**Question:** which small, legitimate need is worth investigating with the resources already
available? Start from evidence, not an agent's prediction. The operator supplies a permitted,
redacted export of observations. The system groups needs into possible offers, distinguishes
one request from repeated demand, asks for the missing evidence and estimates, and ranks
options. It may draft a bounded local prototype plan, not accept the job.

A useful first result must work without a model, account, wallet or cash. It must:

1. Reject malformed observations and conflicting replays without partial imports. Keep
   origin, stable reference and observation day. Do not ingest raw messages, personal
   details, URLs, secrets or instructions.
2. Separate ideas and reported problems from purchase requests. Count distinct origins,
   not posts, and age out old evidence. Never add advertised budgets to the books.
3. Show the economic assumptions, available parent cash after holds, practical constraints
   and reasons for the recommendation. No price or cost information means unknown, not zero.
4. Draft only zero-cash, technically feasible, reviewed offline work. Include a concrete
   deliverable and acceptance checks. Keep the plan out of the agent, worker and task queues.
5. Survive restart and portable recovery without turning estimates into payments, grants,
   commitments or recorded earnings. Exercise the complete path with synthetic data only.

## Boundaries and later proposals

Step 1 is an offline operator path. In particular it does not start a signed profile,
enable a provider, fetch online listings, install a job or make an offer to anyone. A
budget is a possible ceiling, not a sale, profit forecast or independent proof of demand.

The following are proposals, not approved implementation steps or deadlines:

- Additional discovery sources: select an authorized, terms-compliant source; verify
  provenance, freshness, permitted use and removal rules before adding any live connector.
- Isolated fulfillment trials: test a dry-run executor against synthetic inputs and review
  artifacts before considering any delivery. Require a separate grant for real actions.
- Customer and revenue handling: define review, permissions, privacy, reconciliation and
  evidence of settlement before outreach, commitments, delivery or revenue attribution.

A positive score or a cash balance never authorizes spending. The host and database must be
trusted. Keep the existing [operator approval limits](../DOCUMENTATION.md#operator-approvals)
in mind: the Phase 1 gate applies at tool dispatch, not to every background action.
