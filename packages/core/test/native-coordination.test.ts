import { describe, expect, it } from "vitest";
import {
  concatHex,
  encodeAbiParameters,
  keccak256,
  stringToHex,
  zeroAddress,
  type Hex,
  type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, type SafeProposal, type SafeTransaction } from "../src/index.js";
import {
  NATIVE_COORDINATION_LIMITS,
  nativeCoordinationRecordSchema,
  nativeCoordinationSubmissionSchema,
  validateNativeCoordinationAdmission,
} from "../src/native-coordination.js";

const first = privateKeyToAccount(`0x${"01".repeat(32)}`),
  second = privateKeyToAccount(`0x${"02".repeat(32)}`);
const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
function proposal(patch: Partial<SafeTransaction> = {}) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: target,
      value: "9007199254740993",
      data: "0x0102",
      operation: 0,
      safeTxGas: "123",
      baseGas: "456",
      gasPrice: "7",
      gasToken: zeroAddress,
      refundReceiver: second.address,
      nonce: "7",
      ...patch,
    },
  });
}
function inspection(
  subject: SafeProposal,
  nonce = "7",
  owners: Address[] = [first.address, second.address],
) {
  return {
    chainId: subject.chainId,
    safe: subject.safe,
    contractHash: subject.safeTxHash,
    nonceMatches: nonce === subject.transaction.nonce,
    nonce,
    owners,
    threshold: 2,
    version: "1.5.0",
    blockNumber: "123",
  };
}
const signal = () => new AbortController().signal;
async function validate(
  subject: SafeProposal,
  signature: Hex,
  state: unknown = inspection(subject),
) {
  return validateNativeCoordinationAdmission(
    subject,
    { owner: first.address, signature },
    state,
    1000,
    signal(),
  );
}

// Independent high-level encoding of Safe's domainSeparator/encodeTransactionData,
// rather than the EIP-712 helper used by createProposal. No RPC or signing key ingress.
function contractHash(subject: SafeProposal) {
  const tx = subject.transaction;
  const domain = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [
        keccak256(stringToHex("EIP712Domain(uint256 chainId,address verifyingContract)")),
        BigInt(subject.chainId),
        subject.safe,
      ],
    ),
  );
  const transaction = keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "address" },
        { type: "uint256" },
        { type: "bytes32" },
        { type: "uint8" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "uint256" },
        { type: "address" },
        { type: "address" },
        { type: "uint256" },
      ],
      [
        keccak256(
          stringToHex(
            "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)",
          ),
        ),
        tx.to,
        BigInt(tx.value),
        keccak256(tx.data),
        tx.operation,
        BigInt(tx.safeTxGas),
        BigInt(tx.baseGas),
        BigInt(tx.gasPrice),
        tx.gasToken,
        tx.refundReceiver,
        BigInt(tx.nonce),
      ],
    ),
  );
  return keccak256(concatHex(["0x1901", domain, transaction]));
}

