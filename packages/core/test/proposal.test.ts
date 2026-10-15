import { describe, expect, it } from "vitest";
import {
  decodeEventLog,
  decodeFunctionData,
  getAddress,
  keccak256,
  numberToHex,
  stringToHex,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  encodeExecuteTransaction,
  hashSafeTransaction,
  MAX_CALLDATA_BYTES,
  MAX_OWNER_SIGNATURES,
  parseProposal,
  proposalSchema,
  safeAbi,
  safeTransactionSchema,
  safeTypedData,
  validateAndPackSignatures,
  type OwnerSignature,
  type SafeTransaction,
} from "../src/index.js";

// Public synthetic keys used only for isolated local tests.
const alice = privateKeyToAccount(`0x${"11".repeat(32)}`);
const bob = privateKeyToAccount(`0x${"22".repeat(32)}`);
const outsider = privateKeyToAccount(`0x${"33".repeat(32)}`);
const safe = getAddress("0x4444444444444444444444444444444444444444");
const transaction: SafeTransaction = {
  to: alice.address,
  value: "1000000000000000000",
  data: "0x",
  operation: 0,
  safeTxGas: "0",
  baseGas: "0",
  gasPrice: "0",
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: "0",
};
const proposal = createProposal({ chainId: 31337, safe, transaction });

async function sign(account: typeof alice): Promise<OwnerSignature> {
  return {
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
  };
}

describe("Safe 1.5.0 execution events", () => {
  it.each(["ExecutionSuccess", "ExecutionFailure"] as const)(
    "decodes %s with the transaction hash in topic1",
    (eventName) => {
      // Upstream ISafe.sol indexes txHash; only payment is in the data word.
      // Construct the source-defined layout independently of safeAbi.
      const topics: [Hex, Hex] = [
        keccak256(stringToHex(`${eventName}(bytes32,uint256)`)),
        proposal.safeTxHash,
      ];
      const decoded = decodeEventLog({
        abi: safeAbi,
        topics,
        data: numberToHex(123n, { size: 32 }),
      });
      expect(decoded.eventName).toBe(eventName);
      expect(decoded.args).toEqual({ txHash: proposal.safeTxHash, payment: 123n });
    },
  );
});

describe("proposal boundaries", () => {
  it("roundtrips JSON without changing authorization", () => {
    expect(parseProposal(JSON.parse(JSON.stringify(proposal)))).toEqual(proposal);
    expect(proposalSchema.parse(proposal)).toEqual(proposal);
  });

  it("normalizes address and byte casing", () => {
    const input = { ...transaction, to: alice.address.toLowerCase(), data: "0xAAbb" };
    expect(safeTransactionSchema.parse(input)).toEqual({
      ...input,
      to: alice.address,
      data: "0xaabb",
    });
  });

  it.each(["-1", "+1", "01", "1.0", " 1", "1e2", "", (1n << 256n).toString()])(
    "rejects noncanonical or overflowing uint256 %s",
    (value) => {
      expect(() => safeTransactionSchema.parse({ ...transaction, value })).toThrow();
    },
  );

  it("accepts the uint256 maximum and rejects malformed bytes and unknown fields", () => {
    expect(
      safeTransactionSchema.parse({ ...transaction, value: ((1n << 256n) - 1n).toString() }).value,
    ).toBe(((1n << 256n) - 1n).toString());
    for (const data of ["0x0", "1234", "0xgg", `0x${"00".repeat(MAX_CALLDATA_BYTES + 1)}`]) {
      expect(() => safeTransactionSchema.parse({ ...transaction, data })).toThrow();
    }
    expect(() => safeTransactionSchema.parse({ ...transaction, extra: true })).toThrow();
    expect(() => parseProposal({ ...proposal, extra: true })).toThrow();
    expect(() =>
      parseProposal({ ...proposal, transaction: { ...transaction, extra: true } }),
    ).toThrow();
  });

  it("rejects invalid domains, operations and addresses", () => {
    for (const chainId of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => createProposal({ chainId, safe, transaction })).toThrow();
    }
    expect(() => safeTransactionSchema.parse({ ...transaction, operation: 2 })).toThrow();
    expect(() => safeTransactionSchema.parse({ ...transaction, to: "0x1234" })).toThrow();
    expect(() =>
      safeTransactionSchema.parse({
        ...transaction,
        to: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD",
      }),
    ).toThrow();
  });

  it("rejects incorrect input checksums before creating or hashing a proposal", () => {
    const invalidAddress = "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD";
    for (const input of [
      { chainId: 31337, safe: invalidAddress, transaction },
      { chainId: 31337, safe, transaction: { ...transaction, to: invalidAddress } },
    ]) {
      expect(() => createProposal(input)).toThrow(/checksum/);
      expect(() => hashSafeTransaction(input)).toThrow(/checksum/);
    }
  });

  it("rejects a forged hash and altered transaction fields", () => {
    expect(() => parseProposal({ ...proposal, safeTxHash: `0x${"00".repeat(32)}` })).toThrow(
      /hash/,
    );
    expect(() =>
      parseProposal({ ...proposal, transaction: { ...transaction, value: "2" } }),
    ).toThrow(/hash/);
    expect(() => parseProposal({ ...proposal, chainId: 1 })).toThrow(/hash/);
    expect(() => parseProposal({ ...proposal, safe: bob.address })).toThrow(/hash/);
  });

  it("binds every Safe transaction field and both domain fields", () => {
    const changes: SafeTransaction[] = [
      { ...transaction, to: bob.address },
      { ...transaction, value: "2" },
      { ...transaction, data: "0x1234" },
      { ...transaction, operation: 1 },
      { ...transaction, safeTxGas: "1" },
      { ...transaction, baseGas: "1" },
      { ...transaction, gasPrice: "1" },
      { ...transaction, gasToken: bob.address },
      { ...transaction, refundReceiver: bob.address },
      { ...transaction, nonce: "1" },
    ];
    for (const changed of changes) {
      expect(hashSafeTransaction({ chainId: 31337, safe, transaction: changed })).not.toBe(
        proposal.safeTxHash,
      );
    }
    expect(hashSafeTransaction({ chainId: 1, safe, transaction })).not.toBe(proposal.safeTxHash);
    expect(hashSafeTransaction({ chainId: 31337, safe: bob.address, transaction })).not.toBe(
      proposal.safeTxHash,
    );
  });
});

