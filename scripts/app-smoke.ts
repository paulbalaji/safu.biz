import { parseActivityFixtureStore } from "../apps/app/test/safe-import-fixture.js";
import {
  revealTokenReviewDetails,
  revealDecodingOptions,
  revealExactTransactionFields,
  openAccountSection,
  openTransactionAction,
} from "../apps/app/test/account-ui-fixture.js";
import assert from "node:assert/strict";
import { SmokeOptionalErrorLedger } from "./smoke-optional-error-ledger.js";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type Browser, type Page, type Route } from "playwright";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  recoverTypedDataAddress,
  serializeTypedData,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type TypedData,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  assertSafeExecutionReceipt,
  browserSimulationResponseSchema,
  browserSimulationRequestSchema,
  draftSimulationResultSchema,
  type DraftSimulationResult,
  createProposal,
  encodeExecuteTransaction,
  ownerSignatureSchema,
  parseProposal,
  safeAbi,
  safeStateSchema,
  safeTransactionArgs,
  safeTypedData,
  validateAndPackSignatures,
  type BrowserSimulationResponse,
  type SafeProposal,
} from "@safu/core";

import { importJobScopeSchema } from "@safu/core/import-job";

// Public Anvil development accounts only. Never fund these accounts on a public chain.
const mnemonic = "test test test test test test test test test test test junk";
const deployer = mnemonicToAccount(mnemonic, { addressIndex: 0 });
const owners = [
  mnemonicToAccount(mnemonic, { addressIndex: 1 }),
  mnemonicToAccount(mnemonic, { addressIndex: 2 }),
  mnemonicToAccount(mnemonic, { addressIndex: 3 }),
] as const;
const recipient = mnemonicToAccount(mnemonic, { addressIndex: 4 }).address;
const factoryAbi = parseAbi([
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)",
  "event ProxyCreation(address indexed proxy, address singleton)",
]);
const setupAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver)",
]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function gate() {
  let complete: (() => void) | undefined;
  const promise = new Promise<void>((finished) => {
    complete = finished;
  });
  return {
    promise,
    release() {
      assert.ok(complete);
      complete();
    },
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Local port unavailable");
  const port = address.port;
  await new Promise<void>((finished, failed) =>
    server.close((error) => (error ? failed(error) : finished())),
  );
  return port;
}

function start(command: string, args: string[], environment = process.env) {
  const child = spawn(command, args, {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let output = "";
  let failure: Error | undefined;
  child.on("error", (error: Error) => {
    failure = error;
  });
  function collect(chunk: Buffer) {
    output = `${output}${chunk.toString()}`.slice(-12_000);
  }
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  return {
    child,
    healthy() {
      if (failure) throw failure;
      if (child.exitCode !== null)
        throw new Error(`${command} exited ${child.exitCode}: ${output}`);
    },
    logs: () => output,
  };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const pid = child.pid;
  function signal(kind: NodeJS.Signals) {
    try {
      if (process.platform === "win32") child.kill(kind);
      else process.kill(-pid, kind);
    } catch (error) {
      if (!record(error) || error.code !== "ESRCH") throw error;
    }
  }
  const exited = once(child, "exit").then(() => true);
  signal("SIGTERM");
  const stopped = await Promise.race([exited, delay(3_000).then(() => false)]);
  if (!stopped) signal("SIGKILL");
}

async function eventually(check: () => Promise<void>, deadline: number): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (Date.now() >= deadline)
      throw new Error("Local smoke fixture did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}

async function bytecode(path: string): Promise<Hex> {
  const artifact: unknown = JSON.parse(await readFile(resolve("contracts/out", path), "utf8"));
  if (
    !record(artifact) ||
    !record(artifact.bytecode) ||
    typeof artifact.bytecode.object !== "string" ||
    !/^0x[0-9a-fA-F]+$/.test(artifact.bytecode.object)
  ) {
    throw new Error(`Missing built contract artifact: ${path}`);
  }
  return `0x${artifact.bytecode.object.slice(2)}`;
}

async function officialArtifact(
  name: "Safe" | "SafeL2" | "SafeProxy",
): Promise<{ bytecode: Hex; runtime: Hex }> {
  const artifact: unknown = JSON.parse(
    await readFile(resolve("contracts/artifacts/safe-1.5.0", `${name}.json`), "utf8"),
  );
  assert.ok(record(artifact));
  assert.ok(
    typeof artifact.bytecode === "string" && /^0x(?:[0-9a-fA-F]{2})+$/.test(artifact.bytecode),
  );
  assert.ok(
    typeof artifact.deployedBytecode === "string" &&
      /^0x(?:[0-9a-fA-F]{2})+$/.test(artifact.deployedBytecode),
  );
  return {
    bytecode: `0x${artifact.bytecode.slice(2)}`,
    runtime: `0x${artifact.deployedBytecode.slice(2)}`,
  };
}

async function emitWalletEvent(page: Page, event: string, payload: unknown) {
  await page.evaluate(
    ({ name, value }) => {
      const emit: unknown = Reflect.get(globalThis, "__safuSmokeEmit");
      if (typeof emit !== "function") throw new Error("Smoke provider missing");
      emit(name, value);
    },
    { name: event, value: payload },
  );
}

async function errorVisible(page: Page, message: RegExp) {
  await page.getByTestId("app-error").filter({ hasText: message }).waitFor({ state: "visible" });
}

async function headingFocused(page: Page, title: string) {
  await page.waitForFunction((expected) => {
    const heading = document.querySelector("#main h1");
    return (
      heading instanceof HTMLElement &&
      heading.innerText.trim() === expected &&
      document.activeElement === heading
    );
  }, title);
}

async function requestWalletConnection(page: Page, target: "connect-wallet" | "discover-wallet") {
  await page.getByTestId(target).click();
  const chooser = page.getByTestId("wallet-chooser");
  await chooser.waitFor();
  await chooser.getByTestId("wallet-option").filter({ hasText: "Legacy browser wallet" }).click();
}

async function connectWallet(page: Page) {
  await requestWalletConnection(page, "connect-wallet");
  await page
    .getByTestId("status-message")
    .filter({ hasText: /Owner wallet connected/i })
    .waitFor({ state: "visible" });
}

async function leaveCollectedReview(
  page: Page,
  proposal: SafeProposal,
  count: string,
  action: "account-home" | "add-another-safe" = "account-home",
) {
  async function snapshot() {
    const fields = await page.locator('[data-testid^="review-"]').evaluateAll((elements) =>
      elements
        .filter((element) =>
          /^review-(?:to|value|data|operation|nonce|safeTxGas|baseGas|gasPrice|gasToken|refundReceiver)$/.test(
            element.getAttribute("data-testid") ?? "",
          ),
        )
        .map((element) => ({
          key: element.getAttribute("data-testid"),
          value:
            element instanceof HTMLTextAreaElement ? element.value : element.textContent?.trim(),
        })),
    );
    assert.equal(fields.length, 10);
    return {
      hash: (await page.getByTestId("proposal-hash").textContent())?.trim(),
      count: (await page.getByTestId("approval-count").textContent())?.trim(),
      signatures: await page.getByTestId("signature-output").inputValue(),
      accepted: await page.evaluate(() => sessionStorage.getItem("safu.submission.v1")),
      fields,
    };
  }
  const retained = await snapshot();
  assert.equal(retained.hash, proposal.safeTxHash);
  assert.equal(retained.count, count);
  assert.ok(JSON.parse(retained.signatures).length > 0);
  await page.getByTestId(action).click();
  await page.getByTestId("review-exit-dialog").waitFor();
  assert.deepEqual(
    await snapshot(),
    retained,
    "The exit warning retains this exact collected review",
  );
  await page.getByTestId("leave-review").click();
  await page.getByTestId(action === "account-home" ? "home-view" : "safe-address").waitFor();
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("safu.submission.v1")),
    retained.accepted,
    "Discarding the review never discards an accepted submission reference",
  );
}

async function importProposal(page: Page, proposal: unknown) {
  if (!(await page.getByTestId("proposal-import").isVisible())) {
    assert.ok(record(proposal) && typeof proposal.safe === "string");
    await page.getByTestId("account-home").click();
    await page
      .locator(`[data-testid="saved-safe-card"][data-safe-address="${proposal.safe}"]`)
      .click();
    await page.getByTestId("account-overview").waitFor({ state: "visible" });
    await openTransactionAction(page, "import-proposal-action");
    await page.getByText("Or paste transaction JSON", { exact: true }).click();
  }
  await page.getByTestId("proposal-import").fill(JSON.stringify(proposal));
  await page.getByTestId("import-proposal").click();
}

async function revealCollectedApprovals(page: Page) {
  const manage = page.getByTestId("collection-manage");
  await manage.waitFor();
  if ((await manage.getAttribute("open")) === null)
    await manage.locator(":scope > summary").click();
  const checklist = page.getByTestId("owner-checklist");
  await checklist.waitFor();
  if ((await checklist.getAttribute("open")) === null)
    await checklist.locator(":scope > summary").click();
}

async function fillCalldata(page: Page, value: string) {
  const data = page.getByTestId("transaction-data");
  if (!(await data.isVisible()))
    await page.getByText("Add contract calldata", { exact: true }).click();
  await data.fill(value);
}

// These are actual Worker/owned-Anvil optional reads. Anvil intentionally has no
// Alchemy index method and chain31337 has no Safe import source. Qualify only
// those actual endpoint refusals; every other console error remains unexpected.
const verifiedRuntimeRefusals = new WeakSet<object>();
const refusedImportScopes = new WeakMap<Page, Set<string>>();
const lastTokenDiscoveryResponse = new WeakMap<Page, number>();
async function finishOptionalReadWindow(page: Page) {
  // The actual service admits at most2 token-index starts per1000ms globally.
  // Rapid, independent setup cohorts must not compete for that production quota.
  const remaining = (lastTokenDiscoveryResponse.get(page) ?? 0) + 1000 - Date.now();
  if (remaining > 0) await delay(remaining);
}
const optionalErrorLedgers = new WeakMap<string[], SmokeOptionalErrorLedger>();
let optionalErrorPage = 0;
let optionalErrorResponse = 0;
const optionalErrorResponses = new WeakMap<object, number>();
function finishOptionalReadFailures(expectedErrors: string[]) {
  const ledger = optionalErrorLedgers.get(expectedErrors);
  assert(ledger);
  expectedErrors.splice(0, expectedErrors.length, ...ledger.expected(expectedErrors));
}
function observeOptionalReadFailures(page: Page, appUrl: string, expectedErrors: string[]) {
  const ledger = optionalErrorLedgers.get(expectedErrors) ?? new SmokeOptionalErrorLedger();
  optionalErrorLedgers.set(expectedErrors, ledger);
  const pageIdentity = ++optionalErrorPage;
  const key = (url: string, status: string | number) => `${pageIdentity}:${url}:${status}`;
  const observed = (request: object, url: string, status: number) => {
    let identity = optionalErrorResponses.get(request);
    if (identity === undefined) {
      identity = ++optionalErrorResponse;
      optionalErrorResponses.set(request, identity);
    }
    ledger.response(identity, key(url, status));
  };
  const scopes = new Set<string>();
  refusedImportScopes.set(page, scopes);
  let documentRevision = 0;
  const requestDocuments = new WeakMap<object, number>();
  page.on("request", (request) => {
    // History API routes emit framenavigated without replacing the document.
    // Reset only for a main-frame document request, before tagging its reads;
    // UI scope tracking resets; global console evidence spans all documents.
    if (
      request.isNavigationRequest() &&
      request.frame() === page.mainFrame() &&
      request.resourceType() === "document"
    ) {
      documentRevision += 1;
      scopes.clear();
    }
    requestDocuments.set(request, documentRevision);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== appUrl) return;
    const currentDocument = requestDocuments.get(response.request()) === documentRevision;
    if (currentDocument && url.pathname === "/api/token-discovery")
      lastTokenDiscoveryResponse.set(page, Date.now());
    if (currentDocument && url.pathname === "/api/token-discovery" && response.status() === 429) {
      console.error("Unexpected token-discovery quota", {
        url: response.url(),
        cohort: response.request().headers()["cf-connecting-ip"],
      });
    }
    if (url.pathname === "/api/token-discovery" && response.status() === 502) {
      assert.equal(response.request().method(), "GET");
      assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "safe"]);
      assert.equal(url.searchParams.get("chainId"), "31337");
      const address = url.searchParams.get("safe");
      assert.ok(address);
      assert.equal(getAddress(address), address);
      observed(response.request(), response.url(), 502);
    } else if (url.pathname === "/api/import-jobs" && response.status() === 422) {
      assert.equal(response.request().method(), "POST");
      assert.equal(url.search, "");
      const scope = importJobScopeSchema.parse(response.request().postDataJSON());
      assert.equal(scope.chainId, 31337);
      if (currentDocument) scopes.add(scope.safe);
      observed(response.request(), response.url(), 422);
    } else if (
      url.pathname === "/api/proposal/simulate" &&
      response.status() === 422 &&
      verifiedRuntimeRefusals.has(response.request())
    ) {
      observed(response.request(), response.url(), 422);
    }
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const location = message.location().url;
    const status = /Failed to load resource:.*(502|422)/.exec(message.text())?.[1];
    ledger.console(status ? key(location, status) : null, message.text());
  });
}

