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
  async function createPage(name: string, initial: readonly Address[] = []) {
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
    // Respect the production global two-starts/second limit; no policy override.
    await delay(1100);
    await page.getByTestId("find-tokens").click();
    await page.getByTestId("token-suggestion").first().waitFor();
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
  try {
    input.setScenario("poisoned");
    const { page } = await createPage("Fresh chain data", [settled]);
    const row = (token: Address) =>
      page.locator(`[data-testid="token-row"][data-token="${token}"]`);
    await row(settled).getByTestId("token-balance").filter({ hasText: "2" }).waitFor();
    assert.equal(discoveryCount(), 0, "Loading an account must not start token discovery");
    assert.equal(input.rpcCalls().filter((call) => call.method.startsWith("alchemy_")).length, 0);
    const settledCalls = callCount(settled);
    await find(page);
    const suggestion = (token: Address) =>
      page.locator(`[data-testid="token-suggestion"][data-token="${token}"]`);
    assert.equal(await page.getByTestId("token-suggestion").count(), 4);
    assert.equal(
      await suggestion(primary).getByTestId("token-suggestion-symbol").innerText(),
      "POISONED_INDEX",
    );
    assert.match(await suggestion(primary).innerText(), new RegExp(primary));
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
    assert.equal(callCount(primary), 0, "Suggestions must not start token state reads");
    assert.equal(callCount(zeroToken), 0);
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
      await page.screenshot({
        path: join(input.reportDirectory, `token-discovery-${width}.png`),
        fullPage: true,
      });
      geometry.push(dimensions);
    }, Promise.resolve());
    const beforeTrack = input.rpcCalls().length;
    await suggestion(primary).getByTestId("track-suggested-token").focus();
    await page.keyboard.press("Enter");
    await row(primary).getByTestId("token-balance").filter({ hasText: "1.234567" }).waitFor();
    assert.equal(
      await page
        .locator("#token-discovery-heading")
        .evaluate((element) => element === document.activeElement),
      true,
      "Successful keyboard tracking must retain focus within suggestions",
    );
    assert.match(await row(primary).innerText(), /LOCAL/);
    assert.doesNotMatch(await row(primary).innerText(), /POISONED_INDEX/);
    const trackedReads = input.rpcCalls().slice(beforeTrack);
    assert.deepEqual(
      trackedReads.map((call) => call.method),
      [
        "eth_chainId",
        "eth_getBlockByNumber",
        "eth_call",
        "eth_call",
        "eth_call",
        "eth_getBlockByNumber",
      ],
    );
    for (const trackedCall of trackedReads.filter((entry) => entry.method === "eth_call"))
      assert.match(JSON.stringify(trackedCall.params), /"requireCanonical":true/);
    assert.equal(callCount(settled), settledCalls);
    const beforeZeroTrack = input.rpcCalls().length;
    await suggestion(zeroToken).getByTestId("track-suggested-token").click();
    await row(zeroToken).getByTestId("token-balance").filter({ hasText: /^0$/ }).waitFor();
    assert.equal(
      input.rpcCalls().slice(beforeZeroTrack).length,
      6,
      "Stale indexed positive balance must become actual zero",
    );
    const beforeUnavailable = input.rpcCalls().length;
    await suggestion(input.recipient).getByTestId("track-suggested-token").click();
    await row(input.recipient)
      .getByTestId("token-balance")
      .filter({ hasText: "Unavailable" })
      .waitFor();
    assert.equal(input.rpcCalls().slice(beforeUnavailable).length, 6);
    assert.equal(await row(input.recipient).getByTestId("send-token").isDisabled(), true);
    await page.getByTestId("close-token-discovery").click();
    const beforeSend = discoveryCount();
    await row(primary).getByTestId("send-token").click();
    await page.getByTestId("transaction-to").fill(input.recipient);
    await page.getByTestId("transaction-value").fill("1.000001");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    assert.equal((await page.getByTestId("token-review-units").innerText()).trim(), "1000001");
    assert.equal((await page.getByTestId("token-review-decimals").innerText()).trim(), "6");
    const downloadPromise = page.waitForEvent("download");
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
      zeroReads: 6,
      unavailableReads: 6,
      settledCalls,
      proposal,
    };

    // Another tab fills the same Safe's eight slots. Track must re-read storage,
    // preserve every existing record and never start a ninth chain observation.
    const full = await createPage("Cross-tab token limit");
    await find(full.page);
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
        (element) => !element.textContent?.includes("Reading token…"),
      ),
    );
    const beforeFull = callCount(primary);
    const fullTrack = full.page
      .locator(`[data-testid="token-suggestion"][data-token="${primary}"]`)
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
    await find(stale.page);
    // Same-document storage changes do not dispatch a storage event. Reproduce
    // a click racing another tab's event while keeping the mutation guard real.
    const staleCandidate = await stale.page
      .getByTestId("token-suggestion-address")
      .first()
      .innerText();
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
    const staleTrack = stale.page.getByTestId("track-suggested-token").first();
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
    await find(pages.page);
    await [1, 2].reduce(async (previous) => {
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
      assert.ok((await pages.page.getByTestId("token-suggestion").count()) <= 8);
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
      const failed = await createPage(failure);
      await delay(1100);
      const previousErrors = browserErrors.length;
      await failed.page.getByTestId("find-tokens").click();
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
    const late = await createPage("Late context");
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
      const pattern = `${origin}/api/token-discovery?*`;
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
      await late.page.route(pattern, hold);
      try {
        await Promise.all([late.page.getByTestId("find-tokens").click(), started]);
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
          await late.page.getByTestId("close-token-discovery").click();
        } else assert.equal(await late.page.getByTestId("token-discovery").count(), 0);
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
    await Promise.all(contexts.map((context) => context.close()));
  }
}
