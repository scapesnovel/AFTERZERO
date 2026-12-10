#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Colab test runner
#
# Runs typecheck -> build -> tests and writes a compact Markdown report that is
# small enough to paste or upload back into the assistant session.
#
# Usage (from the repo root, in a Colab cell):
#   !bash scripts/colab/test.sh                         # full suite
#   !bash scripts/colab/test.sh src/__tests__/ledger    # only matching test files
#
# Environment overrides:
#   SKIP_BUILD=1        skip "pnpm build" (typecheck still runs)
#   TEST_TIMEOUT=900    seconds before the vitest process is killed
#
# Outputs:
#   colab-reports/REPORT-latest.md          <- send this back
#   colab-reports/REPORT-<timestamp>.md
#   colab-reports/logs-<timestamp>.tar.gz   <- full logs, only if asked for
# -----------------------------------------------------------------------------
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

TS="$(date -u +%Y%m%d-%H%M%S)"
OUT="${ROOT}/colab-reports"
LOGS="${OUT}/logs-${TS}"
mkdir -p "${LOGS}"

SKIP_BUILD="${SKIP_BUILD:-0}"
TEST_TIMEOUT="${TEST_TIMEOUT:-900}"

if ! command -v pnpm >/dev/null 2>&1 || [ ! -d node_modules ]; then
  echo "[test] Dependencies missing. Run: bash scripts/colab/setup.sh" >&2
  exit 1
fi

stage() { printf '[test] %-10s ' "$1"; }
result() { if [ "$1" -eq 0 ]; then echo "ok"; else echo "FAILED (exit $1)"; fi; }

stage "typecheck"
pnpm run typecheck >"${LOGS}/typecheck.log" 2>&1
TYPECHECK_RC=$?
result "${TYPECHECK_RC}"

if [ "${SKIP_BUILD}" = "1" ]; then
  BUILD_RC="skipped"
  echo "[test] build      skipped"
else
  stage "build"
  pnpm run build >"${LOGS}/build.log" 2>&1
  BUILD_RC=$?
  result "${BUILD_RC}"
fi

stage "tests"
timeout "${TEST_TIMEOUT}" pnpm exec vitest run "$@" \
  --reporter=default --reporter=json --outputFile.json="${LOGS}/vitest.json" \
  >"${LOGS}/tests.log" 2>&1
TEST_RC=$?
result "${TEST_RC}"

{
  echo "TYPECHECK_RC=${TYPECHECK_RC}"
  echo "BUILD_RC=${BUILD_RC}"
  echo "TEST_RC=${TEST_RC}"
  echo "TEST_TIMEOUT=${TEST_TIMEOUT}"
  echo "TEST_FILTER=$*"
  echo "TIMESTAMP_UTC=${TS}"
} >"${LOGS}/status.env"

python3 "${ROOT}/scripts/colab/summarize.py" "${LOGS}" "${OUT}/REPORT-${TS}.md"
cp "${OUT}/REPORT-${TS}.md" "${OUT}/REPORT-latest.md"
tar -czf "${OUT}/logs-${TS}.tar.gz" -C "${OUT}" "logs-${TS}"

echo
echo "[test] Report: colab-reports/REPORT-latest.md"
echo "[test] Full logs: colab-reports/logs-${TS}.tar.gz"
echo
cat "${OUT}/REPORT-latest.md"
