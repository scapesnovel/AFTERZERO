// Keep real HTTP off provider networks. Unit tests can still install their own
// fetch mocks; local integration fixtures use loopback only.
import { Socket } from "node:net";

const local = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!local.has(url.hostname)) throw new Error("External fetch disabled in tests");
  return originalFetch(input, { ...init, redirect: "error" });
};

const connect = Socket.prototype.connect;
Socket.prototype.connect = new Proxy(connect, {
  apply(target, socket, args) {
    const options = Array.isArray(args[0]) ? args[0] : args;
    const [first, second] = options;
    const host = typeof first === "object" ? first.host : typeof second === "string" ? second : undefined;
    if (host && !local.has(host)) throw new Error("External socket disabled in tests");
    return Reflect.apply(target, socket, args);
  },
});
