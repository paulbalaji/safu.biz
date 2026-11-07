import {
  revealExactTransactionFields,
  openTransactionAction,
  assertTextFieldSelection,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Page } from "playwright";
import {
  browserSimulationRequestSchema,
  createProposal,
  encodeExecuteTransaction,
  parseProposal,
  safeTypedData,
  validateAndPackSignatures,
} from "@safu/core";
import { numberToHex, toEventSelector, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { unsupportedSafeImportFixture } from "./safe-import-fixture.js";

// Actual App effects, genuine public-key EOA approvals; API/receipt/wallet transport is synthetic.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_EXECUTION_AUTO_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_EXECUTION_AUTO_SCREENSHOTS;
const only = process.env.SAFU_EXECUTION_AUTO_CASE;
if (
  only &&
  ![
    "failure",
    "timeout",
    "hidden",
    "lifecycle",
    "budget",
    "verified",
    "mismatch",
    "inner-failure",
    "reverted",
    "late-wallet",
  ].includes(only)
)
  throw new Error("Unknown SAFU_EXECUTION_AUTO_CASE");
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_EXECUTION_AUTO_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
await mkdir(output, { recursive: true });
const safe = "0x4444444444444444444444444444444444444444",
  other = "0x7777777777777777777777777777777777777777",
  recipient = "0x5555555555555555555555555555555555555555",
  token = "0x6666666666666666666666666666666666666666";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 })),
  bob = privateKeyToAccount(numberToHex(2, { size: 32 })),
  payer = privateKeyToAccount(numberToHex(3, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "7",
    data: "0x1234",
    operation: 0,
    nonce: "7",
    safeTxGas: "19",
    baseGas: "23",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const signatures = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const packed = await validateAndPackSignatures(
  proposal,
  signatures,
  [alice.address, bob.address],
  2,
);
const data = encodeExecuteTransaction(proposal, packed),
  hash = numberToHex(999, { size: 32 }),
  blockHash = numberToHex(123, { size: 32 });
const ledger: { name: string; path: string; query: string; body: unknown }[] = [],
  wallet: { name: string; method: string }[] = [],
  errors: string[] = [],
  external: string[] = [],
  results: unknown[] = [],
  executionPresentation: unknown[] = [];
// The full matrix has 162 three-read identity observations, 28 permissions and 14 explicit sends.
type PreparationResponse = { path: string; status: number; finished: boolean; error?: string };
const preparationCases = new WeakMap<Page, { name: string; responses: PreparationResponse[] }>();
const expectedWalletMethods = {
  eth_chainId: 324,
  eth_accounts: 162,
  eth_requestAccounts: 28,
  eth_sendTransaction: 14,
};
const walletBudget = Object.values(expectedWalletMethods).reduce(
  (total, count) => total + count,
  0,
);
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
function gate() {
  let done: (() => void) | undefined;
  const promise = new Promise<void>((complete) => {
    done = complete;
  });
  return {
    promise,
    release() {
      assert.ok(done);
      done();
    },
  };
}
async function requestStarted(promise: Promise<void>) {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<never>((_done, fail) => {
        deadline = setTimeout(
          () => fail(new Error("Controlled request did not start within eight seconds")),
          8000,
        );
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}
async function pump(page: Page, isReady: () => boolean | Promise<boolean>, label: string) {
  await Array.from({ length: 50 }).reduce<Promise<void>>(async (previous) => {
    await previous;
    if (!(await isReady())) await page.clock.runFor(20);
  }, Promise.resolve());
  const prepared = await isReady();
  if (!prepared) {
    const scenario = preparationCases.get(page);
    const state = await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>(
        '[data-testid="simulate-execution"]',
      );
      const signal: unknown = Reflect.get(window, "__executionSimulationSignal");
      return {
        now: Date.now(),
        hidden: document.hidden,
        manualDisabled: button?.disabled,
        manualBusy: button?.getAttribute("aria-busy"),
        lastSimulationAborted: signal instanceof AbortSignal ? signal.aborted : null,
        error: document
          .querySelector('[data-testid="execution-error"]')
          ?.textContent?.slice(0, 640),
        status: document
          .querySelector('[data-testid="automatic-execution-status"]')
          ?.textContent?.slice(0, 640),
        simulationCount: document.querySelectorAll('[data-testid="simulation-summary"]').length,
      };
    });
    console.error(
      JSON.stringify({
        kind: "preparation-pump-failure",
        label,
        scenario: scenario?.name,
        turns: 50,
        virtualStepMs: 20,
        paths: ledger
          .filter((entry) => entry.name === scenario?.name)
          .map((entry) => entry.path)
          .slice(-24),
        responses: scenario?.responses.slice(-24),
        wallet: wallet
          .filter((entry) => entry.name === scenario?.name)
          .map((entry) => entry.method)
          .slice(-24),
        state,
      }),
    );
  }
  assert.equal(prepared, true, label);
}
type Mode = "good" | "refuse" | "hold";
type Outcome = "pending" | "good" | "mismatch" | "inner-failure" | "reverted";
async function start(browser: Browser, name: string, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } });
  let mode: Mode = "good",
    outcome: Outcome = "pending",
    holdSend = false;
  let executionBusyFences = 0;
  const simulationGate = gate(),
    simulationEntered = gate(),
    sendGate = gate(),
    sendEntered = gate();
  const requests: typeof ledger = [];
  const calls: typeof wallet = [];
  await context.exposeFunction("automaticWallet", async (input: unknown) => {
    assert.ok(
      input && typeof input === "object" && "method" in input && typeof input.method === "string",
    );
    const method = input.method;
    const entry = { name, method };
    wallet.push(entry);
    calls.push(entry);
    assert.ok(wallet.length <= walletBudget);
    assert.ok(
      calls.length <= 32,
      `${name}: wallet identity and explicit submission remain bounded`,
    );
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [payer.address];
    if (method === "eth_chainId") return "0x7a69";
    if (method === "eth_sendTransaction") {
      assert.ok("params" in input);
      assert.deepEqual(input.params, [
        {
          from: payer.address,
          to: safe,
          data,
          value: "0x0",
          gas: "0x493e0",
          gasPrice: "0x1",
          chainId: "0x7a69",
          type: "0x0",
        },
      ]);
      sendEntered.release();
      if (holdSend) await sendGate.promise;
      return hash;
    }
    throw new Error(`Unexpected automatic wallet method ${method}`);
  });
  await context.addInitScript(
    ({ selectedSafe, otherSafe, selectedToken }) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({
          schemaVersion: "safu.saved-safes.v1",
          safes: [
            { chainId: 31337, safe: selectedSafe, name: "Treasury" },
            { chainId: 31337, safe: otherSafe, name: "Operations" },
          ],
        }),
      );
      localStorage.setItem(
        "safu.tracked-tokens.v1",
        JSON.stringify({
          schemaVersion: "safu.tracked-tokens.v1",
          tokens: [{ chainId: 31337, safe: selectedSafe, token: selectedToken }],
        }),
      );
      Reflect.set(window, "__executionHidden", false);
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get() {
          return Reflect.get(window, "__executionHidden") ? "hidden" : "visible";
        },
      });
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        if (input === "/api/proposal/simulate")
          Reflect.set(window, "__executionSimulationSignal", init?.signal);
        return nativeFetch(input, init);
      };
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(input: unknown) {
          const bridge: unknown = Reflect.get(window, "automaticWallet");
          if (typeof bridge !== "function") throw new Error("Missing controlled wallet bridge");
          return bridge(input);
        },
      });
    },
    { selectedSafe: safe, otherSafe: other, selectedToken: token },
  );
  const page = await context.newPage();
  const responsePhases: PreparationResponse[] = [];
  preparationCases.set(page, { name, responses: responsePhases });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== origin || !url.pathname.startsWith("/api/")) return;
    assert.ok(responsePhases.length < 512);
    const entry: PreparationResponse = {
      path: url.pathname,
      status: response.status(),
      finished: false,
    };
    responsePhases.push(entry);
    void response.finished().then(
      (settlement: unknown) => {
        if (settlement === null) entry.finished = true;
        else
          entry.error = (
            settlement instanceof Error ? settlement.message : String(settlement)
          ).slice(0, 160);
      },
      (error: unknown) => {
        entry.error = (error instanceof Error ? error.message : String(error)).slice(0, 160);
      },
    );
  });
  page.setDefaultTimeout(8000);
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(100);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const inspection = (account: string) => ({
    chainId: 31337,
    safe: account,
    version: "1.5.0",
    nonce: "7",
    blockNumber: "123",
    owners: [alice.address, bob.address],
    threshold: 2,
  });
  await context.route("**/*", async (route) => {
    try {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        external.push(url.origin);
        return route.abort();
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const body: unknown = route.request().postDataJSON();
      const entry = { name, path: url.pathname, query: url.search, body };
      requests.push(entry);
      ledger.push(entry);
      assert.ok(ledger.length <= 512);
      const account = url.searchParams.get("address") ?? url.searchParams.get("safe") ?? safe;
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
      if (url.pathname === "/api/safe") return route.fulfill({ json: inspection(account) });
      if (url.pathname === "/api/balance")
        return route.fulfill({
          json: {
            chainId: 31337,
            safe: account,
            blockNumber: "123",
            balance: "1000000000000000000",
          },
        });
      if (url.pathname === "/api/token")
        return route.fulfill({
          json: {
            chainId: 31337,
            safe: account,
            token,
            blockNumber: "123",
            blockHash,
            balance: "2000000",
            decimals: 6,
            symbol: "TEST",
          },
        });
      if (url.pathname === "/api/token-discovery")
        return route.fulfill({
          json: {
            chainId: 31337,
            safe: account,
            source: "alchemy-token-api",
            retrievedAt: "2026-10-16T00:00:00Z",
            candidates: [],
            examined: 0,
            skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
            nextPageKey: null,
            labelsIncomplete: false,
          },
        });
      if (url.pathname === "/api/safe-import")
        return route.fulfill({ json: unsupportedSafeImportFixture(url) });
      if (url.pathname === "/api/proposal/inspect") {
        const next = parseProposal(body);
        assert.deepEqual(next, proposal);
        return route.fulfill({
          json: { ...inspection(safe), contractHash: proposal.safeTxHash, nonceMatches: true },
        });
      }
      if (url.pathname === "/api/proposal/simulate") {
        const input = browserSimulationRequestSchema.parse(body);
        assert.deepEqual(input.proposal, proposal);
        assert.equal(input.sender, payer.address);
        assert.equal(input.packedSignatures, packed);
        simulationEntered.release();
        if (mode === "hold") await simulationGate.promise;
        return route.fulfill({
          json: {
            state: { ...inspection(safe), contractHash: proposal.safeTxHash, nonceMatches: true },
            sender: mode === "refuse" ? alice.address : payer.address,
            data,
            gas: "300000",
            gasPrice: "1",
            blockHash,
            attestation: {
              safe,
              version: "1.5.0",
              variant: "Safe",
              proxyCodeHash: blockHash,
              singleton: recipient,
              singletonCodeHash: blockHash,
              blockNumber: "123",
            },
          },
        });
      }
      if (url.pathname === "/api/execution") {
        assert.equal(url.searchParams.get("safe"), safe);
        assert.equal(url.searchParams.get("transactionHash"), hash);
        assert.equal(url.searchParams.get("chainId"), "31337");
        if (name.endsWith("-budget")) {
          // A request count can precede React's checking render. Hold this response
          // until that state is visible so the later idle fence belongs to this read.
          await page.locator('[data-testid="check-submission"][aria-busy="true"]').waitFor();
          executionBusyFences++;
          assert.ok(executionBusyFences <= 6, "The response fence never extends the read budget");
        }
        if (outcome === "pending")
          return route.fulfill({
            json: { chainId: 31337, safe, transactionHash: hash, status: "pending" },
          });
        const includedHash = numberToHex(124, { size: 32 });
        return route.fulfill({
          json: {
            chainId: 31337,
            safe,
            transactionHash: hash,
            status: "mined",
            transaction: {
              hash,
              from: outcome === "mismatch" ? alice.address : payer.address,
              to: safe,
              value: "0",
              input: data,
              gas: "300000",
              gasPrice: "1",
              blockNumber: "124",
              blockHash: includedHash,
            },
            receipt: {
              transactionHash: hash,
              status: outcome === "reverted" ? "reverted" : "success",
              blockNumber: "124",
              blockHash: includedHash,
              logs:
                outcome === "reverted"
                  ? []
                  : [
                      {
                        address: safe,
                        data: numberToHex(0, { size: 32 }),
                        topics: [
                          toEventSelector(
                            `${outcome === "inner-failure" ? "ExecutionFailure" : "ExecutionSuccess"}(bytes32,uint256)`,
                          ),
                          proposal.safeTxHash,
                        ],
                        removed: false,
                      },
                    ],
            },
          },
        });
      }
      throw new Error(`Unexpected automatic execution API ${url.pathname}`);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      await route.fulfill({
        status: 500,
        json: { error: { code: "fixture_error", message: "Controlled fixture refused request" } },
      });
    }
  });
  await page.goto(origin);
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-overview").waitFor();
  await page
    .getByTestId("native-balance")
    .filter({ hasText: /^1\s+ETH$/ })
    .waitFor();
  await page
    .locator(`[data-testid="token-row"][data-token="${token}"]`)
    .getByTestId("token-balance")
    .filter({ hasText: "2" })
    .waitFor();
  await openTransactionAction(page, "import-proposal-action");
  await page.getByText("Or paste transaction JSON", { exact: true }).click();
  await page.getByTestId("proposal-import").fill(JSON.stringify(proposal));
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  const count = (path: string) => requests.filter((entry) => entry.path === path).length;
  return {
    context,
    page,
    requests,
    calls,
    count,
    executionBusyFences: () => executionBusyFences,
    setMode(next: Mode) {
      mode = next;
    },
    setOutcome(next: Outcome) {
      outcome = next;
    },
    holdWallet() {
      holdSend = true;
    },
    releaseSimulation: simulationGate.release,
    simulationEntered: simulationEntered.promise,
    releaseSend: sendGate.release,
    sendEntered: sendEntered.promise,
  };
}
async function imports(page: Page, n = 2) {
  await page.getByTestId("approval-files").setInputFiles({
    name: "approvals.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(signatures.slice(0, n))),
  });
  await page
    .getByTestId("approval-count")
    .filter({ hasText: `${n} / 2` })
    .waitFor();
}
async function connect(page: Page) {
  await page.getByTestId("connect-wallet").click();
  await page
    .getByTestId("wallet-chooser")
    .getByTestId("wallet-option")
    .filter({ hasText: "Legacy browser wallet" })
    .click();
  await page.getByTestId("wallet-chooser").waitFor({ state: "detached" });
  await page.getByTestId("execution-actions").filter({ hasText: payer.address }).waitFor();
}
async function visibility(page: Page, hidden: boolean, expectSimulationAbort = false) {
  const monitoring =
    hidden && (await page.getByTestId("automatic-submission-status").count()) === 1;
  const simulationAborted = await page.evaluate((next) => {
    Reflect.set(window, "__executionHidden", next);
    document.dispatchEvent(new Event("visibilitychange"));
    const signal: unknown = Reflect.get(window, "__executionSimulationSignal");
    return signal instanceof AbortSignal ? signal.aborted : undefined;
  }, hidden);
  if (expectSimulationAbort)
    assert.equal(
      simulationAborted,
      true,
      "Hiding aborts the actual simulation before the visibility event returns",
    );
  if (monitoring)
    await page.getByTestId("automatic-submission-status").waitFor({ state: "hidden" });
}
async function ready(f: Awaited<ReturnType<typeof start>>) {
  await imports(f.page);
  await connect(f.page);
  await f.page.clock.runFor(500);
  await pump(
    f.page,
    async () => (await f.page.getByTestId("simulation-summary").count()) === 1,
    "Actual App preparation completes after its asynchronous signature-recovery yields",
  );
  assert.equal(f.count("/api/proposal/simulate"), 1);
  assert.equal(
    f.calls.some((entry) => /sign|send|switch/i.test(entry.method)),
    false,
  );
}
async function captureExecutionPalettes(page: Page, name: string) {
  const screenshotDirectory = output;
  assert.ok(screenshotDirectory);
  const before = { api: ledger.length, wallet: wallet.length };
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.screenshot({ path: resolve(screenshotDirectory, `${name}.png`), fullPage: true });
  await page.getByRole("button", { name: "Use light theme", exact: true }).click();
  await page.clock.runFor(32);
  await page.screenshot({
    path: resolve(screenshotDirectory, `${name}-light.png`),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Use dark theme", exact: true }).click();
  await page.clock.runFor(32);
  assert.deepEqual(
    { api: ledger.length, wallet: wallet.length },
    before,
    "Palette captures add no transport or wallet work",
  );
}

async function exerciseExecutionDisclosure(f: Awaited<ReturnType<typeof start>>, phase: string) {
  assert.ok(
    [
      "chromium-checking",
      "chromium-failed",
      "chromium-checked",
      "chromium-waiting-wallet",
      "webkit-checking",
      "webkit-failed",
      "webkit-checked",
      "webkit-waiting-wallet",
    ].includes(phase),
    "Only the four exercised lifecycle phases have defined action availability",
  );
  const waitingForWallet = phase === "chromium-waiting-wallet" || phase === "webkit-waiting-wallet";
  const panel = f.page.getByTestId("execution-actions");
  const details = panel.getByTestId("execution-details");
  const summary = panel.getByTestId("execution-details-summary");
  const node = await details.elementHandle();
  assert.ok(node);
  const snapshot = async () => ({
    api: f.requests.length,
    wallet: f.calls.slice(),
    hash: await f.page.getByTestId("proposal-hash").textContent(),
    signatures: await f.page.getByTestId("signature-output").inputValue(),
    storage: await f.page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort())),
  });
  const before = await snapshot();
  assert.equal(await details.getAttribute("open"), "");
  await summary.focus();
  await summary.press("Enter");
  await f.page.clock.runFor(32);
  assert.equal(await details.getAttribute("open"), null, `${phase}: a native close is honored`);
  assert.equal(await node.evaluate((element) => element.isConnected), true);
  assert.equal(
    await summary.evaluate(
      (element) => element === document.activeElement && element.matches(":focus-visible"),
    ),
    true,
  );
  await ["simulate-execution", "execute-transaction", "automatic-execution-status"].reduce<
    Promise<void>
  >(async (previous, testid) => {
    await previous;
    assert.equal(
      await panel.getByTestId(testid).isVisible(),
      true,
      `${phase}: ${testid} remains visible with details closed`,
    );
  }, Promise.resolve());
  const payerIdentity = panel.locator(".execution-sender code");
  assert.equal((await payerIdentity.textContent())?.trim(), payer.address);
  assert.equal(await payerIdentity.isVisible(), true);
  const changeWallet = panel.getByTestId("execution-connect-wallet");
  assert.equal(
    await changeWallet.count(),
    waitingForWallet ? 0 : 1,
    "A pending submission intentionally removes the Change wallet action",
  );
  if (!waitingForWallet) {
    assert.equal(await changeWallet.isVisible(), true);
    assert.equal(await changeWallet.locator("xpath=ancestor::details").count(), 0);
  }
  await [payerIdentity, panel.getByTestId("execute-transaction")].reduce<Promise<void>>(
    async (previous, locator) => {
      await previous;
      assert.equal(await locator.locator("xpath=ancestor::details").count(), 0);
    },
    Promise.resolve(),
  );
  if ((await panel.getByTestId("execution-error").count()) > 0)
    assert.equal(await panel.getByTestId("execution-error").isVisible(), true);
  if ((await panel.getByTestId("simulation-non-guarantee").count()) > 0) {
    assert.equal(await panel.getByTestId("simulation-non-guarantee").isVisible(), true);
    assert.equal(await panel.getByText("Simulation passed", { exact: true }).isVisible(), true);
  }
  await summary.press("Enter");
  await f.page.clock.runFor(32);
  assert.equal(await details.getAttribute("open"), "");
  assert.equal(await node.evaluate((element) => element.isConnected), true);
  assert.equal(
    await summary.evaluate(
      (element) => element === document.activeElement && element.matches(":focus-visible"),
    ),
    true,
  );
  if ((await panel.getByTestId("simulation-non-guarantee").count()) > 0) {
    await Object.entries({
      Executor: payer.address,
      "Block hash": blockHash,
      "Gas limit": "300000 gas units",
      "Gas price": "1 wei per gas",
    }).reduce<Promise<void>>(async (previous, [label, value]) => {
      await previous;
      const field = details.getByText(label, { exact: true }).locator("..").locator("dd");
      assert.equal((await field.textContent())?.trim(), value);
      assert.equal(await field.isVisible(), true);
    }, Promise.resolve());
  }
  assert.deepEqual(
    await snapshot(),
    before,
    `${phase}: native disclosure toggles preserve canonical fields, stored state and exact transport`,
  );
  executionPresentation.push({
    phase,
    nativeCloseHonored: true,
    sameDetailsNode: true,
    focusVisible: true,
    actionsAndPayerOutsideDetails: true,
  });
  await node.dispose();
}

