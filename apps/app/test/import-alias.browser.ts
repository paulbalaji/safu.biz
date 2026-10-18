import { openAccountSection } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { createProposal } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { zeroAddress } from "viem";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
  settleAutomaticAccountReads,
} from "./safe-import-fixture.js";

// Actual bundle and native browser events with controlled, synthetic observations.
// No wallet/provider/source truth, transaction execution or finality proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_IMPORT_ALIAS_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_IMPORT_ALIAS_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_IMPORT_ALIAS_SCREENSHOTS to an absolute directory outside the repo");
await mkdir(output, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const fresh = "0x3333333333333333333333333333333333333333";
const recipient = "0x4444444444444444444444444444444444444444";
const saved = [
  { chainId: 1, safe, name: "Family treasury" },
  { chainId: 1, safe: other, name: "Operations" },
];
const bookmarkKey = "safu.saved-safes.v1";
const snapshotKey = "safu.safe-activity.v1";
const pages = saved.map((bookmark) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: bookmark.chainId,
    safe: bookmark.safe,
    kind: "history",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T01:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: [
      {
        proposal: createProposal({
          chainId: bookmark.chainId,
          safe: bookmark.safe,
          transaction: {
            to: recipient,
            value: "1",
            data: "0x",
            operation: 0,
            nonce: "5",
            safeTxGas: "0",
            baseGas: "0",
            gasPrice: "0",
            gasToken: zeroAddress,
            refundReceiver: zeroAddress,
          },
        }),
        approvalCandidates: [],
        examinedApprovals: 0,
        invalidApprovals: 0,
        unsupportedApprovals: 0,
        source: {
          isExecuted: true,
          isSuccessful: true,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: null,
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
// Complete retained categories isolate alias edits from missing-category importing.
// Fresh pending retrievals isolate alias edits; source/history dates remain intact.
const storedSnapshot = JSON.stringify({
  schemaVersion: "safu.safe-activity.v1",
  pages: pages
    .flatMap((page) => [
      page,
      unsupportedSafeImportFixture(
        new URL(
          `http://fixture/api/safe-import?chainId=${page.chainId}&safe=${page.safe}&kind=pending&offset=0`,
        ),
      ),
    ])
    .map((page) =>
      page.kind === "pending" ? { ...page, retrievedAt: new Date().toISOString() } : page,
    ),
});
const initialBookmarks = JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: saved });
const ledger: { name: string; path: string; query: string }[] = [];
const wallet: unknown[] = [],
  errors: string[] = [],
  external: string[] = [];
const results: unknown[] = [];
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
    assert.ok(!relative(dist, file).startsWith(".."));
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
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
const binding = server.address();
assert.ok(binding && typeof binding !== "string");
const origin = `http://127.0.0.1:${binding.port}`;
const browser = await chromium.launch();
function deferred() {
  let complete: (() => void) | undefined;
  return {
    promise: new Promise<void>((done) => {
      complete = done;
    }),
    resolve() {
      assert.ok(complete);
      complete();
    },
  };
}
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
type Mode = "good" | "held" | "wrong-safe" | "wrong-chain" | "refusal" | "write-unavailable";
async function start(name: string, width = 390, mode: Mode = "good") {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const entered = deferred(),
    gate = deferred();
  let heldRead = false;
  await context.exposeFunction("unexpectedAliasWallet", (action: unknown) => {
    wallet.push(action);
    throw new Error("Import must not request a wallet");
  });
  await context.addInitScript(
    (input) => {
      if (localStorage.getItem(input.bookmarkKey) === null)
        localStorage.setItem(input.bookmarkKey, input.initialBookmarks);
      if (localStorage.getItem(input.snapshotKey) === null)
        localStorage.setItem(input.snapshotKey, input.storedSnapshot);
      if (input.mode === "write-unavailable") {
        const original = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key === input.bookmarkKey) throw new Error("Controlled bookmark quota");
          original.call(this, key, value);
        };
      }
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(action: unknown) {
          const bridge: unknown = Reflect.get(window, "unexpectedAliasWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge(action);
        },
      });
    },
    { bookmarkKey, snapshotKey, initialBookmarks, storedSnapshot, mode },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(ledger.length < 128, "Bounded explicit fixture requests");
    ledger.push({ name, path: url.pathname, query: url.search });
    if (url.pathname === "/api/safe-extensions") {
      assert.equal(route.request().method(), "GET", "Extension observations are reads");
      assert.equal(
        ledger.filter((entry) => entry.name === name && entry.path === "/api/safe-extensions")
          .length,
        1,
        "One completed observation per selected naming scope",
      );
      return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
    }
    if (url.pathname === "/api/chains")
      return route.fulfill({
        json: {
          chains: [1, 8453].map((chainId) => ({
            chainId,
            name: chainId === 1 ? "Ethereum" : "Base",
            nativeCurrencySymbol: "ETH",
            nativeCurrencyDecimals: 18,
          })),
        },
      });
    const chainId = Number(url.searchParams.get("chainId"));
    const address = url.searchParams.get("address") ?? safe;
    if (url.pathname === "/api/safe") {
      if (mode === "held" && address === safe && !heldRead) {
        heldRead = true;
        entered.resolve();
        await gate.promise;
      }
      if (mode === "refusal")
        return route.fulfill({
          status: 422,
          json: {
            error: { code: "unsupported_safe", message: "This Safe runtime is not supported." },
          },
        });
      return route.fulfill({
        json: {
          chainId: mode === "wrong-chain" ? 8453 : chainId,
          safe: mode === "wrong-safe" ? other : address,
          version: "1.5.0",
          blockNumber: "123",
          nonce: "7",
          owners: [recipient],
          threshold: 1,
        },
      });
    }
    if (url.pathname === "/api/balance")
      return route.fulfill({ json: { chainId, safe: address, blockNumber: "123", balance: "1" } });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({
        json: {
          ...unsupportedSafeImportFixture(url),
          ...(url.searchParams.get("kind") === "pending"
            ? { retrievedAt: new Date().toISOString() }
            : {}),
        },
      });
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    errors.push(`Unexpected API ${url.pathname}`);
    return route.fulfill({ status: 404, json: {} });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page.getByTestId("home-view").waitFor();
  return { context, page, entered: entered.promise, release: gate.resolve };
}
async function submit(page: Page, name = "", address = safe, chain = "1") {
  await page.getByTestId("add-safe").click();
  await page.getByTestId("safe-name").fill(name);
  await page.getByTestId("chain-select").selectOption(chain);
  await page.getByTestId("safe-address").fill(address);
  await page.getByTestId("load-safe").click();
}
async function bookmarks(page: Page) {
  return page.evaluate((key) => {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return value;
  }, bookmarkKey);
}
async function snapshotBytes(page: Page) {
  return page.evaluate((key) => localStorage.getItem(key), snapshotKey);
}
function sourceReads(name: string) {
  return ledger.filter((entry) => entry.name === name && entry.path === "/api/safe-import");
}
const intendedSettingsScopes = new Set<string>();
async function verifyName(page: Page, expected: string, name: string) {
  const before = ledger.filter(
    (entry) => entry.name === name && entry.path === "/api/safe-extensions",
  ).length;
  intendedSettingsScopes.add(name);
  assert.ok(intendedSettingsScopes.size <= 11);
  await page.getByTestId("account-overview").waitFor();
  await settleAutomaticAccountReads(page);
  assert.equal(
    (
      await page.getByTestId("safe-context").locator(".safe-picker-desktop-name").textContent()
    )?.trim(),
    expected,
  );
  await openAccountSection(page, "settings");
  await page
    .getByTestId("settings-extensions")
    .getByText(/Extension observations are unavailable/)
    .waitFor();
  assert.equal(
    ledger.filter((entry) => entry.name === name && entry.path === "/api/safe-extensions").length,
    Math.max(before, 1),
    "First Settings entry reads once; returning preserves the completed observation",
  );
  await page.getByRole("button", { name: "Rename Safe", exact: true }).click();
  assert.equal(
    await page.locator("#rename-safe").inputValue(),
    expected,
    "The rename draft must match the resulting bookmark, not a generated fallback",
  );
  await page.getByRole("button", { name: "Rename Safe", exact: true }).click();
  await openAccountSection(page, "overview");
}
try {
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    const name = `blank-${width}`;
    const fixture = await start(name, width);
    await submit(fixture.page);
    await fixture.page.getByTestId("account-overview").waitFor();
    await fixture.page.screenshot({ path: resolve(output, `${name}.png`), fullPage: true });
    await verifyName(fixture.page, "Family treasury", name);
    assert.deepEqual(await bookmarks(fixture.page), {
      schemaVersion: "safu.saved-safes.v1",
      safes: saved,
    });
    assert.equal(await snapshotBytes(fixture.page), storedSnapshot);
    assert.equal(sourceReads(name).length, 0);
    assert.equal(
      await fixture.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    results.push({ name, retained: "Family treasury", sourceReads: 0 });
    await fixture.context.close();
  }, Promise.resolve());
  await [
    { name: "whitespace", input: " \t ", expected: "Family treasury" },
    { name: "explicit", input: "  Renamed treasury  ", expected: "Renamed treasury" },
    { name: "write-unavailable", input: "", expected: "Family treasury" },
  ].reduce<Promise<void>>(async (previous, scenario) => {
    await previous;
    const fixture = await start(
      scenario.name,
      390,
      scenario.name === "write-unavailable" ? "write-unavailable" : "good",
    );
    await submit(fixture.page, scenario.input);
    await verifyName(fixture.page, scenario.expected, scenario.name);
    assert.deepEqual(await bookmarks(fixture.page), {
      schemaVersion: "safu.saved-safes.v1",
      safes: [{ ...saved[0], name: scenario.expected }, saved[1]],
    });
    assert.equal(await snapshotBytes(fixture.page), storedSnapshot);
    assert.equal(sourceReads(scenario.name).length, 0);
    results.push({ name: scenario.name, retained: scenario.expected, sourceReads: 0 });
    await fixture.context.close();
  }, Promise.resolve());
  await [
    { name: "new-unnamed", address: fresh, chain: "1" },
    { name: "same-address-new-chain", address: safe, chain: "8453" },
  ].reduce<Promise<void>>(async (previous, scenario) => {
    await previous;
    const fixture = await start(scenario.name);
    await submit(fixture.page, "", scenario.address, scenario.chain);
    const expected = `Safe ${scenario.address.slice(0, 6)}…${scenario.address.slice(-4)}`;
    await verifyName(fixture.page, expected, scenario.name);
    await fixture.page.waitForFunction(
      () =>
        document.querySelector('[data-testid="safe-activity"]')?.getAttribute("aria-busy") ===
        "false",
    );
    assert.deepEqual(await bookmarks(fixture.page), {
      schemaVersion: "safu.saved-safes.v1",
      safes: [
        ...saved,
        { chainId: Number(scenario.chain), safe: scenario.address, name: expected },
      ],
    });
    assert.equal(
      sourceReads(scenario.name).length,
      2,
      "Only new identities import the two bounded first source pages",
    );
    results.push({ name: scenario.name, generated: expected, sourceReads: 2 });
    await fixture.context.close();
  }, Promise.resolve());
  {
    const name = "real-cross-tab-rename";
    const fixture = await start(name, 390, "held");
    await submit(fixture.page, " \t ");
    await fixture.entered;
    const second = await fixture.context.newPage();
    await second.goto(origin);
    await second.getByTestId("manage-safes").click();
    const row = second.locator(`[data-testid="manage-safe-row"][data-safe-address="${safe}"]`);
    await row.getByTestId("edit-safe-name").click();
    await row.getByTestId("managed-safe-name").fill("Renamed in another tab");
    await row.getByTestId("save-safe-name").click();
    await row.getByRole("heading", { name: "Renamed in another tab", exact: true }).waitFor();
    assert.deepEqual(await bookmarks(fixture.page), {
      schemaVersion: "safu.saved-safes.v1",
      safes: [{ ...saved[0], name: "Renamed in another tab" }, saved[1]],
    });
    fixture.release();
    await verifyName(fixture.page, "Renamed in another tab", name);
    assert.deepEqual(await bookmarks(fixture.page), {
      schemaVersion: "safu.saved-safes.v1",
      safes: [{ ...saved[0], name: "Renamed in another tab" }, saved[1]],
    });
    assert.equal(await snapshotBytes(fixture.page), storedSnapshot);
    assert.equal(sourceReads(name).length, 0);
    results.push({ name, retained: "Renamed in another tab", sourceReads: 0 });
    await fixture.context.close();
  }
  {
    const name = "late-result-after-context-change";
    const fixture = await start(name, 390, "held");
    await submit(fixture.page, "Obsolete replacement");
    await fixture.entered;
    await fixture.page.getByRole("button", { name: "Your Safes", exact: true }).click();
    await fixture.page.getByTestId("saved-safe-card").filter({ hasText: "Operations" }).click();
    await verifyName(fixture.page, "Operations", name);
    fixture.release();
    await frames(fixture.page);
    await verifyName(fixture.page, "Operations", name);
    assert.deepEqual(await bookmarks(fixture.page), {
      schemaVersion: "safu.saved-safes.v1",
      safes: saved,
    });
    assert.equal(await snapshotBytes(fixture.page), storedSnapshot);
    assert.equal(sourceReads(name).length, 0);
    results.push({ name, retained: "Operations", sourceReads: 0 });
    await fixture.context.close();
  }
  await (["wrong-safe", "wrong-chain", "refusal"] as const).reduce<Promise<void>>(
    async (previous, mode) => {
      await previous;
      const fixture = await start(mode, 390, mode);
      await submit(fixture.page, "Should not be saved");
      await fixture.page.getByTestId("app-error").waitFor();
      assert.equal(await fixture.page.getByTestId("account-overview").count(), 0);
      assert.deepEqual(await bookmarks(fixture.page), {
        schemaVersion: "safu.saved-safes.v1",
        safes: saved,
      });
      assert.equal(await snapshotBytes(fixture.page), storedSnapshot);
      assert.equal(sourceReads(mode).length, 0);
      results.push({ name: mode, refused: true, sourceReads: 0 });
      await fixture.context.close();
    },
    Promise.resolve(),
  );
  assert.deepEqual(wallet, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(
    ledger
      .filter((entry) => entry.path === "/api/safe-extensions")
      .map((entry) => entry.name)
      .sort(),
    [...intendedSettingsScopes].sort(),
    "Only selected naming scopes request extensions, once each",
  );
  await writeFile(
    resolve(output, "results.json"),
    JSON.stringify({ dist, results, ledger, wallet, external, errors }, null, 2),
  );
  console.log(
    JSON.stringify({
      cases: results.length,
      requests: ledger.length,
      wallet: wallet.length,
      external: external.length,
      errors: errors.length,
    }),
  );
} finally {
  await browser.close();
  server.close();
  await once(server, "close");
}
