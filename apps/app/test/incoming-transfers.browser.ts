import assert from "node:assert/strict";
import { assertTextFieldSelection } from "./account-ui-fixture.js";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, relative, resolve } from "node:path";
import { chromium, webkit, type Locator, type Page, type Route } from "playwright";
import { safeTransferActivityPageSchema } from "@safu/core/safe-transfer-activity";
import { contractAbiEvidenceSchema, createProposal, normalizeContractAbi } from "@safu/core";
import {
  EIP1967_IMPLEMENTATION_SLOT,
  eip1967ImplementationAbiEvidenceSchema,
} from "@safu/core/implementation-abi";
import { zeroAddress, encodeFunctionData, erc20Abi, keccak256, type Address } from "viem";
import { safeImportPageSchema, safeImportRowSchema } from "@safu/core/safe-import";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";

const dist = resolve(import.meta.dirname, "../dist");
const reportPath = process.env.SAFU_INCOMING_TRANSFERS_REPORT;
const screenshotDirectory = reportPath ? dirname(resolve(reportPath)) : "/tmp";
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" as const };
const sender = "0x2222222222222222222222222222222222222222";
// Keep relative source dates and job TTLs on the native clock in every document.
const now = Date.now();
function unmatchedAbi(address: Address) {
  return contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address,
    blockNumber: "1",
    blockHash: `0x${"ab".repeat(32)}`,
    runtimeCodeHash: keccak256("0x6000"),
    ...normalizeContractAbi([]),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: new Date(now).toISOString(),
    },
  });
}
const implementation = "0x3333333333333333333333333333333333333333";
const unmatchedImplementation = eip1967ImplementationAbiEvidenceSchema.parse({
  schemaVersion: "safu.implementation-abi.v1",
  chainId: 1,
  target: sender,
  targetRuntimeCodeHash: keccak256("0x6000"),
  blockNumber: "1",
  blockHash: `0x${"ab".repeat(32)}`,
  slot: EIP1967_IMPLEMENTATION_SLOT,
  slotWord: `0x${"0".repeat(24)}${implementation.slice(2)}`,
  implementation,
  dispatch: "unverified",
  implementationAbi: unmatchedAbi(implementation),
});
const transfer = safeTransferActivityPageSchema.parse({
  schemaVersion: "safu.safe-transfer-activity.v1",
  ...scope,
  source: "safe-transaction-service",
  retrievedAt: new Date(now).toISOString(),
  status: "ok",
  coverage: "newest-source-page",
  sourceCount: 1,
  rows: [
    {
      type: "native",
      transactionHash: `0x${"12".repeat(32)}`,
      executionDate: new Date(now - 60_000).toISOString(),
      blockNumber: "42",
      from: sender,
      to: scope.safe,
      value: "1000000000000000000",
      identity: { kind: "trace", traceAddress: [] },
      token: null,
    },
  ],
  examined: 1,
  rejected: 0,
  unsupported: 0,
  duplicates: 0,
  conflicts: 0,
  hasMore: false,
  partial: false,
});
const maxUint256 = ((1n << 256n) - 1n).toString();
const longSymbol = "S".repeat(64);
const denseTransfer = safeTransferActivityPageSchema.parse({
  ...transfer,
  sourceCount: 8,
  rows: Array.from({ length: 8 }, (_, index) =>
    index < 2
      ? {
          type: "erc20",
          transactionHash: `0x${(index + 32).toString(16).padStart(2, "0").repeat(32)}`,
          executionDate: new Date(now - (index + 1) * 60_000).toISOString(),
          blockNumber: String(100 + index),
          from: sender,
          to: scope.safe,
          value: index === 0 ? maxUint256 : "42",
          identity: { kind: "log", logIndex: index },
          token: {
            address: "0x3333333333333333333333333333333333333333",
            metadata:
              index === 0
                ? {
                    source: "safe-transaction-service",
                    name: "Maximum-width token",
                    symbol: longSymbol,
                    decimals: 0,
                  }
                : null,
          },
        }
      : {
          type: "native",
          transactionHash: `0x${(index + 32).toString(16).padStart(2, "0").repeat(32)}`,
          executionDate: new Date(now - (index + 1) * 60_000).toISOString(),
          blockNumber: String(100 + index),
          from: sender,
          to: scope.safe,
          value: String(index),
          identity: { kind: "trace", traceAddress: [index] },
          token: null,
        },
  ),
  examined: 8,
});
const storedPages = (["pending", "history"] as const).map((kind) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: new Date(now).toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  }),
);
const otherScope = { ...scope, safe: "0x4444444444444444444444444444444444444444" as const };
const sharedHash = `0x${"ab".repeat(32)}` as const;
const unifiedTransfer = safeTransferActivityPageSchema.parse({
  ...transfer,
  sourceCount: 4,
  examined: 3,
  hasMore: true,
  partial: true,
  rows: [
    {
      ...denseTransfer.rows[0],
      value: "1234567",
      token: {
        address: "0x3333333333333333333333333333333333333333",
        metadata: {
          source: "safe-transaction-service",
          name: "Synthetic USD",
          symbol: "SUSD",
          decimals: 6,
        },
      },
      transactionHash: sharedHash,
      executionDate: new Date(now - 60_000).toISOString(),
      identity: { kind: "log", logIndex: 0 },
    },
    {
      ...denseTransfer.rows[1],
      transactionHash: sharedHash,
      executionDate: new Date(now - 180_000).toISOString(),
      identity: { kind: "log", logIndex: 1 },
    },
    {
      ...transfer.rows[0],
      transactionHash: sharedHash,
      executionDate: new Date(now - 300_000).toISOString(),
      from: scope.safe,
    },
  ],
});
const unifiedHistoryRows = [0, 1, 2].map((index) =>
  safeImportRowSchema.parse({
    proposal: createProposal({
      ...scope,
      transaction: {
        to: sender,
        value: index === 0 ? "1" : "0",
        data: index === 0 ? "0x" : "0x12345678",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: String(7 + index),
      },
    }),
    approvalCandidates: [],
    examinedApprovals: 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: true,
      isSuccessful: true,
      transactionHash: sharedHash,
      blockNumber: "42",
      submissionDate: new Date(now - 1).toISOString(),
      executionDate:
        index === 2 ? null : new Date(now - (index === 0 ? 120_000 : 240_000)).toISOString(),
    },
  }),
);
const unifiedHistory = safeImportPageSchema.parse({
  ...storedPages[1],
  examined: 2,
  rows: unifiedHistoryRows.slice(0, 2),
  hasMore: true,
  nextOffset: 2,
});
const unifiedHistoryTail = safeImportPageSchema.parse({
  ...storedPages[1],
  offset: 2,
  examined: 1,
  rows: unifiedHistoryRows.slice(2),
});
const firstHistoryRow = unifiedHistory.rows[0];
assert.ok(firstHistoryRow);
const tokenHistory = safeImportPageSchema.parse({
  ...unifiedHistory,
  rows: [
    {
      ...firstHistoryRow,
      proposal: createProposal({
        ...scope,
        transaction: {
          ...firstHistoryRow.proposal.transaction,
          to: "0x3333333333333333333333333333333333333333",
          value: "0",
          data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [sender, 1n] }),
        },
      }),
    },
    ...unifiedHistory.rows.slice(1),
  ],
});
const incomingPath = (identity: string) =>
  `${base}/transactions/history/incoming/${sharedHash}/${identity}`;
function installIncomingWalletProbe() {
  if (Reflect.has(window, "safuFixtureIncomingWalletCalls")) return;
  const calls: string[] = [];
  Reflect.set(window, "safuFixtureIncomingWalletCalls", calls);
  Reflect.set(window, "ethereum", {
    async request({ method }: { method: string }) {
      calls.push(method);
      const prefix = "safu.fixture.incoming-wallet-call:";
      if (!window.name.startsWith(prefix))
        window.name =
          prefix +
          JSON.stringify([typeof method === "string" ? method.slice(0, 128) : "invalid method"]);
      const report: unknown = Reflect.get(window, "fixtureWalletRequest");
      if (typeof report === "function") await report(method);
      if (method === "eth_accounts") return [];
      throw new Error(`Unexpected wallet ${method}`);
    },
  });
}

