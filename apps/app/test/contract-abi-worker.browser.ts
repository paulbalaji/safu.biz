import {
  revealDecodingOptions,
  revealExactTransactionFields,
  openTransactionAction,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Request, Route } from "playwright";
import {
  contractAbiEvidenceSchema,
  browserSimulationResponseSchema,
  createProposal,
  encodeExecuteTransaction,
  parseProposal,
  safeStateSchema,
  validateAndPackSignatures,
  type BrowserSimulationResponse,
  type ContractAbiEvidence,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import { encodeFunctionData, parseAbi, toHex, zeroAddress, type Address, type Hex } from "viem";
import { setTimeout as delay } from "node:timers/promises";

// The local Anvil has no Alchemy index. Validate each real, scoped refusal
// before accepting its browser resource diagnostic; all other errors stay fatal.
async function observeUnavailableTokenIndex(page: Page, input: ContractAbiWorkerBrowserInput) {
  const observed: string[] = [];
  const failures: unknown[] = [];
  const pattern = `${new URL(input.origin).origin}/api/token-discovery?*`;
  const capture = async (route: Route) => {
    try {
      const url = new URL(route.request().url());
      assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "safe"]);
      assert.equal(url.searchParams.get("chainId"), String(input.chainId));
      assert.equal(url.searchParams.get("safe"), input.safe);
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0, timeout: 15000 });
      const body = await response.body();
      assert.equal(response.status(), 502);
      assert.ok(body.byteLength < 4096);
      assert.deepEqual(JSON.parse(body.toString("utf8")), {
        error: {
          code: "token_discovery_unavailable",
          message: "Token suggestions are unavailable. You can still track a token by address.",
        },
      });
      observed.push(input.safe);
      await route.fulfill({ response, body });
    } catch (failure) {
      failures.push(failure);
      await route.abort();
    }
  };
  await page.route(pattern, capture);
  return {
    async settled() {
      const response = await page.waitForResponse((candidate) => {
        const url = new URL(candidate.url());
        return (
          url.origin === new URL(input.origin).origin &&
          url.pathname === "/api/token-discovery" &&
          url.searchParams.get("chainId") === String(input.chainId) &&
          url.searchParams.get("safe") === input.safe &&
          candidate.request().method() === "GET"
        );
      });
      assert.equal(response.status(), 502);
      assert.deepEqual(failures, []);
      assert.deepEqual(observed, [input.safe]);
      // The proxy validated the complete body; this proves the app consumed it.
      // Playwright's finished() signal can remain pending for this fulfilled 502.
      await page.getByTestId("token-discovery-error").waitFor();
    },
    errors() {
      assert.deepEqual(failures, []);
      assert.deepEqual(observed, [input.safe], "One automatic first-page attempt for this account");
      return ["Failed to load resource: the server responded with a status of 502 (Bad Gateway)"];
    },
    dispose() {
      return page.unroute(pattern, capture);
    },
  };
}

export interface ContractAbiWorkerBrowserInput {
  origin: string;
  safe: Address;
  token: Address;
  chainId: number;
  reportDirectory: string;
  expectedEvidence: ContractAbiEvidence;
  recipient?: Address;
}

interface GuidedContractWorkerInput extends ContractAbiWorkerBrowserInput {
  payer: Address;
  approvals(proposal: SafeProposal): Promise<OwnerSignature[]>;
  submit(transaction: { data: Hex; gas: bigint; gasPrice: bigint }): Promise<Hex>;
  rpcCalls(): readonly { method: string; params?: unknown[] | undefined }[];
}

