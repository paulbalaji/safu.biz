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
const feedbackCameraProfile = process.env.SAFU_RECEIVE_FEEDBACK_CAMERA === "1";
assert(
  process.env.SAFU_RECEIVE_FEEDBACK_CAMERA === undefined || feedbackCameraProfile,
  "SAFU_RECEIVE_FEEDBACK_CAMERA must be1 when set",
);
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
type FeedbackState = "idle" | "copied" | "copy-refused";
async function feedbackGeometry(page: Page, state: FeedbackState) {
  return page.getByTestId("receive-dialog").evaluate((element, selectedState) => {
    if (!(element instanceof HTMLDialogElement) || !element.open)
      throw new Error("Receive camera requires the current open dialog");
    const geometry = {
      rect(node: Element) {
        const bounds = node.getBoundingClientRect();
        return {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          right: bounds.right,
          bottom: bounds.bottom,
        };
      },
      required(selector: string) {
        const node = element.querySelector(selector);
        if (!node) throw new Error("Receive camera element missing");
        const bounds = geometry.rect(node),
          style = getComputedStyle(node);
        return {
          bounds,
          visible:
            bounds.width > 0 &&
            bounds.height > 0 &&
            style.visibility === "visible" &&
            style.display !== "none",
          withinViewport:
            bounds.x >= 0 &&
            bounds.y >= 0 &&
            bounds.right <= innerWidth + 1 &&
            bounds.bottom <= innerHeight + 1,
        };
      },
      success() {
        const node = element.querySelector('[data-testid="receive-copy-success"]');
        if (!(node instanceof HTMLElement)) throw new Error("Receive live status missing");
        const style = getComputedStyle(node);
        return {
          role: node.getAttribute("role"),
          text: node.textContent,
          hidden: node.hidden,
          ariaHidden: node.getAttribute("aria-hidden"),
          display: style.display,
          visibility: style.visibility,
          position: style.position,
          width: style.width,
          height: style.height,
          overflow: style.overflow,
          clipPath: style.clipPath,
          whiteSpace: style.whiteSpace,
          bounds: geometry.rect(node),
        };
      },
    };
    const focus = document.activeElement;
    return {
      state: selectedState,
      viewport: { width: innerWidth, height: innerHeight },
      visualViewport: window.visualViewport
        ? {
            width: window.visualViewport.width,
            height: window.visualViewport.height,
            offsetLeft: window.visualViewport.offsetLeft,
            offsetTop: window.visualViewport.offsetTop,
          }
        : null,
      dialog: geometry.rect(element),
      scroll: { height: element.scrollHeight, clientHeight: element.clientHeight },
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      focus: {
        tag: focus?.tagName ?? null,
        id: focus?.id ?? null,
        testId: focus?.getAttribute("data-testid") ?? null,
      },
      heading: geometry.required("h2"),
      close: geometry.required('[data-testid="close-receive-dialog"]'),
      network: geometry.required('[data-testid="receive-network"]'),
      address: geometry.required('[data-testid="receive-address"]'),
      qr: geometry.required('[data-testid="receive-qr"]'),
      networkNote: geometry.required(".dialog-body > p[id]"),
      copy: geometry.required('[data-testid="copy-receive-address"]'),
      copiedButton:
        selectedState === "copied"
          ? {
              text: element.querySelector('[data-testid="copy-receive-address"]')?.textContent,
              icon: geometry.required('[data-testid="copy-receive-address"] svg.ui-icon'),
              path: element
                .querySelector('[data-testid="copy-receive-address"] svg.ui-icon path')
                ?.getAttribute("d"),
            }
          : null,
      success: selectedState === "copied" ? geometry.success() : null,
      feedback:
        selectedState === "idle"
          ? null
          : geometry.required(
              selectedState === "copied"
                ? '[data-testid="receive-copy-success"]'
                : '[data-testid="receive-copy-error"]',
            ),
    };
  }, state);
}
const cameraLimits = {
  images: 28,
  perImageBytes: 2 * 1024 * 1024,
  aggregateBytes: 8 * 1024 * 1024,
};
const cameraReceipts: {
  path: string;
  role: "original" | "feedback";
  state: FeedbackState;
  bytes: number;
  width: number;
  height: number;
  sha256: string;
  written: boolean;
  geometry?: Awaited<ReturnType<typeof feedbackGeometry>>;
  idleGeometry?: Awaited<ReturnType<typeof feedbackGeometry>>;
}[] = [];
let cameraAttempts = 0,
  cameraBytes = 0,
  cameraCompleted = false;