async function assertNoIncomingWalletCalls(page: Page) {
  assert.deepEqual(
    await page.evaluate(() => Reflect.get(window, "safuFixtureIncomingWalletCalls")),
    [],
    "The fixture wallet probe is present and unused in this document",
  );
  assert.equal(
    await page.evaluate(() => window.name.startsWith("safu.fixture.incoming-wallet-call:")),
    false,
    "No wallet call was lost across same-origin navigation",
  );
}

const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(
      dist,
      pathname.startsWith("/assets/") ||
        [
          "/fonts/manrope-latin.woff2",
          "/fonts/manrope-latin-ext.woff2",
          "/fonts/space-grotesk-latin.woff2",
          "/fonts/space-grotesk-latin-ext.woff2",
        ].includes(pathname) ||
        pathname === "/fonts/geist-mono.woff2" ||
        pathname === "/favicon.svg"
        ? `.${pathname}`
        : "index.html",
    );
    assert.ok(!relative(dist, file).startsWith(".."));
    response.setHeader(
      "Content-Type",
      extname(file) === ".js"
        ? "text/javascript"
        : extname(file) === ".css"
          ? "text/css"
          : extname(file) === ".svg"
            ? "image/svg+xml"
            : extname(file) === ".woff2"
              ? "font/woff2"
              : "text/html",
    );
    response.setHeader("Cache-Control", "no-store");
    const body = await readFile(file);
    if (extname(file) === ".html") {
      const html = body.toString();
      assert.ok(html.includes("<head>"));
      // Native popups can start their document before Playwright's init scripts attach.
      response.end(
        html.replace(
          "<head>",
          `<head><script>(${installIncomingWalletProbe.toString()})();</script>`,
        ),
      );
    } else response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const base = `/safes/1/${scope.safe}`;
