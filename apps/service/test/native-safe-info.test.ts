import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { URL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  getAddress,
  isHex,
  keccak256,
  numberToHex,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";
import type { NativeCoordinationScope } from "@safu/core/native-coordination";
import {
  NATIVE_SAFE_INFO_BYTES,
  parseNativeSafeInfoEnvelope,
  readNativeSafeInfo,
} from "../src/native-safe-info.js";

const hex = z.custom<Hex>((value) => isHex(value, { strict: true }));
const provenance = z
  .object({
    runtimes: z.array(
      z.object({
        version: z.string(),
        contract: z.string(),
        runtimeBytes: z.number().int().positive(),
        runtimeCodeHash: hex,
        artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    ),
  })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../docs/contracts-runtime-provenance.json", import.meta.url),
        "utf8",
      ),
    ),
  );
function official(name: "Safe" | "SafeProxy") {
  const bytes = readFileSync(
    new URL(`../../../contracts/artifacts/safe-1.5.0/${name}.json`, import.meta.url),
  );
  const row = provenance.runtimes.find(
    (item) => item.version === "1.5.0" && item.contract === name,
  );
  if (!row) throw new Error("Missing official runtime provenance");
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(row.artifactSha256);
  const code = z
    .object({ contractName: z.literal(name), deployedBytecode: hex })
    .parse(JSON.parse(bytes.toString("utf8"))).deployedBytecode;
  expect((code.length - 2) / 2).toBe(row.runtimeBytes);
  expect(keccak256(code)).toBe(row.runtimeCodeHash);
  return code;
}
const proxyCode = official("SafeProxy"),
  singletonCode = official("Safe");
const safe = "0x4444444444444444444444444444444444444444";
const singleton = "0x2222222222222222222222222222222222222222";
const sentinel = "0x0000000000000000000000000000000000000001";
const scope: NativeCoordinationScope = { chainId: 31337, safe };
const hashA = numberToHex(1n, { size: 32 }),
  hashB = numberToHex(2n, { size: 32 });
