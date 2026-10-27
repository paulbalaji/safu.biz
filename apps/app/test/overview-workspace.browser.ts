import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Locator, type Page, type Request } from "playwright";
import { createProposal, parseProposal } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { tokenDiscoveryResponseSchema } from "@safu/core/token-discovery";
import { encodeFunctionData, getAddress, numberToHex, parseAbi, zeroAddress } from "viem";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";
import { openTransactionAction } from "./account-ui-fixture.js";
import { loadSafeActivity, safeActivityEntrySchema } from "../src/safe-activity.js";
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(project, "apps/app/dist");
const output = process.env.SAFU_OVERVIEW_SCREENSHOTS ?? "/tmp/safu-overview-proof";
assert.ok(
  isAbsolute(output) && relative(project, output).startsWith(".."),
  "Overview evidence must be written outside the repository",
);
await mkdir(output, { recursive: true });
const safe = getAddress(numberToHex(100, { size: 20 }));
const otherSafe = getAddress(numberToHex(200, { size: 20 }));
const hyper = getAddress("0x93A2Db22B7c736B341C32Ff666307F4a9ED910F5");
const tokens = [
  hyper,
  ...Array.from({ length: 7 }, (_, index) => getAddress(numberToHex(index + 1, { size: 20 }))),
];
const first = tokens[0];
const second = tokens[1];
const third = tokens[2];
assert.ok(first && second && third);
const proposal = createProposal({
  chainId: 1,
  safe,
  transaction: {
    to: first,
    value: "0",
    data: encodeFunctionData({
      abi: parseAbi(["function transfer(address,uint256)"]),
      functionName: "transfer",
      args: [safe, 2000000n],
    }),
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const orderingProposals = [
  proposal,
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      ...proposal.transaction,
      to: second,
      value: "1",
      data: "0x",
    },
  }),
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      ...proposal.transaction,
      to: third,
      nonce: "9",
    },
  }),
];
// Both bootstrap paths share the same per-document ledger; a later native init
// must not erase a call already observed by the fixture HTML before app startup.
function installOverviewWalletProbe() {
  if (Reflect.has(window, "__safuOverviewWalletCalls")) return;
  const calls: string[] = [];
  Reflect.set(window, "__safuOverviewWalletCalls", calls);
  Reflect.set(window, "ethereum", {
    async request({ method }: { method: string }) {
      calls.push(method);
      // Native same-origin window.name survives document replacement without
      // depending on storage quota or the not-yet-installed Playwright binding.
      const prefix = "safu.fixture.overview-wallet-call:";
      if (!window.name.startsWith(prefix))
        window.name =
          prefix +
          JSON.stringify([typeof method === "string" ? method.slice(0, 128) : "invalid method"]);
      const report: unknown = Reflect.get(window, "__safuOverviewRecordWallet");
      if (typeof report === "function") await report(method);
      throw new Error("Unexpected wallet request in Overview fixture");
    },
  });
}
async function assertNoNamedOverviewWalletCall(page: Page) {
  assert.equal(
    await page.evaluate(() => window.name.startsWith("safu.fixture.overview-wallet-call:")),
    false,
    "Overview records no wallet call across same-origin documents, including before native binding",
  );
}
let serveWalletProbe = false;
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(dist, path === "/" || !extname(path) ? "index.html" : `.${path}`);
    assert.equal(relative(dist, file).startsWith(".."), false);
    response.writeHead(200, {
      "Content-Type":
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".svg": "image/svg+xml",
        }[extname(file)] ?? "application/octet-stream",
    });
    const body = await readFile(file);
    if (serveWalletProbe && extname(file) === ".html") {
      const html = body.toString();
      assert.ok(html.includes("<head>"));
      // A native popup can request its first document before Playwright attaches.
      // Install the fixture probe before app modules even when native init is missed.
      response.end(
        html.replace(
          "<head>",
          `<head><script>(${installOverviewWalletProbe.toString()})();</script>`,
        ),
      );
    } else response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const binding = server.address();
assert.ok(binding && typeof binding !== "string");
const origin = `http://127.0.0.1:${binding.port}`;
const evidence: unknown[] = [];
const reviewFailures: string[] = [];
const exactUnitsFailures: string[] = [];
const fixtureNow = Date.now();
const requestedNativeMode = process.env.SAFU_OVERVIEW_NATIVE;
const nativeModes = requestedNativeMode
  ? [requestedNativeMode]
  : ["zero", "dust", "large", "clock", "long", "warning", "review", "counterparty", "ordering"];
