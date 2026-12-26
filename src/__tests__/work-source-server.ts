/** A pretend source of paid requests for tests: `work-http-v1` on this machine, its calls and one harmless order. */
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { SourceRequest } from "../economy/work/source.js";

export const order = (change: Partial<SourceRequest> = {}): SourceRequest => ({
  kind: "csv-cleanup", title: "Clean one file", task: "Remove duplicate rows and list the exceptions.", input: "a,b\n1,2\n", terms: "Paid on acceptance.",
  status: "open", currency: "USD", priceCents: 2_500, due: "open", rights: "clear", ai: "allowed", access: "ready", payout: "ready", reserved: true,
  upfrontCents: 0, depositCents: 0, feeBps: null, feesCents: null, minimumCents: null, delayMinutes: null, ...change,
});
export const listed = (id: string, change: Partial<SourceRequest> = {}) => ({ id, ...order(change) });

export interface Reply { readonly status?: number; readonly headers?: Record<string, string>; readonly body: string | Buffer }
/** `answer` gives a page as an object, a raw reply, or null to keep silent. `calls` holds the method and path of each call. */
export async function pretendSource(answer: (cursor: string | null, call: number) => object | null | Promise<object | null>) {
  const calls: string[] = [];
  const server = http.createServer(async (request, response) => {
    calls.push(`${request.method} ${request.url}`);
    const reply = await answer(new URL(request.url ?? "/", "http://source").searchParams.get("cursor"), calls.length);
    if (!reply) return;
    const raw = "body" in reply ? reply as Reply : { body: JSON.stringify(reply) };
    response.writeHead(raw.status ?? 200, { "content-type": "application/json", ...raw.headers });
    response.end(raw.body);
  });
  await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, server,
    close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }),
  };
}
