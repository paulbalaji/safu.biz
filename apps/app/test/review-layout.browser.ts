import {
  openAccountSection,
  openActivityCategory,
  openTransactionAction,
} from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute, join, relative, resolve, extname } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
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
          retrievedAt: "2026-10-16T00:00:00Z",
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
        .getByTestId("token-discovery-status")
        .filter({ hasText: "0 assets from 0 indexed records." })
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
    await scenarios.reduce<Promise<void>>(async (previous, scenario) => {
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
      assert.equal((await page.locator(".review-safe-address").textContent())?.trim(), safe);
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
      await [320, 390, 768, 1280].reduce<Promise<void>>(async (last, width) => {
        await last;
        await page.setViewportSize({ width, height: 900 });
        const keyboard: (string | null)[] = [];
        await page.getByTestId("review-data").focus();
        await Array.from({ length: mode === "candidate" ? 6 : 4 }).reduce<Promise<void>>(
          async (step) => {
            await step;
            await page.keyboard.press("Tab");
            keyboard.push(
              await page.evaluate(
                () =>
                  document.activeElement?.getAttribute("data-testid") ??
                  document.activeElement?.getAttribute("aria-label") ??
                  document.activeElement?.textContent?.trim() ??
                  null,
              ),
            );
          },
          Promise.resolve(),
        );
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.evaluate(
          () =>
            new Promise<void>((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done())),
            ),
        );
        const geometry = await page.evaluate(() => {
          const button = document.querySelector<HTMLElement>("[data-testid=sign-proposal]");
          const collection = document.querySelector<HTMLElement>(".approval-collection");
          const execution = document.querySelector<HTMLElement>("[data-testid=execution-actions]");
          const hash = document.querySelector<HTMLElement>("[data-testid=proposal-hash]");
          const fields = [
            ...document.querySelectorAll<HTMLElement>(
              ".signed-fields [data-testid], [data-testid=review-data]",
            ),
          ];
          const address = document.querySelector<HTMLElement>(".review-safe-address");
          if (!button || !collection || !execution || !hash || !address)
            throw new Error("Review sections missing");
          return {
            viewport: innerWidth,
            content: document.documentElement.scrollWidth,
            buttonTop: button.getBoundingClientRect().top + scrollY,
            documentHeight: document.documentElement.scrollHeight,
            fieldsBeforeAction:
              fields.length === 10 &&
              fields.every((field) =>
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
        });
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
          assert.deepEqual(
            keyboard,
            [
              "export-proposal",
              "Refresh account check",
              "sign-proposal",
              "Current owners (2)",
              "Current owners and approvals collected here",
              "approval-files",
            ],
            "Tab order follows review, owner action, then collection",
          );
        }
        measurements.push({ mode, scenario: scenario.name, width, keyboard, ...geometry });
        await page.screenshot({
          path: join(output, `${mode}-${scenario.name}-${width}.png`),
          fullPage: true,
          animations: "disabled",
        });
      }, Promise.resolve());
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
    return measurements;
  } finally {
    await context.close();
    await preview.close();
  }
}

const output = process.env.SAFU_REVIEW_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(projectRoot, output).startsWith(".."))
  throw new Error("Set SAFU_REVIEW_SCREENSHOTS to an absolute scratch directory outside the repo");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const candidate = await inspect(browser, join(appRoot, "dist"), "candidate", output);
  const baselineDist = process.env.SAFU_REVIEW_BASELINE_DIST;
  if (baselineDist && !isAbsolute(baselineDist))
    throw new Error("SAFU_REVIEW_BASELINE_DIST must be absolute");
  const baseline = baselineDist ? await inspect(browser, baselineDist, "baseline", output) : [];
  await writeFile(
    join(output, "geometry.json"),
    JSON.stringify({ candidate, baseline }, null, 2) + "\n",
  );
  console.log(
    `Review layout browser checks passed: ${candidate.length} native/refund/delegatecall/batch cases, all10fields and fullSafe/hash preserved, one signing action before collection/execution, keyboard order, nooverflow, no unintended wallet or background calls. Baseline cases: ${baseline.length}.`,
  );
} finally {
  await browser.close();
}
