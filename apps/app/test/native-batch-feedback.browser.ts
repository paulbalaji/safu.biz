import { revealExactTransactionFields, openTransactionAction } from "./account-ui-fixture.js";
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
import { chromium, type BrowserContext, type Page } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
import { NATIVE_BATCH_HELPER } from "@safu/core/native-batch";
import { getAddress, numberToHex, zeroAddress, type Hex } from "viem";

// Actual bundle and native browser, controlled same-origin state/helper evidence.
// No provider truth, wallet acceptance, EVM inclusion, asset effect or finality proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_BATCH_FEEDBACK_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_BATCH_FEEDBACK_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_BATCH_FEEDBACK_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const recipients = Array.from({ length: 8 }, (_, index) =>
  getAddress(numberToHex(100 + index, { size: 20 })),
);
const amounts = recipients.map((_, index) => (index === 7 ? "0.02" : "0.01"));
const invalid = `0x${"ab".repeat(19)}zz`;
const blockHash = numberToHex(123, { size: 32 });
const word = (input: number | bigint) => BigInt(input).toString(16).padStart(64, "0");
// Independent public packed layout, rather than the native-batch builder under review.
const packed = recipients
  .map(
    (recipient, index) =>
      `00${recipient.slice(2)}${word(index === 7 ? 2n * 10n ** 16n : 10n ** 16n)}${word(0)}`,
  )
  .join("");
