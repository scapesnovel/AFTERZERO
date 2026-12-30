#!/usr/bin/env bash
# Compiled proof of the whole run from an order to its payment (O2), with the form, the work program and the model each under a Linux user of its own; root on disposable Linux only, never hosted CI.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(id -u) = 0 ]] || { echo "REFUSED: use root on disposable Linux; this creates three users." >&2; exit 1; }
for tool in useradd userdel runuser setfacl node python3; do
  command -v "$tool" >/dev/null || { echo "REFUSED: missing $tool; install Linux user tools, acl, Python 3 and Node." >&2; exit 1; }
done
for file in dist/index.js dist/economy/work/main.js dist/economy/work/form/main.js; do
  [[ -f "$file" ]] || { echo "REFUSED: missing $file; run pnpm build first." >&2; exit 1; }
done
proof=$(mktemp /tmp/o2-proof.XXXXXX.mjs)
trap 'rm -f -- "$proof"' EXIT
cat > "$proof" <<'JS'
#!/usr/bin/env node
// Run only through o2-three-users.sh on a disposable Linux machine.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const repo = process.cwd(), sleep = ms => new Promise(done => setTimeout(done, ms));
const url = file => pathToFileURL(path.join(repo, file)).href, minute = at => new Date(at).toISOString().slice(0, 16) + "Z";
const prefix = `o2${process.pid}`, service = `${prefix}s`, model = `${prefix}m`, customerSide = `${prefix}f`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "o2-three-users-")), children = [];
let node, ai, modelCalls = 0;
function sys(command, args) {
  const r = spawnSync(command, args, { encoding: "utf8" });
  assert.equal(r.status, 0, `${command}: ${r.stderr}`); return r.stdout.trim();
}
function user(name) { return { uid: +sys("id", ["-u", name]), gid: +sys("id", ["-g", name]) }; }
function owned(dir, owner, mode = 0o700) {
  fs.mkdirSync(dir, { recursive: true }); fs.chownSync(dir, owner.uid, owner.gid); fs.chmodSync(dir, mode);
}
function launch(owner, home, args) {
  const child = spawn(process.execPath, args, { cwd: repo, uid: owner.uid, gid: owner.gid,
    env: { PATH: process.env.PATH, HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let out = "", err = "";
  child.stdout.on("data", chunk => { out += chunk; }); child.stderr.on("data", chunk => { err += chunk; });
  const gone = new Promise(done => child.once("close", (code, signal) => done({ code, signal })));
  return { child, gone, out: () => out, err: () => err };
}
async function evaluate(owner, home, text) {
  const r = launch(owner, home, ["--input-type=module", "-e", text]), result = await r.gone;
  assert.equal(result.code, 0, r.err()); return r.out();
}
async function waitFor(check, what, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (check()) return; await sleep(10); }
  throw new Error(`Timed out: ${what}`);
}
async function server(callback) {
  const s = http.createServer(callback); await new Promise(done => s.listen(0, "127.0.0.1", done));
  s.origin = `http://127.0.0.1:${s.address().port}`; return s;
}
const guide = fs.readFileSync("DOCUMENTATION.md", "utf8");
async function recipe(f, name) {
  const match = guide.match(new RegExp("<!-- e4c4:" + name + " -->\\n```bash\\n([\\s\\S]*?)```"));
  assert.ok(match, `Missing guide recipe ${name}`);
  const functions = guide.match(/<!-- e4c4:functions -->\n```bash\n([\s\S]*?)```/)[1];
  // Async shell: the pretend HTTP servers must keep serving while controls run.
  const child = spawn("bash", ["-euo", "pipefail", "-c", functions + "\n" + match[1]], {
    cwd: repo, env: { PATH: process.env.PATH, APP: repo, NODE: process.execPath,
      SERVICE: service, MODEL: model, SERVICE_HOME: f.serviceHome, MODEL_HOME: f.modelHome,
      CONTROL: f.control, STATE: f.agent, DB: f.db, CONFIG: f.config, LIMITS: f.limits },
  });
  children.push(child); let out = "", err = "";
  child.stdout.on("data", b => { out += b; }); child.stderr.on("data", b => { err += b; });
  const code = await new Promise(done => child.once("close", done));
  assert.equal(code, 0, `Guide ${name}: ${err}`); return out;
}
const text = file => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
function live(pid) {
  try { return fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(" ")[2] !== "Z"; } catch { return false; }
}
async function end(pid, signal = "SIGTERM") {
  if (live(pid)) process.kill(pid, signal);
  await waitFor(() => !live(pid), `PID ended after ${signal}`);
}

const { shopInput } = await import(url("dist/economy/shop-orders.js")), { formRules } = await import(url("dist/economy/work/form/text.js"));
const OWNER = `0x${"1c".repeat(20)}`, PAYER = `0x${"a1".repeat(20)}`, USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", hex = n => `0x${BigInt(n).toString(16)}`, wide = n => `0x${BigInt(n).toString(16).padStart(64, "0")}`;
// The pretend chain: a block every two seconds, final after 20 minutes. `chain.now` is the minute that the programs of this moment live in.
const born = Date.now() - 86400000, chain = { now: 0, paid: [] }, head = () => Math.floor((Date.now() + chain.now * 60000 - born) / 2000), stamp = n => Math.floor(born / 1000) + n * 2;
const hash = n => wide(BigInt(n) + (1n << 200n)), log = ({ block, cents, tx }) => ({ address: USDC, topics: [TRANSFER, wide(PAYER), wide(OWNER)], data: wide(BigInt(cents) * 10000n), blockNumber: hex(block), transactionHash: tx, logIndex: "0x3", removed: false });
function chainSays(method, params) {
  if (method === "eth_chainId") return hex(8453);
  if (method === "eth_getBlockByNumber") { const n = params[0] === "finalized" ? head() - 600 : Number(params[0]); return { number: hex(n), hash: hash(n), timestamp: hex(stamp(n)) }; }
  if (method === "eth_getLogs") return chain.paid.filter(each => each.block >= Number(params[0].fromBlock) && each.block <= Number(params[0].toBlock)).map(log);
  const one = chain.paid.find(each => each.tx === params[0]); return one ? { transactionHash: one.tx, status: "0x1", blockNumber: hex(one.block), blockHash: hash(one.block), logs: [log(one)] } : null;
}
try {
  for (const name of [service, model, customerSide]) sys("useradd", ["--no-create-home", "--user-group", "--shell", "/usr/sbin/nologin", name]);
  const svc = user(service), mod = user(model), frm = user(customerSide); fs.chmodSync(root, 0o711);
  node = await server((req, res) => { let body = ""; req.on("data", part => { body += part; }); req.on("end", () => { const { id, method, params } = JSON.parse(body); res.end(JSON.stringify({ jsonrpc: "2.0", id, result: chainSays(method, params) })); }); });
  ai = await server((_req, res) => { modelCalls++; res.writeHead(500); res.end(); });
  console.log(JSON.stringify({ node: process.version, commit: sys("git", ["rev-parse", "HEAD"]), realUsers: { form: frm, service: svc, model: mod }, services: "loopback only" }));
  const free = async () => { const s = await server(() => {}), { port } = s.address(); await new Promise(done => s.close(done)); return port; };

  // Each place where the form or the work program can be killed between the order and the money.
  for (const kill of [null, "form:taken", "form:received", "form:found", "form:paid", "work:noted", "work:reply", "work:receipt"]) {
    const dir = path.join(root, (kill ?? "through").replace(":", "-")), control = path.join(dir, "control"), agent = path.join(dir, "state"), folder = path.join(dir, "form");
    fs.mkdirSync(dir, { mode: 0o711 }); owned(control, svc); owned(agent, mod); owned(folder, frm);
    const serviceHome = path.join(dir, "service-home"), modelHome = path.join(dir, "model-home"), formHome = path.join(dir, "form-home"); owned(serviceHome, svc); owned(modelHome, mod); owned(formHome, frm);
    const db = path.join(agent, "state.db"), config = path.join(control, "config.json"), limits = path.join(control, "limits.json"), ports = [await free(), await free()], customers = `http://127.0.0.1:${ports[0]}`, door = `http://127.0.0.1:${ports[1]}`;
    const init = launch(mod, modelHome, [path.join(repo, "dist/index.js"), "--init"]); assert.equal((await init.gone).code, 0, init.err()); fs.renameSync(path.join(modelHome, ".afterzero/state.db"), db);
    const now = Date.now(), place = { root: path.join(control, "registry"), witness: path.join(control, "witness"), modelUid: mod.uid };
    chain.paid = []; chain.now = 0;
    for (const [file, data] of [[config, { version: 1, ...place, income: { wallet: OWNER, node: node.origin } }], [limits, { version: 1, sources: [formRules("o0001", door, minute(now - 86400000), minute(now + 86400000))],
      window: { startMinuteUtc: (Math.floor(now / 60000) - 60 + 1440) % 1440, minutes: 480 }, maxOutstanding: 24, minNetCents: 1, maxMemoryPercent: 89, maxDiskPercent: 89, minCashCents: 0,
      ceilings: { readingCents: 0, inferenceCents: 0, workCents: 0, upfrontCents: 0, depositCents: 0 }, model: { origin: ai.origin, name: "pretend:1b" } }]]) { fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 }); fs.chownSync(file, svc.uid, svc.gid); }
    const f = { control, agent, db, config, limits, serviceHome, modelHome }; await recipe(f, "permissions"); await recipe(f, "initialize");

    // A package that was noted and did not leave is asked about first, found absent, and sent then.
    let form = null, killed = false; const sent = kill === "work:noted" ? ["sending", "absent", "sending", "delivered"] : ["sending", "delivered"];
    /** The compiled form at this minute, which looks for payments at once. It dies at `at`, once. */
    const openForm = async at => {
      const r = launch(frm, formHome, ["--input-type=module", "-e", `
        const now = Date.now; Date.now = () => now() + ${chain.now} * 60000;
        const { FormStore } = await import(${JSON.stringify(url("dist/economy/work/form/store.js"))}), at = ${JSON.stringify(at ?? null)}, end = () => process.kill(process.pid, "SIGKILL"), { add, receive, paid } = FormStore.prototype;
        FormStore.prototype.add = function (...all) { const said = add.apply(this, all); if (at === "form:taken") end(); return said; };
        FormStore.prototype.receive = function (...all) { const said = receive.apply(this, all); if (at === "form:received") end(); return said; };
        FormStore.prototype.paid = function (found, ...all) { if (found.length && at === "form:found") end(); const said = paid.call(this, found, ...all); if (found.length && at === "form:paid") end(); return said; };
        process.argv.splice(1, process.argv.length, "main", ${[folder, ports[0], ports[1], OWNER, node.origin].map(each => JSON.stringify(String(each))).join()}); await import(${JSON.stringify(url("dist/economy/work/form/main.js"))});`]);
      form = r; await waitFor(() => r.out().includes("practice") || r.child.signalCode || r.child.exitCode !== null, "the form"); if (!r.child.signalCode) assert.equal(r.child.exitCode, null, r.err());
    };
    const died = async () => { assert.equal((await form.gone).signal, "SIGKILL"); killed = true; await openForm(); };
    const restart = async at => { form.child.kill("SIGKILL"); await form.gone; await openForm(at); };
    /** One round of the compiled work program that sends. */
    const work = async at => {
      const r = launch(svc, serviceHome, ["--input-type=module", "-e", `
        const now = Date.now; Date.now = () => now() + ${chain.now} * 60000;
        const { WorkRegistry } = await import(${JSON.stringify(url("dist/economy/work/protected-store.js"))}), { GuardedOrigin } = await import(${JSON.stringify(url("dist/net/guarded-call.js"))}), at = ${JSON.stringify(at ?? null)};
        const end = step => { if (at === step) process.kill(process.pid, "SIGKILL"); }, { startSending, settleSending } = WorkRegistry.prototype, { call } = GuardedOrigin.prototype;
        WorkRegistry.prototype.startSending = function (...all) { const row = startSending.apply(this, all); end("work:noted"); return row; };
        WorkRegistry.prototype.settleSending = function (...all) { const row = settleSending.apply(this, all); end("work:receipt"); return row; };
        GuardedOrigin.prototype.call = async function (what, ...all) { const reply = await call.call(this, what, ...all); if (what.method === "POST") end("work:reply"); return reply; };
        process.argv.splice(1, process.argv.length, "main", "deliver-once", ${JSON.stringify(config)}, ${JSON.stringify(db)}); await import(${JSON.stringify(url("dist/economy/work/main.js"))});`]), result = await r.gone;
      if (at) { assert.equal(result.signal, "SIGKILL", r.err()); killed = true; } else assert.equal(result.code, 0, r.err());
      assert.ok(!(r.out() + r.err()).includes("KIKOI"));
    };
    const course = async () => JSON.parse(await evaluate(svc, serviceHome, `import { WorkRegistry } from ${JSON.stringify(url("dist/economy/work/protected-store.js"))}; const registry = WorkRegistry.view(${JSON.stringify(place)}); console.log(JSON.stringify(registry.sendings().map(each => each.state))); registry.close();`));

    const formKill = kill?.startsWith("form:") ? kill : undefined, page = randomBytes(32).toString("hex"), mine = `${customers}/o/${page}`, look = async () => (await fetch(mine)).text();
    await openForm(formKill === "form:taken" || formKill === "form:received" ? formKill : undefined); await sleep(300);
    const order = { page, payer: PAYER, cents: 487, agreed: true, input: shopInput("Order,Date,Code,Qty,Price\n#1,2026-03-11,KIKOI-1,2,9.50\n#1,2026-03-11,KIKOI-1,2,9.50\n", { delimiter: ",", dates: "unstated", decimal: "point", currency: null, columns: { order_id: "Order", order_date: "Date", sku: "Code", units: "Qty", unit_price: "Price" } }) };
    const press = () => fetch(`${customers}/order`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(order) });
    if (kill === "form:taken") { await assert.rejects(press()); await died(); assert.equal((await press()).status, 200, "the same press again finds the order"); } else assert.equal((await press()).status, 201);
    assert.match(await look(), /waiting for its turn/);
    chain.now = 1; await work(); chain.now = 17;
    await work(kill?.startsWith("work:") ? kill : undefined); if (kill === "form:received") await died();
    if (kill === "form:received" || kill?.startsWith("work:")) for (const at of [33, 49]) { chain.now = at; await work(); }
    assert.match(await look(), /Payment not seen yet/); assert.equal((await fetch(`${mine}/files.zip`)).status, 404); assert.deepEqual(await course(), sent);
    chain.now += 2; chain.paid.push({ block: head(), cents: 487, tx: wide(randomBytes(32).toString("hex").replace(/^/, "0x")) });
    chain.now += 10; await restart(); await sleep(300); assert.match(await look(), /Payment not seen yet/, "not final yet");
    chain.now += 20; await restart(kill === "form:found" || kill === "form:paid" ? kill : undefined); if (kill === "form:found" || kill === "form:paid") await died();
    let seen = ""; for (let i = 0; i < 100 && !seen.includes("Get the files"); i++) { await sleep(50); seen = await look(); } assert.match(seen, /Get the files/);
    const zip = path.join(dir, "files.zip"); fs.writeFileSync(zip, Buffer.from(await (await fetch(`${mine}/files.zip`)).arrayBuffer()));
    const cleaned = sys("python3", ["-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(z.read([n for n in z.namelist() if n.endswith('cleaned.csv')][0]).decode())", zip]); assert.equal(cleaned.split("KIKOI-1").length, 2, "one clean row, the repeat is out");
    for (let i = 0; i < 2; i++) { chain.now += 16; await work(); }
    assert.deepEqual(await course(), [...sent, "accepted", "paid"]); assert.equal(killed, kill !== null);
    // Neither the model's user nor the work program's reaches the form's folder, and the form's user reaches neither of theirs.
    const denied = (who, home, files) => evaluate(who, home, `import fs from "node:fs"; for (const file of ${JSON.stringify(files)}) for (const action of [() => fs.readdirSync(file), () => fs.readFileSync(file), () => fs.writeFileSync(file + ".x", "x")]) { let code; try { action(); } catch (error) { code = error.code; } if (code !== "EACCES") throw Error(file + ": " + code); }`);
    const formFiles = [path.join(folder, "form.db")], workFiles = [path.join(place.root, "work.db"), config]; await denied(mod, modelHome, [...formFiles, ...workFiles]); await denied(svc, serviceHome, formFiles); await denied(frm, formHome, [...workFiles, db]);
    form.child.kill("SIGTERM"); assert.equal((await form.gone).code, 0, form.err()); assert.equal(form.err(), "");
    console.log(`PASS ${kill ? `SIGKILL at "${kill}"` : "without a kill"}: one order, one package, one payment found by both sides, the files open once it is final; three users reach nothing of each other`);
  }
  assert.equal(modelCalls, 0); console.log("ALL O2 KILL/USER CHECKS PASSED; no model asked, pretend customers and money only, nothing live.");
} finally {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  for (const s of [node, ai]) if (s) { s.closeAllConnections(); s.close(); }
  for (const name of [model, service, customerSide]) for (let attempt = 0; attempt < 100; attempt++) { const { status } = spawnSync("userdel", [name]); if (status === 0 || status === 6) break; await sleep(10); }
  fs.rmSync(root, { recursive: true, force: true });
}
JS
# Reap nohup children on minimal containers whose PID 1 does not reap orphans.
# This does not supervise/restart the work program or alter the guide commands.
python3 - "$proof" <<'PYREAP'
import ctypes, os, subprocess, sys
if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
    raise OSError(ctypes.get_errno(), "Linux subreaper setup failed")
child = subprocess.Popen(["node", sys.argv[1]])
status = None
while True:
    try:
        pid, value = os.wait()
        if pid == child.pid:
            status = os.waitstatus_to_exitcode(value)
    except ChildProcessError:
        break
sys.exit(status if status is not None else 1)
PYREAP