const guardSlot = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const fallbackSlot = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
const addressAt = (value: number) => getAddress(numberToHex(BigInt(value), { size: 20 }));
const owners = [addressAt(100), addressAt(101), addressAt(102)];
const modules = Array.from({ length: 16 }, (_, index) => addressAt(1000 + index));
// Independent public Safe ABI, not the service reader's return projector.
const abi = parseAbi([
  "function VERSION() view returns (string)",
  "function nonce() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getModulesPaginated(address start,uint256 pageSize) view returns (address[],address)",
]);
const contractParameters = z.tuple([
  z.object({ to: z.string(), data: hex }),
  z.string().regex(/^0x[0-9a-f]+$/),
]);
interface Call {
  method: string;
  params: unknown;
}
function decoded(call: Call) {
  const [transaction] = contractParameters.parse(call.params);
  expect(getAddress(transaction.to)).toBe(safe);
  return decodeFunctionData({ abi, data: transaction.data });
}
interface Options {
  version?: string;
  chainId?: number;
  owners?: readonly Address[];
  threshold?: bigint;
  nonce?: bigint;
  modules?: readonly Address[];
  next?: Address;
  guard?: Address;
  fallback?: Address;
  header?: (ordinal: number) => unknown;
  reply?: (call: Call, index: number, normal: () => unknown) => unknown | Promise<unknown>;
}
function fixture(options: Options = {}) {
  const calls: Call[] = [];
  let active = 0,
    peak = 0,
    headers = 0;
  function normal(call: Call, header: number): unknown {
    if (call.method === "eth_chainId") return numberToHex(options.chainId ?? 31337);
    if (call.method === "eth_getBlockByNumber") {
      const [block, full] = z.tuple([z.string(), z.literal(false)]).parse(call.params);
      expect(full).toBe(false);
      expect(block).toBe(header <= 2 ? "latest" : "0x7b");
      return options.header?.(header) ?? { number: "0x7b", hash: hashA };
    }
    if (call.method === "eth_call") {
      const value = decoded(call);
      switch (value.functionName) {
        case "VERSION":
          return encodeAbiParameters([{ type: "string" }], [options.version ?? "1.5.0"]);
        case "nonce":
          return encodeAbiParameters([{ type: "uint256" }], [options.nonce ?? 7n]);
        case "getOwners":
          return encodeAbiParameters([{ type: "address[]" }], [options.owners ?? owners]);
        case "getThreshold":
          return encodeAbiParameters([{ type: "uint256" }], [options.threshold ?? 2n]);
        case "getModulesPaginated":
          expect(value.args).toEqual([sentinel, 16n]);
          return encodeAbiParameters(
            [{ type: "address[]" }, { type: "address" }],
            [options.modules ?? [], options.next ?? sentinel],
          );
      }
    }
    if (call.method === "eth_getStorageAt") {
      const [target, slot, block] = z
        .tuple([z.string(), z.string(), z.string()])
        .parse(call.params);
      expect(getAddress(target)).toBe(safe);
      expect(block).toBe("0x7b");
      if (slot === "0x0") return encodeAbiParameters([{ type: "address" }], [singleton]);
      if (slot === guardSlot)
        return encodeAbiParameters([{ type: "address" }], [options.guard ?? zeroAddress]);
      if (slot === fallbackSlot)
        return encodeAbiParameters([{ type: "address" }], [options.fallback ?? zeroAddress]);
      throw new Error("Unexpected storage slot");
    }
    if (call.method === "eth_getCode") {
      const [target, block] = z.tuple([z.string(), z.string()]).parse(call.params);
      expect(block).toBe("0x7b");
      if (getAddress(target) === safe) return proxyCode;
      if (getAddress(target) === singleton) return singletonCode;
      throw new Error("Unexpected code address");
    }
    throw new Error("Unexpected RPC method " + call.method);
  }
  const client = createPublicClient({
    ccipRead: false,
    transport: custom(
      {
        request: async ({ method, params }) => {
          const call = { method, params: params ?? [] };
          calls.push(call);
          const header = method === "eth_getBlockByNumber" ? ++headers : 0;
          active++;
          peak = Math.max(peak, active);
          try {
            return await (options.reply
              ? options.reply(call, calls.length - 1, () => normal(call, header))
              : Promise.resolve(normal(call, header)));
          } finally {
            active--;
          }
        },
      },
      { retryCount: 0 },
    ),
  });
  return { client, calls, active: () => active, peak: () => peak };
}
function expectedInfo(options: Options = {}) {
  return {
    address: safe,
    nonce: (options.nonce ?? 7n).toString(),
    threshold: Number(options.threshold ?? 2n),
    owners: [...(options.owners ?? owners)],
    singleton,
    modules: [...(options.modules ?? [])],
    fallbackHandler: options.fallback ?? zeroAddress,
    guard: options.guard ?? zeroAddress,
    version: options.version ?? "1.5.0",
  };
}
function deferred() {
  let resolve: () => void = () => {
    throw new Error("Uninitialized deferred");
  };
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve: () => resolve() };
}
const alive = () => new AbortController().signal;

