/** Reading the wallet from a pretend node on this machine. Disposable wallets, no real network. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import Database from "better-sqlite3";
import { createPublicClient, erc20Abi, http, parseAbiItem, type Address } from "viem";
import { base } from "viem/chains";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveNewLocalConfig } from "../config.js";
import { getOrCreateLocalIdentity } from "../identity/local.js";
import { StructuredLogger } from "../observability/logger.js";
import { OwnWalletError, parseOwnWalletCommand, runOwnWalletCommand } from "../own-wallet/command.js";
import { NETWORKS } from "../own-wallet/history.js";
import { connectNode, nodeUrl } from "../own-wallet/node.js";
import { stateDirLocations } from "../state-dir.js";
import { createDatabase } from "../state/database.js";
import { say, startPretendNode, type PretendNode, type Question } from "./base-node.js";

vi.mock("node:timers/promises", async original => ({
  ...await original<typeof import("node:timers/promises")>(), setTimeout: vi.fn(async () => {}),
}));

const payer = "0x1111111111111111111111111111111111111111", supplier = "0x2222222222222222222222222222222222222222";
const [{ usdc: USDC }, { usdc: TEST_USDC }] = NETWORKS;
const UNKNOWN = "The balance is unknown.", KEPT = "The last good reading is unchanged.";
let root: string, state: string, node: PretendNode, address: Address;

/** What the operator would read. */
async function run(...options: string[]) {
  return JSON.parse(JSON.stringify(await runOwnWalletCommand(parseOwnWalletCommand(options)))) as Record<string, unknown>;
}
const files = () => [path.join(root, "agent.wallet"), "--key-file", path.join(root, "operator.key")];
const balances = async (...options: string[]) => (await run(...options)).balances as Record<string, unknown>[] | undefined;
function rows<T>(sql: string): T[] {
  const db = new Database(path.join(state, "state.db"), { readonly: true });
  try { return db.prepare<[], T>(sql).all(); } finally { db.close(); }
}
const recorded = () => rows<{ block: number }>("SELECT block FROM wallet_transfers ORDER BY id").map(each => each.block);
const paid = (block: number, units: bigint, token?: Address) => ({ from: payer, to: address, units, block, token }) as const;
function grow(blocks: number) {
  node.grow(blocks);
  vi.setSystemTime(node.headMs);
}
/** The searched block ranges for money coming in. */
function searches() {
  const filters = node.asked.filter(each => each.method === "eth_getLogs")
    .map(each => each.params[0] as { fromBlock: string; toBlock: string; topics: (string | null)[] });
  return filters.filter(each => each.topics[1] === null).map(each => [Number(each.fromBlock), Number(each.toBlock)]);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.mocked(pause).mockClear();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wallet-sync-")));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { mode: 0o700 });
  fs.writeFileSync(path.join(root, "operator.key"), randomBytes(32), { mode: 0o600 });
  vi.stubEnv("HOME", home);
  vi.stubEnv("AUTOMATON_RPC_URL", "");
  state = stateDirLocations(home).current;
  saveNewLocalConfig();
  const db = createDatabase(path.join(state, "state.db"));
  try { getOrCreateLocalIdentity(db); } finally { db.close(); }
  await run("create", ...files());
  address = (await run("verify", ...files())).address as Address;
  node = await startPretendNode();
  vi.stubEnv("AFTERZERO_RPC_URL", node.url);
});
afterEach(async () => {
  await node.stop();
  StructuredLogger.resetSink();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  fs.rmSync(root, { recursive: true, force: true });
});

