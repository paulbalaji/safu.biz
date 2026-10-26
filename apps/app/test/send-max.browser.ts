import { revealExactTransactionFields } from "./account-ui-fixture.js";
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
import { chromium, type Page } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
import { zeroAddress } from "viem";

// Controlled same-origin observations, not wallet, provider, EVM or delivery proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_SEND_MAX_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_SEND_MAX_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_SEND_MAX_SCREENSHOTS to an absolute directory outside the repo");
await mkdir(output, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const token = "0x4444444444444444444444444444444444444444";
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [];
const ledger: { name: string; path: string }[] = [];
const results: unknown[] = [];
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
  let done: (() => void) | undefined;
  return {
    promise: new Promise<void>((complete) => {
      done = complete;
    }),
    resolve() {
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
type Mode = "good" | "zero" | "unavailable" | "wrong-safe" | "wrong-chain" | "held" | "no-decimals";
async function start(
  name: string,
  width: number,
  units: string,
  decimals: number,
  asset: "native" | "token",
  mode: Mode = "good",
) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const entered = deferred(),
    held = deferred();
  let inspections = 0;
  const proposals: SafeProposal[] = [];
  await context.exposeFunction("unexpectedMaxWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Max must not query a wallet");
  });
  await context.addInitScript(
    (input) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({
          schemaVersion: "safu.saved-safes.v1",
          safes: [
            { chainId: 1, safe: input.safe, name: "Treasury" },
            { chainId: 8453, safe: input.other, name: "Operations" },
          ],
        }),
      );
      if (input.asset === "token")
        localStorage.setItem(
          "safu.tracked-tokens.v1",
          JSON.stringify({
            schemaVersion: "safu.tracked-tokens.v1",
            tokens: [{ chainId: 1, safe: input.safe, token: input.token }],
          }),
        );
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(action: unknown) {
          const call: unknown = Reflect.get(window, "unexpectedMaxWallet");
          if (typeof call !== "function") throw new Error("Missing wallet ledger");
          return call(action);
        },
      });
    },
    { safe, other, token, asset },
  );
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(ledger.length < 256);
    ledger.push({ name, path: url.pathname });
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
    const state = {
      chainId,
      safe: address,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "7",
      owners: [recipient],
      threshold: 1,
    };
    if (url.pathname === "/api/safe") return route.fulfill({ json: state });
    if (url.pathname === "/api/balance" || url.pathname === "/api/token") {
      const isAsset = (asset === "native") === (url.pathname === "/api/balance");
      if (isAsset && address === safe && mode === "held") {
        entered.resolve();
        await held.promise;
      }
      if (isAsset && mode === "unavailable")
        return route.fulfill({
          status: 503,
          json: { error: { code: "rpc_unavailable", message: "Balance unavailable" } },
        });
      const balance =
        address === other
          ? "7000000"
          : isAsset
            ? mode === "zero"
              ? "0"
              : units
            : "1000000000000000000";
      const result = {
        chainId: isAsset && mode === "wrong-chain" ? 8453 : chainId,
        safe: isAsset && mode === "wrong-safe" ? other : address,
        blockNumber: "123",
        balance,
      };
      if (url.pathname === "/api/token")
        return route.fulfill({
          json: {
            ...result,
            token,
            blockHash: `0x${"ab".repeat(32)}`,
            decimals: mode === "no-decimals" ? null : decimals,
            symbol: "TEST",
          },
        });
      return route.fulfill({ json: result });
    }
    if (url.pathname === "/api/proposal/inspect") {
      inspections++;
      const proposal = parseProposal(route.request().postDataJSON());
      proposals.push(proposal);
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
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({ json: unsupportedSafeImportFixture(url) });
    errors.push(`Unexpected API ${url.pathname}`);
    return route.fulfill({ status: 404, json: {} });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-overview").waitFor();
  await settleAutomaticAccountReads(page);
  return {
    context,
    page,
    entered: entered.promise,
    release: held.resolve,
    proposals,
    inspections: () => inspections,
  };
}
// Independent integer/string decimal placement. No float or production formatter.
function decimal(units: string, places: number) {
  if (!places) return units;
  const padded = units.padStart(places + 1, "0");
  const fraction = padded.slice(-places).replace(/0+$/, "");
  return `${padded.slice(0, -places)}${fraction ? `.${fraction}` : ""}`;
}
async function openSend(page: Page, asset: "native" | "token") {
  if (asset === "native") await page.getByTestId("send-transaction").click();
  else {
    const button = page.locator(`[data-token="${token}"]`).getByTestId("send-token");
    await button.waitFor();
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-testid="send-token"]')?.disabled,
    );
    await button.click();
  }
  await page.getByTestId("send-view").waitFor();
}
async function verifyReview(page: Page, proposal: SafeProposal) {
  await revealExactTransactionFields(page);
  await page.getByTestId("proposal-hash").waitFor();
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  await Object.entries(proposal.transaction).reduce<Promise<void>>(
    async (previous, [field, value]) => {
      await previous;
      const element = page.getByTestId(`review-${field}`);
      assert.equal(await element.isVisible(), true);
      assert.equal(
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim(),
        field === "operation" ? "0 · CALL" : String(value),
      );
    },
    Promise.resolve(),
  );
  const identity = page.getByTestId("review-matched-safe-details");
  assert.equal(await identity.count(), 1);
  assert.equal(await page.getByTestId("review-account-summary").count(), 0);
  assert.equal(
    await page
      .getByTestId("safe-context")
      .getByRole("button", { name: /^Copy Safe address / })
      .getAttribute("title"),
    proposal.safe,
  );
  const summary = identity.locator(":scope > summary");
  await summary.click();
  const address = identity.getByTestId("review-safe-address-exact");
  assert.equal(await address.isVisible(), true);
  assert.equal((await address.textContent())?.trim(), proposal.safe);
  await summary.click();
  assert.equal(await identity.getAttribute("open"), null);
}
try {
  const vectors: { asset: "native" | "token"; units: string; decimals: number }[] = [
    { asset: "native", units: "1", decimals: 18 },
    { asset: "native", units: (2n ** 256n - 1n).toString(), decimals: 18 },
    ...[0, 6, 18, 36].flatMap((decimals) => [
      { asset: "token" as const, units: "1", decimals },
      { asset: "token" as const, units: (2n ** 256n - 1n).toString(), decimals },
    ]),
  ];
  await vectors.reduce<Promise<void>>(async (previous, vector, index) => {
    await previous;
    const width = [320, 390, 768, 1280][index % 4] ?? 320;
    const name = `${vector.asset}-${vector.decimals}-${index}`;
    const fixture = await start(name, width, vector.units, vector.decimals, vector.asset);
    const { page } = fixture;
    await openSend(page, vector.asset);
    const max = page.getByTestId("send-max");
    if ((await max.count()) === 0)
      await page.screenshot({ path: resolve(output, `missing-max-${width}.png`), fullPage: true });
    assert.equal(await max.count(), 1, "Send needs an explicit observed-balance action");
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-testid="send-max"]')?.disabled,
    );
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill("1e3");
    if (vector.asset === "native") {
      await page.getByText("Add contract calldata", { exact: true }).click();
      await page.getByTestId("transaction-data").fill("0x1234");
    }
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("send-review-error").waitFor();
    const before = ledger.length;
    await max.focus();
    await page.keyboard.press("Enter");
    await frames(page);
    assert.equal(
      ledger.length,
      before,
      "Max never refreshes, estimates, inspects or requests a wallet",
    );
    assert.equal(await page.getByTestId("send-review-error").count(), 0);
    assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
    assert.equal(
      await page.getByTestId("transaction-value").inputValue(),
      decimal(vector.units, vector.decimals),
    );
    if (vector.asset === "native")
      assert.equal(await page.getByTestId("transaction-data").inputValue(), "0x1234");
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    const bounds = await max.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
    await page.screenshot({ path: resolve(output, `${name}-${width}.png`), fullPage: true });
    const expected = createProposal({
      chainId: 1,
      safe,
      transaction: {
        to: vector.asset === "native" ? recipient : token,
        value: vector.asset === "native" ? vector.units : "0",
        data:
          vector.asset === "native"
            ? "0x1234"
            : `0xa9059cbb${recipient.slice(2).padStart(64, "0")}${BigInt(vector.units).toString(16).padStart(64, "0")}`,
        operation: 0,
        nonce: "7",
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    });
    await page.getByTestId("compose-proposal").click();
    await verifyReview(page, expected);
    assert.deepEqual(fixture.proposals, [expected]);
    assert.equal(fixture.inspections(), 1);
    results.push({
      name,
      width,
      amount: decimal(vector.units, vector.decimals),
      hash: expected.safeTxHash,
      maxRequests: 0,
    });
    await fixture.context.close();
  }, Promise.resolve());
  await (["zero", "unavailable", "wrong-safe", "wrong-chain"] as const).reduce<Promise<void>>(
    async (previous, mode) => {
      await previous;
      const fixture = await start(`native-${mode}`, 390, "123456789", 18, "native", mode);
      await fixture.page
        .getByTestId("native-balance")
        .filter({ hasText: /^(?:0\s+ETH|Balance unavailable)$/ })
        .waitFor();
      assert.equal(
        (await fixture.page.getByTestId("native-balance").textContent())?.trim(),
        mode === "zero" ? "0 ETH" : "Balance unavailable",
      );
      await openSend(fixture.page, "native");
      await frames(fixture.page);
      assert.equal(await fixture.page.getByTestId("send-max").isDisabled(), true);
      assert.equal(await fixture.page.getByTestId("transaction-value").inputValue(), "");
      assert.equal(fixture.inspections(), 0);
      results.push({ name: `native-${mode}`, disabled: true });
      await fixture.context.close();
    },
    Promise.resolve(),
  );
  await (["zero", "unavailable", "wrong-safe", "wrong-chain", "no-decimals"] as const).reduce<
    Promise<void>
  >(async (previous, mode) => {
    await previous;
    const fixture = await start(`token-${mode}`, 320, "1234567", 6, "token", mode);
    if (mode === "zero") {
      await openSend(fixture.page, "token");
      assert.equal(await fixture.page.getByTestId("send-max").isDisabled(), true);
    } else {
      await fixture.page.locator('[data-testid="token-row"][aria-busy="false"]').waitFor();
      assert.equal(await fixture.page.getByTestId("send-token").isDisabled(), true);
      await openSend(fixture.page, "native");
      await fixture.page.waitForFunction(
        () => !document.querySelector<HTMLButtonElement>('[data-testid="send-max"]')?.disabled,
      );
      await fixture.page.getByTestId("send-max").click();
      assert.equal(
        await fixture.page.getByTestId("transaction-value").inputValue(),
        "1",
        "Unusable token must not supply native units",
      );
    }
    results.push({ name: `token-${mode}`, refused: true });
    await fixture.context.close();
  }, Promise.resolve());
  await (["native", "token"] as const).reduce<Promise<void>>(async (previous, asset) => {
    await previous;
    const fixture = await start(
      `${asset}-late-context`,
      390,
      "999999999999999999",
      6,
      asset,
      "held",
    );
    await fixture.entered;
    if (asset === "native") {
      await openSend(fixture.page, "native");
      assert.equal(await fixture.page.getByTestId("send-max").isDisabled(), true);
      await fixture.page.getByTestId("cancel-transaction").click();
    }
    await fixture.page.locator(".mobile-home").click();
    await fixture.page.getByTestId("saved-safe-card").filter({ hasText: "Operations" }).click();
    await fixture.page.getByTestId("account-overview").waitFor();
    await openSend(fixture.page, "native");
    await fixture.page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-testid="send-max"]')?.disabled,
    );
    fixture.release();
    await frames(fixture.page);
    const before = ledger.length;
    await fixture.page.getByTestId("send-max").click();
    await frames(fixture.page);
    assert.equal(ledger.length, before);
    assert.equal(
      await fixture.page.getByTestId("transaction-value").inputValue(),
      "0.000000000007",
    );
    assert.equal(await fixture.page.getByTestId("send-token-context").count(), 0);
    assert.equal(fixture.inspections(), 0);
    results.push({ name: `${asset}-late-context`, amount: "0.000000000007", maxRequests: 0 });
    await fixture.context.close();
  }, Promise.resolve());
  assert.deepEqual(wallet, []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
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