describe("native Safe info from independent official-runtime and ABI responses", () => {
  it("returns only nine exact fields after17 decoded RPC at one anchored height", async () => {
    const options = {
      guard: addressAt(200),
      fallback: addressAt(201),
      modules: modules.slice(0, 2),
    };
    const f = fixture(options),
      result = await readNativeSafeInfo(scope, f.client, alive());
    expect(result).toEqual({ scope, info: expectedInfo(options) });
    expect(Object.keys(result.info).sort()).toEqual(
      [
        "address",
        "nonce",
        "threshold",
        "owners",
        "singleton",
        "modules",
        "fallbackHandler",
        "guard",
        "version",
      ].sort(),
    );
    expect(f.calls).toHaveLength(17);
    expect(
      Object.fromEntries(
        ["eth_chainId", "eth_getBlockByNumber", "eth_call", "eth_getStorageAt", "eth_getCode"].map(
          (method) => [method, f.calls.filter((row) => row.method === method).length],
        ),
      ),
    ).toEqual({
      eth_chainId: 2,
      eth_getBlockByNumber: 4,
      eth_call: 6,
      eth_getStorageAt: 3,
      eth_getCode: 2,
    });
    expect(f.calls.some((row) => row.method === "eth_blockNumber")).toBe(false);
    expect(f.calls[0]?.method).toBe("eth_chainId");
    expect(f.calls[1]).toEqual({ method: "eth_getBlockByNumber", params: ["latest", false] });
    const stateCalls = f.calls
      .slice(2, 6)
      .map((row) => decoded(row).functionName)
      .sort();
    expect(stateCalls).toEqual(["VERSION", "nonce", "getOwners", "getThreshold"].sort());
    for (const row of f.calls.filter((item) =>
      ["eth_call", "eth_getStorageAt", "eth_getCode"].includes(item.method),
    )) {
      expect(Array.isArray(row.params) && row.params.at(-1)).toBe("0x7b");
    }
    expect(
      f.calls.filter((row) => row.method === "eth_getBlockByNumber").map((row) => row.params),
    ).toEqual([
      ["latest", false],
      ["latest", false],
      ["0x7b", false],
      ["0x7b", false],
    ]);
    expect(f.active()).toBe(0);
    expect(f.peak()).toBeLessThanOrEqual(4);
  });

  it("admits256 distinct owners/16 complete modules and maxuint256 nonce below16KiB", async () => {
    const options = {
      owners: Array.from({ length: 256 }, (_, i) => addressAt(3000 + i)),
      modules,
      threshold: 256n,
      nonce: (1n << 256n) - 1n,
    };
    const f = fixture(options),
      result = await readNativeSafeInfo(scope, f.client, alive());
    expect(new Set(result.info.owners).size).toBe(256);
    expect(result.info.modules).toEqual(modules);
    expect(result.info).toEqual(expectedInfo(options));
    expect(f.calls).toHaveLength(17);
    expect(new TextEncoder().encode(JSON.stringify(result.info)).length).toBeLessThanOrEqual(
      16 * 1024,
    );
    expect(NATIVE_SAFE_INFO_BYTES).toBe(16 * 1024);
  });

  it("maps only observed zero slots and a complete empty module page to zero/empty", async () => {
    const f = fixture(),
      result = await readNativeSafeInfo(scope, f.client, alive());
    expect(result.info).toEqual(expectedInfo());
    expect(f.calls).toHaveLength(17);
  });

  it("refuses openingA/stateA followed by same-height all-later-B headers", async () => {
    const f = fixture({
      header: (ordinal) => ({ number: "0x7b", hash: ordinal === 1 ? hashA : hashB }),
    });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 503,
      code: "native_safe_info_snapshot",
    });
    expect(
      f.calls
        .slice(2, 6)
        .map((row) => decoded(row).functionName)
        .sort(),
    ).toEqual(["VERSION", "nonce", "getOwners", "getThreshold"].sort());
    expect(f.calls.filter((row) => row.method === "eth_getBlockByNumber")).toHaveLength(3);
    expect(f.calls.some((row) => row.method === "eth_getCode")).toBe(false);
    expect(f.calls).toHaveLength(13);
    expect(f.active()).toBe(0);
  });

  it("refuses a changed final hash after otherwise valid state/extensions/runtime", async () => {
    const f = fixture({
      header: (ordinal) => ({ number: "0x7b", hash: ordinal === 4 ? hashB : hashA }),
    });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 503,
      code: "native_safe_info_snapshot",
    });
    expect(f.calls).toHaveLength(17);
    expect(f.active()).toBe(0);
  });

  it.each([
    { number: "0x00", hash: hashA },
    { number: "0x7b", hash: "0x01" },
    { number: "0x7b", hash: null },
  ])("malformed opening header starts no state calls: %j", async (header) => {
    const f = fixture({ header: () => header });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 503,
    });
    expect(f.calls.map((row) => row.method)).toEqual(["eth_chainId", "eth_getBlockByNumber"]);
  });

  it.each(["1.4.0", "1.6.0"])("refuses unsupported reported version %s", async (version) => {
    const f = fixture({ version });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 422,
    });
    expect(f.calls).toHaveLength(6);
    expect(f.calls.some((row) => row.method === "eth_getCode")).toBe(false);
  });

  it("refuses foreign chain before opening header/state", async () => {
    const f = fixture({ chainId: 1 });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 503,
    });
    expect(f.calls.map((row) => row.method)).toEqual(["eth_chainId"]);
  });

  it("refuses a valid continued16module page instead of truncating it", async () => {
    const last = modules.at(-1);
    if (!last) throw new Error("Missing maximum-page fixture");
    const f = fixture({ modules, next: last });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 503,
    });
    expect(f.calls).toHaveLength(13);
    expect(f.calls.some((row) => row.method === "eth_getCode")).toBe(false);
  });

  const firstModule = modules.at(0);
  if (!firstModule) throw new Error("Missing duplicate module fixture");
  const invalidModules: { name: string; entries: Address[] }[] = [
    { name: "sentinel", entries: [sentinel] },
    { name: "zero", entries: [zeroAddress] },
    { name: "duplicate", entries: [firstModule, firstModule] },
  ];
  it.each(invalidModules)("refuses invalid module membership $name", async ({ entries }) => {
    const f = fixture({ modules: entries });
    await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
      status: 503,
    });
    expect(f.calls).toHaveLength(13);
  });

  it.each([guardSlot, fallbackSlot])(
    "unavailable extension slot never becomes zero: %s",
    async (slot) => {
      const f = fixture({
        reply: (row, _index, normal) => {
          if (
            row.method === "eth_getStorageAt" &&
            Array.isArray(row.params) &&
            row.params[1] === slot
          )
            throw new Error("Unavailable slot");
          return normal();
        },
      });
      await expect(readNativeSafeInfo(scope, f.client, alive())).rejects.toMatchObject({
        status: 503,
      });
      expect(f.calls).toHaveLength(13);
      expect(f.active()).toBe(0);
    },
  );

  it("malformed module ABI and unrecognized runtime refuse", async () => {
    const malformed = fixture({
      reply: (row, _index, normal) =>
        row.method === "eth_call" && decoded(row).functionName === "getModulesPaginated"
          ? "0x"
          : normal(),
    });
    await expect(readNativeSafeInfo(scope, malformed.client, alive())).rejects.toMatchObject({
      status: 503,
    });
    expect(malformed.calls).toHaveLength(13);
    const unknown = fixture({
      reply: (row, _index, normal) => (row.method === "eth_getCode" ? "0x6000" : normal()),
    });
    await expect(readNativeSafeInfo(scope, unknown.client, alive())).rejects.toMatchObject({
      status: 422,
    });
    expect(unknown.calls).toHaveLength(14);
  });

  it("requires every one of nine DTO fields and rejects extra/foreign/unsupported peers", () => {
    const info = expectedInfo();
    expect(parseNativeSafeInfoEnvelope({ scope, info }, scope)).toEqual({ scope, info });
    for (const key of Object.keys(info)) {
      const missing: Record<string, unknown> = { ...info };
      delete missing[key];
      expect(() => parseNativeSafeInfoEnvelope({ scope, info: missing }, scope)).toThrow();
    }
    for (const peer of [
      { scope, info: { ...info, extra: true } },
      { scope, info: { ...info, nonce: 7 } },
      { scope, info: { ...info, version: "1.4.0" } },
      { scope, info: { ...info, version: "1.6.0" } },
      { scope: { ...scope, chainId: 1 }, info },
      { scope: { ...scope, safe: addressAt(9000) }, info },
      { scope, info: { ...info, address: addressAt(9000) } },
      { scope, info, extra: true },
    ])
      expect(() => parseNativeSafeInfoEnvelope(peer, scope)).toThrow();
  });

  it("rejects unsupported1.4.0 peer data as a503 boundary failure", () => {
    expect(() =>
      parseNativeSafeInfoEnvelope({ scope, info: expectedInfo({ version: "1.4.0" }) }, scope),
    ).toThrowError(expect.objectContaining({ status: 503, code: "native_safe_info_response" }));
  });

  it("observes all four state RPC physically active before releasing their shared gate", async () => {
    const gate = deferred(),
      allStarted = deferred();
    let stateCalls = 0;
    const f = fixture({
      reply: async (row, _index, normal) => {
        if (
          row.method === "eth_call" &&
          ["VERSION", "nonce", "getOwners", "getThreshold"].includes(decoded(row).functionName) &&
          stateCalls < 4
        ) {
          stateCalls++;
          if (stateCalls === 4) allStarted.resolve();
          await gate.promise;
        }
        return normal();
      },
    });
    const pending = readNativeSafeInfo(scope, f.client, alive());
    try {
      await allStarted.promise;
      expect(f.active()).toBe(4);
      expect(f.peak()).toBe(4);
    } finally {
      gate.resolve();
    }
    await expect(pending).resolves.toEqual({ scope, info: expectedInfo() });
    expect(f.calls).toHaveLength(17);
    expect(f.active()).toBe(0);
  });

  it("a failed wave keeps every started sibling owned until physical settlement", async () => {
    const one = deferred(),
      two = deferred(),
      allStarted = deferred(),
      failureStarted = deferred();
    let stateCalls = 0,
      settled = false;
    const f = fixture({
      reply: async (row, _index, normal) => {
        if (row.method === "eth_call") {
          const name = decoded(row).functionName;
          if (["VERSION", "nonce", "getOwners", "getThreshold"].includes(name)) {
            stateCalls++;
            if (stateCalls === 4) allStarted.resolve();
            if (name === "nonce") await one.promise;
            if (name === "getOwners") await two.promise;
            if (name === "VERSION") {
              failureStarted.resolve();
              throw new Error("Failed state sibling");
            }
          }
        }
        return normal();
      },
    });
    const pending = readNativeSafeInfo(scope, f.client, alive()).then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    try {
      await Promise.all([allStarted.promise, failureStarted.promise]);
      await setImmediate();
      expect(settled).toBe(false);
      expect(f.calls).toHaveLength(6);
      one.resolve();
      await setImmediate();
      expect(settled).toBe(false);
    } finally {
      one.resolve();
      two.resolve();
    }
    expect(await pending).toMatchObject({ status: 503 });
    expect(f.active()).toBe(0);
    expect(f.calls).toHaveLength(6);
  });

  it("deadline abort while opening RPC is blocked starts no later wave and awaits settlement", async () => {
    const opening = deferred(),
      gate = deferred(),
      controller = new AbortController();
    let settled = false;
    const f = fixture({
      reply: async (row, _index, normal) => {
        if (row.method === "eth_getBlockByNumber") {
          opening.resolve();
          await gate.promise;
        }
        return normal();
      },
    });
    const pending = readNativeSafeInfo(scope, f.client, controller.signal).then(
      () => {
        settled = true;
        return null;
      },
      (error: unknown) => {
        settled = true;
        return error;
      },
    );
    const deadline = new Error("Owned request deadline");
    try {
      await opening.promise;
      controller.abort(deadline);
      await setImmediate();
      expect(settled).toBe(false);
      expect(f.calls).toHaveLength(2);
    } finally {
      gate.resolve();
    }
    expect(await pending).toBe(deadline);
    expect(f.active()).toBe(0);
    expect(f.calls.map((row) => row.method)).toEqual(["eth_chainId", "eth_getBlockByNumber"]);
  });

  it("an already expired deadline starts no client method", async () => {
    const f = fixture(),
      controller = new AbortController(),
      reason = new Error("Expired native request");
    controller.abort(reason);
    await expect(readNativeSafeInfo(scope, f.client, controller.signal)).rejects.toBe(reason);
    expect(f.calls).toEqual([]);
  });
});