const data: Hex = `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
const expected = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: NATIVE_BATCH_HELPER.address,
    value: "0",
    data,
    operation: 1,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const owners = [getAddress(numberToHex(1, { size: 20 })), getAddress(numberToHex(2, { size: 20 }))];
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [];
const ledger: { scenario: string; path: string }[] = [];
const inspected: SafeProposal[] = [];
const measurements: unknown[] = [];
type Mode = "good" | "refusal" | "held-good" | "held-refusal";
interface Fixture {
  context: BrowserContext;
  page: Page;
  setMode(mode: Mode): void;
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
const browser = await chromium.launch();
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
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  await context.exposeFunction("unexpectedBatchWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Batch feedback must not query a wallet");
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
          const bridge: unknown = Reflect.get(window, "unexpectedBatchWallet");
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
    assert.ok(ledger.length < 96, "Bounded controlled API work");
    ledger.push({ scenario: name, path: url.pathname });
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
              code: "unsupported_batch_runtime",
              message:
                "The required native batch helper runtime could not be verified at this snapshot",
            },
          },
        });
      return route.fulfill({
        json: {
          ...state,
          safe: input.safe,
          contractHash: input.safeTxHash,
          nonceMatches: true,
          nativeBatchRuntime: {
            chainId: 31337,
            address: NATIVE_BATCH_HELPER.address,
            codeHash: NATIVE_BATCH_HELPER.codeHash,
            blockNumber: "123",
            blockHash,
          },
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
    entered: entered.promise,
    release: held.resolve,
  };
}
async function compose(page: Page) {
  await openTransactionAction(page, "create-native-batch");
  await Array.from({ length: 6 }).reduce<Promise<void>>(async (previous) => {
    await previous;
    await page.getByTestId("add-native-payment").click();
  }, Promise.resolve());
  await recipients.reduce<Promise<void>>(async (previous, recipient, index) => {
    await previous;
    await page.getByTestId("native-payment-recipient").nth(index).fill(recipient);
    await page
      .getByTestId("native-payment-amount")
      .nth(index)
      .fill(amounts[index] ?? "");
  }, Promise.resolve());
}
async function values(page: Page) {
  return {
    recipients: await page
      .getByTestId("native-payment-recipient")
      .evaluateAll((elements) =>
        elements.map((element) => (element instanceof HTMLInputElement ? element.value : "")),
      ),
    amounts: await page
      .getByTestId("native-payment-amount")
      .evaluateAll((elements) =>
        elements.map((element) => (element instanceof HTMLInputElement ? element.value : "")),
      ),
  };
}
async function localError(page: Page, width: number) {
  await frames(page);
  const bounds = await page.evaluate(() => {
    const error = document
      .querySelector("[data-testid=native-batch-review-error]")
      ?.getBoundingClientRect();
    const global = document.querySelector("[data-testid=app-error]")?.getBoundingClientRect();
    const review = document
      .querySelector("[data-testid=review-native-batch]")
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
  await page.screenshot({ path: resolve(reportDirectory, `refusal-visible-${width}.png`) });
  assert.ok(bounds.error, `Review refusal must be local at ${width}: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.review);
  assert.ok(bounds.error.top >= 0 && bounds.error.bottom <= bounds.height, JSON.stringify(bounds));
  assert.ok(
    bounds.review.top >= 0 && bounds.review.bottom <= bounds.height,
    JSON.stringify(bounds),
  );
  assert.ok(
    bounds.error.bottom <= bounds.navigationTop && bounds.review.bottom <= bounds.navigationTop,
    `Batch refusal and Review must remain above fixed account navigation: ${JSON.stringify(bounds)}`,
  );
  assert.equal(await page.getByTestId("native-batch-review-error").getAttribute("role"), "alert");
  assert.equal(
    await page.getByTestId("review-native-batch").getAttribute("aria-describedby"),
    "native-batch-review-error",
  );
  assert.equal(
    await page.getByTestId("app-error").count(),
    0,
    "Batch refusal does not become an unrelated global error",
  );
  return bounds;
}
async function exactReview(page: Page) {
  await revealExactTransactionFields(page);
  await page.getByTestId("transaction-review").waitFor();
  await Promise.all(
    Object.entries(expected.transaction).map(async ([field, value]) => {
      const node = page.getByTestId(`review-${field}`);
      assert.equal(
        field === "data" ? await node.inputValue() : (await node.textContent())?.trim(),
        field === "operation" ? "1 · DELEGATECALL" : value,
      );
    }),
  );
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    expected.safeTxHash,
  );
  assert.deepEqual(inspected.at(-1), expected);
}
async function preparation(width: number) {
  const fixture = await start(`preparation-${width}`, width),
    { page, context } = fixture;
  try {
    await compose(page);
    await page.getByTestId("native-payment-recipient").nth(7).fill(invalid);
    const before = await values(page),
      requestsBefore = ledger.length;
    await page.getByTestId("review-native-batch").click();
    const bounds = await localError(page, width);
    assert.match(await page.getByTestId("native-batch-review-error").innerText(), /Payment 8/);
    assert.deepEqual(await values(page), before);
    assert.equal(ledger.length, requestsBefore);
    await page.screenshot({ path: resolve(reportDirectory, `preparation-${width}.png`) });
    await page
      .getByTestId("native-payment-recipient")
      .nth(7)
      .fill(recipients[7] ?? "");
    assert.equal(await page.getByTestId("native-batch-review-error").count(), 0);
    await page.getByTestId("native-payment-recipient").nth(6).fill(invalid);
    await page.getByTestId("review-native-batch").click();
    await localError(page, width);
    assert.match(await page.getByTestId("native-batch-review-error").innerText(), /Payment 7/);
    await page
      .getByTestId("native-payment-recipient")
      .nth(6)
      .fill(recipients[6] ?? "");
    await page.getByTestId("review-native-batch").click();
    await exactReview(page);
    assert.equal(
      ledger.length - requestsBefore,
      1,
      "Only corrected explicit Review inspects the proposal",
    );
    measurements.push({
      scenario: `preparation-${width}`,
      bounds,
      invalidInputRequests: 0,
      correctedInspectRequests: 1,
    });
  } finally {
    await context.close();
  }
}
async function refusal(width: number) {
  const fixture = await start(`runtime-refusal-${width}`, width),
    { page, context } = fixture;
  try {
    await compose(page);
    const before = await values(page);
    fixture.setMode("refusal");
    await page.getByTestId("review-native-batch").click();
    await page.getByTestId("native-batch-review-error").waitFor();
    const bounds = await localError(page, width);
    await page.screenshot({ path: resolve(reportDirectory, `runtime-refusal-${width}.png`) });
    assert.match(
      await page.getByTestId("native-batch-review-error").innerText(),
      /required native batch helper runtime/,
    );
    assert.deepEqual(await values(page), before);
    fixture.setMode("held-good");
    await page.getByTestId("review-native-batch").click();
    await fixture.entered;
    assert.equal(
      await page.getByTestId("native-batch-review-error").count(),
      0,
      "New attempt clears old refusal while waiting",
    );
    fixture.release();
    await exactReview(page);
    measurements.push({
      scenario: `runtime-refusal-${width}`,
      bounds,
      retainedValues: true,
      staleFeedbackCleared: true,
    });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function contextChange() {
  const fixture = await start("context-change", 1280),
    { page, context } = fixture;
  try {
    await compose(page);
    const before = await values(page);
    fixture.setMode("held-refusal");
    await page.getByTestId("review-native-batch").click();
    await fixture.entered;
    await page.getByTestId("batch-back").click();
    await page.getByTestId("account-overview").waitFor();
    fixture.release();
    await frames(page);
    await openTransactionAction(page, "create-native-batch");
    await frames(page);
    assert.deepEqual(await values(page), before, "Same Safe draft survives Back/reopen");
    assert.equal(await page.getByTestId("native-batch-review-error").count(), 0);
    assert.equal(await page.getByTestId("app-error").count(), 0);
    await page.getByRole("button", { name: "Open Operations", exact: true }).click();
    await page.getByTestId("account-overview").waitFor();
    await openTransactionAction(page, "create-native-batch");
    assert.equal(await page.getByTestId("native-batch-review-error").count(), 0);
    assert.deepEqual(await values(page), { recipients: ["", ""], amounts: ["", ""] });
    measurements.push({
      scenario: "context-change",
      lateRefusalIgnored: true,
      sameSafeDraftRetained: true,
      otherSafeEmpty: true,
    });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function unrelated() {
  const { page, context } = await start("unrelated-send-error", 390);
  try {
    await page.getByTestId("send-transaction").click();
    await page.getByTestId("transaction-to").fill(invalid);
    await page.getByTestId("transaction-value").fill("0.01");
    const before = ledger.length;
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("send-review-error").waitFor();
    assert.equal(ledger.length, before);
    await page.getByTestId("cancel-transaction").click();
    await openTransactionAction(page, "create-native-batch");
    assert.equal(await page.getByTestId("native-batch-review-error").count(), 0);
    measurements.push({ scenario: "unrelated-send-error", leakedBatchFeedback: false });
  } finally {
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
  context: contextChange,
  unrelated,
};
try {
  const selected = process.env.SAFU_BATCH_FEEDBACK_CASE;
  if (selected) {
    const run = Object.entries(cases).find(([name]) => name === selected)?.[1];
    assert.ok(run);
    await run();
  } else
    await Object.values(cases).reduce<Promise<void>>(async (previous, run) => {
      await previous;
      await run();
    }, Promise.resolve());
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
  await browser.close();
  server.close();
  await once(server, "close");
}
