import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  keccak256,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { contractAbiEvidenceSchema, decodeContractAbiCandidates } from "@safu/core";
import { z } from "zod";
import { createApp } from "../src/index.js";
import { createContractAbiClient } from "../src/contract-abi.js";

const address = "0x4444444444444444444444444444444444444444";
const other = "0x5555555555555555555555555555555555555555";
const hash = `0x${"ab".repeat(32)}`;
const runtime = "0x60006000ab";
const path = `/api/contract-abi?chainId=31337&address=${address}`;
const env = {
  SAFU_RPC_URLS_JSON: JSON.stringify({
    "31337": { name: "Local ABI fixture", rpcUrl: "http://127.0.0.1:8545" },
  }),
};
const abi = [
  {
    type: "function",
    name: "setValue",
    inputs: [{ type: "uint256", name: "value" }],
    outputs: [],
    stateMutability: "nonpayable",
  },
];
function packet(overrides: Record<string, unknown> = {}) {
  return {
    chainId: "31337",
    address,
    matchId: "123",
    runtimeMatch: "exact_match",
    verifiedAt: "2024-08-08T11:19:59Z",
    runtimeBytecode: { onchainBytecode: runtime },
    abi,
    ...overrides,
  };
}
const header = { number: "0x7b", hash };
const rpcSchema = z.object({
  id: z.number(),
  method: z.string(),
  params: z.array(z.unknown()).optional(),
});
type Rpc = z.infer<typeof rpcSchema>;
function reply(rpc: Rpc): unknown {
  if (rpc.method === "eth_chainId") return "0x7a69";
  if (rpc.method === "eth_getBlockByNumber") return header;
  if (rpc.method === "eth_getCode") {
    expect(rpc.params).toEqual([address, { blockHash: hash, requireCanonical: true }]);
    return runtime;
  }
  throw new Error("Unexpected RPC");
}
function mockRpc(
  answer: (rpc: Rpc, signal: AbortSignal | null | undefined) => Response | Promise<Response> = (
    rpc,
  ) => Response.json({ jsonrpc: "2.0", id: rpc.id, result: reply(rpc) }),
) {
  const ledger: Rpc[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    expect(String(input)).toBe("http://127.0.0.1:8545/");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("manual");
    expect(typeof init?.body).toBe("string");
    const rpc = rpcSchema.parse(JSON.parse(String(init?.body)));
    ledger.push(rpc);
    return answer(rpc, init?.signal);
  });
  return ledger;
}
function gate() {
  let release: (() => void) | undefined;
  return {
    promise: new Promise<void>((done) => {
      release = done;
    }),
    release() {
      if (!release) throw new Error("Missing resolver");
      release();
    },
  };
}
function ip(value: string) {
  return { headers: { "CF-Connecting-IP": value } };
}
function stream(text: string, declared?: string) {
  const encoded = new TextEncoder().encode(text);
  const cancel = vi.fn();
  let sent = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent === encoded.length) {
            controller.close();
            return;
          }
          const end = Math.min(sent + 1024, encoded.length);
          controller.enqueue(encoded.subarray(sent, end));
          sent = end;
        },
        cancel,
      },
      { highWaterMark: 0 },
    ),
    {
      headers: {
        "Content-Type": "application/json",
        ...(declared === undefined ? {} : { "Content-Length": declared }),
      },
    },
  );
  return { response, cancel, sent: () => sent };
}
function normalClient(hold?: Promise<void>) {
  return createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          if (method === "eth_chainId") {
            if (hold) await hold;
            return "0x7a69";
          }
          if (method === "eth_blockNumber") return "0x7b";
          if (method === "eth_call") {
            const [call] = z.tuple([z.object({ data: z.string() }), z.string()]).parse(params);
            const selector = call.data.slice(0, 10);
            if (selector === toFunctionSelector("VERSION()"))
              return encodeAbiParameters([{ type: "string" }], ["1.5.0"]);
            if (selector === toFunctionSelector("nonce()"))
              return encodeAbiParameters([{ type: "uint256" }], [0n]);
            if (selector === toFunctionSelector("getOwners()"))
              return encodeAbiParameters([{ type: "address[]" }], [[other]]);
            if (selector === toFunctionSelector("getThreshold()"))
              return encodeAbiParameters([{ type: "uint256" }], [1n]);
          }
          throw new Error("Unexpected normal read");
        },
      },
      { retryCount: 0 },
    ),
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("explicit code-associated ABI lookup", () => {
  it("distinguishes a missing Sourcify record without claiming no source exists elsewhere", async () => {
    const source = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(packet()));
    const factory = vi.fn(() =>
      createContractAbiClient("http://127.0.0.1:8545", new AbortController().signal),
    );
    const ledger = mockRpc();
    const app = createApp({
      contractAbiFetch: source,
      contractAbiClientFactory: factory,
      now: () => 0,
    });
    const missing = await app.request(path, {}, env);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      error: {
        code: "contract_abi_not_found",
        message:
          "Sourcify has no verified contract record for this address. The call remains unknown.",
      },
    });
    expect(factory).not.toHaveBeenCalled();
    expect(ledger).toHaveLength(0);
    expect((await app.request(path, {}, env)).status).toBe(200);
  });
  it("reports differing source/runtime bytes without returning ABI evidence or retrying", async () => {
    const ledger = mockRpc((rpc) =>
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: rpc.method === "eth_getCode" ? "0x6001" : reply(rpc),
      }),
    );
    const response = await createApp({
      contractAbiFetch: async () => Response.json(packet()),
    }).request(path, {}, env);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: {
        code: "contract_abi_code_mismatch",
        message:
          "The inspected code differs from Sourcify’s stored runtime. This ABI cannot explain the call.",
      },
    });
    expect(ledger).toHaveLength(3);
  });
  it.each(["exact_match", "match"])(
    "binds %s source ABI to one named canonical RPC block, without stronger match claims",
    async (runtimeMatch) => {
      const ledger = mockRpc();
      const source = vi.fn<typeof fetch>().mockImplementation(async function (
        this: unknown,
        input,
        options,
      ) {
        expect(this).toBe(globalThis);
        expect(String(input)).toBe(
          `https://sourcify.dev/server/v2/contract/31337/${address}?fields=abi%2CruntimeBytecode.onchainBytecode`,
        );
        expect(options?.redirect).toBe("manual");
        expect(options?.body).toBeUndefined();
        expect(new Headers(options?.headers).get("authorization")).toBeNull();
        return Response.json(packet({ runtimeMatch }));
      });
      const response = await createApp({ contractAbiFetch: source, now: () => 0 }).request(
        path,
        {},
        env,
      );
      expect(response.status).toBe(200);
      expect(contractAbiEvidenceSchema.parse(await response.json())).toMatchObject({
        chainId: 31337,
        address,
        blockNumber: "123",
        blockHash: hash,
        runtimeCodeHash: keccak256(runtime),
        functions: [{ signature: "setValue(uint256)", inputNames: ["value"] }],
        complete: true,
        source: {
          provider: "sourcify",
          matchId: "123",
          runtimeMatch,
          retrievedAt: "1970-01-01T00:00:00.000Z",
          verifiedAt: "2024-08-08T11:19:59Z",
        },
      });
      expect(ledger.map((entry) => entry.method)).toEqual([
        "eth_chainId",
        "eth_getBlockByNumber",
        "eth_getCode",
        "eth_getBlockByNumber",
      ]);
      expect(ledger.map((entry) => entry.params)).toEqual([
        undefined,
        ["latest", false],
        [address, { blockHash: hash, requireCanonical: true }],
        ["0x7b", false],
      ]);
      expect(source).toHaveBeenCalledTimes(1);
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );
  it.each([
    "/api/contract-abi",
    "/api/contract-abi?chainId=31337",
    path.replace("31337", "031337"),
    path.replace("31337", "0"),
    path.replace(address, zeroAddress),
    path.replace(address, "0x52908400098527886e0F7030069857D2E4169EE7"),
    `${path}&chainId=31337`,
    `${path}&address=${address}`,
    `${path}&rpcUrl=https://evil.invalid`,
    `${path}&safe=${other}`,
    `${path}&calldata=0xab`,
  ])("refuses invalid/duplicate/extra query before source or RPC (%s)", async (query) => {
    const source = vi.fn<typeof fetch>();
    const factory = vi.fn();
    const response = await createApp({
      contractAbiFetch: source,
      contractAbiClientFactory: factory,
    }).request(query, {}, env);
    expect(response.status).toBe(400);
    expect(source).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
  });
  it("requires configured chains, supports GET only and never obtains a caller RPC", async () => {
    const source = vi.fn<typeof fetch>();
    const app = createApp({ contractAbiFetch: source });
    expect((await app.request(path, {}, {})).status).toBe(404);
    expect((await app.request(path.replace("31337", "1"), {}, env)).status).toBe(404);
    expect((await app.request(path, { method: "POST" }, env)).status).toBe(404);
    expect(source).not.toHaveBeenCalled();
  });
  it.each([
    { chainId: "1" },
    { address: other },
    { runtimeMatch: null, creationMatch: "exact_match" },
    { runtimeMatch: "creation_match" },
    { runtimeBytecode: {} },
    { runtimeBytecode: { onchainBytecode: "0x" } },
    { runtimeBytecode: { onchainBytecode: "0x0" } },
    { runtimeBytecode: { onchainBytecode: `0x${"aa".repeat(65537)}` } },
    { matchId: "1".repeat(21) },
    { verifiedAt: "not a date" },
    { abi: Array.from({ length: 129 }, () => ({})) },
  ])("refuses wrong/missing/over-budget source before configured RPC (%j)", async (overrides) => {
    const factory = vi.fn();
    const response = await createApp({
      contractAbiFetch: async () => Response.json(packet(overrides)),
      contractAbiClientFactory: factory,
    }).request(path, {}, env);
    expect(response.status).toBe(502);
    expect(factory).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain("Sourcify private record");
  });
  it("does not follow proxy resolution/source/metadata URLs or invent an implementation ABI", async () => {
    mockRpc();
    const source = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        packet({
          abi: [{ type: "function", name: "admin", inputs: [], outputs: [{ type: "address" }] }],
          proxyResolution: {
            url: "https://evil.invalid/implementation",
            implementations: [{ address: other }],
          },
          sources: { "https://evil.invalid/source": {} },
          userdoc: { notice: "trusted" },
        }),
      ),
    );
    const response = await createApp({ contractAbiFetch: source }).request(path, {}, env);
    expect(response.status).toBe(200);
    const evidence = contractAbiEvidenceSchema.parse(await response.json());
    expect(evidence.functions).toEqual([{ signature: "admin()", inputNames: [] }]);
    const transfer = `0xa9059cbb${other.slice(2).padStart(64, "0")}${"1".padStart(64, "0")}`;
    expect(
      decodeContractAbiCandidates({ chainId: 31337, address, data: transfer }, evidence).candidates,
    ).toEqual([]);
    expect(source).toHaveBeenCalledTimes(1);
  });
  it("returns incomplete normalized evidence when a bounded ABI neighbor is malformed", async () => {
    mockRpc();
    const response = await createApp({
      contractAbiFetch: async () =>
        Response.json(
          packet({ abi: [...abi, { type: "function", name: "bad", inputs: [{ type: "uint7" }] }] }),
        ),
    }).request(path, {}, env);
    const result = contractAbiEvidenceSchema.parse(await response.json());
    expect(result.complete).toBe(false);
    expect(result.functions).toEqual([{ signature: "setValue(uint256)", inputNames: ["value"] }]);
  });
  it.each(["truthful", "missing", "lying"])(
    "cancels over-256KiB %s source before normalization or RPC",
    async (variant) => {
      const body = stream(
        " ".repeat(256 * 1024 + 1),
        variant === "missing" ? undefined : variant === "truthful" ? String(256 * 1024 + 1) : "1",
      );
      const factory = vi.fn();
      const response = await createApp({
        contractAbiFetch: async () => body.response,
        contractAbiClientFactory: factory,
      }).request(path, {}, env);
      expect(response.status).toBe(502);
      expect(body.cancel).toHaveBeenCalledTimes(1);
      expect(factory).not.toHaveBeenCalled();
    },
  );
  it("accepts exactly256KiB source JSON and64KiB matching runtime bytes", async () => {
    const code: `0x${string}` = `0x${"ab".repeat(65536)}`;
    mockRpc((rpc) =>
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: rpc.method === "eth_getCode" ? code : reply(rpc),
      }),
    );
    const text = JSON.stringify(packet({ runtimeBytecode: { onchainBytecode: code } }));
    const source = stream(
      text + " ".repeat(256 * 1024 - new TextEncoder().encode(text).byteLength),
    );
    const response = await createApp({ contractAbiFetch: async () => source.response }).request(
      path,
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(contractAbiEvidenceSchema.parse(await response.json()).runtimeCodeHash).toBe(
      keccak256(code),
    );
  });
  it.each([301, 302, 307, 308, 500])(
    "cancels source status%s with no redirect/retry/fallback",
    async (status) => {
      const cancel = vi.fn();
      const factory = vi.fn();
      const source = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(new ReadableStream({ cancel }), {
          status,
          headers: { Location: "https://evil.invalid" },
        }),
      );
      const response = await createApp({
        contractAbiFetch: source,
        contractAbiClientFactory: factory,
      }).request(path, {}, env);
      expect(response.status).toBe(502);
      expect(source).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(factory).not.toHaveBeenCalled();
    },
  );
  it("rejects invalid UTF8 and non-JSON source without exposing raw content", async () => {
    const response = await createApp({
      contractAbiFetch: async () =>
        new Response(new Uint8Array([255]), { headers: { "Content-Type": "application/json" } }),
    }).request(path, {}, env);
    expect(response.status).toBe(502);
    expect(await response.text()).toContain("contract_abi_unavailable");
  });
  it.each(["chain", "header", "empty", "different", "oversized", "unsupported", "reorg", "height"])(
    "refuses %s configured RPC evidence without fallback",
    async (variant) => {
      const ledger = mockRpc((rpc) => {
        const value =
          variant === "chain" && rpc.method === "eth_chainId"
            ? "0x1"
            : variant === "header" && rpc.method === "eth_getBlockByNumber"
              ? { ...header, number: "0x007b" }
              : variant === "empty" && rpc.method === "eth_getCode"
                ? "0x"
                : variant === "different" && rpc.method === "eth_getCode"
                  ? "0x6001"
                  : variant === "oversized" && rpc.method === "eth_getCode"
                    ? `0x${"ab".repeat(65537)}`
                    : variant === "reorg" && rpc.params?.[0] === "0x7b"
                      ? { ...header, hash: `0x${"cd".repeat(32)}` }
                      : variant === "height" && rpc.params?.[0] === "0x7b"
                        ? { ...header, number: "0x7c" }
                        : reply(rpc);
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          ...(variant === "unsupported" && rpc.method === "eth_getCode"
            ? { error: { code: -32602, message: "PRIVATE object block unsupported" } }
            : { result: value }),
        });
      });
      const response = await createApp({
        contractAbiFetch: async () => Response.json(packet()),
      }).request(path, {}, env);
      expect(response.status).toBe(variant === "different" ? 409 : 502);
      expect(await response.text()).not.toContain("PRIVATE");
      expect(ledger.length).toBe(
        variant === "chain"
          ? 1
          : variant === "header"
            ? 2
            : ["reorg", "height"].includes(variant)
              ? 4
              : 3,
      );
    },
  );
  it.each(["truthful", "missing", "lying"])(
    "actual installed RPC transport caps %s response streams at1MiB",
    async (variant) => {
      let body: ReturnType<typeof stream> | undefined;
      const ledger = mockRpc((rpc) => {
        body = stream(
          JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: "0x7a69" }) +
            " ".repeat(1024 * 1024),
          variant === "missing"
            ? undefined
            : variant === "truthful"
              ? String(1024 * 1024 + 100)
              : "1",
        );
        return body.response;
      });
      const response = await createApp({
        contractAbiFetch: async () => Response.json(packet()),
      }).request(path, {}, env);
      expect(response.status).toBe(502);
      expect(ledger).toHaveLength(1);
      expect(body?.cancel).toHaveBeenCalledTimes(1);
    },
  );
  it("does not expose or log configured provider details and performs no transport retries", async () => {
    const key = "synthetic_abi_api_key";
    const log = vi.spyOn(console, "error");
    const calls = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      expect(String(input)).toBe(`https://eth-mainnet.g.alchemy.com/v2/${key}`);
      const rpc = rpcSchema.parse(JSON.parse(String(init?.body)));
      return Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        error: { code: -32000, message: `PRIVATE_PROVIDER ${String(input)}` },
      });
    });
    const response = await createApp({
      contractAbiFetch: async () => Response.json(packet({ chainId: "1" })),
    }).request(path.replace("31337", "1"), {}, { ALCHEMY_API_KEY: key });
    expect(response.status).toBe(502);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(await response.text()).not.toMatch(/PRIVATE_PROVIDER|alchemy|synthetic/);
    expect(log).not.toHaveBeenCalled();
  });
  it("has no CCIP/action/write surface in the raw RPC client", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    const client = createContractAbiClient("http://127.0.0.1:8545", new AbortController().signal);
    await expect(
      client.request({ method: "eth_sendRawTransaction", params: ["0xab"] }),
    ).rejects.toThrow();
    await expect(
      client.request({ method: "eth_call", params: [{ to: address, data: "0xab" }, "latest"] }),
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("shares admission with normal reads, allows no ABI queue, and releases its slot", async () => {
    mockRpc();
    const held = gate();
    const started = gate();
    const source = vi.fn(async () => {
      started.release();
      await held.promise;
      return Response.json(packet());
    });
    const app = createApp({ contractAbiFetch: source, clientFactory: () => normalClient() });
    const pending = app.request(path, ip("one"), env);
    await started.promise;
    expect((await app.request(path, ip("two"), env)).status).toBe(429);
    expect(
      (await app.request(`/api/safe?chainId=31337&address=${address}`, ip("three"), env)).status,
    ).toBe(200);
    expect(source).toHaveBeenCalledTimes(1);
    held.release();
    expect((await pending).status).toBe(200);
    expect((await app.request(path, ip("four"), env)).status).toBe(200);
  });
  it("uses the existing eight shared read slots rather than a separate ABI pool", async () => {
    const held = gate();
    const entered = gate();
    let count = 0;
    const client = normalClient(held.promise);
    const source = vi.fn(async () => Response.json(packet()));
    const app = createApp({
      contractAbiFetch: source,
      clientFactory: () => {
        count += 1;
        if (count === 8) entered.release();
        return client;
      },
    });
    const reads = Array.from({ length: 8 }, (_, index) =>
      app.request(`/api/safe?chainId=31337&address=${address}`, ip(String(index)), env),
    );
    await entered.promise;
    expect((await app.request(path, ip("abi"), env)).status).toBe(429);
    expect(source).not.toHaveBeenCalled();
    held.release();
    expect((await Promise.all(reads)).every((response) => response.status === 200)).toBe(true);
    mockRpc();
    expect((await app.request(path, ip("abi"), env)).status).toBe(200);
  });
  it("limits six ABI attempts per IP per minute and does not cache repeated lookups", async () => {
    const ledger = mockRpc();
    let time = 1_800_000_000_000;
    const source = vi.fn(async () => Response.json(packet()));
    const app = createApp({ contractAbiFetch: source, now: () => time });
    await Array.from({ length: 6 }).reduce(async (previous) => {
      await previous;
      time += 1001;
      expect((await app.request(path, ip("same"), env)).status).toBe(200);
    }, Promise.resolve());
    expect((await app.request(path, ip("same"), env)).status).toBe(429);
    expect(source).toHaveBeenCalledTimes(6);
    expect(ledger).toHaveLength(24);
    time += 60_000;
    expect((await app.request(path, ip("same"), env)).status).toBe(200);
  });
  it("limits source starts to two per second across distinct callers", async () => {
    mockRpc();
    let time = 1_800_000_000_000;
    const source = vi.fn(async () => Response.json(packet()));
    const app = createApp({ contractAbiFetch: source, now: () => time });
    expect((await app.request(path, ip("a"), env)).status).toBe(200);
    expect((await app.request(path, ip("b"), env)).status).toBe(200);
    expect((await app.request(path, ip("c"), env)).status).toBe(429);
    expect(source).toHaveBeenCalledTimes(2);
    time += 1000;
    expect((await app.request(path, ip("c"), env)).status).toBe(200);
  });
  it("counts ABI actions against the existing thirty shared RPC reads per minute", async () => {
    mockRpc();
    let time = 1_800_000_000_000;
    const app = createApp({
      contractAbiFetch: async () => Response.json(packet()),
      clientFactory: () => normalClient(),
      now: () => time,
    });
    await Array.from({ length: 24 }).reduce(async (previous) => {
      await previous;
      expect(
        (await app.request(`/api/safe?chainId=31337&address=${address}`, ip("shared"), env)).status,
      ).toBe(200);
    }, Promise.resolve());
    await Array.from({ length: 6 }).reduce(async (previous) => {
      await previous;
      time += 1001;
      expect((await app.request(path, ip("shared"), env)).status).toBe(200);
    }, Promise.resolve());
    expect(
      (await app.request(`/api/safe?chainId=31337&address=${address}`, ip("shared"), env)).status,
    ).toBe(429);
  });
  it("evicts IP bookkeeping at its fixed512 entry cap", async () => {
    mockRpc();
    let time = 1_800_000_000_000;
    const source = vi.fn(async () => Response.json(packet()));
    const app = createApp({ contractAbiFetch: source, now: () => time });
    await Array.from({ length: 6 }).reduce(async (previous) => {
      await previous;
      await app.request(path, ip("oldest"), env);
    }, Promise.resolve());
    expect(source).toHaveBeenCalledTimes(2);
    await Array.from({ length: 512 }, (_, index) => index).reduce(async (previous, index) => {
      await previous;
      expect((await app.request(path, ip(`other-${index}`), env)).status).toBe(429);
    }, Promise.resolve());
    time += 1000;
    expect((await app.request(path, ip("oldest"), env)).status).toBe(200);
    expect(source).toHaveBeenCalledTimes(3);
  });
  it.each([1, 2, 3, 4])(
    "stops immediately after cancellation during RPC phase%d",
    async (phase) => {
      const controller = new AbortController();
      const ledger = mockRpc((rpc) => {
        if (ledger.length === phase) controller.abort();
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: reply(rpc) });
      });
      const app = createApp({ contractAbiFetch: async () => Response.json(packet()) });
      expect((await app.request(path, { signal: controller.signal }, env)).status).toBe(502);
      await Promise.resolve();
      expect(ledger).toHaveLength(phase);
    },
  );
  it("honors bounded source cooldown without retrying and releases failed admission", async () => {
    mockRpc();
    let time = 1_800_000_000_000;
    const source = vi.fn(async () =>
      source.mock.calls.length === 1
        ? new Response("busy", { status: 429, headers: { "Retry-After": "999999999" } })
        : Response.json(packet()),
    );
    const app = createApp({ contractAbiFetch: source, now: () => time });
    expect((await app.request(path, ip("a"), env)).status).toBe(429);
    time += 3_599_999;
    expect((await app.request(path, ip("b"), env)).status).toBe(429);
    expect(source).toHaveBeenCalledTimes(1);
    time += 1;
    expect((await app.request(path, ip("b"), env)).status).toBe(200);
  });
  it("times out a stalled source at three seconds, cancels a late body and starts no RPC", async () => {
    vi.useFakeTimers();
    const held = gate();
    const late = stream(JSON.stringify(packet()));
    const factory = vi.fn(() => normalClient());
    const app = createApp({
      contractAbiFetch: async () => {
        await held.promise;
        return late.response;
      },
      contractAbiClientFactory: factory,
    });
    const pending = app.request(path, {}, env);
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).status).toBe(504);
    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(late.cancel).toHaveBeenCalledTimes(1);
    expect(factory).not.toHaveBeenCalled();
  });
  it("caller cancellation cancels a stalled source stream and stops queued RPC", async () => {
    const controller = new AbortController();
    const started = gate();
    const cancel = vi.fn();
    const factory = vi.fn(() => normalClient());
    const app = createApp({
      contractAbiFetch: async () =>
        new Response(
          new ReadableStream({
            start() {
              started.release();
            },
            cancel,
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
      contractAbiClientFactory: factory,
    });
    const pending = app.request(path, { signal: controller.signal }, env);
    await started.promise;
    controller.abort();
    expect((await pending).status).toBe(502);
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(factory).not.toHaveBeenCalled();
  });
  it("stops queued RPC phases at the whole ten-second deadline", async () => {
    vi.useFakeTimers();
    const ledger = mockRpc(async (rpc, signal) => {
      await new Promise<void>((done, reject) => {
        const timer = setTimeout(done, 4000);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: reply(rpc) });
    });
    const app = createApp({ contractAbiFetch: async () => Response.json(packet()) });
    const pending = app.request(path, {}, env);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).status).toBe(504);
    expect(ledger.map((rpc) => rpc.method)).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
    ]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ledger).toHaveLength(3);
  });
  it("refuses RPC redirects without following or retrying", async () => {
    const cancel = vi.fn();
    const ledger = mockRpc(
      () =>
        new Response(new ReadableStream({ cancel }), {
          status: 302,
          headers: { Location: "https://untrusted.invalid" },
        }),
    );
    const response = await createApp({
      contractAbiFetch: async () => Response.json(packet()),
    }).request(path, {}, env);
    expect(response.status).toBe(502);
    expect(ledger).toHaveLength(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
