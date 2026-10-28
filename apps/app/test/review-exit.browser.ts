import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import { openActivityCategory, openTransactionAction } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chromium,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
  type Locator,
} from "playwright";
import {
  createProposal,
  parseProposal,
  safeTypedData,
  normalizeContractAbi,
  contractAbiEvidenceSchema,
  type SafeProposal,
} from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { NATIVE_BATCH_HELPER, requiresNativeBatchRuntime } from "@safu/core/native-batch";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Actual built app and native browser events, controlled read API, genuine
// public-key fixture approvals. No real wallet, provider, source or EVM proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_REVIEW_EXIT_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_REVIEW_EXIT_SCREENSHOTS;
const bootstrapControl = process.env.SAFU_REVIEW_EXIT_BOOTSTRAP_CONTROL;
if (
  bootstrapControl !== undefined &&
  bootstrapControl !== "legacy" &&
  bootstrapControl !== "paused"
)
  throw new Error("SAFU_REVIEW_EXIT_BOOTSTRAP_CONTROL must be legacy or paused");
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_REVIEW_EXIT_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const recipient = "0x3333333333333333333333333333333333333333";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "1",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const approvals = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const bookmarkKey = "safu.saved-safes.v1";
const submissionKey = "safu.submission.v1";
const bookmarks = {
  schemaVersion: bookmarkKey,
  safes: [
    { chainId: 31337, safe, name: "Treasury" },
    { chainId: 31337, safe: other, name: "Operations" },
  ],
};
const accepted = JSON.stringify({
  schemaVersion: submissionKey,
  status: "submitted",
  chainId: 31337,
  safe,
  transactionHash: numberToHex(777, { size: 32 }),
});
const reviewRefreshReads: { scenario: string; path: string }[] = [];
const requests: { scenario: string; path: string; address: string | null }[] = [];
const wallet: unknown[] = [],
  external: string[] = [],
  errors: string[] = [];
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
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
const tokenAddress = numberToHex(300, { size: 20 });
const target = numberToHex(400, { size: 20 });
const blockHash = numberToHex(123, { size: 32 });
const evidence = contractAbiEvidenceSchema.parse({
  ...normalizeContractAbi([
    {
      type: "function",
      name: "configure",
      stateMutability: "nonpayable",
      inputs: [{ name: "quantity", type: "uint256" }],
      outputs: [],
    },
  ]),
  schemaVersion: "safu.contract-abi.v1",
  chainId: 31337,
  address: target,
  blockNumber: "123",
  blockHash,
  runtimeCodeHash: numberToHex(456, { size: 32 }),
  source: {
    provider: "sourcify",
    matchId: "123",
    runtimeMatch: "exact_match",
    retrievedAt: "2026-10-15T12:00:00Z",
  },
});
const activityPage = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  chainId: 31337,
  safe,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: "2026-10-16T01:00:00Z",
  status: "ok",
  coverage: "source-page",
  rows: [
    {
      proposal,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: false,
        isSuccessful: null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: null,
      },
    },
  ],
  examined: 1,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
});
function activityStore(pages: readonly (typeof activityPage)[]) {
  return JSON.stringify({
    schemaVersion: "safu.safe-activity.v4",
    generation: "legacy",
    pages,
    scopes: bookmarks.safes.map(({ chainId, safe: savedSafe }) => ({
      chainId,
      safe: savedSafe,
      epoch: "legacy",
      automatic: false,
    })),
  });
}
const pausedActivity = activityStore([]);
const activity = activityStore([activityPage]);
interface BootstrapImport {
  method: string;
  chainId: string | null;
  safe: string | null;
  kind: string | null;
  offset: string | null;
}
const bootstrapImports: BootstrapImport[] = [];
let resolveBootstrapImport: ((input: BootstrapImport) => void) | undefined;
const firstBootstrapImport = new Promise<BootstrapImport>((resolveFirst) => {
  resolveBootstrapImport = resolveFirst;
});
type Origin = "import" | "native" | "token" | "batch" | "contract" | "activity";
let browser: Browser;
let engine = "";
interface Fixture {
  context: BrowserContext;
  page: Page;
  name: string;
  current(): SafeProposal;
  approvals(): Promise<typeof approvals>;
}
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function start(
  name: string,
  width: number,
  acceptedSeed = true,
  walletMode: "trap" | "reject" | "owner" = "trap",
  asset: Origin = "import",
  activitySeed: string | null = asset === "activity" ? activity : pausedActivity,
): Promise<Fixture> {
  let latest: SafeProposal | undefined;
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    acceptDownloads: true,
  });
  await context.exposeFunction("dialogFixtureWallet", (input: unknown) => {
    wallet.push(input);
    if (
      walletMode === "owner" &&
      input &&
      typeof input === "object" &&
      Reflect.get(input, "method") === "eth_signTypedData_v4"
    ) {
      assert.ok(latest);
      return alice.signTypedData(safeTypedData(latest));
    }
    return null;
  });
  await context.addInitScript(
    (seed) => {
      localStorage.setItem(seed.bookmarkKey, JSON.stringify(seed.bookmarks));
      if (seed.acceptedSeed) sessionStorage.setItem(seed.submissionKey, seed.accepted);
      if (seed.asset === "token")
        localStorage.setItem(
          "safu.tracked-tokens.v1",
          JSON.stringify({
            schemaVersion: "safu.tracked-tokens.v1",
            tokens: [{ chainId: 31337, safe: seed.safe, token: seed.tokenAddress }],
          }),
        );
      if (seed.activity !== null) localStorage.setItem("safu.safe-activity.v1", seed.activity);
      const listeners = new Map<string, Set<(value: unknown) => void>>();
      Reflect.set(window, "ethereum", {
        on(event: string, listener: (value: unknown) => void) {
          const entries = listeners.get(event) ?? new Set();
          entries.add(listener);
          listeners.set(event, entries);
        },
        removeListener(event: string, listener: (value: unknown) => void) {
          listeners.get(event)?.delete(listener);
        },
        async request(input: { method: string }) {
          const bridge: unknown = Reflect.get(window, "dialogFixtureWallet");
          if (typeof bridge !== "function") throw new Error("Missing controlled wallet ledger");
          const result = await bridge(input);
          if (input.method === "eth_signTypedData_v4") return result;
          if (seed.walletMode === "reject")
            throw Object.assign(new Error("Fixture permission rejected"), { code: 4001 });
          if (seed.walletMode === "owner") {
            if (input.method === "eth_requestAccounts" || input.method === "eth_accounts")
              return [seed.owner];
            if (input.method === "eth_chainId") return "0x7a69";
          }
          throw new Error("Unexpected controlled wallet method");
        },
      });
      window.addEventListener("review-exit-wallet-change", () =>
        listeners.get("accountsChanged")?.forEach((listener) => listener([seed.otherOwner])),
      );
      window.addEventListener("dialog-fixture-disconnect", () =>
        listeners
          .get("disconnect")
          ?.forEach((listener) => listener({ code: 4900, message: "Fixture disconnected" })),
      );
    },
    {
      bookmarkKey,
      submissionKey,
      bookmarks,
      accepted,
      acceptedSeed,
      walletMode,
      owner: alice.address,
      otherOwner: bob.address,
      asset,
      safe,
      tokenAddress,
      activity: activitySeed,
    },
  );
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.startsWith("/api/safe-import/transactions/")) {
      const observation = unavailablePendingReviewFixture(request, [proposal]);
      assert.equal(asset, "activity", "Only imported activity Review refreshes source approvals");
      assert.ok(
        reviewRefreshReads.filter((read) => read.scenario === name).length < 2,
        "Initial Review and one explicit re-entry only",
      );
      assert.ok(reviewRefreshReads.length < 64, "Bounded explicit Review source reads");
      reviewRefreshReads.push({ scenario: name, path: url.pathname });
      return route.fulfill({ json: observation });
    }
    assert.ok(requests.length < 512, "Bounded controlled API ledger");
    requests.push({ scenario: name, path: url.pathname, address: url.searchParams.get("address") });
    if (url.pathname === "/api/safe-import" && bootstrapControl !== undefined) {
      const input = {
        method: route.request().method(),
        chainId: url.searchParams.get("chainId"),
        safe: url.searchParams.get("safe"),
        kind: url.searchParams.get("kind"),
        offset: url.searchParams.get("offset"),
      };
      bootstrapImports.push(input);
      resolveBootstrapImport?.(input);
      await route.abort("aborted");
      return;
    }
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
    if (url.pathname === "/api/discovery/chains") return route.fulfill({ json: { chainIds: [] } });
    if (url.pathname === "/api/token-discovery") {
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("safe"), safe);
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          source: "alchemy-token-api",
          retrievedAt: "2026-10-16T00:00:00Z",
          candidates: [],
          examined: 0,
          skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
          nextPageKey: null,
          labelsIncomplete: false,
        },
      });
    }
    if (url.pathname === "/api/execution") {
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("safe"), safe);
      assert.equal(url.searchParams.get("transactionHash"), numberToHex(777, { size: 32 }));
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          transactionHash: numberToHex(777, { size: 32 }),
          status: "pending",
        },
      });
    }
    const state = {
      chainId: 31337,
      safe: url.searchParams.get("address") ?? safe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "7",
      owners: [alice.address, bob.address],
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
    if (url.pathname === "/api/token")
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          token: tokenAddress,
          blockNumber: "123",
          blockHash,
          balance: "9000000",
          decimals: 6,
          symbol: "TEST",
        },
      });
    if (url.pathname === "/api/contract-abi") return route.fulfill({ json: evidence });
    if (url.pathname === "/api/proposal/inspect") {
      const input = parseProposal(route.request().postDataJSON());
      latest = input;
      return route.fulfill({
        json: {
          ...state,
          safe: input.safe,
          contractHash: input.safeTxHash,
          nonceMatches: true,
          ...(requiresNativeBatchRuntime(input)
            ? {
                nativeBatchRuntime: {
                  chainId: 31337,
                  address: NATIVE_BATCH_HELPER.address,
                  codeHash: NATIVE_BATCH_HELPER.codeHash,
                  blockNumber: "123",
                  blockHash,
                },
              }
            : {}),
        },
      });
    }
    errors.push(
      url.pathname === "/api/safe-import"
        ? `Unexpected API ${url.pathname} scenario=${name} chainId=${url.searchParams.get("chainId")} safe=${url.searchParams.get("safe")} kind=${url.searchParams.get("kind")} offset=${url.searchParams.get("offset")}`
        : `Unexpected API ${url.pathname}`,
    );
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
  if (acceptedSeed)
    await page
      .getByTestId("submission-status")
      .filter({ hasText: "Safe outcome unverified" })
      .waitFor();
  await frames(page);
  return {
    context,
    page,
    name,
    current() {
      assert.ok(latest);
      return latest;
    },
    async approvals() {
      assert.ok(latest);
      const current = latest;
      return Promise.all(
        [alice, bob].map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(current)),
        })),
      );
    },
  };
}
async function draftValues(page: Page, kind: Origin) {
  if (kind === "import") return { input: await page.getByTestId("proposal-import").inputValue() };
  if (kind === "native" || kind === "token")
    return {
      to: await page.getByTestId("transaction-to").inputValue(),
      amount: await page.getByTestId("transaction-value").inputValue(),
      data: kind === "native" ? await page.getByTestId("transaction-data").inputValue() : null,
      token: kind === "token" ? await page.getByTestId("send-token-context").textContent() : null,
    };
  if (kind === "batch")
    return page
      .getByTestId("native-payment-row")
      .evaluateAll((rows) =>
        rows.map((row) => Array.from(row.querySelectorAll("input"), (input) => input.value)),
      );
  if (kind === "contract")
    return {
      target: await page.getByTestId("contract-target").inputValue(),
      signature: await page.getByTestId("contract-function").inputValue(),
      argument: await page.getByTestId("contract-argument-0").inputValue(),
      block: await page.getByTestId("contract-source-block").textContent(),
    };
  return {
    source: await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
    safe: (await page.getByTestId("account-overview").innerText()).includes("Treasury"),
  };
}
async function prepare(fixture: Fixture, kind: Origin) {
  const { page } = fixture;
  let review: () => Promise<void>;
  if (kind === "import") {
    await openTransactionAction(page, "import-proposal-action");
    await page.getByTestId("proposal-file").setInputFiles({
      name: "proposal.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(proposal)),
    });
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('[data-testid="import-proposal"]')?.disabled,
    );
    review = async () => {
      await page.getByTestId("import-proposal").click();
    };
  } else if (kind === "native" || kind === "token") {
    if (kind === "token") {
      await page.waitForFunction(
        () => !document.querySelector<HTMLButtonElement>('[data-testid="send-token"]')?.disabled,
      );
      await page.getByTestId("send-token").click();
    } else await page.getByTestId("send-transaction").click();
    await page.getByTestId("transaction-to").fill(recipient);
    await page.getByTestId("transaction-value").fill(kind === "token" ? "1.234567" : "0.01");
    if (kind === "native") {
      await page.getByText("Add contract calldata", { exact: true }).click();
      await page.getByTestId("transaction-data").fill("0x1234");
    }
    review = async () => {
      await page.getByTestId("compose-proposal").click();
    };
  } else if (kind === "batch") {
    await openTransactionAction(page, "create-native-batch");
    await page.getByTestId("native-payment-recipient").nth(0).fill(recipient);
    await page.getByTestId("native-payment-amount").nth(0).fill("0.01");
    await page.getByTestId("native-payment-recipient").nth(1).fill(other);
    await page.getByTestId("native-payment-amount").nth(1).fill("0.02");
    review = async () => {
      await page.getByTestId("review-native-batch").click();
    };
  } else if (kind === "contract") {
    await openTransactionAction(page, "interact-with-contract");
    await page.getByTestId("contract-target").fill(target);
    await page.getByTestId("lookup-contract-functions").click();
    await page.getByTestId("contract-function").selectOption("configure(uint256)");
    await page.getByTestId("contract-argument-0").fill("7");
    review = async () => {
      await page.getByTestId("review-contract-transaction").click();
    };
  } else
    review = async () => {
      await openActivityCategory(page);
      await page.getByTestId("open-imported-proposal").click();
    };
  const draft = await draftValues(page, kind);
  await review();
  await page.getByTestId("transaction-review").waitFor();
  return { draft, review };
}
async function importApprovals(fixture: Fixture, entries = fixture.approvals()) {
  try {
    // Activity admission can show Review before its inspection finally settles.
    // setInputFiles bypasses disabled actionability; wait for an actual user-ready input.
    await fixture.page.waitForFunction(
      () =>
        document.querySelector<HTMLInputElement>('[data-testid="approval-files"]')?.disabled ===
        false,
    );
    await fixture.page.getByTestId("approval-files").setInputFiles({
      name: "approvals.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(await entries)),
    });
    await fixture.page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await frames(fixture.page);
  } catch (failure) {
    // Diagnostics only: retain the original deadline and exact quorum assertion.
    const diagnostic = {
      scenario: fixture.name,
      engine,
      viewport: fixture.page.viewportSize(),
      proposal: fixture.current(),
      lastApi: requests.filter((entry) => entry.scenario === fixture.name).slice(-12),
      inputStateAfterFailure: await fixture.page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>('[data-testid="approval-files"]');
        return { disabled: input?.disabled, files: input?.files?.length };
      }),
      body: (await fixture.page.locator("body").innerText()).slice(0, 16000),
      errors: errors.slice(-8),
      external: external.slice(-8),
    };
    console.error(JSON.stringify({ reviewExitApprovalFailure: diagnostic }));
    await writeFile(
      resolve(reportDirectory, `failure-${fixture.name}.json`),
      JSON.stringify(diagnostic, null, 2),
    );
    await fixture.page.screenshot({
      path: resolve(reportDirectory, `failure-${fixture.name}.png`),
      fullPage: true,
    });
    throw failure;
  }
}
async function acceptedRetained(page: Page) {
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), submissionKey), accepted);
  assert.equal(
    await page.getByTestId("submission-hash").inputValue(),
    numberToHex(777, { size: 32 }),
  );
}
async function reviewState(page: Page) {
  const fields = await page.locator('[data-testid^="review-"]').evaluateAll((elements) =>
    elements
      .filter((element) =>
        /^review-(?:to|value|data|operation|nonce|safeTxGas|baseGas|gasPrice|gasToken|refundReceiver)$/.test(
          element.getAttribute("data-testid") ?? "",
        ),
      )
      .map((element) => ({
        key: element.getAttribute("data-testid"),
        value: element instanceof HTMLTextAreaElement ? element.value : element.textContent?.trim(),
      })),
  );
  assert.equal(fields.length, 10);
  return {
    hash: (await page.getByTestId("proposal-hash").textContent())?.trim(),
    count: (await page.getByTestId("approval-count").textContent())?.trim(),
    signatures: await page.getByTestId("signature-output").inputValue(),
    fields,
  };
}
const measurements: unknown[] = [];
type CancelMode =
  | "pointer-stay"
  | "pointer-escape"
  | "pointer-double-stay"
  | "keyboard-stay"
  | "keyboard-escape";
