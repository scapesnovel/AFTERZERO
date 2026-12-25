#!/usr/bin/env bash
# Shared AP1f proof harness. Source only from the final/kill scripts, as root on a
# disposable Linux worker after pnpm build. Two throwaway OS users; pretend money only.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root on a disposable workbench"; exit 1; }
REPO="$(pwd)"; BASE="$(mktemp -d /tmp/ap1f.XXXXXX)"; chmod 755 "$BASE"
APP="$BASE/app"; mkdir -p "$APP"; cp -a "$REPO/dist" "$REPO/node_modules" "$REPO/package.json" "$APP/"; chmod -R o+rX "$APP"
NODEBIN="$(command -v node)"
MODEL=afzmodel$$; SERVICE=afzsvc$$
cleanup() {
  local result=$?
  if [ "$result" != 0 ]; then
    echo "== failure evidence (redacted service output and public node counts)"
    for log in "$BASE"/run*.out "$BASE"/node.err "$BASE"/evidence.json "$BASE"/status.json; do
      [ ! -f "$log" ] || { echo "== $(basename "$log")"; cat "$log"; echo; }
    done
  fi
  pkill -KILL -u "$SERVICE" 2>/dev/null || true
  [ -z "${NODEPID:-}" ] || kill "$NODEPID" 2>/dev/null || true
  wait 2>/dev/null || true
  userdel -r "$MODEL" 2>/dev/null || true; userdel -r "$SERVICE" 2>/dev/null || true
  rm -rf "$BASE"
}
trap cleanup EXIT
useradd -m -d "$BASE/model" -s /bin/bash "$MODEL"; useradd -m -d "$BASE/service" -s /bin/bash "$SERVICE"
chmod 700 "$BASE/model" "$BASE/service"
MUID="$(id -u "$MODEL")"
as() { local user="$1"; shift; runuser -u "$user" -- env -i HOME="$(getent passwd "$user" | cut -d: -f6)" PATH="$(dirname "$NODEBIN"):/usr/bin:/bin" ${RPC:+AFTERZERO_RPC_URL=$RPC} "$@"; }
cli() { local user="$1"; shift; as "$user" "$NODEBIN" "$APP/dist/index.js" "$@"; }
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; exit 1; }
# Poll observations, never assume a payment progressed because a sleep elapsed.
wait_for() {
  local description="$1" deadline=$((SECONDS + 240)); shift
  until "$@"; do
    [ "$SECONDS" -lt "$deadline" ] || fail "timed out: $description"
    [ -z "${SERVICEPID:-}" ] || kill -0 "$SERVICEPID" 2>/dev/null || fail "service exited: $description"
    kill -0 "$NODEPID" 2>/dev/null || fail "pretend node exited: $description"
    sleep 0.5
  done
  pass "$description"
}
node_is() { [ -s "$BASE/evidence.json" ] && "$NODEBIN" -e "const s=JSON.parse(require('fs').readFileSync(process.argv[1]));process.exit(($1)?0:1)" "$BASE/evidence.json"; }
status_is() {
  cli "$SERVICE" --own-wallet auto status "$CONFIG" > "$BASE/status.json" &&
    "$NODEBIN" -e "const s=JSON.parse(require('fs').readFileSync(process.argv[1]));process.exit(($1)?0:1)" "$BASE/status.json"
}

echo "== model installation and disposable wallet"
cli "$MODEL" --init >/dev/null
KEYDIR="$BASE/model/operator"; as "$MODEL" mkdir -m 700 "$KEYDIR"
as "$MODEL" sh -c "head -c 32 /dev/urandom > '$KEYDIR/key'; chmod 600 '$KEYDIR/key'"
cli "$MODEL" --own-wallet create "$KEYDIR/backup" --key-file "$KEYDIR/key" >/dev/null
cli "$MODEL" --own-wallet verify "$KEYDIR/backup" --key-file "$KEYDIR/key" >/dev/null
WALLET="$(cli "$MODEL" --own-wallet | "$NODEBIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log(v.address??v.wallet?.address)})')"
SVC="$BASE/service/private"; WIT="$BASE/service/witness-dir"
install -d -m 700 -o "$SERVICE" -g "$SERVICE" "$SVC" "$WIT"
install -m 600 -o "$SERVICE" -g "$SERVICE" "$BASE/model/.afterzero/own-wallet.key" "$SVC/wallet.sealed"
install -m 600 -o "$SERVICE" -g "$SERVICE" "$KEYDIR/key" "$SVC/operator.key"
rm -rf "$KEYDIR" "$BASE/model/.afterzero/own-wallet.key"
STATE="$BASE/model/.afterzero"
setfacl -m "u:$SERVICE:x" "$BASE/model"
setfacl -m "u:$SERVICE:rwx" "$STATE"; setfacl -d -m "u:$SERVICE:rw" "$STATE"
for f in "$STATE"/state.db*; do setfacl -m "u:$SERVICE:rw" "$f"; done
cat > "$BASE/config.json" <<JSON
{"version":1,"modelUid":$MUID,"protectedRoot":"$SVC/protected","witness":"$WIT/witness","stateDb":"$STATE/state.db","sealedWallet":"$SVC/wallet.sealed","keyFile":"$SVC/operator.key"}
JSON
install -m 600 -o "$SERVICE" -g "$SERVICE" "$BASE/config.json" "$SVC/config"; rm "$BASE/config.json"
CONFIG="$SVC/config"
AP1F_WALLET="$WALLET" AP1F_EVIDENCE="$BASE/evidence.json" AP1F_URL="$BASE/node.url" \
  "$NODEBIN" --import tsx "$REPO/scripts/debug/ap1f-node.ts" > "$BASE/node.out" 2> "$BASE/node.err" & NODEPID=$!
