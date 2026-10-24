import { openAccountSection } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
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
const outputValue = process.env.SAFU_IMPORT_ALIAS_SCREENSHOTS;
const manageProfile = process.env.SAFU_IMPORT_ALIAS_MANAGE;
if (manageProfile !== undefined && manageProfile !== "baseline" && manageProfile !== "candidate")
  throw new Error("SAFU_IMPORT_ALIAS_MANAGE must be baseline or candidate when set");
if (!outputValue || !isAbsolute(outputValue) || !relative(project, outputValue).startsWith(".."))
  throw new Error("Set SAFU_IMPORT_ALIAS_SCREENSHOTS to an absolute directory outside the repo");
const output = outputValue;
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
// Fresh retrievals in both categories isolate alias edits; source event dates remain intact.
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
    .map((page) => ({ ...page, retrievedAt: new Date().toISOString() })),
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
let browser = await chromium.launch();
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
// Explicit supplemental local UI profile: four contexts/twelve PNGs. The normal
// fourteen-case import campaign below remains the default and has no new frames.
let managedPngBytes = 0;
async function captureManagedRows(engineName: "chromium" | "webkit", width: number) {
  const name = `manage-${manageProfile}-${engineName}-${width}`;
  const fixture = await start(name, width);
  const page = fixture.page;
  try {
    await page.getByTestId("manage-safes").click();
    await page.getByTestId("manage-safes-view").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    assert.equal(await page.getByTestId("manage-safe-row").count(), saved.length);
    const row = page.locator(`[data-testid="manage-safe-row"][data-safe-address="${safe}"]`);
    const renameControl = row.getByTestId("edit-safe-name");
    const removeControl = row.getByTestId("remove-managed-safe");
    const actions = row.getByTestId("managed-safe-actions");
    const summary = actions.locator(":scope > summary");
    await row
      .locator(".managed-safe-meta > .chain-tag")
      .getByText("Ethereum", { exact: true })
      .waitFor();
    const before = {
      bookmarks: await page.evaluate((key) => localStorage.getItem(key), bookmarkKey),
      snapshot: await snapshotBytes(page),
      requests: ledger.length,
      wallet: wallet.length,
    };
    const measure = (editing: boolean) =>
      row.evaluate((element, isEditing) => {
        const parent = element.getBoundingClientRect();
        const selectors = [
          ":scope > .safe-icon",
          isEditing
            ? ":scope > .managed-safe-details .managed-safe-edit > label"
            : ":scope > .managed-safe-details > .managed-safe-name > h2",
          ":scope > .managed-safe-details > .managed-safe-meta > .chain-tag",
          ":scope > .managed-safe-details > .managed-safe-meta > code",
        ];
        return selectors.map((selector) => {
          const part = element.querySelector(selector);
          if (!part) throw new Error("Managed header part is missing");
          const bounds = part.getBoundingClientRect();
          return {
            selector,
            x: bounds.x - parent.x,
            y: bounds.y - parent.y,
            width: bounds.width,
            height: bounds.height,
          };
        });
      }, editing);
    const stable = (
      initial: Awaited<ReturnType<typeof measure>>,
      current: Awaited<ReturnType<typeof measure>>,
    ) => {
      assert.equal(initial.length, current.length);
      for (const [index, part] of current.entries()) {
        const prior = initial[index];
        assert.ok(prior);
        assert.equal(part.selector, prior.selector);
        for (const key of ["x", "y", "width", "height"] as const)
          assert.ok(
            Math.abs(part[key] - prior[key]) <= 0.5,
            `${engineName}/${width}: ${part.selector} ${key} remains anchored`,
          );
      }
    };
    const framesTaken: string[] = [];
    const capture = async (stage: string) => {
      await frames(page);
      const geometry = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        viewport: innerWidth,
        height: document.documentElement.scrollHeight,
      }));
      assert.ok(geometry.width <= geometry.viewport && geometry.height <= 10000);
      const file = `${engineName}-${width}-manage-${stage}.png`;
      const image = await page.screenshot({ fullPage: true });
      managedPngBytes += image.length;
      assert.ok(managedPngBytes <= 8 * 1024 * 1024, "Supplemental Manage PNG aggregate is bounded");
      assert.ok(framesTaken.length < 3);
      await writeFile(resolve(output, file), image);
      framesTaken.push(file);
    };
    const identity = row.locator(".managed-safe-meta");
    assert.equal(await identity.isVisible(), true);
    assert.equal(await row.locator(".managed-safe-meta > code").innerText(), safe);
    assert.match(await identity.innerText(), /Ethereum/);
    const closed = await measure(false);
    if (manageProfile === "candidate") {
      assert.equal(await actions.getAttribute("open"), null);
      assert.equal(await renameControl.isVisible(), false);
      assert.equal(await removeControl.isVisible(), false);
      await capture("closed");
      const description = await summary.getAttribute("aria-describedby");
      assert.ok(description);
      assert.equal(await removeControl.getAttribute("aria-describedby"), description);
      assert.equal(
        await summary.evaluate(
          (node, id) =>
            document.getElementById(id) ===
            node.closest("[data-testid=manage-safe-row]")?.querySelector(".managed-safe-meta"),
          description,
        ),
        true,
      );
      const neutral = await summary.evaluate((node) => getComputedStyle(node).backgroundColor);
      await summary.hover();
      const hovered = await summary.evaluate((node) => {
        const style = getComputedStyle(node);
        return {
          background: style.backgroundColor,
          outline: style.outlineWidth,
          offset: style.outlineOffset,
        };
      });
      assert.equal(hovered.background, neutral);
      assert.equal(hovered.outline, "1px");
      assert.equal(hovered.offset, "-1px");
      await page.getByRole("button", { name: "＋ Add existing Safe", exact: true }).focus();
      await page.keyboard.press(
        engineName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab",
      );
      const focused = await summary.evaluate((node) => {
        const style = getComputedStyle(node),
          bounds = node.getBoundingClientRect();
        return {
          active: node === document.activeElement,
          visible: node.matches(":focus-visible"),
          outline: style.outlineWidth,
          offset: style.outlineOffset,
          height: bounds.height,
        };
      });
      assert.equal(focused.active, true);
      assert.equal(focused.visible, true);
      assert.equal(focused.outline, "2px");
      assert.equal(focused.offset, "2px");
      assert.ok(focused.height >= 44);
      await page.keyboard.press("Enter");
      await frames(page);
      stable(closed, await measure(false));
      assert.equal(await renameControl.isVisible(), true);
      assert.equal(await removeControl.isVisible(), true);
      assert.equal(await identity.isVisible(), true);
      await capture("open");
      await page.keyboard.press("Enter");
      await frames(page);
      stable(closed, await measure(false));
      assert.equal(await actions.getAttribute("open"), null);
      await page.keyboard.press("Enter");
    } else {
      assert.equal(manageProfile, "baseline");
      assert.equal(await actions.count(), 0, "Explicit208 baseline has no Actions disclosure");
      assert.equal(await renameControl.isVisible(), true);
      assert.equal(await removeControl.isVisible(), true);
      await capture("default");
    }
    await renameControl.click();
    const editor = row.getByTestId("managed-safe-name");
    if (manageProfile === "baseline") await capture("rename");
    await editor.fill(" ");
    await row.getByTestId("save-safe-name").click();
    const error = row.getByRole("alert");
    await error.waitFor();
    if (manageProfile === "candidate")
      assert.equal((await error.innerText()).trim(), "Enter an account name.");
    if (manageProfile === "candidate") {
      await summary.focus();
      await page.keyboard.press("Enter");
      await frames(page);
      const materialClosed = await measure(true);
      assert.equal(await actions.getAttribute("open"), null);
      assert.equal(await editor.isVisible(), true);
      assert.equal(await error.isVisible(), true);
      assert.equal(
        await error.evaluate((node) => node.closest(".managed-safe-actions") === null),
        true,
      );
      await page.keyboard.press("Enter");
      await frames(page);
      stable(materialClosed, await measure(true));
      await page.keyboard.press("Enter");
      await frames(page);
      stable(materialClosed, await measure(true));
      assert.equal(await editor.inputValue(), " ");
    }
    await capture("error");
    assert.equal(framesTaken.length, 3);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), bookmarkKey),
      before.bookmarks,
    );
    assert.equal(await snapshotBytes(page), before.snapshot);
    assert.equal(
      ledger.length,
      before.requests,
      "Manage UI/disclosure/invalid rename adds no API calls",
    );
    assert.equal(wallet.length, before.wallet);
    assert.equal(sourceReads(name).length, 0);
    results.push({
      name,
      profile: manageProfile,
      engine: engineName,
      width,
      frames: framesTaken,
      initialApi: before.requests,
      unchangedBookmarks: true,
      unchangedSnapshot: true,
      sourceReads: 0,
      walletCalls: 0,
    });
  } finally {
    await fixture.context.close();
  }
}

