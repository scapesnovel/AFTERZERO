/** The owner's controls over the limits (E4c.2): once for all jobs, never for a single one (rule two). The program in service.ts leads here, and
 * nothing here reads a source, does work, sends or pays. Every failure is one fixed text, so no path or value gets out. */
import path from "node:path";
import { absolute, external, privateHome } from "../../state/private-paths.js";
import { protectedFiles } from "../../state/protected-files.js";
import { lockHeld } from "../../state/writer-lock.js";
import { incomeOf, type Income } from "./payment.js";
import { POLICY_LIMITS, WorkPolicyError } from "./policy.js";
import { requestWorkStop, workRefusal, WorkRegistry, type Place } from "./protected-store.js";
import { whyNot } from "./rules.js";
import { SentFiles } from "./sent-files.js";

export class WorkControlError extends Error {}
export const WORK_USAGE = "Usage: node dist/economy/work/main.js OP /absolute/private-config; OP: status | init | limits /private/file | enable | stop | cancel ID | backup /private/file | restore /private/file --latest-exclusive | once /agent/state.db | run /agent/state.db | execute-once /agent/state.db | execute /agent/state.db | deliver-once /agent/state.db | deliver /agent/state.db, each file after the config. AFTERZERO decides on every job by itself inside the limits. Pretend sources only.";
const FAILED = "The control stopped. Look at the status first, because the change may already count. Then check the private config, the separate service user, the witness and the history. This command sent and paid nothing.";
const RUNNING = "The control stopped. The program is running, and only it may write. Stop it first, do this, then enable and start it again. This command sent and paid nothing.";
const files = protectedFiles(workRefusal);

type Simple = "status" | "init" | "enable" | "stop";
export type WorkControl = { readonly config: string } & (
  | { readonly kind: Simple } | { readonly kind: "limits" | "backup" | "restore"; readonly file: string } | { readonly kind: "cancel"; readonly id: number }
);
export interface WorkCommand { readonly action: "--work"; readonly control?: WorkControl }

export function parseWorkCommand(options: readonly string[]): WorkCommand {
  if (!options.length) return { action: "--work" };
  const [kind, config = "", value = "", latest] = options, count = options.length;
  if (absolute(config)) {
    if ((kind === "status" || kind === "init" || kind === "enable" || kind === "stop") && count === 2) return { action: "--work", control: { kind, config } };
    if ((kind === "limits" || kind === "backup") && count === 3 && absolute(value)) return { action: "--work", control: { kind, config, file: value } };
    if (kind === "restore" && count === 4 && absolute(value) && latest === "--latest-exclusive") return { action: "--work", control: { kind, config, file: value } };
    if (kind === "cancel" && count === 3 && /^[1-9][0-9]{0,14}$/.test(value)) return { action: "--work", control: { kind, config, id: Number(value) } };
  }
  throw new WorkControlError(WORK_USAGE);
}

function privateJson(file: string, max: number): unknown {
  external(file, privateHome()); files.directory(path.dirname(file));
  return JSON.parse(files.readText(file, max)) as unknown;
}
/** Where the registry and its witness lie, and the user the model runs as. `income` may follow: the wallet that customers pay into and the node that shows it. Exactly these fields. */
export function readWorkConfig(file: string): Place & { readonly income?: Income } {
  const value = privateJson(file, 4_096) as Record<string, unknown> | null;
  if (typeof value !== "object" || value === null || Object.keys(value).filter(key => key !== "income").sort().join() !== "modelUid,root,version,witness" || value.version !== 1) return workRefusal();
  const { root, witness, modelUid } = value, income = "income" in value ? incomeOf(value.income) ?? workRefusal() : null;
  return typeof root === "string" && typeof witness === "string" && typeof modelUid === "number" ? { root, witness, modelUid, ...(income ? { income } : {}) } : workRefusal();
}

