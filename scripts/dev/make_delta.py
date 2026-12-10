#!/usr/bin/env python3
"""
Delta packaging tool (assistant-side).

  snapshot <tree> <out.json>
      Record sha256 of every tracked file in <tree>.

  delta <tree> <prev_snapshot.json> <delta_id> <slug> <out_dir> <commit_message> [wrapper]
      Compare <tree> against <prev_snapshot.json> and:
        - write the manifest .deltas/delta-<id>.txt into the tree
          (lines: "A path", "M path", "D path"; header carries the commit message),
        - build <out_dir>/delta-<id>-<slug>.zip with only added/modified files,
          placed under the wrapper folder (default "AFTERZERO-V1/") so that
          "Extract here" in the PARENT folder of the repo overwrites files in place,
        - write <out_dir>/delta-<id>-<slug>.push.txt with the one-line git command,
        - save the new snapshot as snapshot-<id>.json next to the previous one.
"""
import hashlib
import json
import os
import sys
import zipfile

EXCLUDE_DIRS = {"node_modules", "dist", ".git", "colab-reports", "coverage", "__pycache__"}
DEFAULT_WRAPPER = "AFTERZERO-V1"


def walk(tree):
    out = {}
    for root, dirs, files in os.walk(tree):
        dirs[:] = sorted(d for d in dirs if d not in EXCLUDE_DIRS)
        for f in sorted(files):
            p = os.path.join(root, f)
            rel = os.path.relpath(p, tree).replace(os.sep, "/")
            with open(p, "rb") as fh:
                out[rel] = hashlib.sha256(fh.read()).hexdigest()
    return out


def cmd_snapshot(tree, out):
    snap = walk(tree)
    with open(out, "w") as fh:
        json.dump(snap, fh, indent=0, sort_keys=True)
    print(f"snapshot: {len(snap)} files -> {out}")


def diff(prev, cur):
    added = sorted(k for k in cur if k not in prev)
    modified = sorted(k for k in cur if k in prev and cur[k] != prev[k])
    deleted = sorted(k for k in prev if k not in cur)
    return added, modified, deleted


def push_commands(wrapper, delta_id, message, deleted):
    """Single copy-paste line, run from the folder that CONTAINS <wrapper>/."""
    parts = [f"cd {wrapper}"]
    parts += [f'git rm -q --ignore-unmatch -- "{p}"' for p in deleted]
    parts += ["git add -A", f'git commit -m "{message}"', "git push"]
    return " && ".join(parts) + "\n"


def cmd_delta(tree, prev_path, delta_id, slug, out_dir, message, wrapper=DEFAULT_WRAPPER):
    if '"' in message:
        sys.exit("commit message must not contain double quotes")
    with open(prev_path) as fh:
        prev = json.load(fh)
    manifest_rel = f".deltas/delta-{delta_id}.txt"
    manifest_abs = os.path.join(tree, manifest_rel)
    if os.path.exists(manifest_abs):
        os.remove(manifest_abs)

    added, modified, deleted = diff(prev, walk(tree))
    if not (added or modified or deleted):
        sys.exit("no changes - refusing to build empty delta")

    os.makedirs(os.path.dirname(manifest_abs), exist_ok=True)
    lines = [f"# delta-{delta_id} ({slug})",
             f"# commit: {message}",
             f"# wrapper: {wrapper}/",
             "# A=added M=modified D=deleted (paths relative to repo root)"]
    lines += [f"A {p}" for p in added + [manifest_rel]]
    lines += [f"M {p}" for p in modified]
    lines += [f"D {p}" for p in deleted]
    with open(manifest_abs, "w") as fh:
        fh.write("\n".join(lines) + "\n")

    os.makedirs(out_dir, exist_ok=True)
    base = os.path.join(out_dir, f"delta-{delta_id}-{slug}")
    zip_path = base + ".zip"
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
        for rel in sorted(set(added + modified + [manifest_rel])):
            src = os.path.join(tree, rel)
            info = zipfile.ZipInfo.from_file(src, f"{wrapper}/{rel}")
            info.compress_type = zipfile.ZIP_DEFLATED
            with open(src, "rb") as fh:
                z.writestr(info, fh.read())

    push = push_commands(wrapper, delta_id, message, deleted)
    with open(base + ".push.txt", "w") as fh:
        fh.write(push)

    new_snap = os.path.join(os.path.dirname(prev_path), f"snapshot-{delta_id}.json")
    cmd_snapshot(tree, new_snap)
    print(f"delta: +{len(added) + 1} ~{len(modified)} -{len(deleted)} -> {zip_path}")
    print("\n".join(lines[4:]))
    print("\n--- push commands ---\n" + push)


if __name__ == "__main__":
    a = sys.argv
    if len(a) == 4 and a[1] == "snapshot":
        cmd_snapshot(a[2], a[3])
    elif len(a) in (8, 9) and a[1] == "delta":
        cmd_delta(*a[2:])
    else:
        sys.exit(__doc__)
