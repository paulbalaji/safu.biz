import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Request, Route } from "playwright";
import {
  contractAbiEvidenceSchema,
  createProposal,
  safeStateSchema,
  type ContractAbiEvidence,
  type SafeProposal,
} from "@safu/core";
import { encodeFunctionData, parseAbi, zeroAddress, type Address } from "viem";

export interface ContractAbiWorkerBrowserInput {
  origin: string;
  safe: Address;
  token: Address;
  chainId: number;
  reportDirectory: string;
  expectedEvidence: ContractAbiEvidence;
  recipient?: Address;
}

async function assertSignedFields(page: Page, proposal: SafeProposal) {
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
    if (new URL(route.request().url()).origin === origin) await route.continue();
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
    await page.getByTestId("load-safe").click();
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
    await page.getByText("Advanced actions", { exact: true }).click();
    await page.getByTestId("import-proposal-action").click();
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
    const approvalDisabled = await page.getByTestId("sign-proposal").isDisabled();
    const evidenceResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/contract-abi",
    );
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
    await candidates.locator("summary").click();
    const argumentsShown = await candidates.locator("dl > div").evaluateAll((elements) =>
      elements.map((element) => ({
        label: element.querySelector("dt")?.textContent?.trim().replace(/\s+/g, " "),
        value: element.querySelector("pre")?.textContent?.trim(),
      })),
    );
    assert.deepEqual(argumentsShown, [
      { label: "nextDecimals uint8", value: "8" },
      { label: "nextSymbol string", value: "NEXT" },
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
    assert.equal(await page.getByTestId("sign-proposal").isDisabled(), approvalDisabled);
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
    await page.getByTestId("export-proposal").click();
    const download = await downloadPromise;
    const path = await download.path();
    assert.ok(path);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), proposal);
    const geometry: { width: number; scroll: number }[] = [];
    await [320, 390, 768, 1280].reduce<Promise<void>>(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 900 });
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
    assert.deepEqual(consoleErrors, []);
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
    page.off("request", recordRequest);
    page.off("pageerror", recordError);
    page.off("console", recordConsole);
    await page.unroute("**/*", blockExternal);
  }
}
