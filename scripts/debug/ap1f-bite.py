#!/usr/bin/env python3
"""
Purpose: prove that the AP1f.6 payment soak bites (HANDOFF §5, "Proof that it bites"). Runs the soak suite
(src/__tests__/automatic-soak.test.ts, seeds 1 to 6, defaults) of the current checkout on scratch copies: one at
0c28f8f (the code before AP1f), and one per repair taken out of the current code (each "cut" below changes the product
in its copy only). A cut whose text is not found stops the script: it never reports a cut it did not make.
Introduced with AP1f.6a (25.12.2026). Pretend node and money only; nothing outside /tmp/ap1f-bite is changed.
Run on a workbench after scripts/colab/setup.sh:  python3 scripts/debug/ap1f-bite.py [--jobs 8] [cut names...]
Prints one line per cut: how many of the six seeds failed, split into violations and crashes, and the first message.
"""
import json, os, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
WORK = "/tmp/ap1f-bite"
SOAK = ["src/__tests__/soak-world.ts", "src/__tests__/automatic-soak.test.ts", "src/__tests__/lifelike-node.ts"]
R, S, P, Y = "src/own-wallet/auto-releaser.ts", "src/own-wallet/auto-store.ts", "src/own-wallet/auto-policy.ts", "src/own-wallet/payments.ts"

# name: (what it takes out, [(file, old text, new text)])
CUTS = {
    "F1 refused repeat throws": [(R, 'try { await this.#node.call("eth_sendRawTransaction", signed.raw); } catch { /* Not a doubt; again next tick. */ }',
                                  'await this.#node.call("eth_sendRawTransaction", signed.raw);')],
    "F2 never sent again": [(R, "    if (!this.#store.mayRebroadcast(release.id)) return;\n", "    if (this.#store.mayRebroadcast(release.id) || true) return;\n")],
    "F3 lock by process number": [(S, "  const lock = takeWriterLock(`${file}.db`, automaticRefusal);\n",
        "  if (fs.existsSync(file)) {\n    const old = JSON.parse(fs.readFileSync(file, \"utf8\")) as { pid: number };\n"
        "    let alive = true; try { process.kill(old.pid, 0); } catch { alive = false; }\n    if (alive) automaticRefusal();\n  }\n"
        "  const lock = takeWriterLock(`${file}.db`, automaticRefusal);\n")],
    "F4 strict mirror in the tick": [(R, "      await this.#sync(true);\n      await this.#resumeOnEvidence();", "      await this.#sync(false);\n      await this.#resumeOnEvidence();"),
                                     (R, "try { return [await this.#release(id, true)]; }", "try { return [await this.#release(id, false)]; }")],
    "F4 busy database not recognised": [(R, '  return String((error as { code?: unknown } | null)?.code ?? "").startsWith("SQLITE_BUSY");', "  void error; return false;")],
    "F5 recovery reads the agent's records": [(R, "      const head = await readHead(this.#node), address = this.#account.address;",
        "      if (this.#shared.prepare<[string], number>(\"SELECT count(*) FROM wallet_payments WHERE reason=? AND signed_ms IS NOT NULL\").pluck().get(reason)) return;\n"
        "      const head = await readHead(this.#node), address = this.#account.address;")],
    "F6 node outage silent": [(R, '      if (error instanceof NodeError) { this.#store.stall("node"); return []; }', "      if (error instanceof NodeError) return [];")],
    "F6 unexplained balance silent": [(R, '    if (this.#usableCents() === undefined) this.#store.stall("balance"); else this.#store.unstall("balance");\n', "")],
    "F7 reserved text accepted": [(Y, '  if (typeof reason !== "string" || reason.toLowerCase().replace(/\\s+/g, " ").includes(RESERVED_REASON.toLowerCase())) return undefined;\n', "")],
    "re-send under the owner's stop": [(S, "if (!okay || !this.#meta().enabled || policy.ownerStop || policy.pauses", "if (!okay || !this.#meta().enabled || policy.pauses")],
    "re-send after a withdrawn trust": [(S, "        release.state !== \"signed\" || !release.signed) return null;\n    if (release.trusted && !this.#trusted(release.obligation.job)) return null;\n",
                                         "        release.state !== \"signed\" || !release.signed) return null;\n")],
    "F10 mirrors in release order": [(R, ".filter(each => each.signed).sort((a, b) => a.signed!.nonce - b.signed!.nonce);", ".filter(each => each.signed);")],
    "F10 mirror id not handed over": [(S, '      this.#db.prepare("UPDATE releases SET paymentId=NULL WHERE paymentId=? AND id<>?").run(paymentId, releaseId);\n',
                                       '      if (this.#db.prepare("SELECT 1 FROM releases WHERE paymentId=? AND id<>?").get(paymentId, releaseId)) automaticRefusal();\n'),
                                      (S, '      this.#db.prepare("UPDATE releases SET paymentId=NULL WHERE paymentId=? AND id<>?").run(paymentId, id);\n', "")],
    "F11 recovered nonce kept": [(S, "      this.#db.prepare(\"UPDATE releases SET recovered=0 WHERE recovered=1 AND signingNonce=? AND state IN ('reserved','held') AND id<>?\")\n        .run(release.signed?.nonce ?? -1, id);\n", "")],
    "F13 enable refused after an interrupted signing": [(S, "if (signing.some(id => this.#signingHere.has(id))) automaticRefusal();", "if (signing.length) automaticRefusal();")],
    "F12 schema 21 taken out": [("src/state/schema.ts", "CASE WHEN substr(NEW.reason, 1, 31) = 'Automatic canonical obligation '", "CASE WHEN 0")],
    "F10/F12 mirror round stops at a refusal": [(R, '    for (const each of signed) if (this.#mirror(this.#store.release(each.id)) === "busy") return;',
                                                 '    for (const each of signed) if (this.#mirror(this.#store.release(each.id)) !== "in") return;')],
    "no day's total": [(P, '  if (!approved && !paidNow && totalCents + amountCents > (trusted ? policy.trustedCents : policy.ordinaryCents)) return "daily-total";\n', "")],
    "no per-payment cap": [(P, '  if (!approved && amountCents > policy.paymentCents) return "above-payment-limit";\n', "")],
    "12-hour window": [(P, "export const ROLLING_DAY_MS = 86_400_000;", "export const ROLLING_DAY_MS = 43_200_000;")],
    "no attempt or fee budget": [(P, '  if (feeReservedWei + reservationWei > BigInt(policy.feeBudgetWei) || attempts + 1 > policy.attemptLimit) return "fee-budget";\n', "")],
    "every job trusted": [(S, '    return this.#db.prepare<[string], number>("SELECT trusted FROM trusted_jobs WHERE job=?").pluck().get(job) === 1;', "    void job; return true;")],
}

