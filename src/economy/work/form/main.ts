#!/usr/bin/env node
/** The order form as a program of its own (O1, O2, R56), for practice: `node dist/economy/work/form/main.js FOLDER CUSTOMER_PORT AFTERZERO_PORT [WALLET NODE]`. It runs under a user
 * of its own, opens only FOLDER, holds no key and calls nobody but NODE, on this machine, to see what was paid into WALLET. Without these two nobody can pay. `rules SOURCE ORIGIN REVIEWED VALID_UNTIL` prints what the owner puts into his limits for it. */
import { absolute } from "../../../state/private-paths.js";
import { parseRules } from "../rules.js";
import { incomeOf } from "../payment.js";
import { FormDoors, openDoor } from "./doors.js";
import { FormStore } from "./store.js";
import { formRules } from "./text.js";
import { keepLooking, keepTidy } from "./till.js";

const USAGE = "Usage: main.js FOLDER CUSTOMER_PORT AFTERZERO_PORT [WALLET NODE] | main.js rules SOURCE ORIGIN REVIEWED VALID_UNTIL";
async function program(args: readonly string[]): Promise<void> {
  if (args[0] === "rules") {
    if (args.length !== 5) throw new Error(USAGE);
    return void process.stdout.write(`${JSON.stringify(parseRules(formRules(args[1], args[2], args[3], args[4])), null, 2)}\n`);
  }
  const [folder, ...rest] = args, ports = rest.slice(0, 2), income = args.length === 5 ? incomeOf({ wallet: args[3], node: args[4] }) : null;
  if (args.length !== 3 && !income || !absolute(folder) || !ports.every(port => /^(0|[1-9][0-9]{3,4})$/.test(port) && Number(port) < 65_536)) throw new Error(USAGE);
  process.umask(0o077);
  const store = FormStore.open(folder), doors = new FormDoors(store), failed = () => { process.stderr.write("A request failed inside the form.\n"); };
  const open: { close(): Promise<void> }[] = [];
  let ended = false, stop: (() => Promise<void>) | undefined, untidy: (() => void) | undefined;
  const end = async () => { if (ended) return; ended = true; untidy?.(); await stop?.(); await Promise.all(open.map(door => door.close())); store.close(); };
  try { if (income) store.payInto(income.wallet); } catch (error) { store.close(); throw error; }
  try {
    const customers = await openDoor(Number(ports[0]), request => doors.customer(request), failed); open.push(customers);
    const afterzero = await openDoor(Number(ports[1]), (request, host) => doors.afterzero(request, host), failed); open.push(afterzero);
    untidy = keepTidy(store, failed);
    if (income) stop = keepLooking(store, income, failed);
    for (const name of ["SIGTERM", "SIGINT"] as const) process.once(name, () => void end());
    process.stdout.write(`${JSON.stringify({ customers: customers.origin, afterzero: afterzero.origin, practice: true })}\n`);
  } catch { await end(); throw new Error("A door could not be opened. Check that both ports are free."); }
}
program(process.argv.slice(2)).catch((error: unknown) => { process.stderr.write(`${(error as Error).message}\n`); process.exitCode = 1; });
