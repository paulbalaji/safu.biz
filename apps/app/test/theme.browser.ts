import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chromium,
  webkit,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "playwright";
import { createProposal, parseProposal } from "@safu/core";
import { zeroAddress } from "viem";
import { openActivityCategory, openTransactionAction } from "./account-ui-fixture.js";
import {
  settleAutomaticAccountReads,
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Actual built App and native browser input with controlled read responses.
// No wallet, provider, external network, source index, or execution is used.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_THEME_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_THEME_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_THEME_SCREENSHOTS to an absolute scratch directory outside the repo");
const outputDirectory = output;
await mkdir(outputDirectory, { recursive: true });

const safe = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const bookmarkKey = "safu.saved-safes.v1";
const themeKey = "safu.theme";
const bookmarks = JSON.stringify({
  schemaVersion: bookmarkKey,
  safes: [{ chainId: 31337, safe, name: "Treasury" }],
});
const themeSource = await readFile(resolve(dist, "assets/theme.js"));
const csp =
  "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const assetRequests: string[] = [];
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    assert.ok(assetRequests.length < 512, "Static request ledger is bounded");
    assetRequests.push(pathname);
    const file = resolve(
      dist,
      pathname === "/" || !extname(pathname) ? "index.html" : `.${pathname}`,
    );
    assert.equal(relative(dist, file).startsWith(".."), false, "Static path stays inside dist");
    const body = await readFile(file);
    const headers: Record<string, string> = {
      "Content-Type":
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".svg": "image/svg+xml",
          ".woff2": "font/woff2",
        }[extname(file)] ?? "application/octet-stream",
    };
    if (extname(file) === ".html") headers["Content-Security-Policy"] = csp;
    response.writeHead(200, headers).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;

interface ApiRead {
  engine: string;
  scenario: string;
  method: string;
  path: string;
}
interface FirstTheme {
  theme: string;
  appPresent: boolean;
  rootPresent: boolean;
  colorScheme: string;
}
const apiReads: ApiRead[] = [];
const walletCalls: Array<{ engine: string; scenario: string; method: string }> = [];
const errors: string[] = [];
const results: unknown[] = [];
const artworkThemeChanges: unknown[] = [];
const expectedDiagnostics: Array<{ scenario: string; kind: string }> = [];
const screenshotPages = new WeakSet<Page>();
const screenshotCspCounts = new WeakMap<Page, number>();
const screenshotCspMessage =
  "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy.";

function observeConsole(page: Page, scenario: string) {
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const location = message.location();
    if (
      text === "Failed to load resource: the server responded with a status of 404 (Not Found)" &&
      location.url.startsWith(`${origin}/api/token-discovery?`)
    ) {
      const url = new URL(location.url);
      if (
        url.searchParams.size === 2 &&
        url.searchParams.get("chainId") === "31337" &&
        url.searchParams.get("safe") === safe
      ) {
        assert.ok(expectedDiagnostics.length < 128);
        expectedDiagnostics.push({ scenario, kind: "controlled-unsupported-token-discovery" });
        return;
      }
    }
    // Playwright 1.63 WebKit injects literal `body {}` to synchronize screenshots.
    // The unchanged production CSP blocks it. Assert and record exactly one such
    // diagnostic per screenshot; stylesheet failures elsewhere remain fatal.
    if (
      page.context().browser()?.browserType().name() === "webkit" &&
      screenshotPages.has(page) &&
      text === screenshotCspMessage &&
      location.url === page.url() &&
      location.lineNumber === 0 &&
      location.columnNumber === 0
    ) {
      assert.ok(expectedDiagnostics.length < 128);
      expectedDiagnostics.push({ scenario, kind: "playwright-webkit-screenshot-style-blocked" });
      screenshotCspCounts.set(page, (screenshotCspCounts.get(page) ?? 0) + 1);
      return;
    }
    errors.push(`${scenario}: console ${text.slice(0, 300)}`);
  });
}

async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}

async function twoFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

async function firstTheme(page: Page): Promise<FirstTheme> {
  await page.waitForFunction(() => Reflect.get(window, "__safuThemeFirst") !== undefined);
  const value: unknown = await page.evaluate(() => Reflect.get(window, "__safuThemeFirst"));
  assert.ok(value && typeof value === "object");
  assert.ok("theme" in value && typeof value.theme === "string");
  assert.ok("appPresent" in value && typeof value.appPresent === "boolean");
  assert.ok("rootPresent" in value && typeof value.rootPresent === "boolean");
  assert.ok("colorScheme" in value && typeof value.colorScheme === "string");
  return {
    theme: value.theme,
    appPresent: value.appPresent,
    rootPresent: value.rootPresent,
    colorScheme: value.colorScheme,
  };
}