async function cancel(
  fixture: Fixture,
  mode: CancelMode,
  expected: Awaited<ReturnType<typeof reviewState>>,
  invoker: Locator = fixture.page.getByTestId("edit-transaction"),
) {
  const { page, name } = fixture,
    before = requests.length,
    walletBefore = wallet.length;
  if (mode.startsWith("keyboard")) {
    await invoker.focus();
    await page.keyboard.press("Enter");
  } else if (mode === "pointer-double-stay") await invoker.dblclick();
  else await invoker.click();
  await frames(page);
  const dialog = page.getByTestId("review-exit-dialog");
  assert.equal(
    await dialog.count(),
    1,
    `Back/Edit must protect approvals before clearing the review (${name}/${mode})`,
  );
  await dialog.waitFor();
  assert.deepEqual(await reviewState(page), expected);
  await page.locator(".brand").focus();
  assert.equal(await dialog.evaluate((element) => element.contains(document.activeElement)), true);
  await page.keyboard.press("Tab");
  assert.equal(
    await dialog.evaluate(
      (element) =>
        element.contains(document.activeElement) || document.activeElement === document.body,
    ),
    true,
  );
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (mode.endsWith("escape")) await page.keyboard.press("Escape");
  else if (mode.startsWith("keyboard")) {
    await page.getByTestId("stay-on-review").focus();
    await page.keyboard.press("Enter");
  } else await page.getByTestId("stay-on-review").click();
  await dialog.waitFor({ state: "hidden" });
  await frames(page);
  assert.deepEqual(await reviewState(page), expected);
  await acceptedRetained(page);
  assert.equal(
    await invoker.evaluate((element) => element === document.activeElement),
    true,
    "Stay/Escape restores the exact Back/Edit invoker",
  );
  assert.equal(requests.length, before, "Guard cancellation never reads HTTP");
  assert.equal(wallet.length, walletBefore, "Guard cancellation never queries a wallet");
  measurements.push({
    engine,
    name,
    mode,
    hash: expected.hash,
    approvals: expected.count,
    http: 0,
    wallet: 0,
  });
}
async function leave(
  fixture: Fixture,
  kind: Origin,
  draft: unknown,
  expected: Awaited<ReturnType<typeof reviewState>>,
) {
  const before = requests.length,
    walletBefore = wallet.length;
  await fixture.page.getByTestId("edit-transaction").click();
  await fixture.page.getByTestId("review-exit-dialog").waitFor();
  await fixture.page.getByTestId("leave-review").click();
  await fixture.page.getByTestId("transaction-review").waitFor({ state: "hidden" });
  assert.deepEqual(
    await draftValues(fixture.page, kind),
    draft,
    "Confirmed exit returns the exact original draft/source context",
  );
  await acceptedRetained(fixture.page);
  assert.equal(requests.length, before, "Confirmed discard does not refresh or inspect");
  assert.equal(wallet.length, walletBefore);
  measurements.push({
    engine,
    name: fixture.name,
    mode: "confirmed-discard",
    hash: expected.hash,
    http: 0,
    wallet: 0,
  });
}
async function wait(milliseconds: number) {
  await new Promise<void>((resolveWait) => setTimeout(resolveWait, milliseconds));
}
async function runBootstrapControl(mode: "legacy" | "paused") {
  engine = "chromium";
  browser = await chromium.launch();
  try {
    const fixture = await start(
      `chromium-bootstrap-${mode}`,
      1280,
      true,
      "trap",
      "import",
      mode === "legacy" ? null : pausedActivity,
    );
    try {
      if (mode === "legacy") {
        const timeout = AbortSignal.timeout(2_000);
        const input = await Promise.race([
          firstBootstrapImport,
          new Promise<never>((_resolve, reject) =>
            timeout.addEventListener(
              "abort",
              () => reject(new Error("Legacy Overview did not start its paced activity import")),
              { once: true },
            ),
          ),
        ]);
        assert.deepEqual(input, {
          method: "GET",
          chainId: "31337",
          safe,
          kind: "pending",
          offset: "0",
        });
        assert.equal(bootstrapImports.length, 1);
      } else {
        // The first import is deliberately paced by 600 ms. Remaining quiet for
        // more than that interval proves the paused scope suppresses its start.
        await wait(1_000);
        assert.deepEqual(bootstrapImports, []);
      }
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      await writeFile(
        resolve(reportDirectory, "bootstrap-control.json"),
        JSON.stringify(
          {
            mode,
            observationMilliseconds: mode === "legacy" ? 2_000 : 1_000,
            bootstrapImports,
            controlledHttp: requests.length,
            errors,
            external,
          },
          null,
          2,
        ),
      );
      console.log(JSON.stringify({ mode, bootstrapImports: bootstrapImports.length }));
    } finally {
      await fixture.context.close();
    }
  } finally {
    await browser.close();
  }
}
if (bootstrapControl !== undefined) {
  try {
    await runBootstrapControl(bootstrapControl);
  } finally {
    server.close();
    await once(server, "close");
  }
  process.exit(0);
}
try {
  await Object.entries({ chromium, webkit }).reduce<Promise<void>>(
    async (previous, [name, type]) => {
      await previous;
      engine = name;
      browser = await type.launch();
      try {
        await [320, 390, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
          await previousWidth;
          await (["import", "native", "token", "batch", "contract", "activity"] as const).reduce<
            Promise<void>
          >(async (previousKind, kind) => {
            await previousKind;
            const fixture = await start(`${engine}-${kind}-${width}`, width, true, "trap", kind);
            try {
              const prepared = await prepare(fixture, kind);
              await importApprovals(fixture);
              const state = await reviewState(fixture.page);
              assert.equal(state.count, "2 / 2");
              assert.equal(state.hash, fixture.current().safeTxHash);
              await (
                [
                  "pointer-stay",
                  "pointer-escape",
                  "pointer-double-stay",
                  "keyboard-stay",
                  "keyboard-escape",
                ] as const
              ).reduce<Promise<void>>(async (previousMode, mode) => {
                await previousMode;
                await cancel(fixture, mode, state);
              }, Promise.resolve());
              if (width === 320) {
                await fixture.page.getByTestId("edit-transaction").click();
                await fixture.page.getByTestId("review-exit-dialog").waitFor();
                await fixture.page.screenshot({
                  path: resolve(reportDirectory, `${engine}-${kind}-320.png`),
                });
                await fixture.page.getByTestId("stay-on-review").click();
              }
              await leave(fixture, kind, prepared.draft, state);
              await prepared.review();
              await fixture.page.getByTestId("transaction-review").waitFor();
              assert.equal(
                (await fixture.page.getByTestId("approval-count").textContent())?.trim(),
                "0 / 2",
              );
              assert.equal(
                (await fixture.page.getByTestId("proposal-hash").textContent())?.trim(),
                state.hash,
              );
              const before = requests.length;
              await fixture.page.getByTestId("edit-transaction").click();
              await frames(fixture.page);
              assert.equal(
                await fixture.page.getByTestId("review-exit-dialog").count(),
                0,
                "A review without approvals leaves directly",
              );
              assert.deepEqual(await draftValues(fixture.page, kind), prepared.draft);
              assert.equal(requests.length, before);
              assert.equal(
                reviewRefreshReads.filter((read) => read.scenario === fixture.name).length,
                kind === "activity" ? 2 : 0,
              );
            } finally {
              await fixture.context.close();
            }
          }, Promise.resolve());
        }, Promise.resolve());
        await (["account-home", "add-another-safe", "manage-safes-nav"] as const).reduce<
          Promise<void>
        >(async (previousButton, button) => {
          await previousButton;
          const fixture = await start(`${engine}-${button}-1280`, 1280);
          try {
            await prepare(fixture, "import");
            await importApprovals(fixture);
            const state = await reviewState(fixture.page),
              invoker = fixture.page.getByTestId(button);
            await (
              [
                "pointer-stay",
                "pointer-escape",
                "pointer-double-stay",
                "keyboard-stay",
                "keyboard-escape",
              ] as const
            ).reduce<Promise<void>>(async (previousMode, mode) => {
              await previousMode;
              await cancel(fixture, mode, state, invoker);
            }, Promise.resolve());
            const before = requests.length,
              walletBefore = wallet.length;
            await invoker.click();
            await fixture.page.getByTestId("review-exit-dialog").waitFor();
            await fixture.page.getByTestId("leave-review").click();
            await fixture.page.getByTestId("transaction-review").waitFor({ state: "hidden" });
            const destination =
              button === "account-home"
                ? "home-view"
                : button === "manage-safes-nav"
                  ? "manage-safes-view"
                  : "safe-address";
            await fixture.page.getByTestId(destination).waitFor();
            assert.equal(requests.length, before);
            assert.equal(wallet.length, walletBefore);
            await acceptedRetained(fixture.page);
            measurements.push({
              engine,
              name: fixture.name,
              mode: "confirmed-sidebar-exit",
              destination,
              http: 0,
              wallet: 0,
            });
          } finally {
            await fixture.context.close();
          }
        }, Promise.resolve());
        {
          const fixture = await start(`${engine}-requested-download`, 320);
          try {
            const prepared = await prepare(fixture, "import");
            const entries = await fixture.approvals();
            const first = entries[0],
              second = entries[1];
            assert.ok(first && second);
            await fixture.page.getByTestId("approval-files").setInputFiles({
              name: "first.json",
              mimeType: "application/json",
              buffer: Buffer.from(JSON.stringify([first])),
            });
            await fixture.page.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
            const beforeBare = await reviewState(fixture.page);
            const beforeBareIO = { api: requests.length, wallet: wallet.length };
            const bareRequested = fixture.page.waitForEvent("download", { timeout: 5000 });
            await fixture.page.getByTestId("export-proposal").click();
            const bareDownload = await bareRequested;
            assert.equal(
              bareDownload.suggestedFilename(),
              `safu-proposal-${fixture.current().safeTxHash.slice(2, 10)}.json`,
            );
            const barePath = await bareDownload.path();
            assert.ok(barePath);
            const bareSize = await stat(barePath);
            assert(bareSize.isFile() && bareSize.size <= 16 * 1024);
            const bareBytes = await readFile(barePath);
            assert.equal(bareBytes.length, bareSize.size);
            assert.equal(
              bareBytes.toString("utf8"),
              `${JSON.stringify(fixture.current(), null, 2)}\n`,
            );
            assert.deepEqual({ api: requests.length, wallet: wallet.length }, beforeBareIO);
            await cancel(fixture, "pointer-stay", beforeBare);
            let requested = fixture.page.waitForEvent("download");
            await fixture.page.getByTestId("export-signature").click();
            await requested;
            await importApprovals(fixture, Promise.resolve([second]));
            const state = await reviewState(fixture.page);
            await cancel(fixture, "pointer-stay", state);
            requested = fixture.page.waitForEvent("download");
            await fixture.page.getByTestId("export-signature").click();
            await requested;
            const before = requests.length,
              walletBefore = wallet.length;
            await fixture.page.getByTestId("edit-transaction").click();
            await frames(fixture.page);
            assert.equal(
              await fixture.page.getByTestId("review-exit-dialog").count(),
              0,
              "Requests for all current approval bytes allow direct exit; no file-save confirmation is inferred",
            );
            assert.deepEqual(await draftValues(fixture.page, "import"), prepared.draft);
            await acceptedRetained(fixture.page);
            assert.equal(requests.length, before);
            assert.equal(wallet.length, walletBefore);
            measurements.push({
              engine,
              name: fixture.name,
              mode: "download-requested-direct-exit",
              http: 0,
              wallet: 0,
              qualification: "Download event only; no saved-file claim",
            });
          } finally {
            await fixture.context.close();
          }
        }
        {
          const fixture = await start(`${engine}-own-signature`, 320, true, "owner");
          try {
            const prepared = await prepare(fixture, "native");
            await fixture.page.getByTestId("connect-wallet").click();
            await fixture.page.getByTestId("wallet-option").click();
            await fixture.page.waitForFunction(
              () =>
                !document.querySelector<HTMLButtonElement>('[data-testid="sign-proposal"]')
                  ?.disabled,
            );
            await fixture.page.getByTestId("sign-proposal").click();
            await fixture.page.locator(".approval-success").waitFor();
            const entries = await fixture.approvals();
            const peer = entries.find((entry) => entry.owner === bob.address);
            assert.ok(peer);
            await importApprovals(fixture, Promise.resolve([peer]));
            const state = await reviewState(fixture.page);
            await cancel(fixture, "pointer-stay", state);
            await cancel(fixture, "keyboard-escape", state);
            await fixture.page.getByTestId("edit-transaction").click();
            await fixture.page.getByTestId("review-exit-dialog").waitFor();
            const before = requests.length,
              walletBefore = wallet.length;
            await fixture.page.evaluate(() =>
              window.dispatchEvent(new Event("review-exit-wallet-change")),
            );
            await fixture.page.getByTestId("review-exit-dialog").waitFor({ state: "hidden" });
            assert.equal(await fixture.page.getByTestId("transaction-review").count(), 1);
            assert.equal(await fixture.page.getByTestId("leave-review").count(), 0);
            assert.equal(
              (await fixture.page.getByTestId("proposal-hash").textContent())?.trim(),
              state.hash,
            );
            assert.equal(requests.length, before);
            assert.equal(wallet.length, walletBefore);
            await acceptedRetained(fixture.page);
            const current = await reviewState(fixture.page);
            assert.deepEqual(
              current,
              state,
              "Wallet notifications invalidate the exit intent without discarding existing checked approval bytes",
            );
            await leave(fixture, "native", prepared.draft, current);
            measurements.push({
              engine,
              name: fixture.name,
              mode: "obsolete-exit-dismissed-on-wallet-change",
              http: 0,
              wallet: 0,
            });
          } finally {
            await fixture.context.close();
          }
        }
      } finally {
        await browser.close();
      }
    },
    Promise.resolve(),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  await writeFile(
    resolve(reportDirectory, "results.json"),
    JSON.stringify(
      { dist, measurements, requests, reviewRefreshReads, wallet, errors, external },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      checks: measurements.length,
      controlledHttp: requests.length,
      walletSetupCalls: wallet.length,
      errors: errors.length,
      external: external.length,
    }),
  );
} finally {
  server.close();
  await once(server, "close");
}
