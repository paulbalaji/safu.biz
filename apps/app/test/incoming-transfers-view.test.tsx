import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { getAddress, numberToHex } from "viem";
import {
  safeTransferActivityPageSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import { IncomingTransfersView } from "../src/components/IncomingTransfers.js";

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
    expect(html).toContain("≈1 ETH");
    expect(html).toContain("≈1.2345 SUSD");
    expect(html).toContain("Unknown units");
    expect(html).toContain("Self-transfer");
    expect(html).toContain("Received from");
    const summaries = [
      ...html.matchAll(/<div class="incoming-transfer-summary">([\s\S]*?)<\/div>/g),
    ]
      .map((match) => match[1])
      .join("\n");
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

  it("keeps the initial History slice to three rows and discloses the remaining bounded page", () => {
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
    expect(html).toContain("Show all 8 received transfers");
    const firstList = /aria-label="Recent incoming transfers">([\s\S]*?)<\/ul>/.exec(html)?.[1];
    expect(firstList?.match(/data-testid="incoming-transfer-row"/g)).toHaveLength(3);
    expect(html.match(/data-testid="incoming-transfer-row"/g)).toHaveLength(8);
  });
});
