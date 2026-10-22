import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page, type Route } from "playwright";
import {
  createProposal,
  draftSimulationRequestSchema,
  draftSimulationResultSchema,
  encodeExecuteTransaction,
  parseProposal,
  type DraftSimulationRequest,
  type DraftSimulationResult,
  type SafeProposal,
} from "@safu/core";
import { encodeErrorResult, numberToHex, zeroAddress, type Hex } from "viem";
import { openTransactionAction } from "./account-ui-fixture.js";

// Synthetic browser interaction/refusal evidence. The separate draft:demo proves
// actual Safe behavior on an owned Anvil; these replies do not prove chain effects.
const projectRoot = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const dist = resolve(projectRoot, "apps/app/dist");
const safe = "0x4444444444444444444444444444444444444444";
const owner = "0x1111111111111111111111111111111111111111";
const peer = "0x3333333333333333333333333333333333333333";
const recipient = "0x2222222222222222222222222222222222222222";
const singleton = "0x5555555555555555555555555555555555555555";
const word = (value: bigint) => numberToHex(value, { size: 32 });
const standardError = encodeErrorResult({
  abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }],
  errorName: "Error",
  args: ["Guard blocked draft"],
});
const standardPanic = encodeErrorResult({
  abi: [{ type: "error", name: "Panic", inputs: [{ name: "code", type: "uint256" }] }],
  errorName: "Panic",
  args: [0x11n],
});
const make = (nonce = "7", value = "19") =>
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: recipient,
      value,
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
    },
  });
const original = make();
const state = {
  chainId: 1,
  safe,
  blockNumber: "100",
  version: "1.5.0",
  nonce: "7",
  owners: [owner, peer],
  threshold: 2,
};
function resultFor(request: DraftSimulationRequest): DraftSimulationResult {
  const signature: Hex = `0x${request.sender.slice(2).padStart(64, "0")}${"0".repeat(64)}01`;
  return draftSimulationResultSchema.parse({
    schemaVersion: "safu.draft-simulation.v1",
    authorization: "not-established",
    chainId: request.proposal.chainId,
    safe: request.proposal.safe,
    safeTxHash: request.proposal.safeTxHash,
    blockNumber: "100",
    blockHash: word(100n),
    sender: request.sender,
    gasLimit: "1000000",
    gasPrice: "1",
    data: encodeExecuteTransaction(request.proposal, signature),
    overrides: [
      { slot: word(4n), previous: word(2n), simulated: word(1n), reason: "threshold" },
      ...(request.assumeQueuedNonce
        ? [
            {
              slot: word(5n),
              previous: word(7n),
              simulated: word(BigInt(request.proposal.transaction.nonce)),
              reason: "queued_nonce",
            },
          ]
        : []),
    ],
    assumptions: [
      "The selected owner is impersonated; no owner approval is established.",
      "The Safe threshold is simulated as 1 instead of 2.",
      ...(request.assumeQueuedNonce ? ["Earlier queued transactions are not applied."] : []),
    ],
    outcome: "success",
    returnData: word(1n),
    assetChanges: "unavailable",
    runtime: {
      version: "1.5.0",
      variant: "Safe",
      proxyCodeHash: word(10n),
      singleton,
      singletonCodeHash: word(11n),
    },
  });
}
const output = process.env.SAFU_DRAFT_SCREENSHOTS ?? "/tmp/safu-draft-browser";
if (!isAbsolute(output) || !relative(projectRoot, output).startsWith(".."))
  throw new Error("SAFU_DRAFT_SCREENSHOTS must be absolute and outside the repository");