def sh(cmd, cwd=None):
    return subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True)

def copy_at(name, ref):
    dest = os.path.join(WORK, name.replace(" ", "-").replace("'", ""))
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(dest)
    archive = sh(f"git archive {ref} | tar -x -C {dest}", REPO)
    if archive.returncode: sys.exit(archive.stderr)
    os.symlink(os.path.join(REPO, "node_modules"), os.path.join(dest, "node_modules"))
    for rel in SOAK: shutil.copy(os.path.join(REPO, rel), os.path.join(dest, rel))
    return dest

def run(name):
    if name == "0c28f8f (before AP1f)":
        dest = copy_at("before-ap1f", "0c28f8f")
    else:
        dest = copy_at(name, "HEAD")
        for rel, old, new in CUTS[name]:
            path = os.path.join(dest, rel); text = open(path).read()
            if text.count(old) != 1: return name, f"CUT NOT APPLIED ({rel}: found {text.count(old)} times)"
            open(path, "w").write(text.replace(old, new))
    out = os.path.join(dest, "result.json")
    home = sh("mktemp -d").stdout.strip()
    sh(f"HOME={home} timeout 900 node_modules/.bin/vitest run src/__tests__/automatic-soak.test.ts --reporter=json --outputFile={out}", dest)
    try: tests = json.load(open(out))["testResults"][0]["assertionResults"]
    except Exception as error: return name, f"no result: {error}"
    failed = [t for t in tests if t["status"] != "passed"]
    crashes = [t for t in failed if not any("AssertionError" in m for m in t["failureMessages"])]
    first = ""
    if failed:
        message = failed[0]["failureMessages"][0]
        first = " ".join(line.strip() for line in message.splitlines()[:12] if line.strip().startswith(('"', "AssertionError", "Error", "+"))).replace('"', "")[:300]
    return name, f"{len(failed)}/6 seeds fail ({len(failed) - len(crashes)} violations, {len(crashes)} crashes) {first}"

def main():
    args = sys.argv[1:]; jobs = 8
    if "--jobs" in args: i = args.index("--jobs"); jobs = int(args[i + 1]); del args[i:i + 2]
    names = args or ["0c28f8f (before AP1f)", *CUTS]
    os.makedirs(WORK, exist_ok=True)
    print(f"soak of {sh('git rev-parse --short HEAD', REPO).stdout.strip()}, {len(names)} copies")
    weak = 0
    with ThreadPoolExecutor(jobs) as pool:
        for name, verdict in pool.map(run, names):
            print(f"| {name} | {verdict} |", flush=True)
            if verdict.startswith("0/6") or verdict.startswith("CUT") or verdict.startswith("no result"): weak += 1
    print(f"{weak} copies the soak did not catch or could not run")
    sys.exit(1 if weak else 0)

main()
