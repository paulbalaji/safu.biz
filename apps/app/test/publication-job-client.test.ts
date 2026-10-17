import { afterEach, describe, expect, it, vi } from "vitest";
import { keccak256, numberToHex, zeroAddress } from "viem";
import { createProposal, encodeProposalEnvelope } from "@safu/core";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";
import {
  publicationJobHandleSchema,
  publicationJobResponseSchema,
  type PublicationJobResponse,
} from "@safu/core/publication-jobs";
import type { PublishedActivityResult } from "../src/components/PublishedActivity.js";
import { api, AppError } from "../src/api.js";
import { readPublicationJob } from "../src/publication-job-client.js";

const hash = (value: number) => numberToHex(value, { size: 32 });
const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const approvalPublisher = "0x3333333333333333333333333333333333333333";
const configured = publisherDeploymentSchema.parse({
  schemaVersion: "safu.publishers.v1",
  chainId: 31337,
  proposalPublisher: {
    address: publisher,
    runtimeHash: hash(100),
    deploymentBlock: "1",
    deploymentBlockHash: hash(1),
  },
  approvalPublisher: {
    address: approvalPublisher,
    runtimeHash: hash(101),
    deploymentBlock: "2",
    deploymentBlockHash: hash(2),
  },
  policy: { confirmations: 2, maxBlocksPerJob: 100 },
});
const handle = publicationJobHandleSchema.parse({
  schemaVersion: "safu.publication-job.v1",
  jobId: "00000000-0000-4000-8000-000000000001",
  scope: { chainId: 31337, safe },
  expiresAt: "2026-10-17T01:00:00.000Z",
});
function record(nonce: number) {
  const proposal = createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: publisher,
      value: "7",
      data: "0x010203",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: String(nonce),
    },
  });
  return {
    proposal,
    proposalReference: {
      chainId: 31337,
      publisher,
      transactionHash: hash(nonce + 10),
      logIndex: 0,
    },
    approvals: [],
    inclusion: { blockNumber: "4", blockHash: hash(4) },
    envelopeHash: keccak256(encodeProposalEnvelope(proposal)),
    evidenceHash: hash(nonce + 100),
    status: "retained-candidate" as const,
  };
}
function page(
  records: ReturnType<typeof record>[],
  patch: Partial<PublicationJobResponse> = {},
): PublicationJobResponse {
  return publicationJobResponseSchema.parse({
    ...handle,
    state: "complete",
    coverage: {
      status: "rpc-reported-range",
      fromBlock: "1",
      toBlock: "20",
      nextFromBlock: "21",
      anchor: { blockNumber: "20", blockHash: hash(20) },
      complete: true,
    },
    offset: 0,
    nextOffset: null,
    records,
    ...patch,
  });
}
const running = (records: ReturnType<typeof record>[]) =>
  page(records, {
    state: "running",
    coverage: {
      status: "rpc-reported-range",
      fromBlock: "1",
      toBlock: "20",
      nextFromBlock: "11",
      anchor: { blockNumber: "10", blockHash: hash(10) },
      complete: false,
    },
  });
const reorg = () =>
  page([], {
    state: "reorg",
    reason: "reorg",
    coverage: {
      status: "rpc-reported-range",
      fromBlock: "1",
      toBlock: "20",
      nextFromBlock: "1",
      complete: false,
    },
  });
