import {
  revealExactTransactionFields,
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
import { chromium, type BrowserContext, type Page } from "playwright";
import {
  createProposal,
  parseProposal,
  normalizeContractAbi,
  contractAbiEvidenceSchema,
  type SafeProposal,
} from "@safu/core";
import { getAddress, numberToHex, zeroAddress, keccak256, stringToHex } from "viem";

// Actual bundle and native browser, controlled same-origin snapshots and refusals.
// No provider truth, wallet acceptance, EVM inclusion, asset effect or finality proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_CONTRACT_FEEDBACK_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_CONTRACT_FEEDBACK_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_CONTRACT_FEEDBACK_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const target = getAddress(numberToHex(100, { size: 20 }));
const signature = `configure(${Array(8).fill("uint256").join(",")})`;
const abi = [
  {
    type: "function",
    name: "configure",
    stateMutability: "nonpayable",
    inputs: Array.from({ length: 8 }, (_, index) => ({
      name: `quantity${index + 1}`,
      type: "uint256",
    })),
    outputs: [],
  },
];
const evidence = contractAbiEvidenceSchema.parse({
  ...normalizeContractAbi(abi),
  schemaVersion: "safu.contract-abi.v1",
  chainId: 31337,
  address: target,
  blockNumber: "123",
  blockHash: numberToHex(123, { size: 32 }),
  runtimeCodeHash: numberToHex(456, { size: 32 }),
  source: {
    provider: "sourcify",
    matchId: "123",
    runtimeMatch: "exact_match",
    retrievedAt: "2026-10-15T12:00:00Z",
  },
});
// Independent canonical selector/flat uint256 layout, not the contract form encoder.
const expected = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: target,
    value: "0",
    data: `${keccak256(stringToHex(signature)).slice(0, 10)}${"7".padStart(64, "0").repeat(8)}`,
    operation: 0,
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
  setLookupFailure(failure: boolean): void;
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
  await context.exposeFunction("unexpectedContractWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Contract feedback must not query a wallet");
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
          const bridge: unknown = Reflect.get(window, "unexpectedContractWallet");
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
  let lookupFailure = false;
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
    if (url.pathname === "/api/contract-abi")
      return lookupFailure
        ? route.fulfill({
            status: 422,
            json: {
              error: {
                code: "abi_unavailable",
                message:
                  "This contract ABI could not be used. You can still open a prepared transaction.",
              },
            },
          })
        : route.fulfill({ json: evidence });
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
          nonceMatches: true,
        },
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
  await page.getByTestId("native-asset-balance").filter({ hasText: "1 ETH" }).waitFor();
  assert.equal((await page.getByTestId("token-discovery-status").textContent())?.trim(), "");
  assert.equal(
    await page
      .getByTestId("token-discovery")
      .getByText("Partial portfolio.", { exact: false })
      .count(),
    1,
  );
  await openActivityCategory(page, "history");
  await page
    .getByTestId("safe-activity-history")
    .getByText("This network has no supported Safe index for transaction import.", { exact: true })
    .waitFor();
  await openAccountSection(page, "overview");
  await frames(page);
  return {
    context,
    page,
    setMode(next) {
      mode = next;
    },
    setLookupFailure(failure) {
      lookupFailure = failure;
    },
    entered: entered.promise,
    release: held.resolve,
  };
}
async function compose(page: Page) {
  await openTransactionAction(page, "interact-with-contract");
  await page.getByTestId("contract-target").fill(target);
  await page.getByTestId("lookup-contract-functions").click();
  await page.getByTestId("contract-function").selectOption(signature);
  const integerNote = page.locator("#contract-integer-note");
  assert.equal(await integerNote.count(), 1);
  assert.equal(await integerNote.isVisible(), true);
  assert.equal(
    await integerNote.innerText(),
    "Integer inputs use raw units. No token-decimal conversion.",
  );
  assert.equal(
    await page
      .locator(".contract-submit")
      .evaluate((node) => getComputedStyle(node).borderTopWidth),
    "0px",
  );
  await Array.from({ length: 8 }, (_, index) => index).reduce<Promise<void>>(
    async (previous, index) => {
      await previous;
      const argument = page.getByTestId(`contract-argument-${index}`);
      assert.equal(await argument.getAttribute("aria-describedby"), "contract-integer-note");
      assert.equal(await argument.locator("..").locator(":scope > .field-note").count(), 0);
      await argument.fill("7");
    },
    Promise.resolve(),
  );
}
async function values(page: Page) {
  return page
    .locator(
      "[data-testid=contract-interaction] input, [data-testid=contract-interaction] select, [data-testid=contract-interaction] textarea",
    )
    .evaluateAll((elements) =>
      elements.map((element) =>
        element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
          ? { id: element.id, value: element.value }
          : null,
      ),
    );
}
async function localError(page: Page, name: string) {
  await frames(page);
  const bounds = await page.evaluate(() => {
    const error = document
      .querySelector("[data-testid=contract-review-error]")
      ?.getBoundingClientRect();
    const global = document.querySelector("[data-testid=app-error]")?.getBoundingClientRect();
    const lookup = document.querySelector("[data-testid=contract-error]")?.getBoundingClientRect();
    const review = document
      .querySelector("[data-testid=review-contract-transaction]")
      ?.getBoundingClientRect();
    const navigation = document.querySelector(".account-navigation");
    const navigationTop =
      navigation && getComputedStyle(navigation).position === "fixed"
        ? navigation.getBoundingClientRect().top
        : innerHeight;
    return {
      error: error ? { top: error.top, bottom: error.bottom } : null,
      global: global ? { top: global.top, bottom: global.bottom } : null,
      lookup: lookup ? { top: lookup.top, bottom: lookup.bottom } : null,
      review: review ? { top: review.top, bottom: review.bottom } : null,
      height: innerHeight,
      navigationTop,
    };
  });
  await page.screenshot({ path: resolve(reportDirectory, `${name}.png`) });
  assert.ok(bounds.error, `Contract refusal must be local in ${name}: ${JSON.stringify(bounds)}`);
  assert.ok(bounds.review);
  assert.ok(bounds.error.top >= 0 && bounds.error.bottom <= bounds.height, JSON.stringify(bounds));
  assert.ok(
    bounds.review.top >= 0 && bounds.review.bottom <= bounds.height,
    JSON.stringify(bounds),
  );
  assert.ok(
    bounds.error.bottom <= bounds.navigationTop && bounds.review.bottom <= bounds.navigationTop,
    `Contract refusal and Review must remain above fixed account navigation: ${JSON.stringify(bounds)}`,
  );
  assert.equal(await page.getByTestId("contract-review-error").getAttribute("role"), "alert");
  assert.equal(
    await page.getByTestId("review-contract-transaction").getAttribute("aria-describedby"),
    "contract-review-error",
  );
  assert.equal(await page.getByTestId("app-error").count(), 0);
  assert.equal(
    await page.getByTestId("contract-error").count(),
    0,
    "Review feedback does not become lookup feedback",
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
        field === "operation" ? "0 · CALL" : value,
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
  const name = `preparation-${width}`,
    { page, context } = await start(name, width);
  try {
    await compose(page);
    await page.getByTestId("contract-argument-7").fill("abc");
    const before = await values(page),
      requestsBefore = ledger.length;
    await page.getByTestId("review-contract-transaction").click();
    await page
      .locator("[data-testid=contract-review-error], [data-testid=contract-error]")
      .waitFor();
    const bounds = await localError(page, name);
    assert.match(await page.getByTestId("contract-review-error").innerText(), /integer|uint256/i);
    assert.deepEqual(await values(page), before);
    assert.equal(ledger.length, requestsBefore, "Invalid scalar must not inspect or look up again");
    await page.getByTestId("contract-argument-7").fill("7");
    assert.equal(await page.getByTestId("contract-review-error").count(), 0);
    await page.getByTestId("review-contract-transaction").click();
    await exactReview(page);
    assert.equal(ledger.length - requestsBefore, 1);
    measurements.push({
      scenario: name,
      bounds,
      invalidInputRequests: 0,
      correctedInspectRequests: 1,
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
    const before = await values(page);
    fixture.setMode("refusal");
    await page.getByTestId("review-contract-transaction").click();
    await page.locator("[data-testid=contract-review-error], [data-testid=app-error]").waitFor();
    const bounds = await localError(page, name);
    assert.equal(
      await page.getByTestId("contract-review-error").innerText(),
      "This Safe runtime is not supported for this transaction.",
    );
    assert.deepEqual(await values(page), before);
    fixture.setMode("held-good");
    await page.getByTestId("review-contract-transaction").click();
    await fixture.entered;
    assert.equal(
      await page.getByTestId("contract-review-error").count(),
      0,
      "Explicit retry clears stale refusal while pending",
    );
    fixture.release();
    await exactReview(page);
    measurements.push({ scenario: name, bounds, retainedValues: true, staleFeedbackCleared: true });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function inputBound() {
  const { page, context } = await start("input-bound", 390);
  try {
    await compose(page);
    const before = await values(page),
      requestsBefore = ledger.length;
    await page.getByTestId("contract-argument-7").fill("9".repeat(257));
    await page.getByTestId("contract-review-error").waitFor();
    assert.equal(
      await page.getByTestId("contract-review-error").innerText(),
      "This input is too long. Your previous value was kept.",
    );
    assert.deepEqual(await values(page), before);
    assert.equal(
      ledger.length,
      requestsBefore,
      "Rejected edit preserves the accepted value without requests",
    );
    assert.equal(await page.getByTestId("contract-error").count(), 0);
    await page.getByTestId("review-contract-transaction").click();
    await exactReview(page);
    assert.equal(ledger.length - requestsBefore, 1);
    measurements.push({
      scenario: "input-bound",
      previousAcceptedValueRetained: true,
      explicitReviewClearsObsoleteEditFeedback: true,
    });
  } finally {
    await context.close();
  }
}
async function lookupControl() {
  const fixture = await start("lookup-control", 390),
    { page, context } = fixture;
  try {
    await openTransactionAction(page, "interact-with-contract");
    await page.getByTestId("contract-target").fill(target);
    fixture.setLookupFailure(true);
    const before = ledger.length;
    await page.getByTestId("lookup-contract-functions").click();
    await page.getByTestId("contract-error").waitFor();
    const bounds = await page.getByTestId("contract-error").evaluate((node) => {
      const r = node.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: innerHeight };
    });
    assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.height);
    assert.equal(await page.getByTestId("contract-error").getAttribute("role"), "status");
    assert.equal(await page.getByTestId("contract-review-error").count(), 0);
    assert.equal(await page.getByTestId("app-error").count(), 0);
    assert.equal(await page.getByTestId("contract-target").inputValue(), target);
    assert.equal(ledger.length - before, 1);
    await page.screenshot({ path: resolve(reportDirectory, "lookup-control.png") });
    fixture.setLookupFailure(false);
    await page.getByTestId("lookup-contract-functions").click();
    await page.getByTestId("contract-function").waitFor();
    assert.equal(await page.getByTestId("contract-error").count(), 0);
    measurements.push({ scenario: "lookup-control", lookupOwnershipPreserved: true, bounds });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function contextChange(mode: "held-good" | "held-refusal") {
  const fixture = await start(`context-${mode}`, 1280),
    { page, context } = fixture;
  try {
    await compose(page);
    fixture.setMode(mode);
    await page.getByTestId("review-contract-transaction").click();
    await fixture.entered;
    await page.getByTestId("contract-back").click();
    await page.getByRole("button", { name: "Open Operations", exact: true }).click();
    await page.getByTestId("account-overview").waitFor();
    fixture.release();
    await frames(page);
    await openTransactionAction(page, "interact-with-contract");
    assert.equal(await page.getByTestId("contract-review-error").count(), 0);
    assert.equal(await page.getByTestId("contract-error").count(), 0);
    assert.equal(await page.getByTestId("app-error").count(), 0);
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(await page.getByTestId("contract-target").inputValue(), "");
    assert.equal(await page.getByTestId("contract-argument-0").count(), 0);
    measurements.push({
      scenario: `context-${mode}`,
      lateResultIgnored: true,
      otherSafeEmpty: true,
    });
  } finally {
    fixture.release();
    await context.close();
  }
}
async function isolation() {
  const { page, context } = await start("isolation", 390);
  try {
    await compose(page);
    await page.getByTestId("contract-argument-7").fill("abc");
    await page.getByTestId("review-contract-transaction").click();
    await localError(page, "before-back");
    const before = await values(page),
      requestsBefore = ledger.length;
    await page.getByTestId("contract-back").click();
    await openTransactionAction(page, "interact-with-contract");
    assert.deepEqual(await values(page), before, "Back/reopen retains ABI selection and arguments");
    assert.equal(await page.getByTestId("contract-review-error").count(), 0);
    assert.equal(ledger.length, requestsBefore, "Reopen does not look up retained ABI");
    await page.getByTestId("contract-back").click();
    await page.getByTestId("send-transaction").click();
    await page.getByTestId("transaction-to").fill(`0x${"ab".repeat(19)}zz`);
    await page.getByTestId("transaction-value").fill("0.01");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("send-review-error").waitFor();
    assert.equal(await page.getByTestId("contract-review-error").count(), 0);
    await page.getByTestId("cancel-transaction").click();
    await openTransactionAction(page, "import-proposal-action");
    await page.getByText("Or paste transaction JSON", { exact: true }).click();
    await page.getByTestId("proposal-import").fill("{bad json");
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("app-error").waitFor();
    assert.equal(await page.getByTestId("contract-review-error").count(), 0);
    assert.equal(ledger.length, requestsBefore, "Other local refusals start no requests");
    measurements.push({
      scenario: "isolation",
      draftRetained: true,
      contextClearsFeedback: true,
      otherFormOwnershipPreserved: true,
    });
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
  lookup: lookupControl,
  "input-bound": inputBound,
  "context-success": () => contextChange("held-good"),
  "context-refusal": () => contextChange("held-refusal"),
  isolation,
};
try {
  const selected = process.env.SAFU_CONTRACT_FEEDBACK_CASE;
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
