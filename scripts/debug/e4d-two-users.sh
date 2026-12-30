#!/usr/bin/env bash
# Compiled two-user proof of doing jobs (E4d), of packing, looking again and deleting (E4e), and of sending with what the model sees of it (E4f); root on disposable Linux only, never hosted CI.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(id -u) = 0 ]] || { echo "REFUSED: use root on disposable Linux; this creates two users." >&2; exit 1; }
for tool in useradd userdel runuser setfacl node python3; do
  command -v "$tool" >/dev/null || { echo "REFUSED: missing $tool; install Linux user tools, acl, Python 3 and Node." >&2; exit 1; }
done
for file in dist/index.js dist/economy/work/main.js; do
  [[ -f "$file" ]] || { echo "REFUSED: missing $file; run pnpm build first." >&2; exit 1; }
done
proof=$(mktemp /tmp/e4d-proof.XXXXXX.mjs)
trap 'rm -f -- "$proof"' EXIT
cat > "$proof" <<'JS'
#!/usr/bin/env node
// Run only through e4c4-two-users.sh on a disposable Linux machine.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
const repo = process.cwd(), sleep = ms => new Promise(done => setTimeout(done, ms));
const url = file => pathToFileURL(path.join(repo, file)).href;
const minute = at => new Date(at).toISOString().slice(0, 16) + "Z";
const prefix = `e4d${process.pid}`, service = `${prefix}s`, model = `${prefix}m`;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "e4d-two-users-"));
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
const replySource = response => { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ requests: active.ads ?? [ad], next: null })); };
// The way back of the pretend source. It keeps books of its own: every package that came, and the first one under each key.
const takePackage = (req, res) => {
  const say = body => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(body)); }, { box } = active, parts = [];
  if (req.method === "GET") return say({ deliveries: (new URL(req.url, "http://source").searchParams.get("keys")?.split(",") ?? []).map(key => box.kept.get(key) ?? { key, state: "unknown" }) });
  req.on("data", part => { parts.push(part); }); req.on("end", () => {
    const archive = Buffer.concat(parts), key = req.headers["idempotency-key"], request = decodeURIComponent(req.headers["work-request"]); box.posts.push(key);
    if (!box.kept.has(key)) box.kept.set(key, { key, state: "received", answer: null, payment: null, receipt: { id: `receipt-${box.kept.size + 1}`, request, sha256: createHash("sha256").update(archive).digest("hex"), bytes: archive.length, at: minute(Date.now()), payer: null, cents: null } });
    say(box.kept.get(key));
  });
};
const replyModel = response => { response.writeHead(200, { "content-type": "application/json" }); response.end(answer()); };

