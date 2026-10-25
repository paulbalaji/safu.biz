import {
  revealTokenReviewDetails,
  revealExactTransactionFields,
  openOnchainDetails,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Browser, BrowserContext, Page, Route } from "playwright";
import { encodeFunctionData, parseAbi, zeroAddress, type Address } from "viem";
import { parseProposal, type SafeProposal } from "@safu/core";

export type DiscoveryScenario = "poisoned" | "pages" | "loop" | "malformed" | "private-error";
interface RpcCall {
  method: string;
  params?: unknown[] | undefined;
}
interface Input {
  origin: string;
  safe: Address;
  otherSafe: Address;
  tokens: Address[];
  recipient: Address;
  reportDirectory: string;
  rpcCalls(): readonly RpcCall[];
  setScenario(scenario: DiscoveryScenario): void;
}
const storageKey = "safu.tracked-tokens.v1";
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function stopped(button: ReturnType<Page["getByTestId"]>) {
  return (await button.count()) === 0 || (await button.isDisabled());
}

export async function runTokenDiscoveryWorkerBrowser(browser: Browser, input: Input) {
  const { origin, safe, tokens } = input;
  const primary = tokens[0],
    zeroToken = tokens[1],
    settled = tokens[2];
  assert.ok(primary && zeroToken && settled && tokens.length === 9);
  const contexts: BrowserContext[] = [];
  const browserErrors: string[] = [];
  const expectedErrors: string[] = [];
  const external: string[] = [];
  const apiRequests: { case: string; method: string; url: string }[] = [];
  let cohort = 100;
  async function createPage(
    name: string,
    initial: readonly Address[] = [],
    beforeOpen?: (page: Page) => Promise<void>,
  ) {
    // Opening the account now starts its first page automatically. Space cohort
    // starts before opening rather than delaying a manual discovery click.
    await delay(1100);
    // Distinct controlled local admission cohorts keep independent cases within
    // existing quotas. No production policy or browser API response is changed.
    const context = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 1280, height: 1000 },
      extraHTTPHeaders: { "CF-Connecting-IP": `198.51.100.${cohort++}` },
    });
    contexts.push(context);
    await context.addInitScript(
      ({ key, selectedSafe, selectedTokens }) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            schemaVersion: key,
            tokens: selectedTokens.map((token) => ({ chainId: 31337, safe: selectedSafe, token })),
          }),
        );
        const calls: string[] = [];
        Object.defineProperty(window, "__discoveryWalletCalls", { value: calls });
        Object.defineProperty(window, "ethereum", {
          value: {
            on() {},
            removeListener() {},
            request({ method }: { method: string }) {
              calls.push(method);
              return Promise.reject(new Error("No wallet action is authorized by this fixture"));
            },
          },
        });
      },
      { key: storageKey, selectedSafe: safe, selectedTokens: initial },
    );
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/"))
        apiRequests.push({ case: name, method: request.method(), url: url.pathname + url.search });
    });
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        external.push(route.request().url());
        await route.abort();
      } else await route.continue();
    });
    await beforeOpen?.(page);
    await page.goto(origin);
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill(name);
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(safe);
    await page.getByTestId("load-safe").click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    return { context, page };
  }
  async function find(page: Page) {
    // The first page joins holdings automatically; observing it spends no request.
    await page.getByTestId("token-suggestion").first().waitFor();
  }
  async function observationsSettled(page: Page) {
    await page.waitForFunction(() =>
      Array.from(document.querySelectorAll('[data-testid="token-suggestion"]')).every(
        (element) => element.getAttribute("aria-busy") === "false",
      ),
    );
  }
  const discoveryCount = () =>
    apiRequests.filter((request) => request.url.startsWith("/api/token-discovery?")).length;
  const callCount = (token: Address) =>
    input
      .rpcCalls()
      .filter(
        (call) =>
          call.method === "eth_call" &&
          JSON.stringify(call.params).toLowerCase().includes(token.toLowerCase()),
      ).length;
  const reports: Record<string, unknown> = {};
  let releaseObservations: (() => void) | undefined;
  try {
    input.setScenario("poisoned");
    const observationGate = new Promise<void>((done) => {
      releaseObservations = done;
    });
    const { page } = await createPage("Fresh chain data", [settled], async (opening) => {
      await opening.route(`${origin}/api/token?*`, async (route) => {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 10_000 });
        const body = await response.body();
        assert.ok(body.byteLength <= 4096);
        if (new URL(route.request().url()).searchParams.get("token") !== settled)
          await observationGate;
        await route.fulfill({ response, body });
      });
    });
    const row = (token: Address) =>
      page.locator(`[data-testid="token-row"][data-token="${token}"]`);
    const details = (token: Address) =>
      page.locator(`[data-testid="asset-details-row"][data-token="${token}"]`);
    await row(settled).getByTestId("token-balance").filter({ hasText: "2" }).waitFor();
    await find(page);
    assert.equal(discoveryCount(), 1, "Loading an account starts exactly one first page");
    const settledCalls = callCount(settled);
    const suggestion = (token: Address) =>
      page.locator(`[data-testid="token-suggestion"][data-token="${token}"]`);
    assert.equal(await page.getByTestId("token-suggestion").count(), 4);
    assert.equal(
      await suggestion(primary).getByTestId("token-suggestion-symbol").innerText(),
      "POISONED_INDEX",
    );
    assert.match(
      (await suggestion(primary).getByTestId("asset-details").getAttribute("aria-label")) ?? "",
      new RegExp(primary),
    );
    assert.equal(
      await suggestion(settled).count(),
      0,
      "Indexed zero must not trigger metadata or fresh reads",
    );
    const indexPhase = input.rpcCalls().filter((call) => call.method.startsWith("alchemy_"));
    assert.deepEqual(
      indexPhase.map((call) => call.method),
      [
        "alchemy_getTokenBalances",
        "alchemy_getTokenMetadata",
        "alchemy_getTokenMetadata",
        "alchemy_getTokenMetadata",
        "alchemy_getTokenMetadata",
      ],
    );
    assert.ok(indexPhase.slice(1).every((call) => call.params?.[0] !== settled));
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), storageKey),
      JSON.stringify({
        schemaVersion: storageKey,
        tokens: [{ chainId: 31337, safe, token: settled }],
      }),
      "Automatic observations must not pin suggested tokens",
    );
    assert.equal(
      callCount(settled),
      settledCalls,
      "Opening suggestions must not refetch settled rows",
    );
    const geometry: { width: number; document: number }[] = [];
    await mkdir(input.reportDirectory, { recursive: true });
    await [320, 390, 768, 1280].reduce(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 1000 });
      await frames(page);
      const dimensions = await page.evaluate(() => ({
        width: innerWidth,
        document: document.documentElement.scrollWidth,
      }));
      assert.ok(dimensions.document <= dimensions.width, `Suggestion overflow at ${width}`);
      assert.ok(
        (await page
          .locator(
            '[data-testid="native-asset-row"]:visible, [data-testid="token-row"]:visible, [data-testid="token-suggestion"]:visible',
          )
          .count()) <= (width <= 600 ? 3 : 5),
        "Overview keeps its combined native/token preview limit",
      );
      await page.screenshot({
        path: join(input.reportDirectory, `token-discovery-${width}.png`),
        fullPage: true,
      });
      geometry.push(dimensions);
    }, Promise.resolve());
    releaseObservations?.();
    await suggestion(primary)
      .getByTestId("token-suggestion-symbol")
      .filter({ hasText: /^LOCAL$/ })
      .waitFor();
    await suggestion(zeroToken)
      .getByTestId("suggested-token-balance")
      .filter({ hasText: /^0$/ })
      .waitFor();
    await suggestion(input.recipient)
      .getByTestId("suggested-token-balance")
      .filter({ hasText: "Unavailable" })
      .waitFor();
    await observationsSettled(page);
    const beforeAssetsNavigation = { index: discoveryCount(), rpc: input.rpcCalls().length };
    const settledRow = await row(settled).elementHandle();
    assert.ok(settledRow);
    await page.getByTestId("account-assets-nav").click();
    await frames(page);
    assert.equal(
      discoveryCount(),
      beforeAssetsNavigation.index,
      "Opening all assets starts no index lookup",
    );
    assert.equal(
      input.rpcCalls().length,
      beforeAssetsNavigation.rpc,
      "Opening all assets reuses settled chain observations",
    );
    assert.equal(
      await settledRow.evaluate(
        (element, address) =>
          element.isConnected &&
          element === document.querySelector(`[data-testid="token-row"][data-token="${address}"]`),
        settled,
      ),
      true,
      "Opening Assets preserves the existing observed row",
    );
    reports.overviewToAssets = {
      extraIndexCalls: 0,
      extraChainReads: 0,
      settledRowPreserved: true,
    };
    assert.equal(callCount(primary), 3);
    assert.equal(callCount(zeroToken), 3);
    assert.equal(callCount(input.recipient), 3);
    assert.equal(
      await suggestion(input.recipient).getByTestId("send-suggested-token").isDisabled(),
      true,
    );
    const automaticReads = input
      .rpcCalls()
      .filter(
        (entry) =>
          entry.method === "eth_call" &&
          [...tokens, input.recipient].some((token) =>
            JSON.stringify(entry.params).toLowerCase().includes(token.toLowerCase()),
          ),
      );
    for (const automaticCall of automaticReads)
      assert.match(JSON.stringify(automaticCall.params), /"requireCanonical":true/);
    const beforeTrack = input.rpcCalls().length;
    await suggestion(primary).getByTestId("asset-details").click();
    await details(primary).getByTestId("track-suggested-token").focus();
    await page.keyboard.press("Enter");
    await row(primary)
      .getByTestId("token-balance")
      .filter({ hasText: /^1\.2345$/ })
      .waitFor();
    assert.equal(
      await page
        .locator("#tracked-token-heading")
        .evaluate((element) => element === document.activeElement),
      true,
      "Successful keyboard tracking must focus the stable Assets heading",
    );
    await row(primary).getByTestId("asset-details").click();
    assert.equal(
      (await details(primary).getByTestId("token-exact-balance").innerText()).trim(),
      "1.234567",
    );
    await openOnchainDetails(details(primary));
    assert.equal(
      (await details(primary).getByTestId("token-base-units").innerText()).trim(),
      "1234567 base units.",
    );
    await row(primary).getByTestId("asset-details").click();
    assert.match(await row(primary).innerText(), /LOCAL/);
    assert.doesNotMatch(await row(primary).innerText(), /POISONED_INDEX/);
    const trackedReads = input.rpcCalls().slice(beforeTrack);
    assert.deepEqual(
      trackedReads,
      [],
      "Tracking an observed suggestion reuses its fresh observation",
    );
    assert.equal(callCount(settled), settledCalls);
    const beforeZeroTrack = input.rpcCalls().length;
    await suggestion(zeroToken).getByTestId("asset-details").click();
    await details(zeroToken).getByTestId("track-suggested-token").click();
    await row(zeroToken).getByTestId("token-balance").filter({ hasText: /^0$/ }).waitFor();
    assert.equal(
      input.rpcCalls().slice(beforeZeroTrack).length,
      0,
      "Tracking retains the already-observed actual zero without another read",
    );
    const beforeUnavailable = input.rpcCalls().length;
    await suggestion(input.recipient).getByTestId("asset-details").click();
    await details(input.recipient).getByTestId("track-suggested-token").click();
    await row(input.recipient)
      .getByTestId("token-balance")
      .filter({ hasText: "Unavailable" })
      .waitFor();
    assert.equal(input.rpcCalls().slice(beforeUnavailable).length, 0);
    assert.equal(await row(input.recipient).getByTestId("send-token").isDisabled(), true);
    const beforeSend = discoveryCount();
    await row(primary).getByTestId("send-token").click();
    await page.getByTestId("transaction-to").fill(input.recipient);
    await page.getByTestId("transaction-value").fill("1.000001");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    await revealTokenReviewDetails(page);
    assert.equal((await page.getByTestId("token-review-units").innerText()).trim(), "1000001");
    assert.equal((await page.getByTestId("token-review-decimals").innerText()).trim(), "6");
    const downloadPromise = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const downloaded = await downloadPromise;
    const path = await downloaded.path();
    assert.ok(path);
    const proposal: SafeProposal = parseProposal(JSON.parse(await readFile(path, "utf8")));
    const expectedData = encodeFunctionData({
      abi: parseAbi(["function transfer(address recipient,uint256 amount) returns(bool)"]),
      functionName: "transfer",
      args: [input.recipient, 1_000_001n],
    });
    assert.equal(
      expectedData,
      `0xa9059cbb${input.recipient.slice(2).toLowerCase().padStart(64, "0")}${1_000_001n.toString(16).padStart(64, "0")}`,
      "Independent fixed selector and ABI words must encode the observed six-decimal amount",
    );
    assert.equal(proposal.safe, safe);
    assert.equal(proposal.chainId, 31337);
    assert.deepEqual(proposal.transaction, {
      to: primary,
      value: "0",
      data: expectedData,
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
    });
    assert.equal(discoveryCount(), beforeSend);
    reports.primary = {
      geometry,
      trackedReads,
      automaticReads,
      trackingReads: 0,
      zeroTrackingReads: 0,
      unavailableTrackingReads: 0,
      settledCalls,
      proposal,
    };

    // A suggested token is immediately usable after its separate chain read;
    // sending it must not silently turn it into a persisted tracked preference.
    const directSend = await createPage("Send without tracking");
    await find(directSend.page);
    await observationsSettled(directSend.page);
    const suggestedSend = directSend.page
      .locator(`[data-testid="token-suggestion"][data-token="${primary}"]`)
      .getByTestId("send-suggested-token");
    assert.equal(await suggestedSend.isEnabled(), true);
    const directDiscoveryCount = discoveryCount();
    await suggestedSend.click();
    await directSend.page.getByTestId("transaction-to").fill(input.recipient);
    await directSend.page.getByTestId("transaction-value").fill("1.000001");
    await directSend.page.getByTestId("compose-proposal").click();
    await directSend.page.getByTestId("transaction-review").waitFor();
    await revealTokenReviewDetails(directSend.page);
    assert.equal(
      (await directSend.page.getByTestId("token-review-units").innerText()).trim(),
      "1000001",
    );
    assert.equal(
      (await directSend.page.getByTestId("token-review-decimals").innerText()).trim(),
      "6",
    );
    const directDownload = directSend.page.waitForEvent("download");
    await revealExactTransactionFields(directSend.page);
    await directSend.page.getByTestId("export-proposal").click();
    const directPath = await (await directDownload).path();
    assert.ok(directPath);
    const directProposal = parseProposal(JSON.parse(await readFile(directPath, "utf8")));
    assert.deepEqual(directProposal, proposal);
    assert.equal(discoveryCount(), directDiscoveryCount);
    assert.deepEqual(
      await directSend.page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        storageKey,
      ),
      { schemaVersion: storageKey, tokens: [] },
    );
    reports.directSend = { tracked: 0, proposal: directProposal, extraIndexCalls: 0 };

    // Another tab fills the same Safe's eight slots. Track must re-read storage,
    // preserve every existing record and never start a ninth chain observation.
    const full = await createPage("Cross-tab token limit");
    await find(full.page);
    await full.page.getByTestId("account-assets-nav").click();
    const storageTab = await full.context.newPage();
    await storageTab.goto(origin);
    const fullTokens = tokens.slice(1);
    await storageTab.evaluate(
      ({ key, address, selected }) =>
        localStorage.setItem(
          key,
          JSON.stringify({
            schemaVersion: key,
            tokens: selected.map((token) => ({ chainId: 31337, safe: address, token })),
          }),
        ),
      { key: storageKey, address: safe, selected: fullTokens },
    );
    await full.page.getByTestId("token-row").nth(7).waitFor();
    await full.page.waitForFunction(() =>
      Array.from(document.querySelectorAll('[data-testid="token-row"]')).every(
        (element) => element.getAttribute("aria-busy") === "false",
      ),
    );
    await observationsSettled(full.page);
    const beforeFull = callCount(primary);
    const fullSuggestion = full.page.locator(
      `[data-testid="token-suggestion"][data-token="${primary}"]`,
    );
    await fullSuggestion.getByTestId("asset-details").click();
    const fullTrack = full.page
      .locator(`[data-testid="asset-details-row"][data-token="${primary}"]`)
      .getByTestId("track-suggested-token");
    if (!(await fullTrack.isDisabled())) await fullTrack.click();
    assert.equal(callCount(primary), beforeFull);
    const saved: unknown = await full.page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
      storageKey,
    );
    assert.deepEqual(saved, {
      schemaVersion: storageKey,
      tokens: fullTokens.map((token) => ({ chainId: 31337, safe, token })),
    });
    assert.equal(await full.page.getByTestId("token-row").count(), 8);
    reports.crossTab = { rows: 8, ninthReads: 0 };

    input.setScenario("pages");
    const stale = await createPage("Stale token capacity");
    await stale.page.getByTestId("account-assets-nav").click();
    await find(stale.page);
    await observationsSettled(stale.page);
    // Same-document storage changes do not dispatch a storage event. Reproduce
    // a click racing another tab's event while keeping the mutation guard real.
    const staleSuggestion = stale.page.getByTestId("token-suggestion").first();
    await staleSuggestion.getByTestId("asset-details").click();
    const staleDetails = stale.page.locator('[data-testid="asset-details-row"]:visible');
    const staleCandidate = await staleDetails.getByTestId("token-suggestion-address").innerText();
    const persistedTokens = tokens.filter((token) => token !== staleCandidate).slice(0, 8);
    assert.equal(persistedTokens.length, 8);
    const persisted = {
      schemaVersion: storageKey,
      tokens: [
        ...persistedTokens.map((token) => ({ chainId: 31337, safe, token })),
        { chainId: 31337, safe: input.otherSafe, token: primary },
      ],
    };
    await stale.page.evaluate(
      ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
      { key: storageKey, value: persisted },
    );
    const beforeStaleIndex = discoveryCount();
    const beforeStaleReads = input.rpcCalls().length;
    const staleTrack = staleDetails.getByTestId("track-suggested-token");
    await staleTrack.focus();
    await stale.page.keyboard.press("Enter");
    await stale.page.getByRole("alert").filter({ hasText: "Track up to 8 tokens" }).waitFor();
    assert.equal(await staleTrack.evaluate((element) => element === document.activeElement), true);
    assert.equal(
      await stale.page.getByRole("button", { name: "Try again", exact: true }).count(),
      0,
    );
    assert.equal(await stale.page.getByTestId("more-token-suggestions").isVisible(), true);
    assert.equal(discoveryCount(), beforeStaleIndex);
    assert.equal(input.rpcCalls().length, beforeStaleReads);
    assert.deepEqual(
      await stale.page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        storageKey,
      ),
      persisted,
    );
    reports.staleCapacity = {
      stored: 8,
      otherSafePreserved: true,
      extraIndexCalls: 0,
      extraReads: 0,
      focusRetained: true,
    };

    const pages = await createPage("Three manual pages");
    await pages.page.getByTestId("account-assets-nav").click();
    await find(pages.page);
    const firstPageTokens = await pages.page
      .getByTestId("token-suggestion")
      .evaluateAll((rows) => rows.map((assetRow) => assetRow.getAttribute("data-token")));
    await [1, 2].reduce(async (previous, continuationPage) => {
      await previous;
      const before = discoveryCount();
      await delay(1100);
      const pageResponse = pages.page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/token-discovery" && response.status() === 200,
      );
      await pages.page.getByTestId("more-token-suggestions").click();
      await pageResponse;
      await frames(pages.page);
      assert.equal(discoveryCount(), before + 1);
      const visibleTokens = await pages.page
        .getByTestId("token-suggestion")
        .evaluateAll((rows) => rows.map((assetRow) => assetRow.getAttribute("data-token")));
      assert.ok(visibleTokens.length <= 8 * (continuationPage + 1));
      assert.equal(new Set(visibleTokens).size, visibleTokens.length);
      assert.ok(
        firstPageTokens.every((token) => visibleTokens.includes(token)),
        "Finding more retains the first page without duplicate holdings",
      );
    }, Promise.resolve());
    assert.ok(await stopped(pages.page.getByTestId("more-token-suggestions")));
    reports.pages = apiRequests.filter(
      (request) =>
        request.case === "Three manual pages" && request.url.startsWith("/api/token-discovery"),
    );

    input.setScenario("loop");
    const loop = await createPage("Cursor loop");
    await find(loop.page);
    await delay(1100);
    const nextResponse = loop.page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/token-discovery",
    );
    await loop.page.getByTestId("more-token-suggestions").click();
    await nextResponse;
    await frames(loop.page);
    assert.ok(await stopped(loop.page.getByTestId("more-token-suggestions")));

    await (["malformed", "private-error"] as const).reduce(async (previous, failure) => {
      await previous;
      input.setScenario(failure);
      const previousErrors = browserErrors.length;
      const failed = await createPage(failure);
      await failed.page.getByTestId("token-discovery-error").waitFor();
      assert.doesNotMatch(
        await failed.page.locator("body").innerText(),
        /SECRET_FIXTURE_KEY|private\.invalid|PRIVATE_FIXTURE_PROVIDER|UNTRUSTED_INDEX_ERROR/,
      );
      const newErrors = browserErrors.slice(previousErrors);
      assert.equal(newErrors.length, 1);
      assert.match(
        newErrors[0] ?? "",
        /^Failed to load resource: the server responded with a status of (502|503)/,
      );
      expectedErrors.push(...newErrors);
    }, Promise.resolve());

    input.setScenario("poisoned");
    await (["chooser", "close", "navigation"] as const).reduce(async (previous, mode) => {
      await previous;
      await delay(1100);
      let deliver: (() => void) | undefined;
      let ready: (() => void) | undefined;
      let complete: (() => void) | undefined;
      let failure: unknown;
      const gate = new Promise<void>((done) => {
        deliver = done;
      });
      const started = new Promise<void>((done) => {
        ready = done;
      });
      const delivered = new Promise<void>((done) => {
        complete = done;
      });
      const pattern = `${origin}/api/token-discovery?chainId=31337&safe=${safe}*`;
      const hold = async (route: Route) => {
        try {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 10_000 });
          assert.equal(response.status(), 200);
          const body = await response.body();
          assert.ok(body.byteLength <= 32768);
          ready?.();
          await gate;
          await route.fulfill({ response, body });
        } catch (error) {
          failure = error;
          ready?.();
        } finally {
          complete?.();
        }
      };
      const timer = setTimeout(() => {
        failure = new Error("Held token discovery timed out");
        ready?.();
        deliver?.();
      }, 15_000);
      const late = await createPage(`Late context ${mode}`, [], async (opening) => {
        await opening.route(pattern, hold);
      });
      try {
        await started;
        if (failure) throw failure;
        if (mode === "chooser") {
          await late.page.getByTestId("connect-wallet").click();
          await late.page.getByTestId("wallet-chooser").waitFor();
        } else if (mode === "close") await late.page.getByTestId("cancel-token-discovery").click();
        else {
          await late.page.getByTestId("account-home").click();
          await late.page.getByTestId("add-safe").click();
          await late.page.getByTestId("safe-name").fill("Other actual Safe");
          await late.page.getByTestId("chain-select").selectOption("31337");
          await late.page.getByTestId("safe-address").fill(input.otherSafe);
          await late.page.getByTestId("load-safe").click();
          await late.page.getByTestId("account-overview").waitFor();
          await late.page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
        }
        deliver?.();
        await delivered;
        if (failure) throw failure;
        await frames(late.page);
        if (mode === "chooser") {
          assert.equal(await late.page.getByTestId("wallet-chooser").isVisible(), true);
          assert.equal(await late.page.getByTestId("token-suggestion").count(), 4);
          await late.page.getByTestId("close-wallet-chooser").click();
        } else if (mode === "close") {
          assert.equal(
            await late.page.getByTestId("token-discovery-status").textContent(),
            "Asset search cancelled. Refresh to search again.",
          );
          assert.equal(
            await late.page.getByTestId("token-discovery").getAttribute("data-candidate-count"),
            null,
          );
          assert.equal(await late.page.getByTestId("token-suggestion").count(), 0);
          assert.equal(await late.page.getByTestId("cancel-token-discovery").count(), 0);
        } else {
          await late.page
            .locator('[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]')
            .getByText("Asset sources", { exact: true })
            .waitFor();
          assert.equal(await late.page.getByTestId("token-suggestion").count(), 0);
          assert.equal(
            await late.page
              .getByTestId("safe-context")
              .locator(".safe-picker-desktop-name")
              .textContent(),
            "Other actual Safe",
          );
        }
      } finally {
        clearTimeout(timer);
        deliver?.();
        await late.page.unroute(pattern, hold);
      }
    }, Promise.resolve());
    assert.deepEqual(external, []);
    assert.deepEqual(browserErrors, expectedErrors);
    await Promise.all(
      contexts.flatMap((active) =>
        active.pages().map(async (activePage) => {
          assert.deepEqual(
            await activePage.evaluate(() => Reflect.get(window, "__discoveryWalletCalls")),
            [],
          );
        }),
      ),
    );
    reports.apiRequests = apiRequests;
    reports.expectedResourceErrors = expectedErrors;
    reports.external = external;
    return { ...reports, proposal };
  } finally {
    releaseObservations?.();
    await Promise.all(contexts.map((context) => context.close()));
  }
}
