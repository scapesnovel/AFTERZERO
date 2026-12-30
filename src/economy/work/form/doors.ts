/** The two doors of the order form (O1), both on this machine only: one for customers, which a proxy will bring to the outside, and one for AFTERZERO's own work
 * program. Neither ever answers for the other. No word of a customer goes into an answer but his own page, and none into a log. */
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { StageAway } from "../../isolate.js";
import { PER_QUESTION } from "../deliveries-http.js";
import { PACKAGE_BYTES } from "../delivery-records.js";
import { between, exact } from "../rules.js";
import { PER_PAGE, SOURCE_HTTP } from "../source.js";
import { expect, FileRefused, ORDER_BYTES } from "./check.js";
import { FORM_CSS, formPage, missingPage, orderPage, termsPage } from "./pages.js";
import { FORM_SCRIPT } from "./script.js";
import type { FormStore, NewOrder, Way } from "./store.js";
import { PRICE, requestOf } from "./text.js";

/** The server stands still while the tool runs, so its runs are few: for one connection and for all, in ten minutes. */
export const TRIES = Object.freeze({ perConnection: 6, all: 60, ms: 600_000 });
type Answer = { readonly status: number; readonly type: string; readonly body: string | Buffer; readonly more?: Readonly<Record<string, string>> };
const json = (status: number, value: unknown): Answer => ({ status, type: "application/json", body: JSON.stringify(value) });
const html = (status: number, body: string): Answer => ({ status, type: "text/html; charset=utf-8", body });
const text = (check: RegExp) => (value: unknown) => typeof value === "string" && check.test(value);
const GUARDS = {
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "no-store", "cross-origin-opener-policy": "same-origin", "cross-origin-resource-policy": "same-origin",
};
/** Only the page of an order holds a form that goes without a script: "No thanks". */
const OWN_FORM = { "content-security-policy": GUARDS["content-security-policy"].replace("form-action 'none'", "form-action 'self'") };
const WAYS: Readonly<Record<Exclude<Way, "yours">, readonly [number, string]>> = {
  room: [503, "The form is full at the moment. Your file was not taken. Please come back later."],
  sum: [409, "This sum was just taken by another order of the same wallet. Here is a new one. Please press the button again."],
  seen: [409, "This file was ordered before with the same choices. The same file cannot be ordered twice."],
};