describe("EOA approvals", () => {
  const owners = [alice.address, bob.address];

  it("recovers signers and packs signatures in numeric owner order", async () => {
    const aliceSignature = await sign(alice);
    const bobSignature = await sign(bob);
    const expected = [aliceSignature, bobSignature]
      .sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1))
      .map((entry) => entry.signature.slice(2))
      .join("");
    await expect(
      validateAndPackSignatures(proposal, [bobSignature, aliceSignature], owners, 2),
    ).resolves.toBe(`0x${expected}`);
  });

  it("encodes exactly the authorized execution fields", async () => {
    const packed = await validateAndPackSignatures(proposal, [await sign(alice)], owners, 1);
    const encoded = encodeExecuteTransaction(proposal, packed);
    const decoded = decodeFunctionData({ abi: safeAbi, data: encoded });
    expect(decoded.functionName).toBe("execTransaction");
    expect(decoded.args).toEqual([
      transaction.to,
      BigInt(transaction.value),
      transaction.data,
      transaction.operation,
      0n,
      0n,
      0n,
      zeroAddress,
      zeroAddress,
      packed,
    ]);
  });

  it("refuses insufficient, duplicate, former and falsely attributed owners", async () => {
    const aliceSignature = await sign(alice);
    await expect(validateAndPackSignatures(proposal, [aliceSignature], owners, 2)).rejects.toThrow(
      /Insufficient/,
    );
    await expect(
      validateAndPackSignatures(proposal, [aliceSignature, aliceSignature], owners, 2),
    ).rejects.toThrow(/Duplicate/);
    await expect(
      validateAndPackSignatures(proposal, [await sign(outsider)], owners, 1),
    ).rejects.toThrow(/current Safe owner/);
    await expect(
      validateAndPackSignatures(proposal, [{ ...aliceSignature, owner: bob.address }], owners, 1),
    ).rejects.toThrow(/does not match/);
  });

  it("refuses signatures for a different proposal", async () => {
    const changed = createProposal({ chainId: 1, safe, transaction });
    await expect(
      validateAndPackSignatures(changed, [await sign(alice)], owners, 1),
    ).rejects.toThrow(/does not match/);
  });

  it("validates excess signatures before selecting the threshold", async () => {
    const aliceSignature = await sign(alice);
    await expect(
      validateAndPackSignatures(
        proposal,
        [aliceSignature, { ...aliceSignature, owner: bob.address }],
        owners,
        1,
      ),
    ).rejects.toThrow(/does not match/);
    const packed = await validateAndPackSignatures(
      proposal,
      [aliceSignature, await sign(bob)],
      owners,
      1,
    );
    expect(packed).toHaveLength(132);
  });

  it("bounds signature recovery work", async () => {
    const signature = await sign(alice);
    const signatures = Array.from({ length: MAX_OWNER_SIGNATURES + 1 }, () => signature);
    await expect(validateAndPackSignatures(proposal, signatures, owners, 1)).rejects.toThrow(
      /At most 256/,
    );
  });

  it("refuses invalid threshold, duplicate owner state, malformed and non-EIP-712 signatures", async () => {
    const signature = await sign(alice);
    await Promise.all(
      [0, -1, 1.5, 3].map((threshold) =>
        expect(validateAndPackSignatures(proposal, [signature], owners, threshold)).rejects.toThrow(
          /threshold/,
        ),
      ),
    );
    await expect(
      validateAndPackSignatures(proposal, [signature], [alice.address, alice.address], 1),
    ).rejects.toThrow(/duplicates/);
    const invalidSignatures: Hex[] = [
      "0x",
      `0x${"00".repeat(64)}1b`,
      `0x${signature.signature.slice(2, -2)}00`,
      `0x${signature.signature.slice(2, -2)}1f`,
      `0x${signature.signature.slice(2, 66)}${"ff".repeat(32)}1b`,
    ];
    await Promise.all(
      invalidSignatures.map((invalid) =>
        expect(
          validateAndPackSignatures(
            proposal,
            [{ owner: alice.address, signature: invalid }],
            owners,
            1,
          ),
        ).rejects.toThrow(),
      ),
    );
    expect(() => encodeExecuteTransaction(proposal, "0x")).toThrow(/packed/);
  });
});
