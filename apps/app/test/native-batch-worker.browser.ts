import { revealExactTransactionFields, openTransactionAction } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page, Request, Route } from "playwright";
import {
  serializeTypedData,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type TypedData,
} from "viem";
import {
  browserSimulationResponseSchema,
  createProposal,
  encodeExecuteTransaction,
  parseProposal,
  proposalInspectionSchema,
  safeTypedData,
  validateAndPackSignatures,
  type BrowserSimulationResponse,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import { NATIVE_BATCH_HELPER, assertNativeBatchRuntimeProof } from "@safu/core/native-batch";

interface NativeBatchWorkerInput {
  origin: string;
  safe: Address;
  otherSafe: Address;
  recipients: readonly [Address, Address];
  reverting: Address;
  owner: Address;
  owners: readonly Address[];
  reportDirectory: string;
  rpcCalls(): readonly { method: string; params?: unknown[] | undefined }[];
  oracle(proposal: SafeProposal): Promise<void>;
  sign(proposal: SafeProposal): Promise<Hex>;
  peer(proposal: SafeProposal): Promise<OwnerSignature>;
  setRuntime(kind: "official" | "missing" | "mutated"): Promise<void>;
  submit(transaction: { data: Hex; gas: bigint; gasPrice: bigint }): Promise<Hex>;
}
function manualProposal(
  input: NativeBatchWorkerInput,
  nonce: string,
  recipients: readonly Address[],
  values: readonly bigint[],
) {
  const word = (value: bigint) => value.toString(16).padStart(64, "0");
  const packed = recipients
    .map((address, index) => {
      const value = values[index];
      assert.ok(value !== undefined);
      return `00${address.slice(2).toLowerCase()}${word(value)}${word(0n)}`;
    })
    .join("");
  const bytes = packed.length / 2;
  // Independent packed85-byte CALL records and ABI dynamic-bytes framing, not the SDK constructor.
  const data: Hex = `0x8d80ff0a${word(32n)}${word(BigInt(bytes))}${packed.padEnd(Math.ceil(bytes / 32) * 64, "0")}`;
  assert.equal((data.length - 2) / 2, 260);
  return createProposal({
    chainId: 31337,
    safe: input.safe,
    transaction: {
      to: NATIVE_BATCH_HELPER.address,
      value: "0",
      data,
      operation: 1,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce,
    },
  });
}
async function signedFields(page: Page, proposal: SafeProposal) {
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const element = page.getByTestId(`review-${field}`);
      assert.equal(
        await element.isVisible(),
        true,
        `Signed field ${field} is visible before authority`,
      );
      const actual =
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim();
      assert.equal(
        actual,
        field === "operation" ? "1 · DELEGATECALL" : String(value),
        `Exact ${field}`,
      );
    }),
  );
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
}