describe("native owner-only coordination contract", () => {
  it.each([0, 1] as const)(
    "preserves all signed fields and independently checked operation %i",
    async (operation) => {
      const subject = proposal({ operation });
      expect(subject.safeTxHash).toBe(contractHash(subject));
      const signature = await first.sign({ hash: subject.safeTxHash });
      const admitted = await validate(subject, signature);
      expect(admitted.proposal).toEqual(subject);
      expect(admitted.confirmation).toEqual({ owner: first.address, signature });
      expect(admitted.observation).toEqual({
        observedAt: 1000,
        blockNumber: "123",
        version: "1.5.0",
        nonce: "7",
        threshold: 2,
        ownerCount: 2,
        nonceRelation: "current",
      });
    },
  );
  it("accepts exactly the existing Safe personal-sign wire bytes without re-encoding storage", async () => {
    const subject = proposal(),
      signed = await first.signMessage({ message: { raw: subject.safeTxHash } });
    const signature: Hex = `0x${signed.slice(2, 130)}${signed.endsWith("1b") ? "1f" : "20"}`;
    expect((await validate(subject, signature)).confirmation.signature).toBe(signature);
  });
  it("refuses all ten signed-field mutations and chain/Safe changes against an earlier signature", async () => {
    const subject = proposal(),
      signature = await first.sign({ hash: subject.safeTxHash });
    const changes: Partial<SafeTransaction>[] = [
      { to: second.address },
      { value: "9007199254740994" },
      { data: "0x0103" },
      { operation: 1 },
      { safeTxGas: "124" },
      { baseGas: "457" },
      { gasPrice: "8" },
      { gasToken: target },
      { refundReceiver: first.address },
      { nonce: "8" },
    ];
    await Promise.all(
      changes.map(async (change) => {
        const changed = proposal(change);
        expect(changed.safeTxHash).toBe(contractHash(changed));
        await expect(validate(changed, signature)).rejects.toThrow("Signature");
        expect(() =>
          nativeCoordinationSubmissionSchema.parse({
            schemaVersion: "safu.native-submit.v1",
            proposal: { ...subject, transaction: changed.transaction },
            confirmation: { owner: first.address, signature },
          }),
        ).toThrow();
      }),
    );
    await Promise.all(
      [
        createProposal({ chainId: 1, safe: subject.safe, transaction: subject.transaction }),
        createProposal({
          chainId: subject.chainId,
          safe: target,
          transaction: subject.transaction,
        }),
      ].map(async (changed) => {
        await expect(validate(changed, signature)).rejects.toThrow("Signature");
      }),
    );
  });
  it("refuses consumed nonce, removed/nonowner, wrong observation and unsupported versions", async () => {
    const subject = proposal(),
      signature = await first.sign({ hash: subject.safeTxHash });
    await expect(validate(subject, signature, inspection(subject, "8"))).rejects.toThrow(
      "consumed",
    );
    await expect(validate(subject, signature, inspection(subject, "6"))).resolves.toMatchObject({
      observation: { nonceRelation: "queued" },
    });
    await expect(
      validate(subject, signature, {
        ...inspection(subject),
        owners: [second.address],
        threshold: 1,
      }),
    ).rejects.toThrow("current Safe owner");
    await Promise.all(
      [
        { chainId: 1 },
        { safe: target },
        { contractHash: `0x${"ff".repeat(32)}` },
        { nonceMatches: false },
        { version: "9.0.0" },
      ].map(async (changed) => {
        await expect(
          validate(subject, signature, { ...inspection(subject), ...changed }),
        ).rejects.toThrow();
      }),
    );
  });
  it("refuses unsigned, contract/prevalidated/compact encodings, malformed bytes and cancellation", async () => {
    const subject = proposal(),
      signature = await first.sign({ hash: subject.safeTxHash });
    await Promise.all(
      [
        "0x",
        signature.slice(0, -2),
        `${signature.slice(0, -2)}00`,
        `${signature.slice(0, -2)}01`,
        `0x${"ff".repeat(65)}`,
      ].map(async (malformed) => {
        await expect(
          validateNativeCoordinationAdmission(
            subject,
            { owner: first.address, signature: malformed },
            inspection(subject),
            1000,
            signal(),
          ),
        ).rejects.toThrow();
      }),
    );
    expect(() =>
      nativeCoordinationSubmissionSchema.parse({
        schemaVersion: "safu.native-submit.v1",
        proposal: subject,
      }),
    ).toThrow();
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      validateNativeCoordinationAdmission(
        subject,
        { owner: first.address, signature },
        inspection(subject),
        1000,
        aborted.signal,
      ),
    ).rejects.toThrow();
  });
  it("checks fixed retention and duplicate-owner corruption independently of storage", async () => {
    const subject = proposal(),
      signature = await first.sign({ hash: subject.safeTxHash }),
      admitted = await validate(subject, signature);
    const record = {
      schemaVersion: "safu.native-proposal.v1",
      proposal: subject,
      createdAt: 1000,
      expiresAt: 1000 + NATIVE_COORDINATION_LIMITS.retentionMs,
      confirmations: [
        { ...admitted.confirmation, confirmedAt: 1000, observation: admitted.observation },
      ],
    };
    expect(nativeCoordinationRecordSchema.parse(record).proposal).toEqual(subject);
    expect(() =>
      nativeCoordinationRecordSchema.parse({ ...record, expiresAt: record.expiresAt + 1 }),
    ).toThrow("fixed");
    expect(() =>
      nativeCoordinationRecordSchema.parse({
        ...record,
        confirmations: [...record.confirmations, ...record.confirmations],
      }),
    ).toThrow("repeats");
  });
});