it("finds each transfer once, in both directions and over every block, and ignores what is not money", async () => {
  node.payments = [
    paid(20_000, 12_500_000n),
    { from: address, to: supplier, units: 2_000_001n, block: 30_001 },
    paid(49_000, 1n), paid(49_001, 7_000_000n),
    paid(20_000, 0n), // Nothing, from an address that only wants to be seen.
    paid(20_000, 9_000_000n, TEST_USDC), // Another contract with the same event.
    { from: address, to: address, units: 3_000_000n, block: 20_001 },
    { from: payer, to: supplier, units: 4_000_000n, block: 20_001 },
  ];
  node.wei = 1_234_000_000_000_000n;
  const synced = await run("sync");
  const at = (block: number) => new Date(node.ms(block)).toISOString();
  expect(synced).toEqual({ action: "sync", wallet: "ready", address, receives: "USDC on Base", createdAt: expect.any(String),
    backupTestedAt: expect.any(String), keyFile: "present", balances: [{ network: "Base", usdc: "17.50", eth: "0.001234",
      asOf: at(50_000), block: 50_000, records: "match the balance", notFinal: { in: "7.00", out: "0.00" }, latestTransfers: [
        { id: 3, direction: "in", usdc: "0.000001", at: at(49_000), counterparty: payer, transaction: node.hash(2) },
        { id: 2, direction: "out", usdc: "2.000001", at: at(30_001), counterparty: supplier, transaction: node.hash(1) },
        { id: 1, direction: "in", usdc: "12.50", at: at(20_000), counterparty: payer, transaction: node.hash(0) }] }] });
  const ranges = searches().filter(([from, to]) => to - from < node.range); // Larger ones were refused.
  expect([ranges[0][0], ranges.at(-1)?.[1]]).toEqual([1, 50_000]);
  for (const [i, [from]] of ranges.entries()) if (i) expect(from).toBe(ranges[i - 1][1] + 1);
  const { action, ...status } = synced;
  expect(await run()).toEqual(status);
  expect(recorded()).toEqual([20_000, 30_001, 49_000]);
});

it("records a transfer only when its block is final", async () => {
  node.payments = [paid(49_990, 5_000_000n)];
  expect(await balances("sync")).toMatchObject([{ usdc: "5.00", notFinal: { in: "5.00" }, latestTransfers: [] }]);
  expect(recorded()).toEqual([]);
  grow(989);
  expect(await balances("sync")).toMatchObject([{ usdc: "5.00", notFinal: { in: "5.00" }, latestTransfers: [] }]);
  grow(1);
  node.asked = [];
  const [last] = await balances("sync") ?? [];
  expect(last).toMatchObject({ usdc: "5.00", records: "match the balance", latestTransfers: [{ id: 1, usdc: "5.00" }] });
  expect(last).not.toHaveProperty("notFinal");
  expect(searches()).toEqual([[49_990, 49_990], [49_991, 50_990]]);
});

it("starts one day before the wallet was made and finds the search limit of the node", async () => {
  Object.assign(node, { head: 5_000_000, final: 4_999_000, range: 700 });
  const made = 5_000_000 - 432_000; // One day of blocks.
  node.payments = [paid(made + 5, 1_000_000n), paid(4_999_900, 2_000_000n)];
  expect(await balances("sync")).toMatchObject([{ usdc: "3.00", records: "match the balance", notFinal: { in: "2.00" } }]);
  const ranges = searches();
  expect(ranges[0][0]).toBeLessThanOrEqual(made);
  expect(ranges[0][0]).toBeGreaterThan(made - 432_000);
  const sizes = ranges.map(([from, to]) => to - from + 1);
  expect(sizes.slice(0, 8)).toEqual([50_000, 25_000, 12_500, 6_250, 3_125, 1_563, 782, 391]);
  expect(Math.max(...sizes.slice(7))).toBe(391);
});