async function settleAutomaticAccountReads(page: Page, address: Address) {
  await page.getByTestId("token-discovery-error").waitFor();
  await eventually(async () => {
    assert.ok(
      refusedImportScopes.get(page)?.has(address) ||
        (await page.evaluate((expected) => {
          const raw = localStorage.getItem("safu.safe-activity.v1");
          if (!raw) return false;
          const value: unknown = JSON.parse(raw);
          if (!value || typeof value !== "object") return false;
          const pages =
            "schemaVersion" in value &&
            value.schemaVersion === "safu.safe-activity.v7" &&
            "entries" in value &&
            Array.isArray(value.entries)
              ? value.entries.flatMap((entry: unknown) =>
                  entry &&
                  typeof entry === "object" &&
                  "role" in entry &&
                  entry.role === "ordinary" &&
                  "page" in entry
                    ? [entry.page]
                    : [],
                )
              : "schemaVersion" in value &&
                  typeof value.schemaVersion === "string" &&
                  [
                    "safu.safe-activity.v1",
                    "safu.safe-activity.v2",
                    "safu.safe-activity.v3",
                    "safu.safe-activity.v4",
                  ].includes(value.schemaVersion) &&
                  "pages" in value &&
                  Array.isArray(value.pages)
                ? value.pages
                : [];
          return pages.some(
            (entry: unknown) =>
              entry !== null &&
              typeof entry === "object" &&
              "safe" in entry &&
              entry.safe === expected,
          );
        }, address)),
    );
  }, Date.now() + 5000);
  const sourceRefused = refusedImportScopes.get(page)?.has(address) ?? false;
  await page.waitForFunction(
    ({ expected, sourceRefused: observedRefusal }) => {
      const panel = document.querySelector<HTMLElement>("[data-testid=safe-activity]");
      if (panel?.dataset.safe !== expected || panel.getAttribute("aria-busy") !== "false")
        return false;
      if (observedRefusal) return true;
      const raw = localStorage.getItem("safu.safe-activity.v1");
      if (!raw)
        return (
          document
            .querySelector("[data-testid=activity-import-progress]")
            ?.textContent?.includes("Background import could not finish. Try again.") ?? false
        );
      const stored: unknown = JSON.parse(raw);
      if (!stored || typeof stored !== "object") return false;
      const pages =
        "schemaVersion" in stored &&
        stored.schemaVersion === "safu.safe-activity.v7" &&
        "entries" in stored &&
        Array.isArray(stored.entries)
          ? stored.entries.flatMap((entry: unknown) =>
              entry &&
              typeof entry === "object" &&
              "role" in entry &&
              entry.role === "ordinary" &&
              "page" in entry
                ? [entry.page]
                : [],
            )
          : "schemaVersion" in stored &&
              typeof stored.schemaVersion === "string" &&
              [
                "safu.safe-activity.v1",
                "safu.safe-activity.v2",
                "safu.safe-activity.v3",
                "safu.safe-activity.v4",
              ].includes(stored.schemaVersion) &&
              "pages" in stored &&
              Array.isArray(stored.pages)
            ? stored.pages
            : [];
      let pending = false,
        history = false,
        refused = false;
      for (const value of pages) {
        if (
          !value ||
          typeof value !== "object" ||
          !("chainId" in value) ||
          value.chainId !== 31337 ||
          !("safe" in value) ||
          value.safe !== expected ||
          !("offset" in value) ||
          value.offset !== 0
        )
          continue;
        if ("kind" in value) {
          pending ||= value.kind === "pending";
          history ||= value.kind === "history";
        }
        if ("status" in value) refused ||= value.status !== "ok" && value.status !== "unsupported";
      }
      return (
        (pending && history) ||
        refused ||
        (document
          .querySelector("[data-testid=activity-import-progress]")
          ?.textContent?.includes("Background import could not finish. Try again.") ??
          false)
      );
    },
    { expected: address, sourceRefused },
  );
  const raw = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
  if (raw !== null) parseActivityFixtureStore(raw);
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

async function savedSafePicker(
  browser: Browser,
  appUrl: string,
  safe: Address,
  otherSafe: Address,
) {
  const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
  const errors: string[] = [];
  const expectedErrors: string[] = [];
  const requests: { url: string; jobSafe?: Address }[] = [];
  const blockedExternal: string[] = [];
  const bookmarks = [
    { chainId: 31337, safe, name: "Treasury" },
    { chainId: 31337, safe: otherSafe, name: "Treasury" },
    { chainId: 31338, safe, name: "Treasury" },
    ...Array.from({ length: 29 }, (_, position) => ({
      chainId: 31337,
      safe: getAddress(toHex(100_000 + position, { size: 20 })),
      name: `Saved account ${position + 1}`,
    })),
  ];
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "198.51.100.73" });
    observeOptionalReadFailures(page, appUrl, expectedErrors);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin === appUrl && url.pathname.startsWith("/api/")) {
        const scope =
          url.pathname === "/api/import-jobs" && request.method() === "POST"
            ? importJobScopeSchema.parse(request.postDataJSON())
            : undefined;
        requests.push({ url: request.url(), ...(scope ? { jobSafe: scope.safe } : {}) });
      }
    });
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === appUrl) await route.continue();
      else {
        blockedExternal.push(route.request().url());
        await route.abort();
      }
    });
    await page.addInitScript((saved) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: saved }),
      );
      Reflect.set(globalThis, "__safuPickerWalletCalls", 0);
      Reflect.set(globalThis, "ethereum", {
        request() {
          Reflect.set(
            globalThis,
            "__safuPickerWalletCalls",
            Number(Reflect.get(globalThis, "__safuPickerWalletCalls")) + 1,
          );
          throw new Error("Bookmark picking must not request a wallet");
        },
      });
      window.addEventListener(
        "storage",
        (event) => {
          if (Reflect.get(globalThis, "__safuPickerHoldStorage") === true)
            event.stopImmediatePropagation();
        },
        { capture: true },
      );
    }, bookmarks);
    await page.goto(appUrl);
    await page.getByTestId("saved-safe-card").first().waitFor();
    assert.equal(await page.getByTestId("saved-safe-card").count(), 32);
    await page
      .locator(
        `[data-testid="saved-safe-card"][data-chain-id="31337"][data-safe-address="${safe}"]`,
      )
      .click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await settleAutomaticAccountReads(page, safe);

    const trigger = page.getByTestId("safe-picker-trigger");
    const dialog = page.getByTestId("safe-picker");
    const option = (chainId: number, address: Address) =>
      dialog.locator(
        `[data-testid="safe-picker-option"][data-chain-id="${chainId}"][data-safe-address="${address}"]`,
      );
    const initial = requests.length;
    // This first consumer assertion fails on the pre-picker app at the same mobile width.
    await trigger.click();
    await dialog.waitFor();
    assert.equal(await dialog.getByTestId("safe-picker-option").count(), 32);
    assert.match((await option(31337, safe).getAttribute("aria-current")) ?? "", /^(true|page)$/);
    assert.ok(
      !["true", "page"].includes((await option(31338, safe).getAttribute("aria-current")) ?? ""),
    );
    assert.ok((await option(31337, safe).textContent())?.includes("Local Anvil"));
    assert.ok((await option(31338, safe).textContent())?.includes("31338"));
    assert.notEqual(
      await option(31337, safe).getAttribute("data-safe-id"),
      await option(31338, safe).getAttribute("data-safe-id"),
    );
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await dialog.evaluate((element) => element.contains(document.activeElement)),
      true,
      "Keyboard focus stays inside the native modal",
    );
    const screenshots = process.env.SAFU_APP_SCREENSHOTS;
    if (screenshots !== undefined) {
      assert.ok(isAbsolute(screenshots) && relative(process.cwd(), screenshots).startsWith(".."));
      await mkdir(screenshots, { recursive: true });
    }
    await [320, 390, 1280].reduce(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 800 });
      const bounds = await dialog.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const row = element.querySelector('[data-testid="safe-picker-option"]');
        let parent = row?.parentElement;
        let internalScroll = false;
        while (parent && element.contains(parent)) {
          if (
            /auto|scroll/.test(getComputedStyle(parent).overflowY) &&
            parent.scrollHeight > parent.clientHeight
          )
            internalScroll = true;
          parent = parent.parentElement;
        }
        return {
          left: rect.left,
          right: rect.right,
          bottom: rect.bottom,
          viewportWidth: innerWidth,
          viewportHeight: innerHeight,
          documentWidth: document.documentElement.scrollWidth,
          internalScroll,
        };
      });
      assert.ok(bounds.left >= 0 && bounds.right <= bounds.viewportWidth);
      assert.ok(bounds.bottom <= bounds.viewportHeight && bounds.internalScroll);
      assert.ok(bounds.documentWidth <= bounds.viewportWidth);
      if (screenshots !== undefined)
        await page.screenshot({ path: join(screenshots, `safe-picker-${width}.png`) });
    }, Promise.resolve());
    await page.setViewportSize({ width: 320, height: 800 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate((element) => document.activeElement === element), true);
    assert.equal(requests.length, initial, "Opening, resizing and Escape start no API reads");
    await trigger.click();
    await page.getByTestId("close-safe-picker").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(requests.length, initial, "Cancel starts no API reads");
    await trigger.click();
    await option(31337, safe).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(requests.length, initial, "The current account closes without a fresh load");
    assert.equal(
      await trigger.evaluate((element) => document.activeElement === element),
      true,
      "Selecting the current account returns focus to its picker trigger",
    );

    const beforeSwitch = requests.length;
    await trigger.click();
    await option(31337, otherSafe).click();
    await page.getByTestId("account-overview").filter({ hasText: otherSafe }).waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await settleAutomaticAccountReads(page, otherSafe);
    const freshReads = requests.slice(beforeSwitch);
    assert.equal(
      freshReads.filter((entry) => new URL(entry.url).pathname === "/api/safe").length,
      1,
    );
    assert.ok(
      freshReads.every((entry) => {
        const url = new URL(entry.url);
        return ["/api/safe", "/api/balance"].includes(url.pathname)
          ? url.searchParams.get("address") === otherSafe
          : ["/api/token-discovery", "/api/safe-import"].includes(url.pathname)
            ? url.searchParams.get("safe") === otherSafe
            : url.pathname === "/api/import-jobs" && entry.jobSafe === otherSafe;
      }),
      "Only the selected account's named automatic reads may accompany its fresh load",
    );

    // A real configured-RPC read of an EOA cannot be treated as a loaded Safe.
    const unavailable = bookmarks[3];
    assert.ok(unavailable);
    const errorCount = errors.length;
    await trigger.click();
    await option(31337, unavailable.safe).click();
    await page.getByTestId("app-error").waitFor();
    await eventually(async () => assert.equal(errors.length, errorCount + 1), Date.now() + 5000);
    assert.match(errors[errorCount] ?? "", /Failed to load resource:.*50[023]/);
    expectedErrors.push(errors[errorCount] ?? "");
    if (screenshots !== undefined)
      await page.screenshot({ path: join(screenshots, "safe-picker-failed-account-320.png") });
    await trigger.click();
    await option(31337, safe).click();
    await page.getByTestId("account-overview").filter({ hasText: safe }).waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await settleAutomaticAccountReads(page, safe);

    // Storage is changed by another real same-origin document. Delayed event
    // delivery leaves a stale row; selecting it must consult current storage.
    const tab = await context.newPage();
    await tab.goto(appUrl);
    await tab.getByTestId("home-view").waitFor();
    await trigger.click();
    await page.evaluate(() => Reflect.set(globalThis, "__safuPickerHoldStorage", true));
    await tab.evaluate(
      (removed) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({
            schemaVersion: "safu.saved-safes.v1",
            safes: removed,
          }),
        );
      },
      bookmarks.filter((entry) => entry.safe !== otherSafe),
    );
    const beforeDeleted = requests.length;
    await option(31337, otherSafe).click();
    await page.getByTestId("safe-picker-warning").waitFor();
    assert.equal(requests.length, beforeDeleted, "A deleted stale row starts no API work");
    await page.getByTestId("close-safe-picker").click();
    await page.evaluate(() => Reflect.set(globalThis, "__safuPickerHoldStorage", false));
    await trigger.click();
    await tab.evaluate(
      (saved) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: saved }),
        );
      },
      bookmarks.map((entry) => ({
        ...entry,
        name: entry.safe === safe ? "Renamed live" : entry.name,
      })),
    );
    await option(31337, safe).filter({ hasText: "Renamed live" }).waitFor();
    await page.getByTestId("close-safe-picker").click();

    const proposal = createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to: recipient,
        value: "1",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: "0",
      },
    });
    await openTransactionAction(page, "import-proposal-action");
    await page.getByText("Or paste transaction JSON", { exact: true }).click();
    await page.getByTestId("proposal-import").fill(JSON.stringify(proposal));
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    await page.getByTestId("approval-files").setInputFiles({
      name: "picker-approval.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify([
          {
            owner: owners[0].address,
            signature: await owners[0].signTypedData(safeTypedData(proposal)),
          },
        ]),
      ),
    });
    await page.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
    const beforeApprovalCancel = requests.length;
    await trigger.click();
    await option(31337, otherSafe).click();
    await page.getByTestId("safe-picker-confirm").waitFor();
    const confirmation = await page.getByTestId("safe-picker-confirm").innerText();
    assert.ok(confirmation.includes("Local Anvil"), "Confirmation identifies the target network");
    assert.equal(
      await page.getByTestId("safe-picker-confirm-target").locator("code").innerText(),
      otherSafe,
      "Duplicate-name confirmation preserves the full selected target address",
    );
    assert.equal(requests.length, beforeApprovalCancel, "Confirmation starts no API work");
    if (screenshots !== undefined)
      await page.screenshot({ path: join(screenshots, "safe-picker-confirm-320.png") });
    await page.getByTestId("stay-on-safe").click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(requests.length, beforeApprovalCancel);
    assert.equal(await page.getByTestId("proposal-hash").textContent(), proposal.safeTxHash);
    assert.ok((await page.getByTestId("approval-count").textContent())?.includes("1 / 2"));
    await trigger.click();
    await option(31337, safe).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(requests.length, beforeApprovalCancel);
    assert.ok((await page.getByTestId("approval-count").textContent())?.includes("1 / 2"));
    // A persisted deletion after confirmation opens must still win even if its
    // storage event has not yet reached this document.
    await trigger.click();
    await option(31337, otherSafe).click();
    await page.getByTestId("safe-picker-confirm").waitFor();
    await page.evaluate(() => Reflect.set(globalThis, "__safuPickerHoldStorage", true));
    await tab.evaluate(
      (saved) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: saved }),
        );
      },
      bookmarks.filter((entry) => entry.safe !== otherSafe),
    );
    await page.getByTestId("switch-safe").click();
    await page.getByTestId("safe-picker-warning").waitFor();
    assert.equal(requests.length, beforeApprovalCancel);
    assert.equal(await page.getByTestId("proposal-hash").textContent(), proposal.safeTxHash);
    assert.ok((await page.getByTestId("approval-count").textContent())?.includes("1 / 2"));
    await page.getByTestId("close-safe-picker").click();
    await page.evaluate(() => Reflect.set(globalThis, "__safuPickerHoldStorage", false));
    await trigger.click();
    await tab.evaluate((saved) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: saved }),
      );
    }, bookmarks);
    await option(31337, otherSafe).waitFor();
    await option(31337, otherSafe).click();
    await page.getByTestId("safe-picker-confirm").waitFor();
    await tab.evaluate(
      (saved) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: saved }),
        );
      },
      bookmarks.map((entry) => ({
        ...entry,
        name: entry.safe === otherSafe ? "Renamed target" : entry.name,
      })),
    );
    await page.getByTestId("switch-safe").click();
    await page.getByTestId("account-overview").filter({ hasText: otherSafe }).waitFor();
    assert.equal(await trigger.locator("span").first().textContent(), "Renamed target");
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await settleAutomaticAccountReads(page, otherSafe);
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(
      await page.evaluate(() => Reflect.get(globalThis, "__safuPickerWalletCalls")),
      0,
      "Bookmark actions, confirmation and approval-file import request no wallet",
    );
    assert.deepEqual(blockedExternal, [], "Picker never loads external assets or endpoints");
    finishOptionalReadFailures(expectedErrors);
    assert.deepEqual(errors, expectedErrors, "Only the explicit non-Safe lookup may fail");
    await tab.close();
  } finally {
    await context.close();
  }
}

