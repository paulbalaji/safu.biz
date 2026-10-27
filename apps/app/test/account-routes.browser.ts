import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Page } from "playwright";
import {
  createProposal,
  ownerSignatureSchema,
  parseProposal,
  safeTypedData,
  validateOwnerSignatures,
  type SafeProposal,
} from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { encodeFunctionData, numberToHex, parseAbi, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unsupportedTokenDiscoveryFixture } from "./safe-import-fixture.js";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";

// The built app and native browser history, with synthetic source records and
// genuine local EOA approvals. No wallet request, external service or EVM write.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_ACCOUNT_ROUTES_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_ACCOUNT_ROUTES_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_ACCOUNT_ROUTES_REPORT to an absolute JSON path outside the repo");
await mkdir(dirname(output), { recursive: true });
const outputDirectory = dirname(output);
const producerIndex = await readFile(resolve(dist, "index.html"));
const entryPath = producerIndex.toString().match(/src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"/)?.[1];
assert.ok(entryPath, "Built app has one explicit JavaScript producer");
const producerEntry = await readFile(resolve(dist, `.${entryPath}`));
const producer = {
  path: entryPath,
  sha256: createHash("sha256").update(producerEntry).digest("hex"),
};
const selectedEngine = process.env.SAFU_ACCOUNT_ROUTES_BROWSER;
if (selectedEngine && selectedEngine !== "chromium" && selectedEngine !== "webkit")
  throw new Error("Choose chromium or webkit");
const safe = "0x1111111111111111111111111111111111111111";
const otherSafe = "0x4444444444444444444444444444444444444444";
const owners = [1, 2].map((key) => privateKeyToAccount(numberToHex(key, { size: 32 })));
function transaction(nonce: string) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: "0x2222222222222222222222222222222222222222",
      value: "123",
      data: "0x",
      operation: 0,
      nonce,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
const proposal = transaction("7"),
  historical = transaction("6");
const tokenTransfer = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...proposal.transaction,
    value: "0",
    data: encodeFunctionData({
      abi: parseAbi(["function transfer(address recipient,uint256 amount)"]),
      functionName: "transfer",
      args: [otherSafe, 1234567n],
    }),
  },
});
const nativeTransfer = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...proposal.transaction,
    to: otherSafe,
    value: "500000000000000001",
    data: "0x",
  },
});
const approvals = await Promise.all(
  owners.map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const firstOwner = owners[0];
const firstApproval = approvals[0];
assert.ok(firstOwner && firstApproval);
const firstOwnerAddress = firstOwner.address;
const firstApprovalSignature = firstApproval.signature;
const pages = (["pending", "history"] as const).map((kind) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: [
      {
        proposal: kind === "pending" ? proposal : historical,
        approvalCandidates: kind === "pending" ? approvals : [],
        examinedApprovals: kind === "pending" ? 2 : 0,
        invalidApprovals: 0,
        unsupportedApprovals: 0,
        source: {
          isExecuted: kind === "history",
          isSuccessful: kind === "history" ? true : null,
          transactionHash: kind === "history" ? `0x${"cd".repeat(32)}` : null,
          blockNumber: kind === "history" ? "122" : null,
          submissionDate: "2026-10-15T00:00:00Z",
          executionDate: kind === "history" ? "2026-10-15T01:00:00Z" : null,
        },
      },
    ],
    examined: 1,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  }),
);
const bookmarks = JSON.stringify({
  schemaVersion: "safu.saved-safes.v1",
  safes: [
    { chainId: 31337, safe, name: "Treasury" },
    { chainId: 31337, safe: otherSafe, name: "Operations" },
  ],
});
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v3",
  generation: "legacy",
  pages,
  scopes: [safe, otherSafe].map((address) => ({
    chainId: 31337,
    safe: address,
    epoch: "legacy",
    automatic: false,
  })),
});
const base = `/safes/31337/${safe}`,
  otherBase = `/safes/31337/${otherSafe}`;
const detail = `${base}/transactions/${proposal.safeTxHash}`;
const approval = `${detail}#approval-${firstOwnerAddress}`;
const errors: string[] = [],
  external: string[] = [];
