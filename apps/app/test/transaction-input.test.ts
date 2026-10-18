import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  keccak256,
  numberToHex,
  toEventSelector,
  zeroAddress,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposal,
  encodeProposalEnvelope,
  safeTypedData,
  type OwnerSignature,
} from "@safu/core";
import { AppError, MAX_JSON_BYTES } from "../src/api.js";
import { recoverTransactionInput } from "../src/transaction-input.js";
import { createProposalApprovalHandoff } from "../src/proposal-approval-handoff.js";

const safe = "0x4444444444444444444444444444444444444444";
const proposalPublisher = "0x5555555555555555555555555555555555555555";
const approvalPublisher = "0x6666666666666666666666666666666666666666";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: bob.address,
    value: "7",
    data: "0x123456",
    operation: 0,
    safeTxGas: "123",
    baseGas: "45",
    gasPrice: "6",
    gasToken: alice.address,
    refundReceiver: bob.address,
    nonce: "99",
  },
});
const signatures: OwnerSignature[] = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const hash = (n: number) => numberToHex(n, { size: 32 });
const addressTopic = (address: string): Hex =>
  `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
function source(
  height: number,
  logs: { address: typeof safe | string; topics: Hex[]; data: Hex; logIndex: number }[],
) {
  const context = {
    transactionHash: hash(height + 1000),
    blockHash: hash(height),
    blockNumber: String(height),
  };
  return {
    receipt: {
      ...context,
      status: "success",
      logs: logs.map((log) => ({ ...log, ...context, removed: false })),
    },
    block: { number: String(height), hash: hash(height) },
  };
}
function evidence(records: readonly OwnerSignature[] = signatures) {
  const envelope = encodeProposalEnvelope(proposal);
  const original = source(10, [
    {
      address: proposalPublisher,
      topics: [
        toEventSelector("ProposalPublished(address,bytes32,bytes32,bytes)"),
        addressTopic(safe),
        proposal.safeTxHash,
        keccak256(envelope),
      ],
      data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
      logIndex: 0,
    },
  ]);
  const receipts = [original];
  const approvals: {
    chainId: number;
    publisher: string;
    transactionHash: Hex;
    logIndex: number;
  }[] = [];
  for (let first = 0; first < records.length; first += 8) {
    const height = 20 + first / 8;
    const logs = records.slice(first, first + 8).map((entry, index) => ({
      address: approvalPublisher,
      topics: [
        toEventSelector("EoaSignaturePublishedV1(address,bytes32,address,bytes)"),
        addressTopic(safe),
        proposal.safeTxHash,
        addressTopic(entry.owner),
      ],
      data: encodeAbiParameters([{ type: "bytes" }], [entry.signature]),
      logIndex: index,
    }));
    receipts.push(source(height, logs));
    approvals.push(
      ...logs.map((log) => ({
        chainId: 31337,
        publisher: approvalPublisher,
        transactionHash: hash(height + 1000),
        logIndex: log.logIndex,
      })),
    );
  }
  return {
    schemaVersion: "safu.approval-evidence.v1",
    references: {
      proposal: {
        chainId: 31337,
        publisher: proposalPublisher,
        transactionHash: hash(1010),
        logIndex: 0,
      },
      approvals,
    },
    receipts,
  };
}
const options = () => ({ signal: new AbortController().signal });
const input = (records?: readonly OwnerSignature[]) => JSON.stringify(evidence(records));
function approvalLog(value: ReturnType<typeof evidence>) {
  const log = value.receipts[1]?.receipt.logs[0];
  if (!log) throw new Error("Missing test log");
  return log;
}
const channelCleanup: (() => void)[] = [];
function observeChannels(onPost?: () => void, holdDelivery = false) {
  const Original = globalThis.MessageChannel;
  const channels: MessageChannel[] = [];
  const stats: {
    posts: number;
    outstanding: number;
    maximum: number;
    firstCloses: number;
    secondCloses: number;
  }[] = [];
  const make = vi.spyOn(globalThis, "MessageChannel").mockImplementation(
    class extends Original {
      constructor() {
        super();
        channels.push(this);
        const count = { posts: 0, outstanding: 0, maximum: 0, firstCloses: 0, secondCloses: 0 };
        stats.push(count);
        const closeFirst = this.port1.close.bind(this.port1);
        const closeSecond = this.port2.close.bind(this.port2);
        channelCleanup.push(() => {
          closeFirst();
          closeSecond();
        });
        vi.spyOn(this.port1, "close").mockImplementation(() => {
          count.firstCloses++;
          closeFirst();
        });
        vi.spyOn(this.port2, "close").mockImplementation(() => {
          count.secondCloses++;
          closeSecond();
        });
        this.port1.addEventListener("message", () => {
          count.outstanding--;
        });
        const post = this.port2.postMessage.bind(this.port2);
        vi.spyOn(this.port2, "postMessage").mockImplementation((message: unknown) => {
          count.posts++;
          count.outstanding++;
          count.maximum = Math.max(count.maximum, count.outstanding);
          if (!holdDelivery) post(message);
          onPost?.();
        });
      }
    },
  );
  return { make, channels, stats };
}
afterEach(() => {
  for (const close of channelCleanup.splice(0)) close();
  vi.restoreAllMocks();
  vi.doUnmock("@safu/core/approval-publication");
});

describe("local transaction input boundary", () => {
  it("preserves every canonical proposal field and ordinary import behavior without recovery", async () => {
    const text = JSON.stringify(proposal);
    const result = await recoverTransactionInput(text, options());
    expect(result).toEqual({ proposal });
    expect(result.proposal).toEqual(proposal);
    expect(result.recovery).toBeUndefined();
  });
  it("parses a bounded ordinary handoff without granting current-owner authority", async () => {
    const handoff = createProposalApprovalHandoff(proposal, [...signatures].reverse());
    const result = await recoverTransactionInput(JSON.stringify(handoff), options());
    expect(result).toEqual({ proposal, approvals: handoff.approvals });
    expect(result.recovery).toBeUndefined();
  });
  it("recovers genuine full-domain EOA records and normalized sources without claiming membership/history", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("UNEXPECTED NETWORK"));
    const original = evidence();
    const text = JSON.stringify(original);
    let yielded = 0;
    const result = await recoverTransactionInput(text, {
      ...options(),
      yield: async () => {
        yielded++;
      },
    });
    expect(result.proposal).toEqual(proposal);
    expect(result.recovery?.signatures).toEqual(
      [...signatures].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)),
    );
    expect(result.recovery?.historyStatus).toBe("unverified-offline");
    expect(result.recovery?.currentStateStatus).toBe("unverified-offline");
    expect(result.recovery).not.toHaveProperty("inspection");
    expect(result.recovery).not.toHaveProperty("currentOwners");
    expect(result.recovery?.proposalPublication).toEqual({
      reference: original.references.proposal,
      inclusion: { blockNumber: "10", blockHash: hash(10) },
    });
    expect(result.recovery?.evidence.references).toEqual(original.references);
    expect(yielded).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(original)).toBe(text);
    expect(
      await recoverTransactionInput(JSON.stringify(result.recovery?.evidence), options()),
    ).toEqual(result);
  });
  it("accepts exactly the actual1MiB text boundary, but rejects larger text before JSON parsing", async () => {
    const text = JSON.stringify(proposal);
    const boundary = text + " ".repeat(MAX_JSON_BYTES - text.length);
    expect((await recoverTransactionInput(boundary, options())).proposal).toEqual(proposal);
    const parse = vi.spyOn(JSON, "parse");
    const oversized = recoverTransactionInput(boundary + " ", options());
    await expect(oversized).rejects.toThrow("1 MiB");
    expect(parse).not.toHaveBeenCalled();
  });
  it("refuses oversized character counts before allocating UTF8 bytes", async () => {
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const pending = recoverTransactionInput(" ".repeat(MAX_JSON_BYTES + 1), options());
    await expect(pending).rejects.toThrow("1 MiB");
    expect(encode).not.toHaveBeenCalled();
  });
  it("counts UTF8 bytes rather than UTF16 characters before JSON parsing", async () => {
    const text = JSON.stringify({
      schemaVersion: "safu.approval-evidence.v1",
      padding: "é".repeat(MAX_JSON_BYTES / 2),
    });
    expect(text.length).toBeLessThan(MAX_JSON_BYTES);
    const parse = vi.spyOn(JSON, "parse");
    const pending = recoverTransactionInput(text, options());
    await expect(pending).rejects.toThrow("1 MiB");
    expect(parse).not.toHaveBeenCalled();
  });
  it.each([
    "",
    "{",
    "null",
    "[]",
    "{}",
    JSON.stringify(signatures),
    JSON.stringify({ schemaVersion: "safu.approval-evidence.v2" }),
  ])("refuses malformed or unsupported format%#", async (text) => {
    await expect(recoverTransactionInput(text, options())).rejects.toBeInstanceOf(AppError);
  });
  it("does not fall back when a claimed format is invalid or includes both shapes", async () => {
    await Promise.all(
      [
        { ...proposal, safeTxHash: hash(999) },
        { ...proposal, ...evidence(), schemaVersion: "safu.proposal.v1" },
        { ...proposal, ...evidence(), schemaVersion: "safu.approval-evidence.v1" },
        { ...evidence(), schemaVersion: "safu.proposal.v1" },
      ].map(async (candidate) =>
        expect(
          recoverTransactionInput(JSON.stringify(candidate), options()),
        ).rejects.toBeInstanceOf(AppError),
      ),
    );
  });
  it("rejects forged envelope/claim/source contexts instead of returning a partial collection", async () => {
    const candidates = [evidence(), evidence(), evidence(), evidence(), evidence()];
    const [claimedHash, claimedOwner, wrongBlock, removed, forgedEnvelope] = candidates;
    if (!claimedHash || !claimedOwner || !wrongBlock || !removed || !forgedEnvelope)
      throw new Error("Missing fixtures");
    approvalLog(claimedHash).topics[2] = hash(999);
    approvalLog(claimedOwner).topics[3] = addressTopic(zeroAddress);
    const sourceBlock = wrongBlock.receipts[1]?.block;
    if (!sourceBlock) throw new Error("Missing block");
    sourceBlock.hash = hash(999);
    approvalLog(removed).removed = true;
    const first = forgedEnvelope.receipts[0]?.receipt.logs[0];
    if (!first) throw new Error("Missing original");
    first.topics[3] = hash(999);
    await Promise.all(
      candidates.map(async (candidate) =>
        expect(recoverTransactionInput(JSON.stringify(candidate), options())).rejects.toThrow(
          "combined approval evidence could not be recovered",
        ),
      ),
    );
  });
  it("rejects malformed, wrong-owner, high-s and duplicate-owner signatures", async () => {
    const first = signatures[0],
      second = signatures[1];
    if (!first || !second) throw new Error("Missing signatures");
    const order = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const high = order - BigInt(`0x${first.signature.slice(66, 130)}`);
    const highSignature: Hex = `0x${first.signature.slice(2, 66)}${high.toString(16).padStart(64, "0")}${first.signature.slice(130) === "1b" ? "1c" : "1b"}`;
    await Promise.all(
      [
        [{ ...first, signature: "0x" as const }, second],
        [{ owner: second.owner, signature: first.signature }, first],
        [{ ...first, signature: highSignature }, second],
        [first, first],
      ].map(async (records) =>
        expect(recoverTransactionInput(input(records), options())).rejects.toBeInstanceOf(AppError),
      ),
    );
  });
  it("suppresses untrusted source strings in errors", async () => {
    const candidate = evidence();
    approvalLog(candidate).data = `0x${"de".repeat(161)}`;
    const pending = recoverTransactionInput(
      JSON.stringify({ ...candidate, source: "https://PRIVATE.invalid/KEY\u001b[31m" }),
      options(),
    );
    await expect(pending).rejects.toThrow("combined approval evidence");
    await expect(pending).rejects.not.toThrow(/PRIVATE|KEY|31m/);
  });
  it("honors already-aborted work before text encoding or parsing", async () => {
    const controller = new AbortController();
    const reason = new Error("CANCELLED");
    controller.abort(reason);
    const parse = vi.spyOn(JSON, "parse");
    await expect(recoverTransactionInput(input(), { signal: controller.signal })).rejects.toBe(
      reason,
    );
    expect(parse).not.toHaveBeenCalled();
  });
  it("stops after the first yielded recovery when the caller cancels", async () => {
    const controller = new AbortController();
    const reason = new Error("CANCELLED");
    let yields = 0;
    await expect(
      recoverTransactionInput(input(), {
        signal: controller.signal,
        yield: async () => {
          yields++;
          controller.abort(reason);
        },
      }),
    ).rejects.toBe(reason);
    expect(yields).toBe(1);
  });
  it("honors a caller deadline while a default channel turn is pending", async () => {
    await import("@safu/core/approval-publication");
    const controller = new AbortController();
    const reason = new Error("CALLER DEADLINE");
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Timer and message ordering differs across event loops. Hold delivery, then
    // exercise a real deadline rather than assuming a zero-delay timer wins.
    const observed = observeChannels(() => {
      timer = setTimeout(() => controller.abort(reason), 10);
    }, true);
    try {
      await expect(recoverTransactionInput(input(), { signal: controller.signal })).rejects.toBe(
        reason,
      );
      expect(observed.stats).toEqual([
        { posts: 1, outstanding: 1, maximum: 1, firstCloses: 1, secondCloses: 1 },
      ]);
      expect(observed.channels[0]?.port1.onmessage).toBeNull();
    } finally {
      clearTimeout(timer);
    }
  });
  it("lets a separately posted event cancel recovery rather than draining only microtasks", async () => {
    await import("@safu/core/approval-publication");
    const checkpoint = new MessageChannel();
    const controller = new AbortController();
    const reason = new Error("POSTED EVENT CANCELLED");
    checkpoint.port1.onmessage = () => controller.abort(reason);
    checkpoint.port2.postMessage(null);
    try {
      await expect(recoverTransactionInput(input(), { signal: controller.signal })).rejects.toBe(
        reason,
      );
    } finally {
      checkpoint.port1.close();
      checkpoint.port2.close();
    }
  });
  it("uses one operation-local channel with at most one queued turn and closes both ports", async () => {
    const observed = observeChannels();
    const result = await recoverTransactionInput(input(), options());
    expect(result.recovery?.signatures).toHaveLength(2);
    expect(observed.make).toHaveBeenCalledOnce();
    expect(observed.stats).toEqual([
      { posts: 2, outstanding: 0, maximum: 1, firstCloses: 1, secondCloses: 1 },
    ]);
    expect(observed.channels[0]?.port1.onmessage).toBeNull();
  });
  it("creates no channel for ordinary, unsupported or injected-yield work", async () => {
    const observed = observeChannels();
    await recoverTransactionInput(JSON.stringify(proposal), options());
    await expect(recoverTransactionInput("{}", options())).rejects.toBeInstanceOf(AppError);
    const yieldNext = vi.fn(async () => {});
    await recoverTransactionInput(input(), { ...options(), yield: yieldNext });
    expect(yieldNext).toHaveBeenCalledTimes(2);
    expect(observed.make).not.toHaveBeenCalled();
  });
  it("closes a created channel when a later record is malformed", async () => {
    const observed = observeChannels();
    const packet = evidence();
    const later = packet.receipts[1]?.receipt.logs[1];
    if (!later) throw new Error("Missing second approval");
    later.data = "0x";
    await expect(recoverTransactionInput(JSON.stringify(packet), options())).rejects.toThrow(
      "combined approval evidence",
    );
    expect(observed.make).toHaveBeenCalledOnce();
    expect(observed.stats).toEqual([
      { posts: 1, outstanding: 0, maximum: 1, firstCloses: 1, secondCloses: 1 },
    ]);
  });
  it("closes both ports and releases a pending turn when cancelled just after posting", async () => {
    const controller = new AbortController();
    const reason = new Error("PENDING TURN CANCELLED");
    const observed = observeChannels(() => controller.abort(reason));
    await expect(recoverTransactionInput(input(), { signal: controller.signal })).rejects.toBe(
      reason,
    );
    expect(observed.make).toHaveBeenCalledOnce();
    expect(observed.stats[0]).toMatchObject({
      posts: 1,
      maximum: 1,
      firstCloses: 1,
      secondCloses: 1,
    });
    expect(observed.channels[0]?.port1.onmessage).toBeNull();
  });
  it("does not allocate ports when an evidence chunk fails to load and keeps the error private", async () => {
    const observed = observeChannels();
    vi.doMock("@safu/core/approval-publication", () => {
      throw new Error("PRIVATE_CHUNK_URL");
    });
    const pending = recoverTransactionInput(input(), options());
    await expect(pending).rejects.toThrow("combined approval evidence");
    await expect(pending).rejects.not.toThrow("PRIVATE_CHUNK_URL");
    expect(observed.make).not.toHaveBeenCalled();
  });
  it("handles the full256-owner32-receipt selected-log domain without network", async () => {
    const records = await Promise.all(
      Array.from({ length: 256 }, async (_, index) => {
        const account = privateKeyToAccount(numberToHex(index + 1, { size: 32 }));
        return {
          owner: account.address,
          signature: await account.signTypedData(safeTypedData(proposal)),
        };
      }),
    );
    let yields = 0;
    const result = await recoverTransactionInput(input(records), {
      ...options(),
      yield: async () => {
        yields++;
      },
    });
    expect(result.recovery?.signatures).toHaveLength(256);
    expect(result.recovery?.evidence.receipts).toHaveLength(33);
    expect(yields).toBe(256);
    expect(result.recovery?.signatures).toEqual(
      [...records].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)),
    );
    const excess = evidence([
      ...records,
      records[0] ?? records[1] ?? { owner: alice.address, signature: "0x" },
    ]);
    await expect(recoverTransactionInput(JSON.stringify(excess), options())).rejects.toThrow(
      "combined approval evidence",
    );
  });
});
