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

## What counts as earnings

An operator must have independently checked settled, accessible USD cash, the complete parent
book (including expenses, fees, obligations and reserves), real receipt dates and amounts.
The software checks that evidence against a single SQLite snapshot. It **cannot** authenticate
a bank statement, infer settlement from a posting, guarantee repeat sales or validate an
operator's claims. Never supply a statement, account identifier, customer data or credentials.

- The observed **total** parent cash must match a reconciled report, checked within 24 hours
  and not before a later entry, hold or release. No negative, approximate or future figures.
- Supply unique, verified parent sales/services references only. Match exact integer cents
  and a settlement no later than the cash posting, within the trailing 90 days. No capital,
  other income, business cash, forecast, note or unsigned promise substitutes. At least one
  settlement in the latest 30 days is required. A fresh verification can raise a reminder
  even if there is not enough history to propose a paid plan. Only a strictly later settlement
  time is new; equal or older times coalesce. Only that watermark persists, not the references,
  observed cash, surplus or statement. A reminder is not a reusable income verification.
- For sustainability use three consecutive 30-day periods ending now, excluding the start
  and including the end of each. Show net after all recorded parent outflows per period.
  Require evidence of repeatability and a current estimate of other ongoing costs. Take the
  **lowest** verified receipts minus the **highest** of the three outflows and that estimate,
  floored at zero. No assumed savings on a prior plan. A missing cost forecast or unconfirmed
  repeatability leaves sustainable surplus unknown. One good month cannot cover a bad one.
- Spendable earned cash for comparison is limited by both the available book and the lower of
  lifetime profit and 90-day verified net, less open commitments and reserves, floored at zero.
  A recommendation rechecks the evidence from scratch. No ledger posting or approval results.

## Comparing a move with staying

Use current evidence for the actual workload and each plan, not advertised credits, theoretical
maximums or untested assumptions. Dates must be within the last seven days and not predate
the latest pressure, outage or terms signal, even after acknowledgment. Supply a current host
and at most 32 distinct alternatives. Missing baseline evidence defers the decision. A known
failure, such as expiring terms, is different from an unknown.

Check eligibility, permission for the workload, continuous execution, private persistent local
SQLite-compatible storage, **tested independent recovery**, capacity against measured RAM and
disk needs, downtime against a common 30-day limit and coverage for at least 90 more days.
`continuous` includes adequate usable CPU and network for this workload without sleeping.
Include taxes, traffic caps, backup retention and restore costs. Use upper bounds, not teasers:

```
monthly = hosting + independent backup + recurring transfer (both directions)
90-day cost = 3 * monthly + one-time move (including overlap, setup and transfer)
90-day gain = 3 * demonstrated monthly benefit - 90-day cost
```

A zero figure must be verified; unknown or uncapped costs are not zero. The current plan
uses zero move cost and zero incremental benefit. Include even one-time costs in the $0 test.

1. Stay on an adequate no-card, no-deposit, no-hold free host. Otherwise prefer a fitting
   fully free one (least downtime, then most RAM, then most disk, then ID). More capacity
   alone is not a reason to move from an adequate free host.
2. Otherwise free plans requiring card verification or a possible hold are listed for review
   only. A fitting one pauses paid recommendations. Deposits and paid plans with card/hold
   requirements are excluded. Never infer permission to enter payment details.
3. Paid comparisons require a completed free search, at least one fully assessed no-card
   free alternative, no fitting free option and no unresolved offer evidence. Even keeping
   a paid host requires confirmed sustainable surplus for its monthly cost and enough free
   earned cash for the whole 90 days plus another month of other operating costs.
4. A paid move additionally requires a measured current gap, full fit and positive 90-day
   gain. Benefit must be attributable to fixing that gap and bounded by measured monthly
   loss, not projected revenue. Rank by net gain, then lower 90-day cost, then ID. If the
   bar is not met, defer. No spending, renewal or switch occurs. Review never acknowledges
   a reminder. Recheck all claims before considering any separately authorized action.
