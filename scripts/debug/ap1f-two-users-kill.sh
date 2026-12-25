#!/usr/bin/env bash
# AP1f.6b: SIGKILL the actual compiled service while payment is in flight,
# leave both informational locks naming a LIVE PID, restart without enable,
# recover identical payment once, carry on, keep excluding second writers.
# Root on a disposable worker, repo root, pnpm build first. Real minute ticks.
source "$(dirname "${BASH_SOURCE[0]}")/ap1f-two-users-common.sh"
start_run before-kill
wait_for "first payment in flight before mining" node_is 's.transactions.length===1&&!s.transactions[0].mined'
second_writer_refused
kill -KILL "$SERVICEPID"
SERVICEPID=""
wait "$RUNPID" 2>/dev/null && fail "hard-killed run exited successfully"
pass "actual service process hard-killed while payment in flight"
# A living PID models reuse after a container restart; JSON lock files are
# information only. Do not remove or modify either kernel-backed .db lock.
kill -0 "$$"
for lock in "$SVC/protected/writer.lock" "$WIT/witness.writer-lock"; do
  [ -f "$lock" ] || fail "expected informational lock absent"
  as "$SERVICE" "$NODEBIN" -e 'const f=require("fs"),p=process.argv[1],v=JSON.parse(f.readFileSync(p));v.pid=Number(process.argv[2]);f.writeFileSync(p,JSON.stringify(v))' "$lock" "$$"
done
pass "both old informational lock files name a still-living process"
start_run after-kill
second_writer_refused
wait_for "restart rebroadcast same first transaction, no replacement" node_is \
  's.repeats>0 && s.transactions.length===1 && s.transactions[0].attempts>=2'
wait_for "restart finalized first and dispatched next ordinary bill by itself" status_is \
  's.releases.some(r=>r.state==="confirmed"&&r.amountCents===2000)&&s.releases.some(r=>r.amountCents===1000&&["signed","confirmed"].includes(r.state))'
queue_answers
finish_proof
