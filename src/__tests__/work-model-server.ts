/** A pretend local model for tests: it answers one chat call on this machine. `seen` holds what it was sent. It judges nothing itself. */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Ad { readonly title: string; readonly task: string; readonly terms: string }
/** `answer` gives the text of the model, or a status code. */
export async function pretendModel(answer: (ad: Ad, call: number) => string | number) {
  const seen: { readonly model: string; readonly system: string; readonly ad: Ad }[] = [];
  const server = http.createServer((request, response) => {
    let body = ""; request.on("data", chunk => { body += String(chunk); }); request.on("end", () => {
      const { model, messages } = JSON.parse(body) as { model: string; messages: { content: string }[] };
      seen.push({ model, system: messages[0].content, ad: JSON.parse(messages[1].content) as Ad });
      const text = answer(seen.at(-1)!.ad, seen.length);
      response.writeHead(typeof text === "number" ? text : 200, { "content-type": "application/json" });
      response.end(JSON.stringify(typeof text === "number" ? {} : { choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] }));
    });
  });
  await new Promise<void>(done => { server.listen(0, "127.0.0.1", done); });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => done()); }) };
}
export const fits = (change: Record<string, unknown> = {}) => JSON.stringify({ same_work: true, other_duties: false, paid_on_acceptance: true, needs: [], ...change });
