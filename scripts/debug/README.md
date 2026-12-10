# scripts/debug

Temporary diagnostic scripts for investigating a specific problem on Colab.

Rules:
- Every script starts with a header comment: purpose, the delta that introduced it, and how to run it.
- Scripts are read-only diagnostics unless the header says otherwise. They must never print secrets.
- Output goes to stdout or to `colab-reports/` (git-ignored) so results can be sent back.
- Once the issue is resolved, the script is removed in a later delta (listed as `D` in the manifest)
  and the removal is recorded in `HANDOFF.md`.
