# AFTERZERO — Delivery & Colab Testing Procedure

> **Status since 13.12.2026.** The assistant now pushes commits straight to `main` and runs the
> build and the tests on its own workbench (`HANDOFF.md` §1 and §2). The delivery parts of this
> document (delta zips, the `AFTERZERO-V1/` wrapper folder, push lines) are retired and kept only
> as a record of session 1. The test parts are still valid: `setup.sh` and `test.sh` run on any
> Linux machine, and Colab remains an independent way to run the suite.

In session 1 Google Colab was the project's only test environment, because the assistant's
workspace had no internet access and every build and test result had to come from Colab runs.

All tooling lives in `scripts/colab/`:

| File | Purpose |
|---|---|
| `colab_test_bench.ipynb` | Notebook that drives the whole cycle (open it in Colab) |
| `setup.sh` | Installs Node 22 (checksum-verified) and pnpm 10.28.1, then runs `pnpm install --frozen-lockfile` |
| `test.sh` | Typecheck, build, tests; writes `colab-reports/REPORT-latest.md` |
| `summarize.py` | Turns raw logs into the compact report |
| `apply_delta.sh` | Applies a delta zip (wrapper folder aware), including file deletions from its manifest |

---

## Folder convention

- The local repository folder is named **`AFTERZERO-V1`**.
- From delta-002 onward, every delta zip contains a single top-level folder `AFTERZERO-V1/`.
  **"Extract here" in the folder that contains `AFTERZERO-V1`** merges the files into the repo and
  overwrites the old ones. Do not extract inside `AFTERZERO-V1` itself, or you get a nested copy.
- delta-001 is the only exception: it has no wrapper folder and is extracted *inside* the repo
  folder.

## One-time repository setup

Unpack the original `automaton-main.zip`, rename the folder to `AFTERZERO-V1`, create an **empty**
GitHub repository named `AFTERZERO-V1` (no README, no license, no .gitignore), then:

```bash
cd AFTERZERO-V1 && git init -b main && git add -A && git commit -m "chore: import upstream Conway-Research/automaton v0.2.1" && git remote add origin https://github.com/<your-github-user>/AFTERZERO-V1.git && git push -u origin main
```

Then apply each delta in order with its push commands (below).

## Per-delta cycle

1. Receive `delta-NNN-<slug>.zip` plus its **one-line push command** (in the chat, also recorded in
   `HANDOFF.md`).
2. "Extract here" in the folder that contains `AFTERZERO-V1`, and let it overwrite.
3. Paste the **single push line** supplied with the delta, from that same parent folder. It `cd`s
   into the repo, removes any files the delta deletes (`git rm`), commits with the agreed message and
   pushes. The general form is:
   ```bash
   cd AFTERZERO-V1 && git add -A && git commit -m "<message supplied with the delta>" && git push
   ```
   `&&` stops at the first failure. It works in Git Bash, macOS/Linux terminals and PowerShell 7+.
   In Windows PowerShell 5.1, replace `&&` with `;`.
4. In Colab, run cells 1, 3 and 4 of `scripts/colab/colab_test_bench.ipynb` (cell 3 only after a
   runtime reset), then cell 5 to download `REPORT-latest.md`, and send it to the assistant.
   Send `logs-*.tar.gz` only if asked.

**Optional, test before committing:** run cell 1, upload the zip in cell 2, then cells 3 and 4. If
the result is good, do steps 2–3 locally. Re-running cell 1 discards anything applied only in Colab.

Private repo: add a Colab secret `GITHUB_TOKEN` (fine-grained, read-only, this repo only) and set
`REPO_URL` in cell 1.

## Reading results

- **Typecheck / Build / Tests**: `PASS`, `FAIL (exit N)` or `TIMEOUT (124)`.
- `TIMEOUT (124)` with complete totals is a known upstream quirk (vitest can hang after finishing).
  It is treated as benign only when the totals are complete.
- Failures are listed per test with truncated messages. Full output is in the logs tarball.

## Troubleshooting

| Symptom | Action |
|---|---|
| `Dependencies missing` | Run cell 3 (the runtime was reset or setup never ran) |
| `pnpm install --frozen-lockfile` fails | Send the cell output; do not run a plain `pnpm install` |
| Node checksum mismatch | Re-run cell 3; if it repeats, send the output |
| Report missing | Send the last ~50 lines of the cell 4 output |
| Nested `AFTERZERO-V1/AFTERZERO-V1/` folder | The zip was extracted inside the repo. Delete the nested folder and extract one level up |
| `git push` rejected (non-fast-forward) | Run `git pull --rebase` then `git push`; send the output if it conflicts |
