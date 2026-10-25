import {
  openAccountSection,
  openActivityCategory,
  openTransactionAction,
} from "./account-ui-fixture.js";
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
  type Page,
  type Locator,
} from "playwright";
import { createProposal, parseProposal, safeTypedData } from "@safu/core";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Actual built app and native browser events, controlled read API, genuine
// public-key fixture approvals. No real wallet, provider, source or EVM proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_DIALOG_FOCUS_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_DIALOG_FOCUS_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_DIALOG_FOCUS_SCREENSHOTS to an absolute scratch directory outside the repo",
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
const bookmarks = {
  schemaVersion: bookmarkKey,
  safes: [
    { chainId: 31337, safe, name: "Treasury" },
    { chainId: 31337, safe: other, name: "Operations" },
  ],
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
let browser: Browser;
let engine = "";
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
async function start(
  name: string,
  width: number,
  acceptedSeed = true,
  walletMode: "trap" | "reject" | "owner" = "trap",
): Promise<Fixture> {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    acceptDownloads: true,
  });
  await context.exposeFunction("dialogFixtureWallet", (input: unknown) => {
    wallet.push(input);
    return null;
  });
  await context.addInitScript(
    (seed) => {
      localStorage.setItem(seed.bookmarkKey, JSON.stringify(seed.bookmarks));
      if (seed.acceptedSeed) sessionStorage.setItem(seed.submissionKey, seed.accepted);
      const listeners = new Map<string, Set<(value: unknown) => void>>();
      Reflect.set(window, "ethereum", {
        on(event: string, listener: (value: unknown) => void) {
          const entries = listeners.get(event) ?? new Set();
          entries.add(listener);
          listeners.set(event, entries);
        },
        removeListener(event: string, listener: (value: unknown) => void) {
          listeners.get(event)?.delete(listener);
        },
        async request(input: { method: string }) {
          const bridge: unknown = Reflect.get(window, "dialogFixtureWallet");
          if (typeof bridge !== "function") throw new Error("Missing controlled wallet ledger");
          await bridge(input);
          if (seed.walletMode === "reject")
            throw Object.assign(new Error("Fixture permission rejected"), { code: 4001 });
          if (seed.walletMode === "owner") {
            if (input.method === "eth_requestAccounts" || input.method === "eth_accounts")
              return [seed.owner];
            if (input.method === "eth_chainId") return "0x7a69";
          }
          throw new Error("Unexpected controlled wallet method");
        },
      });
      window.addEventListener("dialog-fixture-disconnect", () =>
        listeners
          .get("disconnect")
          ?.forEach((listener) => listener({ code: 4900, message: "Fixture disconnected" })),
      );
    },
    {
      bookmarkKey,
      submissionKey,
      bookmarks,
      accepted,
      acceptedSeed,
      walletMode,
      owner: alice.address,
    },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(requests.length < 512, "Bounded controlled API ledger");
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
          ],
        },
      });
    if (url.pathname === "/api/discovery/chains") return route.fulfill({ json: { chainIds: [] } });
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
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({
        json: {
          chainId: state.chainId,
          safe: url.searchParams.get("safe"),
          source: "alchemy-token-api",
          retrievedAt: "2026-10-16T00:00:00Z",
          candidates: [],
          nextPageKey: null,
          examined: 0,
          skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
          labelsIncomplete: false,
        },
      });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({
        json: {
          schemaVersion: "safu.safe-import.v1",
          chainId: state.chainId,
          safe: url.searchParams.get("safe"),
          kind: url.searchParams.get("kind"),
          offset: Number(url.searchParams.get("offset")),
          source: "safe-transaction-service",
          retrievedAt: new Date().toISOString(),
          status: "unsupported",
          coverage: "source-page",
          rows: [],
          examined: 0,
          rejected: 0,
          duplicates: 0,
          hasMore: false,
          nextOffset: null,
        },
      });
    if (url.pathname === "/api/proposal/inspect") {
      const input = parseProposal(route.request().postDataJSON());
      return route.fulfill({
        json: { ...state, safe: input.safe, contractHash: input.safeTxHash, nonceMatches: true },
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
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-overview").waitFor();
  await page
    .locator('[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]')
    .getByText("Asset sources", { exact: true })
    .waitFor();
  await openActivityCategory(page, "history");
  await page
    .getByTestId("safe-activity-history")
    .getByText("This network has no supported Safe index for transaction import.", { exact: true })
    .waitFor();
  await openAccountSection(page, "overview");
  await frames(page);
  return { context, page, name };
}
async function openReview(page: Page) {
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
  // App focuses the new view's heading in an effect. Wait for that transition
  // before assigning a keyboard target; visibility alone can precede the focus.
  await page.waitForFunction(
    () =>
      document.activeElement === document.querySelector('[data-testid="transaction-review"] h1'),
  );
}
async function collect(page: Page, scenario: string) {
  await openReview(page);
  try {
    const approvalManage = page.getByTestId("collection-manage");
    assert.equal(await approvalManage.getAttribute("open"), null);
    await approvalManage.locator(":scope > summary").focus();
    assert.equal(
      await approvalManage
        .locator(":scope > summary")
        .evaluate((node) => node === document.activeElement),
      true,
    );
    await page.keyboard.press("Enter");
    await page.locator('[data-testid="collection-manage"][open]').waitFor();
    assert.equal(await approvalManage.getAttribute("open"), "");
    // Use the native chooser so the same enabled/visible/stable checks apply
    // as when an owner selects approvals; setInputFiles bypasses those checks.
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByTestId("approval-files").click(),
    ]);
    await chooser.setFiles({
      name: "approvals.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(approvals)),
    });
    await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await frames(page);
  } catch (failure) {
    const state = await page
      .evaluate(() => ({
        url: location.href,
        disabled:
          document.querySelector<HTMLInputElement>('[data-testid="approval-files"]')?.disabled ??
          null,
        count: document.querySelector('[data-testid="approval-count"]')?.textContent ?? null,
        snapshot: document.querySelector('[data-testid="approval-snapshot"]')?.textContent ?? null,
        error: document.querySelector('[data-testid="approval-error"]')?.textContent ?? null,
      }))
      .catch((diagnosticFailure: unknown) => ({ diagnosticError: String(diagnosticFailure) }));
    console.error(JSON.stringify({ approvalCollectionFailure: { scenario, engine, state } }));
    throw failure;
  }
}
async function acceptedRetained(page: Page) {
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), submissionKey), accepted);
  assert.equal(
    await page.getByTestId("submission-hash").inputValue(),
    numberToHex(777, { size: 32 }),
  );
}
async function retained(page: Page, acceptedSeed = true) {
  assert.equal(await page.getByTestId("transaction-review").count(), 1);
  assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  if (acceptedSeed) await acceptedRetained(page);
}
const focusResults: unknown[] = [];
type Mode =
  | "pointer-close"
  | "pointer-escape"
  | "keyboard-close"
  | "keyboard-escape"
  | "pointer-backdrop";