async function saveCameraReceipt() {
  const text =
    JSON.stringify({
      profile: "receive-feedback-camera",
      completed: cameraCompleted,
      limits: cameraLimits,
      attempts: cameraAttempts,
      bytes: cameraBytes,
      images: cameraReceipts,
      scope:
        "Controlled software clipboard and viewport camera evidence only; no device, QR decode, current authority or production activation claim.",
    }) + "\n";
  assert(Buffer.byteLength(text) <= 64 * 1024, "Receive camera receipt <=64KiB");
  await writeFile(resolve(output, "feedback-camera.json"), text, { mode: 0o600 });
}
async function captureCamera(
  page: Page,
  path: string,
  role: "original" | "feedback",
  state: FeedbackState,
  geometry?: Awaited<ReturnType<typeof feedbackGeometry>>,
  idleGeometry?: Awaited<ReturnType<typeof feedbackGeometry>>,
) {
  assert(
    feedbackCameraProfile && cameraAttempts < cameraLimits.images,
    "Receive camera attempt cap28",
  );
  cameraAttempts++;
  try {
    const image = await page.screenshot({ fullPage: role === "original" });
    assert(image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")));
    assert.equal(image.toString("ascii", 12, 16), "IHDR");
    cameraBytes += image.byteLength;
    const receipt = {
      path,
      role,
      state,
      bytes: image.byteLength,
      width: image.readUInt32BE(16),
      height: image.readUInt32BE(20),
      sha256: createHash("sha256").update(image).digest("hex"),
      written: false,
      ...(geometry ? { geometry } : {}),
      ...(idleGeometry ? { idleGeometry } : {}),
    };
    cameraReceipts.push(receipt);
    if (geometry) {
      assert.equal(image.readUInt32BE(16), geometry.viewport.width);
      assert.equal(image.readUInt32BE(20), geometry.viewport.height);
    }
    assert(image.byteLength <= cameraLimits.perImageBytes, "Receive camera per-PNG cap2MiB");
    assert(cameraBytes <= cameraLimits.aggregateBytes, "Receive camera aggregate cap8MiB");
    await writeFile(path, image, { flag: "wx", mode: 0o600 });
    receipt.written = true;
  } finally {
    await saveCameraReceipt();
  }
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
            let idleGeometry: Awaited<ReturnType<typeof feedbackGeometry>> | undefined;
            async function feedbackCamera(state: FeedbackState) {
              const selected =
                width === 390
                  ? balanceMode === "loading" || balanceMode === "failed"
                  : balanceMode === "failed" && state !== "idle";
              if (!selected) {
                if (width === 1280 && balanceMode === "failed" && state === "idle")
                  idleGeometry = await feedbackGeometry(page, state);
                return;
              }
              const viewport = page.viewportSize();
              assert.deepEqual(viewport, { width, height: 960 });
              const beforeCamera = {
                api: calls.length,
                copies: copies.length,
                wallet: wallet.length,
              };
              const focusBefore = await page.evaluate(() => {
                const focus = document.activeElement;
                return {
                  tag: focus?.tagName ?? null,
                  id: focus?.id ?? null,
                  testId: focus?.getAttribute("data-testid") ?? null,
                };
              });
              try {
                if (width === 390) await page.setViewportSize({ width: 320, height: 960 });
                await page.evaluate(() => document.fonts.ready.then(() => undefined));
                await frames(page);
                assert.equal(await page.getByTestId("receive-address").innerText(), safe);
                assert.equal(
                  await page.getByTestId("receive-network").innerText(),
                  "Local fixture · Chain 31337",
                );
                assert.equal(
                  await page.getByTestId("receive-copy-success").count(),
                  state === "copied" ? 1 : 0,
                );
                assert.equal(
                  await page.getByTestId("receive-copy-error").count(),
                  state === "copy-refused" ? 1 : 0,
                );
                const geometry = await feedbackGeometry(page, state);
                if (state === "idle") idleGeometry = geometry;
                const cameraWidth = width === 390 ? 320 : width;
                const path = resolve(
                  output,
                  `${engine.name()}-${width}-${balanceMode}-${theme}-camera-${cameraWidth}-${state}.png`,
                );
                await captureCamera(
                  page,
                  path,
                  "feedback",
                  state,
                  geometry,
                  state === "copied" ? idleGeometry : undefined,
                );
                assert.equal(geometry.horizontalOverflow, false);
                if (state === "copied") {
                  assert(geometry.success && geometry.copiedButton && idleGeometry);
                  assert.equal(geometry.copiedButton.text?.trim(), "Copied");
                  assert.equal(geometry.copiedButton.path, "M5 12L10 17L19 7");
                  assert(
                    geometry.copiedButton.icon.visible && geometry.copiedButton.icon.withinViewport,
                    "Receive copied check stays visible",
                  );
                  assert.equal(geometry.success.role, "status");
                  assert.equal(geometry.success.text, "Address copied.");
                  assert.equal(geometry.success.hidden, false);
                  assert.notEqual(geometry.success.ariaHidden, "true");
                  assert.notEqual(geometry.success.display, "none");
                  assert.equal(geometry.success.visibility, "visible");
                  assert.equal(geometry.success.position, "absolute");
                  assert.equal(geometry.success.width, "1px");
                  assert.equal(geometry.success.height, "1px");
                  assert.equal(geometry.success.bounds.width, 1);
                  assert.equal(geometry.success.bounds.height, 1);
                  assert.equal(geometry.success.overflow, "hidden");
                  assert.equal(geometry.success.clipPath, "inset(50%)");
                  assert.equal(geometry.success.whiteSpace, "nowrap");
                  assert.deepEqual(geometry.viewport, idleGeometry.viewport);
                  assert.deepEqual(
                    {
                      dialog: geometry.dialog,
                      heading: geometry.heading.bounds,
                      close: geometry.close.bounds,
                      network: geometry.network.bounds,
                      address: geometry.address.bounds,
                      qr: geometry.qr.bounds,
                      networkNote: geometry.networkNote.bounds,
                      copy: geometry.copy.bounds,
                    },
                    {
                      dialog: idleGeometry.dialog,
                      heading: idleGeometry.heading.bounds,
                      close: idleGeometry.close.bounds,
                      network: idleGeometry.network.bounds,
                      address: idleGeometry.address.bounds,
                      qr: idleGeometry.qr.bounds,
                      networkNote: idleGeometry.networkNote.bounds,
                      copy: idleGeometry.copy.bounds,
                    },
                    "Receive copied state preserves idle geometry",
                  );
                }
                for (const observed of [
                  geometry.heading,
                  geometry.close,
                  geometry.network,
                  geometry.address,
                  geometry.qr,
                  geometry.networkNote,
                  geometry.copy,
                  ...(state === "copy-refused" && geometry.feedback ? [geometry.feedback] : []),
                ])
                  assert(
                    observed.visible && observed.withinViewport,
                    "Receive camera must show each required element within the viewport",
                  );
              } finally {
                if (width === 390) {
                  await page.setViewportSize({ width, height: 960 });
                  await frames(page);
                }
              }
              assert.deepEqual(
                { api: calls.length, copies: copies.length, wallet: wallet.length },
                beforeCamera,
                "Receive cameras add no API/wallet/copy work",
              );
              assert.deepEqual(
                await page.evaluate(() => {
                  const focus = document.activeElement;
                  return {
                    tag: focus?.tagName ?? null,
                    id: focus?.id ?? null,
                    testId: focus?.getAttribute("data-testid") ?? null,
                  };
                }),
                focusBefore,
                "Receive camera resizing preserves focus",
              );
            }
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
            if (feedbackCameraProfile) {
              await captureCamera(
                page,
                resolve(output, `${engine.name()}-${width}-${balanceMode}-${theme}.png`),
                "original",
                "idle",
              );
              await feedbackCamera("idle");
            } else {
              await page.screenshot({
                path: resolve(output, `${engine.name()}-${width}-${balanceMode}-${theme}.png`),
                fullPage: true,
              });
            }
            await page.getByTestId("copy-receive-address").click();
            await page.getByTestId("receive-copy-success").waitFor();
            assert.equal(copies.at(-1), safe);
            assert.equal(await page.locator(".copy-notice").count(), 0);
            assert.equal(await page.getByTestId("app-error").count(), 0);
            if (feedbackCameraProfile) await feedbackCamera("copied");
            await page.keyboard.press("Escape");
            assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
            await trigger.click();
            await verifyDialog(page);
            clipboardMode = "failed";
            await page.getByTestId("copy-receive-address").click();
            await page.getByTestId("receive-copy-error").waitFor();
            assert.equal(await page.getByTestId("app-error").count(), 0);
            assert.match(await page.getByTestId("receive-copy-error").innerText(), /copy manually/);
            if (feedbackCameraProfile) await feedbackCamera("copy-refused");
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
              const headerCopy = page.getByTestId("safe-context").locator(".address-copy");
              clipboardMode = "success";
              await headerCopy.click();
              await page.locator(".copy-notice").waitFor();
              clipboardMode = "failed";
              await headerCopy.click();
              await page
                .getByRole("alert")
                .filter({ hasText: "Could not copy the address." })
                .waitFor();
              assert.equal(
                await page.locator(".copy-notice").count(),
                0,
                "A failed copy cannot retain an earlier success notice",
              );
              const manualAddress = page.getByRole("textbox", {
                name: "Safe address for manual copy",
              });
              assert.equal(await manualAddress.inputValue(), safe);
              await headerCopy.focus();
              const tabToManualAddress = async (remaining: number): Promise<void> => {
                if (await manualAddress.evaluate((node) => node === document.activeElement)) return;
                if (remaining === 0) return;
                await page.keyboard.press("Tab");
                await tabToManualAddress(remaining - 1);
              };
              await tabToManualAddress(4);
              await frames(page);
              assert.equal(
                await manualAddress.evaluate((node) => node === document.activeElement),
                true,
                "Manual address is naturally keyboard reachable",
              );
              assert.deepEqual(
                await manualAddress.evaluate((node) => {
                  if (!(node instanceof HTMLTextAreaElement))
                    throw new Error("Manual address is a selectable text field");
                  return [node.readOnly, node.selectionStart, node.selectionEnd];
                }),
                [true, 0, safe.length],
              );
              assert.equal(await page.getByTestId("app-error").count(), 0);
              await page.screenshot({
                path: resolve(output, `${engine.name()}-${width}-header-copy-refused.png`),
                fullPage: false,
              });
              clipboardMode = "held";
              await headerCopy.click();
              assert(pendingCopy);
              assert.equal(await page.getByTestId("copy-error").count(), 0);
              assert.equal(await page.locator(".copy-notice").count(), 0);
              takePendingCopy().resolve();
              await page.locator(".copy-notice").waitFor();
              assert.equal(await page.getByTestId("copy-error").count(), 0);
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
              assert.equal(await page.getByTestId("copy-error").count(), 0);
              assert.equal(await page.locator(".copy-notice").innerText(), "Address copied.");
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
              assert.equal(await page.getByTestId("copy-error").count(), 0);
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
              assert.equal(await page.getByTestId("copy-error").count(), 0);
              assert.equal(await page.locator(".copy-notice").count(), 0);
              assert.equal(
                calls.length,
                beforeTabs,
                "Same-account tab roundtrip adds no API reads",
              );
              clipboardMode = "failed";
              await headerCopy.click();
              await page.getByTestId("copy-error").waitFor();
              await page.getByRole("link", { name: "Contacts", exact: true }).click();
              await page
                .getByRole("heading", { name: "Contacts", level: 1, exact: true })
                .waitFor();
              assert.equal(await page.getByTestId("copy-error").count(), 0);
              assert.equal(calls.length, beforeTabs, "Copy feedback adds no API reads");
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
  if (feedbackCameraProfile) {
    assert.equal(cameraAttempts, 28);
    assert.equal(cameraReceipts.length, 28);
    assert(cameraReceipts.every((image) => image.written));
    assert.equal(cameraReceipts.filter((image) => image.role === "original").length, 12);
    assert.equal(cameraReceipts.filter((image) => image.role === "feedback").length, 16);
    cameraCompleted = true;
    await saveCameraReceipt();
  }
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
