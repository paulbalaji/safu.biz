import { describe, expect, it } from "vitest";
import {
  concatHex,
  hashMessage,
  keccak256,
  numberToHex,
  recoverAddress,
  stringToHex,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  ownerSignatureSchema,
  safeTypedData,
  validateAndPackSignatures,
  validateOwnerSignatures,
  type OwnerSignature,
} from "../src/index.js";
import {
  assertCanonicalEoaSignature,
  recoverCanonicalEoaSigner,
  assertSafeEoaSignature,
  recoverSafeEoaSigner,
} from "../src/ecdsa.js";

const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const carol = privateKeyToAccount(numberToHex(3, { size: 32 }));
const accounts = [alice, bob, carol];
const owners = accounts.map((account) => account.address);
const proposal = createProposal({
  chainId: 31337,
  safe: "0x1111111111111111111111111111111111111111",
  transaction: {
    to: bob.address,
    value: "7",
    data: "0x0102",
    operation: 0,
    safeTxGas: "9",
    baseGas: "10",
    gasPrice: "11",
    gasToken: zeroAddress,
    refundReceiver: carol.address,
    nonce: "12",
  },
});
function nativeWire(signature: Hex): Hex {
  return `0x${signature.slice(2, -2)}${(Number.parseInt(signature.slice(-2), 16) + 4).toString(16)}`;
}
async function native(account = alice, input = proposal): Promise<OwnerSignature> {
  return {
    owner: account.address,
    signature: nativeWire(await account.signMessage({ message: { raw: input.safeTxHash } })),
  };
}
async function typed(account = alice, input = proposal): Promise<OwnerSignature> {
  return { owner: account.address, signature: await account.signTypedData(safeTypedData(input)) };
}