let walletCalls = 0;
const results: unknown[] = [];
const mime: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (request.method !== "GET" && request.method !== "HEAD")
    return void response.writeHead(405).end();
  if (path.startsWith("/api/")) return void response.writeHead(404).end();
  const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const body = await readFile(file);
    response
      .writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" })
      .end(body);
  } catch {
    if (!request.headers.accept?.includes("text/html")) return void response.writeHead(404).end();
    response
      .writeHead(200, { "Content-Type": "text/html" })
      .end(await readFile(resolve(dist, "index.html")));
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const urlPath = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).hash;
async function settleBalance(page: Page) {
  await page
    .locator("[data-testid=native-balance], [data-testid=native-asset-balance]")
    .filter({ hasText: /^1\s+ETH$/ })
    .first()
    .waitFor({ state: "attached" });
}
async function expectPath(page: Page, path: string) {
  await page.waitForURL(`${origin}${path}`);
  assert.equal(urlPath(page), path);
}
async function assertVisibleTransactionFields(page: Page, expected: SafeProposal) {
  await page.getByTestId("review-to").waitFor({ state: "visible" });
  await serial(Object.entries(expected.transaction), async ([field, value]) => {
    const element = page.getByTestId(`review-${field}`);
    assert.equal(await element.isVisible(), true, `${field} is visible after revealing data`);
    if (field === "data") assert.equal(await element.inputValue(), value);
    else if (field === "operation")
      assert.equal(
        await element.innerText(),
        `${value} · ${value === 0 ? "CALL" : "DELEGATECALL"}`,
      );
    else assert.equal(await element.innerText(), String(value));
  });
}
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
async function run(browser: Browser, engine: string, width: number) {
  const context = await browser.newContext({ viewport: { width, height: 960 } });
  const calls: { path: string; method: string; account: string | null }[] = [];
  const sourceRefreshes: string[] = [];
  let allowInspection = false,
    inspections = 0;
  let expectedInspection = proposal;
  let discoverToken = false;
  let holdSafe = false;
  let heldStarted: (() => void) | undefined;
  let releaseHeld: (() => void) | undefined;
  const held = new Promise<void>((done) => {
    heldStarted = done;
  });
  const delivery = new Promise<void>((done) => {
    releaseHeld = done;
  });
  const failedSafe: string[] = [];
  try {
    await context.exposeFunction("routeFixtureWallet", () => {
      walletCalls++;
      throw new Error("Routing cannot request wallet permissions");
    });
    await context.addInitScript(
      ({ bookmarks: saved, activity: source, origin: expectedOrigin }) => {
        if (location.origin !== expectedOrigin) return;
        if (localStorage.getItem("safu.saved-safes.v1") === null)
          localStorage.setItem("safu.saved-safes.v1", saved);
        if (localStorage.getItem("safu.safe-activity.v1") === null)
          localStorage.setItem("safu.safe-activity.v1", source);
        Reflect.set(window, "ethereum", {
          on() {},
          removeListener() {},
          request() {
            const bridge: unknown = Reflect.get(window, "routeFixtureWallet");
            if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
            return bridge();
          },
        });
      },
      { bookmarks, activity, origin },
    );
    context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
    context.on("requestfailed", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/safe" && url.searchParams.get("address") === safe && holdSafe)
        failedSafe.push(request.failure()?.errorText ?? "missing failure");
    });
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== origin) {
        external.push(url.href);
        return route.abort();
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname.startsWith("/api/safe-import/transactions/")) {
        assert.ok(allowInspection, "Only explicit Review refreshes source confirmations");
        assert.equal(request.method(), "GET");
        assert.equal(url.pathname, `/api/safe-import/transactions/${proposal.safeTxHash}`);
        assert.equal(url.searchParams.get("chainId"), "31337");
        assert.equal(url.searchParams.get("safe"), safe);
        sourceRefreshes.push(url.pathname);
        assert.ok(sourceRefreshes.length <= 2, "Two explicit imported Reviews refresh once each");
        return route.fulfill({
          status: 404,
          json: { error: "Source unavailable in routing fixture" },
        });
      }
      calls.push({
        path: url.pathname,
        method: request.method(),
        account: url.searchParams.get("address") ?? url.searchParams.get("safe"),
      });
      assert.ok(
        calls.filter((call) => call.path !== "/api/safe-extensions").length <= 100,
        "Original navigation work retains its finite read budget",
      );
      assert.ok(
        calls.filter((call) => call.path === "/api/safe-extensions").length <= 4,
        "Exactly four Settings visits have a separate bounded observation",
      );
      if (url.pathname === "/api/safe-extensions") {
        assert.equal(route.request().method(), "GET", "Extension observations are reads");
        return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
      }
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
      const account = url.searchParams.get("address");
      if (url.pathname === "/api/safe" || url.pathname === "/api/balance") {
        assert.equal(url.searchParams.get("chainId"), "31337");
        assert.ok(account === safe || account === otherSafe);
        if (url.pathname === "/api/balance")
          return route.fulfill({
            json: {
              chainId: 31337,
              safe: account,
              blockNumber: "123",
              balance: "1000000000000000000",
            },
          });
        if (holdSafe && account === safe) {
          heldStarted?.();
          await delivery;
        }
        return route.fulfill({
          json: {
            chainId: 31337,
            safe: account,
            blockNumber: "123",
            version: "1.5.0",
            nonce: account === safe ? "7" : "9",
            owners: owners.map((entry) => entry.address),
            threshold: 2,
          },
        });
      }
      if (
        url.pathname === "/api/token-discovery" &&
        discoverToken &&
        url.searchParams.get("safe") === safe
      )
        return route.fulfill({
          json: {
            chainId: 31337,
            safe,
            source: "alchemy-token-api",
            retrievedAt: "2026-10-16T00:00:00Z",
            candidates: [{ token: proposal.transaction.to, symbol: "ETH" }],
            nextPageKey: null,
            examined: 1,
            skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
            labelsIncomplete: false,
          },
        });
      if (url.pathname === "/api/token-discovery")
        return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
      if (url.pathname === "/api/token") {
        assert.equal(url.searchParams.get("chainId"), "31337");
        assert.equal(account, safe);
        assert.equal(url.searchParams.get("token"), proposal.transaction.to);
        return route.fulfill({
          json: {
            chainId: 31337,
            safe,
            token: proposal.transaction.to,
            blockNumber: "123",
            blockHash: `0x${"ab".repeat(32)}`,
            balance: "123456789",
            decimals: 6,
            symbol: "ETH",
          },
        });
      }
      if (url.pathname === "/api/proposal/inspect") {
        assert.ok(allowInspection, "A link must not trigger transaction inspection or signing");
        assert.equal(request.method(), "POST");
        assert.deepEqual(parseProposal(request.postDataJSON()), expectedInspection);
        inspections++;
        return route.fulfill({
          json: {
            chainId: 31337,
            safe,
            blockNumber: "123",
            version: "1.5.0",
            nonce: "7",
            owners: owners.map((entry) => entry.address),
            threshold: 2,
            contractHash: expectedInspection.safeTxHash,
            nonceMatches: true,
          },
        });
      }
      throw new Error(`Unexpected routing API ${request.method()} ${url.pathname}`);
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const paths = [
      base,
      `${base}/assets`,
      `${base}/transactions/queue`,
      `${base}/contacts`,
      `${base}/settings`,
      `${base}/transactions/history`,
      detail,
      `${base}/transactions/${historical.safeTxHash}`,
      approval,
    ];
    await serial(paths, async (path) => {
      await page.goto(`${origin}${path}`);
      await page.getByTestId("safe-context").waitFor();
      await settleBalance(page);
      await expectPath(page, path);
      if (path.endsWith("/settings"))
        await page
          .getByTestId("settings-extensions")
          .getByText(/Extension observations are unavailable/)
          .waitFor();
      assert.equal(await page.getByTestId("safe-nonce").innerText(), "7");
      if (path.includes("/transactions/0x")) {
        await page.getByTestId("activity-calldata-details").waitFor();
        const data = page.getByTestId("activity-transaction-data");
        assert.equal(await data.getAttribute("open"), null);
        assert.equal(await page.getByTestId("activity-details-safe").isVisible(), false);
        await data.locator(":scope > summary").click();
        assert.equal(await page.getByTestId("activity-details-safe").innerText(), safe);
        assert.equal(
          await page.getByTestId("activity-details-hash").innerText(),
          path.includes(historical.safeTxHash) ? historical.safeTxHash : proposal.safeTxHash,
        );
        const categorySemantics = await page
          .getByTestId("safe-activity")
          .locator(".safe-activity-category")
          .evaluateAll((elements) =>
            elements.map((element) =>
              ["role", "aria-labelledby", "id", "tabindex"].map((attribute) =>
                element.getAttribute(attribute),
              ),
            ),
          );
        assert.deepEqual(
          categorySemantics,
          [
            [null, null, null, null],
            [null, null, null, null],
          ],
          "Standalone details never retain tab-panel semantics without tabs",
        );
        assert.equal(await page.getByTestId("safe-activity").getByRole("tab").count(), 0);
      } else if (path.endsWith("/history"))
        assert.equal(
          await page.getByTestId("activity-tab-history").getAttribute("aria-selected"),
          "true",
        );
      else if (path.endsWith("/queue"))
        assert.equal(
          await page.getByTestId("activity-tab-pending").getAttribute("aria-selected"),
          "true",
        );
      if (path === approval) {
        const candidate = page
          .getByTestId("activity-approval")
          .filter({ hasText: firstOwnerAddress });
        assert.equal(await candidate.getAttribute("open"), "");
        assert.ok((await candidate.innerText()).includes(firstApprovalSignature));
      }
      assert.equal(await page.getByTestId("transaction-review").count(), 0);
      assert.equal(inspections, 0);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        `${engine}/${width}/${path}: no horizontal overflow`,
      );
      await page.reload();
      await page.getByTestId("safe-context").waitFor();
      await settleBalance(page);
      await expectPath(page, path);
      if (path.endsWith("/settings"))
        await page
          .getByTestId("settings-extensions")
          .getByText(/Extension observations are unavailable/)
          .waitFor();
      if (path.includes("/transactions/0x"))
        await page.getByTestId("activity-calldata-details").waitFor();
    });
    // Links retain native hyperlink semantics and contain no signature payload.
    await page.goto(`${origin}${base}/transactions/queue`);
    await settleBalance(page);
    await page.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}-queue.png`),
      fullPage: true,
    });
    const queuedRow = page.locator(
      `[data-testid=safe-activity-row][data-proposal-hash='${proposal.safeTxHash}']`,
    );
    const link = queuedRow.locator("a.safe-activity-nonce");
    assert.equal(await queuedRow.getByTestId("activity-nonce-position").innerText(), "Next");
    assert.equal(await link.getAttribute("href"), detail);
    assert.ok(!(await link.getAttribute("href"))?.includes(approvals[0]?.signature ?? "missing"));
    const popupReady = context.waitForEvent("page");
    await link.click({ modifiers: ["ControlOrMeta"] });
    const popup = await popupReady;
    await popup.bringToFront();
    await popup.getByTestId("activity-calldata-details").waitFor();
    await settleBalance(popup);
    await expectPath(popup, detail);
    await expectPath(page, `${base}/transactions/queue`);
    await popup.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}-details.png`),
      fullPage: true,
    });
    await popup.close();
    assert.equal(inspections, 0);
    // A hash from another Safe cannot acquire that Safe's transaction authority.
    await page.goto(`${origin}${otherBase}/transactions/${proposal.safeTxHash}`);
    await page.getByTestId("transaction-unavailable").waitFor();
    await settleBalance(page);
    assert.equal(await page.getByTestId("activity-calldata-details").count(), 0);
    assert.equal(await page.getByTestId("open-imported-proposal").count(), 0);
    await serial(
      [`${base}/transactions/not-a-hash`, `${base}?signature=0x1234`],
      async (invalid) => {
        const before = calls.filter((call) => call.path === "/api/safe").length;
        await page.goto(`${origin}${invalid}`);
        await page.getByTestId("route-not-found").waitFor();
        assert.equal(calls.filter((call) => call.path === "/api/safe").length, before);
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
      },
    );
    // Reload preserves the history entry session. Back and Forward both retain
    // exact approvals until the user explicitly leaves the review.
    await page.goto(`${origin}${base}/assets`);
    await page.getByTestId("safe-context").waitFor();
    await page.getByTestId("account-transactions-nav").click();
    await expectPath(page, `${base}/transactions/queue`);
    await page.reload();
    await page.getByTestId("open-imported-proposal").waitFor();
    await page.getByTestId("account-assets-nav").click();
    await page.goBack();
    await expectPath(page, `${base}/transactions/queue`);
    allowInspection = true;
    await page.getByTestId("open-imported-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    const reviewApprovals = page.locator(".review-approvals");
    const approvalCount = reviewApprovals.getByRole("group", {
      name: "Collected current-owner approvals: 2; required: 2",
      exact: true,
    });
    await approvalCount.filter({ hasText: "2 / 2" }).waitFor();
    await page.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}-approval-review.png`),
      fullPage: true,
    });
    // Native disclosure toggles reveal the exact proposal without changing
    // genuine collected approvals, quorum eligibility, scope or network work.
    const transactionData = page.getByTestId("transaction-data-disclosure");
    assert.equal(await transactionData.getAttribute("open"), null);
    assert.equal(await page.getByTestId("review-to").isVisible(), false);
    const beforeDisclosure = {
      calls: calls.length,
      wallet: walletCalls,
      signatures: await page.getByTestId("signature-output").inputValue(),
      quorum: await approvalCount.innerText(),
      readiness: await reviewApprovals.getByTestId("review-approval-status").innerText(),
      currentOwners: (
        await page.getByTestId("owner-checklist").locator(":scope > summary").textContent()
      )?.trim(),
      simulationDisabled: await page.getByTestId("simulate-execution").isDisabled(),
    };
    assert.equal(beforeDisclosure.readiness, "Current owners checked at block 123.");
    assert.equal(beforeDisclosure.currentOwners, `Current owners (${owners.length})`);
    const exactApprovals = await validateOwnerSignatures(
      proposal,
      ownerSignatureSchema.array().parse(JSON.parse(beforeDisclosure.signatures)),
      owners.map((owner) => owner.address),
    );
    assert.deepEqual(
      exactApprovals,
      await validateOwnerSignatures(
        proposal,
        approvals,
        owners.map((owner) => owner.address),
      ),
    );
    const transactionDataSummary = transactionData.locator(":scope > summary");
    await transactionDataSummary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await transactionData.getAttribute("open"), "");
    await assertVisibleTransactionFields(page, proposal);
    assert.equal(await page.getByTestId("proposal-hash").innerText(), proposal.safeTxHash);
    await transactionDataSummary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await transactionData.getAttribute("open"), null);
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    assert.equal(await page.getByTestId("review-to").isVisible(), false);
    assert.equal(
      await page.getByTestId("signature-output").inputValue(),
      beforeDisclosure.signatures,
    );
    assert.equal(await approvalCount.innerText(), beforeDisclosure.quorum);
    assert.equal(
      await reviewApprovals.getByTestId("review-approval-status").innerText(),
      beforeDisclosure.readiness,
    );
    assert.equal(
      (await page.getByTestId("owner-checklist").locator(":scope > summary").textContent())?.trim(),
      beforeDisclosure.currentOwners,
    );
    assert.equal(
      await page.getByTestId("simulate-execution").isDisabled(),
      beforeDisclosure.simulationDisabled,
    );
    assert.equal(calls.length, beforeDisclosure.calls, "Data disclosure adds no API requests");
    assert.equal(walletCalls, beforeDisclosure.wallet, "Data disclosure never queries a wallet");
    await expectPath(page, detail);
    assert.equal(inspections, 1);
    // Ordinary focus fragments never clear or prompt away collected approvals.
    await page.locator(".skip-link").focus();
    await page.keyboard.press("Enter");
    await page.locator("#main:focus").waitFor();
    assert.equal(await page.getByTestId("review-exit-dialog").count(), 0);
    await approvalCount.filter({ hasText: "2 / 2" }).waitFor();
    await page.goBack();
    await expectPath(page, detail);
    assert.equal(await page.getByTestId("transaction-review").isVisible(), true);
    assert.equal(await page.getByTestId("review-exit-dialog").count(), 0);
    await page.goBack();
    await page.getByTestId("review-exit-dialog").waitFor();
    await expectPath(page, detail);
    await page.getByTestId("stay-on-review").click();
    assert.equal(await page.getByTestId("proposal-hash").innerText(), proposal.safeTxHash);
    await approvalCount.filter({ hasText: "2 / 2" }).waitFor();
    await page.goBack();
    await page.getByTestId("review-exit-dialog").waitFor();
    await page.getByTestId("leave-review").click();
    await expectPath(page, `${base}/transactions/queue`);
    await page.getByTestId("activity-tab-pending").waitFor();
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    // Forward into a shared hash restores read-only details, never approvals in Review.
    allowInspection = false;
    await page.goForward();
    await expectPath(page, detail);
    await page.getByTestId("activity-calldata-details").waitFor();
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(inspections, 1);
    // Leave a real Forward entry beyond the detail page, then open Review at
    // the same URL. Forward must use the same approval-loss guard as Back.
    await page.getByTestId("account-settings-nav").click();
    await page
      .getByTestId("settings-extensions")
      .getByText(/Extension observations are unavailable/)
      .waitFor();
    await page.goBack();
    await expectPath(page, detail);
    allowInspection = true;
    await page.getByTestId("open-imported-proposal").click();
    await approvalCount.filter({ hasText: "2 / 2" }).waitFor();
    await page.goForward();
    await page.getByTestId("review-exit-dialog").waitFor();
    await expectPath(page, detail);
    await page.getByTestId("stay-on-review").click();
    assert.equal(await page.getByTestId("proposal-hash").innerText(), proposal.safeTxHash);
    await approvalCount.filter({ hasText: "2 / 2" }).waitFor();
    await page.goForward();
    await page.getByTestId("review-exit-dialog").waitFor();
    await page.getByTestId("leave-review").click();
    await expectPath(page, `${base}/settings`);
    await page
      .getByTestId("settings-extensions")
      .getByText(/Extension observations are unavailable/)
      .waitFor();
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(inspections, 2);
    allowInspection = false;
    // Token Send and native Send share a URL, but a departed token quantity
    // must never be reinterpreted as native currency on Back or Forward.
    discoverToken = true;
    await page.goto(`${origin}${base}/assets`);
    await settleBalance(page);
    const tokenRow = page.locator(
      `[data-testid=token-suggestion][data-token='${proposal.transaction.to}']`,
    );
    await tokenRow.getByTestId("send-suggested-token").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("safu.tracked-tokens.v1")), null);
    await tokenRow.getByTestId("send-suggested-token").click();
    await page.getByTestId("send-token-context").waitFor();
    await page.getByTestId("transaction-to").fill(otherSafe);
    await page.getByTestId("transaction-value").fill("1.234567");
    const amountGeometry = await page.locator(".amount-input").evaluate((element) => {
      const input = element.querySelector("input"),
        symbol = element.querySelector("span");
      if (!input || !symbol) throw new Error("Missing amount input and symbol");
      const range = document.createRange();
      range.selectNodeContents(symbol);
      const bounds = element.getBoundingClientRect(),
        inputBounds = input.getBoundingClientRect(),
        symbolBounds = symbol.getBoundingClientRect();
      return {
        symbolLines: range.getClientRects().length,
        inputRight: inputBounds.right,
        symbolLeft: symbolBounds.left,
        symbolRight: symbolBounds.right,
        rowRight: bounds.right,
      };
    });
    assert.equal(amountGeometry.symbolLines, 1, "Short asset symbol remains on one line");
    assert.ok(
      amountGeometry.inputRight <= amountGeometry.symbolLeft + 1,
      "Amount and symbol occupy separate bounds",
    );
    assert.ok(
      amountGeometry.symbolRight <= amountGeometry.rowRight + 1,
      "Asset symbol stays inside amount row",
    );
    await page.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}-send-token.png`),
      fullPage: true,
    });
    await page.getByTestId("send-asset").click();
    await page.getByTestId("send-asset-picker").waitFor();
    await page.goBack();
    await expectPath(page, `${base}/assets`);
    assert.equal(await page.getByTestId("send-asset-picker").count(), 0);
    await page.goForward();
    await expectPath(page, `${base}/send`);
    assert.equal(await page.getByTestId("send-asset-picker").count(), 0);
    assert.equal(await page.getByTestId("send-token-context").count(), 0);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
    assert.equal(await page.getByTestId("transaction-to").inputValue(), "");
    assert.equal(await page.getByText("Add contract calldata", { exact: true }).count(), 1);
    assert.equal(inspections, 2);
    // Reuse only existing scoped observations. A token can report the same
    // symbol as the native asset, so its contract remains part of the choice.
    const asset = page.getByTestId("send-asset");
    assert.equal(await asset.getAttribute("data-asset"), "native");
    await asset.click();
    const picker = page.getByTestId("send-asset-picker");
    const nativeAsset = picker.locator('[data-testid="send-asset-option"][data-asset="native"]');
    const observedToken = picker.locator(
      `[data-testid="send-asset-option"][data-asset='${proposal.transaction.to}']`,
    );
    assert.equal(await nativeAsset.getAttribute("aria-pressed"), "true");
    assert.equal(await nativeAsset.locator("strong").innerText(), "ETH");
    assert.equal(await observedToken.locator("code").innerText(), proposal.transaction.to);
    await picker.getByRole("button", { name: "Close asset picker", exact: true }).click();
    assert.equal(await asset.evaluate((element) => document.activeElement === element), true);
    await page.getByTestId("transaction-to").fill(otherSafe);
    await page.getByTestId("transaction-value").fill("0.7");
    await page.getByText("Add contract calldata", { exact: true }).click();
    await page.getByTestId("transaction-data").fill("0xdeadbeef");
    const beforeTokenSelection = calls.length;
    await asset.click();
    await nativeAsset.click();
    assert.equal(await page.getByTestId("transaction-to").inputValue(), otherSafe);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "0.7");
    assert.equal(await page.getByTestId("transaction-data").inputValue(), "0xdeadbeef");
    assert.equal(
      calls.length,
      beforeTokenSelection,
      "Reselecting native preserves the draft without reads",
    );
    await asset.click();
    await page.getByTestId("send-asset-search").fill("no-local-asset-matches");
    assert.equal(await picker.getByTestId("send-asset-option").count(), 0);
    await page.getByTestId("send-asset-search").press("Escape");
    await picker.waitFor({ state: "hidden" });
    assert.equal(await asset.evaluate((element) => document.activeElement === element), true);
    assert.equal(await page.getByTestId("transaction-to").inputValue(), otherSafe);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "0.7");
    assert.equal(await page.getByTestId("transaction-data").inputValue(), "0xdeadbeef");
    assert.equal(
      calls.length,
      beforeTokenSelection,
      "Search and Escape preserve the draft without reads",
    );
    await asset.click();
    await observedToken.click();
    assert.equal(await asset.evaluate((element) => document.activeElement === element), true);
    assert.equal(await page.getByTestId("transaction-to").inputValue(), otherSafe);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
    assert.equal(await page.getByTestId("transaction-data").count(), 0);
    assert.ok(
      (await page.getByTestId("send-token-context").innerText()).includes(proposal.transaction.to),
    );
    assert.equal(
      calls.length,
      beforeTokenSelection,
      "Selecting an observed token adds no network reads",
    );
    await page.getByTestId("transaction-value").fill("1.234567");
    expectedInspection = tokenTransfer;
    allowInspection = true;
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    assert.equal(await page.getByTestId("proposal-hash").innerText(), tokenTransfer.safeTxHash);
    await page.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}-token-review.png`),
      fullPage: true,
    });
    await page.getByTestId("transaction-data-disclosure").locator(":scope > summary").click();
    await assertVisibleTransactionFields(page, tokenTransfer);
    await page.getByTestId("transaction-data-disclosure").locator(":scope > summary").click();
    const tokenDetails = page.getByTestId("token-review-details");
    assert.equal(await tokenDetails.getAttribute("open"), null);
    assert.equal(await page.getByTestId("token-review-units").isVisible(), false);
    assert.equal(
      await page.getByTestId("token-review-contract").innerText(),
      tokenTransfer.transaction.to,
    );
    assert.equal(await page.getByTestId("token-review-recipient").innerText(), otherSafe);
    const beforeTokenDetails = { calls: calls.length, wallet: walletCalls };
    await tokenDetails.locator(":scope > summary").click();
    await page.getByTestId("token-review-units").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("token-review-units").innerText(), "1234567");
    assert.equal(await page.getByTestId("token-review-decimals").innerText(), "6");
    assert.ok((await tokenDetails.innerText()).includes("block 123"));
    await tokenDetails.locator(":scope > summary").click();
    assert.equal(await tokenDetails.getAttribute("open"), null);
    assert.equal(await page.getByTestId("proposal-hash").innerText(), tokenTransfer.safeTxHash);
    assert.equal(calls.length, beforeTokenDetails.calls, "Token details add no API requests");
    assert.equal(walletCalls, beforeTokenDetails.wallet, "Token details never query a wallet");
    await page.getByTestId("edit-transaction").click();
    assert.equal(
      await page.getByTestId("send-asset").getAttribute("data-asset"),
      proposal.transaction.to,
    );
    const beforeNativeSelection = calls.length;
    await page.getByTestId("send-asset").click();
    await observedToken.click();
    assert.equal(await page.getByTestId("transaction-to").inputValue(), otherSafe);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "1.234567");
    assert.equal(await page.getByTestId("transaction-data").count(), 0);
    assert.equal(
      calls.length,
      beforeNativeSelection,
      "Reselecting a token preserves its amount without reads",
    );
    await page.getByTestId("send-asset").click();
    await nativeAsset.click();
    assert.equal(
      await page
        .getByTestId("send-asset")
        .evaluate((element) => document.activeElement === element),
      true,
    );
    assert.equal(await page.getByTestId("transaction-to").inputValue(), otherSafe);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
    assert.equal(await page.getByTestId("transaction-data").inputValue(), "0x");
    assert.equal(await page.getByTestId("send-token-context").count(), 0);
    assert.equal(
      calls.length,
      beforeNativeSelection,
      "Returning to native currency adds no network reads",
    );
    await page.getByTestId("transaction-value").fill("0.500000000000000001");
    expectedInspection = nativeTransfer;
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    assert.equal(await page.getByTestId("proposal-hash").innerText(), nativeTransfer.safeTxHash);
    assert.notEqual(nativeTransfer.safeTxHash, tokenTransfer.safeTxHash);
    await page.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}-native-review.png`),
      fullPage: true,
    });
    await page.getByTestId("transaction-data-disclosure").locator(":scope > summary").click();
    await assertVisibleTransactionFields(page, nativeTransfer);
    await page.getByTestId("transaction-data-disclosure").locator(":scope > summary").click();
    assert.equal(inspections, 4);
    allowInspection = false;
    // A slow account read is cancelled before another account may become active.
    await page.goto(origin);
    holdSafe = true;
    await page.locator(`[data-testid=saved-safe-card][data-safe-address='${safe}']`).click();
    await held;
    if (width <= 620) {
      await page.getByTestId("safe-picker-trigger").click();
      await page
        .locator(`[data-testid=safe-picker-option][data-safe-address='${otherSafe}']`)
        .click();
    } else {
      await page.getByTestId("account-home").click();
      await page.locator(`[data-testid=saved-safe-card][data-safe-address='${otherSafe}']`).click();
    }
    await page.getByTestId("safe-nonce").filter({ hasText: "9" }).waitFor();
    await settleBalance(page);
    await expectPath(page, otherBase);
    releaseHeld?.();
    await page.getByTestId("account-assets-nav").click();
    await expectPath(page, `${otherBase}/assets`);
    assert.equal(await page.getByTestId("safe-context").locator("h2").innerText(), "Operations");
    assert.equal(await page.getByTestId("safe-nonce").innerText(), "9");
    assert.equal(failedSafe.length, 1);
    assert.ok(
      engine === "chromium"
        ? failedSafe[0] === "net::ERR_ABORTED"
        : failedSafe[0] === "cancelled" || failedSafe[0] === "Load request cancelled",
      `Exact cancellation diagnostic: ${failedSafe[0]}`,
    );
    assert.equal(await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), bookmarks);
    // The keyboard skip link remains ordinary focus navigation on an account URL.
    await page.locator(".skip-link").focus();
    assert.equal(
      await page.locator(".skip-link").evaluate((element) => document.activeElement === element),
      true,
    );
    await page.keyboard.press("Enter");
    await page.locator("#main:focus").waitFor();
    assert.equal(await page.getByTestId("route-not-found").count(), 0);
    await page.screenshot({
      path: resolve(outputDirectory, `account-routes-${engine}-${width}.png`),
      fullPage: true,
    });
    assert.equal(calls.filter((call) => call.path === "/api/safe-extensions").length, 4);
    assert.equal(sourceRefreshes.length, 2);
    results.push({
      engine,
      width,
      directRoutes: paths.length,
      settingsExtensionReads: calls.filter((call) => call.path === "/api/safe-extensions").length,
      reloads: paths.length + 1,
      inspectionRequests: inspections,
      sourceRefreshes,
      nativeNewTab: true,
      blockedBackStayLeave: true,
      blockedForwardStayLeave: true,
      reviewFocusPreservesApprovals: true,
      transactionDataDisclosure: {
        defaultClosed: true,
        keyboardToggle: true,
        exactFieldsVisibleOnReveal: true,
        exactVerifiedApprovalsPreserved: true,
        quorumAndSimulationGatePreserved: true,
        noExtraApiOrWalletRequests: true,
      },
      tokenDetailsDisclosure: {
        defaultClosed: true,
        exactUnitsDecimalsAndBlockOnReveal: true,
        contractRecipientAndHashPreserved: true,
        noExtraApiOrWalletRequests: true,
      },
      tokenSendModeFence: true,
      assetSelection: {
        noExtraReads: true,
        sameSymbolDistinctContracts: true,
        recipientPreserved: true,
        tokenHash: tokenTransfer.safeTxHash,
        nativeHash: nativeTransfer.safeTxHash,
      },
      forwardReadOnly: true,
      cancelledSafeRead: failedSafe[0],
      calls,
    });
  } finally {
    releaseHeld?.();
    await context.close();
  }
}
async function catalogScenarios(browser: Browser, engine: string) {
  await serial(
    [
      "held-home",
      "held-open",
      "held-import",
      "failure-home",
      "failure-account",
      "failure-import",
      "failure-manage",
      "failure-open",
    ],
    async (scenario) => {
      const context = await browser.newContext();
      const calls: string[] = [];
      let release: (() => void) | undefined, started: (() => void) | undefined;
      const delivery = new Promise<void>((done) => {
        release = done;
      });
      const requested = new Promise<void>((done) => {
        started = done;
      });
      try {
        await context.addInitScript(
          ({ bookmarks: saved, origin: expectedOrigin }) => {
            if (location.origin === expectedOrigin)
              localStorage.setItem("safu.saved-safes.v1", saved);
          },
          { bookmarks, origin },
        );
        await context.route("**/*", async (route) => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) {
            external.push(url.href);
            return route.abort();
          }
          if (!url.pathname.startsWith("/api/")) return route.continue();
          calls.push(url.pathname);
          assert.equal(
            url.pathname,
            "/api/chains",
            "An unsettled or failed catalog cannot start account reads",
          );
          started?.();
          if (scenario.startsWith("held-")) {
            await delivery;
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
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: "fixture_catalog_unavailable",
                message: "Catalog unavailable in this controlled fixture.",
              },
            },
          });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.push(error.message));
        const initialPath =
          scenario === "held-home" || scenario === "failure-account"
            ? `${base}/assets`
            : scenario === "failure-home" || scenario.startsWith("held-")
              ? "/"
              : `/${scenario.slice("failure-".length)}`;
        await page.goto(`${origin}${initialPath}`);
        await requested;
        if (scenario === "held-open") {
          await page.getByTestId("open-transaction-home").click();
          await page.getByTestId("proposal-file").setInputFiles({
            name: "proposal.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(proposal)),
          });
          await page.waitForFunction(() =>
            Boolean(document.querySelector<HTMLTextAreaElement>("#proposal-import")?.value),
          );
          assert.equal(await page.getByTestId("import-proposal").isDisabled(), true);
          release?.();
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLButtonElement>("[data-testid=import-proposal]")
                ?.disabled === false,
          );
          await expectPath(page, "/open");
          assert.equal(
            await page.getByTestId("proposal-import").inputValue(),
            JSON.stringify(proposal),
          );
          assert.equal(
            await page
              .getByTestId("proposal-file")
              .evaluate((input) =>
                input instanceof HTMLInputElement ? input.files?.length : undefined,
              ),
            1,
          );
        } else if (scenario === "held-import") {
          await page.getByTestId("add-safe").click();
          await page.getByTestId("safe-address").fill(safe);
          release?.();
          await page.waitForFunction(
            () => document.querySelector<HTMLSelectElement>("#chain")?.disabled === false,
          );
          await expectPath(page, "/import");
          assert.equal(await page.getByTestId("safe-address").inputValue(), safe);
        } else if (scenario === "held-home") {
          await page.getByTestId("account-home").click();
          await expectPath(page, "/");
          release?.();
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLButtonElement>("[data-testid=saved-safe-card]")
                ?.disabled === false,
          );
          assert.equal(await page.getByTestId("safe-context").count(), 0);
          await expectPath(page, "/");
        } else {
          await page
            .getByRole("alert")
            .filter({ hasText: "Catalog unavailable in this controlled fixture." })
            .waitFor();
          assert.equal(await page.getByTestId("safe-nonce").count(), 0);
          assert.equal(await page.getByTestId("transaction-review").count(), 0);
        }
        assert.deepEqual(calls, ["/api/chains"]);
        results.push({ engine, scenario, calls, accountReads: 0 });
      } finally {
        release?.();
        await context.close();
      }
    },
  );
}
async function accountRetryScenarios(browser: Browser, engine: string) {
  await serial(
    [
      { name: "transaction", path: detail, visible: "activity-calldata-details" },
      { name: "approval", path: approval, visible: "activity-calldata-details" },
      { name: "settings", path: `${base}/settings`, visible: "account-section" },
      { name: "contacts", path: `${base}/contacts`, visible: "contacts-page" },
      { name: "send", path: `${base}/send`, visible: "send-view" },
      { name: "batch", path: `${base}/batch`, visible: "native-batch-composer" },
      { name: "contract", path: `${base}/contract`, visible: "contract-interaction" },
      { name: "import", path: `${base}/import`, visible: "proposal-file" },
    ],
    async (scenario) => {
      const context = await browser.newContext();
      const calls: string[] = [];
      let safeReads = 0;
      try {
        await context.exposeFunction("routeFixtureWallet", () => {
          walletCalls++;
          throw new Error("Retrying an account read cannot request wallet permissions");
        });
        await context.addInitScript(
          ({ activity: source, origin: expectedOrigin }) => {
            if (location.origin !== expectedOrigin) return;
            localStorage.setItem("safu.safe-activity.v1", source);
            Reflect.set(window, "ethereum", {
              on() {},
              removeListener() {},
              request() {
                const bridge: unknown = Reflect.get(window, "routeFixtureWallet");
                if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
                return bridge();
              },
            });
          },
          { activity, origin },
        );
        await context.route("**/*", async (route) => {
          const request = route.request(),
            url = new URL(request.url());
          if (url.origin !== origin) {
            external.push(url.href);
            return route.abort();
          }
          if (!url.pathname.startsWith("/api/")) return route.continue();
          calls.push(url.pathname);
          assert.ok(
            calls.filter((path) => path !== "/api/safe-extensions").length <= 5,
            "One explicit retry retains its five-read budget",
          );
          assert.ok(
            calls.filter((path) => path === "/api/safe-extensions").length <=
              (scenario.name === "settings" ? 1 : 0),
            "Only Settings may add one extension observation",
          );
          assert.equal(request.method(), "GET", "A read retry cannot inspect or submit");
          if (url.pathname === "/api/safe-extensions") {
            assert.equal(route.request().method(), "GET", "Extension observations are reads");
            return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
          }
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
          assert.equal(url.searchParams.get("chainId"), "31337");
          if (url.pathname === "/api/token-discovery") {
            assert.equal(url.searchParams.get("safe"), safe);
            return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
          }
          assert.equal(url.searchParams.get("address"), safe);
          if (url.pathname === "/api/safe") {
            safeReads++;
            if (safeReads === 1)
              return route.fulfill({
                status: 503,
                json: {
                  error: {
                    code: "fixture_safe_unavailable",
                    message: "Safe read unavailable in this controlled retry fixture.",
                  },
                },
              });
            return route.fulfill({
              json: {
                chainId: 31337,
                safe,
                blockNumber: "123",
                version: "1.5.0",
                nonce: "7",
                owners: owners.map((entry) => entry.address),
                threshold: 2,
              },
            });
          }
          assert.equal(url.pathname, "/api/balance", "No unrelated retry work is permitted");
          return route.fulfill({
            json: { chainId: 31337, safe, blockNumber: "123", balance: "1000000000000000000" },
          });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${origin}${scenario.path}`);
        await page
          .getByRole("alert")
          .filter({ hasText: "Safe read unavailable in this controlled retry fixture." })
          .waitFor();
        await expectPath(page, scenario.path);
        assert.equal(safeReads, 1, "A failed read is not silently retried");
        assert.equal(await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), null);
        const balanceReady = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/balance" && response.ok(),
        );
        await page.getByRole("button", { name: "Try again", exact: true }).click();
        await balanceReady;
        assert.equal(urlPath(page), scenario.path, "Retry preserves the entire destination");
        await page.getByTestId(scenario.visible).waitFor();
        if (scenario.name === "settings")
          await page
            .getByTestId("settings-extensions")
            .getByText(/Extension observations are unavailable/)
            .waitFor();
        assert.equal(
          calls.filter((path) => path === "/api/safe-extensions").length,
          scenario.name === "settings" ? 1 : 0,
        );
        if (scenario.name === "approval")
          await page.locator(`[id='approval-${firstOwnerAddress}']`).waitFor();
        assert.equal(safeReads, 2);
        assert.equal(calls.filter((path) => path === "/api/chains").length, 1);
        assert.equal(calls.filter((path) => path === "/api/balance").length, 1);
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
        assert.equal(await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), null);
        results.push({ engine, scenario: `retry-${scenario.name}`, path: scenario.path, calls });
      } finally {
        await context.close();
      }
    },
  );
}
try {
  await serial(
    [chromium, webkit].filter((engine) => !selectedEngine || selectedEngine === engine.name()),
    async (engine) => {
      // Native new-tab navigation is exercised in the full Chromium browser.
      const browser = await engine.launch(engine === chromium ? { channel: "chromium" } : {});
      try {
        await serial([1280, 320], (width) => run(browser, engine.name(), width));
        await catalogScenarios(browser, engine.name());
        await accountRetryScenarios(browser, engine.name());
      } finally {
        await browser.close();
      }
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal(walletCalls, 0);
  assert.deepEqual(
    await readFile(resolve(dist, "index.html")),
    producerIndex,
    "Built app index stayed immutable during the campaign",
  );
  assert.deepEqual(
    await readFile(resolve(dist, `.${entryPath}`)),
    producerEntry,
    "Built app JavaScript stayed immutable during the campaign",
  );
  const report = {
    dist,
    producer,
    indexSha256: createHash("sha256")
      .update(await readFile(resolve(dist, "index.html")))
      .digest("hex"),
    results,
    errors,
    external,
    walletCalls,
  };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