assert.ok(
  nativeModes.every((mode) =>
    [
      "zero",
      "dust",
      "large",
      "clock",
      "long",
      "warning",
      "review",
      "counterparty",
      "ordering",
    ].includes(mode),
  ),
  "Expected zero, dust, large, clock, long, warning, review, counterparty or ordering fixture",
);
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
async function boundedWait<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 8_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
const browsers = new Map<string, Awaited<ReturnType<typeof chromium.launch>>>();
async function getBrowser(engine: typeof chromium) {
  const engineName = engine.name();
  const existing = browsers.get(engineName);
  if (existing !== undefined) return existing;
  const browser = await engine.launch(
    engine === chromium ? { headless: true, channel: "chromium" } : { headless: true },
  );
  browsers.set(engineName, browser);
  return browser;
}
let fixtureFailed = false;
let fixtureFailure: unknown;
try {
  await serial(nativeModes, async (nativeMode) => {
    serveWalletProbe = ["counterparty", "ordering"].includes(nativeMode);
    const nativeBalance =
      nativeMode === "dust" ? "1" : nativeMode === "large" ? "1000000000000000000000" : "0";
    await serial([chromium, webkit], async (engine) => {
      const browser = await getBrowser(engine);
      {
        const widths = ["counterparty", "ordering"].includes(nativeMode)
          ? [320, 390, 1280]
          : nativeMode === "review"
            ? [320, 340, 390, 600, 620, 621]
            : ["long", "warning"].includes(nativeMode)
              ? [320, 390]
              : nativeMode === "clock"
                ? [390]
                : [320, 390, 768, 1280];
        await serial(widths, async (width) => {
          const logoRecovery = nativeMode === "zero" && width === 1280;
          let failEthereumLogo = logoRecovery;
          let markLogoSafeRouteStarted = () => {};
          let releaseLogoSafe = () => {};
          const logoSafeRouteStarted = new Promise<void>((done) => {
            markLogoSafeRouteStarted = done;
          });
          const logoSafeRelease = new Promise<void>((done) => {
            releaseLogoSafe = done;
          });
          const clockNow = nativeMode === "counterparty" ? Date.now() : fixtureNow;
          const submittedAt = new Date(clockNow - 120_000).toISOString();
          const queuedProposal = orderingProposals[2];
          assert.ok(queuedProposal);
          const activityRow = (entry: (typeof orderingProposals)[number]) => ({
            proposal: entry,
            approvalCandidates: [],
            examinedApprovals: 0,
            invalidApprovals: 0,
            unsupportedApprovals: 0,
            source: {
              isExecuted: false,
              isSuccessful: null,
              transactionHash: null,
              blockNumber: null,
              submissionDate: submittedAt,
              executionDate: null,
            },
          });
          // This retained-ordering case starts with freshly retrieved pages;
          // its source submission dates stay historical. Idle acquisition is
          // independently exercised by visible-queue-refresh, not native links.
          const orderingActivity = JSON.stringify({
            schemaVersion: "safu.safe-activity.v1",
            pages: [
              safeImportPageSchema.parse({
                schemaVersion: "safu.safe-import.v1",
                chainId: 1,
                safe,
                kind: "pending",
                offset: 0,
                source: "safe-transaction-service",
                retrievedAt: new Date(clockNow).toISOString(),
                status: "ok",
                coverage: "source-page",
                examined: 2,
                rejected: 0,
                duplicates: 0,
                hasMore: true,
                nextOffset: 2,
                rows: orderingProposals.slice(0, 2).map(activityRow),
              }),
              safeImportPageSchema.parse({
                schemaVersion: "safu.safe-import.v1",
                chainId: 1,
                safe,
                kind: "pending",
                offset: 2,
                source: "safe-transaction-service",
                retrievedAt: new Date(clockNow).toISOString(),
                status: "ok",
                coverage: "source-page",
                examined: 1,
                rejected: 0,
                duplicates: 0,
                hasMore: false,
                nextOffset: null,
                rows: [activityRow(queuedProposal)],
              }),
              safeImportPageSchema.parse({
                schemaVersion: "safu.safe-import.v1",
                chainId: 1,
                safe,
                kind: "history",
                offset: 0,
                source: "safe-transaction-service",
                retrievedAt: new Date(clockNow).toISOString(),
                status: "ok",
                coverage: "source-page",
                examined: 0,
                rejected: 0,
                duplicates: 0,
                hasMore: false,
                nextOffset: null,
                rows: [],
              }),
            ],
          });
          const context = await browser.newContext({ viewport: { width, height: 900 } });
          const walletCalls: string[] = [];
          await context.exposeFunction("__safuOverviewRecordWallet", (method: string) =>
            walletCalls.push(method),
          );
          const quietMetadata: { sourceDescriptionId: string; dateOnly: boolean }[] = [];
          const presentationChecks: unknown[] = [];
          const errors: string[] = [],
            reads: string[] = [];
          const safeName = ["long", "review"].includes(nativeMode)
            ? "Treasury for Research, Operations and Community Grants"
            : "Treasury";
          const walletProbe = ["counterparty", "ordering"].includes(nativeMode);
          if (walletProbe) await context.addInitScript(installOverviewWalletProbe);
          await context.addInitScript(
            ({
              origin: expectedOrigin,
              safe: selectedSafe,
              tokens: selectedTokens,
              name,
              warning,
              hash,
              activity,
              logoRecovery: testLogoRecovery,
              recoverySafe,
            }) => {
              if (location.origin !== expectedOrigin) return;
              document.addEventListener(
                "click",
                (event) => {
                  const element = event.target instanceof Element ? event.target : undefined;
                  const link = element?.closest(".overview-pending-row");
                  if (!link) return;
                  const record = {
                    button: event.button,
                    ctrlKey: event.ctrlKey,
                    metaKey: event.metaKey,
                    shiftKey: event.shiftKey,
                    altKey: event.altKey,
                    defaultPrevented: event.defaultPrevented,
                    bubbleObserved: false,
                    bubbleDefaultPrevented: false,
                    bubbleIsTrusted: false,
                    bubbleButton: 0,
                    bubbleCtrlKey: false,
                    bubbleMetaKey: false,
                    bubbleShiftKey: false,
                    bubbleAltKey: false,
                    isTrusted: event.isTrusted,
                    visibility: document.visibilityState,
                    focused: document.hasFocus(),
                    path: location.pathname.slice(0, 300),
                    href: link.getAttribute("href")?.slice(0, 300),
                    target: link.getAttribute("target")?.slice(0, 100),
                    rel: link.getAttribute("rel")?.slice(0, 100),
                  };
                  Reflect.set(window, "__safuOverviewNativeClick", record);
                  window.addEventListener(
                    "click",
                    (bubbleEvent) => {
                      record.bubbleObserved = true;
                      record.bubbleDefaultPrevented = bubbleEvent.defaultPrevented;
                      record.bubbleIsTrusted = bubbleEvent.isTrusted;
                      record.bubbleButton = bubbleEvent.button;
                      record.bubbleCtrlKey = bubbleEvent.ctrlKey;
                      record.bubbleMetaKey = bubbleEvent.metaKey;
                      record.bubbleShiftKey = bubbleEvent.shiftKey;
                      record.bubbleAltKey = bubbleEvent.altKey;
                    },
                    { once: true },
                  );
                },
                true,
              );
              localStorage.setItem(
                "safu.saved-safes.v1",
                JSON.stringify({
                  schemaVersion: "safu.saved-safes.v1",
                  safes: [
                    { chainId: 1, safe: selectedSafe, name },
                    ...(testLogoRecovery
                      ? [{ chainId: 8453, safe: recoverySafe, name: "Base recovery" }]
                      : []),
                  ],
                }),
              );
              localStorage.setItem(
                "safu.tracked-tokens.v1",
                JSON.stringify({
                  schemaVersion: "safu.tracked-tokens.v1",
                  tokens: selectedTokens.map((token) => ({
                    chainId: 1,
                    safe: selectedSafe,
                    token,
                  })),
                }),
              );
              if (activity) localStorage.setItem("safu.safe-activity.v1", activity);
              if (warning) {
                const setItem = Storage.prototype.setItem;
                Storage.prototype.setItem = function (key, value) {
                  if (key === "safu.safe-activity.v1" && value.includes(hash))
                    throw new DOMException("Synthetic full storage", "QuotaExceededError");
                  setItem.call(this, key, value);
                };
              }
            },
            {
              origin,
              safe,
              tokens,
              name: safeName,
              warning: nativeMode === "warning",
              hash: proposal.safeTxHash,
              activity: nativeMode === "ordering" ? orderingActivity : undefined,
              logoRecovery,
              recoverySafe: otherSafe,
            },
          );
          await context.route("**/*", async (route) => {
            const url = new URL(route.request().url());
            assert.equal(url.origin, origin, "No external fetches or wallets");
            if (logoRecovery && failEthereumLogo && url.pathname === "/logos/chains/ethereum.svg")
              return route.fulfill({ status: 404, body: "" });
            if (!url.pathname.startsWith("/api/")) return route.continue();
            reads.push(url.pathname);
            if (url.pathname === "/api/chains")
              return route.fulfill({
                headers: { "X-Safu-Asset-Prices": "1" },
                json: {
                  chains: [
                    {
                      chainId: 1,
                      name: "Ethereum",
                      nativeCurrencySymbol: "ETH",
                      nativeCurrencyDecimals: 18,
                    },
                    ...(logoRecovery
                      ? [
                          {
                            chainId: 8453,
                            name: "Base",
                            nativeCurrencySymbol: "ETH",
                            nativeCurrencyDecimals: 18,
                          },
                        ]
                      : []),
                  ],
                },
              });
            const requestedChain = Number(url.searchParams.get("chainId") ?? "1");
            const requestedSafe = url.searchParams.get("address") ?? safe;
            if (url.pathname === "/api/safe") {
              if (logoRecovery && requestedChain === 8453) {
                markLogoSafeRouteStarted();
                await logoSafeRelease;
                return route.abort("aborted");
              }
              return route.fulfill({
                json: {
                  chainId: requestedChain,
                  safe: requestedSafe,
                  version: "1.5.0",
                  nonce: "7",
                  blockNumber: "123",
                  owners:
                    nativeMode === "long"
                      ? Array.from({ length: 5 }, (_, n) =>
                          getAddress(numberToHex(n + 101, { size: 20 })),
                        )
                      : [safe],
                  threshold: nativeMode === "long" ? 3 : 1,
                },
              });
            }
            if (url.pathname === "/api/balance")
              return route.fulfill({
                json: {
                  chainId: requestedChain,
                  safe: requestedSafe,
                  balance: nativeBalance,
                  blockNumber: "123",
                },
              });
            if (url.pathname === "/api/token") {
              const token = url.searchParams.get("token");
              const index = tokens.findIndex((entry) => entry === token);
              return route.fulfill({
                json: {
                  chainId: 1,
                  safe,
                  token,
                  blockNumber: "123",
                  blockHash: `0x${"ab".repeat(32)}`,
                  balance: String((index + 1) * 1000000),
                  decimals: 6,
                  symbol: index === 0 ? "HYPER" : `TOKEN${index + 1}`,
                },
              });
            }
            if (url.pathname === "/api/asset-prices")
              return route.fulfill({
                json: {
                  chainId: requestedChain,
                  source: "alchemy-prices-api",
                  retrievedAt: new Date(clockNow).toISOString(),
                  quotes: [
                    ...(url.searchParams.get("native") === "true" ? [null] : []),
                    ...url.searchParams.getAll("token"),
                  ].map((token) => ({
                    token,
                    usd: token === tokens[7] ? null : "10",
                    observedAt: token === tokens[7] ? null : new Date(clockNow).toISOString(),
                  })),
                },
              });
            if (url.pathname === "/api/token-discovery") {
              assert.equal(route.request().method(), "GET");
              assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "safe"]);
              assert.equal(url.searchParams.get("chainId"), "1");
              assert.equal(url.searchParams.get("safe"), safe);
              // Preserve the clock case's original unsupported-source/negative-cache precondition.
              if (nativeMode === "clock")
                return route.fulfill({ status: 404, json: unsupportedTokenDiscoveryFixture(url) });
              return route.fulfill({
                // This price-coverage case has a complete discovery page; failure/retry coverage
                // belongs to assets-automation.browser.ts and must not mask the missing price.
                json: tokenDiscoveryResponseSchema.parse({
                  chainId: 1,
                  safe,
                  source: "alchemy-token-api",
                  retrievedAt: new Date(clockNow).toISOString(),
                  candidates: [],
                  nextPageKey: null,
                  examined: 0,
                  skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
                  labelsIncomplete: false,
                }),
              });
            }
            if (nativeMode === "review" && url.pathname === "/api/proposal/inspect") {
              assert.equal(route.request().method(), "POST");
              assert.deepEqual(parseProposal(route.request().postDataJSON()), proposal);
              return route.fulfill({
                json: {
                  chainId: 1,
                  safe,
                  version: "1.5.0",
                  nonce: "7",
                  blockNumber: "123",
                  owners: [safe],
                  threshold: 1,
                  contractHash: proposal.safeTxHash,
                  nonceMatches: true,
                },
              });
            }
            if (url.pathname === "/api/safe-import") {
              if (requestedChain === 8453)
                return route.fulfill({ status: 404, json: unsupportedSafeImportFixture(url) });
              const page = unsupportedSafeImportFixture(url);
              const pending = page.kind === "pending";
              const pendingRows =
                nativeMode === "ordering"
                  ? page.offset === 0
                    ? orderingProposals.slice(0, 2)
                    : []
                  : [proposal];
              return route.fulfill({
                json: {
                  ...page,
                  retrievedAt: new Date(clockNow).toISOString(),
                  status: "ok",
                  rows: pending
                    ? pendingRows.map((pendingProposal) => ({
                        proposal: pendingProposal,
                        approvalCandidates: [],
                        examinedApprovals: 0,
                        invalidApprovals: 0,
                        unsupportedApprovals: 0,
                        source: {
                          isExecuted: false,
                          isSuccessful: null,
                          transactionHash: null,
                          blockNumber: null,
                          submissionDate: submittedAt,
                          executionDate: null,
                        },
                      }))
                    : [],
                  examined: pending ? pendingRows.length : 0,
                  hasMore: false,
                  nextOffset: null,
                },
              });
            }
            throw new Error(`Unexpected API ${url.pathname}`);
          });
          const popupLifecycle: Array<{
            kind: string;
            path: string;
            resourceType?: string;
            status?: number;
            message?: string;
          }> = [];
          let popupLifecycleActive = false;
          const popupPath = (value: string) => {
            if (value === "about:blank") return value;
            try {
              const parsed = new URL(value);
              return parsed.origin === origin ? parsed.pathname.slice(0, 300) : parsed.protocol;
            } catch {
              return "invalid-url";
            }
          };
          const rememberPopupLifecycle = (
            kind: string,
            path: string,
            extra: {
              resourceType?: string;
              status?: number;
              message?: string;
            } = {},
          ) => {
            if (popupLifecycleActive && popupLifecycle.length < 64)
              popupLifecycle.push({ kind, path: popupPath(path), ...extra });
          };
          const isPopupResource = (resourceType: string) =>
            resourceType === "document" ||
            resourceType === "script" ||
            resourceType === "stylesheet";
          context.on("request", (request) => {
            if (isPopupResource(request.resourceType()))
              rememberPopupLifecycle("request", request.url(), {
                resourceType: request.resourceType(),
              });
          });
          context.on("response", (response) => {
            const resourceType = response.request().resourceType();
            if (isPopupResource(resourceType))
              rememberPopupLifecycle("response", response.url(), {
                resourceType,
                status: response.status(),
              });
          });
          context.on("requestfinished", (request) => {
            if (isPopupResource(request.resourceType()))
              rememberPopupLifecycle("requestfinished", request.url(), {
                resourceType: request.resourceType(),
              });
          });
          context.on("requestfailed", (request) => {
            if (isPopupResource(request.resourceType()))
              rememberPopupLifecycle("requestfailed", request.url(), {
                resourceType: request.resourceType(),
                message: request.failure()?.errorText.slice(0, 300) ?? "unknown failure",
              });
          });
          context.on("page", (candidate) => {
            rememberPopupLifecycle("context-page", candidate.url());
            candidate.on("domcontentloaded", () =>
              rememberPopupLifecycle("domcontentloaded", candidate.url()),
            );
            candidate.on("load", () => rememberPopupLifecycle("load", candidate.url()));
            candidate.on("crash", () => rememberPopupLifecycle("crash", candidate.url()));
            candidate.on("close", () => rememberPopupLifecycle("close", candidate.url()));
            candidate.on("pageerror", () => rememberPopupLifecycle("pageerror", candidate.url()));
          });
          const page = await context.newPage();
          await page.clock.install({ time: clockNow });
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("popup", (candidate) => rememberPopupLifecycle("opener-popup", candidate.url()));
          async function transactionPopup(link: Locator, token: string) {
            const popupReady = context.waitForEvent("page");
            const popupBalance = context.waitForEvent("response", {
              predicate: (response) => new URL(response.url()).pathname === "/api/balance",
            });
            const popupToken = context.waitForEvent("response", {
              predicate: (response) => {
                const url = new URL(response.url());
                return url.pathname === "/api/token" && url.searchParams.get("token") === token;
              },
            });
            // Observe rejection during earlier awaits; the original promises still fail below.
            for (const pending of [popupReady, popupBalance, popupToken])
              void pending.catch(() => undefined);
            let stage = "modifier-click";
            popupLifecycle.length = 0;
            popupLifecycleActive = true;
            try {
              await link.click({ modifiers: ["ControlOrMeta"] });
              rememberPopupLifecycle("modifier-click-complete", page.url());
              stage = "popup-acquisition";
              const popup = await popupReady;
              popup.on("pageerror", (error) => errors.push(error.message));
              const contentDeadline = Date.now() + 30_000;
              stage = "popup-front";
              await popup.bringToFront();
              stage = "popup-document-ready";
              // Let native document/module startup finish before injecting locator polling.
              await popup.waitForLoadState("domcontentloaded", {
                timeout: Math.max(1, contentDeadline - Date.now()),
              });
              stage = "popup-content";
              await popup.getByTestId("activity-transaction-data").waitFor({
                timeout: Math.max(1, contentDeadline - Date.now()),
              });
              stage = "popup-responses";
              await Promise.all([popupBalance, popupToken]);
              popupLifecycleActive = false;
              return popup;
            } catch (error) {
              let timer: ReturnType<typeof setTimeout> | undefined;
              let diagnostic: unknown;
              try {
                diagnostic = await Promise.race([
                  (async () => ({
                    click: await page.evaluate(() =>
                      Reflect.get(window, "__safuOverviewNativeClick"),
                    ),
                    lifecycle: popupLifecycle.slice(),
                    pages: await Promise.all(
                      context
                        .pages()
                        .slice(0, 4)
                        .map(async (candidate) => ({
                          source: candidate === page,
                          closed: candidate.isClosed(),
                          state: await candidate.evaluate(() => ({
                            path: location.pathname.slice(0, 300),
                            readyState: document.readyState,
                            visibility: document.visibilityState,
                            focused: document.hasFocus(),
                            rootChildren:
                              document.getElementById("root")?.childElementCount ?? null,
                            moduleScripts: [
                              ...document.querySelectorAll('script[type="module"][src]'),
                            ]
                              .slice(0, 4)
                              .map((script) => {
                                const source = script.getAttribute("src");
                                return source
                                  ? new URL(source, location.href).pathname.slice(0, 300)
                                  : undefined;
                              }),
                            elements: [
                              "safe-context",
                              "activity-transaction-data",
                              "transaction-unavailable",
                              "route-invalid",
                              "cross-safe-inbox",
                            ].map((id) => {
                              const elements = document.querySelectorAll(`[data-testid="${id}"]`);
                              return {
                                id,
                                count: elements.length,
                                visible: [...elements].some((element) => {
                                  const style = getComputedStyle(element);
                                  return (
                                    element.getClientRects().length > 0 &&
                                    style.visibility !== "hidden" &&
                                    style.display !== "none"
                                  );
                                }),
                              };
                            }),
                            storage: [
                              "safu.saved-safes.v1",
                              "safu.safe-activity.v1",
                              "safu.tracked-tokens.v1",
                            ].map((key) => {
                              const value = localStorage.getItem(key);
                              return {
                                key,
                                present: value !== null,
                                characters: value?.length ?? 0,
                              };
                            }),
                          })),
                        })),
                    ),
                  }))(),
                  new Promise<{ unavailable: true }>((done) => {
                    timer = setTimeout(() => done({ unavailable: true }), 2_000);
                  }),
                ]);
              } catch {
                diagnostic = { unavailable: true };
              } finally {
                if (timer) clearTimeout(timer);
              }
              const serialized = JSON.stringify({
                stage,
                engine: engine.name(),
                browserVersion: browser.version(),
                nativeMode,
                width,
                reads: reads.slice(0, 64),
                errors: errors.slice(-8).map((value) => value.slice(0, 300)),
                diagnostic,
              });
              const bounded =
                Buffer.byteLength(serialized) <= 16_384 ? serialized : '{"unavailable":true}';
              try {
                await writeFile(
                  `${output}/popup-failure-${engine.name()}-${nativeMode}-${width}.json`,
                  bounded,
                );
                process.stderr.write(`OVERVIEW_POPUP_DIAGNOSTIC ${bounded}\n`);
              } catch {
                // Diagnostic I/O must not replace the original popup failure.
              }
              popupLifecycleActive = false;
              throw error;
            }
          }
          await page.goto(`${origin}/safes/1/${safe}`);
          await page
            .getByTestId("portfolio-usd-value")
            .filter({ hasText: nativeMode === "large" ? "$10,280.00" : "$280.00" })
            .waitFor();
          await page
            .getByText(
              nativeMode === "clock"
                ? "Partial value · asset discovery unavailable"
                : "Partial value · 1 asset not valued",
            )
            .waitFor();
          if (nativeMode !== "warning") {
            const primaryRow = page.locator(".overview-pending-row").filter({ hasText: "2 HYPER" });
            await primaryRow.waitFor();
            const hyperLogo = primaryRow.locator(
              '.asset-logo img[src="/logos/tokens/hyper-ethereum.svg"]',
            );
            await hyperLogo.waitFor();
            await page.waitForFunction(() => {
              const image = document.querySelector<HTMLImageElement>(
                '.overview-pending-row .asset-logo img[src="/logos/tokens/hyper-ethereum.svg"]',
              );
              return image?.complete === true && image.naturalWidth > 0;
            });
            assert.equal(
              await hyperLogo.getAttribute("alt"),
              "",
              "HYPER artwork is a loaded decorative image selected by exact chain and contract",
            );
            if (nativeMode === "ordering")
              await page.locator(".overview-pending-row").nth(2).waitFor();
            await primaryRow.locator("time").filter({ hasText: "2m ago" }).waitFor();
            assert.equal(await primaryRow.locator("time").getAttribute("datetime"), submittedAt);
            const metadata = await primaryRow.evaluate((element) => {
              const ids = element.getAttribute("aria-describedby")?.trim().split(/\s+/) ?? [];
              const id = ids[0];
              const target = id ? document.getElementById(id) : null;
              const meta = element.querySelector(".tx-row-meta");
              return {
                ids,
                matches: id ? document.querySelectorAll(`#${CSS.escape(id)}`).length : 0,
                outsideLink: target !== null && !element.contains(target),
                sibling:
                  target !== null &&
                  element.nextElementSibling === target &&
                  target.parentElement === element.parentElement,
                description: target?.textContent?.trim().replace(/\s+/g, " "),
                hidden: target?.hasAttribute("hidden"),
                focusable: target?.matches(
                  "a[href],button,input,select,textarea,summary,[tabindex]",
                ),
                metaText: meta?.textContent,
                dateText: meta?.querySelector("time")?.textContent,
                controls: element.querySelectorAll(
                  "a,button,input,select,textarea,summary,[tabindex]",
                ).length,
              };
            });
            assert.equal(metadata.ids.length, 1);
            const descriptionId = metadata.ids[0];
            assert.ok(descriptionId);
            assert.equal(metadata.matches, 1);
            assert.equal(metadata.outsideLink && metadata.sibling, true);
            assert.equal(metadata.hidden, false);
            assert.equal(metadata.focusable, false);
            assert.equal(metadata.controls, 0);
            assert.equal(
              metadata.description,
              "0 imported approval candidates; not verified until Review. 0 invalid and 0 unsupported source records omitted.",
            );
            assert.equal(
              metadata.metaText,
              metadata.dateText,
              "Clean-zero metadata is exactly its source date",
            );
            assert.equal(
              await page
                .locator(".overview-pending-list")
                .getByRole("link", {
                  name: /not verified until Review|source records omitted/,
                })
                .count(),
              0,
              "Source descriptions do not duplicate the preview link accessible name",
            );
            quietMetadata.push({ sourceDescriptionId: descriptionId, dateOnly: true });
            if (width <= 600) {
              const pending = await page.locator(".overview-pending-row").first().boundingBox();
              assert.ok(
                pending && pending.y + pending.height < 830,
                "Pending preview is visible above fixed navigation",
              );
            }
          }
          const assetRows = page.locator(
            '[data-testid="token-row"], [data-testid="native-asset-row"]',
          );
          assert.equal(
            await assetRows.count(),
            5,
            "Native and token holdings share the desktop limit",
          );
          assert.equal(
            await page
              .locator(
                '[data-testid="token-row"]:visible, [data-testid="native-asset-row"]:visible',
              )
              .count(),
            width <= 600 ? 3 : 5,
            "Native and tokens share the mobile limit",
          );
          assert.equal(
            await assetRows.first().getAttribute("data-testid"),
            nativeMode === "large" ? "native-asset-row" : "token-row",
          );
          assert.equal(
            await page.getByTestId("native-asset-row").count(),
            nativeMode === "large" ? 1 : 0,
            "Dust never displaces higher-value tokens; a large native holding ranks first",
          );
          assert.equal(
            await page.getByTestId("token-row").first().getAttribute("data-token"),
            tokens[6],
          );
          const unknownLogo = page
            .locator(`[data-testid="token-row"][data-token="${tokens[6]}"] .asset-logo`)
            .first();
          const unknownLogoBox = await unknownLogo.boundingBox();
          assert(
            unknownLogoBox &&
              unknownLogoBox.width === unknownLogoBox.height &&
              unknownLogoBox.width >= 16 &&
              unknownLogoBox.width <= 20,
            "Unknown assets retain a square reserved logo slot",
          );
          if (width > 360) {
            assert.equal(unknownLogoBox.width, 20, "Wider asset logo slots retain their size");
            assert.equal(unknownLogoBox.height, 20);
          }
          const assetLogoBoxes = await assetRows
            .locator(".tracked-token-name > .asset-logo:visible")
            .evaluateAll((elements) =>
              elements.map((element) => {
                const slot = element.getBoundingClientRect();
                const image = element.querySelector("img")?.getBoundingClientRect();
                return {
                  slot: { width: slot.width, height: slot.height },
                  image:
                    image && image.width > 0 && image.height > 0
                      ? { width: image.width, height: image.height }
                      : null,
                };
              }),
            );
          assert.equal(assetLogoBoxes.length, width <= 600 ? 3 : 5);
          if (nativeMode === "large" && !logoRecovery)
            assert(
              assetLogoBoxes.some((boxes) => boxes.image !== null),
              "Known native artwork exercises the reserved-slot check",
            );
          for (const boxes of assetLogoBoxes) {
            assert.deepEqual(
              boxes.slot,
              { width: unknownLogoBox.width, height: unknownLogoBox.height },
              "Known and unknown assets reserve the same logo space",
            );
            if (boxes.image)
              assert.deepEqual(boxes.image, boxes.slot, "Visible artwork fits its reserved slot");
          }
          assert.equal(
            await unknownLogo.locator("img").count(),
            0,
            "An unknown contract never inherits artwork from its symbol",
          );
          const chainLogo = page
            .getByTestId("safe-context")
            .locator('.safe-context-chain .asset-logo img[src="/logos/chains/ethereum.svg"]');
          await chainLogo.waitFor({ state: "attached" });
          if (!logoRecovery) {
            await page.waitForFunction(() => {
              const image = document.querySelector<HTMLImageElement>(
                '[data-testid="safe-context"] .safe-context-chain .asset-logo img[src="/logos/chains/ethereum.svg"]',
              );
              return image?.complete === true && image.naturalWidth > 0;
            });
            assert.equal(
              await chainLogo.getAttribute("alt"),
              "",
              "Ethereum chain artwork is loaded locally and remains decorative",
            );
          }
          await page.waitForFunction(
            () => !document.body.textContent?.includes("Importing transaction pages:"),
          );
          if (nativeMode !== "ordering") {
            const completion = page.getByTestId("activity-import-progress").filter({
              hasText:
                /^Transaction import checks finished\. Each category shows what was available\.$/,
            });
            await completion.waitFor({ state: "attached" });
            assert.equal(await completion.getAttribute("role"), "status");
            assert.equal(await completion.getAttribute("aria-hidden"), null);
            assert.equal(
              await page
                .getByRole("status")
                .filter({
                  hasText:
                    /^Transaction import checks finished\. Each category shows what was available\.$/,
                })
                .count(),
              1,
              "The routine completion remains exposed as a live status",
            );
            const completionStyle = await completion.evaluate((element) => {
              const style = getComputedStyle(element);
              const box = element.getBoundingClientRect();
              return {
                position: style.position,
                width: box.width,
                height: box.height,
                overflow: style.overflow,
                clipPath: style.clipPath,
                display: style.display,
                visibility: style.visibility,
                hidden: element.hasAttribute("hidden"),
                hiddenAncestor: element.closest('[hidden],[aria-hidden="true"]') !== null,
              };
            });
            assert.equal(completionStyle.position, "absolute");
            assert.equal(completionStyle.width, 1);
            assert.equal(completionStyle.height, 1);
            assert.equal(completionStyle.overflow, "hidden");
            assert.equal(completionStyle.clipPath, "inset(50%)");
            assert.notEqual(completionStyle.display, "none");
            assert.equal(completionStyle.visibility, "visible");
            assert.equal(completionStyle.hidden || completionStyle.hiddenAncestor, false);
            presentationChecks.push({ kind: "routine-completion-status", ...completionStyle });
          }
          if (nativeMode === "warning") {
            const warning = page.getByTestId("activity-recovery");
            await warning
              .filter({ hasText: "Storage could not be updated; download it before continuing" })
              .waitFor();
            const warningClasses = (await warning.getAttribute("class"))?.split(/\s+/) ?? [];
            assert.ok(warningClasses.includes("message"));
            assert.ok(
              !warningClasses.includes("error") && !warningClasses.includes("error-message"),
              "Snapshot recovery retains warning severity",
            );
            assert.equal(await warning.isVisible(), true);
            assert.equal(await warning.getAttribute("role"), "status");
            assert.equal(
              await warning.evaluate((element) => element.matches(".activity-import-complete")),
              false,
            );
            const download = warning.getByRole("button", { name: /download/i });
            await download.waitFor();
            const warningStyle = await warning.evaluate((element) => {
              const style = getComputedStyle(element);
              const box = element.getBoundingClientRect();
              return { clipPath: style.clipPath, width: box.width, height: box.height };
            });
            assert.equal(warningStyle.clipPath, "none");
            assert.ok(warningStyle.width > 1 && warningStyle.height > 1);
            assert.equal(await download.isVisible(), true);
            presentationChecks.push({ kind: "retained-storage-warning", ...warningStyle });
            assert(
              await warning.evaluate((element) => element.scrollHeight <= element.clientHeight),
            );
          }
          if (nativeMode === "clock") {
            const discoveryFailure = page.getByTestId("token-discovery-error");
            assert.equal(await discoveryFailure.isVisible(), true);
            assert.equal(await discoveryFailure.getAttribute("role"), "alert");
            assert.match(await discoveryFailure.innerText(), /unavailable/i);
            assert.equal(
              await discoveryFailure.evaluate((element) => getComputedStyle(element).clipPath),
              "none",
            );
            presentationChecks.push({ kind: "asset-discovery-failure", visible: true });
          }
          assert.equal(
            reads.filter((path) => path === "/api/token").length,
            8,
            "Existing eight-token read ledger",
          );
          assert.deepEqual(
            [...reads].sort(),
            [
              "/api/chains",
              "/api/safe",
              "/api/balance",
              "/api/token-discovery",
              "/api/asset-prices",
              ...tokens.map(() => "/api/token"),
              ...Array.from(
                { length: nativeMode === "ordering" ? 0 : nativeMode === "warning" ? 1 : 2 },
                () => "/api/safe-import",
              ),
            ].sort(),
            "Initial reads retain the exact account, asset and import ledger",
          );
          if (nativeMode === "review") {
            const beforeReview = [...reads];
            await openTransactionAction(page, "import-proposal-action");
            await page.getByTestId("proposal-file").setInputFiles({
              name: "review-overlap.json",
              mimeType: "application/json",
              buffer: Buffer.from(JSON.stringify(proposal)),
            });
            await page.getByTestId("import-proposal").click();
            await page.getByTestId("transaction-review").waitFor();
            await page.evaluate(() => scrollTo(0, 0));
            const picker = page.getByTestId("safe-picker-trigger");
            const name = await picker.boundingBox();
            const action = await page.getByTestId("new-transaction").boundingBox();
            const chevron = await page.locator(".safe-picker-chevron").boundingBox();
            assert(action && action.height >= 44 && action.x + action.width <= width);
            const overlaps = Boolean(
              name &&
              name.x < action.x + action.width &&
              name.x + name.width > action.x &&
              name.y < action.y + action.height &&
              name.y + name.height > action.y,
            );
            const hit = chevron
              ? await page.evaluate(
                  ({ x, y }) =>
                    document.elementFromPoint(x, y)?.closest("button")?.getAttribute("data-testid"),
                  { x: chevron.x + chevron.width / 2, y: chevron.y + chevron.height / 2 },
                )
              : null;
            const contextDensity = await page.getByTestId("safe-context").evaluate((element) => {
              const heading = element.querySelector("h2");
              const desktopName = heading?.querySelector(".safe-picker-desktop-name");
              const trigger = element.querySelector('[data-testid="new-transaction"]');
              const caption = trigger?.querySelector("span");
              return {
                fullName: desktopName?.textContent,
                nameHasBox: (desktopName?.getClientRects().length ?? 0) > 0,
                nameBox: heading?.getBoundingClientRect().toJSON() ?? null,
                lineHeight: heading
                  ? Number.parseFloat(getComputedStyle(heading).lineHeight)
                  : null,
                nameClientHeight: heading?.clientHeight ?? null,
                nameScrollHeight: heading?.scrollHeight ?? null,
                nameClientWidth: heading?.clientWidth ?? null,
                nameScrollWidth: heading?.scrollWidth ?? null,
                actionName: trigger?.getAttribute("aria-label"),
                actionTitle: trigger?.getAttribute("title"),
                captionHasBox: (caption?.getClientRects().length ?? 0) > 0,
              };
            });
            if (width === 621) {
              assert.equal(contextDensity.fullName, safeName);
              assert.equal(contextDensity.nameHasBox, true);
              assert.equal(contextDensity.actionName, "New transaction");
              assert.equal(contextDensity.actionTitle, "New transaction");
              assert.equal(contextDensity.captionHasBox, false);
              assert.ok(action && action.width >= 44 && action.width <= action.height + 1);
              assert.ok(
                contextDensity.nameBox &&
                  contextDensity.lineHeight &&
                  contextDensity.nameBox.height <= contextDensity.lineHeight * 3 + 1 &&
                  contextDensity.nameClientHeight !== null &&
                  contextDensity.nameScrollHeight !== null &&
                  contextDensity.nameScrollHeight <= contextDensity.nameClientHeight + 1 &&
                  contextDensity.nameClientWidth !== null &&
                  contextDensity.nameScrollWidth !== null &&
                  contextDensity.nameScrollWidth <= contextDensity.nameClientWidth + 1,
                `Complete account name fits the compact sidebar workspace: ${JSON.stringify(contextDensity)}`,
              );
            }
            const amount = page.getByTestId("explanation-observed-token-amount");
            assert.equal(await amount.count(), 1);
            const amountContainer = amount.locator("..");
            const exactUnits = amountContainer.locator(":scope > details");
            const exactSummary = exactUnits.locator(":scope > summary");
            const exactCode = exactUnits.locator(":scope > code");
            const exactQualifier = exactUnits.locator(":scope > small");
            const reviewURL = page.url();
            const exactReads = [...reads];
            const amountGeometry = () =>
              amount.evaluate((element) => {
                const label = element.closest(".review-transfer-quantity")?.querySelector("dt");
                const summary = element.parentElement?.querySelector("details > summary");
                if (!label || !summary)
                  throw new Error("Amount label and exact-units summary required");
                const amountRange = document.createRange();
                amountRange.selectNodeContents(element);
                const labelRange = document.createRange();
                labelRange.selectNodeContents(label);
                const amountBox = amountRange.getBoundingClientRect();
                const labelBox = labelRange.getBoundingClientRect();
                const summaryBox = summary.getBoundingClientRect();
                return {
                  amount: {
                    x: amountBox.x,
                    y: amountBox.y + scrollY,
                    width: amountBox.width,
                    height: amountBox.height,
                  },
                  label: {
                    x: labelBox.x,
                    y: labelBox.y + scrollY,
                    width: labelBox.width,
                    height: labelBox.height,
                  },
                  summary: {
                    x: summaryBox.x,
                    y: summaryBox.y + scrollY,
                    width: summaryBox.width,
                    height: summaryBox.height,
                  },
                };
              });
            assert.equal(await exactUnits.getAttribute("open"), null);
            assert.equal(await exactCode.isVisible(), false);
            const closedAmountGeometry = await amountGeometry();
            await exactSummary.focus();
            await exactSummary.press("Enter");
            assert.equal(await exactUnits.getAttribute("open"), "");
            assert.equal(await exactCode.textContent(), "2000000");
            assert.equal(await exactCode.isVisible(), true);
            assert.equal(await exactQualifier.textContent(), "Observed token symbol and decimals");
            assert.equal(await exactQualifier.isVisible(), true);
            assert.equal(
              await exactSummary.evaluate((element) => element === document.activeElement),
              true,
            );
            const openAmountGeometry = await amountGeometry();
            const geometry = { name, action, chevron, overlaps, hit, contextDensity };
            await page.screenshot({
              path: `${output}/${engine.name()}-${width}-review.png`,
              fullPage: true,
            });
            await exactSummary.press("Enter");
            assert.equal(await exactUnits.getAttribute("open"), null);
            assert.equal(await exactCode.isVisible(), false);
            assert.equal(await exactQualifier.isVisible(), false);
            assert.equal(
              await exactSummary.evaluate((element) => element === document.activeElement),
              true,
            );
            const reclosedAmountGeometry = await amountGeometry();
            for (const state of [openAmountGeometry, reclosedAmountGeometry]) {
              for (const key of ["amount", "label", "summary"] as const) {
                for (const axis of ["x", "y"] as const) {
                  if (Math.abs(state[key][axis] - closedAmountGeometry[key][axis]) > 1) {
                    exactUnitsFailures.push(
                      `${engine.name()} ${width}: ${key}.${axis} ${JSON.stringify({ closedAmountGeometry, openAmountGeometry, reclosedAmountGeometry })}`,
                    );
                  }
                }
              }
            }
            assert.equal(page.url(), reviewURL);
            assert.deepEqual(reads, exactReads, "Exact base units adds no API reads");
            assert.deepEqual(walletCalls, [], "Exact base units records no wallet calls");
            evidence.push({
              quietMetadata,
              presentationChecks,
              engine: engine.name(),
              nativeMode,
              width,
              geometry,
              exactUnitsGeometry: {
                closed: closedAmountGeometry,
                open: openAmountGeometry,
                reclosed: reclosedAmountGeometry,
              },
              reads: [...reads],
            });
            if (width <= 620) {
              assert(name && chevron);
              assert.equal(await picker.textContent(), safeName);
              if (overlaps || hit !== "safe-picker-trigger") {
                reviewFailures.push(`${engine.name()} ${width}: ${JSON.stringify(geometry)}`);
              } else {
                await page.mouse.click(
                  chevron.x + chevron.width / 2,
                  chevron.y + chevron.height / 2,
                );
                await page.getByRole("dialog").getByTitle(safe, { exact: true }).waitFor();
                await page.keyboard.press("Escape");
                assert.equal(
                  await picker.evaluate((element) => element === document.activeElement),
                  true,
                );
              }
            } else {
              assert.equal(name, null, "621px preserves the existing desktop identity treatment");
              assert.equal(chevron, null);
              const newAction = page.getByTestId("new-transaction");
              await newAction.hover();
              assert.deepEqual(
                await newAction.boundingBox(),
                action,
                "Native hover preserves header geometry",
              );
              await newAction.focus();
              assert.equal(
                await newAction.evaluate((element) => element === document.activeElement),
                true,
              );
              assert.deepEqual(
                await newAction.boundingBox(),
                action,
                "Keyboard focus preserves header geometry",
              );
              assert(action);
              assert.equal(
                await page.evaluate(
                  ({ x, y }) =>
                    document.elementFromPoint(x, y)?.closest("button")?.getAttribute("data-testid"),
                  { x: action.x + action.width / 2, y: action.y + action.height / 2 },
                ),
                "new-transaction",
              );
            }
            assert.deepEqual(
              reads,
              [...beforeReview, "/api/proposal/inspect"],
              "Review and picker add only the explicit inspection read",
            );
            assert.deepEqual(errors, []);
            assert(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            );
            await context.close();
            return;
          }
          if (width <= 620) {
            assert.equal(await page.getByTestId("safe-picker-trigger").textContent(), safeName);
            assert.equal(
              await page.locator(".safe-context-threshold").textContent(),
              nativeMode === "long" ? "Threshold 3/5" : "Threshold 1/1",
            );
            assert.equal(await page.getByTestId("safe-nonce").textContent(), "7");
            assert.equal(await page.locator(".account-navigation > :is(button,a)").count(), 5);
            const contextBox = await page.getByTestId("safe-context").boundingBox();
            const portfolioBox = await page.getByTestId("overview-portfolio").boundingBox();
            const firstAsset = await assetRows.first().boundingBox();
            const nav = await page.locator(".account-navigation").boundingBox();
            assert(contextBox && portfolioBox && firstAsset && nav);
            assert(contextBox.y + contextBox.height <= portfolioBox.y);
            const name = await page.getByTestId("safe-picker-trigger").boundingBox();
            const action = await page.getByTestId("new-transaction").boundingBox();
            assert(
              name && action && name.x + name.width <= action.x,
              "Identity and New do not overlap",
            );
            if (!["long", "warning", "ordering"].includes(nativeMode)) {
              assert(
                portfolioBox.y <= 260,
                `Portfolio starts within compact mobile budget: ${portfolioBox.y}`,
              );
              if (firstAsset.y + firstAsset.height >= nav.y)
                await page.screenshot({
                  path: `${output}/clipped-first-asset-${engine.name()}-${width}-${nativeMode}.png`,
                  fullPage: true,
                });
              assert(
                firstAsset.y + firstAsset.height < nav.y,
                `First asset clears fixed navigation: ${JSON.stringify({ firstAsset, nav })}`,
              );
            }
            await serial(
              [
                page.getByRole("button", { name: "Your Safes", exact: true }),
                page.getByTestId("new-transaction"),
                page.getByTestId("send-transaction"),
                page.getByTestId("receive-transaction"),
              ],
              async (control) => {
                await control.focus();
                const box = await control.boundingBox();
                assert(box && box.height >= 44 && box.x >= 0 && box.x + box.width <= width + 1);
                assert(
                  box.y >= 0 && box.y + box.height < nav.y,
                  "Keyboard focused control clears fixed navigation",
                );
              },
            );
            await page.getByTestId("new-transaction").focus();
            await page.keyboard.press("Enter");
            await page.getByRole("dialog").waitFor();
            await page.keyboard.press("Escape");
            assert.equal(
              await page
                .getByTestId("new-transaction")
                .evaluate((element) => element === document.activeElement),
              true,
            );
            await page.getByTestId("safe-picker-trigger").focus();
            await page.keyboard.press("Enter");
            await page.getByRole("dialog").getByTitle(safe, { exact: true }).waitFor();
            await page.keyboard.press("Escape");
            assert.equal(
              await page
                .getByTestId("safe-picker-trigger")
                .evaluate((element) => element === document.activeElement),
              true,
            );
            await page.evaluate(() => scrollTo(0, 0));
          }
          const geometry = await page.evaluate(() => ({
            viewport: innerWidth,
            width: document.documentElement.scrollWidth,
            height: document.documentElement.scrollHeight,
            bottom: document.querySelector(".overview-workspace")?.getBoundingClientRect().bottom,
            portfolioY: document.querySelector(".overview-portfolio")?.getBoundingClientRect().top,
            firstAssetBottom: document
              .querySelector('[data-testid="token-row"], [data-testid="native-asset-row"]')
              ?.getBoundingClientRect().bottom,
          }));
          assert.ok(
            geometry.width <= geometry.viewport + 1,
            `${width}: horizontal overflow ${JSON.stringify(geometry)}`,
          );
          await page.screenshot({
            path: `${output}/${engine.name()}-${width}${nativeMode === "zero" ? "" : `-${nativeMode}`}.png`,
            fullPage: true,
          });
          if (width === 1280)
            assert.ok(
              (geometry.bottom ?? Infinity) < 900,
              `Desktop overview fits viewport ${JSON.stringify(geometry)}`,
            );
          if (nativeMode === "ordering") {
            const contextLine = page.getByTestId("overview-queue-context");
            const queueContextText = await contextLine.textContent();
            assert.equal(queueContextText, "2 proposals at #7 · #8 not in imported queue.");
            const contextBox = await contextLine.boundingBox();
            assert(
              contextBox && contextBox.x >= 0 && contextBox.x + contextBox.width <= width + 1,
              `Queue context stays inside the viewport ${JSON.stringify(contextBox)}`,
            );
            const rows = page.locator(".overview-pending-row");
            assert.equal(await rows.count(), 3, "Preview keeps its three-row limit");
            const separators = await rows.evaluateAll((elements) =>
              elements.slice(1).map((element) => {
                const description = element.previousElementSibling;
                const style = getComputedStyle(element, "::before");
                return {
                  previousDescription: description?.classList.contains("sr-only") === true,
                  previousRow:
                    description?.previousElementSibling?.classList.contains(
                      "overview-pending-row",
                    ) === true,
                  width: style.borderTopWidth,
                  style: style.borderTopStyle,
                  color: style.borderTopColor,
                  painted:
                    Number.parseFloat(style.borderTopWidth) > 0 &&
                    !["none", "hidden"].includes(style.borderTopStyle) &&
                    !["transparent", "rgba(0, 0, 0, 0)"].includes(style.borderTopColor),
                };
              }),
            );
            assert.equal(separators.length, 2);
            for (const separator of separators) {
              assert.equal(separator.previousDescription && separator.previousRow, true);
              assert.equal(
                separator.painted,
                false,
                "Whitespace separates summary rows without a decorative horizontal rule",
              );
            }
            presentationChecks.push({ kind: "adjacent-rows-without-dividers", separators });
            const expectedProposals = [
              ...orderingProposals
                .slice(0, 2)
                .sort((left, right) => left.safeTxHash.localeCompare(right.safeTxHash)),
              queuedProposal,
            ];
            assert.deepEqual(
              expectedProposals.map((entry) => entry.transaction.nonce),
              ["7", "7", "9"],
              "Both current-nonce competitors and the future proposal remain active",
            );
            assert.notEqual(
              expectedProposals[0]?.safeTxHash,
              expectedProposals[1]?.safeTxHash,
              "Current-nonce competitors retain distinct canonical identities",
            );
            const expectedPaths = expectedProposals.map(
              (entry) => `/safes/1/${safe}/transactions/${entry.safeTxHash}`,
            );
            assert.deepEqual(
              await rows.evaluateAll((elements) =>
                elements.map((element) => element.getAttribute("href")),
              ),
              expectedPaths,
              "Every visible alternative keeps its exact canonical-hash route and numeric order",
            );
            assert.equal(new Set(expectedPaths).size, 3);
            assert.equal(await rows.locator("time").count(), 3, "Every row keeps its source age");
            assert.equal(
              reads.filter((path) => path === "/api/safe-import").length,
              0,
              "Retained snapshot context adds no source request",
            );
            assert.deepEqual(
              await page.evaluate(() => Reflect.get(window, "__safuOverviewWalletCalls")),
              [],
              "Passive ordering context does not request a wallet",
            );
            assert.deepEqual(walletCalls, [], "Ordering records no wallet calls across documents");
            const beforeNavigation = [...reads];
            await assertNoNamedOverviewWalletCall(page);
            const popup = await transactionPopup(rows.nth(2), third);
            await assertNoNamedOverviewWalletCall(popup);
            assert.equal(new URL(popup.url()).pathname, expectedPaths[2]);
            assert.equal(new URL(page.url()).pathname, `/safes/1/${safe}`);
            const popupReads = reads.slice(beforeNavigation.length);
            assert.deepEqual(
              [...popupReads].sort(),
              ["/api/chains", "/api/safe", "/api/balance", "/api/token"].sort(),
              "Native alternative popup retains the existing explicit-navigation read ledger",
            );
            await popup.close();
            await page.bringToFront();
            await rows.first().focus();
            await page.keyboard.press("Enter");
            await page.getByTestId("activity-transaction-data").waitFor();
            assert.equal(new URL(page.url()).pathname, expectedPaths[0]);
            assert.equal(
              reads.length,
              beforeNavigation.length + popupReads.length,
              "Keyboard navigation reuses retained observations",
            );
            assert.deepEqual(errors, []);
            evidence.push({
              quietMetadata,
              presentationChecks,
              engine: engine.name(),
              nativeMode,
              width,
              geometry,
              queueContext: queueContextText,
              initialReads: beforeNavigation,
              popupReads,
              walletCalls,
            });
            await assertNoNamedOverviewWalletCall(page);
            await context.close();
            assert.deepEqual(walletCalls, [], "Ordering remains wallet-free through context close");
            return;
          }
          if (nativeMode === "counterparty") {
            const row = page.locator(".overview-pending-row");
            const counterparty = row.getByTestId("overview-counterparty");
            const identity = counterparty.locator(".overview-counterparty-identity");
            const exactContext = counterparty.locator(".sr-only");
            const beforeContacts = [...reads];
            const shortAddress = `${safe.slice(0, 6)}…${safe.slice(-4)}`;
            await identity.filter({ hasText: shortAddress }).waitFor();
            assert((await exactContext.textContent())?.includes(`Decoded to: ${safe}`));
            assert((await exactContext.textContent())?.includes("contract behavior unverified"));
            assert.equal(await counterparty.getAttribute("title"), null);
            assert.equal(await counterparty.locator(".contact-provenance").count(), 0);
            const longName = "Research Operations and Community Grants Treasury Recipients";
            const wrong = [
              { chainId: 10, address: safe, name: "Other chain" },
              { chainId: 1, address: tokens[0], name: "Other address" },
            ];
            await page.evaluate((contacts) => {
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({ schemaVersion: "safu.contacts.v1", contacts }),
              );
              window.dispatchEvent(new StorageEvent("storage", { key: "safu.contacts.v1" }));
            }, wrong);
            assert.equal(await identity.textContent(), shortAddress);
            assert.equal(await counterparty.locator(".contact-provenance").count(), 0);
            await page.evaluate(
              (contacts) => {
                localStorage.setItem(
                  "safu.contacts.v1",
                  JSON.stringify({ schemaVersion: "safu.contacts.v1", contacts }),
                );
                window.dispatchEvent(new StorageEvent("storage", { key: "safu.contacts.v1" }));
              },
              [...wrong, { chainId: 1, address: safe, name: longName }],
            );
            await identity.filter({ hasText: longName }).waitFor();
            assert.equal(await counterparty.locator(".contact-provenance").textContent(), "Saved");
            assert((await exactContext.textContent())?.includes(`Saved contact: ${longName}`));
            const contextBox = await counterparty.boundingBox();
            assert(contextBox && contextBox.height <= 20, "Long labels retain one context line");
            assert((await row.textContent())?.includes("2 HYPER"));
            assert.deepEqual(reads, beforeContacts, "Local contact resolution adds no API work");
            await page.screenshot({
              path: `${output}/${engine.name()}-${width}-counterparty-long.png`,
              fullPage: true,
            });
            const path = `/safes/1/${safe}/transactions/${proposal.safeTxHash}`;
            assert.equal(await row.getAttribute("href"), path);
            await assertNoNamedOverviewWalletCall(page);
            const popup = await transactionPopup(row, first);
            await assertNoNamedOverviewWalletCall(popup);
            assert.equal(new URL(popup.url()).pathname, path);
            assert.equal(new URL(page.url()).pathname, `/safes/1/${safe}`);
            const popupReads = reads.slice(beforeContacts.length);
            assert.deepEqual(
              [...popupReads].sort(),
              ["/api/chains", "/api/safe", "/api/balance", "/api/token"].sort(),
              "Native popup retains the baseline account and selected-token read ledger",
            );
            assert.deepEqual(
              await popup.evaluate(() => Reflect.get(window, "__safuOverviewWalletCalls")),
              [],
              `${engine.name()}/${width}: native popup installs its zero-wallet probe`,
            );
            assert.deepEqual(walletCalls, [], "Popup records no wallet calls across documents");
            await popup.close();
            await page.bringToFront();
            await row.focus();
            await page.keyboard.press("Enter");
            await page.getByTestId("activity-transaction-data").waitFor();
            assert.equal(new URL(page.url()).pathname, path);
            assert.equal(
              reads.length,
              beforeContacts.length + popupReads.length,
              "Same-tab transaction navigation reuses existing observations",
            );
            assert.deepEqual(errors, []);
            assert.deepEqual(
              await page.evaluate(() => Reflect.get(window, "__safuOverviewWalletCalls")),
              [],
            );
            evidence.push({
              quietMetadata,
              presentationChecks,
              engine: engine.name(),
              nativeMode,
              width,
              geometry,
              contextHeight: contextBox.height,
              contactReads: 0,
              popupReads,
              reads,
              walletCalls,
            });
            await assertNoNamedOverviewWalletCall(page);
            await context.close();
            assert.deepEqual(
              walletCalls,
              [],
              "Counterparty remains wallet-free through context close",
            );
            return;
          }
          if (nativeMode === "clock") {
            // Isolate the display-age clock after the original bootstrap ledger.
            // Only this context uses the existing per-Safe automatic:false
            // preference; visible-queue-refresh separately proves default idle sync.
            const clockPreference = await page.evaluate((selectedSafe) => {
              const key = "safu.safe-activity.v1";
              const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
              if (
                !stored ||
                typeof stored !== "object" ||
                !("schemaVersion" in stored) ||
                stored.schemaVersion !== "safu.safe-activity.v7" ||
                !("entries" in stored) ||
                !Array.isArray(stored.entries) ||
                !("scopes" in stored) ||
                !Array.isArray(stored.scopes)
              )
                throw new Error("Expected completed clock-fixture bootstrap store");
              const scopes: unknown[] = stored.scopes;
              const selection = {
                matches(scope: unknown) {
                  return (
                    scope !== null &&
                    typeof scope === "object" &&
                    "chainId" in scope &&
                    scope.chainId === 1 &&
                    "safe" in scope &&
                    scope.safe === selectedSafe
                  );
                },
              };
              const prior = scopes.find((scope) => selection.matches(scope));
              const epoch =
                prior && typeof prior === "object" && "epoch" in prior ? prior.epoch : "legacy";
              if (typeof epoch !== "string") throw new Error("Expected clock scope epoch");
              const preference = { chainId: 1, safe: selectedSafe, epoch, automatic: false };
              const next = {
                ...stored,
                scopes: [...scopes.filter((scope) => !selection.matches(scope)), preference],
              };
              localStorage.setItem(key, JSON.stringify(next));
              window.dispatchEvent(new StorageEvent("storage", { key }));
              return {
                automatic: preference.automatic,
                preservedPages: JSON.stringify(next.entries) === JSON.stringify(stored.entries),
              };
            }, safe);
            assert.deepEqual(clockPreference, { automatic: false, preservedPages: true });
            await page.evaluate(
              () =>
                new Promise<void>((done) =>
                  requestAnimationFrame(() => requestAnimationFrame(() => done())),
                ),
            );
            const beforeAgeTick = reads.length;
            await page.clock.fastForward(60_000);
            await page
              .locator(".overview-pending-row time")
              .filter({ hasText: "3m ago" })
              .waitFor();
            assert.equal(reads.length, beforeAgeTick, "Age ticks do not request data");
            await page.evaluate(() => {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value: "hidden",
              });
              document.dispatchEvent(new Event("visibilitychange"));
            });
            await page.clock.fastForward(120_000);
            assert.equal(await page.locator(".overview-pending-row time").textContent(), "3m ago");
            assert.equal(reads.length, beforeAgeTick, "Hidden age clock does not request data");
            const foregroundBalance = page.waitForResponse(
              (response) =>
                new URL(response.url()).pathname === "/api/balance" && response.status() === 200,
            );
            const foregroundTokens = tokens.map((token) =>
              page.waitForResponse((response) => {
                const url = new URL(response.url());
                return url.pathname === "/api/token" && url.searchParams.get("token") === token;
              }),
            );
            const foregroundPrices = page.waitForResponse(
              (response) => new URL(response.url()).pathname === "/api/asset-prices",
            );
            await page.evaluate(() => {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value: "visible",
              });
              document.dispatchEvent(new Event("visibilitychange"));
            });
            await Promise.all([foregroundBalance, ...foregroundTokens, foregroundPrices]);
            await page
              .locator(".overview-pending-row time")
              .filter({ hasText: "5m ago" })
              .waitFor();
            const foregroundReads = reads.slice(beforeAgeTick);
            assert.ok(
              foregroundReads.every((path) =>
                ["/api/balance", "/api/token", "/api/asset-prices"].includes(path),
              ),
              "Foreground refresh stays within existing asset reads; no proposal or decoding lookup",
            );
            evidence.push({
              quietMetadata,
              presentationChecks,
              engine: engine.name(),
              scenario: "source-clock",
              ageTickReads: 0,
              hiddenReads: 0,
              foregroundReads,
            });
            const beforeUnknownReads = [...reads];
            const beforeUnknownStore = await page.evaluate(() =>
              localStorage.getItem("safu.safe-activity.v1"),
            );
            assert.ok(beforeUnknownStore);
            const stored: unknown = JSON.parse(beforeUnknownStore);
            assert.ok(
              stored &&
                typeof stored === "object" &&
                "schemaVersion" in stored &&
                stored.schemaVersion === "safu.safe-activity.v7" &&
                "entries" in stored &&
                Array.isArray(stored.entries),
            );
            const loaded = loadSafeActivity({
              getItem: () => beforeUnknownStore,
              setItem: () => {
                throw new Error("Read-only fixture validation must not write");
              },
            });
            assert.equal(loaded.warning, undefined);
            assert.equal(
              loaded.scopes?.find((scope) => scope.chainId === 1 && scope.safe === safe)?.automatic,
              false,
            );
            let changedRows = 0;
            const storedEntries: unknown[] = stored.entries;
            const entries = storedEntries.map((entry) => safeActivityEntrySchema.parse(entry));
            const next = {
              ...stored,
              entries: entries.map((entry) =>
                safeActivityEntrySchema.parse({
                  ...entry,
                  page: {
                    ...entry.page,
                    rows: entry.page.rows.map((row) => {
                      if (
                        entry.page.chainId !== 1 ||
                        entry.page.safe !== safe ||
                        entry.page.kind !== "pending" ||
                        row.proposal.safeTxHash !== proposal.safeTxHash
                      )
                        return row;
                      assert.equal(row.source.submissionDate, submittedAt);
                      changedRows += 1;
                      return { ...row, source: { ...row.source, submissionDate: null } };
                    }),
                  },
                }),
              ),
            };
            assert.ok(changedRows > 0, "Exact seeded source observation must be present");
            assert.deepEqual(
              next.entries.map((entry, index) => ({
                ...entry,
                page: {
                  ...entry.page,
                  rows: entry.page.rows.map((row, rowIndex) => ({
                    ...row,
                    source: {
                      ...row.source,
                      submissionDate: entries[index]?.page.rows[rowIndex]?.source.submissionDate,
                    },
                  })),
                },
              })),
              entries,
              "Only source submission dates change; canonical fields/candidates/provenance stay exact",
            );
            const nextRaw = JSON.stringify(next);
            assert.equal(
              loadSafeActivity({
                getItem: () => nextRaw,
                setItem: () => {
                  throw new Error("Read-only fixture validation must not write");
                },
              }).warning,
              undefined,
            );
            await page.evaluate((raw) => {
              const key = "safu.safe-activity.v1";
              localStorage.setItem(key, raw);
              window.dispatchEvent(new StorageEvent("storage", { key }));
            }, nextRaw);
            await page.waitForFunction((hash) => {
              const row = [...document.querySelectorAll(".overview-pending-row")].find((element) =>
                element.getAttribute("href")?.endsWith(hash),
              );
              return row !== undefined && row.querySelector(".tx-row-meta") === null;
            }, proposal.safeTxHash);
            const unknownRow = page.locator(".overview-pending-row");
            assert.equal(await unknownRow.count(), 1);
            assert.equal(
              await unknownRow.getAttribute("href"),
              `/safes/1/${safe}/transactions/${proposal.safeTxHash}`,
            );
            assert.equal(await unknownRow.locator("time, .tx-row-meta").count(), 0);
            const unknownDescriptionId = await unknownRow.getAttribute("aria-describedby");
            assert.equal(unknownDescriptionId, quietMetadata[0]?.sourceDescriptionId);
            const unknownDescription = page.locator(`[id="${unknownDescriptionId}"]`);
            assert.equal(await unknownDescription.count(), 1);
            assert.equal(
              await unknownDescription.textContent(),
              "0 imported approval candidates; not verified until Review. 0 invalid and 0 unsupported source records omitted.",
            );
            assert.equal(
              await unknownRow.evaluate(
                (element) =>
                  element.nextElementSibling?.id === element.getAttribute("aria-describedby"),
              ),
              true,
            );
            await unknownRow.focus();
            assert.equal(
              await unknownRow.evaluate(
                (element) =>
                  element === document.activeElement && element.matches(":focus-visible"),
              ),
              true,
            );
            const unknownBox = await unknownRow.boundingBox();
            assert.ok(
              unknownBox &&
                unknownBox.height >= 44 &&
                unknownBox.x >= 0 &&
                unknownBox.x + unknownBox.width <= width + 1,
            );
            assert.equal(
              await page
                .getByRole("link", { name: /not verified until Review|source records omitted/ })
                .count(),
              0,
            );
            assert.deepEqual(
              reads,
              beforeUnknownReads,
              "A retained source-date edit adds no API reads",
            );
            assert.deepEqual(walletCalls, []);
            assert.equal(
              await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
              nextRaw,
            );
            assert.deepEqual(errors, []);
            await page.screenshot({
              path: `${output}/${engine.name()}-390-quiet-unknown-date.png`,
              fullPage: true,
            });
            evidence.push({
              engine: engine.name(),
              scenario: "quiet-unknown-source-date",
              presentationChecks,
              width,
              changedSourceObservations: changedRows,
              sourceDescriptionId: unknownDescriptionId,
              metaRows: 0,
              canonicalFieldsPreserved: true,
              additionalReads: 0,
              walletCalls,
              geometry: unknownBox,
            });
            await context.close();
            return;
          }
          if (nativeMode === "zero") {
            const primaryRow = page.locator(".overview-pending-row").first();
            const queueLink = page.getByTestId("overview-open-transactions");
            const beforeInteractionReads = [...reads];
            const beforeInteractionStore = await page.evaluate(() =>
              localStorage.getItem("safu.safe-activity.v1"),
            );
            const rowAppearance = () =>
              primaryRow.evaluate((element) => {
                const style = getComputedStyle(element);
                const box = element.getBoundingClientRect();
                return {
                  background: style.backgroundColor,
                  stroke: style.boxShadow,
                  radius: style.borderRadius,
                  outlineWidth: style.outlineWidth,
                  outlineStyle: style.outlineStyle,
                  outlineColor: style.outlineColor,
                  hover: element.matches(":hover"),
                  focusVisible:
                    element === document.activeElement && element.matches(":focus-visible"),
                  width: box.width,
                  height: box.height,
                };
              });
            await queueLink.focus();
            await page.mouse.move(0, 0);
            const neutral = await rowAppearance();
            assert.equal(neutral.hover || neutral.focusVisible, false);
            assert.ok(neutral.width >= 44 && neutral.height >= 44);
            assert.equal(neutral.radius, "4px");
            await primaryRow.hover();
            const hovered = await rowAppearance();
            assert.equal(hovered.hover, true);
            assert.equal(hovered.focusVisible, false);
            assert.equal(
              hovered.background,
              neutral.background,
              "Pointer feedback does not fill the row",
            );
            assert.notEqual(
              hovered.stroke,
              neutral.stroke,
              "Pointer feedback exposes an inset border",
            );
            assert.match(hovered.stroke, /inset/);
            assert.equal(hovered.width, neutral.width);
            assert.equal(hovered.height, neutral.height);
            await page.mouse.move(0, 0);
            await queueLink.focus();
            // macOS WebKit includes links in native traversal with Option+Tab.
            await page.keyboard.press(engine === webkit ? "Alt+Shift+Tab" : "Shift+Tab");
            const rowFocusState = await rowAppearance();
            assert.equal(
              rowFocusState.focusVisible,
              true,
              "Pending cards expose native keyboard focus",
            );
            assert.equal(rowFocusState.hover, false);
            assert.equal(
              rowFocusState.background,
              neutral.background,
              "Keyboard feedback does not fill the row",
            );
            assert.notEqual(rowFocusState.stroke, neutral.stroke);
            assert.match(rowFocusState.stroke, /inset/);
            assert.equal(rowFocusState.outlineWidth, "2px");
            assert.equal(rowFocusState.outlineStyle, "solid");
            assert.notEqual(rowFocusState.outlineColor, "rgba(0, 0, 0, 0)");
            assert.equal(rowFocusState.width, neutral.width);
            assert.equal(rowFocusState.height, neutral.height);
            assert.deepEqual(
              reads,
              beforeInteractionReads,
              "Preview interaction adds no API reads",
            );
            assert.equal(
              await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
              beforeInteractionStore,
              "Preview interaction preserves retained source bytes",
            );
            assert.deepEqual(walletCalls, []);
            presentationChecks.push({
              kind: "preview-pointer-keyboard",
              neutral,
              hovered,
              focused: rowFocusState,
            });
          }
          assert.equal(
            await page.getByTestId("add-token-address").isVisible(),
            false,
            "Overview hides the tracking control whose form belongs to Assets",
          );
          const allAssets = page.getByRole("link", { name: "View all assets", exact: true });
          assert.equal(await allAssets.count(), 1, "Overview has one full-assets destination");
          assert.equal(await allAssets.getAttribute("href"), `/safes/1/${safe}/assets`);
          await allAssets.focus();
          // Native focus does not wait for the resulting scroll/layout to settle.
          try {
            await page.waitForFunction(
              (mobile) => {
                const target = document.querySelector(".overview-all-assets a");
                if (!(target instanceof HTMLAnchorElement) || target !== document.activeElement)
                  return false;
                const rect = target.getBoundingClientRect();
                return (
                  target.isConnected &&
                  rect.width > 0 &&
                  rect.height > 0 &&
                  (!mobile || rect.bottom < 830)
                );
              },
              width <= 600,
              { polling: "raf", timeout: 2_000 },
            );
          } catch (failure) {
            const state = await page.evaluate(() => {
              const target = document.querySelector(".overview-all-assets a");
              const active = document.activeElement;
              return {
                connected: target?.isConnected ?? false,
                focused: target === active,
                rect: target?.getBoundingClientRect().toJSON() ?? null,
                active: active ? { tag: active.tagName, id: active.id.slice(0, 80) } : null,
                viewport: { width: innerWidth, height: innerHeight },
                scroll: { x: scrollX, y: scrollY, root: document.scrollingElement?.scrollTop },
                nav: document
                  .querySelector(".account-navigation")
                  ?.getBoundingClientRect()
                  .toJSON(),
              };
            });
            throw new Error(
              `Asset action focus readiness: ${JSON.stringify({
                engine: engine.name(),
                nativeMode,
                width,
                state,
              })}`,
              { cause: failure },
            );
          }
          const focused = await page.getByRole("link", { name: "View all assets" }).boundingBox();
          assert.ok(
            focused && (width > 600 || focused.y + focused.height < 830),
            `Focused asset navigation clears fixed navigation ${width}: ${JSON.stringify(focused)}`,
          );
          const overviewAssetNavigation = await allAssets.evaluate((element) => {
            const holdings = element.closest(".overview-holdings");
            const header = holdings?.querySelector(".tracked-token-heading");
            const table = holdings?.querySelector("table");
            return {
              nativeTag: element.tagName,
              inHeading: header?.contains(element) ?? false,
              heading: header?.querySelector("h2")?.textContent ?? null,
              focused: element === document.activeElement,
              bounds: element.getBoundingClientRect().toJSON(),
              tableTop: table?.getBoundingClientRect().top ?? null,
              viewport: innerWidth,
            };
          });
          assert.equal(overviewAssetNavigation.nativeTag, "A");
          assert.equal(overviewAssetNavigation.inHeading, true);
          assert.equal(overviewAssetNavigation.heading, "Top assets");
          assert.equal(overviewAssetNavigation.focused, true);
          assert.ok(
            overviewAssetNavigation.bounds.height >= 44 &&
              overviewAssetNavigation.bounds.width > 0 &&
              overviewAssetNavigation.bounds.left >= 0 &&
              overviewAssetNavigation.bounds.right <= overviewAssetNavigation.viewport + 1 &&
              overviewAssetNavigation.tableTop !== null &&
              overviewAssetNavigation.bounds.bottom <= overviewAssetNavigation.tableTop,
            `Full-assets navigation is a visible header target before holdings: ${JSON.stringify(overviewAssetNavigation)}`,
          );
          const portfolioBeforeAssets = {
            value: (await page.getByTestId("portfolio-usd-value").textContent())?.trim(),
            label: (
              await page.getByTestId("overview-portfolio").locator(".eyebrow").textContent()
            )?.trim(),
            note: (await page.locator(".overview-portfolio-note").textContent())?.trim(),
          };
          assert.ok(
            portfolioBeforeAssets.value &&
              portfolioBeforeAssets.label &&
              portfolioBeforeAssets.note,
          );
          const before = reads.filter((path) => path === "/api/token").length;
          const pricesBeforeNavigation = reads.filter(
            (path) => path === "/api/asset-prices",
          ).length;
          await page.keyboard.press("Enter");
          await page.waitForURL(/\/assets$/);
          await page.waitForFunction(() => document.activeElement?.id === "tracked-token-heading");
          const assetsSummary = page.getByTestId("assets-portfolio");
          await assetsSummary.waitFor();
          assert.equal(
            (await assetsSummary.getByTestId("portfolio-usd-value").textContent())?.trim(),
            portfolioBeforeAssets.value,
          );
          assert.equal(
            (await assetsSummary.locator(".eyebrow").textContent())?.trim(),
            portfolioBeforeAssets.label,
          );
          assert.equal(
            (await assetsSummary.locator(".overview-portfolio-note").textContent())?.trim(),
            portfolioBeforeAssets.note,
          );
          assert.equal(await assetsSummary.getAttribute("aria-busy"), "false");
          assert.equal(await assetsSummary.getByTestId("send-transaction").count(), 0);
          assert.equal(await assetsSummary.getByTestId("receive-transaction").count(), 0);
          const assetsValueContext = await assetsSummary.evaluate((element) => ({
            bounds: element.getBoundingClientRect().toJSON(),
            balancesTop:
              document.querySelector('[data-testid="tracked-tokens"]')?.getBoundingClientRect()
                .top ?? null,
            viewport: innerWidth,
          }));
          assert.ok(
            assetsValueContext.bounds.width > 0 &&
              assetsValueContext.bounds.height > 0 &&
              assetsValueContext.bounds.left >= 0 &&
              assetsValueContext.bounds.right <= assetsValueContext.viewport + 1 &&
              assetsValueContext.balancesTop !== null &&
              assetsValueContext.bounds.bottom <= assetsValueContext.balancesTop,
            `Observed value and coverage precede full balances within the viewport: ${JSON.stringify(assetsValueContext)}`,
          );
          assert.equal(
            await page.evaluate(
              () =>
                document.activeElement?.id === "tracked-token-heading" ||
                document.activeElement?.getAttribute("data-testid") === "account-assets-nav",
            ),
            true,
            `Assets navigation focuses its destination, not ${await page.evaluate(() => document.activeElement?.tagName)}`,
          );
          assert.equal(
            await page.getByTestId("add-token-address").isVisible(),
            true,
            "Assets keeps the tracking control available",
          );
          assert.equal(await page.getByTestId("token-row").count(), 8);
          await page.getByTestId("asset-details").first().click();
          await page.getByTestId("native-exact-balance").waitFor();
          await page.getByTestId("asset-details").first().click();
          assert.equal(
            reads.filter((path) => path === "/api/token").length,
            before,
            "Navigation reuses observations",
          );
          await page.getByRole("link", { name: "Overview", exact: true }).click();
          assert.equal(
            reads.filter((path) => path === "/api/asset-prices").length,
            pricesBeforeNavigation,
            "Navigation preserves the source and quote owner",
          );
          await page.getByTestId("receive-transaction").click();
          await page.getByRole("dialog").waitFor();
          assert.equal(await page.getByTestId("receive-address").textContent(), safe);
          await page.keyboard.press("Escape");
          assert.equal(
            await page
              .getByTestId("receive-transaction")
              .evaluate((element) => element === document.activeElement),
            true,
          );
          if (nativeMode !== "warning") {
            await page.locator(".overview-pending-row").click();
            await page.waitForURL(new RegExp(proposal.safeTxHash));
          }
          if (logoRecovery) {
            const failedLogo = page
              .getByTestId("safe-context")
              .locator('.safe-context-chain .asset-logo img[src="/logos/chains/ethereum.svg"]');
            await failedLogo.waitFor({ state: "attached" });
            await page.waitForFunction(() => {
              const image = document.querySelector<HTMLImageElement>(
                '[data-testid="safe-context"] .safe-context-chain .asset-logo img',
              );
              return image !== null && getComputedStyle(image).display === "none";
            });
            await failedLogo.evaluate((image) => Reflect.set(window, "__safuFailedLogo", image));
            const beforeLogoSwitch = reads.length;
            failEthereumLogo = false;
            let primaryFailure: unknown;
            let logoSafeAbort: Promise<{ request: Request } | { failure: unknown }> | undefined;
            try {
              await page.getByTestId("account-switcher").click();
              const logoSafeRequest = page.waitForRequest((request) => {
                const url = new URL(request.url());
                return url.pathname === "/api/safe" && url.searchParams.get("chainId") === "8453";
              });
              const [heldSafeRequest] = await Promise.all([
                logoSafeRequest,
                page.locator('[data-testid="safe-picker-option"][data-chain-id="8453"]').click(),
              ]);
              await boundedWait(logoSafeRouteStarted, "Base Safe route did not enter within 8s");
              logoSafeAbort = page
                .waitForEvent("requestfailed", {
                  predicate: (request) => request === heldSafeRequest,
                  timeout: 8_000,
                })
                .then(
                  (request) => ({ request }),
                  (failure: unknown) => ({ failure }),
                );
              const recoveredLogo = page
                .getByTestId("safe-context")
                .locator('.safe-context-chain .asset-logo img[src="/logos/chains/base.svg"]');
              await recoveredLogo.waitFor();
              await page.waitForFunction(() => {
                const image = document.querySelector<HTMLImageElement>(
                  '[data-testid="safe-context"] .safe-context-chain .asset-logo img[src="/logos/chains/base.svg"]',
                );
                return image?.complete === true && image.naturalWidth > 0;
              });
              assert.equal(
                await recoveredLogo.evaluate(
                  (image) =>
                    image instanceof HTMLImageElement &&
                    image.complete &&
                    image.naturalWidth > 0 &&
                    getComputedStyle(image).display !== "none" &&
                    Reflect.get(window, "__safuFailedLogo") !== image,
                ),
                true,
                "A failed old identity cannot hide the next known logo",
              );
              assert.deepEqual(
                reads.slice(beforeLogoSwitch),
                ["/api/safe"],
                "Logo recovery observes only the already-required selected-Safe read",
              );
              assert.deepEqual(walletCalls, [], "Logo recovery never requests a wallet");
            } catch (failure) {
              primaryFailure = failure;
            } finally {
              releaseLogoSafe();
              if (logoSafeAbort) {
                try {
                  const settlement = await logoSafeAbort;
                  const cleanupFailure =
                    "failure" in settlement
                      ? settlement.failure
                      : settlement.request.failure() === null
                        ? new Error("Held Base Safe request did not report an abort")
                        : undefined;
                  if (primaryFailure === undefined && cleanupFailure !== undefined)
                    primaryFailure = cleanupFailure;
                } catch (cleanupFailure) {
                  if (primaryFailure === undefined) primaryFailure = cleanupFailure;
                }
              }
            }
            if (primaryFailure !== undefined) throw primaryFailure;
          }
          assert.deepEqual(errors, []);
          evidence.push({
            quietMetadata,
            presentationChecks,
            engine: engine.name(),
            nativeMode,
            width,
            geometry,
            overviewAssetNavigation,
            portfolioBeforeAssets,
            assetsValueContext,
            tokenReads: before,
            reads,
          });
          await context.close();
        });
      }
    });
  });
  assert.equal(browsers.size, 2, "Overview fixture owns one browser per engine");
  await writeFile(resolve(output, "results.json"), JSON.stringify(evidence, null, 2) + "\n");
  assert.deepEqual(
    reviewFailures,
    [],
    "Review identity and New reserve disjoint hit targets at every width",
  );
  assert.deepEqual(
    exactUnitsFailures,
    [],
    "Review amount, label and summary stay anchored when exact units opens and recloses",
  );
  console.log(
    JSON.stringify({ report: resolve(output, "results.json"), records: evidence.length }),
  );
} catch (failure) {
  fixtureFailed = true;
  fixtureFailure = failure;
}
const cleanupResults = await Promise.allSettled(
  [...browsers.values()].map(async (browser) => browser.close()),
);
const cleanupFailures = cleanupResults.flatMap((result) =>
  result.status === "rejected" ? [result.reason] : [],
);
try {
  server.close();
} catch (failure) {
  cleanupFailures.push(failure);
}
if (fixtureFailed) {
  if (cleanupFailures.length > 0)
    throw new AggregateError(
      [fixtureFailure, ...cleanupFailures],
      "Overview fixture and owned cleanup failed",
    );
  throw fixtureFailure;
}
if (cleanupFailures.length > 0)
  throw new AggregateError(cleanupFailures, "Overview owned cleanup failed");