describe("Safe native prefixed-hash EOA approvals", () => {
  it("preserves mixed and native-only original bytes through JSON, sorting and quorum packing", async () => {
    await Promise.all(
      [
        [await typed(alice), await native(bob)],
        [await native(alice), await native(bob)],
      ].map(async (signed) => {
        const input = [signed[1], signed[0]].map((entry) => ownerSignatureSchema.parse(entry));
        const before = JSON.stringify(input);
        const expected = [...input].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1));
        expect(await validateOwnerSignatures(proposal, input, owners)).toEqual(expected);
        expect(await validateAndPackSignatures(proposal, input, owners, 2)).toBe(
          concatHex(expected.map((entry) => entry.signature)),
        );
        expect(JSON.stringify(input)).toBe(before);
        expect(JSON.parse(JSON.stringify(expected))).toEqual(expected);
      }),
    );
  });
  it("matches independently prefixed recovery across generated domains and both native recovery bytes", async () => {
    const recoveryBytes = new Set<number>();
    await Promise.all(
      Array.from({ length: 40 }, async (_, index) => {
        const value = (1n << BigInt((index * 37) % 256)).toString();
        const next = createProposal({
          chainId: index + 1,
          safe: proposal.safe,
          transaction: {
            ...proposal.transaction,
            value,
            nonce: String(index),
            data: `0x${"ab".repeat(index)}`,
            operation: index % 2 === 0 ? 0 : 1,
          },
        });
        const entry = await native(alice, next);
        recoveryBytes.add(Number.parseInt(entry.signature.slice(-2), 16));
        const oracle = keccak256(
          concatHex([stringToHex("\x19Ethereum Signed Message:\n32"), next.safeTxHash]),
        );
        expect(oracle).toBe(hashMessage({ raw: next.safeTxHash }));
        const temporary: Hex = `0x${entry.signature.slice(2, -2)}${(Number.parseInt(entry.signature.slice(-2), 16) - 4).toString(16)}`;
        expect(await recoverAddress({ hash: oracle, signature: temporary })).toBe(alice.address);
        expect(await validateOwnerSignatures(next, [entry], owners)).toEqual([entry]);
      }),
    );
    expect([...recoveryBytes].sort()).toEqual([31, 32]);
  });
  it("binds native approvals to all ten fields plus chain and Safe", async () => {
    const entry = await native();
    const input = {
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: proposal.transaction,
    };
    const changed = [
      createProposal({ ...input, chainId: 1 }),
      createProposal({ ...input, safe: bob.address }),
      ...Object.entries({
        to: carol.address,
        value: "8",
        data: "0x0103",
        operation: 1,
        safeTxGas: "10",
        baseGas: "11",
        gasPrice: "12",
        gasToken: bob.address,
        refundReceiver: bob.address,
        nonce: "13",
      }).map(([field, value]) =>
        createProposal({ ...input, transaction: { ...input.transaction, [field]: value } }),
      ),
    ];
    await Promise.all(
      changed.map((next) =>
        expect(validateOwnerSignatures(next, [entry], owners)).rejects.toThrow(/does not match/),
      ),
    );
  });
  it("refuses ASCII hex, double prefix, retagged typed signatures and wrong attribution", async () => {
    const nativeEntry = await native();
    const wrong = [
      nativeWire(await alice.signMessage({ message: proposal.safeTxHash })),
      nativeWire(
        await alice.signMessage({ message: { raw: hashMessage({ raw: proposal.safeTxHash }) } }),
      ),
      nativeWire((await typed()).signature),
    ];
    await Promise.all(
      wrong.map((signature) =>
        expect(
          validateOwnerSignatures(proposal, [{ owner: alice.address, signature }], owners),
        ).rejects.toThrow(/does not match/),
      ),
    );
    await expect(
      validateOwnerSignatures(proposal, [{ ...nativeEntry, owner: bob.address }], owners),
    ).rejects.toThrow(/does not match/);
    // A prefixed signature with an untagged v is NOT silently retried on another digest.
    const raw: Hex = `0x${nativeEntry.signature.slice(2, -2)}${(Number.parseInt(nativeEntry.signature.slice(-2), 16) - 4).toString(16)}`;
    await expect(
      validateOwnerSignatures(proposal, [{ owner: alice.address, signature: raw }], owners),
    ).rejects.toThrow(/does not match/);
  });
  it("checks invalid extras, cross-scheme duplicate owners and fresh current authority", async () => {
    const a = await native(),
      b = await native(bob),
      c = await typed(carol);
    await expect(
      validateAndPackSignatures(proposal, [a, b, { ...c, signature: a.signature }], owners, 2),
    ).rejects.toThrow(/does not match/);
    await expect(
      validateOwnerSignatures(proposal, [a, await typed(alice)], owners),
    ).rejects.toThrow(/Duplicate/);
    await expect(validateOwnerSignatures(proposal, [a], [bob.address])).rejects.toThrow(
      /current Safe owner/,
    );
    await expect(validateAndPackSignatures(proposal, [a, b], owners, 3)).rejects.toThrow(
      /Insufficient/,
    );
  });
  it("accepts exactly four v values and refuses scalar, length and case aliases before recovery", async () => {
    const entry = await native();
    const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    for (let v = 0; v < 256; v++) {
      const signature: Hex = `0x${entry.signature.slice(2, -2)}${v.toString(16).padStart(2, "0")}`;
      if ([27, 28, 31, 32].includes(v))
        expect(() => assertSafeEoaSignature(signature)).not.toThrow();
      else expect(() => assertSafeEoaSignature(signature)).toThrow();
    }
    const highS = (order - BigInt(`0x${entry.signature.slice(66, 130)}`))
      .toString(16)
      .padStart(64, "0");
    const malformed: Hex[] = [
      "0x",
      `0x${entry.signature.slice(2, -2)}`,
      `${entry.signature}00`,
      `0x${entry.signature.slice(2).toUpperCase()}`,
      `0x${"00".repeat(32)}${entry.signature.slice(66)}`,
      `0x${order.toString(16)}${entry.signature.slice(66)}`,
      `0x${"ff".repeat(32)}${entry.signature.slice(66)}`,
      `0x${entry.signature.slice(2, 66)}${"00".repeat(32)}1f`,
      `0x${entry.signature.slice(2, 66)}${highS}${entry.signature.endsWith("1f") ? "20" : "1f"}`,
    ];
    await Promise.all(
      malformed.map(async (signature) => {
        expect(() => assertSafeEoaSignature(signature)).toThrow();
        await expect(recoverSafeEoaSigner(proposal.safeTxHash, signature)).rejects.toThrow();
      }),
    );
    const malformedHashes = [
      "0x",
      "0xab",
      `0x${"ab".repeat(31)}`,
      `0x${"ab".repeat(33)}`,
    ] satisfies Hex[];
    await Promise.all(
      malformedHashes.map((hash) =>
        expect(recoverSafeEoaSigner(hash, entry.signature)).rejects.toThrow(/32-byte/),
      ),
    );
    const invalidTyped: Hex = `0x${order.toString(16)}${(await typed()).signature.slice(66)}`;
    expect(() => assertCanonicalEoaSignature(invalidTyped)).toThrow();
  });
  it("does not broaden the deliberately typed-only publication primitive", async () => {
    const entry = await native();
    expect(() => assertCanonicalEoaSignature(entry.signature)).toThrow(/EIP-712/);
    await expect(recoverCanonicalEoaSigner(proposal.safeTxHash, entry.signature)).rejects.toThrow(
      /EIP-712/,
    );
  });
});