function assertFirstTheme(observation: FirstTheme, expected: "dark" | "light") {
  assert.equal(observation.theme, expected);
  assert.equal(observation.colorScheme, expected);
  assert.equal(observation.appPresent, false, "Theme is applied before the React App is present");
}

async function assertInsideViewport(page: Page, label: string, locators: readonly Locator[]) {
  const documentWidth = await page.evaluate(() => ({
    viewport: innerWidth,
    body: document.body.scrollWidth,
    root: document.documentElement.scrollWidth,
  }));
  assert.ok(
    Math.max(documentWidth.body, documentWidth.root) <= documentWidth.viewport + 1,
    `${label} does not overflow horizontally: ${JSON.stringify(documentWidth)}`,
  );
  await serial(locators, async (locator) => {
    if (!(await locator.isVisible())) return;
    const box = await locator.boundingBox();
    assert.ok(box, `${label} visible element has bounds`);
    assert.ok(box.x >= -1, `${label} element begins inside the viewport`);
    assert.ok(
      box.x + box.width <= documentWidth.viewport + 1,
      `${label} element ends inside the viewport`,
    );
  });
}

async function screenshot(page: Page, name: string) {
  await twoFrames(page);
  const before = screenshotCspCounts.get(page) ?? 0;
  screenshotPages.add(page);
  try {
    await page.screenshot({ path: resolve(outputDirectory, `${name}.png`), fullPage: true });
    await twoFrames(page);
  } finally {
    screenshotPages.delete(page);
  }
  assert.equal(
    (screenshotCspCounts.get(page) ?? 0) - before,
    page.context().browser()?.browserType().name() === "webkit" ? 1 : 0,
    "Only WebKit's one known screenshot synchronization stylesheet is blocked",
  );
}

async function focusThemeToggle(page: Page) {
  const anchor = page.getByTestId("connect-wallet");
  assert.equal(await anchor.isVisible(), true);
  await anchor.focus();
  assert.equal(
    await anchor.evaluate((element) => document.activeElement === element),
    true,
    "The visible next header control is the deliberate keyboard navigation anchor",
  );
  // macOS WebKit uses Option+Tab for all-control navigation with its default
  // preferences: https://developer.apple.com/documentation/webkit/wkpreferences/tabfocuseslinks
  const key =
    process.platform === "darwin" && page.context().browser()?.browserType().name() === "webkit"
      ? "Alt+Shift+Tab"
      : "Shift+Tab";
  await page.keyboard.press(key);
  assert.equal(
    await page.evaluate(() => document.activeElement?.classList.contains("theme-toggle") ?? false),
    true,
    "One native backward keyboard traversal reaches the theme control",
  );
  assert.equal(
    await page.locator(".theme-toggle").evaluate((element) => element.matches(":focus-visible")),
    true,
    "Native Tab navigation exposes the theme control focus ring",
  );
}

async function artworkSnapshot(page: Page) {
  const icon = page.locator("svg.safe-icon:visible").first();
  if ((await icon.count()) === 0) return undefined;
  return icon.evaluate((element) => {
    const style = getComputedStyle(element);
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Color measurement context is unavailable");
    context.fillStyle = style.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const backgroundChannel = context.getImageData(0, 0, 1, 1).data[3];
    if (backgroundChannel === undefined) throw new Error("Background alpha is unavailable");
    const backgroundAlpha = backgroundChannel / 255;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = style.borderTopColor;
    context.fillRect(0, 0, 1, 1);
    const borderChannel = context.getImageData(0, 0, 1, 1).data[3];
    if (borderChannel === undefined) throw new Error("Border alpha is unavailable");
    const borderAlpha = borderChannel / 255;
    return {
      markup: element.innerHTML,
      color: style.color,
      opacity: Number(style.opacity),
      backgroundAlpha,
      borderAlpha,
      glyphs: [...element.querySelectorAll("path")].map((glyph) => ({
        fill: getComputedStyle(glyph).fill,
        opacity: Number(getComputedStyle(glyph).fillOpacity),
      })),
    };
  });
}

