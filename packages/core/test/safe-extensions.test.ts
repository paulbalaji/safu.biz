import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  getAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import {
  readSafeExtensions,
  safeExtensionsObservationSchema,
  safeExtensionsReferenceSchema,
  type SafeExtensionsReference,
} from "../src/safe-extensions.js";

const safe = "0x1111111111111111111111111111111111111111";
const sentinel = "0x0000000000000000000000000000000000000001";
const hash = `0x${"ab".repeat(32)}` as Hex;
const reference = { chainId: 31337, safe, version: "1.5.0" } as const;
const block = { number: "0x7b", hash };
const word = (value: bigint): Hex => `0x${value.toString(16).padStart(64, "0")}`;
const versionBytes = (value: string) => encodeAbiParameters([{ type: "string" }], [value]);
const page = (addresses: readonly Address[] = [], next: Address = sentinel) =>
  encodeAbiParameters([{ type: "address[]" }, { type: "address" }], [addresses, next]);
const addresses = Array.from({ length: 17 }, (_, index) =>
  getAddress(`0x${(index + 100).toString(16).padStart(40, "0")}`),
);
function replies(): unknown[] {
  return ["0x7a69", block, versionBytes("1.5.0"), word(0n), word(0n), page(), block];
}
interface Request {
  method: string;
  params: unknown;
}
function fixture(
  reply: (index: number, request: Request) => unknown = (index) => replies()[index],
) {
  const requests: Request[] = [];
  const client = createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        const request = { method, params };
        requests.push(request);
        return await reply(requests.length - 1, request);
      },
    }),
  });
  return { client, requests };
}
function deferred() {
  let resolve: (value: unknown) => void = () => {
    throw new Error("Uninitialized deferred");
  };
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Safe extension observation", () => {
  it("brackets three fields with exactly seven raw calls at one numeric height", async () => {
    const { client, requests } = fixture();
    const result = await readSafeExtensions(reference, client);
    expect(result).toEqual({
      ...reference,
      runtimeIdentity: "not_checked",
      layoutBasis: "reported-version",
      blockNumber: "123",
      blockHash: hash,
      reportedVersion: "1.5.0",
      status: "complete",
      guard: { status: "observed", address: null },
      fallbackHandler: { status: "observed", address: null },
      modules: { status: "observed", addresses: [], continuation: false },
    });
    expect(requests.map(({ method }) => method)).toEqual([
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_call",
      "eth_getStorageAt",
      "eth_getStorageAt",
      "eth_call",
      "eth_getBlockByNumber",
    ]);
    expect(requests[1]?.params).toEqual(["latest", false]);
    expect(requests[6]?.params).toEqual(["0x7b", false]);
    for (const request of requests.slice(2, 6))
      expect(Array.isArray(request.params) && request.params.at(-1)).toBe("0x7b");
    expect(requests[5]?.params).toEqual([
      {
        to: safe,
        data: `0xcc2f8452${encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [sentinel, 16n]).slice(2)}`,
      },
      "0x7b",
    ]);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
  it("takes only the low 160 storage bits and bounds the maximum DTO", async () => {
    const values = replies();
    values[3] = word((1n << 255n) + 100n);
    values[4] = word(101n);
    values[5] = page(addresses.slice(0, 16), addresses[15]);
    const result = await readSafeExtensions(reference, fixture((i) => values[i]).client);
    expect(result).toMatchObject({
      status: "partial",
      guard: { address: addresses[0] },
      fallbackHandler: { address: addresses[1] },
      modules: { addresses: addresses.slice(0, 16), continuation: true },
    });
    expect(new TextEncoder().encode(JSON.stringify(result)).length).toBeLessThan(4096);
  });
  it.each(["1.3.0", "1.4.0", "1.4.1", "1.5.0"] as const)(
    "roundtrips empty through maximum module pages for %s",
    async (version) => {
      await Promise.all(
        Array.from({ length: 17 }, async (_, count) => {
          const values = replies();
          values[2] = versionBytes(version);
          values[5] = page(addresses.slice(0, count));
          expect(
            await readSafeExtensions({ ...reference, version }, fixture((i) => values[i]).client),
          ).toMatchObject({
            status: "complete",
            modules: { addresses: addresses.slice(0, count), continuation: false },
          });
        }),
      );
      const values = replies();
      values[2] = versionBytes(version);
      values[5] = page(addresses.slice(0, 16), version === "1.3.0" ? addresses[16] : addresses[15]);
      expect(
        await readSafeExtensions({ ...reference, version }, fixture((i) => values[i]).client),
      ).toMatchObject({ status: "partial", modules: { continuation: true } });
    },
  );
  it.each([
    page([zeroAddress]),
    page([sentinel]),
    page([safe, safe]),
    page([], zeroAddress),
    page(addresses),
    `${page()}00`,
    `0x${"00".repeat(609)}`,
    page(addresses.slice(0, 15), addresses[14]),
    page(addresses.slice(0, 16), addresses[16]),
  ])("rejects noncanonical/invalid module page %s", async (raw) => {
    const values = replies();
    values[5] = raw;
    expect(await readSafeExtensions(reference, fixture((i) => values[i]).client)).toMatchObject({
      status: "partial",
      modules: { status: "unavailable" },
    });
  });
  it.each(
    (["1.3.0", "1.4.0", "1.4.1", "1.5.0"] as const).flatMap((version) =>
      [0, 15].map((count) => ({ version, count })),
    ),
  )("refuses short continuation for $version with $count entries", async ({ version, count }) => {
    const values = replies();
    values[2] = versionBytes(version);
    values[5] = page(addresses.slice(0, count), addresses[16]);
    const result = await readSafeExtensions(
      { ...reference, version },
      fixture((i) => values[i]).client,
    );
    expect(result).toMatchObject({ status: "partial", modules: { status: "unavailable" } });
    const observed = {
      ...reference,
      version,
      reportedVersion: version,
      runtimeIdentity: "not_checked",
      layoutBasis: "reported-version",
      status: "partial",
      blockNumber: "123",
      blockHash: hash,
      guard: { status: "observed", address: null },
      fallbackHandler: { status: "observed", address: null },
      modules: { status: "observed", addresses: addresses.slice(0, count), continuation: true },
    };
    expect(safeExtensionsObservationSchema.safeParse(observed).success).toBe(false);
  });
  it("rejects a 1.3 cursor cycle rather than interpreting the newer cursor convention", async () => {
    const values = replies();
    values[2] = versionBytes("1.3.0");
    values[5] = page(addresses.slice(0, 16), addresses[15]);
    expect(
      await readSafeExtensions(
        { ...reference, version: "1.3.0" },
        fixture((i) => values[i]).client,
      ),
    ).toMatchObject({ status: "partial", modules: { status: "unavailable" } });
  });
  it.each(["0x", word(0n).slice(0, -2), `${word(0n)}00`, "private-provider-url"])(
    "refuses malformed storage without exposing it",
    async (raw) => {
      const values = replies();
      values[3] = raw;
      expect(await readSafeExtensions(reference, fixture((i) => values[i]).client)).toMatchObject({
        status: "partial",
        guard: { status: "unavailable" },
      });
    },
  );
  it.each([null, { number: "0x7c", hash }, { number: "0x7b", hash: `0x${"cd".repeat(32)}` }])(
    "drops every field if final header changes: %j",
    async (last) => {
      const values = replies();
      values[6] = last;
      const result = await readSafeExtensions(reference, fixture((i) => values[i]).client);
      expect(result).toMatchObject({ status: "unavailable", reason: "header_changed" });
      expect(result).not.toHaveProperty("guard");
    },
  );
  it("settles all started fields before final header even when one fails; never retries", async () => {
    const gates = [deferred(), deferred(), deferred()];
    const started = deferred();
    const { client, requests } = fixture((i) => {
      if (i === 3) throw new Error("private-url");
      if (i === 5) started.resolve(null);
      return i >= 4 && i <= 5 ? gates[i - 3]?.promise : replies()[i];
    });
    const pending = readSafeExtensions(reference, client);
    await started.promise;
    expect(requests).toHaveLength(6);
    gates[2]?.resolve(page());
    await Promise.resolve();
    expect(requests).toHaveLength(6);
    gates[1]?.resolve(word(0n));
    expect(await pending).toMatchObject({ status: "partial", guard: { status: "unavailable" } });
    expect(requests).toHaveLength(7);
  });
  it("returns unavailable when all three fields fail, with no raw error details", async () => {
    const { client, requests } = fixture((i) => {
      if (i >= 3 && i <= 5) throw new Error("secret-url");
      return replies()[i];
    });
    const result = await readSafeExtensions(reference, client);
    expect(result).toMatchObject({ status: "unavailable", reason: "fields_unavailable" });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(requests).toHaveLength(7);
  });
  it.each(["9.0.0", "1.3.0", "", "x".repeat(33)])(
    "stops before fields for unsupported reported version %s",
    async (version) => {
      const values = replies();
      values[2] = versionBytes(version);
      const { client, requests } = fixture((i) => values[i]);
      expect(await readSafeExtensions(reference, client)).toMatchObject({ status: "unsupported" });
      expect(requests).toHaveLength(3);
    },
  );
  it.each([0, 1, 2])("prerequisite failure at %i stops queued work", async (failed) => {
    const { client, requests } = fixture((i) => {
      if (i === failed) throw new Error("private");
      return replies()[i];
    });
    expect(await readSafeExtensions(reference, client)).toMatchObject({ status: "unavailable" });
    expect(requests).toHaveLength(failed + 1);
  });
  it("rejects chain mismatch and invalid references before downstream reads", async () => {
    const { client, requests } = fixture(() => "0x1");
    await expect(readSafeExtensions(reference, client)).rejects.toMatchObject({
      code: "chain_mismatch",
    });
    expect(requests).toHaveLength(1);
    for (const input of [
      { ...reference, safe: zeroAddress },
      { ...reference, extra: true },
      { ...reference, chainId: 0 },
    ])
      expect(safeExtensionsReferenceSchema.safeParse(input).success).toBe(false);
  });
  it.each([0, 1, 2, 6])("abort after prerequisite/final call %i is fatal", async (at) => {
    const controller = new AbortController();
    const { client, requests } = fixture((i) => {
      if (i === at) controller.abort(new Error("cancelled"));
      return replies()[i];
    });
    await expect(
      readSafeExtensions(reference, client, { signal: controller.signal }),
    ).rejects.toThrow("cancelled");
    expect(requests).toHaveLength(at + 1);
  });
  it("abort waits for all started fields and never dispatches the final header", async () => {
    const gates = [deferred(), deferred(), deferred()];
    const started = deferred();
    const controller = new AbortController();
    let settled = false;
    const { client, requests } = fixture((i) => {
      if (i === 5) started.resolve(null);
      return i >= 3 && i <= 5 ? gates[i - 3]?.promise : replies()[i];
    });
    const pending = readSafeExtensions(reference, client, { signal: controller.signal });
    const rejected = expect(pending).rejects.toThrow("cancelled");
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await started.promise;
    controller.abort(new Error("cancelled"));
    gates[0]?.resolve(word(0n));
    gates[1]?.resolve(word(0n));
    await Promise.resolve();
    expect(settled).toBe(false);
    gates[2]?.resolve(page());
    await rejected;
    expect(requests).toHaveLength(6);
  });
  it("captures immutable reference before the first asynchronous read", async () => {
    const input: SafeExtensionsReference = { ...reference };
    const { client } = fixture((i) => {
      if (i === 0) input.safe = "0x2222222222222222222222222222222222222222";
      return replies()[i];
    });
    expect(await readSafeExtensions(input, client)).toMatchObject({ safe });
  });
  it("refuses false complete/partial states and unexpected fields at the DTO boundary", async () => {
    const result = await readSafeExtensions(reference, fixture().client);
    for (const value of [
      { ...result, status: "partial" },
      {
        ...result,
        status: "partial",
        modules: { status: "observed", addresses: [], continuation: true },
      },
      { ...result, reportedVersion: "1.3.0" },
      { ...result, sourceTrusted: true },
      { ...result, status: "unavailable", reason: "header_changed" },
    ])
      expect(safeExtensionsObservationSchema.safeParse(value).success).toBe(false);
  });
});