try {
  if (manageProfile !== undefined) {
    await (["chromium", "webkit"] as const).reduce<Promise<void>>(
      async (previous, engineName, index) => {
        await previous;
        if (index === 1) {
          await browser.close();
          browser = await webkit.launch();
        }
        await [320, 1280].reduce<Promise<void>>(async (prior, width) => {
          await prior;
          await captureManagedRows(engineName, width);
        }, Promise.resolve());
      },
      Promise.resolve(),
    );
    assert.equal(results.length, 4, "The supplemental profile has exactly four contexts");
  } else {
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
      const managedActions = row.getByTestId("managed-safe-actions");
      const actionsSummary = managedActions.locator(":scope > summary");
      const renameControl = row.getByTestId("edit-safe-name");
      const removeControl = row.getByTestId("remove-managed-safe");
      const beforeManagedActions = {
        bookmarks: await second.evaluate((key) => localStorage.getItem(key), bookmarkKey),
        snapshot: await snapshotBytes(second),
        requests: ledger.length,
        wallet: wallet.length,
      };
      const measureManagedHeader = () =>
        row.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return [
            ":scope > .safe-icon",
            ":scope > .managed-safe-details > .managed-safe-name > h2",
            ":scope > .managed-safe-details > .managed-safe-meta > .chain-tag",
            ":scope > .managed-safe-details > .managed-safe-meta > code",
          ].map((selector) => {
            const part = element.querySelector(selector);
            if (!part) throw new Error("Managed account header part is missing");
            const rect = part.getBoundingClientRect();
            return {
              selector,
              x: rect.x - bounds.x,
              y: rect.y - bounds.y,
              width: rect.width,
              height: rect.height,
            };
          });
        });
      assert.equal(await managedActions.getAttribute("open"), null);
      assert.equal(await renameControl.isVisible(), false);
      assert.equal(await removeControl.isVisible(), false);
      assert.equal(await row.locator(".managed-safe-meta > code").innerText(), safe);
      assert.equal(await row.locator(".managed-safe-meta").isVisible(), true);
      const identityDescription = await actionsSummary.getAttribute("aria-describedby");
      assert.ok(identityDescription);
      assert.equal(await removeControl.getAttribute("aria-describedby"), identityDescription);
      assert.equal(
        await actionsSummary.evaluate(
          (summary, identity) => {
            const description = document.getElementById(identity.id);
            const descriptionText = description?.textContent ?? "";
            return (
              description !== null &&
              description ===
                summary
                  .closest("[data-testid=manage-safe-row]")
                  ?.querySelector(".managed-safe-meta") &&
              descriptionText.includes(identity.safe) &&
              descriptionText.includes("Ethereum") &&
              [...document.querySelectorAll("[id]")].filter((node) => node.id === identity.id)
                .length === 1
            );
          },
          { id: identityDescription, safe },
        ),
        true,
      );
      const closedHeader = await measureManagedHeader();
      const actionsBackground = await actionsSummary.evaluate(
        (summary) => getComputedStyle(summary).backgroundColor,
      );
      await actionsSummary.hover();
      const hoveredActions = await actionsSummary.evaluate((summary) => {
        const style = getComputedStyle(summary);
        return {
          background: style.backgroundColor,
          outline: style.outlineWidth,
          offset: style.outlineOffset,
        };
      });
      assert.equal(hoveredActions.background, actionsBackground);
      assert.equal(hoveredActions.outline, "1px");
      assert.equal(hoveredActions.offset, "-1px");
      await second.getByRole("button", { name: "＋ Add existing Safe", exact: true }).focus();
      await second.keyboard.press("Tab");
      const focusedActions = await actionsSummary.evaluate((summary) => {
        const style = getComputedStyle(summary),
          bounds = summary.getBoundingClientRect();
        return {
          focused: summary === document.activeElement,
          focusVisible: summary.matches(":focus-visible"),
          outline: style.outlineWidth,
          offset: style.outlineOffset,
          height: bounds.height,
        };
      });
      assert.equal(focusedActions.focused, true);
      assert.equal(focusedActions.focusVisible, true);
      assert.equal(focusedActions.outline, "2px");
      assert.equal(focusedActions.offset, "2px");
      assert.ok(focusedActions.height >= 44);
      await second.keyboard.press("Enter");
      await frames(second);
      assert.equal(await renameControl.isVisible(), true);
      assert.equal(await removeControl.isVisible(), true);
      const openHeader = await measureManagedHeader();
      await second.keyboard.press("Enter");
      await frames(second);
      const reclosedHeader = await measureManagedHeader();
      assert.equal(await managedActions.getAttribute("open"), null);
      for (const measured of [openHeader, reclosedHeader]) {
        assert.equal(measured.length, closedHeader.length);
        for (const [index, part] of measured.entries()) {
          const initial = closedHeader[index];
          assert.ok(initial);
          assert.equal(part.selector, initial.selector);
          for (const key of ["x", "y", "width", "height"] as const) {
            assert.ok(
              Math.abs(part[key] - initial[key]) <= 0.5,
              `${part.selector} ${key} stays fixed while Actions toggles`,
            );
          }
        }
      }
      assert.equal(
        await second.evaluate((key) => localStorage.getItem(key), bookmarkKey),
        beforeManagedActions.bookmarks,
      );
      assert.equal(await snapshotBytes(second), beforeManagedActions.snapshot);
      assert.equal(ledger.length, beforeManagedActions.requests);
      assert.equal(wallet.length, beforeManagedActions.wallet);
      await second.keyboard.press("Enter");
      await renameControl.click();
      const managedName = row.getByTestId("managed-safe-name");
      await managedName.fill("Uncommitted label");
      await actionsSummary.focus();
      await second.keyboard.press("Enter");
      assert.equal(await managedActions.getAttribute("open"), null);
      assert.equal(await managedName.isVisible(), true);
      assert.equal(await managedName.inputValue(), "Uncommitted label");
      await managedName.press("Escape");
      assert.equal(
        await actionsSummary.evaluate((summary) => summary === document.activeElement),
        true,
      );
      await second.keyboard.press("Enter");
      await renameControl.click();
      await managedName.fill("Cancelled label");
      await actionsSummary.focus();
      await second.keyboard.press("Enter");
      await row.getByTestId("cancel-safe-name").click();
      assert.equal(await managedActions.getAttribute("open"), null);
      assert.equal(
        await actionsSummary.evaluate((summary) => summary === document.activeElement),
        true,
      );
      await second.keyboard.press("Enter");
      await renameControl.click();
      await managedName.fill(" ");
      await row.getByTestId("save-safe-name").click();
      await row.getByRole("alert").waitFor();
      await actionsSummary.focus();
      await second.keyboard.press("Enter");
      assert.equal(await managedActions.getAttribute("open"), null);
      assert.equal(await managedName.isVisible(), true);
      assert.equal(await managedName.inputValue(), " ");
      assert.equal(await row.getByRole("alert").isVisible(), true);
      assert.equal(
        await row
          .getByRole("alert")
          .evaluate((alert) => alert.closest(".managed-safe-actions") === null),
        true,
      );
      assert.equal(
        await second.evaluate((key) => localStorage.getItem(key), bookmarkKey),
        beforeManagedActions.bookmarks,
      );
      assert.equal(await snapshotBytes(second), beforeManagedActions.snapshot);
      assert.equal(ledger.length, beforeManagedActions.requests);
      assert.equal(wallet.length, beforeManagedActions.wallet);
      await managedName.fill("Renamed in another tab");
      await row.getByTestId("save-safe-name").click();
      await row.getByRole("heading", { name: "Renamed in another tab", exact: true }).waitFor();
      assert.equal(await managedActions.getAttribute("open"), null);
      assert.equal(
        await actionsSummary.evaluate((summary) => summary === document.activeElement),
        true,
      );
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
  }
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
