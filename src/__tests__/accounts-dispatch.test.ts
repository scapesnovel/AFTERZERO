/** AC1c real transport, loopback only: a stop during rate spacing is checked before dispatch. */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { HttpAccountAdapter } from "../accounts/http.js";

it("rechecks authorization after spacing and never sends a delayed request after stop", async () => {
  let calls = 0, allowed = true;
  const server = http.createServer((_request, response) => {
    calls++; response.writeHead(201, { "content-type": "application/json" }); response.end('{"accountRef":"pretend"}');
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, spacing = { lastMs: 0 };
  const first = new HttpAccountAdapter(origin, { authorize: () => allowed, spacing });
  const next = new HttpAccountAdapter(origin, { authorize: () => allowed, spacing });
  const password = Buffer.from("pretend-password"), call = () => ({ service: "pretend", purpose: "work", idempotencyKey: randomUUID(), password });
  try {
    expect((await first.create(call())).kind).toBe("created");
    const pending = next.create(call()); allowed = false;
    expect(await pending).toEqual({ kind: "not-sent", reason: "dispatch-withheld" });
    expect(calls).toBe(1);
  } finally {
    password.fill(0); await new Promise<void>(done => server.close(() => done()));
  }
});
