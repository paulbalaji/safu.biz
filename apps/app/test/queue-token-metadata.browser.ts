import { unsupportedSafeImportFixture } from "./safe-import-fixture.js";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import { createProposal } from "@safu/core";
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
                  await page.getByText("Source and storage", { exact: true }).click();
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
                  const toggle = row.getByTestId("toggle-activity-details");
                  await toggle.click();
                  const details = row.getByTestId("activity-calldata-details");
                  const observedAmount = details.getByTestId("explanation-observed-token-amount");
                  await observedAmount.waitFor();
                  assert.equal(await observedAmount.innerText(), rowAmount);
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
    JSON.stringify({ baseline, errors, reports }, null, 2),
  );
  server.close();
}
console.log(JSON.stringify({ baseline, cases: reports.length, errors: errors.length }));
