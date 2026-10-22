import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Route } from "playwright";
import {
  contractAbiEvidenceSchema,
  createProposal,
  normalizeContractAbi,
  parseProposal,
} from "@safu/core";
import {
  ERC1167_RUNTIME_PREFIX,
  ERC1167_RUNTIME_SUFFIX,
  erc1167ImplementationAbiEvidenceSchema,
} from "@safu/core/implementation-abi";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { encodeFunctionData, keccak256, parseAbi, zeroAddress, type Hex } from "viem";

// Built-app fixture with synthetic same-origin APIs. It proves UI request, cache and
// context behavior; it does not claim public-chain execution or source availability.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_CLONE_AUTO_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_CLONE_AUTO_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_CLONE_AUTO_REPORT to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });

const safe = "0x1111111111111111111111111111111111111111";
const owner = "0x2222222222222222222222222222222222222222";
const target = "0x3333333333333333333333333333333333333333";
const implementation = "0x4444444444444444444444444444444444444444";
const token = "0x5555555555555555555555555555555555555555";
const claimAbi = parseAbi(["function claimRewards(address recipient,address token,bytes data)"]);
const data = encodeFunctionData({
  abi: claimAbi,
  functionName: "claimRewards",
  args: [owner, token, "0x12345678"],
});
assert.equal(data.slice(0, 10), "0x5d0b5205");
const proposal = createProposal({
  chainId: 1,
  safe,
  transaction: {
    to: target,
    value: "0",
    data,
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const pending = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  chainId: 1,
  safe,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: "2026-10-17T00:00:00Z",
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
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v3",
  generation: "11111111-1111-4111-8111-111111111111",
  pages: [pending],
  scopes: [
    {
      chainId: 1,
      safe,
      epoch: "22222222-2222-4222-8222-222222222222",
      automatic: false,
    },
  ],
});
const bookmarks = JSON.stringify({
  schemaVersion: "safu.saved-safes.v1",
  safes: [{ chainId: 1, safe, name: "Clone fixture" }],
});
const blockHash: Hex = `0x${"ab".repeat(32)}`;
const implementationRuntime: Hex = "0x60006000";
const implementationAbi = contractAbiEvidenceSchema.parse({
  schemaVersion: "safu.contract-abi.v1",
  chainId: 1,
  address: implementation,
  blockNumber: "123",
  blockHash,
  runtimeCodeHash: keccak256(implementationRuntime),
  ...normalizeContractAbi(claimAbi),
  source: {
    provider: "sourcify",
    matchId: "1",
    runtimeMatch: "exact_match",
    retrievedAt: "2026-10-17T00:00:00Z",
  },
});
const targetRuntimeCode: Hex = `${ERC1167_RUNTIME_PREFIX}${implementation.slice(2)}${ERC1167_RUNTIME_SUFFIX}`;
const cloneEvidence = erc1167ImplementationAbiEvidenceSchema.parse({
  schemaVersion: "safu.erc1167-implementation-abi.v1",
  chainId: 1,
  target,
  targetRuntimeCode,
  targetRuntimeCodeHash: keccak256(targetRuntimeCode),
  blockNumber: "123",
  blockHash,
  implementation,
  dispatch: "erc1167-canonical",
  implementationAbi,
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
            {
              ".js": "text/javascript",
              ".css": "text/css",
              ".svg": "image/svg+xml",
              ".woff2": "font/woff2",
            } as Record<string, string>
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

try {
  await serial(
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const,
    async ([engine, launcher]) => {
      const browser = await launcher.launch();
      try {
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
        let ledger: { method: string; path: string }[] = [];
        const reviewRefreshReads: string[] = [];
        let recoveryMode = false;
        let implementationAttempts = 0;
        let walletRequests = 0;
        await context.addInitScript(
          ({ activity: source, bookmarks: saved }) => {
            localStorage.setItem("safu.safe-activity.v1", source);
            localStorage.setItem("safu.saved-safes.v1", saved);
            Reflect.set(window, "ethereum", {
              on() {},
              removeListener() {},
              request() {
                const bridge: unknown = Reflect.get(window, "__cloneWalletRequest");
                if (typeof bridge !== "function") throw new Error("Missing wallet request ledger");
                return bridge();
              },
            });
          },
          { activity, bookmarks },
        );
        await context.exposeFunction("__cloneWalletRequest", () => {
          walletRequests++;
          throw new Error("No wallet operation is authorized in this fixture");
        });
        const routeSynthetic = async (route: Route) => {
          const request = route.request();
          const url = new URL(request.url());
          assert.equal(url.origin, origin, "No external request is allowed");
          if (!url.pathname.startsWith("/api/")) return route.continue();
          if (url.pathname.startsWith("/api/safe-import/transactions/")) {
            const observation = unavailablePendingReviewFixture(request, [proposal]);
            reviewRefreshReads.push(url.pathname);
            assert.ok(reviewRefreshReads.length <= 1, "Bounded explicit Review source reads");
            return route.fulfill({ json: observation });
          }
          ledger.push({ method: request.method(), path: url.pathname + url.search });
          if (url.pathname === "/api/chains")
            return route.fulfill({
              headers: { "X-Safu-Background-Imports": "1" },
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
                chainId: 1,
                safe,
                version: "1.5.0",
                blockNumber: "123",
                nonce: "7",
                owners: [owner],
                threshold: 1,
              },
            });
          if (url.pathname === "/api/balance")
            return route.fulfill({
              json: { chainId: 1, safe, blockNumber: "123", balance: "0" },
            });
          if (url.pathname === "/api/token-discovery")
            return route.fulfill({
              json: {
                chainId: 1,
                safe,
                source: "alchemy-token-api",
                retrievedAt: "2026-10-17T00:00:00Z",
                candidates: [],
                nextPageKey: null,
                examined: 0,
                skipped: {
                  zeroBalance: 0,
                  failedBalance: 0,
                  invalidEntry: 0,
                  duplicate: 0,
                },
                labelsIncomplete: false,
              },
            });
          if (url.pathname === "/api/contract-abi") {
            assert.equal(url.searchParams.get("chainId"), "1");
            assert.equal(url.searchParams.get("address"), target);
            if (!url.searchParams.has("mode"))
              return route.fulfill({
                status: 404,
                json: {
                  error: {
                    code: recoveryMode ? "contract_abi_not_found" : "contract_abi_unavailable",
                    message:
                      "Contract ABI lookup is unavailable. The original transaction is still available.",
                  },
                },
              });
            assert.equal(url.searchParams.get("mode"), "implementation");
            if (recoveryMode && ++implementationAttempts === 1)
              return route.fulfill({
                status: 429,
                json: { error: { code: "busy", message: "Service is busy; try again shortly." } },
              });
            return route.fulfill({ json: cloneEvidence });
          }
          if (recoveryMode && url.pathname === "/api/function-signatures") {
            assert.equal(url.searchParams.get("selector"), "0x5d0b5205");
            return route.fulfill({
              status: 502,
              json: {
                error: {
                  code: "signature_lookup_unavailable",
                  message:
                    "Function lookup is unavailable. You can still review the original transaction.",
                },
              },
            });
          }
          if (url.pathname === "/api/proposal/inspect") {
            const input = parseProposal(request.postDataJSON());
            assert.equal(input.safeTxHash, proposal.safeTxHash);
            return route.fulfill({
              json: {
                chainId: 1,
                safe,
                version: "1.5.0",
                blockNumber: "124",
                nonce: "7",
                owners: [owner],
                threshold: 1,
                contractHash: proposal.safeTxHash,
                nonceMatches: true,
              },
            });
          }
          if (url.pathname === "/api/import-jobs")
            return route.fulfill({
              status: 503,
              json: { error: { code: "unavailable", message: "Fixture has no retained job" } },
            });
          throw new Error(`Unexpected request ${request.method()} ${url.pathname}${url.search}`);
        };
        await context.route("**/*", routeSynthetic);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.push(`${engine}: ${error.message}`));
        await page.goto(`${origin}/safes/1/${safe}`);
        const overviewRow = page.getByRole("link", { name: /#7 Next/ });
        await overviewRow.getByText("claimRewards", { exact: true }).waitFor();
        assert.equal(
          ledger.filter(({ path }) => path.startsWith("/api/contract-abi")).length,
          2,
          "Overview starts the bounded source lookup chain",
        );
        await page.getByTestId("overview-open-transactions").click();
        const row = page.locator(
          `[data-testid="safe-activity-row"][data-proposal-hash="${proposal.safeTxHash}"]`,
        );
        try {
          await row.waitFor();
        } catch (failure) {
          console.error(
            JSON.stringify({
              engine,
              ledger,
              reviewRefreshReads,
              url: page.url(),
              body: (await page.locator("body").innerText()).slice(0, 2000),
            }),
          );
          throw failure;
        }
        await row.getByText("claimRewards", { exact: true }).waitFor();
        assert.match(await row.innerText(), /claimRewards\(address,address,bytes\)/);
        assert.deepEqual(
          ledger.filter(({ path }) => path.startsWith("/api/contract-abi")),
          [
            {
              method: "GET",
              path: `/api/contract-abi?chainId=1&address=${target}`,
            },
            {
              method: "GET",
              path: `/api/contract-abi?chainId=1&address=${target}&mode=implementation`,
            },
          ],
        );
        assert.equal(
          ledger.some(({ path }) => path.startsWith("/api/function-signatures")),
          false,
        );
        await row.getByTestId("toggle-activity-details").click();
        const details = row.getByTestId("activity-calldata-details");
        const primaryArguments = details.locator(
          ".safe-activity-meaning > .transaction-intent-actions > .intent-arguments",
        );
        const primaryLabels = [
          "recipient Argument 1 · address",
          "token Argument 2 · address",
          "data Argument 3 · bytes",
        ];
        assert.deepEqual(
          (await primaryArguments.locator(":scope > div > dt").allInnerTexts()).map((label) =>
            label.trim().replace(/\s+/g, " "),
          ),
          primaryLabels,
          "Primary Queue arguments retain ABI names, canonical positions and types",
        );
        const beforeArgumentInteractions = ledger.length;
        await details.locator(".intent-evidence > summary").click();
        await details.getByTestId("intent-implementation-provenance").waitFor();
        const queueAddresses = details.locator("details.decoded-argument-address");
        assert.equal(await queueAddresses.count(), 2);
        await [0, 1].reduce<Promise<void>>(async (previous, argumentIndex) => {
          await previous;
          const disclosure = queueAddresses.nth(argumentIndex);
          assert.equal(await disclosure.getAttribute("open"), null);
          const name = argumentIndex === 0 ? "recipient" : "token";
          const expectedAddress = argumentIndex === 0 ? owner : token;
          const summary = disclosure.locator(":scope > summary");
          assert.equal(
            await summary.getAttribute("aria-label"),
            `Show full address for ${expectedAddress}. ${name}, argument ${argumentIndex + 1} (address)`,
          );
          assert.equal(
            await disclosure.locator("pre.decoded-argument-value").getAttribute("aria-label"),
            `${name}, argument ${argumentIndex + 1} (address). Select exact value to copy.`,
          );
          await summary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await disclosure.getAttribute("open"), "");
        }, Promise.resolve());
        assert.deepEqual(
          await queueAddresses.locator("pre.decoded-argument-value").allTextContents(),
          [owner, token],
          "Queue evidence keeps both exact decoded addresses available",
        );
        const detailText = await details.innerText();
        for (const expected of [
          "Implementation ABI candidate",
          "Canonical ERC-1167 runtime observed at this block",
          owner,
          token,
          "0x12345678",
          target,
          implementation,
        ])
          assert.ok(detailText.includes(expected), `Missing Queue evidence: ${expected}`);
        const exactArgumentValues = primaryArguments.locator("pre.decoded-argument-value");
        assert.deepEqual(await exactArgumentValues.allTextContents(), [owner, token, "0x12345678"]);
        const bytesValue = exactArgumentValues.nth(2);
        assert.equal(
          await bytesValue.getAttribute("aria-label"),
          "data, argument 3 (bytes). Select exact value to copy.",
        );
        await page.setViewportSize({ width: 320, height: 900 });
        await page.waitForFunction(() => innerWidth === 320);
        assert.deepEqual(
          (await primaryArguments.locator(":scope > div > dt").allInnerTexts()).map((label) =>
            label.trim().replace(/\s+/g, " "),
          ),
          primaryLabels,
        );
        const narrowArgumentGeometry = await primaryArguments.evaluate((element) => ({
          width: innerWidth,
          documentWidth: document.documentElement.scrollWidth,
          rows: [...element.querySelectorAll(":scope > div")].map((argumentRow) => {
            const label = argumentRow.querySelector("dt")?.getBoundingClientRect();
            const value = argumentRow.querySelector("dd")?.getBoundingClientRect();
            const control = (
              argumentRow.querySelector("summary") ?? argumentRow.querySelector("pre")
            )?.getBoundingClientRect();
            return {
              label: label && { left: label.left, right: label.right },
              value: value && { left: value.left, right: value.right },
              controlHeight: control?.height,
            };
          }),
        }));
        assert(narrowArgumentGeometry.documentWidth <= narrowArgumentGeometry.width + 1);
        assert.equal(narrowArgumentGeometry.rows.length, 3);
        for (const argument of narrowArgumentGeometry.rows) {
          assert(argument.label && argument.value && argument.controlHeight !== undefined);
          assert(argument.label.left >= -1 && argument.label.right <= 321);
          assert(argument.value.left >= -1 && argument.value.right <= 321);
          assert(argument.controlHeight >= 44);
        }
        await bytesValue.scrollIntoViewIfNeeded();
        await bytesValue.focus();
        const narrowExactFocus = await bytesValue.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const viewport = window.visualViewport;
          const top = viewport?.offsetTop ?? 0;
          const left = viewport?.offsetLeft ?? 0;
          const bottom = top + (viewport?.height ?? innerHeight);
          const right = left + (viewport?.width ?? innerWidth);
          const nav = document.querySelector(".account-navigation")?.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return {
            rect: [rect.left, rect.top, rect.right, rect.bottom],
            viewport: [left, top, right, bottom],
            navTop: nav?.top,
            fullyInsideViewport:
              rect.left >= left && rect.right <= right && rect.top >= top && rect.bottom <= bottom,
            aboveNavigation: nav === undefined || rect.bottom <= nav.top,
            ownsCenter: hit !== null && element.contains(hit),
            focused: document.activeElement === element,
            selected: window.getSelection()?.toString(),
          };
        });
        assert.equal(narrowExactFocus.focused, true);
        assert.equal(narrowExactFocus.selected, "0x12345678");
        assert.equal(
          narrowExactFocus.fullyInsideViewport,
          true,
          JSON.stringify({ engine, narrowExactFocus, narrowArgumentGeometry }),
        );
        assert.notEqual(narrowExactFocus.navTop, undefined);
        assert.equal(narrowExactFocus.aboveNavigation, true);
        assert.equal(narrowExactFocus.ownsCenter, true);
        assert.deepEqual(await exactArgumentValues.allTextContents(), [owner, token, "0x12345678"]);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.waitForFunction(() => innerWidth === 1280);
        assert.equal(
          ledger.length,
          beforeArgumentInteractions,
          "Names, disclosures, exact selection and narrow resize add no API reads",
        );
        const beforeReview = ledger.filter(({ path }) =>
          path.startsWith("/api/contract-abi"),
        ).length;
        await row.getByTestId("open-imported-proposal").click();
        await page.getByTestId("transaction-review").waitFor();
        await page.getByTestId("implementation-abi-result").waitFor();
        const reviewCandidate = page.getByTestId("implementation-abi-candidate");
        await reviewCandidate.waitFor();
        assert.equal(await reviewCandidate.locator(":scope > summary").count(), 0);
        const reviewAddresses = reviewCandidate.locator("details.decoded-argument-address");
        assert.equal(await reviewAddresses.count(), 2);
        await [0, 1].reduce<Promise<void>>(async (previous, argumentIndex) => {
          await previous;
          const disclosure = reviewAddresses.nth(argumentIndex);
          assert.equal(await disclosure.getAttribute("open"), null);
          await disclosure.locator(":scope > summary").focus();
          await page.keyboard.press("Enter");
          assert.equal(await disclosure.getAttribute("open"), "");
        }, Promise.resolve());
        assert.deepEqual(
          await reviewAddresses.locator("pre.decoded-argument-value").allTextContents(),
          [owner, token],
          "Review evidence keeps both exact decoded addresses available",
        );
        assert.deepEqual(
          (await reviewCandidate.locator(".decoded-arguments dt").allInnerTexts()).map((label) =>
            label.trim().replace(/\s+/g, " "),
          ),
          ["recipient address", "token address", "data bytes"],
          "Review keeps each decoded argument name and type",
        );
        const reviewText = await reviewCandidate.innerText();
        for (const expected of ["claimRewards(address,address,bytes)", owner, token, "0x12345678"])
          assert.ok(reviewText.includes(expected), `Missing visible Review evidence: ${expected}`);
        assert.equal(
          ledger.filter(({ path }) => path.startsWith("/api/contract-abi")).length,
          beforeReview,
          "Review reuses the Queue direct failure and implementation evidence cache",
        );
        assert.equal(
          (await page.getByTestId("implementation-dispatch").innerText()).includes(
            "Canonical ERC-1167 runtime observed at this block",
          ),
          true,
        );
        assert.equal(await page.getByTestId("review-to").textContent(), target);
        assert.equal(await page.getByTestId("review-data").inputValue(), proposal.transaction.data);
        assert.equal(walletRequests, 0);
        assert.equal(
          ledger.some(({ path }) => /simulate|approval|execution/.test(path)),
          false,
        );
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({ path: resolve(output, `${engine}.png`), fullPage: true });
        reports.push({
          engine,
          ledger,
          reviewRefreshReads,
          walletRequests,
          primaryLabels,
          narrowArgumentGeometry,
          narrowExactFocus,
        });
        await context.close();

        // A second fresh context exercises the same real App after transient optional failure.
        // Automatic and manual lookups share the same unchanged browser admission owner.
        recoveryMode = true;
        assert.equal(reviewRefreshReads.length, 1);
        ledger = [];
        walletRequests = 0;
        const recoveryContext = await browser.newContext({
          viewport: { width: 1280, height: 900 },
        });
        try {
          await recoveryContext.addInitScript(
            ({ activity: source, bookmarks: saved }) => {
              localStorage.setItem("safu.safe-activity.v1", source);
              localStorage.setItem("safu.saved-safes.v1", saved);
              Reflect.set(window, "ethereum", {
                on() {},
                removeListener() {},
                request() {
                  const bridge: unknown = Reflect.get(window, "__cloneWalletRequest");
                  if (typeof bridge !== "function")
                    throw new Error("Missing wallet request ledger");
                  return bridge();
                },
              });
            },
            { activity, bookmarks },
          );
          await recoveryContext.exposeFunction("__cloneWalletRequest", () => {
            walletRequests++;
            throw new Error("No wallet operation is authorized in this fixture");
          });
          await recoveryContext.route("**/*", routeSynthetic);
          const recoveryPage = await recoveryContext.newPage();
          recoveryPage.setDefaultTimeout(10_000);
          recoveryPage.on("pageerror", (error) =>
            errors.push(`${engine} recovery: ${error.message}`),
          );
          const directoryFailure = recoveryPage.waitForResponse(
            (response) =>
              response.url().endsWith("/api/function-signatures?selector=0x5d0b5205") &&
              response.status() === 502,
          );
          await recoveryPage.goto(`${origin}/safes/1/${safe}`);
          await (await directoryFailure).finished();
          await recoveryPage.getByTestId("overview-open-transactions").click();
          const recoveryRow = recoveryPage.locator(
            `[data-testid="safe-activity-row"][data-proposal-hash="${proposal.safeTxHash}"]`,
          );
          await recoveryRow.getByText("Contract call", { exact: true }).waitFor();
          await recoveryRow.getByTestId("toggle-activity-details").click();
          const recoveryDetails = recoveryRow.getByTestId("activity-calldata-details");
          const recoverButton = recoveryDetails.getByTestId("recover-activity-decoding");
          await recoveryPage.waitForFunction(() => {
            const button = document.querySelector('[data-testid="recover-activity-decoding"]');
            return button instanceof HTMLButtonElement && !button.disabled;
          });
          assert.match(
            await recoveryDetails.getByTestId("activity-decoding-status").innerText(),
            /Decoding lookup capacity was busy/,
          );
          assert.equal(await recoveryRow.getByText("claimRewards", { exact: true }).count(), 0);
          const beforeRecovery = ledger.slice();
          const beforeStored = await recoveryPage.evaluate(() =>
            localStorage.getItem("safu.safe-activity.v1"),
          );
          const beforeUrl = recoveryPage.url();
          await recoveryPage.screenshot({
            path: resolve(output, `${engine}-recovery-before-1280.png`),
            fullPage: true,
          });
          await recoveryPage.setViewportSize({ width: 320, height: 900 });
          await recoverButton.scrollIntoViewIfNeeded();
          await recoverButton.focus();
          const recoveryControl = await recoverButton.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const nav = document.querySelector(".account-navigation")?.getBoundingClientRect();
            const hit = document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            );
            return {
              width: rect.width,
              height: rect.height,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              navTop: nav?.top,
              viewportHeight: innerHeight,
              focused: document.activeElement === element,
              ownsCenter: hit !== null && element.contains(hit),
            };
          });
          assert(recoveryControl.width >= 44 && recoveryControl.height >= 44);
          assert(recoveryControl.left >= 0 && recoveryControl.right <= 320);
          assert(
            recoveryControl.top >= 0 && recoveryControl.bottom <= recoveryControl.viewportHeight,
          );
          assert(
            recoveryControl.navTop !== undefined &&
              recoveryControl.bottom <= recoveryControl.navTop,
          );
          assert(recoveryControl.focused && recoveryControl.ownsCenter);
          await recoveryPage.screenshot({
            path: resolve(output, `${engine}-recovery-before-320.png`),
            fullPage: true,
          });
          await recoverButton.click();
          await recoveryRow.locator(".tx-row-title", { hasText: /^claimRewards$/ }).waitFor();
          assert.equal(await recoveryRow.locator(".tx-row-title").innerText(), "claimRewards");
          const recoveredArguments = recoveryDetails.locator(
            ".safe-activity-meaning > .transaction-intent-actions > .intent-arguments",
          );
          assert.deepEqual(
            (await recoveredArguments.locator(":scope > div > dt").allInnerTexts()).map((label) =>
              label.trim().replace(/\s+/g, " "),
            ),
            primaryLabels,
          );
          await serial([0, 1], async (argumentIndex) => {
            const disclosure = recoveredArguments
              .locator("details.decoded-argument-address")
              .nth(argumentIndex);
            const expectedAddress = argumentIndex === 0 ? owner : token;
            const name = argumentIndex === 0 ? "recipient" : "token";
            const summary = disclosure.locator(":scope > summary");
            assert.equal(
              await summary.getAttribute("aria-label"),
              `Show full address for ${expectedAddress}. ${name}, argument ${argumentIndex + 1} (address)`,
            );
            await summary.focus();
            await recoveryPage.keyboard.press("Enter");
            assert.equal(await disclosure.getAttribute("open"), "");
          });
          const recoveredValues = recoveredArguments.locator("pre.decoded-argument-value");
          assert.deepEqual(await recoveredValues.allTextContents(), [owner, token, "0x12345678"]);
          const recoveredBytes = recoveredValues.nth(2);
          assert.equal(
            await recoveredBytes.getAttribute("aria-label"),
            "data, argument 3 (bytes). Select exact value to copy.",
          );
          await recoveredBytes.scrollIntoViewIfNeeded();
          await recoveredBytes.focus();
          const recoveredGeometry = await recoveredBytes.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const nav = document.querySelector(".account-navigation")?.getBoundingClientRect();
            const viewport = window.visualViewport;
            const left = viewport?.offsetLeft ?? 0;
            const top = viewport?.offsetTop ?? 0;
            const right = left + (viewport?.width ?? innerWidth);
            const bottom = top + (viewport?.height ?? innerHeight);
            const hit = document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            );
            return {
              rect: [rect.left, rect.top, rect.right, rect.bottom],
              navTop: nav?.top,
              documentWidth: document.documentElement.scrollWidth,
              focused: document.activeElement === element,
              selected: window.getSelection()?.toString(),
              fullyInsideViewport:
                rect.left >= left &&
                rect.right <= right &&
                rect.top >= top &&
                rect.bottom <= bottom,
              aboveNavigation: nav !== undefined && rect.bottom <= nav.top,
              ownsCenter: hit !== null && element.contains(hit),
            };
          });
          assert(
            recoveredGeometry.focused &&
              recoveredGeometry.fullyInsideViewport &&
              recoveredGeometry.aboveNavigation &&
              recoveredGeometry.ownsCenter,
            JSON.stringify({ engine, recoveredGeometry }),
          );
          assert.equal(recoveredGeometry.selected, "0x12345678");
          assert(recoveredGeometry.documentWidth <= 321);
          await recoveryPage.screenshot({
            path: resolve(output, `${engine}-recovery-after-320.png`),
            fullPage: true,
          });
          await recoveryPage.setViewportSize({ width: 1280, height: 900 });
          await recoveryDetails.locator(".intent-evidence > summary").click();
          const recoveredProvenance = recoveryDetails.getByTestId(
            "intent-implementation-provenance",
          );
          await recoveredProvenance.waitFor();
          const recoveryText = await recoveryDetails.innerText();
          for (const expected of [
            "Implementation ABI candidate",
            "Canonical ERC-1167 runtime observed at this block",
            target,
            implementation,
          ])
            assert(recoveryText.includes(expected));
          assert.deepEqual(
            ledger.slice(beforeRecovery.length),
            [
              {
                method: "GET",
                path: `/api/contract-abi?chainId=1&address=${target}&mode=implementation`,
              },
            ],
            "Recovery reuses the stable404 and performs only the failed implementation stage",
          );
          assert.deepEqual(
            beforeRecovery.filter(({ path }) => path.startsWith("/api/contract-abi")),
            [
              { method: "GET", path: `/api/contract-abi?chainId=1&address=${target}` },
              {
                method: "GET",
                path: `/api/contract-abi?chainId=1&address=${target}&mode=implementation`,
              },
            ],
          );
          assert.equal(
            beforeRecovery.filter(({ path }) => path.startsWith("/api/function-signatures")).length,
            1,
          );
          assert.equal(implementationAttempts, 2);
          assert.equal(ledger.length, 8);
          assert(ledger.every(({ method }) => method === "GET"));
          assert.equal(
            ledger.some(({ path }) => /import-jobs|inspect|simulate|approval|execution/.test(path)),
            false,
          );
          assert.equal(
            await recoveryPage.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
            beforeStored,
          );
          assert.equal(recoveryPage.url(), beforeUrl);
          assert.equal(walletRequests, 0);
          assert.equal(await recoveryPage.getByTestId("transaction-review").count(), 0);
          assert(
            await recoveryPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          );
          await recoveryPage.screenshot({
            path: resolve(output, `${engine}-recovery-after-1280.png`),
            fullPage: true,
          });
          reports.push({
            engine,
            scenario: "explicit-recovery",
            ledger,
            reviewRefreshReads,
            walletRequests,
            primaryLabels,
            recoveryControl,
            recoveredGeometry,
            canonicalProposalUnchanged: true,
          });
        } finally {
          await recoveryContext.close();
        }
      } finally {
        await browser.close();
      }
    },
  );
  assert.deepEqual(errors, []);
} finally {
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ reports, errors }, null, 2) + "\n",
  );
  server.close();
  await once(server, "close");
}
console.log(JSON.stringify({ engines: 2, contexts: reports.length, errors: errors.length }));
