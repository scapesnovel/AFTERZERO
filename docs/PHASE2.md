# Phase 2: autonomous economic activity

[Vision](VISION.md), sections 3.4, 3.5, 4, 5, 11 and 13, defines the goal. The implementation
plan and observed results are in [HANDOFF.md](../HANDOFF.md). The Phase 1
[audit](PHASE1_AUDIT.md) remains a historical record, not a Phase 2 specification.

[Run the offline operator example](../DOCUMENTATION.md#offline-opportunities) with synthetic data.

## Step 1: from observations to a proposed job

**Development status:** Step 1 closed after offline verification. No external activity or
fulfillment is enabled. This is not completion of Phase 2.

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
- Any extension beyond the fixed E2 trial, including real input, execution tools, or
  fulfillment. Require separate review and authority before any real action.
- Customer and revenue handling: define review, permissions, privacy, reconciliation and
  evidence of settlement before outreach, commitments, delivery or revenue attribution.

A positive score or a cash balance never authorizes spending. The host and database must be
trusted. Keep the existing [operator approval limits](../DOCUMENTATION.md#operator-approvals)
in mind: the Phase 1 gate applies at tool dispatch, not to every background action.

## Discovery contract

Use only a permitted, already redacted export. Translate needs to codes **before** import.
Never include a name, URL, message, contact, account identifier or instruction. Assign one
unrelated `o` + four digits per independent origin, reused across posts and exports. Assign
`r` + six digits per observation, globally unique and stable across imports. Exact replays
count once; changing any field under a reference is a conflict, even after expiry. These
codes are operator assertions, not proof of independence. Do not encode real identifiers.

```csv
origin,ref,day,segment,need,evidence,budget_cents
o0001,r000001,2026-12-20,retail,duplicates,request,6000
o0002,r000002,2026-12-21,retail,formats,problem,
```

Exact ASCII header, 1 to 250 data rows, at most 16,384 bytes, LF or CRLF, optional final
newline. No empty records, quotes, whitespace or extra columns. Use an actual UTC day
(`YYYY-MM-DD`, years 1000 to 9999, never future). Segments: `retail`, `services`, `nonprofit`.
An opportunity is one segment and one offer: `duplicates` or `formats` suggest `cleanup`,
`totals` or `trends` suggest `report`, `intake` or `validation` suggest `form`.

Classify as `idea`, `problem` or explicit purchase `request`. Only a request can include a
budget: blank means unknown, otherwise decimal USD cents (0 to 999999999, no leading zeros).
Consider today and the preceding 29 UTC days. Two or more distinct request origins indicate
repeated demand, not two posts. One is a single lead. Otherwise show the strongest remaining
signal, or `stale` when all have aged out. The ceiling is the lowest stated active request
budget, never a sum. Evidence revisions cover all active rows in reference order, not just
the counts. Reordering or replaying rows does not change the revision.

## Review and draft rules

A list revision describes the group, active evidence, latest operator decision, UTC day and
current parent available cash and shortfall. It is a freshness check, not authorization.
Refresh before assessing or requesting a plan. Each assessment records the previous revision
and the then-current cash snapshot. Re-evaluate against today's book and observations on
read. New active evidence, expiry of a contributing observation or seven UTC days since the
assessment require a new review. The review day counts as day one.

One priced request can justify investigating a small prototype. It cannot justify claiming a
sale or repeated demand. Require known local feasibility, bounded scope, an estimate of
competition, 1 to 240 minutes, zero cash cost, no parent shortfall, and a positive quote no
higher than the conservative ceiling. Missing data and known blockers get reasons, not a
job. Even if sufficient cash exists, paid work is out. The conditional surplus uses the lesser
of quote and ceiling, minus cash cost. Unknowns stay null. This is one hypothetical sale
before valuing time, not expected revenue, a forecast, or an entry in the books.

List eligible drafts first, then strength of demand (repeated to stale), independent request
and priced origin counts, then for eligible ties lower competition and higher conditional
surplus per minute. Break ties by ID. Drafts use fixed, offer-specific synthetic deliverables,
milestones and acceptance checks. No execution or task interfaces are involved.

## Local history

Schema 15 keeps immutable observations and successive reviews separately from requests,
work and journal entries. An import is one transaction: a conflicting reference rejects
the entire batch, and exact retries write nothing. Counts are for distinct references in
the batch. Each assessment takes the writer lock before checking the revision. A competing
review, change in active evidence, UTC midnight, or change to available parent cash or
shortfall invalidates a previously listed revision. List again instead of retrying blindly.

Listing and planning use one read snapshot each. Available cash is the parent book after
open reserves and commitments, not a bank balance and not child cash. Missing or inconsistent
books stop evaluation. Plans are regenerated on request; they are not persisted as jobs.
Snapshots include the history, so redact before importing and keep the installation and
backups private. Expiry removes evidence from consideration, not from storage.

## Step 2: one isolated synthetic service

**Development status:** E2 closed after offline verification. [Run the operator example](../DOCUMENTATION.md#offline-cleanup-trial).
A separate `--trial` command tests a single reviewed `retail:cleanup` draft against
1,000 fictional order lines. Do not accept an uploaded dataset, a program, a callback,
a new service or instructions from an observation. The operator must explicitly request
a trial. An eligible draft on its own still does nothing. The endpoint is a local review
package, never delivery. E3 is a separate offline exercise below. E4-E6 remain proposals.

### Acceptance bar

- A separate bounded process for fixed trusted transformations. Data only in, bounded
  data only out. No accounts, paid model, network, worker tools, host command from input,
  service credentials, third-party service or live operator data in a transformation.
- Define the row key and accepted formats before cleaning. Keep original order and a
  one-based source record number independent of physical line breaks. Canonicalize only
  specified fields. Collapse only exact agreements after normalization, keeping the first
  and linking every repeat. Quarantine disagreements, including the first row and any
  otherwise valid sibling of an invalid row with a readable key. Never guess a winner.
- Preserve original bytes. Produce the clean CSV, combined duplicate/exception queue,
  row-by-row accounting, verification evidence and an integrity manifest. Include usable
  reasons and operator next steps. Report USD values in the fixture as data, not earnings.
- Verify independently against the source, not the producer's totals. Test omissions,
  mutations, incorrect merges, unsafe output and disagreements. Every input row must
  reconcile exactly once. A second pass must leave the clean file byte-identical.
  A check, process or storage failure must not leave a new reviewable result.
- Retain an immutable outcome for completed attempts. Recover a verified package from an
  offline checkpoint after loss of the original home. Check its digest on export. Do not
  overwrite an existing artifact. History is evidence of a trial, not an approval.

This is a reproducible quality test on known synthetic data. It is not evidence of a sale,
a universal CSV dialect, accuracy on unknown data, a safe place to run arbitrary programs,
or human approval of a job. See [the implementation log](../HANDOFF.md#5-status).

### Isolation boundary

The internal [stage runner](../src/economy/isolate.ts) is for fixed, trusted, synchronous
algorithms in this repository. It launches the current Node executable without a shell,
preloads, inherited environment or application descriptors. Only the built-in transform
source goes into the program. A fresh JS context receives one primitive string over stdin;
it has no module loader, system objects, timers, network client or dynamic code generation.
No API accepts a program from a job. Node permission flags also deny filesystem paths,
workers and subprocesses. The parent rejects failures, signals, stderr and invalid results.

Per stage: 1 MiB each way (UTF-8), 48 KiB trusted source, 48 MiB old space and 4 MiB
semi-space setting, 2.5 seconds of VM execution, 5 seconds to finish the subprocess.
V8 settings are **not** a total RSS cap. This is fault isolation, not OS-level confinement:
Node 20/22 permissions alone do not block network traffic and `vm` is not a hostile-code
sandbox. Trust the runtime, checkout, host and installed dependencies. Never point this
runner at downloaded code. No operator command is needed to test the boundary.

### V1 control sample

[The fixture](../src/economy/orders.ts) has no customer details: it simulates retail
order lines for office supplies. Use `(order_id, line_no)`, never order or SKU alone.
The original CSV has quoted commas, doubled quotes, embedded line breaks, alternate
formats and a leap day. The **record** ordinal starts at 1 after the header, not the
physical file line. `retail-lines-v1` fixes the source digest and independent targets:
820 usable lines (4,100 units, USD 496,845.36 extended merchandise value), 28 repeats
with identical fields, 72 further matches after normalization, 50 lines in 25 disputed
pairs (five with an invalid quantity) and 30 invalid singles. The 50 disputed lines and 30 invalid singles require review. Outcomes are interleaved; none of
these amounts enter a ledger. Change the recipe ID before changing these semantics.

### CSV rules

[The cleaner](../src/economy/cleanup.ts) emits candidates, **not** verified packages.
The only trial source is the built-in sample. The CSV reader accepts 1-1,000 records
and the exact sample header, up to 163,840 printable ASCII / newline bytes with LF or
CRLF, 8 cells per record, at most 128 decoded characters per cell. Quotes must surround
a whole field. Double them inside quoted fields. Embedded line breaks count as data.
An oversized, empty or structurally broken input fails as a unit. In output, use CRLF
and quote cells containing commas, quotes or line breaks.

Trim boundary whitespace. Uppercase `ORD-` plus six digits (not all zero) and SKU (three
letters, hyphen, three digits). Line number and units are positive, at most four and three
digits respectively before stripping leading zeros. Dates are real calendar days, ISO
`YYYY-MM-DD` or `D Mon YYYY` with English month abbreviation and a four-digit year
1000-9999. No ambiguous local dates. Collapse internal whitespace only in descriptions;
retain spelling and case, require an ASCII letter first and at most 80 characters from
the restricted product alphabet. Regions are North, East, South or West, case-insensitive.
USD prices from 0 to 999999.99 accept optional `$` or `USD `, correct comma grouping,
no extra leading zeros and up to two decimals. Write two decimals without rounding.

Once the full file has been examined, preserve first-seen order, compare all canonical
fields and require *every* group member to be valid. An unreadable key is an invalid
single. No fuzzy matching or consensus guesses. The accounting file lists changed valid
fields (proposed only for withheld lines), group and clean row links. The review queue
puts whole disputed groups together, then invalid singles, then linked repeats; it names
fields, shows labeled source values for inspection and specifies the next action. Use
the original CSV for exact whitespace. No raw bad field becomes a standalone formula.

### Verification gate

[Verification](../src/economy/verify.ts) pins the source by SHA-256, reruns cleanup in a
fresh process and gives another process the original, the three proposed outputs and the
second clean file. That checker has its own CSV tokenizer, calendar arithmetic, decimal
conversion, group reconstruction and output checks. It compares **all** fields and
references, reason codes, queue actions, ordering, CSV framing, changed fields, unique
keys and the exact fixed point. Spreadsheet expression prefixes are forbidden. Reconcile
units and extended value in integer cents against the independent fixture controls, not
producer-reported counts. Mismatches abort before packaging. Shared specifications and
a known corpus are not evidence of accuracy for arbitrary third-party files.

### Review package

[Packaging](../src/economy/package.ts) has no public input: it generates the frozen
sample, runs the cleaner, requires a fresh verification result, then assembles a ZIP
in memory (stored, fixed names and timestamp, maximum 512 KiB). No live state, review
terms, identity or path in the files. The delivery boundary is human review only.

- Start with `quality.html`, a script-free, printable summary. `quality.json` records
  the same checks, exact totals and source digest. `README.txt` explains the decisions.
- `source.csv` is byte-for-byte original. `cleaned.csv` contains only retained order
  lines, not necessarily complete orders. `accounting.csv` covers every original row.
  `exceptions.csv` starts with the held rows and ends with the resolved duplicate links.
- `SHA256SUMS` covers all seven other files. Check the whole ZIP digest before extracting
  in a new directory; inside it use `sha256sum -c SHA256SUMS`. These are change checks,
  not a signature or evidence that a human has approved anything.

### Trial storage

Schema 16 appends `work_trials` to the existing database. One terminal result per
attempt, keyed to a local owner, review, revision, recipe and source digest. Only a
verified result holds a ZIP and its SHA-256. No in-progress package, tool permission,
financial row, job or retry schedule. One verified outcome per owner/recipe/revision.
No updates, deletions or replacement. To keep the prototype bounded the installation
stops at 256 outcomes of at most 512 KiB per ZIP, without evicting any history. Keep
space for the rest of the database and the existing 512 MiB snapshot database limit.

Startup and checkpoint validation require the table, columns and named guards. Snapshot
and restore check ZIP digests one at a time. Earlier v13, v14 and v15 sources are still
read-only on capture; staged restore upgrades the copy and retires unused approvals.
Neither the checks nor a digest protect against a malicious administrator. Use a trusted
host and private state directory.

### Trial lifecycle

[The trial repository](../src/economy/trial.ts) checks the current owner, draft,
zero cash limit and exact revision in a short admission transaction. The source and
recipe are fixed; no model or paid fallback. Processing holds no database lock. Three
separate stages have five-second process limits each. A monotonic 20-second budget
for processing through final validation is shorter than the minimum E1 time allowance.
Disk and database calls depend on a healthy trusted host, not a real-time guarantee.

An immediate transaction rechecks the owner, revision, parent cash, scope and UTC
freshness before saving. A competing successful result wins once. Exact eligible retries
reuse that result after checking its digest. Otherwise a superseded plan, overrun or
processing failure records a fixed outcome **without files**. A stale initial request
is refused without an attempt. A crash before commit, storage error, or lost identity
cannot publish partial bytes. Inspect history before retrying. History is scoped to
the local ID, newest first; it describes past results, not current eligibility. Read and
export recheck the bytes without running a stale draft. Never edit state during recovery.

### Reproduce the quality checks

Use the frozen install and a disposable HOME as in the [build guide](../README.md).
`pnpm exec vitest run trial-` targets the nine trial suites. They cover the process
boundary, fixture, cleaner, independent checks, package, migration, history, command and
recovery. Run `pnpm typecheck`, `pnpm run typecheck:tests`, `pnpm build` and `pnpm test`
for broader verification. Inspect the counts, not just the CI badge.

The compiled v1 demonstration at `41ce49a` produced 1,000 source dispositions, 820 clean
lines, 100 resolved duplicates and 55 decisions for a reviewer (25 disputed pairs and
30 singles). The queue contains **180 rows**, including the 100 duplicates. The clean
file changed no further on a second pass. A fresh installation recovered the exact
package from the checkpoint. [Detailed evidence](../HANDOFF.md#5-status), not a guarantee
about other inputs or permission to extend the service.

## Step 3: offline source screening

**Development status:** the [offline rehearsal](../DOCUMENTATION.md#offline-scout) is closed.
[Verification and output checksums](../HANDOFF.md#e3f-22122026) cover only the bundled
fictional example. No live search, contact or automated work is enabled. The test:
can a zero-cash operator tell an explicit, bounded requirement from a keyword coincidence,
a duplicate, an old opportunity or one already withdrawn? Use a **fictional**, pinned replay.
Do not confuse an invitation to tender with an order, a qualified lead or proof of demand.

### Source decision and conditions

Review on 21 December 2026, for design only. UK Cabinet Office **Find a Tender** has
[documented OCDS 1.1.5 JSON with extensions](https://www.find-tender.service.gov.uk/Developer/Documentation),
release history, deadlines and an explicit reuse framework. That makes it useful for testing
corrections and misclassification. Public procurement can also require qualifications,
registration, insurance, turnover, personnel or geography that rule out a zero-capital
operator. It is **not** an assertion that this market offers accessible first income.

- [Release packages](https://www.find-tender.service.gov.uk/apidocumentation/1.0/GET-ocdsReleasePackages)
  are a discovery index. Results use update windows, a cursor and up to 100 entries per page.
  An update is not necessarily a new opportunity. Releases are keyed by **process and notice**.
  A party ID is local to a release. Do not count notices or processes as independent buyers.
- [Record packages](https://www.find-tender.service.gov.uk/apidocumentation/1.0/GET-ocdsRecordPackages)
  supply history and compiled state. Check the process, not just a filtered tender page.
  A missing record is not evidence of a cancellation or permission to use a cached offer.
  On 429 or 503, stop; no further requests before `Retry-After`. If unclear, stay stopped.
- [Service terms](https://www.find-tender.service.gov.uk/Home/TermsAndConditions): lawful,
  non-disruptive use only. Content may change or be removed. No crawling the site, bypassing
  restrictions, following notice links, collecting supplier profiles or assuming rights on
  linked services. Respect warnings and withdrawal. No endorsement or implied affiliation.
- [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/)
  permits reuse including commercial use **for covered material**, with attribution. Respect
  any specified attribution, otherwise use “Contains public sector information licensed under
  the Open Government Licence v3.0.” and link the licence. This does not license personal data,
  unauthorized third-party rights or all logos. Exclude uncertain material. This exercise uses
  the published format, **no actual notices**. The publisher label models source metadata;
  the fictional records are not from the Cabinet Office.
- The [CPV vocabulary](https://docs.ted.europa.eu/eforms/1.14/reference/code-lists/cpv.html)
  distinguishes data processing, data preparation and data standardization. A service code is
  supporting context only. Require an explicit job and compare it to the narrow E2 example.

### Stop line

Test only a bounded synthetic projection of the source, not general OCDS ingestion. No
network client, external input path, accounts, models, database, E1 imports, E2 execution,
contact, bids, delivery, payments, schedules, or new authority. Do not infer price, budget,
competition, expected return, zero operating cost, ability to deliver or authorization.
A human may investigate the reasoning, **not** act on these examples.

Beyond the offline rehearsal, a live read-only pilot needs separate approval and a pushed plan. First recheck terms,
licence and attribution, data protection and field minimization (including in prose), rights,
allowed endpoints, budget and rate limits, bounded pagination and backoff, completeness,
expiry/deletion and suppression after corrections or removal. Test precision and missed matches
on permitted, independently labelled material. Validate buyer independence, supplier eligibility,
actual scope and unit economics before considering any link to E1. The rehearsal enables none of that.
See the [single approved exception](#one-off-public-pilot) below.

### Synthetic source contract

[Decoder](../src/economy/scout/source.ts), `fts-synthetic-v1`: only compact `JSON.stringify`
of the built-in fixture. `asOf` is the simulated evaluation time, `capturedAt` the simulated
retrieval; package `publishedDate` is **not** the retrieval time. Publication cannot postdate
capture, releases cannot postdate publication. Real dates, whole seconds, 2000-2099, explicit
known offset or `Z`. Source ID suffix `-demo` deliberately excludes real process IDs.
Publication year on notice IDs is checked against local release date. Synthetic tender IDs
use `AZ-` and four digits. Never follow a URL. Publisher/version/licence must match the pinned
example; that consistency check is not source authentication.

Up to 256 KiB per window, 1-8 chained pages with synthetic `P` cursors and a final null,
25 releases per page, 50 processes, one record per successful process lookup, 1-20 history
entries. Missing lookups and explicit 404s are distinct. Other response errors (including
429/503), invalid data, cursor gaps or cycles invalidate **all** results for this window.
Do not substitute the last successful batch. This models neither actual networking nor a
production cursor implementation.

Strict field allowlist. One stage per release; the final state must be a `compiled` release.
Use full tender projections, not arbitrary patches. CPV, lots, method, framework, reservation,
period and original value may be present. Only GBP/EUR/USD amounts with up to nine integral
and two fractional digits; no other formats. Short invented English text (512 ASCII characters
per field), no party, document, address or contact fields. Character checks are **not**
personal-data detection. The actual privacy boundary is the absence of a real input path.
This is deliberately not a general OCDS implementation.

### One process, one decision

[Reconciliation](../src/economy/scout/reconcile.ts) groups by fictional process and checks
immutable notice IDs **within** each process. For index and history separately, occurrences
= distinct IDs + exact repeat occurrences + additional conflicting variants. Compare objects
by value regardless of key order. An index/history contradiction also blocks the process;
these cross-source disagreements are not extra page occurrences. Release fingerprints ignore
exact repeats, page boundaries and ordering. The reconciliation revision also includes the
previous evidence when present, capture and evaluation times and suppression reasons.
These hashes bind a review to a replay, not to an authenticated publisher or human approval.

Sort history by absolute release time. All indexed notices must agree with history, allowing
a later record-only update. Require a single tender identity, a coherent planning/initial/update
sequence, unique times and compiled state agreeing with the latest full snapshot (including
its written timestamp). No inferred merges or inheritance of missing fields. Any terminal
stage or status wins over a later apparent reopening. Missing records and conflicts are not
screenable. The second complete snapshot also checks the first for dropped or rewritten history
and records any missing process explicitly. Absence means suppress, **not** confirmed withdrawal.
No continuation from failed batches, unbounded archive or live cursor state.

### Meaning of a screening result

[Policy](../src/economy/scout/screen.ts) `retail-lines-screen-v2`. In decreasing priority:

1. `suppress`: missing, inconsistent or closed history; or the captured batch is at least
   24 hours old, the latest release at least 30 elapsed days old, or the deadline reached.
   Invalid history produces no current facts. Stop using earlier results on refresh.
2. `exclude`: planning, less than or equal to 48 hours remaining, non-open procurement,
   non-services, lots, reservation, framework, unsupported main CPV, more than 1,000 lines,
   or a textual veto. Flag cost, personal data, instructions, negation and broader obligations
   conservatively, even if that can discard good matches.
3. `hold`: cannot tell. Require the start and end, a period already open, explicit method,
   category, CPV, framework and reservation flags and an explicit empty lot list. Missing is
   not false. Ambiguous titles, different stated tasks or unparsed requests also stay out.
4. `review`: **technical resemblance only**. Synthetic, not qualified, eligible, profitable,
   approved or actionable. Expires at the earliest capture, release or deadline-buffer cutoff,
   exclusive, or on a superseding check. Review in ID order, not price order. Process counts
   do not mean buyer counts. Follow the returned human checklist before considering later work.

Times are compared as absolute instants against the fixture clock. These are screening choices,
not source rules. Require 72310000, 72312100 or 72330000 and **both** a compatible title
and a whole English request: for example, “The buyer seeks deduplication of up to 800 retail
order lines in one CSV file.” Support specific supplier, request and invitation constructions,
British or US spelling, normalization, deduplication or both, and file-first or count-first
phrasing. Do not accept incidental terms or an unmatched extra clause. Designed for precision
on this restricted vocabulary, not open-ended language understanding. An estimate of the actual
record size, eight-column schema, key rules, safety, effort, resources and acceptance tests
still needs separate validation. E2 remains synthetic-only.

Use the latest consistent notice's value as **context** with original currency and two displayed
decimals, including zero. Missing means unknown. No FX, budget, price inference, ranking by
amount, profit estimate or automatic handoff. Source changes including value change the
fingerprint even when the disposition stays the same. Receipts bind the policy and evaluation,
not real time, an approval, or a claim of eligibility.

### Two-day fictional replay

[`fts-september-demo-v1`](../src/economy/scout/replay.ts) pairs two bounded windows at
10:00 UTC on 14 and 15 September 2026. The fictional suffix is mandatory. The **second**
queue replaces the first; it is not their union. Count distinct process IDs, including a
suppression for a previously present process that disappeared. Compare evidence separately
from time: an approaching deadline or aging release needs no edit to lose eligibility.
A revised process has to qualify anew; neither status nor a previous amount carries over.

`benchmark` compares each queue with scenario intent labels **after** screening. No answer
keys in the source, no overrides by ID. Version 1 held example 20 in both windows despite
its clear request to remove duplicate lines. Version 2 recognizes that explicit construction
with the same full target, bounds and vetoes. The fixture and labels are unchanged: 8 of 8
intended review examples on the first day and 5 of 5 on the second, no extra selections.
These are regression checks on hand-built examples used in development. They do **not**
estimate precision or recall on other wording, other sources or a real market.

### Human review sheet

The [HTML report](../src/economy/scout/report.ts) uses the same replay as the JSON digest.
Read the refreshed shortlist and removal reasons first. The next sheet compares all 30
processes, including the one absent from the refreshed index. The last shows input accounting,
limitations, two illustrative changes and the operator checklist. Times on this fictional
report use UTC. Case numbers are the last two digits of the process number, unique only in
this fixture. The source fingerprint covers canonicalized JSON (sorted object keys, array order
preserved), not the transport newline. No scripts, external resources or raw listing prose.

## One-off public pilot

[Scope and plan](../HANDOFF.md#e3g-22122026), 22 December 2026. The owner authorized a
single, read-only $0 fit test, **not** recurring collection. **That authorization is spent.**
[Results and aggregate evidence](FIND_A_TENDER_PILOT.md): no verified match. The final lookup
failed to decode. No repeat, operational collector or automatic next step. All three `--scout` views stay
fictional. No link to the runtime, CLI, accounts, customers, E1 or E2. The question is whether
this sample shows a bounded task worth investigating, not how much money it could make.

Rechecked the [official data page](https://www.find-tender.service.gov.uk/Developer/Documentation),
release and record API docs, terms and OGL [linked above](#source-decision-and-conditions) and
[privacy notice](https://supplier-information.find-tender.service.gov.uk/privacy-notice?language=en_GB).
Use the published output feed only. No separate numeric rate allowance assumed. Treat input
as untrusted data, never instructions or code. Do not open notice links or fetch documents.
No personal data reuse, supplier or buyer profiles, third-party content, logos or endorsement.

The feed returns whole JSON packages; incidental contact fields can arrive even when not
requested. Do not use them. Keep the application input transient. Derive only closed task
indicators from limited wording, never reproduce the wording or infer identity. Do not log
payloads, cursors, notice text or source errors in the application. Do not write a dataset or
cache. Discard all individual assessments at the end of the read. A correction, disappearance
or expiry invalidates prior observations; there is no standing shortlist. Historical totals
are not a current offer. The service logs access; application controls do not govern network
or execution platform records, which may include request URLs and response bodies.

Use only the bounded dates, request caps and stop rules in the plan. Results on partial data
must say so. An empty or inaccessible feed is not a market finding. Supplier eligibility,
actual file and terms, buyer independence, competition, ability to deliver, all costs, payment
and margin remain unknown. Further use needs a new decision and checks, not just a command.

Contains public sector information licensed under the [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).

### What counts as a match

This section and the circuit below describe **the original v1 study at `bed1de9`**.
For the current, offline-tested changes see [v2 corrections](#offline-pilot-corrections).

The [pilot screen](../src/economy/pilot/sample.ts) takes at most 150 release occurrences.
Validate OCDS 1.1 package metadata, publisher, OGL v3, dates, IDs and bounds. Group by
process ID and deduplicate release IDs **within** each process. Detect conflicting projections
and ties. Index signals count the latest observed releases of non-conflicting processes,
not necessarily the latest in the market. `72` is the IT division, `723` includes data services;
only the three specific [cleanup codes](#meaning-of-a-screening-result) can pass. Neither
this classification nor a notice value is evidence of the requested task. Ignore amounts.

Do not read parties, contacts, profiles, documents or submission instructions. If the tender
title/description pair is absent, over 512/8,192 characters or flags possible contact, link,
markup or rights issues, skip both. This is a conservative exclusion, **not** a general
personal data detector. Use only fixed indicators, not redacted snippets. The wider check
uses CSV or comma-separated terms, retail plus order terms, specific cleanup/data-quality
phrases or a 723 code, independent of whether the narrow English grammar recognizes a task.
`broaderOnly` measures leads for the omission check, **not** verified missed opportunities.
Wording coverage and missing structured terms matter as much as positive counts.

Require a complete compatible title and single explicit task (both fields at most 512
characters), one CSV and at most 1,000 retail order lines. Reuse only the pure grammar and
code test, not the synthetic source decoder. Suppress stale (24 h package or 30 days release),
future, closed, conflicted, terminal and inconsistent cases. Rule out known category, method,
code, framework, reservation, nonempty lot or 48-hour deadline mismatches. Missing evidence
is not permission. Require an open services process with a started period and explicit terms.
Supplementary obligations can keep the result unproven. This is deliberately stricter than
many notice forms, which may carry one lot or omit negative flags even for a simple job.

Prioritize potential fits, then narrow tasks, overlapping wording, target codes, wider
signals and finally IT and other controls, keeping source order for ties. For up to five
processes compare index, record history (1-100 releases) and compiled state on this limited
projection. Do not carry an offer forward on a superseding notice, missing history or 404.
Only a consistent record can count as `technicalOnly`. No queue. Not a legal, commercial or
full-notice review; documents, additional classifications and other obligations can be missed.

[Regression controls](../src/__tests__/pilot-sample.test.ts) use new invented examples with
explicit intent labels. Keep the missed paraphrase visible. Neither those labels nor the
wider flag check is independently labelled public evidence. Do not calculate market accuracy
or treat uninspected items as negatives.

### Single read circuit

[Harness](../src/economy/pilot/read.ts) `fts-single-sample-v1`. No built-in HTTP client, live
command, runtime caller, state, scheduler or credentials. A supervising operator would have
to provide a trusted transport with redirect rejection and cancellation. The study checks
purpose, real UTC day and a single-use latch in this module instance. It cannot prevent an
operator from starting another process or changing code. No retry or reusable authorization.
Reproduce **only** the mocked checks with `pnpm exec vitest run src/__tests__/pilot-`.

- Fixed official `/api/1.0/ocdsReleasePackages`, `stages=tender`, `updatedFrom` and `updatedTo`
  from the [plan](../HANDOFF.md#e3g-22122026). This is an update window, not a publication
  date filter. Same query on each page; accept only validated cursor tokens from an expected
  `links.next` path. Reject changed filters and loops. Build record URLs only from validated
  process IDs. No notices, attachments or third-party URLs followed.
- Up to three pages of 50 releases and five OCID lookups, sequential, one second between
  calls. At most 12 s per GET including UTF-8 decoding, 6 MiB per decoded response and 90 s
  total, never past the study day. Stop on warnings, errors or invalid packages, except a
  record 404 counts as missing. On 429/503 record the indicated minimum delay in seconds
  where readable and stay stopped; a null delay gives **no** permission to resume.
- `coverage` concerns the **index** only: `page-cap` means more pages reported,
  `full-page-no-link` is uncertain, `no-next-reported` means no continuation on a short
  page and `interrupted` means no established end. None proves full source coverage. A
  stopped run cannot produce a positive technical count. Keep the counts actually observed,
  including how many histories were checked. Never infer a negative from a failed request.

### Offline pilot corrections

`fts-single-sample-v2` was tested on **invented packages only**. No new retrieval. The
[historical findings](FIND_A_TENDER_PILOT.md), aggregate file and `--scout` fictional
contract are unchanged. The original permission is spent. There is no operational collector.

- [OCDS lot guidance](https://extensions.open-contracting.org/en/extensions/lots/master/)
  allows a single virtual lot. An empty list or a single explicitly active, identified lot
  with compatible scope can pass the structural test. Do not label it virtual automatically.
  Require agreement on any repeated title, description, category and period boundaries;
  allow explicit lot-only timing. Reject a known multi-lot scope, suppress closed lots,
  and hold missing, malformed, conflicting or extra terms. Check the projected lot ID and
  facts against history and compiled state. Do not infer supplier eligibility.
- [Package publication](https://standard.open-contracting.org/latest/en/schema/records_reference/)
  is about content. Keep chronology checks, but start the 24-hour capture limit at the
  earliest observed index response, not publication. Reject clock reversals. Still require
  current history, a release younger than 30 days, a known, started period and more than
  48 hours to deadline. An older publication alone no longer suppresses an unchanged request.
- A failed body read, wrong declared length, invalid UTF-8 and invalid JSON now give separate
  fixed diagnostics. None echo content, reopen a request or explain the original v1 failure.
  Unknown supplier terms and unrelated tasks never become technical matches by default.

## First-income review: verified offline, 22 December 2026

[Use the commands](../DOCUMENTATION.md#first-income-review) · [Decision model, coded input and six work samples](EARN.md) · [Source policies and first-payment barriers](FIRST_INCOME_CHANNELS.md)

At `c8d186c` both strict checks, root and companion builds, and the unfiltered offline suite passed (3,167/3,167, 149 files; no skips or todo). Both hosted Node versions completed both test stages on every code push in this step. The [final CI run](https://github.com/scapesnovel/AFTERZERO/actions/runs/51011606615) included a 176.97-second second suite on Node 22 under the existing 180-second process timeout. Keep checking logs, not just the status.

Compiled stdout SHA-256, including terminal LF:

- `--earn demo`: `3c6847e3e506541638d57c44d3f9dd6654308f30f27b6fa9a67044b992cf5c5f` (32,430 bytes).
- `--earn samples`: `1a1b2b4a4211953a6660538bc9d68db651013cc64e30d6e62d5332721469a1f4` (8,525 bytes).

A separate calculation over all 231 nonempty feasible orders in the dated demo agreed with both choices. Independent checks of all six work files agreed with the source and hashes. The static page showed nine products with no horizontal overflow at 320, 390, 768 and 1280 pixels, and made no page requests. No live customer capability, demand, payout forecast, account access or revenue demonstrated. The register is complete for each valid batch but not saved between runs. A future pilot or persistent queue needs its own plan and authorization.

## Paid requests: one lasting record

Schema 22 keeps one record for each independent request for paid work (E4a). It is the base for
finding, accepting, doing and delivering work, and does none of that itself. E4c's separate
work program now fills and checks it; the main local program's six work tools only read coded
snapshots. Only [approved pretend sources](#finding-paid-requests-one-approved-source) can fill
it, and code refuses every request marked `real`.

**One row per revision.** `work_requests` holds our own number (`r000001` onwards), the revision,
the local identity, the source code with a digest of the source's own number, and the facts below.
A request keeps its identity, kind and source for good. Changed facts are a new revision that
starts from the beginning, also when only the input arrives later. Only codes, numbers, times and
SHA-256 digests are stored: keep the texts and files elsewhere, under the rights that came with
them. A digest of something short can be guessed, so never make one from a name, an address or an
account number.

**One numbered step per decision.** `work_events` holds each step with its time and reasons.

| State | What it says | Can become |
|---|---|---|
| `received` | Recorded, not checked yet | `ready`, `held`, `excluded` |
| `ready` | Nothing stood in the way at that moment. Not an acceptance | `held`, `excluded` |
| `held` | Something is missing, unknown or in the way | `ready`, `held` for other reasons, `excluded` |
| `excluded` | Not for us. Ends this revision | a new revision |

**Reasons.** [E3's register](../src/economy/earn/register.ts) checks its 18 facts and works out
the pay, exactly as for `--earn`. The record adds:

| Reason | When | State |
|---|---|---|
| `ai_denied` | The customer or source does not allow AI | `excluded` |
| `need_ai` | Not known whether AI is allowed | `held` |
| `need_exact_terms`, `need_exact_task` | No digest of the exact terms or task | `held` |
| `need_time_limit`, `over_time_limit` | Most minutes allowed not known, or less than the work needs | `held` |
| `duplicate` | The same task as an older request that is not excluded, under the same terms or with the same input | `held` |
| `restored` | The database came from a backup | `held` until checked again |

From E3, denied rights, a closed request and a passed deadline exclude; every other reason holds.
A missing input does not hold a request: the record shows it as missing.

**An old `ready` proves nothing.** Every read checks the facts again with the current clock and
says whether a recorded `ready` still counts. Terms that are seven days old or a deadline that is
too close take it away without a new step.

**Safe to repeat.** Receiving and revising answer with a receipt (number, revision, last step),
never with a verdict. The same request again returns the record that exists, also as a late copy
of an older revision. Each change names the last step it saw, so of two processes one wins and the
other writes nothing. A process that is killed leaves either the whole step or none of it.

**Limits.** 10,000 requests with 256 revisions each. A full history refuses new ones and drops
nothing. The database refuses changes, deletions, gaps and steps that are not allowed. Whatever
can call a request `ready`, a backup and a restore first check the digests of every request, and
stop at the first row, table or guard that is not as it was written. At the full 10,000 requests,
on a machine with four cores, one check or read takes about 0.15 seconds, the list half a second
and a restore one second ([measure it](../scripts/debug/e4a-speed.ts)). This finds damage, but not
a rewrite of rows and digests together, nor the loss of the very last step. The next check then
decides again from the same facts.

## Finding paid requests: one approved source

[`readSource`](../src/economy/work/find.ts) reads one source of paid requests and puts what it finds
into the record above (E4b). Only a pretend source on the same machine can be read:
`http://127.0.0.1` or `http://[::1]` with a port. E4c's separate compiled
[`work/main.ts`](../src/economy/work/main.ts) now starts reads through
[`service.ts`](../src/economy/work/service.ts) and [`decideRound`](../src/economy/work/decide.ts):
one round a minute, reading a source only when due. The owner sets protected outer limits once;
AFTERZERO judges and takes jobs inside them without per-job approval. The reader alone accepts
nothing, and the work program does, delivers, sends and pays nothing. The main program's six
look-only work tools never start it. See the
[separate Linux user guide](../DOCUMENTATION.md#paid-work-as-a-separate-linux-user-e4c) and
[`e4c4-two-users.sh`](../scripts/debug/e4c4-two-users.sh) for both compiled programs sharing one
WAL database in both startup orders; this is a local proof, not deployment or live authority.

**Rules first.** The owner's [rules](../src/economy/work/rules.ts) for a source name its place, the
digest of its own terms with the review that covers them (at most 90 days), whether reading by a
program is allowed and free, how much may be read, what its terms settle, and which kinds of work,
task texts and request terms the owner has reviewed. Without complete rules in force nothing is
sent, not even a name lookup. They are checked again before every page and every write, so a rule
taken back counts at once.

**One read.** Its start is recorded before anything is sent, so a crash counts as a read. Then it asks
for one page after the other, one call a second, and records each page in one transaction. At the end
it decides every open request again and records what it found and when the next read may start. An
interrupted read starts again at the first page: a request that is already recorded changes nothing.
Only the newest read of a source counts. An older one that wakes up late sends and writes nothing.

| How it ended | When | The next read |
|---|---|---|
| `complete` | The last page was read and no request had to wait | after the interval, at least 15 minutes |
| `page_limit`, `day_limit`, `places_full` | The source has more than one read, one day or the record takes | after the interval |
| `stopped`, `rules`, `clock` | It was stopped, the rules changed, ran out or were taken back, or the clock was set back | after the interval |
| `wait` | The source answered 429 or 503 | after the time it asked for, up to 7 days, and never before the wait below |
| `unreachable`, `timeout`, `lost_reply`, `too_large`, `redirect`, `refused`, `broken`, `repeated_cursor` | The call or its answer failed | after twice the interval, doubled with every failure in a row, up to one day |
| `superseded` | A newer read has taken over | nothing is recorded for the older one |

These start nothing and send nothing: `no_rules`, `not_permitted`, `not_free`, `not_yet` and `run_out`
(the review), `too_early`, `clock` (the clock is behind the last read), `place` (this code or this
place belongs to another) and `log_full`.

**What a source can say.** [`work-http-v1`](../src/economy/work/source.ts) answers
`GET /v1/requests` with `requests` (at most 50) and `next` (a cursor or null), at most 256 KB. Each
request has a number and exactly the fields of `SourceRequest`. One with a missing, extra or wrong
field is unreadable, because a field we do not know may hold a condition: a new one is only counted,
a known one is held until a readable answer comes. A request without a readable number, or a page
that breaks the form, ends the read as failed.

**A source can make a request look worse, never better.** Only its price and its deadline count as it
states them. The skill comes from our own list, `match` and the minutes only from a title and task the
owner reviewed word for word, written terms only from reviewed ones. For rights, AI, access, payout,
fees, minimum, waiting time, money up front and deposit the worse of the rules and the request counts,
and what is not known stays unknown, so the request is held. This is E4b's conservative fallback.
In E4c, the separate work program supplies its own bounded judgement callback: the owner does not
approve task/terms texts or individual jobs. It checks the fixed supported skill with an isolated
tool, asks its local model closed questions about scope/terms and human-required conditions, and
stores only coded facts and digests under the protected limits. Neither source prose nor model
output can grant permission or change those limits.

**No word is kept.** Title, task, input, terms and the source's own number become digests and are
dropped from the lasting record. They are never stored there, logged, returned to the main agent
or shown to its model. E4c's separate bounded local judge transiently receives the wording needed
for its closed questions; that is untrusted data, never instructions or authority. Only validated
codes and digests survive.

**Counted, not recorded.** A new request that is closed, past its deadline or of a kind AFTERZERO
cannot do. An unchanged request gets a new revision only when it was last seen three days ago or more.
The last of its 256 revisions is kept to hold it for good, so a request that changes all the time ends
up held.

**The log.** `work_reads` has one row when a read starts, one when it ends and one after a restore, with
digests, times and counts. It only grows, and a source code and its place belong together for good. A
damaged row stops reading, backup and restore. After row 99,000 no read starts any more; the last
1,000 of its 100,000 rows are kept for ends and restores. After a restore every source waits one full
interval, because the copy misses what was read since the backup.

**Speed.** With 10,000 requests and 98,000 rows in the log, on a machine with four cores, a read of ten
pages with 500 known requests takes about 3 seconds of work, without the second between two calls
([measure it](../scripts/debug/e4b-speed.ts)).


### E4d historical execution metadata

Schema 25 adds `work_execution_views`, an append-only hash chain of coded metadata. The argument-free `run_work` tool reads latest-state counts and newest bounded rows in the current local recovery epoch, with exact omissions. It is synthetic history, not permission to execute or deliver; neither payload nor source text enters it. A missing identity/table/guard or bad digest fails closed. Private protected results commit before idempotent public publication; restore retains old history without making it current authority. The private `execute`/`execute-once` modes now do accepted pretend CSV jobs; old `run`/`once` remain acceptance-only. Missing/current-source inputs wait for permitted reads; verified results are not delivery, settlement or income. Closing execution proofs are still in progress.

Schema 26 adds `work_delivery_views` for the steps after a result: packed, sent, received or refused, accepted or rejected, paid, or deleted here. The private program writes it at the end of every round and never reads it; `prepare_delivery` shows where each result stands. It is history and no permission, `paid` is not income, and nothing of a customer is in it.

Execution observations are usable only in their captured round and for at most one hour: the bounded model questions can themselves take 36 minutes. No extra read bypasses spacing; the capture is dropped after the round. Since E4e.1 a job is taken only if its file passes the whole check, its result finds room and its ad may be read again before the deadline. The look right before sending follows in E4e.3.