async function switchTheme(
  page: Page,
  context: BrowserContext,
  theme: "dark" | "light",
  engine: string,
  scenario: string,
) {
  const requestsBefore = apiReads.length;
  const walletBefore = walletCalls.length;
  const beforeArtwork = await artworkSnapshot(page);
  await focusThemeToggle(page);
  const target = theme === "dark" ? "Use dark theme" : "Use light theme";
  assert.equal(await page.locator(".theme-toggle").getAttribute("aria-label"), target);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    theme,
  );
  await twoFrames(page);
  const afterArtwork = await artworkSnapshot(page);
  if (beforeArtwork) {
    assert.ok(afterArtwork, "Artwork stays visible through the theme toggle");
    assert.equal(
      afterArtwork.markup,
      beforeArtwork.markup,
      "Theme toggles retain account geometry",
    );
    assert.notEqual(
      afterArtwork.color,
      beforeArtwork.color,
      "Artwork inherits the active theme green",
    );
    assert.equal(afterArtwork.opacity, 1, "Only glyphs and surfaces are translucent");
    assert.ok(afterArtwork.backgroundAlpha > 0 && afterArtwork.backgroundAlpha < 0.1);
    assert.ok(afterArtwork.borderAlpha > 0.2 && afterArtwork.borderAlpha < 0.3);
    assert.equal(afterArtwork.glyphs.length, beforeArtwork.glyphs.length);
    assert.ok(afterArtwork.glyphs.length > 0 && afterArtwork.glyphs.length <= 16);
    assert.ok(
      afterArtwork.glyphs.every(
        (glyph) => glyph.fill === afterArtwork.color && glyph.opacity > 0 && glyph.opacity < 1,
      ),
    );
    const { markup: beforeMarkup, ...beforePaint } = beforeArtwork;
    const { markup: afterMarkup, ...afterPaint } = afterArtwork;
    assert.equal(beforeMarkup, afterMarkup);
    artworkThemeChanges.push({ engine, scenario, theme, before: beforePaint, after: afterPaint });
  }
  assert.equal(
    apiReads.length,
    requestsBefore,
    `${engine}/${scenario}: theme change adds no API read`,
  );
  assert.equal(
    walletCalls.length,
    walletBefore,
    `${engine}/${scenario}: theme change adds no wallet request`,
  );
  assert.equal(
    await context
      .storageState()
      .then(
        (state) =>
          state.origins
            .find((entry) => entry.origin === origin)
            ?.localStorage.find((entry) => entry.name === themeKey)?.value,
      ),
    theme,
    "Exact selected theme is persisted",
  );
}

async function openAndCheckDialog(
  page: Page,
  trigger: Locator,
  dialog: Locator,
  close: Locator,
  label: string,
) {
  await trigger.click();
  await dialog.waitFor();
  await assertInsideViewport(page, label, [page.locator(".app-header"), dialog]);
  await screenshot(page, label);
  await close.click();
  await dialog.waitFor({ state: "hidden" });
}

