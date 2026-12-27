#!/usr/bin/env node
/** The way into the program of service.ts: `node dist/economy/work/main.js OP ...`. */
import { workProgram } from "./service.js";

process.umask(0o077);
const end = new AbortController();
for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => end.abort());
workProgram(process.argv.slice(2), end.signal, line => { process.stdout.write(`${JSON.stringify(line)}\n`); }).then(
  result => { process.stdout.write(`${JSON.stringify(result, null, 2)}\n`); },
  (error: unknown) => { process.stderr.write(`${(error as Error).message}\n`); process.exitCode = 1; });
