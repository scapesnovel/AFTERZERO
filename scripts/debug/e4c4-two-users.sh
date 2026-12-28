#!/usr/bin/env bash
# E4c.4c compiled/two-user proof; root on disposable Linux only, never hosted CI.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(id -u) = 0 ]] || { echo "REFUSED: use root on disposable Linux; this creates two users." >&2; exit 1; }
for tool in useradd userdel runuser setfacl node python3; do
  command -v "$tool" >/dev/null || { echo "REFUSED: missing $tool; install Linux user tools, acl, Python 3 and Node." >&2; exit 1; }
done
for file in dist/index.js dist/economy/work/main.js; do
  [[ -f "$file" ]] || { echo "REFUSED: missing $file; run pnpm build first." >&2; exit 1; }
done
proof=$(mktemp /tmp/e4c4-proof.XXXXXX.mjs)
trap 'rm -f -- "$proof"' EXIT
cat > "$proof" <<'JS'
#!/usr/bin/env node
// Run only through e4c4-two-users.sh on a disposable Linux machine.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const repo = process.cwd(), sleep = ms => new Promise(done => setTimeout(done, ms));
const url = file => pathToFileURL(path.join(repo, file)).href;
const minute = at => new Date(at).toISOString().slice(0, 16) + "Z";
const prefix = `e4c4${process.pid}`, service = `${prefix}s`, model = `${prefix}m`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "e4c4-two-users-"));
const children = [], pids = new Set();
let source, ai, active;
const names = ["read_work", "find_work", "assess_work", "plan_work", "run_work", "prepare_delivery"];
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
async function waitFor(check, what, ms = 10000) {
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
async function start(f, name) {
  await recipe(f, name);
  const pid = +text(path.join(name === "main" ? f.modelHome : f.control, name === "main" ? "main.pid" : "work.pid")).trim();
  assert.ok(pid > 1); pids.add(pid); return pid;
}
const ad = {
  id: "private-id-canary", kind: "csv-cleanup", title: "PRIVATE-TITLE-CANARY",
  task: "Please tidy this one shop order file.", terms: "Pay once accepted.",
  input: "order_id,line_no,order_date,sku,description,units,unit_price_usd,region\r\nORD-000001,1,2024-02-01,PAD-108,Notebook,1,3.95,North\r\n",
  status: "open", currency: "USD", priceCents: 1, due: "open", rights: "clear", ai: "allowed",
  access: "ready", payout: "ready", reserved: true, upfrontCents: 0, depositCents: 0,
  feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0,
};
const answer = () => JSON.stringify({ choices: [{ message: { role: "assistant", content:
  '{"same_work":true,"other_duties":false,"paid_on_acceptance":true,"needs":[]}' }, finish_reason: "stop" }] });
const replySource = response => { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ requests: [ad], next: null })); };
const replyModel = response => { response.writeHead(200, { "content-type": "application/json" }); response.end(answer()); };