async function installFixture(
  context: BrowserContext,
  engine: string,
  scenario: string,
  failThemeStorage = false,
) {
  await context.exposeFunction("__safuThemeWallet", (method: string) => {
    walletCalls.push({ engine, scenario, method: method.slice(0, 128) });
  });
  await context.addInitScript(
    ({ expectedOrigin, storedBookmarks, bookmarksStorageKey, selectedThemeKey, failStorage }) => {
      if (location.origin !== expectedOrigin) return;
      const originalGet = Storage.prototype.getItem;
      const originalSet = Storage.prototype.setItem;
      originalSet.call(localStorage, bookmarksStorageKey, storedBookmarks);
      if (failStorage) {
        Storage.prototype.getItem = function (key) {
          if (key === selectedThemeKey)
            throw new DOMException("Controlled theme read refusal", "SecurityError");
          return originalGet.call(this, key);
        };
        Storage.prototype.setItem = function (key, value) {
          if (key === selectedThemeKey)
            throw new DOMException("Controlled theme write refusal", "QuotaExceededError");
          return originalSet.call(this, key, value);
        };
      }
      const themeObserver = new MutationObserver((_records, observer) => {
        const root = document.documentElement;
        const theme = root?.dataset.theme;
        if (
          !root ||
          (theme !== "dark" && theme !== "light") ||
          Reflect.has(window, "__safuThemeFirst")
        )
          return;
        Reflect.set(window, "__safuThemeFirst", {
          theme,
          appPresent: document.querySelector(".app") !== null,
          rootPresent: document.getElementById("root") !== null,
          colorScheme: root.style.colorScheme,
        });
        observer.disconnect();
      });
      themeObserver.observe(document, {
        attributes: true,
        attributeFilter: ["data-theme"],
        childList: true,
        subtree: true,
      });
      const root = document.documentElement;
      const theme = root?.dataset.theme;
      if (root && (theme === "dark" || theme === "light")) {
        Reflect.set(window, "__safuThemeFirst", {
          theme,
          appPresent: document.querySelector(".app") !== null,
          rootPresent: document.getElementById("root") !== null,
          colorScheme: root.style.colorScheme,
        });
        themeObserver.disconnect();
      }
      Reflect.set(window, "ethereum", {
        async request(input: { method?: unknown }) {
          const bridge: unknown = Reflect.get(window, "__safuThemeWallet");
          if (typeof bridge === "function")
            await bridge(typeof input.method === "string" ? input.method : "invalid-method");
          throw new Error("Unexpected wallet request in theme fixture");
        },
      });
    },
    {
      expectedOrigin: origin,
      storedBookmarks: bookmarks,
      bookmarksStorageKey: bookmarkKey,
      selectedThemeKey: themeKey,
      failStorage: failThemeStorage,
    },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push(`${engine}/${scenario}: external request ${url.origin}`);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      await route.continue();
      return;
    }
    assert.ok(apiReads.length < 256, "Controlled API ledger is bounded");
    apiReads.push({ engine, scenario, method: route.request().method(), path: url.pathname });
    if (url.pathname === "/api/chains") {
      await route.fulfill({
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
      return;
    }
    if (url.pathname === "/api/discovery/chains") {
      await route.fulfill({ json: { chainIds: [] } });
      return;
    }
    const state = {
      chainId: 31337,
      safe: url.searchParams.get("address") ?? safe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "7",
      owners: [safe],
      threshold: 1,
    };
    if (url.pathname === "/api/safe") {
      await route.fulfill({ json: state });
      return;
    }
    if (url.pathname === "/api/balance") {
      await route.fulfill({
        json: {
          chainId: state.chainId,
          safe: state.safe,
          blockNumber: state.blockNumber,
          balance: "1000000000000000000",
        },
      });
      return;
    }
    if (url.pathname === "/api/token-discovery") {
      await route.fulfill({ status: 404, json: unsupportedTokenDiscoveryFixture(url) });
      return;
    }
    if (url.pathname === "/api/safe-import") {
      await route.fulfill({ json: unsupportedSafeImportFixture(url) });
      return;
    }
    if (url.pathname === "/api/proposal/inspect") {
      assert.equal(route.request().method(), "POST");
      const parsed = parseProposal(route.request().postDataJSON());
      await route.fulfill({
        json: {
          ...state,
          safe: parsed.safe,
          contractHash: parsed.safeTxHash,
          nonceMatches: true,
        },
      });
      return;
    }
    errors.push(`${engine}/${scenario}: unexpected API ${url.pathname}`);
    await route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "Unexpected controlled fixture request" } },
    });
  });
}

async function openSafe(page: Page) {
  const account = page.getByTestId("account-overview");
  if (await account.isVisible()) return;
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await account.waitFor();
  await settleAutomaticAccountReads(page);
}

async function importReview(page: Page) {
  await openTransactionAction(page, "import-proposal-action");
  await page.getByTestId("proposal-file").setInputFiles({
    name: "proposal.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(proposal)),
  });
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>("[data-testid=import-proposal]")?.disabled,
  );
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
}

