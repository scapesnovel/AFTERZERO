/** Questions to the one node that the operator names, over Node's own client: no redirect, proxy or second
 * node. Every failure is a fixed text with at most a number in it. The address of a node can hold a
 * password and its words can be anything, so neither ever leaves this file. */
import http from "node:http";
import https from "node:https";
import { setTimeout as pause } from "node:timers/promises";
import { runtimeEnv } from "../runtime-env.js";

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MINUTE_MS = 60_000;
/** Seconds before each further attempt. A node may ask for more, up to half a minute. */
const WAITS = [1, 3, 9];
const LONGEST_WAIT = 30;
/** How nodes say "too many requests" when they do not use HTTP 429. */
const TOO_MANY = [429, -32007, -32016, -32029];

/** `busy` can pass on its own. `refused` was a no or took too long, but a smaller question may still work. */
export class NodeError extends Error {
  constructor(text: string, readonly kind: "busy" | "refused" | "wrong" = "wrong", readonly seconds = 0) { super(text); }
}
export interface BaseNode { call(method: string, ...params: unknown[]): Promise<unknown> }
export interface Block { readonly number: number; readonly ms: number }

export function broken(): never { throw new NodeError("The answer of the node makes no sense."); }

export function nodeUrl(): URL {
  const text = runtimeEnv("RPC_URL");
  if (!text) throw new NodeError("No node is named. Set AFTERZERO_RPC_URL to the https address of a Base node that you trust.");
  try {
    const url = new URL(text);
    if (url.protocol === "https:") return url;
    if (url.hostname === "localhost") url.hostname = "127.0.0.1";
    if (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "[::1]")) return url;
  } catch { /* Not repeated, see above. */ }
  throw new NodeError("AFTERZERO_RPC_URL must be an https address, or an http address on this machine.");
}

export function connectNode(url: URL): BaseNode {
  const secure = url.protocol === "https:";
  const agent = new (secure ? https : http).Agent({ keepAlive: true, maxSockets: 1 });
  const request = secure ? https.request : http.request;
  let id = 0;

  async function ask(body: string): Promise<unknown> {
    const deadline = AbortSignal.timeout(TIMEOUT_MS);
    const chunks: Buffer[] = [];
    let reply: http.IncomingMessage;
    try {
      reply = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const req = request(url, {
          agent, method: "POST", signal: deadline,
          headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body), "User-Agent": "afterzero" },
        }, resolve);
        req.on("error", reject);
        req.end(body);
      });
      let size = 0;
      for await (const chunk of reply) {
        size += chunk.length;
        if (size > MAX_BYTES) throw new NodeError("The answer of the node is too large.", "refused");
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof NodeError) throw error;
      throw deadline.aborted ? new NodeError("The node did not answer in time.", "refused")
        : new NodeError("The node cannot be reached.", "busy");
    }
    const status = reply.statusCode ?? 0;
    const failed = `The node answered with HTTP status ${status}.`;
    if (status === 429 || status >= 500) throw new NodeError(failed, "busy", Number(reply.headers["retry-after"]) || 0);
    let answer: { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: { code?: unknown } } | null = null;
    try { answer = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* Judged below. */ }
    if (answer?.error) {
      const code = Number.isSafeInteger(answer.error.code) ? Number(answer.error.code) : 0;
      throw new NodeError(`The node refused with error ${code}.`, TOO_MANY.includes(code) ? "busy" : "refused");
    }
    if (status !== 200) throw new NodeError(failed, "refused");
    if (answer?.jsonrpc !== "2.0" || answer.id !== id || answer.result === undefined) broken();
    return answer.result;
  }

  return {
    async call(method, ...params) {
      const body = JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params });
      for (let attempt = 0; ; attempt++) {
        try { return await ask(body); }
        catch (error) {
          if (!(error instanceof NodeError) || error.kind !== "busy" || attempt === WAITS.length) throw error;
          await pause(1_000 * Math.min(LONGEST_WAIT, Math.max(WAITS[attempt], error.seconds)));
        }
      }
    },
  };
}

export function quantity(value: unknown): bigint {
  return typeof value === "string" && /^0x[0-9a-f]{1,64}$/i.test(value) ? BigInt(value) : broken();
}

export function whole(value: unknown): number {
  const number = Number(quantity(value));
  return Number.isSafeInteger(number) ? number : broken();
}

export async function readBlock(node: BaseNode, at: number | "latest" | "finalized"): Promise<Block> {
  const block = await node.call("eth_getBlockByNumber", typeof at === "number" ? `0x${at.toString(16)}` : at, false) as
    { number?: unknown; timestamp?: unknown } | null;
  const number = whole(block?.number), ms = whole(block?.timestamp) * 1_000;
  if (typeof at === "number" && number !== at) broken();
  if (ms > Date.now() + 2 * MINUTE_MS) {
    throw new NodeError("The node reports a block from the future, or the clock of this machine is wrong.");
  }
  return { number, ms };
}

export async function readHead(node: BaseNode): Promise<Block> {
  const head = await readBlock(node, "latest");
  if (Date.now() - head.ms > 10 * MINUTE_MS) {
    throw new NodeError("The newest block of the node is more than ten minutes old, or the clock of this machine is wrong.");
  }
  return head;
}
