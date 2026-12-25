#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Purpose: AP1e proof (25.12.2026) that the compiled automatic-payment commands work with two real OS users:
#   a model identity that owns the public state database, and a service identity that owns the protected
#   history, witness, config and keys. The model must not read the service's files. Pretend node and
#   disposable keys only; it creates two throwaway local users and deletes them at the end.
# Introduced with the AP1e commit. Run as root on a disposable workbench, from the repo root, after
# `pnpm run build`:   bash scripts/debug/ap1e-two-users.sh
# Prints each step; prints no secret. Exit 0 only when every check passed.
# -----------------------------------------------------------------------------
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root on a disposable workbench"; exit 1; }
REPO="$(pwd)"; BASE="$(mktemp -d /tmp/ap1e.XXXXXX)"; chmod 755 "$BASE"
APP="$BASE/app"; mkdir -p "$APP"; cp -a "$REPO/dist" "$REPO/node_modules" "$REPO/package.json" "$APP/"; chmod -R o+rX "$APP"
NODEBIN="$(command -v node)"
MODEL=afzmodel$$; SERVICE=afzsvc$$
cleanup() { pkill -u "$SERVICE" 2>/dev/null || true; [ -n "${NODEPID:-}" ] && kill "$NODEPID" 2>/dev/null || true
  userdel -r "$MODEL" 2>/dev/null || true; userdel -r "$SERVICE" 2>/dev/null || true; rm -rf "$BASE"; }
trap cleanup EXIT
useradd -m -d "$BASE/model" -s /bin/bash "$MODEL"; useradd -m -d "$BASE/service" -s /bin/bash "$SERVICE"
chmod 700 "$BASE/model" "$BASE/service"
MUID="$(id -u "$MODEL")"
as() { local user="$1"; shift; runuser -u "$user" -- env -i HOME="$(getent passwd "$user" | cut -d: -f6)" PATH="$(dirname "$NODEBIN"):/usr/bin:/bin" ${RPC:+AFTERZERO_RPC_URL=$RPC} "$@"; }
cli() { local user="$1"; shift; as "$user" "$NODEBIN" "$APP/dist/index.js" "$@"; }
pass() { echo "PASS $*"; }
# A tick that finds the chain view mid-update (the pretend node mines every 500 ms) signs nothing and the
# next tick tries again, exactly as the service does; allow a few ticks.
tick() { local out=""; for _ in 1 2 3 4 5; do out="$(cli "$SERVICE" --own-wallet auto once "$CONFIG")"
  echo "$out" | grep -q '"dispatched":1' && { echo "$out"; return 0; }; sleep 1; done; echo "$out"; }
fail() { echo "FAIL $*"; exit 1; }

echo "== model identity: local installation and wallet record"
cli "$MODEL" --init >/dev/null
KEYDIR="$BASE/model/operator"; as "$MODEL" mkdir -m 700 "$KEYDIR"
as "$MODEL" sh -c "head -c 32 /dev/urandom > '$KEYDIR/key'; chmod 600 '$KEYDIR/key'"
cli "$MODEL" --own-wallet create "$KEYDIR/backup" --key-file "$KEYDIR/key" >/dev/null
cli "$MODEL" --own-wallet verify "$KEYDIR/backup" --key-file "$KEYDIR/key" >/dev/null
WALLET="$(cli "$MODEL" --own-wallet | "$NODEBIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log(v.address??v.wallet?.address)})')"
echo "wallet $WALLET"

echo "== hand the signing material to the service identity only (the model keeps none)"
SVC="$BASE/service/private"; WIT="$BASE/service/witness-dir"
install -d -m 700 -o "$SERVICE" -g "$SERVICE" "$SVC" "$WIT"
install -m 600 -o "$SERVICE" -g "$SERVICE" "$BASE/model/.afterzero/own-wallet.key" "$SVC/wallet.sealed"
install -m 600 -o "$SERVICE" -g "$SERVICE" "$KEYDIR/key" "$SVC/operator.key"
rm -rf "$KEYDIR" "$BASE/model/.afterzero/own-wallet.key"

echo "== narrowly scoped access for the service to the model's public state database"
STATE="$BASE/model/.afterzero"
setfacl -m "u:$SERVICE:x" "$BASE/model"
setfacl -m "u:$SERVICE:rwx" "$STATE"; setfacl -d -m "u:$SERVICE:rw" "$STATE"
for f in "$STATE"/state.db*; do setfacl -m "u:$SERVICE:rw" "$f"; done
cat > "$BASE/config.json" <<JSON
{"version":1,"modelUid":$MUID,"protectedRoot":"$SVC/protected","witness":"$WIT/witness","stateDb":"$STATE/state.db","sealedWallet":"$SVC/wallet.sealed","keyFile":"$SVC/operator.key"}
JSON
install -m 600 -o "$SERVICE" -g "$SERVICE" "$BASE/config.json" "$SVC/config"; rm "$BASE/config.json"
CONFIG="$SVC/config"

