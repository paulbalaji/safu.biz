import { describe, expect, it } from "vitest";
import {
  createProposal,
  ownerSignatureSchema,
  safeTypedData,
  validateAndPackSignatures,
} from "@safu/core";
import { keccak256, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  transactionTimeline,
  type TimelineSource,
  type TimelineSubmission,
} from "./transaction-timeline.js";

const signer = privateKeyToAccount(
  "0x1111111111111111111111111111111111111111111111111111111111111111",
);
const proposal = createProposal({
  chainId: 1,
  safe: "0x4444444444444444444444444444444444444444",
  transaction: {
    to: zeroAddress,
    value: "0",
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
const signature = ownerSignatureSchema.parse({
  owner: signer.address,
  signature: await signer.signTypedData(safeTypedData(proposal)),
});
await validateAndPackSignatures(proposal, [signature], [signer.address], 1);
const alternate = ownerSignatureSchema.parse({
  owner: signer.address,
  signature: `0x${"22".repeat(64)}1b`,
});
const now = Date.parse("2026-10-17T20:00:00Z");
const created = "2026-10-10T12:00:00Z";
const signed = "2026-10-11T12:00:00Z";
function source(): TimelineSource {
  return {
    chainId: proposal.chainId,
    safe: proposal.safe,
    hash: proposal.safeTxHash,
    candidates: [signature],
    source: {
      isExecuted: false,
      isSuccessful: null,
      transactionHash: null,
      blockNumber: null,
      submissionDate: created,
      executionDate: null,
      proposer: signer.address,
      approvalMetadata: [
        {
          owner: signer.address,
          signatureHash: keccak256(signature.signature),
          submissionDate: signed,
        },
      ],
    },
  };
}
const submission: TimelineSubmission = {
  plan: { proposal },
  record: {
    schemaVersion: "safu.submission.v1",
    status: "submitted",
    chainId: proposal.chainId,
    safe: proposal.safe,
    transactionHash: proposal.safeTxHash,
  },
  status: "pending",
};

describe("transaction audit timeline", () => {
  it("shows imported dates and attribution without promoting a candidate", () => {
    const events = transactionTimeline({ proposal, source: source(), now });
    expect(events[0]).toMatchObject({
      label: "Created",
      actor: signer.address,
      date: { kind: "known", iso: created },
      detail: "Source record",
    });
    expect(events[1]).toMatchObject({
      kind: "reported-approval",
      label: "Approval reported",
      date: { kind: "known", iso: "2026-10-11T12:00:00.000Z" },
    });
    expect(events.some((event) => event.kind === "signed")).toBe(false);
  });
  it.each(["chain", "safe", "hash"])("ignores mismatching %s source evidence", (field) => {
    const evidence = source();
    if (field === "chain") evidence.chainId = 10;
    if (field === "safe") evidence.safe = signer.address;
    if (field === "hash") evidence.hash = `0x${"ab".repeat(32)}`;
    expect(transactionTimeline({ proposal, source: evidence, now })).toEqual([
      {
        id: "proposal",
        kind: "proposal",
        label: "Proposal opened",
        actor: undefined,
        date: { kind: "unknown" },
        detail: "Creation details unavailable",
      },
    ]);
  });
  it("does not invent an author or signing time for a recovered file", () => {
    const events = transactionTimeline({
      proposal,
      checkedApprovals: [signature],
      ownApproval: signature,
      now,
    });
    expect(events[0]?.actor).toBeUndefined();
    expect(events[1]).toMatchObject({
      kind: "signed",
      actor: signer.address,
      date: { kind: "unknown" },
      ownApproval: true,
    });
  });
  it("matches dates to the exact owner and signature after candidate reordering", () => {
    const evidence = source();
    evidence.candidates = [alternate, signature];
    evidence.source.approvalMetadata = [
      {
        owner: signer.address,
        signatureHash: keccak256(alternate.signature),
        submissionDate: created,
      },
    ];
    const event = transactionTimeline({
      proposal,
      source: evidence,
      checkedApprovals: [signature],
      now,
    })[1];
    expect(event).toMatchObject({ kind: "signed", date: { kind: "unknown" } });
  });
  it("makes conflicting timestamps unknown, while equivalent offsets agree", () => {
    const evidence = source();
    evidence.source.approvalMetadata?.push({
      owner: signer.address,
      signatureHash: keccak256(signature.signature),
      submissionDate: created,
    });
    expect(
      transactionTimeline({ proposal, source: evidence, checkedApprovals: [signature], now })[1]
        ?.date.kind,
    ).toBe("unknown");
    evidence.source.approvalMetadata?.splice(1, 1, {
      owner: signer.address,
      signatureHash: keccak256(signature.signature),
      submissionDate: "2026-10-11T13:00:00+01:00",
    });
    expect(
      transactionTimeline({ proposal, source: evidence, checkedApprovals: [signature], now })[1]
        ?.date,
    ).toMatchObject({ kind: "known", iso: "2026-10-11T12:00:00.000Z" });
  });
  it("does not choose a past timestamp over a conflicting future timestamp", () => {
    const evidence = source();
    evidence.source.approvalMetadata?.push({
      owner: signer.address,
      signatureHash: keccak256(signature.signature),
      submissionDate: "2030-01-01T00:00:00Z",
    });
    expect(
      transactionTimeline({ proposal, source: evidence, checkedApprovals: [signature], now })[1]
        ?.date.kind,
    ).toBe("unknown");
  });
  it("distinguishes a checked former owner without deriving current quorum", () => {
    const events = transactionTimeline({
      proposal,
      source: source(),
      checkedApprovals: [signature, signature],
      currentOwners: [],
      now,
    });
    expect(events.filter((event) => event.kind === "signed")).toHaveLength(1);
    expect(events[1]?.detail).toBe("Signature checked · not a current owner");
  });
  it("retains missing and future source dates without fabricating chronology", () => {
    const evidence = source();
    evidence.source.submissionDate = null;
    evidence.source.approvalMetadata = [
      {
        owner: signer.address,
        signatureHash: keccak256(signature.signature),
        submissionDate: "2030-01-01T00:00:00Z",
      },
    ];
    const events = transactionTimeline({ proposal, source: evidence, now });
    expect(events[0]?.date.kind).toBe("unknown");
    expect(events[1]?.date.kind).toBe("unknown");
  });
  it("keeps source execution claims separate from receipt-checked outcomes", () => {
    const evidence = source();
    evidence.source.isExecuted = true;
    evidence.source.isSuccessful = true;
    evidence.source.executionDate = signed;
    const last = transactionTimeline({ proposal, source: evidence, now }).at(-1);
    expect(last).toMatchObject({ label: "Execution reported", detail: "Source reports success" });
    expect(last?.tone).toBeUndefined();
  });
  it.each(["pending", "included", "inner-failure", "reverted", "unverified"] as const)(
    "projects a matching %s submission",
    (status) => {
      const events = transactionTimeline({
        proposal,
        submission: {
          ...submission,
          status,
          blockNumber: status === "pending" ? undefined : "100",
        },
        now,
      });
      expect(events[1]?.label).toBe("Submitted");
      if (status === "pending") expect(events).toHaveLength(2);
      else
        expect(events[2]).toMatchObject({
          kind: "outcome",
          label:
            status === "included"
              ? "Execution checked"
              : status === "inner-failure"
                ? "Safe execution failed"
                : status === "reverted"
                  ? "Transaction reverted"
                  : "Outcome unverified",
          detail: "Block 100",
        });
    },
  );
  it("cannot attach a restored unbound hash or another proposal's receipt", () => {
    expect(
      transactionTimeline({
        proposal,
        submission: { ...submission, plan: undefined, status: "included" },
        now,
      }),
    ).toHaveLength(1);
    const other = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: "8" },
    });
    expect(
      transactionTimeline({
        proposal,
        submission: { ...submission, plan: { proposal: other }, status: "included" },
        now,
      }),
    ).toHaveLength(1);
  });
});
