import {
  unsupportedSafeImportFixture,
  unavailablePendingReviewFixture,
} from "./safe-import-fixture.js";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import { createProposal, parseProposal, proposalInspectionSchema } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { encodeFunctionData, numberToHex, parseAbi, zeroAddress } from "viem";

const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_QUEUE_TOKEN_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_QUEUE_TOKEN_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_QUEUE_TOKEN_REPORT outside the repository");
await mkdir(output, { recursive: true });
const baseline = process.env.SAFU_QUEUE_TOKEN_BASELINE === "1";
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x3333333333333333333333333333333333333333";
const recipient = "0x2222222222222222222222222222222222222222";
const tokens = Array.from({ length: 10 }, (_, i) => numberToHex(i + 1, { size: 20 }));
const proposals = tokens.map((token, i) =>
  createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: token,
      value: "0",
      data: encodeFunctionData({
        abi: parseAbi(["function transfer(address,uint256)"]),
        functionName: "transfer",
        args: [recipient, 1500001n],
      }),
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: String(i + 7),
    },
  }),
);
const pages = Array.from({ length: 5 }, (_, i) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind: "pending",
    offset: i * 2,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: proposals.slice(i * 2, i * 2 + 2).map((proposal) => ({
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
    })),
    examined: 2,
    rejected: 0,
    duplicates: 0,
    nextOffset: i === 4 ? null : i * 2 + 2,
    hasMore: i !== 4,
  }),
);
const initialProposal = proposals[0],
  initialPage = pages[0];
