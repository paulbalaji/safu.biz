import { revealExactTransactionFields } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import {
  createProposal,
  encodeProposalEnvelope,
  proposalPublisherAbi,
  safeTypedData,
  parseProposal,
  type SafeProposal,
} from "@safu/core";
import { encodeAbiParameters, encodeEventTopics, keccak256, numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  recoverPublishedEoaSignatures,
  eoaSignaturePublisherAbi,
} from "@safu/core/approval-publication";

// Real built app and local EOA crypto; synthetic receipts and same-origin read API.
// No EVM inclusion, current RPC truth, publisher attestation or public wallet proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(project, "apps/app/dist");
const output = process.env.SAFU_RECOVERY_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_RECOVERY_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const otherSafe = "0x2222222222222222222222222222222222222222";
const publisher = "0x3333333333333333333333333333333333333333";
const signaturePublisher = "0x4444444444444444444444444444444444444444";
const owner = privateKeyToAccount(numberToHex(1, { size: 32 }));
const peer = privateKeyToAccount(numberToHex(2, { size: 32 }));
const remaining = privateKeyToAccount(numberToHex(3, { size: 32 }));
const owners = [owner, peer, remaining];
const make = (chainId = 31337, account = safe) =>
  createProposal({
    chainId,
    safe: account,
    transaction: {
      to: otherSafe,
      value: "7",
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
    },
  });
const proposal = make();
const envelope = encodeProposalEnvelope(proposal);
const signatures = await Promise.all(
  [owner, peer].map(async (account) => ({
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
  })),
);
const proposalLog = {
  address: publisher,
  topics: encodeEventTopics({
    abi: proposalPublisherAbi,
    eventName: "ProposalPublished",
    args: { safe, claimedSafeTxHash: proposal.safeTxHash, envelopeHash: keccak256(envelope) },
  }),
  data: encodeAbiParameters([{ type: "bytes" }], [envelope]),
};
const approvalLogs = signatures.map((signature) => ({
  address: signaturePublisher,
  topics: encodeEventTopics({
    abi: eoaSignaturePublisherAbi,
    eventName: "EoaSignaturePublishedV1",
    args: { safe, claimedSafeTxHash: proposal.safeTxHash, claimedOwner: signature.owner },
  }),
  data: encodeAbiParameters([{ type: "bytes" }], [signature.signature]),
}));
const records = [proposalLog, ...approvalLogs].map((log, index) => {
  const blockNumber = String(20 + index),
    blockHash = numberToHex(20 + index, { size: 32 }),
    transactionHash = numberToHex(100 + index, { size: 32 });
  const reference = { chainId: 31337, publisher: log.address, transactionHash, logIndex: 0 };
  return {
    reference,
    block: { number: blockNumber, hash: blockHash },
    receipt: {
      transactionHash,
      blockHash,
      blockNumber,
      status: "success",
      logs: [{ ...log, blockNumber, blockHash, transactionHash, logIndex: 0, removed: false }],
    },
  };
});
const source = records[0];
assert.ok(source);
const recovered = await recoverPublishedEoaSignatures({
  schemaVersion: "safu.approval-evidence.v1",
  references: {
    proposal: source.reference,
    approvals: records.slice(1).map((record) => record.reference),
  },
  receipts: records.map(({ receipt, block }) => ({ receipt, block })),
});
const evidenceText = JSON.stringify(recovered.evidence);
let mode: "good" | "unavailable" | "mismatch" | "held" | "removed" = "good";
const releases: (() => void)[] = [];
function newHold() {
  let notify: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    notify = done;
  });
  return {
    promise,
    resolve() {
      if (!notify) throw new Error("Hold was not initialized");
      notify();
    },
  };
}
let holdReached = newHold();
async function waitForHold() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      holdReached.promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Inspection never reached its controlled hold")),
          10_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const apiCalls: string[] = [],
  inspected: SafeProposal[] = [],
  unexpected: string[] = [],
  pageErrors: string[] = [];
