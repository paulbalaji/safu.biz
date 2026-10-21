import { describe, expect, it, vi } from "vitest";
import {
  concatHex,
  encodeAbiParameters,
  keccak256,
  hashTypedData,
  numberToHex,
  stringToHex,
  zeroAddress,
  type Hex,
  type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  validateOwnerSignatures,
  type SafeProposal,
  type SafeTransaction,
} from "../src/index.js";
import * as ecdsa from "../src/ecdsa.js";
import {
  NATIVE_COORDINATION_LIMITS,
  nativeCoordinationConfirmationSchema,
  recoverNativeCoordinationAdmission,
  nativeCoordinationRecordSchema,
  nativeCoordinationSubmissionSchema,
  validateNativeCoordinationAdmission,
} from "../src/native-coordination.js";

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>();
  return { ...actual, hashTypedData: vi.fn(actual.hashTypedData) };
});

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

describe("native admission canonical-hash ownership", () => {
  it.each([
    { native: false, ownerCount: 3 },
    { native: true, ownerCount: 3 },
    { native: false, ownerCount: 256 },
    { native: true, ownerCount: 256 },
  ])(
    "hashes once and recovers once for $ownerCount owners, native=$native",
    async ({ native, ownerCount }) => {
      const subject = proposal({ data: `0x${"ab".repeat(128 * 1024)}` });
      expect(subject.safeTxHash).toBe(contractHash(subject));
      const signed = native
        ? await first.signMessage({ message: { raw: subject.safeTxHash } })
        : await first.sign({ hash: subject.safeTxHash });
      const signature: Hex = native
        ? `0x${signed.slice(2, 130)}${signed.endsWith("1b") ? "1f" : "20"}`
        : signed;
      const owners: Address[] = [
        first.address,
        second.address,
        ...Array.from({ length: ownerCount - 2 }, (_, index) =>
          numberToHex(index + 1, { size: 20 }),
        ),
      ];
      const recovery = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
      try {
        vi.mocked(hashTypedData).mockClear();
        const admitted = await validate(subject, signature, inspection(subject, "7", owners));
        expect(hashTypedData).toHaveBeenCalledTimes(1);
        expect(recovery).toHaveBeenCalledExactlyOnceWith(subject.safeTxHash, signature);
        expect(admitted.proposal).toEqual(subject);
        expect(admitted.confirmation).toEqual({ owner: first.address, signature });
        recovery.mockClear();
        vi.mocked(hashTypedData).mockClear();
        await expect(
          validateOwnerSignatures(subject, [admitted.confirmation], owners),
        ).resolves.toEqual([admitted.confirmation]);
        expect(hashTypedData).toHaveBeenCalledTimes(1);
        expect(recovery).toHaveBeenCalledTimes(1);
      } finally {
        recovery.mockRestore();
      }
    },
  );

  it("refuses invalid canonical/current-owner/inspection evidence before recovery", async () => {
    const subject = proposal(),
      signature = await first.sign({ hash: subject.safeTxHash });
    const recovery = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
    try {
      await expect(
        validate({ ...subject, transaction: { ...subject.transaction, value: "1" } }, signature),
      ).rejects.toThrow();
      await Promise.all(
        [
          { owners: [second.address], threshold: 1 },
          { owners: [first.address, first.address] },
          { contractHash: `0x${"ff".repeat(32)}` },
          { nonce: "8", nonceMatches: false },
          { version: "9.0.0" },
          { chainId: 1 },
          { safe: target },
        ].map(async (patch) => {
          await expect(
            validate(subject, signature, { ...inspection(subject), ...patch }),
          ).rejects.toThrow();
        }),
      );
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
      expect(recovery).not.toHaveBeenCalled();
      await expect(
        validateNativeCoordinationAdmission(
          subject,
          { owner: second.address, signature },
          inspection(subject),
          1000,
          signal(),
        ),
      ).rejects.toThrow("Signature does not match");
      expect(recovery).toHaveBeenCalledTimes(1);
    } finally {
      recovery.mockRestore();
    }
  });

  it("keeps the canonical proposal, claimed owner and inspection snapshot across held recovery", async () => {
    const subject = proposal(),
      state = inspection(subject),
      confirmation = {
        owner: first.address,
        signature: await first.sign({ hash: subject.safeTxHash }),
      };
    const original = structuredClone({ subject, state, confirmation });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const actual = ecdsa.recoverSafeEoaSigner;
    const recovery = vi
      .spyOn(ecdsa, "recoverSafeEoaSigner")
      .mockImplementation(async (hash, signature) => {
        const owner = await actual(hash, signature);
        await held;
        return owner;
      });
    try {
      const pending = validateNativeCoordinationAdmission(
        subject,
        confirmation,
        state,
        1000,
        signal(),
      );
      subject.transaction.value = "1";
      subject.safeTxHash = `0x${"ff".repeat(32)}`;
      confirmation.owner = second.address;
      confirmation.signature = `0x${"ff".repeat(65)}`;
      state.owners.splice(0, state.owners.length, second.address);
      state.nonce = "999";
      state.blockNumber = "999";
      state.threshold = 1;
      release();
      await expect(pending).resolves.toMatchObject({
        proposal: original.subject,
        confirmation: original.confirmation,
        observation: { nonce: "7", blockNumber: "123", threshold: 2, ownerCount: 2 },
      });
      expect(recovery).toHaveBeenCalledTimes(1);
    } finally {
      release();
      recovery.mockRestore();
    }
  });

  it("does not admit an abort after genuine recovery", async () => {
    const subject = proposal(),
      signature = await first.sign({ hash: subject.safeTxHash }),
      abort = new AbortController();
    const actual = ecdsa.recoverSafeEoaSigner;
    const recovery = vi
      .spyOn(ecdsa, "recoverSafeEoaSigner")
      .mockImplementation(async (hash, input) => {
        const owner = await actual(hash, input);
        abort.abort(new Error("Stopped after recovery"));
        return owner;
      });
    try {
      await expect(
        validateNativeCoordinationAdmission(
          subject,
          { owner: first.address, signature },
          inspection(subject),
          1000,
          abort.signal,
        ),
      ).rejects.toThrow("Stopped after recovery");
      expect(recovery).toHaveBeenCalledTimes(1);
    } finally {
      recovery.mockRestore();
    }
  });
});

