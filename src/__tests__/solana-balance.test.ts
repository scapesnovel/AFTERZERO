// The real Solana client against an RPC server on this machine. The client is not
// mocked, so this shows that it still works after its packages are updated.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsdcBalance } from "../conway/x402.js";

const OWNER = "7S3P4HxJpyyigGzodYwHtCxZyUQe9JiBMHyRWXArAaKv";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

interface RpcRequest {
  id: string;
  method: string;
  params: unknown[];
}

let server: Server;
let requests: RpcRequest[];
let answer: (request: RpcRequest) => { status?: number; body: string };

function result(request: RpcRequest, value: unknown) {
  return { body: JSON.stringify({ jsonrpc: "2.0", id: request.id, result: value }) };
}

function tokenAccount(pubkey: string, amount: string, uiAmount: number) {
  return {
    pubkey,
    account: {
      executable: false,
      lamports: 2_039_280,
      owner: TOKEN_PROGRAM,
      rentEpoch: 0,
      data: {
        program: "spl-token",
        space: 165,
        parsed: {
          type: "account",
          info: {
            mint: USDC_MINT,
            owner: OWNER,
            state: "initialized",
            tokenAmount: { amount, decimals: 6, uiAmount, uiAmountString: String(uiAmount) },
          },
        },
      },
    },
  };
}

const balance = () => getUsdcBalance(OWNER, "solana:mainnet", "solana");

beforeEach(async () => {
  requests = [];
  server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => { body += chunk; });
    request.on("end", () => {
      const parsed = JSON.parse(body) as RpcRequest;
      requests.push(parsed);
      const { status = 200, body: text } = answer(parsed);
      response.writeHead(status, { "content-type": "application/json" }).end(text);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("SOLANA_RPC_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("Solana USDC balance through the real client", () => {
  it("asks for the USDC accounts of the wallet and adds them up", async () => {
    answer = (request) => result(request, {
      context: { slot: 1 },
      value: [
        tokenAccount("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", "12500000", 12.5),
        tokenAccount("4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", "250000", 0.25),
      ],
    });

    await expect(balance()).resolves.toBe(12.75);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: "getTokenAccountsByOwner",
      params: [OWNER, { mint: USDC_MINT }, { commitment: "confirmed", encoding: "jsonParsed" }],
    });
  });

  it("reads a wallet that has no USDC account as zero", async () => {
    answer = (request) => result(request, { context: { slot: 1 }, value: [] });
    await expect(balance()).resolves.toBe(0);
    expect(requests).toHaveLength(1);
  });

  it.each<[string, (request: RpcRequest) => { status?: number; body: string }]>([
    ["an RPC error", (request) => ({
      body: JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32005, message: "Node is behind" } }),
    })],
    ["a server error", () => ({ status: 500, body: "unavailable" })],
    ["an answer that is not JSON", () => ({ body: "<html></html>" })],
    ["an answer without accounts", (request) => result(request, { context: { slot: 1 } })],
  ])("fails on %s and never reports zero", async (_name, reply) => {
    answer = reply;
    await expect(balance()).rejects.toThrow(/^Solana USDC balance check failed: /);
    expect(requests).toHaveLength(1);
  });

  it("fails when the server cannot be reached", async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await expect(balance()).rejects.toThrow(/^Solana USDC balance check failed: /);
    expect(requests).toHaveLength(0);
  });

  it("refuses an address that is not a public key before asking anything", async () => {
    await expect(getUsdcBalance("0x0000000000000000000000000000000000000001", "solana:mainnet", "solana"))
      .rejects.toThrow(/^Solana USDC balance check failed: /);
    expect(requests).toHaveLength(0);
  });
});
