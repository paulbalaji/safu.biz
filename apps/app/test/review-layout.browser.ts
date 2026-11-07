import {
  revealExactTransactionFields,
  openAccountSection,
  openActivityCategory,
  openTransactionAction,
  assertTextFieldSelection,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute, join, relative, resolve, extname } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Locator, type Page } from "playwright";
import { analyzeTransaction, createProposal, parseProposal, type SafeProposal } from "@safu/core";
import { encodeFunctionData, encodePacked, parseAbi, zeroAddress, type Hex } from "viem";

// Layout/refusal-to-eager-act fixtures, not RPC or contract-behavior evidence.
// The unchanged root app:smoke separately exercises actual Worker/Anvil signing.
const appRoot = fileURLToPath(new URL("..", import.meta.url));
const projectRoot = resolve(appRoot, "../..");
const safe = "0x4444444444444444444444444444444444444444";
const owner = "0x1111111111111111111111111111111111111111";
const recipient = "0x2222222222222222222222222222222222222222";
const peer = "0x3333333333333333333333333333333333333333";
const state = {
  chainId: 1,
  safe,
  blockNumber: "100",
  version: "1.5.0",
  nonce: "7",
  owners: [owner, peer],
  threshold: 2,
};
const make = (data: Hex, operation: 0 | 1 = 0) =>
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      to: recipient,
      value: "10000000000000000",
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
const native = make("0x");
const transfer = encodeFunctionData({
  abi: parseAbi(["function transfer(address,uint256)"]),
  args: [recipient, 7n],
});
const entry = (data: Hex) =>
  encodePacked(
    ["uint8", "address", "uint256", "uint256", "bytes"],
    [0, recipient, 0n, BigInt((data.length - 2) / 2), data],
  );
const batch = encodeFunctionData({
  abi: parseAbi(["function multiSend(bytes)"]),
  args: [`${entry(transfer)}${entry("0xdeadbeef").slice(2)}`],
});
// One direct wrapper with two leaves; the second leaf has a recognized selector
// but no arguments, so unknown intent and incomplete expansion must stay explicit.
const incompleteTransfer: Hex = `0x${transfer.slice(2, 10)}`;
const nestedLeafBatch = encodeFunctionData({
  abi: parseAbi(["function multiSend(bytes)"]),
  args: [`${entry(transfer)}${entry(incompleteTransfer).slice(2)}`],
});
const nestedBatch = make(
  encodeFunctionData({
    abi: parseAbi(["function multiSend(bytes)"]),
    args: [entry(nestedLeafBatch)],
  }),
  1,
);
const scenarios = [
  { name: "native", proposal: native },
  {
    name: "refund",
    proposal: createProposal({
      chainId: 1,
      safe,
      transaction: {
        ...native.transaction,
        safeTxGas: "19",
        baseGas: "23",
        gasPrice: "29",
        gasToken: peer,
        refundReceiver: owner,
      },
    }),
  },
  { name: "delegatecall", proposal: make("0xdeadbeef", 1) },
  { name: "batch", proposal: make(batch, 1) },
];
const signedFieldTestIds = [
  "review-to",
  "review-value",
  "review-data",
  "review-operation",
  "review-safeTxGas",
  "review-baseGas",
  "review-gasPrice",
  "review-gasToken",
  "review-refundReceiver",
  "review-nonce",
] as const;

async function openDisclosureWithKeyboard(disclosure: Locator, label: string) {
  assert.equal(await disclosure.getAttribute("open"), null, `${label} starts collapsed`);
  const summary = disclosure.locator(":scope > summary");
  await summary.focus();
  await summary.press("Enter");
  assert.equal(await disclosure.getAttribute("open"), "", `${label} opens from the keyboard`);
  assert.equal(
    await summary.evaluate((node) => node === document.activeElement),
    true,
    `${label} keeps focus on its summary`,
  );
}

async function assertOrderedKeyboardReachability(
  page: Page,
  controls: readonly { label: string; locator: Locator }[],
  maximumTabs: number,
) {
  const observed: string[] = [];
  let expected = 0;
  await Array.from({ length: maximumTabs }).reduce<Promise<void>>(async (previous) => {
    await previous;
    if (expected === controls.length) return;
    await page.keyboard.press(forwardTab);
    const active = await page.evaluate(() => {
      const element = document.activeElement;
      return {
        escaped: element === null || element === document.body,
        label:
          element?.getAttribute("data-testid") ??
          element?.getAttribute("aria-label") ??
          element?.textContent?.trim() ??
          null,
      };
    });
    assert.equal(active.escaped, false, "Keyboard traversal does not escape to the document body");
    observed.push(active.label ?? "unlabelled control");
    const matches = await Promise.all(
      controls.map(async ({ locator }) =>
        locator.evaluate((node) => node === node.ownerDocument.activeElement),
      ),
    );
    const matched = matches.flatMap((value, index) => (value ? [index] : []));
    assert.ok(matched.length <= 1, "One required control owns keyboard focus at a time");
    if (matched.length === 1) {
      assert.equal(
        matched[0],
        expected,
        `Required controls do not repeat, reverse or skip: ${JSON.stringify(observed)}`,
      );
      expected += 1;
    }
  }, Promise.resolve());
  assert.equal(
    expected,
    controls.length,
    `All required controls are keyboard reachable within ${maximumTabs} tabs: ${JSON.stringify(observed)}`,
  );
  return observed;
}

