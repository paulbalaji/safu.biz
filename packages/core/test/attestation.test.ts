import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createPublicClient, custom, isHex, keccak256, type Hex } from "viem";
import { z } from "zod";
import {
  attestSafeRuntime,
  UnsupportedSafeRuntimeError,
  type SafeRuntimeAttestationInput,
} from "../src/attestation.js";

const hexSchema = z.custom<Hex>((value) => isHex(value, { strict: true }));
const provenance = z
  .object({
    runtimes: z.array(
      z.object({
        version: z.string(),
        contract: z.string(),
        runtimeCodeHash: hexSchema,
        runtime: hexSchema.optional(),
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
const proxies = provenance.runtimes
  .filter((entry) => entry.contract.endsWith("Proxy"))
  .map((entry) => {
    if (!entry.runtime) throw new Error("Missing official proxy runtime vector");
    return { ...entry, runtime: entry.runtime };
  });
function artifact(name: "Safe" | "SafeL2") {
  return z
    .object({ deployedBytecode: hexSchema })
    .parse(
      JSON.parse(
        readFileSync(
          new URL(`../../../contracts/artifacts/safe-1.5.0/${name}.json`, import.meta.url),
          "utf8",
        ),
      ),
    ).deployedBytecode;
}
const baseRuntime = artifact("Safe");
const l2Runtime = artifact("SafeL2");
const safe = "0x1111111111111111111111111111111111111111";
const singleton = "0x2222222222222222222222222222222222222222";
const slot = `0x${"00".repeat(12)}${singleton.slice(2)}`;
const blockNumber = 123n;

function fixture(
  options: { proxy?: unknown; slot?: unknown; singleton?: unknown; signal?: AbortSignal } = {},
) {
  const calls: { method: string; params: unknown }[] = [];
  let afterRead: (() => void) | undefined;
  const client = createPublicClient({
    transport: custom(
      {
        request: async ({ method, params }) => {
          calls.push({ method, params });
          const result =
            method === "eth_getStorageAt"
              ? Object.hasOwn(options, "slot")
                ? options.slot
                : slot
              : calls.length === 1
                ? Object.hasOwn(options, "proxy")
                  ? options.proxy
                  : proxies[0]?.runtime
                : Object.hasOwn(options, "singleton")
                  ? options.singleton
                  : baseRuntime;
          afterRead?.();
          return result;
        },
      },
      { retryCount: 0 },
    ),
  });
  const input: SafeRuntimeAttestationInput = {
    client,
    safe,
    expectedVersion: "1.5.0",
    blockNumber,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  return {
    input,
    calls,
    afterRead: (callback: () => void) => {
      afterRead = callback;
    },
  };
}

describe("exact official Safe runtime attestation", () => {
  it("checks independent released runtime byte vectors against published singleton/proxy hashes", () => {
    expect(keccak256(baseRuntime)).toBe(
      "0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2",
    );
    expect(keccak256(l2Runtime)).toBe(
      "0x180193227186ccb85316c94db1f0d156ed932b14712cfaac78901899178572dc",
    );
    expect(proxies).toHaveLength(3);
    for (const entry of proxies) expect(keccak256(entry.runtime)).toBe(entry.runtimeCodeHash);
  });

  for (const proxy of proxies) {
    for (const [variant, runtime] of [
      ["Safe", baseRuntime],
      ["SafeL2", l2Runtime],
    ] as const) {
      it(`recognizes ${proxy.version} proxy with newer1.5.0 ${variant}, including legitimate upgrades`, async () => {
        const { input, calls } = fixture({ proxy: proxy.runtime, singleton: runtime });
        await expect(attestSafeRuntime(input)).resolves.toEqual({
          safe,
          singleton,
          version: "1.5.0",
          variant,
          blockNumber,
          proxyCodeHash: proxy.runtimeCodeHash,
          singletonCodeHash: keccak256(runtime),
        });
        expect(calls).toEqual([
          { method: "eth_getCode", params: [safe, "0x7b"] },
          { method: "eth_getStorageAt", params: [safe, "0x0", "0x7b"] },
          { method: "eth_getCode", params: [singleton, "0x7b"] },
        ]);
      });
    }
  }

  it("uses the low160 slot bits even when upper96 bits are nonzero", async () => {
    const { input } = fixture({ slot: `0x${"ff".repeat(12)}${singleton.slice(2)}` });
    await expect(attestSafeRuntime(input)).resolves.toMatchObject({ singleton });
  });

  for (const proxy of [
    "0x",
    "0x00",
    "0x0",
    "0xzz",
    "0x" + "00".repeat(172),
    4,
    false,
    null,
    undefined,
  ]) {
    it(`refuses unknown/malformed/oversize proxy runtime ${String(proxy).slice(0, 30)}`, async () => {
      const { input, calls } = fixture({ proxy });
      await expect(attestSafeRuntime(input)).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
      expect(calls).toHaveLength(1);
    });
  }

  it.each([baseRuntime, proxies[0]?.runtime.slice(0, -2) + "00"])(
    "does not trust a false VERSION, a singleton directly, or changed proxy metadata (%#)",
    async (proxy) => {
      const { input, calls } = fixture({ proxy });
      await expect(attestSafeRuntime(input)).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
      expect(calls).toHaveLength(1);
      expect(calls.every((call) => call.method !== "eth_call")).toBe(true);
    },
  );

  for (const storage of [
    "0x",
    "0x00",
    "0x" + "00".repeat(32),
    "0x" + "11".repeat(33),
    "0x" + "gg".repeat(32),
    false,
    null,
    undefined,
  ]) {
    it(`refuses missing/malformed singleton storage ${String(storage).slice(0, 30)}`, async () => {
      const { input, calls } = fixture({ slot: storage });
      await expect(attestSafeRuntime(input)).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
      expect(calls).toHaveLength(2);
    });
  }

  for (const runtime of [
    "0x",
    "0x00",
    "0x0",
    "0xzz",
    "0x" + "00".repeat(24_577),
    false,
    null,
    undefined,
    baseRuntime.slice(0, -2) + "ff",
  ]) {
    it(`refuses unknown/malformed/modified singleton runtime ${String(runtime).slice(0, 30)}`, async () => {
      const { input, calls } = fixture({ singleton: runtime });
      await expect(attestSafeRuntime(input)).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
      expect(calls).toHaveLength(3);
    });
  }

  it("rejects release disagreement despite valid proxy and exact known singleton", async () => {
    const { input } = fixture();
    await expect(attestSafeRuntime({ ...input, expectedVersion: "1.3.0" })).rejects.toThrow(
      "mismatched",
    );
  });

  it.each([
    ["blockNumber", undefined],
    ["blockNumber", -1n],
    ["expectedVersion", undefined],
    ["expectedVersion", "9.0.0"],
    ["expectedVersion", "1.4.0"],
  ] as const)(
    "does not silently default missing or unsupported context %s=%s",
    async (key, value) => {
      const { input, calls } = fixture();
      Object.defineProperty(input, key, { value });
      await expect(attestSafeRuntime(input)).rejects.toBeInstanceOf(UnsupportedSafeRuntimeError);
      expect(calls).toHaveLength(0);
    },
  );

  it.each(["0x00", "0x52908400098527886E0f7030069857D2E4169EE7"] as const)(
    "refuses malformed Safe address/checksum %s before any RPC",
    async (address) => {
      const { input, calls } = fixture();
      await expect(attestSafeRuntime({ ...input, safe: address })).rejects.toBeInstanceOf(
        UnsupportedSafeRuntimeError,
      );
      expect(calls).toHaveLength(0);
    },
  );

  it.each([0, 1, 2, 3])(
    "stops subsequent reads after cancellation at read%d",
    async (stopAfter) => {
      const controller = new AbortController();
      const { input, calls, afterRead } = fixture({ signal: controller.signal });
      if (stopAfter === 0) controller.abort();
      afterRead(() => {
        if (calls.length === stopAfter) controller.abort();
      });
      await expect(attestSafeRuntime(input)).rejects.toMatchObject({ name: "AbortError" });
      expect(calls).toHaveLength(stopAfter);
    },
  );

  it("propagates an RPC failure without retries or additional work", async () => {
    let reads = 0;
    const { input } = fixture();
    const failure = new Error("RPC unavailable");
    input.client.getCode = async () => {
      reads += 1;
      throw failure;
    };
    await expect(attestSafeRuntime(input)).rejects.toBe(failure);
    expect(reads).toBe(1);
  });
});
