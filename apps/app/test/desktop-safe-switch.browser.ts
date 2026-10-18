import { openTransactionAction } from "./account-ui-fixture.js";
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
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Actual built app and native browser events, controlled read API, genuine
// public-key fixture approvals. No real wallet, provider, source or EVM proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_DESKTOP_SWITCH_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_DESKTOP_SWITCH_SCREENSHOTS;
const engine = process.env.SAFU_DESKTOP_SWITCH_BROWSER ?? "chromium";
if (engine !== "chromium" && engine !== "webkit")
  throw new Error("Choose chromium or webkit for the desktop Safe switching checks");
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_DESKTOP_SWITCH_SCREENSHOTS to an absolute scratch directory outside the repo",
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
interface HeldSafeRead {
  address: string;
  started: Promise<void>;
  release(): void;
}
const heldSafeReads = new Map<
  string,
  HeldSafeRead & { markStarted(): void; wait: Promise<void> }
>();
function holdSafeRead(scenario: string, address: string): HeldSafeRead {
  let markStarted = () => {};
  let release = () => {};
  const started = new Promise<void>((done) => {
    markStarted = done;
  });
  const wait = new Promise<void>((done) => {
    release = done;
  });
  const held = { address, started, release, markStarted, wait };
  heldSafeReads.set(scenario, held);
  return held;
}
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
const browser = await (engine === "webkit" ? webkit : chromium).launch();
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
    { bookmarkKey, submissionKey, bookmarks, accepted },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(requests.length < 128, "Bounded controlled API ledger");
    requests.push({
      scenario: name,
      path: url.pathname,
      address: url.searchParams.get("address") ?? url.searchParams.get("safe"),
    });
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
    const state = {
      chainId: 31337,
      safe: url.searchParams.get("address") ?? safe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "7",
      owners: [alice.address, bob.address],
      threshold: 2,
    };
    if (url.pathname === "/api/safe") {
      const held = heldSafeReads.get(name);
      if (held?.address === state.safe) {
        heldSafeReads.delete(name);
        held.markStarted();
        await held.wait;
      }
      return route.fulfill({ json: state });
    }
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
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-overview").waitFor();
  await settleAutomaticAccountReads(page);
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
}
async function collect(page: Page) {
  await openReview(page);
  await page.getByTestId("approval-files").setInputFiles({
    name: "approvals.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(approvals)),
  });
  await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
  await frames(page);
}
async function acceptedRetained(page: Page) {
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), submissionKey), accepted);
  assert.equal(
    await page.getByTestId("submission-hash").inputValue(),
    numberToHex(777, { size: 32 }),
  );
}
async function retained(page: Page) {
  assert.equal(await page.getByTestId("transaction-review").count(), 1);
  assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  await acceptedRetained(page);
}
const sidebar = (page: Page, name: string) =>
  page.getByRole("button", { name: `Open ${name}`, exact: true });
