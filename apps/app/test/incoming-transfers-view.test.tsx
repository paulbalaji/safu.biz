import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { getAddress, numberToHex } from "viem";
import {
  safeTransferActivityPageSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import {
  IncomingTransferRow as ReceivedHistoryRow,
  IncomingTransfersView,
} from "../src/components/IncomingTransfers.js";

const safe = "0x1111111111111111111111111111111111111111";
const sender = "0x2222222222222222222222222222222222222222";
const token = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdefabcd");
const firstHash = `0x${"12".repeat(32)}` as const;
const secondHash = `0x${"34".repeat(32)}` as const;
const stamp = "2026-10-18T01:00:00Z";
const scope = { chainId: 1, safe } as const;
function page(overrides: Partial<SafeTransferActivityPage> = {}) {
  return safeTransferActivityPageSchema.parse({
    schemaVersion: "safu.safe-transfer-activity.v1",
    ...scope,
    source: "safe-transaction-service",
    retrievedAt: stamp,
    status: "ok",
    coverage: "newest-source-page",
    sourceCount: 3,
    rows: [
      {
        type: "native",
        transactionHash: firstHash,
        executionDate: stamp,
        blockNumber: "42",
        from: safe,
        to: safe,
        value: "1000000000000000001",
        identity: { kind: "trace", traceAddress: [] },
        token: null,
      },
      {
        type: "erc20",
        transactionHash: secondHash,
        executionDate: stamp,
        blockNumber: "43",
        from: sender,
        to: safe,
        value: "1234567",
        identity: { kind: "log", logIndex: 7 },
        token: {
          address: token,
          metadata: {
            source: "safe-transaction-service",
            name: "Synthetic USD",
            symbol: "SUSD",
            decimals: 6,
          },
        },
      },
      {
        type: "erc20",
        transactionHash: `0x${"56".repeat(32)}`,
        executionDate: stamp,
        blockNumber: "44",
        from: sender,
        to: safe,
        value: "999999999999999999999999999999999999999999999",
        identity: { kind: "log", logIndex: 8 },
        token: { address: token, metadata: null },
      },
    ],
    examined: 3,
    rejected: 0,
    unsupported: 0,
    duplicates: 0,
    conflicts: 0,
    hasMore: false,
    partial: false,
    ...overrides,
  });
}
function markup(input = page(), transactionUrl?: (hash: string) => string) {
  return renderToStaticMarkup(
    <IncomingTransfersView
      state={{ kind: "ready", page: input, stale: false, refreshing: false }}
      scope={scope}
      currency={{ chainId: 1, nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
      transactionUrl={transactionUrl}
    />,
  );
}

describe("incoming transfer compact History rows", () => {
  it("shows readable amounts and sender context without huge raw values in row summaries", () => {
    const html = markup();
    expect(html.match(/data-testid="incoming-transfer-row"/g)).toHaveLength(3);
    expect(html).toContain("1 ETH");
    expect(html).toContain("1.2345 SUSD");
    expect(html).toContain("Unknown units");
    expect(html).toContain("Self-transfer");
    expect(html).toContain("Received from");
    const summaries = [
      ...html.matchAll(/<summary class="incoming-transfer-summary">([\s\S]*?)<\/summary>/g),
    ]
      .map((match) => match[1])
      .join("\n");
    expect(html.match(/<summary class="incoming-transfer-summary">/g)).toHaveLength(3);
    expect(summaries).not.toContain("999999999999999999999999999999999999999999999");
    expect(summaries).not.toContain("Source-reported transfer details");
  });

  it("keeps exact values, transaction identity and source limits in collapsed details", () => {
    const html = markup(page(), (hash) => `https://explorer.invalid/tx/${hash}`);
    expect(html).toContain("1.000000000000000001 ETH");
    expect(html).toContain("1.234567 SUSD");
    expect(html).toContain("Exact raw value");
    expect(html).toContain("Root trace");
    expect(html).toContain("Log index 7");
    expect(html).toContain("Source-reported block 43");
    expect(html).toContain(firstHash);
    expect(html).toContain(`href="https://explorer.invalid/tx/${firstHash}"`);
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain("not a checked receipt, balance or finality proof");
  });

  it("refuses unsafe transaction links and scopes empty and partial language to the source page", () => {
    expect(markup(page(), () => "javascript:alert(1)")).not.toContain("javascript:");
    expect(markup(page(), () => "https://explorer.invalid/tx/0xdead")).not.toContain(
      "explorer.invalid",
    );
    const empty = page({ sourceCount: 0, rows: [], examined: 0 });
    expect(markup(empty)).toContain("bounded source page");
    expect(markup(empty)).not.toContain("No transaction history");
    const partial = page({ sourceCount: 4, hasMore: true, partial: true });
    expect(markup(partial)).toContain("This source page is partial");
  });

  it("keeps unavailable observations distinct from an empty successful page", () => {
    const unavailable = safeTransferActivityPageSchema.parse({
      ...page(),
      status: "unavailable",
      sourceCount: null,
      rows: [],
      examined: 0,
      hasMore: false,
      partial: true,
    });
    const html = markup(unavailable);
    expect(html).toContain("source is unavailable");
    expect(html).not.toContain("No incoming native");
  });

  it.each([
    { reason: "rejected", sourceCount: 1, examined: 1, rejected: 1 },
    { reason: "unsupported", sourceCount: 1, examined: 1, unsupported: 1 },
    { reason: "conflicting", sourceCount: 2, examined: 2, conflicts: 2 },
    { reason: "more source records", sourceCount: 9, examined: 8, rejected: 8, hasMore: true },
  ])(
    "keeps omission evidence when $reason leaves no visible rows",
    ({ reason: _reason, ...fields }) => {
      const html = markup(page({ ...fields, rows: [], partial: true }));
      expect(html).toContain("This source page is partial");
      expect(html).not.toContain("No incoming native");
    },
  );

  it("keeps all eight bounded incoming rows available to chronological History", () => {
    const initial = page();
    const sourceRow = initial.rows[1];
    if (sourceRow?.type !== "erc20") throw new Error("Missing ERC-20 fixture");
    const extra = Array.from({ length: 5 }, (_, index) => ({
      ...sourceRow,
      transactionHash: numberToHex(index + 65, { size: 32 }),
      identity: { kind: "log" as const, logIndex: index + 20 },
    }));
    const html = markup(
      page({
        sourceCount: 8,
        rows: [...initial.rows, ...extra],
        examined: 8,
      }),
    );
    expect(html).not.toContain("Show all 8 received transfers");
    const firstList = /aria-label="Recent incoming transfers">([\s\S]*?)<\/ul>/.exec(html)?.[1];
    expect(firstList?.match(/data-testid="incoming-transfer-row"/g)).toHaveLength(8);
    expect(html.match(/data-testid="incoming-transfer-row"/g)).toHaveLength(8);
  });
});

it("renders exact incoming detail identity without proposal actions", async () => {
  const { IncomingTransferRow } = await import("../src/components/IncomingTransfers.js");
  const row = page().rows[1];
  if (!row) throw new Error("Missing transfer");
  const currentSafe = { ...scope, nonce: "7", owners: [sender], threshold: 1 };
  const html = renderToStaticMarkup(<IncomingTransferRow row={row} scope={currentSafe} selected />);
  expect(html).toContain(`/transactions/history/incoming/${secondHash}/log/7`);
  expect(html).toContain('class="incoming-transfer-details" open=""');
  expect(html).toContain("Log index 7");
  expect(html).toContain("Source-reported execution");
  expect(html).not.toContain("open-imported-proposal");
  expect(html).not.toContain("prepare-rejection");
});

it("keeps a cold unavailable incoming reference separate from a missing proposal", async () => {
  const { SafeActivity } = await import("../src/components/SafeActivity.js");
  const html = renderToStaticMarkup(
    <SafeActivity
      layout="transactions"
      selectedKind="history"
      scope={scope}
      selectedIncoming={{
        ...scope,
        transactionHash: secondHash,
        identity: { kind: "log", logIndex: 99 },
      }}
      busy={false}
      paused={false}
      onContinue={() => {}}
      onReview={() => {}}
      onClear={() => {}}
      onExportTransient={() => {}}
    />,
  );
  expect(html).toContain("incoming-unavailable");
  expect(html).toContain("No matching source observation is available yet");
  expect(html).toContain(`/transactions/history/incoming/${secondHash}/log/99`);
  expect(html).not.toContain("Import its transaction file");
  expect(html).not.toContain('data-testid="open-imported-proposal"');
  expect(html).not.toContain('data-testid="continue-safe-activity-history"');
});

it("keeps partial, stale and failed compact observations visible outside their disclosure", () => {
  const partial = page({ sourceCount: 4, partial: true, hasMore: true });
  for (const item of [
    { stale: false, refreshing: false, expected: "Partial source page" },
    { stale: true, refreshing: false, expected: "Previous page; refresh incomplete" },
    { stale: true, refreshing: true, expected: "Previous page; updating" },
  ]) {
    const html = renderToStaticMarkup(
      <IncomingTransfersView
        scope={scope}
        hideRows
        state={{ kind: "ready", page: partial, stale: item.stale, refreshing: item.refreshing }}
      />,
    );
    const visible = /<p class="incoming-transfers-status"[^>]*>([\s\S]*?)<\/p>/.exec(html)?.[1];
    expect(visible).toContain(item.expected);
    expect(html).toContain("3 examined");
    expect(html).toContain("older incoming pages are not fetched");
    expect(html).not.toContain('open=""');
    expect(html).not.toContain("No incoming native");
  }
  const failed = renderToStaticMarkup(
    <IncomingTransfersView scope={scope} hideRows state={{ kind: "error" }} />,
  );
  expect(failed).toContain("Incoming source unavailable");
  expect(failed).not.toContain("None in newest");
});

it.each([
  {
    name: "not imported",
    status: "ok",
    rejected: 0,
    duplicates: 0,
    stored: false,
    message: "Multisig history not imported.",
  },
  {
    name: "source refusal",
    status: "unavailable",
    rejected: 0,
    duplicates: 0,
    stored: true,
    message: "The source could not return this page.",
  },
  {
    name: "invalid multisig rows",
    status: "ok",
    rejected: 1,
    duplicates: 0,
    stored: true,
    message: "invalid source",
  },
  {
    name: "duplicate multisig rows",
    status: "ok",
    rejected: 0,
    duplicates: 1,
    stored: true,
    message: "duplicate source",
  },
  {
    name: "empty multisig page",
    status: "ok",
    rejected: 0,
    duplicates: 0,
    stored: true,
    message: "multisig records",
  },
])(
  "scopes $name status to ordinary History, preserving the incoming observation state",
  async ({ status, rejected, duplicates, stored, message }) => {
    const { SafeActivity } = await import("../src/components/SafeActivity.js");
    const multisig = safeImportPageSchema.parse({
      schemaVersion: "safu.safe-import.v1",
      ...scope,
      kind: "history",
      offset: 0,
      source: "safe-transaction-service",
      retrievedAt: stamp,
      status,
      coverage: "source-page",
      rows: [],
      examined: rejected + duplicates,
      rejected,
      duplicates,
      nextOffset: null,
      hasMore: false,
    });
    const props = {
      layout: "transactions" as const,
      selectedKind: "history" as const,
      scope,
      account: { ...scope, entries: stored ? [{ role: "ordinary" as const, page: multisig }] : [] },
      busy: false,
      paused: false,
      onContinue() {},
      onReview() {},
      onClear() {},
      onExportTransient() {},
    };
    const ordinary = renderToStaticMarkup(<SafeActivity {...props} />);
    expect(ordinary).toContain(message);
    const incoming = renderToStaticMarkup(
      <SafeActivity
        {...props}
        selectedIncoming={{
          ...scope,
          transactionHash: secondHash,
          identity: { kind: "log", logIndex: 7 },
        }}
      />,
    );
    expect(incoming).not.toContain(message);
    expect(incoming).not.toContain("This category was not imported.");
    expect(incoming).toContain("Incoming not yet observed");
    expect(incoming).toContain("No matching source observation is available yet");
    expect(incoming).not.toContain('data-testid="continue-safe-activity-history"');
  },
);

describe("unified received History summary", () => {
  it("uses only curated chain and contract artwork while preserving unknown units and exact sender fields", () => {
    const native = page().rows[0];
    const erc20 = page().rows[1];
    if (!native || erc20?.type !== "erc20") throw new Error("Missing incoming fixtures");
    const currency = { chainId: 1, nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 };
    const nativeHtml = renderToStaticMarkup(
      <ReceivedHistoryRow row={native} scope={scope} currency={currency} layout="transactions" />,
    );
    expect(nativeHtml).toContain('src="/logos/chains/ethereum.svg"');
    const wrongCurrency = renderToStaticMarkup(
      <ReceivedHistoryRow
        row={native}
        scope={scope}
        currency={{ ...currency, chainId: 8453 }}
        layout="transactions"
      />,
    );
    expect(wrongCurrency).toContain("Unknown units");
    expect(wrongCurrency).not.toContain("/logos/chains/ethereum.svg");
    const knownContract = {
      ...erc20,
      token: {
        ...erc20.token,
        address: getAddress("0x93a2db22b7c736b341c32ff666307f4a9ed910f5"),
        metadata: {
          ...erc20.token.metadata,
          source: "safe-transaction-service" as const,
          name: "Untrusted name",
          symbol: "DAI",
          decimals: 6,
        },
      },
    };
    const known = renderToStaticMarkup(
      <ReceivedHistoryRow row={knownContract} scope={scope} layout="transactions" />,
    );
    expect(known).toContain('src="/logos/tokens/hyper-ethereum.svg"');
    expect(known).not.toContain('src="/logos/tokens/dai.svg"');
    expect(known).toContain(`data-testid="incoming-transfer-full-sender"><code>${sender}</code>`);
    expect(known).toContain(`Recipient <code>${safe}</code>`);
    expect(known).toContain("Exact raw value");
    const otherChain = renderToStaticMarkup(
      <ReceivedHistoryRow
        row={knownContract}
        scope={{ ...scope, chainId: 8453 }}
        layout="transactions"
      />,
    );
    expect(otherChain).not.toContain("/logos/tokens/hyper-ethereum.svg");
    const unknownContract = renderToStaticMarkup(
      <ReceivedHistoryRow row={erc20} scope={scope} layout="transactions" />,
    );
    expect(unknownContract).not.toContain("<img");
  });

  it("puts direction and sender before the full amount, retaining canonical detail identity and source time", () => {
    const transfer = page().rows[1];
    if (!transfer) throw new Error("Missing synthetic transfer");
    const before = JSON.stringify(transfer);
    const html = renderToStaticMarkup(
      <ReceivedHistoryRow row={transfer} scope={scope} layout="transactions" />,
    );
    const summary = /<summary class="incoming-transfer-summary">([\s\S]*?)<\/summary>/.exec(
      html,
    )?.[1];
    expect(summary).toBeDefined();
    expect(summary?.indexOf("Received from")).toBeLessThan(summary?.indexOf("1.2345 SUSD") ?? 0);
    expect(summary).toContain("0x2222…2222");
    expect(summary).toContain(`dateTime="${stamp}"`);
    expect(summary).toContain(`title="Source-reported execution: ${stamp}"`);
    expect(summary).not.toContain("18 Oct");
    expect(summary).toContain(`/transactions/history/incoming/${secondHash}/log/7`);
    expect(html).toContain("1.234567 SUSD");
    expect(html).toContain("not a checked receipt, balance or finality proof");
    expect(html).not.toContain("Reported success");
    expect(JSON.stringify(transfer)).toBe(before);
  });

  it("preserves standalone dated context, self-transfer identity and independent disclosure selection", () => {
    const transfer = page().rows[0];
    if (!transfer) throw new Error("Missing synthetic transfer");
    const standalone = renderToStaticMarkup(<ReceivedHistoryRow row={transfer} scope={scope} />);
    const selected = renderToStaticMarkup(
      <ReceivedHistoryRow row={transfer} scope={scope} layout="transactions" selected />,
    );
    const summary = /<summary class="incoming-transfer-summary">([\s\S]*?)<\/summary>/.exec(
      standalone,
    )?.[1];
    expect(summary).toContain("18 Oct");
    expect(summary).toContain("Self-transfer");
    expect(summary).not.toContain("incoming-transfer-direction");
    expect(standalone).not.toContain('class="incoming-transfer-details" open=""');
    expect(selected).toContain('class="incoming-transfer-details" open=""');
    expect(selected).toContain(`/transactions/history/incoming/${firstHash}/trace/root`);
  });
});

it.each([0, 1, 2])(
  "keeps incoming row %s meaning and provenance visible outside initially closed Transfer data",
  (index) => {
    const transfer = page().rows[index];
    if (!transfer) throw new Error("Missing incoming fixture");
    const html = renderToStaticMarkup(
      <ReceivedHistoryRow
        row={transfer}
        scope={scope}
        currency={{ chainId: 1, nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 }}
        layout="transactions"
        selected
        transactionUrl={(hash) => `https://explorer.invalid/tx/${hash}`}
      />,
    );
    const data =
      /<details class="disclosure incoming-transfer-data" data-testid="incoming-transfer-data">([\s\S]*?)<\/details>/.exec(
        html,
      );
    expect(data).not.toBeNull();
    if (!data) throw new Error("Missing closed technical disclosure");
    const outside = html.replace(data[0], "");
    expect(outside).toContain('data-testid="incoming-transfer-exact-amount"');
    expect(outside).toContain(`Recipient <code>${transfer.to}</code>`);
    expect(outside).toContain(transfer.from);
    expect(outside).toContain("Reported");
    expect(outside).toContain("not a checked receipt, balance or finality proof");
    expect(outside).not.toContain("Exact raw value");
    expect(outside).not.toContain("Source-reported block");
    expect(outside).not.toContain(
      'aria-label="Incoming transfer transaction hash. Select to copy."',
    );
    expect(data[1]).toContain(transfer.value);
    expect(data[1]).toContain(transfer.transactionHash);
    expect(data[1]).toContain("Source-reported execution");
    expect(data[1]).toContain('target="_blank" rel="noopener noreferrer"');
    if (transfer.type === "erc20") expect(data[1]).toContain(transfer.token.address);
    if (index === 2) expect(outside).toContain("Unknown units");
  },
);

it("shows the actual incoming recipient field rather than inferring it from selected scope", () => {
  const transfer = page().rows[1];
  if (!transfer) throw new Error("Missing incoming fixture");
  const html = renderToStaticMarkup(
    <ReceivedHistoryRow
      row={{ ...transfer, to: sender }}
      scope={scope}
      layout="transactions"
      selected
    />,
  );
  expect(html).toContain(`Recipient <code>${sender}</code>`);
  expect(html).not.toContain(`Recipient <code>${scope.safe}</code>`);
});