try {
  for (const name of [service, model]) sys("useradd", ["--no-create-home", "--user-group", "--shell", "/usr/sbin/nologin", name]);
  const svc = user(service), mod = user(model);
  fs.chmodSync(root, 0o711);
  source = await server((req, res) => { if (req.url.startsWith("/v1/deliveries")) return takePackage(req, res); assert.equal(req.url, "/v1/requests"); active.sourceCalls++; replySource(res); });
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
    const f = { dir, control, agent, db, config, limits: limitsFile, place, serviceHome, modelHome, sourceCalls: 0, mainCalls: 0, box: { kept: new Map(), posts: [] } };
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


  {
    const f = await fixture("execute-mode");
    const realMode = launch(svc, f.serviceHome, [path.join(repo,"dist/economy/work/main.js"),"execute-once",f.config,f.db]);
    assert.equal((await realMode.gone).code,0,realMode.err());
    const line = realMode.out().split("\n").find(text=>text.startsWith('{"at":'));
    assert.ok(line,"execute-once printed a coded line");
    assert.equal(JSON.parse(line).execution.verified,1);
    const again = launch(svc,f.serviceHome,[path.join(repo,"dist/economy/work/main.js"),"execute-once",f.config,f.db]);
    assert.equal((await again.gone).code,0,again.err());
    assert.equal(JSON.parse(again.out().split("\n").find(text=>text.startsWith('{"at":'))).execution.started,0);
    console.log("PASS actual compiled execute-once mode: one verified result; second round starts no work");
    // E4e: packed in that round, looked at again a quarter of an hour later, held when its ad changes, deleted 30 days on.
    assert.deepEqual(JSON.parse(line).delivery, { packed: 1, clear: 0, withdrawn: 0, waits: {} });
    const later = async minutes => {
      const clock = `data:text/javascript,const now=Date.now;Date.now=()=>now()+${minutes}*60000`;
      const run = launch(svc, f.serviceHome, ["--import", clock, path.join(repo, "dist/economy/work/main.js"), "execute-once", f.config, f.db]);
      assert.equal((await run.gone).code, 0, run.err()); const said = run.out().split("\n").find(text => text.startsWith('{"at":'));
      for (const secret of [ad.input, ad.title, ad.id, ad.task, ad.terms, "Notebook"]) assert.ok(!(run.out() + run.err()).includes(secret));
      return JSON.parse(said).delivery;
    };
    const calls = f.sourceCalls;
    assert.deepEqual(await later(16), { packed: 0, clear: 1, withdrawn: 0, waits: {} }); assert.equal(f.sourceCalls, calls + 1);
    f.ads = [{ ...ad, status: "closed" }]; assert.deepEqual(await later(32), { packed: 0, clear: 0, withdrawn: 0, waits: { closed: 1 } });
    f.ads = [ad]; assert.deepEqual(await later(48), { packed: 0, clear: 1, withdrawn: 0, waits: {} });
    const bytes = () => ["work.db", "work.db-wal"].map(name => path.join(f.place.root, name)).filter(fs.existsSync).some(file => fs.readFileSync(file).includes("Notebook"));
    assert.ok(bytes(), "the result is still there"); f.ads = [];
    const gone = await later(31 * 1440); assert.equal(gone.withdrawn, 1); assert.ok(!bytes(), "nothing of the customer's is left");
    console.log("PASS E4e in the compiled program: packed, clear at the next look, held while the ad is closed, clear again, deleted after 30 days with no text left; no more reads than permitted, no ad word printed");
  }

  {
    const f = await fixture("real-sigterm");
    f.ads = [1,2,3,4].map(n => ({ ...ad, id:`stop-${n}`, title:`Stop fixture ${n}`, task:`Tidy orders ${n}`,
      input: ad.input.replace("ORD-000001",`ORD-${String(n).padStart(6,"0")}`) }));
    const running = launch(svc,f.serviceHome,[path.join(repo,"dist/economy/work/main.js"),"execute",f.config,f.db]);
    const { createRequire } = await import("node:module");
    const Sqlite = createRequire(import.meta.url)(path.join(repo,"node_modules/better-sqlite3"));
    let watched, processing;
    await waitFor(() => {
      const kids = text(`/proc/${running.child.pid}/task/${running.child.pid}/children`).trim().split(/\s+/).filter(Boolean).map(Number);
      if(!kids.length) return false;
      try {
        watched ??= new Sqlite(path.join(f.place.root,"work.db"),{readonly:true,fileMustExist:true});
        const row=watched.prepare("SELECT state FROM executions ORDER BY sequence DESC LIMIT 1").get();
        if(row?.state!=="running") return false;
        process.kill(kids[0],"SIGSTOP"); processing=kids[0]; return true;
      } catch(e) { if(e.code==="ESRCH"||e.code==="SQLITE_BUSY") return false; throw e; }
    },"first claimed producer child",20000);
    process.kill(running.child.pid,"SIGTERM"); // The signal is queued while spawnSync waits for its stopped child.
    await sleep(20); process.kill(processing,"SIGCONT");
    await running.gone;
    const rows=watched.prepare("SELECT state,reason,payload FROM executions ORDER BY sequence").all(); watched.close();
    assert.equal(rows.filter(row=>row.state==="running").length,1,"no later job starts");
    assert.equal(rows.filter(row=>row.state==="verified").length,0,"no verification after signal");
    assert.equal(rows.at(-1).state,"interrupted"); assert.equal(rows.at(-1).reason,"stopped");
    assert.ok(rows.every(row=>row.payload===null));
    console.log("PASS actual compiled execute + SIGTERM during first child of four accepted jobs: one start, interrupted, no verified result or later child");
  }
  for (const boundary of ["before-claim", "after-claim", "after-result", "after-publication"]) {
    const f = await fixture(boundary);
    const marker = `BOUNDARY:${boundary}`;
    const code = `
      import { createDatabase } from ${JSON.stringify(url("dist/state/database.js"))};
      import { WorkRegistry } from ${JSON.stringify(url("dist/economy/work/protected-store.js"))};
      import { executeRound } from ${JSON.stringify(url("dist/economy/work/execute.js"))};
      const halt = () => { process.stdout.write(${JSON.stringify(marker)} + "\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20000); };
      const kind = ${JSON.stringify(boundary)};
      const originalClaim = WorkRegistry.prototype.claimExecution;
      WorkRegistry.prototype.claimExecution = function (...args) {
        if (kind === "before-claim") halt();
        const row = originalClaim.apply(this,args);
        if (kind === "after-claim") halt();
        return row;
      };
      const originalFinish = WorkRegistry.prototype.finishExecution;
      WorkRegistry.prototype.finishExecution = function (...args) {
        const row = originalFinish.apply(this,args);
        if (kind === "after-result" && row.state === "verified") halt();
        return row;
      };
      const db = createDatabase(${JSON.stringify(f.db)}), registry = WorkRegistry.open(${JSON.stringify(f.place)});
      await executeRound(() => db.raw, registry);
      if (kind === "after-publication") halt();
      registry.close(); db.close();
    `;
    const running = launch(svc, f.serviceHome, ["--input-type=module", "-e", code]);
    await waitFor(() => running.out().includes(marker), boundary);
    const denied = await evaluate(mod, f.modelHome, `
      import fs from "node:fs";
      const files = ${JSON.stringify([f.config, f.limits, path.join(f.place.root, "work.db"), f.place.witness])};
      for (const file of files) for (const action of [() => fs.readFileSync(file), () => fs.appendFileSync(file,"payload"),
        () => fs.unlinkSync(file), () => fs.renameSync(file,file+".moved")]) {
        let denied=false; try { action(); } catch(e) { if(["EACCES","EPERM"].includes(e.code)) denied=true; else throw e; }
        if (!denied) throw Error("Model reached private execution data");
      }
      console.log("16 hostile model-user payload/registry operations denied");
    `);
    const inspect = () => evaluate(svc, f.serviceHome, `
      import { WorkRegistry } from ${JSON.stringify(url("dist/economy/work/protected-store.js"))};
      const registry=WorkRegistry.view(${JSON.stringify(f.place)});
      console.log(JSON.stringify(registry.executions().map(({state,reason,attempt,payload}) => ({state,reason,attempt,payload:payload!==null}))));
      registry.close();
    `).then(JSON.parse);
    await end(running.child.pid, "SIGKILL"); await running.gone;
    const killed = await inspect();
    assert.equal(killed.filter(row => row.state === "verified").length, ["after-result","after-publication"].includes(boundary) ? 1 : 0);
    assert.equal(killed.filter(row => row.state === "running").length, boundary === "before-claim" ? 0 : 1);
    const resumed = await evaluate(svc, f.serviceHome, `
      import { createDatabase } from ${JSON.stringify(url("dist/state/database.js"))};
      import { WorkRegistry } from ${JSON.stringify(url("dist/economy/work/protected-store.js"))};
      import { executeRound } from ${JSON.stringify(url("dist/economy/work/execute.js"))};
      import { executionView } from ${JSON.stringify(url("dist/economy/work/execution-views.js"))};
      import { financialReport } from ${JSON.stringify(url("dist/ledger/reports.js"))};
      const at=Date.now()+16*60000; Date.now=()=>at;
      const db=createDatabase(${JSON.stringify(f.db)}), registry=WorkRegistry.open(${JSON.stringify(f.place)});
      const before=JSON.stringify(financialReport(db.raw));
      const result=await executeRound(()=>db.raw,registry);
      if(JSON.stringify(financialReport(db.raw))!==before) throw Error("Changed books");
      const view=executionView(db.raw);
      if(view.total!==1||view.counts.verified!==1||view.execution!=="historical_unconfirmed") throw Error("Bad view");
      console.log(JSON.stringify({ execution: result.execution, delivery: result.delivery }));
      registry.close();db.close();
    `);
    const final = await inspect();
    assert.equal(final.filter(row => row.state === "verified").length, 1);
    assert.equal(final.filter(row => row.state === "interrupted").length, boundary === "after-claim" ? 1 : 0);
    const { execution: report, delivery } = JSON.parse(resumed);
    // E4e: a job that was finished and not packed when the kill came is packed by the next look. One that is done now is looked at later.
    assert.deepEqual(delivery, boundary === "after-result" ? { packed: 1, clear: 1, withdrawn: 0, waits: {} } : boundary === "after-publication" ? { packed: 0, clear: 1, withdrawn: 0, waits: {} } : { packed: 1, clear: 0, withdrawn: 0, waits: {} });
    assert.equal(report.started, ["after-result","after-publication"].includes(boundary) ? 0 : 1);
    assert.equal(final.filter(row=>row.payload).length,1);
    for (const secret of [ad.input,ad.title,ad.id,ad.task,ad.terms]) assert.ok(!(running.out()+resumed).includes(secret));
    console.log(`PASS ${boundary}: actual SIGKILL, restart exactly one verified result; ${denied.trim()}; books unchanged`);
  }
  // E4e: a kill around the deletion of a result. Before the commit nothing has happened; after it the text may still stand in the log until the next start.
  for (const boundary of ["before-deletion", "after-deletion"]) {
    const f = await fixture(boundary), marker = `BOUNDARY:${boundary}`;
    const first = launch(svc, f.serviceHome, [path.join(repo, "dist/economy/work/main.js"), "execute-once", f.config, f.db]); assert.equal((await first.gone).code, 0, first.err());
    const running = launch(svc, f.serviceHome, ["--input-type=module", "-e", `
      import { createRequire } from "node:module"; import { WorkRegistry } from ${JSON.stringify(url("dist/economy/work/protected-store.js"))};
      const Sqlite = createRequire(${JSON.stringify(path.join(repo, "package.json"))})("better-sqlite3"), { prepare, pragma } = Sqlite.prototype; let armed = false;
      const halt = () => { process.stdout.write(${JSON.stringify(marker)} + "\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000); };
      Sqlite.prototype.prepare = function (sql) { if (armed && ${boundary === "before-deletion"} && sql.startsWith("UPDATE executions SET payload")) halt(); return prepare.call(this, sql); };
      Sqlite.prototype.pragma = function (sql, ...rest) { if (armed && ${boundary === "after-deletion"} && sql.startsWith("wal_checkpoint")) halt(); return pragma.call(this, sql, ...rest); };
      const registry = WorkRegistry.open(${JSON.stringify(f.place)}); armed = true; registry.cancel(1);
    `]);
    await waitFor(() => running.out().includes(marker), boundary); await end(running.child.pid, "SIGKILL"); await running.gone;
    const files = () => ["work.db", "work.db-wal"].map(name => path.join(f.place.root, name)).filter(fs.existsSync).some(file => fs.readFileSync(file).includes("Notebook"));
    assert.ok(files(), "the kill came before the text was gone");
    const state = JSON.parse(await evaluate(svc, f.serviceHome, `
      import { WorkRegistry } from ${JSON.stringify(url("dist/economy/work/protected-store.js"))};
      const registry = WorkRegistry.open(${JSON.stringify(f.place)}), [job] = registry.status().taken, before = { job: job.state, waiting: registry.waiting().length, deliveries: registry.deliveries().map(each => each.state) };
      if (before.waiting) registry.cancel(1);
      console.log(JSON.stringify({ before, after: registry.waiting().length, last: registry.deliveries().at(-1).reason })); registry.close();
    `));
    assert.deepEqual(state, { before: boundary === "before-deletion" ? { job: "completed", waiting: 1, deliveries: ["packed"] } : { job: "cancelled", waiting: 0, deliveries: ["packed", "withdrawn"] }, after: 0, last: "cancelled" });
    assert.ok(!files(), "nothing of the customer's is left");
    console.log(`PASS ${boundary}: actual SIGKILL; ${boundary === "before-deletion" ? "nothing had happened, and the same cancel then deleted it" : "the deletion stood, and the next start removed the rest from the log"}`);
  }
  // E4f: the program that sends, killed at each place where a package can be on its way. The model's user reads what became of it and reaches nothing else.
  for (const step of [null, "noted", "reply", "receipt"]) {
    const f = await fixture(`send-${step ?? "through"}`), main = path.join(repo, "dist/economy/work/main.js");
    const run = async (minutes, kill = null) => {
      const r = launch(svc, f.serviceHome, ["--input-type=module", "-e", `
        const now = Date.now; Date.now = () => now() + ${minutes} * 60000;
        const { WorkRegistry } = await import(${JSON.stringify(url("dist/economy/work/protected-store.js"))}), { GuardedOrigin } = await import(${JSON.stringify(url("dist/net/guarded-call.js"))}), kill = ${JSON.stringify(kill)};
        const end = step => { if (kill === step) process.kill(process.pid, "SIGKILL"); };
        const { startSending, settleSending } = WorkRegistry.prototype, { call } = GuardedOrigin.prototype;
        WorkRegistry.prototype.startSending = function (...all) { const row = startSending.apply(this, all); end("noted"); return row; };
        WorkRegistry.prototype.settleSending = function (...all) { const row = settleSending.apply(this, all); end("receipt"); return row; };
        GuardedOrigin.prototype.call = async function (what, ...all) { const reply = await call.call(this, what, ...all); if (what.method === "POST") end("reply"); return reply; };
        process.argv.splice(1, process.argv.length, "main", "deliver-once", ${JSON.stringify(f.config)}, ${JSON.stringify(f.db)}); await import(${JSON.stringify(url("dist/economy/work/main.js"))});`]), result = await r.gone;
      if (kill) assert.equal(result.signal, "SIGKILL", r.err()); else assert.equal(result.code, 0, r.err());
      for (const secret of [ad.input, ad.title, ad.id, ad.task, ad.terms, "Notebook"]) assert.ok(!(r.out() + r.err()).includes(secret));
    };
    const sees = async () => JSON.parse(await evaluate(mod, f.modelHome, `
      import fs from "node:fs"; import { createDatabase } from ${JSON.stringify(url("dist/state/database.js"))}; import { workView } from ${JSON.stringify(url("dist/economy/work/views.js"))};
      for (const file of ${JSON.stringify([f.place.root, path.join(f.place.root, "sent"), path.join(f.place.root, "work.db")])}) for (const action of [() => fs.readdirSync(file), () => fs.readFileSync(file)]) {
        let code; try { action(); } catch (error) { code = error.code; } if (code !== "EACCES") throw Error("The model reached " + file + ": " + code); }
      const db = createDatabase(${JSON.stringify(f.db)}), text = workView(db.raw, "prepare_delivery", {}); db.close();
      for (const secret of ${JSON.stringify([ad.title, ad.id, "Notebook", "ORD-", source.origin])}) if (text.includes(secret)) throw Error("A word of the customer");
      console.log(text);`));
    const none = { packed: 0, withdrawn: 0, sending: 0, absent: 0, delivered: 0, refused: 0, accepted: 0, rejected: 0, paid: 0 };
    await run(0); assert.deepEqual((await sees()).counts, { ...none, packed: 1 }); assert.equal(f.box.posts.length, 0);
    await run(16, step); if (step) { assert.deepEqual((await sees()).counts, { ...none, packed: 1 }, "the view is behind, never ahead"); await run(32); await run(48); }
    const view = await sees(); assert.deepEqual(view.counts, { ...none, delivered: 1 }); assert.deepEqual([view.total, view.newest[0].state, view.newest[0].withdrawn], [1, "delivered", "delivered"]);
    assert.equal(f.box.posts.length, 1); assert.equal(f.box.kept.size, 1);
    console.log(`PASS E4f ${step ? `SIGKILL at "${step}"` : "without a kill"}: the customer has one package, sent once; the model's user sees it as delivered and reaches no file of the program`);
  }
  console.log("ALL E4d, E4e AND E4f KILL/USER CHECKS PASSED; pretend services only, nothing live, spent or earned.");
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
