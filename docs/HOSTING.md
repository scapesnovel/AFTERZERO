# Offline hosting review

The local runtime remembers to reconsider hosting. It cannot open an account, verify a card,
spend, provision, upload or move anything. This is not evidence of a deployment, current
provider terms, working off-site recovery or revenue. GitHub CI is not a running agent.

## What persists

A versioned `local_hosting_v1` record in SQLite `kv` belongs to the local ID and creation
time. It pins the free-first policy: prefer staying or a better $0 option without a card,
deposit or hold; verification-only plans are comparisons, not selections. A paid proposal
requires evidence of both benefit and sustainable surplus. Authority to spend is always zero.
An older database with no record starts with that same policy. Reading does not initialize it.
The first observation persists it. Neither the model nor its 20 rotating notes control it.

On each successful due local heartbeat the cycle samples memory and the filesystem holding
the database, even while waiting for a model. A constrained process uses the available memory
reported by Node against its limit when smaller than system memory. Otherwise the signal is
system free versus total RAM. Disk uses blocks available to the user versus total blocks.
These are pressure indicators, not workload benchmarks: caches, shared machines and hidden
quotas can mislead. Unavailable measurements are unknown. No provider or CPU probes.

- Three consecutive readings at or above 90% used on **the same resource**, at least one and
  at most five minutes apart, open one reminder. A gap, unknown or low reading breaks the
  streak. Another reminder for that resource needs a measured dip below 90% first.
- An operator can separately report an observed outage or a change of terms. Use the original
  observation time, not the retry time. Accept only the last seven days, never the future.
  No outage is inferred from missing ticks, a stopped process, a 429 or an absent model.
- One pending review collects fixed reason codes and observation times. A newer event for a
  reason updates it and changes the revision. Older and identical observations for that reason
  do nothing, even after acknowledgment. Acknowledgment requires the exact pending revision;
  it clears the reminder, not the policy, watermarks or pressure latches. It grants nothing.

Updates serialize on the database. The review survives ordinary restarts and travels in the
existing encrypted checkpoint, not as a separate file. A corrupt, wrong-owner or future-dated
record is not overwritten. Check the local clock and state; local checkpoint validation also
rejects an unreadable record. A failed sample write warns without stopping the local loop.
Protect the archive and key independently. Restoration still retires old, unused grants.
