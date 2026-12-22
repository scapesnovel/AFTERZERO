# Find a Tender: one-off fit study

**22 December 2026. No verified match. Partial record verification. Stop here.**

The question was whether a real UK public procurement notice resembled the work AFTERZERO
has demonstrated offline: normalize or remove duplicates in one CSV with up to 1,000 retail
order lines. The pilot did not establish a suitable job, still less a paying customer. It did
expose a problem in applying the fictional screen to this feed. Do not turn on collection or
make a bid on this evidence.

## What came back

One read of the Cabinet Office [Find a Tender OCDS API](https://www.find-tender.service.gov.uk/Developer/Documentation)
at 06:55 UTC (09:55 Nairobi), using [tested code](https://github.com/scapesnovel/AFTERZERO/commit/bed1de9dad682984fc1985052e002b1c8c6e3c9c).
The UK update window was 15-21 December inclusive, stage `tender`, limit 50. The index
returned one page of 45 releases and no continuation. These are observations, not a census.
The [aggregate receipt](fts-pilot-2026-12-22.json) contains two projections of the **same**
responses, not two reads. `result` is from the compiled study circuit. `audit` is a separate
workbench calculation, run in memory while receiving those responses. No raw data for replay.
The audit counts received bodies that passed its narrower consistency checks as `checked`,
not as verified opportunities. `broaderOnlyChecked` counts a lookup result, not acceptance.
`missing.window` counts a missing or unparseable start **or** end; `missing.reservationProof`
counts unknown reservation status. `stale` is for the index, not the record packages.

| Index check | Observed | Interpretation |
|---|---:|---|
| Release IDs within processes | 45 | All 45 release dates also fell in the queried week. |
| Unique procurement processes | 44 | One appeared twice. No conflicting projections. Not a buyer count. |
| Main category | 31 services, 8 goods, 5 works | Uses the newest indexed release per process. |
| Active, open services with a deadline over 48 hours away | 22 | Two were in the IT division. Does not establish eligibility. |
| Main classification known | 44 | Four IT (72), zero data services (723), zero target codes. |
| Title and description passed input checks | 32 | Twelve skipped. No assumptions about the skipped text. |
| Broader wording signal | 1 | Cleanup-related wording, no CSV or retail-order signal. Not a lead. |
| Explicit bounded tasks before history checks | 0 | No supported English request in the 32 pairs. |

The screen and separate calculation agreed on release and process counts, main categories,
44 active, 31 open, classification totals and wording coverage. The separate check looked for
spreadsheet, flat file, delimited-file and CSV terms as well as wider cleanup, retail and
transaction terms. Within the 32 pairs, it found **no file terms**, one cleanup flag and one
retail flag, never together. This supports a weak fit **in the text examined**, independently
of the structural rules. It does not test every phrasing, lot or document. The audit shared
the same privacy exclusions and is not an independent set of human labels.

## Where verification stopped

All six anonymous GETs returned HTTP 200. The first was the index; the next five were record
requests. Four record packages decoded, covering all four IT processes, including the one
wider wording signal. Their publication timestamps were at least 24 hours old. Under the
precommitted age rule all four were suppressed before full history reconciliation. The fifth
record response could not be read as complete UTF-8 JSON (`encoding` covers stream, decoder
and parser failures). The independent reader also did not verify it. Cause unknown. The
circuit stopped; **no retry**. Do not count HTTP status as a completed record check.

For the four readable records the separate check saw seven history releases. All four
compiled dates matched the latest dates in their respective histories. Three matched the
indexed projection across date, main code, category, active and open indicators and deadline;
one differed on at least one of those fields. No compiled main code was a target. These
limited checks do not override suppression. The screen counted 36 outside its rules and
8 suppressed, **not** 44 proven unsuitable procurements. No assessment was kept for action.

## The important failure mode

Even a perfectly worded request would have failed some structural checks in this sample:

- All 44 had a non-empty `tender.lots` array. The test requires an empty one. The
  [OCDS Lots guidance](https://extensions.open-contracting.org/en/extensions/lots/master/)
  recommends a single virtual lot even for an undivided process. The presence of a lot is
  **not** proof of multiple deliverables. The study did not distinguish virtual from real lots.
- None supplied both parseable period boundaries or explicit reservation evidence in the
  fields checked. The screen could not confirm a started, unrestricted period. This is not
  evidence that participation was restricted or that no deadline existed.
- The study treated `publishedDate` as a 24-hour cutoff. In the [record specification](https://standard.open-contracting.org/latest/en/schema/records_reference/)
  an on-demand package can carry the time of the last content change. That is not the time
  we retrieved it, and age alone does not prove an obsolete opportunity.

These are limitations of the pilot, not defects proven in the source. Removing just the lots
rule would not create positive evidence: there were no qualifying primary codes or explicit
tasks. The [eight labelled fictional controls](../src/__tests__/pilot-sample.test.ts) also
show that the narrow grammar misses a paraphrase. Market precision and recall are unknown.

## Recommendation, not a new authorization

Do not scale this source for first income on the strength of this week. Before any further
real read, test the distinction between a single virtual lot and a multi-lot tender offline,
separate retrieval age from content age, and distinguish incomplete responses from invalid
text or JSON in fixed diagnostics. Keep unknown terms unknown. For first-sale research,
prefer a separately approved source that explicitly lists small, fixed-scope spreadsheet
jobs and permits the intended use. No new source has been selected or queried.

The pilot involved $0 direct spend, no outreach, bids, accounts, model calls, work,
revenue or deployment. It does not measure infrastructure costs, eligibility or profitability.
No contacts, listings or prose in application outputs. Infrastructure records are outside
that guarantee. [Source conditions, privacy, caps and stop rules](PHASE2.md#one-off-public-pilot).
[Software verification](../HANDOFF.md#e3j-22122026): 3,063 tests in 144 files locally and in
both test stages on Node 20 and 22. The tests used synthetic inputs, never live notices.

Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
