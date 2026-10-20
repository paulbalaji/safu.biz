import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  zeroAddress,
  numberToHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  MAX_CALLDATA_BYTES,
  MAX_OWNER_SIGNATURES,
  safeAbi,
  safeTypedData,
} from "@safu/core";
import { publicErrorMessage } from "../src/errors.js";
import { boundedRpcTransport, MAX_CLI_RPC_RESPONSE_BYTES } from "../src/rpc-transport.js";
import { executeProposal } from "../src/runtime.js";

const rpcUrl = "https://rpc.example/SYNTHETIC_SECRET";
const privateKey = `0x${"11".repeat(32)}` as const;
const executionAccount = privateKeyToAccount(privateKey);
const safe = "0x2222222222222222222222222222222222222222";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: zeroAddress,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
const signature = {
  owner: executionAccount.address,
  signature: await executionAccount.signTypedData(safeTypedData(proposal)),
};
const encoder = new TextEncoder();
const jsonResult = (result: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, result });
const client = (retryCount: 0 | 1 = 0, signal?: AbortSignal) =>
  createPublicClient({
    transport: boundedRpcTransport(rpcUrl, { retryCount, ...(signal ? { signal } : {}) }),
  });
const request = (value = client()) => value.request({ method: "eth_chainId" });

function streamResponse(chunks: readonly Uint8Array[], declared?: string) {
  const cancelled = vi.fn();
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel: cancelled,
  });
  return {
    cancelled,
    response: new Response(body, {
      headers: {
        "content-type": "application/json",
        ...(declared === undefined ? {} : { "content-length": declared }),
      },
    }),
  };
}