/** A source response is mocked by the launcher; all app APIs, RPC and wallet submission are real. */
export async function runGuidedContractWorkerBrowser(page: Page, input: GuidedContractWorkerInput) {
  const tokenIndex = await observeUnavailableTokenIndex(page, input);
  const origin = new URL(input.origin).origin;
  const apiRequests: string[] = [];
  const abiTargets: string[] = [];
  const walletMethods: string[] = [];
  const errors: string[] = [];
  const external: string[] = [];
  let reviewed: SafeProposal | undefined;
  let simulation: BrowserSimulationResponse | undefined;
  let packed: Hex | undefined;
  let accepted: Hex | undefined;
  const onRequest = (request: Request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) apiRequests.push(url.pathname);
    if (url.pathname === "/api/contract-abi")
      abiTargets.push(url.searchParams.get("address") ?? "");
  };
  const onError = (error: Error) => errors.push(error.message);
  const onConsole = (message: { type(): string; text(): string }) => {
    if (message.type() === "error") errors.push(message.text());
  };
  const blockExternal = async (route: Route) => {
    if (new URL(route.request().url()).origin === origin) await route.fallback();
    else {
      external.push(route.request().url());
      await route.abort();
    }
  };
  page.on("request", onRequest);
  page.on("pageerror", onError);
  page.on("console", onConsole);
  await page.route("**/*", blockExternal);
  page.setDefaultTimeout(10_000);
  await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "198.51.100.81" });
  await page.exposeFunction("__safuContractWallet", async (serialized: string) => {
    const request: unknown = JSON.parse(serialized);
    assert.ok(typeof request === "object" && request !== null && "method" in request);
    assert.equal(typeof request.method, "string");
    const method = String(request.method);
    walletMethods.push(method);
    if (method === "eth_accounts" || method === "eth_requestAccounts")
      return JSON.stringify([input.payer]);
    if (method === "eth_chainId") return JSON.stringify(toHex(input.chainId));
    assert.equal(method, "eth_sendTransaction", "No signing, fallback or arbitrary wallet method");
    assert.ok(reviewed && simulation && packed && "params" in request);
    assert.equal(simulation.data, encodeExecuteTransaction(reviewed, packed));
    assert.deepEqual(request.params, [
      {
        from: input.payer,
        to: input.safe,
        data: simulation.data,
        value: "0x0",
        gas: toHex(BigInt(simulation.gas)),
        gasPrice: toHex(BigInt(simulation.gasPrice)),
        chainId: toHex(input.chainId),
        type: "0x0",
      },
    ]);
    accepted = await input.submit({
      data: simulation.data,
      gas: BigInt(simulation.gas),
      gasPrice: BigInt(simulation.gasPrice),
    });
    return JSON.stringify(accepted);
  });
  await page.addInitScript(() => {
    Reflect.set(globalThis, "ethereum", {
      async request(request: unknown) {
        const bridge: unknown = Reflect.get(globalThis, "__safuContractWallet");
        if (typeof bridge !== "function") throw new Error("Local contract wallet missing");
        const response: unknown = await bridge(JSON.stringify(request));
        if (typeof response !== "string") throw new Error("Local wallet response invalid");
        return JSON.parse(response);
      },
    });
  });
  try {
    await page.goto(origin);
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("Contract fixture treasury");
    await page.getByTestId("chain-select").selectOption(String(input.chainId));
    await page.getByTestId("safe-address").fill(input.safe);
    // Settle the expected optional refusal before composition hides Overview.
    await Promise.all([tokenIndex.settled(), page.getByTestId("load-safe").click()]);
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    const stateResponse = await page.request.get(
      `${origin}/api/safe?${new URLSearchParams({ chainId: String(input.chainId), address: input.safe })}`,
    );
    const state = safeStateSchema.parse(await stateResponse.json());
    const quiet = apiRequests.length;
    // This actual user entry is deliberately absent in the pre-feature app.
    await openTransactionAction(page, "interact-with-contract");
    await page.getByTestId("contract-target").fill(input.token);
    assert.equal(apiRequests.length, quiet, "Opening and typing have no API work");
    assert.deepEqual(walletMethods, [], "Guided contract composition has no wallet authority");
    const lookupStart = input.rpcCalls().length;
    await page.getByTestId("lookup-contract-functions").click();
    await page.getByTestId("contract-function").waitFor();
    assert.deepEqual(
      input
        .rpcCalls()
        .slice(lookupStart)
        .map((packet) => packet.method),
      ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getBlockByNumber"],
      "Explicit guided lookup uses the existing four real RPC reads",
    );
    const afterLookup = apiRequests.length;
    await page.getByTestId("contract-function").selectOption("changeMetadata(uint8,string)");
    await page.getByTestId("contract-argument-0").fill("256");
    await page.getByTestId("contract-argument-1").fill("NEXT");
    if (!(await page.getByTestId("review-contract-transaction").isDisabled())) {
      await page.getByTestId("review-contract-transaction").click();
      await page.getByTestId("contract-review-error").waitFor();
    }
    assert.equal(
      apiRequests.length,
      afterLookup,
      "An out-of-range uint8 does not reach inspection",
    );
    await page.getByTestId("contract-argument-0").fill("8");
    assert.deepEqual(walletMethods, []);
    assert.equal(apiRequests.length, afterLookup, "Selecting and editing arguments is local");
    const proposal = createProposal({
      chainId: input.chainId,
      safe: input.safe,
      transaction: {
        to: input.token,
        value: "0",
        data: encodeFunctionData({
          abi: parseAbi(["function changeMetadata(uint8 nextDecimals,string nextSymbol)"]),
          args: [8, "NEXT"],
        }),
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: state.nonce,
      },
    });
    await page.getByTestId("review-contract-transaction").click();
    await page.getByTestId("transaction-review").waitFor();
    await assertSignedFields(page, proposal);
    const frozenCandidate = page
      .getByTestId("contract-abi-candidate")
      .filter({ hasText: "changeMetadata" });
    await frozenCandidate.waitFor();
    assert.equal(await frozenCandidate.locator(":scope > summary").count(), 0);
    assert.deepEqual(
      await frozenCandidate.locator("dl > div").evaluateAll((elements) =>
        elements.map((element) => ({
          name: element.querySelector("dt")?.textContent?.trim().replace(/\s+/g, " "),
          value: element.querySelector("pre")?.textContent?.trim(),
        })),
      ),
      [
        { name: "nextDecimals uint8", value: "8" },
        { name: "nextSymbol string", value: '"NEXT"' },
      ],
    );
    const beforeEdit = apiRequests.length;
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("contract-interaction").waitFor();
    assert.equal(await page.getByTestId("contract-target").inputValue(), input.token);
    assert.equal(
      await page.getByTestId("contract-function").inputValue(),
      "changeMetadata(uint8,string)",
    );
    assert.equal(await page.getByTestId("contract-argument-0").inputValue(), "8");
    assert.equal(await page.getByTestId("contract-argument-1").inputValue(), "NEXT");
    assert.equal(apiRequests.length, beforeEdit, "Edit preserves the frozen draft without reads");
    await page.getByTestId("contract-source").locator("summary").click();
    const frozenSource = await page.getByTestId("contract-source").innerText();
    assert.ok(frozenSource.includes(input.expectedEvidence.blockHash));
    assert.ok(frozenSource.includes(input.expectedEvidence.runtimeCodeHash));
    assert.ok(frozenSource.includes(input.expectedEvidence.abiDigest));
    await delay(1100);
    const refreshStart = input.rpcCalls().length;
    const freshResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/contract-abi",
    );
    await page.getByTestId("lookup-contract-functions").click();
    assert.equal((await freshResponse).status(), 200);
    await page.getByTestId("contract-function").waitFor();
    assert.equal(await page.getByTestId("contract-function").inputValue(), "");
    assert.equal(await page.getByTestId("contract-argument-0").count(), 0);
    assert.deepEqual(
      input
        .rpcCalls()
        .slice(refreshStart)
        .map((packet) => packet.method),
      ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getBlockByNumber"],
    );
    await page.getByTestId("contract-function").selectOption("changeMetadata(uint8,string)");
    await page.getByTestId("contract-argument-0").fill("8");
    await page.getByTestId("contract-argument-1").fill("NEXT");
    await page.getByTestId("review-contract-transaction").click();
    await page.getByTestId("transaction-review").waitFor();
    await assertSignedFields(page, proposal);
    const downloaded = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const file = await (await downloaded).path();
    assert.ok(file);
    reviewed = parseProposal(JSON.parse(await readFile(file, "utf8")));
    assert.deepEqual(reviewed, proposal);
    const approvals = await input.approvals(reviewed);
    assert.equal(approvals.length, 2);
    packed = await validateAndPackSignatures(reviewed, approvals, state.owners, state.threshold);
    await page.getByTestId("approval-files").setInputFiles({
      name: "local-contract-quorum.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(approvals)),
    });
    await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    const originalApprovalBytes = await page.getByTestId("signature-output").inputValue();
    assert.deepEqual(
      JSON.parse(originalApprovalBytes),
      approvals.toSorted((left, right) =>
        left.owner.toLowerCase().localeCompare(right.owner.toLowerCase()),
      ),
    );
    assert.equal(apiRequests.filter((path) => path === "/api/contract-abi").length, 2);
    assert.equal(
      await page.getByTestId("lookup-contract-abi").count(),
      0,
      "A signed guided review has frozen source evidence; refresh requires Edit",
    );
    await assertSignedFields(page, proposal);
    assert.ok((await page.getByTestId("approval-count").textContent())?.includes("2 / 2"));
    assert.deepEqual(
      walletMethods,
      [],
      "ABI refresh cannot request authority or rewrite approvals",
    );
    const geometry: { width: number; scroll: number }[] = [];
    await [320, 390, 768, 1280].reduce(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 900 });
      await assertSignedFields(page, proposal);
      const bounds = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.ok(bounds.scroll <= bounds.width, `Guided review overflows at ${width}`);
      geometry.push(bounds);
      await page.screenshot({
        path: join(input.reportDirectory, `guided-contract-${width}.png`),
        fullPage: true,
      });
    }, Promise.resolve());
    await page.getByTestId("connect-wallet").click();
    await page.getByTestId("wallet-option").filter({ hasText: "Legacy browser wallet" }).click();
    await page
      .getByTestId("status-message")
      .filter({ hasText: /network fee payer/i })
      .waitFor();

    // Capture the real response once before fulfilling it to Chromium; no CDP body retention assumption.
    let complete: ((value: { status: number; body: Buffer }) => void) | undefined;
    let fail: ((failure: unknown) => void) | undefined;
    const captured = new Promise<{ status: number; body: Buffer }>((done, reject) => {
      complete = done;
      fail = reject;
    });
    const pattern = `${origin}/api/proposal/simulate`;
    const capture = async (route: Route) => {
      try {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        const body = await response.body();
        assert.ok(body.byteLength <= 1_048_576);
        await route.fulfill({ response, body });
        assert.ok(complete);
        complete({ status: response.status(), body });
      } catch (error) {
        fail?.(error);
        await route.abort();
      }
    };
    await page.route(pattern, capture);
    const timer = setTimeout(
      () => fail?.(new Error("Contract simulation capture timed out")),
      20_000,
    );
    try {
      const [, response] = await Promise.all([
        page.getByTestId("simulate-execution").click(),
        captured,
      ]);
      assert.equal(response.status, 200);
      simulation = browserSimulationResponseSchema.parse(
        JSON.parse(response.body.toString("utf8")),
      );
      assert.equal(simulation.data, encodeExecuteTransaction(proposal, packed));
      assert.equal(simulation.sender, input.payer);
      assert.equal(simulation.state.contractHash, proposal.safeTxHash);
      await page.getByTestId("simulation-summary").waitFor();
    } finally {
      clearTimeout(timer);
      await page.unroute(pattern, capture);
    }
    const refreshedBalance = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        url.pathname === "/api/balance" &&
        url.searchParams.get("address") === input.safe &&
        response.status() === 200
      );
    });
    await page.getByTestId("execute-transaction").click();
    await page.getByTestId("submission-hash").waitFor();
    assert.ok(accepted);
    assert.equal(await page.getByTestId("submission-hash").inputValue(), accepted);
    assert.equal(walletMethods.filter((method) => method === "eth_sendTransaction").length, 1);
    assert.ok(
      !walletMethods.some((method) =>
        ["wallet_sendTransaction", "personal_sign", "eth_signTypedData_v4", "eth_sign"].includes(
          method,
        ),
      ),
    );
    await page
      .getByTestId("submission-status")
      .filter({ hasText: "Safe execution verified" })
      .waitFor();
    await refreshedBalance;
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>("[data-testid=check-submission]")?.disabled,
    );
    const walletAfterExecution = walletMethods.length;
    await assertSignedFields(page, proposal);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    assert.equal(await page.getByTestId("signature-output").inputValue(), originalApprovalBytes);
    const submittedReference = await page.getByTestId("submitted-transaction").innerText();
    assert.ok(submittedReference.includes(input.safe));
    assert.equal(await page.getByTestId("submission-hash").inputValue(), accepted);
    const beforeExitApi = apiRequests.length;
    await page.getByTestId("account-home").click();
    await page.getByTestId("review-exit-dialog").waitFor();
    await assertSignedFields(page, proposal);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    assert.equal(await page.getByTestId("signature-output").inputValue(), originalApprovalBytes);
    assert.equal(await page.getByTestId("submitted-transaction").innerText(), submittedReference);
    assert.equal(await page.getByTestId("submission-hash").inputValue(), accepted);
    assert.equal(apiRequests.length, beforeExitApi, "Opening the exit guard makes no API request");
    assert.equal(
      walletMethods.length,
      walletAfterExecution,
      "The exit guard never calls the wallet",
    );
    await page.getByTestId("leave-review").click();
    await page.getByTestId("home-view").waitFor();
    assert.equal(await page.getByTestId("submitted-transaction").innerText(), submittedReference);
    assert.equal(await page.getByTestId("submission-hash").inputValue(), accepted);
    assert.equal(apiRequests.length, beforeExitApi, "Confirmed review exit is local");
    assert.equal(
      walletMethods.length,
      walletAfterExecution,
      "Leaving never resubmits to the wallet",
    );
    await page
      .locator(`[data-testid="saved-safe-card"][data-safe-address="${input.safe}"]`)
      .click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await openTransactionAction(page, "interact-with-contract");
    await page.getByTestId("contract-target").fill(input.token);
    await page.getByTestId("contract-function").waitFor();
    assert.deepEqual(
      abiTargets,
      [input.token, input.token],
      "The reopened composer reuses cached target evidence before explicit refresh tests",
    );
    // Release a real Worker response only after cancellation/context change.
    // No app API response or RPC result is substituted by this delivery gate.
    async function lateLookup(invalidate: () => Promise<void>) {
      await delay(1100);
      let release: (() => void) | undefined;
      let ready: (() => void) | undefined;
      let done: (() => void) | undefined;
      let failure: unknown;
      const held = new Promise<void>((finish) => {
        release = finish;
      });
      const started = new Promise<void>((finish) => {
        ready = finish;
      });
      const completed = new Promise<void>((finish) => {
        done = finish;
      });
      const heldPattern = `${origin}/api/contract-abi?*`;
      const hold = async (route: Route) => {
        try {
          const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 10_000 });
          const body = await response.body();
          assert.equal(response.status(), 200);
          assert.ok(body.byteLength <= 262_144);
          ready?.();
          await held;
          await route.fulfill({ response, body });
        } catch (error) {
          failure = error;
          ready?.();
        } finally {
          done?.();
        }
      };
      await page.route(heldPattern, hold);
      const timeout = setTimeout(() => {
        failure = new Error("Held ABI lookup timed out");
        ready?.();
        release?.();
      }, 15_000);
      try {
        await Promise.all([page.getByTestId("lookup-contract-functions").click(), started]);
        if (failure) throw failure;
        await invalidate();
        release?.();
        await completed;
        if (failure) throw failure;
        await page.evaluate(
          () =>
            new Promise<void>((finish) =>
              requestAnimationFrame(() => requestAnimationFrame(() => finish())),
            ),
        );
      } finally {
        clearTimeout(timeout);
        release?.();
        await page.unroute(heldPattern, hold);
      }
    }
    await lateLookup(async () => {
      await page.getByTestId("connect-wallet").click();
      await page.getByTestId("wallet-chooser").waitFor();
    });
    await page.getByTestId("wallet-chooser").waitFor();
    assert.equal(await page.getByTestId("contract-function").count(), 1);
    await page.getByTestId("close-wallet-chooser").click();
    await lateLookup(async () => {
      await page.getByTestId("cancel-contract-lookup").click();
      await page.getByTestId("contract-target").fill(input.safe);
    });
    assert.equal(await page.getByTestId("contract-target").inputValue(), input.safe);
    assert.equal(
      await page.getByTestId("contract-function").count(),
      0,
      "Cancelled old-target evidence cannot populate the new draft",
    );
    await page.getByTestId("contract-target").fill(input.token);
    await lateLookup(async () => {
      await page.getByTestId("contract-back").click();
      await page.getByTestId("account-overview").waitFor();
    });
    assert.equal(
      await page.getByTestId("contract-interaction").count(),
      0,
      "Late evidence cannot reopen a dismissed form",
    );
    assert.equal(walletMethods.length, walletAfterExecution);
    assert.deepEqual(
      abiTargets,
      Array.from({ length: 6 }, () => input.token),
      "Initial lookup and refresh, one automatic settled-target read after cancellation, and three held explicit refreshes",
    );
    assert.deepEqual(errors, await tokenIndex.errors());
    assert.deepEqual(external, []);
    return {
      proposal: reviewed,
      transactionHash: accepted,
      simulation,
      geometry,
      walletMethods,
      apiRequests,
      errors,
      external,
    };
  } finally {
    await tokenIndex.dispose();
    page.off("request", onRequest);
    page.off("pageerror", onError);
    page.off("console", onConsole);
    await page.unroute("**/*", blockExternal);
  }
}

