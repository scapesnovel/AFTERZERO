#!/usr/bin/env bash
# AP1f.6b: compiled run survives refused repeats and first finality, then pays
# the next ordinary bill without approval. Exact owner answers queue while running.
# Root on a disposable worker, repo root, pnpm build first. Real minute ticks.
source "$(dirname "${BASH_SOURCE[0]}")/ap1f-two-users-common.sh"
start_run final
wait_for "first payment in flight, large bill held" status_is \
  's.releases.some(r=>r.state==="signed"&&r.amountCents===2000)&&s.bills.some(b=>b.id===1&&b.hold==="above-payment-limit")'
second_writer_refused
wait_for "later real minute tick repeated identical first bytes and was refused" node_is 's.repeats>0'
wait_for "first final, next ordinary bill dispatched without owner approval" status_is \
  's.releases.some(r=>r.state==="confirmed"&&r.amountCents===2000)&&s.releases.some(r=>r.amountCents===1000&&["signed","confirmed"].includes(r.state))'
queue_answers
finish_proof