function heldResponse(declared?: string) {
  const cancelled = vi.fn();
  return {
    cancelled,
    response: new Response(new ReadableStream({ cancel: cancelled }), {
      headers: declared === undefined ? {} : { "content-length": declared },
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("bounded CLI RPC transport", () => {
  it.each([false, true])(
    "accepts exact-limit JSON before decoding (declared=%s)",
    async (declared) => {
      const json = jsonResult("0x1");
      const body = encoder.encode(json + " ".repeat(MAX_CLI_RPC_RESPONSE_BYTES - json.length));
      const stream = streamResponse(
        [body.subarray(0, 17), body.subarray(17)],
        declared ? String(body.length) : undefined,
      );
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream.response));
      expect(await request()).toBe("0x1");
      expect(stream.cancelled).not.toHaveBeenCalled();
    },
  );

  it.each([String(MAX_CLI_RPC_RESPONSE_BYTES + 1), "-1", "1e6", "invalid"])(
    "cancels declared invalid/oversized body before reading: %s",
    async (declared) => {
      const stream = heldResponse(declared);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream.response));
      await expect(request()).rejects.toThrow();
      expect(stream.cancelled).toHaveBeenCalledOnce();
      expect(stream.response.body?.locked).toBe(false);
    },
  );

  it.each([undefined, String(MAX_CLI_RPC_RESPONSE_BYTES)])(
    "cancels chunked limit+1 even when declared length understates it (%s)",
    async (declared) => {
      const cancelled = vi.fn();
      let calls = 0;
      const response = new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            if (calls++ === 0) controller.enqueue(new Uint8Array(MAX_CLI_RPC_RESPONSE_BYTES));
            else if (calls === 2) controller.enqueue(new Uint8Array(1));
          },
          cancel: cancelled,
        }),
        { headers: declared ? { "content-length": declared } : {} },
      );
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      await expect(request()).rejects.toThrow();
      expect(cancelled).toHaveBeenCalledOnce();
      expect(response.body?.locked).toBe(false);
    },
  );

  it("refuses redirects without following them and cancels the body", async () => {
    const cancelled = vi.fn();
    const fetch = vi.fn().mockResolvedValue(
      new Response(new ReadableStream({ cancel: cancelled }), {
        status: 302,
        headers: { location: "https://foreign.example/SYNTHETIC_SECRET" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(request()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]?.[1].redirect).toBe("error");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("aborts an unfinished body at the existing 15-second attempt deadline", async () => {
    vi.useFakeTimers();
    const stream = heldResponse();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(stream.response));
    const result = request().catch((error: unknown) => publicErrorMessage(error));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await result).toContain("timed out");
    expect(stream.cancelled).toHaveBeenCalledOnce();
    expect(stream.response.body?.locked).toBe(false);
  });

  it("cancels a pending body on caller abort and releases its lock", async () => {
    const controller = new AbortController();
    const stream = heldResponse();
    const fetch = vi.fn().mockResolvedValue(stream.response);
    vi.stubGlobal("fetch", fetch);
    const result = request(client(0, controller.signal)).catch((error: unknown) => error);
    await vi.waitFor(() => expect(stream.response.body?.locked).toBe(true));
    controller.abort(new Error("SYNTHETIC_PRIVATE_ABORT_REASON"));
    expect(publicErrorMessage(await result)).not.toContain("SYNTHETIC");
    expect(stream.cancelled).toHaveBeenCalledOnce();
    expect(stream.response.body?.locked).toBe(false);
  });

  it("cancels an execution public read without starting later RPC or submission", async () => {
    const controller = new AbortController();
    const stream = heldResponse();
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init: RequestInit) => {
        if (typeof init.body !== "string") throw new Error("Missing fixture body");
        const packet: unknown = JSON.parse(init.body);
        if (
          typeof packet !== "object" ||
          packet === null ||
          !("method" in packet) ||
          typeof packet.method !== "string"
        )
          throw new Error("Invalid fixture RPC packet");
        methods.push(packet.method);
        return stream.response;
      }),
    );
    const result = executeProposal(proposal, [signature], rpcUrl, privateKey, {
      signal: controller.signal,
    }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(stream.response.body?.locked).toBe(true));
    controller.abort(new Error("SYNTHETIC_PRIVATE_ABORT_REASON"));
    expect(publicErrorMessage(await result)).not.toContain("SYNTHETIC");
    expect(stream.cancelled).toHaveBeenCalledOnce();
    expect(stream.response.body?.locked).toBe(false);
    expect(methods).toEqual(["eth_chainId"]);
    expect(methods.some((method) => method.startsWith("eth_send"))).toBe(false);
  });

  it("does not start fetch for a pre-aborted caller", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(request(client(0, controller.signal))).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([0, 1] as const)("preserves configured retry count %s", async (retryCount) => {
    vi.useFakeTimers();
    const fetch = vi.fn(async () => Response.json({ error: "SYNTHETIC_SECRET" }, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const result = request(client(retryCount)).catch((error: unknown) => publicErrorMessage(error));
    await vi.runAllTimersAsync();
    expect(await result).not.toContain("SYNTHETIC");
    expect(fetch).toHaveBeenCalledTimes(retryCount + 1);
  });

  it("keeps reflected fetch/stream diagnostics out of public output", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(`${rpcUrl}\u001b[31m`)));
    const error = await request().catch((value: unknown) => value);
    expect(publicErrorMessage(error)).toBe(
      "RPC HTTP request failed. Check the RPC configuration. Inspect any accepted transaction before retrying.",
    );
  });

  it("refuses an oversized dynamic owners result before ABI decoding", async () => {
    const encoded = encodeAbiParameters(
      [{ type: "address[]" }],
      [Array.from({ length: 16_384 }, () => zeroAddress)],
    );
    const body = encoder.encode(jsonResult(encoded));
    expect(body.length).toBeGreaterThan(MAX_CLI_RPC_RESPONSE_BYTES);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    await expect(
      client().readContract({ address: zeroAddress, abi: safeAbi, functionName: "getOwners" }),
    ).rejects.toThrow("RPC response is unavailable or exceeds 1 MiB.");
  });

  it("does not sign or send after wallet preparation gets an oversized response", async () => {
    const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const sign = vi.spyOn(account, "signTransaction");
    const methods: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: unknown, init: RequestInit) => {
        if (typeof init.body !== "string") throw new Error("Missing fixture body");
        const rpc: { method: string } = JSON.parse(init.body);
        methods.push(rpc.method);
        return heldResponse(String(MAX_CLI_RPC_RESPONSE_BYTES + 1)).response;
      }),
    );
    const wallet = createWalletClient({
      account,
      transport: boundedRpcTransport(rpcUrl, { retryCount: 0 }),
    });
    await expect(
      wallet.sendTransaction({ to: zeroAddress, value: 0n, chain: undefined }),
    ).rejects.toThrow();
    expect(methods.length).toBeGreaterThan(0);
    expect(methods).not.toContain("eth_sendRawTransaction");
    expect(sign).not.toHaveBeenCalled();
  });

  it("never retries an oversized response after a wallet submission", async () => {
    const fetch = vi.fn(async () => heldResponse(String(MAX_CLI_RPC_RESPONSE_BYTES + 1)).response);
    vi.stubGlobal("fetch", fetch);
    const wallet = createWalletClient({
      transport: boundedRpcTransport(rpcUrl, { retryCount: 0 }),
    });
    await expect(wallet.sendRawTransaction({ serializedTransaction: "0x01" })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("admits the measured maximum owner and execution input hex envelopes", async () => {
    const owners = encodeAbiParameters(
      [{ type: "address[]" }],
      [
        Array.from({ length: MAX_OWNER_SIGNATURES }, (_, index) =>
          numberToHex(index + 1, { size: 20 }),
        ),
      ],
    );
    const input = encodeFunctionData({
      abi: safeAbi,
      functionName: "execTransaction",
      args: [
        zeroAddress,
        0n,
        `0x${"ff".repeat(MAX_CALLDATA_BYTES)}`,
        0,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        `0x${"ff".repeat(MAX_OWNER_SIGNATURES * 65)}`,
      ],
    });
    expect(encoder.encode(jsonResult(owners)).length).toBe(16550);
    expect(encoder.encode(jsonResult(input)).length).toBe(296238);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ jsonrpc: "2.0", id: 1, result: owners }))
      .mockResolvedValueOnce(Response.json({ jsonrpc: "2.0", id: 1, result: input }));
    vi.stubGlobal("fetch", fetch);
    expect(await request()).toBe(owners);
    expect(await request()).toBe(input);
  });
});