assert.ok(initialProposal && initialPage);
const initialRow = initialPage.rows[0];
assert.ok(initialRow);
const admin = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...initialProposal.transaction,
    data: encodeFunctionData({
      abi: parseAbi(["function transferOwnership(address)"]),
      functionName: "transferOwnership",
      args: [recipient],
    }),
  },
});
const adminPage = safeImportPageSchema.parse({
  ...initialPage,
  rows: [{ ...initialRow, proposal: admin }],
  examined: 1,
  hasMore: false,
  nextOffset: null,
});
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v3",
  generation: "legacy",
  pages: [
    ...pages,
    ...(["pending", "history"] as const).map((kind) =>
      unsupportedSafeImportFixture(
        new URL(
          `http://localhost/api/safe-import?chainId=31337&safe=${other}&kind=${kind}&offset=0`,
        ),
      ),
    ),
  ],
  scopes: [{ chainId: 31337, safe, epoch: "legacy", automatic: false }],
});
const index = await readFile(resolve(dist, "index.html"));
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  const file = resolve(dist, `.${path}`);
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const body = await readFile(file);
    response
      .writeHead(200, {
        "Content-Type":
          (
            { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" } as Record<
              string,
              string
            >
          )[extname(file)] ?? "application/octet-stream",
      })
      .end(body);
  } catch {
    response.writeHead(200, { "Content-Type": "text/html" }).end(index);
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const reports: unknown[] = [];
const importedReviewStages: unknown[] = [];
const errors: string[] = [];
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
async function until(predicate: () => boolean, attempts = 100): Promise<void> {
  if (predicate()) return;
  assert.ok(attempts > 0, "Controlled observation did not settle");
  await new Promise<void>((complete) => setTimeout(complete, 20));
  await until(predicate, attempts - 1);
}
try {
  await serial(
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const,
    async ([engine, launcher]) => {
      const browser = await launcher.launch();
      try {
        await serial([320, 390], async (width) => {
          await serial(
            baseline
              ? (["normal"] as const)
              : ([
                  "normal",
                  "failure",
                  "mismatch",
                  "hidden",
                  "clear",
                  "navigate",
                  "direct",
                  "overview",
                  "held-hidden",
                  "switch",
                  "admin",
                ] as const),
            async (mode) => {
              const context = await browser.newContext({ viewport: { width, height: 900 } });
              const ledger: string[] = [];
              const reviewReads: { method: string; path: string }[] = [];
              const reviewWalletCalls: unknown[] = [];
              let reviewStageActive = false;
              let release: () => void = () => {};
              const held = new Promise<void>((complete) => {
                release = complete;
              });
              let active = 0,
                maximum = 0;
              await context.addInitScript(
                ({
                  activity: seededActivity,
                  safe: selectedSafe,
                  other: otherSafe,
                  token,
                  hidden,
                }) => {
                  localStorage.setItem("safu.safe-activity.v1", seededActivity);
                  localStorage.setItem(
                    "safu.saved-safes.v1",
                    JSON.stringify({
                      schemaVersion: "safu.saved-safes.v1",
                      safes: [
                        { chainId: 31337, safe: selectedSafe, name: "Token fixture" },
                        { chainId: 31337, safe: otherSafe, name: "Other" },
                      ],
                    }),
                  );
                  localStorage.setItem(
                    "safu.tracked-tokens.v1",
                    JSON.stringify({
                      schemaVersion: "safu.tracked-tokens.v1",
                      tokens: [{ chainId: 31337, safe: selectedSafe, token }],
                    }),
                  );
                  Reflect.set(window, "__queueHidden", hidden);
                  Object.defineProperty(document, "visibilityState", {
                    configurable: true,
                    get() {
                      return Reflect.get(window, "__queueHidden") ? "hidden" : "visible";
                    },
                  });
                },
                {
                  activity:
                    mode === "admin"
                      ? JSON.stringify({ ...JSON.parse(activity), pages: [adminPage] })
                      : activity,
                  safe,
                  other,
                  token: tokens[0],
                  hidden: mode === "hidden",
                },
              );
              await context.route("**/*", async (route) => {
                const url = new URL(route.request().url());
                assert.equal(url.origin, origin, "No external requests");
                if (!url.pathname.startsWith("/api/")) return route.continue();
                if (
                  reviewStageActive &&
                  (url.pathname.startsWith("/api/safe-import/transactions/") ||
                    url.pathname === "/api/proposal/inspect")
                ) {
                  assert.equal(mode, "normal");
                  assert.equal(width, 390);
                  assert.ok(
                    reviewReads.length < 2,
                    "One explicit detail read and one fresh inspection",
                  );
                  const request = route.request();
                  if (url.pathname.startsWith("/api/safe-import/transactions/")) {
                    assert.equal(reviewReads.length, 0);
                    const observation = unavailablePendingReviewFixture(request, [initialProposal]);
                    reviewReads.push({ method: request.method(), path: url.pathname + url.search });
                    return route.fulfill({ json: observation });
                  }
                  assert.equal(reviewReads.length, 1);
                  assert.equal(request.method(), "POST");
                  assert.deepEqual([...url.searchParams.keys()], []);
                  const inspected = parseProposal(request.postDataJSON());
                  assert.deepEqual(inspected, initialProposal);
                  assert.deepEqual(request.postDataJSON(), initialProposal);
                  reviewReads.push({ method: request.method(), path: url.pathname });
                  return route.fulfill({
                    json: proposalInspectionSchema.parse({
                      chainId: 31337,
                      safe,
                      version: "1.5.0",
                      blockNumber: "123",
                      nonce: "7",
                      owners: [recipient],
                      threshold: 1,
                      contractHash: inspected.safeTxHash,
                      nonceMatches: true,
                    }),
                  });
                }
                ledger.push(url.pathname + url.search);
                assert.ok(
                  ledger.filter((path) => path.startsWith("/api/safe-extensions?")).length <= 1,
                  "Bounded Settings reads",
                );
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
                if (url.pathname === "/api/token-discovery") {
                  assert.ok(mode === "overview" || mode === "switch");
                  return route.fulfill({
                    json: {
                      chainId: 31337,
                      safe: url.searchParams.get("safe"),
                      source: "alchemy-token-api",
                      retrievedAt: "2026-10-17T00:00:00Z",
                      candidates: [],
                      examined: 0,
                      nextPageKey: null,
                      skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
                      labelsIncomplete: false,
                    },
                  });
                }
                if (url.pathname === "/api/safe")
                  return route.fulfill({
                    json: {
                      chainId: 31337,
                      safe: url.searchParams.get("address") ?? safe,
                      version: "1.5.0",
                      blockNumber: "123",
                      nonce: "7",
                      owners: [recipient],
                      threshold: 1,
                    },
                  });
                if (url.pathname === "/api/safe-extensions") {
                  assert.equal(route.request().method(), "GET");
                  return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
                }
                if (url.pathname === "/api/balance")
                  return route.fulfill({
                    json: { chainId: 31337, safe, blockNumber: "123", balance: "0" },
                  });
                if (url.pathname === "/api/token") {
                  assert.equal(url.searchParams.get("chainId"), "31337");
                  assert.equal(url.searchParams.get("address"), safe);
                  active++;
                  maximum = Math.max(maximum, active);
                  if (["clear", "navigate", "held-hidden", "switch"].includes(mode)) await held;
                  active--;
                  if (mode === "failure")
                    return route.fulfill({
                      status: 503,
                      json: { error: { code: "unavailable", message: "Token unavailable" } },
                    });
                  return route.fulfill({
                    json: {
                      chainId: mode === "mismatch" ? 1 : 31337,
                      safe,
                      token: url.searchParams.get("token"),
                      blockNumber: "123",
                      blockHash: `0x${"ab".repeat(32)}`,
                      balance: "10000000",
                      decimals: 6,
                      symbol: "UNIT",
                    },
                  });
                }
                throw new Error(`Unexpected request ${url.pathname}`);
              });
              if (mode === "normal" && width === 390) {
                await context.exposeFunction(
                  "unexpectedImportedTokenReviewWallet",
                  (input: unknown) => {
                    reviewWalletCalls.push(input);
                    throw new Error("Observed metadata Review must not request a wallet");
                  },
                );
                await context.addInitScript(() => {
                  Reflect.set(window, "ethereum", {
                    on() {},
                    removeListener() {},
                    request(input: unknown) {
                      const bridge: unknown = Reflect.get(
                        window,
                        "unexpectedImportedTokenReviewWallet",
                      );
                      if (typeof bridge !== "function")
                        throw new Error("Missing wallet refusal ledger");
                      return bridge(input);
                    },
                  });
                });
              }
              const page = await context.newPage();
              page.setDefaultTimeout(10_000);
              page.on("pageerror", (error) => errors.push(error.message));
              const first = mode === "admin" ? admin : proposals[0];
              assert.ok(first);
              await page.goto(
                `${origin}/safes/31337/${safe}/transactions/${mode === "direct" ? first.safeTxHash : "queue"}`,
              );
              const row = page.locator(
                `[data-testid="safe-activity-row"][data-proposal-hash="${first.safeTxHash}"]`,
              );
              await row.waitFor();
              const sourceBefore = await page.evaluate(() =>
                localStorage.getItem("safu.safe-activity.v1"),
              );
              if (baseline || mode === "hidden" || mode === "admin") {
                await page.waitForTimeout(250);
                if (mode !== "admin")
                  assert.match(await row.innerText(), /Token amount unavailable/);
                else assert.match(await row.innerText(), /Request ownership transfer/);
                assert.equal(ledger.filter((path) => path.startsWith("/api/token?")).length, 0);
              } else if (["clear", "navigate", "held-hidden", "switch"].includes(mode)) {
                await page.waitForFunction(
                  () => performance.getEntriesByType("resource").length > 0,
                );
                await until(() => active >= 2);
                assert.equal(active, 2);
                if (mode === "clear") {
                  page.on("dialog", (dialog) => void dialog.accept());
                  await page.getByTestId("toggle-activity-source").click();
                  await page.getByRole("button", { name: "Clear snapshot", exact: true }).click();
                  await row.waitFor({ state: "detached" });
                } else if (mode === "held-hidden") {
                  await page.evaluate(() => {
                    Reflect.set(window, "__queueHidden", true);
                    document.dispatchEvent(new Event("visibilitychange"));
                  });
                } else if (mode === "switch") {
                  const discovery = page.waitForResponse((response) => {
                    const url = new URL(response.url());
                    return (
                      url.origin === origin &&
                      url.pathname === "/api/token-discovery" &&
                      url.searchParams.get("chainId") === "31337" &&
                      url.searchParams.get("safe") === other &&
                      response.request().method() === "GET"
                    );
                  });
                  await page.getByTestId("safe-picker-trigger").click();
                  await page.getByTestId("safe-picker-option").filter({ hasText: "Other" }).click();
                  await page.getByTestId("account-overview").filter({ hasText: other }).waitFor();
                  const response = await discovery;
                  assert.equal(response.status(), 200);
                  // Wait for the parsed, current-scope terminal UI before
                  // navigation; fulfilled-route transport completion can stall.
                  await page
                    .getByTestId("token-discovery-status")
                    .filter({ hasText: "No additional assets found." })
                    .waitFor();
                } else {
                  await page.getByTestId("account-settings-nav").click();
                }
                release();
                await page.waitForTimeout(250);
                assert.equal(ledger.filter((path) => path.startsWith("/api/token?")).length, 2);
              } else if (mode === "direct") {
                await row
                  .getByTestId("toggle-activity-summary")
                  .getByText("1.5 UNIT", { exact: true })
                  .waitFor();
                assert.equal(ledger.filter((path) => path.startsWith("/api/token?")).length, 1);
              } else {
                if (mode === "normal" || mode === "overview")
                  await row
                    .getByTestId("toggle-activity-summary")
                    .getByText("1.5 UNIT", { exact: true })
                    .waitFor();
                await until(
                  () => ledger.filter((path) => path.startsWith("/api/token?")).length >= 8,
                );
                assert.equal(ledger.filter((path) => path.startsWith("/api/token?")).length, 8);
                if (mode !== "normal" && mode !== "overview")
                  assert.match(await row.innerText(), /Token amount unavailable/);
                if (mode === "normal") {
                  const settledLedger = [...ledger];
                  const rowAmount = await row
                    .getByTestId("toggle-activity-summary")
                    .getByText("1.5 UNIT", { exact: true })
                    .innerText();
                  assert.equal(rowAmount, "1.5 UNIT");
                  const toggle = row.getByTestId("toggle-activity-details");
                  await toggle.click();
                  const details = row.getByTestId("activity-calldata-details");
                  const observedAmount = details.getByTestId("explanation-observed-token-amount");
                  await observedAmount.waitFor();
                  assert.equal(await observedAmount.innerText(), "1.500001 UNIT");
                  const units = details.locator(".explanation-observed-token-amount > details");
                  const unitsSummary = units.locator(":scope > summary");
                  const rawUnits = units.locator(":scope > code");
                  assert.equal((await unitsSummary.innerText()).trim(), "Exact base units");
                  assert.equal(await units.getAttribute("open"), null);
                  assert.equal(await rawUnits.isVisible(), false);
                  await unitsSummary.focus();
                  assert.equal(
                    await unitsSummary.evaluate((node) => node === document.activeElement),
                    true,
                  );
                  await page.keyboard.press("Enter");
                  assert.equal(await units.getAttribute("open"), "");
                  assert.equal(await rawUnits.isVisible(), true);
                  assert.equal(await rawUnits.innerText(), "1500001");
                  await page.keyboard.press("Enter");
                  assert.equal(await units.getAttribute("open"), null);
                  assert.equal(await rawUnits.isVisible(), false);
                  const recipientField = details
                    .locator(".explanation-arguments > div")
                    .filter({ has: page.getByText("Recipient", { exact: true }) });
                  const recipientAddress = recipientField.locator(".explanation-address");
                  const recipientSummary = recipientAddress.locator(":scope > summary");
                  const fullRecipient = recipientAddress.locator(":scope > div code");
                  assert.equal(
                    await recipientSummary.getAttribute("aria-label"),
                    `Show full address for ${recipient}. Recipient, argument 1 (address)`,
                  );
                  assert.equal(
                    await recipientSummary.locator("code").innerText(),
                    `${recipient.slice(0, 6)}…${recipient.slice(-4)}`,
                  );
                  const recipientTarget = await recipientSummary.boundingBox();
                  assert.ok(recipientTarget && recipientTarget.height >= 44);
                  assert.equal(await recipientAddress.getAttribute("open"), null);
                  assert.equal(await fullRecipient.isVisible(), false);
                  await recipientSummary.focus();
                  assert.equal(
                    await recipientSummary.evaluate((node) => node === document.activeElement),
                    true,
                  );
                  await page.keyboard.press("Enter");
                  assert.equal(await recipientAddress.getAttribute("open"), "");
                  assert.equal(await fullRecipient.isVisible(), true);
                  assert.equal(await fullRecipient.innerText(), recipient);
                  await page.keyboard.press("Enter");
                  assert.equal(await recipientAddress.getAttribute("open"), null);
                  assert.equal(await fullRecipient.isVisible(), false);
                  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
                  await page.screenshot({
                    path: resolve(output, `${engine}-${width}-normal-expanded.png`),
                    fullPage: true,
                  });
                  await toggle.click();
                  await details.waitFor({ state: "detached" });
                  assert.deepEqual(ledger, settledLedger, "Expanded display makes no API requests");
                  assert.equal(
                    await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                    sourceBefore,
                    "Exact-value disclosures preserve source bytes",
                  );
                }
                const discovery =
                  mode === "overview"
                    ? page.waitForResponse((response) => {
                        const url = new URL(response.url());
                        return (
                          url.origin === origin &&
                          url.pathname === "/api/token-discovery" &&
                          url.searchParams.get("chainId") === "31337" &&
                          url.searchParams.get("safe") === safe &&
                          response.request().method() === "GET"
                        );
                      })
                    : undefined;
                await page
                  .getByTestId(
                    mode === "overview" ? "account-overview-nav" : "account-settings-nav",
                  )
                  .click();
                if (mode === "overview") {
                  assert.ok(discovery);
                  const response = await discovery;
                  assert.equal(response.status(), 200);
                  // Wait for the parsed, current-scope terminal UI before
                  // navigation; fulfilled-route transport completion can stall.
                  await page
                    .getByTestId("token-discovery-status")
                    .filter({ hasText: "No additional assets found." })
                    .waitFor();
                  await page.getByTestId("token-balance").first().waitFor();
                }
                await page.getByTestId("account-transactions-nav").click();
                await row.waitFor();
                await page.waitForTimeout(100);
                assert.equal(
                  ledger.filter((path) => path.startsWith("/api/token?")).length,
                  8,
                  "Settled cache survives navigation",
                );
              }
              if (mode !== "clear")
                assert.equal(
                  await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                  sourceBefore,
                  "Display reads preserve exact source bytes",
                );
              if (mode === "held-hidden")
                assert.match(await row.innerText(), /Token amount unavailable/);
              assert.ok(maximum <= 2);
              assert.equal(
                ledger.filter((path) => path.startsWith("/api/token-discovery?")).length,
                mode === "overview" || mode === "switch" ? 1 : 0,
              );
              assert.equal(
                ledger.some((path) => /asset-prices|safe-import|proposal\/inspect/.test(path)),
                false,
              );
              assert.equal(
                ledger.filter((path) => path.startsWith("/api/safe-extensions?")).length,
                ["normal", "failure", "mismatch", "navigate"].includes(mode) ? 1 : 0,
                `${engine}/${width}/${mode} exact Settings read ledger`,
              );
              await page.screenshot({
                path: resolve(output, `${engine}-${width}-${mode}.png`),
                fullPage: true,
              });
              reports.push({ engine, width, mode, maximum, ledger });
              if (mode === "normal" && width === 390) {
                // All original metadata/display assertions above finish before the
                // necessary explicit Review reads enter their separate finite ledger.
                const metadataLedger = [...ledger];
                const originalProposal = JSON.stringify(initialProposal);
                const activityAmount = await row
                  .getByTestId("toggle-activity-summary")
                  .getByText("1.5 UNIT", { exact: true })
                  .innerText();
                assert.equal(ledger.filter((path) => path.startsWith("/api/token?")).length, 8);
                assert.equal(reviewReads.length, 0);
                reviewStageActive = true;
                await row.getByTestId("open-imported-proposal").click();
                const review = page.getByTestId("transaction-review");
                await review.waitFor();
                const explanation = review.getByTestId("transaction-explanation");
                await explanation.waitFor();
                assert.equal(
                  await page.getByTestId("proposal-hash").innerText(),
                  initialProposal.safeTxHash,
                );
                assert.match((await explanation.textContent()) ?? "", /1500001/);
                assert.deepEqual(
                  reviewReads.map((read) => read.method),
                  ["GET", "POST"],
                );
                assert.deepEqual(
                  ledger,
                  metadataLedger,
                  "Review reuses the existing observed metadata",
                );
                assert.equal(
                  await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                  sourceBefore,
                );
                await page.evaluate(
                  () =>
                    new Promise<void>((done) =>
                      requestAnimationFrame(() => requestAnimationFrame(() => done())),
                    ),
                );
                const reviewText = await review.innerText();
                assert.ok(reviewText.length <= 16_384, "Bounded synthetic Review diagnostic");
                const presentationStates: { width: number; theme: string; overflow: boolean }[] =
                  [];
                const stage = {
                  engine,
                  width,
                  name: "imported-token-review",
                  activityAmount,
                  expectedReviewAmount: "1.500001 UNIT",
                  canonicalProposal: initialProposal,
                  observedMetadata: {
                    chainId: 31337,
                    safe,
                    token: initialProposal.transaction.to,
                    decimals: 6,
                    symbol: "UNIT",
                    blockNumber: "123",
                  },
                  exactBaseUnits: "1500001",
                  reviewReads: [...reviewReads],
                  metadataReads: 8,
                  reviewText,
                  presentationStates,
                  walletCalls: [...reviewWalletCalls],
                  desiredHumanAmountPresent:
                    (await review.getByTestId("explanation-observed-token-amount").count()) === 1,
                  afterAssertionsPassed: false,
                };
                importedReviewStages.push(stage);
                // Preserve the actual built frame even when the following desired
                // continuity assertion exposes the unchanged baseline's missing label.
                await page.screenshot({
                  path: resolve(output, `${engine}-${width}-normal-imported-review.png`),
                  fullPage: true,
                });
                const observedAmount = review.getByTestId("explanation-observed-token-amount");
                await observedAmount.waitFor();
                assert.equal(await observedAmount.innerText(), "1.500001 UNIT");
                const units = explanation.locator(".explanation-observed-token-amount > details");
                const unitsSummary = units.locator(":scope > summary");
                const rawUnits = units.locator(":scope > code");
                assert.equal(await units.getAttribute("open"), null);
                assert.equal(await rawUnits.isVisible(), false);
                await unitsSummary.focus();
                await page.keyboard.press("Enter");
                assert.equal(await units.getAttribute("open"), "");
                assert.equal(await rawUnits.innerText(), "1500001");
                assert.equal(await rawUnits.isVisible(), true);
                assert.match(await units.innerText(), /Observed token symbol and decimals/);
                await page.keyboard.press("Enter");
                assert.equal(await units.getAttribute("open"), null);
                assert.match(
                  await explanation.innerText(),
                  /Token type, behavior and effects are unverified/,
                );
                const decoding = explanation.getByTestId("review-decoding-details");
                const decodingSummary = decoding.locator(":scope > summary");
                assert.equal(await decoding.count(), 1);
                assert.equal(await decodingSummary.innerText(), "Decoding details");
                assert.equal(await decoding.getAttribute("open"), null);
                assert.equal(await decoding.getByRole("heading").first().isVisible(), false);
                assert.deepEqual(
                  await explanation
                    .locator(":scope .function-lookup, :scope .contract-abi-lookup")
                    .evaluateAll((elements) =>
                      elements.map((element) => {
                        const style = getComputedStyle(element);
                        return {
                          marginTop: style.marginTop,
                          paddingTop: style.paddingTop,
                          borderTopWidth: style.borderTopWidth,
                        };
                      }),
                    ),
                  Array.from({ length: 2 }, () => ({
                    marginTop: "0px",
                    paddingTop: "0px",
                    borderTopWidth: "0px",
                  })),
                );
                await decodingSummary.focus();
                await page.keyboard.press("Enter");
                assert.equal(await decoding.getAttribute("open"), "");
                assert.deepEqual(await decoding.getByRole("heading").allTextContents(), [
                  "Calldata interpretation",
                  "Function decode options",
                  "ABI decode options",
                ]);
                assert.equal(await decoding.getByTestId("lookup-function").isVisible(), true);
                assert.equal(await decoding.getByTestId("lookup-contract-abi").isVisible(), true);
                assert.equal(await observedAmount.innerText(), "1.500001 UNIT");
                await page.keyboard.press("Enter");
                assert.equal(await decoding.getAttribute("open"), null);
                assert.equal(await decoding.getByTestId("lookup-function").isVisible(), false);
                assert.equal(await decoding.getByTestId("lookup-contract-abi").isVisible(), false);
                assert.deepEqual(ledger, metadataLedger);
                assert.equal(reviewReads.length, 2);
                assert.deepEqual(reviewWalletCalls, []);
                const transactionData = review.getByTestId("transaction-data-disclosure");
                assert.equal(await transactionData.getAttribute("open"), null);
                await transactionData.locator(":scope > summary").click();
                assert.equal(await transactionData.getAttribute("open"), "");
                await Object.entries(initialProposal.transaction)
                  .filter(([field]) => field !== "data")
                  .reduce<Promise<void>>(async (previous, [field, value]) => {
                    await previous;
                    assert.equal(
                      await transactionData
                        .getByTestId(`review-${field}`)
                        .locator(".transaction-copy-value")
                        .textContent(),
                      String(value),
                    );
                  }, Promise.resolve());
                assert.equal(
                  await page.getByTestId("review-data").inputValue(),
                  initialProposal.transaction.data,
                );
                assert.equal(
                  await review.getByTestId("review-safe-address-exact").textContent(),
                  safe,
                );
                assert.match(
                  await explanation.locator(".explanation-arguments").innerText(),
                  new RegExp(recipient),
                );
                assert.deepEqual(reviewWalletCalls, []);
                assert.deepEqual(ledger, metadataLedger);
                assert.equal(reviewReads.length, 2);
                assert.equal(JSON.stringify(initialProposal), originalProposal);
                assert.equal(
                  await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                  sourceBefore,
                );
                assert.ok(
                  await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
                );
                await transactionData.locator(":scope > summary").click();
                assert.equal(await transactionData.getAttribute("open"), null);
                await serial([1280, 320], async (reviewWidth) => {
                  await page.setViewportSize({ width: reviewWidth, height: 900 });
                  await serial(["dark", "light"] as const, async (theme) => {
                    if ((await page.locator("html").getAttribute("data-theme")) !== theme)
                      await page
                        .getByRole("button", { name: `Use ${theme} theme`, exact: true })
                        .click();
                    await page.waitForFunction(
                      (expected) => document.documentElement.dataset.theme === expected,
                      theme,
                    );
                    await page.evaluate(
                      () =>
                        new Promise<void>((done) =>
                          requestAnimationFrame(() => requestAnimationFrame(() => done())),
                        ),
                    );
                    assert.equal(await observedAmount.innerText(), "1.500001 UNIT");
                    assert.equal(await rawUnits.isVisible(), false);
                    const overflow = await page.evaluate(
                      () => document.documentElement.scrollWidth > innerWidth + 1,
                    );
                    assert.equal(overflow, false);
                    assert.deepEqual(ledger, metadataLedger);
                    assert.equal(reviewReads.length, 2);
                    assert.deepEqual(reviewWalletCalls, []);
                    assert.equal(
                      await page.getByTestId("proposal-hash").innerText(),
                      initialProposal.safeTxHash,
                    );
                    assert.equal(JSON.stringify(initialProposal), originalProposal);
                    assert.equal(
                      await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                      sourceBefore,
                    );
                    await page.screenshot({
                      path: resolve(
                        output,
                        `${engine}-${reviewWidth}-${theme}-imported-review.png`,
                      ),
                      fullPage: true,
                    });
                    if (theme === "dark") {
                      await decodingSummary.focus();
                      await page.keyboard.press("Enter");
                      assert.equal(await decoding.getAttribute("open"), "");
                      assert.equal(await observedAmount.innerText(), "1.500001 UNIT");
                      assert.equal(await rawUnits.isVisible(), false);
                      assert.deepEqual(ledger, metadataLedger);
                      assert.equal(reviewReads.length, 2);
                      assert.deepEqual(reviewWalletCalls, []);
                      assert.equal(
                        await page.getByTestId("proposal-hash").innerText(),
                        initialProposal.safeTxHash,
                      );
                      assert.equal(
                        await page.evaluate(
                          () => document.documentElement.scrollWidth > innerWidth + 1,
                        ),
                        false,
                      );
                      await page.screenshot({
                        path: resolve(
                          output,
                          `${engine}-${reviewWidth}-${theme}-imported-review-decoding-open.png`,
                        ),
                        fullPage: true,
                      });
                      await page.keyboard.press("Enter");
                      assert.equal(await decoding.getAttribute("open"), null);
                    }
                    presentationStates.push({ width: reviewWidth, theme, overflow });
                  });
                });
                stage.afterAssertionsPassed = true;
              }
              release();
              await context.close();
            },
          );
        });
      } finally {
        await browser.close();
      }
    },
  );
  assert.deepEqual(errors, []);
} finally {
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ baseline, errors, reports, importedReviewStages }, null, 2),
  );
  server.close();
}
console.log(JSON.stringify({ baseline, cases: reports.length, errors: errors.length }));
