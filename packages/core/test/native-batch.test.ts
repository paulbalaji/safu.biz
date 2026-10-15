import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createPublicClient,
  custom,
  decodeFunctionData,
  keccak256,
  zeroAddress,
  type Hex,
} from "viem";
import { z } from "zod";
import { createProposal, multiSendAbi, parseProposal } from "../src/index.js";
import { proposalInspectionSchema } from "../src/rpc.js";
import {
  createNativeBatchProposal,
  NATIVE_BATCH_HELPER,
  NATIVE_BATCH_LIMITS,
  attestNativeBatchRuntime,
  assertNativeBatchRuntimeProof,
  nativeBatchRuntimeProofSchema,
  requiresNativeBatchRuntime,
  UnsupportedNativeBatchRuntimeError,
} from "../src/native-batch.js";

const safe = "0x4444444444444444444444444444444444444444";
const recipient = "0x5555555555555555555555555555555555555555";
const other = "0x6666666666666666666666666666666666666666";
const hash: Hex = `0x${"ab".repeat(32)}`;
const max = (1n << 256n) - 1n;
const source = () => ({
  chainId: 31337,
  safe,
  nonce: "7",
  payments: [
    { to: recipient, value: "1" },
    { to: other, value: "2" },
  ],
});
const proof = () => ({
  chainId: 31337,
  address: NATIVE_BATCH_HELPER.address,
  codeHash: NATIVE_BATCH_HELPER.codeHash,
  blockNumber: "123",
  blockHash: hash,
});
const context = { chainId: 31337, blockNumber: "123", blockHash: hash };
const runtime = z
  .object({ deployedBytecode: z.string().transform((value): Hex => `0x${value.slice(2)}`) })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../contracts/artifacts/safe-1.4.1/MultiSendCallOnly.json", import.meta.url),
        "utf8",
      ),
    ),
  ).deployedBytecode;
const word = (n: bigint) => n.toString(16).padStart(64, "0");

