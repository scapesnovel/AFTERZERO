#!/usr/bin/env bash
# AC1d local Linux proof only: requires disposable root administration and a prior pnpm build.
# Not part of pnpm test/hosted CI: never change workflow privileges to run this.
# Two newly created, unprivileged OS identities; no real account/provider/key/funds.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $(id -u) != 0 ]]; then
  echo "REFUSED: run on a disposable Linux worker as root; user creation is required." >&2; exit 1
fi
for tool in useradd userdel runuser node; do
  command -v "$tool" >/dev/null || { echo "REFUSED: install the required local OS tool: $tool" >&2; exit 1; }
done
[[ -f dist/accounts/store.js && -f dist/index.js ]] || { echo "REFUSED: run pnpm build first." >&2; exit 1; }
node_bin=$(command -v node)
service="ac1dsvc$$"; model="ac1dmodel$$"; root=$(mktemp -d /tmp/ac1d-two-users.XXXXXX)
created_service=0; created_model=0
cleanup() {
  rm -rf -- "$root"
  if [[ $created_model == 1 ]]; then userdel "$model" >/dev/null 2>&1 || true; fi
  if [[ $created_service == 1 ]]; then userdel "$service" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
useradd --no-create-home --user-group --shell /usr/sbin/nologin "$service"; created_service=1
useradd --no-create-home --user-group --shell /usr/sbin/nologin "$model"; created_model=1
chmod 711 "$root"
mkdir -m700 "$root/service-home" "$root/model-home" "$root/control"
chown "$service:$service" "$root/service-home" "$root/control"
chown "$model:$model" "$root/model-home"
model_uid=$(id -u "$model")
as_service() { runuser -u "$service" -- env HOME="$root/service-home" "$@"; }
as_model() { runuser -u "$model" -- env HOME="$root/model-home" "$@"; }
# Positive controls use the actual compiled owner command and vault, under the service UID.
as_service "$node_bin" --input-type=module - "$root/control" "$model_uid" <<'JS'
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
const [root, uid] = process.argv.slice(2);
const write = (name, value) => fs.writeFileSync(path.join(root, name), JSON.stringify(value), { mode: 0o600 });
fs.writeFileSync(path.join(root, "key"), randomBytes(32), { mode: 0o600 });
write("config.json", { version: 1, modelUid: Number(uid), accountsRoot: path.join(root, "registry"),
  witness: path.join(root, "witness"), vault: path.join(root, "vault"), keyFile: path.join(root, "key") });
write("scope.json", { version: 1, maxPerDay: 1, services: [] });
JS
as_service "$node_bin" dist/index.js --accounts init "$root/control/config.json" >/dev/null
as_service "$node_bin" dist/index.js --accounts scope "$root/control/config.json" "$root/control/scope.json" >/dev/null
as_service "$node_bin" --input-type=module - "$root/control" <<'JS'
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { AccountVault } from "./dist/accounts/secrets.js";
import { requestAccount } from "./dist/accounts/store.js";
const root = process.argv[2], vault = new AccountVault(path.join(root, "vault"), path.join(root, "key"));
const secret = Buffer.from("disposable-local-vault-proof");
try { vault.put(randomUUID(), "password", secret); } finally { secret.fill(0); vault.close(); }
const paths = ["registry/accounts.db", "key", "scope.json", "config.json", "witness"];
for (const name of paths) { const fd = fs.openSync(path.join(root, name), "r"); fs.closeSync(fd); }
const sealed = fs.readdirSync(path.join(root, "vault")).find(name => name.endsWith(".sealed"));
if (!sealed) throw new Error("Missing positive vault control");
fs.closeSync(fs.openSync(path.join(root, "vault", sealed), "r"));
requestAccount(path.join(root, "registry"), { version: 1, key: "local-proof", service: "pretend",
  origin: "http://127.0.0.1:9", purpose: "work", job: "job", category: "ordinary",
  automation: "permitted", termsSha256: "a".repeat(64), costCents: 0, verification: [] });
JS
echo "PASS service identity: compiled init/scope, registry/vault/key/scope/config/witness reads and inbox write"
deny_read() {
  local label=$1 file=$2
  if as_model sh -c 'cat "$1" >/dev/null 2>&1' sh "$file" 2>/dev/null; then
    echo "FAIL model read: $label" >&2; exit 1
  fi
  echo "PASS model denied read: $label"
}
deny_read registry "$root/control/registry/accounts.db"
deny_read key "$root/control/key"
deny_read scope "$root/control/scope.json"
deny_read config "$root/control/config.json"
deny_read witness "$root/control/witness"
sealed=$(find "$root/control/vault" -maxdepth 1 -name '*.sealed' -print -quit)
[[ -n $sealed ]] || { echo "FAIL missing sealed positive fixture" >&2; exit 1; }
deny_read vault "$sealed"
if as_model sh -c 'ls "$1" >/dev/null 2>&1' sh "$root/control/vault" 2>/dev/null; then
  echo "FAIL model listed vault" >&2; exit 1
fi
echo "PASS model denied vault listing"
if as_model sh -c ': > "$1"' sh "$root/control/registry/inbox/model-write.json" 2>/dev/null; then
  echo "FAIL model wrote inbox" >&2; exit 1
fi
echo "PASS model denied inbox write"
for name in key scope.json config.json witness registry/accounts.db; do
  if as_model sh -c ': >> "$1"' sh "$root/control/$name" 2>/dev/null; then
    echo "FAIL model modified protected file" >&2; exit 1
  fi
done
echo "PASS model denied protected file writes"
echo "PASS two distinct real unprivileged OS users; disposable local run only, not a hosted CI result"
