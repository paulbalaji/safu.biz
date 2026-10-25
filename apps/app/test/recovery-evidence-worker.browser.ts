import { revealExactTransactionFields } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, Page, Request, Route } from "playwright";
import { toEventSelector, toHex, type Address, type Hex } from "viem";
import {
  browserSimulationResponseSchema,
  safeBalanceSchema,
  encodeExecuteTransaction,
  parseProposal,
  validateAndPackSignatures,
  type BrowserSimulationResponse,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
interface EvidenceFixture {
  evidenceFile: string;
  proposal: SafeProposal;
  signatures: OwnerSignature[];
  evidenceBytes: number;
}
interface RecoveryEvidenceWorkerInput {
  origin: string;
  payer: Address;
  removedOwner: Address;
  reportDirectory: string;
  mainEvidence: EvidenceFixture;
  futureEvidence: EvidenceFixture;
  submit(transaction: { data: Hex; gas: bigint; gasPrice: bigint }): Promise<Hex>;
  removeOwner(): Promise<void>;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function sorted(entries: readonly OwnerSignature[]) {
  return entries.slice().sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1));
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
async function reviewLayout(page: Page, proposal: SafeProposal) {
  return page.evaluate((transactionFields) => {
    const execution = document.querySelector('[data-testid="execution-actions"]');
    const collection = document.querySelector(".approval-collection");
    const evidence = document.querySelector('[data-testid="recovery-evidence"]');
    const hash = document.querySelector('[data-testid="proposal-hash"]');
    const simulate = document.querySelector('[data-testid="simulate-execution"]');
    const owner = document.querySelector('[data-testid="owner-approval"]');
    const ownerDetails = owner?.closest("details");
    const connect = Array.from(execution?.querySelectorAll("button") ?? []).find(
      (button) => button.textContent?.trim() === "Connect wallet for fees",
    );
    const nextAction = connect ?? owner?.querySelector("button");
    const safe = document.querySelector(".review-safe-address");
    return {
      width: innerWidth,
      pageHeight: document.documentElement.scrollHeight,
      executionBeforeCollection: Boolean(
        execution &&
        collection &&
        execution.compareDocumentPosition(collection) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      evidenceBeforeExecution: Boolean(
        evidence &&
        execution &&
        evidence.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      ownerBeforeEvidence: Boolean(
        owner &&
        evidence &&
        owner.compareDocumentPosition(evidence) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      signedFieldsBeforeExecution: transactionFields.every((field) => {
        const element = document.querySelector(`[data-testid="review-${field}"]`);
        return Boolean(
          element &&
          execution &&
          element.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
      safeBeforeExecution: Boolean(
        safe &&
        execution &&
        safe.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      hashBeforeExecution: Boolean(
        hash &&
        execution &&
        hash.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      contextualFeeConnect: Boolean(connect),
      optionalOwnerCollapsed: Boolean(ownerDetails && !ownerDetails.open),
      nextActionLabel: nextAction?.textContent?.trim() ?? null,
      hashToNextActionPixels:
        nextAction && hash
          ? Math.round(nextAction.getBoundingClientRect().top - hash.getBoundingClientRect().bottom)
          : null,
      hashToSimulationPixels:
        simulate && hash && simulate.getClientRects().length > 0
          ? Math.round(simulate.getBoundingClientRect().top - hash.getBoundingClientRect().bottom)
          : null,
    };
  }, Object.keys(proposal.transaction));
}
/** Actual publication evidence and Worker responses; no API/RPC/source mock. */
export async function runRecoveryEvidenceWorkerBrowser(
  browser: Browser,
  input: RecoveryEvidenceWorkerInput,
) {
  const origin = new URL(input.origin).origin;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  await mkdir(input.reportDirectory, { recursive: true });
  const api: { path: string; method: string; body: string | null }[] = [],
    methods: string[] = [],
    errors: string[] = [],
    external: string[] = [];
  let simulation: BrowserSimulationResponse | undefined;
  let transactionHash: Hex | undefined;
  const pages: Page[] = [];
  async function freshPage(cohort: string, canExecute = false) {
    const page = await browser.newPage({ acceptDownloads: true });
    pages.push(page);
    page.setDefaultTimeout(10_000);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": cohort });
    page.on("request", (request: Request) => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith("/api/"))
        api.push({ path, method: request.method(), body: request.postData() });
    });
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin === origin) await route.continue();
      else {
        external.push(route.request().url());
        await route.abort();
      }
    });
    await page.exposeFunction("__safuRecoveryWallet", async (serialized: string) => {
      const request: unknown = JSON.parse(serialized);
      assert.ok(object(request));
      const method = String(request.method);
      methods.push(method);
      assert.equal(canExecute, true, "Evidence opening never requests wallet authority");
      if (method === "eth_accounts" || method === "eth_requestAccounts")
        return JSON.stringify([input.payer]);
      if (method === "eth_chainId") return JSON.stringify("0x7a69");
      assert.equal(method, "eth_sendTransaction", "No signing or fallback method is permitted");
      assert.ok(simulation);
      const packed = await validateAndPackSignatures(
        input.mainEvidence.proposal,
        input.mainEvidence.signatures,
        simulation.state.owners,
        simulation.state.threshold,
      );
      assert.equal(simulation.data, encodeExecuteTransaction(input.mainEvidence.proposal, packed));
      assert.deepEqual(request.params, [
        {
          from: input.payer,
          to: input.mainEvidence.proposal.safe,
          data: simulation.data,
          value: "0x0",
          gas: toHex(BigInt(simulation.gas)),
          gasPrice: toHex(BigInt(simulation.gasPrice)),
          chainId: "0x7a69",
          type: "0x0",
        },
      ]);
      transactionHash = await input.submit({
        data: simulation.data,
        gas: BigInt(simulation.gas),
        gasPrice: BigInt(simulation.gasPrice),
      });
      return JSON.stringify(transactionHash);
    });
    await page.addInitScript(() =>
      Reflect.set(globalThis, "ethereum", {
        async request(request: unknown) {
          const bridge: unknown = Reflect.get(globalThis, "__safuRecoveryWallet");
          if (typeof bridge !== "function") throw new Error("Local recovery wallet missing");
          const result: unknown = await bridge(JSON.stringify(request));
          if (typeof result !== "string") throw new Error("Invalid local wallet response");
          return JSON.parse(result);
        },
        on() {
          return undefined;
        },
        removeListener() {
          return undefined;
        },
      }),
    );
    await page.goto(origin);
    await page.getByTestId("open-transaction-home").click();
    return page;
  }
  async function choose(page: Page, path: string) {
    const before = api.length,
      walletBefore = methods.length;
    await page.getByTestId("proposal-file").setInputFiles(path);
    await page.getByTestId("import-proposal").waitFor({ state: "visible" });
    assert.equal(api.length, before, "Choosing a file performs no network requests");
    assert.equal(methods.length, walletBefore);
  }
  async function reviewed(page: Page, fixture: EvidenceFixture, file = fixture.evidenceFile) {
    const walletBefore = methods.length;
    await choose(page, file);
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    await page.getByTestId("recovery-evidence").waitFor();
    await fields(page, fixture.proposal);
    assert.match(
      (await page.getByTestId("recovery-history-status").textContent()) ?? "",
      /History unverified/,
    );
    assert.equal(
      methods.length,
      walletBefore,
      "Offline recovery and fresh authority inspection never request a wallet",
    );
    const raw = await page.getByTestId("signature-output").inputValue();
    const records: unknown = JSON.parse(raw);
    assert.ok(Array.isArray(records));
    assert.deepEqual(records, sorted(fixture.signatures));
    const bookmarks = await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1"));
    assert.equal(bookmarks, null, "Opening evidence must not silently bookmark its Safe");
  }
  try {
    const first = await freshPage("198.51.100.151");
    await reviewed(first, input.mainEvidence);
    await first
      .locator(".review-approvals")
      .getByRole("group", {
        name: "Collected current-owner approvals: 2; required: 2",
        exact: true,
      })
      .filter({ hasText: "2 / 2" })
      .waitFor();
    const exported = first.waitForEvent("download");
    await first.getByTestId("export-recovery-evidence").click();
    const compactFile = join(input.reportDirectory, "compact-recovered-evidence.json");
    await (await exported).saveAs(compactFile);
    const compact = await readFile(compactFile);
    assert.ok(compact.byteLength <= 1024 * 1024);
    assert.notEqual(compact.at(-1), 10);
    assert.deepEqual(
      JSON.parse(compact.toString("utf8")),
      JSON.parse(await readFile(input.mainEvidence.evidenceFile, "utf8")),
    );
    const geometry: { width: number; scroll: number }[] = [];
    const quorumLayout: Awaited<ReturnType<typeof reviewLayout>>[] = [];
    await [320, 390, 768, 1280].reduce(async (previous, width) => {
      await previous;
      await first.setViewportSize({ width, height: 900 });
      await fields(first, input.mainEvidence.proposal);
      const dimensions = await first.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.ok(dimensions.scroll <= dimensions.width);
      geometry.push(dimensions);
      quorumLayout.push(await reviewLayout(first, input.mainEvidence.proposal));
      await first.screenshot({
        path: join(input.reportDirectory, `recovery-evidence-${width}.png`),
        fullPage: true,
      });
    }, Promise.resolve());
    console.log(JSON.stringify({ phase: "retained-quorum-layout", quorumLayout }));
    assert.ok(
      quorumLayout.every((layout) => layout.executionBeforeCollection),
      "A complete matching recovered quorum places execution before the large approval collection",
    );
    assert.ok(
      quorumLayout.every(
        (layout) =>
          layout.evidenceBeforeExecution &&
          layout.signedFieldsBeforeExecution &&
          layout.safeBeforeExecution &&
          layout.hashBeforeExecution,
      ),
      "All ten signed fields, full Safe/hash and unverified evidence remain before execution",
    );
    assert.ok(quorumLayout.every((layout) => layout.contextualFeeConnect));
    assert.ok(quorumLayout.every((layout) => layout.optionalOwnerCollapsed));
    assert.equal(
      await first.getByTestId("sign-proposal").count(),
      0,
      "File-only recovered quorum has no disconnected signing action",
    );
    assert.equal(
      await first
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      false,
    );
    assert.equal(
      (await first.getByRole("heading", { level: 1 }).textContent())?.trim(),
      "Review transaction",
    );
    const approvalStatus =
      (await first
        .locator(".review-approvals")
        .getByTestId("review-approval-status")
        .textContent()) ?? "";
    assert.match(approvalStatus, /^Current owners checked at block \d+\.$/);
    assert.match(approvalStatus, /block/i);
    assert.equal(
      (
        await first
          .locator(".review-approvals")
          .getByRole("group", {
            name: "Collected current-owner approvals: 2; required: 2",
            exact: true,
          })
          .textContent()
      )?.trim(),
      "2 / 2",
    );
    const optionalApproval = first.getByTestId("owner-approval-disclosure");
    const beforeOptional = api.length;
    await optionalApproval.locator("summary").click();
    assert.equal(await first.getByTestId("sign-proposal").count(), 0);
    assert.equal(
      await first
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
    );
    await fields(first, input.mainEvidence.proposal);
    await optionalApproval.locator("summary").click();
    assert.equal(
      await first
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      false,
    );
    assert.equal(api.length, beforeOptional, "Optional owner actions do not inspect or simulate");
    assert.deepEqual(methods, []);
    await first.close();
    const execute = await freshPage("198.51.100.152", true);
    await reviewed(execute, input.mainEvidence, compactFile);
    await execute
      .locator(".review-approvals")
      .getByRole("group", {
        name: "Collected current-owner approvals: 2; required: 2",
        exact: true,
      })
      .filter({ hasText: "2 / 2" })
      .waitFor();
    const proposalDownload = execute.waitForEvent("download");
    await revealExactTransactionFields(execute);
    await execute.getByTestId("export-proposal").click();
    const proposalPath = await (await proposalDownload).path();
    assert.ok(proposalPath);
    assert.deepEqual(
      parseProposal(JSON.parse(await readFile(proposalPath, "utf8"))),
      input.mainEvidence.proposal,
    );
    const approvalsDownload = execute.waitForEvent("download");
    await execute.getByTestId("export-signature").click();
    const approvalsPath = await (await approvalsDownload).path();
    assert.ok(approvalsPath);
    assert.deepEqual(
      JSON.parse(await readFile(approvalsPath, "utf8")),
      sorted(input.mainEvidence.signatures),
    );
    assert.equal(methods.length, 0);
    assert.equal(await execute.getByTestId("simulate-execution").isDisabled(), true);
    assert.equal(await execute.getByTestId("execute-transaction").isDisabled(), true);
    assert.equal(
      api.filter((request) => request.path === "/api/proposal/simulate").length,
      0,
      "Recovered quorum without a fee payer never prepares automatically",
    );
    const beforeConnect = api.length;
    let finish: ((value: Buffer) => void) | undefined, fail: ((error: unknown) => void) | undefined;
    const captured = new Promise<Buffer>((done, reject) => {
      finish = done;
      fail = reject;
    });
    const pattern = `${origin}/api/proposal/simulate`;
    const capture = async (route: Route) => {
      try {
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 15_000 });
        const body = await response.body();
        assert.equal(response.status(), 200);
        assert.ok(body.byteLength <= 1_048_576);
        await route.fulfill({ response, body });
        finish?.(body);
      } catch (error) {
        fail?.(error);
        await route.abort();
      }
    };
    await execute.route(pattern, capture);
    const timer = setTimeout(
      () => fail?.(new Error("Recovery execution simulation timed out")),
      20_000,
    );
    try {
      await execute
        .getByTestId("execution-actions")
        .getByRole("button", { name: "Connect wallet for fees", exact: true })
        .click();
      await execute
        .getByTestId("wallet-option")
        .filter({ hasText: "Legacy browser wallet" })
        .click();
      await execute
        .getByTestId("status-message")
        .filter({ hasText: /network fee payer/i })
        .waitFor();
      assert.equal(
        (
          await execute
            .getByTestId("execution-actions")
            .locator(".execution-sender code")
            .textContent()
        )?.trim(),
        input.payer,
        "The unrelated fee payer is shown in full before simulation",
      );
      const body = await captured;
      simulation = browserSimulationResponseSchema.parse(JSON.parse(body.toString("utf8")));
      assert.equal(simulation.state.contractHash, input.mainEvidence.proposal.safeTxHash);
      assert.equal(simulation.sender, input.payer);
      assert.ok(
        !simulation.state.owners.some((owner) => owner.toLowerCase() === input.payer.toLowerCase()),
      );
      await execute.getByTestId("simulation-summary").waitFor();
      assert.match(
        (await execute.getByTestId("execute-transaction").getAttribute("class")) ?? "",
        /button-dark/,
      );
      assert.doesNotMatch(
        (await execute.getByTestId("simulate-execution").getAttribute("class")) ?? "",
        /button-dark/,
      );
      await fields(execute, input.mainEvidence.proposal);
      assert.equal(
        methods.filter((method) => method === "eth_sendTransaction").length,
        0,
        "Automatic readiness checks never submit before explicit Execute",
      );
      const connecting = api.slice(beforeConnect);
      assert.deepEqual(
        connecting.map((request) => request.path).toSorted(),
        ["/api/safe", "/api/proposal/inspect", "/api/proposal/simulate"].toSorted(),
        "Connection keeps one fresh Safe read plus exactly one automatic inspection/simulation and no discovery",
      );
    } finally {
      clearTimeout(timer);
      await execute.unroute(pattern, capture);
    }
    await execute
      .getByTestId("recovery-history-status")
      .filter({ hasText: "History unverified" })
      .waitFor();
    let refreshedBalanceBody: Buffer | undefined;
    let balanceCaptureFailure: unknown;
    let finishBalance: (() => void) | undefined;
    let balanceTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshedBalance = new Promise<void>((done) => {
      finishBalance = done;
    });
    const balancePattern = `${origin}/api/balance?*`;
    const captureBalance = async (route: Route) => {
      try {
        const url = new URL(route.request().url());
        assert.equal(route.request().method(), "GET");
        assert.deepEqual([...url.searchParams.entries()].sort(), [
          ["address", input.mainEvidence.proposal.safe],
          ["chainId", "31337"],
        ]);
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 10000 });
        const body = await response.body();
        assert.equal(response.status(), 200);
        assert.ok(body.byteLength <= 4096);
        // Retain the real packet before fulfillment: CDP may evict its body after UI context changes.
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
    await execute.route(balancePattern, captureBalance);
    balanceTimer = setTimeout(() => {
      balanceCaptureFailure = new Error("Verified native balance response timed out");
      finishBalance?.();
    }, 10000);
    try {
      await execute.getByTestId("execute-transaction").click();
      await execute.getByTestId("submission-hash").waitFor();
      assert.ok(transactionHash);
      assert.equal(await execute.getByTestId("submission-hash").inputValue(), transactionHash);
      assert.equal(methods.filter((method) => method === "eth_sendTransaction").length, 1);
      assert.ok(
        !methods.some((method) =>
          ["personal_sign", "eth_sign", "eth_signTypedData_v4", "wallet_sendTransaction"].includes(
            method,
          ),
        ),
      );
      await execute
        .getByTestId("submission-status")
        .filter({ hasText: "Safe execution verified" })
        .waitFor();
      await refreshedBalance;
      if (balanceCaptureFailure) throw balanceCaptureFailure;
      assert.ok(refreshedBalanceBody);
      const balance = safeBalanceSchema.parse(JSON.parse(refreshedBalanceBody.toString("utf8")));
      assert.equal(balance.chainId, input.mainEvidence.proposal.chainId);
      assert.equal(balance.safe, input.mainEvidence.proposal.safe);
      assert.equal(
        balance.balance,
        "9999999999999000",
        "The fixture's funded 10^16 wei Safe reflects exactly its signed 1000 wei payment after verified inclusion",
      );
    } finally {
      clearTimeout(balanceTimer);
      await execute.unroute(balancePattern, captureBalance);
    }
    await execute.close();
    const future = await freshPage("198.51.100.153");
    await reviewed(future, input.futureEvidence);
    await future.getByTestId("approval-queued").waitFor();
    assert.equal(
      await future.getByTestId("sign-proposal").count(),
      0,
      "Disconnected queued recovery has no signing action",
    );
    assert.equal(
      await future
        .getByRole("region", { name: "Owner approval", exact: true })
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
    );
    assert.equal(await future.getByTestId("simulate-execution").isDisabled(), true);
    const futureLayout = await reviewLayout(future, input.futureEvidence.proposal);
    assert.equal(
      futureLayout.executionBeforeCollection,
      false,
      "A historical quorum at a future nonce does not promote execution",
    );
    assert.equal(
      futureLayout.ownerBeforeEvidence,
      true,
      "A queued proposal keeps its primary owner action before historical evidence",
    );
    assert.equal((await future.getByTestId("review-nonce").textContent())?.trim(), "1");
    await future.close();
    await input.removeOwner();
    const removed = await freshPage("198.51.100.154");
    await reviewed(removed, input.futureEvidence);
    await removed
      .locator(".review-approvals")
      .getByRole("group", {
        name: "Collected current-owner approvals: 1; required: 2",
        exact: true,
      })
      .filter({ hasText: "1 / 2" })
      .waitFor();
    assert.equal(await removed.getByTestId("approval-stale").count(), 0);
    const excluded = removed.getByTestId("retained-approvals");
    assert.ok((await excluded.textContent())?.includes(input.removedOwner));
    assert.match((await excluded.textContent()) ?? "", /Not a current owner; excluded/);
    assert.equal(await removed.getByTestId("simulate-execution").isDisabled(), true);
    const removedLayout = await reviewLayout(removed, input.futureEvidence.proposal);
    assert.equal(
      removedLayout.executionBeforeCollection,
      false,
      "A matching nonce with an excluded former owner retains the owner-first flow",
    );
    assert.equal(
      removedLayout.ownerBeforeEvidence,
      true,
      "An incomplete current quorum keeps its primary owner action before historical evidence",
    );
    assert.equal((await removed.getByTestId("review-nonce").textContent())?.trim(), "1");
    const currentDownload = removed.waitForEvent("download");
    await removed.getByTestId("export-signature").click();
    const currentPath = await (await currentDownload).path();
    assert.ok(currentPath);
    assert.deepEqual(
      JSON.parse(await readFile(currentPath, "utf8")),
      sorted(input.futureEvidence.signatures.filter((entry) => entry.owner !== input.removedOwner)),
    );
    const historicalDownload = removed.waitForEvent("download");
    await removed.getByTestId("export-recovery-evidence").click();
    const historicalPath = await (await historicalDownload).path();
    assert.ok(historicalPath);
    assert.deepEqual(
      JSON.parse(await readFile(historicalPath, "utf8")),
      JSON.parse(await readFile(input.futureEvidence.evidenceFile, "utf8")),
      "Evidence download retains the removed owner's historical bytes",
    );
    await removed.close();
    const malformed = await freshPage("198.51.100.155");
    const corrupt: unknown = JSON.parse(compact.toString("utf8"));
    assert.ok(object(corrupt) && Array.isArray(corrupt.receipts));
    let changed = false;
    let signaturesSeen = 0;
    for (const entry of corrupt.receipts) {
      assert.ok(object(entry) && object(entry.receipt) && Array.isArray(entry.receipt.logs));
      for (const log of entry.receipt.logs) {
        assert.ok(object(log));
        if (
          Array.isArray(log.topics) &&
          log.topics.length === 4 &&
          log.topics[0] ===
            toEventSelector("EoaSignaturePublishedV1(address,bytes32,address,bytes)") &&
          log.topics[2] === input.mainEvidence.proposal.safeTxHash
        ) {
          signaturesSeen += 1;
          if (signaturesSeen === 2) {
            log.topics[3] = `0x${input.payer.slice(2).toLowerCase().padStart(64, "0")}`;
            changed = true;
          }
        }
      }
    }
    assert.equal(changed, true);
    const beforeMalformed = api.length;
    await malformed.getByTestId("proposal-file").setInputFiles({
      name: "false-claimed-owner.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(corrupt)),
    });
    await malformed.getByTestId("import-proposal").click();
    await malformed.getByTestId("app-error").waitFor();
    assert.equal(await malformed.getByTestId("transaction-review").count(), 0);
    assert.equal(await malformed.getByTestId("recovery-evidence").count(), 0);
    assert.equal(
      api.length,
      beforeMalformed,
      "Invalid evidence queues no fresh authority work or partial record admission",
    );
    await malformed.close();
    const cancelled = await freshPage("198.51.100.156");
    await choose(cancelled, compactFile);
    let ready: (() => void) | undefined,
      release: (() => void) | undefined,
      done: (() => void) | undefined;
    let heldFailure: unknown;
    const started = new Promise<void>((resolveReady) => {
        ready = resolveReady;
      }),
      held = new Promise<void>((resolveHeld) => {
        release = resolveHeld;
      }),
      completed = new Promise<void>((resolveDone) => {
        done = resolveDone;
      });
    const inspectPattern = `${origin}/api/proposal/inspect`;
    const hold = async (route: Route) => {
      try {
        const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 15_000 });
        const body = await response.body();
        assert.equal(response.status(), 200);
        assert.ok(body.byteLength <= 1_048_576);
        ready?.();
        await held;
        await route.fulfill({ response, body });
      } catch (error) {
        heldFailure = error;
        ready?.();
      } finally {
        done?.();
      }
    };
    await cancelled.route(inspectPattern, hold);
    const heldTimer = setTimeout(() => {
      heldFailure = new Error("Held evidence inspection timed out");
      ready?.();
      release?.();
    }, 20_000);
    try {
      await Promise.all([cancelled.getByTestId("import-proposal").click(), started]);
      if (heldFailure) throw heldFailure;
      await cancelled.getByTestId("import-proposal-back").click();
      await cancelled.getByTestId("home-view").waitFor();
      release?.();
      await completed;
      if (heldFailure) throw heldFailure;
      await cancelled.evaluate(
        () =>
          new Promise<void>((resolveFrames) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolveFrames())),
          ),
      );
      assert.equal(await cancelled.getByTestId("transaction-review").count(), 0);
      assert.equal(await cancelled.getByTestId("recovery-evidence").count(), 0);
    } finally {
      clearTimeout(heldTimer);
      release?.();
      await cancelled.unroute(inspectPattern, hold);
    }
    await cancelled.close();
    assert.equal(methods.filter((method) => method === "eth_sendTransaction").length, 1);
    assert.equal(
      api.filter((request) => request.path === "/api/proposal/simulate").length,
      2,
      "One automatic readiness simulation and the unchanged mandatory execution recheck only",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.ok(
      api.every((request) =>
        [
          "/api/chains",
          "/api/proposal/inspect",
          "/api/safe",
          "/api/balance",
          "/api/proposal/simulate",
          "/api/execution",
        ].includes(request.path),
      ),
      `No receipt/source/history API is introduced: ${JSON.stringify(api.map((request) => request.path))}`,
    );
    assert.equal(
      api.filter((request) => request.path === "/api/balance").length,
      5,
      "Four admitted review contexts and one exact verified receipt refresh the balance; invalid/cancelled evidence does not",
    );
    const inspections = api.filter((request) => request.path === "/api/proposal/inspect");
    assert.ok(inspections.length >= 6);
    assert.ok(
      inspections.every(
        (request) => request.method === "POST" && parseProposal(JSON.parse(request.body ?? "null")),
      ),
    );
    return {
      transactionHash,
      compactEvidenceBytes: compact.byteLength,
      methods,
      api,
      geometry,
      quorumLayout,
      quorumAwareActions: {
        contextualFeeConnect: true,
        optionalOwnerDisclosureInitiallyCollapsed: true,
        mountedSigningControls: 1,
        automaticReadinessSimulations: 1,
        mandatorySubmissionRechecks: 1,
        verifiedNativeRefreshes: 1,
        walletSubmissions: 1,
        unrelatedPayer: input.payer,
        extraSigningRequests: 0,
      },
      offlineHistoryUnverified: true,
      originalInputsAbsent: true,
      futureNonceUnchanged: true,
      removedOwnerExcludedWithMatchingNonce: true,
      malformedEvidenceAtomicRefusal: true,
      lateInspectionDiscarded: true,
      simulation,
    };
  } catch (error) {
    const page = pages.find((candidate) => !candidate.isClosed());
    if (page)
      await page.screenshot({
        path: join(input.reportDirectory, "recovery-evidence-failure.png"),
        fullPage: true,
      });
    console.error(
      JSON.stringify({
        api,
        methods,
        body: page ? await page.locator("main").innerText() : undefined,
      }),
    );
    throw error;
  } finally {
    await Promise.all(pages.filter((page) => !page.isClosed()).map((page) => page.close()));
  }
}