describe("native batch construction", () => {
  it("matches independent manual packed/ABI vectors across action counts and integer widths", () => {
    for (let count = 2; count <= 8; count++)
      for (const value of [1n, 255n, 256n, 1n << 128n, max / 16n]) {
        const payments = Array.from({ length: count }, (_, i) => ({
          to: i % 2 ? other : recipient,
          value: (value + BigInt(i)).toString(),
        }));
        const result = createNativeBatchProposal({ ...source(), payments });
        const packed = payments
          .map((p) => "00" + p.to.slice(2).toLowerCase() + word(BigInt(p.value)) + word(0n))
          .join("");
        const padding = "0".repeat((64 - (packed.length % 64)) % 64);
        expect(result.proposal.transaction.data).toBe(
          "0x8d80ff0a" + word(32n) + word(BigInt(packed.length / 2)) + packed + padding,
        );
        expect(
          decodeFunctionData({ abi: multiSendAbi, data: result.proposal.transaction.data }).args,
        ).toEqual([`0x${packed}`]);
        expect((result.proposal.transaction.data.length - 2) / 2).toBeLessThanOrEqual(
          NATIVE_BATCH_LIMITS.maxCalldataBytes,
        );
        expect(result.payments).toEqual(payments);
        expect(result.total).toBe(
          payments.reduce((sum, p) => sum + BigInt(p.value), 0n).toString(),
        );
        expect(parseProposal(JSON.parse(JSON.stringify(result.proposal)))).toEqual(result.proposal);
      }
  });
  it("fixes all ten signed fields and retains order, duplicate recipients and detached inputs", () => {
    const input = source();
    input.payments[1] = { to: recipient, value: "2" };
    const result = createNativeBatchProposal(input);
    expect(result.proposal.transaction).toEqual({
      to: NATIVE_BATCH_HELPER.address,
      value: "0",
      data: result.proposal.transaction.data,
      operation: 1,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "7",
    });
    input.payments[0] = { to: other, value: "999" };
    expect(result.payments[0]).toEqual({ to: recipient, value: "1" });
    const reordered = createNativeBatchProposal({
      ...source(),
      payments: [...source().payments].reverse(),
    });
    expect(reordered.proposal.safeTxHash).not.toBe(result.proposal.safeTxHash);
  });
  it("snapshots bounded indexed entries without invoking custom iterators or rereading changing lengths", () => {
    const payments = source().payments;
    Object.defineProperty(payments, Symbol.iterator, {
      value: () => {
        throw new Error("CUSTOM ITERATOR");
      },
    });
    let lengths = 0;
    const proxy = new Proxy(payments, {
      get(target, key, receiver) {
        if (key === "length") return ++lengths === 1 ? 2 : 1000000;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(createNativeBatchProposal({ ...source(), payments: proxy }).total).toBe("3");
    expect(lengths).toBe(1);
  });
  it("allows an exact uint256 total but refuses its first overflow", () => {
    expect(
      createNativeBatchProposal({
        ...source(),
        payments: [
          { to: recipient, value: (max - 1n).toString() },
          { to: other, value: "1" },
        ],
      }).total,
    ).toBe(max.toString());
    expect(() =>
      createNativeBatchProposal({
        ...source(),
        payments: [
          { to: recipient, value: max.toString() },
          { to: other, value: "1" },
        ],
      }),
    ).toThrow("total exceeds");
  });
  it.each(["0", "01", "+1", "-1", "1.0", "1e2", " 1", "", max.toString() + "0"])(
    "rejects nonpositive/noncanonical or overflowing value %j",
    (value) => {
      expect(() =>
        createNativeBatchProposal({
          ...source(),
          payments: [
            { to: recipient, value },
            { to: other, value: "1" },
          ],
        }),
      ).toThrow();
    },
  );
  it.each([[], [source().payments[0]], Array(9).fill(null)])(
    "refuses invalid action count",
    (payments) => {
      expect(() => createNativeBatchProposal({ ...source(), payments })).toThrow();
    },
  );
  it("rejects excessive arrays before visiting hostile entries", () => {
    const payments = Array(9);
    Object.defineProperty(payments, 0, {
      get() {
        throw new Error("ENTRY WAS VISITED");
      },
    });
    expect(() => createNativeBatchProposal({ ...source(), payments })).toThrow("Expected 2 to 8");
  });
  it.each([
    { ...source(), extra: true },
    { ...source(), safe: zeroAddress },
    { ...source(), nonce: "01" },
    { ...source(), chainId: 0 },
    {
      ...source(),
      payments: [
        { to: zeroAddress, value: "1" },
        { to: other, value: "2" },
      ],
    },
    {
      ...source(),
      payments: [
        { to: recipient, value: 1 },
        { to: other, value: "2" },
      ],
    },
    {
      ...source(),
      payments: [
        { to: recipient, value: "1", data: "0x" },
        { to: other, value: "2" },
      ],
    },
    {
      ...source(),
      payments: [
        { to: "0x9641d764fc13c8B624c04430C7356C1C7C8102e2".replace("B", "b"), value: "1" },
        { to: other, value: "2" },
      ],
    },
  ])("refuses altered constructor domain %#", (input) =>
    expect(() => createNativeBatchProposal(input)).toThrow(),
  );
  it("changes the hash on each domain/order/amount/nonce mutation", () => {
    const original = createNativeBatchProposal(source()).proposal.safeTxHash;
    for (const input of [
      { ...source(), chainId: 1 },
      { ...source(), safe: other },
      { ...source(), nonce: "8" },
      {
        ...source(),
        payments: [
          { to: recipient, value: "2" },
          { to: other, value: "1" },
        ],
      },
    ])
      expect(createNativeBatchProposal(input).proposal.safeTxHash).not.toBe(original);
  });
});

describe("native batch runtime proof", () => {
  it("recognizes signed helper identity for imports regardless of inner data/refund fields", () => {
    const { proposal } = createNativeBatchProposal(source());
    expect(requiresNativeBatchRuntime(proposal)).toBe(true);
    expect(
      requiresNativeBatchRuntime(
        createProposal({
          chainId: 31337,
          safe,
          transaction: { ...proposal.transaction, data: "0x", gasPrice: "9" },
        }),
      ),
    ).toBe(true);
    expect(
      requiresNativeBatchRuntime(
        createProposal({
          chainId: 31337,
          safe,
          transaction: { ...proposal.transaction, operation: 0 },
        }),
      ),
    ).toBe(false);
    expect(
      requiresNativeBatchRuntime(
        createProposal({
          chainId: 31337,
          safe,
          transaction: { ...proposal.transaction, to: other },
        }),
      ),
    ).toBe(false);
  });
  it("binds the pristine official runtime with exactly one hash-pinned code request", async () => {
    expect((runtime.length - 2) / 2).toBe(410);
    expect(keccak256(runtime)).toBe(NATIVE_BATCH_HELPER.codeHash);
    const calls: unknown[] = [];
    const client = createPublicClient({
      transport: custom(
        {
          request: async (args) => {
            calls.push(args);
            return runtime;
          },
        },
        { retryCount: 0 },
      ),
    });
    expect(
      await attestNativeBatchRuntime({
        client,
        chainId: 31337,
        blockNumber: 123n,
        blockHash: hash,
      }),
    ).toEqual(proof());
    expect(calls).toEqual([
      {
        method: "eth_getCode",
        params: [NATIVE_BATCH_HELPER.address, { blockHash: hash, requireCanonical: true }],
      },
    ]);
  });
  it.each([
    "0x",
    "0x1",
    "0xzz",
    runtime + "00",
    runtime.slice(0, -2) + "00",
    "0x" + "00".repeat(410),
    "0x" + "ff".repeat(64000),
  ])("refuses absent/different/malformed runtime %#", async (code) => {
    let calls = 0;
    const client = createPublicClient({
      transport: custom(
        {
          request: async () => {
            calls++;
            return code;
          },
        },
        { retryCount: 0 },
      ),
    });
    await expect(
      attestNativeBatchRuntime({ client, chainId: 31337, blockNumber: 123n, blockHash: hash }),
    ).rejects.toBeInstanceOf(UnsupportedNativeBatchRuntimeError);
    expect(calls).toBe(1);
  });
  it("never retries provider failures and never relabels them as runtime mismatch", async () => {
    let calls = 0;
    const client = createPublicClient({
      transport: custom(
        {
          request: async () => {
            calls++;
            throw new Error("PROVIDER FAILURE");
          },
        },
        { retryCount: 3, retryDelay: 0 },
      ),
    });
    await expect(
      attestNativeBatchRuntime({ client, chainId: 31337, blockNumber: 123n, blockHash: hash }),
    ).rejects.not.toBeInstanceOf(UnsupportedNativeBatchRuntimeError);
    expect(calls).toBe(1);
  });
  it("clones context before await and observes cancellation before and after its single read", async () => {
    let aborted = false;
    let calls = 0;
    const signal = {
      throwIfAborted() {
        if (aborted) throw new Error("CANCELLED");
      },
    };
    const input = {
      chainId: 31337,
      blockNumber: 123n,
      blockHash: hash,
      signal,
      client: createPublicClient({
        transport: custom({
          request: async () => {
            calls++;
            input.chainId = 1;
            input.blockHash = `0x${"cd".repeat(32)}`;
            return runtime;
          },
        }),
      }),
    };
    expect(await attestNativeBatchRuntime(input)).toEqual(proof());
    aborted = true;
    await expect(attestNativeBatchRuntime(input)).rejects.toThrow("CANCELLED");
    expect(calls).toBe(1);
    aborted = false;
    const client = createPublicClient({
      transport: custom({
        request: async () => {
          aborted = true;
          return runtime;
        },
      }),
    });
    await expect(attestNativeBatchRuntime({ ...input, client })).rejects.toThrow("CANCELLED");
  });
  it("requires contextual evidence, not just a matching address or digest", () => {
    const { proposal } = createNativeBatchProposal(source());
    expect(assertNativeBatchRuntimeProof(proposal, context, proof())).toEqual(proof());
    for (const bad of [
      undefined,
      { ...proof(), chainId: 1 },
      { ...proof(), blockNumber: "124" },
      { ...proof(), blockHash: `0x${"cd".repeat(32)}` },
      { ...proof(), address: other },
      { ...proof(), codeHash: hash },
      { ...proof(), extra: true },
    ])
      expect(() => assertNativeBatchRuntimeProof(proposal, context, bad)).toThrow(
        UnsupportedNativeBatchRuntimeError,
      );
    expect(() =>
      assertNativeBatchRuntimeProof(proposal, { ...context, chainId: 1 }, proof()),
    ).toThrow();
    expect(nativeBatchRuntimeProofSchema.safeParse({ ...proof(), blockNumber: "01" }).success).toBe(
      false,
    );
  });
  it("keeps ordinary inspections compatible but rejects attached contradictory context", () => {
    const { proposal } = createNativeBatchProposal(source());
    const ordinary = createProposal({
      chainId: 31337,
      safe,
      transaction: { ...proposal.transaction, to: other },
    });
    expect(assertNativeBatchRuntimeProof(ordinary, context, undefined)).toBeUndefined();
    expect(() => assertNativeBatchRuntimeProof(ordinary, context, proof())).toThrow(
      UnsupportedNativeBatchRuntimeError,
    );
    const call = createProposal({
      chainId: 31337,
      safe,
      transaction: { ...proposal.transaction, operation: 0 },
    });
    expect(() => assertNativeBatchRuntimeProof(call, context, proof())).toThrow(
      UnsupportedNativeBatchRuntimeError,
    );
    const state = {
      chainId: 31337,
      safe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "7",
      owners: [recipient],
      threshold: 1,
      contractHash: proposal.safeTxHash,
      nonceMatches: true,
    };
    expect(proposalInspectionSchema.safeParse(state).success).toBe(true);
    expect(
      proposalInspectionSchema.safeParse({ ...state, nativeBatchRuntime: proof() }).success,
    ).toBe(true);
    expect(
      proposalInspectionSchema.safeParse({
        ...state,
        nativeBatchRuntime: { ...proof(), blockNumber: "124" },
      }).success,
    ).toBe(false);
  });
});
