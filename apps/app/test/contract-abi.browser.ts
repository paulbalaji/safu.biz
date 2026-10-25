import {
  revealDecodingOptions,
  revealExactTransactionFields,
  openAccountSection,
  openActivityCategory,
  openTransactionAction,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import {
  createProposal,
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  parseProposal,
  type ContractAbiEvidence,
  type SafeProposal,
} from "@safu/core";
import { encodeFunctionData, encodePacked, parseAbi, zeroAddress, type Hex } from "viem";

// Actual built React app and shared decoder, synthetic same-origin evidence/API.
// This fixture proves no RPC inclusion, code attestation or contract execution.
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const projectRoot = resolve(appRoot, "../..");
const output = process.env.SAFU_ABI_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(projectRoot, output).startsWith(".."))
  throw new Error("Set SAFU_ABI_SCREENSHOTS to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const otherSafe = "0x2222222222222222222222222222222222222222";
const target = "0x3333333333333333333333333333333333333333";
const otherTarget = "0x4444444444444444444444444444444444444444";
const owner = "0x5555555555555555555555555555555555555555";
const hostileLabel = "<img src=x onerror=alert(1)>";
const calldata = encodeFunctionData({
  abi: parseAbi(["function setRecipient(address,uint256)"]),
  args: [owner, 7n],
});
const ordinaryAbi = [
  {
    type: "function",
    name: "setRecipient",
    inputs: [
      { name: hostileLabel, type: "address" },
      { name: "quantity", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
];
const collisionAbi = [
  {
    type: "function",
    name: "transfer",
    inputs: [
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
  {
    type: "function",
    name: "workMyDirefulOwner",
    inputs: [
      { name: "first", type: "uint256" },
      { name: "second", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
];
const make = (data = calldata, operation: 0 | 1 = 0, to = target, chainId = 1, account = safe) =>
  createProposal({
    chainId,
    safe: account,
    transaction: {
      to,
      data,
      operation,
      value: "19",
      safeTxGas: "17",
      baseGas: "23",
      gasPrice: "29",
      gasToken: owner,
      refundReceiver: otherTarget,
      nonce: "7",
    },
  });
const initial = make();
type Mode =
  | "exact"
  | "match"
  | "empty"
  | "collision"
  | "incomplete"
  | "control"
  | "digest"
  | "unavailable";
let mode: Mode = "exact";
let holding = false;
const held: { release(): void }[] = [];
const heldRequests = new EventEmitter();
const requests: { chainId: number; address: string; mode: Mode }[] = [];
const apiCalls: string[] = [];
const errors: string[] = [];
const unexpected: string[] = [];
const cancelledRequests: string[] = [];
const source = {
  provider: "sourcify",
  matchId: "123",
  runtimeMatch: "exact_match",
  retrievedAt: "2026-10-15T12:00:00Z",
  verifiedAt: "2025-01-01T12:00:00Z",
} as const;
function packet(chainId: number, address: string, selected: Mode): ContractAbiEvidence {
  const abi =
    selected === "collision"
      ? collisionAbi
      : selected === "empty"
        ? []
        : selected === "incomplete"
          ? [
              ...ordinaryAbi,
              {
                type: "function",
                name: "unsupported",
                inputs: [{ name: "unsupported", type: "fixed128x18" }],
                outputs: [],
              },
            ]
          : ordinaryAbi;
  return contractAbiEvidenceSchema.parse({
    ...normalizeContractAbi(abi),
    schemaVersion: "safu.contract-abi.v1",
    chainId,
    address,
    blockNumber: "123",
    blockHash: `0x${"ab".repeat(32)}`,
    runtimeCodeHash: `0x${"cd".repeat(32)}`,
    source: { ...source, runtimeMatch: selected === "match" ? "match" : "exact_match" },
  });
}
function state(chainId: number, address: string) {
  return {
    chainId,
    safe: address,
    blockNumber: "123",
    version: "1.5.0",
    nonce: "7",
    owners: [owner],
    threshold: 1,
  };
}
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };
    if (url.pathname.startsWith("/api/")) apiCalls.push(url.pathname);
    if (url.pathname === "/api/chains")
      return json({
        chains: [1, 8453].map((chainId) => ({
          chainId,
          name: chainId === 1 ? "Ethereum" : "Base",
          nativeCurrencySymbol: "ETH",
          nativeCurrencyDecimals: 18,
        })),
      });
    const chainId = Number(url.searchParams.get("chainId"));
    const address = url.searchParams.get("address") ?? safe;
    if (url.pathname === "/api/safe") return json(state(chainId, address));
    if (url.pathname === "/api/balance")
      return json({ chainId, safe: address, blockNumber: "123", balance: "1000000000000000000" });
    if (url.pathname === "/api/token-discovery")
      return json({
        chainId,
        safe: url.searchParams.get("safe"),
        source: "alchemy-token-api",
        retrievedAt: "2026-10-16T00:00:00Z",
        candidates: [],
        nextPageKey: null,
        examined: 0,
        skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
        labelsIncomplete: false,
      });
    if (url.pathname === "/api/safe-import")
      return json({
        schemaVersion: "safu.safe-import.v1",
        chainId,
        safe: url.searchParams.get("safe"),
        kind: url.searchParams.get("kind"),
        offset: Number(url.searchParams.get("offset")),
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
      });
    if (url.pathname === "/api/proposal/inspect") {
      let text = "";
      for await (const chunk of request) {
        text += String(chunk);
        assert.ok(text.length < 1_048_576);
      }
      const proposal = parseProposal(JSON.parse(text));
      return json({
        ...state(proposal.chainId, proposal.safe),
        contractHash: proposal.safeTxHash,
        nonceMatches: true,
      });
    }
    if (url.pathname === "/api/contract-abi") {
      assert.equal(request.method, "GET");
      assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId"]);
      const selected = mode;
      let completed = false;
      response.once("close", () => {
        if (!completed) cancelledRequests.push(address);
      });
      requests.push({ chainId, address, mode: selected });
      const complete = () => {
        if (response.destroyed) return;
        completed = true;
        if (selected === "unavailable") {
          response.statusCode = 502;
          return json({
            error: {
              code: "abi_unavailable",
              message:
                "Contract ABI lookup is unavailable. The original transaction is still available.",
            },
          });
        }
        const result = packet(chainId, address, selected);
        if (selected === "digest") result.abiDigest = `0x${"00".repeat(32)}`;
        if (selected === "control") {
          const first = result.functions[0];
          if (!first) throw new Error("Missing fixture function");
          first.inputNames[0] = "bad\u001b[31m";
        }
        json(result);
      };
      if (holding) {
        held.push({ release: complete });
        heldRequests.emit("held");
      } else complete();
      return;
    }
    if (url.pathname === "/api/function-signatures")
      return json({
        schemaVersion: "safu.function-signatures.v1",
        source: "4byte.directory",
        selector: url.searchParams.get("selector"),
        retrievedAt: source.retrievedAt,
        complete: true,
        signatures: [{ signature: "setRecipient(address,uint256)", sourceRecordId: "1" }],
      });
    assert.ok(!url.pathname.startsWith("/api/"), `Unexpected API ${url.pathname}`);
    const dist = join(appRoot, "dist");
    const file = resolve(dist, url.pathname === "/" ? "index.html" : `.${url.pathname}`);
    assert.ok(!relative(dist, file).startsWith(".."));
    response.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(file)] ?? "application/octet-stream",
    );
    response.end(await readFile(file));
  })().catch((error: unknown) => {
    errors.push(String(error));
    if (!response.headersSent) response.writeHead(500);
    response.end("Fixture failure");
  });
});
async function importProposal(page: Page, proposal: SafeProposal, name = "proposal") {
  if (await page.getByTestId("transaction-review").isVisible())
    await page.getByTestId("edit-transaction").click();
  await page.getByTestId("proposal-file").setInputFiles({
    name: `${name}.json`,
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
async function unchanged(page: Page, proposal: SafeProposal) {
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const element = page.getByTestId(`review-${field}`);
      assert.equal(await element.isVisible(), true);
      assert.equal(
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim(),
        field === "operation"
          ? `${value} · ${value === 0 ? "CALL" : "DELEGATECALL"}`
          : String(value),
      );
    }),
  );
  const downloading = page.waitForEvent("download");
  await page.getByTestId("export-proposal").click();
  const path = await (await downloading).path();
  assert.ok(path);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), proposal);
}
async function clickHeldLookup(button: Locator) {
  // Busy UI precedes delivery to the fixture server. Observe the actual held
  // request before canceling, changing scope or taking it from the queue.
  const observed = once(heldRequests, "held", { signal: AbortSignal.timeout(8000) });
  await Promise.all([observed, button.click()]);
}
async function releaseResponse(page: Page, pending: (typeof held)[number]) {
  const delivered = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/contract-abi",
  );
  pending.release();
  await (await delivered).finished();
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
let browser: Browser | undefined;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const binding = server.address();
  assert.ok(binding && typeof binding !== "string");
  const origin = `http://127.0.0.1:${binding.port}`;
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
  });
  await context.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      if (unexpected.length < 16) unexpected.push(route.request().url());
      await route.abort();
    } else await route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(
    ({ account, another, walletOwner }) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({
          schemaVersion: "safu.saved-safes.v1",
          safes: [
            { chainId: 1, safe: account, name: "Treasury" },
            { chainId: 8453, safe: account, name: "Base treasury" },
            { chainId: 1, safe: another, name: "Operations" },
          ],
        }),
      );
      Reflect.set(window, "fixtureWalletRequests", []);
      Reflect.set(window, "ethereum", {
        async request({ method }: { method: string }) {
          const ledger: unknown = Reflect.get(window, "fixtureWalletRequests");
          if (!Array.isArray(ledger)) throw new Error("Missing wallet ledger");
          ledger.push(method);
          if (method === "eth_accounts" || method === "eth_requestAccounts") return [walletOwner];
          if (method === "eth_chainId") return "0x1";
          throw new Error("Unexpected wallet request");
        },
      });
      // Selected race witnesses deliberately prevent transport cancellation from
      // hiding a missing scope/revision check. Other cases use native fetch abort.
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (
          url.startsWith("/api/contract-abi") &&
          Reflect.get(window, "fixtureIgnoreAbiAbort") === true
        ) {
          const options = { ...init };
          delete options.signal;
          return nativeFetch(input, options);
        }
        return nativeFetch(input, init);
      };
    },
    { account: safe, another: otherSafe, walletOwner: owner },
  );
  await page.goto(origin);
  async function openAccount(chainId = 1, account = safe) {
    if (!(await page.getByTestId("home-view").isVisible()))
      await page.getByTestId("account-home").click();
    await page
      .locator(
        `[data-testid="saved-safe-card"][data-chain-id="${chainId}"][data-safe-address="${account}"]`,
      )
      .click();
    await page.getByTestId("account-overview").waitFor();
    await page
      .locator('[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]')
      .getByText("Asset sources", { exact: true })
      .waitFor();
    await openActivityCategory(page, "pending");
    await page
      .getByTestId("safe-activity-pending")
      .getByText("This network has no supported Safe index for transaction import.", {
        exact: true,
      })
      .waitFor();
    await openActivityCategory(page, "history");
    await page
      .getByTestId("safe-activity-history")
      .getByText("This network has no supported Safe index for transaction import.", {
        exact: true,
      })
      .waitFor();
    await openAccountSection(page, "overview");
    await openTransactionAction(page, "import-proposal-action");
  }
  await openAccount();
  await importProposal(page, initial);

  const lookup = () => page.getByTestId("lookup-contract-abi").first();
  const result = () => page.getByTestId("contract-abi-result").first();
  const lookupError = () => page.getByTestId("contract-abi-error").first();
  await result().waitFor();
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], { chainId: 1, address: target, mode: "exact" });
  assert.match(await result().innerText(), /exact runtime match/);
  // Inner value disclosures do not make this inline candidate a collapsed disclosure.
  assert.equal(
    await result().getByTestId("contract-abi-candidate").locator(":scope > summary").count(),
    0,
  );
  assert.ok((await result().innerText()).includes(hostileLabel));
  assert.equal(await result().locator("img").count(), 0);
  assert.equal(
    await page.getByTestId("lookup-function").count(),
    0,
    "Compatible automatic ABI suppresses the directory fallback",
  );
  await unchanged(page, initial);
  await page.setViewportSize({ width: 390, height: 900 });
  await page
    .getByTestId("transaction-explanation")
    .screenshot({ path: join(output, "abi-call-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page
    .getByTestId("transaction-explanation")
    .screenshot({ path: join(output, "abi-call-desktop.png") });
  const geometry: unknown[] = [];
  await result().getByTestId("contract-abi-source").locator("summary").click();
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    await page.setViewportSize({ width, height: 900 });
    await revealDecodingOptions(lookup());
    await lookup().scrollIntoViewIfNeeded();
    const dimensions = await page.evaluate(() => ({
      width: innerWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    assert.ok(dimensions.scroll <= dimensions.width, `Overflow at ${width}`);
    geometry.push(dimensions);
    await page.screenshot({ path: join(output, `abi-${width}.png`), fullPage: true });
  }, Promise.resolve());
  await (["match", "empty", "incomplete"] as const).reduce<Promise<void>>(
    async (previous, selected) => {
      await previous;
      mode = selected;
      await revealDecodingOptions(lookup());
      await lookup().click();
      await result().waitFor();
      if (selected === "match") assert.match(await result().innerText(), /metadata differs/);
      if (selected === "empty") {
        assert.equal(await result().getByTestId("contract-abi-empty").isVisible(), true);
        await page.getByTestId("function-lookup-result").first().waitFor();
        await revealDecodingOptions(page.getByTestId("lookup-function").first());
        await page.getByTestId("lookup-function").first().click();
        await page.getByTestId("function-lookup-result").first().waitFor();
        assert.equal(
          await result().isVisible(),
          true,
          "Directory fallback preserves separate ABI evidence",
        );
      }
      if (selected === "incomplete")
        assert.equal(await result().getByTestId("contract-abi-incomplete").isVisible(), true);
    },
    Promise.resolve(),
  );
  await (["control", "digest", "unavailable"] as const).reduce<Promise<void>>(
    async (previous, selected) => {
      await previous;
      mode = selected;
      await revealDecodingOptions(lookup());
      await lookup().click();
      await lookupError().waitFor();
      assert.equal(await result().count(), 0);
      await unchanged(page, initial);
    },
    Promise.resolve(),
  );
  mode = "collision";
  const transfer = encodeFunctionData({
    abi: parseAbi(["function transfer(address,uint256)"]),
    args: [owner, 7n],
  });
  await importProposal(page, make(transfer));
  await revealDecodingOptions(lookup());
  await lookup().click();
  await result().waitFor();
  assert.equal(await result().getByTestId("contract-abi-candidate").count(), 2);
  assert.match(await result().getByTestId("contract-abi-ambiguity").innerText(), /2 compatible/);
  assert.match(await result().innerText(), /transfer\(address,uint256\)/);
  assert.match(await result().innerText(), /workMyDirefulOwner\(uint256,uint256\)/);
  const decoding = page.getByTestId("review-decoding-details");
  const requestsBeforeResultCollapse = requests.length;
  await decoding.locator(":scope > summary").click();
  assert.equal(await decoding.getAttribute("open"), null);
  assert.equal(await result().isVisible(), true);
  assert.equal(await result().getByTestId("contract-abi-candidate").first().isVisible(), true);
  assert.equal(requests.length, requestsBeforeResultCollapse);
  mode = "exact";
  holding = true;
  await page.evaluate(() => Reflect.set(window, "fixtureIgnoreAbiAbort", true));
  await revealDecodingOptions(lookup());
  await clickHeldLookup(lookup());
  const collapsedAbiOptions = page.getByTestId("review-decoding-details");
  const requestsBeforeCollapse = requests.length;
  await collapsedAbiOptions.locator(":scope > summary").click();
  assert.equal(await lookup().isVisible(), false);
  assert.equal(requests.length, requestsBeforeCollapse);
  assert.equal(await page.getByTestId("cancel-contract-abi").first().isVisible(), true);
  await page.getByTestId("cancel-contract-abi").first().focus();
  await page.getByTestId("cancel-contract-abi").first().click();
  await page.waitForFunction(
    () =>
      document.activeElement ===
      document.querySelector("[data-testid=review-decoding-details] > summary"),
  );
  const cancelled = held.shift();
  assert.ok(cancelled);
  await releaseResponse(page, cancelled);
  assert.equal(await result().count(), 0);
  // Change only one identity axis at a time while an old request ignores abort.
  await [
    make(calldata, 0, otherTarget),
    make(calldata, 1),
    make(calldata, 0, target, 8453),
    make(calldata, 0, target, 1, otherSafe),
  ].reduce<Promise<void>>(async (previous, next) => {
    await previous;
    await openAccount();
    await importProposal(page, initial);
    await revealDecodingOptions(lookup());
    await clickHeldLookup(lookup());
    await page.getByTestId("cancel-contract-abi").first().waitFor();
    const pending = held.shift();
    assert.ok(pending);
    if (next.chainId !== 1 || next.safe !== safe) await openAccount(next.chainId, next.safe);
    await importProposal(page, next);
    await releaseResponse(page, pending);
    assert.equal(await result().count(), 0);
    assert.equal(await lookupError().count(), 0);
  }, Promise.resolve());
  holding = false;
  await page.evaluate(() => Reflect.set(window, "fixtureIgnoreAbiAbort", false));
  await openAccount();
  await importProposal(page, initial);
  holding = true;
  const cancellationCount = cancelledRequests.length;
  await revealDecodingOptions(lookup());
  await clickHeldLookup(lookup());
  await page.getByTestId("cancel-contract-abi").first().waitFor();
  await page.getByTestId("cancel-contract-abi").first().click();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("data-testid") === "lookup-contract-abi",
  );
  await new Promise<void>((done, failed) => {
    const deadline = setTimeout(() => {
      clearInterval(check);
      failed(new Error("Native cancellation did not close the request"));
    }, 3000);
    const check = setInterval(() => {
      if (cancelledRequests.length > cancellationCount) {
        clearInterval(check);
        clearTimeout(deadline);
        done();
      }
    }, 10);
  });
  const aborted = held.shift();
  assert.ok(aborted);
  aborted.release();
  holding = false;
  const entry = (to: Hex) =>
    encodePacked(
      ["uint8", "address", "uint256", "uint256", "bytes"],
      [0, to, 0n, BigInt((calldata.length - 2) / 2), calldata],
    );
  const batch = encodeFunctionData({
    abi: parseAbi(["function multiSend(bytes)"]),
    args: [`${entry(target)}${entry(zeroAddress).slice(2)}${entry(target).slice(2)}`],
  });
  const batched = make(batch, 1);
  await importProposal(page, batched);
  const beforeExpansion = requests.length;
  await page.locator("[data-call-path='0'] > summary").click();
  await page.locator("[data-call-path='1'] > summary").click();
  assert.equal(requests.length, beforeExpansion, "Expanding encoded calls makes no lookup");
  assert.equal(
    await page.locator("[data-call-path='1']").getByTestId("lookup-contract-abi").isDisabled(),
    true,
  );
  assert.match(
    await page.locator("[data-call-path='0']").innerText(),
    /encoded target inside an unverified batch/,
  );
  const batchRootAbi = page.getByTestId("contract-abi-lookup").first();
  const batchRootContext = batchRootAbi.getByTestId("contract-abi-delegate-context");
  const batchRootOptions = batchRootAbi.getByTestId("abi-decode-options");
  assert.equal(await page.getByTestId("review-delegate-warning").isVisible(), true);
  assert.equal(await batchRootContext.count(), 1);
  assert.equal(await batchRootContext.isVisible(), false);
  assert.equal(await batchRootOptions.getAttribute("open"), null);
  const batchRootSummary = batchRootOptions.locator(":scope > summary");
  await batchRootSummary.focus();
  await batchRootSummary.press("Enter");
  assert.equal(await batchRootContext.isVisible(), true);
  assert.match(await batchRootContext.innerText(), /A target ABI does not resolve that context/);
  await batchRootSummary.press("Enter");
  assert.equal(await batchRootOptions.getAttribute("open"), null);
  assert.equal(await batchRootContext.isVisible(), false);
  assert.equal(await page.getByTestId("review-delegate-warning").isVisible(), true);
  assert.equal(requests.length, beforeExpansion, "Opening ABI context makes no lookup");
  await revealDecodingOptions(
    page.locator("[data-call-path='0']").getByTestId("lookup-contract-abi"),
  );
  await page.locator("[data-call-path='0']").getByTestId("lookup-contract-abi").click();
  await page.locator("[data-call-path='0']").getByTestId("contract-abi-result").waitFor();
  await unchanged(page, batched);
  holding = true;
  await page.evaluate(() => Reflect.set(window, "fixtureIgnoreAbiAbort", true));
  await revealDecodingOptions(
    page.locator("[data-call-path='0']").getByTestId("lookup-contract-abi"),
  );
  await clickHeldLookup(page.locator("[data-call-path='0']").getByTestId("lookup-contract-abi"));
  await page.locator("[data-call-path='0']").getByTestId("cancel-contract-abi").waitFor();
  const previousPath = held.shift();
  assert.ok(previousPath);
  await page.locator("[data-call-path='0'] > summary").click();
  await page.locator("[data-call-path='2'] > summary").click();
  await releaseResponse(page, previousPath);
  assert.equal(
    await page.locator("[data-call-path='2']").getByTestId("contract-abi-result").count(),
    0,
  );

  // A local form draft survives returning to the same account, including the
  // exact selected definition and values, without asking its source again.
  holding = false;
  mode = "exact";
  await page.evaluate(() => Reflect.set(window, "fixtureIgnoreAbiAbort", false));
  await openAccount();
  await page.locator("main .back-link").click();
  await openTransactionAction(page, "interact-with-contract");
  await page.getByTestId("contract-target").fill(target);
  await page.getByTestId("lookup-contract-functions").click();
  await page.getByTestId("contract-function").selectOption("setRecipient(address,uint256)");
  await page.getByTestId("contract-argument-0").fill(owner);
  await page.getByTestId("contract-argument-1").fill("7");
  const lookupsBeforeReopen = requests.length;
  await page.getByTestId("contract-back").click();
  await openTransactionAction(page, "interact-with-contract");
  assert.equal(
    await page.getByTestId("contract-target").inputValue(),
    target,
    "Back and reopen retains this Safe's contract draft",
  );
  assert.equal(
    await page.getByTestId("contract-function").inputValue(),
    "setRecipient(address,uint256)",
  );
  assert.equal(await page.getByTestId("contract-argument-0").inputValue(), owner);
  assert.equal(await page.getByTestId("contract-argument-1").inputValue(), "7");
  assert.equal(await page.getByTestId("contract-source-block").textContent(), "123");
  assert.equal(requests.length, lookupsBeforeReopen, "Reopening a local draft performs no lookup");

  await openAccount(8453);
  await page.locator("main .back-link").click();
  await openTransactionAction(page, "interact-with-contract");
  assert.equal(await page.getByTestId("contract-target").inputValue(), "");
  assert.equal(await page.getByTestId("contract-function").count(), 0);
  assert.equal(requests.length, lookupsBeforeReopen, "A network change clears without a lookup");

  // Even a transport that ignores abort cannot populate the next form instance.
  holding = true;
  await page.evaluate(() => Reflect.set(window, "fixtureIgnoreAbiAbort", true));
  await page.getByTestId("contract-target").fill(target);
  await clickHeldLookup(page.getByTestId("lookup-contract-functions"));
  await page.getByTestId("cancel-contract-lookup").waitFor();
  const oldForm = held.shift();
  assert.ok(oldForm);
  await page.getByTestId("contract-back").click();
  await openTransactionAction(page, "interact-with-contract");
  await releaseResponse(page, oldForm);
  assert.equal(await page.getByTestId("contract-target").inputValue(), target);
  assert.equal(await page.getByTestId("contract-function").count(), 0);
  assert.equal(await page.getByTestId("contract-argument-0").count(), 0);
  assert.equal(requests.length, lookupsBeforeReopen + 1);
  holding = false;
  assert.deepEqual(await page.evaluate(() => Reflect.get(window, "fixtureWalletRequests")), []);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(
      {
        genuineEvmProof: false,
        requests,
        apiCalls,
        geometry,
        cancelledRequests,
        walletRequests: [],
        externalRequests: unexpected,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      screenshots: output,
      lookups: requests.length,
      widths: geometry,
      status: "passed",
    }),
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
