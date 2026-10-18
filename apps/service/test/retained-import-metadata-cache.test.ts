import { describe, expect, it, vi } from "vitest";

const observed = vi.hoisted(() => ({ getAddress: [] as unknown[] }));

vi.mock("viem", async () => {
  const actual = await vi.importActual<typeof import("viem")>("viem");
  return {
    ...actual,
    getAddress: (...input: Parameters<typeof actual.getAddress>) => {
      observed.getAddress.push(input[0]);
      return actual.getAddress(...input);
    },
  };
});

import { safeImportApprovalMetadataSchema } from "@safu/core/safe-import";
import {
  SNAPSHOT_METADATA_ADDRESS_PROOF_LIMIT,
  createSnapshotMetadataAddressSchema,
} from "../src/retained-import-storage.js";

const outcome = (
  schema: ReturnType<typeof createSnapshotMetadataAddressSchema>,
  input: unknown,
) => {
  const parsed = schema.safeParse(input);
  return parsed.success ? { success: true, data: parsed.data } : { success: false };
};

function toggleChecksum(value: string) {
  const index = [...value].findIndex(
    (character, position) => position >= 2 && /[a-fA-F]/.test(character),
  );
  const character = value[index];
  if (index < 2 || character === undefined) throw new Error("Missing checksum character");
  return `${value.slice(0, index)}${
    character === character.toUpperCase() ? character.toLowerCase() : character.toUpperCase()
  }${value.slice(index + 1)}`;
}

describe("snapshot metadata address normalization cache", () => {
  it("matches the full shared owner schema over generated valid and invalid sequences", () => {
    const cached = createSnapshotMetadataAddressSchema(17),
      reference = safeImportApprovalMetadataSchema.shape.owner,
      generated: unknown[] = [];
    let seed = 0x71a5c3e9;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let index = 0; index < 160; index++) {
      const raw = `0x${Array.from({ length: 5 }, () => next().toString(16).padStart(8, "0")).join("")}`,
        parsed = reference.parse(raw);
      generated.push(raw, parsed, index % 3 === 0 ? toggleChecksum(parsed) : `${raw}\n`);
    }
    generated.push(
      "0x0000000000000000000000000000000000000000",
      null,
      1,
      {},
      "é",
      "0x1",
      `0x${"a".repeat(41)}`,
    );
    for (const input of [...generated, ...generated].reverse()) {
      const expected = reference.safeParse(input),
        actual = outcome(cached, input);
      expect(actual.success).toBe(expected.success);
      if (expected.success) expect(actual).toEqual({ success: true, data: expected.data });
    }
  });

  it("hits only exact canonical proofs and evicts FIFO without refreshing hits", () => {
    const schema = createSnapshotMetadataAddressSchema(2),
      first = "0x0000000000000000000000000000000000000001",
      second = "0x0000000000000000000000000000000000000002",
      third = "0x0000000000000000000000000000000000000003";
    observed.getAddress.length = 0;
    expect(schema.parse(first)).toBe(first);
    expect(observed.getAddress).toHaveLength(1);
    expect(schema.parse(first)).toBe(first);
    expect(observed.getAddress).toHaveLength(1);
    expect(schema.parse(second)).toBe(second);
    expect(schema.parse(first)).toBe(first);
    expect(observed.getAddress).toHaveLength(2);
    expect(schema.parse(third)).toBe(third);
    expect(observed.getAddress).toHaveLength(3);
    // The hit above did not reinsert `first`, so `third` evicted it.
    expect(schema.parse(first)).toBe(first);
    expect(observed.getAddress).toHaveLength(4);
    expect(schema.parse(second)).toBe(second);
    expect(observed.getAddress).toHaveLength(5);
  });

  it("caches only successful normalized outputs, never raw noncanonical inputs", () => {
    const schema = createSnapshotMetadataAddressSchema(8),
      lower = "0xabcdefabcdefabcdefabcdefabcdefabcdef1234",
      canonical = safeImportApprovalMetadataSchema.shape.owner.parse(lower),
      zero = "0x0000000000000000000000000000000000000000";
    observed.getAddress.length = 0;
    expect(schema.parse(lower)).toBe(canonical);
    expect(observed.getAddress).toHaveLength(1);
    expect(schema.parse(lower)).toBe(canonical);
    expect(observed.getAddress).toHaveLength(2);
    expect(schema.parse(canonical)).toBe(canonical);
    expect(observed.getAddress).toHaveLength(2);
    expect(schema.safeParse(zero).success).toBe(false);
    expect(schema.safeParse(zero).success).toBe(false);
    expect(observed.getAddress).toHaveLength(4);
    expect(schema.safeParse(toggleChecksum(canonical)).success).toBe(false);
  });

  it("derives the global bound from the supported archive dimensions", () => {
    expect(SNAPSHOT_METADATA_ADDRESS_PROOF_LIMIT).toBe(20_480);
    expect(() => createSnapshotMetadataAddressSchema(0)).toThrow("positive safe integer");
    expect(() => createSnapshotMetadataAddressSchema(Number.POSITIVE_INFINITY)).toThrow(
      "positive safe integer",
    );
  });
});