async function proposalHandoff(
  browser: Browser,
  appUrl: string,
  safe: Address,
  otherSafe: Address,
  directory: string,
  oracle: (proposal: SafeProposal) => Promise<Hex>,
) {
  const proposerContext = await browser.newContext({ acceptDownloads: true });
  const approverContext = await browser.newContext({ acceptDownloads: true });
  const errors: string[] = [],
    expectedErrors: string[] = [];
  const bound: { proposal?: SafeProposal } = {};
  try {
    const proposer = await proposerContext.newPage();
    const approver = await approverContext.newPage();
    async function provider(page: Page, owner: (typeof owners)[number], ip: string) {
      page.setDefaultTimeout(10_000);
      await page.setExtraHTTPHeaders({ "CF-Connecting-IP": ip });
      observeOptionalReadFailures(page, appUrl, expectedErrors);
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      const methods: string[] = [];
      let activeAccount = owner.address;
      await page.exposeFunction("__safuHandoffWallet", async (serialized: string) => {
        const request: unknown = JSON.parse(serialized);
        assert.ok(record(request) && typeof request.method === "string");
        methods.push(request.method);
        if (request.method === "eth_accounts" || request.method === "eth_requestAccounts")
          return JSON.stringify([activeAccount]);
        if (request.method === "eth_chainId") return JSON.stringify("0x7a69");
        assert.equal(request.method, "eth_signTypedData_v4");
        assert.ok(bound.proposal && Array.isArray(request.params));
        const [account, payload] = request.params;
        assert.equal(account, owner.address);
        assert.equal(activeAccount, owner.address);
        assert.equal(typeof payload, "string");
        assert.deepEqual(JSON.parse(payload), JSON.parse(serializedSigningData(bound.proposal)));
        return JSON.stringify(await owner.signTypedData(safeTypedData(bound.proposal)));
      });
      await page.addInitScript(() => {
        const listeners = new Map<string, Set<(value: unknown) => void>>();
        Reflect.set(globalThis, "ethereum", {
          async request(args: { method: string; params?: unknown[] }) {
            const bridge: unknown = Reflect.get(globalThis, "__safuHandoffWallet");
            if (typeof bridge !== "function") throw new Error("Missing handoff wallet");
            const reply: unknown = await bridge(JSON.stringify(args));
            if (typeof reply !== "string") throw new Error("Malformed handoff reply");
            return JSON.parse(reply);
          },
          on(event: string, listener: (value: unknown) => void) {
            const entries = listeners.get(event) ?? new Set();
            entries.add(listener);
            listeners.set(event, entries);
          },
          removeListener(event: string, listener: (value: unknown) => void) {
            listeners.get(event)?.delete(listener);
          },
        });
        Reflect.set(globalThis, "__safuSmokeEmit", (event: string, value: unknown) => {
          for (const listener of listeners.get(event) ?? []) listener(value);
        });
      });
      return {
        methods,
        account(value: Address) {
          activeAccount = value;
        },
      };
    }
    const proposerWallet = await provider(proposer, owners[0], "192.0.2.80");
    const approverWallet = await provider(approver, owners[1], "192.0.2.81");
    await proposer.goto(appUrl);
    await proposer.getByTestId("add-safe").click();
    await proposer.getByTestId("safe-name").fill("Handoff treasury");
    await proposer.getByTestId("chain-select").selectOption("31337");
    await proposer.getByTestId("safe-address").fill(safe);
    await proposer.getByTestId("load-safe").click();
    await proposer.getByTestId("account-overview").waitFor();
    await proposer.getByTestId("send-transaction").click();
    await proposer.getByTestId("transaction-to").fill(recipient);
    await proposer.getByTestId("transaction-value").fill("0.01");
    await proposer.getByTestId("compose-proposal").click();
    await proposer.getByTestId("transaction-review").waitFor();
    const proposalDownload = proposer.waitForEvent("download");
    await revealExactTransactionFields(proposer);
    await proposer.getByTestId("export-proposal").click();
    const proposalPath = join(directory, "handoff-proposal.json");
    await (await proposalDownload).saveAs(proposalPath);
    const proposal = parseProposal(JSON.parse(await readFile(proposalPath, "utf8")));
    bound.proposal = proposal;
    assert.equal(proposal.safe, safe);
    assert.equal(proposal.chainId, 31337);
    assert.equal(proposal.safeTxHash, await oracle(proposal));
    assert.equal(proposerWallet.methods.length, 0);

    await approver.goto(appUrl);
    await approver.getByTestId("home-view").waitFor();
    assert.equal(await approver.getByTestId("saved-safe-card").count(), 0);
    let accountReads = 0;
    approver.on("request", (request) => {
      if (
        ["/api/safe", "/api/proposal/inspect", "/api/balance"].includes(
          new URL(request.url()).pathname,
        )
      )
        accountReads++;
    });
    await approver.getByTestId("open-transaction-home").click();
    await headingFocused(approver, "Open transaction");
    assert.equal(accountReads, 0, "Opening the file view must not inspect an account");
    assert.equal(approverWallet.methods.length, 0);
    await approver.getByTestId("import-proposal-back").click();
    await approver.getByTestId("home-view").waitFor();
    await approver.getByTestId("open-transaction-home").click();
    await approver.getByTestId("proposal-file").setInputFiles(proposalPath);
    await approver.getByTestId("import-proposal").click();
    await approver.getByTestId("transaction-review").waitFor();
    assert.equal((await approver.locator(".review-safe-address").textContent())?.trim(), safe);
    assert.ok(
      (await approver.getByTestId("transaction-review").textContent())?.includes("Local Anvil"),
    );
    assert.equal(
      (await approver.getByTestId("proposal-hash").textContent())?.trim(),
      proposal.safeTxHash,
    );
    await revealExactTransactionFields(approver);
    await Promise.all(
      Object.entries(proposal.transaction).map(async ([field, value]) => {
        const item = approver.getByTestId(`review-${field}`);
        assert.equal(await item.isVisible(), true, `Handoff signed ${field} remains visible`);
        if (field === "data") assert.equal(await item.inputValue(), value);
        else
          assert.ok(
            (await item.textContent())?.trim().startsWith(String(value)),
            `Handoff raw ${field} remains exact`,
          );
      }),
    );
    assert.equal(approverWallet.methods.length, 0, "Import never connects or prompts the wallet");
    const checkRows = async (page: Page, included: Address[]) => {
      await revealCollectedApprovals(page);
      await page.getByTestId("owner-checklist").waitFor();
      assert.equal(await page.locator('[data-current-owner="true"]').count(), 3);
      await Promise.all(
        owners.map(async (owner) => {
          const row = page.locator(`[data-current-owner="true"][data-owner="${owner.address}"]`);
          assert.equal(
            (await row.getByTestId("owner-approval-status").textContent())?.trim(),
            included.includes(owner.address) ? "Approval collected" : "Not collected here",
          );
        }),
      );
    };
    await checkRows(approver, []);
    await connectWallet(proposer);
    await proposer.getByTestId("sign-proposal").click();
    await proposer.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
    await checkRows(proposer, [owners[0].address]);
    const ownDownload = proposer.waitForEvent("download");
    await proposer.getByTestId("export-signature").click();
    const ownPath = join(directory, "handoff-own-approval.json");
    await (await ownDownload).saveAs(ownPath);
    await proposer.getByTestId("approval-files").setInputFiles(ownPath);
    await proposer
      .getByTestId("approval-message")
      .filter({ hasText: "1 owner approval checked" })
      .waitFor();
    assert.equal((await proposer.getByTestId("approval-count").textContent())?.trim(), "1 / 2");

    await connectWallet(approver);
    await approver.getByTestId("sign-proposal").click();
    await approver.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
    await checkRows(approver, [owners[1].address]);
    const peerDownload = approver.waitForEvent("download");
    await approver.getByTestId("export-signature").click();
    const peerPath = join(directory, "handoff-peer-approval.json");
    await (await peerDownload).saveAs(peerPath);
    const peerInput: unknown = JSON.parse(await readFile(peerPath, "utf8"));
    assert.ok(Array.isArray(peerInput) && peerInput.length === 1);
    const peer = ownerSignatureSchema.parse(peerInput[0]);
    assert.equal(peer.owner, owners[1].address);
    assert.equal(
      getAddress(
        await recoverTypedDataAddress({ ...safeTypedData(proposal), signature: peer.signature }),
      ),
      peer.owner,
    );
    const proposerCalls = proposerWallet.methods.length;
    await proposer.getByTestId("approval-files").setInputFiles(peerPath);
    await proposer.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await checkRows(proposer, [owners[0].address, owners[1].address]);
    assert.equal(proposerWallet.methods.length, proposerCalls);
    assert.equal(await proposer.getByTestId("connected-owner").count(), 1);
    assert.equal(
      await proposer
        .locator(`[data-owner="${owners[0].address}"]`)
        .getByTestId("connected-owner")
        .count(),
      1,
    );

    const held = gate();
    const started = gate();
    const continued = gate();
    await proposer.route("**/api/proposal/inspect", async (route) => {
      started.release();
      await held.promise;
      await route.continue();
      continued.release();
    });
    try {
      await proposer.getByRole("button", { name: "Refresh account check" }).click();
      await started.promise;
      await proposer.getByTestId("owner-checklist").waitFor({ state: "detached" });
      assert.equal(await proposer.getByTestId("owner-checklist").count(), 0);
      await proposer
        .getByTestId("retained-approvals")
        .getByText(/Ownership unknown/)
        .first()
        .waitFor();
      assert.equal(await proposer.getByText("Not collected here", { exact: true }).count(), 0);
    } finally {
      held.release();
      await continued.promise;
      await proposer.unroute("**/api/proposal/inspect");
    }
    await proposer.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await checkRows(proposer, [owners[0].address, owners[1].address]);
    assert.equal(proposerWallet.methods.length, proposerCalls);

    proposerWallet.account(deployer.address);
    await emitWalletEvent(proposer, "accountsChanged", [deployer.address]);
    await requestWalletConnection(proposer, "connect-wallet");
    await proposer.getByTestId("connected-nonowner").waitFor();
    await checkRows(proposer, [owners[0].address, owners[1].address]);
    assert.equal(await proposer.getByTestId("connected-owner").count(), 0);
    assert.equal(
      proposerWallet.methods.filter((method) => method === "eth_signTypedData_v4").length,
      1,
    );
    await approver.getByTestId("account-home").click();
    await approver.getByTestId("home-view").waitFor();
    assert.equal(
      await approver.getByTestId("saved-safe-card").count(),
      0,
      "Opening a proposal must not bookmark its Safe",
    );

    // Hold one real Worker response after inspecting B. The test transport ignores
    // that request's AbortSignal so even an uncancellable late body reaches App.
    await proposer.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.82" });
    // Leave Review explicitly; selecting the current saved Safe now preserves it.
    await leaveCollectedReview(proposer, proposal, "2 / 2");
    await proposer.getByRole("button", { name: "Open Handoff treasury", exact: true }).click();
    await proposer.getByTestId("safe-nonce").waitFor();
    await openTransactionAction(proposer, "import-proposal-action");
    const otherProposal = createProposal({
      chainId: proposal.chainId,
      safe: otherSafe,
      transaction: proposal.transaction,
    });
    await proposer.getByTestId("proposal-file").setInputFiles({
      name: "other-safe.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(otherProposal)),
    });
    await proposer.getByTestId("import-proposal").click();
    await proposer.getByTestId("transaction-review").waitFor();
    assert.equal((await proposer.locator(".review-safe-address").textContent())?.trim(), otherSafe);
    const restoredReads: string[] = [];
    proposer.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/api/safe") restoredReads.push(url.searchParams.get("address") ?? "");
    });
    await proposer.evaluate(() => {
      const original = globalThis.fetch;
      Reflect.set(globalThis, "__safuHandoffOriginalFetch", original);
      Reflect.set(globalThis, "__safuHandoffResponseReady", false);
      Reflect.set(globalThis, "__safuHandoffResponseReturned", false);
      let consumed = false;
      globalThis.fetch = async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
        if (consumed || url.pathname !== "/api/proposal/inspect") return original(input, init);
        consumed = true;
        const response = await original(input, { ...init, signal: null });
        const body = await response.text();
        if (response.status !== 200 || new TextEncoder().encode(body).byteLength > 32 * 1024)
          throw new Error("Unexpected real handoff inspection response");
        Reflect.set(globalThis, "__safuHandoffResponseBody", body);
        Reflect.set(globalThis, "__safuHandoffResponseReady", true);
        await new Promise<void>((done) =>
          Reflect.set(globalThis, "__safuHandoffResponseRelease", done),
        );
        Reflect.set(globalThis, "__safuHandoffResponseReturned", true);
        return new Response(body, { status: response.status, headers: response.headers });
      };
    });
    try {
      const requestsBeforeBack = proposerWallet.methods.length;
      await proposer.getByRole("button", { name: "Refresh account check" }).click();
      await proposer.waitForFunction(
        () => Reflect.get(globalThis, "__safuHandoffResponseReady") === true,
      );
      const observed: unknown = JSON.parse(
        await proposer.evaluate(() => String(Reflect.get(globalThis, "__safuHandoffResponseBody"))),
      );
      assert.ok(record(observed));
      assert.equal(observed.safe, otherSafe);
      assert.equal(observed.contractHash, otherProposal.safeTxHash);
      await proposer.getByTestId("edit-transaction").click();
      await proposer.getByTestId("import-proposal-back").click();
      await proposer.getByTestId("safe-nonce").waitFor();
      assert.ok(
        (await proposer.getByTestId("account-overview").textContent())?.includes(safe),
        "Importer Back must restore the original Safe A, not imported Safe B",
      );
      assert.equal(
        (
          await proposer
            .getByTestId("safe-context")
            .locator(".safe-picker-desktop-name")
            .textContent()
        )?.trim(),
        "Handoff treasury",
      );
      assert.deepEqual(
        restoredReads,
        [safe],
        "Restoring another Safe's origin requires one fresh account read",
      );
      assert.equal(proposerWallet.methods.length, requestsBeforeBack);
    } finally {
      const ready = await proposer.evaluate(() => {
        const resume: unknown = Reflect.get(globalThis, "__safuHandoffResponseRelease");
        if (typeof resume === "function") resume();
        const original: unknown = Reflect.get(globalThis, "__safuHandoffOriginalFetch");
        if (typeof original !== "function") throw new Error("Missing original handoff fetch");
        Reflect.set(globalThis, "fetch", original);
        return Reflect.get(globalThis, "__safuHandoffResponseReady") === true;
      });
      if (ready)
        await proposer.waitForFunction(
          () => Reflect.get(globalThis, "__safuHandoffResponseReturned") === true,
        );
    }
    await proposer.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    assert.ok(
      (await proposer.getByTestId("account-overview").textContent())?.includes(safe),
      "Late inspection of B must not replace restored Safe A",
    );
    assert.equal(await proposer.getByTestId("transaction-review").count(), 0);
    finishOptionalReadFailures(expectedErrors);
    assert.deepEqual(errors, expectedErrors);
    console.log("Independent browser proposal/approval handoff and current-owner checklist passed");
  } finally {
    await Promise.all([proposerContext.close(), approverContext.close()]);
  }
}

async function responsiveView(page: Page, stage: string) {
  const screenshots = process.env.SAFU_APP_SCREENSHOTS;
  if (screenshots !== undefined) {
    assert.ok(isAbsolute(screenshots), "SAFU_APP_SCREENSHOTS must be an absolute scratch path");
    assert.ok(
      relative(process.cwd(), screenshots).startsWith(".."),
      "Keep screenshots outside the repository",
    );
    await mkdir(screenshots, { recursive: true });
  }
  const sizes = [
    ["desktop", 1280],
    ["tablet", 768],
    ["mobile", 390],
    ["mobile-small", 320],
  ] as const;
  await sizes.reduce(async (previous, [label, width]) => {
    await previous;
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(
      () =>
        new Promise<void>((finished) =>
          requestAnimationFrame(() => requestAnimationFrame(() => finished())),
        ),
    );
    const dimensions = await page.locator("html").evaluate((element) => ({
      viewport: element.clientWidth,
      content: element.scrollWidth,
    }));
    if (dimensions.content > dimensions.viewport) {
      console.error(
        await page.locator("body *").evaluateAll((elements) =>
          elements
            .flatMap((element) => {
              const rect = element.getBoundingClientRect();
              return rect.right > innerWidth
                ? [
                    {
                      tag: element.tagName,
                      class: element.className,
                      width: rect.width,
                      right: rect.right,
                    },
                  ]
                : [];
            })
            .slice(0, 20),
        ),
      );
      if (screenshots !== undefined)
        await page.screenshot({
          path: join(screenshots, `${stage}-${label}-overflow.png`),
          fullPage: true,
        });
    }
    assert.ok(
      dimensions.content <= dimensions.viewport,
      `Horizontal overflow at ${width}px: ${dimensions.content} > ${dimensions.viewport}`,
    );
    if (screenshots !== undefined)
      await page.screenshot({
        path: join(screenshots, `${stage}-${label}.png`),
        fullPage: true,
        animations: "disabled",
      });
  }, Promise.resolve());
  await page.setViewportSize({ width: 1280, height: 900 });
}