async function confirmDialog(page: Page, before: number) {
  await sidebar(page, "Operations").click();
  await frames(page);
  assert.equal(
    await page.getByTestId("safe-picker-confirm").count(),
    1,
    "Desktop switching must confirm before clearing undownloaded approvals",
  );
  assert.equal(requests.length, before, "Opening confirmation makes no requests");
  assert.equal(
    await page.getByTestId("safe-picker-confirm-target").locator("code").textContent(),
    other,
  );
  await retained(page);
}
async function sameAccount() {
  const { page, context } = await start("current");
  try {
    await collect(page);
    const before = requests.length;
    await sidebar(page, "Treasury").focus();
    await page.keyboard.press("Enter");
    await frames(page);
    assert.equal(requests.length, before, "Current desktop account selection makes no requests");
    assert.equal(await page.getByTestId("safe-picker").count(), 0);
    await retained(page);
    results.push({ scenario: "current", requests: requests.length - before, preserved: "2 / 2" });
  } finally {
    await context.close();
  }
}
async function cancellation() {
  const { page, context } = await start("stay");
  try {
    await collect(page);
    const before = requests.length;
    await confirmDialog(page, before);
    await page.screenshot({ path: resolve(reportDirectory, "desktop-confirm-1280.png") });
    await page.getByTestId("stay-on-safe").click();
    await frames(page);
    await retained(page);
    assert.equal(
      await sidebar(page, "Operations").evaluate((element) => element === document.activeElement),
      true,
      "Closing desktop confirmation restores its invoking control",
    );
    await confirmDialog(page, before);
    await page.getByTestId("close-safe-picker").click();
    await frames(page);
    await retained(page);
    await confirmDialog(page, before);
    await page.keyboard.press("Escape");
    await frames(page);
    await retained(page);
    assert.equal(requests.length, before);
    assert.equal(await page.getByTestId("safe-picker").count(), 0);
    assert.equal(
      await sidebar(page, "Operations").evaluate((element) => element === document.activeElement),
      true,
      "Closing desktop confirmation restores its invoking control",
    );
    results.push({
      scenario: "stay",
      methods: ["Stay", "Close", "Escape"],
      requests: 0,
      preserved: "2 / 2",
    });
  } finally {
    await context.close();
  }
}
async function explicitSwitch() {
  const { page, context } = await start("confirm");
  try {
    await collect(page);
    const before = requests.length;
    await confirmDialog(page, before);
    await page.getByTestId("switch-safe").focus();
    await page.keyboard.press("Enter");
    await page.getByTestId("account-overview").waitFor();
    await frames(page);
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(await page.getByTestId("safe-picker").count(), 0);
    await settleAutomaticAccountReads(page);
    const switched = requests.slice(before);
    assert.deepEqual(
      switched.map((request) => request.path).sort(),
      [
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/safe-import",
        "/api/safe-import",
      ].sort(),
    );
    assert.ok(switched.every((request) => request.address === other));
    assert.equal(
      await page.evaluate((key) => sessionStorage.getItem(key), submissionKey),
      accepted,
    );
    // Home/Manage must still open the last selected address instead of treating it as a no-op.
    await page.getByTestId("account-home").click();
    let count = requests.length;
    await sidebar(page, "Operations").click();
    await page.getByTestId("account-overview").waitFor();
    await settleAutomaticAccountReads(page);
    await frames(page);
    assert.deepEqual(
      requests
        .slice(count)
        .map((request) => request.path)
        .sort(),
      ["/api/safe", "/api/balance"].sort(),
    );
    await page.getByTestId("manage-safes-nav").click();
    count = requests.length;
    await sidebar(page, "Operations").click();
    await page.getByTestId("account-overview").waitFor();
    await settleAutomaticAccountReads(page);
    await frames(page);
    assert.deepEqual(
      requests
        .slice(count)
        .map((request) => request.path)
        .sort(),
      ["/api/safe", "/api/balance"].sort(),
    );
    assert.equal(
      await page.evaluate((key) => sessionStorage.getItem(key), submissionKey),
      accepted,
    );
    results.push({
      scenario: "confirm",
      switchAccountReads: 2,
      switchAutomaticReads: { tokenDiscovery: 1, importPages: 2 },
      homeAndManageEachRead: 2,
      acceptedHashRetained: true,
    });
  } finally {
    await context.close();
  }
}
async function stableTransition() {
  const scenario = "stable-transition";
  const { page, context } = await start(scenario);
  const held = holdSafeRead(scenario, other);
  try {
    const geometry = async () => {
      const [header, sidebarBounds, main] = await Promise.all([
        page.locator(".app-header").boundingBox(),
        page.locator(".sidebar").boundingBox(),
        page.locator(".main-content").boundingBox(),
      ]);
      assert.ok(header);
      assert.ok(sidebarBounds);
      assert.ok(main);
      return {
        header: { x: header.x, y: header.y, width: header.width },
        sidebar: { x: sidebarBounds.x, y: sidebarBounds.y, width: sidebarBounds.width },
        main: { x: main.x, y: main.y, width: main.width },
      };
    };
    const before = await geometry();
    await sidebar(page, "Operations").click();
    await held.started;
    await page.getByTestId("account-loading-workspace").waitFor();
    assert.deepEqual(await geometry(), before, "Account switching keeps the outer workspace fixed");
    assert.equal(await page.getByTestId("account-switcher").getByText("Operations").count(), 1);
    assert.equal(await page.getByTestId("safe-context").getByText("0x2222…2222").count(), 1);
    assert.equal(await page.getByTestId("new-transaction").isDisabled(), true);
    assert.equal(await page.getByTestId("connect-wallet").isDisabled(), true);
    assert.equal(await page.getByTestId("safe-nonce").count(), 0);
    assert.equal(await page.getByTestId("portfolio-usd-value").count(), 0);
    assert.equal(await page.getByTestId("native-balance").count(), 0);
    await acceptedRetained(page);
    assert.equal(
      await page.getByTestId("submitted-transaction").getByText(safe, { exact: true }).count(),
      1,
      "The global submitted transaction keeps its original Safe context while another loads",
    );
    assert.equal(
      await page.getByTestId("account-overview-nav").getAttribute("aria-disabled"),
      "true",
    );

    // A second selection wins immediately. The first response is released later and
    // must never restore its account identity, data, or actions.
    await sidebar(page, "Treasury").click();
    await page.getByTestId("account-overview").waitFor();
    await settleAutomaticAccountReads(page);
    held.release();
    await frames(page);
    assert.equal(await page.getByTestId("account-switcher").getByText("Treasury").count(), 1);
    assert.equal(await page.getByTestId("safe-context").getByText("0x1111…1111").count(), 1);
    assert.equal((await page.getByTestId("safe-nonce").textContent())?.trim(), "7");
    assert.equal(await page.getByTestId("new-transaction").isEnabled(), true);
    await acceptedRetained(page);
    assert.deepEqual(
      requests
        .filter((request) => request.scenario === scenario && request.path === "/api/safe")
        .map((request) => request.address),
      [safe, other, safe],
      "Each selected scope gets one fresh account read and the last selection wins",
    );

    await page.goBack();
    await page.getByTestId("account-switcher").getByText("Operations").waitFor();
    await page.getByTestId("account-overview").waitFor();
    await page.goForward();
    await page.getByTestId("account-switcher").getByText("Treasury").waitFor();
    await page.getByTestId("account-overview").waitFor();
    results.push({
      scenario,
      heldFirstRead: true,
      staleResponseIgnored: true,
      geometryStable: true,
      backForward: true,
    });
  } finally {
    held.release();
    heldSafeReads.delete(scenario);
    await context.close();
  }
}
async function storageChange(mode: "removed" | "unreadable", atConfirmation: boolean) {
  const name = `${mode}-${atConfirmation ? "confirm" : "request"}`;
  const { page, context } = await start(name);
  try {
    await collect(page);
    const before = requests.length;
    if (atConfirmation) await confirmDialog(page, before);
    await page.evaluate(() => Reflect.set(window, "holdSidebarStorage", true));
    const writer = await context.newPage();
    await writer.goto(`${origin}/favicon.svg`);
    await writer.evaluate((input) => localStorage.setItem(input.key, input.value), {
      key: bookmarkKey,
      value:
        mode === "unreadable"
          ? "{broken"
          : JSON.stringify({ ...bookmarks, safes: bookmarks.safes.slice(0, 1) }),
    });
    await page.waitForFunction(() => Reflect.get(window, "heldSidebarStorageEvents") >= 1);
    if (atConfirmation) await page.getByTestId("switch-safe").click();
    else await sidebar(page, "Operations").click();
    await page.getByTestId("safe-picker-warning").waitFor();
    await frames(page);
    const pickerBounds = await page.getByTestId("safe-picker").boundingBox();
    const viewport = page.viewportSize();
    assert.ok(pickerBounds && viewport);
    assert.ok(
      pickerBounds.x >= 0 &&
        pickerBounds.y >= 0 &&
        pickerBounds.x + pickerBounds.width <= viewport.width &&
        pickerBounds.y + pickerBounds.height <= viewport.height &&
        pickerBounds.height >= 100,
      "A removed or stale invoker must leave a usable picker inside the viewport",
    );
    const controlBounds = await Promise.all(
      ["close-safe-picker", "safe-picker-warning"].map(async (control) => ({
        control,
        bounds: await page.getByTestId(control).boundingBox(),
      })),
    );
    for (const { control, bounds } of controlBounds) {
      assert.ok(bounds);
      assert.ok(
        bounds.y >= pickerBounds.y &&
          bounds.y + bounds.height <= pickerBounds.y + pickerBounds.height,
        `${control} must be readable inside the picker`,
      );
    }
    await page.getByTestId("safe-picker-option").first().focus();
    assert.equal(
      await page
        .getByTestId("safe-picker-option")
        .first()
        .evaluate((element) => element === document.activeElement),
      true,
      "Refusing a stale selection leaves another saved account keyboard accessible",
    );
    assert.equal(requests.length, before, "Fresh bookmark refusal happens before any account read");
    await retained(page);
    const warning = await page.getByTestId("safe-picker-warning").innerText();
    assert.match(warning, mode === "removed" ? /removed/ : /could not be checked/);
    assert.equal(await page.getByTestId("safe-picker-confirm").count(), 0);
    await page.getByTestId("close-safe-picker").click();
    await frames(page);
    await retained(page);
    results.push({
      scenario: name,
      heldNativeStorageEvent: true,
      requests: 0,
      preserved: "2 / 2",
      warning,
    });
  } finally {
    await context.close();
  }
}
async function downloaded() {
  const { page, context } = await start("downloaded");
  try {
    await collect(page);
    const before = requests.length;
    const downloadReady = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const download = await downloadReady;
    const file = resolve(reportDirectory, "checked-approvals.json");
    await download.saveAs(file);
    assert.equal(await download.failure(), null);
    const downloadedApprovals: unknown = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(
      downloadedApprovals,
      [...approvals].sort((left, right) =>
        left.owner.toLowerCase().localeCompare(right.owner.toLowerCase()),
      ),
    );
    await page.getByTestId("approval-message").waitFor();
    await sidebar(page, "Operations").click();
    await page.getByTestId("account-overview").waitFor();
    await frames(page);
    assert.equal(await page.getByTestId("safe-picker-confirm").count(), 0);
    await settleAutomaticAccountReads(page);
    assert.deepEqual(
      requests
        .slice(before)
        .map((request) => request.path)
        .sort(),
      [
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/safe-import",
        "/api/safe-import",
      ].sort(),
    );
    assert.equal(
      await page.evaluate((key) => sessionStorage.getItem(key), submissionKey),
      accepted,
    );
    results.push({
      scenario: "downloaded",
      accountReads: 2,
      automaticReads: { tokenDiscovery: 1, importPages: 2 },
      downloadedApprovals: 2,
      confirmation: false,
    });
  } finally {
    await context.close();
  }
}
async function mobile() {
  const { page, context } = await start("mobile-control", 390);
  try {
    await collect(page);
    const before = requests.length;
    await page.getByTestId("safe-picker-trigger").click();
    await page.getByTestId("safe-picker-option").filter({ hasText: "Operations" }).click();
    await page.getByTestId("safe-picker-confirm").waitFor();
    await page.getByTestId("stay-on-safe").click();
    await frames(page);
    await retained(page);
    assert.equal(
      await page
        .getByTestId("safe-picker-trigger")
        .evaluate((element) => element === document.activeElement),
      true,
      "Closing mobile picker restores its invoking control",
    );
    assert.equal(requests.length, before);
    results.push({ scenario: "mobile-control", preserved: "2 / 2", requests: 0 });
  } finally {
    await context.close();
  }
}
const scenarios = {
  current: sameAccount,
  stay: cancellation,
  confirm: explicitSwitch,
  "stable-transition": stableTransition,
  "removed-request": () => storageChange("removed", false),
  "removed-confirm": () => storageChange("removed", true),
  "unreadable-request": () => storageChange("unreadable", false),
  "unreadable-confirm": () => storageChange("unreadable", true),
  downloaded,
  mobile,
};
const selected = process.env.SAFU_DESKTOP_SWITCH_CASE;
try {
  if (selected) {
    assert.ok(Object.hasOwn(scenarios, selected), "Choose a known desktop switch scenario");
    const scenario = Object.entries(scenarios).find(([name]) => name === selected)?.[1];
    assert.ok(scenario);
    await scenario();
  } else
    await Object.values(scenarios).reduce<Promise<void>>(async (previous, scenario) => {
      await previous;
      await scenario();
    }, Promise.resolve());
  assert.deepEqual(wallet, []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(reportDirectory, "results.json"),
    JSON.stringify(
      {
        engine,
        dist,
        results,
        requests,
        walletCalls: wallet.length,
        externalRequests: external.length,
        errors,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify({
      engine,
      scenarios: results.length,
      controlledApiCalls: requests.length,
      walletCalls: wallet.length,
      externalRequests: external.length,
      errors: errors.length,
    }),
  );
} finally {
  await browser.close();
  server.close();
  await once(server, "close");
}
