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
const requestedOutput = process.env.SAFU_QUEUE_TOKEN_REPORT;
if (
  !requestedOutput ||
  !isAbsolute(requestedOutput) ||
  !relative(project, requestedOutput).startsWith("..")
)
  throw new Error("Set SAFU_QUEUE_TOKEN_REPORT outside the repository");
const output = requestedOutput;
await mkdir(output, { recursive: true });
const baseline = process.env.SAFU_QUEUE_TOKEN_BASELINE === "1";
const transferVectors = process.env.SAFU_QUEUE_TOKEN_TRANSFER_VECTORS === "1";
assert.ok(
  process.env.SAFU_QUEUE_TOKEN_TRANSFER_VECTORS === undefined || transferVectors,
  "Only the named transfer-vector profile is supported",
);
assert.ok(!baseline || !transferVectors, "Baseline and transfer-vector profiles are separate");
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
const firstProposal = proposals[0],
  firstPage = pages[0];
if (!firstProposal || !firstPage) throw new Error("Missing canonical transfer fixture");
const initialProposal = firstProposal,
  initialPage = firstPage;
const firstRow = initialPage.rows[0];
if (!firstRow) throw new Error("Missing canonical transfer source row");
const initialRow = firstRow;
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
    ...(["pending", "history"] as const).map((kind) => ({
      ...unsupportedSafeImportFixture(
        new URL(
          `http://localhost/api/safe-import?chainId=31337&safe=${other}&kind=${kind}&offset=0`,
        ),
      ),
      retrievedAt: "2026-10-17T00:00:00Z",
    })),
  ],
  scopes: [safe, other].map((address) => ({
    chainId: 31337,
    safe: address,
    epoch: "legacy",
    automatic: false,
  })),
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
const importedReviewHoverStates: unknown[] = [];
const transferVectorReports: unknown[] = [];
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
async function runTransferVectors() {
  const vectors = [
    { name: "known", units: "1500001", known: true },
    { name: "unknown", units: "1500001", known: false },
    {
      name: "unknown-max",
      units: "115792089237316195423570985008687907853269984665640564039457584007913129639935",
      known: false,
    },
  ];
  await serial(
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const,
    async ([engine, launcher]) => {
      const browser = await launcher.launch();
      try {
        await serial(vectors, async (vector) => {
          const proposal = createProposal({
            chainId: initialProposal.chainId,
            safe: initialProposal.safe,
            transaction: {
              ...initialProposal.transaction,
              data: encodeFunctionData({
                abi: parseAbi(["function transfer(address,uint256)"]),
                functionName: "transfer",
                args: [recipient, BigInt(vector.units)],
              }),
            },
          });
          const source = JSON.stringify({
            schemaVersion: "safu.safe-activity.v3",
            generation: "legacy",
            pages: [
              safeImportPageSchema.parse({
                ...initialPage,
                rows: [{ ...initialRow, proposal }],
                examined: 1,
                hasMore: false,
                nextOffset: null,
              }),
            ],
            scopes: [{ chainId: 31337, safe, epoch: "legacy", automatic: false }],
          });
          const originalProposal = JSON.stringify(proposal);
          const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
          try {
            const ledger: { method: string; path: string }[] = [];
            const wallet: unknown[] = [];
            const counts = new Map<string, number>();
            let reviewing = false;
            let tokenFulfilled = false;
            await context.exposeFunction("unexpectedTransferVectorWallet", (input: unknown) => {
              wallet.push(input);
              throw new Error("Transfer presentation must not query a wallet");
            });
            await context.addInitScript(
              ({ source: seedSource, safe: seedSafe, token }) => {
                localStorage.setItem("safu.safe-activity.v1", seedSource);
                localStorage.setItem(
                  "safu.saved-safes.v1",
                  JSON.stringify({
                    schemaVersion: "safu.saved-safes.v1",
                    safes: [{ chainId: 31337, safe: seedSafe, name: "Transfer vector" }],
                  }),
                );
                localStorage.setItem(
                  "safu.tracked-tokens.v1",
                  JSON.stringify({
                    schemaVersion: "safu.tracked-tokens.v1",
                    tokens: [{ chainId: 31337, safe: seedSafe, token }],
                  }),
                );
                Reflect.set(window, "ethereum", {
                  on() {},
                  removeListener() {},
                  request(input: unknown) {
                    const bridge: unknown = Reflect.get(window, "unexpectedTransferVectorWallet");
                    if (typeof bridge !== "function")
                      throw new Error("Missing wallet refusal ledger");
                    return bridge(input);
                  },
                });
              },
              { source, safe, token: proposal.transaction.to },
            );
            await context.route("**/*", async (route) => {
              const request = route.request();
              const url = new URL(request.url());
              assert.equal(url.origin, origin, "No external requests");
              if (!url.pathname.startsWith("/api/")) return route.continue();
              ledger.push({ method: request.method(), path: url.pathname + url.search });
              assert.ok(ledger.length <= 6, "Four boot reads and two explicit Review reads");
              const key = `${request.method()} ${url.pathname}`;
              counts.set(key, (counts.get(key) ?? 0) + 1);
              assert.equal(counts.get(key), 1, `No repeated vector request: ${key}`);
              if (url.pathname.startsWith("/api/safe-import/transactions/")) {
                assert.equal(reviewing, true);
                assert.equal(ledger.length, 5);
                return route.fulfill({
                  json: unavailablePendingReviewFixture(request, [proposal]),
                });
              }
              if (url.pathname === "/api/proposal/inspect") {
                assert.equal(reviewing, true);
                assert.equal(ledger.length, 6);
                assert.equal(request.method(), "POST");
                assert.equal(url.search, "");
                assert.deepEqual(parseProposal(request.postDataJSON()), proposal);
                assert.deepEqual(request.postDataJSON(), proposal);
                return route.fulfill({
                  json: proposalInspectionSchema.parse({
                    chainId: 31337,
                    safe,
                    version: "1.5.0",
                    blockNumber: "123",
                    nonce: "7",
                    owners: [recipient],
                    threshold: 1,
                    contractHash: proposal.safeTxHash,
                    nonceMatches: true,
                  }),
                });
              }
              assert.equal(reviewing, false, "Presentation cannot start another account read");
              assert.equal(request.method(), "GET");
              if (url.pathname === "/api/chains") {
                assert.equal(url.search, "");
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
              }
              assert.equal(url.searchParams.get("chainId"), "31337");
              assert.equal(url.searchParams.get("address"), safe);
              if (url.pathname === "/api/token") {
                assert.deepEqual([...url.searchParams.keys()].sort(), [
                  "address",
                  "chainId",
                  "token",
                ]);
                assert.equal(url.searchParams.get("token"), proposal.transaction.to);
                if (!vector.known) {
                  await route.fulfill({
                    status: 503,
                    json: { error: { code: "unavailable", message: "Token unavailable" } },
                  });
                  tokenFulfilled = true;
                  return;
                }
                return route.fulfill({
                  json: {
                    chainId: 31337,
                    safe,
                    token: proposal.transaction.to,
                    blockNumber: "123",
                    blockHash: `0x${"ab".repeat(32)}`,
                    balance: "10000000",
                    decimals: 6,
                    symbol: "UNIT",
                  },
                });
              }
              assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId"]);
              if (url.pathname === "/api/safe")
                return route.fulfill({
                  json: {
                    chainId: 31337,
                    safe,
                    version: "1.5.0",
                    blockNumber: "123",
                    nonce: "7",
                    owners: [recipient],
                    threshold: 1,
                  },
                });
              if (url.pathname === "/api/balance")
                return route.fulfill({
                  json: {
                    chainId: 31337,
                    safe,
                    blockNumber: "123",
                    balance: "0",
                  },
                });
              throw new Error(`Unexpected vector request ${key}`);
            });
            const page = await context.newPage();
            page.setDefaultTimeout(10_000);
            page.on("pageerror", (error) => errors.push(error.message));
            const tokenUrl = new URL("/api/token", origin);
            tokenUrl.searchParams.set("chainId", "31337");
            tokenUrl.searchParams.set("address", safe);
            tokenUrl.searchParams.set("token", proposal.transaction.to);
            const tokenResponse = page.waitForResponse(
              (response) =>
                response.request().method() === "GET" && response.url() === tokenUrl.href,
            );
            const tokenFinished = page.waitForEvent("requestfinished", {
              predicate: (request) => request.method() === "GET" && request.url() === tokenUrl.href,
              timeout: 10_000,
            });
            await page.goto(`${origin}/safes/31337/${safe}/transactions/${proposal.safeTxHash}`);
            const row = page.locator(
              `[data-testid="safe-activity-row"][data-proposal-hash="${proposal.safeTxHash}"]`,
            );
            await row.waitFor();
            await row
              .getByTestId("toggle-activity-summary")
              .getByText(vector.known ? "1.5 UNIT" : "Token amount unavailable", { exact: true })
              .waitFor();
            await until(() => ledger.length === 4);
            const deliveredToken = await tokenResponse;
            assert.equal(deliveredToken.status(), vector.known ? 200 : 503);
            await tokenFinished;
            if (!vector.known) {
              await until(() => tokenFulfilled);
              assert.deepEqual(await deliveredToken.json(), {
                error: { code: "unavailable", message: "Token unavailable" },
              });
              await page.evaluate(
                () =>
                  new Promise<void>((done) =>
                    requestAnimationFrame(() => requestAnimationFrame(() => done())),
                  ),
              );
            }
            assert.deepEqual([...counts.keys()].sort(), [
              "GET /api/balance",
              "GET /api/chains",
              "GET /api/safe",
              "GET /api/token",
            ]);
            assert.equal(
              await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
              source,
            );
            reviewing = true;
            await row.getByTestId("open-imported-proposal").click();
            const review = page.getByTestId("transaction-review");
            await review.waitFor();
            const explanation = review.getByTestId("transaction-explanation");
            const argumentsBlock = explanation.locator(
              ".explanation-meaning-grid > .explanation-arguments",
            );
            assert.deepEqual(await argumentsBlock.locator(":scope > div > dt").allTextContents(), [
              vector.known ? "Amount" : "Quantity (base units)",
              "Recipient",
            ]);
            assert.equal(
              await argumentsBlock.evaluate((element) =>
                element.nextElementSibling?.classList.contains("explanation-call-fields"),
              ),
              true,
            );
            const quantity = argumentsBlock.locator(":scope > .review-transfer-quantity");
            const knownAmount = quantity.getByTestId("explanation-observed-token-amount");
            const exactQuantity = vector.known
              ? quantity.locator(".explanation-observed-token-amount > details > code")
              : quantity.locator(".decoded-argument-value");
            assert.equal(await knownAmount.count(), vector.known ? 1 : 0);
            if (vector.known) {
              assert.equal(await knownAmount.innerText(), "1.500001 UNIT");
              const units = quantity.locator(".explanation-observed-token-amount > details");
              const summary = units.locator(":scope > summary");
              assert.equal(
                await summary.getAttribute("aria-label"),
                "Amount, argument 2 (uint256). Exact base units",
              );
              assert.equal(await exactQuantity.isVisible(), false);
              await summary.focus();
              await page.keyboard.press("Enter");
              assert.equal(await exactQuantity.isVisible(), true);
              assert.equal(await exactQuantity.innerText(), vector.units);
              await page.keyboard.press("Enter");
              assert.equal(await exactQuantity.isVisible(), false);
            } else {
              assert.equal(await exactQuantity.isVisible(), true);
              assert.equal(await exactQuantity.innerText(), vector.units);
              assert.equal(
                await exactQuantity.getAttribute("aria-label"),
                "Quantity (base units), argument 2 (uint256). Select exact value to copy.",
              );
            }
            const transactionData = review.getByTestId("transaction-data-disclosure");
            await transactionData.locator(":scope > summary").click();
            await serial(Object.entries(proposal.transaction), async ([field, value]) => {
              assert.equal(
                field === "data"
                  ? await review.getByTestId("review-data").inputValue()
                  : await transactionData
                      .getByTestId(`review-${field}`)
                      .locator(".transaction-copy-value")
                      .textContent(),
                String(value),
              );
            });
            assert.equal(await review.getByTestId("review-safe-address-exact").textContent(), safe);
            await transactionData.locator(":scope > summary").click();
            const settledLedger = [...ledger];
            assert.equal(settledLedger.length, 6);
            const states: unknown[] = [];
            const result = {
              engine,
              name: vector.name,
              units: vector.units,
              known: vector.known,
              canonicalProposal: proposal,
              source,
              ledger,
              walletCalls: wallet,
              tokenResponse: {
                status: deliveredToken.status(),
                requestFinished: true,
                refusalFulfilled: vector.known ? undefined : tokenFulfilled,
              },
              states,
              afterAssertionsPassed: false,
            };
            transferVectorReports.push(result);
            await serial([320, 390, 1280], async (width) => {
              await page.setViewportSize({ width, height: 900 });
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
                const reviewHeading = review.getByRole("heading", {
                  name: "Review transaction",
                  exact: true,
                });
                await reviewHeading.click();
                await page.evaluate(() => window.getSelection()?.removeAllRanges());
                await page.evaluate(
                  () =>
                    new Promise<void>((done) =>
                      requestAnimationFrame(() => requestAnimationFrame(() => done())),
                    ),
                );
                assert.equal(
                  await reviewHeading.evaluate((element) => document.activeElement === element),
                  true,
                );
                assert.equal(await page.evaluate(() => window.getSelection()?.rangeCount ?? 0), 0);
                assert.equal(
                  await page.evaluate(() => window.getSelection()?.toString() ?? ""),
                  "",
                );
                await page.screenshot({
                  path: resolve(output, `${engine}-${vector.name}-${width}-${theme}.png`),
                  fullPage: true,
                });
                const identities: unknown[] = [];
                await serial(
                  [
                    { role: "Recipient", address: recipient, label: "Recipient, argument 1" },
                    { role: "Target", address: proposal.transaction.to, label: "Target" },
                  ],
                  async ({ role, address: fieldAddress, label }) => {
                    const field = explanation
                      .locator(".explanation-meaning-grid > dl > div")
                      .filter({ has: page.getByText(role, { exact: true }) });
                    const disclosure = field.locator(".explanation-address");
                    const summary = disclosure.locator(":scope > summary");
                    const full = disclosure.locator(":scope > div code");
                    assert.equal(
                      await summary.getAttribute("aria-label"),
                      `Show full address for ${fieldAddress}. ${label} (address)`,
                    );
                    assert.equal(
                      await summary.locator("code").innerText(),
                      `${fieldAddress.slice(0, 6)}…${fieldAddress.slice(-4)}`,
                    );
                    const target = await summary.boundingBox();
                    assert.ok(target && target.width >= 44 && target.height >= 44);
                    assert.equal(await disclosure.getAttribute("open"), null);
                    assert.equal(await full.isVisible(), false);
                    const measureIdentity = () =>
                      field.evaluate((element) => {
                        const labelElement = element.querySelector("dt");
                        const code = element.querySelector(".explanation-address > div code");
                        const container = code?.parentElement;
                        if (!labelElement || !code || !container)
                          throw new Error("Identity geometry requires its label and exact address");
                        const identityBounds = element.getBoundingClientRect();
                        const labelBounds = labelElement.getBoundingClientRect();
                        const bounds = container.getBoundingClientRect();
                        const range = document.createRange();
                        range.selectNodeContents(code);
                        return {
                          labelTop: labelBounds.top - identityBounds.top,
                          labelHeight: labelBounds.height,
                          full: {
                            left: bounds.left,
                            right: bounds.right,
                            clientWidth: container.clientWidth,
                            scrollWidth: container.scrollWidth,
                            fragments: [...range.getClientRects()].map((rect) => ({
                              left: rect.left,
                              right: rect.right,
                            })),
                          },
                        };
                      });
                    const closed = await measureIdentity();
                    assert.ok(closed.labelHeight >= 44);
                    await summary.focus();
                    assert.equal(
                      await summary.evaluate((node) => node === document.activeElement),
                      true,
                    );
                    await page.keyboard.press("Enter");
                    assert.equal(await disclosure.getAttribute("open"), "");
                    assert.equal(await full.isVisible(), true);
                    assert.equal(await full.innerText(), fieldAddress);
                    const opened = await measureIdentity();
                    assert.ok(Math.abs(opened.labelTop - closed.labelTop) <= 1);
                    assert.ok(opened.labelHeight >= 44);
                    assert.ok(opened.full.scrollWidth <= opened.full.clientWidth + 1);
                    assert.ok(opened.full.fragments.length > 0);
                    assert.ok(
                      opened.full.fragments.every(
                        (rect) =>
                          rect.left >= Math.max(0, opened.full.left) - 1 &&
                          rect.right <= Math.min(width, opened.full.right) + 1,
                      ),
                    );
                    if (vector.known && theme === "dark" && (width === 320 || width === 1280))
                      await page.screenshot({
                        path: resolve(
                          output,
                          `${engine}-${vector.name}-${width}-${theme}-${role.toLowerCase()}-open.png`,
                        ),
                        fullPage: true,
                      });
                    await page.keyboard.press("Enter");
                    assert.equal(await disclosure.getAttribute("open"), null);
                    assert.equal(await full.isVisible(), false);
                    const closedAgain = await measureIdentity();
                    assert.ok(Math.abs(closedAgain.labelTop - closed.labelTop) <= 1);
                    assert.ok(closedAgain.labelHeight >= 44);
                    identities.push({ role, closed, opened, closedAgain });
                  },
                );
                if (vector.known) assert.equal(await knownAmount.innerText(), "1.500001 UNIT");
                else {
                  assert.equal(await exactQuantity.innerText(), vector.units);
                  assert.equal(await exactQuantity.isVisible(), true);
                  await exactQuantity.focus();
                  assert.equal(
                    await exactQuantity.evaluate(() => window.getSelection()?.toString()),
                    vector.units,
                  );
                  const geometry = await exactQuantity.evaluate((element) => {
                    const range = document.createRange();
                    range.selectNodeContents(element);
                    return {
                      clientWidth: element.clientWidth,
                      scrollWidth: element.scrollWidth,
                      clientHeight: element.clientHeight,
                      scrollHeight: element.scrollHeight,
                      fragments: [...range.getClientRects()].map((rect) => ({
                        left: rect.left,
                        right: rect.right,
                      })),
                    };
                  });
                  assert.ok(geometry.scrollWidth <= geometry.clientWidth + 1);
                  assert.ok(geometry.scrollHeight <= geometry.clientHeight + 1);
                  assert.ok(
                    geometry.fragments.length > 0 &&
                      geometry.fragments.every((rect) => rect.left >= 0 && rect.right <= width + 1),
                  );
                }
                assert.match(
                  await explanation.innerText(),
                  /Token type, behavior and effects are unverified/,
                );
                assert.equal(
                  await review.getByTestId("proposal-hash").innerText(),
                  proposal.safeTxHash,
                );
                assert.equal(JSON.stringify(proposal), originalProposal);
                assert.equal(
                  await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                  source,
                );
                assert.deepEqual(ledger, settledLedger);
                assert.deepEqual(wallet, []);
                assert.equal(
                  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
                  false,
                );
                states.push({
                  width,
                  theme,
                  overflow: false,
                  neutralCapture: true,
                  keyboardCopyVerifiedAfterCapture: !vector.known,
                  identities,
                });
              });
            });
            result.afterAssertionsPassed = true;
          } finally {
            await context.close();
          }
        });
      } finally {
        await browser.close();
      }
    },
  );
  assert.equal(transferVectorReports.length, 6);
}
async function runQueueCampaign() {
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
                    reviewReads.push({
                      method: request.method(),
                      path: url.pathname + url.search,
                    });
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
                      skipped: {
                        zeroBalance: 0,
                        failedBalance: 0,
                        invalidEntry: 0,
                        duplicate: 0,
                      },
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
                  if (
                    (!baseline && mode === "normal") ||
                    ["clear", "navigate", "held-hidden", "switch"].includes(mode)
                  )
                    await held;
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
                await writeFile(
                  resolve(output, "unexpected-request.json"),
                  JSON.stringify({ engine, width, mode, reviewStageActive, ledger }, null, 2),
                );
                throw new Error(`Unexpected request ${engine}/${width}/${mode}: ${url.pathname}`);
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
              let loadingRowHeight: number | undefined;
              if (!baseline && mode === "normal") {
                await until(() => active === 2);
                const pendingAmount = row.getByTestId("activity-token-amount-pending");
                await pendingAmount.getByText("Loading amount…", { exact: true }).waitFor();
                assert.equal(await pendingAmount.getAttribute("aria-busy"), "true");
                assert.doesNotMatch(await row.innerText(), /Token amount unavailable/);
                await page.evaluate(
                  () =>
                    new Promise<void>((done) =>
                      requestAnimationFrame(() => requestAnimationFrame(() => done())),
                    ),
                );
                const pendingBounds = await row.boundingBox();
                assert.ok(pendingBounds);
                loadingRowHeight = pendingBounds.height;
                await page.screenshot({
                  path: resolve(output, `${engine}-${width}-normal-loading.png`),
                  fullPage: true,
                });
                assert.equal(
                  await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                  sourceBefore,
                  "Loading display preserves exact source bytes",
                );
                release();
              }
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
                // The existing held request must be represented as pending, not failed.
                const pendingAmount = row.getByTestId("activity-token-amount-pending");
                await pendingAmount.getByText("Loading amount…", { exact: true }).waitFor();
                assert.equal(await pendingAmount.getAttribute("aria-busy"), "true");
                assert.doesNotMatch(await row.innerText(), /Token amount unavailable/);
                assert.equal(
                  await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                  sourceBefore,
                  "Pending display reads preserve exact source bytes",
                );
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
                    .locator(
                      '[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]',
                    )
                    .getByText("Asset sources", { exact: true })
                    .waitFor();
                } else {
                  await page.getByTestId("account-settings-nav").click();
                }
                release();
                await page.waitForTimeout(250);
                assert.equal(ledger.filter((path) => path.startsWith("/api/token?")).length, 2);
                assert.equal(
                  await page.getByTestId("activity-token-amount-pending").count(),
                  0,
                  "Cleared, hidden, navigated and switched-away rows do not retain pending state",
                );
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
                if (mode === "failure" || mode === "mismatch") {
                  assert.equal(await row.getByTestId("activity-token-amount-pending").count(), 0);
                  assert.doesNotMatch(await row.innerText(), /Loading amount…/);
                }
                if (mode === "normal") {
                  const settledLedger = [...ledger];
                  const rowAmount = await row
                    .getByTestId("toggle-activity-summary")
                    .getByText("1.5 UNIT", { exact: true })
                    .innerText();
                  assert.equal(rowAmount, "1.5 UNIT");
                  assert.equal(await row.getByTestId("activity-token-amount-pending").count(), 0);
                  const settledBounds = await row.boundingBox();
                  assert.ok(settledBounds);
                  assert.ok(loadingRowHeight !== undefined);
                  assert.equal(
                    settledBounds.height,
                    loadingRowHeight,
                    "Loading and observed amount keep the row height",
                  );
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
                    .locator(
                      '[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]',
                    )
                    .getByText("Asset sources", { exact: true })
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
                const encoding = decoding.getByTestId("review-decoding-encoding");
                const explanationHeader = explanation.locator(":scope > .explanation-heading");
                assert.doesNotMatch(
                  await explanationHeader.innerText(),
                  /0xa9059cbb|calldata bytes/,
                );
                assert.equal(
                  await explanationHeader.locator(".explanation-operation").innerText(),
                  "CALL",
                );
                assert.equal(await encoding.count(), 1);
                assert.equal(await encoding.isVisible(), false);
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
                assert.equal(await encoding.isVisible(), true);
                assert.equal(await encoding.innerText(), "0xa9059cbb · 68 calldata bytes");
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
                assert.equal(await encoding.isVisible(), false);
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
                const transferArguments = explanation.locator(
                  ".explanation-meaning-grid > .explanation-arguments",
                );
                assert.deepEqual(
                  await transferArguments.locator(":scope > div > dt").allTextContents(),
                  ["Amount", "Recipient"],
                );
                assert.equal(
                  await unitsSummary.getAttribute("aria-label"),
                  "Amount, argument 2 (uint256). Exact base units",
                );
                assert.deepEqual(
                  await explanation
                    .locator(".explanation-meaning-grid > dl")
                    .evaluateAll((elements) =>
                      elements.map((element) => ({
                        arguments: element.classList.contains("explanation-arguments"),
                        target: element.classList.contains("explanation-call-fields"),
                      })),
                    ),
                  [
                    { arguments: true, target: false },
                    { arguments: false, target: true },
                  ],
                );
                await serial(
                  [
                    { role: "Recipient", address: recipient, label: "Recipient, argument 1" },
                    {
                      role: "Target",
                      address: initialProposal.transaction.to,
                      label: "Target",
                    },
                  ],
                  async ({ role, address: fieldAddress, label }) => {
                    const field = explanation
                      .locator(".explanation-meaning-grid > dl > div")
                      .filter({ has: page.getByText(role, { exact: true }) });
                    const disclosure = field.locator(".explanation-address");
                    const summary = disclosure.locator(":scope > summary");
                    const fullAddress = disclosure.locator(":scope > div code");
                    assert.equal(await disclosure.count(), 1);
                    assert.equal(
                      await summary.getAttribute("aria-label"),
                      `Show full address for ${fieldAddress}. ${label} (address)`,
                    );
                    assert.equal(
                      await summary.locator("code").innerText(),
                      `${fieldAddress.slice(0, 6)}…${fieldAddress.slice(-4)}`,
                    );
                    const target = await summary.boundingBox();
                    assert.ok(
                      target && target.width >= 44 && target.height >= 44,
                      `${role} keyboard target`,
                    );
                    assert.equal(await disclosure.getAttribute("open"), null);
                    assert.equal(await fullAddress.isVisible(), false);
                    await summary.focus();
                    assert.equal(
                      await summary.evaluate((node) => node === document.activeElement),
                      true,
                    );
                    await page.keyboard.press("Enter");
                    assert.equal(await disclosure.getAttribute("open"), "");
                    assert.equal(await fullAddress.isVisible(), true);
                    assert.equal(await fullAddress.innerText(), fieldAddress);
                    await page.keyboard.press("Enter");
                    assert.equal(await disclosure.getAttribute("open"), null);
                    assert.equal(await fullAddress.isVisible(), false);
                    assert.equal(await observedAmount.innerText(), "1.500001 UNIT");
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
                  },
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
                    const transactionDataSummary = transactionData.locator(":scope > summary");
                    const measureDisclosure = () =>
                      transactionDataSummary.evaluate((node) => {
                        const style = getComputedStyle(node);
                        const rect = node.getBoundingClientRect();
                        return {
                          background: style.backgroundColor,
                          outline: {
                            width: style.outlineWidth,
                            style: style.outlineStyle,
                            color: style.outlineColor,
                            offset: style.outlineOffset,
                          },
                          border: [
                            style.borderTopWidth,
                            style.borderRightWidth,
                            style.borderBottomWidth,
                            style.borderLeftWidth,
                          ],
                          focused: node === document.activeElement,
                          focusVisible: node.matches(":focus-visible"),
                          hovered: node.matches(":hover"),
                          x: rect.x,
                          width: rect.width,
                          height: rect.height,
                        };
                      });
                    const refreshAccount = review.getByRole("button", {
                      name: "Refresh account check",
                      exact: true,
                    });
                    await refreshAccount.focus();
                    await page.mouse.move(0, 0);
                    assert.equal(await transactionData.getAttribute("open"), null);
                    const neutral = await measureDisclosure();
                    await transactionDataSummary.hover();
                    const hovered = await measureDisclosure();
                    assert.equal(hovered.hovered, true);
                    assert.equal(hovered.focusVisible, false);
                    assert.equal(hovered.outline.width, "1px");
                    assert.equal(hovered.outline.style, "solid");
                    assert.notEqual(hovered.outline.color, "rgba(0, 0, 0, 0)");
                    assert.equal(hovered.outline.offset, "-1px");
                    await page.keyboard.press(
                      engine === "webkit" && process.platform === "darwin"
                        ? "Alt+Shift+Tab"
                        : "Shift+Tab",
                    );
                    const focused = await measureDisclosure();
                    assert.equal(focused.focused, true);
                    assert.equal(focused.focusVisible, true);
                    assert.equal(focused.outline.width, "2px");
                    assert.equal(focused.outline.style, "solid");
                    assert.equal(focused.outline.offset, "2px");
                    await page.keyboard.press("Enter");
                    assert.equal(await transactionData.getAttribute("open"), "");
                    assert.equal(await transactionData.getByTestId("review-to").isVisible(), true);
                    const opened = await measureDisclosure();
                    await page.keyboard.press("Enter");
                    assert.equal(await transactionData.getAttribute("open"), null);
                    const closed = await measureDisclosure();
                    for (const state of [hovered, focused, opened, closed]) {
                      assert.equal(state.background, neutral.background);
                      assert.deepEqual(state.border, neutral.border);
                      assert.ok(Math.abs(state.x - neutral.x) <= 0.5);
                      assert.ok(Math.abs(state.width - neutral.width) <= 0.5);
                      assert.ok(Math.abs(state.height - neutral.height) <= 0.5);
                    }
                    assert.equal(opened.focused && closed.focused, true);
                    assert.equal(opened.focusVisible && closed.focusVisible, true);
                    assert.equal(opened.outline.width, "2px");
                    assert.equal(closed.outline.width, "2px");
                    assert.deepEqual(ledger, metadataLedger);
                    assert.equal(reviewReads.length, 2);
                    assert.deepEqual(reviewWalletCalls, []);
                    assert.equal(JSON.stringify(initialProposal), originalProposal);
                    assert.equal(
                      await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
                      sourceBefore,
                    );
                    importedReviewHoverStates.push({
                      engine,
                      width: reviewWidth,
                      theme,
                      neutral,
                      hovered,
                      focused,
                      opened,
                      closed,
                    });
                    await page.mouse.move(0, 0);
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
}
try {
  if (transferVectors) await runTransferVectors();
  else await runQueueCampaign();
  assert.equal(importedReviewHoverStates.length, transferVectors ? 0 : 8);
  assert.deepEqual(errors, []);
} finally {
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify(
      {
        baseline,
        transferVectors,
        errors,
        reports,
        importedReviewStages,
        importedReviewHoverStates,
        transferVectorReports,
      },
      null,
      2,
    ),
  );
  server.close();
}
console.log(
  JSON.stringify({
    baseline,
    transferVectors,
    cases: transferVectors ? transferVectorReports.length : reports.length,
    errors: errors.length,
  }),
);
