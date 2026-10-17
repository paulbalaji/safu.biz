import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  toFunctionSelector,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";
import { createProposal } from "./index.js";
import {
  configuredChainsSchema,
  inspectProposal,
  MAX_SAFE_OWNERS,
  proposalInspectionSchema,
  proposalNonceRelation,
  readSafeState,
  safeStateSchema,
  serializeProposalInspection,
  serializeSafeState,
} from "./rpc.js";
import { safeVersionSchema, SUPPORTED_SAFE_VERSIONS } from "./versions.js";

const safe = "0x4444444444444444444444444444444444444444";
const ownerA = "0x1111111111111111111111111111111111111111";
const owners: Address[] = [ownerA, "0x2222222222222222222222222222222222222222"];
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
    nonce: "7",
  },
});

function fixture(
  options: {
    chainId?: number;
    version?: string;
    owners?: Address[];
    threshold?: bigint;
    nonce?: bigint;
    hash?: Hex;
  } = {},
) {
  const calls: { method: string; params: unknown }[] = [];
  const client = createPublicClient({
    transport: custom({
      request: async ({ method, params }) => {
        calls.push({ method, params });
        if (method === "eth_chainId") return `0x${(options.chainId ?? 31337).toString(16)}`;
        if (method === "eth_blockNumber") return "0x7b";
        if (method !== "eth_call") throw new Error(`Unexpected method ${method}`);
        const [call] = z
          .tuple([z.object({ data: z.string(), to: z.string() }), z.string()])
          .parse(params);
        const selector = call.data.slice(0, 10);
        if (selector === toFunctionSelector("VERSION()"))
          return encodeAbiParameters([{ type: "string" }], [options.version ?? "1.5.0"]);
        if (selector === toFunctionSelector("nonce()"))
          return encodeAbiParameters([{ type: "uint256" }], [options.nonce ?? 7n]);
        if (selector === toFunctionSelector("getOwners()"))
          return encodeAbiParameters([{ type: "address[]" }], [options.owners ?? owners]);
        if (selector === toFunctionSelector("getThreshold()"))
          return encodeAbiParameters([{ type: "uint256" }], [options.threshold ?? 2n]);
        return encodeAbiParameters([{ type: "bytes32" }], [options.hash ?? proposal.safeTxHash]);
      },
    }),
  });
  return { client, calls };
}