/** The whole body, or null when it is larger than allowed or breaks off. */
async function bodyOf(request: http.IncomingMessage, max: number): Promise<Buffer | null> {
  if (Number(request.headers["content-length"] ?? 0) > max) return null;
  const parts: Buffer[] = []; let size = 0;
  try { for await (const part of request as AsyncIterable<Buffer>) { size += part.length; if (size > max) return null; parts.push(part); } } catch { return null; }
  return Buffer.concat(parts);
}
/** Where a customer comes from, as the proxy on this machine adds it at the end. A home has one IPv6 network and many addresses in it. */
export function connectionOf(request: http.IncomingMessage): string {
  const named = String(request.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim(), given = net.isIP(named) ? named : request.socket.remoteAddress ?? "none";
  const address = given.toLowerCase().replace(/^::ffff:(?=[0-9.]+$)/, "");
  if (net.isIP(address) !== 6) return address;
  const [front, back] = address.split("::"), left = front ? front.split(":") : [], right = back ? back.split(":") : [];
  const all = back === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return all.slice(0, 4).map(part => part.replace(/^0+(?=.)/, "")).join(":");
}

export class FormDoors {
  readonly #tries: { readonly at: number; readonly connection: string }[] = [];
  constructor(private readonly store: FormStore, private readonly tool: typeof expect = expect) {}

  /** Counts a run of the tool, or says that there were too many. */
  #try(connection: string): boolean {
    const since = Date.now() - TRIES.ms;
    while (this.#tries.length && (this.#tries[0].at <= since || this.#tries[0].at > Date.now())) this.#tries.shift();
    if (this.#tries.length >= TRIES.all || this.#tries.filter(each => each.connection === connection).length >= TRIES.perConnection) return false;
    this.#tries.push({ at: Date.now(), connection }); return true;
  }
  async #order(request: http.IncomingMessage): Promise<Answer> {
    if (!/^application\/json(;|$)/i.test(request.headers["content-type"] ?? "")) return json(415, { error: "This form takes its own orders only." });
    const body = await bodyOf(request, ORDER_BYTES + 1_000), wrong = json(400, { error: "The order is not complete. Check the wallet: 0x and 40 characters." });
    if (!body) return json(413, { error: "The chosen columns hold too much text. Split the file into two." });
    let given: unknown;
    try { given = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); } catch { return wrong; }
    if (!exact(given, { page: text(/^[0-9a-f]{64}$/), input: value => typeof value === "string", payer: text(/^0x[0-9a-f]{40}$/), cents: between(PRICE.min, PRICE.max), agreed: value => value === true })) return wrong;
    const order = { ...given, connection: connectionOf(request) } as unknown as NewOrder;
    const answer = (way: Way | null): Answer | null => {
      if (way === null) return null;
      if (way === "yours") return json(200, {});
      const [status, error] = WAYS[way], cents = way === "sum" ? this.store.freeSum(order.payer) : null;
      return way === "sum" && cents === null ? json(...WAYS.room.map((each, i) => i ? { error: each } : each) as [number, unknown]) : json(status, { error, ...cents === null ? {} : { cents } });
    };
    const before = answer(this.store.way(order));
    if (before) return before;
    try {
      const expected = this.tool(order.input, () => { if (!this.#try(order.connection)) throw new TooMany(); });
      return answer(this.store.add(order, `f-${randomBytes(12).toString("hex")}`, expected)) ?? json(201, {});
    } catch (error) {
      if (error instanceof FileRefused) return json(422, { error: error.message });
      if (error instanceof TooMany) return json(429, { error: "Too many files were tried in the last minutes. Please try again in ten minutes." });
      if (error instanceof StageAway) return json(503, { error: "The file could not be checked at this moment. Please press the button again." });
      throw error;
    }
  }
  async customer(request: http.IncomingMessage): Promise<Answer> {
    const path = request.url ?? "/", order = /^\/o\/([0-9a-f]{64})(|\/no|\/files\.zip)$/.exec(path), only = (method: string): Answer | null => request.method === method ? null : { ...html(405, missingPage()), more: { allow: method } };
    if (path === "/order") return only("POST") ?? this.#order(request);
    if (order?.[2] === "/no") return only("POST") ?? (this.store.decline(order[1]) ? { ...html(303, ""), more: { location: `/o/${order[1]}` } } : html(404, missingPage()));
    if (!order && !["/", "/terms", "/form.js", "/form.css"].includes(path)) return html(404, missingPage());
    const no = only("GET");
    if (no) return no;
    if (path === "/form.js") return { status: 200, type: "text/javascript; charset=utf-8", body: FORM_SCRIPT };
    if (path === "/form.css") return { status: 200, type: "text/css; charset=utf-8", body: FORM_CSS };
    if (path === "/terms") return html(200, termsPage());
    if (!order) return html(200, formPage(PRICE.min + Math.floor(Math.random() * (PRICE.max - PRICE.min + 1))));
    if (order[2]) {
      const files = this.store.files(order[1]);
      return files ? { status: 200, type: "application/zip", body: files, more: { "content-disposition": 'attachment; filename="clean-orders.zip"' } } : html(404, missingPage());
    }
    const shown = this.store.show(order[1]);
    return shown ? { ...html(200, orderPage(shown, this.store.till(), `/o/${order[1]}`)), more: OWN_FORM } : html(404, missingPage());
  }

  #requests(cursor: string | null): Answer {
    if (cursor !== null && !/^[1-9][0-9]{0,14}$/.test(cursor)) return json(400, {});
    const requests: string[] = []; let last = 0, size = 100, next: string | null = null;
    for (const order of this.store.waiting(Number(cursor ?? 0))) {
      const line = JSON.stringify({ id: order.number, ...requestOf(order) }), bytes = Buffer.byteLength(line) + 1;
      if (requests.length === PER_PAGE || size + bytes > SOURCE_HTTP.maxBytes) { next = String(last); break; }
      requests.push(line); size += bytes; last = order.id;
    }
    return { status: 200, type: "application/json", body: `{"requests":[${requests.join()}],"next":${JSON.stringify(next)}}` };
  }
  async #delivery(request: http.IncomingMessage): Promise<Answer> {
    const head = (name: string) => String(request.headers[name] ?? ""), key = head("idempotency-key"), made = head("work-sha256"); let number: string;
    try { number = decodeURIComponent(head("work-request")); } catch { return json(400, {}); }
    if (!/^[0-9a-f]{64}$/.test(key) || !/^[0-9a-f]{64}$/.test(made) || !number || head("content-type") !== "application/zip") return json(400, {});
    const archive = await bodyOf(request, PACKAGE_BYTES);
    if (!archive) return json(413, {});
    if (createHash("sha256").update(archive).digest("hex") !== made) return json(400, {});
    return json(200, this.store.receive({ key, number, sha256: made, archive }));
  }
  /** `host` is the exact name of this door. Another name means that a web page sent somebody's browser here. */
  async afterzero(request: http.IncomingMessage, host: string): Promise<Answer> {
    if (request.headers.host !== host || request.headers.origin !== undefined) return json(403, {});
    const url = new URL(request.url ?? "/", `http://${host}`), asked = [...url.searchParams.keys()].join();
    if (url.pathname === "/v1/requests") return request.method !== "GET" ? json(405, {}) : asked === "" || asked === "cursor" ? this.#requests(url.searchParams.get("cursor")) : json(400, {});
    if (url.pathname !== "/v1/deliveries") return json(404, {});
    if (request.method === "POST" && asked === "") return this.#delivery(request);
    if (request.method !== "GET") return json(405, {});
    const keys = asked === "" ? [] : asked === "keys" ? url.searchParams.get("keys")!.split(",") : [""];
    if (keys.length > PER_QUESTION || new Set(keys).size !== keys.length || !keys.every(key => /^[0-9a-f]{64}$/.test(key))) return json(400, {});
    return json(200, { deliveries: keys.map(key => this.store.said(key)) });
  }
}
class TooMany extends Error {}

/** Opens one door on the loopback address. Port 0 takes a free one. */
export async function openDoor(port: number, handle: (request: http.IncomingMessage, host: string) => Promise<Answer>, failed: () => void): Promise<{ readonly origin: string; close(): Promise<void> }> {
  let host = "";
  const server = http.createServer({ requestTimeout: 20_000, headersTimeout: 10_000, keepAliveTimeout: 5_000, maxHeaderSize: 8_192 }, async (request, response) => {
    let answer: Answer;
    try { answer = await handle(request, host); } catch { failed(); answer = json(500, { error: "Something went wrong here. Please try again later." }); }
    // A body that was not read to its end leaves nothing behind for the next request on this line.
    const more = request.complete ? {} : { connection: "close" };
    response.writeHead(answer.status, { ...GUARDS, "content-type": answer.type, "content-length": Buffer.byteLength(answer.body), ...answer.more, ...more });
    response.end(answer.body, () => { if (!request.complete) request.socket.destroySoon(); });
  });
  server.maxConnections = 100;
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  host = `127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  return { origin: `http://${host}`, close: () => new Promise(resolve => { server.close(() => resolve()); server.closeAllConnections(); }) };
}
