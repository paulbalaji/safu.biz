import {
  revealTokenReviewDetails,
  revealExactTransactionFields,
  openTransactionAction,
  openOnchainDetails,
} from "./account-ui-fixture.js";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { parseProposal, type SafeProposal, type SafeTokenSnapshot } from "@safu/core";
import { getAddress, numberToHex } from "viem";
import { TRACKED_TOKENS_KEY } from "../src/tracked-tokens.js";

let failureReported = false;
function reportFailure(failure: unknown) {
  if (!process.env.CI || failureReported) return;
  failureReported = true;
  const detail = failure instanceof Error ? (failure.stack ?? failure.message) : String(failure);
  const annotation = detail
    .slice(0, 8000)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
  console.error(`::error title=Token UI fixture failed::${annotation}`);
}
process.on("uncaughtExceptionMonitor", reportFailure);

// Browser/UI evidence with synthetic API snapshots. Real token/Safe execution is
// independently covered by the root Worker/Anvil fixture, not this static preview.
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const projectRoot = resolve(appRoot, "../..");
const output = process.env.SAFU_TOKEN_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(projectRoot, output).startsWith(".."))
  throw new Error("Set SAFU_TOKEN_SCREENSHOTS to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const dist = join(appRoot, "dist");
const safe = getAddress(numberToHex(100, { size: 20 }));
const anotherSafe = getAddress(numberToHex(101, { size: 20 }));
const recipient = getAddress(numberToHex(200, { size: 20 }));
const token = getAddress(numberToHex(300, { size: 20 }));
const unavailableToken = getAddress(numberToHex(301, { size: 20 }));
const sessionToken = getAddress(numberToHex(302, { size: 20 }));
const proposals: SafeProposal[] = [];
const requests: { chainId: number; safe: string; token: string }[] = [];
const unexpected: string[] = [];
const errors: string[] = [];
let rateLimited = false;
let rateMessage = "Too many requests; try again shortly";
const cancelledReads: string[] = [];
let decimals = 6;
let symbol: string | null = "TEST";
let held: { safe: string; release: Promise<void> } | undefined;
let heldRelease: (() => void) | undefined;
let activeReads = 0;
let maximumReads = 0;
function snapshot(chainId: number, address: string) {
  return {
    chainId,
    safe: address,
    version: "1.5.0",
    blockNumber: "123",
    nonce: "0",
    owners: [recipient],
    threshold: 1,
  };
}
function gate() {
  let done: (() => void) | undefined;
  return {
    promise: new Promise<void>((complete) => {
      done = complete;
    }),
    release() {
      if (!done) throw new Error("Missing resolver");
      done();
    },
  };
}
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/safe-import") return json(unsupportedSafeImportFixture(url));
    if (url.pathname === "/api/token-discovery") {
      response.statusCode = 422;
      return json(unsupportedTokenDiscoveryFixture(url));
    }
    if (url.pathname === "/api/chains")
      return json({
        chains: [1, 8453].map((chainId) => ({
          chainId,
          name: chainId === 1 ? "Ethereum" : "Base",
          nativeCurrencySymbol: "ETH",
          nativeCurrencyDecimals: 18,
        })),
      });
    const chainId = Number(url.searchParams.get("chainId"));
    const address = url.searchParams.get("address") ?? safe;
    if (url.pathname === "/api/safe") return json(snapshot(chainId, address));
    if (url.pathname === "/api/balance")
      return json({ chainId, safe: address, blockNumber: "123", balance: "1000000000000000000" });
    if (url.pathname === "/api/token") {
      const requestedToken = url.searchParams.get("token") ?? "";
      requests.push({ chainId, safe: address, token: requestedToken });
      if (rateLimited) {
        response.statusCode = 429;
        return json({
          error: { code: "rate_limited", message: rateMessage },
        });
      }
      activeReads++;
      maximumReads = Math.max(maximumReads, activeReads);
      let complete = false;
      response.once("close", () => {
        if (!complete) {
          cancelledReads.push(requestedToken);
          activeReads--;
          complete = true;
        }
      });
      if (held?.safe === address) await held.release;
      if (!response.destroyed) {
        const result: SafeTokenSnapshot = {
          chainId,
          safe: address === anotherSafe ? anotherSafe : safe,
          token: numberToHex(BigInt(requestedToken), { size: 20 }),
          blockNumber: "123",
          blockHash: `0x${"ab".repeat(32)}`,
          balance:
            requestedToken === unavailableToken
              ? null
              : address === anotherSafe
                ? "7000000"
                : "123456789000000000000000000000000000000",
          decimals: requestedToken === unavailableToken ? null : decimals,
          symbol: requestedToken === unavailableToken ? null : symbol,
        };
        if (!complete) {
          activeReads--;
          complete = true;
        }
        json(result);
      }
      return;
    }
    if (url.pathname === "/api/proposal/inspect") {
      let text = "";
      for await (const chunk of request) {
        text += String(chunk);
        assert.ok(text.length < 1_048_576);
      }
      const proposal = parseProposal(JSON.parse(text));
      proposals.push(proposal);
      return json({
        ...snapshot(proposal.chainId, proposal.safe),
        contractHash: proposal.safeTxHash,
        nonceMatches: true,
      });
    }
    assert.ok(!url.pathname.startsWith("/api/"), `Unexpected API ${url.pathname}`);
    const file = resolve(dist, url.pathname === "/" ? "index.html" : `.${url.pathname}`);
    assert.ok(!relative(dist, file).startsWith(".."));
    response.setHeader(
      "Content-Type",
      {
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".svg": "image/svg+xml",
      }[extname(file)] ?? "application/octet-stream",
    );
    response.end(await readFile(file));
  })().catch((error: unknown) => {
    errors.push(String(error));
    if (!response.headersSent) response.writeHead(500);
    response.end("Fixture error");
  });
});
let browser: Browser | undefined;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const binding = server.address();
  assert.ok(binding && typeof binding !== "string");
  const origin = `http://127.0.0.1:${binding.port}`;
  browser = await chromium.launch();
  const context = await browser.newContext();
  await context.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      if (unexpected.length < 16) unexpected.push(route.request().url().slice(0, 200));
      await route.abort();
    } else await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, "ethereum", {
      value: {
        request() {
          throw new Error("Token UI must not request the wallet");
        },
      },
    });
  });
  await page.goto(origin);
  async function addSafe(target: Page, address = safe, chainId = "1") {
    await target.getByTestId("add-safe").click();
    await target.getByTestId("safe-name").fill(address === safe ? "Treasury" : "Operations");
    await target.getByTestId("chain-select").selectOption(chainId);
    await target.getByTestId("safe-address").fill(address);
    await target.getByTestId("load-safe").click();
    await target.getByTestId("account-overview").waitFor();
    await target.getByTestId("account-assets-nav").click();
  }
  async function track(address: string) {
    await page.getByTestId("account-assets-nav").click();
    await page.getByTestId("add-token-address").click();
    await page.getByTestId("token-address").fill(address);
    await page.getByTestId("track-token").click();
  }
  const row = (address: string) =>
    page.locator(`[data-testid="token-row"][data-token="${address}"]`);
  const details = (address: string) =>
    page.locator(`[data-testid="asset-details-row"][data-token="${address}"]`);
  async function openToken() {
    await row(token).getByTestId("send-token").waitFor();
    await page.waitForFunction(
      (address) =>
        !document.querySelector<HTMLButtonElement>(
          `[data-token="${address}"] [data-testid="send-token"]`,
        )?.disabled,
      token,
    );
    await row(token).getByTestId("send-token").click();
    await page.getByTestId("send-token-context").waitFor();
  }
  await addSafe(page);
  assert.equal(requests.length, 0, "No portfolio scan before explicit tracking");
  await page.getByTestId("add-token-address").click();
  const overlongToken = `${token}9`;
  await page.getByTestId("token-address").fill(overlongToken);
  assert.equal(
    await page.getByTestId("token-address").inputValue(),
    overlongToken,
    "Token input must not silently clip a malformed paste to another valid address",
  );
  await page.getByTestId("track-token").click();
  await page.getByTestId("token-error").waitFor();
  assert.equal(requests.length, 0, "Overlong token address starts no metadata read");
  assert.equal(await page.getByTestId("token-row").count(), 0);
  await page.getByTestId("token-address").fill(token);
  await page.getByTestId("track-token").click();
  await openToken();
  const overlongRecipient = `${recipient}9`;
  await page.getByTestId("transaction-to").fill(overlongRecipient);
  await page.getByTestId("transaction-value").fill("1.234567");
  assert.equal(await page.getByTestId("transaction-to").inputValue(), overlongRecipient);
  const tokenReadsBeforeInvalidRecipient = requests.length;
  await page.getByTestId("compose-proposal").click();
  await page.getByTestId("send-review-error").waitFor();
  assert.equal(proposals.length, 0, "Overlong token recipient refuses before inspection");
  assert.equal(requests.length, tokenReadsBeforeInvalidRecipient);
  await page.getByTestId("transaction-to").fill(recipient);
  await page.getByTestId("transaction-value").fill("1.2345678");
  await page.getByTestId("compose-proposal").click();
  await page.getByTestId("send-review-error").waitFor();
  assert.equal(proposals.length, 0, "Excess precision must refuse before inspection");
  await page.getByTestId("transaction-value").fill("1.234567");
  await page.getByTestId("compose-proposal").click();
  await page.getByTestId("token-transfer-review").waitFor();
  assert.equal(await page.getByTestId("token-review-details").getAttribute("open"), null);
  assert.equal(await page.getByTestId("token-review-units").isVisible(), false);
  assert.equal(await page.getByTestId("token-review-contract").isVisible(), true);
  assert.equal(await page.getByTestId("token-review-recipient").isVisible(), true);
  assert.deepEqual(
    await page.getByTestId("token-transfer-review").evaluate((section) =>
      Array.from(section.querySelectorAll(":scope > dl > div > dd")).map((field) => ({
        id: field.getAttribute("data-testid"),
        value: field.textContent,
      })),
    ),
    [
      { id: "token-review-recipient", value: recipient },
      { id: "token-review-contract", value: token },
    ],
  );
  assert.equal(
    (await page.locator("#token-transfer-heading").innerText()).replace(/\s+/g, " ").trim(),
    "Transfer 1.234567 TEST",
  );
  const compactTokenGeometry: unknown[] = [];
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
    await previousWidth;
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.equal(
      await page.getByTestId("sign-proposal").count(),
      0,
      "Disconnected token review has no signing action",
    );
    const geometry = await page
      .locator('section[data-testid="owner-approval"]')
      .getByRole("button", { name: "Connect wallet", exact: true })
      .evaluate((action) => {
        return {
          width: innerWidth,
          overflow: document.documentElement.scrollWidth > innerWidth,
          actionTop: action.getBoundingClientRect().top,
          actionBottom: action.getBoundingClientRect().bottom,
          documentHeight: document.documentElement.scrollHeight,
        };
      });
    assert.equal(geometry.overflow, false);
    compactTokenGeometry.push(geometry);
    await page.screenshot({
      path: join(output, `token-review-${width}-compact.png`),
      fullPage: true,
    });
  }, Promise.resolve());
  await writeFile(
    join(output, "token-review-compact-geometry.json"),
    JSON.stringify(compactTokenGeometry, null, 2) + "\n",
  );
  await revealTokenReviewDetails(page);
  assert.equal((await page.getByTestId("token-review-units").textContent())?.trim(), "1234567");
  const first = proposals.at(-1);
  assert.ok(first);
  assert.equal(first.transaction.to, token);
  assert.equal(first.transaction.value, "0");
  assert.equal(first.transaction.operation, 0);
  assert.equal(
    first.transaction.data,
    `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${1234567n.toString(16).padStart(64, "0")}`,
  );
  assert.equal(await page.getByTestId("transaction-data-disclosure").getAttribute("open"), null);
  assert.equal(await page.getByTestId("review-data").isVisible(), false);
  assert.equal(await page.getByTestId("proposal-hash").isVisible(), true);
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(first.transaction).map(async ([field, value]) => {
      const displayed = page.getByTestId(`review-${field}`);
      assert.equal(await displayed.isVisible(), true);
      const actual =
        field === "data" ? await displayed.inputValue() : (await displayed.textContent())?.trim();
      assert.equal(actual, field === "operation" ? "0 · CALL" : String(value));
    }),
  );
  const beforeMetadataChange = requests.length;
  decimals = 18;
  await page.getByTestId("export-proposal").focus();
  assert.equal((await page.getByTestId("token-review-decimals").textContent())?.trim(), "6");
  assert.equal(requests.length, beforeMetadataChange, "Review never refreshes token metadata");
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    assert.equal(
      await page.evaluate(() => {
        const fields = document.querySelector('[data-testid="review-data"]');
        const owner = document.querySelector('[data-testid="owner-approval"]');
        return Boolean(
          fields &&
          owner &&
          fields.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
      true,
    );
    await page.screenshot({ path: join(output, `token-review-${width}.png`), fullPage: true });
  }, Promise.resolve());
  await page.getByTestId("edit-transaction").click();
  assert.equal(await page.getByTestId("transaction-value").inputValue(), "1.234567");
  const readsBeforeReturn = requests.length;
  await page.getByTestId("cancel-transaction").click();
  await openToken();
  assert.equal(
    requests.length,
    readsBeforeReturn,
    "Returning from Send retains settled token reads",
  );
  assert.equal(
    await page.getByTestId("transaction-value").inputValue(),
    "",
    "Reselecting token clears an old amount",
  );
  assert.ok((await page.getByTestId("send-token-context").textContent())?.includes(token));
  await page.getByTestId("cancel-transaction").click();
  await track(unavailableToken);
  await row(unavailableToken)
    .getByTestId("token-balance")
    .filter({ hasText: /^Unavailable/ })
    .waitFor();
  assert.equal(await row(unavailableToken).getByTestId("send-token").isDisabled(), true);
  // Native and imported proposal paths must not acquire token metadata/units.
  await page.getByTestId("send-native-asset").click();
  assert.equal(await page.getByTestId("send-token-context").count(), 0);
  assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
  assert.equal(await page.getByText("Add contract calldata", { exact: true }).count(), 1);
  await page.getByTestId("transaction-value").fill("0.5");
  await page.getByTestId("cancel-transaction").click();
  await page.getByTestId("send-native-asset").click();
  assert.equal(
    await page.getByTestId("transaction-value").inputValue(),
    "0.5",
    "Existing native draft survives cancel/reopen",
  );
  await page.getByTestId("cancel-transaction").click();
  await openTransactionAction(page, "import-proposal-action");
  await page.getByTestId("proposal-file").setInputFiles({
    name: "token.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(first)),
  });
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[data-testid="import-proposal"]')?.disabled,
  );
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  assert.equal(
    await page.getByTestId("token-transfer-review").count(),
    0,
    "Imported calls do not invent decimal metadata",
  );
  assert.equal(await page.getByTestId("review-data").inputValue(), first.transaction.data);
  assert.equal((await page.getByTestId("proposal-hash").textContent())?.trim(), first.safeTxHash);
  await page.getByTestId("edit-transaction").click();
  await page.getByRole("button", { name: "Treasury", exact: true }).click();
  await page.getByTestId("account-overview").waitFor();
  await [
    { precision: 0, amount: "7" },
    { precision: 36, amount: `0.${"0".repeat(35)}7` },
  ].reduce<Promise<void>>(async (previous, example) => {
    await previous;
    decimals = example.precision;
    await page.getByTestId("refresh-tokens").click();
    await openToken();
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill(example.amount);
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("token-transfer-review").waitFor();
    await revealTokenReviewDetails(page);
    assert.equal((await page.getByTestId("token-review-units").textContent())?.trim(), "7");
    assert.equal(
      (await page.getByTestId("token-review-decimals").textContent())?.trim(),
      String(example.precision),
    );
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("cancel-transaction").click();
  }, Promise.resolve());
  symbol = "X".repeat(64);
  await page.getByTestId("refresh-tokens").click();
  await openToken();
  await page.setViewportSize({ width: 320, height: 900 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "A bounded long symbol must not overflow the amount field",
  );
  await page.getByTestId("transaction-to").fill(recipient);
  await page.getByTestId("transaction-value").fill("7");
  await page.getByTestId("compose-proposal").click();
  await page.getByTestId("token-transfer-review").waitFor();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "A bounded long symbol must not overflow review",
  );
  assert.ok(
    (await page.getByTestId("token-transfer-review").locator("h2").textContent())?.includes(
      "X".repeat(64),
    ),
    "Exact token Review retains the full contract-reported symbol",
  );
  await page.screenshot({ path: join(output, "token-long-symbol-320.png"), fullPage: true });
  await page.getByTestId("edit-transaction").click();
  await page.getByTestId("cancel-transaction").click();
  await page.setViewportSize({ width: 1280, height: 900 });
  const prior = requests.length;
  // A second tab adds an address in another scope; a fresh mutation must retain it.
  const second = await context.newPage();
  await second.goto(origin);
  await second.evaluate(
    ({ key, safe: scopedSafe, token: trackedToken }) => {
      const input: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (
        typeof input !== "object" ||
        input === null ||
        !("tokens" in input) ||
        !Array.isArray(input.tokens)
      )
        throw new Error("Missing tracked token fixture data");
      localStorage.setItem(
        key,
        JSON.stringify({
          schemaVersion: key,
          tokens: [...input.tokens, { chainId: 8453, safe: scopedSafe, token: trackedToken }],
        }),
      );
    },
    { key: TRACKED_TOKENS_KEY, safe: anotherSafe, token },
  );
  await row(unavailableToken).getByTestId("asset-details").click();
  await details(unavailableToken).getByTestId("remove-token").click();
  const saved = await page.evaluate((key) => localStorage.getItem(key), TRACKED_TOKENS_KEY);
  assert.ok(saved?.includes(anotherSafe));
  assert.equal(await row(unavailableToken).count(), 0);
  assert.ok(
    requests.slice(prior).every((entry) => entry.safe === safe && entry.chainId === 1),
    "Other saved Safe preferences are never scanned",
  );
  const symbolRefreshGate = gate();
  held = { safe, release: symbolRefreshGate.promise };
  heldRelease = () => symbolRefreshGate.release();
  await page.getByTestId("refresh-tokens").click();
  await page.waitForFunction(
    (address) =>
      document
        .querySelector(`[data-testid="token-row"][data-token="${address}"]`)
        ?.getAttribute("aria-busy") === "true",
    token,
  );
  symbolRefreshGate.release();
  held = undefined;
  heldRelease = undefined;
  await page.waitForFunction(
    (address) =>
      document
        .querySelector(`[data-testid="token-row"][data-token="${address}"]`)
        ?.getAttribute("aria-busy") === "false",
    token,
  );
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    const symbolReads = requests.length;
    const symbolGeometry = await row(token)
      .locator(".tracked-token-name strong")
      .evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          text: element.textContent,
          title: element.getAttribute("title"),
          height: bounds.height,
          width: bounds.width,
          lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
        };
      });
    assert.equal(symbolGeometry.text, "X".repeat(64));
    assert.equal(symbolGeometry.title, "X".repeat(64));
    assert.ok(
      Number.isFinite(symbolGeometry.lineHeight) &&
        symbolGeometry.lineHeight > 0 &&
        symbolGeometry.height > 0 &&
        symbolGeometry.width > 0 &&
        symbolGeometry.height <= 2 * symbolGeometry.lineHeight + 1,
      "A long asset label occupies at most two rendered lines while preserving its full value",
    );
    assert.equal(await row(token).getByTestId("token-balance").isVisible(), true);
    assert.equal(await row(token).getByTestId("send-token").isVisible(), true);
    assert.equal(requests.length, symbolReads, "Measuring a token label adds no reads");
    await page.screenshot({ path: join(output, `token-assets-${width}.png`), fullPage: true });
  }, Promise.resolve());
  symbol = "TEST";
  decimals = 18;
  // Identical token addresses on another Safe/network must not reuse the old snapshot.
  await page.setViewportSize({ width: 1280, height: 900 });
  const oldSafeGate = gate();
  held = { safe, release: oldSafeGate.promise };
  heldRelease = () => oldSafeGate.release();
  await page.getByTestId("refresh-tokens").click();
  await page.waitForFunction(
    (address) =>
      document
        .querySelector(`[data-testid="token-row"][data-token="${address}"]`)
        ?.getAttribute("aria-busy") === "true",
    token,
  );
  await page.getByTestId("account-assets-nav").click();
  await page.getByTestId("add-token-address").click();
  await page.getByTestId("token-address").fill(unavailableToken);
  await page.getByTestId("account-home").click();
  await addSafe(page, anotherSafe, "8453");
  await page.getByTestId("add-token-address").click();
  assert.equal(
    await page.getByTestId("token-address").inputValue(),
    "",
    "Safe/network switch clears the old track-address form",
  );
  await page
    .locator("#track-token-form")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  await row(token).getByTestId("send-token").waitFor();
  await page.waitForFunction(
    (address) =>
      !document.querySelector<HTMLButtonElement>(
        `[data-token="${address}"] [data-testid="send-token"]`,
      )?.disabled,
    token,
  );
  const anotherBalance = await row(token).getByTestId("token-balance").textContent();
  assert.equal(anotherBalance?.trim(), "<0.000001");
  const fullLabelReads = requests.length;
  const fullLabelText = await row(token).locator(".tracked-token-name strong").textContent();
  assert.ok(fullLabelText);
  await row(token).getByTestId("asset-details").click();
  const fullLabel = details(token).getByTestId("asset-full-symbol");
  assert.equal(await fullLabel.isVisible(), true);
  assert.equal((await fullLabel.innerText()).trim(), `Asset label: ${fullLabelText}`);
  assert.equal(
    (await details(token).locator(".tracked-token-contract > code").innerText()).trim(),
    token,
    "The existing details disclosure preserves exact token contract identity",
  );
  assert.equal(requests.length, fullLabelReads, "Disclosing a full asset label adds no reads");
  assert.equal(
    (await details(token).getByTestId("token-exact-balance").innerText()).trim(),
    "0.000000000007",
  );
  await openOnchainDetails(details(token));
  assert.equal(
    (await details(token).getByTestId("token-base-units").innerText()).trim(),
    "7000000 base units.",
  );
  await row(token).getByTestId("asset-details").click();
  oldSafeGate.release();
  held = undefined;
  await page.getByTestId("account-overview").waitFor();
  assert.equal(await row(token).getByTestId("token-balance").textContent(), anotherBalance);
  await openToken();
  assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
  await page.getByTestId("transaction-to").fill(recipient);
  await page.getByTestId("transaction-value").fill("0.000000000000000007");
  await page.getByTestId("compose-proposal").click();
  await page.getByTestId("token-transfer-review").waitFor();
  assert.equal(proposals.at(-1)?.safe, anotherSafe);
  assert.equal(proposals.at(-1)?.chainId, 8453);
  await revealTokenReviewDetails(page);
  assert.equal((await page.getByTestId("token-review-units").textContent())?.trim(), "7");
  await page.getByTestId("edit-transaction").click();
  await page.getByTestId("cancel-transaction").click();
  // Hold an eight-token account queue, navigate away, then release obsolete reads.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByTestId("account-home").click();
  const readGate = gate();
  held = { safe, release: readGate.promise };
  heldRelease = () => readGate.release();
  await page.evaluate(
    ({ key, safe: scopedSafe }) => {
      const tokens = Array.from({ length: 8 }, (_, index) => ({
        chainId: 1,
        safe: scopedSafe,
        token: `0x${(400 + index).toString(16).padStart(40, "0")}`,
      }));
      localStorage.setItem(key, JSON.stringify({ schemaVersion: key, tokens }));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    },
    { key: TRACKED_TOKENS_KEY, safe },
  );
  const readStart = requests.length;
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-assets-nav").click();
  await page.waitForFunction(
    () => document.querySelectorAll('[data-testid="token-row"]').length === 8,
  );
  const deadline = Date.now() + 5_000;
  await new Promise<void>((done, failed) => {
    const timer = setInterval(() => {
      if (requests.length >= readStart + 2) {
        clearInterval(timer);
        done();
      } else if (Date.now() > deadline) {
        clearInterval(timer);
        failed(new Error("Token queue never started"));
      }
    }, 5);
  });
  const cancelledBeforeOtherScope = cancelledReads.length;
  await page.evaluate(
    ({ key, otherSafe, trackedToken }) => {
      const input: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (
        typeof input !== "object" ||
        input === null ||
        !("tokens" in input) ||
        !Array.isArray(input.tokens)
      )
        throw new Error("Missing preferences");
      localStorage.setItem(
        key,
        JSON.stringify({
          schemaVersion: key,
          tokens: [...input.tokens, { chainId: 8453, safe: otherSafe, token: trackedToken }],
        }),
      );
      window.dispatchEvent(new StorageEvent("storage", { key }));
    },
    { key: TRACKED_TOKENS_KEY, otherSafe: anotherSafe, trackedToken: token },
  );
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.equal(
    requests.length - readStart,
    2,
    "Other Safe storage changes do not restart held current-token reads",
  );
  assert.equal(
    cancelledReads.length,
    cancelledBeforeOtherScope,
    "Other Safe storage changes do not abort current reads",
  );
  await page.getByTestId("account-home").click();
  readGate.release();
  held = undefined;
  await page.getByTestId("home-view").waitFor();
  await page.getByTestId("add-safe").click();
  assert.equal(requests.length - readStart, 2, "Cancelled scope starts no queued token reads");
  // Failed preference writes must remain usable through Send/back navigation in this tab.
  const sessionPage = await context.newPage();
  sessionPage.on("pageerror", (error) => errors.push(error.message));
  await sessionPage.addInitScript((key) => {
    const original = Storage.prototype.setItem;
    Object.defineProperty(Storage.prototype, "setItem", {
      value(this: Storage, name: string, value: string) {
        if (name === key) throw new Error("Fixture storage unavailable");
        return original.call(this, name, value);
      },
    });
  }, TRACKED_TOKENS_KEY);
  await sessionPage.goto(origin);
  await sessionPage.getByTestId("saved-safe-card").filter({ hasText: "Operations" }).click();
  await sessionPage.getByTestId("account-overview").waitFor();
  await sessionPage.getByTestId("account-assets-nav").click();
  await sessionPage.getByTestId("add-token-address").click();
  assert.equal(
    await sessionPage
      .getByTestId("token-address")
      .evaluate((element) => document.activeElement === element),
    true,
  );
  await sessionPage.getByTestId("token-address").fill(sessionToken);
  await sessionPage.getByTestId("track-token").click();
  await sessionPage
    .getByText("These tokens are kept for this session.", { exact: false })
    .waitFor();
  const sessionRow = sessionPage.locator(`[data-testid="token-row"][data-token="${sessionToken}"]`);
  await sessionRow.getByTestId("send-token").click();
  await sessionPage.getByTestId("send-token-context").waitFor();
  await sessionPage.getByTestId("cancel-transaction").click();
  assert.equal(await sessionRow.count(), 1);
  await sessionPage
    .getByText("These tokens are kept for this session.", { exact: false })
    .waitFor();
  rateLimited = true;
  await sessionPage.getByTestId("refresh-tokens").click();
  await sessionRow.getByText("Too many requests; try again shortly", { exact: true }).waitFor();
  assert.equal(
    await sessionPage.getByText("Balance unavailable. Try refreshing.", { exact: true }).count(),
    0,
  );
  assert.equal(await sessionRow.getByTestId("send-token").isDisabled(), true);
  rateMessage = "X".repeat(400);
  await sessionPage.getByTestId("refresh-tokens").click();
  await sessionRow.getByText("X".repeat(160), { exact: true }).waitFor();
  await sessionPage.setViewportSize({ width: 320, height: 900 });
  assert.equal(
    await sessionPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "Bounded API errors wrap without overflow",
  );
  rateLimited = false;
  await sessionPage.close();
  assert.ok(maximumReads <= 2, `At most two simultaneous reads; saw ${maximumReads}`);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "result.json"),
    JSON.stringify(
      {
        requests,
        maximumReads,
        proposal: first,
        scope: "Synthetic API + actual Chromium; not token execution proof",
      },
      null,
      2,
    ),
  );
  console.log(`Token UI browser fixture passed; artifacts ${output}`);
} catch (failure) {
  reportFailure(failure);
  if (browser) {
    const pages = browser.contexts().flatMap((entry) => entry.pages());
    await Promise.all(
      pages.map(async (entry, index) => {
        await writeFile(
          join(output, `failure-${index}.txt`),
          await entry.locator("body").innerText(),
        );
        await entry.screenshot({ path: join(output, `failure-${index}.png`), fullPage: true });
      }),
    );
  }
  throw failure;
} finally {
  heldRelease?.();
  await browser?.close();
  await new Promise<void>((done, failed) =>
    server.close((error) => (error ? failed(error) : done())),
  );
}
