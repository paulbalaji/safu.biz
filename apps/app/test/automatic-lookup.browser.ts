import {
  revealDecodingOptions,
  revealExactTransactionFields,
  openActivityCategory,
  openTransactionAction,
} from "./account-ui-fixture.js";
import { unsupportedSafeImportFixture } from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium, webkit, type Page } from "playwright";
import {
  contractAbiEvidenceSchema,
  normalizeContractAbi,
  createProposal,
  parseProposal,
  type SafeProposal,
} from "@safu/core";
import { encodeFunctionData, encodePacked, parseAbi, zeroAddress, type Address } from "viem";

// Built App and real shared encoders/decoders; only same-origin read APIs are controlled.
// No wallet, RPC, Sourcify entitlement or EVM execution is claimed by this fixture.
const assets = resolve(
  process.env.SAFU_AUTO_LOOKUP_ASSETS ?? resolve(import.meta.dirname, "../dist"),
);
const safe = "0x1111111111111111111111111111111111111111";
const owner = "0x2222222222222222222222222222222222222222";
const targets = [3, 4, 5, 6].map((index): Address => `0x${String(index).repeat(40)}`);
const target = targets[0],
  other = targets[1],
  heldTarget = targets[2],
  lastTarget = targets[3];
assert.ok(target && other && heldTarget && lastTarget);
const metadataAbi = parseAbi(["function changeMetadata(uint8 nextDecimals,string nextSymbol)"]);
const genericAbi = parseAbi(["function setRecipient(address recipient,uint256 quantity)"]);
const genericData = encodeFunctionData({ abi: genericAbi, args: [owner, 7n] });
const proposal = (address: Address, operation: 0 | 1 = 0, data = genericData) =>
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: address,
      value: "0",
      data,
      operation,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "7",
    },
  });
const state = {
  chainId: 1,
  safe,
  blockNumber: "123",
  version: "1.5.0",
  nonce: "7",
  owners: [owner],
  threshold: 1,
};
let empty = false;
const abiRequests: string[] = [],
  directoryRequests: string[] = [],
  apiRequests: string[] = [];
