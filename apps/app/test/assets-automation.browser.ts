import { revealExactTransactionFields, openOnchainDetails } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Page, type Route } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
import { encodeFunctionData, getAddress, numberToHex, parseAbi, zeroAddress } from "viem";
import { unsupportedSafeImportFixture } from "./safe-import-fixture.js";

// Actual app bundle; controlled read-only observations, no provider or wallet authority.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_AUTO_ASSETS_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_AUTO_ASSETS_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_AUTO_ASSETS_SCREENSHOTS to an absolute directory outside the repo");
await mkdir(output, { recursive: true });
const safe = numberToHex(100, { size: 20 }),
  other = getAddress(numberToHex(200, { size: 20 })),
  recipient = getAddress(numberToHex(300, { size: 20 }));
const tokens = Array.from({ length: 16 }, (_, index) =>
  getAddress(numberToHex(index + 1, { size: 20 })),
);
const first = tokens[0],
  second = tokens[1],
  zero = tokens[2],
  unavailable = tokens[3];
assert.ok(first && second && zero && unavailable);
// Asset reads are isolated from regular transaction-source synchronization using
// the existing per-account pause preference. The separate visible-refresh fixture
// covers default automatic sync; these source/history page bytes stay unchanged.
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v4",
  generation: "11111111-1111-4111-8111-111111111111",
  scopes: [
    { chainId: 1, safe },
    { chainId: 8453, safe: other },
  ].map((scope) => ({
    ...scope,
    epoch: "22222222-2222-4222-8222-222222222222",
    automatic: false,
  })),
  pages: [
    { chainId: 1, safe },
    { chainId: 8453, safe: other },
  ]
    .flatMap((scope) =>
      ["pending", "history"].map((kind) =>
        unsupportedSafeImportFixture(
          new URL(
            `/api/safe-import?${new URLSearchParams({
              chainId: String(scope.chainId),
              safe: scope.safe,
              kind,
              offset: "0",
            })}`,
            "http://localhost",
          ),
        ),
      ),
    )
    .map((page) =>
      page.kind === "pending" ? { ...page, retrievedAt: new Date().toISOString() } : page,
    ),
});
const ledger: {
  name: string;
  path: string;
  method: string;
  safe: string;
  token: string;
  tokens: string[];
  native: boolean;
}[] = [];
const explicitReviewRefreshes = new Set<(typeof ledger)[number]>();
const foregroundBudgets: {
  engine: string;
  mode: string;
  token: number;
  balance: number;
  prices: number;
}[] = [];
const assetRowMeasurements: Record<string, unknown>[] = [];
const assetRowFailures: string[] = [];
const assetIdentityMeasurements: Record<string, unknown>[] = [];
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [],
  results: unknown[] = [];
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
    assert.equal(relative(dist, file).startsWith(".."), false);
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
const binding = server.address();
assert.ok(binding && typeof binding !== "string");
const origin = `http://127.0.0.1:${binding.port}`;
function gate() {
  let done: (() => void) | undefined;
  const promise = new Promise<void>((resolveGate) => {
    done = resolveGate;
  });
  return {
    promise,
    release() {
      assert.ok(done);
      done();
    },
  };
}
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function measureAssetRows(page: Page, engine: string, checkpoint: string) {
  assert(assetRowMeasurements.length < 24, "Only existing asset viewport checkpoints are measured");
  const readsBefore = ledger.length;
  const geometry = await page.evaluate(() => {
    const measurements = {
      rect(element: Element | null) {
        if (!element) return null;
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height,
        };
      },
      textRects(element: Element | null) {
        const text = element?.firstChild;
        if (!text || text.nodeType !== Node.TEXT_NODE) return [];
        const range = document.createRange();
        range.selectNodeContents(text);
        return [...range.getClientRects()]
          .filter((bounds) => bounds.width > 0 && bounds.height > 0)
          .map((bounds) => ({
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom,
          }));
      },
    };
    return {
      width: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      rows: [
        ...document.querySelectorAll(
          '[data-testid="native-asset-row"], [data-testid="token-row"], [data-testid="token-suggestion"]',
        ),
      ]
        .filter((element) => element.getClientRects().length > 0)
        .slice(0, 17)
        .map((element) => ({
          kind: element.getAttribute("data-testid"),
          balanceCell: measurements.rect(element.querySelector(":scope > td:nth-child(2)")),
          actionCell: measurements.rect(element.querySelector(":scope > td:nth-child(3)")),
          action: measurements.rect(element.querySelector(".tracked-token-actions .button")),
          identityName: measurements.rect(element.querySelector(".tracked-token-name strong")),
          identityDisclosure: measurements.rect(
            element.querySelector('[data-testid="asset-details"]'),
          ),
          identityDisclosureText: measurements.textRects(
            element.querySelector('[data-testid="asset-details"]'),
          ),
          primary: measurements.textRects(element.querySelector(".tracked-token-balance")),
          fiat: measurements.textRects(element.querySelector('[data-testid="asset-usd-value"]')),
        })),
    };
  });
  assert.equal(ledger.length, readsBefore, "Measuring asset geometry starts no API reads");
  const failures: string[] = [];
  if (geometry.documentWidth > geometry.width) failures.push("document-overflow");
  if (geometry.rows.length === 0 || geometry.rows.length > 16) failures.push("visible-row-bound");
  for (const [index, row] of geometry.rows.entries()) {
    const { balanceCell, actionCell, action } = row;
    if (geometry.width <= 620) {
      if (!row.identityName || !row.identityDisclosure)
        failures.push(`row${index}:missing-identity`);
      else if (Math.abs(row.identityName.left - row.identityDisclosure.left) > 1)
        failures.push(`row${index}:identity-alignment`);
      if (row.identityDisclosureText.length !== 1)
        failures.push(`row${index}:compact-identity-wrapped`);
    }
    if (!balanceCell || !actionCell || !action) {
      failures.push(`row${index}:missing-cell-or-action`);
      continue;
    }
    if (action.width < 44 || action.height < 44) failures.push(`row${index}:action-target`);
    if (action.left < actionCell.left || action.right > actionCell.right)
      failures.push(`row${index}:action-cell-overflow`);
    if (row.primary.length === 0) failures.push(`row${index}:missing-primary-text`);
    for (const text of [...row.primary, ...row.fiat]) {
      if (text.left < balanceCell.left || text.right > balanceCell.right)
        failures.push(`row${index}:balance-cell-overflow`);
      if (action.left - text.right < 4) failures.push(`row${index}:balance-action-gap`);
    }
  }
  assetRowMeasurements.push({ engine, checkpoint, readsBefore, ...geometry, failures });
  assetRowFailures.push(...failures.map((failure) => `${engine}:${checkpoint}:${failure}`));
}
async function fixtureDeadline<T>(work: Promise<T>, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), 8000);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
async function start(
  browser: Browser,
  name: string,
  width = 1280,
  mode:
    | "normal"
    | "queue"
    | "held"
    | "mismatch"
    | "unsupported"
    | "hidden"
    | "visibility"
    | "prices"
    | "prices-discovery-busy"
    | "prices-mismatch"
    | "prices-foreground" = "normal",
  openAssets = true,
) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } });
  const expectedConsoleErrors: string[] = [];
  const held = gate(),
    twoStarted = gate(),
    discoveryHeld = gate(),
    discoveryStarted = gate();
  let foregroundHold:
    | {
        held: ReturnType<typeof gate>;
        started: ReturnType<typeof gate>;
        token?: string;
        prices: boolean;
        count: number;
      }
    | undefined;
  let active = 0,
    maximum = 0,
    count = 0,
    observations = 0,
    discoveryRequests = 0;
  await context.exposeFunction("unexpectedAssetsWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("No wallet action authorized");
  });
  await context.addInitScript(
    ({
      safe: selectedSafe,
      other: selectedOther,
      selected,
      hidden,
      activity: activitySnapshot,
      synchronizedClock,
    }) => {
      localStorage.setItem("safu.safe-activity.v1", activitySnapshot);
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({
          schemaVersion: "safu.saved-safes.v1",
          safes: [
            { chainId: 1, safe: selectedSafe, name: "Treasury" },
            { chainId: 8453, safe: selectedOther, name: "Operations" },
          ],
        }),
      );
      localStorage.setItem(
        "safu.tracked-tokens.v1",
        JSON.stringify({
          schemaVersion: "safu.tracked-tokens.v1",
          tokens: selected.map((token) => ({ chainId: 1, safe: selectedSafe, token })),
        }),
      );
      Reflect.set(window, "__assetsHidden", hidden);
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get() {
          return Reflect.get(window, "__assetsHidden") ? "hidden" : "visible";
        },
      });
      Reflect.set(window, "__assetsClock", Date.now());
      const clock = {
        now() {
          return Number(Reflect.get(window, "__assetsClock"));
        },
      };
      if (!synchronizedClock) Date.now = clock.now;
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(input: unknown) {
          const call: unknown = Reflect.get(window, "unexpectedAssetsWallet");
          if (typeof call !== "function") throw new Error("Missing wallet ledger");
          return call(input);
        },
      });
    },
    {
      safe,
      other,
      activity,
      selected:
        mode === "prices-discovery-busy"
          ? []
          : mode === "queue" ||
              mode === "held" ||
              mode === "visibility" ||
              mode === "prices-foreground"
            ? tokens.slice(0, 8)
            : [first],
      hidden: mode === "hidden",
      synchronizedClock: mode === "prices-foreground",
    },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const address = url.searchParams.get("safe") ?? url.searchParams.get("address") ?? safe;
    ledger.push({
      name,
      path: url.pathname,
      method: route.request().method(),
      safe: address,
      token: url.searchParams.get("token") ?? "",
      tokens: url.searchParams.getAll("token"),
      native: url.searchParams.get("native") === "true",
    });
    assert.ok(ledger.length <= 512);
    const chainId = Number(url.searchParams.get("chainId") ?? 1);
    const state = {
      chainId,
      safe: address,
      version: "1.5.0",
      nonce: "7",
      blockNumber: "123",
      owners: [recipient],
      threshold: 1,
    };
    if (url.pathname === "/api/chains")
      return route.fulfill({
        ...(mode.startsWith("prices") ? { headers: { "X-Safu-Asset-Prices": "1" } } : {}),
        json: {
          chains: [1, 8453].map((publicChainId) => ({
            chainId: publicChainId,
            name: publicChainId === 1 ? "Ethereum" : "Base",
            nativeCurrencySymbol: "ETH",
            nativeCurrencyDecimals: 18,
          })),
        },
      });
    if (url.pathname === "/api/asset-prices") {
      assert.ok(mode.startsWith("prices"), "Prices require the advertised service capability");
      if (foregroundHold?.prices) await foregroundHold.held.promise;
      const requested = url.searchParams.getAll("token");
      assert.ok(requested.length <= 16);
      assert.equal(new Set(requested).size, requested.length);
      const quoted = [...(url.searchParams.get("native") === "true" ? [null] : []), ...requested];
      return route.fulfill({
        json: {
          chainId: mode === "prices-mismatch" ? 8453 : chainId,
          source: "alchemy-prices-api",
          retrievedAt: new Date().toISOString(),
          quotes: quoted.map((token) => ({
            token,
            usd:
              token === null ? (chainId === 1 ? "2000" : "3000") : token === second ? "2.5" : "10",
            observedAt: new Date(
              Date.now() - (token === zero && mode !== "prices-foreground" ? 16 * 60_000 : 5_000),
            ).toISOString(),
          })),
        },
      });
    }
    if (url.pathname === "/api/safe") return route.fulfill({ json: state });
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId,
          safe: address,
          balance: mode === "prices-discovery-busy" ? "0" : "1000000000000000000",
          blockNumber: "123",
        },
      });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({ json: unsupportedSafeImportFixture(url) });
    if (url.pathname === "/api/token-discovery") {
      discoveryRequests++;
      if (mode === "prices-discovery-busy" && discoveryRequests === 1) {
        discoveryStarted.release();
        await discoveryHeld.promise;
        return route.fulfill({
          status: 429,
          json: { error: { code: "busy", message: "Synthetic asset lookup was refused." } },
        });
      }
      if (mode === "unsupported" || mode === "prices-foreground")
        return route.fulfill({
          status: 404,
          json: {
            error: {
              code: "token_discovery_unsupported",
              message: "Not supported on this network.",
            },
          },
        });
      const candidates =
        address === other
          ? []
          : mode === "queue" || mode === "held" || mode === "visibility"
            ? tokens.slice(8)
            : [first, second, zero, unavailable];
      const pageKey = url.searchParams.get("pageKey");
      return route.fulfill({
        json: {
          chainId,
          safe: address,
          source: "alchemy-token-api",
          retrievedAt: "2026-10-16T00:00:00Z",
          candidates: candidates.map((token) => ({ token, symbol: "POISONED_INDEX" })),
          examined: candidates.length,
          skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
          nextPageKey: pageKey === null ? "second" : pageKey === "second" ? "third" : "fourth",
          labelsIncomplete: false,
        },
      });
    }
    if (url.pathname === "/api/token") {
      count++;
      active++;
      maximum = Math.max(maximum, active);
      if (count === 2) twoStarted.release();
      if ((mode === "queue" || mode === "held" || mode === "visibility") && address === safe)
        await held.promise;
      const token = url.searchParams.get("token");
      const pending = foregroundHold;
      if (pending && address === safe && (pending.token === undefined || pending.token === token)) {
        pending.count++;
        if (pending.count === (pending.token === undefined ? 2 : 1)) pending.started.release();
        await pending.held.promise;
      }
      active--;
      observations++;
      return route.fulfill({
        json: {
          chainId: mode === "mismatch" ? 8453 : chainId,
          safe: address,
          token,
          blockNumber: String(123 + observations),
          blockHash: `0x${"ab".repeat(32)}`,
          balance: token === zero ? "0" : token === second ? "1234567890123456789" : "2000000",
          decimals: token === unavailable ? null : token === second ? 18 : 6,
          symbol: "FRESH",
        },
      });
    }
    if (url.pathname === "/api/proposal/inspect") {
      const proposal = parseProposal(route.request().postDataJSON());
      return route.fulfill({
        json: {
          ...state,
          chainId: proposal.chainId,
          safe: proposal.safe,
          contractHash: proposal.safeTxHash,
          nonceMatches: true,
        },
      });
    }
    throw new Error(`Unexpected API request ${url.pathname}`);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (mode === "prices-foreground") await page.clock.install({ time: Date.now() });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    if (
      ((mode === "unsupported" || mode === "prices-foreground") &&
        /Failed to load resource.*404/.test(message.text())) ||
      (mode === "prices-discovery-busy" && /Failed to load resource.*429/.test(message.text()))
    )
      expectedConsoleErrors.push(message.text());
    else errors.push(message.text());
  });
  await page.goto(origin);
  assert.equal(
    await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
    activity,
    "Both asset fixture scopes remain explicitly paused with exact original page bytes",
  );
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-overview").waitFor();
  if (openAssets) await page.getByTestId("account-assets-nav").click();
  return {
    context,
    page,
    release() {
      held.release();
      discoveryHeld.release();
      foregroundHold?.held.release();
    },
    discoveryStarted: discoveryStarted.promise,
    releaseDiscovery: () => discoveryHeld.release(),
    holdTokenReads(token?: string, prices = false) {
      assert.equal(mode, "prices-foreground");
      assert.equal(foregroundHold, undefined);
      const pending = {
        held: gate(),
        started: gate(),
        ...(token ? { token } : {}),
        prices,
        count: 0,
      };
      foregroundHold = pending;
      return {
        started: pending.started.promise,
        release: () => {
          foregroundHold = undefined;
          pending.held.release();
        },
      };
    },
    twoStarted: twoStarted.promise,
    maximum: () => maximum,
    count: () => count,
    reads: () => ledger.filter((entry) => entry.name === name),
    name,
    expectedConsoleErrors,
  };
}
async function foregroundRefresh(browser: Browser, engine: string) {
  await (["expired", "warm"] as const).reduce<Promise<void>>(async (previous, mode) => {
    await previous;
    const fixture = await start(
      browser,
      `${engine}-prices-foreground-${mode}`,
      1280,
      "prices-foreground",
    );
    try {
      const { page } = fixture;
      await page.getByTestId("token-discovery-error").waitFor();
      await page.getByTestId("native-asset-row").getByTestId("asset-usd-value").waitFor();
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll("[data-testid=token-row]")];
        return rows.length === 8 && rows.every((row) => row.getAttribute("aria-busy") === "false");
      });
      await frames(page);
      assert.equal(
        fixture.count(),
        8,
        "Eight tracked targets settle before the foreground campaign",
      );
      // Both clocks matter: cache TTL uses Date.now; parent refresh uses performance.now.
      const nativeFiat = page.getByTestId("native-asset-row").getByTestId("asset-usd-value");
      const retainedQuote = {
        text: await nativeFiat.textContent(),
        title: await nativeFiat.getAttribute("title"),
      };
      assert.equal(retainedQuote.text, "$2,000.00");
      const beforeAge = fixture.reads().length;
      await page.clock.fastForward(mode === "expired" ? 60_000 : 1_000);
      await frames(page);
      assert.equal(
        fixture.reads().length,
        beforeAge,
        "Clock-only advancement performs no API work",
      );
      await page.evaluate(() => {
        Reflect.set(window, "__assetsHidden", true);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await frames(page);
      await page.clock.fastForward(mode === "expired" ? 120_000 : 1_000);
      await frames(page);
      assert.equal(fixture.reads().length, beforeAge, "Hidden time performs no API work");
      const prices =
        mode === "expired"
          ? page.waitForResponse(
              (response) => new URL(response.url()).pathname === "/api/asset-prices",
            )
          : Promise.resolve();
      const reads =
        mode === "expired"
          ? tokens.slice(0, 8).map((token) =>
              page.waitForResponse((response) => {
                const url = new URL(response.url());
                return url.pathname === "/api/token" && url.searchParams.get("token") === token;
              }),
            )
          : [];
      const balance =
        mode === "expired"
          ? page.waitForResponse((response) => new URL(response.url()).pathname === "/api/balance")
          : Promise.resolve();
      for (const pending of [prices, balance, ...reads]) void pending.catch(() => undefined);
      const held = mode === "expired" ? fixture.holdTokenReads(undefined, true) : undefined;
      await page.evaluate(() => {
        Reflect.set(window, "__assetsHidden", false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      if (held) {
        await held.started;
        await frames(page);
        const retainedToken = page.locator(`[data-testid="token-row"][data-token="${first}"]`);
        await retainedToken.getByTestId("token-balance").filter({ hasText: /^2$/ }).waitFor();
        assert.equal(
          await retainedToken.getByTestId("asset-usd-value").textContent(),
          "$20.00",
          "Same-Safe refresh retains the settled token quote while the fresh read is held",
        );
        assert.equal(
          await retainedToken.getByTestId("send-token").isDisabled(),
          true,
          "Retained display evidence never makes the pending revision actionable",
        );
        assert.equal(
          await page.getByText("Unavailable", { exact: true }).count(),
          0,
          "A held refresh does not flash settled values as unavailable",
        );
        held.release();
      }
      await Promise.all([prices, balance, ...reads]);
      await frames(page);
      if (mode === "warm") {
        await nativeFiat.waitFor();
        // Advance beyond the optional quiet window: a mistaken miss must appear in the ledger.
        await page.clock.fastForward(1000);
        await frames(page);
        assert.deepEqual(
          { text: await nativeFiat.textContent(), title: await nativeFiat.getAttribute("title") },
          retainedQuote,
          "Warm foreground retains the exact quote and its observation time",
        );
      }
      const requested = fixture.reads().slice(beforeAge);
      const tokenReads = requested.filter((entry) => entry.path === "/api/token");
      const priceReads = requested.filter((entry) => entry.path === "/api/asset-prices");
      const balanceReads = requested.filter((entry) => entry.path === "/api/balance");
      // Record both engines before asserting the red/green request budget below.
      foregroundBudgets.push({
        engine,
        mode,
        token: tokenReads.length,
        balance: balanceReads.length,
        prices: priceReads.length,
      });
      assert.deepEqual(
        [...new Set(tokenReads.map((entry) => entry.token))].sort(),
        mode === "expired" ? tokens.slice(0, 8).sort() : [],
      );
      for (const price of priceReads) {
        assert.deepEqual(price.tokens, tokens.slice(0, 8).sort());
        assert.equal(price.native, true);
      }
      assert.ok(fixture.maximum() <= 2, "Current asset reads retain the two-reader bound");
      results.push({
        engine,
        mode: `foreground-${mode}`,
        requests: requested,
        maxTokenReads: fixture.maximum(),
      });
    } finally {
      fixture.release();
      await fixture.context.close();
    }
  }, Promise.resolve());
}
async function foregroundCancellation(browser: Browser, engine: string) {
  assert.ok(first);
  await (["hide", "untrack"] as const).reduce<Promise<void>>(async (previous, mode) => {
    await previous;
    const fixture = await start(
      browser,
      `${engine}-prices-foreground-${mode}`,
      1280,
      "prices-foreground",
    );
    try {
      const { page } = fixture;
      await page.getByTestId("token-discovery-error").waitFor();
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll("[data-testid=token-row]")];
        return rows.length === 8 && rows.every((row) => row.getAttribute("aria-busy") === "false");
      });
      await frames(page);
      const before = fixture.reads().length;
      await page.evaluate(() => {
        Reflect.set(window, "__assetsHidden", true);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await frames(page);
      await page.clock.fastForward(120_000);
      assert.equal(fixture.reads().length, before, "Hidden expiry starts no work");
      const held = fixture.holdTokenReads(mode === "untrack" ? first : undefined);
      const price = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/asset-prices",
      );
      const balance = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/balance",
      );
      await page.evaluate(() => {
        Reflect.set(window, "__assetsHidden", false);
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await Promise.all([held.started, price, balance]);
      await frames(page);
      const nativeFiat = page.getByTestId("native-asset-row").getByTestId("asset-usd-value");
      await nativeFiat.waitFor();
      const retainedQuote = {
        text: await nativeFiat.textContent(),
        title: await nativeFiat.getAttribute("title"),
      };
      assert.equal(retainedQuote.text, "$2,000.00");
      if (mode === "hide") {
        assert.equal(
          fixture
            .reads()
            .slice(before)
            .filter((entry) => entry.path === "/api/token").length,
          2,
          "Only the two current-generation readers start while held",
        );
        await page.evaluate(() => {
          Reflect.set(window, "__assetsHidden", true);
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await frames(page);
        held.release();
        await frames(page);
        assert.equal(fixture.count(), 10, "Hide cancels six avoidable queued reads");
        const beforeResume = fixture.reads().length;
        await page.evaluate(() => {
          Reflect.set(window, "__assetsHidden", false);
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await page.waitForFunction(() =>
          [...document.querySelectorAll("[data-testid=token-row]")].every(
            (row) => row.getAttribute("aria-busy") === "false",
          ),
        );
        await frames(page);
        await page.clock.fastForward(1000);
        await frames(page);
        assert.deepEqual(
          { text: await nativeFiat.textContent(), title: await nativeFiat.getAttribute("title") },
          retainedQuote,
          "Resuming canceled token reads retains the settled quote without another price lookup",
        );
        const resumed = fixture.reads().slice(beforeResume);
        assert.equal(
          resumed.filter((entry) => entry.path === "/api/token").length,
          8,
          "Cancelled reads are retried once without cached cancellation failures",
        );
        assert.equal(
          resumed.filter((entry) => entry.path === "/api/balance").length,
          0,
          "Warm resume preserves the current native refresh",
        );
        assert.equal(resumed.filter((entry) => entry.path === "/api/asset-prices").length, 0);
      } else {
        await page
          .locator(`[data-testid="token-row"][data-token="${tokens[7]}"]`)
          .getByTestId("token-balance")
          .filter({ hasText: "2" })
          .waitFor();
        await page
          .locator(`[data-testid="token-row"][data-token="${first}"]`)
          .getByTestId("asset-details")
          .click();
        await details(page, first).getByTestId("remove-token").click();
        held.release();
        await frames(page);
        assert.equal(
          await page.locator(`[data-testid="token-row"][data-token="${first}"]`).count(),
          0,
          "Late untracked response never restores the removed token",
        );
        assert.equal(
          fixture
            .reads()
            .slice(before)
            .filter((entry) => entry.path === "/api/token").length,
          8,
          "Untracking does not restart completed siblings",
        );
        assert.equal(
          fixture
            .reads()
            .slice(before)
            .filter((entry) => entry.path === "/api/balance").length,
          1,
        );
      }
      assert.equal(fixture.maximum(), 2, "Held consumers prove the two-reader bound");
      results.push({
        engine,
        mode: `foreground-${mode}`,
        requests: fixture.reads().slice(before),
        maxTokenReads: fixture.maximum(),
      });
    } finally {
      fixture.release();
      await fixture.context.close();
    }
  }, Promise.resolve());
}
const suggestion = (page: Page, token: string) =>
  page.locator(`[data-testid="token-suggestion"][data-token="${token}"]`);
const details = (page: Page, token: string) =>
  page.locator(`[data-testid="asset-details-row"][data-token="${token}"]`);
async function verifyReview(page: Page, expected: SafeProposal) {
  await revealExactTransactionFields(page);
  await page.getByTestId("transaction-review").waitFor();
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    expected.safeTxHash,
  );
  await Object.entries(expected.transaction).reduce<Promise<void>>(
    async (previous, [field, value]) => {
      await previous;
      const element = page.getByTestId(`review-${field}`);
      assert.equal(
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim(),
        field === "operation" ? "0 · CALL" : String(value),
      );
    },
    Promise.resolve(),
  );
}
try {
  await Object.entries({ chromium, webkit }).reduce<Promise<void>>(
    async (previousEngine, [engine, type]) => {
      await previousEngine;
      const browser = await type.launch();
      try {
        await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
          await previous;
          const fixture = await start(browser, `${engine}-${width}`, width);
          try {
            const { page } = fixture;
            assert.equal(
              await page.getByTestId("token-discovery").count(),
              1,
              "Selecting a Safe must automatically show its first page of assets",
            );
            const row = suggestion(page, second);
            await row
              .getByTestId("suggested-token-balance")
              .filter({ hasText: /^1\.2345$/ })
              .waitFor();
            const balanceBox = await row.getByTestId("suggested-token-balance").boundingBox();
            assert.ok(
              balanceBox && balanceBox.width > 0 && balanceBox.height < 40,
              "The compact observed balance stays on one readable line at every width",
            );
            assert.equal(
              (await row.getByTestId("token-suggestion-symbol").textContent())?.trim(),
              "FRESH",
            );
            assert.equal(
              await page.getByRole("table", { name: "Observed asset balances" }).count(),
              1,
            );
            assert.equal(
              await row.evaluate(
                (element) =>
                  element.closest("table") ===
                    document.querySelector('[data-testid="native-asset-row"]')?.closest("table") &&
                  element.closest("table") ===
                    document.querySelector('[data-testid="token-row"]')?.closest("table"),
              ),
              true,
              "Native, tracked and discovered assets belong to one holdings table",
            );
            assert.equal(
              await page.getByRole("heading", { name: "Tokens found", exact: true }).count(),
              0,
            );
            assert.equal(
              await details(page, second).getByTestId("token-exact-balance").isVisible(),
              false,
            );
            const identityReads = ledger.length;
            const identityPosition = () =>
              row.evaluate((element) => {
                const name = element.querySelector(".tracked-token-name strong");
                const disclosure = element.querySelector('[data-testid="asset-details"]');
                if (!name || !disclosure) throw new Error("Missing actual asset identity");
                const nameBox = name.getBoundingClientRect();
                const disclosureBox = disclosure.getBoundingClientRect();
                const text = disclosure.firstChild;
                if (!text || text.nodeType !== Node.TEXT_NODE)
                  throw new Error("Missing compact asset disclosure text");
                const range = document.createRange();
                range.selectNodeContents(text);
                const textLines = [...range.getClientRects()].filter(
                  (bounds) => bounds.width > 0 && bounds.height > 0,
                ).length;
                return {
                  textLines,
                  nameLeft: nameBox.left,
                  disclosureLeft: disclosureBox.left,
                  disclosureWidth: disclosureBox.width,
                  disclosureHeight: disclosureBox.height,
                  expanded: disclosure.getAttribute("aria-expanded"),
                };
              });
            const identityClosed = await identityPosition();
            assert.equal(identityClosed.expanded, "false");
            await row.getByTestId("asset-details").click();
            const identityOpen = await identityPosition();
            assert.equal(identityOpen.expanded, "true");
            assert.equal(identityOpen.nameLeft, identityClosed.nameLeft);
            assert.equal(identityOpen.disclosureLeft, identityClosed.disclosureLeft);
            if (width <= 620) {
              assert(Math.abs(identityOpen.nameLeft - identityOpen.disclosureLeft) <= 1);
              assert(identityOpen.disclosureHeight >= 44);
              assert.equal(identityClosed.textLines, 1, "Compact identity stays on one line");
              assert.equal(identityOpen.textLines, 1, "Expanded identity stays on one line");
            }
            assert.equal(
              ledger.length,
              identityReads,
              "Opening asset identity starts no API reads",
            );
            const detailsBox = await details(page, second).boundingBox();
            const tableBox = await page
              .getByRole("table", { name: "Observed asset balances" })
              .boundingBox();
            assert.ok(
              detailsBox && tableBox && detailsBox.width >= tableBox.width * 0.95,
              "Expanded asset details use the table width at every viewport",
            );
            assert.equal(
              (await details(page, second).getByTestId("token-exact-balance").innerText()).trim(),
              "1.234567890123456789",
            );
            await openOnchainDetails(details(page, second));
            assert.equal(
              (await details(page, second).getByTestId("token-base-units").innerText()).trim(),
              "1234567890123456789 base units.",
            );
            assert.match(
              await details(page, second).getByTestId("token-suggestion-address").innerText(),
              new RegExp(second),
            );
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              true,
            );
            await page.screenshot({
              path: resolve(output, `${engine}-${width}-asset-details.png`),
              fullPage: true,
            });
            await row.getByTestId("asset-details").click();
            const identityReclosed = await identityPosition();
            assert.deepEqual(
              identityReclosed,
              identityClosed,
              "Closing restores the same identity geometry",
            );
            assert.equal(
              ledger.length,
              identityReads,
              "Inspecting and closing details starts no API reads",
            );
            assetIdentityMeasurements.push({
              engine,
              width,
              closed: identityClosed,
              open: identityOpen,
              reclosed: identityReclosed,
            });
            await suggestion(page, zero)
              .getByTestId("suggested-token-balance")
              .filter({ hasText: "0" })
              .waitFor();
            await suggestion(page, unavailable)
              .getByTestId("suggested-token-balance")
              .filter({ hasText: "Unavailable" })
              .waitFor();
            assert.equal(
              await suggestion(page, unavailable).getByTestId("send-suggested-token").isDisabled(),
              true,
            );
            assert.equal(
              await suggestion(page, unavailable)
                .getByTestId("suggested-token-balance")
                .evaluate((element) => {
                  const text = element.firstChild;
                  if (!text || text.nodeType !== Node.TEXT_NODE)
                    throw new Error("Missing unavailable label");
                  const range = document.createRange();
                  range.selectNodeContents(text);
                  return range.getClientRects().length;
                }),
              1,
              "Unavailable must remain a whole word on narrow screens",
            );
            assert.equal(
              fixture.reads().filter((entry) => entry.path === "/api/token-discovery").length,
              1,
            );
            assert.equal(
              fixture.reads().filter((entry) => entry.path === "/api/token").length,
              4,
              "Tracked/discovered overlap must share one token read",
            );
            assert.ok(fixture.maximum() <= 2);
            const preferences = await page.evaluate(() =>
              localStorage.getItem("safu.tracked-tokens.v1"),
            );
            assert.ok(
              preferences && !preferences.includes(second),
              "Discovery must not silently track dust",
            );
            await suggestion(page, zero).getByTestId("asset-details").click();
            await details(page, zero).getByTestId("hide-suggested-token").click();
            assert.equal(await suggestion(page, zero).count(), 0);
            assert.equal(
              await page.evaluate(() => localStorage.getItem("safu.tracked-tokens.v1")),
              preferences,
            );
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              true,
            );
            await page.screenshot({
              path: resolve(output, `${engine}-${width}.png`),
              fullPage: true,
            });
            const readsBeforeSections = fixture.reads().length;
            await page.getByTestId("account-assets-nav").click();
            await frames(page);
            assert.equal(new URL(page.url()).pathname, `/safes/1/${safe}/assets`);
            await measureAssetRows(page, engine, `${width}:assets`);
            await page.screenshot({
              path: resolve(output, `${engine}-${width}-assets-page.png`),
              fullPage: true,
            });
            await page.getByTestId("account-overview-nav").click();
            await frames(page);
            await measureAssetRows(page, engine, `${width}:overview`);
            assert.equal(
              fixture.reads().length,
              readsBeforeSections,
              "Moving between Overview and Assets reuses settled holdings",
            );
            await row.getByTestId("send-suggested-token").click();
            await page.getByTestId("transaction-to").fill(recipient);
            const max = page.getByTestId("send-max");
            assert.equal(await max.isEnabled(), true, "Max uses the current token observation");
            await max.click();
            assert.equal(
              await page.getByTestId("transaction-value").inputValue(),
              "1.234567890123456789",
            );
            await page.getByTestId("transaction-value").fill("1.2");
            const beforeReview = fixture.reads().length;
            await page.getByTestId("compose-proposal").click();
            const expected = createProposal({
              chainId: 1,
              safe,
              transaction: {
                to: second,
                value: "0",
                data: encodeFunctionData({
                  abi: parseAbi([
                    "function transfer(address recipient,uint256 amount) returns(bool)",
                  ]),
                  functionName: "transfer",
                  args: [recipient, 1_200_000_000_000_000_000n],
                }),
                operation: 0,
                nonce: "7",
                safeTxGas: "0",
                baseGas: "0",
                gasPrice: "0",
                gasToken: zeroAddress,
                refundReceiver: zeroAddress,
              },
            });
            await verifyReview(page, expected);
            const reviewRequests = fixture.reads().slice(beforeReview);
            assert.deepEqual(
              reviewRequests.map(({ path, method, safe: requestSafe }) => ({
                path,
                method,
                safe: requestSafe,
              })),
              [
                { path: "/api/safe", method: "GET", safe },
                { path: "/api/proposal/inspect", method: "POST", safe },
              ],
              "Explicit transfer Review refreshes this Safe exactly once before inspection",
            );
            const refresh = reviewRequests[0];
            assert.ok(refresh);
            explicitReviewRefreshes.add(refresh);
            assert.equal(
              await page.evaluate(() => localStorage.getItem("safu.tracked-tokens.v1")),
              preferences,
            );
            await page.getByTestId("edit-transaction").click();
            await page.getByTestId("cancel-transaction").click();
            await suggestion(page, second).getByTestId("send-suggested-token").waitFor();
            assert.equal(await suggestion(page, zero).count(), 0, "Hide lasts for this Safe visit");
            const readsBeforeTracking = fixture.count();
            await suggestion(page, second).getByTestId("asset-details").click();
            await details(page, second).getByTestId("track-suggested-token").click();
            await page
              .locator(`[data-testid="token-row"][data-token="${second}"]`)
              .getByTestId("token-balance")
              .filter({ hasText: /^1\.2345$/ })
              .waitFor();
            assert.equal(
              fixture.count(),
              readsBeforeTracking,
              "Explicit tracking reuses the fresh observation",
            );
            assert.ok(
              (await page.evaluate(() => localStorage.getItem("safu.tracked-tokens.v1")))?.includes(
                second,
              ),
            );
            results.push({
              engine,
              width,
              hash: expected.safeTxHash,
              requests: fixture.reads(),
              maxTokenReads: fixture.maximum(),
            });
          } finally {
            fixture.release();
            await fixture.context.close();
          }
        }, Promise.resolve());
        await (
          ["queue", "held", "visibility", "mismatch", "unsupported", "hidden"] as const
        ).reduce<Promise<void>>(async (previousMode, mode) => {
          await previousMode;
          const fixture = await start(browser, `${engine}-${mode}`, 1280, mode);
          try {
            const { page } = fixture;
            if (mode === "queue") {
              await fixture.twoStarted;
              await page.getByTestId("token-suggestion").first().waitFor();
              assert.equal(fixture.count(), 2);
              fixture.release();
              await page.waitForFunction(
                () =>
                  document.querySelectorAll('[data-testid="send-suggested-token"]:enabled')
                    .length === 8,
              );
              assert.equal(fixture.count(), 16);
              assert.equal(
                new Set(
                  fixture
                    .reads()
                    .filter((entry) => entry.path === "/api/token")
                    .map((entry) => entry.token),
                ).size,
                16,
              );
              assert.equal(fixture.maximum(), 2);
              const continuation = page.getByTestId("more-token-suggestions");
              const focusTarget = page.locator("#tracked-token-heading");
              const continuationResponse = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return (
                  url.pathname === "/api/token-discovery" &&
                  url.searchParams.get("pageKey") === "second" &&
                  response.status() === 200
                );
              });
              await continuation.focus();
              await page.keyboard.press("Enter");
              await continuationResponse;
              await page.waitForFunction(
                () =>
                  document
                    .querySelector("[data-testid=token-discovery]")
                    ?.getAttribute("aria-busy") === "false",
              );
              await frames(page);
              assert.equal(await focusTarget.isVisible(), true);
              assert.equal(
                await focusTarget.evaluate((element) => element === document.activeElement),
                true,
                "Keyboard continuation retains a visible named destination after status hides",
              );
              const heldContinuation = gate();
              const continuationStarted = gate();
              const continuationPattern = "**/api/token-discovery?**";
              const holdContinuation = async (route: Route) => {
                continuationStarted.release();
                await heldContinuation.promise;
                await route.fallback();
              };
              await page.route(continuationPattern, holdContinuation);
              try {
                await continuation.focus();
                await page.keyboard.press("Enter");
                await fixtureDeadline(continuationStarted.promise, "Continuation did not start");
                const forwardTab =
                  engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
                await page.keyboard.press(forwardTab);
                const refresh = page.getByRole("button", { name: "Refresh assets", exact: true });
                assert.equal(
                  await refresh.evaluate((element) => element === document.activeElement),
                  true,
                  "Keyboard users can leave the pending discovery destination",
                );
                heldContinuation.release();
                await page
                  .getByText("Search limit reached. Refresh to start a new search.")
                  .waitFor();
                await frames(page);
                assert.equal(
                  await refresh.evaluate((element) => element === document.activeElement),
                  true,
                  "Completing discovery never steals focus back after the user moves elsewhere",
                );
              } finally {
                heldContinuation.release();
                await page.unroute(continuationPattern, holdContinuation);
              }
              await page
                .getByText("Search limit reached. Refresh to start a new search.")
                .waitFor();
              assert.equal(
                fixture.reads().filter((entry) => entry.path === "/api/token-discovery").length,
                3,
              );
              assert.equal(await page.getByTestId("more-token-suggestions").count(), 0);
              assert.equal(
                fixture.count(),
                16,
                "Repeated addresses across explicit pages reuse fresh reads",
              );
            } else if (mode === "visibility") {
              await fixture.twoStarted;
              await page.getByTestId("token-suggestion").first().waitFor();
              await page.evaluate(() => {
                Reflect.set(window, "__assetsHidden", true);
                document.dispatchEvent(new Event("visibilitychange"));
              });
              await frames(page);
              fixture.release();
              await frames(page);
              assert.equal(
                fixture.count(),
                2,
                "Hiding the page stops the remaining fourteen queued reads",
              );
              await page.evaluate(() => {
                Reflect.set(window, "__assetsHidden", false);
                document.dispatchEvent(new Event("visibilitychange"));
              });
              await page.waitForFunction(
                () =>
                  document.querySelectorAll('[data-testid="send-suggested-token"]:enabled')
                    .length === 8,
              );
              assert.equal(
                fixture.count(),
                18,
                "Foreground resumes aborted reads without a cached source failure",
              );
              assert.equal(fixture.maximum(), 2);
            } else if (mode === "held") {
              await fixture.twoStarted;
              const heldRows = page.getByTestId("token-row");
              await heldRows.first().waitFor();
              assert.equal(await heldRows.count(), 8);
              assert.equal(
                await heldRows.evaluateAll((rows) =>
                  rows.every((row) => row.getAttribute("aria-busy") === "true"),
                ),
                true,
                "First-load rows remain neutral skeletons while the two-reader queue is held",
              );
              assert.equal(
                await page.locator('[data-loading="Loading token balance"]').count(),
                8,
                "Every held first-load balance uses neutral loading geometry",
              );
              assert.equal(await page.getByText("Unavailable", { exact: true }).count(), 0);
              assert.equal(
                await page
                  .getByTestId("send-token")
                  .evaluateAll((buttons) =>
                    buttons.every((button) => (button as HTMLButtonElement).disabled),
                  ),
                true,
                "First-load skeletons cannot authorize token sends",
              );
              await Promise.all([
                page.waitForResponse((response) => {
                  const url = new URL(response.url());
                  return (
                    response.request().method() === "GET" &&
                    response.status() === 200 &&
                    url.pathname === "/api/token-discovery" &&
                    url.searchParams.get("chainId") === "8453" &&
                    url.searchParams.get("safe") === other
                  );
                }),
                page.getByRole("button", { name: "Open Operations", exact: true }).click(),
              ]);
              await page.getByTestId("account-overview").filter({ hasText: other }).waitFor();
              await page
                .locator(
                  '[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]',
                )
                .getByText("Asset sources", { exact: true })
                .waitFor();
              await page.getByTestId("native-asset-balance").filter({ hasText: "1 ETH" }).waitFor();
              assert.equal(
                (await page.getByTestId("token-discovery-status").textContent())?.trim(),
                "No additional assets found.",
                "A partial zero-candidate page retains guidance even beside current visible holdings",
              );
              assert.equal(
                await page
                  .getByTestId("token-discovery")
                  .getByText("Partial portfolio.", { exact: false })
                  .count(),
                1,
                "The bounded source disclosure remains present without a completeness claim",
              );
              assert.equal(await page.getByTestId("more-token-suggestions").isVisible(), true);
              assert.equal(
                await page.locator(`[data-token="${first}"]`).count(),
                0,
                "Switching to Safe B removes every held Safe A row before A settles",
              );
              fixture.release();
              await frames(page);
              assert.equal(
                fixture
                  .reads()
                  .filter((entry) => entry.path === "/api/token" && entry.safe === safe).length,
                2,
              );
              assert.equal(await page.getByTestId("token-row").count(), 0);
              assert.equal(await page.getByTestId("token-suggestion").count(), 0);
              const heldDiscovery = fixture
                .reads()
                .filter((entry) => entry.path === "/api/token-discovery");
              const transientDiscovery = heldDiscovery.filter((entry) => entry.safe === safe);
              assert.equal(
                heldDiscovery.filter((entry) => entry.safe === other).length,
                1,
                "The selected Safe B performs one witnessed discovery read",
              );
              assert.ok(
                transientDiscovery.length <= 1,
                "The transient Safe A starts at most one optional discovery before selection",
              );
              assert.equal(
                heldDiscovery.length,
                1 + transientDiscovery.length,
                "Held selection starts discovery only for Safe B and the bounded transient Safe A",
              );
            } else if (mode === "mismatch") {
              await suggestion(page, second)
                .getByTestId("suggested-token-balance")
                .filter({ hasText: "Unavailable" })
                .waitFor();
              assert.equal(
                await suggestion(page, second).getByTestId("send-suggested-token").isDisabled(),
                true,
              );
            } else if (mode === "unsupported") {
              await page.getByTestId("token-discovery-error").waitFor();
              await page.getByTestId("native-asset-balance").filter({ hasText: "1 ETH" }).waitFor();
              assert.equal(await page.getByTestId("token-discovery-error").isVisible(), true);
              assert.notEqual(
                (await page.getByTestId("token-discovery-error").textContent())?.trim(),
                "",
              );
              const before = fixture
                .reads()
                .filter((entry) => entry.path === "/api/token-discovery").length;
              await page.getByTestId("account-overview-nav").click();
              await page.getByTestId("send-transaction").click();
              await page.getByTestId("cancel-transaction").click();
              await page.getByTestId("token-discovery-error").waitFor();
              await frames(page);
              assert.equal(
                fixture.expectedConsoleErrors.length,
                1,
                "Only the deliberate unsupported response reports HTTP404",
              );
              assert.equal(
                fixture.reads().filter((entry) => entry.path === "/api/token-discovery").length,
                before,
              );
            } else {
              await frames(page);
              assert.equal(await page.evaluate(() => document.visibilityState), "hidden");
              assert.equal(
                fixture
                  .reads()
                  .filter(
                    (entry) => entry.path === "/api/token" || entry.path === "/api/token-discovery",
                  ).length,
                0,
              );
              await page.evaluate(() => {
                Reflect.set(window, "__assetsHidden", false);
                document.dispatchEvent(new Event("visibilitychange"));
              });
              await suggestion(page, second)
                .getByTestId("suggested-token-balance")
                .filter({ hasText: /^1\.2345$/ })
                .waitFor();
              const before = fixture.count();
              await page.getByTestId("account-overview-nav").click();
              await page.getByTestId("send-transaction").click();
              await page.getByTestId("cancel-transaction").click();
              await suggestion(page, second).getByTestId("suggested-token-balance").waitFor();
              await frames(page);
              assert.equal(
                fixture.count(),
                before,
                "Fresh scoped observations survive overview remount",
              );
              await page.evaluate(() => Reflect.set(window, "__assetsClock", Date.now() + 60_001));
              await page.getByTestId("send-transaction").click();
              await page.getByTestId("cancel-transaction").click();
              await page.waitForFunction(
                () =>
                  document.querySelectorAll('[data-testid="send-suggested-token"]:enabled')
                    .length === 2,
              );
              await page.waitForFunction(
                (addresses) =>
                  document
                    .querySelector('[data-testid="tracked-tokens"]')
                    ?.getAttribute("aria-busy") === "false" &&
                  addresses.every(
                    (address) =>
                      document
                        .querySelector(`[data-token="${address}"][aria-busy]`)
                        ?.getAttribute("aria-busy") === "false",
                  ),
                [first, second, zero, unavailable],
              );
              assert.equal(
                fixture.count(),
                before + 4,
                "Expired observations are reread once on visible remount",
              );
              assert.deepEqual(
                fixture
                  .reads()
                  .filter((entry) => entry.path === "/api/token")
                  .slice(before)
                  .map((entry) => entry.token)
                  .sort(),
                [first, second, zero, unavailable].sort(),
                "Expired refresh observes each positive, zero and unavailable candidate exactly once",
              );
              const nativeReadsBeforeRefresh = fixture
                .reads()
                .filter((entry) => entry.path === "/api/balance").length;
              await Promise.all([
                page.waitForResponse((response) => {
                  const url = new URL(response.url());
                  return (
                    response.request().method() === "GET" &&
                    response.status() === 200 &&
                    url.pathname === "/api/token-discovery" &&
                    url.searchParams.get("chainId") === "1" &&
                    url.searchParams.get("safe") === safe
                  );
                }),
                page.getByTestId("refresh-tokens").click(),
              ]);
              await page.waitForFunction(
                () =>
                  document.querySelectorAll('[data-testid="send-suggested-token"]:enabled')
                    .length === 2,
              );
              await page.waitForFunction(
                (addresses) =>
                  document
                    .querySelector('[data-testid="tracked-tokens"]')
                    ?.getAttribute("aria-busy") === "false" &&
                  addresses.every(
                    (address) =>
                      document
                        .querySelector(`[data-token="${address}"][aria-busy]`)
                        ?.getAttribute("aria-busy") === "false",
                  ),
                [first, second, zero, unavailable],
              );
              assert.equal(
                fixture.count(),
                before + 8,
                "Manual refresh invalidates usable and unavailable observations",
              );
              assert.deepEqual(
                fixture
                  .reads()
                  .filter((entry) => entry.path === "/api/token")
                  .slice(before + 4)
                  .map((entry) => entry.token)
                  .sort(),
                [first, second, zero, unavailable].sort(),
                "Manual refresh observes each positive, zero and unavailable candidate exactly once",
              );
              assert.equal(
                fixture.reads().filter((entry) => entry.path === "/api/balance").length,
                nativeReadsBeforeRefresh + 1,
                "The same explicit refresh updates the native holding once",
              );
              assert.equal(
                fixture.reads().filter((entry) => entry.path === "/api/token-discovery").length,
                3,
                "Initial, expired and explicit refreshes each perform one discovery read",
              );
              assert.equal(
                fixture.reads().filter((entry) => entry.path === "/api/balance").length,
                2,
                "Initial and explicit refreshes each perform one native balance read",
              );
              assert.equal(
                fixture.reads().filter((entry) => entry.path === "/api/token").length,
                12,
                "Initial, expired and explicit refreshes each perform four token reads",
              );
            }
            results.push({
              engine,
              mode,
              requests: fixture.reads(),
              maxTokenReads: fixture.maximum(),
            });
          } finally {
            fixture.release();
            await fixture.context.close();
          }
        }, Promise.resolve());
        {
          const fixture = await start(
            browser,
            `${engine}-prices-discovery-busy`,
            1280,
            "prices-discovery-busy",
            false,
          );
          try {
            const { page } = fixture;
            await fixtureDeadline(
              fixture.discoveryStarted,
              "Initial discovery did not reach the controlled route",
            );
            assert.equal(
              fixture.reads().filter((entry) => entry.path === "/api/asset-prices").length,
              0,
              "A native-only optional price read waits while initial discovery is pending",
            );
            await page
              .getByTestId("portfolio-usd-value")
              .locator('[data-loading="Loading portfolio"]')
              .waitFor();
            await page.locator('[data-loading="Refreshing assets"]').waitFor();
            const nativePriceResponse = page.waitForResponse((response) => {
              const url = new URL(response.url());
              return (
                response.request().method() === "GET" &&
                response.status() === 200 &&
                url.pathname === "/api/asset-prices" &&
                url.searchParams.get("native") === "true" &&
                url.searchParams.getAll("token").length === 0
              );
            });
            fixture.releaseDiscovery();
            await page
              .getByTestId("token-discovery-error")
              .filter({ hasText: "Safu read capacity was busy." })
              .waitFor();
            assert.equal(
              await page.getByTestId("token-discovery-error").textContent(),
              "Safu read capacity was busy.",
              "The existing busy code selects closed copy independently of response prose",
            );
            await page.getByTestId("portfolio-usd-value").filter({ hasText: /^—$/ }).waitFor();
            await page.getByText("Asset discovery unavailable", { exact: true }).waitFor();
            await nativePriceResponse;
            await frames(page);
            assert.equal(
              await page.locator("[data-loading]").count(),
              0,
              "A settled discovery failure replaces first-load skeletons with the real failure",
            );
            assert.notEqual(
              (await page.getByTestId("portfolio-usd-value").textContent())?.trim(),
              "$0.00",
              "Failed discovery cannot present the unknown portfolio as a complete zero",
            );
            await measureAssetRows(page, engine, "busy-failed:1280");
            await page.screenshot({
              path: resolve(output, `${engine}-prices-discovery-busy-failed-1280.png`),
              fullPage: true,
            });
            const failedReads = fixture.reads().length;
            await page.setViewportSize({ width: 320, height: 1000 });
            await frames(page);
            assert.equal(
              fixture.reads().length,
              failedReads,
              "Resizing the failed discovery state performs no API work",
            );
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              true,
              "The unavailable portfolio state fits the 320px viewport",
            );
            await page.getByTestId("portfolio-usd-value").filter({ hasText: /^—$/ }).waitFor();
            assert.notEqual(
              (await page.getByTestId("portfolio-usd-value").textContent())?.trim(),
              "$0.00",
              "The mobile unavailable state cannot present the unknown portfolio as zero",
            );
            const retry = page.getByRole("button", { name: "Try again", exact: true });
            const retryBox = await retry.boundingBox();
            assert.ok(
              retryBox && retryBox.height >= 44,
              "The mobile retry control remains 44px tall",
            );
            await measureAssetRows(page, engine, "busy-failed:320");
            await page.screenshot({
              path: resolve(output, `${engine}-prices-discovery-busy-failed-320.png`),
              fullPage: true,
            });
            await retry.focus();
            await page.keyboard.press("Enter");
            await page.getByTestId("portfolio-usd-value").filter({ hasText: "$23.08" }).waitFor();
            await page
              .getByText("Partial value · more assets may be available", { exact: true })
              .waitFor();
            const recoveredSuggestions = [
              [first, "2"],
              [second, "1.2345"],
              [zero, "0"],
              [unavailable, "Unavailable"],
            ] as const;
            assert.equal(
              await page.getByTestId("token-suggestion").count(),
              recoveredSuggestions.length,
              "Recovery renders exactly the four discovered asset suggestions",
            );
            await Promise.all(
              recoveredSuggestions.map(async ([token, balance]) => {
                const row = suggestion(page, token);
                assert.equal(await row.count(), 1, `Recovery renders suggestion ${token} once`);
                await row.waitFor({ state: "attached" });
                await page.waitForFunction(
                  (address) =>
                    document
                      .querySelector(`[data-testid="token-suggestion"][data-token="${address}"]`)
                      ?.getAttribute("aria-busy") === "false",
                  token,
                );
                const balanceNode = row.getByTestId("suggested-token-balance");
                // Mobile previews intentionally hide later rows; settlement still occurs in the DOM.
                await balanceNode.filter({ hasText: balance }).waitFor({ state: "attached" });
                assert.equal(
                  await balanceNode.evaluate((element) => element.firstChild?.textContent),
                  balance,
                  `Recovered suggestion ${token} shows the exact primary balance`,
                );
                assert.equal(await row.getAttribute("aria-busy"), "false");
              }),
            );
            await frames(page);
            const discoveryFocus = page.locator("#tracked-token-heading");
            assert.equal(await discoveryFocus.isVisible(), true);
            assert.equal(
              await discoveryFocus.evaluate((element) => element === document.activeElement),
              true,
              "Successful keyboard retry retains a visible named destination after status hides",
            );
            const retryFocusGeometry = await discoveryFocus.evaluate((element) => {
              const bounds = element.getBoundingClientRect();
              const focusedRect: unknown = bounds.toJSON();
              const nav = document.querySelector(".account-navigation");
              const navBounds = nav?.getBoundingClientRect();
              const navRect: unknown = navBounds?.toJSON() ?? null;
              const viewport = window.visualViewport;
              const center = {
                x: bounds.left + bounds.width / 2,
                y: bounds.top + bounds.height / 2,
              };
              const hit = document.elementFromPoint(center.x, center.y);
              return {
                focused: element === document.activeElement,
                focusedRect,
                navRect,
                innerWidth,
                innerHeight,
                scrollX,
                scrollY,
                devicePixelRatio,
                fullyInsideViewport:
                  bounds.width > 0 &&
                  bounds.height > 0 &&
                  bounds.left >= (viewport?.offsetLeft ?? 0) &&
                  bounds.right <= (viewport?.offsetLeft ?? 0) + (viewport?.width ?? innerWidth) &&
                  bounds.top >= (viewport?.offsetTop ?? 0) &&
                  bounds.bottom <= (viewport?.offsetTop ?? 0) + (viewport?.height ?? innerHeight),
                fullyAboveNav: navBounds !== undefined && bounds.bottom <= navBounds.top,
                visualViewport: viewport
                  ? {
                      width: viewport.width,
                      height: viewport.height,
                      offsetLeft: viewport.offsetLeft,
                      offsetTop: viewport.offsetTop,
                      pageLeft: viewport.pageLeft,
                      pageTop: viewport.pageTop,
                      scale: viewport.scale,
                    }
                  : null,
                center: {
                  ...center,
                  hit: hit
                    ? {
                        tag: hit.tagName,
                        testId: hit.getAttribute("data-testid"),
                        ownedByFocusTarget: element.contains(hit),
                        ownedByNav: nav?.contains(hit) ?? false,
                      }
                    : null,
                },
              };
            });
            assert.equal(
              retryFocusGeometry.fullyInsideViewport,
              true,
              "The complete retry focus heading remains inside the visual viewport",
            );
            assert.equal(
              retryFocusGeometry.fullyAboveNav,
              true,
              "The complete retry focus heading remains above the fixed mobile navigation",
            );
            assert.equal(
              retryFocusGeometry.center.hit?.ownedByFocusTarget,
              true,
              "The focused heading owns its visible center hit target",
            );
            const discovery = fixture
              .reads()
              .filter((entry) => entry.path === "/api/token-discovery");
            assert.equal(discovery.length, 2, "Retry remains an explicit user action");
            const priceReads = fixture
              .reads()
              .filter((entry) => entry.path === "/api/asset-prices");
            assert.deepEqual(
              priceReads.at(-1) && {
                requested: priceReads.at(-1)?.tokens,
                native: priceReads.at(-1)?.native,
              },
              { requested: [first, second, zero, unavailable].sort(), native: true },
              "Settled discovery batches native and discovered prices",
            );
            assert.ok(priceReads.length <= 2, "Failure and retry keep price work bounded");
            assert.equal(
              fixture.expectedConsoleErrors.length,
              1,
              "Only the deliberate busy response reports HTTP429",
            );
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              true,
              "The recovered portfolio state fits the 320px viewport",
            );
            await measureAssetRows(page, engine, "busy-recovered:320");
            await page.screenshot({
              path: resolve(output, `${engine}-prices-discovery-busy-recovered-320.png`),
              fullPage: true,
            });
            const recoveredReads = fixture.reads().length;
            await page.setViewportSize({ width: 1280, height: 1000 });
            await frames(page);
            assert.equal(
              fixture.reads().length,
              recoveredReads,
              "Restoring the recovered viewport performs no API work",
            );
            assert.equal(
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              true,
              "The recovered portfolio state fits the restored viewport",
            );
            await page.getByTestId("portfolio-usd-value").filter({ hasText: "$23.08" }).waitFor();
            await page
              .getByText("Partial value · more assets may be available", { exact: true })
              .waitFor();
            await Promise.all(
              recoveredSuggestions.map(async ([token]) =>
                assert.equal(await suggestion(page, token).isVisible(), true),
              ),
            );
            await measureAssetRows(page, engine, "busy-recovered:1280");
            await page.screenshot({
              path: resolve(output, `${engine}-prices-discovery-busy-recovered-1280.png`),
              fullPage: true,
            });
            results.push({
              engine,
              mode: "prices-discovery-busy",
              requests: fixture.reads(),
              retryFocusGeometry,
            });
          } finally {
            fixture.release();
            await fixture.context.close();
          }
        }
        await (["prices", "prices-mismatch"] as const).reduce<Promise<void>>(
          async (previous, mode) => {
            await previous;
            const fixture = await start(browser, `${engine}-${mode}`, 1280, mode);
            try {
              const { page } = fixture;
              const native = page.getByTestId("native-asset-row");
              await suggestion(page, second)
                .getByTestId("suggested-token-balance")
                .filter({ hasText: /^1\.2345$/ })
                .waitFor();
              if (mode === "prices") {
                await native
                  .getByTestId("asset-usd-value")
                  .filter({ hasText: "$2,000.00" })
                  .waitFor();
                await suggestion(page, second)
                  .getByTestId("asset-usd-value")
                  .filter({ hasText: "$3.08" })
                  .waitFor();
                assert.equal(
                  await suggestion(page, unavailable).getByTestId("asset-usd-value").count(),
                  0,
                  "A quote cannot replace unavailable token precision",
                );
                assert.equal(
                  await suggestion(page, zero).getByTestId("asset-usd-value").count(),
                  0,
                  "A stale quote is absent, never shown as a zero-dollar value",
                );
                await page.screenshot({
                  path: resolve(output, `${engine}-asset-prices.png`),
                  fullPage: true,
                });
                await page.getByTestId("account-home").click();
                await page.getByTestId("saved-safe-card").filter({ hasText: "Operations" }).click();
                await native
                  .getByTestId("asset-usd-value")
                  .filter({ hasText: "$3,000.00" })
                  .waitFor();
                assert.equal(
                  await page.getByTestId("asset-usd-value").count(),
                  1,
                  "Switching networks replaces the previous token and native prices",
                );
              } else {
                await frames(page);
                assert.equal(
                  await page.getByTestId("asset-usd-value").count(),
                  0,
                  "A response for another chain is never rendered",
                );
              }
              assert.ok(fixture.reads().some((entry) => entry.path === "/api/asset-prices"));
              assert.ok(
                fixture.reads().filter((entry) => entry.path === "/api/asset-prices").length <= 4,
                "Native and token prices use bounded batched reads",
              );
              results.push({ engine, mode, requests: fixture.reads() });
            } finally {
              fixture.release();
              await fixture.context.close();
            }
          },
          Promise.resolve(),
        );
        await foregroundRefresh(browser, engine);
        await foregroundCancellation(browser, engine);
      } finally {
        await browser.close();
      }
    },
    Promise.resolve(),
  );
  await writeFile(
    resolve(output, "foreground-budgets.json"),
    JSON.stringify(foregroundBudgets, null, 2),
  );
  assert.deepEqual(
    foregroundBudgets,
    ["chromium", "webkit"].flatMap((engine) => [
      { engine, mode: "expired", token: 8, balance: 1, prices: 1 },
      { engine, mode: "warm", token: 0, balance: 0, prices: 0 },
    ]),
    "Foreground enables only the current asset revision, without old-revision starts",
  );
  assert.equal(
    explicitReviewRefreshes.size,
    8,
    "Each engine's four explicit transfer Reviews perform one witnessed fresh account read",
  );
  const legacyLedger = ledger.filter(
    (entry) => !entry.name.includes("-prices") && !explicitReviewRefreshes.has(entry),
  );
  const transientHeldDiscoveries = legacyLedger.filter(
    (entry) =>
      ["chromium-held", "webkit-held"].includes(entry.name) &&
      entry.method === "GET" &&
      entry.path === "/api/token-discovery" &&
      entry.safe === safe,
  );
  assert.ok(
    transientHeldDiscoveries.length <= 2,
    "Each engine starts at most one optional discovery for the transient Safe A selection",
  );
  assert.equal(
    legacyLedger.length - transientHeldDiscoveries.length,
    240,
    `The required 20-case asset-read ledger is exact after attributed transient Safe A starts: ${JSON.stringify(legacyLedger)}`,
  );
  assert.equal(
    ledger.filter((entry) => !entry.name.includes("-prices") && entry.path === "/api/asset-prices")
      .length,
    0,
    "Older services without the price capability receive no optional price requests",
  );
  assert.equal(
    ledger.filter((entry) => entry.path === "/api/safe-import").length,
    0,
    "Already-observed transaction categories must not start unrelated activity imports",
  );
  assert.deepEqual(wallet, []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.equal(assetRowMeasurements.length, 24, "Every existing selected viewport was measured");
  assert.equal(
    assetIdentityMeasurements.length,
    8,
    "Existing four widths in both engines exercise identity open/close",
  );
  assert.deepEqual(assetRowFailures, [], "Asset balance text and actions retain a four-pixel gap");
  await writeFile(
    resolve(output, "results.json"),
    JSON.stringify(
      { base: "39564de0f5c149c0db3686eb796931ae47d8438d", dist, results, wallet, external, errors },
      null,
      2,
    ),
  );
  console.log(
    `Automatic assets passed: ${results.length} native cases, ${ledger.length} controlled API reads, no wallet/external requests.`,
  );
} finally {
  const geometryReport = JSON.stringify(
    {
      casesCompleted: results.length,
      measurements: assetRowMeasurements,
      identityMeasurements: assetIdentityMeasurements,
      failures: assetRowFailures,
    },
    null,
    2,
  );
  assert(Buffer.byteLength(geometryReport) <= 4 * 1024 * 1024, "Bounded asset geometry report");
  await writeFile(resolve(output, "row-geometry.json"), geometryReport, { flag: "wx" });
  await writeFile(resolve(output, "request-ledger.json"), JSON.stringify(ledger, null, 2));
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
}