await mkdir(output, { recursive: true });
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const path = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
  try {
    if (relative(dist, path).startsWith("..")) throw new Error("Invalid fixture path");
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
    };
    response.setHeader("Content-Type", mime[extname(path)] ?? "application/octet-stream");
    response.setHeader("Cache-Control", "no-store");
    response.end(await readFile(path));
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const url = `http://127.0.0.1:${address.port}`;
const report: unknown[] = [];
async function settled(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function open(page: Page, proposal: SafeProposal) {
  if (await page.getByTestId("transaction-review").isVisible())
    await page.getByTestId("edit-transaction").click();
  await page.getByTestId("proposal-file").setInputFiles({
    name: "draft.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(proposal)),
  });
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("draft-simulation").waitFor();
  await revealDraftOptions(page);
  await settled(page);
}
async function revealDraftOptions(page: Page) {
  const options = page.getByTestId("draft-preview-options");
  if ((await options.getAttribute("open")) === null)
    await options.locator(":scope > summary").click();
}
try {
  await (["chromium", "webkit"] as const).reduce<Promise<void>>(async (previous, engine) => {
    await previous;
    const browser = await (engine === "chromium" ? chromium : webkit).launch();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    const external: string[] = [];
    const unexpected: string[] = [];
    const requests: DraftSimulationRequest[] = [];
    const apiCalls: string[] = [];
    const held: { route: Route; result: DraftSimulationResult }[] = [];
    const events = new EventEmitter();
    let reply:
      | "success"
      | "hold"
      | "error"
      | "safe-failure"
      | "reverted"
      | "reverted-error"
      | "reverted-panic"
      | "wrong-context" = "success";
    let inspectionState = { ...state };
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(
      ({ safeAddress }) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({
            schemaVersion: "safu.saved-safes.v1",
            safes: [{ chainId: 1, safe: safeAddress, name: "Draft treasury" }],
          }),
        );
        const methods: string[] = [];
        Reflect.set(window, "__draftWalletMethods", methods);
        Reflect.set(window, "ethereum", {
          async request({ method }: { method: string }) {
            methods.push(method);
            throw new Error(`Unexpected wallet call: ${method}`);
          },
        });
      },
      { safeAddress: safe },
    );
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== url) {
        external.push(route.request().url());
        await route.abort();
      } else await route.fallback();
    });
    await page.route("**/api/**", async (route) => {
      const requestUrl = new URL(route.request().url());
      const path = requestUrl.pathname;
      apiCalls.push(path);
      let json: unknown;
      if (path === "/api/chains")
        json = {
          chains: [
            {
              chainId: 1,
              name: "Ethereum",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        };
      else if (path === "/api/safe") json = state;
      else if (path === "/api/balance")
        json = { chainId: 1, safe, blockNumber: "100", balance: "1000000000000000000" };
      else if (path === "/api/token-discovery")
        json = {
          chainId: 1,
          safe,
          source: "alchemy-token-api",
          retrievedAt: "2026-10-16T00:00:00Z",
          candidates: [],
          nextPageKey: null,
          examined: 0,
          skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
          labelsIncomplete: false,
        };
      else if (path === "/api/safe-import")
        json = {
          schemaVersion: "safu.safe-import.v1",
          chainId: 1,
          safe,
          kind: requestUrl.searchParams.get("kind"),
          offset: Number(requestUrl.searchParams.get("offset")),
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
        };
      else if (path === "/api/proposal/inspect") {
        const proposal = parseProposal(JSON.parse(route.request().postData() ?? "null"));
        json = {
          ...inspectionState,
          contractHash: proposal.safeTxHash,
          nonceMatches: proposal.transaction.nonce === inspectionState.nonce,
        };
      } else if (path === "/api/proposal/simulate-draft") {
        assert.equal(route.request().method(), "POST");
        const request = draftSimulationRequestSchema.parse(
          JSON.parse(route.request().postData() ?? "null"),
        );
        requests.push(request);
        const result = resultFor(request);
        if (reply === "hold") {
          held.push({ route, result });
          events.emit("held");
          return;
        }
        if (reply === "error") {
          await route.fulfill({
            status: 503,
            json: {
              error: {
                code: "draft_rpc_failed",
                message: "Draft provider temporarily unavailable.",
              },
            },
          });
          return;
        }
        json = draftSimulationResultSchema.parse(
          reply === "wrong-context"
            ? { ...result, safeTxHash: word(999n) }
            : reply === "safe-failure"
              ? { ...result, outcome: "safe-failure", returnData: word(0n) }
              : reply === "reverted" || reply === "reverted-error" || reply === "reverted-panic"
                ? {
                    ...result,
                    outcome: "reverted",
                    returnData:
                      reply === "reverted-error"
                        ? standardError
                        : reply === "reverted-panic"
                          ? standardPanic
                          : "0xdeadbeef",
                  }
                : result,
        );
      } else {
        unexpected.push(path);
        await route.fulfill({
          status: 500,
          json: {
            error: { code: "fixture_unexpected", message: "Unexpected fixture API request" },
          },
        });
        return;
      }
      await route.fulfill({ json });
    });
    const panel = page.getByTestId("draft-simulation");
    const result = page.getByTestId("draft-simulation-result");
    const simulate = panel.getByRole("button");
    async function beginHeld() {
      reply = "hold";
      const started = once(events, "held", { signal: AbortSignal.timeout(10_000) });
      await simulate.click();
      await started;
      assert.equal(await panel.getAttribute("aria-busy"), "true");
    }
    async function finishHeld() {
      const pending = held.shift();
      assert.ok(pending, "An explicit simulation request is held");
      await pending.route.fulfill({ json: pending.result });
      await settled(page);
    }
    async function noAuthority() {
      assert.match(
        await page.locator(".review-approvals").getByTestId("review-approval-status").innerText(),
        /^Owner set checked at block .+\. 2 more current-owner approvals are required\.$/,
      );
      assert.equal(
        (
          await page
            .locator(".review-approvals")
            .getByRole("group", {
              name: "Collected current-owner approvals: 0; required: 2",
              exact: true,
            })
            .textContent()
        )?.trim(),
        "0 / 2",
      );
      assert.equal(await page.getByTestId("simulation-summary").count(), 0);
      assert.equal(await page.getByTestId("execute-transaction").isEnabled(), false);
      assert.equal(apiCalls.includes("/api/proposal/simulate"), false);
      assert.deepEqual(await page.evaluate(() => Reflect.get(window, "__draftWalletMethods")), []);
    }
    try {
      await page.goto(url);
      await page.getByTestId("saved-safe-card").click();
      await page.getByTestId("account-overview").waitFor();
      await openTransactionAction(page, "import-proposal-action");
      await open(page, original);
      assert.equal(
        requests.length,
        0,
        "Import and account inspection never automatically simulate a draft",
      );
      assert.equal(await panel.getByLabel("Simulated owner").inputValue(), owner);
      await simulate.click();
      await result.getByText("Draft simulation passed", { exact: true }).waitFor();
      assert.deepEqual(requests[0], {
        proposal: original,
        sender: owner,
        assumeQueuedNonce: false,
      });
      assert.equal(await result.locator("details").getAttribute("open"), null);
      await noAuthority();
      const previewOptions = page.getByTestId("draft-preview-options");
      await previewOptions.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      assert.equal(await previewOptions.getAttribute("open"), null);
      assert.equal(
        await result.isVisible(),
        true,
        "Collapsing optional controls retains the result",
      );
      await [1280, 390, 320].reduce<Promise<void>>(async (previousWidth, width) => {
        await previousWidth;
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const compact = await panel.boundingBox();
        assert.ok(compact);
        assert.ok(compact.height < 300, "Collapsed preview stays compact");
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await result.locator("summary").click();
        assert.match(await result.innerText(), /does not establish execution readiness/);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
        );
        await page.screenshot({
          path: join(output, `${engine}-${width}-assumptions.png`),
          fullPage: true,
        });
        await result.locator("summary").click();
        report.push({ engine, width, compactHeight: compact.height });
      }, Promise.resolve());
      await page.setViewportSize({ width: 1280, height: 900 });
      await revealDraftOptions(page);
      await panel.getByLabel("Simulated owner").selectOption(peer);
      assert.equal(await result.count(), 0, "Choosing another owner clears the old preview");
      assert.equal(requests.length, 1, "Selecting an owner never starts a simulation");
      await simulate.click();
      await result.waitFor();
      assert.equal(requests.at(-1)?.sender, peer);
      await noAuthority();

      reply = "wrong-context";
      await simulate.click();
      await panel
        .getByRole("alert")
        .filter({ hasText: "did not match this transaction" })
        .waitFor();
      assert.equal(
        await result.count(),
        0,
        "Schema-valid evidence for another proposal is refused",
      );
      reply = "error";
      await simulate.click();
      await panel
        .getByRole("alert")
        .filter({ hasText: "Draft provider temporarily unavailable." })
        .waitFor();
      assert.equal(await result.count(), 0);
      await (["safe-failure", "reverted"] as const).reduce<Promise<void>>(
        async (previousOutcome, outcome) => {
          await previousOutcome;
          reply = outcome;
          await simulate.click();
          await result
            .getByText(
              outcome === "safe-failure" ? "Safe returned failure" : "Draft simulation reverted",
              { exact: true },
            )
            .waitFor();
          await noAuthority();
        },
        Promise.resolve(),
      );
      await result.locator("summary").click();
      await result.getByText("Returned bytes 0xdeadbeef", { exact: true }).waitFor();
      assert.equal(
        await result.getByTestId("draft-revert-interpretation").count(),
        0,
        "Custom revert bytes do not acquire a standard meaning",
      );
      await result.locator("summary").click();

      reply = "reverted-error";
      await simulate.click();
      await result.getByText("Draft simulation reverted", { exact: true }).waitFor();
      await result.locator("summary").click();
      await result
        .getByText('Standard Error(string) "Guard blocked draft"', { exact: true })
        .waitFor();
      assert.match(await result.innerText(), new RegExp(standardError));
      await noAuthority();
      await result.locator("summary").click();

      reply = "reverted-panic";
      await simulate.click();
      await result.getByText("Draft simulation reverted", { exact: true }).waitFor();
      await result.locator("summary").click();
      await result
        .getByText("Solidity panic 0x11 · Arithmetic overflow or underflow", { exact: true })
        .waitFor();
      assert.match(await result.innerText(), new RegExp(standardPanic));
      await noAuthority();
      await result.locator("summary").click();

      const beforeQueued = requests.length;
      await open(page, make("8"));
      assert.equal(
        await simulate.isEnabled(),
        false,
        "Queued drafts require an explicit nonce assumption",
      );
      assert.equal(requests.length, beforeQueued);
      await [320, 390].reduce<Promise<void>>(async (previousWidth, width) => {
        await previousWidth;
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const checkbox = panel.getByRole("checkbox");
        const box = await checkbox.boundingBox();
        assert.ok(box);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth),
          width,
          "Queued draft assumption fits the mobile viewport",
        );
        assert.ok(box.width <= 24, "Queued assumption uses a compact native checkbox");
        assert.equal(await checkbox.isChecked(), false);
        assert.equal(await simulate.isEnabled(), false);
        assert.equal(requests.length, beforeQueued, "Reflow never opts in or simulates");
        await page.screenshot({
          path: join(output, `${engine}-${width}-queued-assumption.png`),
          fullPage: true,
        });
        report.push({ engine, width, queuedAssumptionFits: true });
      }, Promise.resolve());
      await page.setViewportSize({ width: 1280, height: 900 });
      await panel.getByRole("checkbox").check();
      assert.equal(
        requests.length,
        beforeQueued,
        "Accepting the assumption does not trigger a request",
      );
      reply = "success";
      await simulate.click();
      await result.waitFor();
      assert.equal(requests.at(-1)?.assumeQueuedNonce, true);
      await panel.getByRole("checkbox").uncheck();
      assert.equal(await result.count(), 0);
      assert.equal(await simulate.isEnabled(), false);
      await open(page, make("6"));
      assert.equal(await simulate.isEnabled(), false, "Consumed nonce cannot be simulated");
      await panel.getByText("This transaction’s nonce has already been consumed.").waitFor();

      await open(page, original);
      await beginHeld();
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.waitForFunction(
        () =>
          document.querySelector("[data-testid=draft-simulation]")?.getAttribute("aria-busy") ===
          "false",
      );
      await finishHeld();
      assert.equal(await result.count(), 0, "Hidden-page late results are discarded");
      const beforeVisible = requests.length;
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await settled(page);
      assert.equal(
        requests.length,
        beforeVisible,
        "Returning to the page does not rerun explicit preview",
      );

      await beginHeld();
      await open(page, make("7", "23"));
      await finishHeld();
      assert.equal(
        await result.count(),
        0,
        "Leaving one proposal discards its late result on the next proposal",
      );
      assert.match(
        await page.getByTestId("proposal-hash").innerText(),
        new RegExp(make("7", "23").safeTxHash),
      );

      await beginHeld();
      inspectionState = { ...state, blockNumber: "101", owners: [peer, owner] };
      await page.getByRole("button", { name: "Refresh account check", exact: true }).click();
      await page.waitForFunction(
        (selected) =>
          document.querySelector<HTMLSelectElement>(".draft-owner select")?.value === selected,
        peer,
      );
      await revealDraftOptions(page);
      await panel.getByLabel("Simulated owner").waitFor();
      await finishHeld();
      assert.equal(
        await result.count(),
        0,
        "Refreshing account context discards an old owner/block result",
      );
      await beginHeld();
      // The response is held while the page remains visible: a server deadline
      // cannot release these browser controls when the network never responds.
      await page.waitForTimeout(26_000);
      const timeoutState = {
        busy: await panel.getAttribute("aria-busy"),
        retryEnabled: await simulate.isEnabled(),
        ownerEnabled: await panel.getByLabel("Simulated owner").isEnabled(),
        alert: await panel.getByRole("alert").allTextContents(),
      };
      await writeFile(
        join(output, `${engine}-visible-timeout.json`),
        JSON.stringify(timeoutState, null, 2) + "\n",
      );
      await panel.screenshot({ path: join(output, `${engine}-visible-timeout.png`) });
      assert.equal(
        timeoutState.busy,
        "false",
        "A visible draft request must stop after its 25-second browser deadline",
      );
      assert.equal(timeoutState.retryEnabled, true, "Timeout permits an explicit retry");
      assert.equal(timeoutState.ownerEnabled, true, "Timeout releases owner selection");
      assert.match(timeoutState.alert.join(" "), /timed out|timeout|took too long/i);
      await finishHeld();
      assert.equal(
        await result.count(),
        0,
        "A response arriving after the browser deadline cannot restore preview or execution readiness",
      );
      await noAuthority();
      assert.deepEqual(unexpected, []);
      assert.deepEqual(external, []);
      assert.deepEqual(errors, []);
      report.push({
        engine,
        draftRequests: requests.length,
        cases: [
          "explicit-only",
          "selected-owner",
          "owner-clears",
          "no-authority",
          "mismatched-context",
          "service-error",
          "safe-failure",
          "custom-revert-unknown",
          "standard-error",
          "standard-panic",
          "queued-assumption",
          "stale-nonce",
          "hidden-late",
          "unmount-late",
          "inspection-context-late",
          "visible-browser-deadline",
        ],
        walletRequests: 0,
        externalRequests: 0,
      });
      console.log(JSON.stringify(report.at(-1)));
    } finally {
      await Promise.all(held.splice(0).map((pending) => pending.route.abort()));
      await context.close();
      await browser.close();
    }
  }, Promise.resolve());
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
} finally {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
