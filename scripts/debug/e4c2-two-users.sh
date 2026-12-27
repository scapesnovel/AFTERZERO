#!/usr/bin/env bash
# E4c.2 local Linux proof only: needs root on a disposable machine and a prior pnpm build.
# Not part of pnpm test or hosted CI: never change workflow privileges to run this.
# Two new unprivileged users: the service keeps the owner's limits, the model's user tries to get at them.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ $(id -u) != 0 ]]; then echo "REFUSED: run on a disposable Linux machine as root; it creates two users." >&2; exit 1; fi
for tool in useradd userdel runuser node; do command -v "$tool" >/dev/null || { echo "REFUSED: missing $tool" >&2; exit 1; }; done
[[ -f dist/economy/work/owner.js ]] || { echo "REFUSED: run pnpm build first." >&2; exit 1; }
node_bin=$(command -v node); service="e4c2svc$$"; model="e4c2model$$"; root=$(mktemp -d /tmp/e4c2-two-users.XXXXXX)
cleanup() {
  rm -rf -- "$root"
  userdel "$model" >/dev/null 2>&1 || true
  userdel "$service" >/dev/null 2>&1 || true
}
trap cleanup EXIT
for user in "$service" "$model"; do useradd --no-create-home --user-group --shell /usr/sbin/nologin "$user"; done
chmod 711 "$root"
mkdir -m700 "$root/service-home" "$root/model-home" "$root/control"
chown "$service:$service" "$root/service-home" "$root/control"
chown "$model:$model" "$root/model-home"
as_service() { runuser -u "$service" -- env HOME="$root/service-home" "$@"; }
as_model() { runuser -u "$model" -- env HOME="$root/model-home" "$@"; }

as_service "$node_bin" --input-type=module - "$root/control" "$(id -u "$model")" <<'JS'
import fs from "node:fs";
import path from "node:path";
import { parseWorkCommand, runWorkCommand } from "./dist/economy/work/owner.js";
import { WorkRegistry } from "./dist/economy/work/protected-store.js";
const [root, uid] = process.argv.slice(2), now = Date.now(), minute = at => new Date(at).toISOString().slice(0, 16) + "Z";
const place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: Number(uid) };
const put = (name, value) => { fs.writeFileSync(path.join(root, name), JSON.stringify(value), { mode: 0o600 }); return path.join(root, name); };
const config = put("config.json", { version: 1, ...place });
const limits = put("limits.json", { version: 1, sources: [{ source: "o0001", protocol: "work-http-v1", origin: "http://127.0.0.1:9101", termsSha256: "a".repeat(64),
  reviewed: minute(now - 86_400_000), validUntil: minute(now + 86_400_000), automatic: "allowed", reading: "free", everyMinutes: 15, pages: 1, newPerDay: 1, rights: "clear", ai: "allowed",
  access: "ready", payout: "verified", holdsMoney: "yes", upfrontCents: 0, depositCents: 0, feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0, kinds: [], tasks: [], terms: [], maxMinutes: 60 }],
  window: { startMinuteUtc: (Math.floor(now / 60_000) - 60 + 1_440) % 1_440, minutes: 480 }, maxOutstanding: 24, minNetCents: 1, maxMemoryPercent: 80, maxDiskPercent: 80, minCashCents: 0,
  ceilings: { readingCents: 0, inferenceCents: 0, workCents: 0, upfrontCents: 0, depositCents: 0 }, model: { origin: "http://127.0.0.1:9102", name: "pretend:1b" } });
for (const rest of [["init", config], ["limits", config, limits], ["enable", config]]) await runWorkCommand(parseWorkCommand(rest));
const registry = WorkRegistry.open(place);
const answer = registry.take([{ ref: "r000001", revision: 1, source: "o0001", minutes: 20, netCents: 1, costCents: 0, dueMs: null, special: [], basisSha256: "b".repeat(64) }]);
registry.close();
if (answer.taken?.length !== 1) throw new Error("The service could not take a job.");
for (const name of ["registry/work.db", "registry/writer.lock.db", "witness", "config.json", "limits.json"]) fs.readFileSync(path.join(root, name));
console.log("PASS service user: init, limits, enable, one job taken for one cent, and it reads all of its files");
JS
state() { as_service sh -c 'cd "$1" && find . -type f ! -name "*-shm" ! -name "*-wal" -exec sha256sum {} + | sort -k2' sh "$root/control"; }
before=$(state)

as_model "$node_bin" --input-type=module - "$root/control" "$(id -u "$service")" "$(id -u "$model")" <<'JS'
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseWorkCommand, runWorkCommand } from "./dist/economy/work/owner.js";
import { requestWorkStop, WorkRegistry } from "./dist/economy/work/protected-store.js";
const [root, service, own] = process.argv.slice(2), home = os.userInfo().uid === Number(own) ? process.env.HOME : process.exit(1);
const place = { root: path.join(root, "registry"), witness: path.join(root, "witness"), modelUid: Number(own) }, inside = path.join(place.root, "work.db");
const mine = path.join(home, "config.json"); fs.writeFileSync(mine, JSON.stringify({ version: 1, ...place, modelUid: Number(service) }), { mode: 0o600 });
const files = ["registry/work.db", "registry/writer.lock.db", "witness", "config.json", "limits.json"].map(name => path.join(root, name));
const tries = {
  "list the folders": () => { for (const dir of [root, place.root]) fs.readdirSync(dir); },
  ...Object.fromEntries(files.map(file => [`read ${path.basename(file)}`, () => fs.readFileSync(file)])),
  ...Object.fromEntries(files.map(file => [`write ${path.basename(file)}`, () => fs.appendFileSync(file, "x")])),
  ...Object.fromEntries(files.map(file => [`delete ${path.basename(file)}`, () => fs.unlinkSync(file)])),
  "open the folder to others": () => fs.chmodSync(place.root, 0o777), "move the registry away": () => fs.renameSync(place.root, path.join(home, "registry")),
  "move the whole folder away": () => fs.renameSync(root, path.join(home, "control")), "link the registry": () => fs.linkSync(inside, path.join(home, "work.db")),
  "put a file into it": () => fs.writeFileSync(path.join(place.root, "new"), "x"), "ask for a stop": () => requestWorkStop(place),
  "open it with the program": () => WorkRegistry.open({ ...place, modelUid: Number(service) }), "look with the program": () => WorkRegistry.view({ ...place, modelUid: Number(service) }),
  "look through a link of its own": () => { fs.symlinkSync(root, path.join(home, "link")); WorkRegistry.view({ root: path.join(home, "link", "registry"), witness: path.join(home, "link", "witness"), modelUid: Number(service) }); },
  "enable with the owner's config": () => runWorkCommand(parseWorkCommand(["enable", path.join(root, "config.json")])), "enable with its own config": () => runWorkCommand(parseWorkCommand(["enable", mine])),
  "set limits with its own config": () => runWorkCommand(parseWorkCommand(["limits", mine, mine])),
};
for (const [what, work] of Object.entries(tries)) {
  let done = true;
  try { await work(); } catch { done = false; }
  if (done) { console.error(`FAIL the model's user could: ${what}`); process.exit(1); }
}
console.log(`PASS model's user: all ${Object.keys(tries).length} attempts denied`);
JS
[[ "$before" == "$(state)" ]] || { echo "FAIL a protected file changed" >&2; exit 1; }
echo "PASS not one byte changed"
echo "PASS two real unprivileged users on a disposable machine; not a hosted result"
