import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, keccak256, toHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createProposal, encodeProposalEnvelope, proposalPublisherAbi } from "@safu/core";
import {
  recoverPublishedEoaSignatures,
  eoaSignaturePublisherAbi,
} from "@safu/core/approval-publication";
import { serializeProposalPublicationEvidence } from "@safu/core/publication-coordination";
import { validatePublicationRetention } from "../src/publication-retention.js";

const safe = "0x1111111111111111111111111111111111111111";
const publisher = "0x2222222222222222222222222222222222222222";
const signaturePublisher = "0x3333333333333333333333333333333333333333";
const transactionHash = toHex(10n, { size: 32 });
const blockHash = toHex(11n, { size: 32 });
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: publisher,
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
const reference = { chainId: 31337, publisher, transactionHash, logIndex: 0 };
const selected = { proposal: { transactionHash, logIndex: 0 }, approvals: [] };

function portable(proposalInput = proposal) {
  const envelope = encodeProposalEnvelope(proposalInput);
  return serializeProposalPublicationEvidence({
    reference,
    receipt: {
      transactionHash,
      blockHash,
      blockNumber: 10n,
      status: "success",
      logs: [
        {
          address: publisher,
          transactionHash,
          blockHash,
          blockNumber: 10n,
          logIndex: 0,
          removed: false,
          topics: encodeEventTopics({
            abi: proposalPublisherAbi,
            eventName: "ProposalPublished",
            args: {
              safe,
              claimedSafeTxHash: proposalInput.safeTxHash,
              envelopeHash: keccak256(envelope),
            },
          }),
          data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
        },
      ],
    },
    block: { number: 10n, hash: blockHash },
  });
}
function acknowledgement() {
  const envelope = encodeProposalEnvelope(proposal);
  const envelopeHash = keccak256(envelope);
  const evidence = { kind: "proposal", value: portable() };
  const encoded = new TextEncoder().encode(
    JSON.stringify({ schemaVersion: "safu.publication-archive.v1", envelopeHash, evidence }),
  );
  const evidenceHash = keccak256(encoded);
  return {
    recovery: {
      schemaVersion: "safu.publication-recovery.v1",
      proposal,
      envelope,
      envelopeHash,
      references: { proposal: { ...reference }, approvals: [] },
      evidence,
    },
    mirror: {
      envelopeHash,
      evidenceHash,
      envelopeKey: `publication/v1/envelopes/${envelopeHash.slice(2)}`,
      evidenceKey: `publication/v1/evidence/${evidenceHash.slice(2)}`,
      bytes: (envelope.length - 2) / 2 + encoded.byteLength,
    },
  };
}

