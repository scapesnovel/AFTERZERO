#!/usr/bin/env python3
"""
Build a compact Markdown test report from the logs written by scripts/colab/test.sh.

Usage: summarize.py <logs_dir> <report_path>

The report is intentionally size-limited so it can be pasted into a chat:
long error output is truncated, and full logs remain in the logs tarball.
"""
import json
import os
import platform
import re
import subprocess
import sys

ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
MAX_FAILED_TESTS = 40
MAX_MSG_LINES = 20
MAX_TSC_LINES = 80
MAX_BUILD_LINES = 40


def read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return ANSI.sub("", fh.read())
    except FileNotFoundError:
        return ""


def sh(cmd, cwd=None):
    try:
        return subprocess.run(cmd, shell=True, cwd=cwd, capture_output=True,
                              text=True, timeout=20).stdout.strip()
    except Exception:
        return ""


def status_env(logs):
    out = {}
    for line in read(os.path.join(logs, "status.env")).splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            out[k] = v
    return out


def latest_delta(root):
    d = os.path.join(root, ".deltas")
    if not os.path.isdir(d):
        return "none"
    names = sorted(n for n in os.listdir(d) if n.startswith("delta-") and n.endswith(".txt"))
    return names[-1][:-4] if names else "none"


def fmt_rc(rc):
    if rc == "skipped":
        return "skipped"
    if rc == "0":
        return "PASS"
    if rc == "124":
        return "TIMEOUT (124)"
    return f"FAIL (exit {rc})"


def truncate(text, n):
    lines = text.rstrip().splitlines()
    if len(lines) <= n:
        return "\n".join(lines)
    return "\n".join(lines[:n] + [f"... ({len(lines) - n} more lines in full logs)"])


def main():
    logs, report = sys.argv[1], sys.argv[2]
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    st = status_env(logs)

    commit = sh("git rev-parse --short HEAD", root)
    dirty = sh("git status --porcelain | wc -l", root) if commit else ""

    md = ["# AFTERZERO — Colab Test Report", ""]
    md += [
        "| Field | Value |",
        "|---|---|",
        f"| Timestamp (UTC) | {st.get('TIMESTAMP_UTC', '?')} |",
        f"| Latest delta in tree | {latest_delta(root)} |",
        f"| Git commit | {commit or 'n/a'} |",
        f"| Uncommitted changes | {dirty or 'n/a'} |",
        f"| Node / pnpm | {sh('node -v')} / {sh('pnpm -v')} |",
        f"| OS | {platform.platform()} |",
        f"| Test filter | {st.get('TEST_FILTER') or '(full suite)'} |",
        "",
        "## Stages",
        "",
        "| Stage | Result |",
        "|---|---|",
        f"| Typecheck | {fmt_rc(st.get('TYPECHECK_RC', '?'))} |",
        f"| Build | {fmt_rc(st.get('BUILD_RC', '?'))} |",
        f"| Tests | {fmt_rc(st.get('TEST_RC', '?'))} |",
        "",
    ]

    # Typecheck errors
    tsc = read(os.path.join(logs, "typecheck.log"))
    tsc_errors = [l for l in tsc.splitlines() if "error TS" in l]
    if st.get("TYPECHECK_RC") not in ("0", None):
        md += [f"## Typecheck errors ({len(tsc_errors)})", "", "```",
               truncate("\n".join(tsc_errors) or tsc, MAX_TSC_LINES), "```", ""]

    # Build errors (only when build failed and typecheck passed, to avoid duplicates)
    if st.get("BUILD_RC") not in ("0", "skipped", None) and st.get("TYPECHECK_RC") == "0":
        md += ["## Build output (tail)", "", "```",
               truncate("\n".join(read(os.path.join(logs, "build.log")).splitlines()[-MAX_BUILD_LINES:]),
                        MAX_BUILD_LINES), "```", ""]

    # Tests
    vjson_path = os.path.join(logs, "vitest.json")
    try:
        with open(vjson_path, encoding="utf-8") as fh:
            vj = json.load(fh)
    except (FileNotFoundError, json.JSONDecodeError):
        vj = None

    if vj is None:
        md += ["## Tests", "", "No JSON results produced. Tail of test output:", "", "```",
               truncate("\n".join(read(os.path.join(logs, "tests.log")).splitlines()[-60:]), 60),
               "```", ""]
    else:
        md += ["## Test totals", "",
               "| Total | Passed | Failed | Skipped/Pending | Files | Failed files |",
               "|---|---|---|---|---|---|"]
        files = vj.get("testResults", [])
        failed_files = [f for f in files if f.get("status") == "failed"]
        md.append(f"| {vj.get('numTotalTests', 0)} | {vj.get('numPassedTests', 0)} | "
                  f"{vj.get('numFailedTests', 0)} | "
                  f"{vj.get('numPendingTests', 0) + vj.get('numTodoTests', 0)} | "
                  f"{len(files)} | {len(failed_files)} |")
        md.append("")

        failures = []
        for f in files:
            fname = os.path.relpath(f.get("name", "?"), root)
            failed_asserts = [a for a in f.get("assertionResults", []) if a.get("status") == "failed"]
            if f.get("status") == "failed" and not failed_asserts:
                failures.append((fname, "(file failed to load / suite error)", f.get("message", "")))
            for a in failed_asserts:
                failures.append((fname, a.get("fullName") or a.get("title", "?"),
                                 "\n".join(a.get("failureMessages", []))))

        if failures:
            md += [f"## Failures ({len(failures)})", ""]
            for fname, title, msg in failures[:MAX_FAILED_TESTS]:
                md += [f"### `{fname}` :: {title}", "", "```",
                       truncate(ANSI.sub("", msg), MAX_MSG_LINES), "```", ""]
            if len(failures) > MAX_FAILED_TESTS:
                md += [f"_{len(failures) - MAX_FAILED_TESTS} more failures omitted - see full logs._", ""]

            md += ["## Failure index (file -> count)", ""]
            counts = {}
            for fname, _, _ in failures:
                counts[fname] = counts.get(fname, 0) + 1
            md += [f"- `{k}`: {v}" for k, v in sorted(counts.items())]
            md.append("")

    if st.get("TEST_RC") == "124":
        md += ["> Note: vitest was killed by the timeout. Upstream CI documents that vitest can hang",
               "> after all tests complete; if the totals above are complete, treat this as benign.", ""]

    with open(report, "w", encoding="utf-8") as fh:
        fh.write("\n".join(md) + "\n")


if __name__ == "__main__":
    main()
