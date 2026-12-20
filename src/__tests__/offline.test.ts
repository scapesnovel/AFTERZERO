import { expect, it } from "vitest";
import { Socket } from "node:net";

it("refuses external provider traffic before connection", async () => {
  await expect(fetch("https://offline.invalid")).rejects.toThrow("External fetch disabled");
  expect(() => new Socket().connect(443, "offline.invalid")).toThrow("External socket disabled");
});
