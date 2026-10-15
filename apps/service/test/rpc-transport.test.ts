import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { encodeAbiParameters, encodeErrorResult, parseAbi } from "viem";
import { createApp } from "../src/index.js";

const environment = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local fixture", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const path = "/api/balance?chainId=31337&address=0x4444444444444444444444444444444444444444";
const rpcRequestSchema = z.object({ id: z.number(), method: z.string() });
afterEach(() => vi.restoreAllMocks());

function mockRpc(reply: (id: number, method: string) => Response) {
  const methods: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(new URL(String(input)).origin).toBe("http://127.0.0.1:8545");
    expect(init?.redirect).toBe("manual");
    if (typeof init?.body !== "string") throw new Error("Expected JSON RPC body");
    const { id, method } = rpcRequestSchema.parse(JSON.parse(init.body));
    methods.push(method);
    return reply(id, method);
  });
  return methods;
}
function rpcResult(id: number, method: string) {
  const values: Record<string, string> = {
    eth_chainId: "0x7a69",
    eth_blockNumber: "0x7b",
    eth_getBalance: "0x1",
  };
  const result = values[method];
  if (result === undefined) throw new Error("Unexpected RPC method");
  return Response.json({ jsonrpc: "2.0", id, result });
}

describe("real HTTP transport boundaries", () => {
  it("uses the configured read transport without following redirects", async () => {
    const methods = mockRpc(rpcResult);
    const response = await createApp().request(path, {}, environment);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ blockNumber: "123", balance: "1" });
    expect(methods).toEqual(["eth_chainId", "eth_blockNumber", "eth_getBalance"]);
  });
  it.each(["2", "1048577"])(
    "refuses oversized streamed RPC bodies and cancels reading (declared bytes: %s)",
    async (declaredBytes) => {
      let cancelled = false;
      const methods = mockRpc((id, method) => {
        if (method !== "eth_getBalance") return rpcResult(id, method);
        return new Response(
          new ReadableStream<Uint8Array>(
            {
              start(controller) {
                const json = JSON.stringify({ jsonrpc: "2.0", id, result: "0x1" });
                controller.enqueue(new TextEncoder().encode(json + " ".repeat(1_048_577)));
              },
              pull(controller) {
                controller.close();
              },
              cancel() {
                cancelled = true;
              },
            },
            { highWaterMark: 0 },
          ),
          { headers: { "Content-Type": "application/json", "Content-Length": declaredBytes } },
        );
      });
      const response = await createApp().request(path, {}, environment);
      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: { code: "rpc_read_failed", message: "RPC read failed" },
      });
      expect(cancelled).toBe(true);
      expect(methods).toEqual(["eth_chainId", "eth_blockNumber", "eth_getBalance"]);
    },
  );
  it("never follows contract-selected CCIP URLs or retries a callback at another block", async () => {
    const address = "0x4444444444444444444444444444444444444444";
    const origins: string[] = [];
    const calls: { data: string; block: string }[] = [];
    const lookup = encodeErrorResult({
      abi: parseAbi([
        "error OffchainLookup(address sender,string[] urls,bytes callData,bytes4 callbackFunction,bytes extraData)",
      ]),
      errorName: "OffchainLookup",
      args: [address, ["https://contract-selected.invalid/{data}"], "0xabcd", "0x12345678", "0x"],
    });
    const requestSchema = z.object({
      id: z.number(),
      method: z.string(),
      params: z.array(z.unknown()).optional(),
    });
    const callSchema = z.tuple([z.object({ data: z.string() }), z.string()]);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const origin = new URL(String(input)).origin;
      origins.push(origin);
      // This response makes the unsafe library fallback complete if re-enabled.
      // All requests, including the attacker URL, stay inside this fetch mock.
      if (origin !== "http://127.0.0.1:8545") return Response.json({ data: "0xbeef" });
      const rpc = requestSchema.parse(JSON.parse(String(init?.body)));
      if (rpc.method !== "eth_call") return rpcResult(rpc.id, rpc.method);
      const [call, block] = callSchema.parse(rpc.params);
      calls.push({ data: call.data, block });
      if (call.data === "0xffa1ad74")
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: 3, message: "execution reverted", data: lookup },
        });
      const result = call.data.startsWith("0x12345678")
        ? encodeAbiParameters([{ type: "string" }], ["1.5.0"])
        : call.data === "0xa0e67e2b"
          ? encodeAbiParameters([{ type: "address[]" }], [[address]])
          : encodeAbiParameters([{ type: "uint256" }], [1n]);
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    });
    const response = await createApp().request(
      `/api/safe?chainId=31337&address=${address}`,
      {},
      environment,
    );
    expect(response.status).toBe(502);
    expect(new Set(origins)).toEqual(new Set(["http://127.0.0.1:8545"]));
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.block === "0x7b")).toBe(true);
    expect(await response.text()).not.toMatch(/contract-selected|abcd|beef/);
  });
  it("refuses redirect responses without issuing a redirected request or leaking upstream data", async () => {
    const methods = mockRpc(
      () =>
        new Response("not JSON; PRIVATE_PROVIDER_DETAIL", {
          status: 302,
          headers: { Location: "https://untrusted.example/PRIVATE_PROVIDER_DETAIL" },
        }),
    );
    const response = await createApp().request(path, {}, environment);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toMatch(/PRIVATE_PROVIDER_DETAIL|untrusted/);
    expect(methods).toEqual(["eth_chainId"]);
  });
});
