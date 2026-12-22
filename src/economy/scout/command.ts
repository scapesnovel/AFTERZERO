/** Read-only projection of the bundled replay. No stdin, files or runtime state. */
import { commandHint } from "../../branding.js";
import { fictionalSource, replay } from "./replay.js";
import { reviewHtml } from "./report.js";

export type ScoutCommand = { action: "--scout"; operation: "digest" | "source" | "report" };

/** Keep diagnostics out of redirected JSON and HTML. Never echo an argument or notice. */
export class ScoutCommandError extends Error {}

export function parseScoutCommand(options: readonly string[]): ScoutCommand {
  const action = "--scout";
  if (!options.length) return { action, operation: "digest" };
  const [operation] = options;
  if (options.length === 1 && (operation === "source" || operation === "report")) {
    return { action, operation };
  }
  throw new ScoutCommandError(`Invalid scout command. See ${commandHint("--help")} and DOCUMENTATION.md.`);
}

/** Prepare one complete document before writing anything. The HTML already ends in LF. */
export function runScoutCommand({ operation }: ScoutCommand): string {
  try {
    switch (operation) {
      case "source": return JSON.stringify(fictionalSource()) + "\n";
      case "digest": return JSON.stringify(replay()) + "\n";
      case "report": return reviewHtml(replay());
    }
  } catch {
    throw new ScoutCommandError("Unable to produce the offline scout replay.");
  }
}