it("goes on where it was interrupted, with every transfer once", async () => {
  node.payments = [paid(3_000, 1_000_000n), paid(3_000, 2_000_000n), paid(30_000, 3_000_000n)];
  let left = 21; // Five refusals until the search is small enough, then eight pieces of 1,532 blocks.
  node.instead = ({ method }, reply) => {
    if (method !== "eth_getLogs" || left-- > 0) return false;
    reply.socket?.destroy();
    return true;
  };
  await expect(run("sync")).rejects.toThrow(`${UNKNOWN} The node cannot be reached. ${KEPT}`);
  expect(recorded()).toEqual([3_000, 3_000]);
  expect(await balances()).toBeUndefined();
  node.instead = undefined;
  node.asked = [];
  expect(await balances("sync")).toMatchObject([{ usdc: "6.00", records: "match the balance" }]);
  expect(searches()[0][0]).toBe(8 * 1_532 + 1);
  expect(recorded()).toEqual([3_000, 3_000, 30_000]);
});

it("says when the records do not explain the balance, and searches the same blocks again", async () => {
  node.payments = [paid(3_000, 1_000_000n)];
  await run("sync");
  grow(2_000);
  node.payments.push(paid(50_100, 2_000_000n));
  node.instead = (question, reply) => question.method === "eth_getLogs" && say(reply, question, { result: [] });
  for (let i = 0; i < 2; i++) {
    node.asked = [];
    expect(await balances("sync")).toMatchObject([{ usdc: "3.00", records: expect.stringContaining("do not match") }]);
    expect(searches()[0]).toEqual([49_001, 51_000]);
  }
  node.instead = undefined;
  expect(await balances("sync")).toMatchObject([{ usdc: "3.00", records: "match the balance" }]);
  expect(recorded()).toEqual([3_000, 50_100]);
});

it("keeps test money apart and marks it", async () => {
  node.payments = [paid(3_000, 1_000_000n, USDC), paid(3_000, 900_000_000n, TEST_USDC)];
  node.chainId = 84532;
  const test = { network: "Base Sepolia (test network, no value)", usdc: "900.00", records: "match the balance" };
  expect(await balances("sync")).toMatchObject([test]);
  node.chainId = 8453;
  expect(await balances("sync")).toMatchObject([{ network: "Base", usdc: "1.00", latestTransfers: [{ usdc: "1.00" }] }, test]);
  expect(rows("SELECT chain_id FROM wallet_transfers ORDER BY id")).toEqual([{ chain_id: 84532 }, { chain_id: 8453 }]);
});

it("does not count anything twice when two run at the same time", async () => {
  node.payments = [paid(3_000, 1_000_000n), paid(30_000, 2_000_000n), paid(49_500, 4_000_000n)];
  const results = await Promise.allSettled([run("sync"), run("sync"), run("sync")]);
  const refused = results.flatMap(each => each.status === "rejected" ? [String(each.reason.message)] : []);
  expect(refused.length).toBeLessThan(3);
  for (const text of refused) expect(text).toBe(`${UNKNOWN} Another sync is running, or this node is behind the one before. Try again in a moment. ${KEPT}`);
  expect(await balances("sync")).toMatchObject([{ usdc: "7.00", records: "match the balance" }]);
  expect(recorded()).toEqual([3_000, 30_000]);
});

