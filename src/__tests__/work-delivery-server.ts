/** The way back of a pretend source (E4f.2). It takes packages, keeps books of its own and answers for them, so that no test has to believe the program. It stands
 * in for the handler of `pretendSource`, which only gives pages. */
import { createHash } from "node:crypto";
import type http from "node:http";
import type { Reply } from "./work-source-server.js";

export interface Post { readonly key: string; readonly request: string; readonly sha256: string; readonly type: string; readonly archive: Buffer; readonly atMs: number }
/** `lose`: it has the package, and its answer gets lost. `drop`: the line breaks before it has anything. `refuse`: it will not take it. Null: all is well. */
export type Turn = Reply | "lose" | "drop" | "refuse" | null;
export const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
export function takesPackages(server: http.Server, pages: (cursor: string | null) => object) {
  const it = {
    /** What it has, by key: the first package under each key and its word about it, which stays the same. */
    kept: new Map<string, { readonly post: Post; readonly said: object }>(),
    /** Every package that reached it, also a second time, and the keys of every question. */
    posts: [] as Post[], asked: [] as string[][], calls: [] as string[],
    /** What happens to the next package or question. */
    turn: (_post: Post): Turn | Promise<Turn> => null, question: (_keys: string[]): Reply | "drop" | null => null,
    /** What a receipt says besides the package itself. */
    more: { payer: null, cents: null } as Record<string, unknown>,
    word: (key: string): object => it.kept.get(key)?.said ?? { key, state: "unknown" },
    /** What a test found wrong about a package when it arrived. */
    wrong: [] as unknown[],
  };
  server.removeAllListeners("request");
  server.on("request", async (request: http.IncomingMessage, response: http.ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://source"), parts: Buffer[] = [], say = (reply: object) => {
      const raw = "body" in reply ? reply as Reply : { body: JSON.stringify(reply) };
      response.writeHead(raw.status ?? 200, { "content-type": "application/json", ...raw.headers }); response.end(raw.body);
    };
    it.calls.push(`${request.method} ${url.pathname}`);
    try { for await (const part of request) parts.push(part as Buffer); } catch { return; }
    if (url.pathname !== "/v1/deliveries") return say(pages(url.searchParams.get("cursor")));
    if (request.method === "GET") {
      const keys = url.searchParams.get("keys")?.split(",") ?? []; it.asked.push(keys);
      const other = it.question(keys); if (other === "drop") return void request.socket.destroy();
      return say(other ?? { deliveries: keys.map(it.word) });
    }
    const archive = Buffer.concat(parts), head = (name: string) => String(request.headers[name]);
    const post: Post = { key: head("idempotency-key"), request: decodeURIComponent(head("work-request")), sha256: head("work-sha256"), type: head("content-type"), archive, atMs: Date.now() };
    it.posts.push(post); let turn: Turn = "drop"; try { turn = await it.turn(post); } catch (error) { it.wrong.push(error); } if (turn === "drop") return void request.socket.destroy();
    if (turn && typeof turn === "object") return say(turn);
    if (!it.kept.has(post.key)) it.kept.set(post.key, { post, said: turn === "refuse" ? { key: post.key, state: "refused", reason: "not_wanted" } : {
      key: post.key, state: "received", answer: null, payment: null,
      receipt: { id: `receipt-${it.kept.size + 1}`, request: post.request, sha256: hash(archive), bytes: archive.length, at: `${new Date(Date.now()).toISOString().slice(0, 16)}Z`, ...it.more } } });
    if (turn === "lose") return void request.socket.destroy();
    say(it.word(post.key));
  });
  return it;
}
