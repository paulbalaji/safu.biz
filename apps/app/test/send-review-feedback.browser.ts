import {
  revealTokenReviewDetails,
  revealExactTransactionFields,
  openTransactionAction,
} from "./account-ui-fixture.js";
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
import { chromium, webkit, type Browser, type BrowserContext, type Page } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
import { getAddress, numberToHex, zeroAddress } from "viem";

// Actual bundle and native browser, controlled same-origin snapshots and refusals.
// No provider truth, wallet acceptance, EVM inclusion, asset effect or finality proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_SEND_FEEDBACK_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_SEND_FEEDBACK_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_SEND_FEEDBACK_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const recipient = getAddress(numberToHex(100, { size: 20 }));
const tokenAddress = getAddress(numberToHex(300, { size: 20 }));
const invalid = `0x${"ab".repeat(19)}zz`;
const blockHash = numberToHex(123, { size: 32 });
const expected = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "10000000000000000",
    data: "0x1234",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
// Independent canonical ERC-20 transfer layout; token precision is six.
const expectedToken = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    ...expected.transaction,
    to: tokenAddress,
    value: "0",
    data: `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${1234567n.toString(16).padStart(64, "0")}`,
  },
});
const owners = [getAddress(numberToHex(1, { size: 20 })), getAddress(numberToHex(2, { size: 20 }))];
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [];
const ledger: { engine: string; scenario: string; path: string }[] = [];
const inspected: SafeProposal[] = [];
const measurements: unknown[] = [];
type SafeMode = "good" | "held" | "failure" | "wrong-safe" | "wrong-chain";
type Mode = "good" | "refusal" | "held-good" | "held-refusal";
interface Fixture {
  context: BrowserContext;
  page: Page;
  setMode(mode: Mode): void;
  setSafeMode(mode: SafeMode): void;
  setNonces(fresh: string, inspection?: string): void;
  safeEntered: Promise<void>;
  safeSettled: Promise<void>;
  releaseSafe(): void;
  entered: Promise<void>;
  release(): void;
}
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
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
let browser: Browser | undefined;
let engine = "";
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
function deferred() {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    resolvePromise = done;
  });
  return {
    promise,
    resolve() {
      assert.ok(resolvePromise);
      resolvePromise();
    },
  };
}
async function start(name: string, width: number): Promise<Fixture> {
  assert.ok(browser);
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  await context.exposeFunction("unexpectedSendWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Send feedback must not query a wallet");
  });
  await context.addInitScript(
    (input) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: input }),
      );
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(value: unknown) {
          const bridge: unknown = Reflect.get(window, "unexpectedSendWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge(value);
        },
      });
    },
    [
      { chainId: 31337, safe, name: "Treasury" },
      { chainId: 31337, safe: other, name: "Operations" },
    ],
  );
  let mode: Mode = "good";
  let safeMode: SafeMode = "good";
  let freshNonce = "7",
    inspectionNonce = "7";
  let safeReads = 0;
  const safeEntered = deferred(),
    safeHeld = deferred(),
    safeSettled = deferred();
  const entered = deferred(),
    held = deferred();
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    // Original 96-call matrix plus exactly 13 new explicit Review Safe reads.
    // New freshness cases have their own per-context cap and exact stage ledgers.
    const original = !name.startsWith("fresh-");
    const calls = ledger.filter(
      (entry) =>
        entry.engine === engine &&
        (original ? !entry.scenario.startsWith("fresh-") : entry.scenario === name),
    );
    assert.ok(calls.length < (original ? 96 + 13 : 12), "Bounded controlled API work");
    ledger.push({ engine, scenario: name, path: url.pathname });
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
      blockNumber: "123",
      version: "1.5.0",
      nonce: "7",
      owners,
      threshold: 2,
    };
    if (url.pathname === "/api/safe") {
      safeReads += 1;
      if (safeReads === 1 || state.safe !== safe) return route.fulfill({ json: state });
      const responseMode = safeMode;
      if (responseMode === "held") {
        safeEntered.resolve();
        await safeHeld.promise;
      }
      try {
        if (responseMode === "failure")
          return await route.fulfill({
            status: 503,
            json: {
              error: {
                code: "rpc_unavailable",
                message: "Controlled fresh account read unavailable.",
              },
            },
          });
        return await route.fulfill({
          json: {
            ...state,
            nonce: freshNonce,
            safe: responseMode === "wrong-safe" ? other : state.safe,
            chainId: responseMode === "wrong-chain" ? 1 : state.chainId,
          },
        });
      } finally {
        safeSettled.resolve();
      }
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
    if (url.pathname === "/api/token")
      return route.fulfill({
        json: {
          chainId: state.chainId,
          safe: state.safe,
          token: tokenAddress,
          blockNumber: state.blockNumber,
          blockHash,
          balance: "9000000",
          decimals: 6,
          symbol: "TEST",
        },
      });
    if (url.pathname === "/api/proposal/inspect") {
      const input = parseProposal(route.request().postDataJSON());
      inspected.push(input);
      const responseMode = mode;
      if (responseMode.startsWith("held")) {
        entered.resolve();
        await held.promise;
      }
      if (responseMode.endsWith("refusal"))
        return route.fulfill({
          status: 422,
          json: {
            error: {
              code: "unsupported_safe",
              message: "This Safe runtime is not supported for this transaction.",
            },
          },
        });
      return route.fulfill({
        json: {
          ...state,
          safe: input.safe,
          contractHash: input.safeTxHash,
          nonce: inspectionNonce,
          nonceMatches: input.transaction.nonce === inspectionNonce,
        },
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
  return {
    context,
    page,
    setMode(next) {
      mode = next;
    },
    setSafeMode(next) {
      safeMode = next;
    },
    setNonces(fresh, inspection = fresh) {
      freshNonce = fresh;
      inspectionNonce = inspection;
    },
    safeEntered: safeEntered.promise,
    safeSettled: safeSettled.promise,
    releaseSafe: safeHeld.resolve,
    entered: entered.promise,
    release: held.resolve,
  };
}
async function compose(page: Page, advanced = true) {
  await page.getByTestId("send-transaction").click();
  await page.getByTestId("transaction-to").fill(recipient);
  await page.getByTestId("transaction-value").fill("0.01");
  if (advanced) {
    await page.getByText("Add contract calldata", { exact: true }).click();
    await page.getByTestId("transaction-data").fill("0x1234");
  }
}
async function values(page: Page) {
  return {
    recipient: await page.getByTestId("transaction-to").inputValue(),
    amount: await page.getByTestId("transaction-value").inputValue(),
    data: (await page.getByTestId("transaction-data").count())
      ? await page.getByTestId("transaction-data").inputValue()
      : null,
  };
}
async function localError(page: Page, name: string) {
  await frames(page);
  const bounds = await page.evaluate(() => {
    const error = document
      .querySelector("[data-testid=send-review-error]")
      ?.getBoundingClientRect();
    const global = document.querySelector("[data-testid=app-error]")?.getBoundingClientRect();
    const review = document
      .querySelector("[data-testid=compose-proposal]")
      ?.getBoundingClientRect();
    const navigation = document.querySelector(".account-navigation");
    const navigationTop =
      navigation && getComputedStyle(navigation).position === "fixed"
        ? navigation.getBoundingClientRect().top
        : innerHeight;
    return {
      error: error ? { top: error.top, bottom: error.bottom } : null,
      global: global ? { top: global.top, bottom: global.bottom } : null,
      review: review ? { top: review.top, bottom: review.bottom } : null,
      height: innerHeight,
      navigationTop,
    };
  });
  await page.screenshot({ path: resolve(reportDirectory, `${engine}-${name}.png`) });
  assert.ok(bounds.error, `Send refusal must be local in ${name}: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.review);
  assert.ok(bounds.error.top >= 0 && bounds.error.bottom <= bounds.height, JSON.stringify(bounds));
  assert.ok(
    bounds.review.top >= 0 && bounds.review.bottom <= bounds.height,
    JSON.stringify(bounds),
  );
  assert.ok(
    bounds.error.bottom <= bounds.navigationTop && bounds.review.bottom <= bounds.navigationTop,
    `Send refusal and Review must remain above fixed account navigation: ${JSON.stringify(bounds)}`,
  );
  assert.equal(await page.getByTestId("send-review-error").getAttribute("role"), "alert");
  assert.equal(
    await page.getByTestId("compose-proposal").getAttribute("aria-describedby"),
    "send-review-error",
  );
  assert.equal(await page.getByTestId("app-error").count(), 0);
  return bounds;
}
async function exactReview(page: Page, proposal: SafeProposal = expected) {
  await revealExactTransactionFields(page);
  await page.getByTestId("transaction-review").waitFor();
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const node = page.getByTestId(`review-${field}`);
      assert.equal(
        field === "data" ? await node.inputValue() : (await node.textContent())?.trim(),
        field === "operation" ? "0 · CALL" : value,
      );
    }),
  );
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  assert.deepEqual(inspected.at(-1), proposal);
}
async function preparation(width: number) {
  const name = `preparation-${width}`,
    { page, context } = await start(name, width);
  try {
    await compose(page);
    await page.getByTestId("transaction-to").fill(invalid);
    const before = await values(page),
      requestsBefore = ledger.length;
    await page.getByTestId("compose-proposal").click();
    const bounds = await localError(page, name);
    assert.match(await page.getByTestId("send-review-error").innerText(), /address|checksum/i);
    assert.deepEqual(await values(page), before);
    assert.equal(ledger.length, requestsBefore);
    await page.getByTestId("transaction-to").fill(recipient);
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    await page.getByTestId("transaction-data").fill("0x123");
    await page.getByTestId("compose-proposal").click();
    await localError(page, `${name}-calldata`);
    assert.match(await page.getByTestId("send-review-error").innerText(), /calldata/i);
    assert.equal(await page.getByTestId("transaction-data").inputValue(), "0x123");
    assert.equal(ledger.length, requestsBefore);
    await page.getByTestId("transaction-data").fill("0x1234");
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    await page.getByTestId("compose-proposal").click();
    await exactReview(page);
    assert.deepEqual(
      ledger.slice(requestsBefore).map((entry) => entry.path),
      ["/api/safe", "/api/proposal/inspect"],
    );
    measurements.push({
      scenario: name,
      bounds,
      invalidInputRequests: 0,
      correctedInspectRequests: 1,
      freshSafeReads: 1,
    });
  } finally {
    await context.close();
  }
}
async function refusal(width: number) {
  const name = `runtime-refusal-${width}`,
    fixture = await start(name, width),
    { page, context } = fixture;
  try {
    await compose(page);
    const before = await values(page),
      requestsBefore = ledger.length;
    fixture.setMode("refusal");
    await page.getByTestId("compose-proposal").click();
    await page.locator("[data-testid=send-review-error], [data-testid=app-error]").waitFor();
    const bounds = await localError(page, name);
    assert.equal(
      await page.getByTestId("send-review-error").innerText(),
      "This Safe runtime is not supported for this transaction.",
    );
    assert.deepEqual(await values(page), before);
    fixture.setMode("held-good");
    await page.getByTestId("compose-proposal").click();
    await fixture.entered;
    assert.equal(
      await page.getByTestId("send-review-error").count(),
      0,
      "New attempt clears old refusal while waiting",
    );
    fixture.release();
    await exactReview(page);
    assert.deepEqual(freshPaths(requestsBefore), [
      "/api/safe",
      "/api/proposal/inspect",
      "/api/safe",
      "/api/proposal/inspect",
    ]);
    measurements.push({ scenario: name, bounds, retainedValues: true, staleFeedbackCleared: true });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function shortSend() {
  const { page, context } = await start("short-send", 390);
  try {
    await compose(page, false);
    await page.getByTestId("transaction-to").fill(invalid);
    const before = ledger.length;
    await page.getByTestId("compose-proposal").click();
    await localError(page, "short-send");
    assert.equal(ledger.length, before);
    assert.equal(await page.getByTestId("transaction-data").isVisible(), false);
    const retained = await values(page);
    await page.getByTestId("cancel-transaction").click();
    await page.getByTestId("send-transaction").click();
    assert.deepEqual(await values(page), retained, "Back/reopen preserves native Send inputs");
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    assert.equal(ledger.length, before);
    measurements.push({
      scenario: "short-send",
      consistentLocalPlacement: true,
      contextClearsFeedback: true,
    });
  } finally {
    await context.close();
  }
}
async function tokenSend() {
  const fixture = await start("token-send", 390),
    { page, context } = fixture;
  try {
    await page.getByTestId("account-assets-nav").click();
    await page.getByTestId("add-token-address").click();
    await page.getByTestId("token-address").fill(tokenAddress);
    await page.getByTestId("track-token").click();
    await page.getByTestId("send-token").click();
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill("1.2345678");
    const before = await values(page),
      requestsBefore = ledger.length;
    await page.getByTestId("compose-proposal").click();
    await localError(page, "token-precision");
    assert.match(
      await page.getByTestId("send-review-error").innerText(),
      /observed token precision/,
    );
    assert.deepEqual(await values(page), before);
    assert.equal(
      ledger.length,
      requestsBefore,
      "Invalid precision starts no inspection or token refresh",
    );
    await page.getByTestId("transaction-value").fill("1.234567");
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    await page.getByTestId("transaction-to").fill(invalid);
    await page.getByTestId("compose-proposal").click();
    await localError(page, "token-recipient");
    assert.equal(ledger.length, requestsBefore);
    assert.equal(await page.getByTestId("transaction-to").inputValue(), invalid);
    await page.getByTestId("transaction-to").fill(recipient);
    fixture.setMode("refusal");
    await page.getByTestId("compose-proposal").click();
    await page.locator("[data-testid=send-review-error], [data-testid=app-error]").waitFor();
    await localError(page, "token-runtime-refusal");
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "1.234567");
    fixture.setMode("good");
    await page.getByTestId("compose-proposal").click();
    await exactReview(page, expectedToken);
    await revealTokenReviewDetails(page);
    assert.equal((await page.getByTestId("token-review-units").textContent())?.trim(), "1234567");
    assert.deepEqual(
      freshPaths(requestsBefore),
      ["/api/safe", "/api/proposal/inspect", "/api/safe", "/api/proposal/inspect"],
      "Each valid token attempt adds one fresh Safe read and one inspection; no token refresh",
    );
    measurements.push({
      scenario: "token-send",
      exactPrecisionAndFields: true,
      tokenReadsDuringReview: 0,
    });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function contextChange(mode: "held-good" | "held-refusal") {
  const fixture = await start(`context-change-${mode}`, 1280),
    { page, context } = fixture;
  try {
    await compose(page);
    fixture.setMode(mode);
    await page.getByTestId("compose-proposal").click();
    await fixture.entered;
    await page.getByTestId("cancel-transaction").click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByRole("button", { name: "Open Operations", exact: true }).click();
    await page.getByTestId("account-overview").waitFor();
    fixture.release();
    await frames(page);
    await page.getByTestId("send-transaction").click();
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    assert.equal(await page.getByTestId("app-error").count(), 0);
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.deepEqual(await values(page), { recipient: "", amount: "", data: "0x" });
    measurements.push({
      scenario: `context-change-${mode}`,
      lateResultIgnored: true,
      otherSafeEmpty: true,
    });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function globalControl() {
  const { page, context } = await start("global-control", 390);
  try {
    await openTransactionAction(page, "import-proposal-action");
    await page.getByText("Or paste transaction JSON", { exact: true }).click();
    await page.getByTestId("proposal-import").fill("{bad json");
    const before = ledger.length;
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("app-error").waitFor();
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    assert.equal(await page.getByTestId("proposal-import").inputValue(), "{bad json");
    assert.equal(ledger.length, before);
    await page.getByTestId("import-proposal-back").click();
    await page.getByTestId("send-transaction").click();
    assert.equal(
      await page.getByTestId("send-review-error").count(),
      0,
      "Importer errors do not become Send errors",
    );
    assert.equal(await page.getByTestId("app-error").count(), 0);
    measurements.push({ scenario: "global-control", importerOwnershipPreserved: true });
  } finally {
    await context.close();
  }
}
function freshPaths(offset: number) {
  return ledger.slice(offset).map((entry) => entry.path);
}
async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Fresh-read fixture barrier timed out")), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function nonceAdvance(consumed: boolean) {
  const name = consumed ? "fresh-consumed" : "fresh-nonce";
  const fixture = await start(name, 390);
  const { page, context } = fixture;
  try {
    await compose(page);
    fixture.setNonces("8", consumed ? "9" : "8");
    const before = ledger.length;
    await page.getByTestId("compose-proposal").click();
    const proposal = createProposal({
      chainId: 31337,
      safe,
      transaction: { ...expected.transaction, nonce: "8" },
    });
    await exactReview(page, proposal);
    assert.deepEqual(freshPaths(before), ["/api/safe", "/api/proposal/inspect"]);
    if (consumed) {
      await page
        .getByText(
          "Nonce consumed: proposal 8, current Safe 9. Safu will not request another approval or execute it.",
          { exact: true },
        )
        .waitFor();
      assert.equal(
        await page.getByTestId("sign-proposal").count(),
        0,
        "Disconnected consumed-nonce review has no signing action",
      );
      assert.equal(
        await page
          .getByRole("region", { name: "Owner approval", exact: true })
          .getByRole("button", { name: "Connect wallet", exact: true })
          .isVisible(),
        true,
      );
    }
    measurements.push({
      scenario: name,
      proposalNonce: "8",
      inspectedNonce: consumed ? "9" : "8",
      requests: freshPaths(before),
      walletCalls: 0,
    });
  } finally {
    await context.close();
  }
}
async function freshRefusal(mode: "wrong-safe" | "wrong-chain" | "failure") {
  const name = `fresh-${mode}`;
  const fixture = await start(name, 390);
  const { page, context } = fixture;
  try {
    await compose(page);
    const beforeValues = await values(page),
      before = ledger.length,
      beforeInspected = inspected.length;
    fixture.setSafeMode(mode);
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("send-review-error").waitFor();
    assert.equal(
      await page.getByTestId("send-review-error").innerText(),
      mode === "failure"
        ? "Controlled fresh account read unavailable."
        : "The fresh account check does not match the selected Safe.",
    );
    await localError(page, name);
    assert.deepEqual(await values(page), beforeValues);
    assert.deepEqual(freshPaths(before), ["/api/safe"]);
    assert.equal(inspected.length, beforeInspected);
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    if (mode === "failure") {
      fixture.setSafeMode("good");
      await page.getByTestId("compose-proposal").click();
      await exactReview(page);
      assert.deepEqual(freshPaths(before), ["/api/safe", "/api/safe", "/api/proposal/inspect"]);
    }
    measurements.push({
      scenario: name,
      retainedValues: true,
      refusedInspection: true,
      requests: freshPaths(before),
    });
  } finally {
    await context.close();
  }
}
async function cancelFresh(action: "edit" | "back" | "account") {
  const name = `fresh-cancel-${action}`;
  const fixture = await start(name, 390);
  const { page, context } = fixture;
  try {
    await compose(page);
    fixture.setSafeMode("held");
    const before = ledger.length,
      beforeInspected = inspected.length;
    const failed = page.waitForEvent("requestfailed", {
      predicate: (request) => {
        const url = new URL(request.url());
        return url.pathname === "/api/safe" && url.searchParams.get("address") === safe;
      },
      timeout: 10_000,
    });
    // The promise is observed immediately; assertion still awaits its original rejection.
    void failed.catch(() => undefined);
    await page.getByTestId("compose-proposal").click();
    await bounded(fixture.safeEntered);
    assert.equal(await page.getByTestId("compose-proposal").isDisabled(), true);
    if (action === "edit") await page.getByTestId("transaction-value").fill("0.02");
    else {
      await page.getByTestId("cancel-transaction").click();
      await page.getByTestId("account-overview").waitFor();
      if (action === "account") {
        await page.getByTestId("safe-picker-trigger").click();
        await page.getByTestId("safe-picker-option").filter({ hasText: "Operations" }).click();
        await page.getByTestId("safe-context").filter({ hasText: "Operations" }).waitFor();
        await settleAutomaticAccountReads(page);
      }
    }
    const aborted = await failed;
    assert.match(aborted.failure()?.errorText ?? "", /abort|cancel/i);
    fixture.releaseSafe();
    await bounded(fixture.safeSettled);
    await frames(page);
    assert.equal(inspected.length, beforeInspected, "Obsolete fresh read cannot start inspection");
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    assert.equal(await page.getByTestId("app-error").count(), 0);
    if (action === "account") {
      assert.deepEqual(freshPaths(before), [
        "/api/safe",
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/safe-import",
        "/api/safe-import",
      ]);
      await page.getByTestId("send-transaction").click();
      assert.equal(await page.getByTestId("transaction-to").inputValue(), "");
      assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
    } else {
      assert.deepEqual(freshPaths(before), ["/api/safe"]);
      if (action === "back") await page.getByTestId("send-transaction").click();
      assert.equal(
        await page.getByTestId("transaction-value").inputValue(),
        action === "edit" ? "0.02" : "0.01",
      );
    }
    measurements.push({
      scenario: name,
      requestAbortedBeforeRelease: true,
      obsoleteInspections: 0,
      requests: freshPaths(before),
    });
  } finally {
    fixture.releaseSafe();
    await context.close();
  }
}

const cases = {
  "preparation-320": () => preparation(320),
  "preparation-390": () => preparation(390),
  "preparation-1280": () => preparation(1280),
  "refusal-320": () => refusal(320),
  "refusal-390": () => refusal(390),
  "refusal-1280": () => refusal(1280),
  short: shortSend,
  token: tokenSend,
  "context-refusal": () => contextChange("held-refusal"),
  "context-success": () => contextChange("held-good"),
  global: globalControl,
  "fresh-nonce": () => nonceAdvance(false),
  "fresh-consumed": () => nonceAdvance(true),
  "fresh-wrong-safe": () => freshRefusal("wrong-safe"),
  "fresh-wrong-chain": () => freshRefusal("wrong-chain"),
  "fresh-failure": () => freshRefusal("failure"),
  "fresh-cancel-edit": () => cancelFresh("edit"),
  "fresh-cancel-back": () => cancelFresh("back"),
  "fresh-cancel-account": () => cancelFresh("account"),
};
async function serial<T>(entries: readonly T[], run: (entry: T) => Promise<void>) {
  await entries.reduce<Promise<void>>(async (previous, entry) => {
    await previous;
    await run(entry);
  }, Promise.resolve());
}
try {
  await serial(
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const,
    async ([name, launcher]) => {
      engine = name;
      browser = await launcher.launch();
      const measurementStart = measurements.length;
      try {
        const selected = process.env.SAFU_SEND_FEEDBACK_CASE;
        if (selected) {
          const run = Object.entries(cases).find(([caseName]) => caseName === selected)?.[1];
          assert.ok(run);
          await run();
        } else {
          await serial(Object.values(cases), (run) => run());
        }
        for (const measurement of measurements.slice(measurementStart)) {
          assert.ok(measurement && typeof measurement === "object");
          Reflect.set(measurement, "engine", engine);
        }
      } finally {
        await browser.close();
        browser = undefined;
      }
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(wallet, []);
  assert.deepEqual(external, []);
  await writeFile(
    resolve(reportDirectory, "results.json"),
    JSON.stringify(
      {
        dist,
        measurements,
        ledger,
        inspectedHashes: inspected.map((entry) => entry.safeTxHash),
        walletCalls: wallet.length,
        external,
        errors,
      },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify({
      scenarios: measurements.length,
      controlledApiCalls: ledger.length,
      inspectCalls: inspected.length,
      walletCalls: wallet.length,
      externalRequests: external.length,
      errors: errors.length,
    }),
  );
} finally {
  await browser?.close();
  server.close();
  await once(server, "close");
}
