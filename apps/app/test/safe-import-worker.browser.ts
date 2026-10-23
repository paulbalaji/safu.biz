import {
  revealExactTransactionFields,
  openActivityCategory,
  openActivityStorage,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page, Request, Route } from "playwright";
import { type Address, type Hex } from "viem";
import {
  apiErrorSchema,
  safeBalanceSchema,
  safeStateSchema,
  encodeExecuteTransaction,
  parseProposal,
  validateAndPackSignatures,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import { safeImportTransactionSchema, safeImportPageSchema } from "@safu/core/safe-import";
import { z } from "zod";
import { parseProposalApprovalHandoff } from "../src/proposal-approval-handoff.js";

interface Input {
  origin: string;
  safe: Address;
  proposal: SafeProposal;
  competing: SafeProposal;
  history: SafeProposal;
  signatures: OwnerSignature[];
  payer: Address;
  balanceBefore: bigint;
  reportDirectory: string;
  sourceCalls(): readonly { url: string; available: boolean }[];
  rpcCalls(): readonly { method: string; params?: unknown[] | undefined }[];
  removeSource(): void;
  submit(transaction: { data: Hex; gas: bigint; gasPrice: bigint }): Promise<Hex>;
  phase?(stage: string): void;
  publishMinedHistory?(transactionHash: Hex): Promise<{
    transactionHash: Hex;
    blockNumber: string;
    blockHash: Hex;
  }>;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
async function withinActionDeadline<T>(work: Promise<T>, stage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${stage} exceeded 10000ms`)), 10000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function fields(page: Page, proposal: SafeProposal) {
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const element = page.getByTestId(`review-${field}`);
      assert.equal(await element.isVisible(), true);
      assert.equal(
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim(),
        field === "operation" ? "0 · CALL" : String(value),
        `Exact signed ${field}`,
      );
    }),
  );
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
}
const storeSchema = z.strictObject({
  schemaVersion: z.literal("safu.safe-activity.v7"),
  generation: z.union([z.literal("legacy"), z.uuid()]),
  entries: z
    .array(z.strictObject({ role: z.literal("ordinary"), page: safeImportPageSchema }))
    .length(2),
  scopes: z
    .array(
      z.strictObject({
        chainId: z.literal(31337),
        safe: z.string(),
        epoch: z.union([z.literal("legacy"), z.uuid()]),
        automatic: z.literal(true),
      }),
    )
    .max(1),
});
const submissionSchema = z.strictObject({
  from: z.string(),
  to: z.string(),
  data: z.string().regex(/^0x[0-9a-f]+$/),
  value: z.literal("0x0"),
  gas: z.string().regex(/^0x[0-9a-f]+$/),
  gasPrice: z.string().regex(/^0x[0-9a-f]+$/),
  chainId: z.literal("0x7a69"),
  type: z.literal("0x0"),
});
/** Source-only synthetic index; every browser API/chain response is from the actual Worker/Anvil. */
export async function runSafeImportWorkerBrowser(browser: Browser, input: Input) {
  const origin = new URL(input.origin).origin;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  await mkdir(input.reportDirectory, { recursive: true });
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
    extraHTTPHeaders: { "CF-Connecting-IP": "198.51.100.183" },
  });
  const methods: string[] = [],
    errors: string[] = [],
    external: string[] = [];
  const api: { path: string; method: string; body: string | null }[] = [];
  const expectedTokenFailures: { url: string; status: number; code: string }[] = [];
  let tokenCaptureFailure: unknown;
  const tokenPattern = `${origin}/api/token-discovery?*`;
  const captureTokenRefusal = async (route: Route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(request.method(), "GET");
      assert.deepEqual([...url.searchParams.entries()].sort(), [
        ["chainId", "31337"],
        ["safe", input.safe],
      ]);
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10000 });
      const bytes = await response.body();
      assert.equal(
        response.status(),
        502,
        "Actual local Anvil cannot supply Alchemy's token index",
      );
      assert.ok(bytes.byteLength <= 4096);
      const body = apiErrorSchema.parse(JSON.parse(bytes.toString("utf8")));
      assert.equal(body.error.code, "token_discovery_unavailable");
      assert.equal(
        body.error.message,
        "Token suggestions are unavailable. You can still track a token by address.",
      );
      expectedTokenFailures.push({
        url: request.url(),
        status: response.status(),
        code: body.error.code,
      });
      // Read the actual bytes before browser fulfillment; even immediate CDP reads can fail.
      await route.fulfill({ response, body: bytes });
    } catch (failure) {
      tokenCaptureFailure ??= failure;
      try {
        await route.abort();
      } catch (abortFailure) {
        tokenCaptureFailure ??= abortFailure;
      }
    }
  };
  const detailPattern = `${origin}/api/safe-import/transactions/${input.proposal.safeTxHash}?*`;
  let detailCaptureFailure: unknown;
  let reviewDetailReads = 0;
  let allowReviewDetail = false;
  let refreshedSource: z.infer<typeof safeImportTransactionSchema> | undefined;
  const captureReviewDetail = async (route: Route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      assert.ok(allowReviewDetail, "Only explicit Review refreshes this retained proposal");
      assert.equal(++reviewDetailReads, 1, "Exactly one actual Worker detail request");
      assert.equal(request.method(), "GET");
      assert.equal(url.pathname, `/api/safe-import/transactions/${input.proposal.safeTxHash}`);
      assert.deepEqual([...url.searchParams.entries()].sort(), [
        ["chainId", "31337"],
        ["safe", input.safe],
      ]);
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10000 });
      const bytes = await response.body();
      assert.equal(response.status(), 200);
      assert.ok(bytes.byteLength <= 4096);
      refreshedSource = safeImportTransactionSchema.parse(JSON.parse(bytes.toString("utf8")));
      assert.equal(refreshedSource.chainId, input.proposal.chainId);
      assert.equal(refreshedSource.safe, input.safe);
      assert.equal(refreshedSource.safeTxHash, input.proposal.safeTxHash);
      assert.equal(refreshedSource.status, "unavailable");
      assert.equal(refreshedSource.row, null);
      // Capture actual Worker bytes before Review replaces the current page state.
      await route.fulfill({ response, body: bytes });
    } catch (failure) {
      detailCaptureFailure ??= failure;
      try {
        await route.abort();
      } catch (abortFailure) {
        detailCaptureFailure ??= abortFailure;
      }
    }
  };
  const postImportPattern = `${origin}/api/safe-import?*`;
  const postImportBodies: { page: z.infer<typeof safeImportPageSchema>; bytes: number }[] = [];
  const postImportKinds = new Set<string>();
  let postImportActive = false;
  let postImportCaptureFailure: unknown;
  const capturePostImport = async (route: Route) => {
    try {
      const request = route.request();
      const url = new URL(request.url());
      const kind = url.searchParams.get("kind");
      assert.equal(request.method(), "GET");
      assert.ok(kind === "pending" || kind === "history");
      assert.equal(postImportKinds.has(kind), false, "One actual Worker response per kind");
      assert.ok(postImportKinds.size < 2);
      assert.deepEqual([...url.searchParams.entries()].sort(), [
        ["chainId", "31337"],
        ["kind", kind],
        ["offset", "0"],
        ["safe", input.safe],
      ]);
      postImportKinds.add(kind);
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10000 });
      const bytes = await withinActionDeadline(response.body(), "Post-execution Worker body");
      assert.equal(response.status(), 200);
      assert.ok(bytes.byteLength <= 16_384);
      const received = safeImportPageSchema.parse(JSON.parse(bytes.toString("utf8")));
      assert.equal(received.chainId, input.proposal.chainId);
      assert.equal(received.safe, input.safe);
      assert.equal(received.kind, kind);
      assert.equal(received.offset, 0);
      assert.equal(received.status, "ok");
      postImportBodies.push({ page: received, bytes: bytes.byteLength });
      input.phase?.(`post-execution-${kind}-worker-body`);
      // Actual Worker bytes, as in the existing token/detail captures; no synthetic response.
      await route.fulfill({ response, body: bytes });
    } catch (failure) {
      postImportCaptureFailure ??= failure;
      try {
        await route.abort();
      } catch (abortFailure) {
        postImportCaptureFailure ??= abortFailure;
      }
    }
  };
  const tokenConsoleErrors: string[] = [];
  let transactionHash: Hex | undefined;
  let reviewedFees: { gas: bigint; gasPrice: bigint } | undefined;
  try {
    const packed = await validateAndPackSignatures(
      input.proposal,
      input.signatures,
      input.signatures.map((entry) => entry.owner),
      2,
    );
    const expectedData = encodeExecuteTransaction(input.proposal, packed);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    input.phase?.("browser-page-ready");
    page.on("request", (request: Request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/"))
        api.push({
          path: url.pathname + url.search,
          method: request.method(),
          body: request.postData(),
        });
    });
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() !== "error") return;
      const location = new URL(message.location().url || origin);
      if (
        location.origin === origin &&
        location.pathname === "/api/token-discovery" &&
        location.searchParams.get("chainId") === "31337" &&
        location.searchParams.get("safe") === input.safe &&
        message.text() ===
          "Failed to load resource: the server responded with a status of 502 (Bad Gateway)"
      )
        tokenConsoleErrors.push(message.text());
      else errors.push(message.text());
    });
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === origin) await route.continue();
      else {
        external.push(route.request().url());
        await route.abort();
      }
    });
    await page.route(tokenPattern, captureTokenRefusal);
    await page.route(detailPattern, captureReviewDetail);
    await page.exposeFunction("__safuImportWallet", async (serialized: string) => {
      const request: unknown = JSON.parse(serialized);
      assert.ok(object(request));
      const method = String(request.method);
      methods.push(method);
      if (method === "eth_accounts" || method === "eth_requestAccounts")
        return JSON.stringify([input.payer]);
      if (method === "eth_chainId") return JSON.stringify("0x7a69");
      assert.equal(
        method,
        "eth_sendTransaction",
        "No signing, approval, fallback or retry capability is exposed",
      );
      const [transaction] = z.array(submissionSchema).length(1).parse(request.params);
      assert.ok(transaction);
      assert.equal(transaction.from, input.payer);
      assert.equal(transaction.to, input.safe);
      assert.equal(transaction.data, expectedData);
      assert.ok(BigInt(transaction.gas) > 0n && BigInt(transaction.gas) <= 16_777_216n);
      assert.ok(BigInt(transaction.gasPrice) > 0n);
      assert.ok(reviewedFees, "Only explicitly reviewed simulation conditions may be sent");
      assert.equal(BigInt(transaction.gas), reviewedFees.gas);
      assert.equal(BigInt(transaction.gasPrice), reviewedFees.gasPrice);
      transactionHash = await input.submit({
        data: expectedData,
        gas: BigInt(transaction.gas),
        gasPrice: BigInt(transaction.gasPrice),
      });
      return JSON.stringify(transactionHash);
    });
    await page.addInitScript(() =>
      Reflect.set(globalThis, "ethereum", {
        async request(request: unknown) {
          const bridge: unknown = Reflect.get(globalThis, "__safuImportWallet");
          if (typeof bridge !== "function") throw new Error("Local import wallet missing");
          const result: unknown = await bridge(JSON.stringify(request));
          if (typeof result !== "string") throw new Error("Invalid wallet response");
          return JSON.parse(result);
        },
        on() {},
        removeListener() {},
      }),
    );
    await page.goto(origin);
    await page.getByTestId("home-view").waitFor();
    assert.equal(input.sourceCalls().length, 0);
    assert.equal(input.rpcCalls().length, 0);
    assert.deepEqual(methods, []);
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("Imported local Safe");
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(input.safe);
    assert.equal(input.sourceCalls().length, 0, "Typing a Safe never consults the index");
    assert.equal(input.rpcCalls().length, 0);
    assert.deepEqual(methods, []);
    await page.getByTestId("load-safe").click();
    await page.getByTestId("account-overview").waitFor();
    await page
      .getByTestId("token-discovery-error")
      .filter({ hasText: "Token suggestions are unavailable" })
      .waitFor();
    await openActivityCategory(page, "history");
    await page.getByTestId("safe-activity").waitFor();
    await page
      .locator(
        `[data-testid="safe-activity-row"][data-proposal-hash="${input.history.safeTxHash}"]`,
      )
      .waitFor();
    assert.equal(input.sourceCalls().length, 2);
    assert.ok(input.sourceCalls().every((call) => call.available));
    const storedText = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
    assert.ok(storedText);
    const stored = storeSchema.parse(JSON.parse(storedText));
    assert.equal(stored.generation, "legacy", "Ordinary import does not reset the snapshot epoch");
    assert.ok(
      stored.scopes.every((scope) => scope.safe === input.safe && scope.epoch === "legacy"),
      "Only the imported Safe may have an unchanged automation scope",
    );
    assert.equal(
      stored.entries.reduce((count, entry) => count + entry.page.rows.length, 0),
      3,
    );
    const pending = stored.entries.find((entry) => entry.page.kind === "pending")?.page;
    const row = pending?.rows.find(
      (entry) => entry.proposal.safeTxHash === input.proposal.safeTxHash,
    );
    assert.ok(row);
    assert.deepEqual(row.proposal, input.proposal);
    assert.equal(
      row.approvalCandidates.length,
      3,
      "Cryptographically bad claimed owner is retained only as an unverified candidate",
    );
    assert.equal(row.examinedApprovals, 6);
    assert.equal(row.unsupportedApprovals, 1);
    assert.equal(row.invalidApprovals, 2, "Both contradictory source label/wire modes refuse");
    assert.equal(
      input.signatures.filter((entry) => /(?:1f|20)$/.test(entry.signature)).length,
      1,
      "The real execution fixture contains one native approval",
    );
    for (const signature of input.signatures)
      assert.ok(
        row.approvalCandidates.some(
          (entry) => entry.owner === signature.owner && entry.signature === signature.signature,
        ),
        "Original typed/native bytes survive source normalization and persistence",
      );
    const mainRow = page.locator(
      `[data-testid="safe-activity-row"][data-proposal-hash="${input.proposal.safeTxHash}"]`,
    );
    const competitor = page.locator(
      `[data-testid="safe-activity-row"][data-proposal-hash="${input.competing.safeTxHash}"]`,
    );
    assert.equal(
      await competitor.count(),
      1,
      "Competing proposals at the same nonce are not collapsed",
    );
    await openActivityCategory(page, "history");
    const history = page.getByTestId("safe-activity-history");
    assert.equal(
      await history.getByTestId("open-imported-proposal").count(),
      0,
      "Indexed execution history is read-only",
    );
    await history.getByTestId("toggle-activity-details").click();
    await history.getByText("Source details", { exact: true }).click();
    assert.match(
      await history.innerText(),
      /not a checked receipt, asset effect or finality proof/i,
    );
    assert.match(await history.innerText(), /Reported block 42/);
    assert.equal(methods.length, 0, "Import never connects, signs or submits automatically");
    type Stage = "overview" | "review" | "executed" | "executed-history";
    const geometry: { stage: Stage; width: number; scroll: number }[] = [];
    async function capture(stage: Stage, widths = [320, 390, 768, 1280]) {
      await widths.reduce(async (previous, width) => {
        await previous;
        await page.setViewportSize({ width, height: 900 });
        if (stage === "review") await fields(page, input.proposal);
        const size = await page.evaluate(() => ({
          width: innerWidth,
          scroll: document.documentElement.scrollWidth,
        }));
        assert.ok(size.scroll <= size.width);
        geometry.push({ stage, ...size });
        await page.screenshot({
          path: join(input.reportDirectory, `safe-import-${stage}-${width}.png`),
          fullPage: true,
        });
      }, Promise.resolve());
    }
    await capture("overview");
    input.phase?.("initial-import-captured");
    input.removeSource();
    const beforeReloadSource = input.sourceCalls().length;
    await page.getByTestId("account-home").click();
    await page.getByTestId("home-view").waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    await page.reload();
    await page.getByTestId("home-view").waitFor();
    assert.equal(
      input.sourceCalls().length,
      beforeReloadSource,
      "Reload does not consult Safe infrastructure",
    );
    await page.getByTestId("saved-safe-card").filter({ hasText: "Imported local Safe" }).click();
    await page.getByTestId("account-overview").waitFor();
    await page
      .getByTestId("token-discovery-error")
      .filter({ hasText: "Token suggestions are unavailable" })
      .waitFor();
    await openActivityCategory(page);
    await mainRow.waitFor();
    assert.equal(
      input.sourceCalls().length,
      beforeReloadSource,
      "Opening a saved Safe does not rescan",
    );
    assert.deepEqual(methods, []);
    const beforeOpenRpc = input.rpcCalls().length;
    await openActivityCategory(page);
    allowReviewDetail = true;
    await mainRow.getByTestId("open-imported-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    if (detailCaptureFailure) throw detailCaptureFailure;
    assert.equal(reviewDetailReads, 1);
    assert.ok(refreshedSource);
    assert.equal(input.sourceCalls().length, beforeReloadSource + 1);
    await fields(page, input.proposal);
    await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    const provenance = page.getByTestId("imported-activity-review");
    await provenance.waitFor();
    assert.match(await provenance.innerText(), /3 invalid/);
    assert.match(await provenance.innerText(), /1 unsupported/);
    assert.match(await provenance.innerText(), /unverified/i);
    await capture("review");
    input.phase?.("review-captured");
    assert.ok(
      input.rpcCalls().length > beforeOpenRpc,
      "Explicit Review consults actual current Safe authority",
    );
    assert.deepEqual(methods, [], "Recovered approvals do not request a new wallet signature");
    const recovered: unknown = JSON.parse(await page.getByTestId("signature-output").inputValue());
    const sorted = (entries: OwnerSignature[]) =>
      entries.slice().sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1));
    assert.deepEqual(
      recovered,
      sorted(input.signatures),
      "Unsupported and invalid candidate claims never count toward quorum",
    );
    const exported = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const exportedPath = await (await exported).path();
    assert.ok(exportedPath);
    assert.deepEqual(
      parseProposal(JSON.parse(await readFile(exportedPath, "utf8"))),
      input.proposal,
    );
    const connect = (await page.getByTestId("execution-connect-wallet").count())
      ? page.getByTestId("execution-connect-wallet")
      : page.getByTestId("connect-wallet");
    await connect.click();
    await page.getByTestId("wallet-option").filter({ hasText: "Legacy browser wallet" }).click();
    await page
      .getByTestId("status-message")
      .filter({ hasText: /network fee payer/i })
      .waitFor();
    const summary = page.getByTestId("simulation-summary");
    await summary.waitFor();
    assert.equal(
      methods.filter((method) => method === "eth_sendTransaction").length,
      0,
      "Automatic preparation never submits before explicit Execute",
    );
    const gas = await summary
      .getByText("Gas limit", { exact: true })
      .locator("..")
      .locator("dd")
      .innerText();
    const gasPrice = await summary
      .getByText("Gas price", { exact: true })
      .locator("..")
      .locator("dd")
      .innerText();
    assert.match(gas, /^[0-9]+ gas units$/);
    assert.match(gasPrice, /^[0-9]+ wei per gas$/);
    reviewedFees = {
      gas: BigInt(gas.replace(" gas units", "")),
      gasPrice: BigInt(gasPrice.replace(" wei per gas", "")),
    };
    await fields(page, input.proposal);
    const balanceReadsBeforeSend = api.filter(
      (entry) => new URL(entry.path, origin).pathname === "/api/balance",
    ).length;
    const safeReadsBeforeSend = api.filter(
      (entry) => new URL(entry.path, origin).pathname === "/api/safe",
    ).length;
    let refreshedBalanceBody: Buffer | undefined;
    let refreshedSafeBody: Buffer | undefined;
    let balanceCaptureFailure: unknown;
    let safeCaptureFailure: unknown;
    let finishBalance: (() => void) | undefined;
    let balanceTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshedBalance = new Promise<void>((done) => {
      finishBalance = done;
    });
    const balancePattern = `${origin}/api/balance?*`;
    const safePattern = `${origin}/api/safe?*`;
    const captureSafe = async (route: Route) => {
      try {
        const url = new URL(route.request().url());
        assert.equal(route.request().method(), "GET");
        assert.deepEqual([...url.searchParams.entries()].sort(), [
          ["address", input.safe],
          ["chainId", "31337"],
        ]);
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10000 });
        const body = await response.body();
        assert.equal(response.status(), 200);
        assert.ok(body.byteLength <= 4096);
        refreshedSafeBody = body;
        await route.fulfill({ response, body });
      } catch (failure) {
        safeCaptureFailure = failure;
        await route.abort();
      }
    };
    const captureBalance = async (route: Route) => {
      try {
        const url = new URL(route.request().url());
        assert.equal(route.request().method(), "GET");
        assert.deepEqual([...url.searchParams.entries()].sort(), [
          ["address", input.safe],
          ["chainId", "31337"],
        ]);
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10000 });
        const body = await response.body();
        assert.equal(response.status(), 200);
        assert.ok(body.byteLength <= 4096);
        // Retain the actual packet before fulfillment, rather than a later CDP body read.
        refreshedBalanceBody = body;
        await route.fulfill({ response, body });
      } catch (failure) {
        balanceCaptureFailure = failure;
        await route.abort();
      } finally {
        clearTimeout(balanceTimer);
        finishBalance?.();
      }
    };
    await page.route(balancePattern, captureBalance);
    await page.route(safePattern, captureSafe);
    balanceTimer = setTimeout(() => {
      balanceCaptureFailure = new Error("Verified native balance response timed out");
      finishBalance?.();
    }, 10000);
    try {
      input.phase?.("execution-submit");
      await page.getByTestId("execute-transaction").click();
      await page.getByTestId("submission-hash").waitFor();
      assert.ok(transactionHash);
      assert.equal(await page.getByTestId("submission-hash").inputValue(), transactionHash);
      assert.equal(methods.filter((method) => method === "eth_sendTransaction").length, 1);
      assert.ok(
        !methods.some((method) =>
          ["eth_signTypedData_v4", "eth_sign", "personal_sign", "wallet_sendTransaction"].includes(
            method,
          ),
        ),
      );
      await page
        .getByTestId("submission-status")
        .filter({ hasText: "Safe execution verified" })
        .waitFor();
      await refreshedBalance;
      if (balanceCaptureFailure) throw balanceCaptureFailure;
      if (safeCaptureFailure) throw safeCaptureFailure;
      await page.getByTestId("safe-nonce").filter({ hasText: /^1$/ }).waitFor();
      input.phase?.("execution-and-header-verified");
    } finally {
      clearTimeout(balanceTimer);
      await page.unroute(balancePattern, captureBalance);
      await page.unroute(safePattern, captureSafe);
    }
    assert.ok(refreshedSafeBody);
    const refreshedSafe = safeStateSchema.parse(JSON.parse(refreshedSafeBody.toString("utf8")));
    assert.equal(refreshedSafe.chainId, input.proposal.chainId);
    assert.equal(refreshedSafe.safe, input.safe);
    assert.equal(refreshedSafe.nonce, "1");
    assert.equal(
      api.filter((entry) => new URL(entry.path, origin).pathname === "/api/safe").length,
      safeReadsBeforeSend + 1,
      "Verified execution refreshes selected Safe state exactly once",
    );
    assert.ok(refreshedBalanceBody);
    const balance = safeBalanceSchema.parse(JSON.parse(refreshedBalanceBody.toString("utf8")));
    assert.equal(balance.safe, input.safe);
    assert.equal(balance.chainId, input.proposal.chainId);
    assert.equal(
      BigInt(balance.balance),
      input.balanceBefore - BigInt(input.proposal.transaction.value),
    );
    assert.equal(
      api.filter((entry) => new URL(entry.path, origin).pathname === "/api/balance").length,
      balanceReadsBeforeSend + 1,
      "Verified execution refreshes only the selected Safe's native balance once",
    );
    assert.equal(
      input.sourceCalls().length,
      3,
      "Review adds one exact-hash source read; simulation and execution never consult the unavailable index",
    );
    assert.equal(
      api.filter((entry) => new URL(entry.path, origin).pathname === "/api/proposal/simulate")
        .length,
      2,
      "One automatic readiness simulation and one mandatory submission recheck",
    );
    assert.equal(
      api.filter((entry) => new URL(entry.path, origin).pathname === "/api/execution").length,
      1,
      "The first actual receipt verifies inclusion without another manual check",
    );
    if (tokenCaptureFailure) throw tokenCaptureFailure;
    if (detailCaptureFailure) throw detailCaptureFailure;
    assert.equal(reviewDetailReads, 1);
    assert.equal(
      expectedTokenFailures.length,
      2,
      "One bounded automatic token-index refusal per page lifetime",
    );
    assert.equal(
      tokenConsoleErrors.length,
      expectedTokenFailures.length,
      "Only the corresponding actual HTTP failures are expected console diagnostics",
    );
    const indexCalls = input
      .rpcCalls()
      .filter((entry) => entry.method === "alchemy_getTokenBalances");
    assert.equal(indexCalls.length, 2);
    assert.ok(
      indexCalls.every(
        (entry) =>
          JSON.stringify(entry.params) === JSON.stringify([input.safe, "erc20", { maxCount: 8 }]),
      ),
    );
    let postExecutionHistory:
      | {
          mined: { transactionHash: Hex; blockNumber: string; blockHash: Hex };
          pages: z.infer<typeof storeSchema>["entries"];
          sourceReads: number;
          explicitClearAndImport: boolean;
          sourceProvenanceVerified: boolean;
          producerBodies: { kind: string; bytes: number }[];
          browserCompletionAtConsumption: { status: string; message?: string };
        }
      | undefined;
    if (input.publishMinedHistory) {
      assert.ok(transactionHash);
      // The index can change only after the actual owned receipt/nonce/effect
      // assertions pass. Existing unavailable-source/default behavior stays intact.
      input.phase?.("publish-mined-history");
      const mined = await input.publishMinedHistory(transactionHash);
      assert.equal(mined.transactionHash, transactionHash);
      input.phase?.("capture-executed");
      await capture("executed", [390, 1280]);
      assert.equal(input.sourceCalls().length, 3);
      const beforeHistoryRpc = input.rpcCalls().length;
      const beforeHistoryMethods = methods.slice();
      const beforeHistorySimulation = api.filter(
        (entry) => new URL(entry.path, origin).pathname === "/api/proposal/simulate",
      ).length;
      const beforeHistoryReceipt = api.filter(
        (entry) => new URL(entry.path, origin).pathname === "/api/execution",
      ).length;
      const handoffDownload = page.waitForEvent("download");
      input.phase?.("download-approval-handoff");
      await page.getByTestId("export-handoff").click();
      const handoffFile = await handoffDownload;
      let handoffPath: string | null;
      try {
        handoffPath = await withinActionDeadline(handoffFile.path(), "Approval handoff download");
      } catch (error) {
        await handoffFile.cancel();
        throw error;
      }
      assert.ok(handoffPath);
      const handoff = parseProposalApprovalHandoff(JSON.parse(await readFile(handoffPath, "utf8")));
      assert.deepEqual(handoff.proposal, input.proposal);
      assert.deepEqual(handoff.approvals, sorted(input.signatures));
      await page
        .getByTestId("approval-message")
        .filter({ hasText: "Proposal and approvals handoff downloaded" })
        .waitFor();
      input.phase?.("approval-handoff-checked");
      await openActivityCategory(page, "history");
      await openActivityStorage(page);
      // Source-end ordinary pages expose no refresh control. Use the actual
      // explicit clear/import UI, never seed or rewrite browser storage.
      await page.getByTestId("clear-safe-activity").click();
      input.phase?.("snapshot-cleared");
      const importHistory = page.getByTestId("continue-safe-activity-history");
      await importHistory.waitFor();
      assert.equal(
        input.sourceCalls().length,
        3,
        "Clearing the local snapshot makes no source request",
      );
      postImportActive = true;
      await page.route(postImportPattern, capturePostImport);
      const loaded = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.origin === origin &&
          url.pathname === "/api/safe-import" &&
          url.searchParams.get("kind") === "pending" &&
          response.request().method() === "GET"
        );
      });
      await importHistory.click();
      input.phase?.("history-import-started");
      const pendingResponse = await loaded;
      assert.equal(pendingResponse.status(), 200);
      input.phase?.("empty-pending-response-headers");
      const completion: { status: "not-observed" | "complete" | "error"; message?: string } = {
        status: "not-observed",
      };
      void pendingResponse.finished().then(
        (settlement: unknown) => {
          if (settlement === null) completion.status = "complete";
          else {
            completion.status = "error";
            completion.message = (
              settlement instanceof Error ? settlement.message : String(settlement)
            ).slice(0, 160);
          }
        },
        (failure: unknown) => {
          completion.status = "error";
          completion.message = (failure instanceof Error ? failure.message : String(failure)).slice(
            0,
            160,
          );
        },
      );
      await withinActionDeadline(
        page.waitForFunction((expectedHash) => {
          const raw = localStorage.getItem("safu.safe-activity.v1");
          if (!raw) return false;
          let storedSnapshot: unknown;
          try {
            storedSnapshot = JSON.parse(raw);
          } catch {
            return false;
          }
          if (!storedSnapshot || typeof storedSnapshot !== "object") return false;
          const entries: unknown = Reflect.get(storedSnapshot, "entries");
          if (!Array.isArray(entries)) return false;
          let pendingConsumed = false,
            historyConsumed = false;
          entries.forEach((candidate: unknown) => {
            if (!candidate || typeof candidate !== "object") return;
            const pageValue: unknown = Reflect.get(candidate, "page");
            if (
              !pageValue ||
              typeof pageValue !== "object" ||
              Reflect.get(pageValue, "status") !== "ok"
            )
              return;
            const rows: unknown = Reflect.get(pageValue, "rows");
            if (!Array.isArray(rows)) return;
            if (Reflect.get(pageValue, "kind") === "pending")
              pendingConsumed = rows.length === 0 && Reflect.get(pageValue, "hasMore") === false;
            if (Reflect.get(pageValue, "kind") === "history")
              historyConsumed = rows.some((candidateRow: unknown) => {
                if (!candidateRow || typeof candidateRow !== "object") return false;
                const original: unknown = Reflect.get(candidateRow, "proposal");
                return (
                  !!original &&
                  typeof original === "object" &&
                  Reflect.get(original, "safeTxHash") === expectedHash
                );
              });
          });
          return pendingConsumed && historyConsumed;
        }, input.proposal.safeTxHash),
        "Actual App Pending/History consumption",
      );
      const browserCompletionAtConsumption = { ...completion };
      if (postImportCaptureFailure) throw postImportCaptureFailure;
      assert.equal(postImportBodies.length, 2);
      input.phase?.("post-execution-pages-consumed");
      await page.getByTestId("continue-safe-activity-pending").waitFor({ state: "detached" });
      const executedRow = page.locator(
        `[data-testid="safe-activity-history"] [data-testid="safe-activity-row"][data-proposal-hash="${input.proposal.safeTxHash}"]`,
      );
      await executedRow.waitFor();
      input.phase?.("executed-history-row-visible");
      const finalText = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
      assert.ok(finalText);
      const finalStore = storeSchema.parse(JSON.parse(finalText));
      const historyPage = finalStore.entries.find((entry) => entry.page.kind === "history")?.page;
      const pendingPage = finalStore.entries.find((entry) => entry.page.kind === "pending")?.page;
      assert.ok(historyPage && pendingPage);
      assert.equal(historyPage.status, "ok");
      assert.equal(historyPage.rows.length, 1);
      const executed = historyPage.rows[0];
      assert.ok(executed);
      assert.deepEqual(executed.proposal, input.proposal);
      assert.equal(executed.source.isExecuted, true);
      assert.equal(executed.source.isSuccessful, true);
      assert.equal(executed.source.transactionHash, mined.transactionHash);
      assert.equal(executed.source.blockNumber, mined.blockNumber);
      assert.equal(executed.source.executionDate, null, "Unknown source timestamp stays unknown");
      assert.equal(pendingPage.status, "ok");
      assert.equal(pendingPage.rows.length, 0);
      assert.equal(pendingPage.hasMore, false);
      assert.equal(historyPage.hasMore, false);
      assert.deepEqual(
        pendingPage,
        postImportBodies.find((entry) => entry.page.kind === "pending")?.page,
      );
      assert.deepEqual(
        historyPage,
        postImportBodies.find((entry) => entry.page.kind === "history")?.page,
      );
      await executedRow.getByTestId("toggle-activity-details").click();
      await executedRow.getByText("Source details", { exact: true }).click();
      assert.match(
        await executedRow.innerText(),
        /not a checked receipt, asset effect or finality proof/i,
      );
      assert.ok((await executedRow.innerText()).includes(mined.transactionHash));
      assert.ok((await executedRow.innerText()).includes(`Reported block ${mined.blockNumber}`));
      assert.equal(await executedRow.getByTestId("open-imported-proposal").count(), 0);
      await capture("executed-history", [390, 1280]);
      input.phase?.("executed-history-captured");
      assert.equal(input.sourceCalls().length, 5);
      assert.equal(
        input.rpcCalls().length,
        beforeHistoryRpc,
        "Local History import adds no chain-authority lookup",
      );
      assert.deepEqual(methods, beforeHistoryMethods);
      assert.equal(
        api.filter((entry) => new URL(entry.path, origin).pathname === "/api/proposal/simulate")
          .length,
        beforeHistorySimulation,
      );
      assert.equal(
        api.filter((entry) => new URL(entry.path, origin).pathname === "/api/execution").length,
        beforeHistoryReceipt,
      );
      postExecutionHistory = {
        mined,
        pages: finalStore.entries,
        sourceReads: 5,
        explicitClearAndImport: true,
        sourceProvenanceVerified: false,
        producerBodies: postImportBodies.map((entry) => ({
          kind: entry.page.kind,
          bytes: entry.bytes,
        })),
        browserCompletionAtConsumption,
      };
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    return {
      reviewRefreshReads: reviewDetailReads,
      refreshedSourceStatus: refreshedSource.status,
      expectedTokenFailures,
      tokenConsoleErrors,
      verifiedNativeBalance: balance.balance,
      verifiedNativeRefreshes: 1,
      verifiedSafeNonce: refreshedSafe.nonce,
      verifiedSafeRefreshes: 1,
      transactionHash,
      api,
      walletMethods: methods,
      geometry,
      originalSourceCalls: beforeReloadSource,
      storedBytes: Buffer.byteLength(storedText),
      recoveredCurrentApprovals: 2,
      invalidClaimedOwnerExcluded: true,
      mismatchedSourceLabelsRejected: 2,
      originalNativeApprovalsPreserved: 1,
      unsupportedApprovalsExcluded: 1,
      ...(postExecutionHistory ? { postExecutionHistory } : {}),
    };
  } catch (error) {
    input.phase?.("browser-failure-artifacts");
    const page = context.pages()[0];
    if (page) {
      if (input.publishMinedHistory) {
        let consumerDiagnostic: unknown;
        try {
          const rawFailureStore = await withinActionDeadline(
            page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
            "History failure store observation",
          );
          const failureStore = rawFailureStore
            ? storeSchema.safeParse(JSON.parse(rawFailureStore))
            : undefined;
          consumerDiagnostic = failureStore?.success
            ? {
                status: "parsed",
                pages: failureStore.data.entries.map((entry) => ({
                  kind: entry.page.kind,
                  status: entry.page.status,
                  rows: entry.page.rows.length,
                  hasMore: entry.page.hasMore,
                })),
              }
            : {
                status: "not-ready",
                issues: failureStore?.error.issues
                  .slice(0, 4)
                  .map((issue) => ({ code: issue.code, path: issue.path })),
              };
        } catch (diagnosticFailure) {
          consumerDiagnostic = {
            status: "unavailable",
            reason:
              diagnosticFailure instanceof Error
                ? diagnosticFailure.name
                : typeof diagnosticFailure,
          };
        }
        console.error(
          JSON.stringify({
            profile: "post-execution-history",
            phase: "browser-consumer-failure",
            producerBodies: postImportBodies.map((entry) => ({
              kind: entry.page.kind,
              bytes: entry.bytes,
              rows: entry.page.rows.length,
            })),
            producerCaptureFailure:
              postImportCaptureFailure instanceof Error
                ? postImportCaptureFailure.message.slice(0, 240)
                : postImportCaptureFailure === undefined
                  ? null
                  : typeof postImportCaptureFailure,
            consumer: consumerDiagnostic,
          }),
        );
      }
      const sourceCalls = input.sourceCalls();
      const rpcCalls = input.rpcCalls();
      const rpcEvidence: ReturnType<Input["rpcCalls"]>[number][] = [];
      let rpcEvidenceBytes = 0;
      for (const packet of rpcCalls) {
        const bytes = Buffer.byteLength(JSON.stringify(packet));
        if (rpcEvidence.length >= 128 || rpcEvidenceBytes + bytes > 65536) break;
        rpcEvidence.push(packet);
        rpcEvidenceBytes += bytes;
      }
      await writeFile(
        join(input.reportDirectory, "failure.json"),
        JSON.stringify(
          {
            api,
            methods,
            errors,
            external,
            reviewDetailReads,
            refreshedSource,
            expectedTokenFailures,
            tokenConsoleErrors,
            sourceCalls: sourceCalls.slice(0, 8),
            sourceCallCount: sourceCalls.length,
            sourceCallsTruncated: sourceCalls.length > 8,
            rpcCalls: rpcEvidence,
            rpcCallCount: rpcCalls.length,
            rpcCallsTruncated: rpcEvidence.length !== rpcCalls.length,
            body: await page.locator("body").innerText(),
          },
          null,
          2,
        ),
      );
      await page.screenshot({ path: join(input.reportDirectory, "failure.png"), fullPage: true });
    }
    throw error;
  } finally {
    input.phase?.("browser-context-closing");
    const page = context.pages()[0];
    if (page) {
      if (postImportActive) await page.unroute(postImportPattern, capturePostImport);
      await page.unroute(detailPattern, captureReviewDetail);
      await page.unroute(tokenPattern, captureTokenRefusal);
    }
    await context.close();
    input.phase?.("browser-context-closed");
  }
}
