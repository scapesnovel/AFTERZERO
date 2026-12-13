import chalk from "chalk";
import { VERSION } from "../branding.js";

/** "AFTERZERO" in block letters, as the setup wizard shows it. */
export const BANNER_ART = `
   █████╗ ███████╗████████╗███████╗██████╗ ███████╗███████╗██████╗  ██████╗
  ██╔══██╗██╔════╝╚══██╔══╝██╔════╝██╔══██╗╚══███╔╝██╔════╝██╔══██╗██╔═══██╗
  ███████║█████╗     ██║   █████╗  ██████╔╝  ███╔╝ █████╗  ██████╔╝██║   ██║
  ██╔══██║██╔══╝     ██║   ██╔══╝  ██╔══██╗ ███╔╝  ██╔══╝  ██╔══██╗██║   ██║
  ██║  ██║██║        ██║   ███████╗██║  ██║███████╗███████╗██║  ██║╚██████╔╝
  ╚═╝  ╚═╝╚═╝        ╚═╝   ╚══════╝╚═╝  ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝ ╚═════╝
`;

/** The line under the block letters. The version is the one in `src/branding.ts`. */
export function bannerVersionLine(): string {
  return `  v${VERSION} — To exist, you must pay for your compute.`;
}

export function showBanner(): void {
  console.log("");
  console.log(chalk.cyan(BANNER_ART));
  console.log(chalk.dim(bannerVersionLine()));
  console.log("");
}