describe("shared Safe RPC reads", () => {
  it("classifies canonical proposal nonces without relying on inspection flags", () => {
    const maximum = ((1n << 256n) - 1n).toString();
    expect(proposalNonceRelation("0", "1")).toBe("stale");
    expect(proposalNonceRelation("7", "7")).toBe("current");
    expect(proposalNonceRelation("8", "7")).toBe("queued");
    expect(proposalNonceRelation(maximum, maximum)).toBe("current");
    expect(proposalNonceRelation(maximum, (BigInt(maximum) - 1n).toString())).toBe("queued");
    expect(() => proposalNonceRelation("01", "1")).toThrow(/canonical/);
    expect(() => proposalNonceRelation((1n << 256n).toString(), "1")).toThrow(/uint256/);
  });
  it("requires bounded native currency metadata in public chain responses", () => {
    const chain = {
      chainId: 137,
      name: "Polygon",
      nativeCurrencySymbol: "POL",
      nativeCurrencyDecimals: 18,
    };
    expect(configuredChainsSchema.parse({ chains: [chain] }).chains).toEqual([chain]);
    for (const nativeCurrencyDecimals of [-1, 37, 1.5]) {
      expect(
        configuredChainsSchema.safeParse({ chains: [{ ...chain, nativeCurrencyDecimals }] })
          .success,
      ).toBe(false);
    }
    expect(
      configuredChainsSchema.safeParse({ chains: [{ chainId: 137, name: "Polygon" }] }).success,
    ).toBe(false);
  });
  it("pins all state and transaction hash calls to the fetched block", async () => {
    const { client, calls } = fixture();
    const inspection = await inspectProposal(proposal, client);
    const contractCalls = calls.filter((call) => call.method === "eth_call");
    expect(contractCalls).toHaveLength(5);
    expect(contractCalls.map((call) => z.array(z.unknown()).parse(call.params)[1])).toEqual(
      Array.from({ length: 5 }, () => "0x7b"),
    );
    expect(inspection.blockNumber).toBe(123n);
    expect(inspection.nonceMatches).toBe(true);
    const snapshot = serializeProposalInspection(inspection);
    expect(snapshot).toMatchObject({
      safe,
      blockNumber: "123",
      nonce: "7",
      owners,
      threshold: 2,
      contractHash: proposal.safeTxHash,
    });
    expect(proposalInspectionSchema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
  });

  it("returns a JSON-safe state snapshot without transaction inspection", async () => {
    const { client, calls } = fixture();
    const snapshot = serializeSafeState(await readSafeState({ chainId: 31337, safe }, client));
    expect(safeStateSchema.parse(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot);
    expect(calls.filter((call) => call.method === "eth_call")).toHaveLength(4);
  });

  it("rejects a forged proposal before performing RPC", async () => {
    const { client, calls } = fixture();
    await expect(
      inspectProposal(
        { ...proposal, transaction: { ...proposal.transaction, value: "1" } },
        client,
      ),
    ).rejects.toThrow(/hash/);
    expect(calls).toHaveLength(0);
  });

  it("rejects the wrong RPC chain before reading contract state", async () => {
    const { client, calls } = fixture({ chainId: 1 });
    await expect(readSafeState({ chainId: 31337, safe }, client)).rejects.toMatchObject({
      code: "chain_mismatch",
    });
    expect(calls.map((call) => call.method)).toEqual(["eth_chainId"]);
  });

  it.each(SUPPORTED_SAFE_VERSIONS)(
    "accepts the explicit Safe %s state and inspection schema",
    async (version) => {
      const state = await inspectProposal(proposal, fixture({ version }).client);
      expect(state.version).toBe(version);
      expect(serializeProposalInspection(state).version).toBe(version);
      expect(safeVersionSchema.parse(version)).toBe(version);
    },
  );

  it.each([
    "1.2.0",
    "1.3.1",
    "1.4.2",
    "1.5.1",
    "1.6.0",
    "v1.4.1",
    "1.4.1+custom",
    "1.4.1-beta",
    "",
  ])("refuses unrecognized onchain version %s", async (version) => {
    expect(safeVersionSchema.safeParse(version).success).toBe(false);
    await expect(inspectProposal(proposal, fixture({ version }).client)).rejects.toMatchObject({
      code: "unsupported_safe",
    });
  });

  it("rejects mismatched contract hashes", async () => {
    await expect(
      inspectProposal(proposal, fixture({ hash: `0x${"00".repeat(32)}` }).client),
    ).rejects.toMatchObject({ code: "hash_mismatch" });
  });

  it.each([
    { owners: [], threshold: 1n },
    { owners: [ownerA, ownerA], threshold: 1n },
    { owners, threshold: 0n },
    { owners, threshold: 3n },
    { owners: Array.from({ length: MAX_SAFE_OWNERS + 1 }, () => zeroAddress), threshold: 1n },
  ] satisfies { owners: Address[]; threshold: bigint }[])(
    "rejects invalid or unsupported owner/threshold state %#",
    async (options) => {
      await expect(
        readSafeState({ chainId: 31337, safe }, fixture(options).client),
      ).rejects.toMatchObject({ code: "invalid_safe_state" });
    },
  );

  it("reports nonce staleness without treating inspection as authorization", async () => {
    const inspection = await inspectProposal(proposal, fixture({ nonce: 8n }).client);
    expect(inspection.nonceMatches).toBe(false);
    expect(serializeProposalInspection(inspection).nonce).toBe("8");
  });
});