function serializedSigningData(proposal: SafeProposal) {
  const data = safeTypedData(proposal);
  const types: TypedData = {
    EIP712Domain: [
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ],
    ...data.types,
  };
  return serializeTypedData({
    ...data,
    types,
  });
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "safu-app-smoke-"));
  const rpcPort = await freePort();
  const rpcUrl = `http://127.0.0.1:${rpcPort}`;
  const appPort = await freePort();
  const appUrl = `http://127.0.0.1:${appPort}`;
  const anvil = start("anvil", [
    "--host",
    "127.0.0.1",
    "--port",
    String(rpcPort),
    "--chain-id",
    "31337",
    "--silent",
  ]);
  let worker: ReturnType<typeof start> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const client = createPublicClient({
      chain: foundry,
      transport: http(rpcUrl, { timeout: 2_000, retryCount: 0 }),
      cacheTime: 0,
    });
    const wallet = createWalletClient({
      account: deployer,
      chain: foundry,
      transport: http(rpcUrl, { retryCount: 0 }),
    });
    await eventually(async () => {
      anvil.healthy();
      assert.equal(await client.getChainId(), 31337);
    }, Date.now() + 10_000);

    async function deploy(path: string): Promise<Address> {
      const receipt = await client.waitForTransactionReceipt({
        hash: await wallet.deployContract({ abi: [], bytecode: await bytecode(path) }),
      });
      assert.equal(receipt.status, "success");
      assert.ok(receipt.contractAddress);
      return getAddress(receipt.contractAddress);
    }
    const singleton = await deploy("Safe.sol/Safe.json");
    const factory = await deploy("SafeProxyFactory.sol/SafeProxyFactory.json");
    const initializer = encodeFunctionData({
      abi: setupAbi,
      functionName: "setup",
      args: [
        owners.map((owner) => owner.address),
        2n,
        zeroAddress,
        "0x",
        zeroAddress,
        zeroAddress,
        0n,
        zeroAddress,
      ],
    });
    async function createSafe(salt: bigint, setupData = initializer) {
      const creation = await client.waitForTransactionReceipt({
        hash: await wallet.writeContract({
          address: factory,
          abi: factoryAbi,
          functionName: "createProxyWithNonce",
          args: [singleton, setupData, salt],
        }),
      });
      const [created] = parseEventLogs({
        abi: factoryAbi,
        logs: creation.logs,
        eventName: "ProxyCreation",
      });
      assert.ok(created);
      return getAddress(created.args.proxy);
    }
    const safe = await createSafe(0n);
    const otherSafe = await createSafe(1n);
    const handoffSafe = await createSafe(9001n);
    await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({ to: safe, value: parseEther("1") }),
    });
    const proposal = createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to: recipient,
        value: parseEther("0.01").toString(),
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: "0",
      },
    });
    const oracle = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "getTransactionHash",
      args: [...safeTransactionArgs(proposal.transaction), 0n],
    });
    assert.equal(proposal.safeTxHash, oracle);

    const rpcMap = JSON.stringify({
      "31337": {
        name: "Local Anvil",
        nativeCurrencySymbol: "ETH",
        nativeCurrencyDecimals: 18,
        rpcUrl,
      },
    });
    const workerEnvironment: NodeJS.ProcessEnv = {
      ...process.env,
      SAFU_RPC_URLS_JSON: rpcMap,
      WRANGLER_SEND_METRICS: "false",
    };
    // The smoke uses only its owned Anvil instance, including on developer hosts
    // that already have credentials in their shell environment.
    delete workerEnvironment.ALCHEMY_API_KEY;
    delete workerEnvironment.SAFE_API_KEY;
    worker = start(
      "pnpm",
      [
        "--filter",
        "@safu/service",
        "exec",
        "wrangler",
        "dev",
        "--experimental-new-config",
        "--local",
        "--inspector-port",
        "0",
        "--ip",
        "127.0.0.1",
        "--port",
        String(appPort),
        "--persist-to",
        join(directory, "worker-state"),
        "--var",
        `SAFU_RPC_URLS_JSON:${rpcMap}`,
      ],
      workerEnvironment,
    );
    const runningWorker = worker;
    await eventually(async () => {
      runningWorker.healthy();
      const response = await fetch(`${appUrl}/api/chains`, { signal: AbortSignal.timeout(2_000) });
      assert.equal(response.status, 200);
      const payload: unknown = await response.json();
      assert.ok(record(payload) && Array.isArray(payload.chains));
      assert.ok(payload.chains.some((chain: unknown) => record(chain) && chain.chainId === 31337));
    }, Date.now() + 30_000);

    browser = await chromium.launch({ headless: true });
    await savedSafePicker(browser, appUrl, safe, otherSafe);
    await proposalHandoff(browser, appUrl, handoffSafe, otherSafe, directory, (handoffProposal) =>
      client.readContract({
        address: handoffSafe,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [
          ...safeTransactionArgs(handoffProposal.transaction),
          BigInt(handoffProposal.transaction.nonce),
        ],
      }),
    );
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.10" });
    const browserErrors: string[] = [];
    const expectedBrowserErrors: string[] = [];
    observeOptionalReadFailures(page, appUrl, expectedBrowserErrors);
    const safeReads: string[] = [];
    const inspectionRequests: string[] = [];
    const functionLookups: string[] = [];
    page.on("pageerror", (error) => browserErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/safe") safeReads.push(request.url());
      if (new URL(request.url()).pathname === "/api/proposal/inspect")
        inspectionRequests.push(request.url());
      if (new URL(request.url()).pathname === "/api/function-signatures")
        functionLookups.push(request.url());
    });
    const untrustedRuntimeChecks: { hash: Hex; code: string }[] = [];
    await page.route(`${appUrl}/api/proposal/simulate`, async (route) => {
      const body = browserSimulationRequestSchema.parse(route.request().postDataJSON());
      if (body.proposal.safe !== safe) return route.continue();
      assert.ok(
        untrustedRuntimeChecks.length < 8,
        "Bounded checks of the known source-compiled fixture",
      );
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
      const bytes = await response.body();
      assert.ok(bytes.byteLength <= 4096);
      assert.equal(response.status(), 422);
      const result: unknown = JSON.parse(bytes.toString("utf8"));
      assert.ok(record(result) && record(result.error));
      assert.equal(result.error.code, "unsupported_safe_runtime");
      untrustedRuntimeChecks.push({ hash: body.proposal.safeTxHash, code: result.error.code });
      verifiedRuntimeRefusals.add(route.request());
      await route.fulfill({ response, body: bytes });
    });
    const signingRequests: string[] = [];
    const walletMethods: string[] = [];
    let walletChainId = 31337;
    let walletAccount: Address = owners[0].address;
    let rejectNextExecution = false;
    let executionGate: Promise<void> | undefined;
    let executionExpected:
      | { proposal: SafeProposal; simulation: BrowserSimulationResponse }
      | undefined;
    const submittedHashes: Hex[] = [];
    let rejectNextSignature = false;
    let accountsGate: Promise<void> | undefined;
    let signatureGate: Promise<void> | undefined;
    await page.exposeFunction("__safuSmokeWallet", async (serialized: string) => {
      const request: unknown = JSON.parse(serialized);
      assert.ok(record(request) && typeof request.method === "string");
      walletMethods.push(request.method);
      switch (request.method) {
        case "eth_accounts":
          if (accountsGate) await accountsGate;
          return JSON.stringify([walletAccount]);
        case "eth_requestAccounts":
          return JSON.stringify([walletAccount]);
        case "eth_chainId":
          return JSON.stringify(toHex(walletChainId));
        case "eth_signTypedData_v4": {
          signingRequests.push(request.method);
          assert.equal(walletChainId, 31337, "App requested a signature on the wrong wallet chain");
          assert.ok(Array.isArray(request.params));
          const [account, data] = request.params;
          assert.ok(typeof account === "string" && typeof data === "string");
          assert.equal(getAddress(account), owners[0].address);
          assert.deepEqual(
            JSON.parse(data),
            JSON.parse(serializedSigningData(proposal)),
            "Browser must request the complete canonical EIP-712 payload",
          );
          if (rejectNextSignature) {
            rejectNextSignature = false;
            return JSON.stringify({ smokeRejection: true });
          }
          if (signatureGate) await signatureGate;
          return JSON.stringify(await owners[0].signTypedData(safeTypedData(proposal)));
        }
        case "eth_sendTransaction": {
          assert.ok(
            executionExpected,
            "Only an explicitly checked local execution may request submission",
          );
          assert.equal(walletChainId, 31337);
          const expected = executionExpected;
          assert.deepEqual(
            request.params,
            [
              {
                from: deployer.address,
                to: expected.proposal.safe,
                data: expected.simulation.data,
                value: "0x0",
                gas: toHex(BigInt(expected.simulation.gas)),
                gasPrice: toHex(BigInt(expected.simulation.gasPrice)),
                chainId: "0x7a69",
                type: "0x0",
              },
            ],
            "Browser must submit the exact freshly simulated outer transaction once",
          );
          if (rejectNextExecution) {
            rejectNextExecution = false;
            return JSON.stringify({ smokeRejection: true });
          }
          if (executionGate) await executionGate;
          const accepted = await wallet.sendTransaction({
            to: expected.proposal.safe,
            data: expected.simulation.data,
            value: 0n,
            gas: BigInt(expected.simulation.gas),
            gasPrice: BigInt(expected.simulation.gasPrice),
            type: "legacy",
          });
          submittedHashes.push(accepted);
          return JSON.stringify(accepted);
        }
        default:
          throw new Error(`Unexpected wallet method: ${request.method}`);
      }
    });
    await page.addInitScript(() => {
      const listeners = new Map<string, Set<(value: unknown) => void>>();
      Reflect.set(globalThis, "ethereum", {
        async request(args: { method: string; params?: unknown[] }): Promise<unknown> {
          const bridge: unknown = Reflect.get(globalThis, "__safuSmokeWallet");
          if (typeof bridge !== "function") throw new Error("Smoke wallet bridge missing");
          if (args.method === "eth_accounts")
            Reflect.set(globalThis, "__safuSmokeAccountsWaiting", true);
          if (args.method === "eth_signTypedData_v4")
            Reflect.set(globalThis, "__safuSmokeSigningWaiting", true);
          if (args.method === "eth_sendTransaction")
            Reflect.set(globalThis, "__safuSmokeSubmissionWaiting", true);
          const reply: unknown = await bridge(JSON.stringify(args));
          if (args.method === "eth_accounts")
            Reflect.set(globalThis, "__safuSmokeAccountsReturned", true);
          if (typeof reply !== "string") throw new Error("Malformed smoke wallet reply");
          const value: unknown = JSON.parse(reply);
          if (typeof value === "object" && value !== null && "smokeRejection" in value) {
            throw Object.assign(new Error("User rejected the request"), { code: 4001 });
          }
          return value;
        },
        on(event: string, listener: (value: unknown) => void) {
          const entries = listeners.get(event) ?? new Set();
          entries.add(listener);
          listeners.set(event, entries);
        },
        removeListener(event: string, listener: (value: unknown) => void) {
          listeners.get(event)?.delete(listener);
        },
      });
      Reflect.set(globalThis, "__safuSmokeEmit", (event: string, value: unknown) => {
        for (const listener of listeners.get(event) ?? []) listener(value);
      });
    });
    async function openSavedSafe(address: Address) {
      await page.locator(`[data-testid="saved-safe-card"][data-safe-address="${address}"]`).click();
      await page.getByTestId("account-overview").waitFor({ state: "visible" });
      assert.ok((await page.getByTestId("account-overview").textContent())?.includes(address));
    }
    async function home() {
      await page.getByTestId("account-home").click();
      await page.getByTestId("home-view").waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, "/", "Home navigation updates the URL");
    }
    async function send() {
      await page.getByTestId("send-transaction").click();
      await page.getByTestId("send-view").waitFor({ state: "visible" });
      await headingFocused(page, "Send");
    }
    await page.goto(appUrl);
    await page.getByTestId("home-view").waitFor({ state: "visible" });
    const logo = page.locator("a.brand");
    assert.equal(await logo.getAttribute("href"), "/", "Logo must target the app home");
    await logo.click();
    await page.getByTestId("home-view").waitFor({ state: "visible" });
    assert.equal(new URL(page.url()).origin, appUrl, "Logo must stay on the current app origin");
    await responsiveView(page, "home");
    await page.getByTestId("add-safe").click();
    await headingFocused(page, "Import an existing Safe");
    await page.getByTestId("safe-name").fill("Treasury");
    await page.getByTestId("chain-select").selectOption("31337");
    const overlongSafe = `${safe}9`;
    await page.getByTestId("safe-address").fill(overlongSafe);
    assert.equal(
      await page.getByTestId("safe-address").inputValue(),
      overlongSafe,
      "An overlong Safe address must reach validation without browser truncation",
    );
    const readsBeforeOverlongSafe = safeReads.length;
    await page.getByTestId("load-safe").click();
    await errorVisible(page, /checksum|valid Safe address/i);
    assert.equal(safeReads.length, readsBeforeOverlongSafe, "Overlong Safe fails before RPC");
    const malformed = [...safe]
      .map((character, index) =>
        /[a-fA-F]/.test(character)
          ? `${safe.slice(0, index)}${character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase()}${safe.slice(index + 1)}`
          : safe,
      )
      .find((candidate) => !safeStateSchema.shape.safe.safeParse(candidate).success);
    assert.ok(malformed, "Fixture must contain an invalid mixed-case checksum");
    await page.getByTestId("safe-address").fill(malformed);
    const readsBeforeInvalidAddress = safeReads.length;
    await page.getByTestId("load-safe").click();
    await errorVisible(page, /checksum|valid Safe address/i);
    assert.equal(safeReads.length, readsBeforeInvalidAddress, "Bad checksum must fail before RPC");
    await page.getByTestId("safe-address").fill(safe);
    await page.getByTestId("load-safe").click();
    await page.getByTestId("account-overview").waitFor({ state: "visible" });
    await headingFocused(page, "Overview");
    assert.equal(
      (
        await page.getByTestId("safe-context").locator(".safe-picker-desktop-name").textContent()
      )?.trim(),
      "Treasury",
      "The persistent account identity remains the imported Safe",
    );
    const stateResponse = await fetch(`${appUrl}/api/safe?chainId=31337&address=${safe}`, {
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(stateResponse.status, 200);
    const snapshot: unknown = await stateResponse.json();
    assert.ok(record(snapshot));
    assert.equal(snapshot.safe, safe);
    assert.equal(snapshot.chainId, 31337);
    assert.equal(snapshot.version, "1.5.0");
    assert.equal(snapshot.nonce, "0");
    assert.equal(snapshot.threshold, 2);
    assert.deepEqual(
      snapshot.owners,
      owners.map((owner) => owner.address),
    );
    assert.ok(typeof snapshot.blockNumber === "string");

    await page.getByTestId("native-balance").filter({ hasText: "1" }).waitFor({ state: "visible" });
    assert.equal(
      (await page.getByTestId("native-balance").textContent())?.replace(/\s/g, ""),
      "1ETH",
    );
    await responsiveView(page, "overview");
    const refreshBounds = await page.getByRole("button", { name: "Refresh assets" }).boundingBox();
    assert.ok(
      refreshBounds && refreshBounds.width >= 24 && refreshBounds.height >= 24,
      "The balance refresh control retains a usable pointer target",
    );

    // Each named account-setup cohort uses its own unchanged optional-read quota.
    // Reload restores the account URL. Bookmarks also remain available from
    // Home and reopen without entering an address.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.13" });
    await page.reload();
    await page.getByTestId("account-overview").waitFor({ state: "visible" });
    assert.ok((await page.getByTestId("account-overview").textContent())?.includes(safe));
    await home();
    await page
      .getByTestId("saved-safe-card")
      .filter({ hasText: "Treasury" })
      .waitFor({ state: "visible" });
    await responsiveView(page, "saved-home");
    await openSavedSafe(safe);

    // Hold the old wallet identity and the new account load independently. A
    // stale Connect must not cancel the load, query the old Safe, or connect it.
    await finishOptionalReadWindow(page);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.14" });
    const oldAccounts = gate();
    const newLoad = gate();
    accountsGate = oldAccounts.promise;
    const readsBeforeRace = safeReads.length;
    await page.route("**/api/safe?**", async (route) => {
      await newLoad.promise;
      await route.continue();
    });
    await requestWalletConnection(page, "connect-wallet");
    await page.waitForFunction(
      () => Reflect.get(globalThis, "__safuSmokeAccountsWaiting") === true,
    );
    await page.getByTestId("add-another-safe").click();
    await page.getByTestId("safe-name").fill("Operations");
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(otherSafe);
    const newLoadStarted = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/safe",
    );
    await page.getByTestId("load-safe").click();
    await newLoadStarted;
    oldAccounts.release();
    await page.waitForFunction(
      () => Reflect.get(globalThis, "__safuSmokeAccountsReturned") === true,
    );
    newLoad.release();
    await page.getByTestId("account-overview").waitFor({ state: "visible" });
    assert.ok((await page.getByTestId("account-overview").textContent())?.includes(otherSafe));
    assert.equal(safeReads.length, readsBeforeRace + 1, "Stale Connect must not read the old Safe");
    assert.ok((await page.getByTestId("connect-wallet").textContent())?.includes("Connect wallet"));
    await page.unroute("**/api/safe?**");
    accountsGate = undefined;
    await finishOptionalReadWindow(page);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.15" });
    await home();
    await openSavedSafe(safe);
    await send();
    await responsiveView(page, "send");

    const overlongRecipient = `${recipient}9`;
    await page.getByTestId("transaction-to").fill(overlongRecipient);
    await page.getByTestId("transaction-value").fill("0.01");
    await fillCalldata(page, "0x");
    assert.equal(await page.getByTestId("transaction-to").inputValue(), overlongRecipient);
    const inspectionsBeforeInvalidSend = inspectionRequests.length;
    const walletBeforeInvalidSend = walletMethods.length;
    await page.getByTestId("compose-proposal").click();
    await page
      .getByTestId("send-review-error")
      .filter({ hasText: /recipient|checksum/i })
      .waitFor({ state: "visible" });
    assert.equal(inspectionRequests.length, inspectionsBeforeInvalidSend);
    assert.equal(walletMethods.length, walletBeforeInvalidSend);
    await page.getByTestId("transaction-to").fill(recipient);
    await ["0x123", `0x${"00".repeat(128 * 1024)}f`].reduce<Promise<void>>(
      async (previous, invalidData) => {
        await previous;
        await fillCalldata(page, invalidData);
        assert.equal(
          await page.getByTestId("transaction-data").inputValue(),
          invalidData,
          "Odd or oversized calldata must be refused whole, never truncated into valid bytes",
        );
        await page.getByTestId("compose-proposal").click();
        await page
          .getByTestId("send-review-error")
          .filter({ hasText: /calldata|transaction fields/i })
          .waitFor({ state: "visible" });
        assert.equal(inspectionRequests.length, inspectionsBeforeInvalidSend);
        assert.equal(walletMethods.length, walletBeforeInvalidSend);
      },
      Promise.resolve(),
    );
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill("0.01");
    await fillCalldata(page, "0x");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor({ state: "visible" });
    await headingFocused(page, "Review transaction");
    assert.ok(
      (await page.getByTestId("proposal-hash").textContent())?.includes(proposal.safeTxHash),
    );
    const reviewFields = [
      "to",
      "operation",
      "safeTxGas",
      "baseGas",
      "gasPrice",
      "gasToken",
      "refundReceiver",
      "nonce",
    ] as const;
    await Promise.all(
      reviewFields.map(async (field) => {
        assert.ok(
          (await page.getByTestId(`review-${field}`).textContent())?.includes(
            String(proposal.transaction[field]),
          ),
          `Review must display the signed ${field} field`,
        );
      }),
    );
    assert.ok(
      (await page.getByTestId("review-value").textContent())?.startsWith(
        proposal.transaction.value,
      ),
    );
    assert.equal(await page.getByTestId("review-data").inputValue(), proposal.transaction.data);
    await responsiveView(page, "review");
    const proposalDownload = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const proposalPath = join(directory, "proposal.json");
    await (await proposalDownload).saveAs(proposalPath);
    assert.deepEqual(parseProposal(JSON.parse(await readFile(proposalPath, "utf8"))), proposal);

    // Preserve the complete paste so local size/JSON checks, rather than an HTML
    // editing limit, decide whether it can enter the fresh-inspection boundary.
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("cancel-transaction").click();
    await openTransactionAction(page, "import-proposal-action");
    await page.getByText("Or paste transaction JSON", { exact: true }).click();
    const proposalJson = JSON.stringify(proposal);
    const jsonCap = 1024 * 1024;
    const inspectionsBeforeInvalidJson = inspectionRequests.length;
    const walletBeforeInvalidJson = walletMethods.length;
    await [jsonCap, jsonCap + 1].reduce<Promise<void>>(async (previous, size) => {
      await previous;
      const invalidJson = `${proposalJson}${" ".repeat(size - proposalJson.length - 1)}X`;
      await page.getByTestId("proposal-import").fill(invalidJson);
      assert.equal(await page.getByTestId("proposal-import").inputValue(), invalidJson);
      await page.getByTestId("import-proposal").click();
      await errorVisible(page, size === jsonCap ? /not valid JSON/i : /1 MiB or smaller/i);
      assert.equal(inspectionRequests.length, inspectionsBeforeInvalidJson);
      assert.equal(walletMethods.length, walletBeforeInvalidJson);
    }, Promise.resolve());

    // Explain exact imported bytes using real Safe hash inspection. Interpretation
    // never requests a signature or changes the portable proposal export.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.6" });
    const approvalData = encodeFunctionData({
      abi: parseAbi(["function approve(address spender, uint256 amount)"]),
      functionName: "approve",
      args: [recipient, 42n],
    });
    const transferData = encodeFunctionData({
      abi: parseAbi(["function transfer(address recipient, uint256 amount)"]),
      functionName: "transfer",
      args: [recipient, 7n],
    });
    const packedEntry = (operation: number, value: bigint, data: Hex) =>
      `${toHex(operation, { size: 1 }).slice(2)}${recipient.slice(2)}${toHex(value, { size: 32 }).slice(2)}${toHex((data.length - 2) / 2, { size: 32 }).slice(2)}${data.slice(2)}`;
    const batchData = (packed: string) =>
      encodeFunctionData({
        abi: parseAbi(["function multiSend(bytes transactions)"]),
        functionName: "multiSend",
        args: [`0x${packed}`],
      });
    const nestedBatch = batchData(packedEntry(1, 9n, "0xdeadbeef"));
    const explanationCases = [
      { name: "approval", action: "Approval call", data: approvalData, operation: 0, value: "1" },
      { name: "unknown", action: "Delegatecall", data: "0xdeadbeef", operation: 1, value: "9" },
      {
        name: "batch",
        action: "Possible batch",
        data: batchData(packedEntry(0, 0n, transferData) + packedEntry(0, 9n, nestedBatch)),
        operation: 1,
        value: "0",
      },
    ] as const;
    const walletCallsBeforeExplanation = walletMethods.length;
    await explanationCases.reduce<Promise<void>>(async (previous, fixture) => {
      await previous;
      const explainedProposal = createProposal({
        chainId: proposal.chainId,
        safe,
        transaction: {
          ...proposal.transaction,
          to: recipient,
          operation: fixture.operation,
          value: fixture.value,
          data: fixture.data,
        },
      });
      await importProposal(page, explainedProposal);
      await page.getByTestId("transaction-review").waitFor();
      assert.equal(await page.getByTestId("explanation-action").textContent(), fixture.action);
      assert.equal(
        await page.getByTestId("review-data").inputValue(),
        explainedProposal.transaction.data,
      );
      await Promise.all(
        Object.entries(explainedProposal.transaction).map(async ([field, value]) => {
          if (field !== "data")
            assert.ok(
              (await page.getByTestId(`review-${field}`).textContent())?.includes(String(value)),
            );
        }),
      );
      if (fixture.name === "approval") {
        await page.getByText("Amount or token ID", { exact: true }).waitFor();
        assert.equal(await page.getByTestId("explanation-candidate").count(), 2);
        assert.ok(
          (await page.getByTestId("transaction-explanation").textContent())?.includes(
            "ERC-20 / ERC-721",
          ),
        );
      }
      if (fixture.name === "unknown") {
        assert.ok(
          (await page.getByTestId("transaction-explanation").textContent())?.includes(
            "DELEGATECALL",
          ),
        );
        assert.equal(await page.getByTestId("explanation-candidate").count(), 0);
      }
      if (fixture.name === "batch") {
        assert.equal(await page.getByTestId("explanation-call").count(), 2);
        await page.locator('[data-call-path="1"] > summary').click();
        await page.getByText(/inner calls from the batcher's execution address/).waitFor();
        assert.equal(await page.getByTestId("explanation-call").count(), 3);
        await page.locator('[data-call-path="1.0"] > summary').click();
        const raw = page.locator('[data-call-path="1.0"] textarea');
        assert.equal(await raw.inputValue(), "0xdeadbeef");
      }
      await responsiveView(page, `explanation-${fixture.name}`);
      const download = page.waitForEvent("download");
      await revealExactTransactionFields(page);
      await page.getByTestId("export-proposal").click();
      const filename = join(directory, `explanation-${fixture.name}.json`);
      await (await download).saveAs(filename);
      assert.deepEqual(JSON.parse(await readFile(filename, "utf8")), explainedProposal);
    }, Promise.resolve());
    assert.equal(
      walletMethods.length,
      walletCallsBeforeExplanation,
      "Decoding/review/export must not request a wallet",
    );
    assert.equal(
      functionLookups.length,
      0,
      "Built-in calls, delegatecalls and batch expansion do not automatically query a selector directory",
    );
    // This additional review phase is a separate synthetic client; preserve the
    // production30/min RPC budget instead of spending a later phase's allowance.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.8" });
    // Independent browser fixture for the real collision pair. These are public
    // signature candidates, not verified ABI/dispatch evidence for recipient.
    const lookupPacket = {
      schemaVersion: "safu.function-signatures.v1",
      selector: "0xa9059cbb",
      source: "4byte.directory",
      retrievedAt: "2026-10-15T00:00:00.000Z",
      complete: false,
      signatures: [
        { signature: "workMyDirefulOwner(uint256,uint256)", sourceRecordId: "1" },
        { signature: "transfer(address,uint256)", sourceRecordId: "2" },
      ],
    };
    const heldLookup = gate();
    let lookupMode: "collision" | "held" | "unavailable" = "collision";
    let heldLookupStarted = false;
    let heldLookupReleased = false;
    await page.route("**/api/function-signatures?*", async (route) => {
      const url = new URL(route.request().url());
      assert.deepEqual([...url.searchParams], [["selector", "0xa9059cbb"]]);
      assert.equal(
        route.request().postData(),
        null,
        "No proposal, address or calldata is uploaded",
      );
      if (lookupMode === "held") {
        heldLookupStarted = true;
        await heldLookup.promise;
      }
      await route.fulfill({
        status: lookupMode === "unavailable" ? 502 : 200,
        json:
          lookupMode === "unavailable"
            ? {
                error: {
                  code: "signature_lookup_unavailable",
                  message:
                    "Function lookup is unavailable. You can still review the original transaction.",
                },
              }
            : lookupPacket,
      });
      if (lookupMode === "held") heldLookupReleased = true;
    });
    const candidateProposal = createProposal({
      chainId: proposal.chainId,
      safe,
      transaction: { ...proposal.transaction, data: transferData },
    });
    await importProposal(page, candidateProposal);
    await page.getByTestId("transaction-review").waitFor();
    assert.equal(functionLookups.length, 0);
    await revealDecodingOptions(page.getByTestId("lookup-function"));
    await page.getByTestId("lookup-function").click();
    await eventually(
      async () => assert.equal(await page.getByTestId("function-candidate").count(), 2),
      Date.now() + 5000,
    );
    await page.getByTestId("function-lookup-incomplete").waitFor();
    const summaries = await page
      .getByTestId("function-candidate")
      .locator(":scope > summary")
      .allTextContents();
    assert.deepEqual(
      summaries,
      lookupPacket.signatures.map((entry) => entry.signature),
    );
    await page.getByTestId("function-candidate").nth(0).locator(":scope > summary").click();
    await page.getByTestId("function-candidate").nth(1).locator(":scope > summary").click();
    assert.ok(
      (await page.getByTestId("function-candidate").nth(0).textContent())?.includes(
        BigInt(recipient).toString(),
      ),
    );
    assert.ok(
      (await page.getByTestId("function-candidate").nth(1).textContent())?.includes(recipient),
    );
    assert.equal(await page.getByTestId("review-data").inputValue(), transferData);
    assert.equal(
      await page.getByTestId("proposal-hash").textContent(),
      candidateProposal.safeTxHash,
    );
    const candidateDownload = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const candidateFile = join(directory, "function-candidates-proposal.json");
    await (await candidateDownload).saveAs(candidateFile);
    assert.deepEqual(JSON.parse(await readFile(candidateFile, "utf8")), candidateProposal);
    await responsiveView(page, "function-candidates");
    lookupMode = "held";
    await revealDecodingOptions(page.getByTestId("lookup-function"));
    await page.getByTestId("lookup-function").click();
    await eventually(async () => assert.equal(heldLookupStarted, true), Date.now() + 5000);
    const nextCandidate = createProposal({
      chainId: proposal.chainId,
      safe,
      transaction: {
        ...proposal.transaction,
        data: encodeFunctionData({
          abi: parseAbi(["function transfer(address,uint256)"]),
          args: [recipient, 8n],
        }),
      },
    });
    await importProposal(page, nextCandidate);
    await page.getByTestId("transaction-review").waitFor();
    heldLookup.release();
    await eventually(async () => assert.equal(heldLookupReleased, true), Date.now() + 5000);
    assert.equal(
      await page.getByTestId("function-lookup-result").count(),
      0,
      "A late lookup cannot attach to a changed proposal with the same selector",
    );
    assert.equal(
      await page.getByTestId("review-data").inputValue(),
      nextCandidate.transaction.data,
    );
    lookupMode = "unavailable";
    const lookupErrorsBefore = browserErrors.length;
    await revealDecodingOptions(page.getByTestId("lookup-function"));
    await page.getByTestId("lookup-function").click();
    await page.getByTestId("function-lookup-error").waitFor();
    assert.equal(await page.getByTestId("export-proposal").isEnabled(), true);
    await eventually(
      async () => assert.equal(browserErrors.length, lookupErrorsBefore + 1),
      Date.now() + 1000,
    );
    const lookupError = browserErrors[lookupErrorsBefore];
    assert.ok(lookupError && /Failed to load resource.*502/.test(lookupError));
    expectedBrowserErrors.push(lookupError);
    assert.equal(
      walletMethods.length,
      walletCallsBeforeExplanation,
      "Lookup success, late completion and source failure never request a wallet",
    );
    await page.unroute("**/api/function-signatures?*");
    // Separate local setup cohort from the directory refusal/rate scenarios.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.11" });

    await importProposal(page, {
      ...proposal,
      transaction: { ...proposal.transaction, value: "1" },
    });
    await errorVisible(page, /hash|valid Safu proposal/i);
    assert.equal(signingRequests.length, 0);
    await importProposal(page, proposal);
    await page.getByTestId("transaction-review").waitFor({ state: "visible" });
    await page.getByTestId("edit-transaction").click();
    assert.deepEqual(
      JSON.parse(await page.getByTestId("proposal-import").inputValue()),
      proposal,
      "Imported fields remain editable as complete proposal JSON",
    );
    await page.getByRole("button", { name: "Treasury", exact: true }).click();
    await send();
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill("0.01");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor({ state: "visible" });
    await connectWallet(page);
    walletChainId = 1;
    // Do not emit an event: signing must read the live wallet identity itself.
    await page.getByTestId("sign-proposal").click();
    await errorVisible(page, /chain|network changed/i);
    assert.equal(signingRequests.length, 0, "Wrong-chain refusal must precede wallet signing");
    walletChainId = 31337;
    await emitWalletEvent(page, "chainChanged", toHex(walletChainId));
    await connectWallet(page);
    rejectNextSignature = true;
    await page.getByTestId("sign-proposal").click();
    await errorVisible(page, /declin|reject/i);
    assert.deepEqual(
      signingRequests,
      ["eth_signTypedData_v4"],
      "Rejection must not trigger another signing request",
    );
    assert.ok(!walletMethods.includes("personal_sign") && !walletMethods.includes("eth_sign"));

    await page.getByTestId("sign-proposal").click();
    await page.getByTestId("export-signature").waitFor({ state: "visible" });
    const signatureDownload = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const signaturePath = join(directory, "signature.json");
    await (await signatureDownload).saveAs(signaturePath);
    const exportedSignatures: unknown = JSON.parse(await readFile(signaturePath, "utf8"));
    assert.ok(Array.isArray(exportedSignatures) && exportedSignatures.length === 1);
    const first = ownerSignatureSchema.parse(exportedSignatures[0]);
    assert.equal(first.owner, owners[0].address);
    assert.equal(
      getAddress(
        await recoverTypedDataAddress({ ...safeTypedData(proposal), signature: first.signature }),
      ),
      first.owner,
    );
    // Fresh validation may temporarily clear an own signature. Restoring the
    // exact still-current signature must preserve its existing download marker.
    // This added phase has its own synthetic client budget; retain the existing
    // production per-client limits and the original phase's read allowance.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "198.51.100.74" });
    await page.getByRole("button", { name: "Refresh account check" }).click();
    await revealCollectedApprovals(page);
    await page
      .getByTestId("collected-approval")
      .filter({ hasText: "Signed in this tab" })
      .waitFor();
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByTestId("safe-picker-trigger").click();
    await page
      .locator(`[data-testid="safe-picker-option"][data-safe-address="${otherSafe}"]`)
      .click();
    await page.getByTestId("account-overview").filter({ hasText: otherSafe }).waitFor();
    assert.equal(await page.getByTestId("safe-picker-confirm").count(), 0);
    // Restore genuine own-signature provenance for the existing payer/quorum
    // witnesses below, using one explicit signing request rather than imports.
    await page.setViewportSize({ width: 1280, height: 900 });
    await importProposal(page, proposal);
    await page.getByTestId("transaction-review").waitFor();
    await connectWallet(page);
    const requestsBeforeRestoringSignature = signingRequests.length;
    await page.getByTestId("sign-proposal").click();
    await revealCollectedApprovals(page);
    await page
      .getByTestId("collected-approval")
      .filter({ hasText: "Signed in this tab" })
      .waitFor();
    assert.equal(signingRequests.length, requestsBeforeRestoringSignature + 1);
    // This resumes account/signature setup after the exported-approval regression.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.12" });
    // A retained approval belongs to its signer even when a different payer connects.
    const signerLabel = `${first.owner.slice(0, 6)}…${first.owner.slice(-4)}`;
    const signaturesBeforePayerChange = signingRequests.length;
    walletAccount = deployer.address;
    await emitWalletEvent(page, "accountsChanged", [walletAccount]);
    await requestWalletConnection(page, "connect-wallet");
    await page
      .getByTestId("status-message")
      .filter({ hasText: /Wallet connected as network fee payer/i })
      .waitFor();
    await page.getByTestId("connected-nonowner").filter({ hasText: deployer.address }).waitFor();
    assert.equal(await page.getByTestId("connected-owner").count(), 0);
    assert.equal(
      await page.locator(".owner-approval .quiet-badge").textContent(),
      `Signed by ${signerLabel}`,
      "A preserved signature must name its signer, not the connected fee payer",
    );
    const verifiedSignature = page.getByTestId("timeline-verified-signature");
    await verifiedSignature
      .getByRole("heading", {
        name: `Owner signature verified for ${signerLabel}.`,
        exact: true,
      })
      .waitFor();
    assert.equal(await verifiedSignature.getByTitle(first.owner, { exact: true }).count(), 1);
    assert.equal(
      await verifiedSignature.getByTitle(deployer.address, { exact: true }).count(),
      0,
      "The verified timeline event must retain its signer, not the connected fee payer",
    );
    await responsiveView(page, "review-signed-other-wallet");
    walletAccount = owners[0].address;
    await emitWalletEvent(page, "accountsChanged", [walletAccount]);
    await connectWallet(page);
    assert.equal(signingRequests.length, signaturesBeforePayerChange);
    // Approval files are local data, not a reason to request the wallet again.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.6" });
    const peer = {
      owner: owners[1].address,
      signature: await owners[1].signTypedData(safeTypedData(proposal)),
    };
    const approvalWalletCalls = walletMethods.length;
    const peerFile = {
      name: "peer-approval.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify([peer])),
    };
    async function approvalCount(expected: string) {
      await page.getByTestId("approval-count").filter({ hasText: expected }).waitFor();
    }
    await approvalCount("1 / 2");
    await page.getByTestId("approval-files").setInputFiles(peerFile);
    await approvalCount("2 / 2");
    assert.equal(await page.getByTestId("collected-approval").count(), 2);
    await page.getByTestId("approval-files").setInputFiles([peerFile, peerFile]);
    await page
      .getByTestId("approval-message")
      .filter({ hasText: "1 owner approval checked" })
      .waitFor();
    await approvalCount("2 / 2");
    const otherProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "2" },
    });
    const wrongPeer = {
      owner: peer.owner,
      signature: await owners[1].signTypedData(safeTypedData(otherProposal)),
    };
    await page.getByTestId("approval-files").setInputFiles({
      ...peerFile,
      buffer: Buffer.from(JSON.stringify([wrongPeer])),
    });
    await page
      .getByTestId("approval-error")
      .filter({ hasText: /wrong-proposal/ })
      .waitFor();
    await approvalCount("2 / 2");
    // Refreshing the same canonical transaction must preserve the verified own
    // signature and peer collection while taking a new pinned account snapshot.
    await page.getByRole("button", { name: "Refresh account check" }).click();
    await approvalCount("2 / 2");
    assert.equal(await page.getByTestId("collected-approval").count(), 2);

    // A slow local file read must not resurrect an approval removed meanwhile.
    await page.evaluate(() => {
      const original = File.prototype.text;
      Reflect.set(globalThis, "__safuOriginalFileText", original);
      File.prototype.text = async function () {
        const text = await original.call(this);
        if (this.name === "held-approval.json") {
          await new Promise<void>((finished) => {
            Reflect.set(globalThis, "__safuReleaseFile", finished);
            Reflect.set(globalThis, "__safuFileWaiting", true);
          });
        }
        return text;
      };
    });
    async function holdApprovalFile() {
      await page.evaluate(() => Reflect.set(globalThis, "__safuFileWaiting", false));
      await page.getByTestId("approval-files").setInputFiles({
        ...peerFile,
        name: "held-approval.json",
      });
      await page.waitForFunction(() => Reflect.get(globalThis, "__safuFileWaiting") === true);
    }
    async function releaseApprovalFile() {
      await page.evaluate(() => {
        const release: unknown = Reflect.get(globalThis, "__safuReleaseFile");
        if (typeof release !== "function") throw new Error("Missing held approval read");
        release();
      });
    }
    await holdApprovalFile();
    await page.getByTestId("remove-approval").click();
    await releaseApprovalFile();
    await page
      .getByTestId("approval-message")
      .filter({ hasText: "pending file action was stopped" })
      .waitFor();
    await approvalCount("1 / 2");
    assert.equal(await page.getByTestId("collected-approval").count(), 1);
    await page.getByTestId("approval-files").setInputFiles(peerFile);
    await approvalCount("2 / 2");
    const collectionDownload = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const collectionPath = join(directory, "collected-approvals.json");
    await (await collectionDownload).saveAs(collectionPath);
    const collectionInput: unknown = JSON.parse(await readFile(collectionPath, "utf8"));
    assert.ok(Array.isArray(collectionInput) && collectionInput.length === 2);
    const collectedApprovals = collectionInput.map((entry: unknown) =>
      ownerSignatureSchema.parse(entry),
    );
    assert.deepEqual(
      collectedApprovals.map((entry) => entry.owner),
      [first.owner, peer.owner].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
    );
    assert.equal(
      walletMethods.length,
      approvalWalletCalls,
      "Import/refresh/remove/export never request the wallet",
    );
    const methodsBeforeAutomaticCheck = walletMethods.length;
    await responsiveView(page, "approval");
    await eventually(
      async () =>
        assert.ok(untrustedRuntimeChecks.some((entry) => entry.hash === proposal.safeTxHash)),
      Date.now() + 5000,
    );
    await page.getByTestId("execution-error").waitFor();
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    assert.equal(await page.getByTestId("export-proposal").isEnabled(), true);
    assert.ok(
      walletMethods
        .slice(methodsBeforeAutomaticCheck)
        .every((method) => ["eth_accounts", "eth_chainId"].includes(method)),
      "Automatic execution preparation only reads wallet identity; it never requests permission, signs or sends",
    );

    // Leaving while a file is pending must discard its result, even if another
    // proposal view is mounted before that old file read completes.
    await holdApprovalFile();
    await page.getByTestId("account-home").click();
    await importProposal(page, otherProposal);
    await approvalCount("0 / 2");
    await releaseApprovalFile();
    assert.equal(await page.getByTestId("collected-approval").count(), 0);
    assert.equal(await page.getByTestId("export-signature").isDisabled(), true);
    await page.evaluate(() => {
      const original: unknown = Reflect.get(globalThis, "__safuOriginalFileText");
      if (typeof original !== "function") throw new Error("Missing original File.text");
      Reflect.set(File.prototype, "text", original);
    });
    // Restore the original composed draft to cover its existing edit flow.
    await page.getByTestId("account-home").click();
    await openSavedSafe(safe);
    await send();
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill("0.01");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor();

    // Returning to edit preserves the draft while removing the previous approval.
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("send-view").waitFor({ state: "visible" });
    assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "0.01");
    assert.equal(await page.getByTestId("export-signature").count(), 0);
    await page.getByTestId("transaction-value").fill("0.02");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor({ state: "visible" });
    assert.notEqual(await page.getByTestId("proposal-hash").textContent(), proposal.safeTxHash);
    assert.equal(await page.getByTestId("export-signature").isDisabled(), true);
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("transaction-value").fill("0.01");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor({ state: "visible" });
    await connectWallet(page);

    // The next lifecycle phase is a second synthetic local client. Keep the
    // production per-client request budget intact rather than raising it for tests.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.2" });

    // Resolve a valid wallet signature only after opening a different Safe.
    // The old result must never become an approval for the new account or view.
    const oldSignature = gate();
    signatureGate = oldSignature.promise;
    await page.evaluate(() => Reflect.set(globalThis, "__safuSmokeSigningWaiting", false));
    await page.getByTestId("sign-proposal").click();
    await page.waitForFunction(() => Reflect.get(globalThis, "__safuSmokeSigningWaiting") === true);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByTestId("safe-picker-trigger").click();
    await page
      .locator(`[data-testid="safe-picker-option"][data-safe-address="${otherSafe}"]`)
      .click();
    await page.getByTestId("account-overview").filter({ hasText: otherSafe }).waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
    oldSignature.release();
    await page.getByTestId("connect-wallet").click({ trial: true });
    assert.ok((await page.getByTestId("account-overview").textContent())?.includes(otherSafe));
    assert.equal(await page.getByTestId("export-signature").count(), 0);
    signatureGate = undefined;
    await home();
    await openSavedSafe(safe);
    await send();
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill("0.01");
    await fillCalldata(page, "0x");
    await page.getByTestId("compose-proposal").click();
    await page.getByTestId("transaction-review").waitFor({ state: "visible" });
    await connectWallet(page);
    const packed = await validateAndPackSignatures(
      proposal,
      collectedApprovals,
      owners.map((owner) => owner.address),
      2,
    );
    const recipientBefore = await client.getBalance({ address: recipient });
    const receipt = await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({
        to: safe,
        data: encodeExecuteTransaction(proposal, packed),
      }),
    });
    assert.equal(receipt.status, "success");
    const events = parseEventLogs({
      abi: safeAbi,
      logs: receipt.logs.filter((log) => getAddress(log.address) === safe),
    });
    assert.ok(
      events.some(
        (event) =>
          event.eventName === "ExecutionSuccess" && event.args.txHash === proposal.safeTxHash,
      ),
    );
    assert.equal(
      await client.getBalance({ address: recipient }),
      recipientBefore + BigInt(proposal.transaction.value),
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    const signatureCount = signingRequests.length;
    // The displayed proposal was fresh before external execution. Signing must
    // reread the nonce and refuse it without needing an import or manual refresh.
    await page.getByTestId("sign-proposal").click();
    await errorVisible(page, /nonce|stale/i);
    assert.equal(
      signingRequests.length,
      signatureCount,
      "Stale nonce must be refused before another signing request",
    );
    // Freshness and authority claims remain tied to an explicit account snapshot.
    await page.getByRole("button", { name: "Refresh account check" }).click();
    await page.getByTestId("approval-stale").waitFor();
    assert.equal(await page.getByTestId("approval-count").textContent(), "0 / 2");
    assert.equal(await page.locator('[data-current-owner="true"]').count(), 3);
    assert.equal(
      await page
        .getByTestId("owner-approval-status")
        .filter({ hasText: "Not collected here" })
        .count(),
      3,
    );
    assert.equal(await page.getByTestId("export-signature").isDisabled(), true);
    // Use a real authorized owner change, not a mocked membership response.
    // Older signatures stay inspectable but removed owners no longer count/export.
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.7" });
    await page.getByTestId("approval-files").setInputFiles({
      ...peerFile,
      buffer: Buffer.from(JSON.stringify(collectedApprovals)),
    });
    await approvalCount("2 / 2");
    const removeOwner = createProposal({
      chainId: proposal.chainId,
      safe,
      transaction: {
        ...proposal.transaction,
        to: safe,
        value: "0",
        data: encodeFunctionData({
          abi: parseAbi([
            "function removeOwner(address prevOwner,address owner,uint256 threshold)",
          ]),
          functionName: "removeOwner",
          args: [owners[0].address, owners[1].address, 2n],
        }),
        nonce: "1",
      },
    });
    const removalSignatures = await Promise.all(
      owners.slice(0, 2).map(async (owner) => ({
        owner: owner.address,
        signature: await owner.signTypedData(safeTypedData(removeOwner)),
      })),
    );
    const removalPacked = await validateAndPackSignatures(
      removeOwner,
      removalSignatures,
      owners.map((owner) => owner.address),
      2,
    );
    const removalReceipt = await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({
        to: safe,
        data: encodeExecuteTransaction(removeOwner, removalPacked),
      }),
    });
    assert.equal(removalReceipt.status, "success");
    assert.deepEqual(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
      [owners[0].address, owners[2].address],
    );
    await page.getByRole("button", { name: "Refresh account check" }).click();
    await approvalCount("1 / 2");
    await page
      .getByText("Imported approval · Not a current owner; excluded", { exact: true })
      .waitFor();
    assert.equal(await page.getByTestId("collected-approval").count(), 2);
    assert.equal(await page.locator('[data-current-owner="true"]').count(), 2);
    assert.equal(
      await page.locator(`[data-current-owner="true"][data-owner="${owners[1].address}"]`).count(),
      0,
    );
    await page
      .getByTestId("retained-approvals")
      .locator(`[data-owner="${owners[1].address}"]`)
      .getByText("Imported approval · Not a current owner; excluded", { exact: true })
      .waitFor();
    await page.getByTestId("approval-stale").waitFor();
    const remainingDownload = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const remainingPath = join(directory, "remaining-owner-approval.json");
    await (await remainingDownload).saveAs(remainingPath);
    assert.deepEqual(JSON.parse(await readFile(remainingPath, "utf8")), [first]);
    await page.getByTestId("approval-files").setInputFiles(peerFile);
    await page.getByTestId("approval-error").filter({ hasText: "non-owner" }).waitFor();
    await approvalCount("1 / 2");
    assert.equal(
      signingRequests.length,
      signatureCount,
      "File actions and owner refresh never prompt the browser wallet",
    );
    // Bookmark management must work even when the account's RPC is unavailable.
    // Use another document so its deliberate network error stays separate from
    // the successful main workflow's console-error assertion.
    const unavailablePage = await context.newPage();
    await unavailablePage.route("**/api/safe?**", (route) => route.abort("failed"));
    await unavailablePage.goto(appUrl);
    await unavailablePage
      .locator(`[data-testid="saved-safe-card"][data-safe-address="${otherSafe}"]`)
      .click();
    await unavailablePage
      .getByTestId("app-error")
      .filter({ hasText: /reach|connection/i })
      .waitFor({ state: "visible" });
    await unavailablePage.getByTestId("remove-saved-safe").click();
    await unavailablePage.getByTestId("home-view").waitFor({ state: "visible" });
    assert.equal(new URL(unavailablePage.url()).pathname, "/");
    assert.equal(
      await unavailablePage
        .locator(`[data-testid="saved-safe-card"][data-safe-address="${otherSafe}"]`)
        .count(),
      0,
      "An unavailable account bookmark can be removed locally",
    );
    await unavailablePage.reload();
    await unavailablePage.getByTestId("home-view").waitFor({ state: "visible" });
    assert.equal(
      await unavailablePage.getByTestId("saved-safe-card").count(),
      1,
      "Bookmark removal persists independently of RPC availability",
    );
    await unavailablePage.close();
    // Simulate delayed cross-tab storage-event delivery: the second document
    // deliberately keeps its old list, so its add must read fresh persisted data.
    // Exporting current-owner approvals did not export the retained former owner.
    await leaveCollectedReview(page, proposal, "1 / 2");
    const bookmarkTab = await context.newPage();
    await bookmarkTab.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.3" });
    await bookmarkTab.addInitScript(() => {
      window.addEventListener("storage", (event) => event.stopImmediatePropagation(), {
        capture: true,
      });
    });
    await bookmarkTab.goto(appUrl);
    await bookmarkTab.getByTestId("saved-safe-card").waitFor({ state: "visible" });
    async function addBookmark(
      target: Page,
      name: string,
      address: Address,
      departingReview?: SafeProposal,
    ) {
      if (departingReview)
        await leaveCollectedReview(target, departingReview, "2 / 2", "add-another-safe");
      else await target.getByTestId("add-another-safe").click();
      await target.getByTestId("safe-name").fill(name);
      await target.getByTestId("safe-address").fill(address);
      await target.getByTestId("load-safe").click();
      await target.getByTestId("account-overview").waitFor({ state: "visible" });
    }
    await addBookmark(page, "Operations", otherSafe);
    assert.equal(
      await bookmarkTab.getByTestId("saved-safe-card").count(),
      1,
      "The second document intentionally has a stale bookmark snapshot",
    );
    const thirdSafe = await createSafe(2n);
    const readsBeforeStorageUpdate = safeReads.length;
    await addBookmark(bookmarkTab, "Reserves", thirdSafe);
    await page
      .getByRole("button", { name: "Open Reserves", exact: true })
      .waitFor({ state: "visible" });
    assert.equal(
      safeReads.length,
      readsBeforeStorageUpdate,
      "Storage updates must not reload or authorize the active Safe",
    );
    assert.ok(
      (await page.getByTestId("account-overview").textContent())?.includes(otherSafe),
      "Cross-tab bookmarks must not change the loaded account",
    );
    // A rename in the stale document must preserve a newer rename in the other.
    await openAccountSection(page, "settings");
    await page.getByRole("button", { name: "Rename Safe", exact: true }).click();
    await page.locator("#rename-safe").fill("Operations renamed");
    await page.getByRole("button", { name: "Save name", exact: true }).click();
    await openAccountSection(bookmarkTab, "settings");
    await bookmarkTab.getByRole("button", { name: "Rename Safe", exact: true }).click();
    await bookmarkTab.locator("#rename-safe").fill("Reserves renamed");
    await bookmarkTab.getByRole("button", { name: "Save name", exact: true }).click();
    await page
      .getByRole("button", { name: "Open Reserves renamed", exact: true })
      .waitFor({ state: "visible" });
    await home();
    assert.equal(
      await page.getByTestId("saved-safe-card").count(),
      3,
      "A stale tab's add and rename preserve every bookmark",
    );
    await page
      .getByTestId("saved-safe-card")
      .filter({ hasText: "Operations renamed" })
      .waitFor({ state: "visible" });
    await page.reload();
    await page
      .getByTestId("saved-safe-card")
      .filter({ hasText: "Reserves renamed" })
      .waitFor({ state: "visible" });
    assert.equal(
      await page.getByTestId("saved-safe-card").count(),
      3,
      "Cross-tab additions and names persist after reload",
    );
    // Removing in the other document propagates without resetting a loaded Safe.
    await openAccountSection(bookmarkTab, "settings");
    await bookmarkTab.getByText("Advanced actions", { exact: true }).click();
    await bookmarkTab.getByTestId("remove-saved-safe").click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="saved-safe-card"]').length === 2,
    );
    await bookmarkTab.close();

    // Some browsers permit reads but reject writes. Keep unsaved bookmarks usable
    // in this document rather than dropping them on the next local mutation.
    const sessionTab = await context.newPage();
    await sessionTab.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.4" });
    await sessionTab.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
      };
    });
    await sessionTab.goto(appUrl);
    await sessionTab
      .getByTestId("saved-safe-card")
      .filter({ hasText: "Treasury" })
      .waitFor({ state: "visible" });
    await addBookmark(sessionTab, "Session reserves", thirdSafe);
    await sessionTab.getByText(/could not be saved in this browser/i).waitFor({ state: "visible" });
    await openAccountSection(sessionTab, "settings");
    await sessionTab.getByRole("button", { name: "Rename Safe", exact: true }).click();
    await sessionTab.locator("#rename-safe").fill("Session renamed");
    await sessionTab.getByRole("button", { name: "Save name", exact: true }).click();
    await sessionTab.getByTestId("account-home").click();
    await sessionTab
      .getByTestId("saved-safe-card")
      .filter({ hasText: "Session renamed" })
      .waitFor({ state: "visible" });
    assert.equal(
      await sessionTab.getByTestId("saved-safe-card").count(),
      3,
      "Failed persistence retains session bookmarks across another mutation",
    );
    await sessionTab.close();
    // Only the optional index is mocked. Ownership checks still use the actual
    // Worker and independently deployed Safe contracts on the owned local chain.
    const foreignSafe = await createSafe(
      3n,
      encodeFunctionData({
        abi: setupAbi,
        functionName: "setup",
        args: [
          [deployer.address],
          1n,
          zeroAddress,
          "0x",
          zeroAddress,
          zeroAddress,
          0n,
          zeroAddress,
        ],
      }),
    );
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.5" });
    const placeholders = Array.from({ length: 18 }, (_, index) =>
      getAddress(toHex(index + 1000, { size: 20 })),
    );
    let sourceMode: "normal" | "unavailable" | "hold" = "normal";
    let heldDiscovery: ReturnType<typeof gate> | undefined;
    let sourceRequested = false;
    let sourceReturned = false;
    const discoveryPages: number[] = [];
    await page.route("**/api/discovery/chains", (route) =>
      route.fulfill({ json: { chainIds: [31337] } }),
    );
    await page.route("**/api/discovery?**", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      assert.equal(query.get("owner"), owners[0].address);
      const offset = Number(query.get("offset"));
      discoveryPages.push(offset);
      sourceRequested = true;
      if (heldDiscovery) await heldDiscovery.promise;
      await route.fulfill({
        json: {
          owner: owners[0].address,
          chainId: 31337,
          status: sourceMode === "unavailable" ? "unavailable" : "ok",
          safes:
            sourceMode === "unavailable"
              ? []
              : offset === 0
                ? [safe, otherSafe, ...placeholders]
                : [foreignSafe],
          nextOffset: sourceMode === "unavailable" || offset !== 0 ? null : 20,
        },
      });
      sourceReturned = true;
    });
    async function clearImports() {
      // Discovery and Manage have their own URLs; reload preserves those routes.
      // Enter Home before this deliberately Home-only storage reset.
      await home();
      await page.evaluate(() => localStorage.removeItem("safu.saved-safes.v1"));
      await page.reload();
      await page.getByTestId("home-view").waitFor({ state: "visible" });
    }
    const discoveryRow = (address: Address) =>
      page.locator(`[data-testid="discovery-row"][data-safe-id="31337:${address}"]`);
    const signaturesBeforeDiscovery = signingRequests.length;
    await clearImports();
    await requestWalletConnection(page, "discover-wallet");
    await discoveryRow(safe).waitFor({ state: "visible" });
    assert.equal(
      await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
      null,
      "Connecting/discovery must not automatically save accounts",
    );
    await responsiveView(page, "discovery");
    await page.getByRole("button", { name: "Load more on Local Anvil" }).click();
    await discoveryRow(foreignSafe).waitFor({ state: "visible" });
    assert.deepEqual(
      discoveryPages,
      [0, 20],
      "Discovery pagination uses the requested bounded offset",
    );
    await discoveryRow(safe).getByRole("textbox").fill("Discovered treasury");
    await discoveryRow(otherSafe).getByRole("textbox").fill("Discovered operations");
    await discoveryRow(safe).getByRole("checkbox").check();
    await discoveryRow(otherSafe).getByRole("checkbox").check();
    await discoveryRow(foreignSafe).getByRole("checkbox").check();
    await page.getByTestId("import-selected").click();
    await page
      .getByTestId("discovery-error")
      .filter({ hasText: /no longer an owner/i })
      .waitFor();
    const importedBookmarks: unknown = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("safu.saved-safes.v1") ?? "null"),
    );
    assert.ok(record(importedBookmarks) && Array.isArray(importedBookmarks.safes));
    assert.equal(
      importedBookmarks.safes.length,
      2,
      "Only selected accounts with real current membership are imported",
    );
    assert.equal(JSON.stringify(importedBookmarks).includes(foreignSafe), false);
    await discoveryRow(safe).getByText("Saved in this browser", { exact: true }).waitFor();
    await discoveryRow(safe).getByRole("textbox").fill("Discovery treasury renamed");
    await discoveryRow(safe).getByRole("button", { name: "Save name" }).click();
    await home();
    await page
      .getByTestId("saved-safe-card")
      .filter({ hasText: "Discovery treasury renamed" })
      .waitFor();
    const readsBeforeManaging = safeReads.length;
    await page.getByTestId("manage-safes").click();
    await page.getByTestId("manage-safes-view").waitFor();
    const managed = page.locator(`[data-testid="manage-safe-row"][data-safe-address="${safe}"]`);
    const managedActions = managed.getByTestId("managed-safe-actions");
    await managedActions.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await managed.locator(".managed-safe-meta > code").innerText(), safe);
    await managed.getByTestId("edit-safe-name").click();
    await managed.getByTestId("managed-safe-name").fill("Managed treasury");
    await managed.getByTestId("managed-safe-name").press("Enter");
    await managed.getByRole("heading", { name: "Managed treasury" }).waitFor();
    const managedRemoval = page.locator(
      `[data-testid="manage-safe-row"][data-safe-address="${otherSafe}"]`,
    );
    await managedRemoval.getByTestId("managed-safe-actions").locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await managedRemoval.locator(".managed-safe-meta > code").innerText(), otherSafe);
    await managedRemoval.getByTestId("remove-managed-safe").click();
    assert.equal(await page.getByTestId("manage-safe-row").count(), 1);
    assert.equal(
      safeReads.length,
      readsBeforeManaging,
      "Local list management must not require account RPC",
    );

    sourceMode = "unavailable";
    await clearImports();
    await requestWalletConnection(page, "discover-wallet");
    await page
      .getByTestId("discovery-partial")
      .filter({ hasText: /incomplete/i })
      .waitFor();
    await page
      .getByTestId("discovery-progress")
      .filter({ hasText: "Checked 0 of 1 networks" })
      .waitFor();
    await page.getByText(/could not check any networks/i).waitFor();
    assert.equal(
      await page.getByText(/No Safes found on the networks checked/).count(),
      0,
      "An unavailable source is not an ordinary empty result",
    );
    sourceMode = "hold";
    heldDiscovery = gate();
    sourceRequested = false;
    sourceReturned = false;
    await home();
    await requestWalletConnection(page, "discover-wallet");
    await eventually(async () => assert.equal(sourceRequested, true), Date.now() + 5000);
    await emitWalletEvent(page, "accountsChanged", [owners[1].address]);
    await page.getByTestId("discovery-view").waitFor({ state: "detached" });
    heldDiscovery.release();
    await eventually(async () => assert.equal(sourceReturned, true), Date.now() + 5000);
    assert.equal(
      await page.getByTestId("discovery-row").count(),
      0,
      "A late index response cannot repopulate a changed wallet",
    );
    heldDiscovery = undefined;

    sourceMode = "normal";
    await home();
    await requestWalletConnection(page, "discover-wallet");
    await discoveryRow(safe).waitFor();
    await discoveryRow(safe).getByRole("checkbox").check();
    const oldImport = gate();
    let verificationStarted = false;
    let verificationReleased = false;
    await page.route("**/api/import/verify", async (route) => {
      verificationStarted = true;
      await oldImport.promise;
      await route.continue();
      verificationReleased = true;
    });
    await page.getByTestId("import-selected").click();
    await eventually(async () => assert.equal(verificationStarted, true), Date.now() + 5000);
    await home();
    oldImport.release();
    await eventually(async () => assert.equal(verificationReleased, true), Date.now() + 5000);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
      null,
      "Navigating away discards a held import verification result",
    );
    assert.equal(
      signingRequests.length,
      signaturesBeforeDiscovery,
      "Discovery, import verification and alias management must not request signatures",
    );
    await page.unroute("**/api/import/verify");
    // Retry behavior uses synthetic candidate sources and network metadata only.
    // The real Worker/Anvil ownership checks above remain untouched.
    await page.unroute("**/api/discovery/chains");
    await page.unroute("**/api/discovery?**");
    const retryChainIds = [31337, 31338, 31339];
    const retryRequests: number[] = [];
    let retryMode: "transient" | "persistent" | "normal" = "transient";
    await page.route("**/api/chains", (route) =>
      route.fulfill({
        json: {
          chains: retryChainIds.map((chainId) => ({
            chainId,
            name: `Discovery fixture ${chainId}`,
            nativeCurrencySymbol: "ETH",
            nativeCurrencyDecimals: 18,
          })),
        },
      }),
    );
    await page.route("**/api/discovery/chains", (route) =>
      route.fulfill({ json: { chainIds: retryChainIds } }),
    );
    await page.route("**/api/discovery?**", async (route) => {
      const query = new URL(route.request().url()).searchParams;
      assert.equal(query.get("owner"), owners[0].address);
      assert.equal(query.get("offset"), "0");
      const chainId = Number(query.get("chainId"));
      assert.ok(retryChainIds.includes(chainId), "Retry stays within configured networks");
      retryRequests.push(chainId);
      const attempts = retryRequests.filter((requested) => requested === chainId).length;
      const limited =
        chainId === 31338 &&
        (retryMode === "persistent" || (retryMode === "transient" && attempts <= 2));
      await route.fulfill({
        json: {
          owner: owners[0].address,
          chainId,
          status: limited ? "rate_limited" : "ok",
          safes: limited ? [] : [safe],
          nextOffset: null,
        },
      });
    });
    async function beginRetrySearch(mode: typeof retryMode) {
      retryMode = mode;
      retryRequests.length = 0;
      await clearImports();
      await requestWalletConnection(page, "discover-wallet");
      await page.getByTestId("discovery-view").waitFor();
    }
    await beginRetrySearch("transient");
    await page
      .getByTestId("discovery-progress")
      .filter({ hasText: "Checked 3 of 3 networks" })
      .waitFor();
    assert.deepEqual(
      retryRequests,
      [31337, 31338, 31338, 31338, 31339],
      "Two transient limits retry the same network and do not skip the next one",
    );
    assert.equal(await page.getByTestId("discovery-row").count(), 3);

    await beginRetrySearch("persistent");
    await page
      .getByTestId("discovery-progress")
      .filter({ hasText: "Checked 1 of 3 networks" })
      .waitFor();
    await page
      .getByTestId("discovery-partial")
      .filter({ hasText: "2 networks remain unchecked" })
      .waitFor();
    assert.deepEqual(
      retryRequests,
      [31337, 31338, 31338, 31338],
      "A persistent limit stops after at most two automatic retries",
    );
    const retainedRow = page.locator(`[data-testid="discovery-row"][data-safe-id="31337:${safe}"]`);
    await retainedRow.getByRole("textbox").fill("Keep this discovery alias");
    retryMode = "normal";
    await page.getByTestId("discovery-retry").click();
    await page
      .getByTestId("discovery-progress")
      .filter({ hasText: "Checked 3 of 3 networks" })
      .waitFor();
    assert.deepEqual(
      retryRequests,
      [31337, 31338, 31338, 31338, 31338, 31339],
      "Manual resume retries failed/unvisited networks without refetching successful ones",
    );
    assert.equal(
      await page.getByTestId("discovery-row").count(),
      3,
      "Resume does not duplicate candidate rows",
    );
    assert.equal(await retainedRow.getByRole("textbox").inputValue(), "Keep this discovery alias");
    assert.equal(await page.getByTestId("discovery-partial").count(), 0);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
      null,
      "Retry and resume never automatically save candidate accounts",
    );

    await beginRetrySearch("persistent");
    await page.getByText("Network coverage and discovery", { exact: true }).click();
    await page.getByText("Discovery limit reached", { exact: true }).waitFor();
    assert.deepEqual(retryRequests, [31337, 31338]);
    await home();
    await delay(2000);
    assert.deepEqual(
      retryRequests,
      [31337, 31338],
      "Home during retry backoff stops queued discovery requests",
    );
    assert.equal(await page.getByTestId("discovery-view").count(), 0);

    await beginRetrySearch("persistent");
    await page.getByText("Network coverage and discovery", { exact: true }).click();
    await page.getByText("Discovery limit reached", { exact: true }).waitFor();
    assert.deepEqual(retryRequests, [31337, 31338]);
    await emitWalletEvent(page, "accountsChanged", [owners[1].address]);
    await page.getByTestId("discovery-view").waitFor({ state: "detached" });
    await delay(2000);
    assert.deepEqual(
      retryRequests,
      [31337, 31338],
      "Wallet changes during retry backoff stop queued discovery requests",
    );
    assert.equal(await page.getByTestId("discovery-row").count(), 0);
    assert.equal(
      signingRequests.length,
      signaturesBeforeDiscovery,
      "Discovery retries and resume never request signatures",
    );
    // Genuine browser submission uses pristine official runtime metadata. Keep
    // the source-compiled semantic fixtures above unchanged and outside the
    // production runtime allowlist.
    await page.unroute("**/api/chains");
    await page.unroute("**/api/discovery/chains");
    await page.unroute("**/api/discovery?**");
    const signaturesBeforeExecution = signingRequests.length;
    walletAccount = deployer.address; // A nonowner payer submits the owner quorum.
    await emitWalletEvent(page, "accountsChanged", [walletAccount]);
    await home();
    await page.reload();
    await page.getByTestId("home-view").waitFor();
    const officialProxy = await officialArtifact("SafeProxy");
    async function officialSafe(variant: "Safe" | "SafeL2") {
      const artifact = await officialArtifact(variant);
      const implementation = await client.waitForTransactionReceipt({
        hash: await wallet.deployContract({ abi: [], bytecode: artifact.bytecode }),
      });
      assert.equal(implementation.status, "success");
      assert.ok(implementation.contractAddress);
      const deployed = await client.waitForTransactionReceipt({
        hash: await wallet.deployContract({
          abi: parseAbi(["constructor(address singleton)"]),
          bytecode: officialProxy.bytecode,
          args: [implementation.contractAddress],
        }),
      });
      assert.equal(deployed.status, "success");
      assert.ok(deployed.contractAddress);
      const address = getAddress(deployed.contractAddress);
      const setup = await client.waitForTransactionReceipt({
        hash: await wallet.writeContract({
          address,
          abi: setupAbi,
          functionName: "setup",
          args: [
            owners.map((owner) => owner.address),
            2n,
            zeroAddress,
            "0x",
            zeroAddress,
            zeroAddress,
            0n,
            zeroAddress,
          ],
        }),
      });
      assert.equal(setup.status, "success");
      await client.waitForTransactionReceipt({
        hash: await wallet.sendTransaction({ to: address, value: parseEther("1") }),
      });
      const proxyRuntime = await client.getCode({ address });
      const singletonRuntime = await client.getCode({ address: implementation.contractAddress });
      assert.ok(proxyRuntime && singletonRuntime);
      assert.equal(keccak256(proxyRuntime), keccak256(officialProxy.runtime));
      assert.equal(keccak256(singletonRuntime), keccak256(artifact.runtime));
      return {
        address,
        implementation: getAddress(implementation.contractAddress),
        variant,
        artifact,
      };
    }
    const officialBase = await officialSafe("Safe");
    const officialL2 = await officialSafe("SafeL2");
    async function executionReview(
      fixture: typeof officialBase,
      name: string,
      ip: string,
      departingReview?: SafeProposal,
    ) {
      await page.setExtraHTTPHeaders({ "CF-Connecting-IP": ip });
      await addBookmark(page, name, fixture.address, departingReview);
      await send();
      await page.getByTestId("transaction-to").fill(recipient);
      await page.getByTestId("transaction-value").fill("0.002");
      await fillCalldata(page, "0x");
      await page.getByTestId("compose-proposal").click();
      await page.getByTestId("transaction-review").waitFor();
      const current = createProposal({
        chainId: 31337,
        safe: fixture.address,
        transaction: { ...proposal.transaction, value: parseEther("0.002").toString() },
      });
      assert.ok(
        (await page.getByTestId("proposal-hash").textContent())?.includes(current.safeTxHash),
      );
      const beforeDraft = {
        nonce: await client.readContract({
          address: fixture.address,
          abi: safeAbi,
          functionName: "nonce",
        }),
        threshold: await client.readContract({
          address: fixture.address,
          abi: safeAbi,
          functionName: "getThreshold",
        }),
        balance: await client.getBalance({ address: fixture.address }),
        block: await client.getBlockNumber({ cacheTime: 0 }),
      };
      const walletMethodsBeforeDraft = walletMethods.length;
      let draftPreview: DraftSimulationResult | undefined;
      const draftPath = `${appUrl}/api/proposal/simulate-draft`;
      await page.route(draftPath, async (route) => {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        const bytes = await response.body();
        assert.equal(response.status(), 200, bytes.toString("utf8"));
        draftPreview = draftSimulationResultSchema.parse(JSON.parse(bytes.toString("utf8")));
        await route.fulfill({ response, body: bytes });
      });
      try {
        const draftOptions = page.getByTestId("draft-preview-options");
        if ((await draftOptions.getAttribute("open")) === null)
          await draftOptions.locator(":scope > summary").click();
        await page.getByRole("button", { name: "Simulate draft", exact: true }).click();
        await page
          .getByTestId("draft-simulation-result")
          .filter({ hasText: "Draft simulation passed" })
          .waitFor();
        assert.ok(draftPreview);
        assert.equal(draftPreview.authorization, "not-established");
        assert.equal(draftPreview.safeTxHash, current.safeTxHash);
        assert.equal(draftPreview.runtime.variant, fixture.variant);
        assert.equal(draftPreview.outcome, "success");
        assert.deepEqual(
          draftPreview.overrides.map((change) => change.reason),
          ["threshold"],
        );
        assert.equal(
          walletMethods.length,
          walletMethodsBeforeDraft,
          "Draft preview requests no wallet operation",
        );
        assert.equal(await page.getByTestId("simulation-summary").count(), 0);
        assert.equal(
          await client.readContract({
            address: fixture.address,
            abi: safeAbi,
            functionName: "nonce",
          }),
          beforeDraft.nonce,
        );
        assert.equal(
          await client.readContract({
            address: fixture.address,
            abi: safeAbi,
            functionName: "getThreshold",
          }),
          beforeDraft.threshold,
        );
        assert.equal(await client.getBalance({ address: fixture.address }), beforeDraft.balance);
        assert.equal(await client.getBlockNumber({ cacheTime: 0 }), beforeDraft.block);
      } finally {
        await page.unroute(draftPath);
      }
      const localApprovals = await Promise.all(
        owners.slice(0, 2).map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(current)),
        })),
      );
      await page.getByTestId("approval-files").setInputFiles({
        name: "local-quorum.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(localApprovals)),
      });
      await approvalCount("2 / 2");
      await requestWalletConnection(page, "connect-wallet");
      await page
        .getByTestId("status-message")
        .filter({ hasText: /connected/i })
        .waitFor();
      return {
        current,
        packed: await validateAndPackSignatures(
          current,
          localApprovals,
          owners.map((owner) => owner.address),
          2,
        ),
      };
    }
    async function simulateExecution(
      fixture: typeof officialBase,
      current: SafeProposal,
      executionPacked: Hex,
    ) {
      // Read the real Worker response before handing it to Chromium. CDP can
      // evict a consumed/aborted streamed response body before getResponseBody.
      let resolveCapture: ((value: { status: number; text: string }) => void) | undefined;
      let rejectCapture: ((failure: unknown) => void) | undefined;
      const captured = new Promise<{ status: number; text: string }>((done, fail) => {
        resolveCapture = done;
        rejectCapture = fail;
      });
      const pattern = `${appUrl}/api/proposal/simulate`;
      let captureCount = 0;
      const capture = async (route: Route) => {
        captureCount++;
        try {
          assert.equal(route.request().method(), "POST");
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
          const bytes = await response.body();
          assert.ok(bytes.byteLength <= 1_048_576, "Simulation response must remain bounded");
          await route.fulfill({ response, body: bytes });
          assert.ok(resolveCapture);
          resolveCapture({ status: response.status(), text: bytes.toString("utf8") });
        } catch (failure) {
          rejectCapture?.(failure);
          await route.abort();
        }
      };
      await page.route(pattern, capture);
      const captureTimer = setTimeout(
        () => rejectCapture?.(new Error("Manual simulation did not complete within 20 seconds")),
        20_000,
      );
      let simulation: BrowserSimulationResponse;
      try {
        const [, received] = await Promise.all([
          page.getByTestId("simulate-execution").click(),
          captured,
        ]);
        assert.equal(captureCount, 1, "Manual simulation must issue exactly one request");
        assert.equal(received.status, 200, received.text);
        simulation = browserSimulationResponseSchema.parse(JSON.parse(received.text));
      } finally {
        clearTimeout(captureTimer);
        await page.unroute(pattern, capture);
      }
      assert.equal(simulation.attestation.singleton, fixture.implementation);
      assert.equal(simulation.attestation.variant, fixture.variant);
      assert.equal(simulation.attestation.proxyCodeHash, keccak256(officialProxy.runtime));
      assert.equal(simulation.attestation.singletonCodeHash, keccak256(fixture.artifact.runtime));
      assert.equal(simulation.state.contractHash, current.safeTxHash);
      assert.equal(simulation.sender, deployer.address);
      assert.equal(simulation.data, encodeExecuteTransaction(current, executionPacked));
      await page.getByTestId("simulation-summary").waitFor();
      await page.getByTestId("execute-transaction").click({ trial: true });
      executionExpected = { proposal: current, simulation };
    }
    async function includedExecution(
      fixture: typeof officialBase,
      current: SafeProposal,
      recipientBalance: bigint,
    ) {
      const accepted = submittedHashes.at(-1);
      assert.ok(accepted);
      await page.waitForFunction(
        (expected) =>
          document.querySelector<HTMLTextAreaElement>('[data-testid="submission-hash"]')?.value ===
          expected,
        accepted,
      );
      assert.equal(await page.getByTestId("submission-hash").inputValue(), accepted);
      const included = await client.waitForTransactionReceipt({ hash: accepted });
      assertSafeExecutionReceipt(current, "1.5.0", included);
      assert.equal(
        await client.readContract({
          address: fixture.address,
          abi: safeAbi,
          functionName: "nonce",
        }),
        1n,
      );
      assert.equal(
        await client.getBalance({ address: recipient }),
        recipientBalance + BigInt(current.transaction.value),
      );
      await page.getByTestId("check-submission").click();
      await page
        .getByTestId("submission-status")
        .filter({ hasText: "Safe execution verified" })
        .waitFor();
      assert.ok(
        (await page.getByTestId("submitted-transaction").textContent())?.includes(fixture.address),
      );
      return accepted;
    }
    const baseExecution = await executionReview(officialBase, "Official base", "192.0.2.20");
    await simulateExecution(officialBase, baseExecution.current, baseExecution.packed);
    const sendsBeforeRejection = walletMethods.filter(
      (method) => method === "eth_sendTransaction",
    ).length;
    rejectNextExecution = true;
    await page.getByTestId("execute-transaction").click();
    await page
      .getByTestId("execution-error")
      .filter({ hasText: /declined/i })
      .waitFor();
    assert.equal(
      walletMethods.filter((method) => method === "eth_sendTransaction").length,
      sendsBeforeRejection + 1,
    );
    assert.equal(submittedHashes.length, 0, "Rejected execution must not broadcast or retry");
    await simulateExecution(officialBase, baseExecution.current, baseExecution.packed);
    const baseBefore = await client.getBalance({ address: recipient });
    await page.getByTestId("execute-transaction").click();
    await page.getByTestId("submission-hash").waitFor();
    await includedExecution(officialBase, baseExecution.current, baseBefore);
    await responsiveView(page, "execution-included");
    async function missingInclusion(lookup: "pending" | "unverified" | "unavailable") {
      await page.route("**/api/execution?*", async (route) => {
        const query = new URL(route.request().url()).searchParams;
        await route.fulfill({
          status: lookup === "unavailable" ? 503 : 200,
          contentType: "application/json",
          body: JSON.stringify(
            lookup === "unavailable"
              ? { error: { code: "busy", message: "Status fixture unavailable" } }
              : {
                  chainId: 31337,
                  safe: officialBase.address,
                  transactionHash: query.get("transactionHash"),
                  status: lookup,
                  ...(lookup === "unverified" ? { reason: "inconsistent_receipt" } : {}),
                },
          ),
        });
      });
      const previousErrors = browserErrors.length;
      await page.getByTestId("check-submission").click();
      await page
        .getByTestId("submission-status")
        .filter({
          hasText: lookup === "pending" ? "Transaction submitted" : "Safe outcome unverified",
        })
        .waitFor();
      if (lookup === "unavailable") {
        // Chromium reports the deliberately fulfilled HTTP503 to its console.
        // Require exactly this one scoped resource error; all others still fail.
        await eventually(
          async () => assert.equal(browserErrors.length, previousErrors + 1),
          Date.now() + 1000,
        );
        const expectedError = browserErrors[previousErrors];
        assert.ok(expectedError && /Failed to load resource.*503/.test(expectedError));
        expectedBrowserErrors.push(expectedError);
      }

      assert.equal(
        await page
          .getByTestId("submitted-transaction")
          .getByText("Inclusion block", { exact: true })
          .count(),
        0,
        "A pending, inconsistent or failed lookup must clear stale inclusion metadata",
      );
      await page.unroute("**/api/execution?*");
      await page.getByTestId("check-submission").click();
      await page
        .getByTestId("submission-status")
        .filter({ hasText: "Safe execution verified" })
        .waitFor();
    }
    await missingInclusion("pending");
    await missingInclusion("unverified");
    await missingInclusion("unavailable");
    await page.getByTestId("acknowledge-submission").click();
    await page.getByTestId("submitted-transaction").waitFor({ state: "detached" });

    const l2Execution = await executionReview(
      officialL2,
      "Official L2",
      "192.0.2.21",
      baseExecution.current,
    );
    await simulateExecution(officialL2, l2Execution.current, l2Execution.packed);
    const l2Before = await client.getBalance({ address: recipient });
    const heldExecution = gate();
    executionGate = heldExecution.promise;
    await page.evaluate(() => Reflect.set(globalThis, "__safuSmokeSubmissionWaiting", false));
    await page.getByTestId("execute-transaction").click();
    await page.waitForFunction(
      () => Reflect.get(globalThis, "__safuSmokeSubmissionWaiting") === true,
    );
    await page.setViewportSize({ width: 390, height: 900 });
    await page.getByTestId("safe-picker-trigger").click();
    await page
      .locator(`[data-testid="safe-picker-option"][data-safe-address="${officialBase.address}"]`)
      .click();
    await page.getByTestId("safe-picker-confirm").waitFor();
    await page.getByTestId("switch-safe").click();
    await page.getByTestId("account-overview").filter({ hasText: officialBase.address }).waitFor();
    await page.setViewportSize({ width: 1280, height: 900 });
    heldExecution.release();
    await eventually(async () => assert.equal(submittedHashes.length, 2), Date.now() + 10_000);
    const lateHash = await includedExecution(officialL2, l2Execution.current, l2Before);
    executionGate = undefined;
    assert.ok(
      (await page.getByTestId("account-overview").textContent())?.includes(officialBase.address),
      "Late wallet result must not replace the newly viewed account",
    );
    assert.equal(
      walletMethods.filter((method) => method === "eth_sendTransaction").length,
      sendsBeforeRejection + 3,
      "Each rejection/submission receives exactly one wallet send request",
    );
    assert.ok(
      !walletMethods.includes("wallet_sendTransaction") && !walletMethods.includes("personal_sign"),
    );
    await page.reload();
    await page.getByTestId("account-overview").filter({ hasText: officialBase.address }).waitFor();
    await page.getByTestId("submission-hash").waitFor();
    assert.equal(
      await page.getByTestId("submission-hash").inputValue(),
      lateHash,
      "Accepted hash survives document reload",
    );
    assert.equal(
      await page.getByTestId("submission-status").textContent(),
      "Safe outcome unverified",
      "Reload without original execution context must not claim verified outcome",
    );
    assert.equal(submittedHashes.length, 2, "Reload never resubmits the transaction");
    assert.equal(
      signingRequests.length,
      signaturesBeforeExecution,
      "Executing collected approvals never requests another owner signature",
    );
    // Real same-origin Worker/ERC20 consumer proof. A successful Safe call to
    // a false-return token must not be presented as verified token delivery.
    await page.getByTestId("acknowledge-submission").click();
    await page.getByTestId("submitted-transaction").waitFor({ state: "detached" });
    const tokenSafe = await officialSafe("Safe");
    const tokenAbi = parseAbi([
      "constructor(address holder, uint256 amount, bool returnFalse)",
      "function balanceOf(address holder) view returns (uint256)",
      "function changeMetadata(uint8 nextDecimals, string nextSymbol)",
      "function transfer(address recipient, uint256 amount) returns (bool)",
    ]);
    const supply = 10_000_000n;
    async function deployToken(returnFalse: boolean) {
      const tokenReceipt = await client.waitForTransactionReceipt({
        hash: await wallet.deployContract({
          abi: tokenAbi,
          bytecode: await bytecode("GuidedTransferToken.sol/GuidedTransferToken.json"),
          args: [tokenSafe.address, supply, returnFalse],
        }),
      });
      assert.equal(tokenReceipt.status, "success");
      assert.ok(tokenReceipt.contractAddress);
      return getAddress(tokenReceipt.contractAddress);
    }
    const regularToken = await deployToken(false);
    const falseToken = await deployToken(true);
    await finishOptionalReadWindow(page);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "192.0.2.30" });
    await addBookmark(page, "Token treasury", tokenSafe.address);
    await openAccountSection(page, "assets");
    const tokenRequests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/token") tokenRequests.push(request.url());
    });
    async function trackToken(address: Address) {
      await page.getByTestId("add-token-address").click();
      await page.getByTestId("token-address").fill(address);
      await page.getByTestId("track-token").click();
      const row = page.locator(`[data-testid="token-row"][data-token="${address}"]`);
      await row.getByTestId("send-token").waitFor();
      await eventually(async () => {
        assert.equal(await row.getByTestId("send-token").isEnabled(), true);
        assert.equal((await row.getByTestId("token-balance").textContent())?.trim(), "10");
      }, Date.now() + 10_000);
      return row;
    }
    const regularRow = await trackToken(regularToken);
    const falseRow = await trackToken(falseToken);
    assert.equal(tokenRequests.length, 2, "Adding a second token retains the first settled read");
    assert.equal(await regularRow.getByTestId("send-token").isEnabled(), true);
    assert.equal(await falseRow.getByTestId("send-token").isEnabled(), true);
    await responsiveView(page, "token-assets");
    await [regularToken, falseToken].reduce(async (previous, tokenAddress, tokenIndex) => {
      await previous;
      if (tokenIndex > 0) {
        await openSavedSafe(tokenSafe.address);
        await page.getByTestId("account-overview").waitFor();
      }
      const row = page.locator(`[data-testid="token-row"][data-token="${tokenAddress}"]`);
      await row.getByTestId("send-token").click();
      await page.getByTestId("send-view").waitFor();
      assert.ok(
        (await page.getByTestId("send-token-context").textContent())?.includes(tokenAddress),
      );
      await page.getByTestId("transaction-to").fill(recipient);
      await page.getByTestId("transaction-value").fill("1.0000001");
      await page.getByTestId("compose-proposal").click();
      await page
        .getByTestId("send-review-error")
        .filter({ hasText: /precision|fractional|decimals/i })
        .waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("transaction-review").count(), 0);
      await page.getByTestId("transaction-value").fill("1.25");
      await page.getByTestId("compose-proposal").click();
      await page.getByTestId("transaction-review").waitFor();
      const review = page.getByTestId("token-transfer-review");
      await revealTokenReviewDetails(page);
      assert.equal(
        (await review.getByTestId("token-review-contract").textContent())?.trim(),
        tokenAddress,
      );
      assert.equal(
        (await review.getByTestId("token-review-recipient").textContent())?.trim(),
        recipient,
      );
      assert.equal(
        (await review.getByTestId("token-review-units").textContent())?.trim(),
        "1250000",
      );
      assert.equal((await review.getByTestId("token-review-decimals").textContent())?.trim(), "6");
      await responsiveView(page, tokenIndex === 0 ? "token-review" : "false-token-review");
      // A live metadata change cannot silently reinterpret a prepared proposal.
      await client.waitForTransactionReceipt({
        hash: await wallet.writeContract({
          address: tokenAddress,
          abi: tokenAbi,
          functionName: "changeMetadata",
          args: [18, "CHANGED"],
        }),
      });
      assert.equal((await review.getByTestId("token-review-decimals").textContent())?.trim(), "6");
      assert.equal(
        (await review.getByTestId("token-review-units").textContent())?.trim(),
        "1250000",
      );
      const current = createProposal({
        chainId: 31337,
        safe: tokenSafe.address,
        transaction: {
          to: tokenAddress,
          value: "0",
          operation: 0,
          data: encodeFunctionData({
            abi: tokenAbi,
            functionName: "transfer",
            args: [recipient, 1_250_000n],
          }),
          nonce: String(tokenIndex),
          safeTxGas: "0",
          baseGas: "0",
          gasPrice: "0",
          gasToken: zeroAddress,
          refundReceiver: zeroAddress,
        },
      });
      const tokenOracle = await client.readContract({
        address: tokenSafe.address,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [...safeTransactionArgs(current.transaction), BigInt(tokenIndex)],
      });
      assert.equal(current.safeTxHash, tokenOracle);
      assert.equal(
        (await page.getByTestId("proposal-hash").textContent())?.trim(),
        current.safeTxHash,
      );
      const exported = page.waitForEvent("download");
      await revealExactTransactionFields(page);
      await page.getByTestId("export-proposal").click();
      const path = join(directory, `token-proposal-${tokenIndex}.json`);
      await (await exported).saveAs(path);
      assert.deepEqual(parseProposal(JSON.parse(await readFile(path, "utf8"))), current);
      const signatures = await Promise.all(
        owners.slice(0, 2).map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(current)),
        })),
      );
      await page.getByTestId("approval-files").setInputFiles({
        name: "token-quorum.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(signatures)),
      });
      await approvalCount("2 / 2");
      await requestWalletConnection(page, "connect-wallet");
      await page
        .getByTestId("status-message")
        .filter({ hasText: /connected/i })
        .waitFor();
      const tokenPacked = await validateAndPackSignatures(
        current,
        signatures,
        owners.map((owner) => owner.address),
        2,
      );
      await simulateExecution(tokenSafe, current, tokenPacked);
      const sendsBeforeToken = submittedHashes.length;
      await page.getByTestId("execute-transaction").click();
      await eventually(
        async () => assert.equal(submittedHashes.length, sendsBeforeToken + 1),
        Date.now() + 10_000,
      );
      const accepted = submittedHashes.at(-1);
      assert.ok(accepted);
      const tokenReceipt = await client.waitForTransactionReceipt({ hash: accepted });
      assertSafeExecutionReceipt(current, "1.5.0", tokenReceipt);
      assert.equal(
        await client.readContract({
          address: tokenSafe.address,
          abi: safeAbi,
          functionName: "nonce",
        }),
        BigInt(tokenIndex + 1),
      );
      assert.equal(
        await client.readContract({
          address: tokenAddress,
          abi: tokenAbi,
          functionName: "balanceOf",
          args: [recipient],
        }),
        tokenIndex === 0 ? 1_250_000n : 0n,
      );
      assert.equal(
        await client.readContract({
          address: tokenAddress,
          abi: tokenAbi,
          functionName: "balanceOf",
          args: [tokenSafe.address],
        }),
        tokenIndex === 0 ? supply - 1_250_000n : supply,
      );
      await page.getByTestId("check-submission").click();
      await page
        .getByTestId("submission-status")
        .filter({ hasText: "Safe execution verified" })
        .waitFor();
      assert.ok(
        (await page.getByTestId("submitted-transaction").textContent())?.includes(
          "not every claimed token or balance change",
        ),
      );
      assert.equal(
        await review
          .getByText("Contract-reported symbol. Delivered amount is unverified.", { exact: true })
          .isVisible(),
        true,
        "Safe execution does not establish token delivery, and the caveat stays visible",
      );
      await page.getByTestId("acknowledge-submission").click();
      await page.getByTestId("submitted-transaction").waitFor({ state: "detached" });
      if (tokenIndex === 0) await leaveCollectedReview(page, current, "2 / 2");
    }, Promise.resolve());
    assert.equal(
      signingRequests.length,
      signaturesBeforeExecution,
      "Token quorum execution never requests another owner signature",
    );
    finishOptionalReadFailures(expectedBrowserErrors);
    assert.deepEqual(
      browserErrors,
      expectedBrowserErrors,
      "Browser must have no unexpected console errors or uncaught errors",
    );
    console.log(
      "App smoke passed: saved Safes across reload, bounded mobile picker with no-read cancellation/current selection, storage deletion/rename and approval-loss confirmation, same-origin home, guided send/review/approval, edit and account-switch invalidation, responsive layouts, pinned Safe oracle/quorum, local approval collection/cancellation, canonical exports/signing, real transfer and owner-removal effects, official Safe/SafeL2 browser quorum simulation/execution with receipt and balance proof, single-send rejection, accepted late hash/reload recovery through picker navigation, guided ERC20 standard/false-return balances, frozen metadata, exact precision/export and checksum/tampered JSON/wrong-chain/rejection/stale-nonce refusals.",
    );
  } catch (error) {
    if (worker) process.stderr.write(worker.logs());
    throw error;
  } finally {
    if (browser) await browser.close();
    if (worker) await stop(worker.child);
    await stop(anvil.child);
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