async function primaryCase(browser: Browser, engine: string, width: number) {
  const scenario = `${engine}-${width}`;
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  await installFixture(context, engine, scenario);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(`${scenario}: ${error.message}`));
  observeConsole(page, scenario);
  try {
    const bootstrapResponse = page.waitForResponse((response) =>
      response.url().endsWith("/assets/theme.js"),
    );
    const documentResponse = await page.goto(origin);
    assert.equal(documentResponse?.headers()["content-security-policy"], csp);
    const response = await bootstrapResponse;
    assert.equal(response.status(), 200);
    assert.match(response.headers()["content-type"] ?? "", /^text\/javascript/);
    assert.deepEqual(
      await response.body(),
      themeSource,
      "Browser receives the exact theme bootstrap",
    );
    const initial = await firstTheme(page);
    assertFirstTheme(initial, "dark");
    await openSafe(page);
    await assertInsideViewport(page, `${scenario}-overview-dark`, [
      page.locator(".app-header"),
      page.getByTestId("account-overview"),
      page.getByTestId("send-transaction"),
      page.getByTestId("receive-transaction"),
    ]);
    await screenshot(page, `${scenario}-overview-dark`);

    await openAndCheckDialog(
      page,
      page.getByTestId("receive-transaction"),
      page.getByTestId("receive-dialog"),
      page.getByTestId("close-receive-dialog"),
      `${scenario}-receive-dark`,
    );
    await openAndCheckDialog(
      page,
      page.getByTestId("connect-wallet"),
      page.getByTestId("wallet-chooser"),
      page.getByTestId("close-wallet-chooser"),
      `${scenario}-wallet-dark`,
    );
    const picker =
      width < 768 ? page.getByTestId("safe-picker-trigger") : page.getByTestId("account-switcher");
    await openAndCheckDialog(
      page,
      picker,
      page.getByTestId("safe-picker"),
      page.getByTestId("close-safe-picker"),
      `${scenario}-picker-dark`,
    );

    await switchTheme(page, context, "light", engine, scenario);
    await assertInsideViewport(page, `${scenario}-overview-light`, [
      page.locator(".app-header"),
      page.getByTestId("account-overview"),
    ]);
    await screenshot(page, `${scenario}-overview-light`);

    await page.reload();
    const persisted = await firstTheme(page);
    assertFirstTheme(persisted, "light");
    await page.getByTestId("account-overview").waitFor();
    await openActivityCategory(page, "history");
    await assertInsideViewport(page, `${scenario}-history-light`, [
      page.locator(".app-header"),
      page.getByTestId("safe-activity-history"),
    ]);
    await screenshot(page, `${scenario}-history-light`);
    await switchTheme(page, context, "dark", engine, `${scenario}-history`);
    await screenshot(page, `${scenario}-history-dark`);

    await page.reload();
    const persistedDark = await firstTheme(page);
    assertFirstTheme(persistedDark, "dark");
    await page.getByTestId("account-overview").waitFor();
    await openActivityCategory(page, "history");

    await importReview(page);
    await assertInsideViewport(page, `${scenario}-review-dark`, [
      page.locator(".app-header"),
      page.getByTestId("transaction-review"),
      page.getByTestId("review-actions"),
    ]);
    await screenshot(page, `${scenario}-review-dark`);
    await switchTheme(page, context, "light", engine, `${scenario}-review`);
    await assertInsideViewport(page, `${scenario}-review-light`, [
      page.locator(".app-header"),
      page.getByTestId("transaction-review"),
      page.getByTestId("review-actions"),
    ]);
    await screenshot(page, `${scenario}-review-light`);
    results.push({
      engine,
      width,
      initial,
      persistedLight: persisted,
      persistedDark,
      status: "passed",
    });
  } finally {
    await context.close();
  }
}

async function blockedStorageCase(browser: Browser, engine: string) {
  const scenario = `${engine}-storage-refusal`;
  const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
  await installFixture(context, engine, scenario, true);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(`${scenario}: ${error.message}`));
  observeConsole(page, scenario);
  try {
    await page.goto(origin);
    assert.equal((await firstTheme(page)).theme, "dark");
    await openSafe(page);
    const readsBefore = apiReads.length;
    const walletBefore = walletCalls.length;
    await focusThemeToggle(page);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
    assert.equal(apiReads.length, readsBefore, "Storage-refused theme change adds no API read");
    assert.equal(
      walletCalls.length,
      walletBefore,
      "Storage-refused theme change adds no wallet call",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.style.colorScheme),
      "light",
      "Storage refusal does not prevent the current document from changing theme",
    );
    await screenshot(page, `${scenario}-light`);
    results.push({ engine, width: 390, storage: "refused", status: "passed" });
  } finally {
    await context.close();
  }
}

try {
  await serial(
    [
      { name: "chromium", type: chromium },
      { name: "webkit", type: webkit },
    ],
    async ({ name, type }) => {
      const browser = await type.launch(
        name === "chromium" ? { headless: true, channel: "chromium" } : { headless: true },
      );
      try {
        await serial([320, 390, 768, 1280], async (width) => primaryCase(browser, name, width));
        await blockedStorageCase(browser, name);
      } finally {
        await browser.close();
      }
    },
  );
  assert.deepEqual(errors, [], `Theme fixture errors: ${JSON.stringify(errors)}`);
  assert.deepEqual(walletCalls, [], "Theme qualification remains wallet-free");
  assert.equal(results.length, 10, "Eight responsive cases and two storage-refusal cases pass");
  assert.ok(assetRequests.filter((path) => path === "/assets/theme.js").length >= 10);
  await writeFile(
    resolve(outputDirectory, "report.json"),
    JSON.stringify(
      {
        schemaVersion: "safu.theme-browser.v1",
        origin: "owned-loopback",
        results,
        artworkThemeChanges,
        apiReads,
        walletCalls,
        assetRequests: assetRequests.length,
        themeAssetRequests: assetRequests.filter((path) => path === "/assets/theme.js").length,
        externalRequests: 0,
        errors,
        expectedDiagnostics,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  server.close();
  await once(server, "close");
}