it("needs a wallet with a tested backup", async () => {
  const db = new Database(path.join(state, "state.db"));
  db.exec("DROP TRIGGER own_wallet_fixed; UPDATE own_wallet SET tested_ms = NULL");
  db.exec(rowsOf("own_wallet_fixed"));
  await expect(run("sync")).rejects.toThrow(/^Test the backup before anything is paid in/);
  db.exec("DROP TRIGGER own_wallet_no_delete; DELETE FROM own_wallet");
  db.exec(rowsOf("own_wallet_no_delete"));
  db.close();
  await expect(run("sync")).rejects.toThrow(/^There is no wallet yet/);
  expect(node.asked).toEqual([]);
});
/** The shipped text of a guard, from an untouched database. */
function rowsOf(trigger: string): string {
  const db = createDatabase(path.join(root, "untouched.db"));
  try { return db.raw.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE name = ?").pluck().get(trigger) ?? ""; }
  finally { db.close(); }
}

describe("a node that cannot be trusted with an answer", () => {
  const change = (method: string, result: unknown) => (question: Question, reply: Parameters<typeof say>[0]) =>
    question.method === method && say(reply, question, { result });
  /** Change every log on the way. */
  const logs = (changed: object) => (question: Question, reply: Parameters<typeof say>[0]) => {
    if (question.method !== "eth_getLogs") return false;
    const good = { address: USDC, topics: [TRANSFER, topic(payer), topic(address)], data: `0x${"0".repeat(63)}1`,
      blockNumber: (question.params[0] as { fromBlock: string }).fromBlock, transactionHash: node.hash(77), logIndex: "0x0" };
    return say(reply, question, { result: [{ ...good, ...changed }] });
  };
  const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
  const topic = (who: string) => `0x${"0".repeat(24)}${who.slice(2).toLowerCase()}`;
  const senseless = "The answer of the node makes no sense.";
  const cases: [string, string, () => void][] = [
    ["another network", "The node is on another network. Name one for Base or for its test network Base Sepolia.", () => { node.chainId = 1; }],
    ["an old block", "The newest block of the node is more than ten minutes old, or the clock of this machine is wrong.",
      () => { vi.setSystemTime(node.headMs + 600_001); }],
    ["a block from the future", "The node reports a block from the future, or the clock of this machine is wrong.",
      () => { vi.setSystemTime(node.headMs - 120_001); }],
    ["no final block for a day", "The node has not reported a final block for more than a day.", () => { Object.assign(node, { head: 500_000, final: 67_990 }); }],
    ["a final block after the newest", senseless, () => { node.final = node.head; node.instead = (question, reply) =>
      question.params[0] === "latest" && say(reply, question, { result: { number: "0xc34f", timestamp: `0x${(node.headMs / 1_000).toString(16)}` } }); }],
    ["a block it does not have", senseless, () => { node.instead = change("eth_getBlockByNumber", null); }],
    ["a redirect", "The node answered with HTTP status 302.", () => { node.instead = (_, reply) =>
      { reply.writeHead(302, { location: `${node.url}elsewhere` }).end(); return true; }; }],
    ["a web page", senseless, () => { node.instead = (_, reply) => { reply.end("<html>secret</html>"); return true; }; }],
    ["a locked door", "The node answered with HTTP status 401.", () => { node.instead = (_, reply) => { reply.writeHead(401).end("secret"); return true; }; }],
    ["a crash", "The node answered with HTTP status 500.", () => { node.instead = (_, reply) => { reply.writeHead(500).end("secret"); return true; }; }],
    ["a refusal", "The node refused with error -32601.", () => { node.instead = (question, reply) =>
      say(reply, question, { error: { code: -32601, message: "secret" } }); }],
    ["a refusal without a number", "The node refused with error 0.", () => { node.instead = (question, reply) =>
      say(reply, question, { error: { code: "secret" } }, 400); }],
    ["no search at all", "The node allows no search for transfers (eth_getLogs), or only in very few blocks. Name one that allows 1,000 or more.",
      () => { node.range = 0; }],
    ["the answer to another question", senseless, () => { node.instead = (question, reply) => say(reply, question, { id: 0, result: "0x2105" }); }],
    ["another protocol", senseless, () => { node.instead = (question, reply) => say(reply, question, { jsonrpc: "1.0", result: "0x2105" }); }],
    ["no answer at all", senseless, () => { node.instead = (question, reply) => say(reply, question, {}); }],
    ["a balance that is not a number", senseless, () => { node.instead = change("eth_call", "0x"); }],
    ["an impossible balance", senseless, () => { node.instead = change("eth_call", `0x${"f".repeat(64)}`); }],
    ["a text as ETH", senseless, () => { node.instead = change("eth_getBalance", "12"); }],
    ["no list of transfers", senseless, () => { node.instead = change("eth_getLogs", {}); }],
    ["an empty transfer", senseless, () => { node.instead = change("eth_getLogs", [null]); }],
    ["another coin", senseless, () => { node.instead = logs({ address: TEST_USDC }); }],
    ["another event", senseless, () => { node.instead = logs({ topics: [topic(payer), topic(payer), topic(address)] }); }],
    ["a transfer between others", senseless, () => { node.instead = logs({ topics: [TRANSFER, topic(payer), topic(supplier)] }); }],
    ["a transfer outside the search", senseless, () => { node.instead = logs({ blockNumber: "0x1" }); }],
    ["a withdrawn transfer", senseless, () => { node.instead = logs({ removed: true }); }],
    ["a transfer without a hash", senseless, () => { node.instead = logs({ transactionHash: "0x12" }); }],
    ["an impossible amount", senseless, () => { node.instead = logs({ data: `0x${"f".repeat(64)}` }); }],
    ["half an amount", senseless, () => { node.instead = logs({ data: "0x01" }); }],
  ];
  it.each(cases)("gives an unknown balance for %s and keeps the last reading", async (_, reason, damage) => {
    node.payments = [paid(3_000, 1_000_000n)];
    await run("sync");
    grow(10);
    const before = await run();
    damage();
    await expect(run("sync")).rejects.toThrow(new OwnWalletError(`${UNKNOWN} ${reason} ${KEPT}`));
    expect(await run()).toEqual(before);
    expect(recorded()).toEqual([3_000]);
  });

  it("asks a redirecting node only once and nothing else", async () => {
    node.instead = (_, reply) => { reply.writeHead(307, { location: `${node.url}elsewhere` }).end(); return true; };
    await expect(run("sync")).rejects.toThrow(/HTTP status 307/);
    expect(node.asked).toHaveLength(1);
  });

  it("gives up on silence and on an answer without end", async () => {
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    const limits = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => deadline(60));
    node.instead = () => true;
    await expect(run("sync")).rejects.toThrow(/did not answer in time/);
    node.instead = (_, reply) => { reply.write("{"); return true; };
    await expect(run("sync")).rejects.toThrow(/did not answer in time/);
    expect(node.asked).toHaveLength(2);
    expect(limits.mock.calls.every(([ms]) => ms === 20_000)).toBe(true);
    limits.mockRestore();
    node.instead = (_, reply) => { reply.end(Buffer.alloc(8 * 1024 * 1024 + 1, " ")); return true; };
    await expect(run("sync")).rejects.toThrow(/too large/);
    await node.stop();
    await expect(run("sync")).rejects.toThrow(/cannot be reached/);
  });

  it("asks for less when a large search takes too long", async () => {
    const deadline = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => deadline(500));
    node.payments = [paid(3_000, 1_000_000n)];
    node.range = 50_000;
    node.instead = ({ method, params }) => {
      if (method !== "eth_getLogs") return false;
      const { fromBlock, toBlock } = params[0] as { fromBlock: string; toBlock: string };
      return Number(toBlock) - Number(fromBlock) > 10_000;
    };
    expect(await balances("sync")).toMatchObject([{ usdc: "1.00", records: "match the balance" }]);
  });

  it("waits for a busy node, as long as it asks for but not for ever", async () => {
    const answers: ((question: Question, reply: Parameters<typeof say>[0]) => unknown)[] = [
      (_, reply) => reply.writeHead(429, { "retry-after": "2" }).end(),
      (question, reply) => say(reply, question, { error: { code: -32016 } }),
      (_, reply) => reply.writeHead(503, { "retry-after": "86400" }).end(),
    ];
    node.instead = (question, reply) => { const next = answers.shift(); next?.(question, reply); return !!next; };
    expect(await balances("sync")).toMatchObject([{ usdc: "0.00" }]);
    expect(vi.mocked(pause).mock.calls).toEqual([[2_000], [3_000], [30_000]]);
  });
});