describe("native signature-only admission", () => {
  it.each([0, 1] as const)(
    "recovers signature-only typed and Safe personal approvals with the same operation %i admission evidence",
    async (operation) => {
      const subject = proposal({ operation });
      expect(subject.safeTxHash).toBe(contractHash(subject));
      const typed = await first.sign({ hash: subject.safeTxHash });
      const prefixed = await first.signMessage({ message: { raw: subject.safeTxHash } });
      const personal: Hex = `0x${prefixed.slice(2, 130)}${prefixed.endsWith("1b") ? "1f" : "20"}`;
      await Promise.all(
        [typed, personal].flatMap((signature) =>
          ["7", "6"].map(async (nonce) => {
            const state = inspection(subject, nonce);
            expect(
              await recoverNativeCoordinationAdmission(subject, signature, state, 1000, signal()),
            ).toEqual(await validate(subject, signature, state));
          }),
        ),
      );
    },
  );
  it("recovers only the actual current owner and keeps owner-required native envelopes strict", async () => {
    const subject = proposal();
    const signature = await second.sign({ hash: subject.safeTxHash });
    expect(
      (
        await recoverNativeCoordinationAdmission(
          subject,
          signature,
          inspection(subject),
          1000,
          signal(),
        )
      ).confirmation,
    ).toEqual({ owner: second.address, signature });
    await expect(validate(subject, signature)).rejects.toThrow("does not match");
    for (const confirmation of [
      { signature },
      { owner: first.address, signature, delegate: true },
    ]) {
      expect(() =>
        nativeCoordinationSubmissionSchema.parse({
          schemaVersion: "safu.native-submit.v1",
          proposal: subject,
          confirmation,
        }),
      ).toThrow();
      expect(() =>
        nativeCoordinationConfirmationSchema.parse({
          schemaVersion: "safu.native-confirm.v1",
          scope: { chainId: subject.chainId, safe: subject.safe },
          safeTxHash: subject.safeTxHash,
          confirmation,
        }),
      ).toThrow();
    }
    await expect(
      recoverNativeCoordinationAdmission(
        subject,
        { signature },
        inspection(subject),
        1000,
        signal(),
      ),
    ).rejects.toThrow();
  });
  it("refuses mismatched/stale inspection and malformed canonical fields before signature recovery", async () => {
    const subject = proposal();
    const signature = await first.sign({ hash: subject.safeTxHash });
    const recovery = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
    try {
      await Promise.all(
        [
          { chainId: 1 },
          { safe: target },
          { contractHash: `0x${"ff".repeat(32)}` },
          { nonce: "8", nonceMatches: false },
          { nonceMatches: false },
          { version: "9.0.0" },
        ].map((patch) =>
          expect(
            recoverNativeCoordinationAdmission(
              subject,
              signature,
              { ...inspection(subject), ...patch },
              1000,
              signal(),
            ),
          ).rejects.toThrow(),
        ),
      );
      await expect(
        recoverNativeCoordinationAdmission(
          { ...subject, transaction: { ...subject.transaction, nonce: "8" } },
          signature,
          inspection(subject),
          1000,
          signal(),
        ),
      ).rejects.toThrow();
      expect(recovery).not.toHaveBeenCalled();
      await expect(
        recoverNativeCoordinationAdmission(
          subject,
          signature,
          { ...inspection(subject), owners: [second.address], threshold: 1 },
          1000,
          signal(),
        ),
      ).rejects.toThrow("current Safe owner");
      expect(recovery).toHaveBeenCalledTimes(1);
    } finally {
      recovery.mockRestore();
    }
  });
  it("refuses signatures for each changed signed field, chain or Safe without owner guessing", async () => {
    const subject = proposal();
    const signature = await first.sign({ hash: subject.safeTxHash });
    const mutations: Partial<SafeTransaction>[] = [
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
    const changed = [
      ...mutations.map((patch) => proposal(patch)),
      createProposal({ chainId: 1, safe, transaction: subject.transaction }),
      createProposal({ chainId: subject.chainId, safe: target, transaction: subject.transaction }),
    ];
    await Promise.all(
      changed.map(async (next) => {
        expect(next.safeTxHash).toBe(contractHash(next));
        await expect(
          recoverNativeCoordinationAdmission(next, signature, inspection(next), 1000, signal()),
        ).rejects.toThrow("current Safe owner");
      }),
    );
  });
  it("refuses unsupported signature encodings and invalid admission observations", async () => {
    const subject = proposal();
    const signature = await first.sign({ hash: subject.safeTxHash });
    const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = (order - BigInt(`0x${signature.slice(66, 130)}`)).toString(16).padStart(64, "0");
    await Promise.all(
      [
        undefined,
        null,
        "0x",
        signature.slice(0, -2),
        `${signature}00`,
        `${signature.slice(0, -2)}00`,
        `${signature.slice(0, -2)}01`,
        `0x${"00".repeat(32)}${signature.slice(66)}`,
        `0x${signature.slice(2, 66)}${highS}1b`,
      ].map((invalid) =>
        expect(
          recoverNativeCoordinationAdmission(subject, invalid, inspection(subject), 1000, signal()),
        ).rejects.toThrow(),
      ),
    );
    await expect(
      recoverNativeCoordinationAdmission(subject, signature, inspection(subject), -1, signal()),
    ).rejects.toThrow();
  });
  it("honors cancellation before recovery and after exactly one genuine recovery", async () => {
    const subject = proposal();
    const signature = await first.sign({ hash: subject.safeTxHash });
    const cancelled = new Error("Synthetic native owner cancellation");
    const controller = new AbortController();
    controller.abort(cancelled);
    const original = ecdsa.recoverSafeEoaSigner;
    const recovery = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
    try {
      await expect(
        recoverNativeCoordinationAdmission(
          subject,
          signature,
          inspection(subject),
          1000,
          controller.signal,
        ),
      ).rejects.toBe(cancelled);
      expect(recovery).not.toHaveBeenCalled();
      const during = new AbortController();
      recovery.mockImplementationOnce(async (...args) => {
        const owner = await original(...args);
        during.abort(cancelled);
        return owner;
      });
      await expect(
        recoverNativeCoordinationAdmission(
          subject,
          signature,
          inspection(subject),
          1000,
          during.signal,
        ),
      ).rejects.toBe(cancelled);
      expect(recovery).toHaveBeenCalledExactlyOnceWith(subject.safeTxHash, signature);
    } finally {
      recovery.mockRestore();
    }
  });
  it("captures canonical proposal and trusted current observation before awaiting recovery", async () => {
    const subject = proposal();
    const state = inspection(subject);
    const signature = await first.sign({ hash: subject.safeTxHash });
    const expected = await validate(subject, signature, state);
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const original = ecdsa.recoverSafeEoaSigner;
    const recovery = vi
      .spyOn(ecdsa, "recoverSafeEoaSigner")
      .mockImplementationOnce(async (...args) => {
        entered?.();
        await held;
        return original(...args);
      });
    try {
      const pending = recoverNativeCoordinationAdmission(subject, signature, state, 1000, signal());
      await started;
      subject.transaction.value = "1234";
      state.owners.splice(0, 1);
      state.threshold = 1;
      state.nonce = "9";
      state.blockNumber = "999";
      state.contractHash = `0x${"ff".repeat(32)}`;
      release?.();
      expect(await pending).toEqual(expected);
      expect(recovery).toHaveBeenCalledExactlyOnceWith(expected.proposal.safeTxHash, signature);
    } finally {
      release?.();
      recovery.mockRestore();
    }
  });
});

describe("native signature-only canonical-hash ownership", () => {
  it.each([
    { native: false, ownerCount: 3 },
    { native: true, ownerCount: 3 },
    { native: false, ownerCount: 256 },
    { native: true, ownerCount: 256 },
  ])(
    "signature-only hashes once and recovers once for $ownerCount owners, native=$native",
    async ({ native, ownerCount }) => {
      const subject = proposal({ data: `0x${"ab".repeat(128 * 1024)}` });
      expect(subject.safeTxHash).toBe(contractHash(subject));
      const signed = native
        ? await first.signMessage({ message: { raw: subject.safeTxHash } })
        : await first.sign({ hash: subject.safeTxHash });
      const signature: Hex = native
        ? `0x${signed.slice(2, 130)}${signed.endsWith("1b") ? "1f" : "20"}`
        : signed;
      const owners: Address[] = [
        first.address,
        second.address,
        ...Array.from({ length: ownerCount - 2 }, (_, index) =>
          numberToHex(index + 1, { size: 20 }),
        ),
      ];
      const recovery = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
      try {
        vi.mocked(hashTypedData).mockClear();
        const admitted = await recoverNativeCoordinationAdmission(
          subject,
          signature,
          inspection(subject, "7", owners),
          1000,
          signal(),
        );
        expect(hashTypedData).toHaveBeenCalledTimes(1);
        expect(recovery).toHaveBeenCalledExactlyOnceWith(subject.safeTxHash, signature);
        expect(admitted.proposal).toEqual(subject);
        expect(admitted.confirmation).toEqual({ owner: first.address, signature });
      } finally {
        recovery.mockRestore();
      }
    },
  );

  it("refuses invalid owner sets before recovery and never guesses a personal-sign method", async () => {
    const subject = proposal();
    const signed = await first.signMessage({ message: { raw: subject.safeTxHash } });
    const personal: Hex = `0x${signed.slice(2, 130)}${signed.endsWith("1b") ? "1f" : "20"}`;
    const recovery = vi.spyOn(ecdsa, "recoverSafeEoaSigner");
    try {
      await Promise.all(
        [
          [],
          [first.address, first.address],
          Array.from({ length: 257 }, (_, index) => numberToHex(index + 1, { size: 20 })),
        ].map((owners) =>
          expect(
            recoverNativeCoordinationAdmission(
              subject,
              personal,
              { ...inspection(subject), owners, threshold: 1 },
              1000,
              signal(),
            ),
          ).rejects.toThrow(),
        ),
      );
      expect(recovery).not.toHaveBeenCalled();
      // Removing Safe's explicit personal-sign tag must not trigger another method.
      await expect(
        recoverNativeCoordinationAdmission(subject, signed, inspection(subject), 1000, signal()),
      ).rejects.toThrow("current Safe owner");
      expect(recovery).toHaveBeenCalledExactlyOnceWith(subject.safeTxHash, signed);
      recovery.mockClear();
      await expect(
        recoverNativeCoordinationAdmission(subject, personal, inspection(subject), 1000, signal()),
      ).resolves.toMatchObject({ confirmation: { owner: first.address, signature: personal } });
      expect(recovery).toHaveBeenCalledExactlyOnceWith(subject.safeTxHash, personal);
    } finally {
      recovery.mockRestore();
    }
  });
});