function snapshot(next: SafeProposal) {
  return {
    chainId: next.chainId,
    safe: mode === "mismatch" ? otherSafe : next.safe,
    blockNumber: "123",
    version: "1.5.0",
    nonce: mode === "removed" ? "1" : "0",
    owners:
      mode === "removed"
        ? [owner.address, remaining.address]
        : owners.map((account) => account.address),
    threshold: 2,
    contractHash: next.safeTxHash,
    nonceMatches: mode !== "removed",
  };
}
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      apiCalls.push(url.pathname);
      let value: unknown;
      if (url.pathname === "/api/chains")
        value = {
          chains: [
            {
              chainId: 31337,
              name: "Local Anvil",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        };
      else if (url.pathname === "/api/balance")
        value = {
          chainId: 31337,
          safe: url.searchParams.get("address"),
          blockNumber: "123",
          balance: "1000000000000000000",
        };
      else if (url.pathname === "/api/proposal/inspect") {
        let text = "";
        for await (const chunk of request) text += chunk.toString();
        const next = parseProposal(JSON.parse(text));
        inspected.push(next);
        if (mode === "held")
          await new Promise<void>((done) => {
            releases.push(done);
            holdReached.resolve();
          });
        if (mode === "unavailable") {
          response.writeHead(503, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              error: { code: "busy", message: "Account check unavailable. Try again." },
            }),
          );
          return;
        }
        value = snapshot(next);
      } else {
        unexpected.push(url.pathname);
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
      return;
    }
    const path = resolve(dist, `.${decodeURIComponent(url.pathname)}`);
    if (relative(dist, path).startsWith("..")) {
      response.writeHead(400);
      response.end();
      return;
    }
    const asset = extname(path) ? path : resolve(dist, "index.html");
    const body = await readFile(asset);
    const contentType =
      extname(asset) === ".js"
        ? "text/javascript"
        : extname(asset) === ".css"
          ? "text/css"
          : extname(asset) === ".svg"
            ? "image/svg+xml"
            : extname(asset) === ".woff2"
              ? "font/woff2"
              : "text/html";
    response.writeHead(200, { "Content-Type": contentType });
    response.end(body);
  } catch (error) {
    unexpected.push(error instanceof Error ? error.message : "Unknown server error");
    response.writeHead(500);
    response.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function upload(page: Page, text: string) {
  await page.getByTestId("proposal-file").setInputFiles({
    name: "transaction.json",
    mimeType: "application/json",
    buffer: Buffer.from(text),
  });
  await page.waitForFunction(
    (expected) =>
      document.querySelector<HTMLTextAreaElement>('[data-testid="proposal-import"]')?.value ===
      expected,
    text,
  );
}
async function open(page: Page) {
  await page.goto(origin);
  await page.getByTestId("open-transaction-home").click();
  await page.getByTestId("import-proposal").waitFor();
}
const results: Record<string, unknown> = {};
try {
  browser = await chromium.launch();
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 1000 },
  });
  await context.addInitScript(() => {
    const calls: string[] = [];
    Object.defineProperty(window, "__recoveryWalletCalls", { value: calls });
    Object.defineProperty(window, "ethereum", {
      value: {
        on() {},
        removeListener() {},
        request({ method }: { method: string }) {
          calls.push(method);
          return Promise.reject(new Error("No wallet action authorized"));
        },
      },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.route("**/*", async (route) => {
    if (new URL(route.request().url()).origin !== origin) {
      unexpected.push(route.request().url());
      await route.abort();
    } else await route.continue();
  });
  await open(page);
  assert.ok(
    await page
      .locator("img")
      .evaluateAll((images) =>
        images.every(
          (image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
        ),
      ),
    "Static image assets must be served with their real MIME type",
  );
  const initialCalls = apiCalls.length;
  await upload(page, evidenceText);
  await frames(page);
  assert.equal(apiCalls.length, initialCalls, "File selection must not start recovery RPC");
  await page.evaluate(() => {
    const original = File.prototype.text;
    File.prototype.text = function () {
      if (this.name !== "held-new.json") return original.call(this);
      return new Promise<string>((finish, fail) => {
        window.addEventListener(
          "safu-test-release-file",
          () => void original.call(this).then(finish, fail),
          { once: true },
        );
      });
    };
  });
  const heldFile = {
    name: "held-new.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(make(31337, otherSafe))),
  };
  await page.getByTestId("proposal-file").setInputFiles(heldFile);
  await frames(page);
  assert.equal(
    await page.getByTestId("import-proposal").isDisabled(),
    true,
    "A selected file whose bytes are still being read must block review of previous input",
  );
  await page.getByTestId("cancel-transaction-input").click();
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  assert.equal(
    await page
      .getByTestId("proposal-file")
      .evaluate((input: HTMLInputElement) => input.files?.length),
    0,
    "Cancelling a pending file read must clear its filename and retain previous input",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("safu-test-release-file")));
  await frames(page);
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  await page.getByTestId("proposal-file").setInputFiles(heldFile);
  await frames(page);
  const replacementText = JSON.stringify(make());
  await upload(page, replacementText);
  await page.evaluate(() => window.dispatchEvent(new Event("safu-test-release-file")));
  await frames(page);
  assert.equal(await page.getByTestId("proposal-import").inputValue(), replacementText);
  assert.equal(await page.getByTestId("import-proposal").isEnabled(), true);
  assert.equal(
    apiCalls.length,
    initialCalls,
    "Held, cancelled and replaced file reads make no RPC",
  );
  await upload(page, evidenceText);
  await page.getByTestId("proposal-file").setInputFiles({
    name: "oversized-new.json",
    mimeType: "application/json",
    buffer: Buffer.alloc(1024 * 1024 + 1, 32),
  });
  await page.getByTestId("app-error").filter({ hasText: "1 MiB" }).waitFor();
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  assert.equal(
    await page
      .getByTestId("proposal-file")
      .evaluate((input: HTMLInputElement) => input.files?.length),
    0,
    "Rejected file name must not stand for the retained previous input",
  );
  await page.evaluate(() => {
    const original = File.prototype.text;
    File.prototype.text = function () {
      return this.name === "unreadable-new.json"
        ? Promise.reject(new Error("Synthetic unreadable file"))
        : original.call(this);
    };
  });
  await page.getByTestId("proposal-file").setInputFiles({
    name: "unreadable-new.json",
    mimeType: "application/json",
    buffer: Buffer.from("{}"),
  });
  await page.getByTestId("app-error").filter({ hasText: "Could not read" }).waitFor();
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  assert.equal(
    await page
      .getByTestId("proposal-file")
      .evaluate((input: HTMLInputElement) => input.files?.length),
    0,
  );
  mode = "unavailable";
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("app-error").filter({ hasText: "unavailable" }).waitFor();
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(await page.getByTestId("recovery-evidence").count(), 0);
  mode = "mismatch";
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("app-error").filter({ hasText: "does not match" }).waitFor();
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  await page.evaluate(() => {
    const original = AbortSignal.timeout;
    AbortSignal.timeout = (milliseconds: number) =>
      original(milliseconds === 25_000 ? 150 : milliseconds);
    window.addEventListener(
      "safu-test-restore-timeout",
      () => {
        AbortSignal.timeout = original;
      },
      { once: true },
    );
  });
  mode = "held";
  holdReached = newHold();
  await page.getByTestId("import-proposal").click();
  await waitForHold();
  await page.getByTestId("app-error").waitFor();
  assert.match(
    await page.getByTestId("app-error").innerText(),
    /cancelled or took too long.*input is unchanged/,
    "A fresh inspection timeout must preserve the same input and explain its deadline",
  );
  await page.evaluate(() => window.dispatchEvent(new Event("safu-test-restore-timeout")));
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  assert.equal(await page.getByTestId("import-proposal").isEnabled(), true);
  for (const release of releases.splice(0)) release();
  mode = "held";
  holdReached = newHold();
  await page.getByTestId("import-proposal").click();
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="cancel-transaction-input"]'),
  );
  await waitForHold();
  await page.getByTestId("cancel-transaction-input").click();
  assert.equal(
    await page.evaluate(() => document.activeElement?.getAttribute("data-testid")),
    "proposal-file",
  );
  mode = "good";
  for (const release of releases.splice(0)) release();
  await frames(page);
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(await page.getByTestId("proposal-import").inputValue(), evidenceText);
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("recovery-evidence").waitFor();
  assert.equal(await page.getByTestId("approval-count").innerText(), "2 / 2");
  assert.equal(await page.getByTestId("proposal-hash").innerText(), proposal.safeTxHash);
  assert.match(await page.getByTestId("recovery-history-status").innerText(), /History unverified/);
  const compactDownload = page.waitForEvent("download");
  await page.getByTestId("export-recovery-evidence").click();
  const download = await compactDownload;
  const path = await download.path();
  assert.ok(path);
  const compact = await readFile(path, "utf8");
  assert.equal(compact, evidenceText);
  assert.ok(Buffer.byteLength(compact) <= 1024 * 1024);
  const proposalDownload = page.waitForEvent("download");
  await revealExactTransactionFields(page);
  await page.getByTestId("export-proposal").click();
  const proposalPath = await (await proposalDownload).path();
  assert.ok(proposalPath);
  assert.deepEqual(JSON.parse(await readFile(proposalPath, "utf8")), proposal);
  await page.getByRole("button", { name: "Refresh account check" }).click();
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-testid="export-signature"]');
    return button instanceof HTMLButtonElement && !button.disabled;
  });
  assert.equal(await page.getByTestId("recovery-evidence").count(), 1);
  assert.equal(await page.getByTestId("approval-count").innerText(), "2 / 2");
  async function measure(width: number) {
    await page.setViewportSize({ width, height: 1000 });
    await frames(page);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Overflow at ${width}`,
    );
    await page.getByTestId("recovery-evidence").scrollIntoViewIfNeeded();
    await page.screenshot({
      path: resolve(reportDirectory, `evidence-${width}.png`),
      fullPage: true,
    });
    await page.getByTestId("recovery-evidence-details").locator("summary").click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByTestId("recovery-evidence-details").locator("summary").click();
    return { width, noOverflow: true };
  }
  const geometry = [
    await measure(320),
    await measure(390),
    await measure(768),
    await measure(1280),
  ];

  mode = "removed";
  await page.getByRole("button", { name: "Refresh account check" }).click();
  await page.getByTestId("approval-stale").waitFor();
  assert.equal(await page.getByTestId("approval-count").innerText(), "1 / 2");
  assert.match(
    await page
      .locator(`[data-testid="collected-approval"][data-owner="${peer.address}"]`)
      .innerText(),
    /excluded/,
  );
  assert.equal(
    await page.getByTestId("sign-proposal").count(),
    0,
    "Disconnected removed-owner review has no signing action",
  );
  assert.equal(
    await page
      .getByRole("region", { name: "Owner approval", exact: true })
      .getByRole("button", { name: "Connect wallet", exact: true })
      .isVisible(),
    true,
  );
  assert.equal(await page.getByTestId("recovery-evidence").count(), 1);
  const removedApprovalBytes = await page.getByTestId("signature-output").inputValue();
  assert.deepEqual(JSON.parse(removedApprovalBytes), recovered.signatures);
  const removedEvidenceText = await page.getByTestId("recovery-evidence").innerText();
  const beforeRemovedEdit = apiCalls.length;
  await page.getByTestId("edit-transaction").click();
  await page.getByTestId("review-exit-dialog").waitFor();
  assert.equal(await page.getByTestId("recovery-evidence").count(), 1);
  assert.equal(await page.getByTestId("approval-count").innerText(), "1 / 2");
  assert.equal(await page.getByTestId("signature-output").inputValue(), removedApprovalBytes);
  assert.equal(await page.getByTestId("recovery-evidence").innerText(), removedEvidenceText);
  assert.equal(await page.getByTestId("proposal-hash").innerText(), proposal.safeTxHash);
  assert.equal(apiCalls.length, beforeRemovedEdit, "Asking to discard cannot re-inspect evidence");
  await page.getByTestId("leave-review").click();
  await page.getByTestId("proposal-file").waitFor();
  assert.equal(await page.getByTestId("recovery-evidence").count(), 0);
  await upload(page, compact);
  mode = "good";
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("recovery-evidence").waitFor();
  assert.equal(await page.getByTestId("approval-count").innerText(), "2 / 2");
  const currentApprovalBytes = await page.getByTestId("signature-output").inputValue();
  assert.deepEqual(JSON.parse(currentApprovalBytes), recovered.signatures);
  const currentEvidenceText = await page.getByTestId("recovery-evidence").innerText();
  const beforeCurrentEdit = apiCalls.length;
  await page.getByTestId("edit-transaction").click();
  await page.getByTestId("review-exit-dialog").waitFor();
  assert.equal(await page.getByTestId("recovery-evidence").count(), 1);
  assert.equal(await page.getByTestId("approval-count").innerText(), "2 / 2");
  assert.equal(await page.getByTestId("signature-output").inputValue(), currentApprovalBytes);
  assert.equal(await page.getByTestId("recovery-evidence").innerText(), currentEvidenceText);
  assert.equal(await page.getByTestId("proposal-hash").innerText(), proposal.safeTxHash);
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const control = page.getByTestId(`review-${field}`);
      assert.equal(
        field === "data" ? await control.inputValue() : (await control.textContent())?.trim(),
        field === "operation" ? `${value} · CALL` : String(value),
        `Signed ${field} remains unchanged until confirmed leave`,
      );
    }),
  );
  assert.equal(apiCalls.length, beforeCurrentEdit, "Exit confirmation makes no new API request");
  await page.getByTestId("leave-review").click();
  await page.getByTestId("proposal-file").waitFor();
  assert.equal(await page.getByTestId("recovery-evidence").count(), 0);
  const beforeBad = inspected.length;
  await upload(page, '{"schemaVersion":"safu.approval-evidence.v1"}');
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("app-error").waitFor();
  assert.equal(inspected.length, beforeBad, "Failed offline recovery cannot request fresh RPC");
  await upload(page, JSON.stringify(make(1)));
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("app-error").filter({ hasText: "not configured" }).waitFor();
  assert.equal(inspected.length, beforeBad);
  await upload(page, JSON.stringify(make()));
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  assert.equal(await page.getByTestId("recovery-evidence").count(), 0);
  assert.equal(await page.getByTestId("approval-count").innerText(), "0 / 2");
  await page.getByTestId("edit-transaction").click();
  assert.equal(await page.getByTestId("review-exit-dialog").count(), 0);
  await upload(page, evidenceText);
  mode = "held";
  holdReached = newHold();
  await page.getByTestId("import-proposal").click();
  await waitForHold();
  const replacement = make(31337, otherSafe);
  await upload(page, JSON.stringify(replacement));
  mode = "good";
  for (const release of releases.splice(0)) release();
  await frames(page);
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
  assert.equal(await page.getByTestId("proposal-hash").innerText(), replacement.safeTxHash);
  assert.equal(await page.getByTestId("recovery-evidence").count(), 0);
  assert.equal(await page.getByTestId("approval-count").innerText(), "0 / 2");
  await page.getByTestId("edit-transaction").click();
  assert.equal(await page.getByTestId("review-exit-dialog").count(), 0);
  await upload(page, evidenceText);
  mode = "held";
  holdReached = newHold();
  await page.getByTestId("import-proposal").click();
  await waitForHold();
  await page.getByTestId("import-proposal-back").click();
  mode = "good";
  for (const release of releases.splice(0)) release();
  await frames(page);
  await page.getByTestId("open-transaction-home").waitFor();
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.equal(await page.evaluate(() => Reflect.get(window, "__recoveryWalletCalls").length), 0);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(pageErrors, []);
  results.cases = {
    pendingFileCannotMislabelPreviousInput: true,
    freshInspectionDeadlineExplained: true,
    rejectedFileDoesNotMislabelPreviousInput: true,
    failedInspectionAtomic: true,
    mismatchedInspectionAtomic: true,
    cancelledInspectionInert: true,
    inputPreserved: true,
    compactExactReimport: true,
    sameHashRefreshRetained: true,
    removedOwnerExcluded: true,
    staleNonceRefused: true,
    editPreservesEvidenceUntilExplicitDiscard: true,
    emptyCollectionEditsRemainDirect: true,
    malformedAndUnsupportedNoRpc: true,
    ordinaryProposalUnchanged: true,
    changedFileAndHomeDiscardOldCompletion: true,
    noWalletOrExternalRequests: true,
  };
  results.geometry = geometry;
  results.apiCalls = apiCalls;
  results.inspections = inspected.length;
  results.evidenceBytes = Buffer.byteLength(evidenceText);
  await writeFile(resolve(reportDirectory, "report.json"), JSON.stringify(results, null, 2) + "\n");
  console.log(JSON.stringify(results, null, 2));
} finally {
  for (const release of releases.splice(0)) release();
  await browser?.close();
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
}
