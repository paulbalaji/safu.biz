import { afterEach, describe, expect, it, vi } from "vitest";
import { keccak256, toHex, zeroAddress } from "viem";
import { createProposal, encodeProposalPublication } from "@safu/core";
import { api, AppError } from "../src/api.js";
import {
  readPublicationReceipt,
  PUBLICATION_RECEIPT_POLL_MS,
  PUBLICATION_RECEIPT_DEADLINE_MS,
} from "../src/publication-receipt-client.js";

const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const payer = "0x3333333333333333333333333333333333333333";
const transactionHash = toHex(10n, { size: 32 });
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: payer,
    value: "7",
    data: "0x1234",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
const input: Parameters<typeof api.publicationReceipt>[0] = {
  kind: "proposal",
  proposal,
  payer,
  transactionHash,
  calldataHash: keccak256(encodeProposalPublication(proposal)),
};
type Receipt = Awaited<ReturnType<typeof api.publicationReceipt>>;
const included: Receipt = {
  status: "included",
  kind: "proposal",
  proposalHash: proposal.safeTxHash,
  blockNumber: "10",
  blockHash: toHex(11n, { size: 32 }),
  reference: { chainId: 31337, publisher, transactionHash, logIndex: 0 },
};
const pending: Receipt = { status: "pending" };
const unconfirmed: Receipt = { ...included, status: "included-not-confirmed" };

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("finite publication receipt checking", () => {
  it("continues429, pending and unconfirmed reads to included within one charged budget", async () => {
    const request = vi
      .spyOn(api, "publicationReceipt")
      .mockRejectedValueOnce(new AppError("Busy", "rate_limited"))
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(unconfirmed)
      .mockResolvedValueOnce(included);
    const wait = vi.fn(async (_signal: AbortSignal, _milliseconds: number) => {});
    const budget = { remaining: 30 };
    expect(
      await readPublicationReceipt(input, new AbortController().signal, { budget, wait }),
    ).toEqual(included);
    expect(request).toHaveBeenCalledTimes(4);
    expect(wait).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls.every(([, milliseconds]) => milliseconds === 5000)).toBe(true);
    expect(request.mock.calls.every(([requestInput]) => requestInput === input)).toBe(true);
    expect(budget.remaining).toBe(26);
  });
  it.each([
    "busy",
    "rate_limited",
    "source_unavailable",
    "interrupted",
    "rpc_timeout",
    "network_unavailable",
  ])("retries only named transient refusal %s", async (code) => {
    const request = vi
      .spyOn(api, "publicationReceipt")
      .mockRejectedValueOnce(new AppError("Transient", code))
      .mockResolvedValueOnce(included);
    const wait = vi.fn(async () => {});
    const budget = { remaining: 30 };
    expect(
      await readPublicationReceipt(input, new AbortController().signal, { budget, wait }),
    ).toEqual(included);
    expect(request).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(budget.remaining).toBe(28);
  });
  it.each([
    new AppError("Wrong context", "invalid_publication_request"),
    new Error("Unknown failure"),
  ])("does not retry a permanent or unclassified failure", async (failure) => {
    const request = vi.spyOn(api, "publicationReceipt").mockRejectedValue(failure);
    const wait = vi.fn(async () => {});
    const budget = { remaining: 30 };
    await expect(
      readPublicationReceipt(input, new AbortController().signal, { budget, wait }),
    ).rejects.toBe(failure);
    expect(request).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(budget.remaining).toBe(29);
  });
  it("returns a checked revert without waiting or making another request", async () => {
    const reverted: Receipt = {
      status: "reverted",
      kind: "proposal",
      proposalHash: proposal.safeTxHash,
      transactionHash,
      blockNumber: "10",
      blockHash: included.blockHash,
    };
    const request = vi.spyOn(api, "publicationReceipt").mockResolvedValue(reverted);
    const wait = vi.fn(async () => {});
    expect(
      await readPublicationReceipt(input, new AbortController().signal, {
        budget: { remaining: 30 },
        wait,
      }),
    ).toEqual(reverted);
    expect(request).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });
  it.each([
    included,
    {
      status: "reverted",
      kind: "proposal",
      proposalHash: proposal.safeTxHash,
      transactionHash,
      blockNumber: "10",
      blockHash: included.blockHash,
    },
  ] satisfies Receipt[])(
    "leaves the completed %s API signal active while cleaning timers and parent listeners",
    async (terminal) => {
      vi.useFakeTimers();
      const request = vi.spyOn(api, "publicationReceipt").mockResolvedValue(terminal);
      const controller = new AbortController();
      expect(
        await readPublicationReceipt(input, controller.signal, { budget: { remaining: 30 } }),
      ).toEqual(terminal);
      const observed = request.mock.calls[0]?.[1];
      expect(observed?.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      controller.abort();
      expect(observed?.aborted).toBe(false);
    },
  );
  it("does not reset the shared attempt budget when the caller starts another read", async () => {
    const request = vi.spyOn(api, "publicationReceipt").mockResolvedValue(pending);
    const wait = vi.fn(async () => {});
    const budget = { remaining: 2 };
    await expect(
      readPublicationReceipt(input, new AbortController().signal, { budget, wait }),
    ).rejects.toMatchObject({ code: "publication_receipt_budget_exhausted" });
    expect(budget.remaining).toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
    await expect(
      readPublicationReceipt(input, new AbortController().signal, { budget, wait }),
    ).rejects.toMatchObject({ code: "publication_receipt_budget_exhausted" });
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("waits exactly five seconds by default before the next read", async () => {
    vi.useFakeTimers();
    const request = vi
      .spyOn(api, "publicationReceipt")
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(included);
    const result = readPublicationReceipt(input, new AbortController().signal, {
      budget: { remaining: 30 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PUBLICATION_RECEIPT_POLL_MS - 1);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(included);
    expect(request).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("refuses cancellation before making any request", async () => {
    const request = vi.spyOn(api, "publicationReceipt");
    const controller = new AbortController();
    controller.abort();
    const budget = { remaining: 30 };
    await expect(readPublicationReceipt(input, controller.signal, { budget })).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    expect(budget.remaining).toBe(30);
  });
  it("cancels a held API even when it ignores AbortSignal and never queues a late retry", async () => {
    let release: ((value: Receipt) => void) | undefined;
    const request = vi.spyOn(api, "publicationReceipt").mockImplementation(
      () =>
        new Promise<Receipt>((resolve) => {
          release = resolve;
        }),
    );
    const wait = vi.fn(async () => {});
    const controller = new AbortController();
    const budget = { remaining: 30 };
    const result = readPublicationReceipt(input, controller.signal, { budget, wait });
    const refused = expect(result).rejects.toMatchObject({ code: "publication_receipt_cancelled" });
    controller.abort();
    await refused;
    expect(request.mock.calls[0]?.[1].aborted).toBe(true);
    release?.(pending);
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(budget.remaining).toBe(29);
  });
  it("cancels a held custom wait even when it ignores AbortSignal", async () => {
    let release: (() => void) | undefined;
    const request = vi.spyOn(api, "publicationReceipt").mockResolvedValue(pending);
    const wait = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const controller = new AbortController();
    const result = readPublicationReceipt(input, controller.signal, {
      budget: { remaining: 30 },
      wait,
    });
    const refused = expect(result).rejects.toMatchObject({ code: "publication_receipt_cancelled" });
    await Promise.resolve();
    expect(wait).toHaveBeenCalledTimes(1);
    controller.abort();
    await refused;
    release?.();
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("cancels the default queued delay and removes both timers without another read", async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(api, "publicationReceipt").mockResolvedValue(pending);
    const controller = new AbortController();
    const result = readPublicationReceipt(input, controller.signal, { budget: { remaining: 30 } });
    const refused = expect(result).rejects.toMatchObject({ code: "publication_receipt_cancelled" });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(2);
    controller.abort();
    await refused;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(PUBLICATION_RECEIPT_POLL_MS);
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("enforces the total five-minute deadline on an uncooperative held API", async () => {
    vi.useFakeTimers();
    const request = vi
      .spyOn(api, "publicationReceipt")
      .mockImplementation(() => new Promise<never>(() => {}));
    const result = readPublicationReceipt(input, new AbortController().signal, {
      budget: { remaining: 30 },
    });
    const refused = expect(result).rejects.toMatchObject({ code: "publication_receipt_timeout" });
    await vi.advanceTimersByTimeAsync(PUBLICATION_RECEIPT_DEADLINE_MS);
    await refused;
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[1].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
