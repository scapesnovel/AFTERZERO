/** The world of whole rounds with a source that also takes packages (E4f.2). Nobody clicks anything here: a round is all that happens. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { nothingDelivered } from "../economy/work/delivery.js";
import { executeRound } from "../economy/work/execute.js";
import { nothingSent, Outbox } from "../economy/work/sending.js";
import { SentFiles } from "../economy/work/sent-files.js";
import { WorkRegistry } from "../economy/work/protected-store.js";
import { runWork, type Line } from "../economy/work/service.js";
import { createDatabase } from "../state/database.js";
import { clock } from "./work-clock.js";
import { takesPackages } from "./work-delivery-server.js";
import { MINUTE, world } from "./work-round-fixture.js";

export async function sendingWorld() {
  const w = await world(), service = takesPackages(w.source.server, cursor => w.page.reply ? w.page.reply() : { requests: cursor ? [] : w.page.ads, next: cursor ? null : w.page.next });
  clock.pass = ms => { w.now.ms += ms; };
  const folder = path.join(w.place.root, "sent"), copies: string[] = [];
  const it = {
    w, service, folder,
    files: () => fs.existsSync(folder) ? fs.readdirSync(folder).sort() : [],
    /** One round of the mode that sends, as the program runs it. */
    async round(signal?: AbortSignal) {
      const sending = nothingSent(), delivery = nothingDelivered(); new SentFiles(w.place).sweep(w.registry);
      const { round, execution } = await executeRound(() => w.state.raw, w.registry, signal, undefined, delivery, new Outbox(w.registry, w.place, sending, signal));
      return { round, execution, delivery, sending };
    },
    /** The next look a quarter of an hour later, at these ads. */
    async next(...ads: object[]) { w.later(15); w.page.ads = ads; return it.round(); },
    /** Everything the registry says of its packages, as `state` or `state:reason`. */
    course: () => w.registry.sendings().map(({ state, reason }) => reason ? `${state}:${reason}` : state),
    reopen() { w.registry.close(); w.registry = WorkRegistry.open(w.place); },
    /** The whole machine as it is now, and back to that. */
    snapshot() { w.registry.close(); const copy = path.join(w.root, `copy-${copies.length}`); copies.push(copy); execFileSync("cp", ["-a", w.place.root, copy]); execFileSync("cp", ["-a", w.place.witness, `${copy}.witness`]); fs.writeFileSync(`${copy}.db`, w.state.raw.serialize()); w.registry = WorkRegistry.open(w.place); return copy; },
    goBack(copy: string) { w.registry.close(); fs.rmSync(w.place.root, { recursive: true }); execFileSync("cp", ["-a", copy, w.place.root]); execFileSync("cp", ["-a", `${copy}.witness`, w.place.witness]);
      w.state.close(); for (const end of ["", "-wal", "-shm"]) fs.rmSync(w.file + end, { force: true }); fs.copyFileSync(`${copy}.db`, w.file); w.state = createDatabase(w.file); w.registry = WorkRegistry.open(w.place); },
    /** The program itself, a minute between two rounds. */
    async program(rounds: number, mode: { deliver?: boolean; execute?: boolean } = { deliver: true }, each: (round: number) => void = () => {}): Promise<Line[]> {
      const said: Line[] = [], end = new AbortController(); let n = 0; w.registry.close();
      try { await runWork(w.place, w.file, { once: false, ...mode, signal: end.signal, say: line => said.push(line), everyMs: 1_000, lookMs: 1_000, rest: async () => { w.now.ms += MINUTE; each(++n); if (n >= rounds) end.abort(); } }); }
      finally { w.registry = WorkRegistry.open(w.place); }
      return said;
    },
    async close() { clock.pass = () => {}; w.state.close(); await w.close(); },
  };
  return it;
}
