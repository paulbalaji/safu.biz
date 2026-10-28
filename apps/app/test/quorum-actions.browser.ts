import { runApprovalLifecycleChecks } from "./approval-collection-lifecycle.browser.js";
import { revealExactTransactionFields } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type BrowserContext, type Page } from "playwright";
import {
  browserSimulationRequestSchema,
  createProposal,
  encodeExecuteTransaction,
  parseProposal,
  safeTypedData,
  validateAndPackSignatures,
  validateOwnerSignatures,
  type SafeProposal,
} from "@safu/core";
import { getAddress, numberToHex, toEventSelector, zeroAddress, type Address } from "viem";
import { z } from "zod";
import { CONTACTS_KEY, validateContacts } from "../src/contacts.js";
import { privateKeyToAccount } from "viem/accounts";
import {
  createProposalApprovalHandoff,
  parseProposalApprovalHandoff,
} from "../src/proposal-approval-handoff.js";

// Built-app presentation/lifecycle witness with real local EOA signatures and
// controlled API/wallet responses. This does not prove EVM execution or inclusion.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(project, "apps/app/dist");
const engineName = process.env.SAFU_QUORUM_BROWSER ?? "chromium";
if (engineName !== "chromium" && engineName !== "webkit")
  throw new Error("SAFU_QUORUM_BROWSER must be chromium or webkit");
const engine = engineName === "webkit" ? webkit : chromium;
const measureImports = process.env.SAFU_QUORUM_MEASURE_IMPORT === "1";
if (process.env.SAFU_QUORUM_MEASURE_IMPORT !== undefined && !measureImports)
  throw new Error("SAFU_QUORUM_MEASURE_IMPORT must be1 when set");
const ownerIdentities = process.env.SAFU_QUORUM_OWNER_IDENTITIES === "1";
if (process.env.SAFU_QUORUM_OWNER_IDENTITIES !== undefined && !ownerIdentities)
  throw new Error("SAFU_QUORUM_OWNER_IDENTITIES must be1 when set");
assert(
  !(ownerIdentities && measureImports),
  "Owner identities and import measurement are separate profiles",
);
let identityOwners: Address[] | undefined;
let measurementOwners: Address[] = [];
// macOS WebKit uses Option-Tab to visit all clickable controls; plain Tab skips buttons.
// https://support.apple.com/guide/safari/cpsh003/mac
const forwardTab = engineName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
const output = process.env.SAFU_QUORUM_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_QUORUM_SCREENSHOTS to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const safe = "0x4444444444444444444444444444444444444444";
const recipient = "0x5555555555555555555555555555555555555555";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const payer = privateKeyToAccount(numberToHex(3, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "7",
    data: "0x",
    operation: 0,
    safeTxGas: "19",
    baseGas: "23",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: "7",
  },
});
const signatures = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const payerSignature = {
  owner: payer.address,
  signature: await payer.signTypedData(safeTypedData(proposal)),
};
const canonicalSignatures = [...signatures].sort((left, right) =>
  BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
);
const packed = await validateAndPackSignatures(
  proposal,
  signatures,
  [alice.address, bob.address],
  2,
);
const blockHash = numberToHex(123, { size: 32 });
const sentHash = numberToHex(999, { size: 32 });
const errors: string[] = [];
const unexpected: string[] = [];
const ledger: { path: string; method: string; body?: unknown; snapshotMode: string }[] = [];
const walletCalls: string[] = [];
const accountCheckPresentation: unknown[] = [];
let account = payer.address;
let chain = 31337;
let rejectSignature = false;
let executionIncluded = false;
let executionFailed = false;
let accountReadbackFails = false;
let accountReadbackBlock = "123";
let mode: "current" | "future" | "stale" | "unknown" | "removed" | "inconsistent" | "three-owner" =
  "current";
function inspectionHold() {
  function deferred() {
    let complete: (() => void) | undefined;
    const promise = new Promise<void>((settle) => {
      complete = settle;
    });
    return {
      promise,
      resolve() {
        if (!complete) throw new Error("Deferred inspection control was not initialized");
        complete();
      },
    };
  }
  return {
    entered: deferred(),
    release: deferred(),
    finished: deferred(),
  };
}
let heldInspection: ReturnType<typeof inspectionHold> | undefined;
const snapshot = (next: SafeProposal) => ({
  chainId: next.chainId,
  safe: next.safe,
  version: "1.5.0",
  blockNumber: "123",
  nonce: mode === "future" ? "6" : mode === "stale" || mode === "inconsistent" ? "8" : "7",
  owners:
    ownerIdentities && identityOwners
      ? identityOwners
      : measureImports
        ? measurementOwners
        : mode === "removed"
          ? [alice.address, payer.address]
          : mode === "three-owner"
            ? [alice.address, bob.address, payer.address]
            : [alice.address, bob.address],
  threshold: 2,
  contractHash: next.safeTxHash,
  nonceMatches:
    mode === "current" || mode === "removed" || mode === "inconsistent" || mode === "three-owner",
});
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
    if (relative(dist, file).startsWith("..")) {
      response.writeHead(404).end();
      return;
    }
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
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
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
let browser: Browser | undefined;
const measurements: unknown[] = [];

async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function start(context: BrowserContext, transactionInput: unknown = proposal) {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => {
    if (errors.length < 16) errors.push(error.message);
  });
  await page.exposeFunction("quorumWalletRequest", async (input: unknown) => {
    assert.ok(
      input && typeof input === "object" && "method" in input && typeof input.method === "string",
    );
    const method = input.method;
    walletCalls.push(method);
    assert.ok(walletCalls.length <= 128, "Wallet request budget");
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [account];
    if (method === "eth_chainId") return numberToHex(chain);
    if (method === "eth_signTypedData_v4") {
      if (rejectSignature) return { rejected: true };
      assert.equal(account, alice.address);
      return signatures[0]?.signature;
    }
    if (method === "eth_sendTransaction") {
      assert.ok("params" in input && Array.isArray(input.params));
      assert.deepEqual(input.params, [
        {
          from: payer.address,
          to: safe,
          data: encodeExecuteTransaction(proposal, packed),
          value: "0x0",
          gas: "0x493e0",
          gasPrice: "0x1",
          chainId: "0x7a69",
          type: "0x0",
        },
      ]);
      return sentHash;
    }
    throw new Error(`Unexpected wallet method: ${method}`);
  });
  await page.addInitScript(() => {
    Reflect.set(window, "ethereum", {
      on() {},
      removeListener() {},
      request(input: unknown) {
        const bridge: unknown = Reflect.get(window, "quorumWalletRequest");
        if (typeof bridge !== "function") throw new Error("Missing controlled wallet bridge");
        return Promise.resolve(bridge(input)).then((result: unknown) => {
          if (result && typeof result === "object" && "rejected" in result)
            throw { code: 4001, message: "Controlled owner rejection" };
          return result;
        });
      },
    });
  });
  await page.route("**/*", async (route) => {
    try {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        unexpected.push(url.origin);
        await route.abort();
        return;
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      const body: unknown = route.request().postDataJSON();
      if (ledger.length >= 128) throw new Error("API request budget exceeded");
      ledger.push({
        path: url.pathname,
        method: route.request().method(),
        snapshotMode: mode,
        ...(body === null ? {} : { body }),
      });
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
      if (url.pathname === "/api/safe") {
        assert.equal(url.searchParams.get("chainId"), "31337");
        assert.equal(url.searchParams.get("address"), safe);
        if (accountReadbackFails)
          return route.fulfill({
            status: 503,
            json: { error: { code: "busy", message: "Account refresh unavailable." } },
          });
        const {
          chainId,
          safe: currentSafe,
          version,
          blockNumber,
          nonce,
          owners,
          threshold,
        } = snapshot(proposal);
        return route.fulfill({
          json: {
            chainId,
            safe: currentSafe,
            version,
            blockNumber: accountReadbackBlock === "123" ? blockNumber : accountReadbackBlock,
            nonce: executionIncluded ? (executionFailed ? "9" : "8") : nonce,
            owners,
            threshold,
          },
        });
      }
      if (url.pathname === "/api/balance")
        return route.fulfill({
          json: { chainId: 31337, safe, blockNumber: "123", balance: "1000000000000000000" },
        });
      if (url.pathname === "/api/proposal/inspect") {
        const next = parseProposal(body);
        assert.equal(next.safeTxHash, proposal.safeTxHash);
        const hold = heldInspection;
        try {
          if (hold) {
            hold.entered.resolve();
            await hold.release.promise;
            if (route.request().failure()) return;
          }
          if (mode === "unknown")
            return await route.fulfill({
              status: 503,
              json: { error: { code: "busy", message: "Account check unavailable." } },
            });
          return await route.fulfill({ json: snapshot(next) });
        } finally {
          hold?.finished.resolve();
        }
      }
      if (url.pathname === "/api/proposal/simulate") {
        const request = browserSimulationRequestSchema.parse(body);
        assert.deepEqual(request.proposal, proposal);
        assert.equal(request.packedSignatures, packed);
        assert.equal(request.sender, payer.address);
        return route.fulfill({
          json: {
            state: snapshot(proposal),
            sender: payer.address,
            data: encodeExecuteTransaction(proposal, packed),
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
      if (url.pathname === "/api/execution" && executionIncluded)
        return route.fulfill({
          json: {
            chainId: 31337,
            safe,
            transactionHash: sentHash,
            status: "mined",
            transaction: {
              hash: sentHash,
              from: payer.address,
              to: safe,
              value: "0",
              input: encodeExecuteTransaction(proposal, packed),
              gas: "300000",
              gasPrice: "1",
              blockNumber: "123",
              blockHash,
            },
            receipt: {
              transactionHash: sentHash,
              status: "success",
              blockNumber: "123",
              blockHash,
              logs: [
                {
                  address: safe,
                  data: numberToHex(0, { size: 32 }),
                  topics: [
                    toEventSelector(
                      executionFailed
                        ? "ExecutionFailure(bytes32,uint256)"
                        : "ExecutionSuccess(bytes32,uint256)",
                    ),
                    proposal.safeTxHash,
                  ],
                  removed: false,
                },
              ],
            },
          },
        });
      if (url.pathname === "/api/execution")
        return route.fulfill({
          json: { chainId: 31337, safe, transactionHash: sentHash, status: "pending" },
        });
      unexpected.push(url.pathname);
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: "Unexpected fixture request" } },
      });
    } catch (error) {
      if (errors.length < 16)
        errors.push(error instanceof Error ? error.message : "Unknown fixture route error");
      await route.fulfill({
        status: 500,
        json: {
          error: { code: "fixture_error", message: "Controlled fixture refused this request." },
        },
      });
    }
  });
  await page.goto(origin);
  await page.getByTestId("open-transaction-home").click();
  await page.getByTestId("proposal-file").setInputFiles({
    name: "transaction.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(transactionInput)),
  });
  const inputText = JSON.stringify(transactionInput);
  await page.waitForFunction(
    (text) =>
      document.querySelector<HTMLTextAreaElement>("[data-testid=proposal-import]")?.value === text,
    inputText,
  );
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  return page;
}

