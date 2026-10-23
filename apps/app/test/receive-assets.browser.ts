import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import {
  settleAutomaticAccountReads,
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Actual built App and native dialog/history lifecycle; API and clipboard are controlled.
// No wallet permission, public provider, funds arrival or external QR-service claim.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const reportDirectory = process.env.SAFU_RECEIVE_REPORT;
assert(
  reportDirectory &&
    isAbsolute(reportDirectory) &&
    relative(project, reportDirectory).startsWith(".."),
);
const output = reportDirectory;
await mkdir(output, { recursive: true });
const dist = resolve(project, "apps/app/dist");
const safe = "0x1111111111111111111111111111111111111111";
const otherSafe = "0x2222222222222222222222222222222222222222";
const owners = [
  "0x3333333333333333333333333333333333333333",
  "0x4444444444444444444444444444444444444444",
];
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [],
  results: unknown[] = [];
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const file = resolve(dist, extname(pathname) ? `.${pathname}` : "index.html");
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const body = await readFile(file);
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    response
      .writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" })
      .end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const pathFor = (chainId: number, destination: string) => `/safes/${chainId}/${destination}/assets`;
async function serial<T>(values: readonly T[], run: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await run(value);
  }, Promise.resolve());
}
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function verifyDialog(page: Page, chainId = 31337, destination = safe) {
  await page.getByTestId("receive-dialog").waitFor();
  assert.equal(await page.getByTestId("receive-address").innerText(), destination);
  assert.equal(
    await page.getByTestId("receive-network").innerText(),
    `${chainId === 31337 ? "Local fixture" : "Second network"} · Chain ${chainId}`,
  );
  const svg = page.getByTestId("receive-qr");
  assert.equal(
    await svg.locator("title").textContent(),
    `Receive on ${chainId === 31337 ? "Local fixture" : "Second network"} at ${destination}`,
  );
  const matrix = await svg
    .locator("path")
    .evaluateAll((paths) => paths.map((path) => path.getAttribute("d")).join("|"));
  assert(matrix.length > 100);
  assert.equal(
    await page
      .getByTestId("close-receive-dialog")
      .evaluate((node) => node === document.activeElement),
    true,
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  return createHash("sha256").update(matrix).digest("hex");
}
try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await engine.launch();
    try {
      await serial([390, 1280], async (width) => {
        await serial(["loading", "zero", "failed"] as const, async (balanceMode) => {
          const theme = width === 1280 || balanceMode === "failed" ? "light" : "dark";
          const context = await browser.newContext({ viewport: { width, height: 960 } });
          const calls: string[] = [],
            copies: string[] = [];
          let clipboardMode: "success" | "failed" | "held" = "success";
          let pendingCopy: { resolve(): void; reject(): void } | undefined;
          function takePendingCopy() {
            const pending = pendingCopy;
            assert(pending, "Controlled clipboard call is waiting");
            pendingCopy = undefined;
            return pending;
          }
          let releaseBalance: (() => void) | undefined;
          let heldBalance = false;
          const balanceGate = new Promise<void>((done) => {
            releaseBalance = done;
          });
          try {
            await context.exposeFunction("receiveFixtureClipboard", (value: unknown) => {
              assert.equal(typeof value, "string");
              copies.push(String(value));
              if (clipboardMode === "failed")
                return Promise.reject(new Error("Controlled clipboard refusal"));
              if (clipboardMode === "held")
                return new Promise<void>((done, fail) => {
                  assert.equal(pendingCopy, undefined);
                  pendingCopy = {
                    resolve: done,
                    reject: () => fail(new Error("Controlled delayed refusal")),
                  };
                });
              return Promise.resolve();
            });
            await context.exposeFunction("receiveFixtureWallet", (value: unknown) => {
              wallet.push(value);
              throw new Error("Receive must not request a wallet");
            });
            const backChain = width === 1280 ? 31338 : 31337;
            const backSafe = width === 1280 ? safe : otherSafe;
            await context.addInitScript(
              ({ currentPath, previousPath, seededTheme, accounts }) => {
                // Seed a prior route before React boots; later Back/Forward are native browser navigation.
                history.replaceState(null, "", previousPath);
                history.pushState(null, "", currentPath);
                localStorage.setItem("safu.theme", seededTheme);
                localStorage.setItem(
                  "safu.saved-safes.v1",
                  JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: accounts }),
                );
                Reflect.set(window, "receiveClipboardSettled", 0);
                Object.defineProperty(navigator, "clipboard", {
                  configurable: true,
                  value: {
                    writeText(value: string) {
                      const bridge: unknown = Reflect.get(window, "receiveFixtureClipboard");
                      if (typeof bridge !== "function") throw new Error("Missing clipboard bridge");
                      return Promise.resolve(bridge(value)).finally(() =>
                        Reflect.set(
                          window,
                          "receiveClipboardSettled",
                          Number(Reflect.get(window, "receiveClipboardSettled")) + 1,
                        ),
                      );
                    },
                  },
                });
                Reflect.set(window, "ethereum", {
                  on() {},
                  removeListener() {},
                  request(value: unknown) {
                    const bridge: unknown = Reflect.get(window, "receiveFixtureWallet");
                    if (typeof bridge !== "function") throw new Error("Missing wallet bridge");
                    return bridge(value);
                  },
                });
              },
              {
                currentPath: pathFor(31337, safe),
                previousPath: pathFor(backChain, backSafe),
                seededTheme: theme,
                accounts: [
                  { chainId: 31337, safe, name: "Treasury" },
                  { chainId: backChain, safe: backSafe, name: "Other treasury" },
                ],
              },
            );
            await context.route("**/*", async (route) => {
              const url = new URL(route.request().url());
              if (url.origin !== origin) {
                external.push(url.href);
                return route.abort();
              }
              if (!url.pathname.startsWith("/api/")) return route.continue();
              calls.push(url.pathname);
              assert(calls.length <= 32, "Finite per-context read budget");
              assert.equal(route.request().method(), "GET");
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
                        name: "Second network",
                        nativeCurrencySymbol: "ETH",
                        nativeCurrencyDecimals: 18,
                      },
                    ],
                  },
                });
              if (url.pathname === "/api/discovery/chains")
                return route.fulfill({ json: { chainIds: [] } });
              const chainId = Number(url.searchParams.get("chainId"));
              const destination = url.searchParams.get("address") ?? url.searchParams.get("safe");
              assert([31337, 31338].includes(chainId));
              assert(destination === safe || destination === otherSafe);
              if (url.pathname === "/api/safe")
                return route.fulfill({
                  json: {
                    chainId,
                    safe: destination,
                    version: "1.5.0",
                    blockNumber: "123",
                    nonce: "7",
                    owners,
                    threshold: 2,
                  },
                });
              if (url.pathname === "/api/balance") {
                if (balanceMode === "loading" && !heldBalance) {
                  heldBalance = true;
                  await balanceGate;
                }
                if (route.request().failure()) return;
                return balanceMode === "failed"
                  ? route.fulfill({
                      status: 503,
                      json: {
                        error: {
                          code: "busy",
                          message: "Balance unavailable in this controlled fixture.",
                        },
                      },
                    })
                  : route.fulfill({
                      json: { chainId, safe: destination, blockNumber: "123", balance: "0" },
                    });
              }
              if (url.pathname === "/api/token-discovery")
                return route.fulfill({ status: 400, json: unsupportedTokenDiscoveryFixture(url) });
              if (url.pathname === "/api/safe-import")
                return route.fulfill({ json: unsupportedSafeImportFixture(url) });
              errors.push(`Unexpected API ${url.pathname}`);
              return route.fulfill({
                status: 404,
                json: { error: { code: "not_found", message: "Unexpected fixture request" } },
              });
            });
            const page = await context.newPage();
            page.setDefaultTimeout(10000);
            page.on("pageerror", (error) => errors.push(error.message));
            await page.goto(origin + pathFor(31337, safe));
            await page.getByRole("heading", { name: "Assets", level: 1, exact: true }).waitFor();
            await settleAutomaticAccountReads(page);
            const nativeBalance = page.getByTestId("native-asset-balance");
            if (balanceMode === "loading") {
              assert.equal(heldBalance, true);
              await nativeBalance.locator('[data-loading="Loading native balance"]').waitFor();
            } else {
              await nativeBalance
                .filter({ hasText: balanceMode === "zero" ? /^0 ETH$/ : /^Unavailable$/ })
                .waitFor();
            }
            await frames(page);
            const trigger = page.getByTestId("receive-transaction");
            assert.equal(await trigger.count(), 1);
            assert.equal(await trigger.isEnabled(), true);
            const bounds = await trigger.boundingBox();
            assert(bounds && bounds.height >= 44);
            const before = calls.length;
            await trigger.click();
            const matrix = await verifyDialog(page);
            assert.equal(calls.length, before, "Receive opens without another API read");
            await page.screenshot({
              path: resolve(output, `${engine.name()}-${width}-${balanceMode}-${theme}.png`),
              fullPage: true,
            });
            await page.getByTestId("copy-receive-address").click();
            await page.getByTestId("receive-copy-success").waitFor();
            assert.equal(copies.at(-1), safe);
            assert.equal(await page.locator(".copy-notice").count(), 0);
            assert.equal(await page.getByTestId("app-error").count(), 0);
            await page.keyboard.press("Escape");
            assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
            await trigger.click();
            await verifyDialog(page);
            clipboardMode = "failed";
            await page.getByTestId("copy-receive-address").click();
            await page.getByTestId("receive-copy-error").waitFor();
            assert.equal(await page.getByTestId("app-error").count(), 0);
            assert.match(await page.getByTestId("receive-copy-error").innerText(), /copy manually/);
            await page.getByTestId("close-receive-dialog").click();
            assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
            // Both completion outcomes must stay local to the dialog lifetime.
            await serial(["resolve", "reject"] as const, async (outcome) => {
              await trigger.click();
              await verifyDialog(page);
              clipboardMode = "held";
              await page.getByTestId("copy-receive-address").click();
              assert(pendingCopy);
              await page.getByTestId("close-receive-dialog").click();
              takePendingCopy()[outcome]();
              await page.waitForFunction(
                (count) => Number(Reflect.get(window, "receiveClipboardSettled")) >= count,
                copies.length,
              );
              await frames(page);
              assert.equal(await page.locator(".copy-notice").count(), 0);
              assert.equal(await page.getByTestId("app-error").count(), 0);
              await trigger.click();
              await verifyDialog(page);
              assert.equal(await page.getByTestId("receive-copy-success").count(), 0);
              assert.equal(await page.getByTestId("receive-copy-error").count(), 0);
              await page.keyboard.press("Escape");
            });
            assert.equal(
              calls.length,
              before,
              `Copy and dialog lifecycle add no API or wallet work: ${JSON.stringify(calls)}`,
            );
            if (balanceMode === "zero") {
              await serial(["resolve", "reject"] as const, async (outcome) => {
                await trigger.click();
                await verifyDialog(page);
                clipboardMode = "held";
                await page.getByTestId("copy-receive-address").click();
                assert(pendingCopy);
                await page.goBack();
                await page
                  .getByTestId("safe-context")
                  .locator(".address-copy")
                  .filter({ hasText: backSafe.slice(0, 6) })
                  .waitFor();
                await page
                  .getByTestId("safe-context")
                  .locator(".safe-context-chain")
                  .filter({ hasText: backChain === 31337 ? "Local fixture" : "Second network" })
                  .waitFor();
                await page
                  .getByRole("heading", { name: "Assets", level: 1, exact: true })
                  .waitFor();
                assert.equal(await page.getByTestId("receive-dialog").count(), 0);
                takePendingCopy()[outcome]();
                await page.waitForFunction(
                  (count) => Number(Reflect.get(window, "receiveClipboardSettled")) >= count,
                  copies.length,
                );
                await frames(page);
                assert.equal(await page.locator(".copy-notice").count(), 0);
                assert.equal(await page.getByTestId("app-error").count(), 0);
                await trigger.click();
                assert.notEqual(await verifyDialog(page, backChain, backSafe), matrix);
                assert.equal(await page.getByTestId("receive-copy-success").count(), 0);
                assert.equal(await page.getByTestId("receive-copy-error").count(), 0);
                clipboardMode = "success";
                await page.getByTestId("copy-receive-address").click();
                await page.getByTestId("receive-copy-success").waitFor();
                assert.equal(copies.at(-1), backSafe);
                await page.keyboard.press("Escape");
                await page.goForward();
                await page
                  .getByTestId("safe-context")
                  .locator(".address-copy")
                  .filter({ hasText: safe.slice(0, 6) })
                  .waitFor();
                await page
                  .getByTestId("safe-context")
                  .locator(".safe-context-chain")
                  .filter({ hasText: "Local fixture" })
                  .waitFor();
                await page
                  .getByRole("heading", { name: "Assets", level: 1, exact: true })
                  .waitFor();
              });
              // The shared header copy must also fence account/route changes and newer attempts.
              clipboardMode = "held";
              await page.getByTestId("safe-context").locator(".address-copy").click();
              assert(pendingCopy);
              clipboardMode = "success";
              await page.getByTestId("safe-context").locator(".address-copy").click();
              await page.locator(".copy-notice").waitFor();
              takePendingCopy().reject();
              await page.waitForFunction(
                (count) => Number(Reflect.get(window, "receiveClipboardSettled")) >= count,
                copies.length,
              );
              await frames(page);
              assert.equal(await page.getByTestId("app-error").count(), 0);
              clipboardMode = "held";
              await page.getByTestId("safe-context").locator(".address-copy").click();
              assert(pendingCopy);
              await page.goBack();
              await page.getByRole("heading", { name: "Assets", level: 1, exact: true }).waitFor();
              takePendingCopy().reject();
              await page.waitForFunction(
                (count) => Number(Reflect.get(window, "receiveClipboardSettled")) >= count,
                copies.length,
              );
              await frames(page);
              assert.equal(await page.locator(".copy-notice").count(), 0);
              assert.equal(await page.getByTestId("app-error").count(), 0);
              await settleAutomaticAccountReads(page);
              // Returning to the same URL must not revive feedback from an abandoned route.
              const beforeTabs = calls.length;
              const originalUrl = page.url();
              clipboardMode = "held";
              await page.getByTestId("safe-context").locator(".address-copy").click();
              assert(pendingCopy);
              await page.getByRole("link", { name: "Contacts", exact: true }).click();
              await page
                .getByRole("heading", { name: "Contacts", level: 1, exact: true })
                .waitFor();
              await page.getByRole("link", { name: "Assets", exact: true }).click();
              await page.getByRole("heading", { name: "Assets", level: 1, exact: true }).waitFor();
              assert.equal(page.url(), originalUrl);
              takePendingCopy().reject();
              await page.waitForFunction(
                (count) => Number(Reflect.get(window, "receiveClipboardSettled")) >= count,
                copies.length,
              );
              await frames(page);
              assert.equal(
                await page.getByTestId("app-error").count(),
                0,
                "Abandoned copy cannot report failure after a tab roundtrip",
              );
              assert.equal(await page.locator(".copy-notice").count(), 0);
              assert.equal(
                calls.length,
                beforeTabs,
                "Same-account tab roundtrip adds no API reads",
              );
            }
            results.push({
              engine: engine.name(),
              width,
              theme,
              balanceMode,
              apiReads: calls.length,
              copies: copies.length,
              matrix,
              coldAssetsReceive: true,
            });
          } finally {
            releaseBalance?.();
            pendingCopy?.resolve();
            await context.close();
          }
        });
      });
    } finally {
      await browser.close();
    }
  });
  assert.equal(results.length, 12);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(wallet, []);
  await writeFile(
    resolve(output, "results.json"),
    JSON.stringify({ results, errors, external, wallet }, null, 2) + "\n",
  );
  console.log(
    "Assets Receive checks passed: 12 cold-route contexts, scoped QR/address, clipboard refusal and late-result fences, zero additional receive API/wallet calls.",
  );
} finally {
  server.closeAllConnections();
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
}
