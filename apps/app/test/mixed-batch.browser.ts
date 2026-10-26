import { revealExactTransactionFields, openTransactionAction } from "./account-ui-fixture.js";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
  settleAutomaticAccountReads,
} from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  chromium,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
  type Locator,
} from "playwright";
import { createProposal, parseProposal, normalizeContractAbi, type SafeProposal } from "@safu/core";
import { NATIVE_BATCH_HELPER } from "@safu/core/native-batch";
import { getAddress, numberToHex, zeroAddress, encodeFunctionData, parseAbi, type Hex } from "viem";

// Actual bundle and native browser, controlled same-origin state/helper evidence.
// No provider truth, wallet acceptance, EVM inclusion, asset effect or finality proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_MIXED_BATCH_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_MIXED_BATCH_SCREENSHOTS;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error(
    "Set SAFU_MIXED_BATCH_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const reportDirectory = output;
await mkdir(reportDirectory, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const target = "0x3333333333333333333333333333333333333333";
const recipient = "0x4444444444444444444444444444444444444444";
const blockHash = numberToHex(123, { size: 32 });
const word = (input: number | bigint) => BigInt(input).toString(16).padStart(64, "0");
const tokenData = encodeFunctionData({
  abi: parseAbi(["function transfer(address,uint256)"]),
  functionName: "transfer",
  args: [recipient, 1000001n],
});
const scalarData = encodeFunctionData({
  abi: parseAbi(["function setValue(uint256)"]),
  functionName: "setValue",
  args: [9n],
});
const actions = [
  { to: recipient, value: "1", data: "0x" },
  { to: target, value: "0", data: tokenData },
  { to: target, value: "0", data: scalarData },
  { to: recipient, value: "0", data: "0xdeadbeef" },
  { to: recipient, value: "1", data: "0x" },
  { to: target, value: "0", data: tokenData },
  { to: target, value: "0", data: scalarData },
  { to: recipient, value: "0", data: "0xdeadbeef" },
];
function manualProposal(rows = actions) {
  const packed = rows
    .map(
      (row) =>
        `00${row.to.slice(2).toLowerCase()}${word(BigInt(row.value))}${word((row.data.length - 2) / 2)}${row.data.slice(2)}`,
    )
    .join("");
  const data: Hex = `0x8d80ff0a${word(32)}${word(packed.length / 2)}${packed.padEnd(Math.ceil(packed.length / 64) * 64, "0")}`;
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: NATIVE_BATCH_HELPER.address,
      value: "0",
      data,
      operation: 1,
      nonce: "7",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
const originalFile = JSON.stringify(
  {
    version: "1.0",
    chainId: "31337",
    createdAt: 123,
    meta: { name: "<img src=x onerror=alert(1)>", createdFromSafeAddress: safe },
    transactions: actions.map((action, index) =>
      index === 2
        ? {
            ...action,
            data: null,
            contractMethod: {
              name: "setValue",
              payable: false,
              inputs: [{ name: "n", type: "uint256" }],
            },
            contractInputsValues: { n: "9" },
          }
        : action,
    ),
  },
  null,
  2,
);
const owners = [getAddress(numberToHex(1, { size: 20 })), getAddress(numberToHex(2, { size: 20 }))];
const errors: string[] = [],
  external: string[] = [],
  wallet: unknown[] = [];
const ledger: { scenario: string; path: string }[] = [];
const inspected: SafeProposal[] = [];
const measurements: unknown[] = [];
type Mode = "good" | "refusal" | "held-good" | "held-refusal";
interface Fixture {
  context: BrowserContext;
  page: Page;
  setMode(mode: Mode): void;
  entered: Promise<void>;
  release(): void;
  hold(path: string): { entered: Promise<void>; release(): void };
}
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
    assert.equal(relative(dist, file).startsWith(".."), false);
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    const body = await readFile(file);
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
let browser: Browser;
async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
function deferred() {
  let resolvePromise: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    resolvePromise = done;
  });
  return {
    promise,
    resolve() {
      assert.ok(resolvePromise);
      resolvePromise();
    },
  };
}
async function start(name: string, width: number): Promise<Fixture> {
  const context = await browser.newContext({ viewport: { width, height: 844 } });
  await context.exposeFunction("unexpectedBatchWallet", (input: unknown) => {
    wallet.push(input);
    throw new Error("Batch feedback must not query a wallet");
  });
  await context.addInitScript(
    (input) => {
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes: input.safes }),
      );
      localStorage.setItem(
        "safu.contacts.v1",
        JSON.stringify({
          schemaVersion: "safu.contacts.v1",
          contacts: [{ chainId: 31337, address: input.recipient, name: "Batch recipient" }],
        }),
      );
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(value: unknown) {
          const bridge: unknown = Reflect.get(window, "unexpectedBatchWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge(value);
        },
      });
    },
    {
      safes: [
        { chainId: 31337, safe, name: "Treasury" },
        { chainId: 31337, safe: other, name: "Operations" },
      ],
      recipient,
    },
  );
  let mode: Mode = "good";
  const holds = new Map<
    string,
    { entered: ReturnType<typeof deferred>; released: ReturnType<typeof deferred> }
  >();
  const entered = deferred(),
    held = deferred();
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.ok(
      ledger.filter((entry) => entry.scenario === name).length < 32,
      "Finite per-case API budget",
    );
    ledger.push({ scenario: name, path: url.pathname });
    const hold = holds.get(url.pathname);
    if (hold) {
      holds.delete(url.pathname);
      hold.entered.resolve();
      await hold.released.promise;
    }
    if (url.pathname === "/api/token") {
      assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId", "token"]);
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("address"), safe);
      assert.ok([target, recipient].includes(url.searchParams.get("token") ?? ""));
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          token: url.searchParams.get("token"),
          blockNumber: "123",
          blockHash,
          balance: "9999999",
          decimals: 6,
          symbol: "USD<untrusted>",
        },
      });
    }
    if (url.pathname === "/api/contract-abi") {
      assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId"]);
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("address"), target);
      return route.fulfill({
        json: {
          ...normalizeContractAbi([
            {
              type: "function",
              name: "setValue",
              inputs: [{ name: "n", type: "uint256" }],
              outputs: [],
              stateMutability: "nonpayable",
            },
          ]),
          schemaVersion: "safu.contract-abi.v1",
          chainId: 31337,
          address: target,
          blockNumber: "123",
          blockHash,
          runtimeCodeHash: numberToHex(1, { size: 32 }),
          source: {
            provider: "sourcify",
            matchId: "1",
            runtimeMatch: "exact_match",
            retrievedAt: "2026-10-17T00:00:00Z",
            verifiedAt: "2025-01-01T00:00:00Z",
          },
        },
      });
    }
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
    const state = {
      chainId: 31337,
      safe: url.searchParams.get("address") ?? safe,
      blockNumber: "123",
      version: "1.5.0",
      nonce: "7",
      owners,
      threshold: 2,
    };
    if (url.pathname === "/api/safe") return route.fulfill({ json: state });
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId: state.chainId,
          safe: state.safe,
          blockNumber: state.blockNumber,
          balance: "1000000000000000000",
        },
      });
    if (url.pathname === "/api/proposal/inspect") {
      const input = parseProposal(route.request().postDataJSON());
      inspected.push(input);
      const responseMode = mode;
      if (responseMode.startsWith("held")) {
        entered.resolve();
        await held.promise;
      }
      if (responseMode.endsWith("refusal"))
        return route.fulfill({
          status: 422,
          json: {
            error: {
              code: "unsupported_batch_runtime",
              message:
                "The required native batch helper runtime could not be verified at this snapshot",
            },
          },
        });
      return route.fulfill({
        json: {
          ...state,
          safe: input.safe,
          contractHash: input.safeTxHash,
          nonceMatches: true,
          ...(input.transaction.operation === 1
            ? {
                nativeBatchRuntime: {
                  chainId: 31337,
                  address: NATIVE_BATCH_HELPER.address,
                  codeHash: NATIVE_BATCH_HELPER.codeHash,
                  blockNumber: "123",
                  blockHash,
                },
              }
            : {}),
        },
      });
    }
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    if (url.pathname === "/api/safe-import")
      return route.fulfill({ json: unsupportedSafeImportFixture(url) });
    errors.push(`Unexpected API ${url.pathname}`);
    return route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "Unexpected fixture request" } },
    });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin);
  await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
  await page.getByTestId("account-overview").waitFor();
  await settleAutomaticAccountReads(page);
  await frames(page);
  return {
    context,
    page,
    setMode(next) {
      mode = next;
    },
    entered: entered.promise,
    release: held.resolve,
    hold(path) {
      const entry = { entered: deferred(), released: deferred() };
      holds.set(path, entry);
      return { entered: entry.entered.promise, release: entry.released.resolve };
    },
  };
}
async function importFile(page: Page, text: string, name = "builder.json") {
  const tools = page.getByTestId("safe-builder-import-tools");
  if ((await tools.getAttribute("open")) === null) {
    await tools.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
  }
  const firstId = await page
    .getByTestId("native-payment-row")
    .first()
    .getAttribute("data-payment-id");
  await page
    .getByTestId("batch-builder-file")
    .setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
  if (name === "builder.json")
    await page.waitForFunction(
      (previous) =>
        document
          .querySelector("[data-testid=native-payment-row]")
          ?.getAttribute("data-payment-id") !== previous,
      firstId,
    );
}
async function readRows(page: Page) {
  return page.getByTestId("native-payment-row").evaluateAll((elements) =>
    elements.map((element) => ({
      id: element.getAttribute("data-payment-id"),
      kind: element.getAttribute("data-action-kind"),
      recipient: element.querySelector<HTMLInputElement>("[data-testid=native-payment-recipient]")
        ?.value,
      amount: element.querySelector<HTMLInputElement>("[data-testid=native-payment-amount]")?.value,
      summary: element.querySelector(".batch-row-summary")?.textContent,
    })),
  );
}
async function exactReview(page: Page, proposal: SafeProposal) {
  await page.getByTestId("transaction-review").waitFor();
  await revealExactTransactionFields(page);
  await Promise.all(
    Object.entries(proposal.transaction).map(async ([field, value]) => {
      const node = page.getByTestId(`review-${field}`);
      assert.equal(
        field === "data" ? await node.inputValue() : (await node.textContent())?.trim(),
        field === "operation" ? "1 · DELEGATECALL" : String(value),
      );
    }),
  );
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
  assert.deepEqual(inspected.at(-1), proposal);
  assert.equal(await page.getByTestId("native-batch-proof").count(), 1);
  assert.equal(await page.getByTestId("native-batch-review").count(), 1);
  assert.equal(
    await page.getByTestId("transaction-intents").count(),
    0,
    "No duplicate batch summary",
  );
  assert.equal(
    await page.locator(".transaction-explanation").count(),
    0,
    "No duplicate explanation group",
  );
  assert.match(
    await page.getByTestId("native-batch-review").innerText(),
    /neither behavior nor approval authority/,
  );
}
async function noOverflow(page: Page, name: string) {
  await frames(page);
  const size = await page.evaluate(() => ({
    width: innerWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  assert.ok(size.scroll <= size.width, `${name}: ${JSON.stringify(size)}`);
  await page.screenshot({ path: resolve(reportDirectory, `${name}.png`), fullPage: true });
}
async function borderFeedback(page: Page, control: Locator, stage: string, raw = false) {
  const measure = () =>
    control.evaluate((node) => {
      const style = getComputedStyle(node),
        box = node.getBoundingClientRect();
      const parent = node.parentElement;
      const provenancePanel = parent?.classList.contains("safe-builder-source")
        ? parent.closest(".review-main")
        : null;
      const provenancePanelBox = provenancePanel?.getBoundingClientRect();
      const provenancePanelStyle = provenancePanel ? getComputedStyle(provenancePanel) : null;
      return {
        x: box.x,
        top: box.top - (parent?.getBoundingClientRect().top ?? 0),
        width: box.width,
        height: box.height,
        radius: style.borderRadius,
        background: style.backgroundColor,
        border: style.borderColor,
        borderWidth: style.borderWidth,
        borderStyle: style.borderStyle,
        outline: style.outlineWidth,
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        outlineOffset: style.outlineOffset,
        sourceInset:
          provenancePanelBox && provenancePanelStyle
            ? {
                panelLeft:
                  provenancePanelBox.left + parseFloat(provenancePanelStyle.borderLeftWidth),
                panelRight:
                  provenancePanelBox.right - parseFloat(provenancePanelStyle.borderRightWidth),
                summaryLeft: box.left,
                summaryRight: box.right,
                body:
                  parent instanceof HTMLDetailsElement && parent.open
                    ? Array.from(parent.children)
                        .filter((provenanceChild) => provenanceChild !== node)
                        .map((provenanceChild) => {
                          const provenanceBodyBox = provenanceChild.getBoundingClientRect();
                          const provenanceTextRange = document.createRange();
                          provenanceTextRange.selectNodeContents(provenanceChild);
                          return {
                            tag: provenanceChild.tagName,
                            left: provenanceBodyBox.left,
                            right: provenanceBodyBox.right,
                            textLeft:
                              provenanceChild.tagName === "TEXTAREA"
                                ? null
                                : provenanceTextRange.getBoundingClientRect().left,
                          };
                        })
                    : [],
              }
            : null,
        active: document.activeElement === node,
        focusVisible: node.matches(":focus-visible"),
        activeTag: document.activeElement?.tagName,
        activeTestId: document.activeElement?.getAttribute("data-testid"),
        activeClass: document.activeElement?.getAttribute("class"),
        focused: document.activeElement === node && node.matches(":focus-visible"),
        open:
          node instanceof HTMLButtonElement
            ? node.getAttribute("aria-expanded") === "true"
            : parent instanceof HTMLDetailsElement && parent.open,
      };
    });
  await control.focus();
  await page.keyboard.press("Tab");
  await page.mouse.move(0, 0);
  await frames(page);
  const neutral = await measure();
  assert.equal(neutral.open, false, `${stage}: starts closed`);
  assert.ok(neutral.height >= 44);
  assert.equal(neutral.radius, "4px");
  await control.hover();
  const hovered = await measure();
  assert.equal(hovered.background, neutral.background, `${stage}: hover does not fill`);
  if (raw) {
    assert.notEqual(hovered.border, neutral.border, `${stage}: border feedback`);
    assert.equal(hovered.borderWidth, "1px");
    assert.equal(hovered.borderStyle, "solid");
  } else {
    assert.equal(hovered.background, "rgba(0, 0, 0, 0)");
    assert.equal(hovered.outline, "1px");
    assert.equal(hovered.outlineStyle, "solid");
    assert.equal(hovered.outlineOffset, "-1px");
    assert.notEqual(hovered.outlineColor, "rgba(0, 0, 0, 0)");
  }
  // macOS WebKit uses Option+Tab to include native buttons in keyboard navigation.
  const backwardKey =
    process.platform === "darwin" && page.context().browser()?.browserType().name() === "webkit"
      ? "Alt+Shift+Tab"
      : "Shift+Tab";
  const focusTraversal: unknown[] = [];
  await Array.from({ length: 16 }).reduce<Promise<boolean>>(async (previous) => {
    if (await previous) return true;
    await page.keyboard.press(backwardKey);
    await frames(page);
    const state = await measure();
    focusTraversal.push({
      key: backwardKey,
      active: state.active,
      focusVisible: state.focusVisible,
      tag: state.activeTag,
      testId: state.activeTestId,
      className: state.activeClass,
    });
    return state.active;
  }, Promise.resolve(false));
  const focused = await measure();
  assert.equal(
    focused.focused,
    true,
    `${stage}: native keyboard reentry ${JSON.stringify({ focused, focusTraversal })}`,
  );
  assert.equal(focused.outline, "2px");
  assert.equal(focused.outlineStyle, "solid");
  assert.equal(focused.outlineOffset, "2px");
  assert.equal(focused.background, neutral.background);
  await page.keyboard.press("Enter");
  await frames(page);
  const opened = await measure();
  assert.equal(opened.open, true, `${stage}: native Enter opens`);
  assert.equal(opened.focused, true);
  if (raw) {
    assert.equal(await page.getByTestId("batch-raw-target").inputValue(), target);
    assert.equal(await page.getByTestId("batch-raw-value").inputValue(), "0");
    assert.equal(await page.getByTestId("batch-raw-data").inputValue(), tokenData);
  }
  await page.keyboard.press("Enter");
  await frames(page);
  const closed = await measure();
  assert.equal(closed.open, false, `${stage}: native Enter closes`);
  assert.equal(closed.focused, true);
  for (const state of [hovered, focused, opened, closed]) {
    for (const key of ["x", "top", "width", "height"] as const)
      assert.ok(Math.abs(state[key] - neutral[key]) <= 1, `${stage}: stable ${key}`);
  }
  if (stage === "single-import-source") {
    for (const provenanceState of [neutral, hovered, focused, opened, closed]) {
      const provenanceInset = provenanceState.sourceInset;
      assert.ok(provenanceInset, `${stage}: measured inside the Review card`);
      assert.ok(Math.abs(provenanceInset.summaryLeft - provenanceInset.panelLeft - 16) <= 1);
      assert.ok(Math.abs(provenanceInset.panelRight - provenanceInset.summaryRight - 16) <= 1);
      const provenanceRing =
        parseFloat(provenanceState.outline) + parseFloat(provenanceState.outlineOffset);
      assert.ok(provenanceState.x - provenanceRing >= provenanceInset.panelLeft);
      assert.ok(
        provenanceState.x + provenanceState.width + provenanceRing <= provenanceInset.panelRight,
      );
      assert.equal(provenanceInset.body.length, provenanceState.open ? 4 : 0);
      if (provenanceState.open) {
        assert.deepEqual(
          provenanceInset.body.map((provenanceChild) => provenanceChild.tag),
          ["P", "P", "LABEL", "TEXTAREA"],
        );
        for (const provenanceChild of provenanceInset.body) {
          assert.ok(Math.abs(provenanceChild.left - provenanceInset.panelLeft - 16) <= 1);
          assert.ok(provenanceChild.right <= provenanceInset.panelRight - 16 + 1);
        }
        const provenanceText = provenanceInset.body.filter(
          (provenanceChild) => provenanceChild.tag !== "TEXTAREA",
        );
        assert.equal(provenanceText.length, 3);
        assert.ok(
          provenanceText.every(
            (provenanceChild) =>
              provenanceChild.textLeft !== null &&
              Math.abs(provenanceChild.textLeft - provenanceInset.panelLeft - 16) <= 1,
          ),
        );
      }
    }
  }
  await page.mouse.move(0, 0);
  return { stage, neutral, hovered, focusTraversal, focused, opened, closed };
}
async function campaign(engine: string, width: number) {
  const name = `${engine}-${width}`,
    fixture = await start(name, width),
    { page, context } = fixture;
  const api = () => ledger.filter((entry) => entry.scenario === name).map((entry) => entry.path);
  try {
    await openTransactionAction(page, "create-native-batch");
    const initial = api().length;
    const importPresentation: unknown[] = [];
    const borderFeedbackStates: unknown[] = [];
    const importer = page.getByTestId("safe-builder-import");
    const tools = importer.getByTestId("safe-builder-import-tools");
    const summary = tools.locator(":scope > summary");
    const file = importer.getByTestId("batch-builder-file");
    assert.equal(
      await tools.getAttribute("open"),
      null,
      "Manual composition starts with import closed",
    );
    assert.equal(await file.count(), 1, "Closed import keeps its real file control mounted");
    assert.equal(await file.isVisible(), false);
    assert.equal(await page.getByTestId("native-payment-recipient").first().isVisible(), true);
    const summaryBox = await summary.boundingBox();
    assert.ok(summaryBox && summaryBox.height >= 44 && summaryBox.width <= width);
    await page.mouse.move(0, 0);
    const neutralSummary = await summary.evaluate((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, stroke: style.boxShadow };
    });
    await summary.hover();
    const hoveredSummary = await summary.evaluate((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, stroke: style.boxShadow };
    });
    assert.equal(hoveredSummary.background, neutralSummary.background);
    assert.notEqual(hoveredSummary.stroke, neutralSummary.stroke);
    assert.match(hoveredSummary.stroke, /inset/);
    await page.mouse.move(0, 0);
    await summary.focus();
    await page.keyboard.press("Enter");
    const focusedSummary = await summary.evaluate((node) => ({
      focused: node === document.activeElement && node.matches(":focus-visible"),
      outline: getComputedStyle(node).outlineWidth,
    }));
    assert.equal(focusedSummary.focused, true);
    assert.equal(focusedSummary.outline, "2px");
    assert.notEqual(await tools.getAttribute("open"), null);
    assert.equal(await file.isVisible(), true);
    assert.equal(api().length, initial, "Opening import adds no reads");
    importPresentation.push({
      stage: "manual-entry",
      initiallyClosed: true,
      mountedFile: true,
      summaryHeight: summaryBox.height,
      neutralSummary,
      hoveredSummary,
      focusedSummary,
      toggleReads: 0,
    });
    await importFile(page, originalFile);
    await page.getByTestId("native-payment-row").nth(7).waitFor();
    const importedRows = await readRows(page);
    const pasteSummary = importer.getByTestId("safe-builder-paste").locator(":scope > summary");
    await pasteSummary.click();
    await importer.getByTestId("safe-builder-json").fill("{");
    await importer.getByRole("button", { name: "Import JSON", exact: true }).click();
    await importer.getByTestId("safe-builder-import-error").waitFor();
    assert.deepEqual(
      await readRows(page),
      importedRows,
      "Malformed pasted JSON preserves every row",
    );
    const pasteIdentity = await importer
      .getByTestId("safe-builder-json")
      .evaluateHandle((node) => node);
    const fileIdentity = await file.evaluateHandle((node) => node);
    try {
      await summary.focus();
      await page.keyboard.press("Enter");
      assert.equal(await tools.getAttribute("open"), null);
      assert.equal(
        await importer.getByTestId("safe-builder-import-error").isVisible(),
        true,
        "Import errors stay visible outside the fold",
      );
      assert.equal(await importer.getByTestId("safe-builder-json").isVisible(), false);
      assert.equal(await importer.getByTestId("safe-builder-json").inputValue(), "{");
      assert.equal(
        await pasteIdentity.evaluate(
          (node) =>
            node.isConnected &&
            node === document.querySelector('[data-testid="safe-builder-json"]'),
        ),
        true,
      );
      assert.deepEqual(await readRows(page), importedRows);
      assert.equal(
        await page.getByTestId("safe-builder-original").inputValue(),
        originalFile,
        "Folding keeps the exact original imported bytes",
      );
      assert.equal(
        api().length,
        initial,
        "Closing a refused import keeps the local draft and adds no reads",
      );
      await [1, 2].reduce<Promise<void>>(async (previous, attempt) => {
        await previous;
        await page.getByTestId("new-transaction").focus();
        await page.keyboard.press("Enter");
        const chooser = page.getByTestId("new-transaction-dialog");
        await chooser.waitFor();
        await chooser.getByTestId("import-safe-json").focus();
        await page.keyboard.press("Enter");
        await chooser.waitFor({ state: "hidden" });
        assert.notEqual(
          await tools.getAttribute("open"),
          null,
          `Same-Batch import choice ${attempt} reopens the existing tools`,
        );
        assert.equal(
          await file.evaluate((node) => node === document.activeElement),
          true,
          "Import choice owns focus after its chooser closes",
        );
        assert.equal(
          await fileIdentity.evaluate(
            (node) =>
              node.isConnected &&
              node === document.querySelector('[data-testid="batch-builder-file"]'),
          ),
          true,
        );
        assert.equal(
          await pasteIdentity.evaluate(
            (node) =>
              node.isConnected &&
              node === document.querySelector('[data-testid="safe-builder-json"]'),
          ),
          true,
        );
        assert.equal(await importer.getByTestId("safe-builder-json").inputValue(), "{");
        assert.equal(await page.getByTestId("safe-builder-original").inputValue(), originalFile);
        assert.equal(await importer.getByTestId("safe-builder-import-error").isVisible(), true);
        assert.deepEqual(await readRows(page), importedRows);
        assert.equal(
          api().length,
          initial,
          "Repeated import entry is local and preserves the current draft",
        );
        await summary.focus();
        await page.keyboard.press("Enter");
        assert.equal(await tools.getAttribute("open"), null);
      }, Promise.resolve());
      await page.keyboard.press("Enter");
      assert.equal(await importer.getByTestId("safe-builder-json").isVisible(), true);
      importPresentation.push({
        stage: "refused-paste-fold",
        errorVisible: true,
        pasteMountedAndRetained: true,
        draftPreserved: true,
        sameBatchImportChoices: 2,
        repeatedImportReopensAndFocuses: true,
        fileMountedAndRetained: true,
        toggleReads: 0,
      });
    } finally {
      await pasteIdentity.dispose();
      await fileIdentity.dispose();
    }
    await importer.getByTestId("safe-builder-json").fill(originalFile);
    await importer.getByRole("button", { name: "Import JSON", exact: true }).click();
    assert.equal(await page.getByTestId("native-payment-row").count(), 8);
    await pasteSummary.click();
    const transfer = await page.evaluateHandle((text) => {
      const files = new DataTransfer();
      files.items.add(new File([text], "dropped-builder.json", { type: "application/json" }));
      return files;
    }, originalFile);
    try {
      await importer
        .locator(".safe-builder-file")
        .dispatchEvent("drop", { dataTransfer: transfer });
      await page
        .getByTestId("safe-builder-source")
        .filter({ hasText: "dropped-builder.json" })
        .waitFor();
    } finally {
      await transfer.dispose();
    }
    assert.equal(
      api().length,
      initial,
      "File/drop/paste imports start no token/ABI/selector reads",
    );
    assert.equal(await page.getByTestId("add-native-payment").isDisabled(), true);
    assert.equal(await page.getByTestId("duplicate-batch-action").first().isDisabled(), true);
    assert.equal(await page.locator("img[src=x]").count(), 0);
    await page.getByTestId("safe-builder-source").locator("summary").click();
    assert.equal(await page.getByTestId("safe-builder-original").inputValue(), originalFile);
    const before = await readRows(page);
    const refused = [
      "{",
      originalFile.replace('"31337"', '"1"'),
      originalFile.replace('"1"', "1"),
      originalFile.replace('"version": "1.0"', '"version": "2.0"'),
      originalFile.replace(
        '"name": "<img',
        '"checksum": "0x' + "00".repeat(32) + '", "name": "<img',
      ),
      "x".repeat(128 * 1024 + 1),
    ];
    await refused.reduce<Promise<void>>(async (previous, text) => {
      await previous;
      await importFile(page, text, "refused.json");
      await page.getByTestId("safe-builder-import-error").waitFor();
      assert.deepEqual(await readRows(page), before, "Refused file preserves every row/id/order");
      assert.equal(await page.getByTestId("safe-builder-original").inputValue(), originalFile);
      assert.equal(api().length, initial);
    }, Promise.resolve());
    await summary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await tools.getAttribute("open"), null);
    assert.equal(await importer.getByTestId("safe-builder-import-error").isVisible(), true);
    const rawSummaries = page.locator(".batch-row-summary.batch-raw-summary");
    const rawSummaryPresentation = await rawSummaries.evaluateAll((elements) =>
      elements.map((element) => {
        const code = element.querySelector("code"),
          value = element.querySelector(".batch-raw-value"),
          box = element.getBoundingClientRect(),
          codeBox = code?.getBoundingClientRect(),
          valueBox = value?.getBoundingClientRect(),
          targetRectangles = Array.from(code?.getClientRects() ?? []),
          targetStyle = code ? getComputedStyle(code) : undefined;
        // Inline text nodes can produce multiple rectangles on the same visual line.
        const targetOnOneLine =
          targetRectangles.length > 0 &&
          targetRectangles.every(
            (rect) =>
              [rect.left, rect.right, rect.top, rect.bottom].every(Number.isFinite) &&
              rect.width > 0 &&
              rect.height > 0,
          ) &&
          Math.max(...targetRectangles.map((rect) => rect.top)) <
            Math.min(...targetRectangles.map((rect) => rect.bottom));
        return {
          compactTarget: code?.textContent,
          visualTargetHiddenFromName: code?.getAttribute("aria-hidden"),
          fullTarget: element.querySelector(".batch-raw-target-full")?.textContent,
          value: value?.textContent,
          valueQuiet: value?.classList.contains("sr-only"),
          valueWidth: valueBox?.width,
          valueHeight: valueBox?.height,
          bytes: Array.from(element.querySelector("small")?.childNodes ?? [])
            .filter((node) => node.nodeType === Node.TEXT_NODE)
            .map((node) => node.textContent)
            .join("")
            .trim(),
          targetAtomic: targetOnOneLine && targetStyle?.whiteSpace === "nowrap",
          targetFits:
            codeBox !== undefined &&
            codeBox.x >= box.x &&
            codeBox.right <= box.right &&
            targetRectangles.length > 0 &&
            Math.min(...targetRectangles.map((rect) => rect.left)) >= box.left &&
            Math.max(...targetRectangles.map((rect) => rect.right)) <= box.right,
          targetRectangles: targetRectangles.map((rect) => ({
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          })),
          summaryBounds: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
          targetStyle: code
            ? {
                display: getComputedStyle(code).display,
                whiteSpace: getComputedStyle(code).whiteSpace,
                overflowWrap: getComputedStyle(code).overflowWrap,
                font: getComputedStyle(code).fontFamily,
              }
            : undefined,
          height: box.height,
          radius: getComputedStyle(element).borderRadius,
          secondaryFont: getComputedStyle(element.querySelector("small") ?? element).fontFamily,
          sans: getComputedStyle(element).fontFamily,
        };
      }),
    );
    const rawActions = actions.filter((action) => action.data !== "0x");
    assert.equal(rawSummaryPresentation.length, rawActions.length);
    await rawActions.reduce<Promise<void>>(async (previous, action, index) => {
      await previous;
      const state = rawSummaryPresentation[index];
      assert.ok(state);
      assert.equal(state.compactTarget, `${action.to.slice(0, 6)}…${action.to.slice(-4)}`);
      assert.equal(state.visualTargetHiddenFromName, "true");
      assert.equal(state.fullTarget, `Target ${action.to}`);
      assert.equal(state.value?.trim(), "0 native base units ·");
      assert.equal(state.valueQuiet, true);
      assert.equal(state.valueWidth, 1);
      assert.equal(state.valueHeight, 1);
      assert.equal(state.bytes, `${(action.data.length - 2) / 2} calldata bytes`);
      assert.equal(state.targetAtomic && state.targetFits, true, JSON.stringify({ index, state }));
      assert.ok(state.height >= 44);
      assert.equal(state.radius, "4px");
      assert.equal(state.secondaryFont, state.sans);
      assert.equal(
        await rawSummaries
          .nth(index)
          .and(
            page.getByRole("button", {
              name: new RegExp(`Target ${action.to}.*0 native base units`),
            }),
          )
          .count(),
        1,
        "The real button name retains the full target and exact zero value",
      );
    }, Promise.resolve());
    assert.deepEqual(await readRows(page), before, "Raw summary presentation does not edit rows");
    assert.equal(await page.getByTestId("safe-builder-original").inputValue(), originalFile);
    assert.equal(api().length, initial, "Raw summary inspection adds no reads");
    await noOverflow(page, `${name}-eight-actions`);
    await page.getByTestId("review-native-batch").click();
    await page.getByTestId("transaction-review").waitFor();
    assert.equal(await page.locator(".batch-review-action[open]").count(), 0);
    const rowHeights = await page
      .locator(".batch-review-action > summary")
      .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().height));
    assert.equal(rowHeights.length, 8);
    if (width === 1280)
      assert.ok(
        rowHeights.every((height) => height <= 96),
        `Compact desktop action rows: ${rowHeights}`,
      );
    await noOverflow(page, `${name}-review-default`);
    await exactReview(page, manualProposal());
    assert.equal(api().length, initial + 1, "Exactly one full proposal inspection");
    assert.equal(await page.getByTestId("native-batch-payment").count(), 8);
    assert.match(await page.getByTestId("batch-review-source").innerText(), /original actions/);
    borderFeedbackStates.push(
      await borderFeedback(
        page,
        page.locator(".batch-review-action > summary").nth(4),
        "review-action-5",
      ),
    );
    await exactReview(page, manualProposal());
    assert.equal(api().length, initial + 1, "Action disclosure feedback adds no reads");
    const raw = page.locator(".batch-action-raw");
    await actions.reduce<Promise<void>>(async (previous, action, index) => {
      await previous;
      await raw.nth(index).locator(":scope > summary").click();
      assert.equal(await raw.nth(index).getByTestId("batch-review-data").inputValue(), action.data);
    }, Promise.resolve());
    const decodedRecipient = page
      .getByTestId("native-batch-payment")
      .nth(1)
      .locator(".decoded-argument-address");
    const savedName = decodedRecipient.locator(".contact-match strong");
    assert.equal(await savedName.innerText(), "Batch recipient");
    assert.deepEqual(
      await savedName.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.fontSize, style.marginBlockStart, style.marginBlockEnd];
      }),
      ["12px", "0px", "0px"],
      "Saved decoded contact labels retain the shared compact styling",
    );
    borderFeedbackStates.push(
      await borderFeedback(page, decodedRecipient.locator(":scope > summary"), "decoded-recipient"),
    );
    assert.equal(
      (await page.getByTestId("proposal-hash").textContent())?.trim(),
      manualProposal().safeTxHash,
    );
    await decodedRecipient.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    const exactRecipient = decodedRecipient.locator("pre.decoded-argument-value");
    await exactRecipient.waitFor({ state: "visible" });
    await exactRecipient.focus();
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), recipient);
    assert.equal(api().length, initial + 1, "Contact labels and decoded selection are local");
    await noOverflow(page, `${name}-review`);
    await page.getByTestId("edit-transaction").click();
    await page.getByTestId("move-native-payment-up").nth(7).click();
    await page.getByTestId("remove-native-payment").nth(6).click();
    await page.getByTestId("duplicate-batch-action").nth(1).click();
    const changed = await readRows(page);
    assert.equal(new Set(changed.map((row) => row.id)).size, 8);
    assert.match(
      await page.getByTestId("safe-builder-source").locator("summary").innerText(),
      /Draft edited/,
    );
    assert.equal(api().length, initial + 1, "Move/remove/duplicate are local");
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    borderFeedbackStates.push(
      await borderFeedback(
        page,
        page.locator(".batch-row-summary").first(),
        "raw-action-editor",
        true,
      ),
    );
    assert.deepEqual(
      await readRows(page),
      changed,
      "Raw feedback preserves draft identities/order/base units",
    );
    assert.equal(await page.getByTestId("safe-builder-original").inputValue(), originalFile);
    assert.equal(api().length, initial + 1, "Raw feedback adds no reads");
    // One focused token editor; applying exact observed units starts no additional request.
    await page.getByTestId("batch-action-type").nth(1).selectOption("token");
    const firstToken = fixture.hold("/api/token");
    await page.getByTestId("batch-token-target").fill(target);
    await firstToken.entered;
    await page.getByTestId("batch-token-recipient").fill(recipient);
    await page.getByTestId("batch-token-amount").fill("1.000001");
    firstToken.release();
    await page.getByTestId("batch-token-observation").filter({ hasText: "decimals 6" }).waitFor();
    assert.equal(await page.getByTestId("batch-token-recipient").inputValue(), recipient);
    assert.equal(await page.getByTestId("batch-token-amount").inputValue(), "1.000001");
    assert.equal(api().filter((path) => path === "/api/token").length, 1);
    // Switching to contract closes the token editor; the shared ABI form has an explicit apply action.
    await page.getByTestId("batch-action-type").nth(2).selectOption("contract");
    assert.equal(await page.getByTestId("batch-token-target").count(), 0);
    await page.getByTestId("contract-target").fill(target);
    await page.getByTestId("contract-function").selectOption("setValue(uint256)");
    await page.getByTestId("contract-argument-0").fill("9");
    await page.getByTestId("review-contract-transaction").click();
    assert.equal(await page.getByTestId("contract-interaction").count(), 0);
    assert.equal(api().filter((path) => path === "/api/contract-abi").length, 1);
    await page.getByTestId("review-native-batch").click();
    const reorderedActions = [
      actions[0],
      actions[1],
      actions[2],
      actions[2],
      actions[3],
      actions[4],
      actions[5],
      actions[6],
    ];
    assert.ok(reorderedActions.every((action) => action !== undefined));
    await exactReview(
      page,
      manualProposal(reorderedActions.filter((action) => action !== undefined)),
    );
    await page
      .getByTestId("native-batch-payment")
      .nth(1)
      .locator(".batch-review-action > summary")
      .click();
    await page
      .getByTestId("native-batch-payment")
      .nth(2)
      .locator(".batch-review-action > summary")
      .click();
    assert.match(
      await page.getByTestId("batch-review-token-units").innerText(),
      /1.000001 USD<untrusted>/,
    );
    assert.match(
      await page.getByTestId("batch-review-contract-arguments").innerText(),
      /setValue\(uint256\)/,
    );
    assert.match(await page.getByTestId("batch-review-contract-arguments").innerText(), /9/);
    await page.getByTestId("edit-transaction").click();
    // Reopening uses settled display evidence, never a second ABI fetch.
    await page.getByTestId("edit-batch-action").nth(1).click();
    await page.getByTestId("lookup-contract-functions").waitFor();
    await page.getByTestId("edit-batch-action").nth(1).click();
    assert.equal(api().filter((path) => path === "/api/contract-abi").length, 1);
    // Held token cannot attach itself to a replaced row. No background sweep of the other seven.
    await page.getByTestId("batch-action-type").nth(3).selectOption("token");
    const tokenHold = fixture.hold("/api/token");
    await page.getByTestId("batch-token-target").fill(recipient);
    await tokenHold.entered;
    await page.getByTestId("batch-action-type").nth(3).selectOption("raw");
    tokenHold.release();
    await page.getByTestId("batch-raw-target").fill(recipient);
    await page.getByTestId("batch-raw-data").fill("0xdeadbeef");
    await frames(page);
    assert.equal(await page.getByTestId("batch-token-observation").count(), 0);
    assert.equal(api().filter((path) => path === "/api/token").length, 2);
    // Held File.arrayBuffer() is fenced by edits and by a subsequent successful file selection.
    await page.evaluate(() => {
      const original = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        if (this.name !== "held.json") return original.call(this);
        const content = original.call(this);
        return new Promise<ArrayBuffer>((done) =>
          Reflect.set(window, "releaseMixedFile", () => content.then(done)),
        );
      };
    });
    await importFile(page, originalFile, "held.json");
    await page.waitForFunction(() => typeof Reflect.get(window, "releaseMixedFile") === "function");
    await page.getByTestId("batch-raw-value").fill("17");
    const edited = await readRows(page);
    await page.evaluate(() => {
      const release: unknown = Reflect.get(window, "releaseMixedFile");
      if (typeof release === "function") return release();
    });
    await frames(page);
    assert.deepEqual(await readRows(page), edited, "Held import cannot overwrite later edits");
    assert.equal(await page.getByTestId("batch-raw-value").inputValue(), "17");
    await importFile(page, originalFile);
    await page.getByTestId("safe-builder-source").filter({ hasText: "Original actions" }).waitFor();
    // A queued ABI reply cannot resurrect a removed contract editor or write into imported ids.
    await page.getByTestId("batch-action-type").nth(2).selectOption("contract");
    const abiHold = fixture.hold("/api/contract-abi");
    await page.getByTestId("contract-target").fill(target);
    // Explicit refresh bypasses the shared settled ABI cache and is itself fenced.
    await page.getByTestId("lookup-contract-functions").click();
    await abiHold.entered;
    await importFile(page, originalFile);
    const imported = await readRows(page);
    abiHold.release();
    await frames(page);
    assert.deepEqual(await readRows(page), imported);
    assert.equal(await page.getByTestId("contract-function").count(), 0);
    assert.equal(api().filter((path) => path === "/api/contract-abi").length, 2);
    // Late inspection failure is bound to the original review, never another composer.
    fixture.setMode("held-refusal");
    await page.getByTestId("review-native-batch").click();
    await fixture.entered;
    await page.getByTestId("batch-back").click();
    fixture.release();
    await openTransactionAction(page, "create-native-batch");
    await frames(page);
    assert.equal(await page.getByTestId("native-batch-review-error").count(), 0);
    assert.equal(await page.getByTestId("app-error").count(), 0);
    await noOverflow(page, `${name}-final`);
    assert.equal(api().filter((path) => path === "/api/proposal/inspect").length, 3);
    assert.equal(api().filter((path) => path === "/api/token").length, 2);
    assert.equal(api().filter((path) => path === "/api/contract-abi").length, 2);
    assert.equal(api().filter((path) => path === "/api/function-signatures").length, 0);
    assert.equal(
      api().length,
      initial + 7,
      "Only two token, two ABI and three inspect reads beyond settled bootstrap",
    );
    const beforeScope = api().length;
    await page.getByTestId("batch-action-type").nth(1).selectOption("token");
    const scopeToken = fixture.hold("/api/token");
    await page.getByTestId("batch-token-target").fill(recipient);
    await scopeToken.entered;
    await importFile(page, originalFile, "held.json");
    await page.waitForFunction(() => typeof Reflect.get(window, "releaseMixedFile") === "function");
    await page.getByTestId(width < 768 ? "safe-picker-trigger" : "account-switcher").click();
    await page.locator(`[data-testid=safe-picker-option][data-safe-address='${other}']`).click();
    await page.getByTestId("account-overview").waitFor();
    await settleAutomaticAccountReads(page);
    await openTransactionAction(page, "create-native-batch");
    scopeToken.release();
    await page.evaluate(() => {
      const release: unknown = Reflect.get(window, "releaseMixedFile");
      if (typeof release === "function") return release();
    });
    await frames(page);
    assert.equal(await page.getByTestId("native-payment-row").count(), 2);
    assert.deepEqual(
      (await readRows(page)).map((row) => [row.recipient, row.amount]),
      [
        ["", ""],
        ["", ""],
      ],
    );
    assert.equal(await page.getByTestId("safe-builder-source").count(), 0);
    assert.equal(await page.getByTestId("batch-draft-error").count(), 0);
    assert.equal(await page.getByTestId("batch-token-observation").count(), 0);
    assert.equal(api().filter((path) => path === "/api/token").length, 3);
    assert.deepEqual(api().slice(beforeScope), [
      "/api/token",
      "/api/safe",
      "/api/balance",
      "/api/token-discovery",
      "/api/safe-import",
      "/api/safe-import",
    ]);
    const beforeSingle = api().length;
    fixture.setMode("good");
    await page.getByTestId("batch-back").click();
    await openTransactionAction(page, "import-safe-json");
    const singleImporter = page.getByTestId("safe-builder-import");
    const singleTools = singleImporter.getByTestId("safe-builder-import-tools");
    const singleSummary = singleTools.locator(":scope > summary");
    const nativeInput = singleImporter.getByTestId("batch-builder-file");
    assert.notEqual(
      await singleTools.getAttribute("open"),
      null,
      "Explicit Import Safe JSON opens its file tools",
    );
    assert.equal(
      await nativeInput.evaluate((element) => document.activeElement === element),
      true,
      "Explicit import focuses its real file control",
    );
    const fileBox = await nativeInput.boundingBox();
    assert.ok(fileBox && fileBox.height >= 44 && fileBox.width <= width);
    const beforeHeldRows = await readRows(page);
    await importFile(page, originalFile, "held.json");
    await page.waitForFunction(() => typeof Reflect.get(window, "releaseMixedFile") === "function");
    const cancelFile = singleImporter.getByRole("button", { name: "Cancel file read" });
    await cancelFile.waitFor();
    const heldInput = await nativeInput.evaluateHandle((node) => node);
    await singleSummary.focus();
    await page.keyboard.press("Enter");
    assert.equal(await singleTools.getAttribute("open"), null);
    assert.equal(await nativeInput.isVisible(), false);
    assert.equal(
      await cancelFile.isVisible(),
      true,
      "A held read keeps its cancel action outside the fold",
    );
    assert.equal(await singleImporter.getByRole("status").innerText(), "Reading Safe JSON…");
    assert.equal(
      await heldInput.evaluate(
        (node) =>
          node.isConnected && node === document.querySelector('[data-testid="batch-builder-file"]'),
      ),
      true,
    );
    await cancelFile.focus();
    assert.equal(await cancelFile.evaluate((element) => document.activeElement === element), true);
    await page.keyboard.press("Enter");
    assert.equal(
      await singleSummary.evaluate((element) => document.activeElement === element),
      true,
      "Cancel returns focus to the visible summary when tools are closed",
    );
    await page.keyboard.press("Enter");
    assert.equal(await nativeInput.isVisible(), true);
    assert.equal(
      await heldInput.evaluate(
        (node) =>
          node.isConnected && node === document.querySelector('[data-testid="batch-builder-file"]'),
      ),
      true,
    );
    await heldInput.dispose();
    importPresentation.push({
      stage: "explicit-import-held-read",
      initiallyOpenAndFileFocused: true,
      readingAndCancelVisibleWhileClosed: true,
      mountedFileRetained: true,
      cancelledToVisibleSummary: true,
      toggleReads: 0,
    });
    await page.evaluate(() => {
      const release: unknown = Reflect.get(window, "releaseMixedFile");
      if (typeof release === "function") return release();
    });
    await frames(page);
    assert.equal(await page.getByTestId("native-payment-row").count(), 2);
    assert.deepEqual(
      await readRows(page),
      beforeHeldRows,
      "Closing and cancelling a held import preserves every existing row",
    );
    assert.equal(api().length, beforeSingle, "Cancelled file admission remains local");
    const singleAction = { to: recipient, value: "9007199254740993000", data: "0x1234" };
    const singleFile = JSON.stringify({
      version: "1.0",
      chainId: "31337",
      createdAt: 123,
      meta: { name: "One exact call", createdFromSafeAddress: other },
      transactions: [singleAction],
    });
    const singleProposal = createProposal({
      chainId: 31337,
      safe: other,
      transaction: {
        ...singleAction,
        operation: 0,
        nonce: "7",
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    });
    await importFile(page, singleFile);
    await page.getByTestId("transaction-review").waitFor();
    assert.equal(await page.getByTestId("review-matched-safe-details").count(), 0);
    const importedIdentity = page.getByTestId("review-account-summary");
    assert.equal(await importedIdentity.isVisible(), true);
    assert.equal(
      (await importedIdentity.locator(".review-safe-address").textContent())?.trim(),
      other,
    );
    await revealExactTransactionFields(page);
    await Promise.all(
      Object.entries(singleProposal.transaction).map(async ([field, value]) => {
        const node = page.getByTestId(`review-${field}`);
        assert.equal(
          field === "data" ? await node.inputValue() : (await node.textContent())?.trim(),
          field === "operation" ? "0 · CALL" : String(value),
        );
      }),
    );
    assert.equal(
      (await page.getByTestId("proposal-hash").textContent())?.trim(),
      singleProposal.safeTxHash,
    );
    assert.deepEqual(inspected.at(-1), singleProposal);
    assert.equal(await page.getByTestId("native-batch-proof").count(), 0);
    assert.equal(await page.getByTestId("native-batch-review").count(), 0);
    assert.equal(await page.getByTestId("review-delegate-warning").count(), 0);
    const source = page.getByTestId("safe-builder-source");
    borderFeedbackStates.push(
      await borderFeedback(page, source.locator(":scope > summary"), "single-import-source"),
    );
    assert.equal(
      (await page.getByTestId("proposal-hash").textContent())?.trim(),
      singleProposal.safeTxHash,
    );
    assert.deepEqual(inspected.at(-1), singleProposal);
    assert.equal(api().length, beforeSingle + 1, "Source feedback adds no reads");
    await source.locator(":scope > summary").click();
    assert.equal(await source.getByTestId("safe-builder-original").inputValue(), singleFile);
    await noOverflow(page, `${name}-single-import-review`);
    await page.getByTestId("edit-transaction").click();
    assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
    assert.equal(await page.getByTestId("transaction-value").inputValue(), "9.007199254740993");
    const calldata = page.getByTestId("transaction-data");
    await page.getByText("Add contract calldata", { exact: true }).click();
    assert.equal(await calldata.inputValue(), singleAction.data);
    assert.deepEqual(
      api().slice(beforeSingle),
      ["/api/proposal/inspect"],
      "One direct imported CALL adds exactly one ordinary inspection, with no helper or wallet lookup",
    );
    assert.equal(api().filter((path) => path === "/api/proposal/inspect").length, 4);
    measurements.push({
      name,
      width,
      importPresentation,
      borderFeedbackStates,
      rawSummaryPresentation,
      initialRequests: initial,
      fileRefusals: refused.length,
      importedActions: 8,
      inspect: 4,
      singleImport: {
        exactDirectCall: true,
        fullIdentityRetained: true,
        sourcePreserved: true,
        editExact: true,
        inspectionReads: 1,
      },
      token: 3,
      abi: 2,
      scopeReads: 5,
      heldScopeFileDiscarded: true,
      heldScopeTokenDiscarded: true,
      selector: 0,
      requests: api(),
      noOverflow: true,
      rowHeights,
      heldFileDiscarded: true,
      heldTokenDiscarded: true,
      heldAbiDiscarded: true,
    });
  } catch (cause) {
    await page.screenshot({
      path: resolve(reportDirectory, `${name}-failure.png`),
      fullPage: true,
    });
    await writeFile(
      resolve(reportDirectory, `${name}-failure.txt`),
      `${await page.locator("body").innerText()}\n${JSON.stringify(api())}`,
    );
    throw cause;
  } finally {
    fixture.release();
    await context.close();
  }
}
try {
  await (
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const
  ).reduce<Promise<void>>(async (previous, [engine, launcher]) => {
    await previous;
    browser = await launcher.launch();
    try {
      await [320, 390, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
        await previousWidth;
        await campaign(engine, width);
      }, Promise.resolve());
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
  assert.equal(measurements.length, 6);
  assert.deepEqual(errors, []);
  assert.deepEqual(wallet, []);
  assert.deepEqual(external, []);
  await writeFile(
    resolve(reportDirectory, "report.json"),
    JSON.stringify({ measurements, ledger, inspected, errors, wallet, external }, null, 2),
  );
  console.log(
    JSON.stringify({
      cases: measurements.length,
      requests: ledger.length,
      inspect: inspected.length,
      errors: errors.length,
      wallet: wallet.length,
      external: external.length,
    }),
  );
} finally {
  server.close();
  await once(server, "close");
}