function fixture() {
  const start = vi.spyOn(api, "publicationStart").mockResolvedValue(handle);
  const read = vi.spyOn(api, "publicationPage");
  const wait = vi.fn(async (_signal: AbortSignal) => {});
  const updates: PublishedActivityResult[] = [];
  const control = new AbortController();
  const run = () =>
    readPublicationJob(handle.scope, configured, control.signal, {
      wait,
      onUpdate: (value) => updates.push(value),
    });
  return { start, read, wait, updates, control, run };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("finite publication snapshot client", () => {
  it("accepts the backend's bounded recent window when no explicit start was requested", async () => {
    const f = fixture();
    f.read.mockResolvedValueOnce(
      page([], {
        coverage: {
          status: "rpc-reported-range",
          fromBlock: "2021",
          toBlock: "2120",
          nextFromBlock: "2121",
          anchor: { blockNumber: "2120", blockHash: hash(2120) },
          complete: true,
        },
      }),
    );
    expect((await f.run()).coverage.fromBlock).toBe("2021");
  });
  it("refuses a recent window that moves during the same job", async () => {
    const f = fixture();
    f.read.mockResolvedValueOnce(running([])).mockResolvedValueOnce(
      page([], {
        coverage: {
          status: "rpc-reported-range",
          fromBlock: "2",
          toBlock: "21",
          nextFromBlock: "22",
          anchor: { blockNumber: "21", blockHash: hash(21) },
          complete: true,
        },
      }),
    );
    await expect(f.run()).rejects.toThrow(/range/);
    expect(f.updates).toHaveLength(1);
  });
  it.each([
    { fromBlock: "0", toBlock: "20" },
    { fromBlock: "1", toBlock: "101" },
  ])("refuses a window outside the deployment or configured budget: %j", async (range) => {
    const f = fixture();
    f.read.mockResolvedValueOnce(
      page([], {
        coverage: {
          status: "rpc-reported-range",
          ...range,
          nextFromBlock: String(BigInt(range.toBlock) + 1n),
          anchor: { blockNumber: range.toBlock, blockHash: hash(Number(range.toBlock)) },
          complete: true,
        },
      }),
    );
    await expect(f.run()).rejects.toThrow(/range/);
    expect(f.updates).toHaveLength(0);
  });
  it("requires an explicit fromBlock exactly even when a different window is otherwise valid", async () => {
    const f = fixture();
    const explicit = { ...handle, scope: { ...handle.scope, fromBlock: "2" } };
    f.start.mockResolvedValueOnce(explicit);
    f.read.mockResolvedValueOnce({ ...page([]), ...explicit });
    await expect(
      readPublicationJob(explicit.scope, configured, f.control.signal, { wait: f.wait }),
    ).rejects.toThrow(/range/);
    expect(f.updates).toHaveLength(0);
  });
  it("retries throttled later pages and returns all three canonical records", async () => {
    const f = fixture();
    f.read
      .mockResolvedValueOnce(page([record(1), record(2)], { nextOffset: 2 }))
      .mockRejectedValueOnce(new AppError("Source is paced", "source_unavailable"))
      .mockResolvedValueOnce(page([record(3)], { offset: 2 }));
    const result = await f.run();
    expect(result.records.map((entry) => entry.proposal.transaction.nonce)).toEqual([
      "1",
      "2",
      "3",
    ]);
    expect(f.read.mock.calls.map((call) => call[1])).toEqual([0, 2, 2]);
    expect(f.wait).toHaveBeenCalledTimes(1);
    expect(f.updates).toHaveLength(1);
  });
  it("replaces the whole running snapshot when reset and replay happen between polls", async () => {
    const f = fixture();
    f.read.mockResolvedValueOnce(running([record(1)])).mockResolvedValueOnce(page([record(2)]));
    const result = await f.run();
    expect(
      f.updates.map((update) => update.records.map((entry) => entry.proposal.transaction.nonce)),
    ).toEqual([["1"], ["2"]]);
    expect(result.records).toHaveLength(1);
    expect(result.records[0]?.proposal.transaction.nonce).toBe("2");
  });
  it("handles a later-page reorg before comparing its reset offset and coverage", async () => {
    const f = fixture();
    f.read
      .mockResolvedValueOnce(page([record(1), record(2)], { nextOffset: 2 }))
      .mockResolvedValueOnce(reorg())
      .mockResolvedValueOnce(page([record(3)]));
    const result = await f.run();
    expect(f.updates[0]).toMatchObject({ state: "reorg", records: [] });
    expect(result.records.map((entry) => entry.proposal.transaction.nonce)).toEqual(["3"]);
  });
  it("restarts a changing later-page anchor without exposing a mixed complete snapshot", async () => {
    const f = fixture();
    const original = page([record(1), record(2)], { nextOffset: 2 });
    const changed = { ...original.coverage, anchor: { blockNumber: "20", blockHash: hash(999) } };
    f.read
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(page([record(3)], { offset: 2, coverage: changed }))
      .mockResolvedValueOnce(page([record(4)], { coverage: changed }));
    const result = await f.run();
    expect(f.updates).toHaveLength(1);
    expect(result.records.map((entry) => entry.proposal.transaction.nonce)).toEqual(["4"]);
    expect(f.wait).toHaveBeenCalledTimes(1);
  });
  it("clears the previous observed records on an explicit reorg read error", async () => {
    const f = fixture();
    f.read
      .mockResolvedValueOnce(running([record(1)]))
      .mockRejectedValueOnce(new AppError("Source changed", "reorg"))
      .mockResolvedValueOnce(page([record(2)]));
    await f.run();
    expect(f.updates.map((update) => [update.state, update.records.length])).toEqual([
      ["running", 1],
      ["reorg", 0],
      ["complete", 1],
    ]);
  });
  it("does not exhaust its request budget paginating a changing background job", async () => {
    const f = fixture();
    f.read
      .mockResolvedValueOnce({ ...running([record(1), record(2)]), nextOffset: 2 })
      .mockResolvedValueOnce(page([record(1), record(2)], { nextOffset: 2 }))
      .mockResolvedValueOnce(page([record(3)], { offset: 2 }));
    const result = await f.run();
    expect(f.read.mock.calls.map((call) => call[1])).toEqual([0, 0, 2]);
    expect(f.updates[0]?.state).toBe("running");
    expect(result.records).toHaveLength(3);
  });
  it.each(["busy", "rate_limited", "interrupted"])(
    "retries %s on starts and reads within one budget",
    async (code) => {
      const f = fixture();
      f.start.mockRejectedValueOnce(new AppError("Busy", code)).mockResolvedValueOnce(handle);
      f.read
        .mockRejectedValueOnce(new AppError("Busy", code))
        .mockResolvedValueOnce(page([record(1)]));
      expect((await f.run()).state).toBe("complete");
      expect(f.wait).toHaveBeenCalledTimes(2);
    },
  );
  it.each([
    { jobId: "00000000-0000-4000-8000-000000000002" },
    { scope: { ...handle.scope, safe: approvalPublisher }, records: [] },
    { scope: { ...handle.scope, fromBlock: "2" } },
    { expiresAt: "2026-10-17T02:00:00.000Z" },
    { nextOffset: 0 },
    { nextOffset: 1 },
    { offset: 1 },
  ])("rejects inconsistent identity or pagination %j", async (patch) => {
    const f = fixture();
    f.read.mockResolvedValueOnce(
      publicationJobResponseSchema.parse({ ...page([record(1), record(2)]), ...patch }),
    );
    await expect(f.run()).rejects.toThrow();
    expect(f.updates).toHaveLength(0);
  });
  it("rejects a handle with a caller's requested fromBlock silently changed", async () => {
    const f = fixture();
    await expect(
      readPublicationJob({ ...handle.scope, fromBlock: "5" }, configured, f.control.signal, {
        wait: f.wait,
      }),
    ).rejects.toThrow(/scope/);
    expect(f.read).not.toHaveBeenCalled();
  });
  it("cancellation interrupts a held page without future requests or updates", async () => {
    const f = fixture();
    let entered = () => {};
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.read.mockImplementation(async () => {
      entered();
      return new Promise(() => {});
    });
    const result = f.run();
    await ready;
    f.control.abort(new Error("cancelled context"));
    await expect(result).rejects.toThrow(/cancelled context/);
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.updates).toHaveLength(0);
  });
  it("bounds retry churn to 150 total requests even when waits finish immediately", async () => {
    const f = fixture();
    f.read.mockRejectedValue(new AppError("Busy", "busy"));
    await expect(f.run()).rejects.toThrow(/still running/);
    expect(f.start.mock.calls.length + f.read.mock.calls.length).toBe(150);
    expect(f.updates).toHaveLength(0);
  });
  it("enforces a five-minute wall deadline while an individual page ignores cancellation", async () => {
    const f = fixture();
    let entered = () => {};
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    f.read.mockImplementation(async () => {
      entered();
      return new Promise(() => {});
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = f.run();
    const failure = expect(result).rejects.toThrow(/still running/);
    await ready;
    await vi.advanceTimersByTimeAsync(300_000);
    await failure;
    expect(f.read).toHaveBeenCalledTimes(1);
    expect(f.updates).toHaveLength(0);
  });
});