/** Actual local Worker and Anvil; no app API or RPC response is substituted. */
export async function runNativeBatchWorkerBrowser(page: Page, input: NativeBatchWorkerInput) {
  const origin = new URL(input.origin).origin;
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  await mkdir(input.reportDirectory, { recursive: true });
  const api: string[] = [],
    methods: string[] = [],
    errors: string[] = [],
    expectedErrors: string[] = [],
    external: string[] = [];
  const automaticTokenResponses: { safe: string; status: number }[] = [];
  let tokenObservationFailure: unknown;
  const tokenPattern = `${origin}/api/token-discovery?*`;
  const captureTokenRefusal = async (route: Route) => {
    try {
      const url = new URL(route.request().url());
      assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "safe"]);
      assert.equal(url.searchParams.get("chainId"), "31337");
      const safe = url.searchParams.get("safe");
      assert.ok(safe === input.safe || safe === input.otherSafe);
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
      automaticTokenResponses.push({ safe, status: response.status() });
      await route.fulfill({ response, body });
    } catch (failure) {
      tokenObservationFailure = failure;
      await route.abort();
    }
  };
  let reviewed: SafeProposal | undefined;
  let simulation: BrowserSimulationResponse | undefined;
  let packed: Hex | undefined;
  let accepted: Hex | undefined;
  let releaseHash: (() => void) | undefined;
  let notifySubmitted: (() => void) | undefined;
  const heldHash = new Promise<void>((finish) => {
    releaseHash = finish;
  });
  const submitted = new Promise<void>((finish) => {
    notifySubmitted = finish;
  });
  const requestListener = (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) api.push(path);
  };
  const errorListener = (error: Error) => errors.push(error.message);
  const consoleListener = (message: { type(): string; text(): string }) => {
    if (message.type() === "error") errors.push(message.text());
  };
  const ownOnly = async (route: Route) => {
    if (new URL(route.request().url()).origin === origin) await route.continue();
    else {
      external.push(route.request().url());
      await route.abort();
    }
  };
  page.on("request", requestListener);
  page.on("pageerror", errorListener);
  page.on("console", consoleListener);
  await page.route("**/*", ownOnly);
  await page.route(tokenPattern, captureTokenRefusal);
  page.setDefaultTimeout(10_000);
  await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "198.51.100.141" });
  await page.exposeFunction("__safuNativeWallet", async (serialized: string) => {
    const request: unknown = JSON.parse(serialized);
    assert.ok(typeof request === "object" && request !== null && "method" in request);
    const method = String(request.method);
    methods.push(method);
    if (method === "eth_accounts" || method === "eth_requestAccounts")
      return JSON.stringify([input.owner]);
    if (method === "eth_chainId") return JSON.stringify("0x7a69");
    assert.ok(reviewed && "params" in request);
    if (method === "eth_signTypedData_v4") {
      const typed = safeTypedData(reviewed);
      const types: TypedData = {
        EIP712Domain: [
          { name: "chainId", type: "uint256" },
          { name: "verifyingContract", type: "address" },
        ],
        ...typed.types,
      };
      assert.ok(Array.isArray(request.params));
      assert.equal(String(request.params[0]).toLowerCase(), input.owner.toLowerCase());
      assert.equal(typeof request.params[1], "string");
      assert.deepEqual(
        JSON.parse(request.params[1]),
        JSON.parse(serializeTypedData({ ...typed, types })),
      );
      return JSON.stringify(await input.sign(reviewed));
    }
    assert.equal(method, "eth_sendTransaction", "No fallback or arbitrary signing method");
    assert.ok(simulation && packed);
    assert.equal(simulation.data, encodeExecuteTransaction(reviewed, packed));
    assert.deepEqual(request.params, [
      {
        from: input.owner,
        to: input.safe,
        data: simulation.data,
        value: "0x0",
        gas: toHex(BigInt(simulation.gas)),
        gasPrice: toHex(BigInt(simulation.gasPrice)),
        chainId: "0x7a69",
        type: "0x0",
      },
    ]);
    accepted = await input.submit({
      data: simulation.data,
      gas: BigInt(simulation.gas),
      gasPrice: BigInt(simulation.gasPrice),
    });
    notifySubmitted?.();
    await heldHash;
    return JSON.stringify(accepted);
  });
  await page.addInitScript(() => {
    Reflect.set(globalThis, "ethereum", {
      async request(request: unknown) {
        const bridge: unknown = Reflect.get(globalThis, "__safuNativeWallet");
        if (typeof bridge !== "function") throw new Error("Local native wallet missing");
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
    });
  });
  async function settle() {
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
  }
  async function expectedFailure(before: number, status: number) {
    await settle();
    const additions = errors.slice(before);
    assert.equal(additions.length, 1, "One explicit failed-resource console entry only");
    assert.match(additions[0] ?? "", new RegExp(`Failed to load resource:.*${status}`));
    expectedErrors.push(...additions);
  }
  async function connect() {
    await page.getByTestId("connect-wallet").click();
    await page.getByTestId("wallet-option").filter({ hasText: "Legacy browser wallet" }).click();
    await page
      .getByTestId("status-message")
      .filter({ hasText: "Owner wallet connected" })
      .waitFor({ state: "attached" });
  }
  async function quorum(proposal: SafeProposal) {
    reviewed = proposal;
    await input.oracle(proposal);
    await page.getByTestId("sign-proposal").click();
    await page.getByTestId("signature-output").waitFor({ state: "attached" });
    const download = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const path = await (await download).path();
    assert.ok(path);
    const entries: unknown = JSON.parse(await readFile(path, "utf8"));
    assert.ok(Array.isArray(entries));
    const peer = await input.peer(proposal);
    packed = await validateAndPackSignatures(proposal, [...entries, peer], input.owners, 2);
    await page.getByTestId("approval-files").setInputFiles({
      name: "peer-native-approval.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify([peer])),
    });
    await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await signedFields(page, proposal);
  }
  async function captureSimulation(expectedStatus: number) {
    let complete: ((value: { status: number; body: Buffer }) => void) | undefined;
    let fail: ((error: unknown) => void) | undefined;
    const captured = new Promise<{ status: number; body: Buffer }>((done, reject) => {
      complete = done;
      fail = reject;
    });
    const pattern = `${origin}/api/proposal/simulate`;
    const capture = async (route: Route) => {
      try {
        assert.equal(route.request().method(), "POST");
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        const body = await response.body();
        assert.ok(body.byteLength <= 1_048_576);
        await route.fulfill({ response, body });
        complete?.({ status: response.status(), body });
      } catch (error) {
        fail?.(error);
        await route.abort();
      }
    };
    await page.route(pattern, capture);
    const timer = setTimeout(
      () => fail?.(new Error("Native batch simulation capture timed out")),
      20_000,
    );
    try {
      const [, response] = await Promise.all([
        page.getByTestId("simulate-execution").click(),
        captured,
      ]);
      assert.equal(response.status, expectedStatus, response.body.toString("utf8"));
      if (expectedStatus === 200) {
        assert.ok(reviewed && packed);
        simulation = browserSimulationResponseSchema.parse(
          JSON.parse(response.body.toString("utf8")),
        );
        assert.equal(simulation.data, encodeExecuteTransaction(reviewed, packed));
        assert.equal(simulation.state.contractHash, reviewed.safeTxHash);
        assert.equal(simulation.sender, input.owner);
        assertNativeBatchRuntimeProof(
          reviewed,
          { ...simulation.state, blockHash: simulation.blockHash },
          simulation.nativeBatchRuntime,
        );
        await page.getByTestId("simulation-summary").waitFor();
        assert.equal(
          await page.getByTestId("native-batch-proof").count(),
          1,
          "The checked helper identity must remain visible when execution becomes available",
        );
        assert.match(
          (await page.getByTestId("native-batch-proof").textContent()) ?? "",
          new RegExp(NATIVE_BATCH_HELPER.codeHash),
        );
      } else await page.getByTestId("execution-error").waitFor();
    } finally {
      clearTimeout(timer);
      await page.unroute(pattern, capture);
    }
  }
  async function enter(recipients: readonly Address[], amounts: readonly string[]) {
    await openTransactionAction(page, "create-native-batch");
    await recipients.reduce(async (previous, address, index) => {
      await previous;
      const row = page.getByTestId("native-payment-row").nth(index);
      await row.getByTestId("native-payment-recipient").fill(address);
      await row.getByTestId("native-payment-amount").fill(amounts[index] ?? "");
    }, Promise.resolve());
  }
  try {
    await page.goto(origin);
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("Native batch treasury");
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(input.safe);
    await page.getByTestId("load-safe").click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="safe-activity"]')?.getAttribute("aria-busy") ===
        "false",
    );
    const quiet = api.length;
    await enter(input.recipients, ["0.01", "0.02"]);
    const ids = await page
      .getByTestId("native-payment-row")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-payment-id")));
    await page.getByTestId("add-native-payment").click();
    const last = page.getByTestId("native-payment-row").nth(2);
    await last.getByTestId("native-payment-recipient").fill(input.reverting);
    await last.getByTestId("native-payment-amount").fill("0.03");
    await last.getByTestId("move-native-payment-up").click();
    await page
      .getByTestId("native-payment-row")
      .nth(1)
      .getByTestId("remove-native-payment")
      .click();
    assert.deepEqual(
      await page
        .getByTestId("native-payment-row")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-payment-id"))),
      ids,
    );
    assert.equal(api.length, quiet, "Open, type, add, move and remove perform no API calls");
    assert.deepEqual(methods, []);
    await [0, 1, 2, 3, 4, 5].reduce(async (previous) => {
      await previous;
      await page.getByTestId("add-native-payment").click();
    }, Promise.resolve());
    assert.equal(await page.getByTestId("native-payment-row").count(), 8);
    assert.equal(await page.getByTestId("add-native-payment").isDisabled(), true);
    await page.setViewportSize({ width: 320, height: 900 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.screenshot({
      path: join(input.reportDirectory, "native-batch-eight-320.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await [0, 1, 2, 3, 4, 5].reduce(async (previous) => {
      await previous;
      await page
        .getByTestId("native-payment-row")
        .last()
        .getByTestId("remove-native-payment")
        .click();
    }, Promise.resolve());
    await page
      .getByTestId("native-payment-row")
      .nth(1)
      .getByTestId("move-native-payment-up")
      .click();
    const currentDraft = () =>
      page.getByTestId("native-payment-row").evaluateAll((rows) =>
        rows.map((row) => ({
          id: row.getAttribute("data-payment-id"),
          recipient: row.querySelector<HTMLInputElement>('[data-testid="native-payment-recipient"]')
            ?.value,
          amount: row.querySelector<HTMLInputElement>('[data-testid="native-payment-amount"]')
            ?.value,
        })),
      );
    const retainedDraft = await currentDraft();
    await page.getByTestId("batch-back").click();
    await page.getByTestId("account-overview").waitFor();
    assert.equal(api.length, quiet, "Capacity and Cancel remain local");
    await openTransactionAction(page, "create-native-batch");
    assert.deepEqual(
      await currentDraft(),
      retainedDraft,
      "Back and reopen retains exact payment order, ids, recipients and amounts",
    );
    assert.equal(api.length, quiet, "Resuming a local batch performs no API work");
    assert.deepEqual(methods, []);
    await page
      .getByTestId("native-payment-row")
      .nth(1)
      .getByTestId("move-native-payment-up")
      .click();
    await page.getByTestId("batch-back").click();
    await enter(input.recipients, ["0.01", "0.02"]);
    // Hold only delivery of an actual successful Worker inspection, then change Safe.
    let releaseInspection: (() => void) | undefined;
    let inspectionReady: (() => void) | undefined;
    let inspectionDone: (() => void) | undefined;
    let inspectionFailure: unknown;
    const heldInspection = new Promise<void>((done) => {
      releaseInspection = done;
    });
    const readyInspection = new Promise<void>((done) => {
      inspectionReady = done;
    });
    const doneInspection = new Promise<void>((done) => {
      inspectionDone = done;
    });
    const inspectPattern = `${origin}/api/proposal/inspect`;
    const holdInspection = async (route: Route) => {
      try {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 15_000 });
        const body = await response.body();
        assert.equal(response.status(), 200);
        assert.ok(body.byteLength <= 1_048_576);
        const snapshot = proposalInspectionSchema.parse(JSON.parse(body.toString("utf8")));
        assert.equal(snapshot.safe, input.safe);
        assertNativeBatchRuntimeProof(
          manualProposal(input, "0", input.recipients, [10n ** 16n, 2n * 10n ** 16n]),
          snapshot,
          snapshot.nativeBatchRuntime,
        );
        inspectionReady?.();
        await heldInspection;
        await route.fulfill({ response, body });
      } catch (error) {
        inspectionFailure = error;
        inspectionReady?.();
      } finally {
        inspectionDone?.();
      }
    };
    await page.route(inspectPattern, holdInspection);
    const inspectTimer = setTimeout(() => {
      inspectionFailure = new Error("Held batch inspection timed out");
      inspectionReady?.();
      releaseInspection?.();
    }, 20_000);
    try {
      await Promise.all([page.getByTestId("review-native-batch").click(), readyInspection]);
      if (inspectionFailure) throw inspectionFailure;
      await page.getByTestId("batch-back").click();
      await page.getByTestId("account-overview").waitFor();
      await page.getByTestId("account-home").click();
      await page.getByTestId("add-safe").click();
      await page.getByTestId("safe-name").fill("Other native batch Safe");
      await page.getByTestId("chain-select").selectOption("31337");
      await page.getByTestId("safe-address").fill(input.otherSafe);
      const discovery = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          response.request().method() === "GET" &&
          response.status() === 502 &&
          url.origin === origin &&
          url.pathname === "/api/token-discovery" &&
          url.searchParams.get("chainId") === "31337" &&
          url.searchParams.get("safe") === input.otherSafe
        );
      });
      await page.getByTestId("load-safe").click();
      await page.getByTestId("account-overview").waitFor();
      await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
      releaseInspection?.();
      await doneInspection;
      if (inspectionFailure) throw inspectionFailure;
      await settle();
      assert.equal(
        await page.getByTestId("transaction-review").count(),
        0,
        "Late old-Safe inspection cannot restore review",
      );
      assert.ok(
        (await page.getByTestId("account-overview").textContent())?.includes(input.otherSafe),
      );
      const discoveryResponse = await discovery;
      assert.equal(discoveryResponse.status(), 502);
      // The proxy validates the complete error body before fulfilment. The
      // scoped terminal UI proves consumption; Response.finished() may stay
      // pending for a fulfilled route even after the app renders that body.
      await page
        .getByTestId("token-discovery-error")
        .filter({ hasText: "Token suggestions are unavailable." })
        .waitFor();
    } finally {
      clearTimeout(inspectTimer);
      releaseInspection?.();
      await page.unroute(inspectPattern, holdInspection);
    }
    assert.deepEqual(methods, [], "Inspection/navigation never requests wallet authority");
    await openTransactionAction(page, "create-native-batch");
    assert.deepEqual(await currentDraft(), [
      { id: "1", recipient: "", amount: "" },
      { id: "2", recipient: "", amount: "" },
    ]);
    await page.getByTestId("add-native-payment").click();
    assert.equal((await currentDraft())[2]?.id, "3", "New Safe resets the row id counter");
    await page.getByTestId("batch-back").click();
    await page.getByTestId("account-home").click();
    await page
      .locator(`[data-testid="saved-safe-card"][data-safe-address="${input.safe}"]`)
      .click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await enter(input.recipients, ["0.01", "0.02"]);
    const proposal = manualProposal(input, "0", input.recipients, [10n ** 16n, 2n * 10n ** 16n]);
    reviewed = proposal;
    await input.setRuntime("missing");
    let before = errors.length;
    const missingResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/proposal/inspect",
    );
    await page.getByTestId("review-native-batch").click();
    assert.equal((await missingResponse).status(), 422);
    await page.getByTestId("native-batch-composer").waitFor();
    assert.equal(
      await page.getByTestId("sign-proposal").count(),
      0,
      "Missing runtime never admits owner review",
    );
    await expectedFailure(before, 422);
    await input.setRuntime("official");
    const inspectionStart = input.rpcCalls().length;
    await page.getByTestId("review-native-batch").click();
    await page.getByTestId("native-batch-proof").waitFor();
    const inspect = input.rpcCalls().slice(inspectionStart);
    assert.equal(
      inspect.length,
      10,
      "Batch review adds exactly header/code/header to seven Safe reads",
    );
    assert.deepEqual(
      inspect.slice(-3).map((entry) => entry.method),
      ["eth_getBlockByNumber", "eth_getCode", "eth_getBlockByNumber"],
    );
    await page.getByTestId("native-batch-proof").locator("summary").click();
    const proofText = await page.getByTestId("native-batch-proof").textContent();
    assert.ok(proofText?.includes(NATIVE_BATCH_HELPER.address));
    assert.ok(proofText?.includes(NATIVE_BATCH_HELPER.codeHash));
    const ordered = page.getByTestId("native-batch-payment");
    assert.equal(await ordered.count(), 2);
    await [0, 1].reduce<Promise<void>>(async (previous, index) => {
      await previous;
      await ordered.nth(index).locator(".batch-review-action > summary").click();
    }, Promise.resolve());
    await Promise.all(
      input.recipients.map(async (recipient, index) =>
        assert.equal(
          (await ordered.nth(index).getByTestId("batch-review-recipient").textContent())?.trim(),
          recipient,
        ),
      ),
    );
    assert.equal(
      (await ordered.nth(0).getByTestId("batch-review-value").textContent())?.trim(),
      "10000000000000000",
    );
    assert.equal(
      (await ordered.nth(1).getByTestId("batch-review-value").textContent())?.trim(),
      "20000000000000000",
    );
    assert.equal((await page.getByTestId("native-batch-total").textContent())?.trim(), "0.03 ETH");
    await signedFields(page, proposal);
    const beforeEdit = api.length;
    await page.getByTestId("edit-transaction").click();
    assert.equal(
      await page
        .getByTestId("native-payment-row")
        .nth(0)
        .getByTestId("native-payment-amount")
        .inputValue(),
      "0.01",
    );
    assert.equal(api.length, beforeEdit, "Edit is local and preserves draft");
    await page.getByTestId("review-native-batch").click();
    await page.getByTestId("native-batch-proof").waitFor();
    await signedFields(page, proposal);
    await page.getByTestId("native-batch-proof").locator("summary").click();
    const exported = page.waitForEvent("download");
    await revealExactTransactionFields(page);
    await page.getByTestId("export-proposal").click();
    const exportPath = await (await exported).path();
    assert.ok(exportPath);
    assert.deepEqual(parseProposal(JSON.parse(await readFile(exportPath, "utf8"))), proposal);
    const geometry: { width: number; scroll: number }[] = [];
    await [320, 390, 768, 1280].reduce(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 900 });
      await signedFields(page, proposal);
      const bounds = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.ok(bounds.scroll <= bounds.width, `Native batch overflow at${width}`);
      geometry.push(bounds);
      await page.screenshot({
        path: join(input.reportDirectory, `native-batch-${width}.png`),
        fullPage: true,
      });
    }, Promise.resolve());
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "198.51.100.142" });
    await connect();
    await quorum(proposal);
    await captureSimulation(200);
    await input.setRuntime("mutated");
    before = errors.length;
    await page.getByTestId("execute-transaction").click();
    await page.getByTestId("execution-error").waitFor();
    assert.equal(
      methods.filter((method) => method === "eth_sendTransaction").length,
      0,
      "Final preflight rejects same-length helper mutation before wallet send",
    );
    await expectedFailure(before, 422);
    await input.setRuntime("official");
    await captureSimulation(200);
    await page.getByTestId("execute-transaction").click();
    let submittedTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        submitted,
        new Promise<never>((_, reject) => {
          submittedTimer = setTimeout(
            () => reject(new Error("Owned wallet submission did not start")),
            20_000,
          );
        }),
      ]);
    } finally {
      clearTimeout(submittedTimer);
    }
    await page.getByTestId("pending-submission").waitFor();
    assert.equal(
      await page.getByTestId("native-batch-proof").count(),
      1,
      "The checked helper identity must remain visible while the wallet submission is pending",
    );
    assert.match(
      (await page.getByTestId("native-batch-proof").textContent()) ?? "",
      new RegExp(NATIVE_BATCH_HELPER.codeHash),
    );
    await signedFields(page, proposal);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    const pendingReference = await page.getByTestId("pending-submission").innerText();
    for (const identity of [input.safe, proposal.safeTxHash, input.owner])
      assert.ok(
        pendingReference.includes(identity),
        "Pending attempt retains its original context",
      );
    assert.equal(await page.getByTestId("acknowledge-wallet-attempt").isDisabled(), true);
    const exitApi = api.length,
      exitMethods = methods.length;
    await page.getByTestId("account-home").click();
    await page.getByTestId("review-exit-dialog").waitFor();
    await signedFields(page, proposal);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    assert.equal(await page.getByTestId("pending-submission").innerText(), pendingReference);
    assert.equal(api.length, exitApi, "Opening the discard guard does not inspect or simulate");
    assert.equal(methods.length, exitMethods, "The guard never queries or resubmits to the wallet");
    await page.getByTestId("leave-review").click();
    assert.equal(await page.getByTestId("pending-submission").innerText(), pendingReference);
    assert.equal(await page.getByTestId("acknowledge-wallet-attempt").isDisabled(), true);
    assert.equal(api.length, exitApi, "Confirmed discard is local");
    assert.equal(methods.length, exitMethods, "Discard preserves the existing submission mutex");
    await page
      .locator(`[data-testid="saved-safe-card"][data-safe-address="${input.otherSafe}"]`)
      .click();
    await page.getByTestId("account-overview").waitFor();
    releaseHash?.();
    await page.getByTestId("submission-hash").waitFor();
    assert.ok(accepted);
    assert.equal(await page.getByTestId("submission-hash").inputValue(), accepted);
    assert.ok(
      (await page.getByTestId("submitted-transaction").textContent())?.includes(input.safe),
    );
    assert.equal(methods.filter((method) => method === "eth_sendTransaction").length, 1);
    assert.equal(methods.filter((method) => method === "eth_signTypedData_v4").length, 1);
    assert.ok(
      !methods.some((method) =>
        ["wallet_sendTransaction", "personal_sign", "eth_sign"].includes(method),
      ),
    );
    await page.getByTestId("check-submission").click();
    await page
      .getByTestId("submission-status")
      .filter({ hasText: "Safe execution verified" })
      .waitFor();
    await page.getByTestId("acknowledge-submission").click();
    await page.getByTestId("account-home").click();
    await page
      .locator(`[data-testid="saved-safe-card"][data-safe-address="${input.safe}"]`)
      .click();
    await page.getByTestId("account-overview").waitFor();
    await page.getByTestId("native-balance").filter({ hasText: "ETH" }).waitFor();
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": "198.51.100.143" });
    const revertedProposal = manualProposal(
      input,
      "1",
      [input.recipients[0], input.reverting],
      [3n * 10n ** 16n, 4n * 10n ** 16n],
    );
    await enter([input.recipients[0], input.reverting], ["0.03", "0.04"]);
    await page.getByTestId("review-native-batch").click();
    await page.getByTestId("native-batch-proof").waitFor();
    await signedFields(page, revertedProposal);
    await connect();
    await quorum(revertedProposal);
    before = errors.length;
    await captureSimulation(502);
    await expectedFailure(before, 502);
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    assert.equal(
      methods.filter((method) => method === "eth_sendTransaction").length,
      1,
      "Reverting recipient simulation never reaches wallet send",
    );
    assert.equal(tokenObservationFailure, undefined);
    const tokenResponses = automaticTokenResponses;
    assert.deepEqual(
      tokenResponses.map((entry) => entry.safe).sort(),
      [input.safe, input.otherSafe].sort(),
    );
    // Anvil has no Alchemy index. Every additional resource error is tied to an
    // exact scoped, sanitized real Worker refusal above; other errors remain fatal.
    const tokenResourceErrors = tokenResponses.map(
      () => "Failed to load resource: the server responded with a status of 502 (Bad Gateway)",
    );
    assert.deepEqual([...errors].sort(), [...expectedErrors, ...tokenResourceErrors].sort());
    assert.deepEqual(external, []);
    return {
      proposal,
      transactionHash: accepted,
      revertedProposal,
      simulation,
      geometry,
      methods,
      api,
      expectedErrors,
      automaticTokenResponses: tokenResponses,
      helperInspectionRpc: inspect,
      lateHashRetainedAcrossSafeChange: true,
      lateInspectionDiscardedAcrossSafeChange: true,
      capacityEightAndLocalCancel: true,
      mutationRefusedBeforeSend: true,
      localAdmissionCohorts: ["198.51.100.141", "198.51.100.142", "198.51.100.143"],
    };
  } catch (error) {
    await page.screenshot({
      path: join(input.reportDirectory, "native-batch-failure.png"),
      fullPage: true,
    });
    console.error(JSON.stringify({ api, methods, body: await page.locator("main").innerText() }));
    throw error;
  } finally {
    releaseHash?.();
    page.off("request", requestListener);
    await page.unroute(tokenPattern, captureTokenRefusal);
    page.off("pageerror", errorListener);
    page.off("console", consoleListener);
    await page.unroute("**/*", ownOnly);
  }
}