try {
  for (const name of [service, model]) sys("useradd", ["--no-create-home", "--user-group", "--shell", "/usr/sbin/nologin", name]);
  const svc = user(service), mod = user(model);
  fs.chmodSync(root, 0o711);
  source = await server((req, res) => { assert.equal(req.url, "/v1/requests"); active.sourceCalls++; replySource(res); });
  ai = await server((req, res) => {
    let body = ""; req.on("data", b => { body += b; });
    req.on("end", () => {
      const request = JSON.parse(body);
      if (request.model === "main-fixture") {
        assert.deepEqual(request.tools.slice(-6).map(t => t.function.name), names);
        active.mainCalls++;
        res.end(JSON.stringify({ usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
          choices: [{ message: { role: "assistant", content: "Local records only.", tool_calls: names.map((name, i) => ({
            id: `call-${i}`, type: "function", function: { name, arguments: JSON.stringify(
              name === "find_work" ? { source: "o0001" } : name === "assess_work" ? { ref: "r000001" } : {}) },
          })) } }] }));
      } else { assert.equal(request.model, "pretend:1b"); replyModel(res); }
    });
  });
  console.log(JSON.stringify({ node: process.version, commit: sys("git", ["rev-parse", "HEAD"]),
    realUsers: { service: svc, model: mod }, sources: "loopback only" }));
  async function fixture(name, corrected = true) {
    const dir = path.join(root, name), control = path.join(dir, "control"), agent = path.join(dir, "state");
    fs.mkdirSync(dir, { mode: 0o711 }); owned(control, svc); owned(agent, mod);
    const serviceHome = path.join(dir, "service-home"), modelHome = path.join(dir, "model-home");
    owned(serviceHome, svc); owned(modelHome, mod);
    const db = path.join(agent, "state.db"), config = path.join(control, "config.json"), limitsFile = path.join(control, "limits.json");
    const init = launch(mod, modelHome, [path.join(repo, "dist/index.js"), "--init"]);
    assert.equal((await init.gone).code, 0, init.err());
    fs.renameSync(path.join(modelHome, ".afterzero/state.db"), db);
    const profile = path.join(modelHome, ".afterzero/automaton.json");
    const saved = JSON.parse(text(profile)); saved.dbPath = db; saved.inferenceModel = "main-fixture"; saved.ollamaBaseUrl = ai.origin;
    fs.writeFileSync(profile, JSON.stringify(saved));
    const now = Date.now();
    const rules = {
      source: "o0001", protocol: "work-http-v1", origin: source.origin, termsSha256: "a".repeat(64),
      reviewed: minute(now - 86400000), validUntil: minute(now + 86400000), automatic: "allowed",
      reading: "free", everyMinutes: 15, pages: 1, newPerDay: 200, rights: "clear", ai: "allowed",
      access: "ready", payout: "verified", holdsMoney: "yes", upfrontCents: 0, depositCents: 0,
      feeBps: 0, feesCents: 0, minimumCents: 0, delayMinutes: 0, kinds: [{ kind: "csv-cleanup", skill: "cleanup" }],
      tasks: [], terms: [], maxMinutes: 60,
    };
    const limits = {
      version: 1, sources: [rules], window: { startMinuteUtc: (Math.floor(now / 60000) - 60 + 1440) % 1440, minutes: 480 },
      maxOutstanding: 24, minNetCents: 1, maxMemoryPercent: 89, maxDiskPercent: 89, minCashCents: 0,
      ceilings: { readingCents: 0, inferenceCents: 0, workCents: 0, upfrontCents: 0, depositCents: 0 },
      model: { origin: ai.origin, name: "pretend:1b" },
    };
    const place = { root: path.join(control, "registry"), witness: path.join(control, "witness"), modelUid: mod.uid };
    for (const [file, data] of [[config, { version: 1, ...place }], [limitsFile, limits]]) {
      fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 }); fs.chownSync(file, svc.uid, svc.gid);
    }
    const f = { dir, control, agent, db, config, limits: limitsFile, place, serviceHome, modelHome, sourceCalls: 0, mainCalls: 0 };
    active = f;
    if (corrected) await recipe(f, "permissions");
    else {
      // Exactly the one-sided defaults of AP1f, with no unrelated private files.
      sys("setfacl", ["-m", `u:${service}:rwx`, agent]);
      sys("setfacl", ["-d", "-m", `u:${service}:rw`, agent]);
      sys("setfacl", ["-m", `u:${service}:rw`, db]);
    }
    await recipe(f, "initialize"); return f;
  }
  for (const order of ["main-first", "work-first"]) {
    const f = await fixture(`ap1-${order}`, false);
    const first = await start(f, order === "main-first" ? "main" : "start");
    await waitFor(() => order === "main-first" ? text(path.join(f.modelHome, "main.log")).includes("Recorded local turn") :
      text(path.join(f.control, "work.log")).includes('"taken":[{"id":1'), `one-sided ACL ${order} first writer`);
    assert.equal(fs.statSync(f.db + "-wal").uid, order === "main-first" ? mod.uid : svc.uid);
    const second = await start(f, order === "main-first" ? "start" : "main");
    if (order === "main-first") {
      await waitFor(() => text(path.join(f.control, "work.log")).includes('"taken":[{"id":1'), "one-sided main-first service access");
      assert.ok(live(first) && live(second));
    } else {
      await waitFor(() => !live(second), "one-sided work-first main fails");
      assert.equal(f.mainCalls, 0, "model never reaches inference when WAL access fails");
    }
    await end(first); await end(second);
    console.log(`PASS AP1f service-only default ACL ${order}: ${order === "main-first" ? "both open" : "main refused (reproduced)"}`);
  }
  for (const order of ["main-first", "work-first"]) {
    const f = await fixture(order), mainLog = path.join(f.modelHome, "main.log"), workLog = path.join(f.control, "work.log");
    let mainPid, workPid;
    if (order === "main-first") {
      mainPid = await start(f, "main");
      await waitFor(() => text(mainLog).includes("Recorded local turn"), "main opened and recorded first turn");
      assert.equal(fs.statSync(f.db + "-wal").uid, mod.uid);
      workPid = await start(f, "start");
    } else {
      workPid = await start(f, "start");
      await waitFor(() => text(workLog).includes('"taken":[{"id":1'), "work opened and took first");
      assert.equal(fs.statSync(f.db + "-wal").uid, svc.uid);
      mainPid = await start(f, "main");
    }
    await waitFor(() => text(workLog).includes('"taken":[{"id":1'), "job taken without owner");
    // For main-first require another turn with the work program alive, not just an earlier one.
    await waitFor(() => (text(mainLog).match(/Recorded local turn/g) ?? []).length >= (order === "main-first" ? 2 : 1),
      "main turn while work is running", 75000);
    assert.ok(live(mainPid) && live(workPid), "both executables remain running");
    const inspected = await evaluate(mod, f.modelHome, `
      import { createDatabase } from ${JSON.stringify(url("dist/state/database.js"))};
      const db = createDatabase(${JSON.stringify(f.db)});
      const turns = db.raw.prepare("SELECT id FROM turns ORDER BY timestamp DESC").all();
      const calls = db.getToolCallsForTurn(turns[0].id);
      if (JSON.stringify(calls.map(c => c.name)) !== ${JSON.stringify(JSON.stringify(names))} || calls.some(c => c.error))
        throw Error("Expected persisted six-tool turn " + JSON.stringify(calls));
      console.log(JSON.stringify({ turns: turns.length, tools: calls.map(c => c.name) })); db.close();
    `);
    const denied = await evaluate(mod, f.modelHome, `
      import fs from "node:fs";
      const files = ${JSON.stringify([f.config, f.limits, path.join(f.place.root, "work.db"), path.join(f.place.root, "writer.lock.db"), f.place.witness])};
      for (const file of files) for (const action of [() => fs.readFileSync(file), () => fs.appendFileSync(file, "x"),
        () => fs.unlinkSync(file), () => fs.renameSync(file, file + ".moved")]) {
        let denied = false; try { action(); } catch (e) { if (e.code === "EACCES" || e.code === "EPERM") denied = true; else throw e; }
        if (!denied) throw Error("Protected file accessible");
      }
      console.log("20 protected read/write/delete/replace attempts denied");
    `);
    const second = launch(svc, f.serviceHome, [path.join(repo, "dist/economy/work/main.js"), "run", f.config, f.db]);
    assert.equal((await second.gone).code, 1); assert.match(second.err(), /^The program ended\./);
    assert.equal(second.out(), ""); assert.ok(live(workPid));
    await end(workPid, "SIGKILL");
    workPid = await start(f, "start");
    await waitFor(() => text(workLog).split("\n").filter(l => l.startsWith('{"at":')).length >= 2, "restart round");
    const lines = text(workLog).split("\n").filter(l => l.startsWith('{"at":')).map(l => JSON.parse(l));
    assert.equal(lines.flatMap(l => l.taken).length, 1, "restart never takes twice");
    const observed = await recipe(f, "observe"); assert.ok(observed.includes('"taken"'));
    const at = Date.now(); await recipe(f, "stop"); await waitFor(() => !live(workPid), "owner stopped work", 1500);
    const stopMs = Date.now() - at;
    assert.ok(stopMs <= 1000, `Owner stop exceeded one second: ${stopMs} ms`);
    assert.match(text(workLog), /"ended": "stopped"/);
    const status = JSON.parse(await recipe(f, "observe").then(s => s.slice(0, s.indexOf('\n{"at":'))));
    assert.equal(status.jobs.taken, 1);
    const output = text(workLog) + text(mainLog) + inspected + observed;
    for (const word of [ad.title, ad.id, ad.input, ad.terms, ad.task]) assert.ok(!output.includes(word), "no ad words in output");
    await end(mainPid);
    console.log(`PASS ${order}: compiled main turn ${inspected.trim()}; one autonomous cent job; ${denied.trim()}; second writer refused; SIGKILL/restart no duplicate; owner stop ${stopMs} ms`);
  }
  console.log("ALL CHECKS PASSED; synthetic only, nothing sent, delivered, paid or earned.");
} finally {
  for (const pid of pids) await end(pid, "SIGKILL");
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  for (const s of [source, ai]) if (s) { s.closeAllConnections(); s.close(); }
  for (const name of [model, service]) {
    // The wrapper reaps detached nohup children, including on failure.
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = spawnSync("userdel", [name], { encoding: "utf8" });
      if (result.status === 0 || result.status === 6) break;
      if (attempt === 99) throw new Error(`Could not remove temporary user ${name}: ${result.stderr}`);
      await sleep(10);
    }
  }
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
