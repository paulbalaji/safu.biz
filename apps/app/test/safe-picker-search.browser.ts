import { openTransactionAction, revealExactTransactionFields } from "./account-ui-fixture.js";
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
import { chromium, webkit, type BrowserContext, type Page } from "playwright";
import { createProposal, parseProposal, safeTypedData } from "@safu/core";
import { getAddress, numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Actual built app and native browser events, controlled read API, genuine
// public-key fixture approvals. No real wallet, provider, source or EVM proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_PICKER_SEARCH_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_PICKER_SEARCH_SCREENSHOTS;
const selectedEngine = process.env.SAFU_PICKER_SEARCH_ENGINE;
const selectedTheme = process.env.SAFU_PICKER_SEARCH_THEME;
if (selectedTheme !== undefined && selectedTheme !== "light")
  throw new Error("SAFU_PICKER_SEARCH_THEME must be light when set");
const theme = selectedTheme ?? "dark";
let engine = "";
if (selectedEngine && selectedEngine !== "chromium" && selectedEngine !== "webkit")
  throw new Error("Choose chromium or webkit for the saved Safe search checks");
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_PICKER_SEARCH_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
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
const approvals = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const bookmarkKey = "safu.saved-safes.v1";
const submissionKey = "safu.submission.v1";
const bookmarkEntries = [
  { chainId: 31337, safe, name: "Treasury" },
  { chainId: 31338, safe, name: "Treasury" },
  { chainId: 31337, safe: other, name: "Operations" },
  ...Array.from({ length: 29 }, (_, index) => ({
    chainId: index === 28 ? 999999 : 31337,
    safe: getAddress(numberToHex(index + 100, { size: 20 })),
    name: `Saved account ${index}`,
  })),
];
const bookmarks = {
  schemaVersion: bookmarkKey,
  safes: bookmarkEntries,
};
const accepted = JSON.stringify({
  schemaVersion: submissionKey,
  status: "submitted",
  chainId: 31337,
  safe,
  transactionHash: numberToHex(777, { size: 32 }),
});
const requests: { scenario: string; path: string; address: string | null }[] = [];
const wallet: unknown[] = [],
  external: string[] = [],
  errors: string[] = [];
const results: unknown[] = [];
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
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
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
interface Fixture {
  context: BrowserContext;
  page: Page;
  name: string;
}
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function start(name: string, width = 1280): Promise<Fixture> {
  assert.ok(browser);
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    acceptDownloads: true,
  });
  await context.exposeFunction("unexpectedSidebarWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Account navigation must not request a wallet");
  });
  await context.addInitScript(
    (seed) => {
      localStorage.setItem("safu.theme", seed.theme);
      localStorage.setItem(seed.bookmarkKey, JSON.stringify(seed.bookmarks));
      sessionStorage.setItem(seed.submissionKey, seed.accepted);
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(input: unknown) {
          const bridge: unknown = Reflect.get(window, "unexpectedSidebarWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge(input);
        },
      });
      window.addEventListener(
        "storage",
        (event) => {
          if (
            Reflect.get(window, "holdSidebarStorage") === true &&
            event.key === seed.bookmarkKey
          ) {
            event.stopImmediatePropagation();
            const previous: unknown = Reflect.get(window, "heldSidebarStorageEvents");
            Reflect.set(
              window,
              "heldSidebarStorageEvents",
              typeof previous === "number" ? previous + 1 : 1,
            );
          }
        },
        true,
      );
    },
    { bookmarkKey, submissionKey, bookmarks, accepted, theme },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(requests.length < 256, "Bounded controlled API ledger");
    requests.push({ scenario: name, path: url.pathname, address: url.searchParams.get("address") });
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
            {
              chainId: 31338,
              name: "Other fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    const state = {
      chainId: 31337,
      safe: url.searchParams.get("address") ?? safe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "7",
      owners: [alice.address, bob.address],
      threshold: 2,
    };
    if (url.pathname === "/api/safe") return route.fulfill({ json: state });
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId: state.chainId,
          safe: state.safe,
          blockNumber: state.blockNumber,
          balance: "1000000000000000000",
        },
      });
    if (url.pathname === "/api/proposal/inspect") {
      const input = parseProposal(route.request().postDataJSON());
      return route.fulfill({
        json: { ...state, safe: input.safe, contractHash: input.safeTxHash, nonceMatches: true },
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
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await homeSearch(page, name);
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).first().click();
  await page.getByTestId("account-overview").waitFor();
  await settleAutomaticAccountReads(page);
  await frames(page);
  return { context, page, name };
}
async function framesAndNoWork(page: Page, before: number, walletBefore: number) {
  await frames(page);
  assert.equal(
    requests.length,
    before,
    "Local filtering/cancellation/current selection makes no API reads",
  );
  assert.equal(wallet.length, walletBefore, "Local filtering cannot request wallet access");
}
async function homeSearch(page: Page, name: string) {
  const home = page.getByTestId("home-view");
  const cards = home.getByTestId("saved-safe-card");
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLButtonElement>("[data-testid=saved-safe-card]")?.disabled ===
      false,
  );
  assert.equal(await cards.count(), 32);
  const before = requests.length,
    walletBefore = wallet.length;
  const originalBookmarks = await page.evaluate((key) => localStorage.getItem(key), bookmarkKey);
  const originalSubmission = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    submissionKey,
  );
  const inbox = await home.getByTestId("cross-safe-inbox").innerText();
  const trigger = home.getByRole("button", { name: "Search saved Safes", exact: true });
  const search = home.getByRole("searchbox", { name: "Search saved Safes", exact: true });
  const panel = home.locator("#home-safe-search-panel");
  assert.equal(await panel.isVisible(), false, "Home has no default filter row");
  const headingBounds = await home
    .getByRole("heading", { name: "Your Safes", exact: true })
    .boundingBox();
  const triggerBounds = await trigger.boundingBox();
  assert.ok(headingBounds && triggerBounds);
  assert.ok(triggerBounds.height >= 44 && triggerBounds.width >= 44);
  assert.ok(
    triggerBounds.x >= headingBounds.x + headingBounds.width,
    "Search sits beside the title",
  );
  await trigger.hover();
  await frames(page);
  const hovered = await trigger.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor,
      outline: style.outlineWidth,
      offset: style.outlineOffset,
    };
  });
  assert.deepEqual(hovered, { background: "rgba(0, 0, 0, 0)", outline: "1px", offset: "-1px" });
  assert.deepEqual(
    await trigger.boundingBox(),
    triggerBounds,
    "Hover preserves heading control geometry",
  );
  await trigger.focus();
  const forward = engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  const backward =
    engine === "webkit" && process.platform === "darwin" ? "Alt+Shift+Tab" : "Shift+Tab";
  await trigger.press(forward);
  await page.keyboard.press(backward);
  await frames(page);
  const focused = await trigger.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      active: document.activeElement === el,
      visible: el.matches(":focus-visible"),
      outline: style.outlineWidth,
      offset: style.outlineOffset,
    };
  });
  assert.deepEqual(focused, { active: true, visible: true, outline: "2px", offset: "2px" });
  await page.keyboard.press("Enter");
  await frames(page);
  assert.equal(await search.evaluate((el) => document.activeElement === el), true);
  const close = home.getByRole("button", { name: "Close saved Safe search", exact: true });
  await close.hover();
  await frames(page);
  assert.equal(
    await close.evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  await page.mouse.move(0, 0);
  await search.fill("  tReAsUrY  ");
  assert.equal(await cards.count(), 2);
  assert.equal(await cards.filter({ hasText: "Other fixture" }).count(), 1);
  await page.screenshot({ path: resolve(reportDirectory, `${name}-home-filter.png`) });
  await search.fill("OTHER FIXTURE");
  assert.equal(await cards.count(), 1);
  assert.equal(await cards.getAttribute("data-chain-id"), "31338");
  await search.fill("31338");
  assert.equal(await cards.count(), 1);
  await search.fill(safe.toUpperCase());
  assert.equal(await cards.count(), 2);
  await search.fill("999999");
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /Chain 999999/);
  await search.fill("No matching Safe");
  assert.equal(await cards.count(), 0);
  await home.getByTestId("home-safe-no-results").waitFor();
  assert.equal(
    await home.locator(".onboarding").count(),
    0,
    "No matches is not an empty saved list",
  );
  assert.equal(await home.getByTestId("cross-safe-inbox").innerText(), inbox);
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), bookmarkKey),
    originalBookmarks,
  );
  await page.screenshot({ path: resolve(reportDirectory, `${name}-home-no-matches.png`) });
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.equal(
    await panel.isVisible(),
    true,
    "First Escape clears without hiding an active filter",
  );
  assert.equal(await cards.count(), 32);
  await search.press("Escape");
  assert.equal(await panel.isVisible(), false);
  assert.equal(await trigger.evaluate((el) => document.activeElement === el), true);
  await page.keyboard.press("Enter");
  await search.fill("Operations");
  const renamed = bookmarkEntries.map((entry) =>
    entry.safe === other ? { ...entry, name: "Renamed account" } : entry,
  );
  await storage(page, renamed);
  await home.getByTestId("home-safe-no-results").waitFor();
  assert.equal(await search.inputValue(), "Operations", "Peer updates do not discard the query");
  await search.fill("renamed");
  assert.equal(await cards.count(), 1);
  assert.match(await cards.innerText(), /Renamed account/);
  await storage(page, bookmarkEntries.slice(0, 1));
  await home.getByTestId("home-safe-no-results").waitFor();
  assert.equal(await search.isVisible(), true, "Active query remains reachable after list shrinks");
  const clear = home.getByRole("button", { name: "Clear search", exact: true });
  const clearBounds = await clear.boundingBox();
  assert.ok(clearBounds && clearBounds.height >= 44);
  await search.focus();
  await search.press(engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");
  assert.equal(await clear.evaluate((el) => document.activeElement === el), true);
  await page.keyboard.press("Enter");
  assert.equal(await panel.count(), 0, "One-account Home returns to its quiet default after clear");
  assert.equal(await trigger.count(), 0);
  assert.equal(
    await home
      .getByRole("heading", { name: "Your Safes", exact: true })
      .evaluate((el) => document.activeElement === el),
    true,
  );
  assert.equal(await cards.count(), 1);
  await storage(page, []);
  await home.locator(".onboarding").waitFor();
  assert.equal(await home.getByTestId("home-safe-no-results").count(), 0);
  await storage(page, bookmarkEntries);
  await cards.nth(31).waitFor();
  assert.equal(await panel.isVisible(), false);
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), bookmarkKey),
    originalBookmarks,
  );
  assert.equal(
    await page.evaluate((key) => sessionStorage.getItem(key), submissionKey),
    originalSubmission,
  );
  assert.equal(await home.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
  await framesAndNoWork(page, before, walletBefore);
}
async function openPicker(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  const trigger = page.getByTestId(width < 768 ? "safe-picker-trigger" : "account-switcher");
  await trigger.click();
  await page.getByTestId("safe-picker").waitFor();
  const anchor = await trigger.boundingBox();
  const panel = await page.getByTestId("safe-picker").boundingBox();
  assert.ok(anchor && panel);
  if (width >= 768)
    assert.ok(Math.abs(panel.x - anchor.x) < 16, "Desktop picker follows its account trigger");
  assert.ok(panel.x >= 0 && panel.x + panel.width <= width, "Dropdown stays inside the viewport");
  assert.ok(panel.y >= anchor.y + anchor.height, "Picker opens below its account trigger");
  assert.equal(
    await page.getByTestId("safe-picker-search").count(),
    1,
    "Saved Safe picker must expose local search",
  );
  assert.equal(await page.getByLabel("Search saved Safes").inputValue(), "");
}
async function storage(page: Page, entries: typeof bookmarkEntries) {
  const writer = await page.context().newPage();
  try {
    await writer.goto(`${origin}/favicon.svg`);
    await writer.evaluate(({ key, value }) => localStorage.setItem(key, value), {
      key: bookmarkKey,
      value: JSON.stringify({ schemaVersion: bookmarkKey, safes: entries }),
    });
    await frames(page);
  } finally {
    await writer.close();
  }
}
async function retained(page: Page) {
  assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), submissionKey), accepted);
  assert.equal(
    await page.getByTestId("submission-hash").inputValue(),
    numberToHex(777, { size: 32 }),
  );
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const control = page.getByTestId(`review-${field}`);
      const actual =
        field === "data" ? await control.inputValue() : (await control.textContent())?.trim();
      const expected = field === "operation" ? `${value} · CALL` : value.toString();
      assert.equal(actual, expected, `Exact signed field ${field}`);
    }),
  );
}
async function review(page: Page) {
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
  await page.getByTestId("approval-files").setInputFiles({
    name: "approvals.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(approvals)),
  });
  await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
  await retained(page);
}
async function scenario(width: number) {
  const { page, context, name } = await start(`${engine}-${width}`, width);
  try {
    const trigger = page.getByTestId(width < 768 ? "safe-picker-trigger" : "account-switcher");
    let before = requests.length;
    const walletBefore = wallet.length;
    await openPicker(page, width);
    await trigger.click();
    await page.getByTestId("safe-picker").waitFor({ state: "detached" });
    assert.equal(await trigger.getAttribute("aria-expanded"), "false");
    await openPicker(page, width);
    const search = page.getByTestId("safe-picker-search"),
      options = page.getByTestId("safe-picker-option");
    assert.equal(await options.count(), 32);
    assert.equal(
      await page.locator("[data-testid=safe-picker-option][aria-current=true]").count(),
      1,
    );
    await search.fill("  tReAsUrY  ");
    assert.equal(await options.count(), 2);
    assert.equal(await options.filter({ hasText: "Other fixture" }).count(), 1);
    await search.fill("OTHER FIXTURE");
    assert.equal(await options.count(), 1);
    assert.equal(await options.getAttribute("data-chain-id"), "31338");
    await search.fill("31338");
    assert.equal(await options.count(), 1);
    await search.fill(safe.toUpperCase());
    assert.equal(await options.count(), 2);
    await search.fill("999999");
    assert.equal(await options.count(), 1);
    assert.match(await options.innerText(), /Chain 999999/);
    await search.fill("No matching Safe");
    assert.equal(await options.count(), 0);
    await page.getByTestId("safe-picker-no-results").waitFor();
    // macOS WebKit follows Safari’s native Option-Tab setting for buttons.
    await search.press(engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab");
    assert.equal(
      await page
        .getByTestId("clear-safe-picker-search")
        .evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press("Enter");
    assert.equal(await options.count(), 32);
    assert.equal(await search.evaluate((el) => el === document.activeElement), true);
    await search.fill("Operations");
    assert.equal(await options.count(), 1);
    const renamed = bookmarkEntries.map((entry) =>
      entry.safe === other ? { ...entry, name: "Renamed account" } : entry,
    );
    await storage(page, renamed);
    await page.getByTestId("safe-picker-no-results").waitFor();
    await search.fill("renamed");
    assert.equal(await options.count(), 1);
    assert.match(await options.innerText(), /Renamed account/);
    await storage(
      page,
      renamed.filter((entry) => entry.safe !== other),
    );
    await page.getByTestId("safe-picker-no-results").waitFor();
    await storage(page, bookmarkEntries);
    await search.fill("Treasury");
    assert.equal(await options.count(), 2);
    assert.equal(
      await page.getByTestId("safe-picker").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      true,
      "No dialog horizontal overflow",
    );
    await page.screenshot({ path: resolve(reportDirectory, `${name}-filter.png`) });
    await page.getByTestId("close-safe-picker").click();
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
    await framesAndNoWork(page, before, walletBefore);
    await review(page);
    before = requests.length;
    if (width >= 768) {
      await revealExactTransactionFields(page);
      const calldata = page.getByTestId("review-data");
      await openPicker(page, width);
      const bounds = await calldata.boundingBox();
      assert.ok(bounds);
      await calldata.evaluate((element) => {
        element.addEventListener(
          "pointerdown",
          () => {
            element.setAttribute(
              "data-picker-open-at-pointer",
              String(document.querySelector("[data-testid=safe-picker]")?.matches(":popover-open")),
            );
          },
          { once: true },
        );
      });
      await calldata.hover({ position: { x: bounds.width - 12, y: 12 } });
      await page.mouse.down();
      await frames(page);
      await page.mouse.up();
      assert.equal(await calldata.getAttribute("data-picker-open-at-pointer"), "true");
      await page.getByTestId("safe-picker").waitFor({ state: "detached" });
      await frames(page);
      assert.equal(
        await calldata.evaluate((element) => document.activeElement === element),
        true,
        "Light dismissal preserves focus on the background calldata field",
      );
      await retained(page);
      await framesAndNoWork(page, before, walletBefore);
    }
    await openPicker(page, width);
    const walletControl = page.locator("header .wallet-button");
    await walletControl.click();
    const chooser = page.getByTestId("wallet-chooser");
    await chooser.waitFor();
    await page.getByTestId("safe-picker").waitFor({ state: "detached" });
    await frames(page);
    assert.equal(await chooser.count(), 1, "One background action opens one wallet chooser");
    assert.equal(
      await chooser.evaluate((element) => element.contains(document.activeElement)),
      true,
      "Light dismissal does not steal focus from the newly opened wallet chooser",
    );
    await page.getByTestId("close-wallet-chooser").click();
    assert.equal(
      await walletControl.evaluate((element) => document.activeElement === element),
      true,
    );
    await retained(page);
    await framesAndNoWork(page, before, walletBefore);
    await openPicker(page, width);
    await search.fill("Operations");
    await page.getByTestId("safe-picker-option").click();
    await page.getByTestId("safe-picker-confirm").waitFor();
    assert.equal(await page.getByTestId("safe-picker-search").count(), 0);
    assert.match(await page.getByTestId("safe-picker-confirm-target").innerText(), /Local fixture/);
    assert.equal(
      (await page.getByTestId("safe-picker-confirm-target").locator("code").textContent())?.trim(),
      other,
    );
    await retained(page);
    await framesAndNoWork(page, before, walletBefore);
    await page.screenshot({ path: resolve(reportDirectory, `${name}-stay.png`) });
    await page.getByTestId("stay-on-safe").click();
    await retained(page);
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
    await openPicker(page, width);
    await search.fill("Treasury");
    const current = page.locator("[data-testid=safe-picker-option][aria-current=true]");
    await current.focus();
    await page.keyboard.press("Enter");
    assert.equal(await page.getByTestId("safe-picker").count(), 0);
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true);
    await retained(page);
    await framesAndNoWork(page, before, walletBefore);
    await openPicker(page, width);
    await search.focus();
    await page.keyboard.press("Escape");
    await page.getByTestId("safe-picker").waitFor({ state: "hidden" });
    await retained(page);
    await framesAndNoWork(page, before, walletBefore);
    results.push({
      engine,
      width,
      theme,
      localActionsHttp: 0,
      wallet: 0,
      bookmarks: 32,
      reviewHash: proposal.safeTxHash,
      quorum: "2 / 2",
      desktopQualification: width >= 768 ? "Anchored desktop dropdown" : undefined,
    });
  } finally {
    await context.close();
  }
}
try {
  await Object.entries({ chromium, webkit }).reduce<Promise<void>>(
    async (previous, [name, type]) => {
      await previous;
      if (selectedEngine && selectedEngine !== name) return;
      engine = name;
      browser = await type.launch();
      try {
        await [320, 390, 768, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
          await previousWidth;
          await scenario(width);
        }, Promise.resolve());
      } finally {
        await browser.close();
        browser = undefined;
      }
    },
    Promise.resolve(),
  );
  assert.deepEqual(wallet, []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  await writeFile(
    resolve(reportDirectory, "results.json"),
    JSON.stringify({ dist, results, requests, wallet, external, errors }, null, 2) + "\n",
  );
}
console.log(
  JSON.stringify({
    cases: results.length,
    setupHttp: requests.length,
    wallet: wallet.length,
    errors: errors.length,
  }),
);