const modes = [
  "eligible",
  "queue",
  "hidden",
  "automatic-disabled",
  "wallet-dialog",
  "held-wallet-dialog",
  "held-navigation",
  "density-390",
  "density-1280",
  "unified-390",
  "unified-1280",
  "incoming-missing",
  "incoming-empty-snapshot",
  "incoming-positive-cold",
  "incoming-held-switch",
  "incoming-retained-cold",
] as const;
const reports: unknown[] = [];
async function settle(page: import("playwright").Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function revealIncomingData(page: Page, row: Locator) {
  const data = row.getByTestId("incoming-transfer-data");
  assert.equal(await data.count(), 1);
  if ((await data.getAttribute("open")) === null) {
    await data.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
  }
  assert.notEqual(await data.getAttribute("open"), null);
  await row.getByLabel("Incoming transfer transaction hash. Select to copy.").waitFor();
}

async function waitIncomingCaptureSettlement(page: Page, row: Locator, open: boolean) {
  const node = await row.elementHandle();
  assert.ok(node);
  await page.waitForFunction(
    ({ node: item, open: expected }) => {
      const data = item.querySelector<HTMLDetailsElement>('[data-testid="incoming-transfer-data"]');
      const summary = data?.querySelector("summary");
      if (!item.isConnected || !data || data.open !== expected || !summary) return false;
      // Resolve the native pseudo-element style before testing transition completion.
      const transform = getComputedStyle(summary, "::before").transform;
      if (
        item
          .getAnimations({ subtree: true })
          .some((animation) => animation.pending || animation.playState === "running")
      )
        return false;
      if (transform === "none") return false;
      const matrix = new DOMMatrixReadOnly(transform);
      const diagonal = Math.SQRT1_2;
      return (
        Math.abs(matrix.a - diagonal) < 0.01 &&
        Math.abs(matrix.b - (expected ? diagonal : -diagonal)) < 0.01 &&
        Math.abs(matrix.c - (expected ? -diagonal : diagonal)) < 0.01 &&
        Math.abs(matrix.d - diagonal) < 0.01
      );
    },
    { node, open },
    { polling: "raf", timeout: 1_000 },
  );
}

async function measureIncomingHeader(row: Locator) {
  return row.evaluate((item) => {
    const card = item.getBoundingClientRect();
    return [
      ".incoming-transfer-summary",
      ".incoming-transfer-from",
      ".incoming-transfer-amount",
      ".incoming-transfer-summary > time",
      ".incoming-transfer-chevron",
    ].map((selector, index) => {
      const node = item.querySelector(selector);
      if (!(node instanceof HTMLElement))
        throw new Error(`Missing incoming header part: ${selector}`);
      const rect = node.getBoundingClientRect();
      const glyphs: {
        text: string;
        utf16Length: number;
        textClipped: boolean;
        ranges: { top: number; left: number; width: number; height: number }[];
        rangeCount: number;
        font: {
          family: string;
          size: string;
          weight: string;
          lineHeight: string;
          letterSpacing: string;
          numerals: string;
        };
        clipping: {
          overflowX: string;
          overflowY: string;
          textOverflow: string;
          clipPath: string;
          whiteSpace: string;
        };
      }[] = [];
      let textNodesVisited = 0,
        glyphCaptureTruncated = false;
      // Summary/chevron retain their original boxes. Text is collected once
      // from sender, amount and time, not duplicated from the entire summary.
      if (index >= 1 && index <= 3) {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let text = walker.nextNode();
        while (text && textNodesVisited < 32) {
          textNodesVisited += 1;
          const parent = text.parentElement;
          if (
            parent instanceof HTMLElement &&
            (text.textContent ?? "").trim() &&
            !parent.closest(".sr-only")
          ) {
            const paint = getComputedStyle(parent),
              parentBox = parent.getBoundingClientRect();
            if (
              paint.display !== "none" &&
              !["hidden", "collapse"].includes(paint.visibility) &&
              Number(paint.opacity) > 0 &&
              !(parentBox.width <= 1 && parentBox.height <= 1 && paint.clipPath !== "none")
            ) {
              const range = document.createRange();
              range.selectNodeContents(text);
              const ranges = [...range.getClientRects()].filter(
                (part) => part.width > 0 && part.height > 0,
              );
              if (ranges.length)
                glyphs.push({
                  text: (text.textContent ?? "").slice(0, 256),
                  utf16Length: (text.textContent ?? "").length,
                  textClipped: (text.textContent ?? "").length > 256,
                  ranges: ranges.slice(0, 8).map((part) => ({
                    top: part.top - card.top,
                    left: part.left - card.left,
                    width: part.width,
                    height: part.height,
                  })),
                  rangeCount: ranges.length,
                  font: {
                    family: paint.fontFamily,
                    size: paint.fontSize,
                    weight: paint.fontWeight,
                    lineHeight: paint.lineHeight,
                    letterSpacing: paint.letterSpacing,
                    numerals: paint.fontVariantNumeric,
                  },
                  clipping: {
                    overflowX: paint.overflowX,
                    overflowY: paint.overflowY,
                    textOverflow: paint.textOverflow,
                    clipPath: paint.clipPath,
                    whiteSpace: paint.whiteSpace,
                  },
                });
            }
          }
          text = walker.nextNode();
        }
        glyphCaptureTruncated = text !== null;
      }
      return {
        selector,
        top: rect.top - card.top,
        left: rect.left - card.left,
        width: rect.width,
        height: rect.height,
        glyphs,
        glyphCaptureTruncated,
      };
    });
  });
}
type IncomingHeader = Awaited<ReturnType<typeof measureIncomingHeader>>;
type IncomingHeaderObservation = { phase: string; outerOpen: boolean; header: IncomingHeader };
async function observeIncomingHeader(
  row: Locator,
  phase: string,
): Promise<IncomingHeaderObservation> {
  const header = await measureIncomingHeader(row);
  const outerOpen =
    (await row.locator(":scope > .incoming-transfer-details").getAttribute("open")) !== null;
  return { phase, outerOpen, header };
}
function assertStableIncomingHeader(before: IncomingHeader, after: IncomingHeader) {
  assert.deepEqual(
    after.map((part) => part.selector),
    before.map((part) => part.selector),
  );
  for (const selector of [".incoming-transfer-from", ".incoming-transfer-amount"]) {
    const part = before.find((candidate) => candidate.selector === selector);
    assert.ok(
      part && part.width > 1 && part.height > 1 && part.glyphs.some((glyph) => glyph.ranges.length),
      `Visible incoming text is measured for ${selector}`,
    );
  }
  for (const [index, part] of after.entries()) {
    const original = before[index];
    assert.ok(original);
    for (const dimension of ["top", "left", "width", "height"] as const)
      assert.ok(
        Math.abs(part[dimension] - original[dimension]) <= 0.5,
        `Incoming disclosure preserves header ${dimension}: ${part.selector}`,
      );
    assert.equal(original.glyphCaptureTruncated, false);
    assert.equal(part.glyphCaptureTruncated, false);
    assert.equal(part.glyphs.length, original.glyphs.length, "Incoming text nodes stay mounted");
    for (const [glyphIndex, glyph] of part.glyphs.entries()) {
      const previous: IncomingHeader[number]["glyphs"][number] | undefined =
        original.glyphs[glyphIndex];
      assert.ok(previous);
      for (const captured of [previous, glyph]) {
        assert.equal(captured.textClipped, false);
        assert.ok(captured.ranges.length > 0, "Incoming text has a visible range");
        assert.equal(captured.rangeCount, captured.ranges.length);
        for (const range of captured.ranges) {
          assert.ok(
            Object.values(range).every(Number.isFinite),
            "Incoming text coordinates are finite",
          );
          assert.ok(range.width > 0 && range.height > 0);
        }
      }
      const { ranges: previousRanges, ...previousText } = previous;
      const { ranges, ...text } = glyph;
      assert.deepEqual(text, previousText, "Incoming text, font and clipping stay fixed");
      for (const [rangeIndex, range] of ranges.entries()) {
        const previousRange = previousRanges[rangeIndex];
        assert.ok(previousRange);
        for (const dimension of ["top", "left", "width", "height"] as const)
          assert.ok(
            Math.abs(range[dimension] - previousRange[dimension]) <= 0.5,
            `Incoming disclosure preserves glyph ${dimension}: ${part.selector}`,
          );
      }
    }
  }
}

async function checkIncomingData(
  page: Page,
  row: Locator,
  label: string,
  ledger: readonly unknown[],
  evidence: readonly unknown[],
  wallet: readonly unknown[],
  headerEvidence: IncomingHeaderObservation[],
) {
  const outer = row.locator(":scope > .incoming-transfer-details");
  const outerSummary = outer.locator(":scope > summary");
  const data = row.getByTestId("incoming-transfer-data");
  const summary = data.locator(":scope > summary");
  const hash = row.getByLabel("Incoming transfer transaction hash. Select to copy.");
  assert.notEqual(await outer.getAttribute("open"), null);
  assert.equal(await data.getAttribute("open"), null, "Transfer data starts closed");
  assert.equal(await hash.isVisible(), false);
  assert.equal(await row.getByTestId("incoming-transfer-full-sender").isVisible(), true);
  assert.equal(await row.getByTestId("incoming-transfer-recipient").isVisible(), true);
  assert.equal(await row.locator(".incoming-transfer-source-note").isVisible(), true);
  const visibleParties = [
    await row.getByTestId("incoming-transfer-full-sender").innerText(),
    await row.getByTestId("incoming-transfer-recipient").innerText(),
  ];
  const before = { ledger: [...ledger], evidence: [...evidence], wallet: [...wallet] };
  const storage = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
  const retainedHash = await hash.elementHandle();
  const retainedSummary = await summary.elementHandle();
  assert.ok(retainedHash && retainedSummary);
  const exactHash = await hash.inputValue();
  const beforeObservation = await observeIncomingHeader(row, "outer-open-data-closed");
  headerEvidence.push(beforeObservation);
  const beforeHeader = beforeObservation.header;
  const stableHeader = async (phase: string) => {
    const observation = await observeIncomingHeader(row, phase);
    headerEvidence.push(observation);
    const after = observation.header;
    after.forEach((part, index) => {
      const previous = beforeHeader[index];
      assert.ok(previous);
      for (const key of ["top", "left", "width", "height"] as const)
        assert.ok(Math.abs(part[key] - previous[key]) <= 0.5, `Stable incoming ${key}`);
    });
  };
  await waitIncomingCaptureSettlement(page, row, false);
  await page.screenshot({
    path: resolve(screenshotDirectory, `${label}-meaning.png`),
    fullPage: true,
  });
  await revealIncomingData(page, row);
  assert.equal(await hash.inputValue(), exactHash);
  await stableHeader("data-open");
  await waitIncomingCaptureSettlement(page, row, true);
  await page.screenshot({
    path: resolve(screenshotDirectory, `${label}-data.png`),
    fullPage: true,
  });
  await outerSummary.focus();
  await page.keyboard.press("Enter");
  assert.equal(await outer.getAttribute("open"), null);
  headerEvidence.push(await observeIncomingHeader(row, "outer-closed-preserving-data"));
  assert.notEqual(
    await data.getAttribute("open"),
    null,
    "Outer collapse preserves the user's data choice",
  );
  await outerSummary.focus();
  await page.keyboard.press("Enter");
  assert.notEqual(await data.getAttribute("open"), null);
  await stableHeader("outer-reopened-preserving-data");
  await summary.focus();
  await page.keyboard.press("Enter");
  assert.equal(await data.getAttribute("open"), null);
  assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
  assert.equal(await row.locator(".incoming-transfer-source-note").isVisible(), true);
  assert.deepEqual(
    [
      await row.getByTestId("incoming-transfer-full-sender").innerText(),
      await row.getByTestId("incoming-transfer-recipient").innerText(),
    ],
    visibleParties,
  );
  assert.equal(await retainedHash.evaluate((node) => node.isConnected), true);
  assert.equal(await retainedSummary.evaluate((node) => node === document.activeElement), true);
  await stableHeader("data-reclosed");
  assert.equal(await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")), storage);
  assert.deepEqual({ ledger: [...ledger], evidence: [...evidence], wallet: [...wallet] }, before);
  await revealIncomingData(page, row);
  headerEvidence.push(await observeIncomingHeader(row, "data-restored-open"));
  await assertTextFieldSelection(page, hash, summary, exactHash);
  assert.deepEqual({ ledger: [...ledger], evidence: [...evidence], wallet: [...wallet] }, before);
}

async function assertNoHorizontalOverflow(page: Page, label: string) {
  const result = await page.evaluate(() => {
    const root = document.documentElement;
    const section = document.querySelector<HTMLElement>(".incoming-transfers");
    const sectionBounds = section?.getBoundingClientRect();
    const rows = [...document.querySelectorAll<HTMLElement>("[data-testid=incoming-transfer-row]")]
      .filter((row) => row.getClientRects().length > 0)
      .map((row) => {
        const bounds = row.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          scrollWidth: row.scrollWidth,
          clientWidth: row.clientWidth,
        };
      });
    return {
      viewport: root.clientWidth,
      page: { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth },
      section: section
        ? { scrollWidth: section.scrollWidth, clientWidth: section.clientWidth }
        : null,
      rows,
      offenders:
        section && sectionBounds
          ? [...section.querySelectorAll<HTMLElement>("*")]
              .filter((element) => element.getClientRects().length > 0)
              .map((element) => {
                const bounds = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return {
                  tag: element.tagName,
                  className: element.className,
                  left: bounds.left,
                  right: bounds.right,
                  width: bounds.width,
                  scrollWidth: element.scrollWidth,
                  clientWidth: element.clientWidth,
                  display: style.display,
                  gridTemplateColumns: style.gridTemplateColumns,
                  minWidth: style.minWidth,
                  overflowX: style.overflowX,
                  whiteSpace: style.whiteSpace,
                };
              })
              .filter(
                (element) =>
                  element.right > sectionBounds.right + 1 ||
                  element.left < sectionBounds.left - 1 ||
                  element.scrollWidth > element.clientWidth + 1,
              )
              .slice(0, 16)
          : [],
    };
  });
  assert.ok(result.section, `${label} incoming section`);
  if (
    result.page.scrollWidth > result.page.clientWidth + 1 ||
    result.section.scrollWidth > result.section.clientWidth + 1 ||
    result.rows.some(
      (row) =>
        row.left < -1 || row.right > result.viewport + 1 || row.scrollWidth > row.clientWidth + 1,
    )
  )
    await page.screenshot({
      path: resolve(screenshotDirectory, `overflow-${label.replaceAll("/", "-")}.png`),
      fullPage: true,
    });
  assert.ok(result.page.scrollWidth <= result.page.clientWidth + 1, `${label} page overflow`);
  assert.ok(
    result.section.scrollWidth <= result.section.clientWidth + 1,
    `${label} section overflow: ${JSON.stringify(result)}`,
  );
  assert.ok(result.rows.length > 0, `${label} visible rows`);
  for (const row of result.rows) {
    assert.ok(row.left >= -1 && row.right <= result.viewport + 1, `${label} row bounds`);
    assert.ok(row.scrollWidth <= row.clientWidth + 1, `${label} row overflow`);
  }
}
try {
  await (
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const
  ).reduce<Promise<void>>(async (previousEngine, [engine, launcher]) => {
    await previousEngine;
    const browser = await launcher.launch(engine === "chromium" ? { channel: "chromium" } : {});
    try {
      await modes.reduce<Promise<void>>(async (previousMode, mode) => {
        await previousMode;
        const unified = mode === "unified-390" || mode === "unified-1280";
        const missing = mode === "incoming-missing" || mode === "incoming-empty-snapshot";
        const positiveCold = mode === "incoming-positive-cold" || mode === "incoming-retained-cold";
        const linked = unified || missing || positiveCold || mode === "incoming-held-switch";
        const jobs = new Map<string, typeof scope | typeof otherScope>();
        const density = mode === "density-390" || mode === "density-1280";
        const context = await browser.newContext(
          density || unified
            ? { viewport: { width: mode.endsWith("390") ? 390 : 1280, height: 900 } }
            : {},
        );
        const ledger: { method: string; path: string }[] = [];
        const incomingHeaderEvidence: IncomingHeaderObservation[] = [];
        const evidenceLedger: { method: string; path: string }[] = [];
        const completeEvidence: Array<() => void> = [];
        const evidenceComplete = [0, 1].map(
          () => new Promise<void>((resolveComplete) => completeEvidence.push(resolveComplete)),
        );
        async function waitForEvidence(epoch: 0 | 1) {
          const complete = evidenceComplete[epoch];
          assert.ok(complete);
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              complete,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error("History display evidence did not settle")),
                  10_000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        const expectedEvidence = [
          { method: "GET", path: `/api/contract-abi?chainId=1&address=${sender}` },
          {
            method: "GET",
            path: `/api/contract-abi?chainId=1&address=${sender}&mode=implementation`,
          },
          { method: "GET", path: "/api/function-signatures?selector=0x12345678" },
        ];
        const errors: string[] = [];
        const external: string[] = [];
        const wallet: string[] = [];
        await context.exposeFunction("fixtureWalletRequest", (method: string) => {
          wallet.push(method);
        });
        await context.addInitScript(installIncomingWalletProbe);
        let creates = 0;
        let held: Route | undefined;
        const heldWaiters: Array<() => void> = [];
        const heldEntered = new Promise<void>((resolveEntered) => heldWaiters.push(resolveEntered));
        async function waitForHeldRoute() {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              heldEntered,
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error("Incoming transfer route was not held")),
                  10_000,
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        await context.addInitScript(
          ({
            selected,
            second,
            fixtureOrigin,
            hidden,
            activityPages,
            automaticDisabled,
            contacts,
          }) => {
            if (location.origin !== fixtureOrigin) return;
            if (hidden)
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get() {
                  return "hidden";
                },
              });
            localStorage.setItem(
              "safu.saved-safes.v1",
              JSON.stringify({
                schemaVersion: "safu.saved-safes.v1",
                safes: [
                  { ...selected, name: "Treasury" },
                  ...(second ? [{ ...second, name: "Operations" }] : []),
                ],
              }),
            );
            localStorage.setItem(
              "safu.safe-activity.v1",
              JSON.stringify(
                automaticDisabled
                  ? {
                      schemaVersion: "safu.safe-activity.v4",
                      generation: "11111111-1111-4111-8111-111111111111",
                      scopes: [
                        {
                          ...selected,
                          epoch: "22222222-2222-4222-8222-222222222222",
                          automatic: false,
                        },
                      ],
                      pages: [],
                    }
                  : {
                      schemaVersion: "safu.safe-activity.v3",
                      generation: "legacy",
                      scopes: [],
                      pages: activityPages,
                    },
              ),
            );
            if (contacts)
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  schemaVersion: "safu.contacts.v1",
                  contacts: [
                    {
                      chainId: selected.chainId,
                      address: "0x2222222222222222222222222222222222222222",
                      name: "Treasury sender",
                    },
                  ],
                }),
              );
          },
          {
            selected: scope,
            fixtureOrigin: origin,
            hidden: mode === "hidden" || mode === "wallet-dialog",
            activityPages:
              mode === "incoming-empty-snapshot" || positiveCold
                ? []
                : linked
                  ? [
                      storedPages[0],
                      mode === "incoming-missing" ? tokenHistory : unifiedHistory,
                      unifiedHistoryTail,
                      ...storedPages.map((item) => ({ ...item, ...otherScope })),
                    ]
                  : storedPages,
            second: mode === "incoming-held-switch" ? otherScope : null,
            automaticDisabled: mode === "automatic-disabled",
            contacts: density || unified,
          },
        );
        context.on("page", (page) => {
          page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
          page.on("console", (message) => {
            if (message.type() === "error") errors.push(message.text());
          });
          page.on("request", (request) => {
            if (new URL(request.url()).origin !== origin) external.push(request.url());
          });
        });
        await context.route("**/api/**", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.pathname === "/api/contract-abi" || url.pathname === "/api/function-signatures") {
            // Newly automatic History enrichment has its own exact finite ledger;
            // the existing incoming/source request budgets remain unchanged.
            assert.ok(unified, `${engine}/${mode} has no visible unknown multisig calls`);
            assert.equal(request.method(), "GET");
            evidenceLedger.push({ method: request.method(), path: url.pathname + url.search });
            assert.ok(evidenceLedger.length <= 6, `${engine}/${mode} two-document evidence cap`);
            if (url.pathname === "/api/contract-abi") {
              assert.equal(url.searchParams.get("chainId"), "1");
              assert.equal(url.searchParams.get("address"), sender);
              assert.deepEqual(
                [...url.searchParams.keys()].sort(),
                url.searchParams.has("mode")
                  ? ["address", "chainId", "mode"]
                  : ["address", "chainId"],
              );
              if (url.searchParams.has("mode"))
                assert.equal(url.searchParams.get("mode"), "implementation");
              return route.fulfill({
                json: url.searchParams.has("mode") ? unmatchedImplementation : unmatchedAbi(sender),
              });
            }
            assert.deepEqual([...url.searchParams], [["selector", "0x12345678"]]);
            await route.fulfill({
              json: {
                schemaVersion: "safu.function-signatures.v1",
                selector: "0x12345678",
                source: "4byte.directory",
                retrievedAt: new Date(now).toISOString(),
                complete: true,
                signatures: [],
              },
            });
            const finish = completeEvidence[Math.floor((evidenceLedger.length - 1) / 3)];
            assert.ok(finish);
            finish();
            return;
          }
          ledger.push({ method: request.method(), path: url.pathname + url.search });
          const legacyReads = ledger.filter(
            (entry) => !entry.path.startsWith("/api/safe-extensions?"),
          );
          const settingsReads = ledger.filter((entry) =>
            entry.path.startsWith("/api/safe-extensions?"),
          );
          assert.ok(
            legacyReads.length <= (unified ? 18 : missing || positiveCold ? 6 : 12),
            `${engine}/${mode} API cap`,
          );
          assert.ok(settingsReads.length <= 1, `${engine}/${mode} Settings read cap`);
          const requestedScope =
            url.searchParams.get("address") === otherScope.safe ? otherScope : scope;
          if (url.pathname === "/api/chains")
            return route.fulfill({
              headers: {
                "X-Safu-Background-Imports": "1",
                ...(mode === "incoming-retained-cold" ? { "X-Safu-Retained-Imports": "1" } : {}),
              },
              json: {
                chains: [
                  {
                    chainId: 1,
                    name: "Ethereum",
                    nativeCurrencySymbol: "ETH",
                    nativeCurrencyDecimals: 18,
                  },
                ],
              },
            });
          if (url.pathname === "/api/safe")
            return route.fulfill({
              json: {
                ...requestedScope,
                version: "1.5.0",
                blockNumber: "1",
                owners: [sender],
                threshold: 1,
                nonce: "0",
              },
            });
          if (url.pathname === "/api/safe-extensions") {
            assert.equal(request.method(), "GET");
            return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
          }
          if (url.pathname === "/api/balance")
            return route.fulfill({ json: { ...requestedScope, blockNumber: "1", balance: "0" } });
          if (mode === "incoming-held-switch" && url.pathname === "/api/token-discovery")
            return route.fulfill({
              json: {
                ...otherScope,
                source: "alchemy-token-api",
                retrievedAt: new Date(now).toISOString(),
                candidates: [],
                nextPageKey: null,
                examined: 0,
                skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
                labelsIncomplete: false,
              },
            });
          if (url.pathname === "/api/import-jobs") {
            assert.equal(request.method(), "POST");
            const body: unknown = request.postDataJSON();
            const jobScope =
              typeof body === "object" &&
              body !== null &&
              "safe" in body &&
              body.safe === otherScope.safe
                ? otherScope
                : scope;
            assert.deepEqual(body, {
              ...jobScope,
              purpose: "visible-incoming-transfers",
            });
            creates += 1;
            jobs.set(creates.toString(16).padStart(64, "0"), jobScope);
            return route.fulfill({
              status: 201,
              json: {
                jobId: creates.toString(16).padStart(64, "0"),
                capability: "11111111-1111-4111-8111-111111111111",
                scope: jobScope,
                expiresAt: new Date(now + 600_000).toISOString(),
              },
            });
          }
          const match = /^\/api\/import-jobs\/([a-f0-9]{64})(?:\/transfers)?$/.exec(url.pathname);
          if (match) {
            assert.equal(
              request.headers().authorization,
              "Bearer 11111111-1111-4111-8111-111111111111",
            );
            if (request.method() === "DELETE") return route.fulfill({ status: 204 });
            assert.equal(url.pathname, `/api/import-jobs/${match[1]}/transfers`);
            if (
              (mode === "held-navigation" ||
                mode === "held-wallet-dialog" ||
                mode === "incoming-held-switch") &&
              !held
            ) {
              held = route;
              for (const entered of heldWaiters) entered();
              return;
            }
            const jobScope = jobs.get(match[1] ?? "");
            assert.ok(jobScope);
            const resultPage = linked ? unifiedTransfer : density ? denseTransfer : transfer;
            return route.fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope: jobScope,
                state: "complete",
                expiresAt: new Date(now + 600_000).toISOString(),
                page: {
                  ...resultPage,
                  ...jobScope,
                  rows: resultPage.rows.map((row) => ({ ...row, to: jobScope.safe })),
                  retrievedAt: new Date(now + creates).toISOString(),
                },
              },
            });
          }
          errors.push(`Unexpected API ${request.method()} ${url.pathname}`);
          return route.fulfill({ status: 404 });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        const route =
          mode === "queue"
            ? `${base}/transactions/queue`
            : missing
              ? incomingPath("log/99")
              : mode === "incoming-held-switch" || positiveCold
                ? incomingPath("log/0")
                : `${base}/transactions/history`;
        await page.goto(origin + route);
        await page
          .getByTestId("safe-context")
          .waitFor()
          .catch((error: unknown) => {
            throw new Error(
              `${engine}/${mode} did not load: ${JSON.stringify({ ledger, errors, external })}`,
              { cause: error },
            );
          });
        await settle(page);
        if (unified) {
          await waitForEvidence(0);
          assert.deepEqual(evidenceLedger, expectedEvidence);
          assert.equal(await page.getByTestId("activity-tab-history").innerText(), "History");
          await page.getByTestId("incoming-transfer-row").first().waitFor();
          const order = await page
            .locator(
              '[data-testid="safe-activity-history"] .safe-activity-list > li:not(.safe-activity-date-divider)',
            )
            .evaluateAll((rows) =>
              rows.map((row) =>
                row.matches('[data-testid="incoming-transfer-row"]') ? "incoming" : "multisig",
              ),
            );
          assert.deepEqual(order, [
            "incoming",
            "multisig",
            "incoming",
            "multisig",
            "incoming",
            "multisig",
          ]);
          assert.match(
            await page.getByTestId("safe-activity-history").innerText(),
            /Execution date unavailable/,
          );
          const incomingCoverageDisclosure = page.getByTestId("toggle-activity-source");
          const incomingCoverageWasOpen =
            (await incomingCoverageDisclosure.getAttribute("aria-expanded")) === "true";
          if (!incomingCoverageWasOpen) await incomingCoverageDisclosure.click();
          assert.match(
            await page.locator(".incoming-transfers-status").innerText(),
            /Partial source page/,
          );
          if (!incomingCoverageWasOpen) await incomingCoverageDisclosure.click();
          const before = ledger.length;
          assert.equal(before, 6);
          assert.equal(await page.getByTestId("history-filter").count(), 0);
          const filterToggle = page.getByTestId("toggle-history-filter");
          assert.equal(await filterToggle.getAttribute("aria-expanded"), "false");
          assert.ok(
            await filterToggle.evaluate((button) => {
              const bounds = button.getBoundingClientRect();
              return bounds.width >= 44 && bounds.height >= 44;
            }),
            "History Filter target is 44px",
          );
          await filterToggle.focus();
          await page.keyboard.press("Enter");
          const filter = page.getByTestId("history-filter");
          const recordTypes = filter.getByRole("group", {
            name: "History record type",
            exact: true,
          });
          assert.equal(await recordTypes.getByRole("button").count(), 3);
          assert.equal(
            await recordTypes.getByRole("button").evaluateAll((buttons) =>
              buttons.every((button) => {
                const bounds = button.getBoundingClientRect();
                return (
                  bounds.width >= 44 &&
                  bounds.height >= 44 &&
                  button.scrollWidth <= button.clientWidth + 1
                );
              }),
            ),
            true,
            "Every History record filter retains a 44px target without content overflow",
          );
          const historyPath = origin + `${base}/transactions/history`;
          const invalidQuery = "Treasury\u0085";
          await filter.getByRole("searchbox").fill(invalidQuery);
          await filter.getByRole("button", { name: "Apply", exact: true }).click();
          assert.equal(page.url(), historyPath);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 3);
          assert.equal(
            await page.locator('[data-testid="safe-activity-row"][data-kind="history"]').count(),
            3,
          );
          assert.equal(
            await filter.getByTestId("history-filter-error").innerText(),
            "History search is invalid or too long.",
          );
          assert.equal(ledger.length, before, "invalid History query makes no API request");
          assert.deepEqual(wallet, [], "invalid History query makes no wallet request");
          assert.deepEqual(errors, [], "invalid History query is a handled refusal");
          await filter
            .getByRole("group", { name: "History record type", exact: true })
            .getByRole("button", { name: "Received", exact: true })
            .click();
          assert.equal(page.url(), historyPath);
          assert.equal(
            await filter
              .getByRole("group", { name: "History record type", exact: true })
              .getByRole("button", { name: "All", exact: true })
              .getAttribute("aria-pressed"),
            "true",
          );
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 3);
          assert.equal(
            await page.locator('[data-testid="safe-activity-row"][data-kind="history"]').count(),
            3,
          );
          assert.equal(
            await filter.getByTestId("history-filter-error").innerText(),
            "History search is invalid or too long.",
          );
          assert.equal(ledger.length, before, "invalid type change makes no API request");
          assert.deepEqual(wallet, [], "invalid type change makes no wallet request");
          assert.deepEqual(errors, [], "invalid type change is a handled refusal");
          await filter.getByRole("searchbox").fill("");
          assert.equal(await filter.getByTestId("history-filter-error").count(), 0);
          const receivedFilter = recordTypes.getByRole("button", { name: "Received", exact: true });
          await receivedFilter.focus();
          await page.keyboard.press("Enter");
          await page.waitForURL(origin + `${base}/transactions/history?type=received`);
          assert.equal(await receivedFilter.getAttribute("aria-pressed"), "true");
          assert.equal(
            await receivedFilter.evaluate((button) => button === document.activeElement),
            true,
            "Keyboard filtering preserves focus on the selected native button",
          );
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 3);
          assert.equal(
            await page.locator('[data-testid="safe-activity-row"][data-kind="history"]').count(),
            0,
          );
          await page.goBack();
          await page.waitForURL(origin + `${base}/transactions/history`);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 3);
          await page.goForward();
          await page.waitForURL(origin + `${base}/transactions/history?type=received`);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 3);
          assert.equal(ledger.length, before, "History Back/Forward reuses observed rows");
          await filter.getByRole("button", { name: "Clear", exact: true }).click();
          await page.waitForURL(origin + `${base}/transactions/history`);
          await filter.getByRole("searchbox").fill("#7");
          assert.equal(await filter.getByTestId("history-filter-error").count(), 0);
          await filter.getByRole("button", { name: "Apply", exact: true }).click();
          await page.waitForURL(origin + `${base}/transactions/history?q=%237`);
          assert.equal(await filter.getByTestId("history-filter-error").count(), 0);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 0);
          assert.equal(
            await page.locator('[data-testid="safe-activity-row"][data-kind="history"]').count(),
            1,
          );
          assert.match(await filter.innerText(), /Showing 1 of 6 observed records/);
          const filteredCoverageWasOpen =
            (await incomingCoverageDisclosure.getAttribute("aria-expanded")) === "true";
          if (!filteredCoverageWasOpen) await incomingCoverageDisclosure.click();
          assert.match(
            await page.locator(".incoming-transfers-status").innerText(),
            /Partial source page/,
          );
          if (!filteredCoverageWasOpen) await incomingCoverageDisclosure.click();
          assert.equal(ledger.length, before, "History filters make no API request");
          await page.goBack();
          await page.waitForURL(origin + `${base}/transactions/history`);
          await page.goForward();
          await page.waitForURL(origin + `${base}/transactions/history?q=%237`);
          assert.equal(
            await page.locator('[data-testid="safe-activity-row"][data-kind="history"]').count(),
            1,
          );
          assert.equal(ledger.length, before, "History Back/Forward reuses observed rows");
          await filter.getByRole("button", { name: "Clear", exact: true }).click();
          await page.waitForURL(origin + `${base}/transactions/history`);
          await filter.getByRole("searchbox").fill("Treasury sender");
          await filter.getByRole("button", { name: "Apply", exact: true }).click();
          await page.waitForURL(origin + `${base}/transactions/history?q=Treasury%20sender`);
          assert.match(await filter.innerText(), /Showing 5 of 6 observed records/);
          assert.equal(ledger.length, before, "contact filter makes no API request");
          await filter.getByRole("button", { name: "Clear", exact: true }).click();
          await page.waitForURL(origin + `${base}/transactions/history`);
          assert.equal(
            await page.getByTestId("safe-activity-history").evaluate((section) => {
              const root = document.documentElement;
              const bounds = section.getBoundingClientRect();
              return (
                root.scrollWidth <= root.clientWidth + 1 &&
                bounds.left >= -1 &&
                bounds.right <= root.clientWidth + 1 &&
                section.scrollWidth <= section.clientWidth + 1
              );
            }),
            true,
          );
          assert.equal(ledger.length, before, "clearing History filter makes no API request");
          const firstDetails = page
            .getByTestId("incoming-transfer-row")
            .first()
            .locator(":scope > .incoming-transfer-details");
          const firstSummary = firstDetails.locator(":scope > summary");
          const firstIncomingRow = page.getByTestId("incoming-transfer-row").first();
          incomingHeaderEvidence.push(
            await observeIncomingHeader(firstIncomingRow, "outer-closed-before-first-open"),
          );
          await firstSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(
            await firstDetails.evaluate((item) => (item as HTMLDetailsElement).open),
            true,
          );
          incomingHeaderEvidence.push(
            await observeIncomingHeader(firstIncomingRow, "outer-first-open"),
          );
          await checkIncomingData(
            page,
            page.getByTestId("incoming-transfer-row").first(),
            `incoming-${engine}-${mode}`,
            ledger,
            evidenceLedger,
            wallet,
            incomingHeaderEvidence,
          );
          assert.match(await firstDetails.innerText(), /Exact raw value/);
          await firstSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(
            await firstDetails.evaluate((item) => (item as HTMLDetailsElement).open),
            false,
          );
          incomingHeaderEvidence.push(
            await observeIncomingHeader(firstIncomingRow, "outer-reclosed-after-helper"),
          );
          await firstSummary.locator(".incoming-transfer-chevron").click();
          assert.equal(
            await firstDetails.evaluate((item) => (item as HTMLDetailsElement).open),
            true,
          );
          incomingHeaderEvidence.push(
            await observeIncomingHeader(firstIncomingRow, "outer-chevron-open"),
          );
          await firstSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(
            await firstDetails.evaluate((item) => (item as HTMLDetailsElement).open),
            false,
          );
          incomingHeaderEvidence.push(
            await observeIncomingHeader(firstIncomingRow, "outer-final-closed"),
          );
          assert.equal(new URL(page.url()).pathname, `${base}/transactions/history`);
          assert.equal(ledger.length, before, "native row disclosure makes no request");
          const link = page.locator(
            `[data-testid="open-incoming-transfer"][href="${incomingPath("log/1")}"]`,
          );
          await link.focus();
          await page.keyboard.press("Enter");
          await page.waitForURL(origin + incomingPath("log/1"));
          await page.waitForFunction(() =>
            document.activeElement?.matches(".incoming-transfer-details > summary"),
          );
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 1);
          assert.equal(await page.getByTestId("history-filter").count(), 0);
          await revealIncomingData(page, page.getByTestId("incoming-transfer-row"));
          assert.match(await page.getByTestId("incoming-transfer-row").innerText(), /Log index 1/);
          assert.equal(await page.getByTestId("transaction-review").count(), 0);
          assert.equal(await page.getByTestId("open-imported-proposal").count(), 0);
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/detail`);
          await page.goBack();
          await page.waitForURL(origin + `${base}/transactions/history`);
          await page.waitForFunction(
            (href) => document.activeElement?.getAttribute("href") === href,
            incomingPath("log/1"),
          );
          await page.goForward();
          await page.waitForURL(origin + incomingPath("log/1"));
          assert.equal(ledger.length, before, "incoming navigation reuses the source observation");
          await page.reload();
          await page.getByTestId("incoming-transfer-row").waitFor();
          await revealIncomingData(page, page.getByTestId("incoming-transfer-row"));
          assert.match(await page.getByTestId("incoming-transfer-row").innerText(), /Log index 1/);
          assert.equal(creates, 2, "cold reload performs only the ordinary newest-page read");
          assert.deepEqual(
            evidenceLedger,
            expectedEvidence,
            "Reloading an incoming detail makes no multisig lookup",
          );
          await page.getByRole("link", { name: "← All History", exact: true }).click();
          await page.waitForURL(origin + `${base}/transactions/history`);
          // The explicit reload above created a new JavaScript context. Its first
          // visible History visit gets the same three reads; filters did not.
          await waitForEvidence(1);
          assert.deepEqual(evidenceLedger, [...expectedEvidence, ...expectedEvidence]);
          await page.evaluate((href) => {
            document.addEventListener(
              "click",
              (event) => {
                const anchor = event.target instanceof Element ? event.target.closest("a") : null;
                if (anchor?.getAttribute("href") !== href) return;
                Reflect.set(window, "safuFixtureIncomingClick", {
                  ctrl: event.ctrlKey,
                  shift: event.shiftKey,
                  meta: event.metaKey,
                  button: event.button,
                  trusted: event.isTrusted,
                  prevented: event.defaultPrevented,
                });
              },
              { once: true },
            );
          }, incomingPath("trace/root"));
          const popupReady = context.waitForEvent("page");
          void popupReady.catch(() => undefined);
          let popup: Page;
          let popupStage = "native-click";
          try {
            await page
              .locator(
                `[data-testid="open-incoming-transfer"][href="${incomingPath("trace/root")}"]`,
              )
              .click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
            popupStage = "acquisition";
            popup = await popupReady;
            popup.setDefaultTimeout(10000);
            const popupDeadline = Date.now() + 10_000;
            await popup.bringToFront();
            popupStage = "document-ready";
            await popup.waitForLoadState("domcontentloaded", {
              timeout: Math.max(1, popupDeadline - Date.now()),
            });
            popupStage = "content-ready";
            await popup.getByTestId("incoming-transfer-row").waitFor({
              timeout: Math.max(1, popupDeadline - Date.now()),
            });
          } catch (error) {
            let diagnosticTimer: ReturnType<typeof setTimeout> | undefined;
            try {
              const diagnostic = await Promise.race([
                page.evaluate(() => ({
                  path: location.pathname.slice(0, 650),
                  visibility: document.visibilityState,
                  focused: document.hasFocus(),
                  click: Reflect.get(window, "safuFixtureIncomingClick"),
                })),
                new Promise<null>((done) => {
                  diagnosticTimer = setTimeout(done, 1000, null);
                }),
              ]);
              console.error(
                JSON.stringify({
                  fixture: "incoming-native-popup",
                  engine,
                  mode,
                  stage: popupStage,
                  diagnostic,
                  pages: context
                    .pages()
                    .slice(0, 4)
                    .map((candidate) => new URL(candidate.url()).pathname.slice(0, 650)),
                }),
              );
            } catch {
              console.error(
                JSON.stringify({
                  fixture: "incoming-native-popup",
                  engine,
                  mode,
                  stage: popupStage,
                  diagnostic: "unavailable",
                }),
              );
            } finally {
              clearTimeout(diagnosticTimer);
            }
            throw error;
          }
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "safuFixtureIncomingClick")),
            {
              ctrl: process.platform !== "darwin",
              shift: false,
              meta: process.platform === "darwin",
              button: 0,
              trusted: true,
              prevented: false,
            },
            "The actual link receives an unprevented native modified click",
          );
          assert.equal(new URL(popup.url()).pathname, incomingPath("trace/root"));
          await revealIncomingData(popup, popup.getByTestId("incoming-transfer-row"));
          assert.match(await popup.getByTestId("incoming-transfer-row").innerText(), /Root trace/);
          assert.equal(await popup.getByTestId("incoming-transfer-row").count(), 1);
          assert.equal(creates, 3);
          assert.equal(ledger.length, 18);
          assert.deepEqual(wallet, []);
          await assertNoIncomingWalletCalls(popup);
          await assertNoIncomingWalletCalls(page);
          await popup.close();
          const mergedSource = page.getByTestId("toggle-activity-source");
          const mergedSourceWasOpen = (await mergedSource.getAttribute("aria-expanded")) === "true";
          if (!mergedSourceWasOpen) await mergedSource.click();
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/merged`);
          if (!mergedSourceWasOpen) await mergedSource.click();
          await page.screenshot({
            path: resolve(
              screenshotDirectory,
              `safu-unified-history-compact-${engine}-${mode.slice(8)}.png`,
            ),
            fullPage: true,
          });
        } else if (positiveCold) {
          await page.getByTestId("incoming-transfer-row").waitFor();
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 1);
          assert.equal(
            await page.getByTestId("incoming-transfer-data").getAttribute("open"),
            null,
            "Cold incoming detail starts with technical data closed",
          );
          await revealIncomingData(page, page.getByTestId("incoming-transfer-row"));
          assert.match(await page.getByTestId("incoming-transfer-row").innerText(), /Log index 0/);
          assert.equal(await page.getByTestId("incoming-unavailable").count(), 0);
          assert.match(
            await page.locator(".incoming-transfers-status").innerText(),
            /Partial source page/,
          );
          assert.doesNotMatch(
            await page.getByTestId("safe-activity").innerText(),
            /Transactions not imported|Multisig history not imported|This category was not imported|invalid source|duplicate source|No multisig records/,
          );
          assert.equal(await page.getByTestId("open-imported-proposal").count(), 0);
          assert.equal(await page.getByTestId("continue-safe-activity-history").count(), 0);
          assert.equal(creates, 1);
          assert.equal(ledger.length, 6);
          if (mode === "incoming-retained-cold") {
            assert.equal(await page.getByTestId("retained-transaction-loading").count(), 0);
            assert.equal(await page.getByTestId("retained-transaction").count(), 0);
          }
        } else if (missing) {
          await page.waitForFunction(() =>
            document
              .querySelector(".incoming-transfers-status")
              ?.textContent?.includes("Partial source page"),
          );
          assert.match(
            await page.getByTestId("incoming-unavailable").innerText(),
            /not in the newest observed source page/,
          );
          assert.match(await page.getByTestId("incoming-unavailable").innerText(), /log\/99/);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 0);
          assert.equal(await page.getByTestId("continue-safe-activity-history").count(), 0);
          assert.equal(ledger.length, 6);
        } else if (mode === "incoming-held-switch") {
          await waitForHeldRoute();
          assert.ok(held);
          const aborted = page.waitForEvent("requestfailed", (request) =>
            request.url().endsWith("/transfers"),
          );
          const discovery = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.origin === origin &&
              url.pathname === "/api/token-discovery" &&
              url.searchParams.get("chainId") === String(otherScope.chainId) &&
              url.searchParams.get("safe") === otherScope.safe &&
              response.request().method() === "GET"
            );
          });
          await page.getByRole("button", { name: "Open Operations", exact: true }).click();
          await aborted;
          await page.waitForFunction(
            (safe) =>
              document.querySelector('[data-testid="safe-activity"]')?.getAttribute("data-safe") ===
              safe,
            otherScope.safe,
          );
          await held
            .fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: new Date(now + 600_000).toISOString(),
                page: unifiedTransfer,
              },
            })
            .catch(() => {});
          await settle(page);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 0);
          const discoveryResponse = await discovery;
          assert.equal(discoveryResponse.status(), 200);
          // Parsed terminal UI settles this scoped read before navigation;
          // fulfilled-route transport completion is not a reliable witness.
          await page
            .locator('[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]')
            .getByText("Asset sources", { exact: true })
            .waitFor();
          await page.getByTestId("account-transactions-nav").click();
          await page.getByTestId("activity-tab-history").click();
          await page.getByTestId("incoming-transfer-row").first().waitFor();
          assert.equal(
            await page.getByTestId("safe-activity").getAttribute("data-safe"),
            otherScope.safe,
          );
          assert.equal(creates, 2);
          assert.equal(ledger.length, 12);
        } else if (mode === "queue" || mode === "automatic-disabled") {
          assert.equal(creates, 0);
          if (mode === "queue") assert.equal(await page.getByTestId("history-filter").count(), 0);
        } else if (mode === "hidden") {
          assert.equal(creates, 0);
          await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "visible";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await page.getByTestId("incoming-transfer-row").waitFor();
          assert.equal(creates, 1);
        } else if (mode === "wallet-dialog") {
          assert.equal(creates, 0);
          await page.getByTestId("connect-wallet").click();
          await page.getByTestId("wallet-chooser").waitFor();
          await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "visible";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await settle(page);
          assert.equal(creates, 0);
          await page.getByTestId("close-wallet-chooser").click();
          await page.getByTestId("incoming-transfer-row").waitFor();
          assert.equal(creates, 1);
        } else if (mode === "held-navigation" || mode === "held-wallet-dialog") {
          await page.waitForFunction(() => document.querySelector(".incoming-transfers") !== null);
          await assert.rejects(page.getByTestId("incoming-transfer-row").waitFor({ timeout: 50 }));
          await waitForHeldRoute();
          assert.ok(held);
          if (mode === "held-navigation") {
            await page.getByTestId("account-settings-nav").click();
            await page.waitForFunction(() => location.pathname.endsWith("/settings"));
          } else {
            await page.getByTestId("connect-wallet").click();
            await page.getByTestId("wallet-chooser").waitFor();
          }
          await held
            .fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: new Date(now + 600_000).toISOString(),
                page: transfer,
              },
            })
            .catch(() => {});
          await settle(page);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 0);
          assert.equal(creates, 1);
          if (mode === "held-wallet-dialog") {
            await page.getByTestId("close-wallet-chooser").click();
            await page.getByTestId("incoming-transfer-row").waitFor();
            assert.equal(creates, 2);
          }
        } else if (density) {
          await page.getByTestId("incoming-transfer-row").first().waitFor();
          const rows = page.getByTestId("incoming-transfer-row");
          assert.equal(await rows.count(), 8);
          const initialVisibility = await Promise.all(
            Array.from({ length: 8 }, (_, index) => rows.nth(index).isVisible()),
          );
          assert.equal(
            initialVisibility.filter(Boolean).length,
            8,
            `${engine}/${mode} initially visible rows`,
          );
          assert.equal(
            await page
              .locator(".incoming-transfer-details")
              .evaluateAll((items) => items.every((item) => !(item as HTMLDetailsElement).open)),
            true,
          );
          await page.getByTestId("incoming-transfer-sender-name").first().waitFor();
          assert.equal(
            await page.getByTestId("incoming-transfer-sender-name").first().innerText(),
            "Treasury sender",
          );
          assert.match(
            await rows.nth(0).locator(".incoming-transfer-summary > strong").innerText(),
            new RegExp(longSymbol),
          );
          assert.equal(
            await rows.nth(1).locator(".incoming-transfer-summary > strong").innerText(),
            "Unknown units",
          );
          const beforeExpand = ledger.length;
          const retentionDisclosure = page.getByTestId("toggle-activity-source");
          if ((await retentionDisclosure.getAttribute("aria-expanded")) === "false")
            await retentionDisclosure.click();
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/collapsed`);
          await page.getByTestId("incoming-source-details").locator("summary").click();
          await settle(page);
          const expandedVisibility = await Promise.all(
            Array.from({ length: 8 }, (_, index) => rows.nth(index).isVisible()),
          );
          assert.equal(expandedVisibility.filter(Boolean).length, 8);
          assert.equal(ledger.length, beforeExpand, `${engine}/${mode} disclosure fetch`);
          assert.equal(creates, 1);
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/expanded`);
          await rows.nth(0).locator(".incoming-transfer-details > summary").focus();
          await page.keyboard.press("Enter");
          assert.equal(
            await rows.nth(0).getByTestId("incoming-transfer-data").getAttribute("open"),
            null,
          );
          assert.equal(
            await rows.nth(0).getByTestId("incoming-transfer-exact-amount").isVisible(),
            true,
          );
          await revealIncomingData(page, rows.nth(0));
          assert.match(
            await rows.nth(0).innerText(),
            new RegExp(`Exact raw value\\s+${maxUint256}`),
          );
          assert.match(
            await rows.nth(0).innerText(),
            /Token\s+0x3333333333333333333333333333333333333333/,
          );
          assert.equal(
            await rows
              .nth(0)
              .getByLabel("Incoming transfer transaction hash. Select to copy.")
              .inputValue(),
            denseTransfer.rows[0]?.transactionHash,
          );
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/details`);
        } else {
          await page.getByTestId("incoming-transfer-row").waitFor();
          const row = await page.getByTestId("incoming-transfer-row").innerText();
          assert.match(row, /^Received from\s+0x2222…2222\s+1 ETH\n/);
          assert.equal(
            await page
              .locator(".incoming-transfer-record > .incoming-transfer-details")
              .evaluate((details) => (details as HTMLDetailsElement).open),
            false,
          );
          await page.getByTestId("activity-tab-pending").click();
          await page.getByTestId("activity-tab-history").click();
          await settle(page);
          assert.equal(creates, 1, "fresh remount uses the tab cache");
        }
        if (unified) {
          const retentionDisclosure = page.getByTestId("toggle-activity-source");
          if ((await retentionDisclosure.getAttribute("aria-expanded")) === "false")
            await retentionDisclosure.click();
        }
        const sourceSummary = unified
          ? await page
              .getByTestId("incoming-source-details")
              .locator(":scope > summary")
              .evaluate((summary) => {
                const bounds = summary.getBoundingClientRect();
                const style = getComputedStyle(summary);
                const text = document.createRange();
                text.selectNodeContents(summary);
                return {
                  bounds: bounds.toJSON(),
                  textBounds: [...text.getClientRects()].map((rect) => rect.toJSON()),
                  lineHeight: Number.parseFloat(style.lineHeight),
                  whiteSpace: style.whiteSpace,
                  width: bounds.width,
                  height: bounds.height,
                };
              })
          : undefined;
        if (sourceSummary) {
          assert.equal(sourceSummary.whiteSpace, "nowrap", "Source label retains intrinsic width");
          assert.equal(sourceSummary.textBounds.length, 1, "Source label occupies one text line");
          assert.ok(
            sourceSummary.width >= 44 && sourceSummary.height >= 44,
            "Source target is 44px",
          );
          const beforeSourceToggle = ledger.length;
          const details = page.getByTestId("incoming-source-details");
          const summary = details.locator(":scope > summary");
          assert.equal(await details.getAttribute("open"), null);
          await summary.focus();
          await page.keyboard.press("Enter");
          assert.notEqual(await details.getAttribute("open"), null);
          await page.keyboard.press("Enter");
          assert.equal(await details.getAttribute("open"), null);
          assert.equal(await summary.evaluate((item) => item === document.activeElement), true);
          assert.equal(ledger.length, beforeSourceToggle, "Source disclosure makes no API request");
        }
        const jobCalls = ledger.filter((entry) => entry.path.startsWith("/api/import-jobs"));
        assert.equal(
          ledger.filter((entry) => entry.path.startsWith("/api/safe-extensions?")).length,
          mode === "held-navigation" ? 1 : 0,
          `${engine}/${mode} exact Settings read ledger`,
        );
        if (creates > 0) {
          assert.equal(jobCalls.filter((entry) => entry.method === "POST").length, creates);
          assert.equal(jobCalls.filter((entry) => entry.method === "DELETE").length, creates);
        }
        await assertNoIncomingWalletCalls(page);
        if (linked) assert.deepEqual(wallet, []);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
        assert.equal(
          evidenceLedger.length,
          unified ? 6 : 0,
          "Each of the two loaded History documents consumes three display reads",
        );
        const geometry = unified
          ? await page.evaluate(() =>
              Object.fromEntries(
                [
                  ["source", ".incoming-transfers"],
                  ["row", ".incoming-transfer-record"],
                  ["summary", ".incoming-transfer-summary"],
                ].map(([key, selector]) => {
                  const rect = document.querySelector(selector ?? "")?.getBoundingClientRect();
                  return [
                    key,
                    rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
                  ];
                }),
              ),
            )
          : undefined;
        if (geometry)
          assert.ok(
            geometry.summary && geometry.summary.height >= 44,
            "native summary target height",
          );
        const initialIncomingHeader = incomingHeaderEvidence[0];
        if (initialIncomingHeader) {
          assert.equal(initialIncomingHeader.outerOpen, false, "Measure before the first opening");
          assert.equal(
            incomingHeaderEvidence[1]?.outerOpen,
            true,
            "Measure the actual first opening",
          );
          for (const observation of incomingHeaderEvidence)
            assertStableIncomingHeader(initialIncomingHeader.header, observation.header);
        }
        reports.push({
          engine,
          mode,
          creates,
          ledger,
          evidenceLedger,
          wallet,
          ...(geometry ? { geometry } : {}),
          ...(sourceSummary ? { sourceSummary } : {}),
          ...(initialIncomingHeader
            ? {
                incomingHeaderEvidence: {
                  baselinePhase: initialIncomingHeader.phase,
                  initialClosedToOpenedObserved:
                    initialIncomingHeader.outerOpen === false &&
                    incomingHeaderEvidence[1]?.outerOpen === true,
                  glyphStabilityChecked: true,
                  states: incomingHeaderEvidence,
                },
              }
            : {}),
        });
        await context.close();
      }, Promise.resolve());
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
  if (reportPath) await writeFile(reportPath, JSON.stringify(reports, null, 2) + "\n");
  console.log(JSON.stringify(reports));
} finally {
  await new Promise<void>((done) => server.close(() => done()));
}
