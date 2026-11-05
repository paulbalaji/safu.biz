import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium, webkit, type Page, type Route } from "playwright";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { unsupportedTokenDiscoveryFixture } from "./safe-import-fixture.js";

const dist = resolve(import.meta.dirname, "../dist");
const output = process.env.SAFU_SETTINGS_REPORT ?? "/tmp/safu-settings-extensions-browser";
const requestedTheme = process.env.SAFU_SETTINGS_THEME;
if (requestedTheme !== undefined && requestedTheme !== "light")
  throw new Error("SAFU_SETTINGS_THEME must be light when set");
const theme = requestedTheme ?? "dark";
const now = Date.parse("2026-10-18T05:00:00Z");
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const secondScope = { chainId: 1, safe: "0x3333333333333333333333333333333333333333" } as const;
const owner = "0x2222222222222222222222222222222222222222";
const modules = Array.from(
  { length: 16 },
  (_, index) => `0x${(index + 33).toString(16).padStart(40, "0")}`,
);
const base = `/safes/1/${scope.safe}`;
const observation = {
  ...scope,
  version: "1.5.0",
  reportedVersion: "1.5.0",
  runtimeIdentity: "not_checked",
  layoutBasis: "reported-version",
  status: "complete",
  blockNumber: "10",
  blockHash: `0x${"ab".repeat(32)}`,
  guard: { status: "observed", address: null },
  fallbackHandler: { status: "observed", address: null },
  modules: { status: "observed", addresses: [], continuation: false },
};
const modes = [
  "complete",
  "partial",
  "unavailable",
  "unsupported",
  "version-mismatch",
  "error",
  "wrong-scope",
  "overview",
  "held-navigation",
  "held-hidden",
  "held-wallet",
  "held-new",
  "held-picker",
  "held-switch",
] as const;
type Mode = (typeof modes)[number];
async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function settingsLayout(page: Page) {
  return page.locator(".account-details").evaluate((element) => {
    const facts = element.querySelector(":scope > .account-detail-list");
    const governance = element.querySelector(":scope > .safe-governance");
    const note = governance?.nextElementSibling;
    const extensions = element.querySelector(":scope > .settings-extensions");
    const heading = governance?.querySelector(".owners-heading");
    const actions = governance?.querySelector(".owner-policy-primary-actions");
    const refresh = extensions?.querySelector('button[aria-label="Refresh execution extensions"]');
    if (
      !(facts instanceof HTMLElement) ||
      !(governance instanceof HTMLElement) ||
      !(note instanceof HTMLParagraphElement) ||
      !(extensions instanceof HTMLElement) ||
      !(heading instanceof HTMLElement) ||
      !(actions instanceof HTMLElement) ||
      !(refresh instanceof HTMLButtonElement)
    )
      throw new Error("Missing Settings hierarchy or owner controls");
    const governanceBox = governance.getBoundingClientRect();
    const headingBox = heading.getBoundingClientRect();
    const actionsBox = actions.getBoundingClientRect();
    const noteBox = note.getBoundingClientRect();
    const extensionsBox = extensions.getBoundingClientRect();
    const refreshBox = refresh.getBoundingClientRect();
    const extensionsStyle = getComputedStyle(extensions);
    return {
      ordered: facts.nextElementSibling === governance && note.nextElementSibling === extensions,
      note: note.textContent?.replace(/\s+/g, " ").trim(),
      ownerHeadingTop: headingBox.top + scrollY,
      ownerActionsTop: actionsBox.top + scrollY,
      ownersLeft: governanceBox.left,
      ownersWidth: governanceBox.width,
      noteBottom: noteBox.bottom + scrollY,
      extensionsTop: extensionsBox.top + scrollY,
      extensionsLeft: extensionsBox.left,
      extensionsWidth: extensionsBox.width,
      extensionsBorderTop: extensionsStyle.borderTopWidth,
      extensionsMarginTop: Number.parseFloat(extensionsStyle.marginTop),
      extensionsPaddingTop: Number.parseFloat(extensionsStyle.paddingTop),
      refreshWidth: refreshBox.width,
      refreshHeight: refreshBox.height,
      refreshRadius: getComputedStyle(refresh).borderRadius,
    };
  });
}
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(
      dist,
      path.startsWith("/assets/") ||
        path.startsWith("/wallets/") ||
        [
          "/fonts/manrope-latin.woff2",
          "/fonts/manrope-latin-ext.woff2",
          "/fonts/space-grotesk-latin.woff2",
          "/fonts/space-grotesk-latin-ext.woff2",
        ].includes(path) ||
        path === "/fonts/geist-mono.woff2" ||
        path === "/favicon.svg"
        ? `.${path}`
        : "index.html",
    );
    assert(!relative(dist, file).startsWith(".."));
    response.setHeader(
      "Content-Type",
      extname(file) === ".js"
        ? "text/javascript"
        : extname(file) === ".css"
          ? "text/css"
          : extname(file) === ".svg"
            ? "image/svg+xml"
            : extname(file) === ".woff2"
              ? "font/woff2"
              : "text/html",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await mkdir(output, { recursive: true });
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const reports: {
  engine: string;
  width: number;
  mode: Mode;
  extensionReads: number;
  aborted: number;
  ledger: string[];
  wallet: number;
  errors: string[];
  external: string[];
  releaseResults: string[];
  layout: Awaited<ReturnType<typeof settingsLayout>> | undefined;
  pendingLayout: Awaited<ReturnType<typeof settingsLayout>> | undefined;
  failed?: boolean;
}[] = [];
try {
  await ([chromium, webkit] as const).reduce<Promise<void>>(async (previous, engine) => {
    await previous;
    const browser = await engine.launch();
    try {
      await ([390, 1280] as const).reduce<Promise<void>>(async (prior, width) => {
        await prior;
        await modes.reduce<Promise<void>>(async (before, mode: Mode) => {
          await before;
          const context = await browser.newContext({ viewport: { width, height: 900 } });
          const ledger: string[] = [],
            errors: string[] = [],
            external: string[] = [],
            wallet: unknown[] = [];
          let extensionReads = 0,
            aborted = 0,
            held: Route | undefined;
          const releaseResults: string[] = [];
          let layout: Awaited<ReturnType<typeof settingsLayout>> | undefined;
          let pendingLayout: Awaited<ReturnType<typeof settingsLayout>> | undefined;
          let passed = false;
          await writeFile(
            resolve(output, "current-case.json"),
            JSON.stringify({ engine: engine.name(), width, mode }) + "\n",
          );
          try {
            await context.exposeFunction("unexpectedExtensionWallet", (input: unknown) => {
              wallet.push(input);
              throw new Error("Extension observations must never request a wallet");
            });
            const accounts = mode === "held-switch" ? [scope, secondScope] : [scope];
            const pages = accounts.flatMap((account) =>
              (["pending", "history"] as const).map((kind) =>
                safeImportPageSchema.parse({
                  schemaVersion: "safu.safe-import.v1",
                  ...account,
                  kind,
                  offset: 0,
                  source: "safe-transaction-service",
                  retrievedAt: new Date(now).toISOString(),
                  status: "ok",
                  coverage: "source-page",
                  rows: [],
                  examined: 0,
                  rejected: 0,
                  duplicates: 0,
                  hasMore: false,
                  nextOffset: null,
                }),
              ),
            );
            await context.addInitScript(
              ({ fixtureOrigin, accounts: saved, activity, hidden, theme: seededTheme }) => {
                if (location.origin !== fixtureOrigin) return;
                localStorage.setItem("safu.theme", seededTheme);
                localStorage.setItem(
                  "safu.saved-safes.v1",
                  JSON.stringify({
                    schemaVersion: "safu.saved-safes.v1",
                    safes: saved.map((account, index) => ({
                      ...account,
                      name: index === 0 ? "Treasury" : "Operations",
                    })),
                  }),
                );
                localStorage.setItem(
                  "safu.safe-activity.v1",
                  JSON.stringify({
                    schemaVersion: "safu.safe-activity.v3",
                    generation: "legacy",
                    scopes: [],
                    pages: activity,
                  }),
                );
                if (hidden)
                  Object.defineProperty(document, "visibilityState", {
                    configurable: true,
                    get() {
                      return "hidden";
                    },
                  });
                Reflect.set(window, "ethereum", {
                  request(input: unknown) {
                    const request = Reflect.get(window, "unexpectedExtensionWallet");
                    if (typeof request === "function") return request(input);
                    throw new Error("Missing fixture wallet probe");
                  },
                });
              },
              { fixtureOrigin: origin, accounts, activity: pages, hidden: false, theme },
            );
            const page = await context.newPage();
            page.setDefaultTimeout(8000);
            await page.clock.install({ time: now });
            page.on("pageerror", (error) => errors.push(error.message));
            page.on("request", (request) => {
              if (new URL(request.url()).origin !== origin) external.push(request.url());
            });
            page.on("requestfailed", (request) => {
              if (new URL(request.url()).pathname === "/api/safe-extensions") aborted++;
            });
            await context.route("**/api/**", async (route) => {
              const request = route.request(),
                url = new URL(request.url());
              const selected =
                url.searchParams.get("address") === secondScope.safe ? secondScope : scope;
              const version = selected === secondScope ? "1.4.0" : "1.5.0";
              ledger.push(url.pathname);
              assert(ledger.length <= 12);
              assert.equal(request.method(), "GET");
              if (url.pathname === "/api/chains")
                return route.fulfill({
                  headers: { "X-Safu-Background-Imports": "0" },
                  json: {
                    chains: [
                      {
                        chainId: 1,
                        name: "Fixture",
                        nativeCurrencySymbol: "ETH",
                        nativeCurrencyDecimals: 18,
                      },
                    ],
                  },
                });
              if (url.pathname === "/api/safe")
                return route.fulfill({
                  json: {
                    ...selected,
                    version,
                    blockNumber: "10",
                    owners: [owner],
                    threshold: 1,
                    nonce: "7",
                  },
                });
              if (url.pathname === "/api/balance")
                return route.fulfill({ json: { ...selected, blockNumber: "10", balance: "1" } });
              if (url.pathname === "/api/token-discovery")
                return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
              if (url.pathname === "/api/safe-extensions") {
                extensionReads++;
                assert.deepEqual(Object.fromEntries(url.searchParams), {
                  chainId: "1",
                  address:
                    mode === "held-switch" && extensionReads === 2 ? secondScope.safe : scope.safe,
                  version: mode === "held-switch" && extensionReads === 2 ? "1.4.0" : "1.5.0",
                });
                if (
                  (mode.startsWith("held-") && extensionReads === 1) ||
                  ((mode === "complete" || mode === "error") && extensionReads === 2)
                ) {
                  held = route;
                  return;
                }
                if (mode === "held-switch")
                  return route.fulfill({
                    json: {
                      ...observation,
                      ...secondScope,
                      version,
                      reportedVersion: version,
                      guard: { status: "observed", address: owner },
                    },
                  });
                if (mode === "error")
                  return route.fulfill({
                    status: 503,
                    json: { error: { code: "rpc_read_failed", message: "secret-provider-detail" } },
                  });
                if (mode === "partial")
                  return route.fulfill({
                    json: {
                      ...observation,
                      status: "partial",
                      guard: { status: "unavailable" },
                      modules: { status: "observed", addresses: modules, continuation: true },
                    },
                  });
                const {
                  guard: _guard,
                  fallbackHandler: _fallback,
                  modules: _modules,
                  ...identity
                } = observation;
                if (mode === "unavailable")
                  return route.fulfill({
                    json: { ...identity, status: "unavailable", reason: "header_changed" },
                  });
                if (mode === "unsupported")
                  return route.fulfill({
                    json: {
                      ...identity,
                      reportedVersion: "2.0.0",
                      status: "unsupported",
                      reason: "unsupported_version",
                    },
                  });
                if (mode === "version-mismatch")
                  return route.fulfill({
                    json: {
                      ...identity,
                      reportedVersion: "1.4.1",
                      status: "unsupported",
                      reason: "version_mismatch",
                    },
                  });
                if (mode === "wrong-scope")
                  return route.fulfill({ json: { ...observation, safe: owner } });
                return route.fulfill({ json: observation });
              }
              errors.push(`Unexpected API ${url.pathname}`);
              return route.fulfill({ status: 404 });
            });
            const extensionRequested = page.waitForRequest(
              (request) => new URL(request.url()).pathname === "/api/safe-extensions",
            );
            await page.goto(origin + (mode === "overview" ? base : `${base}/settings`));
            assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
            await page.getByTestId("safe-context").waitFor();
            await settle(page);
            assert.equal(
              await page.locator(".brand img").evaluate((element) => {
                return (
                  element instanceof HTMLImageElement &&
                  element.complete &&
                  element.naturalWidth > 0
                );
              }),
              true,
            );
            const panel = page.getByTestId("settings-extensions");
            if (mode === "overview") {
              assert.equal(extensionReads, 0);
              await page.getByRole("link", { name: "Settings", exact: true }).click();
            }
            if (mode.startsWith("held-")) {
              await extensionRequested;
              assert(held);
              if (mode === "held-hidden") {
                await panel.getByText("Checking extensions…").waitFor();
                await page.evaluate(() => document.fonts.ready.then(() => undefined));
                await settle(page);
                pendingLayout = await settingsLayout(page);
              }
              const failed = page
                .waitForEvent("requestfailed", {
                  predicate: (request) =>
                    new URL(request.url()).pathname === "/api/safe-extensions",
                })
                .then(
                  () => true,
                  () => false,
                );
              if (mode === "held-navigation")
                await page.getByRole("link", { name: "Assets", exact: true }).click();
              if (mode === "held-hidden")
                await page.evaluate(() => {
                  Object.defineProperty(document, "visibilityState", {
                    configurable: true,
                    get() {
                      return "hidden";
                    },
                  });
                  document.dispatchEvent(new Event("visibilitychange"));
                });
              if (mode === "held-wallet") await page.getByTestId("connect-wallet").click();
              if (mode === "held-new") await page.getByTestId("new-transaction").click();
              if (mode === "held-picker" || mode === "held-switch")
                await page
                  .getByTestId(width < 768 ? "safe-picker-trigger" : "account-switcher")
                  .click();
              assert.equal(await failed, true, "Held request must actually abort before release");
              assert.equal(aborted, 1);
              assert.equal(extensionReads, 1);
              if (mode === "held-switch") {
                await page
                  .getByTestId("safe-picker-option")
                  .filter({ hasText: "Operations" })
                  .click();
                await page
                  .getByTestId("safe-context")
                  .getByText("Operations", { exact: true })
                  .filter({ visible: true })
                  .first()
                  .waitFor();
              }
              const released = await Promise.allSettled([held.fulfill({ json: observation })]);
              releaseResults.push(released[0]?.status ?? "missing");
              await settle(page);
              assert.equal(extensionReads, 1);
              if (mode === "held-navigation")
                await page.getByRole("link", { name: "Settings", exact: true }).click();
              if (mode === "held-hidden")
                await page.evaluate(() => {
                  Object.defineProperty(document, "visibilityState", {
                    configurable: true,
                    get() {
                      return "visible";
                    },
                  });
                  document.dispatchEvent(new Event("visibilitychange"));
                });
              if (mode === "held-wallet") await page.getByTestId("close-wallet-chooser").click();
              if (mode === "held-new") await page.keyboard.press("Escape");
              if (mode === "held-picker") await page.getByTestId("close-safe-picker").click();
              if (mode === "held-switch") {
                await page.getByRole("link", { name: "Settings", exact: true }).click();
                await panel.getByText(owner, { exact: true }).waitFor();
                assert.equal(await panel.getByText("None observed", { exact: true }).count(), 2);
                assert.equal(extensionReads, 2);
              }
            }
            if (["error", "wrong-scope"].includes(mode)) {
              await panel.getByText("Extension check unavailable.").waitFor();
              assert(!(await panel.innerText()).includes("secret-provider-detail"));
              assert.equal(await panel.getByText("None observed", { exact: true }).count(), 0);
            } else if (
              mode === "unavailable" ||
              mode === "unsupported" ||
              mode === "version-mismatch"
            ) {
              await panel
                .getByText(
                  mode === "unavailable"
                    ? /Extension observations are unavailable/
                    : mode === "version-mismatch"
                      ? /different version.*Reload the account/
                      : /reported layout is unsupported/,
                )
                .waitFor();
              assert.equal(await panel.getByText("None observed", { exact: true }).count(), 0);
            } else {
              await panel.getByText("None observed", { exact: true }).first().waitFor();
              if (mode === "partial") {
                const summary = panel.getByText("16 shown; more reported");
                await summary.focus();
                await summary.press("Enter");
                assert.equal(await panel.locator("li").count(), 16);
                await page.evaluate(() => document.fonts.ready.then(() => undefined));
                await settle(page);
                await page.screenshot({
                  path: resolve(output, `${engine.name()}-${width}-${mode}-expanded.png`),
                  fullPage: true,
                });
                await summary.press("Enter");
                assert.equal(await summary.evaluate((element) => element.matches(":focus")), true);
                assert.equal(await panel.getByText("Unavailable", { exact: true }).count(), 1);
              }
              if (mode === "complete") {
                assert.equal(await panel.getByText("None observed", { exact: true }).count(), 3);
                await page.getByTestId("connect-wallet").click();
                await page.getByTestId("close-wallet-chooser").click();
                await settle(page);
                assert.equal(
                  extensionReads,
                  1,
                  "Completed observation survives dialogs without automatic retry",
                );
              }
            }
            if (mode === "complete" || mode === "error") {
              const refresh = panel.getByRole("button", { name: "Refresh execution extensions" });
              await refresh.focus();
              await refresh.press("Enter");
              await panel.getByText("Checking extensions…").waitFor();
              assert(held);
              assert.equal(await refresh.getAttribute("aria-disabled"), "true");
              assert.equal(await refresh.evaluate((element) => element.matches(":focus")), true);
              await refresh.press("Enter");
              await refresh.press("Space");
              await refresh.evaluate((element) => {
                if (!(element instanceof HTMLButtonElement)) throw new Error("Expected a button");
                element.click();
              });
              await settle(page);
              assert.equal(extensionReads, 2, "Pending activation must not start another read");
              await held.fulfill(
                mode === "error"
                  ? {
                      status: 503,
                      json: { error: { code: "rpc_read_failed", message: "unavailable" } },
                    }
                  : { json: observation },
              );
              await panel.getByText("Checking extensions…").waitFor({ state: "hidden" });
              assert.equal(await refresh.getAttribute("aria-disabled"), "false");
              assert.equal(await refresh.evaluate((element) => element.matches(":focus")), true);
              if (mode === "complete") {
                await refresh.press("Tab");
                assert.equal(
                  await panel
                    .locator(".extension-observation summary")
                    .evaluate((element) => element.matches(":focus")),
                  true,
                );
              } else {
                await panel.getByText("Extension check unavailable.").waitFor();
              }
            }
            await settle(page);
            await page.getByTestId("safe-governance").waitFor();
            const policyNote = page.locator(".account-details > .safe-governance + .field-note");
            assert.equal(await policyNote.isVisible(), true);
            assert.equal(await panel.isVisible(), true);
            layout = await settingsLayout(page);
            assert.equal(layout.ordered, true);
            assert.equal(
              layout.note,
              "Owners, threshold and nonce checked at block 10. Safu rechecks them before signing and execution.",
            );
            assert.equal(layout.extensionsBorderTop, "0px");
            assert(layout.extensionsMarginTop > 0 && layout.extensionsPaddingTop > 0);
            assert(layout.extensionsTop >= layout.noteBottom);
            assert(Math.abs(layout.extensionsLeft - layout.ownersLeft) <= 0.5);
            assert(Math.abs(layout.extensionsWidth - layout.ownersWidth) <= 0.5);
            assert(layout.refreshWidth >= 44 && layout.refreshHeight >= 44);
            assert.equal(layout.refreshRadius, "4px");
            if (mode === "held-hidden") {
              assert(pendingLayout);
              assert(Math.abs(layout.ownerHeadingTop - pendingLayout.ownerHeadingTop) <= 0.5);
              assert(Math.abs(layout.ownerActionsTop - pendingLayout.ownerActionsTop) <= 0.5);
            }
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            );
            assert.equal(overflow, false);
            if (mode === "complete" || mode === "partial" || mode === "unavailable") {
              await page.evaluate(() => document.fonts.ready.then(() => undefined));
              await settle(page);
              await page.screenshot({
                path: resolve(output, `${engine.name()}-${width}-${mode}.png`),
                fullPage: true,
              });
            }
            assert.equal(
              extensionReads,
              mode.startsWith("held-") || mode === "complete" || mode === "error" ? 2 : 1,
            );
            assert.deepEqual(wallet, []);
            assert.deepEqual(external, []);
            assert.deepEqual(errors, []);
            reports.push({
              engine: engine.name(),
              width,
              mode,
              extensionReads,
              aborted,
              ledger,
              wallet: wallet.length,
              errors,
              external,
              releaseResults,
              layout,
              pendingLayout,
            });
            passed = true;
          } finally {
            if (!passed)
              reports.push({
                engine: engine.name(),
                width,
                mode,
                extensionReads,
                aborted,
                ledger,
                wallet: wallet.length,
                errors,
                external,
                releaseResults,
                layout,
                pendingLayout,
                failed: true,
              });
            await context.close();
          }
        }, Promise.resolve());
      }, Promise.resolve());
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ theme, contexts: reports.length, reports }, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      contexts: reports.length,
      apiCalls: reports.reduce((sum, row) => sum + row.ledger.length, 0),
      output,
    }),
  );
} finally {
  await writeFile(
    resolve(output, "partial-report.json"),
    JSON.stringify({ contexts: reports.length, reports }, null, 2) + "\n",
  );
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