async function assertSignedFields(page: Page, proposal: SafeProposal) {
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const element = page.getByTestId(`review-${field}`);
      assert.equal(await element.isVisible(), true, `Signed field ${field} is available`);
      const actual =
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim();
      assert.equal(
        actual,
        field === "operation"
          ? `${value} · ${value === 0 ? "CALL" : "DELEGATECALL"}`
          : String(value),
        `Signed field ${field} stays exact`,
      );
    }),
  );
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
}

/** Actual browser → Worker routes → owned Anvil. Only the launcher's source fetch is mocked. */
export async function runContractAbiWorkerBrowser(
  page: Page,
  input: ContractAbiWorkerBrowserInput,
) {
  const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)), "../..");
  assert.ok(
    isAbsolute(input.reportDirectory) &&
      relative(projectRoot, input.reportDirectory).startsWith(".."),
    "Browser reports must be outside the repository",
  );
  const tokenIndex = await observeUnavailableTokenIndex(page, input);
  const origin = new URL(input.origin).origin;
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(origin).hostname));
  await mkdir(input.reportDirectory, { recursive: true });
  const requests: { method: string; query: string; body: string | null }[] = [];
  const external: string[] = [];
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  const recordRequest = (request: Request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/contract-abi")
      requests.push({ method: request.method(), query: url.search, body: request.postData() });
  };
  const recordError = (error: Error) => errors.push(error.message);
  const blockExternal = async (route: Route) => {
    if (new URL(route.request().url()).origin === origin) await route.fallback();
    else {
      if (external.length < 16) external.push(route.request().url());
      await route.abort();
    }
  };
  page.on("request", recordRequest);
  page.on("pageerror", recordError);
  const recordConsole = (message: { type(): string; text(): string }) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  };
  page.on("console", recordConsole);
  await page.route("**/*", blockExternal);
  page.setDefaultTimeout(10_000);
  try {
    await page.goto(origin);
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("ABI fixture treasury");
    await page.getByTestId("chain-select").selectOption(String(input.chainId));
    await page.getByTestId("safe-address").fill(input.safe);
    // Settle the expected optional refusal before composition hides Overview.
    await Promise.all([tokenIndex.settled(), page.getByTestId("load-safe").click()]);
    await page.getByTestId("account-overview").waitFor();
    // Read the fixture oracle independently: Chromium may discard an app-fetch
    // response body when the account transition cancels its request context.
    const stateResponse = await page.request.get(
      `${origin}/api/safe?${new URLSearchParams({ chainId: String(input.chainId), address: input.safe })}`,
    );
    assert.equal(stateResponse.status(), 200);
    const state = safeStateSchema.parse(await stateResponse.json());
    assert.equal(state.chainId, input.chainId);
    assert.equal(state.safe, input.safe);
    assert.equal(state.threshold, 2);
    assert.equal(state.owners.length, 3);
    await openTransactionAction(page, "import-proposal-action");
    const proposal = createProposal({
      chainId: state.chainId,
      safe: state.safe,
      transaction: {
        to: input.token,
        value: "0",
        data: encodeFunctionData({
          abi: parseAbi(["function changeMetadata(uint8 nextDecimals,string nextSymbol)"]),
          args: [8, "NEXT"],
        }),
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: state.nonce,
      },
    });
    await page.getByTestId("proposal-file").setInputFiles({
      name: "change-metadata.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(proposal)),
    });
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    await assertSignedFields(page, proposal);
    assert.equal(requests.length, 0, "Safe load/import/render must not look up ABI evidence");
    assert.equal(
      await page
        .getByRole("region", { name: "Owner approval", exact: true })
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
    );
    const disconnectedSigningControls = await page.getByTestId("sign-proposal").count();
    assert.equal(disconnectedSigningControls, 0, "Disconnected ABI review does not expose signing");
    const evidenceResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/contract-abi",
    );
    await revealDecodingOptions(page.getByTestId("lookup-contract-abi"));
    await page.getByTestId("lookup-contract-abi").click();
    const response = await evidenceResponse;
    assert.equal(response.status(), 200);
    // Assert what the user actually sees against the independently fetched
    // Worker oracle. CDP response bodies are not retained reliably on Linux.
    const evidence = contractAbiEvidenceSchema.parse(input.expectedEvidence);
    assert.equal(evidence.chainId, input.chainId);
    assert.equal(evidence.address, input.token);
    const result = page.getByTestId("contract-abi-result");
    await result.waitFor();
    assert.match(await result.innerText(), /ABI matches code read at block/);
    const candidates = result.getByTestId("contract-abi-candidate");
    assert.equal(await candidates.count(), 1);
    assert.match(await candidates.innerText(), /changeMetadata\(uint8,string\)/);
    assert.equal(await candidates.locator(":scope > summary").count(), 0);
    const argumentsShown = await candidates.locator("dl > div").evaluateAll((elements) =>
      elements.map((element) => ({
        label: element.querySelector("dt")?.textContent?.trim().replace(/\s+/g, " "),
        value: element.querySelector("pre")?.textContent?.trim(),
      })),
    );
    assert.deepEqual(argumentsShown, [
      { label: "nextDecimals uint8", value: "8" },
      { label: "nextSymbol string", value: '"NEXT"' },
    ]);
    await result.getByTestId("contract-abi-source").locator("summary").click();
    const sourceText = await result.getByTestId("contract-abi-source").innerText();
    for (const value of [
      input.token,
      evidence.blockHash,
      evidence.runtimeCodeHash,
      evidence.abiDigest,
    ])
      assert.ok(sourceText.includes(value), `Inspected evidence ${value} stays visible`);
    await assertSignedFields(page, proposal);
    assert.equal(await page.getByTestId("sign-proposal").count(), disconnectedSigningControls);
    assert.equal(disconnectedSigningControls, 0);
    assert.equal(
      await page
        .getByRole("region", { name: "Owner approval", exact: true })
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
    );
    assert.equal(requests.length, 1, "One selected-call request only");
    const request = requests[0];
    assert.ok(request);
    assert.equal(request.method, "GET");
    assert.equal(request.body, null);
    const query = new URLSearchParams(request.query);
    assert.deepEqual([...query.keys()].sort(), ["address", "chainId"]);
    assert.equal(query.get("address"), input.token);
    assert.equal(query.get("chainId"), String(input.chainId));
    const downloadPromise = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const download = await downloadPromise;
    const path = await download.path();
    assert.ok(path);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), proposal);
    const geometry: { width: number; scroll: number }[] = [];
    await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 900 });
      await revealDecodingOptions(page.getByTestId("lookup-contract-abi"));
      await page.getByTestId("lookup-contract-abi").scrollIntoViewIfNeeded();
      const dimensions = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.ok(dimensions.scroll <= dimensions.width, `ABI consumer overflow at ${width}`);
      geometry.push(dimensions);
      await page.getByTestId("transaction-explanation").screenshot({
        path: join(input.reportDirectory, `worker-abi-${width}.png`),
      });
    }, Promise.resolve());
    assert.equal(requests.length, 1, "Resizing and opening disclosures must not requery");
    assert.deepEqual(errors, []);
    assert.deepEqual(consoleErrors, await tokenIndex.errors());
    assert.deepEqual(external, []);
    return {
      chainId: input.chainId,
      safe: input.safe,
      token: input.token,
      proposalHash: proposal.safeTxHash,
      blockNumber: evidence.blockNumber,
      blockHash: evidence.blockHash,
      runtimeCodeHash: evidence.runtimeCodeHash,
      abiDigest: evidence.abiDigest,
      sourceReference: evidence.source,
      argumentsShown,
      requests,
      geometry,
      errors,
      consoleErrors,
      external,
      signedFieldsAndProposalDownloadUnchanged: true,
    };
  } finally {
    await tokenIndex.dispose();
    page.off("request", recordRequest);
    page.off("pageerror", recordError);
    page.off("console", recordConsole);
    await page.unroute("**/*", blockExternal);
  }
}
