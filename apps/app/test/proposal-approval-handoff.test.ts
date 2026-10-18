import { beforeAll, describe, expect, it } from "vitest";
import {
  MAX_OWNER_SIGNATURES,
  createProposal,
  proposalInspectionSchema,
  safeTypedData,
  type OwnerSignature,
} from "@safu/core";
import { getAddress, numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION,
  createProposalApprovalHandoff,
  parseProposalApprovalHandoff,
  verifyProposalApprovalHandoff,
} from "../src/proposal-approval-handoff.js";

const accounts = [1, 2, 3].map((value) => privateKeyToAccount(numberToHex(value, { size: 32 })));
const proposal = createProposal({
  chainId: 31337,
  safe: "0x4444444444444444444444444444444444444444",
  transaction: {
    to: accounts[2]?.address ?? zeroAddress,
    value: "7",
    data: "0x123456",
    operation: 0,
    nonce: "9",
    safeTxGas: "12",
    baseGas: "34",
    gasPrice: "56",
    gasToken: accounts[0]?.address ?? zeroAddress,
    refundReceiver: accounts[1]?.address ?? zeroAddress,
  },
});
let approvals: OwnerSignature[];

beforeAll(async () => {
  approvals = await Promise.all(
    accounts.map(async (account) => ({
      owner: account.address,
      signature: await account.signTypedData(safeTypedData(proposal)),
    })),
  );
});

describe("proposal and approvals handoff boundary", () => {
  it("roundtrips every proposal field and exact signature bytes in deterministic owner order", () => {
    const forward = createProposalApprovalHandoff(proposal, approvals);
    const reverse = createProposalApprovalHandoff(proposal, [...approvals].reverse());
    expect(JSON.stringify(reverse)).toBe(JSON.stringify(forward));
    expect(parseProposalApprovalHandoff(JSON.parse(JSON.stringify(forward)))).toEqual(forward);
    expect(forward.proposal).toEqual(proposal);
    expect(new Set(forward.approvals.map((entry) => entry.signature))).toEqual(
      new Set(approvals.map((entry) => entry.signature)),
    );
  });

  it("preserves canonical roundtrips across generated field and owner order cases", async () => {
    // The package has no property-test dependency. Exercise a deterministic generated domain
    // without changing manifests; failures retain their case index in Vitest output.
    await Promise.all(
      Array.from({ length: 48 }, async (_, index) => {
        const ownerCount = (index % accounts.length) + 1;
        const next = createProposal({
          chainId: index + 1,
          safe: getAddress(numberToHex(index + 100, { size: 20 })),
          transaction: {
            ...proposal.transaction,
            to: getAddress(numberToHex(index + 200, { size: 20 })),
            value: String(index * index),
            data: `0x${index.toString(16).padStart(2, "0")}`,
            nonce: String(index),
          },
        });
        const entries = await Promise.all(
          accounts.slice(0, ownerCount).map(async (account) => ({
            owner: account.address,
            signature: await account.signTypedData(safeTypedData(next)),
          })),
        );
        const encoded = createProposalApprovalHandoff(
          next,
          index % 2 ? entries : entries.reverse(),
        );
        expect(parseProposalApprovalHandoff(JSON.parse(JSON.stringify(encoded)))).toEqual(encoded);
        expect(encoded.proposal.safeTxHash).toBe(next.safeTxHash);
      }),
    );
  });

  it("refuses empty, duplicate, conflicting and oversized owner collections", () => {
    const first = approvals[0];
    if (!first) throw new Error("Missing fixture approval");
    const conflict: OwnerSignature = { ...first, signature: `0x${"11".repeat(65)}` };
    for (const entries of [[], [first, first], [first, conflict]])
      expect(() => createProposalApprovalHandoff(proposal, entries)).toThrow();
    expect(() =>
      createProposalApprovalHandoff(
        proposal,
        Array.from({ length: MAX_OWNER_SIGNATURES + 1 }, () => first),
      ),
    ).toThrow();
  });

  it("refuses malformed, foreign-hash, hybrid and unknown-key envelopes", () => {
    const valid = createProposalApprovalHandoff(proposal, approvals);
    const cases = [
      { ...valid, proposal: { ...proposal, safeTxHash: numberToHex(999, { size: 32 }) } },
      { ...valid, schemaVersion: "safu.proposal.v1" },
      { ...valid, proposal: { ...proposal, approvals } },
      { ...valid, extra: true },
      { ...valid, approvals: [{ owner: zeroAddress, signature: "0x" }] },
    ];
    for (const input of cases) expect(() => parseProposalApprovalHandoff(input)).toThrow();
    expect(valid.schemaVersion).toBe(PROPOSAL_APPROVAL_HANDOFF_SCHEMA_VERSION);
  });

  it("admits only signatures bound to the proposal and fresh current-owner snapshot", async () => {
    const inspection = proposalInspectionSchema.parse({
      chainId: proposal.chainId,
      safe: proposal.safe,
      blockNumber: "123",
      version: "1.4.1",
      nonce: proposal.transaction.nonce,
      owners: approvals.map((entry) => entry.owner),
      threshold: 2,
      contractHash: proposal.safeTxHash,
      nonceMatches: true,
    });
    await expect(verifyProposalApprovalHandoff(proposal, approvals, inspection)).resolves.toEqual(
      createProposalApprovalHandoff(proposal, approvals).approvals,
    );
    await expect(
      verifyProposalApprovalHandoff(proposal, approvals, {
        ...inspection,
        nonce: String(Number(proposal.transaction.nonce) + 1),
        nonceMatches: false,
      }),
    ).rejects.toThrow(/advanced|no longer be approved/);
    await expect(
      verifyProposalApprovalHandoff(proposal, approvals, {
        ...inspection,
        owners: [...inspection.owners.slice(1), getAddress(numberToHex(999, { size: 20 }))],
      }),
    ).rejects.toThrow(/current Safe owner/);
    await Promise.all(
      [
        { ...inspection, chainId: inspection.chainId + 1 },
        { ...inspection, safe: getAddress(numberToHex(998, { size: 20 })) },
        { ...inspection, contractHash: numberToHex(999, { size: 32 }) },
      ].map(async (foreign) =>
        expect(verifyProposalApprovalHandoff(proposal, approvals, foreign)).rejects.toThrow(
          /does not match/,
        ),
      ),
    );
  });

  it("refuses a well-shaped signature from another proposal during fresh verification", async () => {
    const changed = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: "10" },
    });
    const account = accounts[0];
    if (!account) throw new Error("Missing fixture account");
    const wrong = {
      owner: account.address,
      signature: await account.signTypedData(safeTypedData(changed)),
    };
    const inspection = proposalInspectionSchema.parse({
      chainId: proposal.chainId,
      safe: proposal.safe,
      blockNumber: "123",
      version: "1.4.1",
      nonce: proposal.transaction.nonce,
      owners: [account.address],
      threshold: 1,
      contractHash: proposal.safeTxHash,
      nonceMatches: true,
    });
    await expect(verifyProposalApprovalHandoff(proposal, [wrong], inspection)).rejects.toThrow(
      /does not match proposal/,
    );
  });
});
