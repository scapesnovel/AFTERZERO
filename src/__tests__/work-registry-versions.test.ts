/** The text of each version of the registry stays as it was when it came to `main`: a registry somewhere may stand at any of them. A new version
 * adds a line here. The scripts that take away one protection at a time leave this file out, because it would notice every change. */
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { REGISTRY_VERSIONS } from "../economy/work/protected-store.js";

it("never changes a version that is on main", () => {
  expect(REGISTRY_VERSIONS.map(sql => createHash("sha256").update(sql).digest("hex"))).toEqual([
    "5e916e0939177dd4e4950e584d0946bb0314e15cd357445c6086dbbc0f589f68", "66129c981118b90107d23b771362ec34b64133c5b1b0cf76368c61919125a0a9",
    "076be98650c3f6639495d5c3f6932efbab67dabca25de35da9333512b3b2ff6a",
    "57d9514eceac94fca92e89908c2c2a40e99bc6920fe3c67398dc862502cdeb52",
    "f7c3beb759c0b6c15f27df516342e810028ca3316de3c95d3584888a5725796c",
    "13e7cab43e5c58eaedb35d17d29d7ae15144d37cc79086b6ca67a0296c2cb2e6",
  ]);
});
