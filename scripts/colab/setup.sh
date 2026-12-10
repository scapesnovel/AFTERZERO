#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Colab environment setup
#
# Ensures Node.js >= 20 (installs the latest Node 22 LTS from nodejs.org when
# needed, verifying its SHA-256), installs the pinned pnpm version, and runs a
# frozen-lockfile dependency install. Safe to re-run; skips steps already done.
#
# Usage (from the repo root, in a Colab cell):
#   !bash scripts/colab/setup.sh
# -----------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

PNPM_VERSION="10.28.1"          # keep in sync with package.json "packageManager"
NODE_MIN_MAJOR=20
NODE_CHANNEL="latest-v22.x"

SUDO=""
if [ "$(id -u)" != "0" ]; then SUDO="sudo"; fi

log() { printf '\n[setup] %s\n' "$*"; }

node_major() {
  if command -v node >/dev/null 2>&1; then
    node -p 'process.versions.node.split(".")[0]'
  else
    echo 0
  fi
}

# --- Node.js -----------------------------------------------------------------
if [ "$(node_major)" -lt "$NODE_MIN_MAJOR" ]; then
  log "Node.js >= ${NODE_MIN_MAJOR} not found (have: $(node -v 2>/dev/null || echo none)). Installing ${NODE_CHANNEL}..."
  BASE="https://nodejs.org/dist/${NODE_CHANNEL}"
  TMP="$(mktemp -d)"
  curl -fsSL "${BASE}/SHASUMS256.txt" -o "${TMP}/SHASUMS256.txt"
  TARBALL="$(awk '/linux-x64\.tar\.xz$/ {print $2}' "${TMP}/SHASUMS256.txt")"
  EXPECTED="$(awk '/linux-x64\.tar\.xz$/ {print $1}' "${TMP}/SHASUMS256.txt")"
  curl -fsSL "${BASE}/${TARBALL}" -o "${TMP}/${TARBALL}"
  ACTUAL="$(sha256sum "${TMP}/${TARBALL}" | awk '{print $1}')"
  if [ "${EXPECTED}" != "${ACTUAL}" ]; then
    echo "[setup] ERROR: Node.js checksum mismatch for ${TARBALL}" >&2
    exit 1
  fi
  ${SUDO} tar -xJf "${TMP}/${TARBALL}" -C /usr/local --strip-components=1
  rm -rf "${TMP}"
  hash -r
fi
log "Node.js $(node -v), npm $(npm -v)"

# --- pnpm --------------------------------------------------------------------
if ! command -v pnpm >/dev/null 2>&1 || [ "$(pnpm -v)" != "${PNPM_VERSION}" ]; then
  log "Installing pnpm@${PNPM_VERSION}..."
  ${SUDO} npm install -g "pnpm@${PNPM_VERSION}" --silent
  hash -r
fi
log "pnpm $(pnpm -v)"

# --- Dependencies ------------------------------------------------------------
log "Installing dependencies (frozen lockfile)..."
if ! pnpm install --frozen-lockfile; then
  echo "[setup] ERROR: 'pnpm install --frozen-lockfile' failed." >&2
  echo "[setup] Do not work around this silently - report the output above." >&2
  exit 1
fi

log "Setup complete."