const minute = (ms: number) => new Date(ms).toISOString().slice(0, 16) + "Z";
/** Where the packages stand that went out, once there is one. `open`: nobody has said yet what became of it, and AFTERZERO asks. `accepted` is the customer's word, `paid` is what the program found itself. */
function packages(registry: WorkRegistry) {
  const ways = registry.ways(), arrived = registry.arrived(), answered = (answer: string) => arrived.filter(each => each.answer === answer).length, open = ways.filter(each => each.state === "sending"), count = (state: string) => ways.filter(each => each.state === state).length;
  return ways.length ? { packages: { delivered: count("delivered"), refused: count("refused"), notThere: count("absent"), open: open.length, oldestOpen: open.slice(0, 50).map(each => ({ job: each.taken_id, since: minute(each.at_ms) })),
    accepted: answered("accepted"), rejected: answered("rejected"), paid: arrived.filter(each => each.paid !== null).length } } : {};
}
/** What the owner reads: codes, times and counts, never a customer's words. */
function shown(registry: WorkRegistry) {
  const { on, off, limits, open, hours, taken, total } = registry.status(), now = Date.now(), counting = taken.filter(each => each.counts);
  return {
    on, off, decides: "AFTERZERO, on every job by itself",
    limits: limits && {
      number: limits.number, leastPayCents: limits.policy.minNetCents, mostAtOnce: limits.policy.maxOutstanding, model: limits.policy.model.name,
      sources: limits.policy.sources.map(rules => ({ source: rules.source, origin: rules.origin, inTheWay: whyNot(rules, now), until: rules.validUntil })),
    },
    hours: hours && { open, from: minute(hours.startMs), until: minute(hours.endMs) },
    jobs: { taken: total, active: counting.length, minutesBooked: counting.reduce((sum, each) => sum + each.minutes, 0),
      latest: taken.slice(-50).map(each => ({ id: each.id, ref: each.ref, state: each.state, counts: each.counts, minutes: each.minutes, netCents: each.netCents, until: minute(each.endMs) })) },
    ...packages(registry),
    mode: "pretend-sources-only",
  };
}
const NEXT: Record<Exclude<WorkControl["kind"], "status" | "stop">, string> = {
  init: "Off. Set the limits, then enable.", limits: "Off until you enable it. Jobs taken under the old limits have ended.",
  enable: "AFTERZERO decides on every job by itself from here.", cancel: "That request is never taken again.",
  backup: "Keep the witness somewhere else. The next change makes this copy too old to restore.", restore: "Off. The old place is retired. Enable it when you are ready.",
};
export async function runWorkCommand({ control }: WorkCommand): Promise<unknown> {
  if (!control) return { usage: WORK_USAGE };
  let registry: WorkRegistry | undefined, place: Place | undefined;
  try {
    place = readWorkConfig(control.config);
    if (control.kind === "stop") {
      requestWorkStop(place);
      return { action: "stop", next: "Nothing more is taken until you enable it again." };
    }
    if (control.kind === "status") {
      registry = WorkRegistry.view(place);
      return { action: "status", ...shown(registry) };
    }
    registry = control.kind === "init" ? WorkRegistry.init(place) : control.kind === "restore" ? WorkRegistry.restore(place, control.file) : WorkRegistry.open(place);
    if (control.kind === "limits") registry.setLimits(privateJson(control.file, POLICY_LIMITS.bytes));
    else if (control.kind === "enable") registry.enable();
    else if (control.kind === "cancel") { registry.cancel(control.id); new SentFiles(place).sweep(registry); } // Also the package as it went out.
    else if (control.kind === "backup") registry.backup(control.file);
    return { action: control.kind, ...shown(registry), next: NEXT[control.kind] };
  } catch (error) {
    // The name of the field that was not accepted helps the owner and holds no value.
    throw new WorkControlError(error instanceof WorkPolicyError ? error.message : place && !registry && lockHeld(path.join(place.root, "writer.lock.db")) ? RUNNING : FAILED);
  } finally {
    try { registry?.close(); } catch { throw new WorkControlError(FAILED); }
  }
}
