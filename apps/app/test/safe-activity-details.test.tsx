import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createProposal,
  decodeProposal,
  analyzeTransaction,
  type SafeProposal,
  type SafeTokenReference,
  type SafeTokenSnapshot,
} from "@safu/core";
import {
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import { zeroAddress, type Hex } from "viem";
import {
  SafeActivityDetails,
  createActivityExplanationReader,
} from "../src/components/SafeActivityDetails.js";
import { SafeActivity } from "../src/components/SafeActivity.js";
import { TransactionExplanation } from "../src/components/TransactionExplanation.js";

vi.mock("@safu/core", async (original) => {
  const actual = await original<typeof import("@safu/core")>();
  return { ...actual, analyzeTransaction: vi.fn(actual.analyzeTransaction) };
});
const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const word = (value: number | bigint) => BigInt(value).toString(16).padStart(64, "0");
const addressWord = `000000000000000000000000${recipient.slice(2)}`;
const transfer: Hex = `0xa9059cbb${addressWord}${word(7)}`;
function make(data: Hex = transfer, operation: 0 | 1 = 0): SafeProposal {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: target,
      value: "19",
      data,
      operation,
      safeTxGas: "23",
      baseGas: "29",
      gasPrice: "31",
      gasToken: zeroAddress,
      refundReceiver: recipient,
      nonce: "37",
    },
  });
}
function render(proposal = make()) {
  return renderToStaticMarkup(<SafeActivityDetails id="details" proposal={proposal} />);
}
function batch(entries: number): Hex {
  const packed = `00${recipient.slice(2)}${word(0)}${word(0)}`.repeat(entries);
  return `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(analyzeTransaction).mockClear();
});

describe("exact native Review amount presentation", () => {
  it.each([
    {
      value: "500000000000000001",
      currency: { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
      quantity: "0.500000000000000001",
      unit: "ETH",
    },
    {
      value: "1234567",
      currency: { nativeCurrencySymbol: "LOCAL", nativeCurrencyDecimals: 6 },
      quantity: "1.234567",
      unit: "LOCAL",
    },
    {
      value: ((1n << 256n) - 1n).toString(),
      currency: { nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
      quantity: "115792089237316195423570985008687907853269984665640564039457.584007913129639935",
      unit: "ETH",
    },
    {
      value: ((1n << 256n) - 1n).toString(),
      currency: undefined,
      quantity: "115792089237316195423570985008687907853269984665640564039457584007913129639935",
      unit: "native base units",
    },
  ])(
    "keeps every digit separate from its unit ($unit, $value)",
    ({ value, currency, quantity, unit }) => {
      const proposal = createProposal({
        chainId: 1,
        safe: "0x1111111111111111111111111111111111111111",
        transaction: {
          to: "0x2222222222222222222222222222222222222222",
          value,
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
      const before = JSON.stringify(proposal);
      const markup = renderToStaticMarkup(
        <TransactionExplanation
          explanation={decodeProposal(proposal)}
          nativeCurrency={currency}
          compact
          allowLookups={false}
        />,
      );
      expect(markup).toContain("explanation-heading-native");
      expect(markup).toContain(`<code class="explanation-heading-quantity">${quantity}</code>`);
      expect(markup).toContain(`<span class="explanation-heading-unit">${unit}</span>`);
      const amountId = /class="explanation-heading-amount" id="([^"]+)"/.exec(markup)?.[1];
      const headingId = /<h2 id="([^"]+)"/.exec(markup)?.[1];
      expect(amountId).toBeDefined();
      expect(headingId).toBeDefined();
      expect(markup).toContain(`aria-labelledby="${headingId} ${amountId}"`);
      expect(markup).toContain(`aria-describedby="${amountId}"`);
      expect(markup).toContain("<span>Send</span>");
      expect(markup).toContain("<dt>Recipient</dt>");
      expect(markup).not.toContain("<dt>Target</dt>");
      expect(markup).toContain(`<code>${target}</code>`);
      expect(markup).not.toContain("<details");
      expect(JSON.stringify(proposal)).toBe(before);
    },
  );
});

describe("offline imported calldata details", () => {
  it("binds the interpretation and all ten raw fields to the complete canonical proposal", () => {
    const proposal = make();
    const original = JSON.stringify(proposal);
    const fetcher = vi.spyOn(globalThis, "fetch");
    const markup = render(proposal);
    expect(markup).toContain("Transfer call");
    expect(markup).toContain("Possible ERC-20 candidate.");
    expect(markup).toContain("Quantity (base units)");
    expect(markup).toContain(recipient);
    expect(markup).toContain("Encoding only, not an execution result.");
    expect(markup).toContain(
      "Contract behavior, asset effects, source reports and current approvals are unverified.",
    );
    expect(markup).toContain('title="Signed field: nonce">Nonce</dt>');
    expect(markup).not.toContain("Nonce<code>nonce</code>");
    expect(markup).toContain(
      '<details class="explanation-candidates explanation-decoding-information">',
    );
    expect(markup).toContain("<summary>Decoding information</summary>");
    expect(markup).toContain('data-testid="activity-transaction-data"');
    expect(markup).toContain("<summary>Transaction data</summary>");
    expect(markup).not.toContain('class="explanation-icon"');
    expect(markup).not.toContain('class="explanation-footnote"');
    for (const [field, value] of Object.entries(proposal.transaction)) {
      expect(markup).toContain(`data-testid="review-${field}"`);
      expect(markup).toContain(String(value));
    }
    expect(markup).toContain('aria-label="Chain ID. Select exact value to copy."');
    expect(markup).toContain(`>${proposal.chainId}</code>`);
    expect(markup).toContain('aria-label="Safe address. Select exact value to copy."');
    expect(markup).toContain(`>${proposal.safe}</code>`);
    expect(markup).toContain(
      'aria-label="Stored Safe transaction hash. Select exact value to copy."',
    );
    expect(markup).toContain(`>${proposal.safeTxHash}</code>`);
    expect(markup.match(/class="transaction-copy-value"/g)).toHaveLength(9);
    expect(markup).toContain('aria-label="Operation. Select exact value to copy.">0</code>');
    expect(markup).toContain('<span class="transaction-field-meaning"> · CALL</span>');
    expect(markup).toContain('aria-label="Calldata, 68 bytes. Select exact value to copy."');
    expect(markup.match(/class="explanation-evidence"/g)).toHaveLength(1);
    expect(markup).toContain('class="explanation-meaning-grid"');
    expect(markup).not.toContain('data-testid="function-lookup"');
    expect(markup).not.toContain('data-testid="contract-abi-lookup"');
    expect(markup).not.toContain("Look up");
    expect(JSON.stringify(proposal)).toBe(original);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("keeps one exact disclosure between meaning and the supplied audit in DOM order", () => {
    const proposal = make(transfer, 1);
    const before = JSON.stringify(proposal);
    const fetcher = vi.spyOn(globalThis, "fetch");
    const markup = renderToStaticMarkup(
      <SafeActivityDetails
        id="details"
        proposal={proposal}
        audit={<section data-testid="audit-slot">Imported evidence remains unverified</section>}
      />,
    );
    const meaning = markup.indexOf('class="safe-activity-meaning"');
    const warning = markup.indexOf("Delegatecall runs target code using the Safe");
    const audit = markup.indexOf('data-testid="audit-slot"');
    const raw = markup.indexOf('data-testid="activity-transaction-data"');
    expect(meaning).toBeGreaterThan(-1);
    expect(warning).toBeGreaterThan(meaning);
    expect(raw).toBeGreaterThan(warning);
    expect(audit).toBeGreaterThan(raw);
    expect(markup.match(/data-testid="activity-transaction-data"/g)).toHaveLength(1);
    expect(markup.match(/data-testid="review-data"/g)).toHaveLength(1);
    expect(markup.match(/class="transaction-copy-value"/g)).toHaveLength(9);
    expect(markup).toContain(proposal.transaction.data);
    expect(markup).toContain(proposal.safeTxHash);
    expect(markup).toContain('aria-label="Calldata, 68 bytes. Select exact value to copy."');
    expect(JSON.stringify(proposal)).toBe(before);
    expect(analyzeTransaction).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    const standalone = render(proposal);
    expect(standalone).not.toContain("has-audit");
    expect(standalone).not.toContain('data-testid="audit-slot"');
    expect(standalone.match(/data-testid="activity-transaction-data"/g)).toHaveLength(1);
  });
  it("uses matching observed token metadata while retaining exact transfer base units", () => {
    const quantity = 22_384_558n;
    const proposal = make(`0xa9059cbb${addressWord}${word(quantity)}`);
    const snapshot = {
      chainId: proposal.chainId,
      safe: proposal.safe,
      token: proposal.transaction.to,
      blockNumber: "123",
      blockHash: `0x${"44".repeat(32)}`,
      balance: "1",
      decimals: 3,
      symbol: "HYPER",
    } as const;
    const markup = renderToStaticMarkup(
      <SafeActivityDetails id="details" proposal={proposal} tokenSnapshots={[snapshot]} />,
    );

    expect(markup).toContain('data-testid="explanation-observed-token-amount"');
    expect(markup).toContain("22,384.558 HYPER");
    expect(markup).toContain("<dt>Amount</dt>");
    expect(markup).not.toContain("Send <small>Quantity</small>");
    expect(markup).toContain("Observed token symbol and decimals");
    expect(markup).toContain(
      'aria-label="Amount, argument 2 (uint256). Exact base units">Exact base units',
    );
    expect(markup).toContain(`>${quantity}</code>`);

    const foreign = renderToStaticMarkup(
      <SafeActivityDetails
        id="foreign"
        proposal={proposal}
        tokenSnapshots={[{ ...snapshot, safe: recipient }]}
      />,
    );
    expect(foreign).not.toContain("HYPER");
    expect(foreign).not.toContain('data-testid="explanation-observed-token-amount"');
    expect(foreign).toContain("Quantity (base units)");
    expect(foreign).not.toContain("<dt>Amount</dt>");
    expect(foreign).toContain('class="decoded-argument-value"');
    expect(foreign).toContain(`>${quantity}</pre>`);
  });
  it("gives every expanded transaction unique exact-field labels", () => {
    const markup = renderToStaticMarkup(
      <>
        <SafeActivityDetails id="first" proposal={make()} />
        <SafeActivityDetails id="second" proposal={make("0x")} />
      </>,
    );
    const headingIds = [...markup.matchAll(/<h2 id="([^"]+)">Exact transaction<\/h2>/g)].map(
      (match) => match[1],
    );
    const dataIds = [...markup.matchAll(/<textarea id="([^"]+)"/g)].map((match) => match[1]);
    expect(headingIds).toHaveLength(2);
    expect(new Set(headingIds).size).toBe(2);
    expect(dataIds).toHaveLength(2);
    expect(new Set(dataIds).size).toBe(2);
    for (const id of headingIds) expect(markup).toContain(`aria-labelledby="${id}"`);
    for (const id of dataIds) expect(markup).toContain(`for="${id}"`);
  });
  it("discloses compact transfer identities while retaining full Review and Activity addresses", () => {
    const explanation = decodeProposal(make());
    const review = renderToStaticMarkup(<TransactionExplanation explanation={explanation} />);
    const activity = renderToStaticMarkup(
      <TransactionExplanation explanation={explanation} variant="activity" />,
    );

    expect(review).toContain(`<code>${target}</code>`);
    expect(review).toContain(`<code>${recipient}</code>`);
    for (const [index, address] of [target, recipient].entries()) {
      for (const markup of [review, activity]) {
        expect(markup).toContain(
          `aria-label="Show full address for ${address}. ${index === 0 ? "Target" : "Recipient, argument 1"} (address)"`,
        );
        expect(markup).toContain(`${address.slice(0, 6)}…${address.slice(-4)}`);
        expect(markup).toContain(`<code>${address}</code>`);
      }
    }
  });
  it.each([
    { quantity: 1_500_001n, observed: "1.500001 UNIT" },
    { quantity: 1_500_001n, observed: undefined },
    { quantity: (1n << 256n) - 1n, observed: undefined },
  ])(
    "leads transfer Review with exact quantity and recipient before its target ($observed)",
    ({ quantity, observed }) => {
      const proposal = make(`0xa9059cbb${addressWord}${word(quantity)}`);
      const before = JSON.stringify(proposal);
      const fetcher = vi.spyOn(globalThis, "fetch");
      const markup = renderToStaticMarkup(
        <TransactionExplanation
          explanation={decodeProposal(proposal)}
          observedTokenAmount={observed}
        />,
      );
      const label = observed ? "Amount" : "Quantity (base units)";
      const amountAt = markup.indexOf(`<dt>${label}</dt>`);
      const recipientAt = markup.indexOf("<dt>Recipient</dt>");
      const targetAt = markup.indexOf("<dt>Target</dt>");
      expect(amountAt).toBeGreaterThan(-1);
      expect(recipientAt).toBeGreaterThan(amountAt);
      expect(targetAt).toBeGreaterThan(recipientAt);
      expect(markup).toContain(`${label}, argument 2 (uint256).`);
      expect(markup).toContain(observed ? `>${quantity}</code>` : `>${quantity}</pre>`);
      if (observed) expect(markup).toContain(observed);
      else {
        expect(markup).not.toContain("Observed token symbol and decimals");
        expect(markup).not.toContain(" UNIT");
      }
      expect(markup).toContain(`<code>${recipient}</code>`);
      expect(markup).toContain(`<code>${target}</code>`);
      expect(markup).toContain("Transfer call");
      expect(markup).toContain(
        "Possible ERC-20 call. Token type, behavior and effects are unverified.",
      );
      expect(markup).toContain("<dt>Native value</dt>");
      expect(markup).toContain("19 native base units");
      expect(markup).not.toContain(" open=");
      expect(markup).not.toContain("<span>Send</span>");
      expect(JSON.stringify(proposal)).toBe(before);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("retains ordinary argument order and full identities for ambiguous or delegatecall interpretations", () => {
    const explanation = decodeProposal(make());
    const ambiguous = {
      ...explanation,
      root: {
        ...explanation.root,
        candidates: [...explanation.root.candidates, ...explanation.root.candidates],
      },
    };
    for (const input of [ambiguous, decodeProposal(make(transfer, 1))]) {
      const markup = renderToStaticMarkup(<TransactionExplanation explanation={input} />);
      expect(markup).not.toContain("review-transfer-arguments");
      expect(markup).not.toContain('class="explanation-address"');
      expect(markup.indexOf("<dt>Target</dt>")).toBeLessThan(markup.indexOf("<dt>Recipient</dt>"));
      expect(markup).toContain(`<code>${target}</code>`);
      expect(markup).toContain(`<code>${recipient}</code>`);
    }
  });
  it("refuses a replaced same-hash proposal while preserving its actual raw fields", () => {
    const original = make();
    expect(render(original)).toContain("Transfer call");
    const replaced = {
      ...original,
      transaction: { ...original.transaction, data: "0xdeadbeef" as Hex },
    };
    const markup = render(replaced);
    expect(markup).toContain('data-testid="activity-details-refusal"');
    expect(markup).toContain("Cannot decode these stored fields as a canonical proposal.");
    expect(markup).toContain("Raw transaction data is");
    expect(markup).toContain("available below.");
    expect(markup).toContain("0xdeadbeef");
    expect(markup).toContain(original.safeTxHash);
    expect(markup).not.toContain('data-testid="transaction-explanation"');
    expect(markup).not.toContain("Transfer call");
    expect(vi.mocked(analyzeTransaction)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(analyzeTransaction)).toHaveBeenNthCalledWith(1, original);
    expect(vi.mocked(analyzeTransaction)).toHaveBeenLastCalledWith(replaced);
    expect(vi.mocked(analyzeTransaction).mock.results[1]?.type).toBe("throw");
  });
  it.each([
    ["0x095ea7b3", "Approval call", "Amount or token ID", "ERC-20 / ERC-721"],
    ["0x23b872dd", "Transfer call", "Amount or token ID", "ERC-20 / ERC-721"],
  ] as const)("preserves selector ambiguity for %s", (selector, title, quantity, standards) => {
    const data: Hex =
      selector === "0x23b872dd"
        ? `${selector}${addressWord}${addressWord}${word(7)}`
        : `${selector}${addressWord}${word(7)}`;
    const markup = render(make(data));
    expect(markup).toContain(title);
    expect(markup).toContain(quantity);
    expect(markup).toContain(standards);
    expect(markup).toContain(
      '<details class="explanation-candidates explanation-decoding-information">',
    );
    expect(markup.match(/data-testid="explanation-candidate"/g)).toHaveLength(2);
    expect(markup).toContain("ERC-20 candidate");
    expect(markup).toContain("ERC-721 candidate");
    expect(markup).not.toContain("7 ETH");
  });
  it.each(["0xdeadbeef", "0x12"] as const)("keeps unknown or short %s bytes honest", (data) => {
    const markup = render(make(data));
    expect(markup).toContain("Contract call");
    expect(markup).toContain("No built-in candidate matches these bytes");
    expect(markup).toContain(data);
    expect(markup).not.toContain("Transfer call");
  });
  it("keeps delegatecall context and raw nonzero value separate from forwarded value", () => {
    const markup = render(make(transfer, 1));
    expect(markup).toContain("Delegatecall");
    expect(markup).toContain("Raw value field");
    expect(markup).toContain("not a separate native transfer");
    expect(markup).toContain("DELEGATECALL");
    expect(markup).not.toContain("Send 19");
  });
  it("refuses malformed candidate calldata without hiding the raw bytes", () => {
    const data: Hex = `${transfer}00`;
    const markup = render(make(data));
    expect(markup).toContain("not a canonical encoding");
    expect(markup).toContain(data);
    expect(markup).not.toContain("Transfer call");
  });
  it("labels bounded batch expansion as incomplete rather than a complete call count", () => {
    const markup = render(make(batch(128), 1));
    expect(markup).toContain("Possible batch");
    expect(markup).toContain("127 expanded calls · interpretation incomplete");
    expect(markup).toContain("shared 128 call limit");
    expect(markup).toContain(
      '<details class="explanation-encoded-calls" data-testid="explanation-encoded-calls">',
    );
    expect(markup).toContain("Encoded calls · 127");
    expect(markup.match(/data-testid="explanation-call"/g)).toHaveLength(127);
    expect(analyzeTransaction).toHaveBeenCalledTimes(1);
    expect(markup).toContain("Possible Safe MultiSend candidate.");
    expect(markup).not.toContain('data-testid="function-lookup"');
  });
  it.each([true, false])("only decodes summaries for an active pane (%s)", (active) => {
    const proposal = make();
    const callbacks = {
      onContinue: vi.fn(),
      onReview: vi.fn(),
      onClear: vi.fn(),
      onExportTransient: vi.fn(),
    };
    const row: SafeImportRow = {
      proposal,
      approvalCandidates: [],
      examinedApprovals: 0,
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
    };
    const fetcher = vi.spyOn(globalThis, "fetch");
    const markup = renderToStaticMarkup(
      <SafeActivity
        active={active}
        scope={{ chainId: proposal.chainId, safe }}
        busy={false}
        paused={false}
        account={{
          chainId: proposal.chainId,
          safe,
          entries: ["pending", "history"]
            .map<SafeImportPage>((kind, index) => ({
              schemaVersion: "safu.safe-import.v1",
              chainId: proposal.chainId,
              safe,
              kind: kind === "pending" ? "pending" : "history",
              offset: 0,
              source: "safe-transaction-service",
              retrievedAt: "2026-10-16T00:00:00Z",
              status: "ok",
              coverage: "source-page",
              rows: [
                {
                  ...row,
                  proposal: index === 0 ? proposal : make("0x"),
                  source: {
                    ...row.source,
                    isExecuted: kind === "history",
                    isSuccessful: kind === "history" ? true : null,
                  },
                },
              ],
              examined: 1,
              rejected: 0,
              duplicates: 0,
              nextOffset: null,
              hasMore: false,
            }))
            .map((page) => ({ role: "ordinary" as const, page })),
        }}
        {...callbacks}
      />,
    );
    expect(markup.match(/data-testid="toggle-activity-details"/g)).toHaveLength(2);
    expect(markup.match(/data-testid="toggle-activity-summary"/g)).toHaveLength(2);
    const rowControls =
      markup.match(/<a\b[^>]*data-testid="toggle-activity-(?:summary|details)"[^>]*>/g) ?? [];
    expect(rowControls).toHaveLength(4);
    for (const control of rowControls) expect(control).toContain('aria-expanded="false"');
    expect(markup).not.toContain('data-testid="activity-calldata-details"');
    expect(markup).toContain("Source reports success");
    expect(markup).toContain("not a checked receipt, asset effect or finality proof");
    expect(analyzeTransaction).toHaveBeenCalledTimes(active ? 2 : 0);
    if (active) {
      expect(markup).toContain("Token transfer");
      expect(markup).toContain('class="safe-activity-kind tx-row-title">Send</span>');
    } else {
      expect(markup).not.toContain("Token transfer");
      expect(markup).not.toContain('class="safe-activity-kind tx-row-title">Send</span>');
    }
    expect(fetcher).not.toHaveBeenCalled();
    for (const callback of Object.values(callbacks)) expect(callback).not.toHaveBeenCalled();
  });
});

describe("transaction explanation lookup policy", () => {
  it("groups known transfer Review tools behind one closed disclosure without hiding exact fields", () => {
    const proposal = make();
    const before = JSON.stringify(proposal);
    const fetcher = vi.spyOn(globalThis, "fetch");
    const markup = renderToStaticMarkup(
      <TransactionExplanation explanation={decodeProposal(proposal)} />,
    );
    expect(markup).toContain('data-testid="review-decoding-details"><summary>Decoding details');
    expect(markup.match(/<details/g)).toHaveLength(3);
    expect(markup).not.toContain(" open=");
    expect(markup).toContain("<h3>Calldata interpretation</h3>");
    const meaningIndex = markup.indexOf('class="explanation-meaning-grid"');
    expect(meaningIndex).toBeGreaterThan(0);
    const header = markup.slice(0, meaningIndex);
    expect(header).toContain("Transfer call");
    expect(header).toContain(">CALL</span>");
    expect(header).not.toContain("0xa9059cbb");
    expect(header).not.toContain("calldata bytes");
    const encoding =
      '<p class="explanation-evidence" data-testid="review-decoding-encoding">0xa9059cbb · 68 calldata bytes</p>';
    expect(markup).toContain(encoding);
    const decodingStart = markup.indexOf('data-testid="review-decoding-details"');
    expect(decodingStart).toBeGreaterThan(0);
    expect(markup.indexOf(encoding)).toBeGreaterThan(decodingStart);
    expect(markup.indexOf(encoding)).toBeLessThan(markup.indexOf("</details>", decodingStart));
    expect(markup).toContain("<h3>Function decode options</h3>");
    expect(markup).toContain("<h3>ABI decode options</h3>");
    expect(markup).toContain(
      "Possible ERC-20 call. Token type, behavior and effects are unverified.",
    );
    expect(markup).toContain(`<code>${target}</code>`);
    expect(markup).toContain(`<code>${recipient}</code>`);
    expect(markup).toContain("Quantity (base units)");
    expect(markup).toContain(
      'aria-label="Quantity (base units), argument 2 (uint256). Select exact value to copy.">7</pre>',
    );
    expect(markup).not.toContain('class="explanation-footnote"');
    expect(fetcher).not.toHaveBeenCalled();
    expect(JSON.stringify(proposal)).toBe(before);
  });
  it.each([
    {
      name: "unknown selector",
      proposal: make("0xdeadbeef"),
      allowLookups: true,
      headerDiagnostic: "0xdeadbeef · 4 calldata bytes",
    },
    {
      name: "truncated transfer",
      proposal: make("0xa9059cbb"),
      allowLookups: true,
      headerDiagnostic: "0xa9059cbb · 4 calldata bytes",
    },
    {
      name: "native transfer",
      proposal: make("0x"),
      allowLookups: true,
      headerDiagnostic: "Empty calldata",
    },
    {
      name: "delegatecall",
      proposal: make(transfer, 1),
      allowLookups: true,
      headerDiagnostic: "0xa9059cbb · 68 calldata bytes",
    },
    {
      name: "batch",
      proposal: make(batch(2)),
      allowLookups: true,
      headerDiagnostic: "2 calls in encoded order",
    },
    {
      name: "offline transfer",
      proposal: make(),
      allowLookups: false,
      headerDiagnostic: "0xa9059cbb · 68 calldata bytes",
    },
  ])(
    "retains the existing header and disclosure policy for $name",
    ({ proposal, allowLookups, headerDiagnostic }) => {
      const before = JSON.stringify(proposal);
      const fetcher = vi.spyOn(globalThis, "fetch");
      const markup = renderToStaticMarkup(
        <TransactionExplanation
          explanation={decodeProposal(proposal)}
          allowLookups={allowLookups}
        />,
      );
      const meaningIndex = markup.indexOf('class="explanation-meaning-grid"');
      expect(meaningIndex).toBeGreaterThan(0);
      const header = markup.slice(0, meaningIndex);
      expect(header).toContain(headerDiagnostic);
      expect(markup).not.toContain('data-testid="review-decoding-details"');
      expect(markup).not.toContain('data-testid="review-decoding-encoding"');
      expect(fetcher).not.toHaveBeenCalled();
      expect(JSON.stringify(proposal)).toBe(before);
    },
  );
  it("preserves existing interactive lookups by default and removes both in the offline consumer", () => {
    const explanation = decodeProposal(make());
    const existing = renderToStaticMarkup(<TransactionExplanation explanation={explanation} />);
    const offline = renderToStaticMarkup(
      <TransactionExplanation explanation={explanation} allowLookups={false} />,
    );
    expect(existing).toContain('data-testid="function-lookup"');
    expect(existing).toContain('data-testid="contract-abi-lookup"');
    expect(offline).not.toContain('data-testid="function-lookup"');
    expect(offline).not.toContain('data-testid="contract-abi-lookup"');
  });
});

describe("Activity expansion explanation admission", () => {
  const tick = () =>
    Array.from({ length: 8 }).reduce<Promise<void>>(
      (previous) => previous.then(() => undefined),
      Promise.resolve(),
    );
  it("does not mount a routed detail reader while its Activity pane is inactive", () => {
    const proposal = make();
    const imported = {
      schemaVersion: "safu.safe-import.v1",
      chainId: proposal.chainId,
      safe: proposal.safe,
      kind: "pending",
      offset: 0,
      source: "safe-transaction-service",
      retrievedAt: "2026-10-20T00:00:00Z",
      status: "ok",
      coverage: "source-page",
      rows: [
        {
          proposal,
          approvalCandidates: [],
          examinedApprovals: 0,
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
      ],
      examined: 1,
      rejected: 0,
      duplicates: 0,
      nextOffset: null,
      hasMore: false,
    } as const;
    const html = renderToStaticMarkup(
      <SafeActivity
        layout="transactions"
        active={false}
        selectedHash={proposal.safeTxHash}
        scope={{ chainId: proposal.chainId, safe: proposal.safe }}
        account={{
          chainId: proposal.chainId,
          safe: proposal.safe,
          entries: [safeImportPageSchema.parse(imported)].map((page) => ({
            role: "ordinary" as const,
            page,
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
    expect(html).not.toContain('data-testid="activity-calldata-details"');
  });
  it("gives simultaneous explanation regions distinct accessible heading identities", () => {
    const html = renderToStaticMarkup(
      <>
        <SafeActivityDetails id="first" proposal={make()} />
        <SafeActivityDetails id="second" proposal={make("0x")} />
      </>,
    );
    const labelGroups = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map(
      (match) => match[1] ?? "",
    );
    expect(labelGroups.length).toBeGreaterThanOrEqual(2);
    const labels = labelGroups.flatMap((group) => group.trim().split(/\s+/));
    expect(new Set(labels).size).toBe(labels.length);
    for (const label of labels) expect(html).toContain(`id="${label}"`);
  });
  it("serializes simultaneous rows and reuses canonical per-row results without sharing mutable snapshots", async () => {
    const first = make();
    const second = make("0x");
    let release: (() => void) | undefined;
    const read = vi.fn(async (proposal: SafeProposal) => {
      if (proposal.safeTxHash === first.safeTxHash)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return decodeProposal(proposal);
    });
    const reader = createActivityExplanationReader(read);
    const a = reader.read(first, new AbortController().signal);
    const b = reader.read(second, new AbortController().signal);
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    release?.();
    const [firstResult, secondResult] = await Promise.all([a, b]);
    expect(firstResult?.safeTxHash).toBe(first.safeTxHash);
    expect(secondResult?.safeTxHash).toBe(second.safeTxHash);
    expect(read).toHaveBeenCalledTimes(2);
    if (!firstResult) throw new Error("Missing explanation");
    firstResult.transaction.data = "0xdeadbeef";
    expect((await reader.read(first, new AbortController().signal))?.transaction.data).toBe(
      transfer,
    );
    expect(read).toHaveBeenCalledTimes(2);
    reader.clear();
  });
  it("removes collapsed or expired queued rows and never starts them after the active read settles", async () => {
    let release: (() => void) | undefined;
    const read = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return undefined;
    });
    const reader = createActivityExplanationReader(read);
    const active = reader.read(make(), new AbortController().signal);
    const collapsed = new AbortController();
    const queued = reader.read(make("0x"), collapsed.signal);
    await tick();
    collapsed.abort();
    await expect(queued).resolves.toBeUndefined();
    release?.();
    await active;
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    reader.clear();
  });
  it("retains the active transport slot after caller abort until an uncooperative read actually settles", async () => {
    let release: (() => void) | undefined;
    const read = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return undefined;
    });
    const reader = createActivityExplanationReader(read);
    const first = new AbortController();
    const a = reader.read(make(), first.signal);
    await tick();
    first.abort();
    await expect(a).resolves.toBeUndefined();
    const second = new AbortController();
    const b = reader.read(make("0x"), second.signal);
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    second.abort();
    await b;
    release?.();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    reader.clear();
  });
  it("disposes active and queued work without starting a stale request or retaining its result", async () => {
    let release: (() => void) | undefined;
    let transportSignal: AbortSignal | undefined;
    const read = vi.fn(async (proposal: SafeProposal, signal: AbortSignal) => {
      transportSignal = signal;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return decodeProposal(proposal);
    });
    const reader = createActivityExplanationReader(read);
    const a = reader.read(make(), new AbortController().signal);
    const b = reader.read(make("0x"), new AbortController().signal);
    await tick();
    reader.clear();
    expect(transportSignal?.aborted).toBe(true);
    await expect(Promise.all([a, b])).resolves.toEqual([undefined, undefined]);
    release?.();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    const restored = reader.read(make(), new AbortController().signal);
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    reader.clear();
    await restored;
    release?.();
    await tick();
  });
  it("retains occupancy across view changes and ignores late cleanup from the previous view", async () => {
    let release: (() => void) | undefined;
    const read = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return undefined;
    });
    const reader = createActivityExplanationReader(read);
    const a = reader.read(make(), new AbortController().signal, "pending");
    await tick();
    reader.clear("pending");
    const b = reader.read(make("0x"), new AbortController().signal, "history");
    reader.clear("pending");
    await expect(a).resolves.toBeUndefined();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
    release?.();
    await tick();
    expect(read).toHaveBeenCalledTimes(2);
    reader.clear("history");
    await expect(b).resolves.toBeUndefined();
    release?.();
    await tick();
  });
  it("caps completed canonical cache entries without evicting them to start more work", async () => {
    const read = vi.fn(async () => undefined);
    const reader = createActivityExplanationReader(read);
    const first = make();
    await Array.from({ length: 40 }, (_, nonce) => nonce).reduce<Promise<void>>(
      async (previous, nonce) => {
        await previous;
        const proposal = createProposal({
          chainId: first.chainId,
          safe: first.safe,
          transaction: { ...first.transaction, nonce: String(nonce) },
        });
        await reader.read(proposal, new AbortController().signal);
        await tick();
      },
      Promise.resolve(),
    );
    expect(read).toHaveBeenCalledTimes(40);
    const overflow = createProposal({
      chainId: first.chainId,
      safe: first.safe,
      transaction: { ...first.transaction, nonce: "40" },
    });
    await expect(reader.read(overflow, new AbortController().signal)).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(40);
    reader.clear();
  });
  it("shares the existing five-second lifetime between queued waiting and active transport", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), milliseconds);
      return controller.signal;
    });
    let release: (() => void) | undefined;
    const started: { time: number; signal: AbortSignal }[] = [];
    const read = vi.fn(async (_proposal: SafeProposal, signal: AbortSignal) => {
      started.push({ time: Date.now(), signal });
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return undefined;
    });
    const reader = createActivityExplanationReader(read);
    try {
      const beginning = Date.now();
      const first = reader.read(make(), new AbortController().signal);
      await tick();
      await vi.advanceTimersByTimeAsync(1000);
      const second = reader.read(make("0x"), new AbortController().signal);
      await vi.advanceTimersByTimeAsync(3000);
      release?.();
      await first;
      await tick();
      expect(started.map(({ time }) => time - beginning)).toEqual([0, 4000]);
      await vi.advanceTimersByTimeAsync(1999);
      expect(started[1]?.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(second).resolves.toBeUndefined();
      expect(started[1]?.signal.aborted).toBe(true);
      // No fresh five-second window was granted when the queued read started.
      release?.();
      await tick();
    } finally {
      reader.clear();
      vi.useRealTimers();
    }
  });
  it("bounds admission to the existing forty-row maximum and refuses an already aborted caller without I/O", async () => {
    let release: (() => void) | undefined;
    const read = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return undefined;
    });
    const reader = createActivityExplanationReader(read);
    const signal = new AbortController();
    const jobs = Array.from({ length: 40 }, () => reader.read(make(), signal.signal));
    await tick();
    await expect(reader.read(make(), new AbortController().signal)).resolves.toBeUndefined();
    const aborted = new AbortController();
    aborted.abort();
    await expect(reader.read(make(), aborted.signal)).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    reader.clear();
    await Promise.all(jobs);
    release?.();
    await tick();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

it("leads Activity transfer details with quantity while preserving candidate and exact fields", () => {
  const input = make();
  const original = JSON.stringify(input);
  const fetcher = vi.spyOn(globalThis, "fetch");
  const html = render(input);
  expect(html).toContain('data-testid="activity-transfer-lead"');
  expect(html).toContain("Send <small>Quantity (base units)</small>");
  expect(html.match(/>7<\/pre>/g)).toHaveLength(1);
  expect(html).toContain("Calldata interpretation");
  expect(html).toContain("Transfer call");
  expect(html).toContain(recipient);
  expect(html).toContain(target);
  expect(html).toContain(input.transaction.data);
  expect(html).toContain('data-testid="review-value"');
  expect(JSON.stringify(input)).toBe(original);
  expect(fetcher).not.toHaveBeenCalled();
  const review = renderToStaticMarkup(
    <TransactionExplanation explanation={decodeProposal(input)} />,
  );
  expect(review).not.toContain('data-testid="activity-transfer-lead"');
  expect(render(make(transfer, 1))).not.toContain('data-testid="activity-transfer-lead"');
});

it("distinguishes eligible scoped token reads from unavailable metadata without changing the proposal", () => {
  const proposal = createProposal({
    chainId: 31337,
    safe,
    transaction: { ...make().transaction, value: "0" },
  });
  const reference: SafeTokenReference = { chainId: proposal.chainId, safe, token: target };
  const snapshot: SafeTokenSnapshot = {
    ...reference,
    blockNumber: "123",
    blockHash: `0x${"44".repeat(32)}`,
    balance: "1",
    decimals: 0,
    symbol: "UNIT",
  };
  const page = safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: proposal.chainId,
    safe,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: [
      {
        proposal,
        approvalCandidates: [],
        examinedApprovals: 0,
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
    ],
    examined: 1,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
  const original = JSON.stringify(page);
  const fetcher = vi.spyOn(globalThis, "fetch");
  const callbacks = {
    onContinue: vi.fn(),
    onReview: vi.fn(),
    onClear: vi.fn(),
    onExportTransient: vi.fn(),
  };
  const list = (
    pendingTokenReads: readonly SafeTokenReference[],
    tokenSnapshots: readonly SafeTokenSnapshot[] = [],
    active = true,
  ) =>
    renderToStaticMarkup(
      <SafeActivity
        scope={{ chainId: proposal.chainId, safe }}
        account={{ chainId: proposal.chainId, safe, entries: [{ role: "ordinary", page }] }}
        layout="transactions"
        selectedKind="pending"
        pendingTokenReads={pendingTokenReads}
        tokenSnapshots={tokenSnapshots}
        active={active}
        busy={false}
        paused={false}
        {...callbacks}
      />,
    );
  const loading = list([reference]);
  expect(loading).toContain("Loading amount…");
  expect(loading).toContain('aria-busy="true"');
  expect(loading).toContain('data-transfer="true"');
  expect(loading).not.toContain("Token amount unavailable");
  const refusedPending: readonly (readonly SafeTokenReference[])[] = [
    [],
    [{ ...reference, chainId: 1 }],
    [{ ...reference, safe: recipient }],
    [{ ...reference, token: recipient }],
  ];
  for (const pending of refusedPending) {
    const unavailable = list(pending);
    expect(unavailable).toContain("Token amount unavailable");
    expect(unavailable).not.toContain("Loading amount…");
  }
  expect(list([reference], [], false)).not.toContain("Loading amount…");
  const observed = list([reference], [snapshot]);
  expect(observed).toContain("7 UNIT");
  expect(observed).not.toContain("Loading amount…");
  const foreign = list([], [{ ...snapshot, safe: recipient }]);
  expect(foreign).toContain("Token amount unavailable");
  expect(foreign).not.toContain("7 UNIT");
  expect(JSON.stringify(page)).toBe(original);
  expect(fetcher).not.toHaveBeenCalled();
  for (const callback of Object.values(callbacks)) expect(callback).not.toHaveBeenCalled();
});
