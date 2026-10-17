import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  keccak256,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { contractAbiEvidenceSchema, decodeContractAbiCandidates } from "@safu/core";
import { implementationAbiEvidenceSchema } from "@safu/core/implementation-abi";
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
  it("distinguishes a verified record without a usable ABI before configured RPC", async () => {
    const factory = vi.fn();
    const response = await createApp({
      contractAbiFetch: async () => Response.json(packet({ abi: null })),
      contractAbiClientFactory: factory,
    }).request(path, {}, env);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: {
        code: "contract_abi_not_found",
        message: "Sourcify has no usable ABI for this address. The call remains unknown.",
      },
    });
    expect(factory).not.toHaveBeenCalled();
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
    expect(
      (await app.request(`${path}&mode=implementation`, ip("implementation"), env)).status,
    ).toBe(429);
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

describe("explicit implementation ABI observation", () => {
  const implementationPath = `${path}&mode=implementation`;
  const slot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
  const slotWord = `0x${"ca".repeat(12)}${other.slice(2)}`;
  const targetRuntime = "0x60006001";
  const cloneTargetRuntime: Hex = `0x363d3d373d3d3d363d73${other.slice(2)}5af43d82803e903d91602b57fd5bf3`;
  function implementationReply(rpc: Rpc): unknown {
    if (rpc.method === "eth_getStorageAt") {
      expect(rpc.params).toEqual([address, slot, { blockHash: hash, requireCanonical: true }]);
      return slotWord;
    }
    if (rpc.method === "eth_getCode") {
      expect(rpc.params?.[1]).toEqual({ blockHash: hash, requireCanonical: true });
      expect([address, other]).toContain(rpc.params?.[0]);
      return rpc.params?.[0] === address ? targetRuntime : runtime;
    }
    if (rpc.method === "eth_getBlockByNumber")
      expect(rpc.params).toEqual([rpc.params?.[0] === "latest" ? "latest" : "0x7b", false]);
    return reply(rpc);
  }
  const implementationPacket = (overrides: Record<string, unknown> = {}) =>
    packet({ address: other, ...overrides });

  it("recognizes exact canonical ERC-1167 runtime before reading the implementation slot", async () => {
    const order: string[] = [];
    const ledger = mockRpc((rpc) => {
      order.push(rpc.method);
      if (rpc.method === "eth_getStorageAt") throw new Error("Clone lookup read storage");
      const result =
        rpc.method === "eth_getCode" && rpc.params?.[0] === address
          ? cloneTargetRuntime
          : implementationReply(rpc);
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    });
    const source = vi.fn<typeof fetch>().mockImplementation(async () => {
      order.push("source");
      return Response.json(implementationPacket());
    });
    const response = await createApp({ contractAbiFetch: source, now: () => 0 }).request(
      implementationPath,
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(implementationAbiEvidenceSchema.parse(await response.json())).toMatchObject({
      schemaVersion: "safu.erc1167-implementation-abi.v1",
      target: address,
      targetRuntimeCode: cloneTargetRuntime,
      targetRuntimeCodeHash: keccak256(cloneTargetRuntime),
      implementation: other,
      dispatch: "erc1167-canonical",
      implementationAbi: { address: other, runtimeCodeHash: keccak256(runtime) },
    });
    expect(order).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getCode",
      "source",
      "eth_getBlockByNumber",
    ]);
    expect(ledger).toHaveLength(5);
    expect(source).toHaveBeenCalledTimes(1);
    expect(String(source.mock.calls[0]?.[0])).toContain(`/${other}?`);
  });

  it("does not treat a canonical clone prefix with appended bytes as ERC-1167 evidence", async () => {
    const appendedRuntime: Hex = `${cloneTargetRuntime}00`;
    const ledger = mockRpc((rpc) => {
      const result =
        rpc.method === "eth_getCode" && rpc.params?.[0] === address
          ? appendedRuntime
          : implementationReply(rpc);
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
    });
    const source = vi.fn<typeof fetch>().mockResolvedValue(Response.json(implementationPacket()));
    const response = await createApp({ contractAbiFetch: source, now: () => 0 }).request(
      implementationPath,
      {},
      env,
    );
    expect(response.status).toBe(200);
    expect(implementationAbiEvidenceSchema.parse(await response.json())).toMatchObject({
      schemaVersion: "safu.implementation-abi.v1",
      targetRuntimeCodeHash: keccak256(appendedRuntime),
      slotWord,
      dispatch: "unverified",
    });
    expect(ledger.map((rpc) => rpc.method)).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getStorageAt",
      "eth_getCode",
      "eth_getBlockByNumber",
    ]);
  });

  it.each(["exact_match", "match"])(
    "observes %s at one block without asserting dispatch",
    async (runtimeMatch) => {
      const order: string[] = [];
      const ledger = mockRpc((rpc) => {
        order.push(rpc.method);
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) });
      });
      const source = vi.fn<typeof fetch>().mockImplementation(async function (
        this: unknown,
        input,
        options,
      ) {
        expect(this).toBe(globalThis);
        expect(String(input)).toBe(
          `https://sourcify.dev/server/v2/contract/31337/${other}?fields=abi%2CruntimeBytecode.onchainBytecode`,
        );
        expect(options?.redirect).toBe("manual");
        expect(options?.body).toBeUndefined();
        order.push("source");
        return Response.json(
          implementationPacket({
            runtimeMatch,
            proxyResolution: { implementations: [{ address }] },
          }),
        );
      });
      const response = await createApp({ contractAbiFetch: source, now: () => 0 }).request(
        implementationPath,
        {},
        env,
      );
      expect(response.status).toBe(200);
      const evidence = implementationAbiEvidenceSchema.parse(await response.json());
      expect(evidence).toMatchObject({
        schemaVersion: "safu.implementation-abi.v1",
        chainId: 31337,
        target: address,
        targetRuntimeCodeHash: keccak256(targetRuntime),
        blockNumber: "123",
        blockHash: hash,
        slot,
        slotWord,
        implementation: other,
        dispatch: "unverified",
        implementationAbi: {
          address: other,
          chainId: 31337,
          blockNumber: "123",
          blockHash: hash,
          runtimeCodeHash: keccak256(runtime),
          functions: [{ signature: "setValue(uint256)", inputNames: ["value"] }],
          source: { runtimeMatch, matchId: "123" },
        },
      });
      expect(order).toEqual([
        "eth_chainId",
        "eth_getBlockByNumber",
        "eth_getCode",
        "eth_getStorageAt",
        "eth_getCode",
        "source",
        "eth_getBlockByNumber",
      ]);
      expect(ledger).toHaveLength(6);
      expect(source).toHaveBeenCalledTimes(1);
      expect(response.headers.get("cache-control")).toBe("no-store");
      // Arbitrary target code plus an observed slot is deliberately accepted only as unverified evidence.
      expect(JSON.stringify(evidence)).not.toContain("proxyResolution");
    },
  );

  it("identifies a missing source as the observed implementation address", async () => {
    const ledger = mockRpc((rpc) =>
      Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) }),
    );
    const source = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }));
    const response = await createApp({ contractAbiFetch: source }).request(
      implementationPath,
      {},
      env,
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: {
        code: "contract_abi_not_found",
        message:
          "Sourcify has no verified contract record for the observed implementation address. The call remains unknown.",
      },
    });
    expect(source).toHaveBeenCalledTimes(1);
    expect(String(source.mock.calls[0]?.[0])).toContain(`/${other}?`);
    expect(ledger.map((rpc) => rpc.method)).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getStorageAt",
      "eth_getCode",
    ]);
  });

  it.each([
    "",
    "direct",
    "beacon",
    "eip1967",
    "eip1967-implementation",
    "implementation&mode=implementation",
  ])("refuses invalid/duplicate mode before work (%s)", async (mode) => {
    const source = vi.fn<typeof fetch>();
    const factory = vi.fn();
    const response = await createApp({
      contractAbiFetch: source,
      contractAbiClientFactory: factory,
    }).request(`${path}&mode=${mode}`, {}, env);
    expect(response.status).toBe(400);
    expect(source).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "zero clone implementation",
      phase: 3,
      result: `0x363d3d373d3d3d363d73${zeroAddress.slice(2)}5af43d82803e903d91602b57fd5bf3`,
      status: 404,
    },
    {
      name: "self clone implementation",
      phase: 3,
      result: `0x363d3d373d3d3d363d73${address.slice(2)}5af43d82803e903d91602b57fd5bf3`,
      status: 404,
    },
    { name: "zero", phase: 4, result: `0x${"00".repeat(32)}`, status: 404 },
    { name: "self", phase: 4, result: `0x${"00".repeat(12)}${address.slice(2)}`, status: 404 },
    { name: "short slot", phase: 4, result: "0x01", status: 502 },
    { name: "oversized slot", phase: 4, result: `0x${"ab".repeat(33)}`, status: 502 },
    { name: "nonhex slot", phase: 4, result: `0x${"zz".repeat(32)}`, status: 502 },
    { name: "empty target", phase: 3, result: "0x", status: 404 },
    { name: "empty implementation", phase: 5, result: "0x", status: 404 },
    { name: "target delegation", phase: 3, result: `0xef0100${other.slice(2)}`, status: 404 },
    {
      name: "implementation delegation",
      phase: 5,
      result: `0xef0100${address.slice(2)}`,
      status: 404,
    },
    { name: "oversized target", phase: 3, result: `0x${"ab".repeat(65537)}`, status: 502 },
    { name: "oversized implementation", phase: 5, result: `0x${"ab".repeat(65537)}`, status: 502 },
    { name: "wrong chain", phase: 1, result: "0x1", status: 502 },
    { name: "malformed header", phase: 2, result: { ...header, number: "0x007b" }, status: 502 },
  ])(
    "refuses $name without source, queued reads or fallback",
    async ({ phase, result, status }) => {
      const ledger = mockRpc((rpc) =>
        Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          result: ledger.length === phase ? result : implementationReply(rpc),
        }),
      );
      const source = vi.fn<typeof fetch>();
      const response = await createApp({ contractAbiFetch: source }).request(
        implementationPath,
        {},
        env,
      );
      expect(response.status).toBe(status);
      expect(ledger).toHaveLength(phase);
      expect(source).not.toHaveBeenCalled();
      expect(await response.text()).not.toContain("slotWord");
    },
  );

  it.each(["unsupported", "reorg", "height"])(
    "refuses %s pinned RPC evidence without another lookup",
    async (variant) => {
      const ledger = mockRpc((rpc) =>
        Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          ...(variant === "unsupported" && rpc.method === "eth_getStorageAt"
            ? { error: { code: -32602, message: "PRIVATE block objects unsupported" } }
            : {
                result:
                  rpc.params?.[0] === "0x7b"
                    ? {
                        ...header,
                        ...(variant === "height"
                          ? { number: "0x7c" }
                          : { hash: `0x${"cd".repeat(32)}` }),
                      }
                    : implementationReply(rpc),
              }),
        }),
      );
      const source = vi.fn<typeof fetch>().mockResolvedValue(Response.json(implementationPacket()));
      const response = await createApp({ contractAbiFetch: source }).request(
        implementationPath,
        {},
        env,
      );
      expect(response.status).toBe(502);
      expect(ledger).toHaveLength(variant === "unsupported" ? 4 : 6);
      expect(source).toHaveBeenCalledTimes(variant === "unsupported" ? 0 : 1);
      expect(await response.text()).not.toContain("PRIVATE");
    },
  );

  it.each([
    { overrides: { address }, status: 502 },
    { overrides: { chainId: "1" }, status: 502 },
    { overrides: { runtimeBytecode: { onchainBytecode: targetRuntime } }, status: 409 },
    { overrides: { runtimeMatch: null, creationMatch: "exact_match" }, status: 502 },
  ])(
    "requires actual implementation source identity/runtime (%j)",
    async ({ overrides, status }) => {
      const ledger = mockRpc((rpc) =>
        Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) }),
      );
      const source = vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json(implementationPacket(overrides)));
      const response = await createApp({ contractAbiFetch: source }).request(
        implementationPath,
        {},
        env,
      );
      expect(response.status).toBe(status);
      expect(ledger).toHaveLength(5);
      expect(source).toHaveBeenCalledTimes(1);
    },
  );

  it.each([1, 2, 3, 4, 5, 6])("cancels after RPC phase%d before any later phase", async (phase) => {
    const controller = new AbortController();
    const ledger = mockRpc((rpc) => {
      if (ledger.length === phase) controller.abort();
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) });
    });
    const source = vi.fn<typeof fetch>().mockResolvedValue(Response.json(implementationPacket()));
    const response = await createApp({ contractAbiFetch: source }).request(
      implementationPath,
      { signal: controller.signal },
      env,
    );
    expect(response.status).toBe(502);
    await Promise.resolve();
    expect(ledger).toHaveLength(phase);
    expect(source).toHaveBeenCalledTimes(phase === 6 ? 1 : 0);
  });

  it("shares the same no-queue action admission with direct lookup and releases failure", async () => {
    const ledger = mockRpc((rpc) =>
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result:
          rpc.method === "eth_getStorageAt" || rpc.params?.[0] === other
            ? implementationReply(rpc)
            : reply(rpc),
      }),
    );
    const held = gate(),
      entered = gate();
    const source = vi.fn<typeof fetch>().mockImplementation(async () => {
      entered.release();
      await held.promise;
      return Response.json(implementationPacket());
    });
    const app = createApp({ contractAbiFetch: source, clientFactory: () => normalClient() });
    const pending = app.request(implementationPath, ip("a"), env);
    await entered.promise;
    expect((await app.request(path, ip("b"), env)).status).toBe(429);
    expect(
      (await app.request(`/api/safe?chainId=31337&address=${address}`, ip("c"), env)).status,
    ).toBe(200);
    held.release();
    expect((await pending).status).toBe(200);
    expect(ledger).toHaveLength(6);
  });

  it("cancels a stalled implementation source stream after its five real state reads", async () => {
    const controller = new AbortController(),
      started = gate(),
      cancel = vi.fn();
    const ledger = mockRpc((rpc) =>
      Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) }),
    );
    const source = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          new ReadableStream({
            start() {
              started.release();
            },
            cancel,
          }),
          { headers: { "Content-Type": "application/json" } },
        ),
    );
    const pending = createApp({ contractAbiFetch: source }).request(
      implementationPath,
      { signal: controller.signal },
      env,
    );
    await started.promise;
    controller.abort();
    expect((await pending).status).toBe(502);
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(ledger).toHaveLength(5);
  });

  it.each(["missing", "lying"])(
    "caps implementation source %s byte streams and skips final header",
    async (variant) => {
      const ledger = mockRpc((rpc) =>
        Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) }),
      );
      const body = stream(" ".repeat(256 * 1024 + 1), variant === "lying" ? "1" : undefined);
      const response = await createApp({ contractAbiFetch: async () => body.response }).request(
        implementationPath,
        {},
        env,
      );
      expect(response.status).toBe(502);
      expect(body.cancel).toHaveBeenCalledTimes(1);
      expect(ledger).toHaveLength(5);
    },
  );
  it.each(["truthful", "missing", "lying"])(
    "bounds %s raw storage responses at the actual transport",
    async (variant) => {
      let body: ReturnType<typeof stream> | undefined;
      const ledger = mockRpc((rpc) => {
        if (rpc.method !== "eth_getStorageAt")
          return Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) });
        body = stream(
          JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: slotWord }) +
            " ".repeat(1024 * 1024),
          variant === "missing" ? undefined : variant === "lying" ? "1" : String(1024 * 1024 + 100),
        );
        return body.response;
      });
      const source = vi.fn<typeof fetch>();
      const response = await createApp({ contractAbiFetch: source }).request(
        implementationPath,
        {},
        env,
      );
      expect(response.status).toBe(502);
      expect(ledger).toHaveLength(4);
      expect(body?.cancel).toHaveBeenCalledTimes(1);
      expect(source).not.toHaveBeenCalled();
    },
  );
  it("stops implementation work at the existing ten-second whole-action deadline", async () => {
    vi.useFakeTimers();
    const ledger = mockRpc(async (rpc, signal) => {
      await new Promise<void>((done, reject) => {
        const timer = setTimeout(done, 2000);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
      return Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) });
    });
    const source = vi.fn<typeof fetch>();
    const pending = createApp({ contractAbiFetch: source }).request(implementationPath, {}, env);
    await vi.advanceTimersByTimeAsync(10000);
    expect((await pending).status).toBe(504);
    expect(ledger).toHaveLength(5);
    expect(source).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20000);
    expect(ledger).toHaveLength(5);
  });
  it("retains the three-second source timeout and cancels its late response", async () => {
    vi.useFakeTimers();
    const held = gate(),
      late = stream(JSON.stringify(implementationPacket()));
    const ledger = mockRpc((rpc) =>
      Response.json({ jsonrpc: "2.0", id: rpc.id, result: implementationReply(rpc) }),
    );
    const source = vi.fn<typeof fetch>().mockImplementation(async () => {
      await held.promise;
      return late.response;
    });
    const pending = createApp({ contractAbiFetch: source }).request(implementationPath, {}, env);
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).status).toBe(504);
    expect(ledger).toHaveLength(5);
    held.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(late.cancel).toHaveBeenCalledTimes(1);
  });
  it("shares the six-per-minute attempt budget between both explicit modes", async () => {
    let time = 1800000000000;
    const ledger = mockRpc((rpc) =>
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result: rpc.method === "eth_getCode" ? runtime : implementationReply(rpc),
      }),
    );
    const source = vi
      .fn<typeof fetch>()
      .mockImplementation(async (input) =>
        Response.json(String(input).includes(`/${other}?`) ? implementationPacket() : packet()),
      );
    const app = createApp({ contractAbiFetch: source, now: () => time });
    await Array.from({ length: 6 }, (_, index) => index).reduce(async (previous, index) => {
      await previous;
      time += 1001;
      expect(
        (await app.request(index % 2 ? implementationPath : path, ip("shared-modes"), env)).status,
      ).toBe(200);
    }, Promise.resolve());
    expect((await app.request(implementationPath, ip("shared-modes"), env)).status).toBe(429);
    expect(source).toHaveBeenCalledTimes(6);
    expect(ledger).toHaveLength(30);
  });
});
