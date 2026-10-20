import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import {
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  parseProposal,
  type SafeProposal,
} from "@safu/core";
import { encodeFunctionData, keccak256, parseAbi, toFunctionSelector } from "viem";
import {
  nestedProposal,
  nestedSafe,
  nestedTarget,
  packedNestedCall,
} from "./nested-decoding-fixture.js";
import { revealDecodingOptions, revealExactTransactionFields } from "./account-ui-fixture.js";

const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(project, "apps/app/dist");
const output = process.env.SAFU_NESTED_DECODING_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_NESTED_DECODING_REPORT to an external absolute directory");
await mkdir(output, { recursive: true });
const claim = (bytes: `0x${string}`) =>
  encodeFunctionData({
    abi: parseAbi(["function claimRewards(address,address,bytes)"]),
    args: [nestedSafe, nestedTarget, bytes],
  });
const claimBytes: `0x${string}` = `0x${"ab".repeat(128)}`;
const original = nestedProposal([
  packedNestedCall(claim(claimBytes)),
  packedNestedCall(claim("0xabcd"), nestedTarget, 0, 1n),
]);
const replacement = nestedProposal([packedNestedCall(toFunctionSelector("other()"))], "8");
const finalProposal = nestedProposal([packedNestedCall(claim("0xdead"))], "9");
function directory(selector: string) {
  assert.ok(selector === "0x5d0b5205" || selector === toFunctionSelector("other()"));
  return {
    schemaVersion: "safu.function-signatures.v1",
    selector,
    source: "4byte.directory",
    retrievedAt: new Date().toISOString(),
    complete: true,
    signatures: [
      {
        signature: selector === "0x5d0b5205" ? "claimRewards(address,address,bytes)" : "other()",
        sourceRecordId: "1187006",
      },
    ],
  };
}
function abi(signature: "claimRewards(address,address,bytes)" | "other()") {
  return contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address: nestedTarget,
    blockNumber: "123",
    blockHash: `0x${"ab".repeat(32)}`,
    runtimeCodeHash: keccak256("0x6000"),
    ...normalizeContractAbi(parseAbi([`function ${signature}`])),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: new Date().toISOString(),
    },
  });
}
const index = await readFile(resolve(dist, "index.html"));
const errors: string[] = [];
const server = createServer((request, response) => {
  void (async () => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(dist, `.${pathname}`);
    if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
    try {
      const body = await readFile(file);
      response
        .writeHead(200, {
          "Content-Type":
            (
              {
                ".js": "text/javascript",
                ".css": "text/css",
                ".svg": "image/svg+xml",
                ".woff2": "font/woff2",
              } as Record<string, string>
            )[extname(file)] ?? "application/octet-stream",
        })
        .end(body);
    } catch {
      response.writeHead(200, { "Content-Type": "text/html" }).end(index);
    }
  })().catch((failure: unknown) => {
    errors.push(String(failure));
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const reports: unknown[] = [];
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
async function awaitHeld(promise: Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Held lookup did not arrive within 10 seconds")),
          10_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function importProposal(page: Page, proposal: SafeProposal) {
  await page.getByTestId("proposal-file").setInputFiles({
    name: "nested.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(proposal)),
  });
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
}
async function exactExport(page: Page, proposal: SafeProposal) {
  await revealExactTransactionFields(page);
  assert.equal(await page.getByTestId("review-data").inputValue(), proposal.transaction.data);
  assert.equal(
    (await page.getByTestId("review-operation").textContent())?.trim(),
    "1 · DELEGATECALL",
  );
  const download = page.waitForEvent("download", { timeout: 10_000 });
  await page.getByTestId("export-proposal").click();
  const path = await (await download).path();
  assert.ok(path);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), proposal);
}
try {
  await serial(
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const,
    async ([engine, launcher]) => {
      // Match quorum/activity fixtures: macOS WebKit visits all controls with Option-Tab.
      const forwardTab = engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
      const backwardTab =
        engine === "webkit" && process.platform === "darwin" ? "Alt+Shift+Tab" : "Shift+Tab";
      const browser = await launcher.launch();
      try {
        await serial([390, 1280], async (width) => {
          await serial(["complete", "held"] as const, async (mode) => {
            const context = await browser.newContext({ viewport: { width, height: 900 } });
            context.setDefaultTimeout(10_000);
            const ledger: { method: string; path: string }[] = [];
            const wallet: string[] = [],
              external: string[] = [];
            const releases: (() => void)[] = [];
            let directoryStarts = 0,
              completed = false;
            let signalDirectory: (() => void) | undefined, signalAbi: (() => void) | undefined;
            const heldDirectory = new Promise<void>((done) => {
              signalDirectory = done;
            });
            const heldAbi = new Promise<void>((done) => {
              signalAbi = done;
            });
            await context.exposeFunction("__nestedWallet", (method: string) => {
              wallet.push(method);
              throw new Error("Wallet forbidden");
            });
            await context.addInitScript(() => {
              Reflect.set(window, "__nestedWalletCalls", []);
              Reflect.set(window, "ethereum", {
                on() {},
                removeListener() {},
                request(input: { method: string }) {
                  const calls: unknown = Reflect.get(window, "__nestedWalletCalls");
                  if (!Array.isArray(calls)) throw new Error("Missing window wallet ledger");
                  calls.push(input.method);
                  window.name = `safu-unexpected-wallet:${input.method.slice(0, 128)}`;
                  const report: unknown = Reflect.get(window, "__nestedWallet");
                  if (typeof report !== "function") throw new Error("Missing Node wallet ledger");
                  return report(input.method);
                },
              });
            });
            await context.route("**/*", async (route) => {
              try {
                const request = route.request(),
                  url = new URL(request.url());
                if (url.origin !== origin) {
                  external.push(url.origin);
                  await route.abort();
                  return;
                }
                if (!url.pathname.startsWith("/api/")) return route.continue();
                ledger.push({ method: request.method(), path: url.pathname + url.search });
                assert.ok(ledger.length <= (mode === "complete" ? 5 : 8));
                if (url.pathname === "/api/proposal/inspect") {
                  assert.equal(request.method(), "POST");
                  const proposal = parseProposal(request.postDataJSON());
                  assert.ok(
                    [original, replacement, finalProposal].some(
                      (item) => item.safeTxHash === proposal.safeTxHash,
                    ),
                  );
                  return route.fulfill({
                    json: {
                      chainId: 1,
                      safe: nestedSafe,
                      version: "1.5.0",
                      blockNumber: "123",
                      nonce: "7",
                      owners: [nestedTarget],
                      threshold: 1,
                      contractHash: proposal.safeTxHash,
                      nonceMatches: proposal.transaction.nonce === "7",
                    },
                  });
                }
                assert.equal(request.method(), "GET");
                if (url.pathname === "/api/chains")
                  return route.fulfill({
                    headers: { "X-Safu-Background-Imports": "1" },
                    json: {
                      chains: [
                        {
                          chainId: 1,
                          name: "Ethereum",
                          nativeCurrencySymbol: "ETH",
                          nativeCurrencyDecimals: 18,
                        },
                      ],
                    },
                  });
                if (url.pathname === "/api/balance") {
                  assert.deepEqual([...url.searchParams.entries()].sort(), [
                    ["address", nestedSafe],
                    ["chainId", "1"],
                  ]);
                  return route.fulfill({
                    json: { chainId: 1, safe: nestedSafe, blockNumber: "123", balance: "0" },
                  });
                }
                if (url.pathname === "/api/function-signatures") {
                  assert.deepEqual([...url.searchParams.keys()], ["selector"]);
                  const selector = url.searchParams.get("selector");
                  assert.ok(selector);
                  directoryStarts += 1;
                  if (mode === "held" && directoryStarts === 1) {
                    signalDirectory?.();
                    await new Promise<void>((done) => releases.push(done));
                  }
                  return route.fulfill({ json: directory(selector) });
                }
                if (url.pathname === "/api/contract-abi") {
                  assert.deepEqual([...url.searchParams.entries()].sort(), [
                    ["address", nestedTarget],
                    ["chainId", "1"],
                  ]);
                  if (mode === "held") {
                    signalAbi?.();
                    await new Promise<void>((done) => releases.push(done));
                  }
                  return route.fulfill({
                    json: abi(
                      mode === "complete" ? "claimRewards(address,address,bytes)" : "other()",
                    ),
                  });
                }
                throw new Error(`Unexpected API ${url.pathname}`);
              } catch (failure) {
                errors.push(String(failure));
                await route.abort();
              }
            });
            const page = await context.newPage();
            page.on("pageerror", (failure) => errors.push(String(failure)));
            try {
              await page.goto(`${origin}/open`);
              const initialBalance = page.waitForResponse(
                (response) => new URL(response.url()).pathname === "/api/balance",
              );
              await Promise.all([
                importProposal(page, original),
                initialBalance.then(async (response) => {
                  assert.equal(response.status(), 200);
                  await response.finished();
                }),
              ]);
              const child = page.locator('[data-call-path="0"]');
              if (mode === "complete") {
                await child
                  .locator(":scope > summary")
                  .getByText("claimRewards", { exact: true })
                  .waitFor();
                await page
                  .getByTestId("transaction-intents")
                  .locator(".intent-action-list > summary")
                  .click();
                await page
                  .getByTestId("transaction-intents")
                  .getByText("Directory candidate", { exact: true })
                  .first()
                  .waitFor();
                assert.equal(ledger.length, 4);
                assert.match(await child.locator(":scope > summary").innerText(), /claimRewards/);
                assert.match(await child.locator(":scope > summary").innerText(), /CALL/);
                assert.match(
                  await page.locator('[data-call-path="1"] > summary').innerText(),
                  /native value/,
                );
                await child.locator(":scope > summary").focus();
                await page.keyboard.press("Enter");
                await child.getByTestId("function-lookup-result").waitFor();
                assert.match(
                  await child.getByTestId("function-lookup-result").innerText(),
                  /Unverified function candidates/,
                );
                assert.equal(ledger.length, 4, "Expanding uses the parent packet without a read");
                const candidate = child.getByTestId("function-candidate");
                await candidate.locator(":scope > summary").focus();
                await page.keyboard.press("Enter");
                assert.equal(await candidate.getAttribute("open"), "");
                const argumentsView = child
                  .getByTestId("function-lookup-result")
                  .locator(".decoded-arguments");
                const addresses = argumentsView.locator(".decoded-argument-address");
                assert.equal(await addresses.count(), 2);
                const firstAddress = addresses.nth(0);
                const firstSummary = firstAddress.locator(":scope > summary");
                const secondSummary = addresses.nth(1).locator(":scope > summary");
                const firstExact = firstAddress.locator("pre.decoded-argument-value");
                assert.equal(await firstAddress.getAttribute("open"), null);
                assert.equal(await firstExact.isVisible(), false);
                await firstSummary.focus();
                // Closed values must be skipped; opening adds only the exact value to this order.
                await page.keyboard.press(forwardTab);
                assert.equal(
                  await secondSummary.evaluate((element) => element === document.activeElement),
                  true,
                );
                await page.keyboard.press(backwardTab);
                assert.equal(
                  await firstSummary.evaluate((element) => element === document.activeElement),
                  true,
                );
                await page.keyboard.press("Enter");
                await firstExact.waitFor({ state: "visible" });
                await page.keyboard.press(forwardTab);
                assert.equal(
                  await firstExact.evaluate((element) => element === document.activeElement),
                  true,
                );
                assert.equal(
                  await page.evaluate(() => window.getSelection()?.toString()),
                  nestedSafe,
                );
                await page.keyboard.press(forwardTab);
                assert.equal(
                  await secondSummary.evaluate((element) => element === document.activeElement),
                  true,
                );
                await page.keyboard.press(backwardTab);
                assert.equal(
                  await firstExact.evaluate((element) => element === document.activeElement),
                  true,
                );
                await page.keyboard.press(backwardTab);
                assert.equal(
                  await firstSummary.evaluate((element) => element === document.activeElement),
                  true,
                );
                await page.keyboard.press("Enter");
                assert.equal(await firstAddress.getAttribute("open"), null);
                assert.equal(await firstExact.isVisible(), false);
                assert.equal(ledger.length, 4, "Sequential decoded-value navigation adds no reads");
                await serial(
                  [...[nestedSafe, nestedTarget].entries()],
                  async ([argumentIndex, exactAddress]) => {
                    const addressValue = addresses.nth(argumentIndex);
                    assert.equal(await addressValue.getAttribute("open"), null);
                    const summary = addressValue.locator(":scope > summary");
                    assert.equal(
                      await summary.getAttribute("aria-label"),
                      `Show full address for ${exactAddress}. Argument ${argumentIndex + 1} (address)`,
                    );
                    await summary.focus();
                    await page.keyboard.press("Enter");
                    const exact = addressValue.locator("pre.decoded-argument-value");
                    assert.equal(
                      await exact.getAttribute("aria-label"),
                      `Argument ${argumentIndex + 1} (address). Select exact value to copy.`,
                    );
                    await exact.waitFor({ state: "visible" });
                    assert.equal(await exact.innerText(), exactAddress);
                    await exact.focus();
                    assert.equal(
                      await page.evaluate(() => window.getSelection()?.toString()),
                      exactAddress,
                    );
                    await summary.focus();
                    await page.keyboard.press("Enter");
                    assert.equal(await addressValue.getAttribute("open"), null);
                  },
                );
                const bytes = argumentsView.locator(".intent-argument-value");
                const bytesSummary = bytes.locator(":scope > summary");
                assert.match(await bytesSummary.innerText(), /128 bytes/);
                assert.equal(
                  await bytesSummary.getAttribute("aria-label"),
                  "Argument 3 (bytes). 128 bytes · Show full value",
                );
                assert.equal(await bytes.getAttribute("open"), null);
                await bytesSummary.focus();
                await page.keyboard.press("Enter");
                const exactBytes = bytes.locator("pre.decoded-argument-value");
                assert.equal(
                  await exactBytes.getAttribute("aria-label"),
                  "Argument 3 (bytes). Select exact value to copy.",
                );
                await exactBytes.waitFor({ state: "visible" });
                await exactBytes.focus();
                assert.equal(
                  await page.evaluate(() => window.getSelection()?.toString()),
                  claimBytes,
                );
                const valueStyle = await exactBytes.evaluate((element) => {
                  const style = getComputedStyle(element);
                  return { font: style.fontFamily, size: style.fontSize, margin: style.marginTop };
                });
                assert.match(valueStyle.font, /Geist Mono/);
                assert.equal(valueStyle.size, "12px");
                assert.equal(valueStyle.margin, "0px");
                const controlStyle = await bytesSummary.evaluate((element) => ({
                  height: element.getBoundingClientRect().height,
                  border: getComputedStyle(element).borderTopWidth,
                }));
                assert(controlStyle.height >= 44);
                assert.equal(controlStyle.border, "0px");
                await bytesSummary.focus();
                await page.keyboard.press("Enter");
                assert.equal(await bytes.getAttribute("open"), null);
                assert.equal(
                  ledger.length,
                  4,
                  "Decoded disclosures and exact selection add no reads",
                );
                const manual = child.getByTestId("lookup-contract-abi");
                await revealDecodingOptions(manual);
                await manual.click();
                await child.getByTestId("contract-abi-result").waitFor();
                assert.match(
                  await child.locator(":scope > summary").innerText(),
                  /Target ABI candidate/,
                );
                assert.match(
                  await page.getByTestId("transaction-intents").innerText(),
                  /Target ABI candidate/,
                );
                await child.locator(":scope > summary").focus();
                await page.keyboard.press("Enter");
                await child.locator(":scope > summary").focus();
                await page.keyboard.press("Enter");
                await child.getByTestId("contract-abi-result").waitFor();
                await child.getByTestId("function-lookup-result").waitFor();
                assert.equal(
                  ledger.length,
                  5,
                  "Reopening retains both source presentations without reads",
                );
                await exactExport(page, original);
              } else {
                await awaitHeld(heldDirectory);
                const aborted = page.waitForEvent("requestfailed", {
                  predicate: (request) =>
                    new URL(request.url()).pathname === "/api/function-signatures",
                });
                await page.getByTestId("edit-transaction").click();
                await aborted;
                releases.shift()?.();
                await importProposal(page, replacement);
                await child
                  .locator(":scope > summary")
                  .getByText("other", { exact: true })
                  .waitFor();
                await page
                  .getByTestId("transaction-intents")
                  .locator(".intent-action-list > summary")
                  .click();
                assert.doesNotMatch(
                  await page.getByTestId("transaction-intents").innerText(),
                  /claimRewards/,
                );
                await child.locator(":scope > summary").click();
                const manual = child.getByTestId("lookup-contract-abi");
                await revealDecodingOptions(manual);
                await manual.click();
                await awaitHeld(heldAbi);
                const abiAborted = page.waitForEvent("requestfailed", {
                  predicate: (request) => new URL(request.url()).pathname === "/api/contract-abi",
                });
                await page.getByTestId("edit-transaction").click();
                await abiAborted;
                releases.shift()?.();
                await importProposal(page, finalProposal);
                assert.doesNotMatch(
                  await page.getByTestId("transaction-intents").innerText(),
                  /other|Target ABI candidate|claimRewards/,
                );
                assert.equal(
                  directoryStarts,
                  2,
                  "Same generation keeps both spent attempts after re-import",
                );
                await exactExport(page, finalProposal);
              }
              assert.equal(ledger.length, mode === "complete" ? 5 : 8);
              assert.equal(
                ledger.filter((entry) => entry.path.startsWith("/api/balance?")).length,
                1,
              );
              assert.deepEqual(wallet, []);
              assert.deepEqual(external, []);
              assert.deepEqual(errors, []);
              assert.deepEqual(
                await page.evaluate(() => Reflect.get(window, "__nestedWalletCalls")),
                [],
              );
              assert.equal(await page.evaluate(() => window.name), "");
              const geometry = await page.evaluate(() => ({
                width: innerWidth,
                scroll: document.documentElement.scrollWidth,
              }));
              assert.ok(geometry.scroll <= width, JSON.stringify(geometry));
              await page.screenshot({
                path: resolve(output, `${engine}-${width}-${mode}.png`),
                fullPage: true,
              });
              reports.push({
                engine,
                width,
                mode,
                ledger,
                directoryStarts,
                wallet,
                external,
                geometry,
              });
              completed = true;
            } finally {
              for (const release of releases) release();
              await writeFile(
                resolve(output, `${engine}-${width}-${mode}.json`),
                JSON.stringify({ completed, ledger, wallet, external, errors }, null, 2),
              );
              await context.close();
            }
          });
        });
      } finally {
        await browser.close();
      }
    },
  );
  assert.equal(reports.length, 8);
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ contexts: reports, errors }, null, 2),
  );
} finally {
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
