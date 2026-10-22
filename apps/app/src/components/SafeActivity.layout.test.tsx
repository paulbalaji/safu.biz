import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { encodeFunctionData, parseAbi, zeroAddress } from "viem";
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
      account={{
        chainId: 1,
        safe,
        entries: [page("pending"), page("history")].map((snapshot) => ({
          role: "ordinary" as const,
          page: snapshot,
        })),
      }}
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
  it("shows semantic compact owner context while retaining exact accessible addresses", () => {
    const owner = "0x3333333333333333333333333333333333333333";
    const original = makeProposal("0");
    const proposal = createProposal({
      chainId: original.chainId,
      safe: original.safe,
      transaction: {
        ...original.transaction,
        data: encodeFunctionData({
          abi: parseAbi([
            "function removeOwner(address prevOwner,address owner,uint256 threshold)",
          ]),
          functionName: "removeOwner",
          args: [target, owner, 2n],
        }),
      },
    });
    const pending = page("pending");
    const row = pending.rows[0];
    if (!row) throw new Error("Expected fixture row");
    pending.rows = [{ ...row, proposal }];
    const before = JSON.stringify(pending);
    const fetcher = vi.spyOn(globalThis, "fetch");
    try {
      const html = renderToStaticMarkup(
        <SafeActivity
          layout="transactions"
          scope={{ chainId: 1, safe }}
          account={{
            chainId: 1,
            safe,
            entries: [pending].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
          }}
          busy={false}
          paused={false}
          onContinue={() => {}}
          onClear={() => {}}
          onReview={() => {}}
          onExportTransient={() => {}}
        />,
      );
      expect(html).toContain("Remove Safe owner");
      const summaryId = `activity-calldata-1-${safe}-${proposal.safeTxHash}-summary`;
      const approvalsId = `activity-calldata-1-${safe}-${proposal.safeTxHash}-approvals`;
      const sourceDateId = `activity-calldata-1-${safe}-${proposal.safeTxHash}-source-date`;
      expect(html).toContain(`aria-describedby="${summaryId} ${approvalsId} ${sourceDateId}"`);
      for (const id of [summaryId, approvalsId, sourceDateId]) {
        expect(html.split(`id="${id}"`)).toHaveLength(2);
      }
      expect(html).toContain(`id="${sourceDateId}">Source-reported submission date unavailable.`);
      expect(html).toContain(
        `id="${approvalsId}">0 imported approval candidates; not verified until Review.`,
      );
      expect(html).toContain(`class="safe-activity-target" title="Owner: ${owner} · Threshold: 2"`);
      const roleGroups = html.match(
        /<span class="safe-activity-secondary-fields" aria-hidden="true">([\s\S]*?)<span class="sr-only"/,
      )?.[1];
      expect(roleGroups).toBeDefined();
      expect(roleGroups?.match(/class="safe-activity-secondary-field"/g)).toHaveLength(2);
      expect(roleGroups).toContain("<span>Owner:</span>");
      expect(roleGroups).toContain("<code>0x3333…3333</code>");
      expect(roleGroups).toContain("<span>Threshold:</span> <span>2</span>");
      expect(html).toContain(
        `<span class="sr-only" id="${summaryId}">Owner: ${owner} · Threshold: 2</span>`,
      );
      expect(html).not.toContain("prevOwner:");
      expect(html).toContain("0 approval candidates");
      expect(html).toContain("not verified until Review");
      expect(JSON.stringify(pending)).toBe(before);
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      fetcher.mockRestore();
    }
  });

  it("keeps both categories visible for the existing embedded consumer", () => {
    const html = markup();
    expect(html).toContain("Imported transactions");
    expect(html).not.toContain('role="tab"');
    expect(html).not.toMatch(/data-testid="safe-activity-(?:pending|history)" hidden=""/);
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

  it.each([undefined, "multisig", "incoming"] as const)(
    "keeps native History filters collapsed with the routed %s selection and bounded export caveat",
    (kind) => {
      const history = page("history");
      const before = JSON.stringify(history);
      const unexpected = () => {
        throw new Error("Rendering History filters must not start work");
      };
      const html = renderToStaticMarkup(
        <SafeActivity
          layout="transactions"
          selectedKind="history"
          selectedHistoryFilter={kind ? { kind } : undefined}
          scope={{ chainId: 1, safe }}
          account={{
            chainId: 1,
            safe,
            entries: [history].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
          }}
          busy={false}
          paused={false}
          onHistoryFilterChange={unexpected}
          onContinue={unexpected}
          onClear={unexpected}
          onReview={unexpected}
          onExportTransient={unexpected}
        />,
      );
      expect(html).not.toContain('role="group" aria-label="History record type"');
      expect(html).not.toContain("<select");
      const toggleStart = html.indexOf('data-testid="toggle-history-filter"');
      const toggle = html.slice(toggleStart, html.indexOf("</button>", toggleStart));
      expect(toggleStart).toBeGreaterThan(0);
      expect(toggle).toContain('aria-expanded="false"');
      expect(toggle).toContain(`aria-pressed="${kind !== undefined}"`);
      expect(html).not.toContain('data-testid="history-filter"');
      expect(html).toContain("not complete account history");
      expect(html).toContain('aria-label="Download observed History"');
      expect(JSON.stringify(history)).toBe(before);
    },
  );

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

describe("Addressable transaction evidence", () => {
  it("sorts active pending nonces without modifying retained older records or hiding competitors", () => {
    const original = page("pending");
    const rows = [makeProposal("1", "12"), makeProposal("2", "6"), ...competing];
    const pages = rows.map((proposal, index) =>
      safeImportPageSchema.parse({
        ...original,
        offset: index * 2,
        examined: 1,
        rows: [{ ...original.rows[0], proposal }],
      }),
    );
    const before = JSON.stringify(pages);
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        currentNonce="7"
        account={{
          chainId: 1,
          safe,
          entries: pages.map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
        }}
        busy={false}
        paused={false}
        onContinue={() => {}}
        onClear={() => {}}
        onReview={() => {}}
        onExportTransient={() => {}}
      />,
    );
    const ordered = html.matchAll(/data-proposal-hash="([^"]+)"/g);
    expect([...ordered].map((match) => match[1])).toEqual([
      ...competing.map((proposal) => proposal.safeTxHash).sort(),
      rows[0]?.safeTxHash,
    ]);
    expect(html.match(/data-testid="activity-nonce-position"/g)).toHaveLength(3);
    expect(html).not.toContain(">Older nonce</small>");
    expect(html).toContain(`href="/safes/1/${safe}/transactions/${rows[1]?.safeTxHash}"`);
    expect(html).toContain("Earlier proposal records");
    expect(html.match(/class="safe-activity-queue-divider"/g)).toHaveLength(2);
    expect(html.match(/>Next<\/h3>/g)).toHaveLength(1);
    expect(html.match(/>Queued<\/h3>/g)).toHaveLength(1);
    expect(html).toContain(">Queued</small>");
    expect(html.match(/>Next<\/small>/g)).toHaveLength(2);
    expect(html).toContain("Review checks fresh state");
    expect(JSON.stringify(pages)).toBe(before);
  });
  it.each([
    { currentNonce: "7", busy: false, available: true },
    { currentNonce: "7", busy: true, available: true },
    { currentNonce: "8", busy: false, available: false },
    { currentNonce: undefined, busy: false, available: false },
  ])("preserves rejection availability and busy state in the audit slot: %j", (state) => {
    const pending = page("pending");
    const proposal = pending.rows[0]?.proposal;
    if (!proposal) throw new Error("Expected pending proposal");
    const reject = vi.fn();
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        selectedHash={proposal.safeTxHash}
        currentNonce={state.currentNonce}
        account={{
          chainId: 1,
          safe,
          entries: [pending].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
        }}
        busy={state.busy}
        paused={false}
        onReject={reject}
        onContinue={() => {}}
        onClear={() => {}}
        onReview={() => {}}
        onExportTransient={() => {}}
      />,
    );
    const action = html.match(/<button[^>]*data-testid="prepare-rejection"[^>]*>/g) ?? [];
    expect(action).toHaveLength(state.available ? 1 : 0);
    if (state.available) {
      expect(action[0]?.includes('disabled=""')).toBe(state.busy);
      expect(html.indexOf('data-testid="prepare-rejection"')).toBeGreaterThan(
        html.indexOf('class="transaction-approval-candidates"'),
      );
      expect(html.indexOf('data-testid="prepare-rejection"')).toBeGreaterThan(
        html.indexOf('data-testid="activity-transaction-data"'),
      );
    }
    expect(reject).not.toHaveBeenCalled();
  });
  it("gives duplicate claimed owners one approval link while retaining every candidate byte", () => {
    const first = `0x${"11".repeat(64)}1b`,
      second = `0x${"22".repeat(64)}1c`;
    const original = page("pending");
    const entry = original.rows[0];
    expect(entry).toBeDefined();
    const imported = safeImportPageSchema.parse({
      ...original,
      examined: 1,
      rows: [
        {
          ...entry,
          examinedApprovals: 2,
          approvalCandidates: [
            { owner: target, signature: first },
            { owner: target, signature: second },
          ],
        },
      ],
    });
    const proposal = imported.rows[0]?.proposal;
    expect(proposal).toBeDefined();
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        scope={{ chainId: 1, safe }}
        selectedHash={proposal?.safeTxHash}
        selectedOwner={target}
        account={{
          chainId: 1,
          safe,
          entries: [imported].map((snapshot) => ({ role: "ordinary" as const, page: snapshot })),
        }}
        busy={false}
        paused={false}
        onContinue={() => {}}
        onClear={() => {}}
        onReview={() => {}}
        onExportTransient={() => {}}
      />,
    );
    expect(html.match(new RegExp(`id="approval-${target}"`, "g"))).toHaveLength(1);
    expect(html.match(/data-testid="activity-approval"/g)).toHaveLength(1);
    expect(html).not.toContain('role="tabpanel"');
    expect(html).toContain("2 candidates");
    expect(html).toContain(first);
    expect(html).toContain(second);
    expect(html).toContain("Imported signature candidates. Verification happens in Review.");
    const meaning = html.indexOf('class="safe-activity-meaning"');
    const audit = html.indexOf('class="transaction-approval-candidates"');
    const raw = html.indexOf('data-testid="activity-transaction-data"');
    expect(meaning).toBeGreaterThan(-1);
    expect(raw).toBeGreaterThan(meaning);
    expect(audit).toBeGreaterThan(raw);
    expect(html.indexOf(first)).toBeGreaterThan(audit);
    expect(html.indexOf(second)).toBeGreaterThan(audit);
    expect(html.match(/data-testid="activity-transaction-data"/g)).toHaveLength(1);
    expect(html.match(/class="transaction-timeline"/g)).toHaveLength(1);
  });
});
