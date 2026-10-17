import { describe, expect, it } from "vitest";
import { zeroAddress } from "viem";
import { createProposal } from "../src/index.js";
import {
  publicationJobScopeSchema,
  publicationJobResponseSchema,
  publicationJobHandleSchema,
} from "../src/publication-jobs.js";

const hash = `0x${"11".repeat(32)}`;
const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: publisher,
    value: "1",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "0",
  },
});
const reference = { chainId: 31337, publisher, transactionHash: hash, logIndex: 0 };
const handle = {
  schemaVersion: "safu.publication-job.v1",
  jobId: "00000000-0000-4000-8000-000000000001",
  scope: { chainId: 31337, safe },
  expiresAt: "2026-10-17T01:00:00.000Z",
};
const record = {
  proposal,
  proposalReference: reference,
  approvals: [],
  inclusion: { blockNumber: "4", blockHash: hash },
  envelopeHash: hash,
  evidenceHash: hash,
  status: "retained-candidate",
};
const response = {
  ...handle,
  state: "complete",
  coverage: {
    status: "rpc-reported-range",
    fromBlock: "1",
    toBlock: "10",
    nextFromBlock: "11",
    anchor: { blockNumber: "10", blockHash: hash },
    complete: true,
  },
  offset: 0,
  nextOffset: null,
  records: [record],
};

describe("publication job boundaries", () => {
  it("accepts portable full references without implying current authority", () => {
    expect(publicationJobHandleSchema.parse(handle)).toEqual(handle);
    expect(publicationJobResponseSchema.parse(response)).toEqual(response);
    expect(
      publicationJobScopeSchema.parse({
        ...handle.scope,
        fromBlock: "20",
        proposal: { transactionHash: hash, logIndex: 0 },
      }),
    ).toMatchObject({ fromBlock: "20" });
  });
  it.each(["-1", "01", "NaN", "9".repeat(1000)])(
    "refuses malformed range %s without unsafe numeric coercion",
    (fromBlock) => {
      expect(publicationJobScopeSchema.safeParse({ ...handle.scope, fromBlock }).success).toBe(
        false,
      );
      expect(
        publicationJobResponseSchema.safeParse({
          ...response,
          coverage: { ...response.coverage, fromBlock },
        }).success,
      ).toBe(false);
    },
  );
  it("refuses false complete coverage and cross-context records", () => {
    for (const patch of [
      { coverage: { ...response.coverage, nextFromBlock: "1" } },
      { coverage: { ...response.coverage, anchor: { blockNumber: "9", blockHash: hash } } },
      { coverage: { ...response.coverage, complete: false } },
      { coverage: { ...response.coverage, fromBlock: "20" } },
      { records: [{ ...record, proposalReference: { ...reference, chainId: 1 } }] },
      { records: [{ ...record, approvals: [{ ...reference, chainId: 1 }] }] },
      {
        scope: {
          ...handle.scope,
          proposal: { transactionHash: `0x${"22".repeat(32)}`, logIndex: 0 },
        },
      },
      { records: [record, record, record] },
      { offset: 65 },
      { trusted: true },
    ])
      expect(publicationJobResponseSchema.safeParse({ ...response, ...patch }).success).toBe(false);
  });
  it("rejects caller infrastructure and unsupported handle metadata", () => {
    expect(
      publicationJobScopeSchema.safeParse({ ...handle.scope, publisher, rpcUrl: "http://evil/" })
        .success,
    ).toBe(false);
    expect(publicationJobHandleSchema.safeParse({ ...handle, privateKey: "unused" }).success).toBe(
      false,
    );
  });
});
