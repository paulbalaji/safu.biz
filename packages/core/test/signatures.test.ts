import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  concatHex,
  getAddress,
  recoverTypedDataAddress,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import * as ecdsa from "../src/ecdsa.js";
import {
  createProposal,
  MAX_CALLDATA_BYTES,
  MAX_OWNER_SIGNATURES,
  validateAndPackSignatures,
  validateOwnerSignatures,
  type OwnerSignature,
  type SafeProposal,
} from "../src/index.js";

// Public synthetic accounts. The independent signing shape follows Safe's
// source-defined EIP-712 SafeTx fields rather than the production typed-data helper.
const alice = privateKeyToAccount(`0x${"1".padStart(64, "0")}`);
const bob = privateKeyToAccount(`0x${"2".padStart(64, "0")}`);
const carol = privateKeyToAccount(`0x${"3".padStart(64, "0")}`);
const accounts = [alice, bob, carol];
const owners = accounts.map((account) => account.address);
const proposal = createProposal({
  chainId: 31337,
  safe: "0x1111111111111111111111111111111111111111",
  transaction: {
    to: bob.address,
    value: "7",
    data: "0xaabb",
    operation: 0,
    safeTxGas: "9",
    baseGas: "10",
    gasPrice: "11",
    gasToken: zeroAddress,
    refundReceiver: carol.address,
    nonce: "12",
  },
});
function independentTypedData(input: SafeProposal) {
  const transaction = input.transaction;
  return {
    domain: { chainId: input.chainId, verifyingContract: input.safe },
    primaryType: "SafeTx",
    types: {
      SafeTx: [
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "data", type: "bytes" },
        { name: "operation", type: "uint8" },
        { name: "safeTxGas", type: "uint256" },
        { name: "baseGas", type: "uint256" },
        { name: "gasPrice", type: "uint256" },
        { name: "gasToken", type: "address" },
        { name: "refundReceiver", type: "address" },
        { name: "nonce", type: "uint256" },
      ],
    },
    message: {
      to: transaction.to,
      value: BigInt(transaction.value),
      data: transaction.data,
      operation: transaction.operation,
      safeTxGas: BigInt(transaction.safeTxGas),
      baseGas: BigInt(transaction.baseGas),
      gasPrice: BigInt(transaction.gasPrice),
      gasToken: transaction.gasToken,
      refundReceiver: transaction.refundReceiver,
      nonce: BigInt(transaction.nonce),
    },
  } as const;
}
async function sign(account = alice, input = proposal): Promise<OwnerSignature> {
  return {
    owner: account.address,
    signature: await account.signTypedData(independentTypedData(input)),
  };
}

function permutations<T>(entries: readonly T[]): T[][] {
  if (entries.length === 0) return [[]];
  return entries.flatMap((entry, index) =>
    permutations(entries.filter((_, candidate) => candidate !== index)).map((rest) => [
      entry,
      ...rest,
    ]),
  );
}