describe("publication retention acknowledgement", () => {
  it("accepts exact canonical proposal bytes and the independently serialized receipt evidence", async () => {
    const ack = acknowledgement();
    expect(await validatePublicationRetention(ack, proposal, selected)).toEqual(ack.mirror);
  });
  it.each([undefined, null, {}, { recovery: {} }, { mirror: {} }])(
    "refuses an empty or malformed successful HTTP body",
    async (body) => {
      await expect(validatePublicationRetention(body, proposal, selected)).rejects.toThrow();
    },
  );
  it("refuses a response for a different complete proposal", async () => {
    const ack = acknowledgement();
    const other = createProposal({
      chainId: proposal.chainId,
      safe,
      transaction: { ...proposal.transaction, value: "8" },
    });
    ack.recovery.proposal = other;
    await expect(validatePublicationRetention(ack, proposal, selected)).rejects.toThrow(
      /requested proposal/,
    );
  });
  it.each(["transactionHash", "logIndex", "chainId", "publisher"] as const)(
    "binds the complete recovered proposal reference: %s",
    async (field) => {
      const ack = acknowledgement();
      const changed = {
        transactionHash: toHex(999n, { size: 32 }),
        logIndex: 1,
        chainId: 1,
        publisher: signaturePublisher,
      };
      Object.assign(ack.recovery.references.proposal, { [field]: changed[field] });
      await expect(validatePublicationRetention(ack, proposal, selected)).rejects.toThrow();
    },
  );
  it.each(["envelopeHash", "evidenceHash", "envelopeKey", "evidenceKey", "bytes"] as const)(
    "refuses a mismatched mirror %s",
    async (field) => {
      const ack = acknowledgement();
      const changed = {
        envelopeHash: toHex(999n, { size: 32 }),
        evidenceHash: toHex(999n, { size: 32 }),
        envelopeKey: "another/key",
        evidenceKey: "another/key",
        bytes: 1,
      };
      Object.assign(ack.mirror, { [field]: changed[field] });
      await expect(validatePublicationRetention(ack, proposal, selected)).rejects.toThrow();
    },
  );
  it("refuses valid evidence for a different proposal even when the returned digest/key are recomputed", async () => {
    const ack = acknowledgement();
    const other = createProposal({
      chainId: proposal.chainId,
      safe,
      transaction: { ...proposal.transaction, value: "8" },
    });
    ack.recovery.evidence.value = portable(other);
    const encoded = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: "safu.publication-archive.v1",
        envelopeHash: ack.mirror.envelopeHash,
        evidence: ack.recovery.evidence,
      }),
    );
    ack.mirror.evidenceHash = keccak256(encoded);
    ack.mirror.evidenceKey = `publication/v1/evidence/${ack.mirror.evidenceHash.slice(2)}`;
    ack.mirror.bytes = (ack.recovery.envelope.length - 2) / 2 + encoded.byteLength;
    await expect(validatePublicationRetention(ack, proposal, selected)).rejects.toThrow(
      /evidence differs/,
    );
  });
  it("accepts and binds cryptographically recovered approval evidence and exact selected approval order", async () => {
    const owner = privateKeyToAccount(`0x${"01".repeat(32)}`);
    const signature = await owner.sign({ hash: proposal.safeTxHash });
    const signatureReference = {
      chainId: 31337,
      publisher: signaturePublisher,
      transactionHash: toHex(12n, { size: 32 }),
      logIndex: 0,
    };
    const original = portable();
    const normalized = await recoverPublishedEoaSignatures({
      schemaVersion: "safu.approval-evidence.v1",
      references: { proposal: reference, approvals: [signatureReference] },
      receipts: [
        { receipt: original.receipt, block: original.block },
        {
          receipt: {
            transactionHash: signatureReference.transactionHash,
            blockHash,
            blockNumber: "10",
            status: "success",
            logs: [
              {
                address: signaturePublisher,
                transactionHash: signatureReference.transactionHash,
                blockHash,
                blockNumber: "10",
                logIndex: 0,
                removed: false,
                topics: encodeEventTopics({
                  abi: eoaSignaturePublisherAbi,
                  eventName: "EoaSignaturePublishedV1",
                  args: {
                    safe,
                    claimedSafeTxHash: proposal.safeTxHash,
                    claimedOwner: owner.address,
                  },
                }),
                data: encodeAbiParameters([{ type: "bytes" }], [signature]),
              },
            ],
          },
          block: { number: "10", hash: blockHash },
        },
      ],
    });
    const single = acknowledgement();
    const evidence = { kind: "proposal-and-approvals", value: normalized.evidence };
    const encoded = new TextEncoder().encode(
      JSON.stringify({
        schemaVersion: "safu.publication-archive.v1",
        envelopeHash: single.mirror.envelopeHash,
        evidence,
      }),
    );
    const evidenceHash = keccak256(encoded);
    const ack = {
      recovery: { ...single.recovery, references: normalized.evidence.references, evidence },
      mirror: {
        ...single.mirror,
        evidenceHash,
        evidenceKey: `publication/v1/evidence/${evidenceHash.slice(2)}`,
        bytes: (single.recovery.envelope.length - 2) / 2 + encoded.byteLength,
      },
    };
    const refs = {
      proposal: selected.proposal,
      approvals: [{ transactionHash: signatureReference.transactionHash, logIndex: 0 }],
    };
    expect(await validatePublicationRetention(ack, proposal, refs)).toEqual(ack.mirror);
    await expect(validatePublicationRetention(ack, proposal, selected)).rejects.toThrow(
      /requested references/,
    );
    const approvalReference = ack.recovery.references.approvals[0];
    if (!approvalReference) throw new Error("Missing test approval reference");
    approvalReference.logIndex = 1;
    await expect(validatePublicationRetention(ack, proposal, refs)).rejects.toThrow();
  });
});
