import { describe, expect, it } from "vitest";
import { createProposal, encodeProposalEnvelope, safeTypedData } from "@safu/core";
import type { PublisherDeployment } from "@safu/core/publication-coordination";
import { keccak256, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { findPublishedTransaction, parsePublicationRecord } from "../src/publication-discovery.js";
const hash: Hex = `0x${"ab".repeat(32)}`;
const safe: Hex = "0x2222222222222222222222222222222222222222";
const deployment: PublisherDeployment = {
  schemaVersion: "safu.publishers.v1",
  chainId: 31337,
  proposalPublisher: {
    address: "0x3333333333333333333333333333333333333333",
    runtimeHash: hash,
    deploymentBlock: "1",
    deploymentBlockHash: hash,
  },
  approvalPublisher: {
    address: "0x4444444444444444444444444444444444444444",
    runtimeHash: hash,
    deploymentBlock: "2",
    deploymentBlockHash: hash,
  },
  policy: { confirmations: 1, maxBlocksPerJob: 20 },
};
function proposal(value: string) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: "0x1111111111111111111111111111111111111111",
      value,
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "4",
    },
  });
}
function publication(value: string) {
  const canonical = proposal(value);
  return {
    proposal: canonical,
    envelopeHash: keccak256(encodeProposalEnvelope(canonical)),
    reference: {
      chainId: 31337,
      publisher: deployment.proposalPublisher.address,
      transactionHash: hash,
      logIndex: 0,
    },
    inclusion: { blockNumber: "5", blockHash: hash },
    status: "consistent-evidence" as const,
  };
}
describe("untrusted publication record normalization", () => {
  function record() {
    const entry = publication("1");
    return {
      proposal: entry.proposal,
      proposalReference: entry.reference,
      approvals: [],
      envelopeHash: entry.envelopeHash,
    };
  }
  it("resolves only the exact chain/Safe/hash without merging competing same-nonce proposals", () => {
    const first = record();
    const second = { ...record(), proposal: proposal("2") };
    expect(first.proposal.transaction.nonce).toBe(second.proposal.transaction.nonce);
    const scope = { chainId: 31337, safe, safeTxHash: second.proposal.safeTxHash };
    expect(findPublishedTransaction([first, second], scope)).toBe(second);
    expect(findPublishedTransaction([first, second], { ...scope, chainId: 1 })).toBeUndefined();
    expect(
      findPublishedTransaction([first, second], {
        ...scope,
        safe: deployment.approvalPublisher.address,
      }),
    ).toBeUndefined();
  });
  it("binds canonical payload, envelope and configured publisher", async () => {
    const value = record();
    expect(await parsePublicationRecord(value, deployment, new AbortController().signal)).toEqual(
      value,
    );
    await expect(
      parsePublicationRecord(
        { ...value, envelopeHash: `0x${"cd".repeat(32)}` },
        deployment,
        new AbortController().signal,
      ),
    ).rejects.toThrow("canonical envelope");
    await expect(
      parsePublicationRecord(
        {
          ...value,
          proposalReference: {
            ...value.proposalReference,
            publisher: deployment.approvalPublisher.address,
          },
        },
        deployment,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
  });
  it("validates historical signatures without treating a valid signature as current owner membership", async () => {
    // Public synthetic development key only.
    const owner = privateKeyToAccount(`0x${"11".repeat(32)}`);
    const value = record();
    const signature = {
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(value.proposal)),
    };
    const input = { ...value, signatures: [signature] };
    expect(
      (await parsePublicationRecord(input, deployment, new AbortController().signal)).signatures,
    ).toEqual([signature]);
    await expect(
      parsePublicationRecord(
        { ...input, signatures: [signature, signature] },
        deployment,
        new AbortController().signal,
      ),
    ).rejects.toThrow("duplicate owners");
    await expect(
      parsePublicationRecord(
        {
          ...input,
          proposal: proposal("2"),
          envelopeHash: keccak256(encodeProposalEnvelope(proposal("2"))),
        },
        deployment,
        new AbortController().signal,
      ),
    ).rejects.toThrow("Signature does not match");
  });
  it("refuses oversized records before optional cryptography", async () => {
    await expect(
      parsePublicationRecord(
        { ...record(), evidence: "x".repeat(1024 * 1024) },
        deployment,
        new AbortController().signal,
      ),
    ).rejects.toThrow("1 MiB");
  });
});
