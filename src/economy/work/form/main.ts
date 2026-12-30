#!/usr/bin/env node
/** The order form as a program of its own (O1, R56), for practice: `node dist/economy/work/form/main.js FOLDER CUSTOMER_PORT AFTERZERO_PORT`. It runs under a user of its
 * own, opens only FOLDER, holds no key and calls nobody. `rules SOURCE ORIGIN REVIEWED VALID_UNTIL` prints what the owner puts into his limits for it. */
import { absolute } from "../../../state/private-paths.js";
import { parseRules } from "../rules.js";
import { FormDoors, openDoor } from "./doors.js";
import { FormStore } from "./store.js";
import { formRules } from "./text.js";

const USAGE = "Usage: main.js FOLDER CUSTOMER_PORT AFTERZERO_PORT | main.js rules SOURCE ORIGIN REVIEWED VALID_UNTIL";
async function program(args: readonly string[]): Promise<void> {
  if (args[0] === "rules") {
    if (args.length !== 5) throw new Error(USAGE);
    return void process.stdout.write(`${JSON.stringify(parseRules(formRules(args[1], args[2], args[3], args[4])), null, 2)}\n`);
  }
  const [folder, ...ports] = args;
  if (args.length !== 3 || !absolute(folder) || !ports.every(port => /^(0|[1-9][0-9]{3,4})$/.test(port) && Number(port) < 65_536)) throw new Error(USAGE);
  process.umask(0o077);
  const store = FormStore.open(folder), doors = new FormDoors(store), failed = () => { process.stderr.write("A request failed inside the form.\n"); };
  const open: { close(): Promise<void> }[] = [];
  let ended = false;
  const end = async () => { if (ended) return; ended = true; await Promise.all(open.map(door => door.close())); store.close(); };
  try {
    const customers = await openDoor(Number(ports[0]), request => doors.customer(request), failed); open.push(customers);
    const afterzero = await openDoor(Number(ports[1]), (request, host) => doors.afterzero(request, host), failed); open.push(afterzero);
    for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => void end());
    process.stdout.write(`${JSON.stringify({ customers: customers.origin, afterzero: afterzero.origin, practice: true })}\n`);
  } catch { await end(); throw new Error("A door could not be opened. Check that both ports are free."); }
}
program(process.argv.slice(2)).catch((error: unknown) => { process.stderr.write(`${(error as Error).message}\n`); process.exitCode = 1; });
