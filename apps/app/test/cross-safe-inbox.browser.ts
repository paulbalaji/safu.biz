import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Page } from "playwright";
import { createProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { encodeFunctionData, parseAbi } from "viem";
import { buildRoute, safeRoute } from "../src/account-routes.js";
import { inboxFixture, inboxNow, inboxPage } from "./cross-safe-inbox-fixture.js";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Actual built app, bounded synthetic API responses and browser storage. No wallet/provider access.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_INBOX_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_INBOX_OUTPUT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_INBOX_OUTPUT to an absolute scratch directory outside the repo");
const baseline = process.env.SAFU_INBOX_BASELINE === "1";
await mkdir(output, { recursive: true });
const originalFixture = inboxFixture();
const originalAdminRow = originalFixture.rows[0];
assert.ok(originalAdminRow);
const previousModule = "0x7777777777777777777777777777777777777777";
const disabledModule = "0x8888888888888888888888888888888888888888";
const adminRow = {
  ...originalAdminRow,
  proposal: createProposal({
    chainId: originalAdminRow.proposal.chainId,
    safe: originalAdminRow.proposal.safe,
    transaction: {
      ...originalAdminRow.proposal.transaction,
      to: originalFixture.first.safe,
      data: encodeFunctionData({
        abi: parseAbi(["function disableModule(address prevModule,address module)"]),
        functionName: "disableModule",
        args: [previousModule, disabledModule],
      }),
    },
  }),
};
// Replace one existing row, retaining the same pages, row counts, routes and read budgets.
const fixture = {
  ...originalFixture,
  rows: originalFixture.rows.map((row) => (row === originalAdminRow ? adminRow : row)),
  pages: originalFixture.pages.map((page) =>
    safeImportPageSchema.parse({
      ...page,
      rows: page.rows.map((row) =>
        row.proposal.safeTxHash === originalAdminRow.proposal.safeTxHash ? adminRow : row,
      ),
    }),
  ),
};
const bookmarkKey = "safu.saved-safes.v1",
  activityKey = "safu.safe-activity.v1";
const bookmarks = JSON.stringify({
  schemaVersion: bookmarkKey,
  safes: fixture.bookmarks.map(({ chainId, safe, name }) => ({ chainId, safe, name })),
});
function savedActivity(pages: SafeImportPage[], generation = "legacy") {
  return JSON.stringify({
    schemaVersion: "safu.safe-activity.v3",
    generation,
    pages,
    scopes: fixture.bookmarks.map(({ chainId, safe }) => ({
      chainId,
      safe,
      epoch: "legacy",
      automatic: false,
    })),
  });
}
const activity = savedActivity(fixture.pages);
const chains = [1, 8453].map((chainId) => ({
  chainId,
  name: chainId === 1 ? "Ethereum" : "Base",
  nativeCurrencySymbol: "ETH",
  nativeCurrencyDecimals: 18,
}));
const failures: string[] = [],
  wallet: unknown[] = [],
  external: string[] = [];
const results: unknown[] = [];
let requests = 0,
  contexts = 0;
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const file = resolve(
      dist,
      url.pathname === "/" ||
        (request.headers.accept?.includes("text/html") && extname(url.pathname) === "")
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
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function setup(
  browser: Browser,
  width: number,
  raw = activity,
  beforeSafe?: () => Promise<void>,
) {
  contexts++;
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const ledger: string[] = [];
  await context.exposeFunction("unexpectedInboxWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("No wallet calls in local inbox");
  });
  await context.addInitScript(
    (seed) => {
      if (location.origin !== seed.origin) return;
      localStorage.setItem(seed.bookmarkKey, seed.bookmarks);
      localStorage.setItem(seed.activityKey, seed.raw);
      document.addEventListener(
        "click",
        (event) => {
          const element = event.target instanceof Element ? event.target : undefined;
          const link = element?.closest('[data-testid="inbox-row"]');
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
            path: location.pathname,
            href: link.getAttribute("href")?.slice(0, 300),
            target: link.getAttribute("target")?.slice(0, 100),
            rel: link.getAttribute("rel")?.slice(0, 100),
          };
          Reflect.set(window, "__safuInboxNativeClick", record);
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
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(input: unknown) {
          const bridge: unknown = Reflect.get(window, "unexpectedInboxWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge(input);
        },
      });
    },
    { origin, bookmarks, raw, bookmarkKey, activityKey },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(++requests <= 128, "Predeclared total API ceiling");
    ledger.push(`${url.pathname}${url.search}`);
    if (url.pathname === "/api/chains") return route.fulfill({ json: { chains } });
    if (url.pathname === "/api/safe") {
      await beforeSafe?.();
      return route.fulfill({
        json: {
          chainId: Number(url.searchParams.get("chainId")),
          safe: url.searchParams.get("address"),
          blockNumber: "123",
          version: "1.5.0",
          nonce: "0",
          owners: ["0x5555555555555555555555555555555555555555"],
          threshold: 1,
        },
      });
    }
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId: Number(url.searchParams.get("chainId")),
          safe: url.searchParams.get("address"),
          blockNumber: "123",
          balance: "1000000000000000000",
        },
      });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({ json: unsupportedSafeImportFixture(url) });
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    failures.push(`Unexpected API ${url.pathname}`);
    return route.fulfill({
      status: 404,
      json: { error: { code: "unavailable", message: "Unexpected fixture request" } },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => failures.push(error.message));
  await page.clock.install({ time: inboxNow });
  return { page, context, ledger };
}
async function replaceActivity(page: Page, raw: string, event = true) {
  await page.evaluate(
    (replacement) => {
      const oldValue = localStorage.getItem(replacement.key);
      localStorage.setItem(replacement.key, replacement.raw);
      if (replacement.event)
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: replacement.key,
            oldValue,
            newValue: replacement.raw,
            storageArea: localStorage,
          }),
        );
    },
    { key: activityKey, raw, event },
  );
}
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await engine.launch(engine === chromium ? { channel: "chromium" } : {});
    try {
      await serial([320, 390, 1280], async (width) => {
        const { context, page, ledger } = await setup(browser, width);
        try {
          await page.goto(origin);
          await page.getByTestId("saved-safe-card").first().waitFor();
          await frames(page);
          assert.deepEqual(ledger, ["/api/chains"], "Controlled Home baseline");
          const inbox = page.getByTestId("cross-safe-inbox");
          if (baseline) {
            assert.equal(await inbox.count(), 0);
          } else {
            assert.equal(await page.getByTestId("inbox-row").count(), 12);
            assert.equal(await page.getByTestId("inbox-total").textContent(), "14 saved");
            const firstRow = page.getByTestId("inbox-row").first();
            assert.ok(
              (await firstRow.getAttribute("href"))?.startsWith(
                `/safes/1/${fixture.first.safe}/transactions/`,
              ),
            );
            assert.equal(
              await firstRow.locator(".inbox-account").getAttribute("title"),
              fixture.first.safe,
            );
            assert.ok((await firstRow.ariaSnapshot()).includes(fixture.first.safe));
            const adminPath = buildRoute(
              safeRoute(fixture.first, "transactions", "pending", adminRow.proposal.safeTxHash),
            );
            const adminLink = page.locator(`[data-testid="inbox-row"][href="${adminPath}"]`);
            const adminSummary = adminLink.locator(".inbox-secondary");
            assert.equal(
              await adminSummary.locator('[aria-hidden="true"]').innerText(),
              "Module: 0x8888…8888",
            );
            assert.equal(await adminSummary.getAttribute("title"), `Module: ${disabledModule}`);
            assert.equal(
              await adminSummary.locator(".sr-only").textContent(),
              `Module: ${disabledModule}`,
            );
            assert.ok((await adminLink.ariaSnapshot()).includes(`Module: ${disabledModule}`));
            assert.equal((await adminSummary.innerText()).includes(previousModule), false);
            assert.match(await adminLink.innerText(), /target identity is unverified/);
            assert.equal(
              await adminLink.locator("button, input, select, textarea, summary, a").count(),
              0,
            );
            assert.equal(
              await page.evaluate((key) => localStorage.getItem(key), activityKey),
              activity,
            );
            assert.deepEqual(ledger, ["/api/chains"], "Semantic summaries use only local calldata");

            const homeGeometry = await page.evaluate(() => ({
              height: innerHeight,
              saved: [...document.querySelectorAll("[data-testid=saved-safe-card]")].map((node) => {
                const box = node.getBoundingClientRect();
                return { top: box.top, bottom: box.bottom, height: box.height };
              }),
              inboxTop: document
                .querySelector("[data-testid=cross-safe-inbox]")
                ?.getBoundingClientRect().top,
            }));
            assert.equal(homeGeometry.saved.length, 3);
            assert.ok(
              homeGeometry.saved.every(
                (box) => box.top >= 0 && box.bottom <= homeGeometry.height && box.height <= 112,
              ),
              `Saved Safe selection must remain in the initial viewport: ${JSON.stringify(homeGeometry)}`,
            );
            assert.ok(
              homeGeometry.inboxTop !== undefined && homeGeometry.inboxTop < homeGeometry.height,
            );
            await adminLink.focus();
            assert.equal(await adminLink.evaluate((node) => node === document.activeElement), true);
            await firstRow.focus();
            assert.equal(await firstRow.evaluate((node) => node === document.activeElement), true);
            await page.screenshot({
              path: resolve(output, `${engine.name()}-${width}.png`),
              fullPage: true,
            });
            const layout = await page.evaluate(() => ({
              width: innerWidth,
              content: document.documentElement.scrollWidth,
            }));
            assert.ok(layout.content <= layout.width + 1, JSON.stringify(layout));
            await page.getByRole("button", { name: "Next", exact: true }).click();
            assert.equal(await page.getByTestId("inbox-row").count(), 2);
            assert.equal(await page.getByTestId("inbox-deferred").count(), 1);
            assert.ok((await inbox.innerText()).includes("Invalid stored proposal"));
            assert.ok((await inbox.innerText()).includes("Future import date"));
            assert.equal(
              await page
                .locator("#inbox-heading")
                .evaluate((node) => node === document.activeElement),
              true,
            );
            await page.getByTestId("inbox-search").fill("treasury 1");
            assert.equal(await page.getByTestId("inbox-row").count(), 12, "Search resets the page");
            await page.getByTestId("inbox-search").fill("not saved");
            await page.getByTestId("inbox-empty").waitFor();
            await page.getByTestId("inbox-search").fill("");
            const before = await page.locator(".inbox-row time").first().textContent();
            await page.clock.fastForward(60_000);
            await frames(page);
            assert.notEqual(await page.locator(".inbox-row time").first().textContent(), before);
            const aged = await page.locator(".inbox-row time").first().textContent();
            await page.evaluate(() => {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value: "hidden",
              });
              document.dispatchEvent(new Event("visibilitychange"));
            });
            await page.clock.fastForward(120_000);
            assert.equal(await page.locator(".inbox-row time").first().textContent(), aged);
            await page.evaluate(() => {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                value: "visible",
              });
              document.dispatchEvent(new Event("visibilitychange"));
            });
            await frames(page);
            assert.notEqual(await page.locator(".inbox-row time").first().textContent(), aged);
            assert.deepEqual(
              ledger,
              ["/api/chains"],
              "Search, paging, age and foreground add zero reads",
            );
            const longName = "Treasury " + "x".repeat(51);
            const renamedBookmarks = JSON.stringify({
              schemaVersion: bookmarkKey,
              safes: fixture.bookmarks.map(({ chainId, safe, name }, index) => ({
                chainId,
                safe,
                name: index === 0 ? longName : name,
              })),
            });
            await page.evaluate(
              (replacement) => {
                const oldValue = localStorage.getItem(replacement.key);
                localStorage.setItem(replacement.key, replacement.raw);
                window.dispatchEvent(
                  new StorageEvent("storage", {
                    key: replacement.key,
                    oldValue,
                    newValue: replacement.raw,
                    storageArea: localStorage,
                  }),
                );
              },
              { key: bookmarkKey, raw: renamedBookmarks },
            );
            await page
              .getByTestId("inbox-row")
              .first()
              .getByText(longName, { exact: true })
              .waitFor();
            assert.equal(await page.getByTestId("inbox-total").textContent(), "14 saved");
            assert.ok(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
              "Maximum-length local labels wrap without overflow",
            );
            assert.deepEqual(ledger, ["/api/chains"], "Rename adds zero reads");
            // A clear in another tab before its storage event reaches this tab must fence the click.
            await replaceActivity(page, savedActivity([]), false);
            await page.getByTestId("inbox-row").first().click();
            await page
              .getByText(
                "Saved snapshots changed or are unavailable. Open the current saved Safe instead.",
                { exact: true },
              )
              .waitFor();
            assert.equal(new URL(page.url()).pathname, "/");
            assert.deepEqual(ledger, ["/api/chains"]);
            await page.getByTestId("inbox-row").first().focus();
            await replaceActivity(page, savedActivity([]));
            await page.getByTestId("inbox-empty").waitFor();
            assert.equal(
              await page
                .locator("#inbox-heading")
                .evaluate((node) => node === document.activeElement),
              true,
            );
            await replaceActivity(page, activity);
            await page.getByTestId("inbox-row").first().waitFor();
            await replaceActivity(page, "{corrupt");
            await page.getByTestId("inbox-unavailable").waitFor();
            assert.equal(await page.getByTestId("inbox-row").count(), 0);
            assert.equal(
              await page.evaluate((key) => localStorage.getItem(key), activityKey),
              "{corrupt",
            );
            assert.deepEqual(ledger, ["/api/chains"]);
          }
          results.push({ engine: engine.name(), width, baseline, ledger });
        } finally {
          await context.close();
        }
      });
      if (!baseline) {
        const route = safeRoute(
          fixture.first,
          "transactions",
          "pending",
          fixture.rows[0]?.proposal.safeTxHash,
        );
        const exactPath = buildRoute(route);
        const navigationLedgers: string[][] = [];
        await serial(["direct", "inbox"], async (entry) => {
          const { context, page, ledger } = await setup(browser, 390);
          try {
            await page.goto(`${origin}${entry === "direct" ? exactPath : "/"}`);
            if (entry === "inbox")
              await page.locator(`[data-testid="inbox-row"][href="${exactPath}"]`).click();
            await page.getByTestId("activity-transaction-data").waitFor();
            await frames(page);
            assert.equal(new URL(page.url()).pathname, exactPath);
            assert.equal(await page.getByTestId("safe-activity-row").count(), 1);
            const adminQueueRow = page.getByTestId("safe-activity-row");
            const moduleField = adminQueueRow.locator(".safe-activity-secondary-field");
            assert.equal(await moduleField.count(), 1);
            assert.equal(
              await moduleField.locator(":scope > span:first-child").innerText(),
              "Module:",
            );
            assert.equal(
              await moduleField.locator(":scope > .address-identity > code").innerText(),
              "0x8888…8888",
            );
            assert.ok(
              (await adminQueueRow.getByTestId("toggle-activity-summary").ariaSnapshot()).includes(
                `Module: ${disabledModule}`,
              ),
              "The summary retains the complete module address in its accessible basis",
            );
            const beforeRaw = ledger.slice();
            await page.getByTestId("activity-transaction-data").locator(":scope > summary").focus();
            await page.keyboard.press("Enter");
            const displayedCalldata = await page.getByTestId("review-data").textContent();
            assert.equal(displayedCalldata, adminRow.proposal.transaction.data);
            assert.equal(
              displayedCalldata?.slice(10, 74),
              previousModule.slice(2).padStart(64, "0"),
              "Exact raw calldata retains the structural prevModule pointer",
            );
            assert.equal(
              await page.getByTestId("activity-details-hash").textContent(),
              adminRow.proposal.safeTxHash,
            );
            assert.equal(
              await page.evaluate((key) => localStorage.getItem(key), activityKey),
              activity,
            );
            assert.deepEqual(
              ledger,
              beforeRaw,
              "Opening exact administrative calldata adds no reads",
            );

            assert.ok(
              ledger.every(
                (path) =>
                  !path.includes(fixture.second.safe) && !path.includes(fixture.missing.safe),
              ),
              "Only selected Safe is read",
            );
            navigationLedgers.push(ledger.toSorted());
          } finally {
            await context.close();
          }
        });
        assert.deepEqual(
          navigationLedgers[1],
          navigationLedgers[0],
          "Inbox exact link has ordinary direct-link read budget",
        );
        results.push({ engine: engine.name(), navigationLedgers });
        await serial(["signed-fields", "source-metadata"], async (replacement) => {
          const original = fixture.rows[0];
          assert.ok(original);
          const submissionDate = "2026-10-17T11:59:00Z";
          const changed =
            replacement === "signed-fields"
              ? {
                  ...original,
                  proposal: {
                    ...original.proposal,
                    transaction: { ...original.proposal.transaction, value: "999" },
                  },
                }
              : { ...original, source: { ...original.source, submissionDate } };
          const raw = savedActivity([
            inboxPage(fixture.first, [changed], { retrievedAt: submissionDate }),
          ]);
          const { context, page, ledger } = await setup(browser, 390);
          try {
            await page.goto(origin);
            const link = page.locator(`[data-testid="inbox-row"][href="${exactPath}"]`);
            await link.waitFor();
            await replaceActivity(page, raw, false);
            await link.click();
            if (replacement === "signed-fields")
              await page.getByTestId("activity-details-refusal").waitFor();
            else
              await page
                .locator(`[data-testid="safe-activity-row"] time[datetime="${submissionDate}"]`)
                .first()
                .waitFor();
            await page.getByTestId("activity-transaction-data").locator(":scope > summary").click();
            assert.equal(
              await page.getByTestId("review-value").textContent(),
              changed.proposal.transaction.value,
            );
            assert.equal(
              await page.getByTestId("activity-details-hash").textContent(),
              original.proposal.safeTxHash,
            );
            assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), raw);
            assert.deepEqual(ledger.toSorted(), navigationLedgers[0]);
            results.push({ engine: engine.name(), replacement, freshDestination: true, ledger });
          } finally {
            await context.close();
          }
        });
        await serial(
          ["removed-bookmark", "removed-scope", "generation", "corrupt"],
          async (change) => {
            const { context, page, ledger } = await setup(browser, 390);
            try {
              await page.goto(origin);
              const link = page.locator(`[data-testid="inbox-row"][href="${exactPath}"]`);
              await link.waitFor();
              if (change === "removed-bookmark") {
                const raw = JSON.stringify({
                  schemaVersion: bookmarkKey,
                  safes: fixture.bookmarks
                    .slice(1)
                    .map(({ chainId, safe, name }) => ({ chainId, safe, name })),
                });
                await page.evaluate(
                  (replacement) => localStorage.setItem(replacement.key, replacement.raw),
                  {
                    key: bookmarkKey,
                    raw,
                  },
                );
              } else {
                const raw =
                  change === "removed-scope"
                    ? savedActivity(
                        fixture.pages.filter((candidate) => candidate.safe !== fixture.first.safe),
                      )
                    : change === "generation"
                      ? savedActivity(fixture.pages, "11111111-1111-4111-8111-111111111111")
                      : "{corrupt";
                await replaceActivity(page, raw, false);
              }
              await link.click();
              await page
                .getByText(
                  change === "generation"
                    ? "Imported snapshots changed. Old import work was discarded; request a new import explicitly."
                    : "Saved snapshots changed or are unavailable. Open the current saved Safe instead.",
                  { exact: true },
                )
                .waitFor();
              assert.equal(new URL(page.url()).pathname, "/");
              assert.deepEqual(ledger, ["/api/chains"]);
              results.push({
                engine: engine.name(),
                change,
                refusedBeforeNavigation: true,
                ledger,
              });
            } finally {
              await context.close();
            }
          },
        );
        {
          const { context, page, ledger } = await setup(browser, 390);
          try {
            await page.goto(origin);
            const link = page.locator(`[data-testid="inbox-row"][href="${exactPath}"]`);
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
            page.on("popup", (candidate) =>
              rememberPopupLifecycle("opener-popup", candidate.url()),
            );
            const safePath = `/api/safe?chainId=${fixture.first.chainId}&address=${fixture.first.safe}`;
            const balancePath = `/api/balance?chainId=${fixture.first.chainId}&address=${fixture.first.safe}`;
            const popupBalancePromise = context.waitForEvent("response", {
              predicate: (response) => {
                const url = new URL(response.url());
                return (
                  response.request().method() === "GET" &&
                  url.origin === origin &&
                  `${url.pathname}${url.search}` === balancePath
                );
              },
              timeout: 8_000,
            });
            // Observe rejection while popup startup is pending; await before closing it.
            void popupBalancePromise.catch(() => undefined);
            const popupPromise = context.waitForEvent("page");
            // Observe rejection while click is pending; await the original promise below.
            void popupPromise.catch(() => undefined);
            let popup: Page;
            let stage = "modifier-click";
            popupLifecycle.length = 0;
            popupLifecycleActive = true;
            try {
              await link.click({ modifiers: ["ControlOrMeta"] });
              rememberPopupLifecycle("modifier-click-complete", page.url());
              stage = "popup-acquisition";
              popup = await popupPromise;
              popup.on("pageerror", (error) => failures.push(error.message));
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
              stage = "popup-balance";
              assert.equal((await popupBalancePromise).status(), 200);
              popupLifecycleActive = false;
            } catch (error) {
              let timer: ReturnType<typeof setTimeout> | undefined;
              let diagnostic: unknown;
              try {
                diagnostic = await Promise.race([
                  (async () => {
                    const allPages = context.pages();
                    const pages = await Promise.all(
                      allPages.slice(0, 8).map(async (candidate) => {
                        const opener = await candidate.opener();
                        return {
                          url: candidate.url().slice(0, 300),
                          closed: candidate.isClosed(),
                          openerUrl: opener?.url().slice(0, 300),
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
                              "safe-activity-row",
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
                            storage: ["safu.safe-activity.v1", "safu.saved-safes.v1"].map((key) => {
                              const value = localStorage.getItem(key);
                              return {
                                key,
                                present: value !== null,
                                characters: value?.length ?? 0,
                              };
                            }),
                          })),
                        };
                      }),
                    );
                    return {
                      stage,
                      engine: engine.name(),
                      browserVersion: browser.version(),
                      source: await page.evaluate(() => ({
                        visibility: document.visibilityState,
                        focused: document.hasFocus(),
                        readyState: document.readyState,
                        path: location.pathname,
                        click: Reflect.get(window, "__safuInboxNativeClick"),
                      })),
                      popupLifecycle: popupLifecycle.slice(),
                      pageCount: allPages.length,
                      pages,
                      ledger: ledger.slice(0, 128),
                      failures: failures.slice(-8).map((value) => value.slice(0, 300)),
                      external: external.slice(-8).map((value) => value.slice(0, 300)),
                      walletCalls: wallet.length,
                    };
                  })(),
                  new Promise<{ unavailable: true }>((done) => {
                    timer = setTimeout(() => done({ unavailable: true }), 2_000);
                  }),
                ]);
              } catch {
                diagnostic = { unavailable: true };
              } finally {
                if (timer) clearTimeout(timer);
              }
              const serialized = JSON.stringify(diagnostic);
              const bounded =
                Buffer.byteLength(serialized) <= 16_384 ? serialized : '{"unavailable":true}';
              try {
                await writeFile(resolve(output, `popup-timeout-${engine.name()}.json`), bounded);
                process.stderr.write(`POPUP_TIMEOUT_DIAGNOSTIC ${bounded}\n`);
              } catch {
                // Diagnostic I/O must not replace the original popup failure.
              }
              popupLifecycleActive = false;
              throw error;
            }
            assert.equal(new URL(popup.url()).pathname, exactPath);
            assert.equal(new URL(page.url()).pathname, "/");
            await popup.close();
            await link.focus();
            const [keyboardBalance] = await Promise.all([
              page.waitForResponse((response) => {
                const url = new URL(response.url());
                return (
                  response.request().method() === "GET" &&
                  url.origin === origin &&
                  `${url.pathname}${url.search}` === balancePath
                );
              }),
              page.keyboard.press("Enter"),
            ]);
            assert.equal(keyboardBalance.status(), 200);
            await page.getByTestId("activity-transaction-data").waitFor();
            await page.goBack();
            await page.getByTestId("cross-safe-inbox").waitFor();
            assert.equal(
              ledger.filter((entry) => entry === balancePath).length,
              2,
              "Initial navigation and keyboard-open balance reads started before Forward",
            );
            const [finalBalance] = await Promise.all([
              page.waitForResponse((response) => {
                const url = new URL(response.url());
                return (
                  response.request().method() === "GET" &&
                  `${url.pathname}${url.search}` === balancePath &&
                  ledger.filter((entry) => entry === balancePath).length === 3
                );
              }),
              page.goForward(),
            ]);
            assert.equal(finalBalance.status(), 200);
            await page.getByTestId("activity-transaction-data").waitFor();
            assert.equal(new URL(page.url()).pathname, exactPath);
            assert.deepEqual(ledger, [
              "/api/chains",
              "/api/chains",
              safePath,
              balancePath,
              safePath,
              balancePath,
              safePath,
              balancePath,
            ]);
            results.push({ engine: engine.name(), modifierKeyboardBackForward: true, ledger });
          } finally {
            await context.close();
          }
        }
        {
          let release = () => {};
          const held = new Promise<void>((done) => {
            release = done;
          });
          let started = () => {};
          const requested = new Promise<void>((done) => {
            started = done;
          });
          const { context, page, ledger } = await setup(browser, 390, activity, () => {
            started();
            return held;
          });
          try {
            await page.goto(origin);
            await page.locator(`[data-testid="inbox-row"][href="${exactPath}"]`).click();
            await requested;
            await replaceActivity(page, savedActivity([]));
            release();
            await page.getByTestId("transaction-unavailable").waitFor();
            assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
            assert.equal(await page.getByTestId("activity-transaction-data").count(), 0);
            await page.goBack();
            await page.getByTestId("inbox-empty").waitFor();
            assert.equal(await page.getByTestId("inbox-total").textContent(), "0 saved");
            results.push({
              engine: engine.name(),
              heldReadClearRefusesStaleProposal: true,
              ledger,
            });
          } finally {
            release();
            await context.close();
          }
        }
        // Oversized forged source hashes stay deferred on Home and fail canonical binding at destination.
        const forged = {
          ...fixture.large,
          proposal: { ...fixture.large.proposal, safeTxHash: fixture.invalid.proposal.safeTxHash },
        };
        const raw = savedActivity([inboxPage(fixture.second, [forged])]);
        const { context, page, ledger } = await setup(browser, 390, raw);
        try {
          await page.goto(origin);
          await page.getByTestId("inbox-deferred").waitFor();
          assert.equal(await page.getByTestId("inbox-row").count(), 1);
          assert.equal(
            (await page.getByTestId("cross-safe-inbox").innerText()).includes(
              "Invalid stored proposal",
            ),
            false,
          );
          await page.getByTestId("inbox-row").click();
          await page.getByTestId("activity-details-refusal").waitFor();
          assert.equal(await page.locator(".transaction-intent-actions").count(), 0);
          await page.getByTestId("activity-transaction-data").locator(":scope > summary").click();
          assert.equal(
            await page.getByTestId("review-data").textContent(),
            forged.proposal.transaction.data,
          );
          assert.equal(
            await page.getByTestId("activity-details-hash").textContent(),
            forged.proposal.safeTxHash,
          );
          assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), raw);
          results.push({ engine: engine.name(), forgedDeferredThenRefused: true, ledger });
        } finally {
          await context.close();
        }
      }
    } finally {
      await browser.close();
    }
  });
  assert.deepEqual(failures, []);
  assert.deepEqual(external, []);
  assert.deepEqual(wallet, []);
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ baseline, contexts, requests, results, failures, external, wallet }, null, 2),
  );
  console.log(JSON.stringify({ baseline, contexts, requests, output }));
} finally {
  server.closeAllConnections();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
