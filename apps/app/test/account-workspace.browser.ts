import assert from "node:assert/strict";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import { createProposal, parseProposal, safeTypedData } from "@safu/core";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  settleAutomaticAccountReads,
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Actual built app, native browser navigation, controlled reads and real local
// EOA signatures. No external provider, physical wallet or EVM execution proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const output = process.env.SAFU_ACCOUNT_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_ACCOUNT_SCREENSHOTS to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const requestedTheme = process.env.SAFU_ACCOUNT_THEME;
if (requestedTheme !== undefined && requestedTheme !== "light")
  throw new Error("SAFU_ACCOUNT_THEME must be light when set");
const theme = requestedTheme ?? "dark";
const screenshotName = (name: string) => `${name}${theme === "light" ? "-light" : ""}.png`;
const dist = resolve(project, "apps/app/dist");
const safe = "0x1111111111111111111111111111111111111111";
const owners = [1, 2].map((key) => privateKeyToAccount(numberToHex(key, { size: 32 })));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: "0x2222222222222222222222222222222222222222",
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
  owners.map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
    };
    const content = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [];
const results: unknown[] = [];
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
async function dismissBackdrop(page: Page, testId: string) {
  const dialog = page.getByTestId(testId);
  await dialog.waitFor();
  const bounds = await dialog.boundingBox();
  assert.ok(bounds, "Open dialog has native bounds");
  assert.ok(bounds.x > 2 || bounds.y > 2, "Backdrop point is outside the dialog");
  await page.mouse.click(2, 2);
  await dialog.waitFor({ state: "hidden" });
}
try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await engine.launch();
    try {
      await serial([1440, 1024, 390, 320], async (width) => {
        const context = await browser.newContext({ viewport: { width, height: 960 } });
        const calls: string[] = [];
        try {
          await context.exposeFunction("accountFixtureWallet", (input: unknown) =>
            wallet.push(input),
          );
          await context.addInitScript(
            ({ safe: seededSafe, theme: seededTheme }) => {
              if (seededTheme === "light") localStorage.setItem("safu.theme", seededTheme);
              localStorage.setItem(
                "safu.saved-safes.v1",
                JSON.stringify({
                  schemaVersion: "safu.saved-safes.v1",
                  safes: [{ chainId: 31337, safe: seededSafe, name: "Treasury" }],
                }),
              );
              Reflect.set(window, "ethereum", {
                on() {},
                removeListener() {},
                async request(input: unknown) {
                  const bridge: unknown = Reflect.get(window, "accountFixtureWallet");
                  if (typeof bridge === "function") await bridge(input);
                  throw new Error("Account navigation must never request wallet permission");
                },
              });
            },
            { safe, theme },
          );
          await context.route("**/*", async (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== origin) {
              external.push(url.href);
              return route.abort();
            }
            if (!url.pathname.startsWith("/api/")) return route.continue();
            calls.push(url.pathname);
            assert.ok(calls.length <= 12, "Account navigation has a finite read budget");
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
            if (url.pathname === "/api/discovery/chains")
              return route.fulfill({ json: { chainIds: [] } });
            const state = {
              chainId: 31337,
              safe,
              version: "1.5.0",
              blockNumber: "123",
              nonce: "7",
              owners: owners.map((owner) => owner.address),
              threshold: 2,
            };
            if (url.pathname === "/api/safe") return route.fulfill({ json: state });
            if (url.pathname === "/api/balance")
              return route.fulfill({
                json: { chainId: 31337, safe, blockNumber: "123", balance: "1000000000000000000" },
              });
            if (url.pathname === "/api/safe-import")
              return route.fulfill({ json: unsupportedSafeImportFixture(url) });
            if (url.pathname === "/api/token-discovery")
              return route.fulfill({ status: 400, json: unsupportedTokenDiscoveryFixture(url) });
            if (url.pathname === "/api/proposal/inspect") {
              assert.deepEqual(parseProposal(route.request().postDataJSON()), proposal);
              return route.fulfill({
                json: { ...state, contractHash: proposal.safeTxHash, nonceMatches: true },
              });
            }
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
          assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
          const savedArtwork = await page
            .getByTestId("saved-safe-card")
            .locator("svg.safe-icon")
            .innerHTML();
          await page.getByTestId("saved-safe-card").click();
          await settleAutomaticAccountReads(page);
          await page.getByTestId("native-balance").filter({ hasText: "1" }).waitFor();
          assert.equal(
            await page.locator(".overview-pending-empty strong").textContent(),
            "Queue unavailable",
          );
          const safeContext = page.getByTestId("safe-context");
          const safeIcon = await safeContext.locator("svg.safe-icon").boundingBox();
          assert.equal(await safeContext.locator("svg.safe-icon").innerHTML(), savedArtwork);
          assert.equal(
            await safeContext.locator("svg.safe-icon").getAttribute("aria-hidden"),
            "true",
          );
          const metadataBox = await safeContext.locator(".account-meta").boundingBox();
          const cornerRadii = await safeContext.evaluate((element) => {
            const styles = getComputedStyle(element);
            return ["--radius-panel", "--radius-control", "--radius-chip"].map((name) =>
              styles.getPropertyValue(name).trim(),
            );
          });
          assert.deepEqual(cornerRadii, ["10px", "6px", "4px"]);
          const safeName = await safeContext.locator("h2").boundingBox();
          assert.equal(
            await safeContext.locator(".safe-context-threshold").textContent(),
            "Threshold 2/2",
          );
          const visibleIdentity = await safeContext.evaluate((element) => {
            const name = element.querySelector(".safe-picker-desktop-name");
            const mobileName = element.querySelector(".safe-picker-mobile-trigger");
            const visibleName = name?.getClientRects().length ? name : mobileName;
            const chain = element.querySelector(".safe-context-chain");
            if (!visibleName || !chain) throw new Error("Visible account identity is unavailable");
            const range = document.createRange();
            range.selectNodeContents(visibleName);
            return {
              nameText: range.getBoundingClientRect().toJSON(),
              chain: chain.getBoundingClientRect().toJSON(),
            };
          });
          const chainLogo = await safeContext
            .locator(".safe-context-chain .asset-logo")
            .boundingBox();
          const addressCopy = safeContext.locator(".address-copy");
          const addressCopyBox = await addressCopy.boundingBox();
          const newTransactionBox = await page.getByTestId("new-transaction").boundingBox();
          assert.equal(
            await addressCopy.getAttribute("aria-label"),
            `Copy Safe address ${safe.slice(0, 6)}…${safe.slice(-4)}. Full address ${safe}`,
          );
          assert(
            safeIcon &&
              safeName &&
              chainLogo &&
              addressCopyBox &&
              newTransactionBox &&
              addressCopyBox.height >= 44 &&
              chainLogo.width === 20 &&
              chainLogo.height === 20 &&
              newTransactionBox.width >= 44 &&
              newTransactionBox.height >= 44 &&
              safeIcon.y < safeName.y + safeName.height &&
              safeIcon.y + safeIcon.height > safeName.y &&
              (width > 620 ||
                Math.abs(safeIcon.y + safeIcon.height / 2 - (safeName.y + safeName.height / 2)) <=
                  6),
            `${engine.name()}/${width}: account identity stays aligned and copy remains a 44px target`,
          );
          assert.ok(safeIcon && safeName && metadataBox);
          assert.equal(safeIcon.width, width > 620 ? 70 : 44);
          assert.equal(safeIcon.height, safeIcon.width);
          if (width > 620) {
            assert.ok(
              Math.abs(safeIcon.y + 3 - safeName.y) <= 1,
              "Avatar has the measured optical offset above the account name line box",
            );
            assert.ok(
              Math.abs(safeIcon.y + safeIcon.height + 3 - metadataBox.y - metadataBox.height) <= 1,
              "Avatar spans both identity rows with the same optical offset",
            );
          }
          assert.equal(await page.locator(".account-nav-count").count(), 0);
          const initialReads = calls.length;
          const initialBookmarks = await page.evaluate(() =>
            localStorage.getItem("safu.saved-safes.v1"),
          );
          await serial(
            ["overview", "assets", "transactions", "contacts", "settings"],
            async (section) => {
              await page.getByTestId(`account-${section}-nav`).click();
              await page
                .getByRole("heading", {
                  name:
                    section === "overview"
                      ? "Overview"
                      : section[0]?.toUpperCase() + section.slice(1),
                  exact: true,
                  level: 1,
                })
                .waitFor();
              assert.equal(
                await page.getByTestId(`account-${section}-nav`).getAttribute("aria-current"),
                "page",
              );
              assert.equal(
                await page.getByTestId("safe-context").locator("h2").innerText(),
                "Treasury",
              );
              assert.equal(await page.getByTestId("safe-nonce").innerText(), "7");
              assert.equal(
                await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
                true,
                `${engine.name()}/${width}/${section}: no horizontal overflow`,
              );
              if (section === "assets")
                await page
                  .getByTestId("native-asset-balance")
                  .filter({ hasText: "1 ETH" })
                  .waitFor();
              if (section === "settings")
                await page
                  .getByTestId("settings-extensions")
                  .getByText(/Extension observations are unavailable/)
                  .waitFor();
              if (section === "transactions") {
                await page.getByTestId("activity-tab-history").click();
                await page
                  .getByTestId("safe-activity-history")
                  .getByText("This network has no supported Safe index for transaction import.", {
                    exact: true,
                  })
                  .waitFor();
                await page.getByTestId("activity-tab-pending").click();
                await page
                  .getByTestId("safe-activity-pending")
                  .getByText("This network has no supported Safe index for transaction import.", {
                    exact: true,
                  })
                  .waitFor();
              }
              await page.screenshot({
                path: resolve(output, screenshotName(`${engine.name()}-${width}-${section}`)),
                fullPage: true,
              });
            },
          );
          assert.equal(
            calls.filter((path) => path !== "/api/safe-extensions").length,
            initialReads,
            "Section navigation preserves settled account and activity snapshots",
          );
          assert.equal(calls.filter((path) => path === "/api/safe-extensions").length, 1);
          await page.getByTestId("account-overview-nav").click();
          const receive = page.getByTestId("receive-transaction");
          await receive.click();
          await page.getByTestId("receive-dialog").waitFor();
          assert.equal(await page.getByTestId("receive-address").innerText(), safe);
          assert.equal(
            await page.getByTestId("receive-network").innerText(),
            "Local fixture · Chain 31337",
          );
          assert.equal(
            await page
              .getByTestId("receive-qr")
              .evaluate((element) => element.tagName.toLowerCase()),
            "svg",
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
          await page.screenshot({
            path: resolve(output, screenshotName(`${engine.name()}-${width}-receive`)),
          });
          await page.keyboard.press("Escape");
          assert.equal(
            await receive.evaluate((element) => element === document.activeElement),
            true,
          );
          await receive.click();
          await dismissBackdrop(page, "receive-dialog");
          assert.equal(
            await receive.evaluate((element) => element === document.activeElement),
            true,
            "Backdrop dismissal returns focus to Receive",
          );
          const trigger = page.getByTestId("new-transaction");
          await trigger.click();
          await page.getByTestId("new-transaction-dialog").waitFor();
          assert.equal(
            await page
              .getByTestId("new-send-tokens")
              .evaluate((element) => element === document.activeElement),
            true,
          );
          await page.screenshot({
            path: resolve(output, screenshotName(`${engine.name()}-${width}-new-transaction`)),
          });
          await page.keyboard.press("Escape");
          assert.equal(
            await trigger.evaluate((element) => element === document.activeElement),
            true,
          );
          await trigger.click();
          await dismissBackdrop(page, "new-transaction-dialog");
          assert.equal(
            await trigger.evaluate((element) => element === document.activeElement),
            true,
            "Backdrop dismissal returns focus to New transaction",
          );
          assert.equal(
            calls.length,
            initialReads + 1,
            "Dialogs add no calls after the one Settings observation",
          );
          await trigger.click();
          await page.getByTestId("import-proposal-action").click();
          await page.getByTestId("proposal-file").setInputFiles({
            name: "proposal.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(proposal)),
          });
          await page.getByTestId("import-proposal").click();
          await page.getByTestId("transaction-review").waitFor();
          const approvalManage = page.getByTestId("collection-manage");
          assert.equal(await approvalManage.getAttribute("open"), null);
          await approvalManage.locator(":scope > summary").click();
          assert.equal(await approvalManage.getAttribute("open"), "");
          await page.getByTestId("approval-files").waitFor({ state: "visible" });
          await page.waitForFunction(
            () =>
              document.querySelector<HTMLInputElement>("[data-testid=approval-files]")?.disabled ===
              false,
          );
          await page.getByTestId("approval-files").setInputFiles({
            name: "approvals.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(approvals)),
          });
          await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
          const afterReviewReads = calls.length;
          await serial(
            ["overview", "assets", "transactions", "contacts", "settings", "new"],
            async (destination) => {
              const invoker = page.getByTestId(
                destination === "new" ? "new-transaction" : `account-${destination}-nav`,
              );
              await invoker.click();
              await page.getByTestId("review-exit-dialog").waitFor();
              if (destination === "overview" || destination === "new")
                await dismissBackdrop(page, "review-exit-dialog");
              else await page.getByTestId("stay-on-review").click();
              assert.equal(
                await invoker.evaluate((element) => element === document.activeElement),
                true,
              );
              await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
              assert.equal(await page.getByTestId("transaction-review").isVisible(), true);
              assert.equal(
                (await page.getByTestId("proposal-hash").textContent())?.trim(),
                proposal.safeTxHash,
                "Cancelling navigation preserves the reviewed proposal and approvals",
              );
            },
          );
          assert.equal(calls.length, afterReviewReads, "Cancelled review navigation adds no reads");
          await page.getByTestId("account-assets-nav").click();
          await page.getByTestId("leave-review").click();
          await page.getByRole("heading", { name: "Assets", exact: true, level: 1 }).waitFor();
          assert.equal(await page.getByTestId("transaction-review").count(), 0);
          assert.equal(
            await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
            initialBookmarks,
          );
          assert.equal(wallet.length, 0);
          results.push({
            engine: engine.name(),
            width,
            identityGeometry: {
              icon: safeIcon,
              name: safeName,
              metadata: metadataBox,
              cornerRadii,
              visibleIdentity,
            },
            initialReads,
            totalReads: calls.length,
            sectionNavigationReads: 0,
            settingsExtensionReads: 1,
            dialogReads: 0,
            backdropDismissals: 4,
            protectedDestinations: 5,
            theme,
          });
        } finally {
          await context.close();
        }
      });
    } finally {
      await browser.close();
    }
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(wallet, []);
  const report = { theme, results, errors, external, walletCalls: wallet.length };
  await writeFile(resolve(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