wait_for "separate lifelike loopback node started" test -s "$BASE/node.url"
RPC="$(cat "$BASE/node.url")"; export RPC
[[ "$RPC" == http://127.0.0.1:* ]] || fail "node is not loopback"
cli "$SERVICE" --own-wallet auto init "$CONFIG" >/dev/null
cli "$SERVICE" --own-wallet auto limits "$CONFIG" 5000 10000 20000 20000000000000000 20 >/dev/null
cli "$SERVICE" --own-wallet auto enable "$CONFIG" >/dev/null
PAYEE=0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359
bill() {
  as "$SERVICE" sh -c "umask 077; printf '%s' '{\"source\":\"reviewed-source\",\"externalRef\":\"$1\",\"groupRef\":\"$1\",\"job\":\"job\",\"to\":\"$PAYEE\",\"amountCents\":$2,\"category\":\"infrastructure\",\"purpose\":\"service\"}' > '$SVC/$1.json'"
  cli "$SERVICE" --own-wallet auto add "$CONFIG" "$SVC/$1.json" >/dev/null
}
# add is a canonical-source feed, not permission to release. Neither ordinary bill
# below receives approve/pay-now/once/sync, nor any enable after startup.
bill big 6000; bill first 2000; bill next 1000; bill cancelled 7000
start_run() {
  cli "$SERVICE" --own-wallet auto run "$CONFIG" > "$BASE/run-$1.out" 2>&1 & RUNPID=$!
  SERVICEPID=""
  wait_for "compiled run started as service user" find_service
}
find_service() {
  SERVICEPID="$(pgrep -u "$SERVICE" -f "$APP/dist/index.js --own-wallet auto run $CONFIG" || true)"
  [[ "$SERVICEPID" =~ ^[0-9]+$ ]]
}
second_writer_refused() {
  if cli "$SERVICE" --own-wallet auto once "$CONFIG" > /dev/null 2>&1; then fail "second writer displaced live service"; fi
  kill -0 "$SERVICEPID" || fail "first writer died"
  pass "live service never displaced by a second writer"
}
queue_answers() {
  local answer
  answer="$(cli "$SERVICE" --own-wallet auto approve "$CONFIG" 1 "$PAYEE" 6000)"
  printf '%s' "$answer" | "$NODEBIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);process.exit(v.action==="approve"&&typeof v.queued==="string"?0:1)})' || fail "approval was not queued"
  answer="$(cli "$SERVICE" --own-wallet auto cancel "$CONFIG" 4)"
  printf '%s' "$answer" | "$NODEBIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);process.exit(v.action==="cancel"&&typeof v.queued==="string"?0:1)})' || fail "cancellation was not queued"
  pass "exact approval and cancellation queued while service runs (no stop/enable)"
}
finish_proof() {
  wait_for "three final payments, cancelled bill, no pause or stall" status_is \
    's.releases.filter(r=>r.state==="confirmed").length===3 && s.bills.some(b=>b.id===4&&b.state==="cancelled") && s.automatic.enabled && !s.automatic.ownerStop && s.automatic.pauses.length===0 && s.stalled.length===0'
  wait_for "node saw exactly 20, 10, 60 once, unique nonces and refused repeats" node_is \
    's.repeats>0 && s.transactions.length===3 && new Set(s.transactions.map(t=>t.nonce)).size===3 && s.outgoing.map(t=>t.amountCents).join(",")==="2000,1000,6000" && s.transactions.every(t=>t.mined && t.to.toLowerCase()==="'${PAYEE,,}'")'
  second_writer_refused
  echo "== model cannot read or drive the service"
  for file in "$CONFIG" "$SVC/operator.key" "$SVC/wallet.sealed" "$SVC/protected/releaser.db" "$WIT/witness"; do
    if as "$MODEL" cat "$file" >/dev/null 2>&1; then fail "model read private service file"; fi
  done
  pass "model cannot read config, keys, protected history or witness"
  if as "$MODEL" sh -c "echo '{}' > '$SVC/protected/inbox/x.json'" 2>/dev/null; then fail "model wrote inbox"; fi
  pass "model cannot queue a bill"
  if cli "$MODEL" --own-wallet auto status "$CONFIG" >/dev/null 2>&1; then fail "model ran owner status"; fi
  if cli "$MODEL" --own-wallet auto stop "$CONFIG" >/dev/null 2>&1; then fail "model stopped service"; fi
  pass "model cannot run owner controls"
  local rows
  rows="$(as "$MODEL" "$NODEBIN" -e "const D=require('$APP/node_modules/better-sqlite3');const d=new D('$STATE/state.db',{readonly:true});console.log(JSON.stringify([d.prepare(\"SELECT count(*) c FROM wallet_payments WHERE outcome='confirmed'\").get().c,d.prepare(\"SELECT count(*) c FROM ledger_entries WHERE reference LIKE 'payment:%'\").get().c]));d.close()")"
  [ "$rows" = "[3,3]" ] || fail "model final payment/expense counts: $rows"
  pass "model records show three final payments and exactly three expenses"
  cli "$SERVICE" --own-wallet auto stop "$CONFIG" >/dev/null
  local deadline=$((SECONDS + 15))
  while kill -0 "$SERVICEPID" 2>/dev/null; do
    [ "$SECONDS" -lt "$deadline" ] || fail "owner stop did not end service"
    sleep 0.2
  done
  wait "$RUNPID" || fail "run ended with an error"
  pass "run exited cleanly only after owner's stop"
  echo "ALL CHECKS PASSED"
}
