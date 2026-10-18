import { afterEach, describe, expect, it, vi } from "vitest";
import { createProposal, safeTypedData } from "@safu/core";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { api } from "../src/api.js";
import {
  parseRetainedTransaction,
  recoverRetainedTransaction,
} from "../src/retained-import-client.js";

const safe = "0x1111111111111111111111111111111111111111";
const owner = privateKeyToAccount(numberToHex(1, { size: 32 }));
const other = privateKeyToAccount(numberToHex(2, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: other.address,
    value: "123",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const signature = await owner.signTypedData(safeTypedData(proposal));
const now = Date.parse("2026-10-17T12:00:00Z");
function fixture() {
  const observation = {
    captureId: "11111111-1111-4111-8111-111111111111",
    captureState: "complete" as const,
    expiresAt: "2026-10-18T12:00:00Z",
    kind: "pending",
    offset: 0,
    retrievedAt: "2026-10-17T11:00:00Z",
    hasMore: false,
    record: {
      proposal: proposal.safeTxHash,
      approvalCandidates: [{ owner: owner.address, signature }],
      examinedApprovals: 1,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: false,
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    },
  };
  return {
    schemaVersion: "safu.retained-transaction.v1",
    scope: { chainId: 31337, safe },
    proposal: structuredClone(proposal),
    offset: 0,
    observations: [observation],
    nextOffset: null,
  };
}
const selection = { chainId: 31337, safe, hash: proposal.safeTxHash };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("retained exact transaction consumer", () => {
  it("keeps full canonical bytes and separate, contradictory source observations", async () => {
    const input = fixture();
    const history = structuredClone(input.observations[0]);
    if (!history) throw new Error("fixture");
    history.captureId = "22222222-2222-4222-8222-222222222222";
    history.kind = "history";
    history.record.source.isExecuted = true;
    input.observations.push(history);
    const evidence = parseRetainedTransaction(input, selection, now);
    expect(evidence.proposal).toEqual(proposal);
    expect(evidence.observations.map((entry) => entry.record.source.isExecuted)).toEqual([
      false,
      true,
    ]);
    expect(
      evidence.observations.map(({ captureState, hasMore }) => ({ captureState, hasMore })),
    ).toEqual([
      { captureState: "complete", hasMore: false },
      { captureState: "complete", hasMore: false },
    ]);
    const recovered = await recoverRetainedTransaction(evidence, new AbortController().signal, now);
    expect(recovered.signatures).toEqual([{ owner: owner.address, signature }]);
    expect(recovered.proposal).toEqual(proposal);
    expect(recovered).not.toHaveProperty("nonceMatches");
  });
  it.each([
    "chain",
    "safe",
    "hash",
    "fields",
    "offset",
    "expired",
    "duplicate",
    "unknown",
    "cursor",
    "empty",
    "oversize",
    "capture-state",
    "coverage",
  ])("refuses %s evidence", (kind) => {
    const input = fixture();
    let expected = selection;
    const observation = input.observations[0];
    if (!observation) throw new Error("fixture");
    if (kind === "chain") expected = { ...selection, chainId: 1 };
    if (kind === "safe") expected = { ...selection, safe: other.address };
    if (kind === "hash") expected = { ...selection, hash: numberToHex(9, { size: 32 }) };
    if (kind === "fields") input.proposal.transaction.value = "124";
    if (kind === "offset") input.offset = 2;
    if (kind === "expired") observation.expiresAt = "2026-10-17T12:00:00Z";
    if (kind === "duplicate") input.observations.push(structuredClone(observation));
    if (kind === "unknown") Object.assign(input, { trusted: true });
    if (kind === "cursor") Object.assign(input, { nextOffset: 4 });
    if (kind === "empty") input.observations = [];
    if (kind === "oversize")
      input.observations.push(structuredClone(observation), structuredClone(observation));
    if (kind === "capture-state") Object.assign(observation, { captureState: "unknown" });
    if (kind === "coverage") Object.assign(observation, { hasMore: "true" });
    expect(() => parseRetainedTransaction(input, expected, now)).toThrow();
  });
  it("accepts the server's seven-day capture when the browser clock is a minute behind", () => {
    const input = fixture();
    const observation = input.observations[0];
    if (!observation) throw new Error("fixture");
    observation.retrievedAt = new Date(now).toISOString();
    observation.expiresAt = new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString();
    expect(parseRetainedTransaction(input, selection, now - 60_000).proposal).toEqual(proposal);
  });
  it("accepts explicit bounded partial cursors but never fetches or merges further observations", () => {
    const input = fixture();
    const next = structuredClone(input.observations[0]);
    if (!next) throw new Error("fixture");
    next.captureId = "22222222-2222-4222-8222-222222222222";
    input.observations.push(next);
    const evidence = parseRetainedTransaction({ ...input, nextOffset: 2 }, selection, now);
    expect(evidence.nextOffset).toBe(2);
    expect(() =>
      parseRetainedTransaction({ ...input, offset: 39 }, { ...selection, offset: 39 }, now),
    ).toThrow();
  });
  it("recovers signatures locally and drops a claimed owner that did not sign those bytes", async () => {
    const input = fixture();
    const observation = input.observations[0];
    if (!observation) throw new Error("fixture");
    observation.record.approvalCandidates.push({ owner: other.address, signature });
    observation.record.examinedApprovals++;
    const recovered = await recoverRetainedTransaction(
      parseRetainedTransaction(input, selection, now),
      new AbortController().signal,
      now,
    );
    expect(recovered.signatures).toHaveLength(1);
    expect(recovered.invalidApprovals).toBe(1);
    const control = new AbortController();
    control.abort();
    await expect(
      recoverRetainedTransaction(
        parseRetainedTransaction(input, selection, now),
        control.signal,
        now,
      ),
    ).rejects.toThrow();
  });
  it("uses capability discovery and a single scoped bounded GET; rejects invalid bytes and missing capability", async () => {
    vi.useFakeTimers({ now });
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ chains: [] }));
    vi.stubGlobal("fetch", fetcher);
    const signal = new AbortController().signal;
    await api.chains(signal);
    expect(api.retainedImportsAvailable()).toBe(false);
    await expect(api.retainedTransaction(selection, signal)).rejects.toThrow("unavailable");
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(
      Response.json({ chains: [] }, { headers: { "X-Safu-Retained-Imports": "1" } }),
    );
    await api.chains(signal);
    fetcher.mockResolvedValueOnce(Response.json(fixture()));
    expect(await api.retainedTransaction(selection, signal)).toEqual(
      parseRetainedTransaction(fixture(), selection, now),
    );
    const call = fetcher.mock.calls[2];
    expect(call?.[0]).toBe(
      `/api/retained-imports/transactions/${proposal.safeTxHash}?chainId=31337&safe=${safe}&offset=0`,
    );
    expect(call?.[1]?.method).toBeUndefined();
    expect(call?.[1]?.signal).toBe(signal);
    const corrupted = fixture();
    corrupted.proposal.transaction.value = "999";
    fetcher.mockResolvedValueOnce(Response.json(corrupted));
    await expect(api.retainedTransaction(selection, signal)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
});
