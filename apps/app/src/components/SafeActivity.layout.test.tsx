import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { zeroAddress } from "viem";
import { SafeActivity } from "./SafeActivity.js";

const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
function makeProposal(value: string, nonce = "7") {
  return createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: target,
      value,
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
    },
  });
}
const competing = [makeProposal("1"), makeProposal("2")];
function page(kind: SafeImportPage["kind"]) {
  const proposals = kind === "pending" ? competing : [makeProposal("3", "6")];
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T01:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: proposals.map((proposal) => ({
      proposal,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: kind === "history",
        isSuccessful: kind === "history" ? false : null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    })),
    examined: proposals.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
}
function markup(layout?: "embedded" | "transactions") {
  return renderToStaticMarkup(
    <SafeActivity
      {...(layout ? { layout } : {})}
      scope={{ chainId: 1, safe }}
      account={{ chainId: 1, safe, pages: [page("pending"), page("history")] }}
      busy={false}
      paused={false}
      onContinue={() => {}}
      onClear={() => {}}
      onReview={() => {}}
      onExportTransient={() => {}}
    />,
  );
}

describe("Safe activity account layouts", () => {
  it("keeps both categories visible for the existing embedded consumer", () => {
    const html = markup();
    expect(html).toContain("Imported transactions");
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain('hidden=""');
    expect(html.match(/data-testid="safe-activity-row"/g)).toHaveLength(3);
  });

  it("opens Queue while retaining a labelled, inactive History panel and conflicting proposals", () => {
    const html = markup("transactions");
    expect(html).toMatch(/role="tab" data-testid="activity-tab-pending" aria-selected="true"/);
    expect(html).toMatch(/role="tab" data-testid="activity-tab-history" aria-selected="false"/);
    expect(html).toMatch(/data-testid="safe-activity-history" hidden=""[^>]*role="tabpanel"/);
    expect(html).not.toMatch(/data-testid="safe-activity-pending" hidden/);
    for (const candidate of competing)
      expect(html).toContain(`data-proposal-hash="${candidate.safeTxHash}"`);
    expect(html.match(/data-testid="open-imported-proposal"/g)).toHaveLength(2);
    expect(html.match(/data-testid="toggle-activity-details"/g)).toHaveLength(3);
  });

  it("keeps candidate approvals and reported outcomes distinct from verified authority", () => {
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const html = markup("transactions");
      expect(html).toContain("0 approval candidates");
      expect(html).toContain("Pending when imported");
      expect(html).toContain("Reported failure");
      expect(html).toContain("not verified until Review");
      expect(html).toContain("not a checked receipt, asset effect or finality proof");
      expect(html).toContain(target);
      expect(html).not.toContain('data-testid="activity-calldata-details"');
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });
});
