import {
  revealDecodingOptions,
  revealExactTransactionFields,
  openAccountSection,
  openActivityCategory,
  openTransactionAction,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { parseProposal, type SafeProposal } from "@safu/core";
import { EIP1967_IMPLEMENTATION_SLOT } from "@safu/core/implementation-abi";
import { encodeFunctionData, encodePacked, parseAbi, zeroAddress } from "viem";

// Actual built React app and shared decoder, synthetic same-origin evidence/API.
// This fixture proves no RPC inclusion, code attestation or contract execution.
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const projectRoot = resolve(appRoot, "../..");
const output = process.env.SAFU_IMPLEMENTATION_ABI_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(projectRoot, output).startsWith(".."))
  throw new Error(
    "Set SAFU_IMPLEMENTATION_ABI_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
await mkdir(output, { recursive: true });
import {
  cloneImplementationPacket,
  directPacket,
  implementationPacket,
  make,
  safe,
  otherSafe,
  target,
  otherTarget,
  implementation,
  owner,
  hostileLabel,
  calldata,
  longCalldata,
  longValue,
  type Variant,
} from "./implementation-abi-fixture.js";
import { safeImportPageSchema } from "@safu/core/safe-import";
let mode:
  | Variant
  | "badchain"
  | "clone"
  | "badtarget"
  | "badslot"
  | "wrong-schema"
  | "unavailable"
  | "notfound"
  | "runtime" = "ordinary";
let holding: "direct" | "implementation" | undefined;
const held: { kind: string; release(): void }[] = [];
const requests: { chainId: number; address: string; kind: string; mode: string }[] = [];
const apiCalls: string[] = [],
  errors: string[] = [],
  unexpected: string[] = [],
  cancelledRequests: string[] = [];
const inspected: SafeProposal[] = [];
const sourceTime = "2026-10-16T12:00:00Z";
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
      inspected.push(proposal);
      return json({
        ...state(proposal.chainId, proposal.safe),
        contractHash: proposal.safeTxHash,
        nonceMatches: true,
      });
    }
    if (url.pathname === "/api/contract-abi") {
      assert.equal(request.method, "GET");
      const kind = url.searchParams.has("mode") ? "implementation" : "direct";
      assert.deepEqual(
        [...url.searchParams.keys()].sort(),
        kind === "implementation" ? ["address", "chainId", "mode"] : ["address", "chainId"],
      );
      if (kind === "implementation") assert.equal(url.searchParams.get("mode"), "implementation");
      const selected = mode;
      requests.push({ chainId, address, kind, mode: selected });
      assert.ok(requests.length < 128);
      let completed = false;
      response.once("close", () => {
        if (!completed) cancelledRequests.push(kind);
      });
      const complete = () => {
        if (response.destroyed) return;
        completed = true;
        if (kind === "direct" && selected !== "unavailable")
          return json(directPacket(chainId, address, selected === "empty" ? "empty" : "ordinary"));
        if (selected === "unavailable" || selected === "notfound" || selected === "runtime") {
          response.statusCode = selected === "notfound" ? 404 : selected === "runtime" ? 409 : 502;
          return json({
            error: {
              code: "implementation_abi_unavailable",
              message:
                "Implementation ABI lookup is unavailable. The original transaction is still available.",
            },
          });
        }
        if (selected === "badchain") return json(implementationPacket(8453, address));
        if (selected === "badtarget") return json(implementationPacket(chainId, otherTarget));
        if (selected === "wrong-schema") return json(directPacket(chainId, address));
        if (selected === "badslot")
          return json({ ...implementationPacket(chainId, address), slotWord: "0x" });
        if (selected === "clone") return json(cloneImplementationPacket(chainId, address));
        return json(implementationPacket(chainId, address, selected));
      };
      if (holding === kind) held.push({ kind, release: complete });
      else complete();
      return;
    }
    if (url.pathname === "/api/function-signatures")
      return json({
        schemaVersion: "safu.function-signatures.v1",
        source: "4byte.directory",
        selector: url.searchParams.get("selector"),
        retrievedAt: sourceTime,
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
          Reflect.get(window, "fixtureIgnoreImplementationAbort") === true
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
  const direct = () => page.getByTestId("lookup-contract-abi").first();
  const implementationLookup = () => page.getByTestId("lookup-implementation-abi").first();
  const directResult = () => page.getByTestId("contract-abi-result").first();
  const implementationResult = () => page.getByTestId("implementation-abi-result").first();
  const implementationError = () => page.getByTestId("implementation-abi-error").first();
  async function takeHeld() {
    if (held.length) return held.shift();
    await new Promise<void>((done, fail) => {
      const interval = setInterval(() => {
        if (held.length) {
          clearInterval(interval);
          clearTimeout(deadline);
          done();
        }
      }, 10);
      const deadline = setTimeout(() => {
        clearInterval(interval);
        fail(new Error("Controlled ABI request did not arrive"));
      }, 3000);
    });
    return held.shift();
  }
  const initial = make();
  await openAccount();
  await importProposal(page, initial);
  await directResult().waitFor();
  assert.equal(
    requests.length,
    1,
    "One automatic direct lookup; implementation lookup remains explicit",
  );
  assert.equal(requests[0]?.kind, "direct");
  const originalDirect = await directResult().innerHTML();
  await revealDecodingOptions(implementationLookup());
  await implementationLookup().focus();
  await page.keyboard.press("Enter");
  await implementationResult().waitFor();
  assert.equal(
    await directResult().innerHTML(),
    originalDirect,
    "Implementation evidence preserves direct evidence",
  );
  assert.match(await implementationResult().innerText(), /Dispatch unverified/);
  assert.equal((await implementationResult().innerText()).includes(target), false);
  assert.equal((await implementationResult().innerText()).includes(implementation), false);
  // Inner value disclosures do not make this inline candidate a collapsed disclosure.
  assert.equal(
    await implementationResult()
      .getByTestId("implementation-abi-candidate")
      .locator(":scope > summary")
      .count(),
    0,
  );
  assert.ok((await implementationResult().innerText()).includes(hostileLabel));
  assert.equal(await implementationResult().locator("img").count(), 0);
  await implementationResult().getByTestId("implementation-abi-source").locator("summary").click();
  assert.ok((await implementationResult().innerText()).includes(target));
  assert.ok((await implementationResult().innerText()).includes(implementation));
  await implementationResult().getByTestId("implementation-abi-source").locator("summary").click();
  assert.equal(
    await page.getByTestId("lookup-function").count(),
    0,
    "Compatible direct ABI suppresses the directory fallback",
  );
  mode = "clone";
  await revealDecodingOptions(implementationLookup());
  await implementationLookup().click();
  await implementationResult().waitFor();
  assert.match(await implementationResult().innerText(), /Canonical ERC-1167 runtime observed/);
  await implementationResult().getByTestId("implementation-abi-source").locator("summary").click();
  const cloneText = await implementationResult().innerText();
  assert.match(cloneText, /Canonical ERC-1167 runtime/);
  assert.ok(cloneText.includes(cloneImplementationPacket().targetRuntimeCode));
  assert.equal(cloneText.includes(EIP1967_IMPLEMENTATION_SLOT), false);
  mode = "ordinary";
  mode = "empty";
  await revealDecodingOptions(direct());
  await direct().click();
  await page.getByTestId("function-lookup-result").first().waitFor();
  await revealDecodingOptions(page.getByTestId("lookup-function").first());
  await page.getByTestId("lookup-function").first().click();
  await page.getByTestId("function-lookup-result").first().waitFor();
  assert.equal(await directResult().count(), 1);
  assert.equal(await implementationResult().count(), 1);
  await unchanged(page, initial);
  mode = "ordinary";
  await revealDecodingOptions(direct());
  await direct().click();
  await directResult().getByTestId("contract-abi-candidate").waitFor();
  assert.equal(await directResult().innerHTML(), originalDirect);

  await (
    [
      "badchain",
      "badtarget",
      "badslot",
      "wrong-schema",
      "unavailable",
      "notfound",
      "runtime",
    ] as const
  ).reduce<Promise<void>>(async (previous, selected) => {
    await previous;
    mode = selected;
    const requestsBefore = requests.length;
    await revealDecodingOptions(implementationLookup());
    await implementationLookup().click();
    await implementationError().waitFor();
    assert.equal(await implementationResult().count(), 0);
    assert.equal(await directResult().innerHTML(), originalDirect);
    assert.match(
      await implementationError().innerText(),
      /unexpected account data|does not match this call|lookup is unavailable/,
    );
    assert.equal((await implementationError().innerText()).includes("ZodError"), false);
    await unchanged(page, initial);
    assert.equal(requests.length, requestsBefore + 1, "Refusal does not trigger another lookup");
    assert.equal(requests.at(-1)?.kind, "implementation");
  }, Promise.resolve());
  await (["empty", "incomplete"] as const).reduce<Promise<void>>(async (previous, selected) => {
    await previous;
    mode = selected;
    await revealDecodingOptions(implementationLookup());
    await implementationLookup().click();
    await implementationResult().waitFor();
    assert.equal(await page.getByTestId(`implementation-abi-${selected}`).count(), 1);
    assert.equal(await directResult().innerHTML(), originalDirect);
  }, Promise.resolve());
  mode = "collision";
  const transfer = encodeFunctionData({
    abi: parseAbi(["function transfer(address,uint256)"]),
    args: [owner, 7n],
  });
  await importProposal(page, make(transfer));
  await revealDecodingOptions(implementationLookup());
  await implementationLookup().click();
  await implementationResult().waitFor();
  assert.equal(await implementationResult().getByTestId("implementation-abi-candidate").count(), 2);
  assert.match(await implementationResult().innerText(), /2 compatible ABI interpretations/);
  assert.match(await implementationResult().innerText(), /transfer\(address,uint256\)/);
  assert.match(await implementationResult().innerText(), /workMyDirefulOwner\(uint256,uint256\)/);
  const decoding = page.getByTestId("review-decoding-details");
  const requestsBeforeResultCollapse = requests.length;
  await decoding.locator(":scope > summary").click();
  assert.equal(await decoding.getAttribute("open"), null);
  assert.equal(await implementationResult().isVisible(), true);
  assert.equal(
    await implementationResult().getByTestId("implementation-abi-candidate").first().isVisible(),
    true,
  );
  assert.equal(requests.length, requestsBeforeResultCollapse);
  mode = "ordinary";

  // Both modes share one active action; cancellation never clears the other evidence.
  await (["direct", "implementation"] as const).reduce<Promise<void>>(async (previous, kind) => {
    await previous;
    await importProposal(page, initial);
    await revealDecodingOptions(direct());
    await direct().click();
    await directResult().waitFor();
    await revealDecodingOptions(implementationLookup());
    await implementationLookup().click();
    await implementationResult().waitFor();
    holding = kind;
    await page.evaluate(() => Reflect.set(window, "fixtureIgnoreImplementationAbort", true));
    const action = kind === "direct" ? direct() : implementationLookup();
    await action.click();
    const pending = await takeHeld();
    assert.ok(pending);
    assert.equal(await direct().isDisabled(), true);
    assert.equal(await implementationLookup().isDisabled(), true);
    const requestsBefore = requests.length;
    await (kind === "direct" ? implementationLookup() : direct()).evaluate((button) =>
      button instanceof HTMLButtonElement ? button.click() : undefined,
    );
    assert.equal(requests.length, requestsBefore, "Disabled sibling action queues nothing");
    await page.getByTestId("cancel-contract-abi").first().focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      (testid) => document.activeElement?.getAttribute("data-testid") === testid,
      kind === "direct" ? "lookup-contract-abi" : "lookup-implementation-abi",
    );
    await releaseResponse(page, pending);
    assert.equal(await (kind === "direct" ? directResult() : implementationResult()).count(), 0);
    assert.equal(await (kind === "direct" ? implementationResult() : directResult()).count(), 1);
    assert.equal(await implementationError().count(), 0);
    holding = undefined;
  }, Promise.resolve());

  // A late response ignores transport abort; changing one identity axis must still fence admission.
  await (["direct", "implementation"] as const).reduce<Promise<void>>(async (previous, kind) => {
    await previous;
    await [
      make(calldata, 0, otherTarget),
      make(calldata, 1),
      make(calldata, 0, target, 8453),
      make(calldata, 0, target, 1, otherSafe),
      make(`0x${calldata.slice(2, -1)}8`),
    ].reduce<Promise<void>>(async (previousAxis, next) => {
      await previousAxis;
      holding = undefined;
      await openAccount();
      await importProposal(page, initial);
      holding = kind;
      await revealDecodingOptions(kind === "direct" ? direct() : implementationLookup());
      await (kind === "direct" ? direct() : implementationLookup()).click();
      const pending = await takeHeld();
      assert.ok(pending);
      if (next.chainId !== 1 || next.safe !== safe) await openAccount(next.chainId, next.safe);
      await importProposal(page, next);
      await releaseResponse(page, pending);
      assert.equal(await directResult().count(), 0);
      assert.equal(await implementationResult().count(), 0);
      assert.equal(await page.getByTestId("contract-abi-error").count(), 0);
      assert.equal(await implementationError().count(), 0);
      await unchanged(page, next);
    }, Promise.resolve());
    holding = undefined;
  }, Promise.resolve());
  await (["direct", "implementation"] as const).reduce<Promise<void>>(async (previous, kind) => {
    await previous;
    mode = "unavailable";
    holding = undefined;
    await openAccount();
    await importProposal(page, initial);
    holding = kind;
    await revealDecodingOptions(kind === "direct" ? direct() : implementationLookup());
    await (kind === "direct" ? direct() : implementationLookup()).click();
    const pending = await takeHeld();
    assert.ok(pending);
    const next = make(calldata, 0, otherTarget);
    await importProposal(page, next);
    await releaseResponse(page, pending);
    assert.equal(await page.getByTestId("contract-abi-error").count(), 0);
    assert.equal(await implementationError().count(), 0);
    assert.equal(await directResult().count(), 0);
    assert.equal(await implementationResult().count(), 0);
    await unchanged(page, next);
    holding = undefined;
    mode = "ordinary";
  }, Promise.resolve());
  await page.evaluate(() => Reflect.set(window, "fixtureIgnoreImplementationAbort", false));
  await (["direct", "implementation"] as const).reduce<Promise<void>>(async (previous, kind) => {
    await previous;
    await openAccount();
    await importProposal(page, initial);
    holding = kind;
    const before = cancelledRequests.length;
    await revealDecodingOptions(kind === "direct" ? direct() : implementationLookup());
    await (kind === "direct" ? direct() : implementationLookup()).click();
    const pending = await takeHeld();
    assert.ok(pending);
    await page.getByTestId("cancel-contract-abi").first().focus();
    await page.keyboard.press("Enter");
    await new Promise<void>((done, fail) => {
      const interval = setInterval(() => {
        if (cancelledRequests.length > before) {
          clearInterval(interval);
          clearTimeout(deadline);
          done();
        }
      }, 10);
      const deadline = setTimeout(() => {
        clearInterval(interval);
        fail(new Error("Native ABI cancellation did not close transport"));
      }, 3000);
    });
    pending.release();
    holding = undefined;
    assert.equal(await implementationResult().count(), 0);
    assert.equal(await implementationError().count(), 0);
  }, Promise.resolve());

  // Full long arguments/provenance and local refusal remain readable at four widths.
  mode = "long";
  await importProposal(page, make(longCalldata));
  await revealDecodingOptions(direct());
  await direct().click();
  await directResult().waitFor();
  await revealDecodingOptions(implementationLookup());
  await implementationLookup().click();
  await implementationResult().waitFor();
  // Inner value disclosures do not make this inline candidate a collapsed disclosure.
  assert.equal(
    await implementationResult()
      .getByTestId("implementation-abi-candidate")
      .locator(":scope > summary")
      .count(),
    0,
  );
  await implementationResult().getByTestId("implementation-abi-source").locator("summary").click();
  const expectedProvenance = implementationPacket(1, target, "long");
  const provenanceText = await implementationResult().innerText();
  for (const value of [
    expectedProvenance.target,
    expectedProvenance.implementation,
    expectedProvenance.blockHash,
    expectedProvenance.slot,
    expectedProvenance.slotWord,
    expectedProvenance.targetRuntimeCodeHash,
    expectedProvenance.implementationAbi.runtimeCodeHash,
    expectedProvenance.implementationAbi.abiDigest,
  ])
    assert.ok(provenanceText.includes(value));
  const geometry: unknown[] = [];
  await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    await page.setViewportSize({ width, height: 900 });
    // The inline candidate stays visible; its long value is deliberately disclosed separately.
    const valueDisclosure = implementationResult()
      .getByTestId("implementation-abi-candidate")
      .locator("details.decoded-argument-disclosure");
    const valueSummary = valueDisclosure.locator(":scope > summary");
    const valueText = valueDisclosure.locator("pre");
    const readsBeforeValue = apiCalls.length;
    assert.equal(await valueDisclosure.getAttribute("open"), null);
    assert.equal(await valueText.isVisible(), false);
    await valueSummary.focus();
    await page.keyboard.press("Enter");
    await valueText.waitFor({ state: "visible" });
    const expectedValue = JSON.stringify(longValue).replace(/\u202e/g, "\\u202e");
    assert.equal(await valueText.innerText(), expectedValue);
    assert.ok((await implementationResult().innerText()).includes("\\u202e"));
    assert.equal((await implementationResult().innerText()).includes("\u202e"), false);
    await valueText.focus();
    assert.equal(await page.evaluate(() => getSelection()?.toString()), expectedValue);
    assert.equal(
      apiCalls.length,
      readsBeforeValue,
      "Disclosing and selecting values adds no reads",
    );
    await revealDecodingOptions(implementationLookup());
    await implementationLookup().scrollIntoViewIfNeeded();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.screenshot({
      path: join(output, `implementation-provenance-${width}.png`),
      fullPage: true,
    });
    await valueSummary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await valueText.isVisible(), false);
    assert.equal(apiCalls.length, readsBeforeValue, "Closing a value adds no reads");
    mode = "badslot";
    await revealDecodingOptions(implementationLookup());
    await implementationLookup().click();
    await implementationError().waitFor();
    const bounds = await implementationError().evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: innerHeight,
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
      };
    });
    assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.height, JSON.stringify(bounds));
    assert.ok(bounds.scroll <= bounds.width);
    geometry.push(bounds);
    assert.equal(await directResult().count(), 1);
    await page.screenshot({ path: join(output, `implementation-error-${width}.png`) });
    mode = "long";
    await revealDecodingOptions(implementationLookup());
    await implementationLookup().click();
    await implementationResult().waitFor();
    // Inner value disclosures do not make this inline candidate a collapsed disclosure.
    assert.equal(
      await implementationResult()
        .getByTestId("implementation-abi-candidate")
        .locator(":scope > summary")
        .count(),
      0,
    );
    await implementationResult()
      .getByTestId("implementation-abi-source")
      .locator("summary")
      .click();
  }, Promise.resolve());
  await unchanged(page, make(longCalldata));

  // Captured direct form evidence is retained; it does not hide the optional implementation action.
  await openAccount();
  await page.getByTestId("import-proposal-back").click();
  await openTransactionAction(page, "interact-with-contract");
  await page.getByTestId("contract-target").fill(target);
  await page.getByTestId("lookup-contract-functions").click();
  await page.getByTestId("contract-function").selectOption("setRecipient(address,uint256)");
  await page.getByTestId("contract-argument-0").fill(owner);
  await page.getByTestId("contract-argument-1").fill("7");
  await page.getByTestId("review-contract-transaction").click();
  await page.getByTestId("transaction-review").waitFor();
  const composed = inspected.at(-1);
  assert.ok(composed);
  assert.equal(await direct().count(), 0);
  assert.equal(await directResult().count(), 1);
  assert.equal(await implementationLookup().count(), 1);
  const frozenDirect = await directResult().innerHTML();
  await revealDecodingOptions(implementationLookup());
  await implementationLookup().click();
  await implementationResult().waitFor();
  assert.equal(await directResult().innerHTML(), frozenDirect);
  await unchanged(page, composed);

  await openAccount();
  const entry = encodePacked(
    ["uint8", "address", "uint256", "uint256", "bytes"],
    [0, target, 0n, BigInt((calldata.length - 2) / 2), calldata],
  );
  const batch = make(
    encodeFunctionData({ abi: parseAbi(["function multiSend(bytes)"]), args: [entry] }),
    1,
  );
  await [make(calldata, 1), make(calldata, 0, zeroAddress), make("0x"), batch].reduce<
    Promise<void>
  >(async (previous, next) => {
    await previous;
    const before = requests.length;
    await importProposal(page, next);
    if (next === batch) await page.locator("[data-call-path='0'] > summary").click();
    assert.equal(await implementationLookup().count(), 0);
    assert.equal(requests.length, before, "Ineligible calls do not query implementation evidence");
    await unchanged(page, next);
  }, Promise.resolve());
  // Legacy readable source snapshots stay wholly offline, including expanded nested details.
  const offline = safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: sourceTime,
    status: "ok",
    coverage: "source-page",
    rows: [initial, batch].map((proposal) => ({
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
    })),
    examined: 2,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
  await openAccount();
  await page.getByTestId("import-proposal-back").click();
  await page.evaluate((seed) => {
    localStorage.setItem(
      "safu.safe-activity.v1",
      JSON.stringify({ schemaVersion: "safu.safe-activity.v1", pages: [seed] }),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: "safu.safe-activity.v1" }));
  }, offline);
  await openActivityCategory(page);
  const offlineDetails = (hash: SafeProposal["safeTxHash"]) =>
    page
      .locator(`[data-testid=safe-activity-row][data-proposal-hash="${hash}"]`)
      .getByTestId("toggle-activity-details");
  await offlineDetails(initial.safeTxHash).waitFor();
  const offlineRequests = requests.length;
  await offlineDetails(initial.safeTxHash).click();
  assert.equal(
    await page
      .getByTestId("activity-calldata-details")
      .getByTestId("lookup-implementation-abi")
      .count(),
    0,
  );
  await openActivityCategory(page);
  await offlineDetails(batch.safeTxHash).click();
  const encodedCalls = page.getByTestId("explanation-encoded-calls");
  assert.equal(await encodedCalls.getAttribute("open"), null);
  await encodedCalls.locator(":scope > summary").click();
  await page.locator("[data-call-path='0'] > summary").click();
  assert.equal(
    await page.getByTestId("activity-calldata-details").locator("[data-testid^=lookup-]").count(),
    0,
  );
  assert.equal(requests.length, offlineRequests);
  const walletCalls = await page.evaluate(() => Reflect.get(window, "fixtureWalletRequests"));
  assert.deepEqual(walletCalls, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  await writeFile(
    join(output, "results.json"),
    JSON.stringify(
      { requests, apiCalls, cancelledRequests, geometry, walletCalls, unexpected, errors },
      null,
      2,
    ) + "\n",
  );
  console.log(
    JSON.stringify({
      lookups: requests.length,
      apiCalls: apiCalls.length,
      cancelledTransports: cancelledRequests.length,
      walletCalls: 0,
      externalRequests: 0,
      errors: 0,
    }),
  );
} finally {
  await browser?.close();
  server.close();
  await once(server, "close");
}