describe("partial EOA approval collections", () => {
  it("accepts zero and one of two approvals without satisfying execution quorum", async () => {
    const currentOwners = [alice.address, bob.address];
    await expect(validateOwnerSignatures(proposal, [], currentOwners)).resolves.toEqual([]);
    const entry = await sign();
    await expect(validateOwnerSignatures(proposal, [entry], currentOwners)).resolves.toEqual([
      entry,
    ]);
    await Promise.all(
      [[], [entry]].map((signatures) =>
        expect(validateAndPackSignatures(proposal, signatures, currentOwners, 2)).rejects.toThrow(
          /Insufficient/,
        ),
      ),
    );
  });

  it("normalizes without mutation and is invariant under every three-owner ordering", async () => {
    const signed = await Promise.all(accounts.map((account) => sign(account)));
    const expected = [...signed].sort((left, right) =>
      BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
    );
    await Promise.all(
      permutations(signed).map(async (ordering) => {
        const input = Object.freeze(
          ordering.map((entry) =>
            Object.freeze({
              owner: `0x${entry.owner.slice(2).toLowerCase()}` as Address,
              signature: `0x${entry.signature.slice(2).toUpperCase()}` as Hex,
            }),
          ),
        );
        const before = JSON.stringify(input);
        const validated = await validateOwnerSignatures(proposal, input, owners);
        expect(validated).toEqual(expected);
        expect(JSON.stringify(input)).toBe(before);
        expect(await validateOwnerSignatures(proposal, validated, owners)).toEqual(expected);
        expect(await validateAndPackSignatures(proposal, input, owners, 2)).toBe(
          concatHex(expected.slice(0, 2).map((entry) => entry.signature)),
        );
      }),
    );
  });

  it("checks the proposal even when the collection is empty", async () => {
    await expect(
      validateOwnerSignatures({ ...proposal, safeTxHash: `0x${"ff".repeat(32)}` }, [], owners),
    ).rejects.toThrow(/hash/);
    const extraField = { ...proposal, unexpected: true };
    await expect(validateOwnerSignatures(extraField, [], owners)).rejects.toThrow();
  });

  it("requires bounded, unique and checksum-valid current owner state for empty collections", async () => {
    const invalidStates: Address[][] = [
      [],
      [alice.address, alice.address],
      [alice.address, `0x${alice.address.slice(2).toLowerCase()}`],
      Array.from({ length: MAX_OWNER_SIGNATURES + 1 }, () => alice.address),
      ["0x1234"],
      ["0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD"],
    ];
    await Promise.all(
      invalidStates.map((state) =>
        expect(validateOwnerSignatures(proposal, [], state)).rejects.toThrow(),
      ),
    );
  });

  it("rejects removed owners, duplicate votes and falsely attributed signatures", async () => {
    const entry = await sign();
    await expect(validateOwnerSignatures(proposal, [entry], [bob.address])).rejects.toThrow(
      /current Safe owner/,
    );
    await expect(
      validateOwnerSignatures(
        proposal,
        [entry, { ...entry, owner: `0x${entry.owner.slice(2).toLowerCase()}` }],
        owners,
      ),
    ).rejects.toThrow(/Duplicate/);
    await expect(
      validateOwnerSignatures(proposal, [{ ...entry, owner: bob.address }], owners),
    ).rejects.toThrow(/does not match/);
  });

  it("validates the entire supplied collection beyond quorum and rejects personal-sign signatures", async () => {
    const entry = await sign();
    const invalid = { ...entry, owner: bob.address };
    await expect(validateAndPackSignatures(proposal, [entry, invalid], owners, 1)).rejects.toThrow(
      /does not match/,
    );
    const personalSignature = await alice.signMessage({ message: { raw: proposal.safeTxHash } });
    await expect(
      validateOwnerSignatures(
        proposal,
        [{ owner: alice.address, signature: personalSignature }],
        owners,
      ),
    ).rejects.toThrow(/does not match/);
  });

  it("refuses invalid scalar/recovery encodings, high-s malleations and unknown record fields", async () => {
    const entry = await sign();
    const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = (order - BigInt(`0x${entry.signature.slice(66, 130)}`))
      .toString(16)
      .padStart(64, "0");
    const flippedV = entry.signature.endsWith("1b") ? "1c" : "1b";
    const invalid: Hex[] = [
      "0x",
      `0x${"00".repeat(32)}${entry.signature.slice(66)}`,
      `0x${entry.signature.slice(2, 66)}${"00".repeat(32)}1b`,
      `0x${entry.signature.slice(2, 66)}${highS}${flippedV}`,
      `0x${"ff".repeat(32)}${entry.signature.slice(66)}`,
      ...["00", "01", "1f", "20"].map((v): Hex => `0x${entry.signature.slice(2, -2)}${v}`),
    ];
    await Promise.all(
      invalid.map((signature) =>
        expect(
          validateOwnerSignatures(proposal, [{ ...entry, signature }], owners),
        ).rejects.toThrow(),
      ),
    );
    const extraField = { ...entry, unexpected: true };
    await expect(validateOwnerSignatures(proposal, [extraField], owners)).rejects.toThrow();
    await expect(
      validateOwnerSignatures(
        proposal,
        Array.from({ length: MAX_OWNER_SIGNATURES + 1 }, () => entry),
        owners,
      ),
    ).rejects.toThrow(/At most 256/);
  });

  it("keeps runtime collection boundaries strict even when TypeScript callers are bypassed", async () => {
    await Promise.all(
      [null, {}, [null], [{ owner: alice.address }]].map((signatures) =>
        expect(
          Reflect.apply(validateOwnerSignatures, undefined, [proposal, signatures, owners]),
        ).rejects.toThrow(),
      ),
    );
    await expect(
      Reflect.apply(validateOwnerSignatures, undefined, [proposal, [], null]),
    ).rejects.toThrow();
  });

  it("accepts the supported 256-owner boundary and refuses oversized collections before reading entries", async () => {
    const boundaryAccounts = Array.from({ length: MAX_OWNER_SIGNATURES }, (_, index) =>
      privateKeyToAccount(
        `0x${BigInt(index + 1)
          .toString(16)
          .padStart(64, "0")}`,
      ),
    );
    const boundaryOwners = boundaryAccounts.map((account) => account.address);
    const signed = await Promise.all(boundaryAccounts.map((account) => sign(account)));
    const validated = await validateOwnerSignatures(proposal, signed, boundaryOwners);
    expect(validated).toHaveLength(MAX_OWNER_SIGNATURES);
    expect(new Set(validated.map((entry) => entry.owner))).toEqual(new Set(boundaryOwners));
    const oversizedOwners = [...boundaryOwners, alice.address];
    const oversizedSignatures = [...signed, signed[0]];
    for (const collection of [oversizedOwners, oversizedSignatures])
      Object.defineProperty(collection, 0, {
        get() {
          throw new Error("Oversized collection entry must not be read");
        },
      });
    await expect(validateOwnerSignatures(proposal, [], oversizedOwners)).rejects.toThrow(
      /At most 256/,
    );
    await expect(
      Reflect.apply(validateOwnerSignatures, undefined, [
        proposal,
        oversizedSignatures,
        boundaryOwners,
      ]),
    ).rejects.toThrow(/At most 256/);
  });

  it("recovers independently signed maximum-sized proposals and binds every signed field", async () => {
    const source = {
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: proposal.transaction,
    };
    const large = createProposal({
      ...source,
      transaction: { ...proposal.transaction, data: `0x${"ab".repeat(MAX_CALLDATA_BYTES)}` },
    });
    const signed = await Promise.all(accounts.map((account) => sign(account, large)));
    await Promise.all(
      signed.map(async (entry) => {
        expect(
          getAddress(
            await recoverTypedDataAddress({
              ...independentTypedData(large),
              signature: entry.signature,
            }),
          ),
        ).toBe(entry.owner);
      }),
    );
    await expect(validateOwnerSignatures(large, signed, owners)).resolves.toHaveLength(3);
    const entry = await sign();
    const altered = [
      createProposal({ ...source, chainId: 1 }),
      createProposal({ ...source, safe: bob.address }),
      ...Object.entries({
        to: carol.address,
        value: "8",
        data: "0xcc",
        operation: 1,
        safeTxGas: "10",
        baseGas: "11",
        gasPrice: "12",
        gasToken: bob.address,
        refundReceiver: bob.address,
        nonce: "13",
      }).map(([field, value]) =>
        createProposal({ ...source, transaction: { ...proposal.transaction, [field]: value } }),
      ),
    ];
    await Promise.all(
      altered.map((changed) =>
        expect(validateOwnerSignatures(changed, [entry], owners)).rejects.toThrow(/does not match/),
      ),
    );
  });
});