async function serve(dist: string) {
  const server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const path = resolve(dist, pathname === "/" ? "index.html" : `.${pathname}`);
      if (relative(dist, path).startsWith("..")) {
        response.writeHead(404).end();
        return;
      }
      const mime: Record<string, string> = {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      };
      response.setHeader("Content-Type", mime[extname(path)] ?? "application/octet-stream");
      response.setHeader("Cache-Control", "no-store");
      response.end(await readFile(path));
    } catch {
      response.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Static preview unavailable");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((done, failed) =>
        server.close((error) => (error ? failed(error) : done())),
      ),
  };
}

async function importFile(page: Page, proposal: SafeProposal, name: string) {
  if (await page.getByTestId("transaction-review").isVisible())
    await page.getByTestId("edit-transaction").click();
  await page.getByTestId("proposal-file").setInputFiles({
    name: `${name}.json`,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(proposal)),
  });
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
}

async function inspect(
  browser: Browser,
  dist: string,
  mode: "candidate" | "baseline",
  output: string,
) {
  const preview = await serve(dist);
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors: string[] = [];
    const calls: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.addInitScript(
      ({ safeAddress, ownerAddress }) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({
            schemaVersion: "safu.saved-safes.v1",
            safes: [{ chainId: 1, safe: safeAddress, name: "Treasury" }],
          }),
        );
        const methods: string[] = [];
        Reflect.set(window, "__reviewWalletMethods", methods);
        Reflect.set(window, "ethereum", {
          async request({ method }: { method: string }) {
            methods.push(method);
            if (method === "eth_accounts" || method === "eth_requestAccounts")
              return [ownerAddress];
            if (method === "eth_chainId") return "0x1";
            throw new Error(`Unexpected wallet action: ${method}`);
          },
        });
      },
      { safeAddress: safe, ownerAddress: owner },
    );
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      calls.push(path);
      let json: unknown;
      if (path === "/api/chains")
        json = {
          chains: [
            {
              chainId: 1,
              name: "Ethereum",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        };
      else if (path === "/api/safe") json = state;
      else if (path === "/api/balance")
        json = { chainId: 1, safe, blockNumber: "100", balance: "1000000000000000000" };
      else if (path === "/api/token-discovery")
        json = {
          chainId: 1,
          safe,
          source: "alchemy-token-api",
          retrievedAt: "2026-10-16T00:00:00Z",
          candidates: [],
          nextPageKey: null,
          examined: 0,
          skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
          labelsIncomplete: false,
        };
      else if (path === "/api/safe-import") {
        const url = new URL(route.request().url());
        json = {
          schemaVersion: "safu.safe-import.v1",
          chainId: 1,
          safe,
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
        };
      } else if (path === "/api/proposal/inspect") {
        const proposal = parseProposal(JSON.parse(route.request().postData() ?? "null"));
        json = { ...state, contractHash: proposal.safeTxHash, nonceMatches: true };
      } else throw new Error(`Unexpected API action: ${path}`);
      await route.fulfill({ json });
    });
    console.log(`Loading ${mode} review fixture`);
    await page.goto(preview.url);
    await page.getByTestId("saved-safe-card").click();
    await page.getByTestId("account-overview").waitFor();
    if (mode === "candidate") {
      await page
        .locator('[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]')
        .getByText("Asset sources", { exact: true })
        .waitFor();
      await openActivityCategory(page, "history");
      await page
        .getByTestId("safe-activity-history")
        .getByText("This network has no supported Safe index for transaction import.", {
          exact: true,
        })
        .waitFor();
      await openAccountSection(page, "overview");
      assert.equal(calls.filter((path) => path === "/api/token-discovery").length, 1);
      assert.equal(calls.filter((path) => path === "/api/safe-import").length, 2);
    }
    const initialAutomaticCalls = calls.length;
    if (mode === "baseline") await page.getByText("Advanced actions", { exact: true }).click();
    if (mode === "baseline") await page.getByTestId("import-proposal-action").click();
    else await openTransactionAction(page, "import-proposal-action");
    const measurements: unknown[] = [];
    const hashKeyboard: unknown[] = [];
    const reviewScenarios =
      mode === "candidate"
        ? scenarios.flatMap((scenario) =>
            scenario.name === "batch"
              ? [{ name: "nested-batch", proposal: nestedBatch }, scenario]
              : [scenario],
          )
        : scenarios;
    await reviewScenarios.reduce<Promise<void>>(async (previous, scenario) => {
      await previous;
      console.log(`Reviewing ${mode}/${scenario.name}`);
      await importFile(page, scenario.proposal, scenario.name);
      await page
        .getByTestId("proposal-hash")
        .filter({ hasText: scenario.proposal.safeTxHash })
        .waitFor();
      const connect = page
        .locator("[data-testid=owner-approval], .approval-sidebar")
        .getByRole("button", { name: "Connect wallet", exact: true });
      if (await connect.isVisible()) {
        await connect.click();
        const chooser = page.getByTestId("wallet-chooser");
        if (mode === "candidate") await chooser.waitFor();
        if (await chooser.isVisible())
          await chooser
            .getByTestId("wallet-option")
            .filter({ hasText: "Legacy browser wallet" })
            .click();
      }
      await page
        .waitForFunction(
          () =>
            document.querySelector<HTMLButtonElement>("[data-testid=sign-proposal]")?.disabled ===
            false,
        )
        .catch(async (error: unknown) => {
          await writeFile(
            join(output, `${mode}-${scenario.name}-failure.txt`),
            await page.locator("body").innerText(),
          );
          await page.screenshot({
            path: join(output, `${mode}-${scenario.name}-failure.png`),
            fullPage: true,
          });
          throw error;
        });
      if (mode === "candidate") {
        if (scenario.name === "native") {
          const status = page.getByTestId("status-message");
          assert.equal(
            (await status.textContent())?.trim(),
            "Owner wallet connected. Signing will recheck the account state.",
          );
          assert.equal(await status.getAttribute("role"), "status");
          assert.equal(await status.getAttribute("aria-live"), "polite");
          assert.equal(
            await status.evaluate((node) => node.classList.contains("sr-only")),
            true,
            "Routine healthy owner connection stays announced without adding a Review row",
          );
        }
        if (scenario.name === "batch" || scenario.name === "nested-batch") {
          const explanation = page.getByTestId("transaction-explanation");
          const decoding = explanation.locator(":scope > [data-testid=review-decoding-details]");
          const callTree = explanation.locator(":scope > .explanation-calls");
          assert.equal(await decoding.getAttribute("open"), null);
          assert.equal(await callTree.isVisible(), true);
          assert.equal(
            await callTree.evaluate((node) => {
              const details = node.parentElement?.querySelector(
                ":scope > [data-testid=review-decoding-details]",
              );
              return (
                details !== null &&
                details !== undefined &&
                Boolean(node.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING)
              );
            }),
            true,
            "Direct encoded calls precede optional root technical decoding",
          );
          assert.equal(await page.getByTestId("review-delegate-warning").isVisible(), true);
          assert.equal(
            await explanation.locator(":scope > .explanation-evidence").first().innerText(),
            "Matches a Safe MultiSend encoding.",
            "The root lead identifies the encoding without repeating the required implementation warning",
          );
          const rootIssues = explanation.locator(":scope > .explanation-issues");
          const batchConstraints = analyzeTransaction(
            scenario.proposal,
          ).explanation.root.issues.filter(
            (issue) => issue.code === "batch_context" || issue.code === "batch_call_context",
          );
          assert.ok(batchConstraints.some((issue) => issue.code === "batch_context"));
          await batchConstraints.reduce<Promise<void>>(async (completedConstraint, issue) => {
            await completedConstraint;
            const warning = rootIssues
              .getByTestId("explanation-issue")
              .filter({ hasText: issue.message });
            assert.equal(await warning.count(), 1);
            assert.equal(await warning.isVisible(), true);
            assert.equal(
              await warning.evaluate((node) =>
                node.closest("[data-testid=review-decoding-details]"),
              ),
              null,
              "Required batch implementation and operation constraints stay outside optional decoding",
            );
          }, Promise.resolve());
          assert.equal(
            await rootIssues
              .getByTestId("explanation-issue")
              .filter({ hasText: /implementation is unverified/ })
              .count(),
            1,
            "One default-visible root implementation qualification remains",
          );
        }
        if (scenario.name === "nested-batch") {
          const analysis = analyzeTransaction(scenario.proposal);
          assert.deepEqual(
            analysis.explanation.root.children?.map((call) => call.path),
            [[0]],
          );
          const leaves = analysis.intents.actions.filter((action) => action.kind !== "batch");
          assert.deepEqual(
            leaves.map((action) => ({ path: action.path, data: action.data })),
            [
              { path: [0, 0], data: transfer },
              { path: [0, 1], data: incompleteTransfer },
            ],
          );
          assert.equal(analysis.intents.unknownCalls, 1);
          assert.equal(analysis.intents.structuralComplete, false);
          assert.equal(
            analysis.explanation.root.children?.[0]?.children?.[1]?.status,
            "incomplete",
          );
          const explanation = page.getByTestId("transaction-explanation");
          const overview = explanation.locator(":scope > [data-testid=transaction-intents]");
          await overview.waitFor();
          assert.equal(await overview.count(), 1);
          const counts = await overview.locator(":scope > p").first().innerText();
          assert.match(counts, /1 call in encoded order/);
          assert.doesNotMatch(counts, /1 calls/);
          assert.match(counts, /2 encoded actions/);
          assert.match(counts, /1 undecoded/);
          assert.match(counts, /incomplete expansion/);
          assert.equal(await explanation.locator(":scope > .explanation-calls > li").count(), 1);
          const facts = await explanation
            .locator(":scope > .explanation-meaning-grid")
            .boundingBox();
          const optional = await overview.boundingBox();
          assert.ok(
            facts && optional && facts.y + facts.height <= optional.y + 1,
            "Exact target/raw value precede optional batch evidence",
          );
          const before = {
            api: calls.length,
            wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
          };
          const actionOverview = overview.locator(":scope > .intent-action-list");
          await openDisclosureWithKeyboard(actionOverview, "Nested action overview");
          assert.equal(await actionOverview.locator(":scope > ol > li").count(), 2);
          assert.match(
            await actionOverview.innerText(),
            /Encoded child; parent wrapper behavior is unverified/,
          );
          const actionSummary = actionOverview.locator(":scope > summary");
          await actionSummary.press("Enter");
          assert.equal(await actionOverview.getAttribute("open"), null);
          assert.equal(
            await actionSummary.evaluate((node) => node === document.activeElement),
            true,
          );
          const evidence = explanation.locator(":scope > [data-testid=review-decoding-details]");
          await openDisclosureWithKeyboard(evidence, "Root batch decoding details");
          assert.match(
            await evidence.innerText(),
            /Contract identity, execution effects and current authority are unverified/,
          );
          const evidenceSummary = evidence.locator(":scope > summary");
          await evidenceSummary.press("Enter");
          assert.equal(await evidence.getAttribute("open"), null);
          assert.equal(
            await evidenceSummary.evaluate((node) => node === document.activeElement),
            true,
          );
          assert.equal(
            calls.length,
            before.api,
            "Native overview/evidence disclosures make no API request",
          );
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
            before.wallet,
            "Native overview/evidence disclosures make no wallet request",
          );
          assert.equal(
            (await page.getByTestId("proposal-hash").textContent())?.trim(),
            scenario.proposal.safeTxHash,
          );
        }
        const data = page.getByTestId("transaction-data-disclosure");
        assert.equal(await data.getAttribute("open"), null, "Transaction data starts collapsed");
        const proposalExport = page.getByTestId("export-proposal");
        assert.equal(await proposalExport.count(), 1, "Exactly one bare proposal download exists");
        assert.equal(
          await proposalExport.isVisible(),
          true,
          "Closed signed fields do not hide proposal handoff",
        );
        assert.equal(await data.getByTestId("export-proposal").count(), 0);
        assert.equal(
          await page.locator(".review-approvals").getByTestId("export-proposal").count(),
          1,
        );
        assert.ok(
          await proposalExport.evaluate((node) => node.getBoundingClientRect().height >= 44),
          "Quiet proposal handoff retains a 44px target",
        );

        assert.equal(await page.getByTestId("review-data").isVisible(), false);
        assert.equal(await page.getByTestId("proposal-hash").isVisible(), true);
        assert.equal(
          (await page.getByTestId("proposal-hash").textContent())?.trim(),
          scenario.proposal.safeTxHash,
        );
        if (scenario.proposal.transaction.operation === 1) {
          assert.equal(await page.getByTestId("review-delegate-warning").isVisible(), true);
          assert.equal(await page.getByTestId("review-delegate-warning").count(), 1);
          const delegateContext = page
            .getByTestId("transaction-explanation")
            .locator(
              scenario.name === "batch" || scenario.name === "nested-batch"
                ? ":scope > [data-testid=review-decoding-details]"
                : ":scope > [data-testid=contract-abi-lookup]",
            )
            .getByTestId("contract-abi-delegate-context");
          assert.equal(await delegateContext.count(), 1);
          assert.equal(await delegateContext.isVisible(), false);
        }
        if (scenario.name === "refund") {
          assert.equal(await page.getByTestId("review-refund-warning").isVisible(), true);
          const before = {
            api: calls.length,
            wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
          };
          await page.getByRole("button", { name: "Review transaction data", exact: true }).click();
          assert.equal(await page.getByTestId("review-data").isVisible(), true);
          assert.equal(
            await data
              .locator(":scope > summary")
              .evaluate((node) => node === document.activeElement),
            true,
          );
          assert.equal(calls.length, before.api, "Inspecting refund settings makes no API request");
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
            before.wallet,
          );
          await data.locator(":scope > summary").click();
        }
        await [320, 390, 768, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
          await previousWidth;
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate(() => window.scrollTo(0, 0));
          assert.equal(await data.getAttribute("open"), null);
          assert.equal(await page.getByTestId("sign-proposal").isVisible(), true);
          const compact = await page.evaluate(() => {
            const button = document.querySelector("[data-testid=sign-proposal]");
            if (!button) throw new Error("Missing owner action");
            return {
              overflow: document.documentElement.scrollWidth > innerWidth,
              actionTop: button.getBoundingClientRect().top,
              actionBottom: button.getBoundingClientRect().bottom,
              documentHeight: document.documentElement.scrollHeight,
            };
          });
          assert.equal(compact.overflow, false);
          const identityBox = await page.getByTestId("review-account-summary").boundingBox();
          const meaningBox = await page.locator(".review-main").boundingBox();
          const actionsBox = await page.getByTestId("review-actions").boundingBox();
          assert.ok(identityBox && meaningBox && actionsBox, "Review workspace is visible");
          assert.ok(
            identityBox.y + identityBox.height <= meaningBox.y + 1,
            "Account identity precedes the transaction and approvals workspace",
          );
          if (width >= 1050) {
            assert.ok(
              actionsBox.x >= meaningBox.x + meaningBox.width,
              "Approval actions use the right column beside the transaction",
            );
            assert.ok(
              Math.abs(actionsBox.y - meaningBox.y) <= 1,
              "Meaning and approval actions start together",
            );
            assert.ok(
              compact.actionBottom <= 900,
              "Desktop owner approval is reachable in the initial viewport",
            );
          } else {
            assert.ok(
              actionsBox.y >= meaningBox.y + meaningBox.height - 1,
              "Narrow screens keep transaction content before approval actions",
            );
          }
          measurements.push({ mode, scenario: scenario.name, width, stage: "compact", ...compact });
          await page.screenshot({
            path: join(output, `${mode}-${scenario.name}-${width}-compact.png`),
            fullPage: true,
            animations: "disabled",
          });
          if (scenario.name === "refund" && (width === 320 || width === 390)) {
            const before = {
              api: calls.length,
              wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
            };
            await page
              .getByRole("button", { name: "Review transaction data", exact: true })
              .click();
            const focus = await data.locator(":scope > summary").evaluate((summary) => {
              const bounds = summary.getBoundingClientRect();
              const navigation = document.querySelector(".account-navigation");
              const boundary =
                navigation && getComputedStyle(navigation).position === "fixed"
                  ? navigation.getBoundingClientRect().top
                  : innerHeight;
              return {
                focused: summary === document.activeElement,
                top: bounds.top,
                bottom: bounds.bottom,
                boundary,
              };
            });
            await writeFile(
              join(output, `refund-focus-${width}.json`),
              JSON.stringify(focus, null, 2) + "\n",
            );
            await page.screenshot({ path: join(output, `refund-focus-${width}.png`) });
            assert.equal(focus.focused, true);
            assert.ok(
              focus.top >= 0 && focus.bottom <= focus.boundary,
              `Refund data summary is visible above mobile navigation: ${JSON.stringify(focus)}`,
            );
            assert.equal(calls.length, before.api);
            assert.deepEqual(
              await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
              before.wallet,
            );
            measurements.push({
              mode,
              scenario: scenario.name,
              width,
              stage: "refund-focus",
              ...focus,
            });
            await data.locator(":scope > summary").click();
          }
        }, Promise.resolve());
        await revealExactTransactionFields(page);
        await data.locator(":scope > summary").focus();
        await assertOrderedKeyboardReachability(
          page,
          [
            {
              label: "account check after transaction data",
              locator: page.getByRole("button", { name: "Refresh account check", exact: true }),
            },
            {
              label: "proposal export in Approvals",
              locator: page.getByTestId("export-proposal"),
            },
          ],
          16,
        );
        const collectionManage = page.getByTestId("collection-manage");
        const draftOptions = page.getByTestId("draft-preview-options");
        const beforeSecondaryDisclosures = {
          api: calls.length,
          wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
        };
        await openDisclosureWithKeyboard(collectionManage, "Approval management");
        await openDisclosureWithKeyboard(draftOptions, "Draft preview options");
        assert.equal(await page.getByTestId("approval-files").isVisible(), true);
        assert.equal(
          await page.getByRole("button", { name: "Simulate draft", exact: true }).isVisible(),
          true,
        );
        assert.equal(
          calls.length,
          beforeSecondaryDisclosures.api,
          "Opening secondary review controls makes no API request",
        );
        assert.deepEqual(
          await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
          beforeSecondaryDisclosures.wallet,
          "Opening secondary review controls makes no wallet request",
        );
      }
      await Promise.all(
        Object.entries(scenario.proposal.transaction).map(async ([field, value]) => {
          const element = page.getByTestId(`review-${field}`);
          assert.equal(await element.isVisible(), true, `Signed ${field} stays visible`);
          if (field === "data") assert.equal(await element.inputValue(), value);
          else {
            const expected =
              field === "operation"
                ? `${value} · ${value === 0 ? "CALL" : "DELEGATECALL"}`
                : String(value);
            assert.equal(
              (await element.textContent())?.trim(),
              expected,
              `Exact ${field} stays unchanged`,
            );
          }
        }),
      );
      assert.equal(
        await page.getByTestId("review-matched-safe-details").count(),
        0,
        "Imported Review retains its independently visible full proposal account identity",
      );
      assert.equal((await page.locator(".review-safe-address").textContent())?.trim(), safe);
      const safeDisclosure = page.getByTestId("review-safe-address-disclosure");
      if (mode === "candidate") {
        assert.equal(await safeDisclosure.count(), 1);
        assert.equal(
          await safeDisclosure.locator(":scope > summary").getAttribute("aria-label"),
          `Safe address ${safe}`,
        );
      }
      assert.equal(
        await page.getByTestId("sign-proposal").count(),
        1,
        "One owner signing action exists",
      );
      if (scenario.proposal.transaction.operation === 1)
        assert.equal(await page.locator(".delegate-note").isVisible(), true);
      if (scenario.name === "batch") {
        await page.locator("[data-call-path='1'] > summary").click();
        assert.equal(
          await page.locator("[data-call-path='1'] textarea").inputValue(),
          "0xdeadbeef",
        );
      }
      if (mode === "candidate" && scenario.name === "nested-batch") {
        const before = {
          api: calls.length,
          wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
        };
        const wrapper = page.locator('[data-call-path="0"]');
        await openDisclosureWithKeyboard(wrapper, "Only direct nested wrapper");
        const nestedCalls = wrapper.locator(
          ":scope > .explanation-child-body > .explanation-calls",
        );
        await nestedCalls.waitFor({ state: "visible" });
        assert.equal(await nestedCalls.locator(":scope > li").count(), 2);
        const malformed = page.locator('[data-call-path="0.1"]');
        await openDisclosureWithKeyboard(malformed, "Incomplete nested leaf");
        const raw = malformed.locator(":scope > .explanation-child-body > .explanation-raw");
        await raw.waitFor({ state: "visible" });
        await openDisclosureWithKeyboard(raw, "Exact incomplete leaf calldata");
        assert.equal(await raw.getByTestId("explanation-raw").inputValue(), incompleteTransfer);
        const leaf = analyzeTransaction(scenario.proposal).explanation.root.children?.[0]
          ?.children?.[1];
        assert.ok(leaf && leaf.status === "incomplete" && leaf.issues.length > 0);
        const malformedText = await malformed.innerText();
        for (const issue of leaf.issues)
          assert.ok(
            malformedText.includes(issue.message),
            "Every incomplete-leaf qualification remains rendered",
          );
        assert.equal(calls.length, before.api, "Expanding nested raw fields makes no API request");
        assert.deepEqual(
          await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
          before.wallet,
          "Expanding nested raw fields makes no wallet request",
        );
      }
      await [320, 390, 768, 1280].reduce<Promise<void>>(async (last, width) => {
        await last;
        await page.setViewportSize({ width, height: 900 });
        if (mode === "candidate") assert.equal(await safeDisclosure.isVisible(), width <= 600);
        if (mode === "candidate" && width <= 600) {
          const before = {
            api: calls.length,
            wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
          };
          const summary = safeDisclosure.locator(":scope > summary");
          await summary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await safeDisclosure.getAttribute("open"), "");
          assert.equal(
            (await page.getByTestId("review-safe-address-exact").textContent())?.trim(),
            safe,
          );
          assert.equal(
            calls.length,
            before.api,
            "Revealing the Safe identity makes no API request",
          );
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
            before.wallet,
          );
          await page.keyboard.press("Enter");
          assert.equal(await safeDisclosure.getAttribute("open"), null);
          assert.equal(
            await summary.evaluate((node) => node === document.activeElement),
            true,
            "Closing the Safe identity keeps focus on its disclosure",
          );
          if (width === 320) {
            const longLabelLayout = await page
              .locator("#review-account-heading")
              .evaluate((heading, label) => {
                const original = heading.textContent;
                heading.textContent = label;
                const identity = heading.closest<HTMLElement>(
                  "[data-testid=review-account-summary]",
                );
                if (!identity) throw new Error("Review account context is missing");
                const result = {
                  documentOverflow: document.documentElement.scrollWidth > innerWidth,
                  labelOverflow: heading.scrollWidth > heading.clientWidth + 1,
                  labelRight: heading.getBoundingClientRect().right,
                  identityRight: identity.getBoundingClientRect().right,
                };
                heading.textContent = original;
                return result;
              }, "TreasuryOperationsGovernanceAndReservesAccountWorldwide12345");
            assert.equal(longLabelLayout.documentOverflow, false);
            assert.equal(longLabelLayout.labelOverflow, false);
            assert.ok(
              longLabelLayout.labelRight <= longLabelLayout.identityRight + 1,
              "The maximum saved-account label remains inside the mobile proposal context",
            );
          }
        }
        let keyboard: (string | null)[] = [];
        if (mode === "candidate")
          await assertTextFieldSelection(
            page,
            page.getByTestId("review-data"),
            page.getByTestId("review-refundReceiver").locator("code"),
            scenario.proposal.transaction.data,
          );
        else await page.getByTestId("review-data").focus();
        if (mode === "candidate") {
          const collectionManage = page.getByTestId("collection-manage");
          const draftOptions = page.getByTestId("draft-preview-options");
          keyboard = await assertOrderedKeyboardReachability(
            page,
            [
              {
                label: "account check",
                locator: page.getByRole("button", { name: "Refresh account check", exact: true }),
              },
              { label: "owner signing", locator: page.getByTestId("sign-proposal") },
              {
                label: "approval management disclosure",
                locator: collectionManage.locator(":scope > summary"),
              },
              { label: "approval file input", locator: page.getByTestId("approval-files") },
              {
                label: "owner roster disclosure",
                locator: page.getByTestId("owner-checklist").locator(":scope > summary"),
              },
              { label: "proposal export", locator: page.getByTestId("export-proposal") },
              {
                label: "execution disclosure",
                locator: page.getByTestId("execution-details-summary"),
              },
              {
                label: "draft preview disclosure",
                locator: draftOptions.locator(":scope > summary"),
              },
              {
                label: "draft simulation",
                locator: page.getByRole("button", { name: "Simulate draft", exact: true }),
              },
            ],
            16,
          );
        } else {
          await Array.from({ length: 4 }).reduce<Promise<void>>(async (step) => {
            await step;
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
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        );
        const geometry = await page.evaluate((fieldIds) => {
          const button = document.querySelector<HTMLElement>("[data-testid=sign-proposal]");
          const collection = document.querySelector<HTMLElement>(".approval-collection");
          const execution = document.querySelector<HTMLElement>("[data-testid=execution-actions]");
          const hash = document.querySelector<HTMLElement>("[data-testid=proposal-hash]");
          const fields: HTMLElement[] = [];
          for (const fieldId of fieldIds) {
            const matches = document.querySelectorAll<HTMLElement>(`[data-testid="${fieldId}"]`);
            if (matches.length !== 1)
              throw new Error(
                `Expected one exact signed field ${fieldId}; found ${matches.length}`,
              );
            const field = matches.item(0);
            if (!field) throw new Error(`Exact signed field ${fieldId} is unavailable`);
            fields.push(field);
          }
          const address = document.querySelector<HTMLElement>(".review-safe-address");
          if (!button || !collection || !execution || !hash || !address)
            throw new Error("Review sections missing");
          return {
            viewport: innerWidth,
            content: document.documentElement.scrollWidth,
            buttonTop: button.getBoundingClientRect().top + scrollY,
            documentHeight: document.documentElement.scrollHeight,
            fieldsBeforeAction: fields.every((field) =>
              Boolean(field.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
            ),
            addressBeforeAction: Boolean(
              address.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
            hashBeforeAction: Boolean(
              hash.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
            actionBeforeCollection: Boolean(
              button.compareDocumentPosition(collection) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
            collectionBeforeExecution: Boolean(
              collection.compareDocumentPosition(execution) & Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          };
        }, signedFieldTestIds);
        assert.equal(
          geometry.content <= geometry.viewport,
          true,
          `${mode}/${scenario.name}/${width}: no overflow`,
        );
        assert.equal(geometry.fieldsBeforeAction, true);
        assert.equal(geometry.addressBeforeAction, true);
        assert.equal(geometry.hashBeforeAction, true);
        assert.equal(geometry.collectionBeforeExecution, true);
        if (mode === "candidate") {
          assert.equal(
            geometry.actionBeforeCollection,
            true,
            "Owner action precedes peer collection and execution in actual DOM",
          );
          const roster = page.getByTestId("owner-checklist");
          assert.equal(await roster.getAttribute("open"), null);
          const rosterSummary = roster.locator(":scope > summary");
          await rosterSummary.focus();
          await page.keyboard.press("Enter");
          await page.keyboard.press(forwardTab);
          assert.equal(
            await roster
              .getByRole("list", { name: "Current owners and approvals collected here" })
              .evaluate((node) => node === document.activeElement),
            true,
            "The disclosed current-owner checklist remains keyboard reachable",
          );
          await rosterSummary.focus();
          await page.keyboard.press("Enter");
          assert.equal(await roster.getAttribute("open"), null);
        }
        measurements.push({ mode, scenario: scenario.name, width, keyboard, ...geometry });
        await page.screenshot({
          path: join(output, `${mode}-${scenario.name}-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }, Promise.resolve());
      if (mode === "candidate" && scenario.proposal.transaction.operation === 1) {
        // Keep the original screenshots/geometry/focus sequence intact; check this after captures.
        const options = page
          .getByTestId("transaction-explanation")
          .locator(
            scenario.name === "batch" || scenario.name === "nested-batch"
              ? ":scope > [data-testid=review-decoding-details]"
              : ":scope > [data-testid=contract-abi-lookup] > [data-testid=abi-decode-options]",
          );
        const delegateContext = options.getByTestId("contract-abi-delegate-context");
        const requestsBefore = calls.length;
        const methodsBefore = await page.evaluate(() =>
          Reflect.get(window, "__reviewWalletMethods"),
        );
        const viewport = page.viewportSize();
        assert.notEqual(viewport, null);
        await page.setViewportSize({ width: 320, height: 900 });
        await openDisclosureWithKeyboard(
          options,
          scenario.name === "batch" || scenario.name === "nested-batch"
            ? "Decoding details"
            : "ABI decode options",
        );
        assert.equal(await delegateContext.isVisible(), true);
        assert.equal(page.viewportSize()?.width, 320);
        await page.screenshot({
          path: join(output, `candidate-${scenario.name}-abi-context-320.png`),
          fullPage: true,
          animations: "disabled",
        });
        assert.match(
          await delegateContext.innerText(),
          /A target ABI does not resolve that context/,
        );
        await options.locator(":scope > summary").press("Enter");
        assert.equal(await delegateContext.isVisible(), false);
        assert.equal(await page.getByTestId("review-delegate-warning").isVisible(), true);
        assert.ok(viewport);
        await page.setViewportSize(viewport);
        assert.equal(calls.length, requestsBefore, "Opening ABI context makes no API request");
        assert.deepEqual(
          await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
          methodsBefore,
          "Opening ABI context makes no wallet request",
        );
      }
      if (mode === "candidate") {
        // Preserve all existing screenshot/geometry/focus sequences above.
        const data = page.getByTestId("transaction-data-disclosure");
        const summary = data.locator(":scope > summary");
        const hash = page.getByTestId("proposal-hash");
        assert.equal(await hash.count(), 1, "One current proposal owns the exact hash");
        assert.equal(await data.getAttribute("open"), "");
        await summary.press("Enter");
        assert.equal(await data.getAttribute("open"), null);
        const viewport = page.viewportSize();
        assert.ok(viewport);
        await [320, 390, 768, 1280].reduce<Promise<void>>(async (completedHashWidth, width) => {
          await completedHashWidth;
          await page.setViewportSize({ width, height: 900 });
          const before = {
            api: calls.length,
            wallet: await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
            state: await page.evaluate(() =>
              JSON.stringify({
                route: location.href,
                local: Object.entries(localStorage).sort(),
                session: Object.entries(sessionStorage).sort(),
              }),
            ),
          };
          await summary.focus();
          await page.keyboard.press(backwardTab);
          const selected = await hash.evaluate((node) => {
            const style = getComputedStyle(node);
            return {
              focused: node === document.activeElement,
              focusVisible: node.matches(":focus-visible"),
              value: node.textContent,
              selection: node.ownerDocument.getSelection()?.toString(),
              outline: style.outlineWidth,
              offset: style.outlineOffset,
            };
          });
          assert.equal(selected.focused, true, "Native Shift+Tab reaches the exact hash");
          assert.equal(selected.focusVisible, true);
          assert.equal(selected.value, scenario.proposal.safeTxHash);
          assert.equal(selected.selection, scenario.proposal.safeTxHash);
          assert.equal(selected.outline, "2px");
          assert.equal(selected.offset, "2px");
          assert.equal(await data.getAttribute("open"), null);
          await page.keyboard.press(forwardTab);
          assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
          await page.keyboard.press("Enter");
          assert.equal(await data.getAttribute("open"), "");
          assert.equal(
            await page.getByTestId("review-data").inputValue(),
            scenario.proposal.transaction.data,
          );
          assert.equal((await hash.textContent())?.trim(), scenario.proposal.safeTxHash);
          await page.keyboard.press("Enter");
          assert.equal(await data.getAttribute("open"), null);
          assert.equal(await summary.evaluate((node) => node === document.activeElement), true);
          assert.equal(calls.length, before.api, "Exact hash selection adds no API request");
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "__reviewWalletMethods")),
            before.wallet,
            "Exact hash selection adds no wallet action",
          );
          assert.equal(
            await page.evaluate(() =>
              JSON.stringify({
                route: location.href,
                local: Object.entries(localStorage).sort(),
                session: Object.entries(sessionStorage).sort(),
              }),
            ),
            before.state,
            "Exact hash selection preserves route and browser storage",
          );
          hashKeyboard.push({ scenario: scenario.name, width, ...selected });
        }, Promise.resolve());
        await summary.press("Enter");
        assert.equal(
          await data.getAttribute("open"),
          "",
          "Restore the existing final details state",
        );
        await page.setViewportSize(viewport);
      }
    }, Promise.resolve());
    const methods: unknown = await page.evaluate(() =>
      Reflect.get(window, "__reviewWalletMethods"),
    );
    assert.ok(Array.isArray(methods));
    assert.equal(
      methods.some(
        (method: unknown) => typeof method === "string" && /sign|send|switch/i.test(method),
      ),
      false,
      "Layout/file import never signs, submits or switches chains",
    );
    assert.equal(
      calls
        .slice(initialAutomaticCalls)
        .some((path) => /simulate|function-signatures|discovery|execution|safe-import/.test(path)),
      false,
      "Review adds no background reads or effects after the named initial asset/import checks",
    );
    assert.deepEqual(errors, []);
    if (mode === "candidate") {
      assert.equal(
        hashKeyboard.length,
        20,
        "Five existing proposals at four widths earn hash keyboard evidence",
      );
      await writeFile(
        join(output, "exact-hash-keyboard.json"),
        JSON.stringify(
          {
            engine: browser.browserType().name(),
            nativeForwardTab: forwardTab,
            nativeBackwardTab: backwardTab,
            observations: hashKeyboard,
          },
          null,
          2,
        ) + "\n",
      );
    }
    return measurements;
  } finally {
    await context.close();
    await preview.close();
  }
}

const engine = process.env.SAFU_REVIEW_BROWSER ?? "chromium";
if (engine !== "chromium" && engine !== "webkit")
  throw new Error("SAFU_REVIEW_BROWSER must be chromium or webkit");
// Match quorum/activity native traversal: macOS WebKit uses Option-Tab for all controls.
const forwardTab = engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
const backwardTab =
  engine === "webkit" && process.platform === "darwin" ? "Alt+Shift+Tab" : "Shift+Tab";
const output = process.env.SAFU_REVIEW_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(projectRoot, output).startsWith(".."))
  throw new Error("Set SAFU_REVIEW_SCREENSHOTS to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const browser = await (engine === "webkit" ? webkit : chromium).launch({ headless: true });
try {
  const candidate = await inspect(browser, join(appRoot, "dist"), "candidate", output);
  await writeFile(
    join(output, "nested-batch-variant.json"),
    JSON.stringify(
      {
        originalMeasurements: 34,
        originalPNGs: 36,
        addedScenario: "nested-batch",
        addedMeasurements: 8,
        addedPNGs: 9,
        totalCandidateMeasurements: candidate.length,
        plannedCandidatePNGs: 45,
        scope: "One direct wrapper/two leaves, one incomplete; original34+2 retained separately",
      },
      null,
      2,
    ) + "\n",
  );
  const baselineDist = process.env.SAFU_REVIEW_BASELINE_DIST;
  if (baselineDist && !isAbsolute(baselineDist))
    throw new Error("SAFU_REVIEW_BASELINE_DIST must be absolute");
  const baseline = baselineDist ? await inspect(browser, baselineDist, "baseline", output) : [];
  await writeFile(
    join(output, "geometry.json"),
    JSON.stringify({ candidate, baseline }, null, 2) + "\n",
  );
  console.log(
    `Review layout browser checks passed: ${candidate.length} native/refund/delegatecall/batch measurements, ten explicit signed-field identities and fullSafe/hash preserved, one signing action before collection/execution, bounded ordered keyboard reachability, nooverflow, no unintended wallet or background calls. Baseline cases: ${baseline.length}.`,
  );
} finally {
  await browser.close();
}