describe("the address of the node", () => {
  it.each(["", "somewhere", "ftp://127.0.0.1/", "http://192.0.2.7:8545/secret", "http://localhost.example.com/", "http://127.0.0.2/", "file:///secret"])(
    "is refused before anything is read: %s", async url => {
      vi.stubEnv("AFTERZERO_RPC_URL", url);
      const error = await run("sync").catch((reason: unknown) => reason) as Error;
      expect(error).toBeInstanceOf(OwnWalletError);
      expect(error.message).toBe(`${UNKNOWN} ${url ? "AFTERZERO_RPC_URL must be an https address, or an http address on this machine."
        : "No node is named. Set AFTERZERO_RPC_URL to the https address of a Base node that you trust."} ${KEPT}`);
      expect(node.asked).toEqual([]);
    });

  it("may be on this machine, or anywhere with https", () => {
    for (const [url, used] of [["http://localhost:8545/", "http://127.0.0.1:8545/"], ["http://[::1]:8545/", undefined], ["https://node.example/v2/key", undefined]]) {
      vi.stubEnv("AFTERZERO_RPC_URL", url);
      expect(nodeUrl().href).toBe(used ?? url);
    }
  });

  it("is never repeated, although it can hold a password", async () => {
    const lines: string[] = [];
    StructuredLogger.setSink(entry => lines.push(JSON.stringify(entry)));
    vi.spyOn(console, "error").mockImplementation((...args) => { lines.push(args.join(" ")); });
    const url = new URL(node.url);
    Object.assign(url, { username: "operator", password: "pass-secret", pathname: "/v2/path-secret", search: "?key=query-secret" });
    vi.stubEnv("AFTERZERO_RPC_URL", url.href);
    const requests: string[] = [];
    node.instead = (_, __, request) => { requests.push(`${request.url} ${request.headers.authorization}`); return false; };
    lines.push(JSON.stringify(await run("sync")));
    const login = Buffer.from("operator:pass-secret").toString("base64");
    expect(new Set(requests)).toEqual(new Set([`/v2/path-secret?key=query-secret Basic ${login}`]));
    for (const reply of [500, 403]) {
      node.instead = (question, response) => say(response, question, { error: { code: reply, message: url.href } }, reply);
      lines.push(String((await run("sync").catch((error: unknown) => error) as Error).stack));
    }
    await node.stop();
    lines.push(String((await run("sync").catch((error: unknown) => error) as Error).stack));
    const text = lines.join("\n");
    expect(text).toContain("refused with error 403");
    for (const secret of ["pass-secret", "path-secret", "query-secret", "operator:", login, url.host]) expect(text).not.toContain(secret);
    const saved = fs.readdirSync(state).map(name => path.join(state, name)).filter(file => fs.statSync(file).isFile());
    for (const file of saved) expect(fs.readFileSync(file).includes("path-secret"), file).toBe(false);
  });
});

it("reads the pretend node as viem's own client does", async () => {
  node.payments = [paid(3_000, 1_500_000n), { from: address, to: supplier, units: 500_000n, block: 48_000 }];
  node.wei = 7n;
  const client = createPublicClient({ chain: base, transport: http(node.url, { retryCount: 0 }) });
  const blockNumber = BigInt(node.head);
  const own = connectNode(new URL(node.url));
  expect(await client.getChainId()).toBe(Number(await own.call("eth_chainId")));
  expect((await client.getBlock({ blockTag: "finalized" })).number).toBe(49_000n);
  const event = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
  const [found] = await client.getLogs({ address: USDC, event, args: { to: address }, fromBlock: 2_001n, toBlock: 4_000n, strict: true });
  expect(found).toMatchObject({ blockNumber: 3_000n, transactionHash: node.hash(0), args: { from: payer, to: address, value: 1_500_000n } });
  const units = await client.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [address], blockNumber });
  expect([units, await client.getBalance({ address, blockNumber })]).toEqual([1_000_000n, 7n]);
  expect(await balances("sync")).toMatchObject([{ usdc: "1.00", eth: "0.000000000000000007", latestTransfers: [{ usdc: "0.50" }, { usdc: "1.50" }] }]);
});
