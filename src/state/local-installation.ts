/** The operator's one existing local installation. No directory move, implicit setup, service or signer. */
import fs from "node:fs";
import { loadProfileStatus, resolvePath } from "../config.js";
import { stateDirLocations } from "../state-dir.js";
import type { AutomatonDatabase } from "../types.js";
import { createDatabase } from "./database.js";

/** Opening upgrades an older supported database. `what` names the asking command in a refusal. */
export function openLocalInstallation(what: string): AutomatonDatabase {
  const { current, legacy } = stateDirLocations();
  if (fs.lstatSync(current, { throwIfNoEntry: false }) && fs.lstatSync(legacy, { throwIfNoEntry: false }) &&
      fs.realpathSync(current) !== fs.realpathSync(legacy)) {
    throw new Error(`Ambiguous state directories. Inspect both installations before using the ${what}.`);
  }
  const profile = loadProfileStatus();
  if (profile?.backend !== "local") {
    throw new Error(`${what[0].toUpperCase()}${what.slice(1)} requires an initialized local profile.`);
  }
  const file = resolvePath(profile.dbPath);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Local ${what} database missing. Check the profile and restore existing state.`);
  }
  return createDatabase(file, "all", "existing-local");
}