async function downloadHandoff(page: Page) {
  const pending = page.waitForEvent("download");
  await page.getByTestId("export-handoff").click();
  const path = await (await pending).path();
  assert.ok(path, "Handoff download has a readable local path");
  const text = await readFile(path, "utf8");
  return { text, handoff: parseProposalApprovalHandoff(JSON.parse(text)) };
}
async function downloadProposal(page: Page) {
  const pending = page.waitForEvent("download", { timeout: 5000 });
  await page.getByTestId("export-proposal").click();
  const download = await pending;
  assert.equal(
    download.suggestedFilename(),
    `safu-proposal-${proposal.safeTxHash.slice(2, 10)}.json`,
  );
  const path = await download.path();
  assert.ok(path);
  const size = await stat(path);
  assert(size.isFile() && size.size <= 16 * 1024);
  const bytes = await readFile(path);
  assert.equal(bytes.length, size.size);
  assert.equal(bytes.toString("utf8"), `${JSON.stringify(proposal, null, 2)}\n`);
}
async function imports(page: Page, count: 1 | 2) {
  const entries = signatures.slice(0, count);
  return importApprovalPayload(page, entries, entries);
}
async function openApprovalCollection(page: Page) {
  const manage = page.getByTestId("collection-manage");
  if ((await manage.getAttribute("open")) === null)
    await manage.locator(":scope > summary").click();
  assert.equal(await manage.getAttribute("open"), "");
  assert.equal(await page.getByTestId("approval-files").isVisible(), true);
}
async function importApprovalPayload(
  page: Page,
  payload: unknown,
  expectedEntries: readonly { owner: string }[],
) {
  await openApprovalCollection(page);
  await page.getByTestId("approval-files").setInputFiles({
    name: "approvals.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(payload)),
  });
  await assertImportedApprovals(page, expectedEntries);
}
async function assertImportedApprovals(page: Page, expectedEntries: readonly { owner: string }[]) {
  const count = expectedEntries.length;
  await page.waitForFunction(
    (n) =>
      document.querySelector("[data-testid=approval-count]")?.textContent?.trim() === `${n} / 2`,
    count,
  );
  await frames(page);
  const timeline = page.getByTestId("transaction-timeline");
  assert.equal(await timeline.getByTestId("timeline-verified-signature").count(), count);
  assert.equal(await timeline.locator("time").count(), 0, "Files do not invent signing dates");
  await Promise.all(
    expectedEntries.map(async (entry) => {
      assert.equal(await timeline.getByTitle(entry.owner, { exact: true }).count(), 1);
    }),
  );
}
async function connect(page: Page, execution: boolean, expected = true) {
  const trigger = execution
    ? page.getByRole("button", { name: "Connect wallet for fees", exact: true })
    : page
        .locator("section[data-testid=owner-approval]")
        .getByRole("button", { name: "Connect wallet", exact: true });
  assert.equal(
    await page.getByTestId("sign-proposal").count(),
    0,
    "Known disconnected review has no signing action",
  );
  const signingExplanation = page.getByText(
    "Approval signs the exact fields shown here. It does not send funds or execute this transaction.",
    { exact: true },
  );
  assert.equal(await signingExplanation.count(), 0);
  const methodsBeforeConnection = walletCalls.length;
  await trigger.click();
  await page
    .getByTestId("wallet-chooser")
    .getByTestId("wallet-option")
    .filter({ hasText: "Legacy browser wallet" })
    .click();
  await page.waitForFunction(() => !document.querySelector("[data-testid=wallet-chooser]"));
  if (!expected) {
    await page
      .getByText(
        "Switch your wallet to chain 31337, then reconnect. Safu will not switch networks automatically.",
        { exact: true },
      )
      .waitFor();
    assert.equal(
      await page.getByTestId("sign-proposal").count(),
      0,
      "Refused connection stays disconnected",
    );
    assert.equal(await signingExplanation.count(), 0);
    assert.deepEqual(
      walletCalls
        .slice(methodsBeforeConnection)
        .filter((method) => /sign|send|switch/i.test(method)),
      [],
    );
    return;
  }
  await page.waitForFunction(
    () =>
      document.querySelector(".wallet-chip")?.textContent?.includes("Change wallet") ||
      document.querySelector("[data-testid=execution-actions]")?.textContent?.includes("0x"),
  );
  await frames(page);
  assert.equal(
    await page.getByTestId("sign-proposal").count(),
    1,
    "A connected wallet retains its ordinary signing action",
  );
  assert.equal(
    await signingExplanation.count(),
    1,
    "Connected review retains the signing explanation",
  );
  if (!execution)
    assert.equal(
      await signingExplanation.isVisible(),
      true,
      "Signing scope is explained before approval",
    );
  assert.deepEqual(
    walletCalls.slice(methodsBeforeConnection).filter((method) => /sign|send|switch/i.test(method)),
    [],
    "Connection does not sign, submit or switch networks",
  );
}
async function captureAccountCheck(page: Page, stage: string) {
  const screenshotDirectory = output;
  assert.ok(screenshotDirectory);
  const originalViewport = page.viewportSize();
  assert.ok(originalViewport);
  const originalTheme = await page.locator("html").getAttribute("data-theme");
  const before = { api: ledger.length, wallet: walletCalls.length };
  await [1280, 390].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    await page.setViewportSize({ width, height: 900 });
    await ["dark", "light"].reduce<Promise<void>>(async (previousTheme, theme) => {
      await previousTheme;
      if ((await page.locator("html").getAttribute("data-theme")) !== theme)
        await page.getByRole("button", { name: `Use ${theme} theme`, exact: true }).click();
      await frames(page);
      const refreshButton = page.getByRole("button", {
        name: "Refresh account check",
        exact: true,
      });
      const control = await refreshButton.evaluate((node) => ({
        inApprovals: Boolean(node.closest(".review-approvals")),
        label: node.textContent?.trim(),
        disabled: node instanceof HTMLButtonElement && node.disabled,
        ariaDisabled: node.getAttribute("aria-disabled"),
        focused: node === document.activeElement,
        height: node.getBoundingClientRect().height,
      }));
      assert.equal(await refreshButton.count(), 1);
      assert.equal(
        control.inApprovals,
        true,
        "The unique remedy is in the Approvals decision rail",
      );
      assert.ok(control.height >= 44);
      if (stage !== "recovered")
        assert.ok(
          control.label?.includes(
            stage === "loading" ? "Checking account" : "Refresh account check",
          ),
        );
      accountCheckPresentation.push({ stage, width, theme, control });
      await page.screenshot({
        path: resolve(screenshotDirectory, `account-check-${stage}-${width}-${theme}.png`),
        fullPage: true,
      });
    }, Promise.resolve());
  }, Promise.resolve());
  await page.setViewportSize(originalViewport);
  if ((await page.locator("html").getAttribute("data-theme")) !== originalTheme)
    await page.getByRole("button", { name: `Use ${originalTheme} theme`, exact: true }).click();
  await frames(page);
  assert.deepEqual(
    { api: ledger.length, wallet: walletCalls.length },
    before,
    "Account-check presentation does not trigger transport or wallet requests",
  );
}
async function refresh(page: Page) {
  const response = page.waitForResponse(
    (result) => new URL(result.url()).pathname === "/api/proposal/inspect",
  );
  await page.getByRole("button", { name: "Refresh account check", exact: true }).click();
  await response;
  await frames(page);
}
async function details(page: Page, connected: boolean) {
  await revealExactTransactionFields(page);
  assert.equal(
    await page
      .getByRole("heading", { name: "Review transaction", level: 1, exact: true })
      .isVisible(),
    true,
  );
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const element = page.getByTestId(`review-${field}`);
      assert.equal(await element.isVisible(), true, `Signed ${field} visible`);
      assert.equal(
        field === "data" ? await element.inputValue() : (await element.textContent())?.trim(),
        field === "operation" ? "0 · CALL" : String(value),
      );
    }),
  );
  assert.equal((await page.locator(".review-safe-address").textContent())?.trim(), safe);
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  assert.equal(
    await page.getByTestId("sign-proposal").count(),
    connected ? 1 : 0,
    connected
      ? "One connected signing control is mounted"
      : "Disconnected review has no signing control",
  );
}
async function geometry(page: Page, complete: boolean) {
  const manage = page.getByTestId("collection-manage");
  const openedForGeometry = !(await page.getByTestId("export-proposal").isVisible());
  const beforeDisclosure = { api: ledger.length, wallet: walletCalls.length };
  if (openedForGeometry) {
    assert.equal(await manage.getAttribute("open"), null);
    await manage.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
  }
  const result = await page.evaluate(() => {
    const execution = document.querySelector("[data-testid=execution-actions]");
    const collection = document.querySelector(".approval-collection");
    const owner = document.querySelector("section[data-testid=owner-approval]");
    const hash = document.querySelector("[data-testid=proposal-hash]");
    const primaryDownload = collection?.querySelector("[data-testid=export-handoff]");
    const secondaryDownload = collection?.querySelector("[data-testid=export-signature]");
    const bareDownload = collection?.querySelector("[data-testid=export-proposal]");
    const sharing = collection?.querySelector(".collection-sharing");
    const checkedApprovals =
      collection?.querySelectorAll('[data-testid=collected-approval][data-current-owner="true"]')
        .length ?? 0;
    const downloadNote = collection?.querySelector(".collection-actions p");
    if (
      !execution ||
      !collection ||
      !owner ||
      !hash ||
      !bareDownload ||
      !sharing ||
      (checkedApprovals > 0 && !downloadNote)
    )
      throw new Error("Review regions missing");
    const action = execution.querySelector("button:not(:disabled)") ?? execution;
    const collectionRect = collection.getBoundingClientRect();
    const bareRect = bareDownload.getBoundingClientRect();
    const sharingRect = sharing.getBoundingClientRect();
    const controlRects = [bareDownload, primaryDownload, secondaryDownload]
      .filter((control): control is Element => control instanceof Element)
      .map((control) => control.getBoundingClientRect());
    const noteRect = downloadNote?.getBoundingClientRect();
    const allRects = [...controlRects, ...(noteRect ? [noteRect] : [])];
    return {
      width: innerWidth,
      overflow: document.documentElement.scrollWidth > innerWidth,
      executionFirst: Boolean(
        execution.compareDocumentPosition(collection) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      ownerFirst: Boolean(
        owner.compareDocumentPosition(collection) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      fieldsFirst:
        [...document.querySelectorAll(".signed-fields [data-testid], [data-testid=review-data]")]
          .length === 10 &&
        [
          ...document.querySelectorAll(".signed-fields [data-testid], [data-testid=review-data]"),
        ].every(
          (field) =>
            Boolean(field.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING) &&
            Boolean(field.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING),
        ),
      hashFirst:
        Boolean(hash.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        Boolean(hash.compareDocumentPosition(owner) & Node.DOCUMENT_POSITION_FOLLOWING),
      hashToAction: action.getBoundingClientRect().top - hash.getBoundingClientRect().bottom,
      checkedExportMounting:
        collection.querySelectorAll("[data-testid=export-handoff]").length ===
          (checkedApprovals > 0 ? 1 : 0) &&
        collection.querySelectorAll("[data-testid=export-signature]").length ===
          (checkedApprovals > 0 ? 1 : 0),
      bareUnique: collection.querySelectorAll("[data-testid=export-proposal]").length === 1,
      bareAlwaysEnabled: bareDownload instanceof HTMLButtonElement && !bareDownload.disabled,
      bareOutsideManagement: bareDownload.closest("details") === null,
      allDownloadTargets: controlRects.every((rect) => rect.width >= 44 && rect.height >= 44),
      primaryFullWidth:
        !primaryDownload ||
        Math.abs(primaryDownload.getBoundingClientRect().width - sharingRect.width) <= 1,
      downloadControlsInside: controlRects.every(
        (rect) =>
          rect.left >= collectionRect.left &&
          rect.right <= collectionRect.right &&
          rect.left >= sharingRect.left &&
          rect.right <= sharingRect.right,
      ),
      downloadControlsSeparated: allRects.every((left, index) =>
        allRects
          .slice(index + 1)
          .every(
            (right) =>
              left.right <= right.left ||
              right.right <= left.left ||
              left.bottom <= right.top ||
              right.bottom <= left.top,
          ),
      ),
      bareWidth: bareRect.width,
      downloadNoteMounting:
        Boolean(downloadNote) === checkedApprovals > 0 &&
        sharing.querySelectorAll(":scope > p").length === (checkedApprovals > 0 ? 1 : 0),
      downloadNoteWidth: noteRect?.width ?? null,
    };
  });
  measurements.push({ complete, ...result });
  assert.equal(result.overflow, false);
  assert.equal(result.fieldsFirst, true);
  assert.equal(result.hashFirst, true);
  assert.equal(
    result.ownerFirst,
    !complete,
    "Required owner action leads; an extra owner action is optional at quorum",
  );
  assert.equal(
    result.checkedExportMounting,
    true,
    "Checked pair is mounted only with current-owner entries",
  );
  assert.equal(result.bareUnique, true, "Exactly one bare proposal action remains");
  assert.equal(result.bareAlwaysEnabled, true, "Bare proposal remains ungated");
  assert.equal(result.bareOutsideManagement, true, "Bare proposal is never hidden by management");
  assert.equal(
    result.allDownloadTargets,
    true,
    "Every visible sharing control keeps a 44px target",
  );
  assert.equal(
    result.primaryFullWidth,
    true,
    "Checked handoff remains the full-width primary sharing action",
  );
  assert.ok(result.bareWidth > 0);
  assert.equal(result.downloadControlsInside, true, "Download controls stay inside the collection");
  assert.equal(result.downloadControlsSeparated, true, "Download controls do not overlap");
  assert.equal(result.downloadNoteMounting, true, "Only checked sharing has an explanation row");
  if (result.downloadNoteWidth !== null)
    assert.ok(result.downloadNoteWidth >= 180, "Download explanation keeps a readable line width");
  assert.equal(
    result.executionFirst,
    complete,
    "A complete matching quorum puts execution before the collection",
  );
  if (openedForGeometry) {
    await manage.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await manage.getAttribute("open"), null);
  }
  assert.deepEqual(
    { api: ledger.length, wallet: walletCalls.length },
    beforeDisclosure,
    "Inspecting mounted export geometry starts no API or wallet work",
  );
}

type ImportMeasurementEvent = {
  kind: string;
  ms: number;
  count: string;
  disabled: boolean;
  status: string;
  trusted?: boolean;
  eventMs?: number;
};
type ImportMeasurementState = {
  started: number | null;
  events: ImportMeasurementEvent[];
  heartbeat: { callbacks: number; maxGapMs: number; lastMs: number; complete: boolean };
  overflow: boolean;
  cleanup: () => void;
};
declare global {
  interface Window {
    safuApprovalImportMeasurement?: ImportMeasurementState;
  }
}

async function observeImport(page: Page, owner: string, expectRemoval: boolean) {
  await page.evaluate(
    ({ seedOwner, removing }) => {
      const collection = document.querySelector(".approval-collection");
      const input = collection?.querySelector<HTMLInputElement>("[data-testid=approval-files]");
      if (!collection || !input) throw new Error("Approval measurement controls missing");
      const state: ImportMeasurementState = {
        started: null,
        events: [],
        heartbeat: { callbacks: 0, maxGapMs: 0, lastMs: 0, complete: false },
        overflow: false,
        cleanup() {},
      };
      window.safuApprovalImportMeasurement = state;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let frame: number | undefined;
      let terminalFrame: number | undefined;
      let previous = "";
      const observation = {
        approvalState() {
          const message =
            collection?.querySelector("[data-testid=approval-message]")?.textContent ?? "";
          return {
            count:
              document
                .querySelector(".review-approvals [data-testid=approval-count]")
                ?.textContent?.trim() ?? "",
            disabled: input?.disabled ?? true,
            status: collection?.querySelector("[data-testid=approval-error]")
              ? "error"
              : message.includes("pending file action was stopped")
                ? "stopped"
                : message.includes("Imported approval removed")
                  ? "removed"
                  : message.includes("owner approval") && message.includes("checked")
                    ? "checked"
                    : "none",
          };
        },
        record(kind: string, event?: Event) {
          if (state.started === null) return;
          const row = {
            kind,
            ms: performance.now() - state.started,
            ...observation.approvalState(),
            ...(event
              ? { trusted: event.isTrusted, eventMs: event.timeStamp - state.started }
              : {}),
          };
          if (
            state.events.length >= 128 ||
            new TextEncoder().encode(JSON.stringify([...state.events, row])).length > 64 * 1024
          ) {
            state.overflow = true;
            return;
          }
          state.events.push(row);
        },
        change(event: Event) {
          if (event.target !== input || state.started !== null) return;
          state.started = performance.now();
          observation.record("file-change", event);
          timer = setTimeout(() => observation.record("timer"), 0);
          frame = requestAnimationFrame(observation.heartbeat);
        },
        sampleFrame() {
          if (state.started === null) return;
          if (state.heartbeat.callbacks >= 2048) {
            state.overflow = true;
            return;
          }
          const elapsed = performance.now() - state.started;
          state.heartbeat.maxGapMs = Math.max(
            state.heartbeat.maxGapMs,
            elapsed - state.heartbeat.lastMs,
          );
          state.heartbeat.lastMs = elapsed;
          state.heartbeat.callbacks += 1;
          if (state.heartbeat.callbacks === 1) observation.record("frame");
        },
        heartbeat() {
          observation.sampleFrame();
          if (!state.heartbeat.complete && !state.overflow)
            frame = requestAnimationFrame(observation.heartbeat);
        },
        pointer(event: Event) {
          if (
            event.target instanceof Element &&
            event.target.closest("[data-testid=remove-approval]")?.getAttribute("aria-label") ===
              `Remove imported approval from ${seedOwner}`
          )
            observation.record(event.type, event);
        },
      };
      const observer = new MutationObserver(() => {
        if (state.started === null) return;
        const current = observation.approvalState();
        const key = JSON.stringify(current);
        if (key === previous) return;
        previous = key;
        observation.record("state");
        // The seed's prior success is not settlement of this new import.
        if (
          !current.disabled &&
          (current.status === "error" ||
            current.status === "stopped" ||
            current.status === "removed" ||
            (current.status === "checked" && current.count !== "1 / 2"))
        ) {
          observation.record("terminal-state");
          if (terminalFrame !== undefined) cancelAnimationFrame(terminalFrame);
          // Remove may follow a completed import; keep sampling until its own outcome.
          const final = !removing || current.status !== "checked";
          terminalFrame = requestAnimationFrame(() => {
            observation.record("terminal-frame");
            if (final) {
              observation.sampleFrame();
              state.heartbeat.complete = true;
              if (frame !== undefined) cancelAnimationFrame(frame);
            }
          });
        }
      });
      document.addEventListener("change", observation.change, true);
      for (const type of ["pointerdown", "pointerup", "click"])
        document.addEventListener(type, observation.pointer, true);
      observer.observe(collection, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["disabled"],
      });
      state.cleanup = () => {
        observer.disconnect();
        document.removeEventListener("change", observation.change, true);
        for (const type of ["pointerdown", "pointerup", "click"])
          document.removeEventListener(type, observation.pointer, true);
        if (timer !== undefined) clearTimeout(timer);
        if (frame !== undefined) cancelAnimationFrame(frame);
        if (terminalFrame !== undefined) cancelAnimationFrame(terminalFrame);
      };
    },
    { seedOwner: owner, removing: expectRemoval },
  );
}

async function measureApprovalImports(activeBrowser: Browser) {
  // Public scalar fixture keys only; generation and shared-core validation are outside timing.
  const accounts = Array.from({ length: 256 }, (_, index) =>
    privateKeyToAccount(numberToHex(index + 1, { size: 32 })),
  );
  const entries = await Promise.all(
    accounts.map(async (owner) => ({
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(proposal)),
    })),
  );
  const verified = await validateOwnerSignatures(
    proposal,
    entries,
    accounts.map((owner) => owner.address),
  );
  assert.equal(verified.length, 256);
  const seed = entries[0];
  const second = entries[1];
  assert(seed && second);
  const scenarios = [2, 256].flatMap((count) =>
    (["valid", "wrong", "remove"] as const).map((action) => ({ count, action })),
  );
  await scenarios.reduce<Promise<void>>(async (previous, { count, action }) => {
    await previous;
    measurementOwners = accounts.slice(0, count).map((owner) => owner.address);
    const context = await activeBrowser.newContext({ viewport: { width: 1280, height: 900 } });
    const sample: { count: number; action: string; passed: boolean; evidence?: unknown } = {
      count,
      action,
      passed: false,
    };
    measurements.push(sample);
    let page: Page | undefined;
    let baselineApi: number | undefined;
    let baselineWallet: number | undefined;
    const commandTimes: { dispatchMs?: number; completeMs?: number; observedChangeMs?: number } =
      {};
    try {
      page = await start(context);
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLInputElement>("[data-testid=approval-files]")?.disabled ===
          false,
      );
      await imports(page, 1);
      await page.getByTestId("owner-checklist").locator(":scope > summary").click();
      const remove = page.getByRole("button", {
        name: `Remove imported approval from ${seed.owner}`,
        exact: true,
      });
      assert.equal(await remove.count(), 1);
      await remove.scrollIntoViewIfNeeded();
      assert.equal(await remove.isVisible(), true);
      assert.equal(await remove.isEnabled(), true);
      await frames(page);
      assert.equal(await page.getByTestId("approval-files").isEnabled(), true);
      baselineApi = ledger.length;
      baselineWallet = walletCalls.length;
      const environment = await page.evaluate(() => ({
        userAgent: navigator.userAgent,
        hardwareConcurrency: navigator.hardwareConcurrency,
        visibility: document.visibilityState,
      }));
      const initialUrl = page.url();
      const hash = await page.getByTestId("proposal-hash").textContent();
      assert.equal(hash, proposal.safeTxHash);
      const payload = entries
        .slice(0, count)
        .map((entry, index) =>
          action === "wrong" && index === 0 ? { ...entry, signature: second.signature } : entry,
        );
      const bytes = Buffer.from(JSON.stringify(payload));
      assert(bytes.length <= 64 * 1024);
      await observeImport(page, seed.owner, action === "remove");
      const measuredPage = page;
      const click =
        action === "remove"
          ? (async () => {
              // Browser polling can itself wait behind crypto. This observes the
              // eventual Remove outcome, not a pointer queued during blocked work.
              await measuredPage.waitForFunction(
                () =>
                  window.safuApprovalImportMeasurement?.started !== null &&
                  window.safuApprovalImportMeasurement?.started !== undefined,
              );
              commandTimes.observedChangeMs = performance.now();
              await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 5));
              commandTimes.dispatchMs = performance.now();
              await remove.click();
              commandTimes.completeMs = performance.now();
            })()
          : Promise.resolve();
      const started = performance.now();
      const outcomes = await Promise.allSettled([
        click,
        page.getByTestId("approval-files").setInputFiles({
          name: "measured-approvals.json",
          mimeType: "application/json",
          buffer: bytes,
        }),
      ]);
      for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLInputElement>("[data-testid=approval-files]")?.disabled ===
          false,
      );
      if (action === "wrong") {
        await page.getByTestId("approval-error").waitFor();
        assert.match(
          await page.getByTestId("approval-error").innerText(),
          /invalid, duplicate, wrong-proposal or non-owner approval/,
        );
      } else {
        await page.waitForFunction(
          ({ count: expectedCount, remove: removing }) => {
            const message =
              document.querySelector("[data-testid=approval-message]")?.textContent ?? "";
            return removing
              ? message.includes("approval removed") || message.includes("Approval removed")
              : message.startsWith(`${expectedCount} owner approvals checked.`);
          },
          { count, remove: action === "remove" },
        );
      }
      await frames(page);
      const status = page.getByTestId("approval-message");
      const message = (await status.count()) ? await status.textContent() : null;
      const stopped =
        action === "remove" && message?.includes("pending file action was stopped") === true;
      const settledObservedMs = performance.now() - started;
      const expected =
        action === "wrong"
          ? [seed]
          : stopped
            ? []
            : verified.filter(
                (entry) =>
                  measurementOwners.includes(entry.owner) &&
                  (action !== "remove" || entry.owner !== seed.owner),
              );
      const raw = page.getByTestId("signature-output");
      const actual: unknown = (await raw.count()) ? JSON.parse(await raw.inputValue()) : [];
      assert.deepEqual(actual, expected, "Exact imported bytes survive merge/refusal/Remove");
      assert.equal(await page.getByTestId("approval-count").innerText(), `${expected.length} / 2`);
      assert.equal(
        await page
          .getByTestId("transaction-timeline")
          .getByTestId("timeline-verified-signature")
          .count(),
        expected.length,
      );
      assert.equal(await page.getByTestId("transaction-timeline").locator("time").count(), 0);
      assert.deepEqual(
        (
          await page
            .getByTestId("transaction-timeline")
            .getByTestId("timeline-verified-signature")
            .locator("details[title]")
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("title")))
        ).sort(),
        expected.map((entry) => entry.owner).sort(),
      );
      assert.equal(page.url(), initialUrl);
      assert.equal(await page.getByTestId("proposal-hash").textContent(), hash);
      assert.equal(ledger.length, baselineApi, "Import and Remove add no API work");
      assert.equal(walletCalls.length, baselineWallet);
      assert.equal(walletCalls.length, 0, "Measurement never connects or invokes a wallet");
      const timing = await page.evaluate(() => {
        const state = window.safuApprovalImportMeasurement;
        if (!state || state.started === null || state.overflow)
          throw new Error("Missing or overflowing measurement ledger");
        return { events: state.events, heartbeat: state.heartbeat, browserStart: state.started };
      });
      assert.equal(timing.events.filter((event) => event.kind === "file-change").length, 1);
      assert(timing.events.some((event) => event.kind === "timer"));
      assert(timing.events.some((event) => event.kind === "frame"));
      assert(timing.events.some((event) => event.kind === "terminal-state"));
      assert(timing.events.some((event) => event.kind === "terminal-frame"));
      assert(timing.heartbeat.callbacks > 0);
      assert.equal(timing.heartbeat.complete, true);
      assert(Number.isFinite(timing.heartbeat.maxGapMs));
      if (action === "remove") {
        const clicks = timing.events.filter((event) => event.kind === "click");
        assert.equal(clicks.length, 1);
        assert.equal(clicks[0]?.trusted, true);
      }
      sample.evidence = {
        inputBytes: bytes.length,
        inputSha256: createHash("sha256").update(bytes).digest("hex"),
        environment: {
          ...environment,
          browserVersion: activeBrowser.version(),
          node: process.version,
          platform: process.platform,
          arch: process.arch,
        },
        proposalHash: proposal.safeTxHash,
        nodeStarted: started,
        nodeTerminalObservedMs: settledObservedMs,
        commandTimes,
        outcome: stopped
          ? "pending-stopped"
          : action === "remove"
            ? "removed-after-import"
            : action,
        finalCount: expected.length,
        finalCollectionSha256: createHash("sha256").update(JSON.stringify(actual)).digest("hex"),
        timing,
        apiDelta: ledger.length - baselineApi,
        walletDelta: walletCalls.length - baselineWallet,
      };
      assert(
        Buffer.byteLength(JSON.stringify(sample)) <= 64 * 1024,
        "Bounded per-context measurement report",
      );
      sample.passed = true;
    } finally {
      if (page && !page.isClosed()) {
        try {
          const passive = await page.evaluate(() => {
            const state = window.safuApprovalImportMeasurement;
            state?.cleanup();
            return state
              ? {
                  started: state.started,
                  events: state.events,
                  heartbeat: state.heartbeat,
                  overflow: state.overflow,
                }
              : null;
          });
          if (!sample.passed)
            sample.evidence = {
              passive,
              commandTimes,
              apiDelta: baselineApi === undefined ? null : ledger.length - baselineApi,
              walletDelta:
                baselineWallet === undefined ? null : walletCalls.length - baselineWallet,
            };
        } catch {
          if (sample.passed) {
            sample.passed = false;
            errors.push("Approval measurement final observation failed");
          } else sample.evidence = { diagnosticUnavailable: true, commandTimes };
          // Keep an earlier assertion failure primary; the final errors oracle covers cleanup observation.
        }
      }
      await context.close();
      measurementOwners = [];
      if (sample.passed) {
        assert.equal(ledger.length, baselineApi, "No late API work before context teardown");
        assert.equal(walletCalls.length, baselineWallet);
      }
    }
  }, Promise.resolve());
  assert.equal(measurements.length, 6);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(walletCalls, []);
  console.log(
    "Approval import UI measurement completed (six contexts; synthetic local signatures; no performance threshold).",
  );
}

