/** The packages exactly as they went out (E4f.2), each in a private file of its own beside the registry: `sent/<key>.zip`. It is there before the sending is
 * noted, so every further try sends the same bytes. What has no use any more is deleted: after a refusal, the last try and the owner's cancel at once, a result
 * whose sending was never noted or that was given up with its round, what arrived after 30 days. No network and no text. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { protectedFiles } from "../../state/protected-files.js";
import { PACKAGE_BYTES } from "./delivery-records.js";
import { workRefusal, type Place, type WorkRegistry } from "./protected-store.js";

const files = protectedFiles(workRefusal);
const PACKAGE = /^([0-9a-f]{64})\.zip$/, UNFINISHED = /^\.replace-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class SentFiles {
  readonly #folder: string;
  constructor({ root }: Place) { this.#folder = path.join(root, "sent"); }
  #file(key: string): string { return path.join(this.#folder, `${key}.zip`); }
  /** The file under this key if it still is exactly this package, otherwise null. */
  read(key: string, made: string): Buffer | null {
    try {
      const archive = files.readPrivate(this.#file(key), PACKAGE_BYTES);
      return createHash("sha256").update(archive).digest("hex") === made ? archive : null;
    } catch { return null; }
  }
  /** Written whole and synced before this returns, or not there. */
  write(key: string, archive: Buffer): void {
    files.privateDirectory(this.#folder);
    files.privateWrite(this.#file(key), archive, true);
  }
  /** Deletes what the registry has no use for any more, and what a kill left half written. A name nobody knows stays as it is. */
  sweep(registry: WorkRegistry): void {
    if (!fs.lstatSync(this.#folder, { throwIfNoEntry: false })) return;
    files.directory(this.#folder);
    const kept = registry.kept(), gone = fs.readdirSync(this.#folder).filter(name => UNFINISHED.test(name) || (PACKAGE.test(name) && !kept.has(name.slice(0, 64))));
    for (const name of gone) fs.unlinkSync(path.join(this.#folder, name));
    if (gone.length) files.syncDir(this.#folder);
  }
}
