import { createProposal, ownerSignatureSchema } from "@safu/core";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { zeroAddress } from "viem";
import { TransactionTimeline } from "../src/components/TransactionTimeline.js";
import type { TimelineSource } from "../src/transaction-timeline.js";

const safe = "0x4444444444444444444444444444444444444444";
const actor = "0x1111111111111111111111111111111111111111";
const proposal = createProposal({
  chainId: 1,
  safe,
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
const checked = ownerSignatureSchema.parse({
  owner: actor,
  signature: `0x${"11".repeat(64)}1b`,
});

function source(isSuccessful: boolean | null = null): TimelineSource {
  return {
    chainId: proposal.chainId,
    safe: proposal.safe,
    hash: proposal.safeTxHash,
    candidates: [],
    source: {
      isExecuted: true,
      isSuccessful,
      transactionHash: null,
      blockNumber: null,
      submissionDate: null,
      executionDate: null,
      proposer: actor,
      approvalMetadata: [],
    },
  };
}

describe("compact transaction timeline", () => {
  it("moves only routine source provenance inside the accessible actor disclosure", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline compact input={{ proposal, source: source(), now: 0 }}>
        <button type="button">Primary action</button>
      </TransactionTimeline>,
    );

    expect(markup).toContain("transaction-timeline-compact");
    expect(markup).toContain('data-testid="compact-timeline-provenance"');
    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup.indexOf(`<code>${actor}</code>`)).toBeLessThan(markup.indexOf("Source record"));
    expect(markup.indexOf("Source record")).toBeLessThan(markup.indexOf("</details>"));
    expect(markup).not.toContain("sr-only");
    expect(markup.indexOf("Source record")).toBeLessThan(markup.indexOf("Primary action"));
  });

  it("keeps an excluded-owner signature warning visible", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline
        compact
        input={{ proposal, checkedApprovals: [checked], currentOwners: [], now: 0 }}
      />,
    );

    expect(markup).toContain(
      '<small class="transaction-timeline-detail">Signature checked · not a current owner</small>',
    );
    expect(markup).not.toContain('data-testid="compact-timeline-provenance"');
  });

  it("moves a routine signature check inside the accessible actor disclosure", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline
        compact
        input={{ proposal, checkedApprovals: [checked], currentOwners: [actor], now: 0 }}
      />,
    );

    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup.indexOf(`<code>${actor}</code>`)).toBeLessThan(
      markup.indexOf("Signature checked"),
    );
    expect(markup.indexOf("Signature checked")).toBeLessThan(markup.indexOf("</details>"));
    expect(markup).toContain('data-testid="compact-timeline-provenance"');
  });

  it("keeps a reported approval unverified while moving its routine instruction into evidence", () => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline
        input={{ proposal, source: { ...source(), candidates: [checked] }, now: 0 }}
      />,
    );

    expect(markup).toContain("Approval reported");
    expect(markup).not.toContain(">Signed</h3>");
    expect(markup).toContain(`<code>${actor}</code>`);
    expect(markup.indexOf(`<code>${actor}</code>`)).toBeLessThan(markup.indexOf("Check in Review"));
    expect(markup.indexOf("Check in Review")).toBeLessThan(
      markup.indexOf("</details>", markup.indexOf("Check in Review")),
    );
    expect(markup).toContain('data-testid="timeline-provenance"');
    expect(markup).not.toContain(
      '<small class="transaction-timeline-detail">Check in Review</small>',
    );
  });

  it.each([
    [false, "Source reports failure"],
    [null, "Outcome not checked"],
  ] as const)("keeps the material source outcome visible for %s", (outcome, detail) => {
    const markup = renderToStaticMarkup(
      <TransactionTimeline compact input={{ proposal, source: source(outcome), now: 0 }} />,
    );

    expect(markup).toContain(`<small class="transaction-timeline-detail">${detail}</small>`);
  });
});
