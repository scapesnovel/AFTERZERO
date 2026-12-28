#!/usr/bin/env node
/** The way into the program of service.ts: `node dist/economy/work/main.js OP ...`. */
import { workProgram } from "./service.js";

process.umask(0o077);
const end = new AbortController();
for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => end.abort());
// Losing a log reader is not an owner's stop. Disable output after EPIPE and keep working.
let output = true;
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  output = false;
  if (error.code !== "EPIPE") {
    process.stderr.write("The program output is not available. Check its output destination.\n");
    process.exitCode = 1; end.abort();
  }
});
const say = (text: string) => { if (output) process.stdout.write(text); };
workProgram(process.argv.slice(2), end.signal, line => { say(`${JSON.stringify(line)}\n`); }).then(
  result => { say(`${JSON.stringify(result, null, 2)}\n`); },
  (error: unknown) => { process.stderr.write(`${(error as Error).message}\n`); process.exitCode = 1; });