const modes: readonly Mode[] = [
  "pointer-close",
  "pointer-escape",
  "keyboard-close",
  "keyboard-escape",
  "pointer-backdrop",
];
async function clickBackdrop(page: Page, dialog: Locator) {
  const bounds = await dialog.boundingBox();
  assert.ok(bounds, "Open dialog has native bounds");
  const inside = { x: bounds.x + 3, y: bounds.y + 3 };
  const outside = { x: 2, y: 2 };
  assert.ok(
    outside.x < bounds.x || outside.y < bounds.y,
    "Fixture has an actual backdrop point outside the dialog",
  );
  await page.mouse.click(inside.x, inside.y);
  assert.equal(await dialog.isVisible(), true, "Clicking dialog padding does not dismiss it");
  await dialog.locator("h2").click();
  assert.equal(await dialog.isVisible(), true, "Clicking dialog content does not dismiss it");
  await page.mouse.move(inside.x, inside.y);
  await page.mouse.down();
  await page.mouse.move(outside.x, outside.y);
  await page.mouse.up();
  assert.equal(await dialog.isVisible(), true, "Dragging out from the dialog does not dismiss it");
  await page.mouse.move(outside.x, outside.y);
  await page.mouse.down();
  await page.mouse.move(inside.x, inside.y);
  await page.mouse.up();
  assert.equal(await dialog.isVisible(), true, "Dragging in from the backdrop does not dismiss it");
  await page.mouse.click(outside.x, outside.y);
}
async function cancel(
  page: Page,
  invoker: Locator,
  kind: "wallet" | "reset" | "picker",
  mode: Mode,
  name: string,
) {
  const before = requests.length,
    walletBefore = wallet.length;
  const previousUrl = page.url();
  const previousBookmarks = await page.evaluate((key) => localStorage.getItem(key), bookmarkKey);
  if (mode.startsWith("keyboard")) {
    await invoker.focus();
    await page.keyboard.press("Enter");
  } else await invoker.click();
  const dialog = page.getByTestId(
    kind === "wallet"
      ? "wallet-chooser"
      : kind === "picker"
        ? "safe-picker"
        : "activity-reset-dialog",
  );
  await dialog.waitFor();
  await page.locator(".brand").focus();
  if (kind === "picker") {
    assert.equal(
      await page.locator(".brand").evaluate((element) => element === document.activeElement),
      true,
      "The Safe dropdown leaves the page interactive",
    );
    const triggerBounds = await invoker.boundingBox();
    const panelBounds = await dialog.boundingBox();
    assert.ok(triggerBounds && panelBounds);
    const viewport = page.viewportSize();
    assert.ok(viewport);
    if (viewport.width >= 768)
      assert.ok(
        Math.abs(panelBounds.x - triggerBounds.x) < 16,
        "The Safe dropdown is anchored to its invoking control",
      );
    assert.ok(panelBounds.x >= 0 && panelBounds.x + panelBounds.width <= viewport.width);
    await dialog.getByTestId("safe-picker-search").focus();
  } else {
    // Signing and destructive reset remain native modals with an inert background.
    assert.equal(
      await dialog.evaluate((element) => element.contains(document.activeElement)),
      true,
      "Modal keeps focus inside",
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await dialog.evaluate(
        (element) =>
          element.contains(document.activeElement) || document.activeElement === document.body,
      ),
      true,
      "Tab cannot focus an inert page control outside the native dialog",
    );
  }
  if (mode === "pointer-backdrop") await clickBackdrop(page, dialog);
  else if (mode.endsWith("escape")) await page.keyboard.press("Escape");
  else {
    const button = page.getByTestId(
      kind === "wallet"
        ? "close-wallet-chooser"
        : kind === "picker"
          ? "close-safe-picker"
          : "cancel-activity-reset",
    );
    if (mode.startsWith("keyboard")) {
      await button.focus();
      await page.keyboard.press("Enter");
    } else await button.click();
  }
  await dialog.waitFor({ state: "hidden" });
  await frames(page);
  const active = await page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    testid: document.activeElement?.getAttribute("data-testid"),
    text: document.activeElement?.textContent?.slice(0, 80),
  }));
  const focused = await invoker.evaluate((element) => element === document.activeElement);
  const requestDelta = requests.slice(before, before + 4);
  focusResults.push({
    engine,
    name,
    mode,
    focused,
    active,
    newRequests: requests.length - before,
    requestDelta,
    newWalletCalls: wallet.length - walletBefore,
  });
  assert.equal(
    requests.length,
    before,
    `${engine} ${name} ${mode}: Dialog cancellation makes no HTTP reads ${JSON.stringify(requestDelta)}`,
  );
  assert.equal(wallet.length, walletBefore, "Dialog cancellation never requests wallet permission");
  assert.equal(page.url(), previousUrl, "Dialog cancellation cannot change the account route");
  assert.equal(
    await page.evaluate((key) => localStorage.getItem(key), bookmarkKey),
    previousBookmarks,
    "Dialog cancellation cannot change saved accounts",
  );
  assert.equal(
    focused,
    true,
    `${engine} ${name} ${mode}: invoker focus lost ${JSON.stringify(active)}`,
  );
}
async function cancellations(
  page: Page,
  invoker: Locator,
  kind: "wallet" | "reset" | "picker",
  name: string,
  check: () => Promise<void>,
) {
  await modes.reduce<Promise<void>>(async (previous, mode) => {
    await previous;
    await cancel(page, invoker, kind, mode, name);
    await check();
  }, Promise.resolve());
}
async function account(
  width: number,
  kind: "header" | "owner" | "contextual" | "change" | "reset" | "picker",
) {
  const acceptedSeed = kind !== "contextual",
    { page, context } = await start(
      `${engine}-${kind}-${width}`,
      width,
      acceptedSeed,
      kind === "change" ? "reject" : "trap",
    );
  try {
    await collect(page, `${engine}-${kind}-${width}`);
    let invoker: Locator;
    if (kind === "reset") {
      await page.evaluate(() => {
        localStorage.setItem("safu.safe-activity.v1", "{broken");
        window.dispatchEvent(new StorageEvent("storage", { key: "safu.safe-activity.v1" }));
      });
      invoker = page.getByTestId("reset-unreadable-activity");
    } else if (kind === "picker") {
      invoker = page.getByTestId(width < 768 ? "safe-picker-trigger" : "account-switcher");
    } else if (kind === "owner") {
      const disclosure = page.getByTestId("owner-approval-disclosure");
      if ((await disclosure.getAttribute("open")) === null)
        await disclosure.locator("summary").click();
      await frames(page);
      invoker = page
        .getByTestId("owner-approval")
        .getByRole("button", { name: "Connect wallet", exact: true });
    } else if (kind === "contextual") invoker = page.getByTestId("execution-connect-wallet");
    else if (kind === "change") {
      await page.getByTestId("connect-wallet").click();
      await page.getByTestId("wallet-option").click();
      await page.getByTestId("wallet-chooser").waitFor({ state: "hidden" });
      await page.getByTestId("app-error").waitFor();
      invoker = page.getByTestId("connect-wallet");
    } else invoker = page.getByTestId("connect-wallet");
    await cancellations(
      page,
      invoker,
      kind === "reset" ? "reset" : kind === "picker" ? "picker" : "wallet",
      `${kind}-${width}`,
      async () => {
        await retained(page, acceptedSeed);
        if (kind === "reset")
          assert.equal(
            await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
            "{broken",
            "Cancellation cannot reset snapshots",
          );
      },
    );
    await page.screenshot({ path: resolve(reportDirectory, `${engine}-${kind}-${width}.png`) });
  } finally {
    await context.close();
  }
}
async function importer(width: number, kind: "home" | "import" | "reconnect") {
  const { page, context } = await start(
    `${engine}-${kind}-${width}`,
    width,
    true,
    kind === "reconnect" ? "owner" : "trap",
  );
  try {
    if (width < 768) await page.locator(".mobile-home").click();
    else await page.getByTestId("account-home").click();
    let invoker: Locator;
    if (kind === "home") invoker = page.getByTestId("discover-wallet");
    else {
      await page.getByTestId("add-safe").click();
      if (kind === "reconnect") {
        await page.getByTestId("discover-from-import").click();
        const metadataResponse = page.waitForResponse(
          (response) =>
            response.url() === `${origin}/api/discovery/chains` &&
            response.request().method() === "GET",
        );
        await page.getByTestId("wallet-option").click();
        assert.equal((await metadataResponse).status(), 200);
        // Finish empty discovery setup before measuring the disconnected invoker.
        await page
          .getByTestId("discovery-progress")
          .filter({ hasText: "Checked 0 of 0 networks" })
          .waitFor();
        await page.evaluate(() => window.dispatchEvent(new Event("dialog-fixture-disconnect")));
        invoker = page.locator("main").getByRole("button", { name: "Connect wallet", exact: true });
      } else invoker = page.getByTestId("discover-from-import");
    }
    await cancellations(page, invoker, "wallet", `${kind}-${width}`, async () =>
      acceptedRetained(page),
    );
    await page.screenshot({ path: resolve(reportDirectory, `${engine}-${kind}-${width}.png`) });
  } finally {
    await context.close();
  }
}
const cases = {
  header: (width: number) => account(width, "header"),
  owner: (width: number) => account(width, "owner"),
  contextual: (width: number) => account(width, "contextual"),
  change: (width: number) => account(width, "change"),
  reset: (width: number) => account(width, "reset"),
  picker: (width: number) => account(width, "picker"),
  home: (width: number) => importer(width, "home"),
  import: (width: number) => importer(width, "import"),
  reconnect: (width: number) => importer(width, "reconnect"),
};
try {
  const requestedEngine = process.env.SAFU_DIALOG_FOCUS_ENGINE,
    requestedCase = process.env.SAFU_DIALOG_FOCUS_CASE;
  if (requestedEngine)
    assert.ok(["chromium", "webkit"].includes(requestedEngine), "Choose chromium or webkit");
  if (requestedCase) assert.ok(Object.hasOwn(cases, requestedCase), "Choose a known dialog case");
  await Object.entries({ chromium, webkit })
    .filter(([name]) => !requestedEngine || name === requestedEngine)
    .reduce<Promise<void>>(async (previous, [name, type]) => {
      await previous;
      engine = name;
      browser = await type.launch();
      try {
        await [320, 390, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
          await previousWidth;
          await Object.entries(cases)
            .filter(([caseName]) => !requestedCase || caseName === requestedCase)
            .reduce<Promise<void>>(async (previousCase, [, run]) => {
              await previousCase;
              await run(width);
            }, Promise.resolve());
        }, Promise.resolve());
      } finally {
        await browser.close();
      }
    }, Promise.resolve());
  assert.equal(
    focusResults.length,
    (requestedEngine ? 1 : 2) * (requestedCase ? 1 : Object.keys(cases).length) * 3 * modes.length,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  await writeFile(
    resolve(reportDirectory, "results.json"),
    JSON.stringify({ dist, focusResults, requests, wallet, external, errors }, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      cancellations: focusResults.length,
      controlledApiCalls: requests.length,
      walletSetupCalls: wallet.length,
      externalRequests: external.length,
      errors: errors.length,
    }),
  );
} finally {
  server.close();
  await once(server, "close");
}