async function toggleApprovalTools(f: Awaited<ReturnType<typeof start>>) {
  await exact(f.page);
  const manage = f.page.getByTestId("collection-manage");
  const summary = manage.locator(":scope > summary");
  const wasOpen = (await manage.getAttribute("open")) !== null;
  const input = f.page.getByTestId("approval-files");
  const inputNode = await input.elementHandle();
  assert.ok(inputNode);
  const roster = f.page.getByTestId("owner-checklist");
  const rosterOpen = await roster.getAttribute("open");
  const snapshot = async () => ({
    requests: f.requests.length,
    wallet: JSON.stringify(f.calls),
    hash: await f.page.getByTestId("proposal-hash").textContent(),
    count: await f.page.getByTestId("approval-count").textContent(),
    approvals: await f.page.getByTestId("signature-output").inputValue(),
    disabled: await input.isDisabled(),
    storage: await f.page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort())),
  });
  const before = await snapshot();
  await [!wasOpen, wasOpen].reduce<Promise<void>>(async (previous, opened) => {
    await previous;
    await summary.focus();
    await summary.press("Enter");
    assert.equal(await manage.getAttribute("open"), opened ? "" : null);
    assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
    assert.equal(await inputNode.evaluate((node) => node.isConnected), true);
    assert.equal(await roster.getAttribute("open"), rosterOpen);
    await exact(f.page);
    assert.deepEqual(
      await snapshot(),
      before,
      "File-tool toggles preserve the held operation, exact data and transport ledgers",
    );
  }, Promise.resolve());
}
async function exact(page: Page) {
  await revealExactTransactionFields(page);
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  await Object.entries(proposal.transaction).reduce<Promise<void>>(
    async (previous, [field, value]) => {
      await previous;
      const element = page.getByTestId(`review-${field}`);
      assert.equal(
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim(),
        field === "operation" ? "0 · CALL" : String(value),
      );
    },
    Promise.resolve(),
  );
  assert.deepEqual(
    JSON.parse(await page.getByTestId("signature-output").inputValue()),
    [...signatures].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)),
  );
}
async function submit(f: Awaited<ReturnType<typeof start>>) {
  await f.page.getByTestId("execute-transaction").click();
  await pump(
    f.page,
    async () => (await f.page.getByTestId("submission-hash").count()) === 1,
    "Explicit submission receives an accepted hash",
  );
  assert.equal(await f.page.getByTestId("submission-hash").inputValue(), hash);
  assert.equal(f.calls.filter((entry) => entry.method === "eth_sendTransaction").length, 1);
  await f.page.getByTestId("automatic-submission-status").waitFor();
  await pump(
    f.page,
    () => f.count("/api/execution") === 1,
    "Accepted hash starts the actual receipt monitor",
  );
  await f.page.locator('[data-testid="check-submission"][aria-busy="false"]').waitFor();
}
try {
  await Object.entries({ chromium, webkit }).reduce<Promise<void>>(
    async (previousEngine, [engine, type]) => {
      await previousEngine;
      const browser = await type.launch();
      try {
        if (!only)
          await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
            await previous;
            const f = await start(browser, `${engine}-${width}`, width);
            try {
              await connect(f.page);
              await f.page.clock.runFor(1000);
              assert.equal(f.count("/api/proposal/simulate"), 0);
              await imports(f.page, 1);
              await f.page.clock.runFor(1000);
              assert.equal(f.count("/api/proposal/simulate"), 0);
              const deferred = f.page.getByTestId("execution-details");
              assert.equal(
                await deferred.evaluate((node) => (node as HTMLDetailsElement).open),
                false,
                "Supporting execution controls stay deferred below quorum",
              );
              const summary = await f.page.getByTestId("execution-details-summary").boundingBox();
              assert.ok(summary && summary.height >= 44, "Disclosure keeps its touch target");
              await captureExecutionPalettes(f.page, `${engine}-${width}-deferred`);
              await imports(f.page);
              await f.page.clock.runFor(300);
              assert.equal(f.count("/api/proposal/simulate"), 0, "Readiness is debounced");
              await f.page.clock.runFor(200);
              await pump(
                f.page,
                async () => (await f.page.getByTestId("simulation-summary").count()) === 1,
                "Actual App preparation completes after its asynchronous signature-recovery yields",
              );
              assert.equal(f.count("/api/proposal/simulate"), 1);
              await exact(f.page);
              assert.equal(
                f.calls.some((entry) => /sign|send|switch/i.test(entry.method)),
                false,
              );
              const executionPanel = f.page.getByTestId("execution-actions");
              const hierarchy = await executionPanel.evaluate((element) => {
                const action = element.querySelector("[data-testid=execute-transaction]");
                const details = element.querySelector("[data-testid=execution-details]");
                const payerElement = element.querySelector(".execution-sender");
                if (!action || !details || !payerElement)
                  throw new Error("Checked execution decision is incomplete");
                return {
                  actionBottom: action.getBoundingClientRect().bottom,
                  detailsTop: details.getBoundingClientRect().top,
                  payerVisible: payerElement.getClientRects().length > 0,
                  actionHeight: action.getBoundingClientRect().height,
                };
              });
              assert.ok(hierarchy.actionBottom <= hierarchy.detailsTop);
              assert.ok(hierarchy.actionHeight >= 44);
              assert.equal(hierarchy.payerVisible, true);
              executionPresentation.push({ engine, width, hierarchy });
              await captureExecutionPalettes(f.page, `${engine}-${width}`);
              results.push({ engine, width, requests: f.requests, wallet: f.calls });
            } finally {
              f.releaseSimulation();
              f.releaseSend();
              await f.context.close();
            }
          }, Promise.resolve());
        await [
          "failure",
          "timeout",
          "hidden",
          "lifecycle",
          "budget",
          "verified",
          "mismatch",
          "inner-failure",
          "reverted",
          "late-wallet",
        ]
          .filter((name) => !only || name === only)
          .reduce<Promise<void>>(async (previous, name) => {
            await previous;
            const f = await start(browser, `${engine}-${name}`);
            try {
              if (name === "lifecycle") {
                await connect(f.page);
                await imports(f.page, 1);
                const deferredPanel = f.page.getByTestId("execution-actions");
                const deferredNode = await deferredPanel.elementHandle();
                assert.ok(deferredNode);
                const deferredDetails = deferredPanel.getByTestId("execution-details");
                const deferredSummary = deferredPanel.getByTestId("execution-details-summary");
                const exactRefusal = deferredPanel.getByText(
                  "Collect the current owner quorum before simulating execution.",
                  { exact: true },
                );
                const payerWarning = deferredPanel.getByTestId("execution-payer-role");
                assert.equal(
                  await exactRefusal.locator("xpath=ancestor::details").count(),
                  1,
                  "The ordinary below-quorum condition remains mounted in quiet execution controls",
                );
                assert.equal(
                  await payerWarning.locator("xpath=ancestor::details").count(),
                  0,
                  "The fee-payer role warning stays outside the collapsed disclosure",
                );
                assert.equal(
                  await deferredDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  false,
                );
                assert.equal(await exactRefusal.isVisible(), false);
                assert.equal(
                  await f.page.getByRole("heading", { name: "Approvals", exact: true }).count(),
                  1,
                );
                assert.equal(
                  (await f.page.getByTestId("approval-count").textContent())?.trim(),
                  "1 / 2",
                );
                assert.match(
                  (await f.page.getByTestId("review-approval-status").textContent()) ?? "",
                  /^Current owners checked at block \d+\.$/,
                );
                const requestCount = f.requests.length;
                const walletCount = f.calls.length;
                const storageBefore = await f.page.evaluate(() => {
                  const rows: string[] = [];
                  for (let index = 0; index < localStorage.length; index += 1) {
                    const key = localStorage.key(index);
                    if (key !== null) rows.push(`${key}:${localStorage.getItem(key)}`);
                  }
                  return rows.sort();
                });
                await deferredSummary.focus();
                await deferredSummary.press("Enter");
                assert.equal(
                  await deferredDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  true,
                  "The native disclosure opens from the keyboard",
                );
                assert.equal(await exactRefusal.isVisible(), true);
                assert.equal(
                  await deferredSummary.evaluate((node) => node === document.activeElement),
                  true,
                  "Opening the disclosure preserves summary focus",
                );
                assert.equal(f.requests.length, requestCount, "Opening starts no API work");
                assert.equal(f.calls.length, walletCount, "Opening starts no wallet work");
                assert.deepEqual(
                  await f.page.evaluate(() => {
                    const rows: string[] = [];
                    for (let index = 0; index < localStorage.length; index += 1) {
                      const key = localStorage.key(index);
                      if (key !== null) rows.push(`${key}:${localStorage.getItem(key)}`);
                    }
                    return rows.sort();
                  }),
                  storageBefore,
                  "Opening writes no browser records",
                );

                f.setMode("hold");
                await imports(f.page);
                const readyPanel = f.page.getByTestId("execution-actions");
                assert.equal(
                  await deferredNode.evaluate((node) => node.isConnected),
                  false,
                  "Reaching quorum performs the one intentional placement transition",
                );
                await readyPanel.evaluate((node) => node.setAttribute("data-lifecycle-node", "1"));
                const readyDetails = readyPanel.getByTestId("execution-details");
                const readySummary = readyPanel.getByTestId("execution-details-summary");
                await readySummary.focus();
                await f.page.clock.runFor(500);
                await pump(
                  f.page,
                  () => f.count("/api/proposal/simulate") === 1,
                  "Quorum starts the controlled automatic check",
                );
                await requestStarted(f.simulationEntered);
                assert.equal(await readyPanel.getAttribute("data-lifecycle-node"), "1");
                assert.equal(
                  await readyPanel.getAttribute("aria-busy"),
                  "true",
                  "The controlled hold exercises the busy/checking state",
                );
                assert.equal(
                  await readyDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  true,
                  "Checking keeps execution details expanded",
                );
                const checkingStatus = readyPanel.getByTestId("automatic-execution-status");
                assert.match((await checkingStatus.textContent()) ?? "", /Checking execution/);
                assert.equal(
                  await checkingStatus.locator("xpath=ancestor::details").count(),
                  0,
                  "Active execution status remains visible outside the disclosure",
                );
                assert.equal(
                  await readySummary.evaluate((node) => node === document.activeElement),
                  true,
                  "The automatic check does not move disclosure focus",
                );
                await exerciseExecutionDisclosure(f, `${engine}-checking`);
                await toggleApprovalTools(f);
                await readySummary.focus();

                f.setMode("refuse");
                f.releaseSimulation();
                const executionError = readyPanel.getByTestId("execution-error");
                await executionError.waitFor();
                assert.equal(await readyPanel.getAttribute("data-lifecycle-node"), "1");
                assert.equal(
                  await executionError.locator("xpath=ancestor::details").count(),
                  0,
                  "Execution failures remain visible outside the disclosure",
                );
                assert.equal(
                  await readyDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  true,
                  "Returning to idle after a failed check does not close the disclosure",
                );
                assert.equal(
                  await readySummary.evaluate((node) => node === document.activeElement),
                  true,
                  "A failed check does not move focus to the document body",
                );
                await exerciseExecutionDisclosure(f, `${engine}-failed`);
                await toggleApprovalTools(f);
                await readySummary.focus();

                f.setMode("good");
                await readyPanel.getByTestId("simulate-execution").click();
                await pump(
                  f.page,
                  async () => (await readyPanel.getByTestId("simulation-summary").count()) === 1,
                  "A manual retry reaches the checked state",
                );
                assert.equal(await readyPanel.getAttribute("data-lifecycle-node"), "1");
                assert.equal(
                  await readyDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  true,
                );
                // Disabling a clicked native button can blur it without replacing the panel.
                // After settlement the next enabled action must remain focusable.
                const nextAction = readyPanel.getByTestId("execute-transaction");
                assert.equal(await nextAction.isEnabled(), true);
                await nextAction.focus();
                assert.equal(
                  await nextAction.evaluate((node) => node === document.activeElement),
                  true,
                  "The checked panel exposes its next enabled action to keyboard focus",
                );
                const checkedStatus = readyPanel.getByTestId("automatic-execution-status");
                assert.match((await checkedStatus.textContent()) ?? "", /Execution checked/);
                assert.equal(
                  await checkedStatus.locator("xpath=ancestor::details").count(),
                  0,
                  "The checked status remains visible outside the disclosure",
                );
                await exerciseExecutionDisclosure(f, `${engine}-checked`);
                await toggleApprovalTools(f);
                await readySummary.focus();

                f.holdWallet();
                await readyPanel.getByTestId("execute-transaction").click();
                await pump(
                  f.page,
                  () => f.calls.some((entry) => entry.method === "eth_sendTransaction"),
                  "Explicit Execute reaches the controlled wallet after signature-recovery yields",
                );
                await requestStarted(f.sendEntered);
                await readyPanel
                  .getByTestId("execute-transaction")
                  .filter({ hasText: "Waiting for wallet…" })
                  .waitFor();
                assert.equal(await readyPanel.getAttribute("data-lifecycle-node"), "1");
                assert.equal(
                  await readyDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  true,
                  "Wallet waiting keeps the same disclosure expanded",
                );
                assert.equal(await nextAction.isDisabled(), true);
                await readySummary.focus();
                assert.equal(
                  await readySummary.evaluate((node) => node === document.activeElement),
                  true,
                  "A non-disabled disclosure control remains focusable during wallet waiting",
                );
                assert.equal(
                  await readyPanel
                    .getByTestId("automatic-execution-status")
                    .locator("xpath=ancestor::details")
                    .count(),
                  0,
                  "The wallet-waiting status remains visible outside the disclosure",
                );
                await exerciseExecutionDisclosure(f, `${engine}-waiting-wallet`);
                await toggleApprovalTools(f);
                await readySummary.focus();
                f.releaseSend();
                await pump(
                  f.page,
                  async () => (await f.page.getByTestId("submission-hash").count()) === 1,
                  "The controlled wallet returns an accepted hash",
                );
                assert.equal(await readyPanel.getAttribute("data-lifecycle-node"), "1");
                assert.equal(
                  await readyDetails.evaluate((node) => (node as HTMLDetailsElement).open),
                  true,
                  "The final idle transition never automatically closes the disclosure",
                );
                assert.equal(
                  await readySummary.evaluate((node) => node === document.activeElement),
                  true,
                  "External wallet settlement preserves the non-disabled disclosure focus",
                );
                assert.equal(
                  f.calls.filter((entry) => entry.method === "eth_sendTransaction").length,
                  1,
                  "Only the explicit execution action submits",
                );
              } else if (name === "failure" || name === "timeout" || name === "hidden") {
                f.setMode(name === "failure" ? "refuse" : "hold");
                await imports(f.page);
                await connect(f.page);
                await f.page.clock.runFor(500);
                await pump(
                  f.page,
                  () => f.count("/api/proposal/simulate") === 1,
                  "Readiness reaches the actual simulation API",
                );
                await requestStarted(f.simulationEntered);
                if (name === "failure") {
                  await f.page.getByTestId("execution-error").waitFor();
                  await f.page.clock.runFor(5000);
                  assert.equal(
                    f.count("/api/proposal/simulate"),
                    1,
                    "Refusal never automatically retries",
                  );
                } else if (name === "timeout") {
                  await f.page.clock.runFor(25_001);
                  await f.page.getByTestId("execution-error").waitFor();
                  f.releaseSimulation();
                  await f.page.clock.runFor(1000);
                  assert.equal(
                    f.count("/api/proposal/simulate"),
                    1,
                    "Timeout never automatically retries",
                  );
                } else {
                  await visibility(f.page, true, true);
                  f.releaseSimulation();
                  await f.page.clock.runFor(1000);
                  assert.equal(
                    await f.page.getByTestId("simulation-summary").count(),
                    0,
                    "Hidden/cancelled simulation cannot become a reviewed plan",
                  );
                  await visibility(f.page, false);
                  await f.page.clock.runFor(1000);
                  assert.equal(
                    f.count("/api/proposal/simulate"),
                    1,
                    "Foreground does not silently retry an attempted preparation",
                  );
                }
                await exact(f.page);
                assert.equal(
                  await f.page.getByTestId("simulate-execution").isEnabled(),
                  true,
                  `${engine}/${name}: manual check remains usable after refusal, timeout or pause`,
                );
                f.setMode("good");
                await f.page.getByTestId("simulate-execution").click();
                await pump(
                  f.page,
                  async () => (await f.page.getByTestId("simulation-summary").count()) === 1,
                  "Actual App preparation completes after its asynchronous signature-recovery yields",
                );
                assert.equal(f.count("/api/proposal/simulate"), 2);
                assert.equal(
                  f.calls.some((entry) => /sign|send|switch/i.test(entry.method)),
                  false,
                );
              } else {
                await ready(f);
                const balances = f.count("/api/balance");
                if (name === "late-wallet") {
                  f.holdWallet();
                  await f.page.getByTestId("execute-transaction").click();
                  await pump(
                    f.page,
                    () => f.calls.some((entry) => entry.method === "eth_sendTransaction"),
                    "Explicit Execute reaches the controlled wallet",
                  );
                  await requestStarted(f.sendEntered);
                  assert.equal(await f.page.getByTestId("execute-transaction").isDisabled(), true);
                  await f.page.getByTestId("account-home").click();
                  await f.page.getByTestId("review-exit-dialog").waitFor();
                  await f.page.getByTestId("leave-review").click();
                  await f.page.getByTestId("home-view").waitFor();
                  const openedBalance = f.page.waitForResponse((response) => {
                    const url = new URL(response.url());
                    return (
                      url.origin === origin &&
                      url.pathname === "/api/balance" &&
                      url.searchParams.get("chainId") === "31337" &&
                      url.searchParams.get("address") === other &&
                      response.request().method() === "GET"
                    );
                  });
                  await f.page
                    .getByTestId("saved-safe-card")
                    .filter({ hasText: "Operations" })
                    .click();
                  await f.page.getByTestId("account-overview").filter({ hasText: other }).waitFor();
                  // Account markup mounts before its native-balance effect settles.
                  // Establish the new account's opening read before testing an old receipt.
                  const openingResponse = await openedBalance;
                  assert.equal(openingResponse.status(), 200);
                  assert.equal(await openingResponse.finished(), null);
                  await f.page
                    .getByTestId("native-balance")
                    .filter({ hasText: /^1\s+ETH$/ })
                    .waitFor();
                  const openingReads = f.requests.filter((entry) => entry.path === "/api/balance");
                  assert.deepEqual(
                    openingReads.map((entry) => new URLSearchParams(entry.query).get("address")),
                    [safe, other],
                    "Each account has exactly one opening native-balance read",
                  );
                  f.setOutcome("good");
                  f.releaseSend();
                  await pump(
                    f.page,
                    async () => (await f.page.getByTestId("submission-hash").count()) === 1,
                    "Explicit submission receives an accepted hash",
                  );
                  await f.page.clock.runFor(1);
                  await f.page
                    .getByTestId("submission-status")
                    .filter({ hasText: "Safe execution verified" })
                    .waitFor();
                  assert.ok(
                    (await f.page.getByTestId("account-overview").textContent())?.includes(other),
                  );
                  await f.page
                    .locator('[data-testid="check-submission"][aria-busy="false"]')
                    .filter({ hasText: "Check status" })
                    .waitFor();
                  await f.page.clock.runFor(5000);
                  assert.deepEqual(
                    f.requests.filter((entry) => entry.path === "/api/balance"),
                    openingReads,
                    "Old Safe receipt never refreshes either account after switching Safes",
                  );
                  assert.equal(
                    f.count("/api/execution"),
                    1,
                    "Verified old receipt stops monitoring",
                  );
                  assert.equal(
                    f.calls.filter((entry) => entry.method === "eth_sendTransaction").length,
                    1,
                  );
                } else {
                  if (name === "verified") {
                    await exact(f.page);
                    const before = { requests: f.requests.length, wallet: f.calls.length };
                    await assertTextFieldSelection(
                      f.page,
                      f.page.getByTestId("review-data"),
                      f.page.getByTestId("review-refundReceiver").locator("code"),
                      proposal.transaction.data,
                      { settle: () => f.page.clock.runFor(32) },
                    );
                    await f.page.evaluate(() => {
                      const field = document.querySelector<HTMLTextAreaElement>(
                        "[data-testid=review-data]",
                      );
                      const neighbor = document.querySelector<HTMLElement>(
                        "[data-testid=review-refundReceiver] code",
                      );
                      if (!field || !neighbor) throw new Error("Missing exact transaction fields");
                      field.blur();
                      field.setSelectionRange(0, 0);
                      field.focus();
                      neighbor.focus();
                    });
                    await f.page.clock.runFor(32);
                    assert.deepEqual(
                      await f.page.getByTestId("review-data").evaluate((field) => {
                        if (!(field instanceof HTMLTextAreaElement))
                          throw new Error("Missing calldata field");
                        return {
                          focused: field === document.activeElement,
                          start: field.selectionStart,
                          end: field.selectionEnd,
                        };
                      }),
                      { focused: false, start: 0, end: 0 },
                      "A deferred selection does not run after focus leaves the field",
                    );
                    assert.deepEqual(
                      { requests: f.requests.length, wallet: f.calls.length },
                      before,
                    );
                  }
                  await submit(f);
                  if (name === "verified") {
                    const before = { requests: f.requests.length, wallet: f.calls.length };
                    await assertTextFieldSelection(
                      f.page,
                      f.page.getByTestId("submission-hash"),
                      f.page.getByTestId("check-submission"),
                      hash,
                      { reverse: true, settle: () => f.page.clock.runFor(32) },
                    );
                    assert.deepEqual(
                      { requests: f.requests.length, wallet: f.calls.length },
                      before,
                    );
                  }
                  assert.equal(f.count("/api/execution"), 1);
                  assert.equal(
                    f.count("/api/balance"),
                    balances,
                    "Pending inclusion never refreshes assets",
                  );
                  if (name === "budget") {
                    await [2000, 5000, 10000, 10000, 10000].reduce<Promise<void>>(
                      async (previousDelay, ms) => {
                        await previousDelay;
                        const next = f.count("/api/execution") + 1;
                        const responseReady = f.page.waitForResponse(
                          (response) => new URL(response.url()).pathname === "/api/execution",
                        );
                        await f.page.clock.runFor(ms);
                        assert.equal(await (await responseReady).finished(), null);
                        // The button remains visible during a read. Wait for this response to
                        // settle before advancing the completion-relative monitoring delay.
                        await f.page
                          .locator('[data-testid="check-submission"][aria-busy="false"]')
                          .waitFor();
                        assert.equal(f.count("/api/execution"), next);
                      },
                      Promise.resolve(),
                    );
                    await f.page.clock.runFor(30_000);
                    assert.equal(
                      f.count("/api/execution"),
                      6,
                      "The bounded automatic monitor stops after six checks",
                    );
                    assert.equal(f.count("/api/balance"), balances);
                    assert.equal(
                      f.executionBusyFences(),
                      6,
                      "All six checks expose their checking state before their response settles",
                    );
                  } else {
                    await visibility(f.page, true);
                    await f.page.clock.runFor(61_000);
                    assert.equal(
                      f.count("/api/execution"),
                      1,
                      `${engine}/${name}: hidden pages perform no inclusion reads`,
                    );
                    await visibility(f.page, false);
                    await f.page.clock.runFor(1);
                    assert.equal(
                      f.count("/api/execution"),
                      1,
                      "Foreground does not extend an expired monitoring budget",
                    );
                    f.setOutcome(
                      name === "verified"
                        ? "good"
                        : name === "inner-failure"
                          ? "inner-failure"
                          : name === "reverted"
                            ? "reverted"
                            : "mismatch",
                    );
                    // The verified status renders before the monitor and balance
                    // effects finish. Observe the exact refresh, not only that status.
                    const refreshedBalance =
                      name === "verified"
                        ? f.page.waitForResponse((response) => {
                            const url = new URL(response.url());
                            return (
                              url.origin === origin &&
                              url.pathname === "/api/balance" &&
                              url.searchParams.get("chainId") === "31337" &&
                              url.searchParams.get("address") === safe &&
                              response.request().method() === "GET"
                            );
                          })
                        : undefined;
                    await f.page.getByTestId("check-submission").click();
                    await f.page.clock.runFor(1);
                    await f.page
                      .getByTestId("submission-status")
                      .filter({
                        hasText:
                          name === "verified"
                            ? "Safe execution verified"
                            : name === "inner-failure"
                              ? "Safe execution failed"
                              : name === "reverted"
                                ? "Transaction reverted"
                                : "Safe outcome unverified",
                      })
                      .waitFor();
                    if (refreshedBalance) {
                      const response = await refreshedBalance;
                      assert.equal(response.status(), 200);
                      assert.equal(await response.finished(), null);
                    }
                    assert.equal(
                      f.count("/api/balance"),
                      balances + (name === "verified" ? 1 : 0),
                      "Only exact SDK-verified success refreshes the matching Safe assets",
                    );
                    await f.page.clock.runFor(5000);
                    assert.equal(
                      f.count("/api/execution"),
                      2,
                      "A terminal result stops monitoring",
                    );
                    assert.equal(
                      f.count("/api/balance"),
                      balances + (name === "verified" ? 1 : 0),
                      "Settled terminal results cannot cause an extra or unverified asset refresh",
                    );
                  }
                  assert.equal(
                    f.calls.filter((entry) => entry.method === "eth_sendTransaction").length,
                    1,
                    "Monitoring never resubmits",
                  );
                  assert.equal(await f.page.getByTestId("submission-hash").inputValue(), hash);
                }
              }
              results.push({
                engine,
                name,
                requests: f.requests,
                wallet: f.calls,
                executionBusyFences: f.executionBusyFences(),
              });
            } finally {
              f.releaseSimulation();
              f.releaseSend();
              await f.context.close();
            }
          }, Promise.resolve());
      } finally {
        await browser.close();
      }
    },
    Promise.resolve(),
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  if (!only) {
    assert.equal(results.length, 28);
    assert.equal(
      executionPresentation.length,
      16,
      "Eight width decisions and eight held-lifecycle disclosure checks",
    );
    assert.equal(wallet.length, walletBudget);
    assert.deepEqual(
      Object.fromEntries(
        Object.keys(expectedWalletMethods).map((method) => [
          method,
          wallet.filter((entry) => entry.method === method).length,
        ]),
      ),
      expectedWalletMethods,
      "The identity fence adds one network read per observation without extra permissions or sends",
    );
  }
  await writeFile(
    resolve(output, "results.json"),
    JSON.stringify(
      {
        base: "8e35ce262ff0b1fabf17b897d41526070fdd8f08",
        dist,
        results,
        executionPresentation,
        errors,
        external,
      },
      null,
      2,
    ),
  );
  console.log(
    `Automatic execution passed ${results.length} native cases, ${ledger.length} API reads; no automatic signing or submission.`,
  );
} finally {
  await writeFile(
    resolve(output, "request-ledger.json"),
    JSON.stringify({ ledger, wallet, errors, external }, null, 2),
  );
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
}