async function identityBound<T>(operation: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_done, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Optional actual built-App Review rail; all authority observations below are synthetic. */
async function runOwnerIdentityChecks(activeBrowser: Browser) {
  assert(ownerIdentities && !measureImports);
  assert(output, "Validated owner identity output remains available");
  const identityOutput = output;
  const states = ["labels", "collision", "unknown", "excluded"] as const;
  const widths = [320, 390, 1280] as const;
  const longName = "Long saved approval signer " + "x".repeat(33);
  assert.equal(longName.length, 60);
  const contacts = validateContacts([
    { chainId: 31337, address: alice.address, name: "Saved signer Alice" },
    { chainId: 31337, address: bob.address, name: longName },
    { chainId: 1, address: alice.address, name: "Wrong-chain label must stay absent" },
  ]);
  const collisionOwner = getAddress(
    (
      bob.address.slice(0, 6) +
      (bob.address[6] === "0" ? "1" : "0") +
      bob.address.slice(7)
    ).toLowerCase(),
  );
  const alias = (owner: string) => `${owner.slice(0, 6)}…${owner.slice(-4)}`;
  assert.notEqual(collisionOwner, bob.address);
  assert.equal(alias(collisionOwner).toLowerCase(), alias(bob.address).toLowerCase());
  const copiesSchema = z
    .array(z.strictObject({ text: z.string().max(42), trusted: z.boolean() }))
    .max(4);
  const rows: unknown[] = [];
  const images: { path: string; bytes: number; sha256: string }[] = [];
  let imageBytes = 0;
  let downloads = 0;
  let downloadBytes = 0;
  let contexts = 0;
  let networkOverflow = false;
  const network: { method: string; path: string; resource: string }[] = [];
  async function capture(page: Page, name: string) {
    assert(images.length < 24);
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    assert(height <= 6000, "Finite full-page owner rail pixel height");
    const bytes = await page.screenshot({ fullPage: true, animations: "disabled", timeout: 5000 });
    assert(bytes.length <= 2 * 1024 * 1024, "Owner identity PNG <=2MiB");
    imageBytes += bytes.length;
    assert(imageBytes <= 16 * 1024 * 1024, "Owner identity PNG aggregate <=16MiB per engine");
    const path = resolve(identityOutput, `${name}.png`);
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    images.push({
      path,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  async function exported(
    page: Page,
    testId: "export-handoff" | "export-signature" | "export-saved-approvals" | "export-proposal",
  ) {
    assert(downloads < 24);
    const pending = page.waitForEvent("download", { timeout: 5000 });
    await page.getByTestId(testId).click();
    const path = await (await pending).path();
    assert(path);
    const size = await stat(path);
    assert(size.isFile() && size.size <= 16 * 1024);
    const bytes = await readFile(path);
    assert.equal(bytes.length, size.size);
    downloads += 1;
    downloadBytes += bytes.length;
    assert(downloadBytes <= 256 * 1024, "Owner profile download aggregate <=256KiB");
    const text = bytes.toString("utf8");
    const unknown: unknown = JSON.parse(text);
    return {
      text,
      unknown,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  }
  const cases = states.flatMap((state) => widths.map((width) => ({ state, width })));
  await cases.reduce<Promise<void>>(async (previousCase, { state, width }) => {
    await previousCase;
    assert(contexts < 12);
    contexts += 1;
    mode = "current";
    identityOwners = undefined;
    const setupAPI = ledger.length;
    const setupWallet = walletCalls.length;
    const context = await activeBrowser.newContext({
      viewport: { width, height: 900 },
      acceptDownloads: true,
    });
    try {
      context.on("request", (request) => {
        if (network.length >= 384) {
          networkOverflow = true;
          return;
        }
        const url = new URL(request.url());
        network.push({
          method: request.method(),
          path: url.pathname.slice(0, 256),
          resource: request.resourceType(),
        });
      });
      await context.routeWebSocket("**/*", (socket) => {
        if (unexpected.length < 16) unexpected.push(socket.url().slice(0, 256));
        else networkOverflow = true;
        socket.close();
      });
      await context.addInitScript(
        ({ key, value }) => localStorage.setItem(key, JSON.stringify(value)),
        {
          key: CONTACTS_KEY,
          value: { schemaVersion: CONTACTS_KEY, contacts },
        },
      );
      await identityBound(
        (async () => {
          const page = await start(context);
          page.setDefaultTimeout(5000);
          await imports(page, 2);
          if (state === "collision") {
            identityOwners = [alice.address, collisionOwner];
            await refresh(page);
          } else if (state === "unknown" || state === "excluded") {
            mode = state === "unknown" ? "unknown" : "removed";
            await refresh(page);
          }
          await page
            .getByTestId("approval-count")
            .filter({
              hasText: state === "unknown" ? "Unknown" : state === "labels" ? "2 / 2" : "1 / 2",
            })
            .waitFor();
          await openApprovalCollection(page);
          const roster = page.getByTestId("owner-checklist");
          if (state !== "unknown" && (await roster.getAttribute("open")) === null)
            await roster.locator(":scope > summary").click();
          assert.equal(await roster.count(), state === "unknown" ? 0 : 1);
          await details(page, false);
          await geometry(page, state === "labels");
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await frames(page);
          const collection = page.locator(".approval-collection");
          const currentOwners =
            state === "unknown"
              ? []
              : state === "collision"
                ? [alice.address, collisionOwner]
                : state === "excluded"
                  ? [alice.address, payer.address]
                  : [alice.address, bob.address];
          const retainedOwners =
            state === "unknown"
              ? canonicalSignatures.map((entry) => entry.owner)
              : state === "labels"
                ? []
                : [bob.address];
          const owners = [...retainedOwners, ...currentOwners];
          assert.equal(await collection.locator(".collection-owners > li").count(), owners.length);
          const originalRaw = await page.getByTestId("signature-output").inputValue();
          assert.deepEqual(JSON.parse(originalRaw), canonicalSignatures);
          assert.equal(
            (await page.locator("body").innerText()).includes("Wrong-chain label must stay absent"),
            false,
          );
          await page.evaluate(() => {
            const copies: { text: string; trusted: boolean }[] = [];
            Reflect.set(window, "safuOwnerIdentityCopies", copies);
            document.addEventListener("copy", (event) => {
              if (copies.length >= 4) throw new Error("Owner copy-event budget exceeded");
              copies.push({
                text: window.getSelection()?.toString() ?? "",
                trusted: event.isTrusted,
              });
            });
          });
          const beforeIdentity = { api: ledger.length, wallet: walletCalls.length };
          const rowFacts: unknown[] = [];
          await owners.reduce<Promise<void>>(async (previousOwner, owner) => {
            await previousOwner;
            const row = collection.locator(`.collection-owners > li[data-owner="${owner}"]`);
            assert.equal(await row.count(), 1);
            const identity = row.locator(".collection-owner-address");
            const summary = identity.locator(":scope > summary");
            assert.equal(await identity.getAttribute("title"), owner);
            assert.equal(
              await summary.getAttribute("aria-label"),
              `Show full address for approval owner ${owner}`,
            );
            assert.equal(await identity.getAttribute("open"), null);
            const full =
              state === "collision" && (owner === bob.address || owner === collisionOwner);
            assert.equal(
              await summary.locator(".address-identity > code").textContent(),
              full ? owner : alias(owner),
            );
            const name =
              owner === alice.address
                ? "Saved signer Alice"
                : owner === bob.address
                  ? longName
                  : undefined;
            assert.equal(await summary.locator("strong").count(), name ? 1 : 0);
            if (name) {
              assert.equal(await summary.locator("strong").textContent(), name);
              assert.equal(await summary.getByLabel("Saved contact", { exact: true }).count(), 1);
            }
            const isCollected = signatures.some((entry) => entry.owner === owner);
            assert.equal(await row.getByTestId("remove-approval").count(), isCollected ? 1 : 0);
            if (isCollected)
              assert.equal(
                await row.getByTestId("remove-approval").getAttribute("aria-label"),
                `Remove imported approval from ${owner}`,
              );
            assert.equal(
              await row.getAttribute("data-current-owner"),
              state === "unknown" ? null : String(currentOwners.includes(owner)),
            );
            if (isCollected)
              assert(
                (await row.innerText()).includes(
                  state === "unknown"
                    ? "Ownership unknown"
                    : currentOwners.includes(owner)
                      ? "Current owner"
                      : "Not a current owner; excluded",
                ),
              );
            const bounds = await summary.boundingBox();
            assert(bounds && bounds.height >= 44);
            rowFacts.push({
              owner,
              full,
              name: name ?? null,
              current: state === "unknown" ? null : currentOwners.includes(owner),
              collected: isCollected,
            });
          }, Promise.resolve());
          await capture(page, `${state}-${width}-closed`);
          await owners.reduce<Promise<void>>(async (previousOwner, owner) => {
            await previousOwner;
            const identity = collection.locator(
              `.collection-owners > li[data-owner="${owner}"] .collection-owner-address`,
            );
            const summary = identity.locator(":scope > summary");
            await summary.focus();
            await page.keyboard.press("Enter");
            assert.equal(await identity.getAttribute("open"), "");
            const code = identity.locator(".collection-owner-exact");
            assert.equal(await code.textContent(), owner);
            assert.equal(await code.isVisible(), true);
            await code.evaluate((element) => {
              if (getComputedStyle(element).userSelect === "none")
                throw new Error("Exact owner text cannot be selected");
              const range = document.createRange();
              range.selectNodeContents(element);
              const selection = window.getSelection();
              if (!selection) throw new Error("Selection unavailable");
              selection.removeAllRanges();
              selection.addRange(range);
            });
            assert.equal(await page.evaluate(() => window.getSelection()?.toString()), owner);
            await page.keyboard.press(process.platform === "darwin" ? "Meta+C" : "Control+C");
            const observed: unknown = await page.evaluate(() =>
              Reflect.get(window, "safuOwnerIdentityCopies"),
            );
            const copies = copiesSchema.parse(observed);
            assert.deepEqual(copies.at(-1), { text: owner, trusted: true });
            await page.evaluate(() => window.getSelection()?.removeAllRanges());
          }, Promise.resolve());
          assert.deepEqual(
            copiesSchema.parse(
              await page.evaluate(() => Reflect.get(window, "safuOwnerIdentityCopies")),
            ),
            owners.map((owner) => ({ text: owner, trusted: true })),
          );
          await geometry(page, state === "labels");
          const overflow = await page.evaluate(() => ({
            width: innerWidth,
            document: document.documentElement.scrollWidth,
            body: document.body.scrollWidth,
          }));
          assert(overflow.document <= width && overflow.body <= width);
          await capture(page, `${state}-${width}-open`);
          await owners.reduce<Promise<void>>(async (previousOwner, owner) => {
            await previousOwner;
            const identity = collection.locator(
              `.collection-owners > li[data-owner="${owner}"] .collection-owner-address`,
            );
            await identity.locator(":scope > summary").focus();
            await page.keyboard.press("Enter");
            assert.equal(await identity.getAttribute("open"), null);
          }, Promise.resolve());
          const nativeFocus = (owner: string) => `Show full address for approval owner ${owner}`;
          const retainedFocus = retainedOwners.flatMap((owner) => [
            nativeFocus(owner),
            `remove:${owner}`,
          ]);
          const rosterFocus = currentOwners.flatMap((owner) => [
            nativeFocus(owner),
            ...(signatures.some((entry) => entry.owner === owner) ? [`remove:${owner}`] : []),
          ]);
          const expectedFocus = [
            ...retainedFocus,
            ...(retainedOwners.length ? ["export-saved-approvals"] : []),
            "Add approval files or view owners",
            ...(state === "unknown"
              ? []
              : [
                  "approval-files",
                  "Current owners (2)",
                  "Current owners and approvals collected here",
                  ...rosterFocus,
                  "export-handoff",
                  "export-signature",
                ]),
            "export-proposal",
            "View collected signature data",
          ];
          const first = retainedOwners.length
            ? collection.locator(
                `li[data-owner="${retainedOwners[0]}"] .collection-owner-address > summary`,
              )
            : page.getByTestId("collection-manage").locator(":scope > summary");
          await first.focus();
          const actualFocus: (string | null)[] = [];
          await expectedFocus.reduce<Promise<void>>(async (previousFocus, _target, index) => {
            await previousFocus;
            if (index > 0) await page.keyboard.press(forwardTab);
            actualFocus.push(
              await page.evaluate(() => {
                const element = document.activeElement;
                if (element?.getAttribute("data-testid") === "remove-approval")
                  return `remove:${element.closest("li")?.getAttribute("data-owner")}`;
                return (
                  element?.getAttribute("data-testid") ??
                  element?.getAttribute("aria-label") ??
                  element?.textContent?.trim() ??
                  null
                );
              }),
            );
          }, Promise.resolve());
          assert.deepEqual(actualFocus, expectedFocus);
          await ["export-handoff", "export-signature"].reduce<Promise<void>>(
            async (previous, testId) => {
              await previous;
              assert.equal(await page.getByTestId(testId).count(), state === "unknown" ? 0 : 1);
              if (state !== "unknown")
                assert.equal(await page.getByTestId(testId).isDisabled(), false);
            },
            Promise.resolve(),
          );
          assert.equal(await page.getByTestId("export-proposal").isEnabled(), true);
          assert.equal(await page.getByTestId("signature-output").inputValue(), originalRaw);
          assert.deepEqual(
            { api: ledger.length, wallet: walletCalls.length },
            beforeIdentity,
            "Owner native identity, selection/copy and focus work starts no API or wallet requests",
          );
          const downloadsHere: unknown[] = [];
          if (state === "unknown") {
            const bare = await exported(page, "export-proposal");
            assert.deepEqual(bare.unknown, proposal);
            assert.equal(bare.text, `${JSON.stringify(proposal, null, 2)}\n`);
            downloadsHere.push({ kind: "bare-proposal", bytes: bare.bytes, sha256: bare.sha256 });
            await page.getByTestId("edit-transaction").click();
            await page.getByTestId("review-exit-dialog").waitFor();
            await page.getByTestId("stay-on-review").click();
            assert.equal(
              await page.getByTestId("signature-output").inputValue(),
              originalRaw,
              "Bare proposal download does not mark retained approvals as exported",
            );
            const backup = await exported(page, "export-saved-approvals");
            const handoff = parseProposalApprovalHandoff(backup.unknown);
            assert.deepEqual(handoff.proposal, proposal);
            assert.deepEqual(handoff.approvals, canonicalSignatures);
            downloadsHere.push({
              kind: "saved-backup",
              bytes: backup.bytes,
              sha256: backup.sha256,
            });
          } else {
            const expected = canonicalSignatures.filter((entry) =>
              currentOwners.includes(entry.owner),
            );
            const bundle = await exported(page, "export-handoff");
            const handoff = parseProposalApprovalHandoff(bundle.unknown);
            assert.deepEqual(handoff.proposal, proposal);
            assert.deepEqual(handoff.approvals, expected);
            const approvalFile = await exported(page, "export-signature");
            assert.deepEqual(approvalFile.unknown, expected);
            downloadsHere.push(
              { kind: "handoff", bytes: bundle.bytes, sha256: bundle.sha256 },
              { kind: "approvals", bytes: approvalFile.bytes, sha256: approvalFile.sha256 },
            );
          }
          await collection
            .getByRole("button", {
              name: `Remove imported approval from ${bob.address}`,
              exact: true,
            })
            .click();
          assert.equal(
            await collection
              .getByRole("button", {
                name: `Remove imported approval from ${bob.address}`,
                exact: true,
              })
              .count(),
            0,
          );
          assert.deepEqual(
            JSON.parse(await page.getByTestId("signature-output").inputValue()),
            canonicalSignatures.filter((entry) => entry.owner !== bob.address),
          );
          assert.deepEqual(
            { api: ledger.length, wallet: walletCalls.length },
            beforeIdentity,
            "Exports and exact-owner Remove also preserve zero external work",
          );
          assert(
            ledger.length - setupAPI <= 8 && walletCalls.length === setupWallet && !networkOverflow,
          );
          const record = {
            state,
            width,
            expectedSyntheticCurrentOwners: currentOwners,
            rowFacts,
            overflow,
            expectedFocus,
            actualFocus,
            copies: copiesSchema.parse(
              await page.evaluate(() => Reflect.get(window, "safuOwnerIdentityCopies")),
            ),
            downloads: downloadsHere,
            apiSetup: ledger.length - setupAPI,
            identityAPIDelta: 0,
            identityWalletDelta: 0,
            removedOwner: bob.address,
          };
          assert(Buffer.byteLength(JSON.stringify(record)) <= 16 * 1024);
          rows.push(record);
          assert(rows.length <= 12);
          await page.close();
        })(),
        20_000,
        `Owner identity ${state}/${width}`,
      );
    } finally {
      try {
        await identityBound(context.close(), 5000, "Owner identity context close");
      } finally {
        mode = "current";
        identityOwners = undefined;
      }
    }
  }, Promise.resolve());
  assert.equal(contexts, 12);
  assert.equal(rows.length, 12);
  assert.equal(images.length, 24);
  assert.deepEqual(walletCalls, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  assert.equal(networkOverflow, false);
  const report = {
    engine: engineName,
    profile: "owner-identities",
    scope:
      "Actual built-App compact Review geometry with synthetic current-owner/unknown/excluded snapshots and genuine admitted local EOA signatures; no chain/current-authority proof. Native trusted copy-event selection is recorded, not OS clipboard readback or physical-device proof.",
    contexts,
    rows,
    images,
    imageBytes,
    downloads,
    downloadBytes,
    network,
    ledger,
    walletCalls,
    errors,
    unexpected,
    bounds: {
      contexts: 12,
      PNGs: 24,
      PNGBytes: 2097152,
      PNGAggregateBytes: 16777216,
      reportBytes: 524288,
      profileMs: 180000,
      contextMs: 20000,
      downloadCount: 24,
      downloadBytes: 262144,
      requestsRecorded: 384,
    },
  };
  const bytes = Buffer.from(JSON.stringify(report, null, 2) + "\n");
  assert(bytes.length <= 512 * 1024);
  await writeFile(resolve(identityOutput, "owner-identities-results.json"), bytes, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      passed: true,
      profile: "owner-identities",
      engine: engineName,
      contexts,
      PNGs: images.length,
      imageBytes,
      reportBytes: bytes.length,
    }),
  );
}

async function runChecks() {
  assert(output, "Validated output directory remains available");
  if (ownerIdentities) {
    browser = await engine.launch();
    await identityBound(
      runOwnerIdentityChecks(browser),
      180_000,
      "Owner identity profile (Root owns physical termination)",
    );
    return;
  }
  const missingStatic = await fetch(`${origin}/__safu_missing_static_asset__.js`, {
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(missingStatic.status, 404, "Missing static files return one 404 response");
  assert.equal(await missingStatic.text(), "");
  if (!measureImports)
    await runApprovalLifecycleChecks({
      engines: [engineName === "webkit" ? "webkit" : "chromium"],
      output: resolve(output, "approval-lifecycle"),
    });
  browser = await engine.launch();
  if (measureImports) {
    await measureApprovalImports(browser);
    return;
  }
  const context = await browser.newContext({
    viewport: { width: 390, height: 900 },
    acceptDownloads: true,
  });
  try {
    const page = await start(context);
    assert.equal(await page.getByTestId("transaction-data-disclosure").getAttribute("open"), null);
    assert.equal(await page.getByTestId("review-data").isVisible(), false);
    assert.equal(await page.getByTestId("proposal-hash").isVisible(), true);
    await details(page, false);
    await geometry(page, false);
    const beforeBareExport = { api: ledger.length, wallet: walletCalls.length };
    await downloadProposal(page);
    assert.deepEqual({ api: ledger.length, wallet: walletCalls.length }, beforeBareExport);
    assert.equal(await page.getByTestId("export-handoff").count(), 0);
    assert.equal(await page.getByTestId("export-signature").count(), 0);
    assert.equal(await page.getByTestId("sign-proposal").count(), 0);
    assert.equal(
      await page
        .getByText(
          "Approval signs the exact fields shown here. It does not send funds or execute this transaction.",
          { exact: true },
        )
        .count(),
      0,
    );
    assert.equal(
      await page.getByTestId("approval-files").isEnabled(),
      true,
      "Files remain available without a wallet",
    );
    assert.equal(
      await page
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
      "Incomplete0/2 foregrounds connection without an unavailable signing action",
    );
    assert.deepEqual(walletCalls, [], "Opening a proposal never queries wallets");
    await imports(page, 1);
    await geometry(page, false);
    assert.equal(await page.getByTestId("sign-proposal").count(), 0);
    assert.equal(
      await page
        .getByText(
          "Approval signs the exact fields shown here. It does not send funds or execute this transaction.",
          { exact: true },
        )
        .count(),
      0,
    );
    assert.equal(
      await page.getByTestId("approval-files").isEnabled(),
      true,
      "Files remain available without a wallet",
    );
    assert.equal(
      await page
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
      "Incomplete1/2 retains connection without an unavailable signing action",
    );
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    await imports(page, 1);
    assert.equal(
      (await page.getByTestId("approval-count").textContent())?.trim(),
      "1 / 2",
      "Duplicate owner is one approval",
    );
    const ownerChecklist = page.getByTestId("owner-checklist");
    const ownerList = ownerChecklist.getByRole("list", {
      name: "Current owners and approvals collected here",
    });
    assert.equal(await ownerChecklist.getAttribute("open"), null);
    await ownerChecklist.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    assert.equal(await ownerChecklist.getAttribute("open"), "");
    await ownerList.focus();
    const manage = page.getByTestId("collection-manage");
    const manageSummary = manage.locator(":scope > summary");
    const inputNode = await page.getByTestId("approval-files").elementHandle();
    const rosterNode = await ownerChecklist.elementHandle();
    assert.ok(inputNode && rosterNode);
    const beforeHeldFile = {
      api: ledger.length,
      wallet: walletCalls.slice(),
      hash: await page.getByTestId("proposal-hash").textContent(),
      approvals: await page.getByTestId("signature-output").inputValue(),
      count: await page.getByTestId("approval-count").textContent(),
      storage: await page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort())),
    };
    const releaseHeldFile = () =>
      page.evaluate(() => {
        const control: unknown = Reflect.get(window, "safuHeldApprovalFile");
        if (!control || typeof control !== "object") return;
        const release: unknown = Reflect.get(control, "release");
        if (typeof release !== "function") throw new Error("Held file release is missing");
        release();
      });
    try {
      // Genuine File/native reader; only settlement is held. This deliberately
      // synthetic input is not evidence of trusted-user file event timing.
      await page.evaluate(
        (payload) => {
          const input = document.querySelector<HTMLInputElement>("[data-testid=approval-files]");
          if (!input || input.disabled || input.getClientRects().length === 0)
            throw new Error("Held import requires the visible enabled App input");
          let settle: (() => void) | undefined;
          const held = new Promise<void>((done) => {
            settle = done;
          });
          const control = {
            reads: 0,
            settled: 0,
            release() {
              settle?.();
              settle = undefined;
            },
          };
          const file = new File([payload], "held-approvals.json", { type: "application/json" });
          const nativeText = file.text;
          Object.defineProperty(file, "text", {
            value: async function (this: File) {
              control.reads += 1;
              await held;
              return nativeText.call(this).finally(() => {
                control.settled += 1;
              });
            }.bind(file),
          });
          Reflect.set(window, "safuHeldApprovalFile", control);
          const transfer = new DataTransfer();
          transfer.items.add(file);
          input.files = transfer.files;
          input.dispatchEvent(new Event("change", { bubbles: true }));
        },
        JSON.stringify(signatures.slice(0, 2)),
      );
      await page.waitForFunction(() => {
        const control: unknown = Reflect.get(window, "safuHeldApprovalFile");
        return (
          control !== null &&
          typeof control === "object" &&
          Reflect.get(control, "reads") === 1 &&
          Reflect.get(control, "settled") === 0
        );
      });
      assert.equal(await page.getByTestId("approval-files").isDisabled(), true);
      const busyStatus = page.getByRole("status").filter({ hasText: "Processing approval files…" });
      await busyStatus.waitFor();
      assert.equal(await page.getByTestId("export-proposal").isEnabled(), true);
      assert.equal(await page.getByTestId("export-handoff").isDisabled(), true);
      assert.equal(await page.getByTestId("export-signature").isDisabled(), true);
      await downloadProposal(page);
      await [false, true].reduce<Promise<void>>(async (previous, opened) => {
        await previous;
        await manageSummary.focus();
        await page.keyboard.press("Enter");
        assert.equal(await manage.getAttribute("open"), opened ? "" : null);
        assert.equal(await manageSummary.evaluate((node) => node === document.activeElement), true);
        assert.equal(await inputNode.evaluate((node) => node.isConnected), true);
        assert.equal(await rosterNode.evaluate((node) => node.isConnected), true);
        assert.equal(await ownerChecklist.getAttribute("open"), "");
        assert.equal(await busyStatus.isVisible(), true);
        assert.equal(await busyStatus.locator("xpath=ancestor::details").count(), 0);
        await details(page, false);
        assert.deepEqual(
          {
            api: ledger.length,
            wallet: walletCalls.slice(),
            hash: await page.getByTestId("proposal-hash").textContent(),
            approvals: await page.getByTestId("signature-output").inputValue(),
            count: await page.getByTestId("approval-count").textContent(),
            storage: await page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort())),
          },
          beforeHeldFile,
          "Folding a pending local read preserves the exact Review and starts no transport",
        );
      }, Promise.resolve());
      await ownerList.focus();
      await releaseHeldFile();
      await assertImportedApprovals(page, signatures.slice(0, 2));
      assert.deepEqual(
        JSON.parse(await page.getByTestId("signature-output").inputValue()),
        [...signatures.slice(0, 2)].sort((left, right) =>
          BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
        ),
        "Held import retains the exact signature bytes from the genuine file",
      );
      assert.deepEqual(
        await page.evaluate(() => {
          const control: unknown = Reflect.get(window, "safuHeldApprovalFile");
          if (!control || typeof control !== "object")
            throw new Error("Held file observation is missing");
          return { reads: Reflect.get(control, "reads"), settled: Reflect.get(control, "settled") };
        }),
        { reads: 1, settled: 1 },
        "The exact native file read settles once without restart",
      );
      assert.deepEqual(
        { api: ledger.length, wallet: walletCalls.slice() },
        { api: beforeHeldFile.api, wallet: beforeHeldFile.wallet },
      );
    } finally {
      await releaseHeldFile();
      await page.evaluate(() => Reflect.deleteProperty(window, "safuHeldApprovalFile"));
    }
    assert.equal(
      await ownerChecklist.getAttribute("open"),
      "",
      "Completing quorum preserves an already-open owner roster",
    );
    assert.equal(await ownerList.isVisible(), true);
    assert.equal(
      await ownerList.evaluate((list) => list === document.activeElement),
      true,
      "Completing quorum retains focus in the open owner roster",
    );
    await page.getByTestId("remove-approval").last().click();
    await page.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
    const rawCollection = page.getByTestId("collection-raw");
    const signatureDetails = rawCollection.locator(":scope > summary");
    await signatureDetails.click();
    await page.getByTestId("signature-output").focus();
    await imports(page, 2);
    assert.equal(
      await page
        .getByTestId("signature-output")
        .evaluate((field) => field === document.activeElement),
      true,
      "Completing quorum retains focus inside the moved collection",
    );
    assert.equal(await rawCollection.getAttribute("open"), "");
    assert.equal(await page.getByTestId("signature-output").isVisible(), true);
    await signatureDetails.focus();
    await page.keyboard.press("Enter");
    assert.equal(await rawCollection.getAttribute("open"), null);
    assert.equal(await page.getByTestId("signature-output").isVisible(), false);
    const beforeToggle = {
      hash: await page.getByTestId("proposal-hash").textContent(),
      approvals: await page.getByTestId("signature-output").inputValue(),
      quorum: await page.getByTestId("approval-count").textContent(),
      api: ledger.length,
      wallet: walletCalls.slice(),
    };
    const transactionData = page.getByTestId("transaction-data-disclosure");
    await transactionData.locator(":scope > summary").click();
    assert.equal(await page.getByTestId("review-data").isVisible(), false);
    await revealExactTransactionFields(page);
    assert.deepEqual(
      {
        hash: await page.getByTestId("proposal-hash").textContent(),
        approvals: await page.getByTestId("signature-output").inputValue(),
        quorum: await page.getByTestId("approval-count").textContent(),
        api: ledger.length,
        wallet: walletCalls.slice(),
      },
      beforeToggle,
      "Raw-data disclosure preserves collected bytes and quorum without API or wallet work",
    );
    const beforeBound = { api: ledger.length, wallet: walletCalls.length };
    await page.getByTestId("approval-files").setInputFiles(
      Array.from({ length: 17 }, (_, index) => ({
        name: `excess-${index}.json`,
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(signatures)),
      })),
    );
    const fileError = page.getByTestId("approval-error").filter({ hasText: "1 and 16" });
    await fileError.waitFor();
    assert.equal(
      await page.getByTestId("app-error").count(),
      0,
      "File errors appear once beside the approval tools",
    );
    const retainedAfterRefusal = await page.getByTestId("signature-output").inputValue();
    await manageSummary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await manage.getAttribute("open"), null);
    assert.equal(await fileError.isVisible(), true);
    assert.equal(await fileError.locator("xpath=ancestor::details").count(), 0);
    assert.equal(await page.getByTestId("signature-output").inputValue(), retainedAfterRefusal);
    assert.equal(await manageSummary.evaluate((node) => node === document.activeElement), true);
    await page.keyboard.press("Enter");
    assert.equal(await manage.getAttribute("open"), "");
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    assert.deepEqual(
      { api: ledger.length, wallet: walletCalls.length },
      beforeBound,
      "Excess files preserve the collection without external work",
    );
    await details(page, false);
    await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      await geometry(page, true);
      if (width === 390 || width === 1280) {
        await page.getByTestId("export-handoff").focus();
        await page.keyboard.press(forwardTab);
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
          "export-signature",
          `Keyboard order reaches the secondary approval export after the primary handoff at ${width}px`,
        );
      }
      assert.equal(
        (await page.locator("body").innerText()).includes("\uFFFD"),
        false,
        "No replacement glyphs",
      );
      await page.screenshot({ path: resolve(output, `complete-${width}.png`), fullPage: true });
    }, Promise.resolve());
    assert.equal(
      await page
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
      "Completing an already-open collection does not automatically collapse its connection action",
    );
    await page.getByTestId("owner-approval-disclosure").locator("summary").click();
    assert.equal(
      await page
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      false,
      "Optional connection action can be collapsed without losing its mounted control",
    );
    assert.equal(await rawCollection.getAttribute("open"), null);
    assert.equal(await page.getByTestId("signature-output").isVisible(), false);
    const identityIO = { api: ledger.length, wallet: walletCalls.length };
    async function checkNativeOwnerIdentity(owner: Address) {
      const ownerRow = page.locator(`.collection-owners > li[data-owner="${owner}"]`);
      const identity = ownerRow.locator(".collection-owner-address");
      const summary = identity.locator(":scope > summary");
      assert.equal(
        await summary.getAttribute("aria-label"),
        `Show full address for approval owner ${owner}`,
      );
      assert.equal(await identity.getAttribute("open"), null);
      const target = await summary.boundingBox();
      assert.ok(target && target.height >= 44);
      await summary.focus();
      await page.keyboard.press("Enter");
      assert.equal(await identity.getAttribute("open"), "");
      assert.equal(await identity.locator(".collection-owner-exact").isVisible(), true);
      assert.equal(await identity.locator(".collection-owner-exact").textContent(), owner);
      await page.keyboard.press("Enter");
      assert.equal(await identity.getAttribute("open"), null);
    }
    await checkNativeOwnerIdentity(alice.address);
    await checkNativeOwnerIdentity(bob.address);
    assert.deepEqual(
      { api: ledger.length, wallet: walletCalls.length },
      identityIO,
      "Native owner identity access preserves the exact owner association without API or wallet work",
    );
    await page.getByTestId("review-data").focus();
    const keyboard: (string | null)[] = [];
    const expectedKeyboard = [
      "review-account-refresh",
      "execution-connect-wallet",
      "execution-details-summary",
      "Add approval files or view owners",
      "approval-files",
      "Current owners (2)",
      "Current owners and approvals collected here",
      ...[alice.address, bob.address].flatMap((owner) => [
        `Show full address for approval owner ${owner}`,
        "remove-approval",
      ]),
      "export-handoff",
      "export-signature",
      "export-proposal",
      "View collected signature data",
      ...[alice.address, bob.address]
        .sort()
        .map((auditOwner) => `Show full address for ${auditOwner}`),
    ];
    await expectedKeyboard.reduce<Promise<void>>(async (previous) => {
      await previous;
      await page.keyboard.press(forwardTab);
      keyboard.push(
        await page.evaluate(
          () =>
            document.activeElement?.getAttribute("data-testid") ??
            document.activeElement?.getAttribute("aria-label") ??
            document.activeElement?.textContent?.trim() ??
            null,
        ),
      );
    }, Promise.resolve());
    assert.deepEqual(
      keyboard,
      expectedKeyboard,
      "Keyboard order reaches the approval decision, fee connection, file tools and both audit actors after signed fields",
    );
    const refreshControl = page.getByRole("button", { name: "Refresh account check", exact: true });
    assert.equal(await refreshControl.count(), 1);
    const refreshNode = await refreshControl.elementHandle();
    assert.ok(refreshNode);
    const retainedBeforeRefresh = await page.getByTestId("signature-output").inputValue();
    const hashBeforeRefresh = await page.getByTestId("proposal-hash").textContent();
    const walletBeforeRefresh = walletCalls.slice();
    const inspectBeforeRefresh = ledger.filter(
      (entry) => entry.path === "/api/proposal/inspect",
    ).length;
    async function focusRefreshFromFields() {
      await page.getByTestId("review-data").focus();
      await page.keyboard.press(forwardTab);
      assert.equal(
        await refreshControl.evaluate(
          (node) => node === document.activeElement && node.matches(":focus-visible"),
        ),
        true,
        "Signed fields precede the native keyboard account-check remedy",
      );
    }
    async function retainedRefreshControl(disabled: boolean) {
      assert.equal(await refreshControl.count(), 1);
      assert.equal(
        await refreshControl.evaluate(
          (node, original) => node === original && node.isConnected,
          refreshNode,
        ),
        true,
      );
      assert.equal(await refreshControl.getAttribute("aria-disabled"), String(disabled));
      assert.equal(
        await refreshControl.evaluate((node) => node instanceof HTMLButtonElement && node.disabled),
        false,
        "The busy read remains focusable while its handler refuses repeated activation",
      );
      assert.equal(
        await refreshControl.evaluate(
          (node) => node === document.activeElement && node.matches(":focus-visible"),
        ),
        true,
      );
      assert.deepEqual(
        await refreshControl.evaluate((node) => {
          const style = getComputedStyle(node);
          return [style.outlineWidth, style.outlineOffset];
        }),
        ["2px", "2px"],
      );
    }
    mode = "unknown";
    const refreshHold = inspectionHold();
    heldInspection = refreshHold;
    await focusRefreshFromFields();
    const failedRefresh = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/proposal/inspect",
    );
    await page.keyboard.press("Enter");
    await refreshHold.entered.promise;
    await frames(page);
    await retainedRefreshControl(true);
    await page.keyboard.press("Enter");
    await frames(page);
    assert.equal(
      ledger.filter((entry) => entry.path === "/api/proposal/inspect").length,
      inspectBeforeRefresh + 1,
      "A busy keyboard activation does not queue another account check",
    );
    await captureAccountCheck(page, "loading");
    await focusRefreshFromFields();
    refreshHold.release.resolve();
    assert.equal((await failedRefresh).status(), 503);
    await refreshHold.finished.promise;
    heldInspection = undefined;
    await page.getByTestId("approval-snapshot").filter({ hasText: "unavailable" }).waitFor();
    await frames(page);
    await retainedRefreshControl(false);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "Unknown");
    assert.equal(await page.getByTestId("signature-output").inputValue(), retainedBeforeRefresh);
    assert.equal(await page.getByTestId("proposal-hash").textContent(), hashBeforeRefresh);
    assert.equal(await page.getByTestId("export-saved-approvals").isVisible(), true);
    assert.equal(await page.getByTestId("export-saved-approvals").isEnabled(), true);
    await captureAccountCheck(page, "unavailable");
    assert.equal(
      await page
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      true,
      "A collapsed optional connection action remains reachable after a failed refresh",
    );
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    assert.equal(
      await page.getByTestId("sign-proposal").count(),
      0,
      "No disconnected signing action after failed inspection",
    );
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    mode = "current";
    const recoveryRefresh = inspectionHold();
    heldInspection = recoveryRefresh;
    await focusRefreshFromFields();
    const recoveredRefresh = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/proposal/inspect",
    );
    await page.keyboard.press("Enter");
    await recoveryRefresh.entered.promise;
    await frames(page);
    await retainedRefreshControl(true);
    recoveryRefresh.release.resolve();
    assert.equal((await recoveredRefresh).status(), 200);
    await recoveryRefresh.finished.promise;
    heldInspection = undefined;
    await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await frames(page);
    await retainedRefreshControl(false);
    assert.equal(await page.getByTestId("signature-output").inputValue(), retainedBeforeRefresh);
    assert.equal(await page.getByTestId("proposal-hash").textContent(), hashBeforeRefresh);
    assert.deepEqual(
      walletCalls,
      walletBeforeRefresh,
      "Failed check and explicit retry never request a wallet, signature or submission",
    );
    assert.equal(
      ledger.filter((entry) => entry.path === "/api/proposal/inspect").length,
      inspectBeforeRefresh + 2,
      "Failure and recovery each use exactly one existing explicit inspection",
    );
    await captureAccountCheck(page, "recovered");
    await refreshNode.dispose();
    await geometry(page, true);
    await page.getByTestId("owner-approval-disclosure").locator("summary").click();
    assert.equal(await page.getByTestId("sign-proposal").count(), 0);
    assert.equal(
      await page
        .locator('section[data-testid="owner-approval"]')
        .getByRole("button", { name: "Connect wallet", exact: true })
        .isVisible(),
      false,
    );
    const beforeChooser = ledger.length;
    await page.getByRole("button", { name: "Connect wallet for fees", exact: true }).click();
    await page.getByTestId("wallet-chooser").waitFor();
    assert.deepEqual(walletCalls, []);
    await page.keyboard.press("Escape");
    assert.equal(ledger.length, beforeChooser, "Opening/cancelling wallet choice adds no RPC");
    assert.equal(
      await page
        .getByRole("button", { name: "Connect wallet for fees", exact: true })
        .evaluate((button) => button === document.activeElement),
      true,
    );
    assert.equal(
      ledger.filter((entry) => entry.path.includes("simulate")).length,
      0,
      "A matching quorum without a fee payer never starts execution preparation",
    );
    await connect(page, true);
    assert.equal(walletCalls.filter((method) => method === "eth_requestAccounts").length, 1);
    assert.equal(
      walletCalls.some((method) => /sign|send|switch/i.test(method)),
      false,
    );
    assert.ok(
      (await page.getByTestId("execution-actions").innerText()).includes(payer.address),
      "Full nonowner payer identity is visible",
    );
    assert.ok(
      (await page.getByTestId("simulate-execution").getAttribute("class"))?.includes(
        "button-light",
      ),
      "Automatic preparation keeps explicit rechecking secondary",
    );
    await page.getByTestId("simulation-summary").waitFor();
    assert.equal(
      walletCalls.filter((method) => method === "eth_sendTransaction").length,
      0,
      "Automatic preparation never submits to the wallet",
    );
    assert.ok(
      (await page.getByTestId("execute-transaction").getAttribute("class"))?.includes(
        "button-dark",
      ),
      "Explicit submission becomes primary only after checking",
    );
    assert.equal(await page.getByTestId("execute-transaction").isEnabled(), true);
    await page
      .getByTestId("approval-files")
      .evaluate((input) => input.setAttribute("data-fixture-retained", "yes"));
    await page.getByTestId("approval-files").focus();
    await page
      .getByTestId("remove-approval")
      .last()
      .evaluate((button: HTMLButtonElement) => button.click());
    await frames(page);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "1 / 2");
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    assert.equal(
      await page.getByTestId("simulation-summary").count(),
      0,
      "Removing quorum invalidates checked plan",
    );
    assert.equal(
      await page.getByTestId("approval-files").getAttribute("data-fixture-retained"),
      "yes",
      "Presentation changes retain collection DOM/state",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
      "approval-files",
      "Quorum demotion does not lose keyboard focus",
    );
    await imports(page, 2);
    mode = "removed";
    await refresh(page);
    await page.getByTestId("retained-approvals").waitFor();
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "1 / 2");
    await geometry(page, false);
    mode = "inconsistent";
    await refresh(page);
    await page.getByTestId("approval-stale").waitFor();
    await geometry(page, false);
    assert.equal(
      await page.getByTestId("simulate-execution").isDisabled(),
      true,
      "A true nonceMatches flag cannot override a different actual nonce",
    );
    mode = "stale";
    await refresh(page);
    await page.getByTestId("approval-stale").waitFor();
    await geometry(page, false);
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    mode = "unknown";
    await refresh(page);
    await page.getByTestId("approval-snapshot").filter({ hasText: "unavailable" }).waitFor();
    await geometry(page, false);
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    mode = "current";
    await refresh(page);
    await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    await page.getByTestId("simulation-summary").waitFor();
    assert.equal(
      walletCalls.filter((method) => method === "eth_sendTransaction").length,
      0,
      "Automatic preparation never submits to the wallet",
    );
    await page.getByTestId("execute-transaction").click();
    await page.getByTestId("submission-hash").filter({ hasText: sentHash }).waitFor();
    assert.equal(walletCalls.filter((method) => method === "eth_sendTransaction").length, 1);
    assert.equal(
      walletCalls.some((method) => /sign|switch/i.test(method)),
      false,
      "A nonowner payer executes without owner signing or network fallback",
    );
    executionIncluded = true;
    accountReadbackFails = true;
    await page.getByTestId("check-submission").click();
    await page.getByTestId("safe-state-stale").waitFor();
    assert.equal(
      (await page.getByTestId("submission-status").textContent())?.trim(),
      "Safe execution verified",
      "Failed account refresh does not erase the verified Safe outcome",
    );
    assert.equal(await page.getByTestId("safe-nonce").isVisible(), false);
    assert.match(
      await page.getByTestId("submitted-transaction").innerText(),
      /account details could not be refreshed/,
    );
    accountReadbackFails = false;
    accountReadbackBlock = "122";
    await page.getByTestId("check-submission").click();
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>("[data-testid=check-submission]")?.disabled ===
        false,
    );
    assert.equal(await page.getByTestId("safe-state-stale").isVisible(), true);
    assert.equal(await page.getByTestId("safe-nonce").isVisible(), false);
    assert.equal(
      (await page.getByTestId("submission-status").textContent())?.trim(),
      "Safe execution verified",
      "A pre-inclusion account observation cannot refresh the header or erase the outcome",
    );
    accountReadbackBlock = "123";
    await page.getByTestId("check-submission").click();
    await page.getByTestId("safe-nonce").filter({ hasText: "8" }).waitFor();
    assert.equal(await page.getByTestId("safe-state-stale").count(), 0);
    executionFailed = true;
    await page.getByTestId("check-submission").click();
    await page.getByTestId("safe-nonce").filter({ hasText: "9" }).waitFor();
    assert.equal(
      (await page.getByTestId("submission-status").textContent())?.trim(),
      "Safe execution failed",
      "An included inner failure also refreshes the observed account nonce",
    );
    assert.equal(walletCalls.filter((method) => method === "eth_sendTransaction").length, 1);
    await page.close();
  } finally {
    executionIncluded = false;
    executionFailed = false;
    accountReadbackFails = false;
    accountReadbackBlock = "123";
    await context.close();
  }
  account = alice.address;
  const ownerContext = await browser.newContext({ viewport: { width: 390, height: 900 } });
  try {
    const page = await start(ownerContext);
    await imports(page, 2);
    await connect(page, true);
    await page.getByTestId("connected-approval").waitFor();
    assert.equal(
      (await page.getByTestId("connected-approval").innerText()).trim(),
      "An approval from this wallet is already in the collection.",
    );
    assert.equal(await page.getByTestId("sign-proposal").isVisible(), true);
    assert.equal(
      await page.getByTestId("sign-proposal").isDisabled(),
      true,
      "An already-collected owner is not asked for a redundant required signature",
    );
    await details(page, true);
    await page.close();
  } finally {
    await ownerContext.close();
  }
  const accountBeforeHandoff = account;
  account = payer.address;
  const handoffWalletStart = walletCalls.length;
  let firstHandoff: Awaited<ReturnType<typeof downloadHandoff>> | undefined;
  const handoffSourceContext = await browser.newContext({
    viewport: { width: 390, height: 900 },
    acceptDownloads: true,
  });
  try {
    const page = await start(handoffSourceContext);
    await imports(page, 2);
    await page.evaluate(() => {
      const original = URL.createObjectURL.bind(URL);
      Reflect.set(window, "restoreCreateObjectURL", () => {
        URL.createObjectURL = original;
      });
      URL.createObjectURL = () => {
        throw new Error("Controlled download storage refusal");
      };
    });
    const beforeRefusal = { api: ledger.length, wallet: walletCalls.length };
    await page.getByTestId("export-handoff").click();
    await page
      .getByTestId("approval-error")
      .filter({ hasText: "checked approvals were kept" })
      .waitFor();
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("review-exit-dialog").waitFor();
    await page.getByTestId("stay-on-review").click();
    assert.equal(
      (await page.getByTestId("approval-count").textContent())?.trim(),
      "2 / 2",
      "A failed handoff download remains protected by the approval-loss guard",
    );
    assert.deepEqual(
      { api: ledger.length, wallet: walletCalls.length },
      beforeRefusal,
      "A download storage refusal keeps the collection without external work",
    );
    await page.evaluate(() => {
      const restore: unknown = Reflect.get(window, "restoreCreateObjectURL");
      if (typeof restore !== "function") throw new Error("Missing createObjectURL restoration");
      restore();
      Reflect.deleteProperty(window, "restoreCreateObjectURL");
    });
    firstHandoff = await downloadHandoff(page);
    assert.equal(firstHandoff.handoff.proposal.safeTxHash, proposal.safeTxHash);
    assert.deepEqual(firstHandoff.handoff.approvals, canonicalSignatures);
    await page.close();
  } finally {
    await handoffSourceContext.close();
  }
  if (!firstHandoff) throw new Error("Missing first handoff download");
  const aliceSignature = signatures.find((entry) => entry.owner === alice.address);
  if (!aliceSignature) throw new Error("Missing Alice handoff approval");
  const complementHandoff = createProposalApprovalHandoff(proposal, [
    aliceSignature,
    payerSignature,
  ]);
  const allThreeSignatures = [...signatures, payerSignature].sort((left, right) =>
    BigInt(left.owner) < BigInt(right.owner) ? -1 : 1,
  );
  let returnedHandoff: Awaited<ReturnType<typeof downloadHandoff>> | undefined;
  const handoffPeerContext = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
  });
  mode = "three-owner";
  try {
    const requestStart = ledger.length;
    const page = await start(handoffPeerContext, firstHandoff.handoff);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    assert.deepEqual(
      ledger
        .slice(requestStart)
        .filter((entry) => entry.path === "/api/proposal/inspect")
        .map((entry) => entry.method),
      ["POST"],
      "Opening one handoff performs one ordinary fresh proposal inspection POST",
    );
    assert.equal(
      ledger
        .slice(requestStart)
        .every((entry) =>
          ["/api/chains", "/api/balance", "/api/proposal/inspect"].includes(entry.path),
        ),
      true,
      "Opening a handoff starts no approval-import API",
    );
    const beforeMerge = { api: ledger.length, wallet: walletCalls.length };
    await importApprovalPayload(page, complementHandoff, allThreeSignatures);
    assert.deepEqual(
      { api: ledger.length, wallet: walletCalls.length },
      beforeMerge,
      "Merging a second handoff is local and starts no API or wallet work",
    );
    returnedHandoff = await downloadHandoff(page);
    assert.deepEqual(returnedHandoff.handoff.approvals, allThreeSignatures);
    await page.close();
  } finally {
    mode = "current";
    await handoffPeerContext.close();
  }
  if (!returnedHandoff) throw new Error("Missing returned handoff download");
  const handoffReturnContext = await browser.newContext({
    viewport: { width: 390, height: 900 },
    acceptDownloads: true,
  });
  mode = "three-owner";
  try {
    const requestStart = ledger.length;
    const page = await start(handoffReturnContext, complementHandoff);
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
    assert.deepEqual(
      ledger
        .slice(requestStart)
        .filter((entry) => entry.path === "/api/proposal/inspect")
        .map((entry) => entry.method),
      ["POST"],
      "Opening the complementary handoff performs one ordinary fresh proposal inspection POST",
    );
    assert.equal(
      ledger
        .slice(requestStart)
        .every((entry) =>
          ["/api/chains", "/api/balance", "/api/proposal/inspect"].includes(entry.path),
        ),
      true,
      "Opening the complementary handoff starts no approval-import API",
    );
    const beforeMerge = { api: ledger.length, wallet: walletCalls.length };
    await importApprovalPayload(page, firstHandoff.handoff, allThreeSignatures);
    assert.deepEqual(
      { api: ledger.length, wallet: walletCalls.length },
      beforeMerge,
      "Reverse-order handoff merging is local and starts no API or wallet work",
    );
    assert.deepEqual(
      JSON.parse(await page.getByTestId("signature-output").inputValue()),
      allThreeSignatures,
      "Either handoff order preserves the same exact signature records",
    );
    const reverseHandoff = await downloadHandoff(page);
    assert.equal(
      reverseHandoff.text,
      returnedHandoff.text,
      "Either merge order exports identically",
    );
    await page.close();
  } finally {
    mode = "current";
    await handoffReturnContext.close();
  }
  const handoffQuotaContext = await browser.newContext({ viewport: { width: 390, height: 900 } });
  try {
    const page = await start(handoffQuotaContext);
    await page.getByTestId("edit-transaction").click();
    await page.getByRole("heading", { name: "Open transaction", exact: true }).waitFor();
    const beforeOversize = { api: ledger.length, wallet: walletCalls.length };
    await page.getByTestId("proposal-file").setInputFiles({
      name: "oversized-handoff.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({ ...firstHandoff.handoff, padding: "x".repeat(1_048_576) }),
      ),
    });
    await page.getByText("Transaction files must be 1 MiB or smaller", { exact: false }).waitFor();
    assert.deepEqual(
      { api: ledger.length, wallet: walletCalls.length },
      beforeOversize,
      "Oversized handoff refusal performs no API or wallet work",
    );
    const hold = inspectionHold();
    heldInspection = hold;
    const inputText = JSON.stringify(firstHandoff.handoff);
    await page.getByTestId("proposal-file").setInputFiles({
      name: "held-handoff.json",
      mimeType: "application/json",
      buffer: Buffer.from(inputText),
    });
    await page.waitForFunction(
      (text) =>
        document.querySelector<HTMLTextAreaElement>("[data-testid=proposal-import]")?.value ===
        text,
      inputText,
    );
    const failedRequest = page.waitForEvent("requestfailed", {
      predicate: (request) => new URL(request.url()).pathname === "/api/proposal/inspect",
    });
    await page.getByTestId("import-proposal").click();
    await hold.entered.promise;
    await page.getByTestId("cancel-transaction-input").click();
    const failure = await failedRequest;
    assert.match(
      failure.failure()?.errorText ?? "",
      /abort|cancel/i,
      "Cancelling a held handoff physically aborts its proposal inspection",
    );
    hold.release.resolve();
    await hold.finished.promise;
    heldInspection = undefined;
    await frames(page);
    assert.equal(
      await page.getByTestId("transaction-review").count(),
      0,
      "A held handoff cannot enter Review after cancellation and late release",
    );
    assert.equal(
      await page.getByTestId("approval-count").count(),
      0,
      "A held handoff cannot admit approvals after cancellation and late release",
    );

    const recoveryStart = { api: ledger.length, wallet: walletCalls.length };
    mode = "stale";
    await page.getByTestId("import-proposal").click();
    await page
      .getByText("This handoff uses consumed nonce 7; the Safe is now at nonce 8.", {
        exact: true,
      })
      .waitFor();
    await page.getByTestId("open-handoff-proposal-only").waitFor();
    const beforeInputEdit = ledger.length;
    await page.getByText("Or paste transaction JSON", { exact: true }).click();
    await page.getByTestId("proposal-import").fill(`${inputText}\n`);
    assert.equal(
      await page.getByTestId("open-handoff-proposal-only").count(),
      0,
      "Editing the handoff synchronously removes its proposal-only action",
    );
    assert.equal(ledger.length, beforeInputEdit, "Editing a refused handoff performs no API work");
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("open-handoff-proposal-only").waitFor();
    await page.getByTestId("open-handoff-proposal-only").click();
    await page.getByTestId("transaction-review").waitFor();
    await page.getByTestId("approval-stale").waitFor();
    assert.equal(
      (await page.getByTestId("approval-count").textContent())?.trim(),
      "0 / 2",
      "Proposal-only recovery never admits approvals from the refused handoff",
    );
    await page.getByTestId("edit-transaction").click();
    await page.getByRole("heading", { name: "Open transaction", exact: true }).waitFor();

    mode = "removed";
    await page.getByTestId("import-proposal").click();
    await page
      .getByText(
        "This handoff has a duplicate, conflicting, wrong-proposal or non-owner approval.",
        { exact: true },
      )
      .waitFor();
    await page.getByTestId("open-handoff-proposal-only").waitFor();
    const recoveryHold = inspectionHold();
    heldInspection = recoveryHold;
    await page.getByTestId("open-handoff-proposal-only").click();
    await recoveryHold.entered.promise;
    await page.waitForFunction(
      () => document.activeElement?.getAttribute("data-testid") === "cancel-transaction-input",
    );
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
      "cancel-transaction-input",
      "Proposal-only recovery moves focus to its mounted cancellation control",
    );
    const recoveryFailedRequest = page.waitForEvent("requestfailed", {
      predicate: (request) => new URL(request.url()).pathname === "/api/proposal/inspect",
    });
    await page.getByTestId("cancel-transaction-input").click();
    const recoveryFailure = await recoveryFailedRequest;
    assert.match(
      recoveryFailure.failure()?.errorText ?? "",
      /abort|cancel/i,
      "Cancelling proposal-only recovery physically aborts its fresh inspection",
    );
    recoveryHold.release.resolve();
    await recoveryHold.finished.promise;
    heldInspection = undefined;
    await frames(page);
    assert.equal(
      await page.getByTestId("transaction-review").count(),
      0,
      "Cancelled proposal-only recovery cannot admit a late result",
    );
    assert.equal(
      await page.getByTestId("open-handoff-proposal-only").count(),
      0,
      "Cancelling proposal-only recovery removes the stale action",
    );
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("open-handoff-proposal-only").waitFor();
    await page.getByTestId("open-handoff-proposal-only").click();
    await page.getByTestId("transaction-review").waitFor();
    assert.equal(
      (await page.getByTestId("approval-count").textContent())?.trim(),
      "0 / 2",
      "Removed-owner recovery opens only the canonical proposal",
    );
    await page.getByTestId("edit-transaction").click();
    await page.getByRole("heading", { name: "Open transaction", exact: true }).waitFor();
    mode = "unknown";
    await page.getByTestId("import-proposal").click();
    await page.getByText("Account check unavailable.", { exact: true }).waitFor();
    assert.equal(
      await page.getByTestId("open-handoff-proposal-only").count(),
      0,
      "An unavailable account check does not offer proposal-only recovery",
    );
    assert.equal(
      walletCalls.length,
      recoveryStart.wallet,
      "Proposal-only refusals, recovery and cancellation never request a wallet",
    );
    assert.deepEqual(
      ledger.slice(recoveryStart.api).map((entry) => [entry.method, entry.path]),
      Array.from({ length: 8 }, () => ["POST", "/api/proposal/inspect"]),
      "Each refusal or recovery performs exactly one ordinary proposal inspection",
    );
    mode = "current";
    await page.close();
  } finally {
    mode = "current";
    heldInspection?.release.resolve();
    heldInspection = undefined;
    await handoffQuotaContext.close();
  }
  assert.equal(
    walletCalls.length,
    handoffWalletStart,
    "Two-way handoff and quota refusal never request a wallet",
  );
  account = accountBeforeHandoff;
  mode = "future";
  const queuedExportContext = await browser.newContext({
    viewport: { width: 390, height: 900 },
    acceptDownloads: true,
  });
  try {
    const page = await start(queuedExportContext);
    await page.getByText("Queued transaction", { exact: true }).waitFor();
    assert.match(
      await page.getByTestId("queued-approval-assumption").innerText(),
      /proposal nonce 7; Safe currently 6.*Earlier transactions are not applied.*owners or threshold/s,
    );
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    await connect(page, false);
    assert.match(
      await page.getByTestId("execution-actions").innerText(),
      /queued proposal cannot execute until Safe nonce 7 is current/,
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
      "Queued approval copy does not overflow the narrow review",
    );
    await page.screenshot({ path: resolve(output, "queued-approval-390.png"), fullPage: true });
    const walletStart = walletCalls.length;
    await page.getByTestId("sign-proposal").click();
    await page.getByRole("heading", { name: /Owner signature verified/ }).waitFor();
    assert.deepEqual(
      walletCalls.slice(walletStart).filter((method) => /sign/i.test(method)),
      ["eth_signTypedData_v4"],
      "Queued approval uses one typed-data request",
    );
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "1 / 2");
    const downloaded = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const downloadedPath = await (await downloaded).path();
    assert.ok(downloadedPath);
    assert.deepEqual(JSON.parse(await readFile(downloadedPath, "utf8")), signatures.slice(0, 1));
    await page
      .getByTestId("approval-message")
      .filter({ hasText: "Approval file downloaded" })
      .waitFor();
    await refresh(page);
    await page.getByRole("heading", { name: /Owner signature verified/ }).waitFor();
    await page.getByTestId("edit-transaction").click();
    await page.getByRole("heading", { name: "Open transaction", exact: true }).waitFor();
    assert.equal(
      await page.getByTestId("review-exit-dialog").count(),
      0,
      "A downloaded same-hash queued approval retains its exit marker after refresh",
    );
    await page.close();
  } finally {
    await queuedExportContext.close();
  }
  const queuedLifecycleContext = await browser.newContext({
    viewport: { width: 390, height: 900 },
  });
  try {
    const page = await start(queuedLifecycleContext);
    await connect(page, false);
    await page.getByTestId("sign-proposal").click();
    await page.getByRole("heading", { name: /Owner signature verified/ }).waitFor();
    await refresh(page);
    await page.getByRole("heading", { name: /Owner signature verified/ }).waitFor();
    assert.equal(await page.getByTestId("queued-approval-assumption").count(), 1);
    mode = "current";
    await refresh(page);
    await page.getByText("Hash checked", { exact: true }).waitFor();
    await page.getByRole("heading", { name: /Owner signature verified/ }).waitFor();
    assert.equal(await page.getByTestId("queued-approval-assumption").count(), 0);
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    mode = "stale";
    await refresh(page);
    await page.getByTestId("approval-stale").waitFor();
    assert.equal(await page.getByRole("heading", { name: /Owner signature verified/ }).count(), 0);
    assert.equal(await page.getByTestId("sign-proposal").isDisabled(), true);
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    assert.match(
      await page.getByTestId("execution-actions").innerText(),
      /nonce 7 has been consumed/,
    );
    await page.close();
  } finally {
    mode = "current";
    await queuedLifecycleContext.close();
  }
  const rejectedContext = await browser.newContext({ viewport: { width: 390, height: 900 } });
  try {
    rejectSignature = true;
    const page = await start(rejectedContext);
    await connect(page, false);
    await page.getByTestId("sign-proposal").waitFor({ state: "visible" });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>("[data-testid=sign-proposal]")?.disabled ===
        false,
    );
    const methodStart = walletCalls.length;
    await page.getByTestId("sign-proposal").click();
    await page.getByText("Signing was declined. No approval was saved.", { exact: true }).waitFor();
    assert.deepEqual(
      walletCalls.slice(methodStart).filter((method) => /sign/i.test(method)),
      ["eth_signTypedData_v4"],
      "Rejection has no alternate signing fallback",
    );
    assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "0 / 2");
    measurements.push({
      rejectedSignatureFocus: await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        testId: document.activeElement?.getAttribute("data-testid"),
        text: document.activeElement?.textContent?.trim().slice(0, 120),
      })),
    });
    await page.waitForFunction(
      () =>
        document.querySelector<HTMLButtonElement>("[data-testid=sign-proposal]")?.disabled ===
        false,
    );
    await frames(page);
    const signedDataSummary = page
      .getByTestId("transaction-data-disclosure")
      .locator(":scope > summary");
    await signedDataSummary.focus();
    assert.equal(
      await signedDataSummary.isVisible(),
      true,
      "Signed transaction data remains reachable before approval",
    );
    await page.keyboard.press(forwardTab);
    assert.equal(
      await page
        .getByRole("button", { name: "Refresh account check", exact: true })
        .evaluate((node) => node === document.activeElement && node.matches(":focus-visible")),
      true,
      "Keyboard reaches the rail account check after signed transaction data",
    );
    assert.equal(await page.getByTestId("transaction-data-disclosure").getAttribute("open"), null);
    await page.keyboard.press(forwardTab);
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
      "sign-proposal",
      "Rejected signing can be retried through the ordinary keyboard order",
    );
    await page.close();
  } finally {
    rejectSignature = false;
    await rejectedContext.close();
  }
  account = payer.address;
  chain = 1;
  const wrongChainContext = await browser.newContext({ viewport: { width: 320, height: 900 } });
  try {
    const page = await start(wrongChainContext);
    await imports(page, 2);
    await connect(page, true, false);
    assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    assert.ok((await page.getByTestId("execution-actions").innerText()).includes("network"));
    assert.equal(
      walletCalls.some((method) => /switch/i.test(method)),
      false,
    );
    await page.close();
  } finally {
    await wrongChainContext.close();
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  assert.equal(
    walletCalls.filter((method) => method === "eth_signTypedData_v4").length,
    3,
    "Two queued approvals and one rejected current approval each use one typed-data request",
  );
  assert.equal(
    walletCalls.filter((method) => method === "eth_sendTransaction").length,
    1,
    "Only the existing explicit current-nonce execution is submitted",
  );
  console.log(
    "Quorum actions browser checks passed (controlled API/wallet, genuine local EOA signatures; no EVM execution claim).",
  );
}
try {
  await runChecks();
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
  }
  if (ownerIdentities)
    assert(
      Buffer.byteLength(
        JSON.stringify(
          {
            engine: engineName,
            measurements,
            accountCheckPresentation,
            ledger,
            walletCalls,
            errors,
            unexpected,
          },
          null,
          2,
        ) + "\n",
      ) <=
        1024 * 1024,
      "Inherited optional profile report <=1MiB",
    );
  await writeFile(
    resolve(output, "results.json"),
    JSON.stringify(
      {
        engine: engineName,
        measurements,
        accountCheckPresentation,
        ledger,
        walletCalls,
        errors,
        unexpected,
        ...(measureImports
          ? {
              measurementScope:
                "Real approval-file import and Remove; warm seed; one observation per cell. DOM settlement and rAF opportunities are not painted-pixel or CPU proof. Remove dispatch follows browser polling; queued-pointer latency is unmeasured. Only pending-stopped outcomes witness cancellation.",
            }
          : {}),
      },
      null,
      2,
    ) + "\n",
  );
}