echo "== pretend node"
AP1E_WALLET="$WALLET" "$NODEBIN" --import tsx "$REPO/scripts/debug/ap1e-node.ts" > "$BASE/node.url" & NODEPID=$!
for _ in $(seq 50); do [ -s "$BASE/node.url" ] && break; sleep 0.2; done
RPC="$(cat "$BASE/node.url")"; export RPC

echo "== service identity: init, limits, enable, queue two bills"
cli "$SERVICE" --own-wallet auto init "$CONFIG" >/dev/null && pass "init as the service identity"
cli "$SERVICE" --own-wallet auto limits "$CONFIG" 5000 10000 20000 20000000000000000 20 >/dev/null
cli "$SERVICE" --own-wallet auto enable "$CONFIG" >/dev/null
PAYEE=0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359
bill() { as "$SERVICE" sh -c "umask 077; printf '%s' '{\"source\":\"reviewed-source\",\"externalRef\":\"$1\",\"groupRef\":\"$1\",\"job\":\"job\",\"to\":\"$PAYEE\",\"amountCents\":$2,\"category\":\"infrastructure\",\"purpose\":\"service\"}' > '$SVC/$1.json'"
  cli "$SERVICE" --own-wallet auto add "$CONFIG" "$SVC/$1.json" >/dev/null; }
bill big 6000; bill small 2000

echo "== one tick pays the small bill and holds the big one"
ONCE="$(tick)"
echo "$ONCE" | grep -q '"dispatched":1' && pass "a tick dispatched exactly one" || fail "once: $ONCE"
STATUS="$(cli "$SERVICE" --own-wallet auto status "$CONFIG")"
echo "$STATUS" | grep -q '"hold":"above-payment-limit"' && pass "big bill held for the owner" || fail "status: $STATUS"

echo "== the service runs; status is read while it holds the writer lock; owner approves; owner stops"
cli "$SERVICE" --own-wallet auto run "$CONFIG" > "$BASE/run.out" 2>&1 & RUNPID=$!
sleep 2
cli "$SERVICE" --own-wallet auto status "$CONFIG" | grep -q '"bills"' && pass "status read while the service runs"
if cli "$SERVICE" --own-wallet auto approve "$CONFIG" 1 "$PAYEE" 6000 >/dev/null 2>&1; then fail "a second writer was allowed"; else pass "writes refused while the service holds the lock"; fi
cli "$SERVICE" --own-wallet auto stop "$CONFIG" >/dev/null
for _ in $(seq 150); do kill -0 "$RUNPID" 2>/dev/null || break; sleep 0.2; done
kill -0 "$RUNPID" 2>/dev/null && fail "run did not end on the owner's stop" || pass "run ended on the owner's stop"
cli "$SERVICE" --own-wallet auto approve "$CONFIG" 1 "$PAYEE" 6000 >/dev/null && pass "owner approved exactly the big bill"
cli "$SERVICE" --own-wallet auto enable "$CONFIG" >/dev/null
sleep 2
ONCE="$(tick)"
echo "$ONCE" | grep -q '"dispatched":1' && pass "approved bill dispatched" || fail "once after approval: $ONCE"
sleep 2; cli "$SERVICE" --own-wallet auto sync "$CONFIG" >/dev/null
STATUS="$(cli "$SERVICE" --own-wallet auto status "$CONFIG")"
[ "$(echo "$STATUS" | grep -o '"state":"confirmed"' | wc -l)" -ge 2 ] && pass "both payments final and confirmed" || fail "status: $STATUS"

echo "== the model identity cannot read or drive the service"
for f in "$CONFIG" "$SVC/operator.key" "$SVC/wallet.sealed" "$SVC/protected/releaser.db" "$WIT/witness"; do
  if as "$MODEL" cat "$f" >/dev/null 2>&1; then fail "model read $f"; fi
done; pass "model cannot read config, keys, protected history or witness"
if as "$MODEL" sh -c "echo '{}' > '$SVC/protected/inbox/x.json'" 2>/dev/null; then fail "model wrote into the inbox"; else pass "model cannot queue a bill"; fi
if cli "$MODEL" --own-wallet auto status "$CONFIG" >/dev/null 2>&1; then fail "model ran owner status"; else pass "model cannot run owner controls"; fi
ROWS="$(as "$MODEL" "$NODEBIN" -e "const D=require('$APP/node_modules/better-sqlite3');const d=new D('$STATE/state.db',{readonly:true});console.log(JSON.stringify([d.prepare(\"SELECT count(*) c FROM wallet_payments WHERE outcome='confirmed'\").get().c,d.prepare(\"SELECT count(*) c FROM ledger_entries WHERE reference LIKE 'payment:%'\").get().c]))")"
[ "$ROWS" = "[2,2]" ] && pass "model's own records show both final payments and their two expenses, once" || fail "model view: $ROWS"
echo "ALL CHECKS PASSED"