describe("cooperative owner signature validation", () => {
  const boundaryAccounts = Array.from({ length: MAX_OWNER_SIGNATURES }, (_, index) =>
    privateKeyToAccount(
      `0x${BigInt(index + 1)
        .toString(16)
        .padStart(64, "0")}`,
    ),
  );
  const boundaryOwners = boundaryAccounts.map((account) => account.address);
  let signed: OwnerSignature[];
  beforeAll(async () => {
    signed = await Promise.all(boundaryAccounts.map((account) => sign(account)));
  });

  it.each([0, 1, 2, 15, 16, 17, 31, 32, 33, 255, 256])(
    "preserves independently signed bytes and default results for %s owners",
    async (count) => {
      const input = signed.slice(0, count).toReversed();
      const before = JSON.stringify(input);
      const yieldControl = vi.fn(async () => {});
      const expected = [...input].sort((left, right) =>
        BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
      );
      expect(await validateOwnerSignatures(proposal, input, boundaryOwners)).toEqual(expected);
      expect(await validateOwnerSignatures(proposal, input, boundaryOwners, yieldControl)).toEqual(
        expected,
      );
      expect(yieldControl).toHaveBeenCalledTimes(Math.max(0, Math.ceil(count / 16) - 1));
      expect(JSON.stringify(input)).toBe(before);
    },
  );

  it("refuses global preflight failures before scheduling or recovery", async () => {
    const first = signed[0];
    const last = signed[255];
    expect(first).toBeDefined();
    expect(last).toBeDefined();
    if (!first || !last) throw new Error("Missing boundary signatures");
    const invalid: OwnerSignature[][] = [
      [...signed.slice(0, 16), first],
      [...signed.slice(0, 255), first],
      [...signed.slice(0, 255), { ...last, owner: zeroAddress }],
      [...signed.slice(0, 255), { ...last, signature: `0x${"00".repeat(65)}` }],
    ];
    const recover = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
    try {
      await Promise.all(
        invalid.map(async (entries) => {
          const yieldControl = vi.fn(async () => {});
          const ordinary = await validateOwnerSignatures(proposal, entries, boundaryOwners).catch(
            (failure: unknown) => failure,
          );
          expect(ordinary).toBeInstanceOf(Error);
          if (!(ordinary instanceof Error)) throw new Error("Expected a preflight refusal");
          await expect(
            validateOwnerSignatures(proposal, entries, boundaryOwners, yieldControl),
          ).rejects.toThrow(ordinary.message);
          expect(yieldControl).not.toHaveBeenCalled();
        }),
      );
      expect(recover).not.toHaveBeenCalled();
    } finally {
      recover.mockRestore();
    }
  });

  it.each([0, 15, 16, 31, 32, 255])(
    "refuses a genuinely wrong-domain signature at entry %s after complete preflight",
    async (index) => {
      const account = boundaryAccounts[index];
      if (!account) throw new Error("Missing boundary account");
      const foreign = createProposal({
        chainId: proposal.chainId + 1,
        safe: proposal.safe,
        transaction: proposal.transaction,
      });
      const invalid = [...signed];
      invalid[index] = await sign(account, foreign);
      await expect(validateOwnerSignatures(proposal, invalid, boundaryOwners)).rejects.toThrow(
        /does not match/,
      );
      await expect(
        validateOwnerSignatures(proposal, invalid, boundaryOwners, async () => {}),
      ).rejects.toThrow(/does not match/);
    },
  );

  it("awaits caller control before starting another batch and propagates cancellation", async () => {
    let release: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const cancelled = new Error("Synthetic import cancellation");
    const yieldControl = vi.fn(async () => {
      reached?.();
      await held;
      throw cancelled;
    });
    const recover = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
    try {
      const pending = validateOwnerSignatures(proposal, signed, boundaryOwners, yieldControl);
      const refused = expect(pending).rejects.toBe(cancelled);
      await entered;
      expect(recover).toHaveBeenCalledTimes(16);
      await Promise.resolve();
      expect(recover).toHaveBeenCalledTimes(16);
      release?.();
      await refused;
      expect(recover).toHaveBeenCalledTimes(16);
      expect(yieldControl).toHaveBeenCalledTimes(1);
    } finally {
      release?.();
      recover.mockRestore();
    }
  });

  it("keeps canonical proposal, owners and entries captured before the first yield", async () => {
    const mutableProposal = { ...proposal, transaction: { ...proposal.transaction } };
    const mutableOwners = [...boundaryOwners];
    const mutableEntries = signed.slice(0, 17).map((entry) => ({ ...entry }));
    const expected = [...mutableEntries].sort((left, right) =>
      BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
    );
    const result = await validateOwnerSignatures(
      mutableProposal,
      mutableEntries,
      mutableOwners,
      async () => {
        mutableProposal.chainId += 1;
        mutableProposal.transaction.value = "99";
        mutableOwners.splice(0);
        mutableEntries.splice(0);
      },
    );
    expect(result).toEqual(expected);
  });
});
