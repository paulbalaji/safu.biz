import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import {
  openActivityCategory,
  revealExactTransactionFields,
  assertTextFieldSelection,
} from "./account-ui-fixture.js";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
  settleAutomaticAccountReads,
} from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
import {
  safeImportPageSchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import {
  encodeFunctionData,
  numberToHex,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
  type Hex,
} from "viem";

// Built application and native browser events, synthetic stored observations and
// controlled unavailable ABI/source responses. No wallet acceptance, EVM effect or finality proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_ACTIVITY_DETAILS_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_ACTIVITY_DETAILS_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_ACTIVITY_DETAILS_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
let currentContext = "setup";
process.on("uncaughtExceptionMonitor", (error) => {
  const detail = `${currentContext}: ${error.stack ?? error.message}`;
  const message = (
    detail.length <= 4000 ? detail : `${detail.slice(0, 3000)}\n...\n${detail.slice(-995)}`
  )
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
  console.error(`::error title=Activity details fixture::${message}`);
});
const expectAbsent = process.env.SAFU_ACTIVITY_DETAILS_EXPECT_ABSENT === "1";
await mkdir(output, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const otherSafe = "0x2222222222222222222222222222222222222222";
const target = "0x3333333333333333333333333333333333333333";
const recipient = "0x4444444444444444444444444444444444444444";
const owner = "0x5555555555555555555555555555555555555555";
const bookmarkKey = "safu.saved-safes.v1";
const activityKey = "safu.safe-activity.v1";
const submissionKey = "safu.submission.v1";
const word = (input: number) => BigInt(input).toString(16).padStart(64, "0");
const addressWord = `000000000000000000000000${recipient.slice(2)}`;
const transferData: Hex = `0xa9059cbb${addressWord}${word(7)}`;
function make(data: Hex, nonce: number, operation: 0 | 1 = 0, value = "19") {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: target,
      value,
      data,
      operation,
      nonce: String(nonce),
      safeTxGas: "23",
      baseGas: "29",
      gasPrice: "31",
      gasToken: zeroAddress,
      refundReceiver: recipient,
    },
  });
}
function entry(data: Hex = "0x", operation = 0) {
  return `${operation.toString(16).padStart(2, "0")}${recipient.slice(2)}${word(0)}${word((data.length - 2) / 2)}${data.slice(2)}`;
}
function batch(packed: string): Hex {
  return `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
}
const transfer = make(transferData, 7);
const approval = make(`0x095ea7b3${addressWord}${word(7)}`, 10);
const maximumUint = ((1n << 256n) - 1n).toString();
const native = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...make("0x", 3).transaction,
    value: maximumUint,
    nonce: maximumUint,
    safeTxGas: maximumUint,
    baseGas: maximumUint,
    gasPrice: maximumUint,
  },
});
const nested = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...make(batch(entry(transferData) + entry(batch(entry("0xdeadbeef")), 1)), 4, 1).transaction,
    value: "0",
    safeTxGas: maximumUint,
    baseGas: "0",
    gasPrice: maximumUint,
    gasToken: recipient,
    refundReceiver: zeroAddress,
  },
});
const incomplete = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...make(batch(entry().repeat(128)), 5, 1).transaction,
    value: "0",
    nonce: "0",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    refundReceiver: zeroAddress,
  },
});
const forged = { ...make("0xdeadbeef", 6), safeTxHash: numberToHex(42, { size: 32 }) };
function row(proposal: SafeProposal, history: boolean): SafeImportRow {
  return {
    proposal,
    approvalCandidates:
      proposal.safeTxHash === transfer.safeTxHash || proposal.safeTxHash === approval.safeTxHash
        ? [
            {
              owner,
              signature: `0x${(proposal.safeTxHash === transfer.safeTxHash ? "11" : "22").repeat(64)}1b`,
            },
          ]
        : [],
    examinedApprovals:
      proposal.safeTxHash === transfer.safeTxHash || proposal.safeTxHash === approval.safeTxHash
        ? 1
        : 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: history,
      isSuccessful: history ? true : null,
      transactionHash: history ? numberToHex(99, { size: 32 }) : null,
      blockNumber: history ? "123" : null,
      submissionDate: null,
      executionDate: null,
    },
  };
}
function page(
  kind: "pending" | "history",
  rows: SafeProposal[],
  offset: 0 | 2,
  hasMore = false,
): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind,
    offset,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: rows.map((proposal) => row(proposal, kind === "history")),
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: hasMore ? 2 : null,
    hasMore,
  });
}
const initialPages = [
  page("pending", [transfer, approval], 0),
  page("history", [native, nested], 0, true),
  page("history", [incomplete, forged], 2),
];
const bookmarks = JSON.stringify({
  schemaVersion: bookmarkKey,
  safes: [
    { chainId: 31337, safe, name: "Treasury" },
    { chainId: 31337, safe: otherSafe, name: "Operations" },
  ],
});
const activitySeed = {
  schemaVersion: "safu.safe-activity.v3",
  generation: "legacy",
  pages: initialPages,
  scopes: [safe, otherSafe].map((accountAddress) => ({
    chainId: 31337,
    safe: accountAddress,
    epoch: "legacy",
    automatic: false,
  })),
};
const activity = JSON.stringify(activitySeed);
const submission = JSON.stringify({
  schemaVersion: submissionKey,
  status: "submitted",
  chainId: 31337,
  safe,
  transactionHash: numberToHex(101, { size: 32 }),
});
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [];
const reviewRefreshReads: { width: number; path: string }[] = [];
const ledger: { width: number; path: string }[] = [];
const results: unknown[] = [];
const enrichmentResults: unknown[] = [];
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const file = resolve(
      dist,
      url.pathname === "/" ||
        (request.headers.accept?.includes("text/html") &&
          !url.pathname.startsWith("/api/") &&
          extname(url.pathname) === "")
        ? "index.html"
        : `.${url.pathname}`,
    );
    assert.equal(relative(dist, file).startsWith(".."), false);
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    const body = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch();
async function frames(tab: Page) {
  await tab.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function revealActivityData(tab: Page) {
  const disclosure = tab.getByTestId("activity-transaction-data");
  if ((await disclosure.getAttribute("open")) === null)
    await disclosure.locator(":scope > summary").click();
  await tab.getByTestId("review-data").waitFor();
}
async function assertExactFieldGrid(tab: Page, proposal: SafeProposal) {
  const fields = tab.locator(".safe-activity-details .transaction-fields .signed-fields");
  await Object.entries(proposal.transaction)
    .filter(([field]) => field !== "data")
    .reduce<Promise<void>>(async (previous, [field, value]) => {
      await previous;
      const control = tab.getByTestId(`review-${field}`).locator(".transaction-copy-value");
      assert.equal(await control.textContent(), String(value), `${field} keeps every signed digit`);
      await control.focus();
      assert.equal(
        await control.evaluate((element) => element.ownerDocument.getSelection()?.toString()),
        String(value),
        `${field} selects the complete signed value`,
      );
    }, Promise.resolve());
  const calldata = tab.getByTestId("review-data");
  assert.equal(await calldata.inputValue(), proposal.transaction.data);
  await assertTextFieldSelection(
    tab,
    calldata,
    tab.getByTestId("review-refundReceiver").locator(".transaction-copy-value"),
    proposal.transaction.data,
  );
  const geometry = await fields.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const container = element.closest(".safe-activity-details");
    if (!(container instanceof HTMLElement)) throw new Error("Missing details container");
    const cells = [...element.children];
    return {
      containerWidth: container.clientWidth,
      columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/).filter(Boolean).length,
      contained: cells.every((cell) => {
        const cellBounds = cell.getBoundingClientRect();
        return (
          cellBounds.left >= bounds.left - 1 &&
          cellBounds.right <= bounds.right + 1 &&
          cell.scrollWidth <= cell.clientWidth + 1
        );
      }),
      fullWidthIdentities: cells
        .filter((cell) => cell.classList.contains("wide-field"))
        .every((cell) => {
          const cellBounds = cell.getBoundingClientRect();
          return (
            Math.abs(cellBounds.left - bounds.left) <= 1 &&
            Math.abs(cellBounds.width - bounds.width) <= 1
          );
        }),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  });
  assert.equal(geometry.columns, geometry.containerWidth < 320 ? 1 : 2);
  assert.equal(geometry.contained, true, "Every exact field wraps inside its cell");
  assert.equal(geometry.fullWidthIdentities, true, "All identity fields span the grid");
  assert.ok(geometry.overflow <= 1, "Complete signed fields cause no horizontal overflow");
  return geometry;
}
async function storage(tab: Page) {
  return tab.evaluate(
    (keys) => ({
      bookmarks: localStorage.getItem(keys.bookmarkKey),
      activity: localStorage.getItem(keys.activityKey),
      submission: sessionStorage.getItem(keys.submissionKey),
      sentinel: localStorage.getItem("safu.details-sentinel"),
    }),
    { bookmarkKey, activityKey, submissionKey },
  );
}
// Seed before application initialization on both existing page loads. Keeping the
// reload preserves the two initial chain reads exercised by the request ledger.
async function seedDetailsContext(context: BrowserContext, activityText: string) {
  await context.addInitScript(
    (seed) => {
      if (location.origin !== seed.origin) return;
      localStorage.setItem(seed.bookmarkKey, seed.bookmarks);
      localStorage.setItem(seed.activityKey, seed.activityText);
      sessionStorage.setItem(seed.submissionKey, seed.submission);
      localStorage.setItem("safu.details-sentinel", "preserve me");
    },
    { origin, bookmarkKey, activityKey, submissionKey, bookmarks, activityText, submission },
  );
}
async function runViewport(width: number) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await context.exposeFunction("unexpectedDetailsWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Offline details must not access a wallet");
  });
  await context.addInitScript(() => {
    Reflect.set(window, "ethereum", {
      on() {},
      removeListener() {},
      request(input: unknown) {
        const bridge: unknown = Reflect.get(window, "unexpectedDetailsWallet");
        if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
        return bridge(input);
      },
    });
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(ledger.length < 64, "Bounded controlled API work");
    ledger.push({ width, path: url.pathname });
    if (url.pathname === "/api/chains")
      return route.fulfill({
        json: {
          chains: [
            {
              chainId: 31337,
              name: "Local fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    if (url.pathname === "/api/safe")
      return route.fulfill({
        json: {
          chainId: 31337,
          safe: url.searchParams.get("address"),
          blockNumber: "123",
          version: "1.5.0",
          nonce: "7",
          owners: [owner],
          threshold: 1,
        },
      });
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId: 31337,
          safe: url.searchParams.get("address"),
          blockNumber: "123",
          balance: "1000000000000000000",
        },
      });
    if (url.pathname === "/api/token") {
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("address"), safe);
      assert.equal(url.searchParams.get("token"), target);
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "Offline token metadata" } },
      });
    }
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({ json: unsupportedSafeImportFixture(url) });
    errors.push(`Unexpected API ${url.pathname}`);
    return route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "Unexpected fixture request" } },
    });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  tab.on("pageerror", (error) => errors.push(error.message));
  const longApprovalRail = width === 768;
  const activityText = longApprovalRail
    ? JSON.stringify({
        ...activitySeed,
        pages: initialPages.map((sourcePage) =>
          safeImportPageSchema.parse({
            ...sourcePage,
            rows: sourcePage.rows.map((sourceRow) =>
              sourceRow.proposal.safeTxHash === transfer.safeTxHash
                ? {
                    ...sourceRow,
                    approvalCandidates: [
                      ...sourceRow.approvalCandidates,
                      { owner: recipient, signature: `0x${"22".repeat(64)}1b` },
                      { owner: otherSafe, signature: `0x${"33".repeat(64)}1b` },
                    ],
                    examinedApprovals: 3,
                  }
                : sourceRow,
            ),
          }),
        ),
      })
    : activity;
  await seedDetailsContext(context, activityText);
  const [initialChains] = await Promise.all([
    tab.waitForResponse((response) => new URL(response.url()).pathname === "/api/chains"),
    tab.goto(origin),
  ]);
  assert.equal(initialChains.status(), 200);
  await tab.reload();
  await tab.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await settleAutomaticAccountReads(tab);
  const firstTokenRead = expectAbsent
    ? undefined
    : tab.waitForResponse((response) => new URL(response.url()).pathname === "/api/token");
  await openActivityCategory(tab);
  await tab.getByTestId("safe-activity").waitFor();
  if (firstTokenRead) assert.equal((await firstTokenRead).status(), 503);
  await frames(tab);
  assert.equal(await tab.getByTestId("safe-activity-row").count(), 6);
  const before = await storage(tab),
    requestsBefore = ledger.length;
  if (expectAbsent) {
    assert.equal(await tab.getByTestId("toggle-activity-details").count(), 0);
    assert.equal(await tab.getByTestId("activity-calldata-details").count(), 0);
    await tab.screenshot({ path: resolve(reportDirectory, `before-${width}.png`), fullPage: true });
    results.push({
      width,
      before: "Six rows have no local calldata details",
      requests: ledger.length - requestsBefore,
    });
    await context.close();
    return;
  }
  const reference = tab.getByTestId("submitted-transaction");
  const referenceDetails = reference.locator(".submission-reference-details");
  const referenceSummary = referenceDetails.locator(":scope > summary");
  assert.equal(
    await reference.getByTestId("submission-hash").inputValue(),
    numberToHex(101, { size: 32 }),
  );
  assert.equal(await reference.getByText(safe, { exact: true }).count(), 1);
  assert.equal(await referenceDetails.getAttribute("open"), null);
  const referenceClosed = await reference.boundingBox();
  assert.ok(referenceClosed);
  const referenceTargets = await Promise.all(
    [
      referenceSummary,
      reference.getByTestId("check-submission"),
      reference.getByTestId("acknowledge-submission"),
    ].map((control) => control.boundingBox()),
  );
  for (const box of referenceTargets)
    assert.ok(box && box.height >= 44, "Reference actions keep 44px targets");
  assert.equal(
    await reference
      .getByTestId("submission-hash")
      .evaluate((element) => element.scrollHeight <= element.clientHeight),
    true,
    "The complete accepted hash fits its visible field",
  );
  await referenceSummary.focus();
  await tab.keyboard.press("Enter");
  assert.notEqual(await referenceDetails.getAttribute("open"), null);
  assert.match(await referenceDetails.innerText(), /Restored reference only/);
  await tab.keyboard.press("Enter");
  assert.equal(await referenceDetails.getAttribute("open"), null);
  assert.equal(ledger.length, requestsBefore, "Reference details issue no request");
  assert.deepEqual(await storage(tab), before);
  assert.equal(await tab.getByTestId("toggle-activity-details").count(), 6);
  const rowFor = (proposal: SafeProposal) =>
    tab.locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`);
  const transferRow = rowFor(transfer),
    transferButton = transferRow.getByTestId("toggle-activity-details");
  const queueUrl = tab.url();
  const transferSummary = transferRow.getByTestId("toggle-activity-summary");
  assert.equal(await transferRow.locator(".safe-activity-nonce > span").innerText(), "#7");
  const ordinaryNonceFits = await Promise.all(
    [transfer, approval].map(async (proposal) => {
      const nonce = rowFor(proposal).locator(".safe-activity-nonce > span");
      assert.equal(await nonce.textContent(), `#${proposal.transaction.nonce}`);
      return nonce.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth + 1 &&
          element.scrollHeight <= element.clientHeight + 1,
      );
    }),
  );
  assert.deepEqual(
    ordinaryNonceFits,
    [true, true],
    "Ordinary #7 and #10 remain completely visible",
  );
  await transferSummary.locator(".safe-activity-kind").click();
  assert.equal(
    await transferButton.getAttribute("aria-expanded"),
    "true",
    "The summary body expands the row",
  );
  assert.equal(tab.url(), queueUrl, "Summary clicks preserve the queue URL");
  await transferSummary.locator(".safe-activity-target").click();
  assert.equal(
    await transferButton.getAttribute("aria-expanded"),
    "false",
    "The summary body collapses the row",
  );
  await transferSummary.focus();
  await tab.keyboard.press("Enter");
  assert.equal(
    await transferButton.getAttribute("aria-expanded"),
    "true",
    "The summary is keyboard accessible",
  );
  await transferButton.click();
  await transferButton.focus();
  await tab.keyboard.press("Enter");
  await tab.getByTestId("activity-calldata-details").waitFor();
  assert.equal(await transferButton.getAttribute("aria-expanded"), "true");
  assert.equal(tab.url(), queueUrl, "Inline expansion preserves the queue URL");
  assert.equal(await tab.getByTestId("activity-tab-pending").isVisible(), true);
  assert.equal(
    await tab.getByTestId("safe-activity-row").count(),
    6,
    "Other queue and history rows remain available",
  );
  const control = await transferButton.getAttribute("aria-controls");
  assert.equal(await tab.getByTestId("activity-calldata-details").getAttribute("id"), control);
  assert.equal(await tab.getByTestId("explanation-action").textContent(), "Transfer call");
  assert.equal(await tab.getByTestId("review-to").isVisible(), false);
  assert.equal(await tab.getByTestId("activity-details-hash").isVisible(), false);
  const dataSummary = tab.getByTestId("activity-transaction-data").locator(":scope > summary");
  const summaryBox = await dataSummary.boundingBox();
  assert.ok(summaryBox && summaryBox.height >= 44, "Transaction data has a readable touch target");
  const detailsBox = await transferRow.getByTestId("activity-calldata-details").boundingBox();
  const meaningBox = await transferRow.locator(".safe-activity-meaning").boundingBox();
  const approvalsBox = await transferRow.locator(".transaction-approval-candidates").boundingBox();
  const rawBox = await transferRow.getByTestId("activity-transaction-data").boundingBox();
  assert.ok(detailsBox && meaningBox && approvalsBox && rawBox);
  for (const box of [meaningBox, rawBox, approvalsBox]) {
    assert.ok(
      box.x >= detailsBox.x - 1 && box.x + box.width <= detailsBox.x + detailsBox.width + 1,
      "Meaning, raw data and audit stay inside the expanded transaction",
    );
  }
  if (width >= 1280) {
    assert.ok(
      Math.abs(rawBox.x - meaningBox.x) <= 1 &&
        Math.abs(rawBox.width - meaningBox.width) <= 1 &&
        rawBox.y >= meaningBox.y + meaningBox.height - 1,
      "Meaning and raw transaction data form the desktop left column",
    );
    assert.ok(
      approvalsBox.x >= meaningBox.x + meaningBox.width - 1 &&
        Math.abs(approvalsBox.y - meaningBox.y) <= 1,
      "Audit evidence uses the desktop right column beside meaning and raw data",
    );
  } else {
    assert.ok(
      rawBox.y >= meaningBox.y + meaningBox.height - 1 &&
        approvalsBox.y >= rawBox.y + rawBox.height - 1,
      "Narrow layouts follow the natural meaning, raw data and audit order",
    );
  }
  const importedDetails = transferRow.locator(".transaction-candidate-details");
  const importedDetailsSummary = importedDetails.locator(":scope > summary");
  const auditRail = transferRow.locator(".transaction-approval-candidates");
  assert.equal(await importedDetails.getAttribute("open"), null);
  await dataSummary.focus();
  await tab.keyboard.press("Tab");
  assert.equal(
    await auditRail.evaluate(
      (element) =>
        element.ownerDocument.activeElement !== null &&
        element.contains(element.ownerDocument.activeElement),
    ),
    true,
    "Tab moves from Transaction data into the audit rail in document order",
  );
  await importedDetailsSummary.focus();
  await tab.keyboard.press("Enter");
  assert.equal(await importedDetails.getAttribute("open"), "");
  assert.equal(
    await transferRow.getByTestId("activity-approval").count(),
    longApprovalRail ? 3 : 1,
  );
  const importedApproval = transferRow.getByTestId("activity-approval").first();
  await importedApproval.locator(":scope > summary").focus();
  await tab.keyboard.press("Space");
  assert.equal(
    await importedApproval.getAttribute("open"),
    "",
    "Approval bytes remain available through a nested disclosure",
  );
  assert.equal(
    await transferButton.getAttribute("aria-expanded"),
    "true",
    "Opening approval bytes keeps the transaction open",
  );
  assert.deepEqual(await importedApproval.locator("code").allTextContents(), [
    owner,
    `0x${"11".repeat(64)}1b`,
  ]);
  const openRailBox = await transferRow.locator(".transaction-approval-candidates").boundingBox();
  const followingRawBox = await transferRow.getByTestId("activity-transaction-data").boundingBox();
  const openMeaningBox = await transferRow.locator(".safe-activity-meaning").boundingBox();
  assert.ok(openRailBox && followingRawBox && openMeaningBox);
  if (width >= 1280)
    assert.ok(
      Math.abs(followingRawBox.x - openMeaningBox.x) <= 1 &&
        Math.abs(followingRawBox.width - openMeaningBox.width) <= 1 &&
        followingRawBox.y >= openMeaningBox.y + openMeaningBox.height - 1 &&
        openRailBox.x >= openMeaningBox.x + openMeaningBox.width - 1,
      "Expanded audit evidence remains in the right column beside the left raw-data stack",
    );
  else
    assert.ok(
      openRailBox.y >= followingRawBox.y + followingRawBox.height - 1,
      "Expanded audit evidence follows raw data without overlap on narrow layouts",
    );
  await tab.keyboard.press("Space");
  await importedDetailsSummary.focus();
  await tab.keyboard.press("Enter");
  assert.equal(await importedDetails.getAttribute("open"), null);
  assert.equal(
    await importedDetailsSummary.evaluate(
      (element) => element.ownerDocument.activeElement === element,
    ),
    true,
    "Closing the audit disclosure keeps keyboard focus on its summary",
  );
  await tab.screenshot({
    path: resolve(reportDirectory, `compact-transfer-${width}.png`),
    fullPage: true,
  });
  const expandedBox = await transferRow.locator(".safe-activity-expanded").boundingBox();
  assert.ok(
    expandedBox && expandedBox.height < (width > 900 ? 420 : 650),
    `Default details stay compact before raw fields are opened (${width}px: ${expandedBox?.height}px)`,
  );
  await dataSummary.focus();
  const beforeOpenRaw = await transferRow.getByTestId("activity-transaction-data").boundingBox();
  assert.ok(beforeOpenRaw);
  await tab.keyboard.press("Enter");
  assert.equal(
    await transferButton.getAttribute("aria-expanded"),
    "true",
    "Nested disclosure does not collapse the transaction",
  );
  assert.equal(await tab.getByTestId("review-to").isVisible(), true);
  if (width >= 1280) {
    const openedRaw = await transferRow.getByTestId("activity-transaction-data").boundingBox();
    const openedDetails = await transferRow.getByTestId("activity-calldata-details").boundingBox();
    const openedMeaning = await transferRow.locator(".safe-activity-meaning").boundingBox();
    const openedAudit = await transferRow.locator(".transaction-approval-candidates").boundingBox();
    assert.ok(openedRaw && openedDetails && openedMeaning && openedAudit);
    assert.ok(
      Math.abs(openedRaw.x - beforeOpenRaw.x) <= 1 &&
        Math.abs(openedRaw.y - beforeOpenRaw.y) <= 1 &&
        Math.abs(openedRaw.width - beforeOpenRaw.width) <= 1 &&
        Math.abs(openedRaw.x - openedMeaning.x) <= 1 &&
        Math.abs(openedRaw.width - openedMeaning.width) <= 1 &&
        Math.abs(openedRaw.y - (openedMeaning.y + openedMeaning.height)) <= 1 &&
        openedAudit.x >= openedRaw.x + openedRaw.width - 1 &&
        openedRaw.x + openedRaw.width <= openedDetails.x + openedDetails.width + 1,
      "Opening exact data keeps its position and width directly below meaning beside the audit",
    );
    await dataSummary.focus();
    await tab.keyboard.press("Enter");
    const closedRaw = await transferRow.getByTestId("activity-transaction-data").boundingBox();
    const closedMeaning = await transferRow.locator(".safe-activity-meaning").boundingBox();
    assert.ok(closedRaw && closedMeaning);
    assert.ok(
      Math.abs(closedRaw.x - closedMeaning.x) <= 1 &&
        Math.abs(closedRaw.width - closedMeaning.width) <= 1 &&
        Math.abs(closedRaw.x - beforeOpenRaw.x) <= 1 &&
        Math.abs(closedRaw.y - beforeOpenRaw.y) <= 1 &&
        Math.abs(closedRaw.width - beforeOpenRaw.width) <= 1,
      "Closing exact data keeps the same compact left-column position and width",
    );
    assert.equal(
      await dataSummary.evaluate((element) => element.ownerDocument.activeElement === element),
      true,
      "The raw-data summary retains keyboard focus when closed",
    );
    await tab.keyboard.press("Enter");
  }
  assert.deepEqual(
    await transferRow.locator(".transaction-fields .signed-fields dt").allTextContents(),
    [
      "Target",
      "Value (base units)",
      "Operation",
      "Nonce",
      "Safe tx gas",
      "Base gas",
      "Gas price",
      "Gas token",
      "Refund receiver",
    ],
    "Exact fields show each human label once without a repeated raw key",
  );
  await Promise.all(
    Object.entries(transfer.transaction)
      .filter(([field]) => field !== "data")
      .map(async ([field, value]) => {
        assert.equal(
          await tab.getByTestId(`review-${field}`).locator(".transaction-copy-value").textContent(),
          String(value),
          `${field} retains its exact signed value`,
        );
      }),
  );
  assert.equal(
    (await tab.getByTestId("review-operation").innerText()).trim(),
    "0 · CALL",
    "Operation keeps its exact value and meaning on one readable line",
  );
  assert.equal(
    await tab.getByTestId("review-operation").locator(".transaction-field-meaning").textContent(),
    " · CALL",
  );
  const calldata = tab.getByTestId("review-data");
  assert.equal(await calldata.inputValue(), transfer.transaction.data);
  const targetValue = tab.getByTestId("review-to").locator(".transaction-copy-value");
  await targetValue.focus();
  assert.equal(
    await targetValue.evaluate((element) => element.ownerDocument.getSelection()?.toString()),
    transfer.transaction.to,
    "Focusing an exact field selects its complete signed value",
  );
  const storedHash = tab.getByTestId("activity-details-hash").locator("code");
  assert.equal(await storedHash.textContent(), transfer.safeTxHash);
  await storedHash.focus();
  assert.equal(
    await storedHash.evaluate((element) => element.ownerDocument.getSelection()?.toString()),
    transfer.safeTxHash,
    "Focusing the stored hash selects the complete value",
  );
  await assertTextFieldSelection(
    tab,
    calldata,
    tab.getByTestId("review-refundReceiver").locator(".transaction-copy-value"),
    transfer.transaction.data,
  );
  if (width === 1280) {
    const rawNode = await transferRow.getByTestId("activity-transaction-data").elementHandle();
    const calldataNode = await calldata.elementHandle();
    assert.ok(rawNode && calldataNode);
    await [390, 1280].reduce<Promise<void>>(async (previous, resizedWidth) => {
      await previous;
      await tab.setViewportSize({ width: resizedWidth, height: 900 });
      await frames(tab);
      assert.equal(
        await rawNode.evaluate(
          (element) =>
            element instanceof HTMLDetailsElement &&
            element.isConnected &&
            element === document.querySelector('[data-testid="activity-transaction-data"]') &&
            element.open,
        ),
        true,
        "Resize preserves the same open raw-data disclosure",
      );
      assert.equal(
        await calldataNode.evaluate(
          (element) =>
            element instanceof HTMLTextAreaElement &&
            element.isConnected &&
            element === document.querySelector('[data-testid="review-data"]') &&
            document.activeElement === element &&
            element.selectionStart === 0 &&
            element.selectionEnd === element.value.length,
        ),
        true,
        "Resize preserves the same focused calldata node and its complete selection",
      );
    }, Promise.resolve());
    await rawNode.dispose();
    await calldataNode.dispose();
  }
  const density = await transferRow
    .locator(".transaction-fields .signed-fields")
    .evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const container = element.closest(".safe-activity-details");
      if (!(container instanceof HTMLElement))
        throw new Error("Missing Activity details container");
      const children = [...element.children].map((child) => child.getBoundingClientRect());
      return {
        columns: getComputedStyle(element).gridTemplateColumns.split(/\s+/).filter(Boolean).length,
        containerWidth: container.clientWidth,
        width: bounds.width,
        height: bounds.height,
        contained: children.every(
          (child) => child.left >= bounds.left - 1 && child.right <= bounds.right + 1,
        ),
      };
    });
  assert.equal(
    density.columns,
    density.containerWidth < 320 ? 1 : 2,
    "Activity exact fields use the compact container-responsive grid",
  );
  assert.equal(density.contained, true, "Exact field values stay inside the compact grid");
  await tab.screenshot({ path: resolve(reportDirectory, `transfer-${width}.png`), fullPage: true });
  const approvalRow = rowFor(approval);
  const approvalButton = approvalRow.getByTestId("toggle-activity-details");
  await approvalButton.click();
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    2,
    "Two transaction rows can remain expanded together",
  );
  assert.equal(await transferButton.getAttribute("aria-expanded"), "true");
  assert.equal(await approvalButton.getAttribute("aria-expanded"), "true");
  assert.notEqual(await approvalButton.getAttribute("aria-controls"), control);
  await approvalRow.getByTestId("activity-transaction-data").locator(":scope > summary").click();
  assert.equal(
    await transferRow.getByTestId("activity-details-hash").textContent(),
    transfer.safeTxHash,
  );
  assert.equal(
    await approvalRow.getByTestId("activity-details-hash").textContent(),
    approval.safeTxHash,
  );
  assert.equal(
    await transferRow.getByTestId("review-data").inputValue(),
    transfer.transaction.data,
  );
  assert.equal(
    await approvalRow.getByTestId("review-data").inputValue(),
    approval.transaction.data,
  );
  assert.deepEqual(
    await importedApproval.locator("code").allTextContents(),
    [owner, `0x${"11".repeat(64)}1b`],
    "Opening a second transaction preserves the first row's exact signature evidence",
  );
  const secondSignatures = approvalRow.locator(".transaction-candidate-details");
  await secondSignatures.locator(":scope > summary").click();
  const secondApproval = approvalRow.getByTestId("activity-approval");
  await secondApproval.locator(":scope > summary").focus();
  await tab.keyboard.press("Space");
  assert.equal(
    tab.url(),
    queueUrl,
    "Opening the second signature disclosure preserves the queue URL",
  );
  assert.deepEqual(
    await secondApproval.locator("code").allTextContents(),
    [owner, `0x${"22".repeat(64)}1b`],
    "The same reported owner retains different exact candidate bytes in the second row",
  );
  const approvalIds = await tab
    .getByTestId("activity-approval")
    .evaluateAll((elements) => elements.map((element) => element.id));
  assert.ok(approvalIds.length >= 2, "Both rows expose their own owner disclosure");
  assert.equal(
    new Set(approvalIds).size,
    approvalIds.length,
    "Signature disclosure IDs are transaction-scoped",
  );
  await tab.screenshot({
    path: resolve(reportDirectory, `multiple-details-${width}.png`),
    fullPage: true,
  });
  await transferButton.click();
  assert.equal(await transferButton.getAttribute("aria-expanded"), "false");
  assert.equal(
    await approvalButton.getAttribute("aria-expanded"),
    "true",
    "Collapsing one transaction leaves the second expanded",
  );
  assert.equal(await tab.getByTestId("activity-calldata-details").count(), 1);
  assert.equal(await transferRow.count(), 1, "Inline expansion retains the other queue rows");
  assert.equal(tab.url(), queueUrl);
  assert.match(
    await tab.getByTestId("activity-calldata-details").innerText(),
    /Amount or token ID/,
  );
  await transferButton.click();
  assert.equal(await tab.getByTestId("activity-calldata-details").count(), 2);
  await openActivityCategory(tab, "history");
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    0,
    "Changing category closes both prior Details panels",
  );
  await rowFor(native).getByTestId("toggle-activity-details").click();
  await revealActivityData(tab);
  const maximumFields = await assertExactFieldGrid(tab, native);
  const maximumNonce = rowFor(native).locator(".safe-activity-nonce > span");
  assert.equal(await maximumNonce.textContent(), `#${native.transaction.nonce}`);
  assert.equal(
    await rowFor(native)
      .getByRole("link", { name: `#${native.transaction.nonce}`, exact: true })
      .count(),
    1,
    "The full nonce remains the link's accessible identity",
  );
  const maximumNonceGeometry = await maximumNonce.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    oneLine: element.scrollHeight <= element.clientHeight + 1,
    clipped: element.scrollWidth > element.clientWidth,
    whitespace: getComputedStyle(element).whiteSpace,
    overflow: getComputedStyle(element).textOverflow,
  }));
  assert.ok(maximumNonceGeometry.width <= 56, "The nonce stays within its current column");
  assert.equal(maximumNonceGeometry.oneLine, true);
  assert.equal(maximumNonceGeometry.clipped, true);
  assert.equal(maximumNonceGeometry.whitespace, "nowrap");
  assert.equal(maximumNonceGeometry.overflow, "ellipsis");
  if (width === 320 || width === 390)
    await tab.screenshot({
      path: resolve(reportDirectory, `maximum-fields-${width}.png`),
      fullPage: true,
    });
  const boundaryFields: Awaited<ReturnType<typeof assertExactFieldGrid>>[] = [];
  if (width === 390) {
    await [319, 320].reduce<Promise<void>>(async (previous, containerWidth) => {
      await previous;
      const viewport = tab.viewportSize();
      assert.ok(viewport);
      const currentWidth = await tab
        .getByTestId("activity-calldata-details")
        .evaluate((element) => element.clientWidth);
      await tab.setViewportSize({
        width: viewport.width + containerWidth - currentWidth,
        height: viewport.height,
      });
      await frames(tab);
      const geometry = await assertExactFieldGrid(tab, native);
      assert.equal(
        geometry.containerWidth,
        containerWidth,
        "Exercise the measured container boundary",
      );
      boundaryFields.push(geometry);
    }, Promise.resolve());
    await tab.setViewportSize({ width, height: 900 });
    await frames(tab);
    await assertExactFieldGrid(tab, native);
  }
  await rowFor(native).getByTestId("toggle-activity-details").click();
  await rowFor(nested).getByTestId("toggle-activity-details").click();
  await revealActivityData(tab);
  const mixedFields = await assertExactFieldGrid(tab, nested);
  assert.equal(await tab.getByTestId("explanation-action").textContent(), "Possible batch");
  assert.match(await rowFor(nested).innerText(), /Raw value field/);
  const callsDisclosure = tab.getByTestId("explanation-encoded-calls");
  assert.equal(
    await callsDisclosure.getAttribute("open"),
    null,
    "Batch calls stay collapsed initially",
  );
  await callsDisclosure.locator(":scope > summary").click();
  const outerChild = tab.locator('[data-testid=explanation-call][data-call-path="1"]');
  await outerChild.locator(":scope > summary").click();
  const innerChild = tab.locator('[data-testid=explanation-call][data-call-path="1.0"]');
  await innerChild.locator(":scope > summary").click();
  await innerChild.getByTestId("explanation-issue").waitFor();
  assert.match(await innerChild.innerText(), /No built-in candidate matches/);
  assert.equal(await tab.getByTestId("lookup-function").count(), 0);
  assert.equal(await tab.getByTestId("lookup-contract-abi").count(), 0);
  await rowFor(nested).getByTestId("toggle-activity-details").click();
  await openActivityCategory(tab, "history");
  await rowFor(incomplete).getByTestId("toggle-activity-details").click();
  await revealActivityData(tab);
  const zeroFields = await assertExactFieldGrid(tab, incomplete);
  assert.match(
    await tab.getByTestId("activity-calldata-details").innerText(),
    /127 expanded calls · interpretation incomplete/,
  );
  await rowFor(incomplete).getByTestId("toggle-activity-details").click();
  await openActivityCategory(tab, "history");
  await rowFor(forged).getByTestId("toggle-activity-details").click();
  await tab.getByTestId("activity-details-refusal").waitFor();
  assert.equal(await tab.getByTestId("review-data").isVisible(), false);
  await revealActivityData(tab);
  assert.equal(await tab.getByTestId("review-data").inputValue(), "0xdeadbeef");
  assert.equal(await tab.getByTestId("transaction-explanation").count(), 0);
  await tab.getByTestId("toggle-history-filter").click();
  const historyFilter = tab.getByTestId("history-filter");
  await historyFilter.getByRole("button", { name: "Received", exact: true }).click();
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    0,
    "Changing the displayed History filter clears expansion",
  );
  await historyFilter.getByRole("button", { name: "Clear", exact: true }).click();
  assert.equal(
    await rowFor(forged).getByTestId("toggle-activity-details").getAttribute("aria-expanded"),
    "false",
    "Restoring the filtered record does not restore stale expansion",
  );
  await openActivityCategory(tab);
  await transferButton.click();
  await transferButton.focus();
  await tab.keyboard.press("Space");
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    1,
    "Space preserves native link semantics",
  );
  await tab.keyboard.press("Enter");
  assert.equal(await tab.getByTestId("activity-calldata-details").count(), 0);
  assert.equal(await transferButton.getAttribute("aria-expanded"), "false");
  await transferButton.click();
  await frames(tab);
  assert.equal(ledger.length, requestsBefore, "All details interactions are offline");
  assert.deepEqual(
    await storage(tab),
    before,
    "Reading leaves bookmarks, snapshots and accepted hash unchanged",
  );
  await transferRow.locator("a.safe-activity-nonce").click();
  assert.equal(
    new URL(tab.url()).pathname.endsWith(transfer.safeTxHash),
    true,
    "The nonce link opens the shareable transaction page",
  );
  assert.equal(await tab.getByTestId("activity-tab-pending").count(), 0);
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    1,
    "A shareable transaction URL renders only its selected row",
  );
  assert.equal(ledger.length, requestsBefore, "Opening retained transaction URLs is offline");
  const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `No horizontal overflow at ${width}: ${overflow}`);
  const writer = await context.newPage();
  await writer.goto(`${origin}/favicon.svg`);
  await writer.evaluate(
    (seed) => {
      const pages = structuredClone(seed.initialPages);
      const proposal = pages[0]?.rows[0]?.proposal;
      if (!proposal) throw new Error("Missing replacement fixture");
      proposal.transaction.data = "0xdeadbeef";
      localStorage.setItem(
        seed.activityKey,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v3",
          generation: "legacy",
          pages,
          scopes: [seed.safe, seed.otherSafe].map((accountAddress) => ({
            chainId: 31337,
            safe: accountAddress,
            epoch: "legacy",
            automatic: false,
          })),
        }),
      );
    },
    { activityKey, initialPages, safe, otherSafe },
  );
  await tab.getByTestId("activity-details-refusal").waitFor();
  await revealActivityData(tab);
  assert.equal(await tab.getByTestId("review-data").inputValue(), "0xdeadbeef");
  assert.equal(await tab.getByTestId("activity-details-hash").textContent(), transfer.safeTxHash);
  assert.equal(
    await tab.getByTestId("transaction-explanation").count(),
    0,
    "Same claimed hash with replaced bytes cannot reuse the old interpretation",
  );
  await tab.screenshot({ path: resolve(reportDirectory, `refusal-${width}.png`), fullPage: true });
  await writer.evaluate(
    (seed) => {
      const pages = structuredClone(seed.initialPages);
      if (!pages[0]) throw new Error("Missing page");
      pages[0].rows = [];
      pages[0].examined = 0;
      localStorage.setItem(
        seed.activityKey,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v3",
          generation: "legacy",
          pages,
          scopes: [seed.safe, seed.otherSafe].map((accountAddress) => ({
            chainId: 31337,
            safe: accountAddress,
            epoch: "legacy",
            automatic: false,
          })),
        }),
      );
    },
    { activityKey, initialPages, safe, otherSafe },
  );
  await tab.getByTestId("transaction-unavailable").waitFor();
  assert.equal(await tab.getByTestId("activity-calldata-details").count(), 0);
  assert.equal(await tab.getByTestId("safe-activity-row").count(), 0);
  assert.equal(
    new URL(tab.url()).pathname.endsWith(transfer.safeTxHash),
    true,
    "Deleting source evidence retains the public transaction reference",
  );
  await openActivityCategory(tab);
  assert.equal(await tab.getByTestId("toggle-activity-details").count(), 4);
  await writer.evaluate(
    (seed) => {
      localStorage.setItem(seed.activityKey, seed.activityText);
    },
    { activityKey, activityText },
  );
  await tab.waitForFunction(
    () => document.querySelectorAll("[data-testid=toggle-activity-details]").length === 6,
  );
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    0,
    "Removed then restored row starts closed",
  );
  assert.equal(
    ledger.length,
    requestsBefore,
    `Native cross-tab replacement adds no API requests: ${JSON.stringify(ledger.slice(requestsBefore))}`,
  );
  assert.deepEqual(await storage(tab), before);
  await transferButton.click();
  await approvalButton.click();
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    2,
    "Account navigation starts with both rows expanded",
  );
  const goHome = async () => {
    const sidebar = tab.getByTestId("account-home");
    if (await sidebar.isVisible()) await sidebar.click();
    else await tab.locator(".mobile-home").click();
  };
  const beforeNavigation = ledger.length;
  await goHome();
  await tab.getByTestId("saved-safe-card").filter({ hasText: "Operations" }).click();
  await settleAutomaticAccountReads(tab);
  await openActivityCategory(tab);
  await tab.getByTestId("safe-activity").waitFor();
  assert.equal(await tab.getByTestId("activity-calldata-details").count(), 0);
  assert.equal(await tab.getByTestId("safe-activity-row").count(), 0);
  assert.equal(
    await reference.getByTestId("submission-hash").inputValue(),
    numberToHex(101, { size: 32 }),
  );
  assert.equal(
    await reference.getByText(safe, { exact: true }).count(),
    1,
    "Original reference Safe survives account switching",
  );
  await goHome();
  await tab.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await settleAutomaticAccountReads(tab);
  const returnedTokenRead = tab.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/token",
  );
  await openActivityCategory(tab);
  await tab.getByTestId("safe-activity").waitFor();
  assert.equal((await returnedTokenRead).status(), 503);
  assert.equal(
    await tab.getByTestId("activity-calldata-details").count(),
    0,
    "Account navigation never restores another row's expansion",
  );
  assert.equal(await tab.getByTestId("toggle-activity-details").count(), 6);
  const navigation = ledger.slice(beforeNavigation).map((request) => request.path);
  assert.deepEqual(
    navigation.toSorted(),
    [
      "/api/safe",
      "/api/safe",
      "/api/balance",
      "/api/balance",
      "/api/token-discovery",
      "/api/token",
    ].toSorted(),
    "Navigation discovers only the unopened Safe and rereads the one transfer target after replacing its Safe-scoped cache",
  );
  assert.deepEqual(await storage(tab), before);
  results.push({
    width,
    offlineInteractions: true,
    submissionReference: {
      closedHeight: referenceClosed.height,
      keyboardDetails: true,
      originalScopeRetained: true,
      additionalRequests: 0,
    },
    accountSwitchCloses: true,
    navigationApiRequests: navigation.length,
    rowReplacementRefusal: true,
    removalCloses: true,
    keyboard: ["Enter", "Space"],
    oneExpandedRow: true,
    nestedLookupControls: 0,
    exactFieldDensity: density,
    nonceSummary: { ordinaryNonceFits, maximum: maximumNonceGeometry },
    signedFieldCases: {
      maximum: maximumFields,
      mixed: mixedFields,
      zero: zeroFields,
      boundaries: boundaryFields,
    },
    overflow,
    detailApiRequests: beforeNavigation - requestsBefore,
  });
  await context.close();
}
async function runEnrichmentViewport(width: number) {
  const requestStart = ledger.length;
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const claimSignature = "claimRewards(uint256)";
  const claim = make(
    encodeFunctionData({
      abi: parseAbi(["function claimRewards(uint256 amount)"]),
      functionName: "claimRewards",
      args: [123456789n],
    }),
    7,
    0,
    "1000000000000000000",
  );
  const encodedOwnerChange = make(
    encodeFunctionData({
      abi: parseAbi(["function swapOwner(address prevOwner,address oldOwner,address newOwner)"]),
      functionName: "swapOwner",
      args: [numberToHex(1, { size: 20 }), owner, recipient],
    }),
    8,
    0,
    "1000000000000000000",
  );
  const ownerChange = createProposal({
    chainId: encodedOwnerChange.chainId,
    safe: encodedOwnerChange.safe,
    transaction: { ...encodedOwnerChange.transaction, to: safe },
  });
  const enrichedPages = [page("pending", [claim, ownerChange], 0), page("history", [native], 0)];
  const seededActivity = JSON.stringify({
    schemaVersion: "safu.safe-activity.v3",
    generation: "legacy",
    pages: enrichedPages,
    scopes: [{ chainId: 31337, safe, epoch: "legacy", automatic: false }],
  });
  const directoryRequests: string[] = [];
  const abiRequests: { address: string; mode: "direct" | "implementation" }[] = [];
  const inspections: SafeProposal[] = [];
  const state = {
    chainId: 31337,
    safe,
    version: "1.5.0",
    blockNumber: "123",
    nonce: "7",
    owners: [owner],
    threshold: 1,
  };
  await context.exposeFunction("unexpectedEnrichmentWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Read-only enrichment must not access a wallet");
  });
  await context.addInitScript(() => {
    Reflect.set(window, "ethereum", {
      on() {},
      removeListener() {},
      request(input: unknown) {
        const bridge: unknown = Reflect.get(window, "unexpectedEnrichmentWallet");
        if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
        return bridge(input);
      },
    });
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.startsWith("/api/safe-import/transactions/")) {
      const observation = unavailablePendingReviewFixture(request, [claim, ownerChange]);
      assert.ok(
        !reviewRefreshReads.some((read) => read.width === width && read.path === url.pathname),
      );
      assert.ok(reviewRefreshReads.filter((read) => read.width === width).length < 2);
      reviewRefreshReads.push({ width, path: url.pathname });
      return route.fulfill({ json: observation });
    }
    assert.ok(
      ledger.length - requestStart < 10,
      `Each enrichment viewport has at most eight initial reads and two explicit inspections: ${JSON.stringify(
        [...ledger.slice(requestStart), { width, path: url.pathname }],
      )}`,
    );
    ledger.push({ width, path: url.pathname });
    if (url.pathname === "/api/chains")
      return route.fulfill({
        headers: { "X-Safu-Background-Imports": "1" },
        json: {
          chains: [
            {
              chainId: 31337,
              name: "Local fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    if (url.pathname === "/api/safe") return route.fulfill({ json: state });
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          blockNumber: "123",
          balance: "1000000000000000000",
        },
      });
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    if (url.pathname === "/api/contract-abi") {
      assert.equal(route.request().method(), "GET");
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("address"), target);
      const mode = url.searchParams.get("mode");
      assert.ok(mode === null || mode === "implementation");
      assert.deepEqual(
        [...url.searchParams.keys()],
        mode === null ? ["chainId", "address"] : ["chainId", "address", "mode"],
      );
      abiRequests.push({ address: target, mode: mode ?? "direct" });
      return route.fulfill({
        status: 404,
        json: {
          error: {
            code: mode === null ? "contract_abi_unavailable" : "implementation_abi_unavailable",
            message: "No source-associated ABI is available for this synthetic target.",
          },
        },
      });
    }
    if (url.pathname === "/api/function-signatures") {
      assert.deepEqual([...url.searchParams.keys()], ["selector"]);
      const selector = url.searchParams.get("selector");
      assert.equal(selector, toFunctionSelector(claimSignature));
      directoryRequests.push(selector);
      return route.fulfill({
        json: {
          schemaVersion: "safu.function-signatures.v1",
          selector,
          source: "4byte.directory",
          retrievedAt: "2026-10-17T00:00:00Z",
          complete: true,
          signatures: [{ signature: claimSignature, sourceRecordId: "1" }],
        },
      });
    }
    if (url.pathname === "/api/proposal/inspect") {
      const inspected = parseProposal(route.request().postDataJSON());
      assert.ok(
        inspected.safeTxHash === claim.safeTxHash ||
          inspected.safeTxHash === ownerChange.safeTxHash,
        "Only the two explicitly opened proposals may be inspected",
      );
      inspections.push(inspected);
      return route.fulfill({
        json: {
          ...state,
          contractHash: inspected.safeTxHash,
          nonceMatches: inspected.transaction.nonce === state.nonce,
        },
      });
    }
    errors.push(`Unexpected enrichment API ${url.pathname}`);
    return route.fulfill({
      status: 404,
      json: {
        error: { code: "not_found", message: "Unexpected enrichment fixture request" },
      },
    });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  tab.on("pageerror", (error) => errors.push(error.message));
  await seedDetailsContext(context, seededActivity);
  const [initialChains] = await Promise.all([
    tab.waitForResponse((response) => new URL(response.url()).pathname === "/api/chains"),
    tab.goto(origin),
  ]);
  assert.equal(initialChains.status(), 200);
  await tab.reload();
  await tab.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await settleAutomaticAccountReads(tab);
  await openActivityCategory(tab);
  const claimRow = tab.locator(
    `[data-testid=safe-activity-row][data-proposal-hash="${claim.safeTxHash}"]`,
  );
  const ownerRow = tab.locator(
    `[data-testid=safe-activity-row][data-proposal-hash="${ownerChange.safeTxHash}"]`,
  );
  await claimRow.locator(".safe-activity-kind").filter({ hasText: "claimRewards" }).waitFor();
  assert.equal(await ownerRow.locator(".safe-activity-kind").innerText(), "Replace Safe owner");
  const ownerSummary = ownerRow.locator(".safe-activity-target");
  const ownerDescription = `Owner to replace: ${owner} · New owner: ${recipient}`;
  const ownerFields = ownerSummary.locator(".safe-activity-secondary-field");
  assert.equal(await ownerFields.count(), 2);
  assert.deepEqual(await ownerFields.locator(":scope > span:first-child").allTextContents(), [
    "Owner to replace:",
    "New owner:",
  ]);
  assert.deepEqual(
    await ownerFields.locator(":scope > .address-identity > code").allTextContents(),
    ["0x5555…5555", "0x4444…4444"],
  );
  assert.equal(await ownerSummary.getAttribute("title"), ownerDescription);
  const ownerSummaryLink = ownerRow.getByTestId("toggle-activity-summary");
  const describedBy = await ownerSummaryLink.getAttribute("aria-describedby");
  assert.ok(describedBy);
  const descriptionIds = describedBy.trim().split(/\s+/);
  assert.equal(
    descriptionIds.length,
    3,
    "Summary, imported approvals and unavailable source date are described",
  );
  assert.equal(new Set(descriptionIds).size, descriptionIds.length);
  const descriptions = await tab.evaluate(
    (ids) => ids.map((id) => document.getElementById(id)?.textContent ?? null),
    descriptionIds,
  );
  assert.ok(
    descriptions.every((text) => text !== null),
    "Every description target exists",
  );
  assert.equal(
    descriptions.join(" "),
    `${ownerDescription} 0 imported approval candidates; not verified until Review. 0 invalid and 0 unsupported source records omitted. Source-reported submission date unavailable.`,
  );
  assert.equal(
    await ownerSummaryLink.locator("button, input, select, textarea, summary, a").count(),
    0,
  );
  assert.equal((await ownerSummary.innerText()).includes(numberToHex(1, { size: 20 })), false);

  assert.deepEqual(
    directoryRequests,
    [toFunctionSelector(claimSignature)],
    "Known Safe intent spends no directory request",
  );
  assert.deepEqual(
    abiRequests,
    [
      { address: target, mode: "direct" },
      { address: target, mode: "implementation" },
    ],
    "Unknown CALL tries the target and implementation source paths once before directory fallback",
  );
  const before = await storage(tab);
  const requestsBefore = ledger.length;
  await claimRow.getByTestId("toggle-activity-summary").click();
  const claimIntent = claimRow.getByTestId("transaction-intents");
  await claimIntent.waitFor();
  assert.match(await claimIntent.innerText(), /claimRewards/);
  assert.match(await claimIntent.innerText(), /Directory candidate/);
  assert.match(
    await claimIntent.getByTestId("intent-native-value").innerText(),
    /Attached native value.*1 ETH/,
  );
  assert.equal(await claimIntent.locator(".intent-arguments pre").innerText(), "123456789");
  async function openEvidence(intent: Locator, expectedTarget: string) {
    const evidence = intent.locator(".intent-evidence");
    const summary = evidence.locator(":scope > summary");
    assert.equal(await evidence.getAttribute("open"), null);
    await summary.focus();
    await tab.keyboard.press("Enter");
    assert.equal(await evidence.getAttribute("open"), "");
    const fields = evidence.locator(":scope > .intent-evidence-fields > div");
    assert.equal(await fields.first().locator("dt").innerText(), "Target");
    assert.equal(await fields.first().locator("dd code").textContent(), expectedTarget);
    const summaryBox = await summary.boundingBox();
    assert.ok(summaryBox && summaryBox.height >= 44);
    assert.ok(summaryBox.x >= -1 && summaryBox.x + summaryBox.width <= width + 1);
    assert.equal(
      await evidence.locator(".intent-evidence-fields code").evaluateAll((values) =>
        values.every((value) => {
          const style = getComputedStyle(value);
          return style.userSelect === "all" && style.fontFamily.includes("Geist Mono");
        }),
      ),
      true,
      "Exact evidence identifiers retain whole-value selection and the monospace font",
    );
    const evidenceOverflow = await tab.evaluate(() => ({
      viewport: innerWidth,
      scroll: document.documentElement.scrollWidth,
      outside: Array.from(document.querySelectorAll("*"))
        .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
        .slice(-12)
        .map((element) => ({
          tag: element.tagName,
          class: element.getAttribute("class"),
          right: element.getBoundingClientRect().right,
          width: element.getBoundingClientRect().width,
        })),
    }));
    if (evidenceOverflow.scroll > evidenceOverflow.viewport + 1)
      await tab.screenshot({
        path: resolve(reportDirectory, `overflow-evidence-${width}-${expectedTarget}.png`),
        fullPage: true,
      });
    assert.ok(
      evidenceOverflow.scroll <= evidenceOverflow.viewport + 1,
      `Expanded evidence stays inside the viewport: ${JSON.stringify(evidenceOverflow)}`,
    );
    await tab.keyboard.press("Enter");
    assert.equal(await evidence.getAttribute("open"), null);
    await tab.keyboard.press("Enter");
    assert.equal(await evidence.getAttribute("open"), "");
    return evidence;
  }
  const claimEvidence = await openEvidence(claimIntent, target);
  assert.deepEqual(
    await claimEvidence.locator(":scope > .intent-evidence-fields dt").allTextContents(),
    ["Target", "Source", "Retrieved at", "Interpretation"],
  );
  assert.equal(
    await claimEvidence.locator(":scope > .intent-evidence-fields dd").nth(1).textContent(),
    "4byte.directory",
  );
  assert.equal(
    await claimEvidence.locator(":scope > .intent-evidence-fields dd code").last().textContent(),
    claimSignature,
  );
  assert.match(await claimIntent.innerText(), /4byte\.directory/);
  assert.match(
    await claimIntent.innerText(),
    /Contract identity, execution effects and current authority are unverified/,
  );
  await revealActivityData(tab);
  assert.equal(await tab.getByTestId("review-data").inputValue(), claim.transaction.data);
  await claimRow.getByTestId("toggle-activity-details").click();
  await claimRow.getByTestId("toggle-activity-details").click();
  await openActivityCategory(tab, "history");
  await openActivityCategory(tab);
  await claimRow.locator(".safe-activity-kind").filter({ hasText: "claimRewards" }).waitFor();
  assert.equal(
    ledger.length,
    requestsBefore,
    "Expansion, tabs and rerenders issue no extra evidence or import requests",
  );
  await claimRow.getByTestId("open-imported-proposal").click();
  const claimReview = tab.getByTestId("transaction-review");
  await claimReview.waitFor();
  const claimReviewEvidence = claimReview.getByTestId("function-lookup-result");
  await claimReviewEvidence.waitFor();
  assert.match(await claimReviewEvidence.innerText(), /claimRewards/);
  assert.match(await claimReviewEvidence.innerText(), /Unverified function candidates/);
  assert.equal(
    await claimReview.getByRole("button", { name: /Cancel/ }).count(),
    0,
    "Cached Review evidence leaves no stale lookup to cancel",
  );
  assert.deepEqual(inspections, [claim]);
  assert.equal(abiRequests.length, 2, "Review reuses both unavailable source responses");
  assert.equal(directoryRequests.length, 1, "Review reuses the directory evidence");
  assert.equal(ledger.length, requestsBefore + 1, "Review adds only its explicit inspection");
  assert.deepEqual(wallet, [], "Review enrichment has no signing authority");
  await tab.getByRole("button", { name: "Back to account", exact: true }).click();
  await openActivityCategory(tab);
  const requestsAfterClaimReview = ledger.length;
  await ownerRow.getByTestId("toggle-activity-summary").click();
  const ownerIntent = ownerRow.getByTestId("transaction-intents");
  await ownerIntent.waitFor();
  assert.match(await ownerIntent.innerText(), /Replace Safe owner/);
  assert.match(await ownerIntent.innerText(), /Calldata interpretation/);
  const ownerArguments = ownerIntent.getByTestId("intent-primary-arguments");
  assert.deepEqual(
    (await ownerArguments.locator("dt").allInnerTexts()).map((label) =>
      label.trim().replace(/\s+/g, " "),
    ),
    ["Owner to replace address", "New owner address"],
  );
  const ownerAddresses = ownerArguments.locator("details.decoded-argument-address");
  assert.equal(await ownerAddresses.count(), 2);
  await [0, 1].reduce<Promise<void>>(async (previous, argumentIndex) => {
    await previous;
    const disclosure = ownerAddresses.nth(argumentIndex);
    assert.equal(await disclosure.getAttribute("open"), null);
    await disclosure.locator(":scope > summary").focus();
    await tab.keyboard.press("Enter");
    assert.equal(await disclosure.getAttribute("open"), "");
  }, Promise.resolve());
  assert.deepEqual(
    await ownerAddresses.locator("pre.decoded-argument-value").allTextContents(),
    [owner, recipient],
    "Owner interpretation keeps both exact addresses available",
  );
  await [0, 1].reduce<Promise<void>>(async (previous, argumentIndex) => {
    await previous;
    const disclosure = ownerAddresses.nth(argumentIndex);
    await disclosure.locator(":scope > summary").focus();
    await tab.keyboard.press("Enter");
    assert.equal(await disclosure.getAttribute("open"), null);
  }, Promise.resolve());
  assert.match(
    await ownerIntent.getByTestId("intent-native-value").innerText(),
    /Attached native value.*1 ETH/,
  );
  await openEvidence(ownerIntent, safe);
  assert.match(await ownerIntent.innerText(), /unverified/);
  await revealActivityData(tab);
  assert.equal(
    (await tab.getByTestId("review-data-label").innerText()).replace(/\s+/g, " "),
    `Calldata ${(ownerChange.transaction.data.length - 2) / 2} bytes`,
  );
  assert.equal(await tab.getByTestId("review-data").inputValue(), ownerChange.transaction.data);
  assert.equal(
    (await tab.getByTestId("review-data").inputValue()).slice(10, 74),
    numberToHex(1, { size: 32 }).slice(2),
    "Exact raw calldata retains the structural prevOwner pointer",
  );
  assert.equal(await tab.getByTestId("review-to").innerText(), safe);
  await frames(tab);
  assert.equal(
    ledger.length,
    requestsAfterClaimReview,
    "Expansion, tabs and rerenders issue no extra evidence or import requests",
  );
  assert.deepEqual(
    await storage(tab),
    before,
    "Read-only enrichment leaves stored proposal bytes and hashes untouched",
  );
  const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  await tab.screenshot({
    path: resolve(reportDirectory, `enriched-owner-${width}.png`),
    fullPage: true,
  });
  const overflowDiagnostic =
    overflow <= 1
      ? undefined
      : await tab.evaluate(() => {
          const elements: {
            tag: string;
            className: string;
            testId: string | null;
            parentClassName: string;
            left: number;
            right: number;
            width: number;
            clientWidth: number;
            scrollWidth: number;
            display: string;
            position: string;
            overflowX: string;
            whiteSpace: string;
            minWidth: string;
          }[] = [];
          let matching = 0;
          for (const node of document.querySelectorAll("*")) {
            if (!(node instanceof HTMLElement)) continue;
            const rect = node.getBoundingClientRect();
            if (rect.right <= innerWidth + 1 && rect.left >= -1) continue;
            matching += 1;
            if (elements.length >= 16) continue;
            const style = getComputedStyle(node);
            elements.push({
              tag: node.tagName.toLowerCase(),
              className: (node.getAttribute("class") ?? "").slice(0, 160),
              testId: node.getAttribute("data-testid"),
              parentClassName: (node.parentElement?.getAttribute("class") ?? "").slice(0, 160),
              left: Math.round(rect.left * 100) / 100,
              right: Math.round(rect.right * 100) / 100,
              width: Math.round(rect.width * 100) / 100,
              clientWidth: node.clientWidth,
              scrollWidth: node.scrollWidth,
              display: style.display,
              position: style.position,
              overflowX: style.overflowX,
              whiteSpace: style.whiteSpace,
              minWidth: style.minWidth,
            });
          }
          return {
            innerWidth,
            documentWidth: document.documentElement.scrollWidth,
            matching,
            elements,
          };
        });
  assert.ok(
    overflow <= 1,
    `No enriched activity overflow at ${width}: ${overflow}; ${JSON.stringify(overflowDiagnostic)}`,
  );
  await ownerRow.getByTestId("open-imported-proposal").click();
  const review = tab.getByTestId("transaction-review");
  await review.waitFor();
  const reviewIntent = review.getByTestId("transaction-intents");
  assert.match(await reviewIntent.innerText(), /Replace Safe owner/);
  assert.deepEqual(
    (await reviewIntent.getByTestId("intent-primary-arguments").locator("dt").allInnerTexts()).map(
      (label) => label.trim().replace(/\s+/g, " "),
    ),
    ["Owner to replace address", "New owner address"],
  );
  assert.match(
    await reviewIntent.getByTestId("intent-native-value").innerText(),
    /Attached native value.*1 ETH/,
  );
  const sourceRefresh = review.getByTestId("activity-source-refresh");
  assert.equal(await sourceRefresh.isVisible(), true);
  assert.equal(
    await sourceRefresh.innerText(),
    "Source refresh unavailable. Reviewing a retained snapshot; it may be stale.",
  );
  assert.equal(
    await sourceRefresh.getAttribute("title"),
    "Source observation: 2026-10-16T00:00:00Z. Original retained snapshot: 2026-10-16T00:00:00Z. Source records do not establish current owner quorum.",
  );
  const transactionData = review.getByTestId("transaction-data-disclosure");
  const sourceProvenance = transactionData.getByTestId("imported-activity-review");
  assert.equal(await transactionData.getAttribute("open"), null);
  assert.equal(await sourceProvenance.count(), 1);
  assert.equal(await sourceProvenance.isVisible(), false);
  const reviewEvidence = await openEvidence(reviewIntent, safe);
  await reviewEvidence.locator(":scope > summary").press("Enter");
  assert.equal(await reviewEvidence.getAttribute("open"), null);
  await revealExactTransactionFields(tab);
  assert.equal(await transactionData.getAttribute("open"), "");
  assert.equal(await sourceProvenance.isVisible(), true);
  assert.equal(
    (await sourceProvenance.innerText()).trim().replace(/\s+/g, " "),
    "Imported from Safe Transaction Service at 2026-10-16T00:00:00Z. Original retained snapshot: 2026-10-16T00:00:00Z; unchanged. Source history is unverified. Compatible approvals were checked locally: 0 invalid and 0 unsupported records omitted. Current owner eligibility and nonce are checked separately.",
  );
  await Object.entries(ownerChange.transaction)
    .filter(([field]) => field !== "data")
    .reduce<Promise<void>>(async (previous, [field, value]) => {
      await previous;
      assert.equal(
        await transactionData
          .getByTestId(`review-${field}`)
          .locator(".transaction-copy-value")
          .textContent(),
        String(value),
        `Review preserves the exact signed ${field}`,
      );
    }, Promise.resolve());
  assert.equal(await tab.getByTestId("review-data").inputValue(), ownerChange.transaction.data);
  assert.equal(await tab.getByTestId("review-to").innerText(), safe);
  assert.equal(await tab.getByTestId("proposal-hash").innerText(), ownerChange.safeTxHash);
  assert.deepEqual(
    inspections,
    [claim, ownerChange],
    "Each opened Review performs its ordinary fresh hash check",
  );
  assert.deepEqual(directoryRequests, [toFunctionSelector(claimSignature)]);
  assert.deepEqual(abiRequests, [
    { address: target, mode: "direct" },
    { address: target, mode: "implementation" },
  ]);
  assert.equal(
    ledger.length,
    requestsBefore + 2,
    "Two Reviews add only their explicit account/hash inspections",
  );
  assert.equal(
    ledger.length - requestStart,
    10,
    "Enrichment remains exactly bounded to eight initial reads and two inspections",
  );
  assert.deepEqual(wallet, []);
  assert.deepEqual(await storage(tab), before);
  await tab.screenshot({
    path: resolve(reportDirectory, `enriched-review-${width}.png`),
    fullPage: true,
  });
  assert.equal(reviewRefreshReads.filter((read) => read.width === width).length, 2);
  enrichmentResults.push({
    width,
    reviewRefreshReads: reviewRefreshReads.filter((read) => read.width === width),
    automaticSelectorRequests: directoryRequests.length,
    automaticAbiRequests: abiRequests,
    safeOwnerIntent: "local calldata interpretation",
    interpretationAuthority: "unverified",
    inspectionRequests: inspections.length,
    repeatedInteractionRequests: 0,
    unchangedStoredEvidence: true,
    walletCalls: 0,
    overflow,
  });
  await context.close();
}

try {
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    currentContext = `details/chromium/${width}`;
    await runViewport(width);
  }, Promise.resolve());
  if (!expectAbsent) {
    await [390, 1280].reduce<Promise<void>>(async (previous, width) => {
      await previous;
      currentContext = `enrichment/chromium/${width}`;
      await runEnrichmentViewport(width);
    }, Promise.resolve());
  }
  currentContext = "final assertions";
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(wallet, []);
  await writeFile(
    resolve(reportDirectory, "results.json"),
    JSON.stringify(
      {
        expectAbsent,
        dist,
        results,
        enrichmentResults,
        ledger,
        reviewRefreshReads,
        errors,
        external,
        walletCalls: wallet.length,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify({
      widths: results.length,
      enrichmentWidths: enrichmentResults.length,
      selectorApiCalls: ledger.filter((request) => request.path === "/api/function-signatures")
        .length,
      expectAbsent,
      apiCalls: ledger.length,
      detailApiCalls: 0,
      walletCalls: wallet.length,
      externalRequests: external.length,
      errors: errors.length,
    }),
  );
} finally {
  await browser.close();
  server.close();
  await once(server, "close");
}
