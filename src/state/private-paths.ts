/** Where secrets may lie: a private HOME, and operator files outside the state directory and any
 * checkout. Failures have no text. Each command names its own fixed step instead of a path. */
import fs from "node:fs";
import path from "node:path";
import { stateDirLocations } from "../state-dir.js";

export function absolute(file: string): boolean {
  return !!file && path.isAbsolute(file) && path.resolve(file) === file && file !== "/" && !/[\x00-\x1f]/.test(file);
}

export function inspect(file: string) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}

export function external(file: string, home: string): void {
  const { current, legacy } = stateDirLocations(home);
  const parent = path.dirname(file);
  if (fs.realpathSync(parent) !== parent) throw new Error();
  for (let dir = file; ; dir = path.dirname(dir)) {
    if (dir === current || dir === legacy) throw new Error();
    if (dir === path.dirname(dir)) break;
    if (dir !== file && inspect(path.join(dir, ".git"))) throw new Error();
  }
}

export function privateHome(): string {
  const home = process.env.HOME;
  if (!home || !absolute(home) || fs.realpathSync(home) !== home) throw new Error();
  const info = fs.statSync(home);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)) throw new Error();
  // The state repository itself is allowed; the HOME containing it must not
  // be inside a checkout. No plaintext staging or live DB under source Git.
  external(path.join(home, ".afterzero-stage-probe"), home);
  return home;
}