const held: (() => void)[] = [];
function packet(address: string) {
  return contractAbiEvidenceSchema.parse({
    ...normalizeContractAbi(empty ? [] : address === target ? metadataAbi : genericAbi),
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address,
    blockNumber: "123",
    blockHash: `0x${"11".repeat(32)}`,
    runtimeCodeHash: `0x${"22".repeat(32)}`,
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: "2026-10-16T00:00:00Z",
    },
  });
}
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };
    if (url.pathname.startsWith("/api/")) apiRequests.push(url.pathname);
    if (url.pathname === "/api/chains")
      return json({
        chains: [
          { chainId: 1, name: "Ethereum", nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
        ],
      });
    if (url.pathname === "/api/token-discovery") {
      assert.deepEqual([...url.searchParams.entries()].sort(), [
        ["chainId", "1"],
        ["safe", safe],
      ]);
      return json({
        chainId: 1,
        safe,
        source: "alchemy-token-api",
        retrievedAt: "2026-10-16T00:00:00Z",
        candidates: [],
        nextPageKey: null,
        examined: 0,
        skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
        labelsIncomplete: false,
      });
    }
    if (url.pathname === "/api/safe-import") return json(unsupportedSafeImportFixture(url));
    if (url.pathname === "/api/safe") return json(state);
    if (url.pathname === "/api/balance")
      return json({ chainId: 1, safe, blockNumber: "123", balance: "1000000000000000000" });
    if (url.pathname === "/api/import/transactions")
      return json({
        schemaVersion: "safu.safe-import.v1",
        chainId: 1,
        safe,
        kind: url.searchParams.get("kind"),
        offset: Number(url.searchParams.get("offset")),
        source: "safe-transaction-service",
        retrievedAt: "2026-10-16T00:00:00Z",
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
        assert.ok(text.length <= 1_048_576);
      }
      const parsed = parseProposal(JSON.parse(text));
      return json({ ...state, contractHash: parsed.safeTxHash, nonceMatches: true });
    }
    if (url.pathname === "/api/contract-abi") {
      assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId"]);
      assert.equal(url.searchParams.get("chainId"), "1");
      const address = url.searchParams.get("address");
      assert.ok(address);
      abiRequests.push(address);
      const evidence = packet(address);
      const complete = () => {
        if (!response.destroyed) json(evidence);
      };
      if (address === heldTarget) held.push(complete);
      else complete();
      return;
    }
    if (url.pathname === "/api/function-signatures") {
      assert.deepEqual([...url.searchParams.keys()], ["selector"]);
      const selector = url.searchParams.get("selector");
      assert.equal(selector, genericData.slice(0, 10));
      directoryRequests.push(selector);
      return json({
        schemaVersion: "safu.function-signatures.v1",
        selector,
        source: "4byte.directory",
        retrievedAt: "2026-10-16T00:00:00Z",
        complete: true,
        signatures: [{ signature: "setRecipient(address,uint256)", sourceRecordId: "1" }],
      });
    }
    assert.ok(!url.pathname.startsWith("/api/"), `Unexpected API ${url.pathname}`);
    const file = resolve(
      assets,
      url.pathname === "/" ||
        (request.headers.accept?.includes("text/html") &&
          !url.pathname.startsWith("/api/") &&
          extname(url.pathname) === "")
        ? "index.html"
        : `.${url.pathname}`,
    );
    assert.ok(file.startsWith(assets + sep));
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
    console.error(error);
    response.statusCode = 500;
    response.end("Controlled fixture failed");
  });
});
async function signedFields(page: Page, input: SafeProposal) {
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(input.transaction).map(async ([name, value]) => {
      const field = page.getByTestId(`review-${name}`);
      assert.equal(
        name === "data" ? await field.inputValue() : (await field.textContent())?.trim(),
        name === "operation"
          ? `${value} · ${value === 0 ? "CALL" : "DELEGATECALL"}`
          : String(value),
      );
    }),
  );
  assert.equal((await page.getByTestId("proposal-hash").textContent())?.trim(), input.safeTxHash);
}
async function open(page: Page, input: SafeProposal) {
  await page.getByTestId("account-home").click();
  await page.getByTestId("home-view").waitFor();
  await page.getByTestId("open-transaction-home").click();
  await page.getByTestId("proposal-file").setInputFiles({
    name: "proposal.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(input)),
  });
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  await signedFields(page, input);
}
try {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const listening = server.address();
  assert.ok(listening && typeof listening === "object");
  const origin = `http://127.0.0.1:${listening.port}`;
  await (
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const
  ).reduce<Promise<void>>(async (previous, [engine, launcher]) => {
    await previous;
    abiRequests.length = 0;
    directoryRequests.length = 0;
    apiRequests.length = 0;
    empty = false;
    const browser = await launcher.launch();
    try {
      const page = await browser.newPage({
        acceptDownloads: true,
        viewport: { width: 1280, height: 900 },
      });
      page.setDefaultTimeout(5000);
      const errors: string[] = [],
        external: string[] = [];
      let walletRequests = 0;
      await page.exposeFunction("__safuUnexpectedWallet", () => {
        walletRequests += 1;
        throw new Error("No wallet action is authorized in this fixture");
      });
      page.on("pageerror", (error) => errors.push(error.message));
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
      await page.addInitScript(() => {
        Reflect.set(window, "ethereum", {
          request() {
            const bridge: unknown = Reflect.get(window, "__safuUnexpectedWallet");
            if (typeof bridge !== "function") throw new Error("Missing fixture wallet ledger");
            return bridge();
          },
        });
      });
      await page.goto(origin);
      try {
        await page.getByTestId("home-view").waitFor();
      } catch (failure) {
        console.error(
          JSON.stringify({
            engine,
            errors,
            external,
            body: (await page.locator("body").innerText()).slice(0, 1000),
          }),
        );
        throw failure;
      }
      await page.getByTestId("add-safe").click();
      await page.getByTestId("safe-name").fill("Local ABI fixture");
      await page.getByTestId("safe-address").fill(safe);
      await page.getByTestId("load-safe").click();
      await page.getByTestId("account-overview").waitFor();
      await openTransactionAction(page, "interact-with-contract");
      await page.getByTestId("contract-target").fill("0x");
      await page.waitForTimeout(550);
      await page.getByTestId("contract-target").fill(zeroAddress);
      await page.waitForTimeout(550);
      assert.equal(abiRequests.length, 0, "Incomplete and zero targets never auto-lookup");
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          writable: true,
          value: "hidden",
        });
      });
      await page.getByTestId("contract-target").fill(target);
      await page.waitForTimeout(550);
      assert.equal(abiRequests.length, 0, "A hidden input does not start optional work");
      await page.evaluate(() => {
        Reflect.set(document, "visibilityState", "visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      try {
        await page.getByTestId("contract-function").waitFor();
      } catch (failure) {
        console.error(
          JSON.stringify({ engine, phase: "automatic contract entry", abiRequests, errors }),
        );
        throw failure;
      }
      assert.deepEqual(
        abiRequests,
        [target],
        "Valid target loads after debounce without clicking Lookup",
      );
      await page.getByTestId("contract-function").selectOption("changeMetadata(uint8,string)");
      await page.getByTestId("contract-argument-0").fill("8");
      await page.getByTestId("contract-argument-1").fill("NEXT");
      await page.getByTestId("review-contract-transaction").click();
      const composed = proposal(
        target,
        0,
        encodeFunctionData({ abi: metadataAbi, args: [8, "NEXT"] }),
      );
      await page.getByTestId("transaction-review").waitFor();
      await signedFields(page, composed);
      await page.getByTestId("contract-abi-result").waitFor();
      assert.equal(await page.getByTestId("lookup-contract-abi").count(), 0);
      await page.getByTestId("edit-transaction").click();
      await page.getByTestId("contract-function").waitFor();
      assert.equal(abiRequests.length, 1, "Frozen Edit reuses exact composer evidence");
      await page.getByTestId("contract-target").fill("");
      await page.getByTestId("contract-target").fill(target);
      await page.getByTestId("contract-function").waitFor();
      assert.equal(abiRequests.length, 1, "Returning to a target reuses bounded cached evidence");
      await page.getByTestId("lookup-contract-functions").click();
      await page.getByTestId("contract-function").waitFor();
      assert.equal(abiRequests.length, 2, "Explicit Refresh bypasses the cache once");
      await page.getByTestId("contract-back").click();
      await open(page, proposal(other));
      await page.getByTestId("contract-abi-result").waitFor();
      assert.equal(
        directoryRequests.length,
        0,
        "A full calldata-compatible ABI avoids directory work",
      );
      await signedFields(page, proposal(other));
      empty = true;
      await revealDecodingOptions(page.getByTestId("lookup-contract-abi"));
      await page.getByTestId("lookup-contract-abi").click();
      await page.getByTestId("contract-abi-empty").waitFor();
      await page.getByTestId("function-lookup-result").waitFor();
      assert.equal(
        directoryRequests.length,
        1,
        "No fitting ABI automatically falls back to selector only",
      );
      await signedFields(page, proposal(other));
      empty = false;
      await open(page, proposal(heldTarget));
      await page.getByTestId("cancel-contract-abi").waitFor();
      assert.equal(held.length, 1);
      await page.getByTestId("edit-transaction").click();
      await page.getByTestId("proposal-file").setInputFiles({
        name: "new.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(proposal(lastTarget))),
      });
      await page.getByTestId("import-proposal").click();
      await page.getByTestId("contract-abi-result").waitFor();
      held.shift()?.();
      await signedFields(page, proposal(lastTarget));
      await page.getByTestId("contract-abi-source").locator("summary").click();
      assert.ok((await page.getByTestId("contract-abi-result").innerText()).includes(lastTarget));
      const beforeDelegate = abiRequests.length,
        beforeDirectory = directoryRequests.length;
      await open(page, proposal(other, 1));
      await page.waitForTimeout(850);
      assert.equal(abiRequests.length, beforeDelegate);
      assert.equal(directoryRequests.length, beforeDirectory);
      await page.getByTestId("account-home").click();
      const retainedProposal = proposal(other);
      await page.evaluate(
        ({ offline }) => {
          localStorage.setItem(
            "safu.safe-activity.v1",
            JSON.stringify({
              schemaVersion: "safu.safe-activity.v3",
              generation: "legacy",
              scopes: [],
              pages: [
                {
                  schemaVersion: "safu.safe-import.v1",
                  chainId: 1,
                  safe: offline.safe,
                  kind: "pending",
                  offset: 0,
                  source: "safe-transaction-service",
                  retrievedAt: "2026-10-16T00:00:00Z",
                  status: "ok",
                  coverage: "source-page",
                  rows: [
                    {
                      proposal: offline,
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
                  hasMore: false,
                  nextOffset: null,
                },
              ],
            }),
          );
        },
        { offline: retainedProposal },
      );
      await page.reload();
      await page.getByTestId("saved-safe-card").click();
      await openActivityCategory(page, "pending");
      await page.getByTestId("toggle-activity-details").click();
      await page.getByTestId("activity-calldata-details").waitFor();
      await page.waitForTimeout(850);
      assert.equal(
        abiRequests.length,
        beforeDelegate,
        "Retained local detail expansion stays offline",
      );
      assert.equal(directoryRequests.length, beforeDirectory);
      const packed = encodePacked(
        ["uint8", "address", "uint256", "uint256", "bytes"],
        [0, other, 0n, BigInt((genericData.length - 2) / 2), genericData],
      );
      await open(
        page,
        proposal(
          other,
          1,
          encodeFunctionData({ abi: parseAbi(["function multiSend(bytes)"]), args: [packed] }),
        ),
      );
      await page.getByTestId("explanation-call").locator("summary").click();
      await page.waitForTimeout(850);
      assert.equal(abiRequests.length, beforeDelegate, "Expanded nested calls remain manual");
      assert.equal(directoryRequests.length, beforeDirectory);
      await [320, 390, 768, 1280].reduce<Promise<void>>(async (step, width) => {
        await step;
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }, Promise.resolve());
      assert.equal(walletRequests, 0, "The persistent ledger covers every phase, including reload");
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      console.log(
        JSON.stringify({
          engine,
          abiRequests,
          directoryRequests,
          apiRequests: apiRequests.length,
          walletRequests,
          fourWidths: true,
          errors,
          external,
        }),
      );
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
} finally {
  for (const finish of held.splice(0)) finish();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
