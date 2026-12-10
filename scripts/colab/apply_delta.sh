#!/usr/bin/env bash
# -----------------------------------------------------------------------------
# Apply a delta zip to the repository.
#
# Delta zips contain only added/modified files under a wrapper folder
# (AFTERZERO-V1/ from delta-002 onward; delta-001 had no wrapper), plus a
# manifest at .deltas/delta-<id>.txt. Manifest lines starting with "D " are
# files to delete (a zip cannot express deletions itself).
#
# Usage (from anywhere):
#   bash scripts/colab/apply_delta.sh /path/to/delta-NNN-something.zip
#
# Manual equivalent: "Extract here" in the folder that CONTAINS AFTERZERO-V1/,
# then delete the files listed as "D" (the push commands do this via git rm).
# -----------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ZIP="${1:?usage: apply_delta.sh <delta.zip>}"

[ -f "${ZIP}" ] || { echo "[delta] Not found: ${ZIP}" >&2; exit 1; }

ENTRIES="$(unzip -Z1 "${ZIP}")"

# Refuse unsafe entries (absolute paths or parent traversal).
if printf '%s\n' "${ENTRIES}" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
  echo "[delta] Refusing zip with unsafe paths." >&2
  exit 1
fi

# Locate the manifest and derive the optional wrapper prefix ("" or "NAME/").
MANIFEST_ENTRY="$(printf '%s\n' "${ENTRIES}" | grep -E '^([^/]+/)?\.deltas/delta-[0-9]+\.txt$' | head -n1 || true)"
[ -n "${MANIFEST_ENTRY}" ] || { echo "[delta] No manifest (.deltas/delta-NNN.txt) in zip." >&2; exit 1; }
PREFIX="${MANIFEST_ENTRY%%.deltas/*}"
MANIFEST_REL="${MANIFEST_ENTRY#"${PREFIX}"}"

# Every entry must sit under the same prefix.
if [ -n "${PREFIX}" ] && printf '%s\n' "${ENTRIES}" | grep -vq "^${PREFIX}"; then
  echo "[delta] Mixed top-level folders in zip; expected everything under ${PREFIX}" >&2
  exit 1
fi

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT
unzip -q "${ZIP}" -d "${TMP}"
cp -a "${TMP}/${PREFIX}." "${ROOT}/"
COUNT="$(printf '%s\n' "${ENTRIES}" | grep -vc '/$')"
echo "[delta] Extracted ${COUNT} files into ${ROOT} (wrapper: ${PREFIX:-none})"

DELETED=0
while IFS= read -r line; do
  case "${line}" in
    "D "*)
      rel="${line#D }"
      case "${rel}" in /*|*..*) echo "[delta] Skipping unsafe delete: ${rel}" >&2; continue;; esac
      if [ -e "${ROOT}/${rel}" ]; then
        rm -f -- "${ROOT}/${rel}"
        DELETED=$((DELETED + 1))
        echo "[delta] Deleted ${rel}"
      fi
      ;;
  esac
done < "${ROOT}/${MANIFEST_REL}"

echo "[delta] Applied ${MANIFEST_REL#.deltas/} (${DELETED} deletions)."
grep -E '^[AMD] ' "${ROOT}/${MANIFEST_REL}" | sed 's/^/  /'
