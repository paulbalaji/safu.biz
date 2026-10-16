import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress, isAddress } from "viem";
import {
  ownerSignatureSchema,
  proposalSchema,
  safeBalanceSchema,
  safeStateSchema,
  safeTokenReferenceSchema,
  safeTransactionSchema,
} from "../src/index.js";

vi.mock("viem", async (original) => {
  const actual = await original<typeof import("viem")>();
  return {
    ...actual,
    isAddress: vi.fn(actual.isAddress),
    getAddress: vi.fn(actual.getAddress),
  };
});

const boundaries = [
  { name: "transaction recipient", schema: safeTransactionSchema.shape.to },
  { name: "transaction gas token", schema: safeTransactionSchema.shape.gasToken },
  { name: "transaction refund receiver", schema: safeTransactionSchema.shape.refundReceiver },
  { name: "proposal Safe", schema: proposalSchema.shape.safe },
  { name: "RPC Safe", schema: safeStateSchema.shape.safe },
  { name: "RPC owner", schema: safeStateSchema.shape.owners.element },
  { name: "balance Safe", schema: safeBalanceSchema.shape.safe },
  { name: "token Safe", schema: safeTokenReferenceSchema.shape.safe },
  { name: "token contract", schema: safeTokenReferenceSchema.shape.token },
  { name: "signature owner", schema: ownerSignatureSchema.shape.owner },
];
const checksum = "0x52908400098527886E0F7030069857D2E4169EE7";
const oversized = `0x${"a".repeat(1024 * 1024)}`;

beforeEach(() => {
  vi.mocked(isAddress).mockClear();
  vi.mocked(getAddress).mockClear();
});

describe("shared address preflight before viem caches", () => {
  it.each(boundaries)("rejects wrong-length $name before either address helper", ({ schema }) => {
    for (const input of [oversized, `${checksum}9`, checksum.slice(0, -1), "", null, 42])
      expect(schema.safeParse(input).success).toBe(false);
    expect(vi.mocked(isAddress).mock.calls.length).toBe(0);
    expect(vi.mocked(getAddress).mock.calls.length).toBe(0);
  });

  it.each(boundaries)("normalizes a complete valid $name using real viem", ({ schema }) => {
    expect(schema.parse(checksum.toLowerCase())).toBe(checksum);
    expect(isAddress).toHaveBeenCalledExactlyOnceWith(checksum.toLowerCase(), { strict: true });
    expect(getAddress).toHaveBeenCalledExactlyOnceWith(checksum.toLowerCase());
  });

  it.each(boundaries)("still rejects a wrong mixed-case checksum for $name", ({ schema }) => {
    const malformed = "0x52908400098527886e0F7030069857D2E4169EE7";
    expect(schema.safeParse(malformed).success).toBe(false);
    expect(isAddress).toHaveBeenCalledExactlyOnceWith(malformed, { strict: true });
    expect(getAddress).not.toHaveBeenCalled();
  });
});
