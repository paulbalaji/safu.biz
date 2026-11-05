import { checkHistoryFilterKeyboard } from "./history-filter-keyboard-fixture.js";
import {
  activityHeader,
  stableActivityHeader,
  checkActivityHeader,
} from "./activity-row-header-fixture.js";
import {
  revealExactTransactionFields,
  openAccountSection,
  openActivityCategory,
  openActivityStorage,
} from "./account-ui-fixture.js";
import { MAX_SAFE_ACTIVITY_BYTES, safeActivityEntrySchema } from "../src/safe-activity.js";
import { unsupportedTokenDiscoveryFixture } from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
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
  type Locator,
  type Page,
} from "playwright";
import {
  createProposal,
  createSafeCancellationProposal,
  parseProposal,
  safeTypedData,
} from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  safeImportQuerySchema,
  type SafeImportPage,
  type SafeImportRow,
} from "@safu/core/safe-import";
import {
  safeTransferActivityPageSchema,
  type SafeTransferActivityPage,
} from "@safu/core/safe-transfer-activity";
import {
  encodeFunctionData,
  keccak256,
  numberToHex,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  OBSERVED_HISTORY_EXPORT_MAX_BYTES,
  observedHistoryExportSchema,
} from "../src/history-export.js";

// Actual built app with controlled same-origin API responses and genuine local
// EOA signatures. Source claims and wallet absence are deliberate; no EVM proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_ACTIVITY_DIST ?? resolve(project, "apps/app/dist"));
const outputArgument = process.env.SAFU_ACTIVITY_SCREENSHOTS;
const engine = process.env.SAFU_ACTIVITY_BROWSER ?? "chromium";
const requestedTheme = process.env.SAFU_ACTIVITY_THEME;
if (requestedTheme !== undefined && requestedTheme !== "light")
  throw new Error("SAFU_ACTIVITY_THEME must be light when set");
const mixedHistoryOnly = process.env.SAFU_ACTIVITY_MIXED_HISTORY === "1";
assert.ok(
  process.env.SAFU_ACTIVITY_MIXED_HISTORY === undefined || mixedHistoryOnly,
  "The only additional campaign selector is SAFU_ACTIVITY_MIXED_HISTORY=1",
);
if (engine !== "chromium" && engine !== "webkit") throw new Error("Choose chromium or webkit");
// Match the quorum fixture: macOS WebKit uses Option-Tab for all clickable controls.
const forwardTab = engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
if (
  !outputArgument ||
  !isAbsolute(outputArgument) ||
  !relative(project, outputArgument).startsWith("..")
)
  throw new Error(
    "Set SAFU_ACTIVITY_SCREENSHOTS to an absolute scratch directory outside the repo",
  );
const output = outputArgument;
await mkdir(output, { recursive: true });
const safe = "0x4444444444444444444444444444444444444444";
const otherSafe = "0x6666666666666666666666666666666666666666";
const recipient = "0x5555555555555555555555555555555555555555";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const outsider = privateKeyToAccount(numberToHex(3, { size: 32 }));
const bookmarkKey = "safu.saved-safes.v1";
const activityKey = "safu.safe-activity.v1";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: recipient,
    value: "1234567890000000000",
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
  [alice, bob].map(async (account) => ({
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
  })),
);
assert.ok(signatures[1]);
const deeperProposal = createProposal({
  chainId: proposal.chainId,
  safe: proposal.safe,
  transaction: { ...proposal.transaction, nonce: "9" },
});
const deeperSignatures = await Promise.all(
  [alice, bob].map(async (account) => ({
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(deeperProposal)),
  })),
);
const cancellation = createSafeCancellationProposal(proposal);
const cancellationSignatures = await Promise.all(
  [alice, bob].map(async (account) => ({
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(cancellation)),
  })),
);
assert.notEqual(cancellation.safeTxHash, proposal.safeTxHash);
assert.deepEqual(cancellation.transaction, {
  to: safe,
  value: "0",
  data: "0x",
  operation: 0,
  safeTxGas: "0",
  baseGas: "0",
  gasPrice: "0",
  gasToken: zeroAddress,
  refundReceiver: zeroAddress,
  nonce: "7",
});
const mainRow: SafeImportRow = {
  proposal,
  approvalCandidates: [...signatures, { owner: alice.address, signature: signatures[1].signature }],
  examinedApprovals: 5,
  invalidApprovals: 0,
  unsupportedApprovals: 2,
  source: {
    isExecuted: false,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: "2026-10-16T01:00:00Z",
    executionDate: null,
    proposer: alice.address,
    approvalMetadata: signatures.map((entry, index) => ({
      owner: entry.owner,
      signatureHash: keccak256(entry.signature),
      submissionDate: `2026-10-16T01:00:0${index + 1}Z`,
    })),
  },
};
const competingRow: SafeImportRow = {
  ...mainRow,
  proposal: createProposal({
    chainId: proposal.chainId,
    safe: proposal.safe,
    transaction: { ...proposal.transaction, value: "2000000000000000000" },
  }),
  approvalCandidates: [],
  examinedApprovals: 0,
  unsupportedApprovals: 0,
};
const historyRow: SafeImportRow = {
  ...competingRow,
  proposal: createProposal({
    chainId: proposal.chainId,
    safe: proposal.safe,
    transaction: { ...proposal.transaction, nonce: "5", value: "9" },
  }),
  source: {
    ...mainRow.source,
    isExecuted: true,
    isSuccessful: true,
    transactionHash: numberToHex(42, { size: 32 }),
    blockNumber: "42",
    executionDate: "2026-10-16T01:01:00Z",
  },
};
const deeperFreshRow: SafeImportRow = {
  ...mainRow,
  proposal: deeperProposal,
  approvalCandidates: deeperSignatures,
  examinedApprovals: 2,
  unsupportedApprovals: 0,
  source: {
    ...mainRow.source,
    approvalMetadata: deeperSignatures.map((entry, index) => ({
      owner: entry.owner,
      signatureHash: keccak256(entry.signature),
      submissionDate: `2026-10-16T01:00:0${index + 1}Z`,
    })),
  },
};
function sourcePage(kind: "pending" | "history", offset: number = 0): SafeImportPage {
  const rows =
    offset === 0
      ? kind === "pending"
        ? [mainRow, competingRow]
        : [historyRow]
      : Array.from({ length: 2 }, (_, index) => ({
          ...competingRow,
          proposal: createProposal({
            chainId: proposal.chainId,
            safe: proposal.safe,
            transaction: { ...proposal.transaction, nonce: String(7 + offset + index) },
          }),
        }));
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind,
    offset,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T02:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows,
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    nextOffset: kind === "pending" && offset < 18 ? offset + 2 : null,
    hasMore: kind === "pending",
  });
}
function scopedPage(address: string, kind: "pending" | "history", offset: number = 0) {
  const page = sourcePage(kind, offset);
  if (address === safe) return page;
  return safeImportPageSchema.parse({
    ...page,
    safe: address,
    // The unrelated account has one terminal page per category. The primary
    // account separately exercises every advertised cursor through offset18.
    hasMore: false,
    nextOffset: null,
    rows: page.rows.map((row) => ({
      ...row,
      proposal: createProposal({
        chainId: row.proposal.chainId,
        safe: address,
        transaction: row.proposal.transaction,
      }),
      approvalCandidates: [],
      examinedApprovals: 0,
      unsupportedApprovals: 0,
    })),
  });
}
const initialPages = [sourcePage("pending"), sourcePage("history")];
function incomingPage(address: string, status: "ok" | "unavailable"): SafeTransferActivityPage {
  const rows =
    status === "ok"
      ? [
          {
            type: "erc20" as const,
            transactionHash: numberToHex(42, { size: 32 }),
            executionDate: "2026-10-16T01:02:00Z",
            blockNumber: "43",
            from: recipient,
            to: address,
            value: "7",
            identity: { kind: "log" as const, logIndex: 0 },
            token: {
              address: "0x7777777777777777777777777777777777777777",
              metadata: {
                source: "safe-transaction-service" as const,
                name: "Fixture token",
                symbol: "FIX",
                decimals: 6,
              },
            },
          },
          {
            type: "native" as const,
            transactionHash: numberToHex(42, { size: 32 }),
            executionDate: "2026-10-16T01:00:30Z",
            blockNumber: "42",
            from: recipient,
            to: address,
            value: "8",
            identity: { kind: "trace" as const, traceAddress: [0] },
            token: null,
          },
        ]
      : [];
  return safeTransferActivityPageSchema.parse({
    schemaVersion: "safu.safe-transfer-activity.v1",
    chainId: 31337,
    safe: address,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T02:02:00Z",
    status,
    coverage: "newest-source-page",
    sourceCount: status === "ok" ? 3 : null,
    rows,
    examined: rows.length,
    rejected: 0,
    unsupported: 0,
    duplicates: 0,
    conflicts: 0,
    hasMore: status === "ok",
    partial: true,
  });
}
// Exact chain/address artwork comes from the existing public DAI catalog. Every
// balance, source row and contract interpretation below is a controlled fixture.
const mixedAssetAddress = "0x6B175474E89094C44Da98b954EedeAC495271d0F";
const mixedTarget = "0x8888888888888888888888888888888888888888";
const mixedContact = "International Treasury Settlement and Recovery Operations";
const mixedClaimSignature = "claimRewards(uint256)";
const mixedProposals = [
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      ...proposal.transaction,
      nonce: "40",
      to: mixedAssetAddress,
      value: "0",
      safeTxGas: "0",
      baseGas: "0",
      data: encodeFunctionData({
        abi: parseAbi(["function transfer(address recipient,uint256 amount)"]),
        functionName: "transfer",
        args: [recipient, 47688190000000000000000n],
      }),
    },
  }),
  createProposal({
    chainId: 1,
    safe,
    transaction: {
      ...proposal.transaction,
      nonce: "39",
      to: mixedTarget,
      value: "0",
      safeTxGas: "0",
      baseGas: "0",
      data: encodeFunctionData({
        abi: parseAbi([`function ${mixedClaimSignature}`]),
        functionName: "claimRewards",
        args: [7n],
      }),
    },
  }),
  ...["0", "1000000000000000000"].map((value, index) =>
    createProposal({
      chainId: 1,
      safe,
      transaction: {
        ...proposal.transaction,
        nonce: String(38 - index),
        to: safe,
        value,
        safeTxGas: "0",
        baseGas: "0",
        data: encodeFunctionData({
          abi: parseAbi([
            "function swapOwner(address prevOwner,address oldOwner,address newOwner)",
          ]),
          functionName: "swapOwner",
          args: [
            numberToHex(1, { size: 20 }),
            alice.address,
            index === 0 ? bob.address : recipient,
          ],
        }),
      },
    }),
  ),
];
const mixedRows: SafeImportRow[] = mixedProposals.map((item, index) => ({
  proposal: item,
  approvalCandidates: [],
  examinedApprovals: 0,
  invalidApprovals: 0,
  unsupportedApprovals: 0,
  source: {
    isExecuted: true,
    isSuccessful: index !== 1,
    transactionHash: numberToHex(900 + index, { size: 32 }),
    blockNumber: String(900 + index),
    submissionDate: "2026-10-16T01:00:00Z",
    executionDate: `2026-10-16T01:${String(10 - index).padStart(2, "0")}:00Z`,
  },
}));
const mixedPages = [
  safeImportPageSchema.parse({
    ...sourcePage("pending"),
    chainId: 1,
    rows: [],
    examined: 0,
    hasMore: false,
    nextOffset: null,
  }),
  ...[0, 2].map((offset) =>
    safeImportPageSchema.parse({
      ...sourcePage("history"),
      chainId: 1,
      offset,
      rows: mixedRows.slice(offset, offset + 2),
      examined: 2,
      hasMore: offset === 0,
      nextOffset: offset === 0 ? 2 : null,
    }),
  ),
];
const mixedIncoming = safeTransferActivityPageSchema.parse({
  ...incomingPage(safe, "ok"),
  chainId: 1,
  sourceCount: 1,
  examined: 1,
  hasMore: false,
  partial: false,
  rows: [
    {
      type: "erc20",
      transactionHash: numberToHex(9010, { size: 32 }),
      executionDate: "2026-10-16T01:11:00Z",
      blockNumber: "9010",
      from: recipient,
      to: safe,
      value: "637383514000000000000000",
      identity: { kind: "log", logIndex: 0 },
      token: {
        address: mixedAssetAddress,
        metadata: {
          source: "safe-transaction-service",
          name: "Dai Stablecoin",
          symbol: "DAI",
          decimals: 18,
        },
      },
    },
  ],
});
const bookmark = { chainId: 31337, safe, name: "Treasury" };
const otherBookmark = { ...bookmark, safe: otherSafe, name: "Operations" };
const errors: string[] = [];
const external: string[] = [];
const measurements: unknown[] = [];
const headerMeasurements: unknown[] = [];
const ledger: { scenario: string; path: string; query: string; at: number }[] = [];
const reviewRefreshReads: { scenario: string; hash: string; query: string }[] = [];
const tokenSetupReads: { scenario: string; document: string; chainId: number; safe: string }[] = [];
const tokenSetupKeys = new Set<string>();
const expandedWindowOffsets = [6, 8, 10, 12, 14, 16, 18];
const expandedWindowReads = new Set<number>();
const mixedScenarios = new Set([1164, 1280, 390, 320].map((width) => `mixed-history-${width}`));
const matchedScenarios = new Set([1164, 1280, 390, 320].map((width) => `matched-scan-${width}`));
const densityScenarios = new Set([390, 1280].map((width) => `review-density-${width}`));
const dateScenarios = new Set([320, 390, 1280].map((width) => `source-dates-${width}`));
const repeatedTimeScenarios = new Set(
  [390, 1280].map((width) => `timeline-missing-times-${width}`),
);
const historyExportCaps = new Map([
  ["history-export-filter-390", 9],
  ["history-export-empty-390", 9],
  ["history-export-peer-scope-1280", 18],
]);
let incomingJob = 0;
const incomingJobs = new Map<string, { scenario: Scenario; safe: string; expiresAt: string }>();
// Each additional context has its own predeclared bound; the original 230/41
// budgets below exclude only these exact names and remain unchanged.
const cancellationCaps = new Map<string, number>([
  ["rejection-current-390", 8],
  ["rejection-current-1280", 6],
  ["rejection-future", 6],
  ["rejection-consumed", 6],
  ["rejection-mismatch", 6],
  ["rejection-held-cancel", 6],
  ["rejection-held-home", 6],
  ["rejection-held-generation", 6],
  ["rejection-duplicate", 5],
]);
function expandedWindow(entry: { scenario: string; path: string; query: string }) {
  const query = new URLSearchParams(entry.query);
  return (
    entry.scenario === "initial-and-retained" &&
    entry.path === "/api/safe-import" &&
    query.get("chainId") === "31337" &&
    query.get("safe") === safe &&
    query.get("kind") === "pending" &&
    expandedWindowOffsets.includes(Number(query.get("offset")))
  );
}
let fixturePage = 0;
const wallet: unknown[] = [];
const discoveryWallet: string[] = [];
type Mode = "current" | "future" | "consumed" | "removed" | "unknown" | "mismatch";
interface Scenario {
  name: string;
  mode: Mode;
  status: SafeImportPage["status"];
  hold?: "source" | "inspect" | "draft";
  release?: () => void;
  entered?: boolean;
  discovery?: boolean;
  clock?: number;
  dateForegroundReturn?: boolean;
  inspected?: unknown[];
  inspectAborted?: boolean;
  publications?: boolean;
  incoming?: "partial" | "unavailable";
  mixedHistory?: boolean;
}
const sourceReads = (scenario: Scenario) =>
  ledger.filter((row) => row.scenario === scenario.name && row.path === "/api/safe-import");
const inspectReads = (scenario: Scenario) =>
  ledger.filter((row) => row.scenario === scenario.name && row.path === "/api/proposal/inspect");
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/blank") {
      response
        .writeHead(200, { "Content-Type": "text/html" })
        .end("<!doctype html><title>Storage controller</title>");
      return;
    }
    const file = resolve(
      dist,
      url.pathname === "/" ||
        (request.headers.accept?.includes("text/html") &&
          !url.pathname.startsWith("/api/") &&
          extname(url.pathname) === "")
        ? "index.html"
        : `.${url.pathname}`,
    );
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
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function importFeedbackPresentation(control: Locator, quiet: boolean) {
  const testId = await control.getAttribute("data-testid");
  assert.ok(testId);
  const snapshot = await control.page().waitForFunction(
    ({ testId: locatorTestId, quiet: expectQuiet }) => {
      const node = document.querySelector(`[data-testid="${locatorTestId}"]`);
      if (!node) return false;
      const text = node.textContent?.trim();
      if (
        expectQuiet &&
        (text !== "Transaction import checks finished. Each category shows what was available." ||
          node.querySelector(
            '[data-testid="cancel-activity-import"], [data-testid="continue-activity-import"]',
          ))
      )
        return false;
      const style = getComputedStyle(node),
        box = node.getBoundingClientRect();
      return {
        text,
        role: node.getAttribute("role"),
        hidden: node.closest('[hidden],[aria-hidden="true"]') !== null,
        position: style.position,
        width: box.width,
        height: box.height,
        overflow: style.overflow,
        clipPath: style.clipPath,
        display: style.display,
        visibility: style.visibility,
      };
    },
    { testId, quiet },
    { timeout: 10_000 },
  );
  const state = await snapshot.jsonValue();
  await snapshot.dispose();
  assert.ok(state);
  assert.ok(state.role === "status" || state.role === "alert");
  assert.equal(state.hidden, false);
  assert.notEqual(state.display, "none");
  assert.equal(state.visibility, "visible");
  if (quiet) {
    assert.equal(state.role, "status");
    assert.equal(
      state.text,
      "Transaction import checks finished. Each category shows what was available.",
    );
    assert.equal(state.position, "absolute");
    assert.equal(state.width, 1);
    assert.equal(state.height, 1);
    assert.equal(state.overflow, "hidden");
    assert.equal(state.clipPath, "inset(50%)");
  } else {
    assert.ok(state.width > 1 && state.height > 1, "Actionable import feedback stays visible");
    assert.notEqual(state.clipPath, "inset(50%)");
  }
  return state;
}
async function queueCountPresentation(page: Page, expected?: number) {
  const tab = page.getByTestId("activity-tab-pending");
  const badge = tab.locator(":scope > span[aria-label]");
  if (expected !== undefined) {
    assert.equal(await badge.count(), 1);
    assert.equal(await badge.innerText(), String(expected));
    assert.equal(await badge.getAttribute("aria-label"), `${expected} active imported proposals`);
    assert.equal(await tab.getAttribute("aria-describedby"), null);
    return;
  }
  assert.equal(await badge.count(), 0, "Unobserved Pending never looks like observed zero");
  assert.equal(await tab.and(page.getByRole("tab", { name: "Queue", exact: true })).count(), 1);
  const description = await tab.evaluate((node) => {
    const id = node.getAttribute("aria-describedby"),
      descriptionNode = id ? document.getElementById(id) : null;
    const box = descriptionNode?.getBoundingClientRect(),
      style = descriptionNode ? getComputedStyle(descriptionNode) : null;
    return {
      unique:
        !!id &&
        [...document.querySelectorAll("[id]")].filter((element) => element.id === id).length === 1,
      sibling:
        !!descriptionNode &&
        !node.contains(descriptionNode) &&
        !descriptionNode.closest('[role="tablist"]'),
      text: descriptionNode?.textContent?.trim(),
      position: style?.position,
      width: box?.width,
      height: box?.height,
      clipPath: style?.clipPath,
    };
  });
  assert.equal(description.unique && description.sibling, true);
  assert.equal(
    description.text,
    "Queue count is unavailable from the imported snapshots for this Safe.",
  );
  assert.equal(description.position, "absolute");
  assert.equal(description.width, 1);
  assert.equal(description.height, 1);
  assert.equal(description.clipPath, "inset(50%)");
}
async function waitForQuiet(page: Page) {
  await page.waitForFunction(() => {
    const panel = document.querySelector("[data-testid=safe-activity]");
    return !panel || panel.getAttribute("aria-busy") === "false";
  });
  await frames(page);
}
function mixedHistoryStage(scenario: Scenario, stage: string) {
  if (!scenario.mixedHistory) return;
  console.log(
    JSON.stringify({
      scenario: scenario.name,
      stage,
      at: Date.now(),
      reads: ledger.filter((entry) => entry.scenario === scenario.name),
    }),
  );
}
async function start(
  context: BrowserContext,
  scenario: Scenario,
  seed: "none" | "saved" | "corrupt" = "saved",
  seedPages: SafeImportPage[] = initialPages,
  automatic = false,
) {
  const selectedChainId = scenario.mixedHistory ? 1 : 31337;
  const selectedBookmark = scenario.mixedHistory ? { ...bookmark, chainId: 1 } : bookmark;
  const page = await context.newPage();
  if (scenario.clock !== undefined) await page.clock.install({ time: scenario.clock });
  const fixturePageId = ++fixturePage;
  let documentRevision = 0;
  page.on("request", (request) => {
    // Client-side routes retain this document's automatic-read budget.
    if (
      request.isNavigationRequest() &&
      request.frame() === page.mainFrame() &&
      request.resourceType() === "document"
    )
      documentRevision += 1;
  });
  page.setDefaultTimeout(10_000);
  if (cancellationCaps.has(scenario.name)) {
    page.on("requestfailed", (request) => {
      if (new URL(request.url()).pathname === "/api/proposal/inspect")
        scenario.inspectAborted = true;
    });
  }
  page.on("pageerror", (error) =>
    errors.push(`${scenario.name} (${new URL(page.url()).pathname}): ${error.message}`),
  );
  await page.exposeFunction("unexpectedActivityWallet", (input: unknown) => {
    if (
      scenario.discovery &&
      input &&
      typeof input === "object" &&
      "method" in input &&
      typeof input.method === "string"
    ) {
      discoveryWallet.push(input.method);
      if (input.method === "eth_chainId") return "0x7a69";
      if (input.method === "eth_accounts" || input.method === "eth_requestAccounts")
        return [alice.address];
    }
    wallet.push(input);
    throw new Error("Activity import must not query a wallet");
  });
  await page.addInitScript((theme) => {
    if (theme !== undefined) localStorage.setItem("safu.theme", theme);
    Reflect.set(window, "ethereum", {
      on() {},
      removeListener() {},
      request(input: unknown) {
        const bridge: unknown = Reflect.get(window, "unexpectedActivityWallet");
        if (typeof bridge !== "function") throw new Error("Missing test bridge");
        return bridge(input);
      },
    });
  }, requestedTheme);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/safe-extensions") {
      assert.equal(route.request().method(), "GET", "Extension observations are reads");
      assert.equal(scenario.name, "corrupt-store");
      assert.equal(ledger.filter((entry) => entry.path === "/api/safe-extensions").length, 0);
      ledger.push({
        scenario: scenario.name,
        path: url.pathname,
        query: url.search,
        at: Date.now(),
      });
      return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
    }
    const refreshedHash = /^\/api\/safe-import\/transactions\/(0x[0-9a-f]{64})$/.exec(
      url.pathname,
    )?.[1];
    if (refreshedHash) {
      assert.equal(
        repeatedTimeScenarios.has(scenario.name),
        false,
        "Audit disclosures add no reads",
      );
      assert.equal(
        cancellationCaps.has(scenario.name),
        false,
        "Rejection does not refresh source approvals",
      );
      assert.equal(route.request().method(), "GET");
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.ok([safe, otherSafe].includes(url.searchParams.get("safe") ?? ""));
      assert.equal([...url.searchParams.keys()].length, 2);
      assert.ok(
        reviewRefreshReads.length < 64,
        "Review detail refreshes have their own finite fixture budget",
      );
      reviewRefreshReads.push({ scenario: scenario.name, hash: refreshedHash, query: url.search });
      if (scenario.name === "fresh-detail-review") {
        assert.equal(refreshedHash, deeperProposal.safeTxHash);
        return route.fulfill({
          json: {
            schemaVersion: "safu.safe-import-transaction.v1",
            chainId: 31337,
            safe,
            safeTxHash: deeperProposal.safeTxHash,
            source: "safe-transaction-service",
            retrievedAt: new Date().toISOString(),
            status: "ok",
            row: deeperFreshRow,
          },
        });
      }
      return route.fulfill({
        status: 404,
        json: {
          error: {
            code: "not_found",
            message: "Retained-only fixture; use the exact retained record.",
          },
        },
      });
    }
    const cancellationCap = cancellationCaps.get(scenario.name);
    if (repeatedTimeScenarios.has(scenario.name)) {
      const setup = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.equal(route.request().method(), "GET");
      assert.ok(
        ["/api/chains", "/api/safe", "/api/balance", "/api/token-discovery"].includes(url.pathname),
      );
      assert.ok(setup.length < 5, "Each repeated-time context has five setup reads only");
      assert.ok(ledger.filter((entry) => repeatedTimeScenarios.has(entry.scenario)).length < 10);
      assert.ok(
        setup.filter((entry) => entry.path === url.pathname).length <
          (url.pathname === "/api/chains" ? 2 : 1),
      );
      if (url.pathname === "/api/chains") assert.equal(url.search, "");
      else {
        if (url.pathname === "/api/token-discovery") unsupportedTokenDiscoveryFixture(url);
        else assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId"]);
        assert.equal(url.searchParams.get("chainId"), "31337");
        assert.equal(
          url.searchParams.get(url.pathname === "/api/token-discovery" ? "safe" : "address"),
          safe,
        );
      }
    } else if (scenario.name === "fresh-detail-review") {
      const previous = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.ok(
        [
          "/api/chains",
          "/api/safe",
          "/api/balance",
          "/api/token-discovery",
          "/api/proposal/inspect",
        ].includes(url.pathname),
      );
      assert.ok(
        previous.length < 6,
        "Fresh detail Review has only existing bounded setup and one inspection",
      );
      assert.ok(
        previous.filter((entry) => entry.path === url.pathname).length <
          (url.pathname === "/api/chains" ? 2 : 1),
      );
    } else if (mixedScenarios.has(scenario.name)) {
      const previous = ledger.filter((entry) => entry.scenario === scenario.name);
      const requestDetails = JSON.stringify({
        method: route.request().method(),
        path: url.pathname,
        query: url.search,
        previousTotal: previous.length,
        previousPath: previous.filter((entry) => entry.path === url.pathname).length,
        previous,
      });
      const known = [
        "/api/chains",
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/token",
        "/api/import-jobs",
        "/api/contract-abi",
        "/api/function-signatures",
      ];
      assert.ok(
        known.includes(url.pathname) ||
          /^\/api\/import-jobs\/[a-f0-9]{64}(?:\/transfers)?$/.test(url.pathname),
        `Mixed History has only its named setup reads: ${requestDetails}`,
      );
      assert.ok(
        previous.length < 12,
        `Mixed History setup is bounded separately from the original campaign: ${requestDetails}`,
      );
      assert.ok(
        previous.filter((entry) => entry.path === url.pathname).length <
          (["/api/chains", "/api/contract-abi"].includes(url.pathname) ? 2 : 1),
        `No repeated setup/evidence/source request: ${requestDetails}`,
      );
      assert.equal(
        route.request().method(),
        url.pathname === "/api/import-jobs"
          ? "POST"
          : /^\/api\/import-jobs\/[a-f0-9]{64}$/.test(url.pathname)
            ? "DELETE"
            : "GET",
      );
    } else if (matchedScenarios.has(scenario.name)) {
      const previous = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.ok(
        ["/api/chains", "/api/safe", "/api/balance", "/api/token-discovery"].includes(url.pathname),
      );
      assert.ok(previous.length < 5, "Matched scan keeps at most five setup reads");
      assert.ok(
        previous.filter((entry) => entry.path === url.pathname).length <
          (url.pathname === "/api/chains" ? 2 : 1),
      );
    } else if (cancellationCap !== undefined) {
      const allowed = [
        "/api/chains",
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/proposal/inspect",
      ];
      assert.ok(
        allowed.includes(url.pathname),
        "Rejection never fetches indexed proposals or submits transactions",
      );
      const previous = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.ok(
        previous.length < cancellationCap,
        `Bounded rejection scenario ${scenario.name}: ${JSON.stringify(previous)}`,
      );
      assert.ok(
        previous.filter((entry) => entry.path === url.pathname).length <
          (url.pathname === "/api/chains" || url.pathname === "/api/balance" ? 2 : 1),
        "No implicit rejection retry or duplicate account read",
      );
      assert.equal(
        route.request().method(),
        url.pathname === "/api/proposal/inspect" ? "POST" : "GET",
      );
      if (url.pathname === "/api/token-discovery") unsupportedTokenDiscoveryFixture(url);
    } else if (densityScenarios.has(scenario.name)) {
      assert.ok(
        [
          "/api/chains",
          "/api/safe",
          "/api/balance",
          "/api/token-discovery",
          "/api/proposal/inspect",
          "/api/proposal/simulate-draft",
          "/api/publications/config",
        ].includes(url.pathname),
      );
      assert.ok(
        ledger.filter((entry) => entry.scenario === scenario.name).length <
          (scenario.name === "review-density-390" ? 8 : 7),
        "Bounded setup, one publisher config, one Review inspection and one explicit narrow-screen draft refusal",
      );
    } else if (dateScenarios.has(scenario.name)) {
      assert.ok(
        ["/api/chains", "/api/safe", "/api/balance", "/api/token-discovery"].includes(url.pathname),
      );
      const previous = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.ok(
        previous.length < (scenario.dateForegroundReturn ? 6 : 5),
        `Exactly bounded setup for each new dates scenario: ${JSON.stringify([...previous, { path: url.pathname, query: url.search }])}`,
      );
      assert.ok(
        previous.filter((entry) => entry.path === url.pathname).length <
          (url.pathname === "/api/chains" ||
          (url.pathname === "/api/balance" && scenario.dateForegroundReturn)
            ? 2
            : 1),
        "Dates add no requests; returning to foreground retains the existing one-balance refresh",
      );
    } else if (historyExportCaps.has(scenario.name)) {
      const allowed = [
        "/api/chains",
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/import-jobs",
      ];
      assert.ok(
        allowed.some((path) => url.pathname === path || url.pathname.startsWith(`${path}/`)),
        "Observed-History export uses only existing account and incoming-source reads",
      );
      assert.ok(
        ledger.filter((entry) => entry.scenario === scenario.name).length <
          (historyExportCaps.get(scenario.name) ?? 0),
        "Observed-History export keeps its existing source work bounded",
      );
    } else if (url.pathname === "/api/token-discovery") {
      unsupportedTokenDiscoveryFixture(url); // Exact first-page keys; no cursor or malformed query.
      assert.equal(url.searchParams.get("chainId"), "31337");
      const requested = url.searchParams.get("safe");
      assert.ok(requested === safe || requested === otherSafe);
      const document = `${fixturePageId}:${documentRevision}`;
      const key = `${document}:31337:${requested}`;
      assert.equal(
        tokenSetupKeys.has(key),
        false,
        "No duplicate asset setup for the same document/account",
      );
      assert.ok(tokenSetupReads.length < 41, "Bounded separately measured automatic asset setup");
      tokenSetupKeys.add(key);
      tokenSetupReads.push({ scenario: scenario.name, document, chainId: 31337, safe: requested });
    } else if (expandedWindow({ scenario: scenario.name, path: url.pathname, query: url.search })) {
      const offset = Number(url.searchParams.get("offset"));
      assert.equal(expandedWindowReads.has(offset), false, "No duplicate newly supported cursor");
      assert.ok(
        expandedWindowReads.size < 7,
        "Only the seven pages added by the shared ten-page bound",
      );
      expandedWindowReads.add(offset);
    } else {
      const existingClassReads = ledger.filter(
        (entry) =>
          entry.path !== "/api/token-discovery" &&
          entry.path !== "/api/safe-extensions" &&
          !expandedWindow(entry) &&
          !dateScenarios.has(entry.scenario) &&
          !repeatedTimeScenarios.has(entry.scenario) &&
          !cancellationCaps.has(entry.scenario) &&
          !historyExportCaps.has(entry.scenario) &&
          !densityScenarios.has(entry.scenario) &&
          !matchedScenarios.has(entry.scenario) &&
          !mixedScenarios.has(entry.scenario) &&
          entry.scenario !== "fresh-detail-review",
      ).length;
      assert.ok(
        existingClassReads < 230,
        `Original non-asset work remains bounded: ${existingClassReads}; automatic asset setup: ${tokenSetupReads.length}; next ${scenario.name}/${url.pathname}`,
      );
    }
    ledger.push({ scenario: scenario.name, path: url.pathname, query: url.search, at: Date.now() });
    if (url.pathname === "/api/chains")
      return route.fulfill({
        headers: {
          ...(scenario.publications ? { "X-Safu-Publications": "1" } : {}),
          ...(scenario.incoming ? { "X-Safu-Background-Imports": "1" } : {}),
        },
        json: {
          chains: [
            {
              chainId: selectedChainId,
              name: "Local fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    if (url.pathname === "/api/publications/config") {
      assert.equal(scenario.publications, true);
      assert.equal(url.searchParams.get("chainId"), "31337");
      return route.fulfill({
        json: {
          schemaVersion: "safu.publication-config.v1",
          mode: "local-only",
          deployment: {
            schemaVersion: "safu.publishers.v1",
            chainId: selectedChainId,
            proposalPublisher: {
              address: "0x1111111111111111111111111111111111111111",
              runtimeHash: numberToHex(101, { size: 32 }),
              deploymentBlock: "101",
              deploymentBlockHash: numberToHex(201, { size: 32 }),
            },
            approvalPublisher: {
              address: "0x2222222222222222222222222222222222222222",
              runtimeHash: numberToHex(102, { size: 32 }),
              deploymentBlock: "102",
              deploymentBlockHash: numberToHex(202, { size: 32 }),
            },
            policy: { confirmations: 2, maxBlocksPerJob: 100 },
          },
          archiveAvailable: false,
          discoveryAvailable: false,
        },
      });
    }
    const requestedSafe = url.searchParams.get("address") ?? safe;
    const state = {
      chainId: selectedChainId,
      safe: requestedSafe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: scenario.mixedHistory
        ? "41"
        : scenario.mode === "future"
          ? "6"
          : scenario.mode === "consumed"
            ? "8"
            : "7",
      owners:
        scenario.mode === "removed"
          ? [alice.address, outsider.address]
          : [alice.address, bob.address],
      threshold: 2,
    };
    if (url.pathname === "/api/safe") return route.fulfill({ json: state });
    if (url.pathname === "/api/balance")
      return route.fulfill({
        json: {
          chainId: selectedChainId,
          safe: requestedSafe,
          blockNumber: "123",
          balance: "3000000000000000000",
        },
      });
    if (scenario.mixedHistory && url.pathname === "/api/token") {
      assert.deepEqual([...url.searchParams.entries()].sort(), [
        ["address", safe],
        ["chainId", "1"],
        ["token", mixedAssetAddress],
      ]);
      return route.fulfill({
        json: {
          chainId: 1,
          safe,
          token: mixedAssetAddress,
          blockNumber: "123",
          blockHash: numberToHex(123, { size: 32 }),
          balance: "1000000000000000000000000",
          decimals: 18,
          symbol: "DAI",
        },
      });
    }
    if (scenario.mixedHistory && url.pathname === "/api/contract-abi") {
      assert.equal(url.searchParams.get("chainId"), "1");
      assert.equal(url.searchParams.get("address"), mixedTarget);
      assert.deepEqual(
        [...url.searchParams.keys()].sort(),
        url.searchParams.has("mode") ? ["address", "chainId", "mode"] : ["address", "chainId"],
      );
      if (url.searchParams.has("mode"))
        assert.equal(url.searchParams.get("mode"), "implementation");
      return route.fulfill({
        status: 404,
        json: {
          error: {
            code: "contract_abi_unavailable",
            message: "No source-associated ABI in this controlled fixture.",
          },
        },
      });
    }
    if (scenario.mixedHistory && url.pathname === "/api/function-signatures") {
      assert.deepEqual(
        [...url.searchParams.entries()],
        [["selector", toFunctionSelector(mixedClaimSignature)]],
      );
      return route.fulfill({
        json: {
          schemaVersion: "safu.function-signatures.v1",
          selector: toFunctionSelector(mixedClaimSignature),
          source: "4byte.directory",
          retrievedAt: "2026-10-16T02:00:00Z",
          complete: true,
          signatures: [{ signature: mixedClaimSignature, sourceRecordId: "1" }],
        },
      });
    }
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    if (url.pathname === "/api/import-jobs") {
      assert.ok(scenario.incoming);
      assert.equal(route.request().method(), "POST");
      const input: unknown = route.request().postDataJSON();
      assert.ok(input && typeof input === "object" && "safe" in input);
      const requested = String(input.safe);
      assert.deepEqual(input, {
        chainId: selectedChainId,
        safe: requested,
        purpose: "visible-incoming-transfers",
      });
      assert.ok(requested === safe || requested === otherSafe);
      const jobId = (++incomingJob).toString(16).padStart(64, "0");
      const expiresAt = new Date(Date.now() + 600_000).toISOString();
      incomingJobs.set(jobId, { scenario, safe: requested, expiresAt });
      return route.fulfill({
        status: 201,
        json: {
          jobId,
          capability: "11111111-1111-4111-8111-111111111111",
          scope: { chainId: selectedChainId, safe: requested },
          expiresAt,
        },
      });
    }
    const incomingMatch = /^\/api\/import-jobs\/([0-9a-f]{64})(?:\/transfers)?$/.exec(url.pathname);
    if (incomingMatch) {
      assert.equal(
        route.request().headers().authorization,
        "Bearer 11111111-1111-4111-8111-111111111111",
      );
      const job = incomingJobs.get(incomingMatch[1] ?? "");
      assert.ok(job && job.scenario === scenario);
      if (route.request().method() === "DELETE") return route.fulfill({ status: 204 });
      assert.equal(url.pathname.endsWith("/transfers"), true);
      const transfersPage = scenario.mixedHistory
        ? mixedIncoming
        : incomingPage(job.safe, scenario.incoming === "unavailable" ? "unavailable" : "ok");
      return route.fulfill({
        json: {
          schemaVersion: "safu.import-job.v1",
          scope: { chainId: selectedChainId, safe: job.safe },
          state: "complete",
          expiresAt: job.expiresAt,
          page: transfersPage,
        },
      });
    }
    if (scenario.discovery && url.pathname === "/api/discovery/chains")
      return route.fulfill({ json: { chainIds: [31337] } });
    if (scenario.discovery && url.pathname === "/api/discovery")
      return route.fulfill({
        json: {
          owner: alice.address,
          chainId: 31337,
          status: "ok",
          safes: [safe, otherSafe],
          nextOffset: null,
        },
      });
    if (scenario.discovery && url.pathname === "/api/import/verify")
      return route.fulfill({
        json: {
          owner: alice.address,
          results: [safe, otherSafe].map((entrySafe) => ({
            chainId: 31337,
            safe: entrySafe,
            status: "verified",
            state: { ...state, safe: entrySafe },
          })),
        },
      });
    if (url.pathname === "/api/safe-import") {
      const query = safeImportQuerySchema.parse(
        Object.fromEntries(
          [...url.searchParams].map(([key, value]) => [
            key,
            key === "chainId" || key === "offset" ? Number(value) : value,
          ]),
        ),
      );
      assert.ok(query.safe === safe || query.safe === otherSafe);
      if (scenario.hold === "source") {
        scenario.entered = true;
        await new Promise<void>((done) => {
          scenario.release = done;
        });
      }
      const result = scopedPage(query.safe, query.kind, query.offset);
      // Both unsupported categories are observed now. Their refusal status
      // stays unchanged; an old retrieval clock would admit a separate refresh.
      if (scenario.name === "unsupported-categories" && query.offset === 0)
        result.retrievedAt = new Date().toISOString();
      // Successful retry/resume captures are observed now, not at their old
      // event dates. Failed/quota/late A pages keep their exact original bytes.
      if (
        scenario.status === "ok" &&
        query.chainId === 31337 &&
        query.offset === 0 &&
        ((scenario.name === "empty-failure-quota" && query.safe === safe) ||
          (query.safe === otherSafe &&
            [
              "protected-recovery-other-safe",
              "deleted-inflight-retains-other-queue",
              "deleted-inflight-retains-other-queue-read-error",
            ].includes(scenario.name)))
      )
        result.retrievedAt = new Date().toISOString();
      // Pagination/retention tests reuse both initial observations. Their
      // historical event dates do not make a just-retrieved History head stale.
      if (scenario.name === "initial-and-retained" && query.offset === 0)
        result.retrievedAt = new Date().toISOString();
      // This generation-fence case observes the replacement now. Its fixed
      // event dates remain historical; a stale retrieval would independently
      // admit the regular History refresh exercised by visible-queue-refresh.
      if (
        scenario.name === "orphan-readded-during-lock" &&
        query.safe === otherSafe &&
        query.kind === "history" &&
        query.offset === 0
      )
        result.retrievedAt = new Date().toISOString();
      return route.fulfill({
        json:
          scenario.status === "ok"
            ? result
            : {
                ...result,
                status: scenario.status,
                rows: [],
                examined: 0,
                nextOffset: null,
                hasMore: false,
              },
      });
    }
    if (densityScenarios.has(scenario.name) && url.pathname === "/api/proposal/simulate-draft") {
      assert.equal(scenario.name, "review-density-390");
      assert.equal(scenario.hold, "draft");
      assert.equal(
        ledger.filter((entry) => entry.scenario === scenario.name && entry.path === url.pathname)
          .length,
        1,
      );
      scenario.entered = true;
      await new Promise<void>((done) => {
        scenario.release = done;
      });
      return route.fulfill({
        status: 503,
        json: { error: { code: "draft_rpc_failed", message: "Draft preview unavailable." } },
      });
    }
    if (url.pathname === "/api/proposal/inspect") {
      const next = parseProposal(route.request().postDataJSON());
      if (cancellationCaps.has(scenario.name)) {
        assert.deepEqual(
          next,
          cancellation,
          "Actual POST must carry exactly the new canonical cancellation",
        );
        (scenario.inspected ??= []).push(next);
      }
      if (scenario.hold === "inspect") {
        scenario.entered = true;
        await new Promise<void>((done) => {
          scenario.release = done;
        });
      }
      if (scenario.mode === "unknown")
        return route.fulfill({
          status: 503,
          json: { error: { code: "busy", message: "Account check unavailable." } },
        });
      return route.fulfill({
        json: {
          ...state,
          contractHash:
            scenario.mode === "mismatch" ? numberToHex(1, { size: 32 }) : next.safeTxHash,
          nonceMatches: next.transaction.nonce === state.nonce,
        },
      });
    }
    errors.push(`Unexpected API ${url.pathname}`);
    return route.fulfill({
      status: 404,
      json: { error: { code: "not_found", message: "Unexpected fixture request" } },
    });
  });
  // Finish the first document's setup before seeding and replacing that document.
  const initialChains = page.waitForResponse(
    (response) => new URL(response.url()).pathname === "/api/chains" && response.ok(),
  );
  mixedHistoryStage(scenario, "initial-navigation");
  await page.goto(origin);
  if (requestedTheme !== undefined)
    assert.equal(await page.locator("html").getAttribute("data-theme"), requestedTheme);
  mixedHistoryStage(scenario, "initial-chains-completion");
  await (await initialChains).finished();
  mixedHistoryStage(scenario, "initial-chains-complete");
  if (seed !== "none") {
    await page.evaluate(
      (input) => {
        localStorage.setItem(
          input.bookmarkKey,
          JSON.stringify({ schemaVersion: input.bookmarkKey, safes: [input.bookmark] }),
        );
        localStorage.setItem(
          input.activityKey,
          input.seed === "corrupt"
            ? "{broken"
            : JSON.stringify({
                schemaVersion: "safu.safe-activity.v3",
                generation: "legacy",
                pages: input.initialPages,
                scopes: [
                  {
                    chainId: input.bookmark.chainId,
                    safe: input.bookmark.safe,
                    epoch: "legacy",
                    automatic: input.automatic,
                  },
                ],
              }),
        );
      },
      {
        bookmarkKey,
        activityKey,
        bookmark: selectedBookmark,
        initialPages: seedPages,
        seed,
        automatic,
      },
    );
    const seededChains = automatic
      ? page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/chains" && response.ok(),
        )
      : undefined;
    mixedHistoryStage(scenario, "seeded-navigation");
    await page.reload();
    mixedHistoryStage(scenario, "seeded-chains-completion");
    await (await seededChains)?.finished();
    mixedHistoryStage(scenario, "seeded-chains-complete");
  }
  await page.getByTestId("home-view").waitFor();
  await frames(page);
  return page;
}
async function openSaved(page: Page, name = "Treasury") {
  const target = name === "Treasury" ? bookmark : otherBookmark;
  const accountPath = `/safes/${target.chainId}/${target.safe}`;
  const path = new URL(page.url()).pathname;
  if (path !== accountPath && !path.startsWith(`${accountPath}/`))
    await page.getByTestId("saved-safe-card").filter({ hasText: name }).click();
  await openActivityCategory(page);
  await page.getByTestId("safe-activity").waitFor();
  await frames(page);
}
async function downloadObservedHistory(page: Page, scenario: Scenario) {
  const before = ledger.filter((entry) => entry.scenario === scenario.name).length;
  const pending = page.waitForEvent("download");
  void pending.catch(() => undefined);
  await page.getByTestId("download-observed-history").click();
  const outcome = await Promise.race([
    pending,
    page
      .getByTestId("history-export-error")
      .waitFor()
      .then(() => undefined),
  ]);
  if (!outcome)
    assert.fail(
      `History export refused after valid fixture setup: ${await page.getByTestId("history-export-error").innerText()}`,
    );
  const path = await outcome.path();
  assert.ok(path);
  const text = await readFile(path, "utf8");
  assert.equal(text.endsWith("\n"), false, "The measured compact JSON is downloaded exactly");
  assert.ok(
    Buffer.byteLength(text, "utf8") <= OBSERVED_HISTORY_EXPORT_MAX_BYTES,
    "The downloaded History export stays within its exact byte bound",
  );
  const parsed = observedHistoryExportSchema.parse(JSON.parse(text));
  assert.equal(
    ledger.filter((entry) => entry.scenario === scenario.name).length,
    before,
    "Downloading observed History adds no API work",
  );
  return parsed;
}
const timelineScreenshots = new Set<number>();
async function review(page: Page) {
  await page
    .locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`)
    .getByTestId("open-imported-proposal")
    .click();
  await page.getByTestId("transaction-review").waitFor();
  await page.waitForFunction(
    () => document.querySelector("[data-testid=approval-count]")?.textContent?.trim() === "2 / 2",
  );
  const timeline = page.getByTestId("transaction-timeline");
  assert.equal(await timeline.getByRole("heading", { name: "Audit log", exact: true }).count(), 1);
  assert.equal(await timeline.getByTestId("timeline-verified-signature").count(), 2);
  assert.deepEqual(
    await timeline
      .locator("time")
      .evaluateAll((elements) => elements.map((element) => element.getAttribute("datetime"))),
    ["2026-10-16T01:00:00Z", "2026-10-16T01:00:01.000Z", "2026-10-16T01:00:02.000Z"],
  );
  assert.equal(await timeline.getByText("Approval reported", { exact: true }).count(), 0);
  assert.equal(await page.locator(".review-approvals").getByTestId("execution-actions").count(), 1);
  assert.equal(await timeline.getByTestId("execution-actions").count(), 0);
  assert.equal(await timeline.getByTestId("owner-approval").count(), 0);
  assert.match(
    await page.locator(".review-approvals").getByTestId("review-approval-status").innerText(),
    /block 123/,
  );
  assert.match(
    await page.locator(".review-approvals").getByTestId("review-approval-status").innerText(),
    /^Current owners checked at block \d+\.$/,
  );
  assert.doesNotMatch(
    await page.locator(".review-approvals").getByTestId("review-approval-status").innerText(),
    /2 \/ 2/,
  );
  assert.equal(
    await timeline.getByTitle(alice.address, { exact: true }).count(),
    2,
    "Reported creator and checked signer remain separate events",
  );
  assert.equal(await timeline.getByTitle(bob.address, { exact: true }).count(), 1);
  const actor = timeline.locator(".transaction-timeline-actor").first();
  const trigger = actor.locator("summary");
  await trigger.focus();
  await page.keyboard.press("Enter");
  assert.equal(await actor.locator(":scope > code").isVisible(), true);
  assert.equal(await actor.locator(":scope > code").textContent(), alice.address);
  await page.keyboard.press("Enter");
  assert.equal(await actor.locator(":scope > code").isVisible(), false);
  const width = page.viewportSize()?.width;
  if (output && width !== undefined && !timelineScreenshots.has(width)) {
    await page.screenshot({
      path: resolve(output, `timeline-review-${width}.png`),
      fullPage: true,
    });
    timelineScreenshots.add(width);
  }
}
async function fields(page: Page) {
  await revealExactTransactionFields(page);
  await Object.entries(proposal.transaction).reduce<Promise<void>>(async (step, [name, value]) => {
    await step;
    const field = page.getByTestId(`review-${name}`);
    assert.equal(await field.isVisible(), true, `Signed ${name} remains visible`);
    assert.equal(
      name === "data" ? await field.inputValue() : (await field.textContent())?.trim(),
      name === "operation" ? "0 · CALL" : String(value),
    );
  }, Promise.resolve());
  assert.equal(
    (await page.getByTestId("proposal-hash").textContent())?.trim(),
    proposal.safeTxHash,
  );
}
async function pause(milliseconds = 750) {
  await new Promise<void>((done) => setTimeout(done, milliseconds));
}
async function installPageQuota(page: Page) {
  await page.evaluate((key) => {
    Reflect.set(window, "activityQuota", true);
    const originalSet = Storage.prototype.setItem;
    const originalGet = Storage.prototype.getItem;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && Reflect.get(window, "activityQuota")) {
        const before: unknown = JSON.parse(originalGet.call(this, key) ?? '{"pages":[]}');
        const next: unknown = JSON.parse(value);
        const beforePages =
          before &&
          typeof before === "object" &&
          "entries" in before &&
          Array.isArray(before.entries)
            ? before.entries.map((entry: unknown) =>
                entry && typeof entry === "object" && "page" in entry ? entry.page : null,
              )
            : before && typeof before === "object" && "pages" in before
              ? before.pages
              : [];
        const nextPages =
          next && typeof next === "object" && "entries" in next && Array.isArray(next.entries)
            ? next.entries.map((entry: unknown) =>
                entry && typeof entry === "object" && "page" in entry ? entry.page : null,
              )
            : [];
        if (JSON.stringify(beforePages) !== JSON.stringify(nextPages))
          throw new DOMException("Controlled accepted-page quota", "QuotaExceededError");
      }
      originalSet.call(this, name, value);
    };
  }, activityKey);
}
async function seedActivity(page: Page, pages: SafeImportPage[]) {
  await page.evaluate(
    (input) => {
      localStorage.setItem(
        input.bookmarkKey,
        JSON.stringify({ schemaVersion: input.bookmarkKey, safes: input.bookmarks }),
      );
      localStorage.setItem(
        input.activityKey,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v3",
          generation: "legacy",
          pages: input.pages,
          scopes: input.bookmarks.map((scope) => ({
            chainId: scope.chainId,
            safe: scope.safe,
            epoch: "legacy",
            automatic: false,
          })),
        }),
      );
    },
    { bookmarkKey, activityKey, bookmarks: [bookmark, otherBookmark], pages },
  );
  await page.reload();
}
async function activityReadFault(page: Page, enabled: boolean) {
  await page.evaluate(
    (input) => {
      if (!Reflect.get(window, "activityReadFaultInstalled")) {
        const original = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          if (name === input.key && Reflect.get(window, "activityReadFault"))
            throw new DOMException("Controlled storage read", "SecurityError");
          return original.call(this, name);
        };
        Reflect.set(window, "activityReadFaultInstalled", true);
      }
      Reflect.set(window, "activityReadFault", input.enabled);
      window.dispatchEvent(new StorageEvent("storage", { key: input.key }));
    },
    { key: activityKey, enabled },
  );
  await frames(page);
}

async function mixedHistoryGeometry(
  page: Page,
  checkpoint: {
    scenario: string;
    theme: "dark" | "light";
    width?: number;
    containerTarget?: number;
    setupReads?: number;
  },
) {
  const geometry = await page.getByTestId("safe-activity-history").evaluate((history) => {
    const measure = {
      box(node: Element | null) {
        if (!node) throw new Error("Mixed History is missing a measured row part");
        const rect = node.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
      },
      lines(node: Element) {
        const range = document.createRange();
        range.selectNodeContents(node);
        return [...range.getClientRects()]
          .filter((rect) => rect.width > 0 && rect.height > 0)
          .map((rect) => ({
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          }));
      },
    };
    const panel = history.closest("[data-testid=safe-activity]");
    if (!panel) throw new Error("Missing activity query container");
    const panelStyle = getComputedStyle(panel);
    const containerWidth =
      panel.getBoundingClientRect().width -
      parseFloat(panelStyle.paddingLeft) -
      parseFloat(panelStyle.paddingRight) -
      parseFloat(panelStyle.borderLeftWidth) -
      parseFloat(panelStyle.borderRightWidth);
    const rows = [
      ...history.querySelectorAll(
        "[data-testid=safe-activity-row], [data-testid=incoming-transfer-row]",
      ),
    ].map((row) => {
      const incoming = row.getAttribute("data-testid") === "incoming-transfer-row";
      const title = row.querySelector(
        incoming ? ".incoming-transfer-from > span:first-child" : ".safe-activity-kind",
      );
      const amount = row.querySelector(
        incoming ? ".incoming-transfer-amount" : ".safe-activity-value",
      );
      const amountText = row.querySelector(
        incoming ? ".incoming-transfer-amount-label" : ".safe-activity-value > span:last-child",
      );
      const meta = row.querySelector(
        incoming ? ".incoming-transfer-summary > time" : ".safe-activity-row-meta",
      );
      const toggle = row.querySelector(
        incoming ? ".incoming-transfer-chevron" : "[data-testid=toggle-activity-details]",
      );
      const direction = title?.querySelector("svg");
      const summary = row.querySelector(
        incoming ? ".incoming-transfer-summary" : ".safe-activity-summary-toggle",
      );
      if (!title || !amountText || !direction || !summary)
        throw new Error("Mixed History title, amount or direction is missing");
      const titleWalker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
      let titleText: Node | null = titleWalker.nextNode();
      while (titleText && !(titleText.textContent ?? "").trim()) titleText = titleWalker.nextNode();
      if (!titleText) throw new Error("Missing visible title text");
      const titleRange = document.createRange();
      titleRange.selectNodeContents(titleText);
      const firstTitleRect = titleRange.getClientRects()[0];
      if (!firstTitleRect) throw new Error("Missing painted title text");
      return {
        kind: incoming ? "incoming" : "multisig",
        hash: row.getAttribute("data-proposal-hash"),
        row: measure.box(row),
        title: measure.box(title),
        titleTextX: firstTitleRect.left,
        direction: measure.box(direction),
        amount: measure.box(amount),
        amountText: amountText.textContent?.trim() ?? "",
        amountRects: measure.lines(amountText),
        meta: measure.box(meta),
        toggle: measure.box(toggle),
        interactive: measure.box(
          incoming ? row.querySelector(".incoming-transfer-summary") : toggle,
        ),
        summaryColumns: getComputedStyle(summary).gridTemplateColumns,
        addressTokens: [
          ...row.querySelectorAll(
            ".safe-activity-target .address-identity:not(.contact-match) > code, .incoming-transfer-from .address-identity:not(.contact-match) > code",
          ),
        ].map((node) => ({ text: node.textContent, rects: measure.lines(node) })),
        contactLabels: [
          ...row.querySelectorAll(
            ".safe-activity-target .address-identity.contact-match > strong, .incoming-transfer-from .address-identity.contact-match > strong",
          ),
        ].map((node) => ({
          text: node.textContent,
          box: measure.box(node),
          rects: measure.lines(node),
          whiteSpace: getComputedStyle(node).whiteSpace,
          overflow: getComputedStyle(node).overflowX,
          textOverflow: getComputedStyle(node).textOverflow,
        })),
      };
    });
    return {
      viewport: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      containerWidth,
      cssBranch:
        containerWidth > 800
          ? "over-800"
          : containerWidth >= 441
            ? "441-800"
            : containerWidth <= 440
              ? "up-to-440"
              : "between-440-and-441",
      rows,
    };
  });
  measurements.push({ ...checkpoint, geometry });
  assert.equal(geometry.rows.length, 5);
  assert.ok(
    geometry.documentWidth <= geometry.viewport + 1,
    `Mixed History document overflow: ${JSON.stringify(geometry)}`,
  );
  const incoming = geometry.rows.find((row) => row.kind === "incoming");
  assert.ok(incoming);
  assert.ok(incoming.row.height >= 72, "Incoming History keeps the shared72px row floor");
  for (const row of geometry.rows) {
    assert.ok(
      row.row.left >= -1 && row.row.right <= geometry.viewport + 1,
      "Every row fits the viewport",
    );
    assert.ok(
      row.interactive.width >= 44 && row.interactive.height >= 44,
      "The actual disclosure control keeps a 44px target",
    );
    if (row.amountText)
      assert.equal(row.amountRects.length, 1, `Whole amount stays atomic: ${row.amountText}`);
    for (const addressToken of row.addressTokens) {
      assert.equal(
        addressToken.rects.length,
        1,
        `Whole compact address stays atomic: ${addressToken.text}`,
      );
      assert.ok(
        addressToken.rects.every((rect) => rect.left >= -1 && rect.right <= geometry.viewport + 1),
      );
    }
    for (const label of row.contactLabels) {
      assert.equal(label.text, mixedContact);
      const firstRect = label.rects[0];
      assert.ok(firstRect, "Collapsed contact name is rendered");
      assert.ok(
        label.rects.every(
          (rect) =>
            Math.abs(rect.top - firstRect.top) <= 1 &&
            Math.abs(rect.bottom - firstRect.bottom) <= 1,
        ),
        "Collapsed contact name stays on one line",
      );
      assert.equal(label.whiteSpace, "nowrap");
      assert.equal(label.overflow, "hidden");
      assert.equal(label.textOverflow, "ellipsis");
      assert.ok(label.box.left >= -1 && label.box.right <= geometry.viewport + 1);
    }
    assert.ok(
      Math.abs(row.direction.left - incoming.direction.left) <= 2,
      "Incoming and multisig direction columns align",
    );
    assert.ok(
      Math.abs(row.titleTextX - incoming.titleTextX) <= 2,
      "Incoming and multisig title text aligns",
    );
    assert.ok(
      Math.abs(
        (row.toggle.left + row.toggle.right) / 2 -
          (incoming.toggle.left + incoming.toggle.right) / 2,
      ) <= 2,
      "Shared disclosure centers align",
    );
    if (geometry.containerWidth > 800) {
      if (row.amountText)
        assert.ok(
          Math.abs(row.amount.right - incoming.amount.right) <= 2,
          "Desktop amount slots share their right edge",
        );
      assert.ok(
        Math.abs(row.meta.left - incoming.meta.left) <= 2,
        "Desktop time/status slots share their left edge",
      );
    }
  }
  return geometry;
}

async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}

async function hoverPaint(row: Locator, selector: string) {
  return row.evaluate((element, controlSelector) => {
    const control = element.querySelector(controlSelector);
    if (!control) throw new Error("Missing History hover control");
    const style = getComputedStyle(control),
      bounds = control.getBoundingClientRect(),
      rowBounds = element.getBoundingClientRect();
    return {
      rowFill: getComputedStyle(element).backgroundColor,
      controlFill: style.backgroundColor,
      border: getComputedStyle(element).borderTopColor,
      textDecoration: style.textDecorationLine,
      controlText: (control.textContent ?? "").trim().slice(0, 256),
      controlTextUTF16Length: (control.textContent ?? "").trim().length,
      href: control.getAttribute("href"),
      bounds: {
        top: bounds.top - rowBounds.top,
        left: bounds.left - rowBounds.left,
        width: bounds.width,
        height: bounds.height,
      },
      font: {
        family: style.fontFamily,
        size: style.fontSize,
        weight: style.fontWeight,
        lineHeight: style.lineHeight,
      },
    };
  }, selector);
}

async function runMixedHistoryCampaign(activeBrowser: Browser) {
  await [1164, 1280, 390, 320].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    const context = await activeBrowser.newContext({
      viewport: { width, height: 900 },
      colorScheme: "dark",
    });
    try {
      await context.addInitScript(
        ({ token, contactAddress, label, bookmarkAddress }) => {
          localStorage.setItem("safu.theme", "dark");
          localStorage.setItem(
            "safu.contacts.v1",
            JSON.stringify({
              schemaVersion: "safu.contacts.v1",
              contacts: [{ chainId: 1, address: contactAddress, name: label }],
            }),
          );
          localStorage.setItem(
            "safu.tracked-tokens.v1",
            JSON.stringify({
              schemaVersion: "safu.tracked-tokens.v1",
              tokens: [{ chainId: 1, safe: bookmarkAddress, token }],
            }),
          );
        },
        {
          token: mixedAssetAddress,
          contactAddress: recipient,
          label: mixedContact,
          bookmarkAddress: safe,
        },
      );
      const scenario: Scenario = {
        name: `mixed-history-${width}`,
        mode: "current",
        status: "ok",
        incoming: "partial",
        mixedHistory: true,
      };
      const retrievedAt = new Date().toISOString();
      const currentMixedPages = mixedPages.map((page) => ({ ...page, retrievedAt }));
      mixedHistoryStage(scenario, "start");
      const page = await start(context, scenario, "saved", currentMixedPages, true);
      mixedHistoryStage(scenario, "open-saved");
      await openSaved(page);
      mixedHistoryStage(scenario, "open-history-and-await-delete");
      await Promise.all([
        openActivityCategory(page, "history"),
        page
          .waitForResponse(
            (response) =>
              response.request().method() === "DELETE" &&
              /^\/api\/import-jobs\/[a-f0-9]{64}$/.test(new URL(response.url()).pathname),
          )
          .then((response) => {
            assert.equal(response.status(), 204, "The bounded incoming capture finishes cleanup");
            mixedHistoryStage(scenario, "incoming-delete-observed");
          }),
      ]);
      mixedHistoryStage(scenario, "history-and-delete-observed");
      const history = page.getByTestId("safe-activity-history");
      const tokenTransfer = history.locator(
        `[data-proposal-hash="${mixedProposals[0]?.safeTxHash}"]`,
      );
      const tokenAmount = tokenTransfer.locator(".safe-activity-value > span:last-child");
      await tokenAmount.filter({ hasText: "DAI" }).waitFor();
      assert.equal(
        await tokenAmount.innerText(),
        "47,688.19 DAI",
        "History consumes the actual token observation before measurement",
      );
      await history.getByTestId("incoming-transfer-row").waitFor();
      const call = history.locator(`[data-proposal-hash="${mixedProposals[1]?.safeTxHash}"]`);
      await call.locator(".safe-activity-kind").filter({ hasText: "claimRewards" }).waitFor();
      await waitForQuiet(page);
      mixedHistoryStage(scenario, "history-consumer-ready");
      assert.equal(await page.getByTestId("activity-tab-history").innerText(), "History");
      const setup = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.ok(
        setup.length <= 12,
        "Visible metadata/evidence and completed incoming capture stay within the original setup cap",
      );
      for (const [path, count] of [
        ["/api/chains", 2],
        ["/api/safe", 1],
        ["/api/balance", 1],
        ["/api/token", 1],
        ["/api/contract-abi", 2],
        ["/api/function-signatures", 1],
        ["/api/import-jobs", 1],
      ] as const)
        assert.equal(
          setup.filter((entry) => entry.path === path).length,
          count,
          `Required mixed History setup: ${path}`,
        );
      assert.equal(
        setup.filter((entry) => /^\/api\/import-jobs\/[a-f0-9]{64}\/transfers$/.test(entry.path))
          .length,
        1,
      );
      assert.equal(
        setup.filter((entry) => /^\/api\/import-jobs\/[a-f0-9]{64}$/.test(entry.path)).length,
        1,
      );
      assert.ok(
        setup.filter((entry) => entry.path === "/api/token-discovery").length <= 1,
        "At most one optional visible-asset discovery read",
      );
      assert.equal(sourceReads(scenario).length, 0);
      assert.equal(inspectReads(scenario).length, 0);
      const retained = await page.evaluate((key) => localStorage.getItem(key), activityKey);
      const rows = history.getByTestId("safe-activity-row");
      assert.equal(await rows.count(), 4);
      assert.equal(
        await history.getByTestId("open-imported-proposal").count(),
        0,
        "Source-reported History cannot open signing Review",
      );
      assert.equal(
        await history.locator('.safe-activity-reported-status[data-outcome="failure"]').count(),
        1,
      );
      assert.equal(
        await call.locator(".safe-activity-reported-status").innerText(),
        "Reported failure",
      );
      assert.equal(
        await call.locator(".safe-activity-reported-status").getAttribute("title"),
        "Source-reported outcome; not a checked receipt.",
      );
      await serial([...mixedProposals.entries()], async ([index, item]) => {
        const row = history.locator(`[data-proposal-hash="${item.safeTxHash}"]`);
        const summary = row.getByTestId("toggle-activity-summary");
        assert.equal(
          await summary.getAttribute("aria-label"),
          `Show transaction #${item.transaction.nonce} details`,
        );
        if (index === 2 || index === 3) {
          const newOwner = index === 2 ? bob.address : recipient;
          assert.equal(
            await row.locator(".safe-activity-secondary-field .address-identity > code").count(),
            2,
            "Owner replacement preserves two atomic address identities",
          );
          assert.match(await row.locator(".safe-activity-target").innerText(), /Owner to replace:/);
          assert.match(await row.locator(".safe-activity-target").innerText(), /New owner:/);
          if (index === 3)
            assert.match(
              await row.locator(".safe-activity-target").innerText(),
              new RegExp(mixedContact),
            );
          else
            assert.equal(
              await row.locator(".safe-activity-target .contact-match").count(),
              0,
              "Zero-value replacement exercises two unknown address identities",
            );
          const description = await summary.evaluate((node) =>
            (node.getAttribute("aria-describedby") ?? "")
              .trim()
              .split(/\s+/)
              .map((id) => document.getElementById(id)?.textContent ?? "")
              .join(" "),
          );
          assert.ok(
            description.includes(alice.address) && description.includes(newOwner),
            "Accessible owner basis keeps both exact addresses",
          );
          if (index === 3)
            assert.ok(
              description.includes(mixedContact),
              "Accessible owner basis keeps the complete saved contact name",
            );
        }
        assert.equal(
          await summary.getAttribute("data-has-amount"),
          index === 0 || index === 3 ? "true" : "false",
        );
      });
      assert.equal(
        await rows.first().locator('.safe-activity-value img[src="/logos/tokens/dai.svg"]').count(),
        1,
      );
      await serial(["dark", "light"] as const, async (theme) => {
        await page.setViewportSize({ width, height: 900 });
        if ((await page.locator("html").getAttribute("data-theme")) !== theme)
          await page.getByRole("button", { name: `Use ${theme} theme`, exact: true }).click();
        await frames(page);
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        await page.screenshot({
          path: resolve(output, `mixed-history-${width}-${theme}.png`),
          fullPage: true,
        });
        await mixedHistoryGeometry(page, {
          scenario: scenario.name,
          width,
          theme,
          setupReads: setup.length,
        });
        await checkActivityHeader(
          page,
          tokenTransfer,
          headerMeasurements,
          `${scenario.name}-${theme}`,
          resolve(output, `mixed-history-${width}-${theme}-header-open.png`),
        );
        await checkActivityHeader(page, call, headerMeasurements, `${scenario.name}-${theme}-call`);
        if (width === 1164) {
          assert.equal(await page.evaluate(() => matchMedia("(hover: hover)").matches), true);
          await serial(
            [
              {
                kind: "incoming",
                row: history.getByTestId("incoming-transfer-row"),
                selector: ".incoming-transfer-summary",
              },
              { kind: "multisig", row: tokenTransfer, selector: ".safe-activity-summary-toggle" },
            ],
            async ({ kind, row, selector }) => {
              await serial(
                [
                  selector,
                  kind === "incoming"
                    ? ".incoming-transfer-chevron"
                    : ".safe-activity-details-toggle",
                  kind === "incoming" ? ".incoming-transfer-amount > a" : ".safe-activity-nonce",
                ],
                async (control) => {
                  await page.mouse.move(0, 0);
                  await frames(page);
                  const before = await hoverPaint(row, control);
                  await row.locator(control).hover();
                  await frames(page);
                  const after = await hoverPaint(row, control);
                  measurements.push({
                    scenario: scenario.name,
                    theme,
                    hover: {
                      kind,
                      control,
                      before,
                      after,
                      textDecorationChanged: before.textDecoration !== after.textDecoration,
                      underlineObservedAfter: after.textDecoration.includes("underline"),
                      decorationEvidenceOnly: true,
                    },
                  });
                  assert.equal(after.rowFill, before.rowFill, "Hover preserves the row fill");
                  assert.equal(
                    after.controlFill,
                    before.controlFill,
                    "Hover preserves the control fill",
                  );
                  assert.notEqual(after.border, before.border, "Hover changes the row border");
                  if (control === selector)
                    await page.screenshot({
                      path: resolve(output, `mixed-history-${width}-${theme}-${kind}-hover.png`),
                      fullPage: true,
                    });
                },
              );
            },
          );
          await page.mouse.move(0, 0);
          await frames(page);
        }
        if (width <= 390) {
          const navigation = page.getByRole("navigation", { name: "Safe account", exact: true });
          const navGeometry = await navigation.locator(":scope > a").evaluateAll((links) =>
            links.map((link) => {
              const label = link.querySelector(":scope > span");
              if (!label) throw new Error("Missing visible account navigation label");
              const rect = link.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(label);
              const labelRect = range.getBoundingClientRect();
              return {
                label: label.textContent,
                left: rect.left,
                right: rect.right,
                width: rect.width,
                height: rect.height,
                labelLeft: labelRect.left,
                labelRight: labelRect.right,
                labelLines: range.getClientRects().length,
              };
            }),
          );
          measurements.push({ scenario: scenario.name, theme, navGeometry });
          assert.deepEqual(
            navGeometry.map((item) => item.label),
            ["Overview", "Assets", "Transactions", "Contacts", "Settings"],
          );
          navGeometry.forEach((item, index) => {
            assert.ok(item.width >= 44 && item.height >= 44, "Navigation retains 44 px targets");
            assert.equal(item.labelLines, 1, "Every existing navigation label stays on one line");
            assert.ok(item.labelLeft >= item.left - 1 && item.labelRight <= item.right + 1);
            assert.ok(item.left >= 0 && item.right <= width);
            const precedingNav = navGeometry[index - 1];
            if (precedingNav)
              assert.ok(item.left >= precedingNav.right, "Navigation targets do not overlap");
          });
          await page.getByTestId("account-assets-nav").focus();
          await page.keyboard.press(forwardTab);
          const transactionsNav = page.getByTestId("account-transactions-nav");
          assert.equal(
            await transactionsNav.evaluate((node) => node === document.activeElement),
            true,
          );
          await transactionsNav.click();
          assert.equal(await transactionsNav.getAttribute("aria-current"), "page");
          assert.equal(await history.isVisible(), true);
          const source = page.getByTestId("toggle-activity-source");
          const sourcePanel = page.getByTestId("activity-source-panel");
          const exportButton = page.getByTestId("download-observed-history");
          await exportButton.focus();
          await page.keyboard.press(forwardTab);
          assert.equal(await source.evaluate((node) => node === document.activeElement), true);
          assert.equal(
            await source.getAttribute("aria-controls"),
            await sourcePanel.getAttribute("id"),
          );
          assert.equal(await source.getAttribute("aria-expanded"), "false");
          assert.equal(await sourcePanel.isVisible(), false);
          const panelHandle = await sourcePanel.elementHandle();
          assert.ok(panelHandle, "Source panel is mounted while closed");
          const beforeSource = await source.boundingBox();
          assert.ok(beforeSource && beforeSource.width >= 44 && beforeSource.height >= 44);
          await source.press("Enter");
          assert.equal(await source.getAttribute("aria-expanded"), "true");
          await sourcePanel.waitFor({ state: "visible" });
          await frames(page);
          const openSource = await source.boundingBox();
          assert.ok(openSource);
          measurements.push({
            scenario: scenario.name,
            theme,
            sourceTrigger: { closed: beforeSource, open: openSource },
          });
          assert.ok(
            Math.abs(openSource.x - beforeSource.x) <= 1 &&
              Math.abs(openSource.y - beforeSource.y) <= 1,
            "Source trigger stays in place when opened",
          );
          const imports = sourcePanel.locator(".safe-activity-import-records");
          await imports.locator(":scope > summary").focus();
          await page.keyboard.press("Enter");
          assert.equal(await imports.getAttribute("open"), "");
          const sourceClearTarget = await sourcePanel
            .getByTestId("clear-safe-activity")
            .boundingBox();
          assert.ok(sourceClearTarget);
          measurements.push({ scenario: scenario.name, theme, sourceClearTarget });
          assert.ok(
            sourceClearTarget.width >= 44 && sourceClearTarget.height >= 44,
            "Clear snapshot retains a 44 px target in both dimensions",
          );
          await source.focus();
          await frames(page);
          await page.screenshot({
            path: resolve(output, `mixed-history-${width}-${theme}-source-open.png`),
            fullPage: false,
          });
          await source.press("Enter");
          assert.equal(await sourcePanel.isVisible(), false);
          assert.equal(
            await imports.getAttribute("open"),
            "",
            "Closing Source preserves the child disclosure",
          );
          assert.equal(
            await sourcePanel.evaluate((node, original) => node === original, panelHandle),
            true,
          );
          assert.equal(await source.evaluate((node) => node === document.activeElement), true);
          await source.press("Enter");
          assert.equal(
            await imports.getAttribute("open"),
            "",
            "Reopening Source retains its child state",
          );
          await imports.locator(":scope > summary").press("Enter");
          assert.equal(await imports.getAttribute("open"), null);
          await source.press("Enter");
          await panelHandle.dispose();
          await checkHistoryFilterKeyboard({
            page,
            rows,
            exportButton,
            output,
            width,
            theme,
            scenario,
            measurements,
            frames,
          });
          const lastToggle = rows.last().getByTestId("toggle-activity-details");
          await lastToggle.scrollIntoViewIfNeeded();
          await rows.last().getByTestId("toggle-activity-summary").focus();
          await page.keyboard.press(forwardTab);
          await frames(page);
          const keyboardReachability = await lastToggle.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const hit = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            );
            return {
              focused: element === document.activeElement,
              reachable: hit === element || element.contains(hit),
              top: rect.top,
              bottom: rect.bottom,
              scrollY,
            };
          });
          measurements.push({ scenario: scenario.name, theme, keyboardReachability });
          assert.equal(keyboardReachability.focused, true, "Tab reaches the actual disclosure");
          assert.equal(
            keyboardReachability.reachable,
            true,
            "Focused disclosure is visible above the fixed navigation",
          );
          await page.mouse.move(width / 2, 450);
          await page.mouse.wheel(0, 300);
          await frames(page);
          const reachability = await lastToggle.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            const hit = document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2,
            );
            return {
              reachable: hit === element || element.contains(hit),
              target: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
              hit: hit?.outerHTML.slice(0, 1000) ?? null,
              viewport: { width: innerWidth, height: innerHeight, scrollY },
            };
          });
          measurements.push({ scenario: scenario.name, theme, reachability });
          await page.screenshot({
            path: resolve(output, `mixed-history-${width}-${theme}-viewport.png`),
            fullPage: false,
          });
          assert.equal(
            reachability.reachable,
            true,
            `User-scrolled disclosure remains reachable above fixed navigation: ${JSON.stringify(reachability)}`,
          );
          await lastToggle.click();
          assert.equal(await lastToggle.getAttribute("aria-expanded"), "true");
          await lastToggle.click();
          assert.equal(await lastToggle.getAttribute("aria-expanded"), "false");
        }
        if (width === 1280) {
          await serial([801, 800, 441, 440], async (target) => {
            await serial([0, 1, 2, 3], async () => {
              const current = await page.getByTestId("safe-activity").evaluate((element) => {
                const style = getComputedStyle(element);
                return {
                  viewport: innerWidth,
                  width:
                    element.getBoundingClientRect().width -
                    parseFloat(style.paddingLeft) -
                    parseFloat(style.paddingRight) -
                    parseFloat(style.borderLeftWidth) -
                    parseFloat(style.borderRightWidth),
                };
              });
              if (Math.abs(current.width - target) < 0.25) return;
              const nextWidth = Math.round(current.viewport + target - current.width);
              assert.ok(nextWidth >= 320 && nextWidth <= 1600);
              await page.setViewportSize({ width: nextWidth, height: 900 });
              await frames(page);
            });
            await page.screenshot({
              path: resolve(output, `mixed-history-container-${target}-${theme}.png`),
              fullPage: true,
            });
            const boundary = await mixedHistoryGeometry(page, {
              scenario: scenario.name,
              theme,
              containerTarget: target,
            });
            assert.ok(
              Math.abs(boundary.containerWidth - target) < 0.25,
              `Exact query-container boundary${target}`,
            );
            assert.equal(boundary.containerWidth > 800, target > 800);
            assert.equal(boundary.containerWidth >= 441, target >= 441);
            assert.equal(boundary.containerWidth > 440, target > 440);
          });
        }
      });
      await page.setViewportSize({ width, height: 900 });
      await serial(mixedProposals, async (item) => {
        const row = history.locator(`[data-proposal-hash="${item.safeTxHash}"]`);
        await row.getByTestId("toggle-activity-summary").click();
        const data = row.getByTestId("activity-transaction-data");
        await data.locator(":scope > summary").click();
        assert.equal(await row.getByTestId("activity-details-chain").innerText(), "1");
        assert.equal(await row.getByTestId("activity-details-safe").innerText(), safe);
        assert.equal(await row.getByTestId("activity-details-hash").innerText(), item.safeTxHash);
        await serial(Object.entries(item.transaction), async ([field, value]) => {
          assert.equal(
            field === "data"
              ? await row.getByTestId("review-data").inputValue()
              : await row
                  .getByTestId(`review-${field}`)
                  .locator(".transaction-copy-value")
                  .textContent(),
            String(value),
            `Mixed History exact signed${field}`,
          );
        });
        if (item.transaction.to === mixedTarget) assert.match(await row.innerText(), /unverified/i);
        if (item.transaction.to === safe) {
          const newOwner = item.transaction.value === "0" ? bob.address : recipient;
          const disclosure = row.locator(
            `.safe-activity-expanded .decoded-argument-address > summary[aria-label^="Show full address for ${newOwner}." i]`,
          );
          assert.equal(await disclosure.count(), 1);
          await disclosure.click();
          const exact = disclosure.locator("..").locator(":scope > pre");
          assert.equal((await exact.innerText()).toLowerCase(), newOwner.toLowerCase());
          if (newOwner === recipient)
            assert.equal(
              await disclosure.locator(".address-identity > strong").innerText(),
              mixedContact,
            );
        }
        await row.getByTestId("toggle-activity-summary").click();
      });
      const incoming = history.getByTestId("incoming-transfer-row");
      await incoming.locator("summary").first().press("Enter");
      assert.equal(await incoming.locator("details").first().getAttribute("open"), "");
      assert.match(
        await incoming.innerText(),
        /Source-reported transfer details are not a checked receipt, balance or finality proof/,
      );
      await incoming.getByText("Transfer data").click();
      assert.match(await incoming.innerText(), /637383514000000000000000/);
      const sender = incoming.locator(
        ".incoming-transfer-details > p .address-identity.contact-match",
      );
      assert.equal(await sender.locator(":scope > strong").innerText(), mixedContact);
      assert.equal(await sender.locator(":scope > code").innerText(), recipient);
      assert.equal(
        await incoming.getByRole("textbox").inputValue(),
        mixedIncoming.rows[0]?.transactionHash,
      );
      await incoming.locator("summary").first().press("Enter");
      assert.equal(
        ledger.filter((entry) => entry.scenario === scenario.name).length,
        setup.length,
        "Themes, resize, keyboard disclosures and exact fields add no API work",
      );
      assert.equal(
        reviewRefreshReads.filter((entry) => entry.scenario === scenario.name).length,
        0,
        "Read-only mixed History never refreshes signing Review approvals",
      );
      assert.equal(
        await page.evaluate((key) => localStorage.getItem(key), activityKey),
        retained,
        "Mixed History preserves retained source bytes",
      );
      assert.deepEqual(wallet, []);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
    } finally {
      await context.close();
    }
  }, Promise.resolve());
}

async function runFullActivityCampaign(activeBrowser: Browser) {
  await [1164, 1280, 390, 320].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    const context = await activeBrowser.newContext({
      viewport: { width, height: 900 },
      acceptDownloads: true,
    });
    try {
      const scenario: Scenario = { name: `matched-scan-${width}`, mode: "current", status: "ok" };
      // Terminal snapshots isolate the same records from the pagination campaign below.
      const pages = initialPages.map((snapshot) => ({
        ...snapshot,
        hasMore: false,
        nextOffset: null,
      }));
      const page = await start(context, scenario, "saved", pages);
      await openSaved(page);
      await waitForQuiet(page);
      const storage = await page.evaluate((key) => localStorage.getItem(key), activityKey);
      const reads = ledger.length;
      const rows = page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row");
      assert.equal(await rows.count(), 2);
      const importedRow = page.locator(
        `[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`,
      );
      const summaryLink = importedRow.getByTestId("toggle-activity-summary");
      await summaryLink.focus();
      const description = await summaryLink.evaluate((node) => {
        return (node.getAttribute("aria-describedby") ?? "")
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ");
      });
      assert.equal(await summaryLink.evaluate((node) => node === document.activeElement), true);
      assert.match(description, /imported/i);
      assert.match(description, /not\s+verified\s+until\s+Review/i);
      assert.match(description, /omitted/i);
      const geometry = await rows.evaluateAll((elements) =>
        elements.map((element) => ({
          hash: element.getAttribute("data-proposal-hash"),
          height: element.getBoundingClientRect().height,
          text: (element instanceof HTMLElement ? element.innerText : "").slice(0, 1000),
          amountLines: (() => {
            const amount = element.querySelector(".safe-activity-value > span:last-child");
            if (!amount) return 0;
            const range = document.createRange();
            range.selectNodeContents(amount);
            return range.getClientRects().length;
          })(),
          controls: [...element.querySelectorAll("button,a")]
            .map((node) => ({
              label: node.getAttribute("aria-label") ?? node.textContent?.trim(),
              height: node.getBoundingClientRect().height,
              width: node.getBoundingClientRect().width,
            }))
            .filter((node) => node.height > 0),
        })),
      );
      for (const row of geometry)
        for (const control of row.controls)
          assert.ok(control.height >= 44 && control.width >= 44, `44px control: ${control.label}`);
      assert.ok(
        geometry.every((row) => row.amountLines === 1),
        "Native amount stays on one line",
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({
        path: resolve(output, `matched-queue-${width}.png`),
        fullPage: true,
      });
      await openActivityCategory(page, "history");
      await waitForQuiet(page);
      await page.screenshot({
        path: resolve(output, `matched-history-${width}.png`),
        fullPage: true,
      });
      await openActivityCategory(page, "pending");
      await checkActivityHeader(page, importedRow, headerMeasurements, scenario.name);
      await rows.first().getByTestId("toggle-activity-summary").click();
      await rows.nth(1).getByTestId("toggle-activity-summary").click();
      assert.equal(await rows.locator("[data-testid=activity-calldata-details]").count(), 2);
      await frames(page);
      await page.screenshot({
        path: resolve(output, `matched-expanded-${width}.png`),
        fullPage: true,
      });
      await rows.first().getByTestId("toggle-activity-summary").click();
      assert.equal(await rows.nth(1).getAttribute("data-expanded"), "true");
      await rows.nth(1).getByTestId("toggle-activity-summary").click();
      assert.equal(ledger.length, reads, "Matched local views add no API reads");
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), storage);
      measurements.push({
        scenario: scenario.name,
        width,
        geometry,
        setupReads: ledger.filter((entry) => entry.scenario === scenario.name).length,
      });
      console.log(JSON.stringify({ matchedViewport: width, geometry }));
    } finally {
      await context.close();
    }
  }, Promise.resolve());
  const freshContext = await activeBrowser.newContext({ viewport: { width: 1164, height: 900 } });
  try {
    const scenario: Scenario = { name: "fresh-detail-review", mode: "current", status: "ok" };
    const retainedRow = {
      ...deeperFreshRow,
      approvalCandidates: deeperSignatures.slice(0, 1),
      examinedApprovals: 1,
    };
    const head = {
      ...sourcePage("pending"),
      rows: [mainRow, competingRow],
      hasMore: true,
      nextOffset: 2,
    };
    const deeper = {
      ...sourcePage("pending", 2),
      rows: [retainedRow],
      examined: 1,
      hasMore: false,
      nextOffset: null,
    };
    const page = await start(freshContext, scenario, "saved", [
      head,
      deeper,
      sourcePage("history"),
    ]);
    await openSaved(page);
    const row = page.locator(
      `[data-testid=safe-activity-row][data-proposal-hash="${deeperProposal.safeTxHash}"]`,
    );
    await row.waitFor();
    const stored = await page.evaluate((key) => localStorage.getItem(key), activityKey);
    await row.getByTestId("open-imported-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    await page.waitForFunction(
      () => document.querySelector("[data-testid=approval-count]")?.textContent?.trim() === "2 / 2",
    );
    assert.equal(await page.getByTestId("timeline-verified-signature").count(), 2);
    assert.match(
      await page.getByTestId("execution-actions").locator(".execution-refusal").innerText(),
      /This queued proposal cannot execute until Safe nonce 9 is current\./,
    );
    assert.equal(await page.getByTestId("execution-connect-wallet").count(), 0);
    assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
    assert.equal(await page.getByTestId("activity-source-refresh").isVisible(), true);
    assert.equal(
      (await page.getByTestId("proposal-hash").textContent())?.trim(),
      deeperProposal.safeTxHash,
    );
    await revealExactTransactionFields(page);
    await Object.entries(deeperProposal.transaction).reduce<Promise<void>>(
      async (previous, [name, value]) => {
        await previous;
        const field = page.getByTestId(`review-${name}`);
        assert.equal(
          name === "data" ? await field.inputValue() : (await field.textContent())?.trim(),
          name === "operation" ? "0 · CALL" : String(value),
        );
      },
      Promise.resolve(),
    );
    assert.equal(reviewRefreshReads.filter((entry) => entry.scenario === scenario.name).length, 1);
    assert.equal(inspectReads(scenario).length, 1);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), activityKey),
      stored,
      "Fresh approvals do not replace retained source snapshots",
    );
    assert.deepEqual(wallet, []);
    await page.screenshot({ path: resolve(output, "fresh-detail-review.png"), fullPage: true });
    measurements.push({
      scenario: scenario.name,
      retainedCandidates: 1,
      freshCandidates: 2,
      verifiedCurrentOwners: 2,
      proposalHash: deeperProposal.safeTxHash,
      retainedOffset: 2,
      storageUnchanged: true,
    });
  } finally {
    await freshContext.close();
  }
  await [...cancellationCaps.keys()].reduce<Promise<void>>(async (previous, name) => {
    await previous;
    const width = name.endsWith("1280") ? 1280 : 390;
    const context = await activeBrowser.newContext({
      viewport: { width, height: 900 },
      acceptDownloads: true,
    });
    try {
      const scenario: Scenario = {
        name,
        mode: name === "rejection-future" ? "future" : "current",
        status: "ok",
      };
      const duplicate = name === "rejection-duplicate";
      const cancellationRow: SafeImportRow = {
        ...competingRow,
        proposal: cancellation,
        source: {
          isExecuted: false,
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          executionDate: null,
          submissionDate: null,
          approvalMetadata: [],
        },
      };
      const pages = duplicate
        ? [
            sourcePage("pending"),
            safeImportPageSchema.parse({
              ...sourcePage("pending", 2),
              rows: [cancellationRow],
              examined: 1,
              hasMore: false,
              nextOffset: null,
            }),
            sourcePage("history"),
          ]
        : initialPages;
      const page = await start(context, scenario, "saved", pages);
      await openSaved(page);
      const row = page.locator(
        `[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`,
      );
      await row.getByTestId("toggle-activity-summary").click();
      const rejection = row.getByTestId("prepare-rejection");
      if (duplicate) {
        assert.equal(
          await rejection.count(),
          0,
          "An existing exact rejection suppresses duplicate preparation for its competitors",
        );
        const existing = page.locator(
          `[data-testid=safe-activity-row][data-proposal-hash="${cancellation.safeTxHash}"]`,
        );
        await existing.getByTestId("toggle-activity-summary").click();
        assert.equal(await existing.getByTestId("prepare-rejection").count(), 0);
        assert.match(await existing.innerText(), /On-chain rejection/);
        assert.equal(
          await page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row").count(),
          3,
          "Both original competitors remain beside the exact rejection",
        );
        assert.equal(inspectReads(scenario).length, 0);
      } else {
        await rejection.waitFor();
        assert.equal(await rejection.isEnabled(), true);
        if (name === "rejection-consumed") scenario.mode = "consumed";
        if (name === "rejection-mismatch") scenario.mode = "mismatch";
        if (name.startsWith("rejection-held-")) scenario.hold = "inspect";
        await rejection.click();
        if (scenario.hold) {
          await assertEventually(() => scenario.entered === true);
          await row.getByTestId("activity-review-pending").waitFor();
          const release = scenario.release;
          assert.ok(release);
          if (name.endsWith("cancel")) await row.getByTestId("cancel-imported-proposal").click();
          else if (name.endsWith("home")) await page.locator(".mobile-home").click();
          else {
            const peer = await context.newPage();
            await peer.goto(`${origin}/blank`);
            await peer.evaluate((key) => {
              const stored = JSON.parse(localStorage.getItem(key) ?? "null");
              localStorage.setItem(
                key,
                JSON.stringify({ ...stored, generation: "99999999-9999-4999-8999-999999999999" }),
              );
            }, activityKey);
            await assertEventually(() => scenario.inspectAborted === true);
            await peer.close();
          }
          await assertEventually(() => scenario.inspectAborted === true);
          release();
          await pause(100);
          assert.equal(
            await page.getByTestId("transaction-review").count(),
            0,
            "A late canceled inspection cannot admit a rejection",
          );
          assert.equal(await page.getByTestId("approval-count").count(), 0);
          assert.equal(await page.getByTestId("activity-review-pending").count(), 0);
        } else if (name === "rejection-consumed" || name === "rejection-mismatch") {
          const failure = row.getByTestId("activity-review-error");
          await failure.waitFor();
          assert.match(
            await failure.innerText(),
            name === "rejection-consumed"
              ? /already been consumed/
              : /account check does not match this transaction/,
          );
          assert.equal(await page.getByTestId("transaction-review").count(), 0);
        } else {
          await page.getByTestId("transaction-review").waitFor();
          assert.equal((await page.getByTestId("approval-count").innerText()).trim(), "0 / 2");
          const timeline = page.getByTestId("transaction-timeline");
          assert.equal(await timeline.getByTestId("timeline-verified-signature").count(), 0);
          assert.equal(
            await timeline.locator("time").count(),
            0,
            "Target source dates cannot be copied to the new proposal",
          );
          assert.equal(
            (await page.getByTestId("proposal-hash").textContent())?.trim(),
            cancellation.safeTxHash,
          );
          const notice = page.getByTestId("cancellation-review");
          assert.match(await notice.innerText(), /On-chain rejection · #7/);
          if (scenario.mode === "future") {
            assert.match(
              await notice.innerText(),
              /Earlier transactions may change owners or the threshold/,
            );
            assert.equal(await page.getByTestId("approval-queued").count(), 1);
            assert.match(
              await page
                .locator(".review-approvals")
                .getByTestId("review-approval-status")
                .innerText(),
              /is queued behind current Safe nonce/,
            );
            assert.equal(
              await page.locator('.review-approvals section[data-testid="owner-approval"]').count(),
              1,
            );
            assert.equal(await timeline.getByTestId("owner-approval").count(), 0);
            assert.equal(await timeline.getByTestId("execution-actions").count(), 0);
          }
          await revealExactTransactionFields(page);
          await Object.entries(cancellation.transaction).reduce<Promise<void>>(
            async (step, [field, value]) => {
              await step;
              const element = page.getByTestId(`review-${field}`);
              assert.equal(
                field === "data"
                  ? await element.inputValue()
                  : (await element.textContent())?.trim(),
                field === "operation" ? "0 · CALL" : String(value),
              );
            },
            Promise.resolve(),
          );
          if (name === "rejection-current-390") {
            const approvalManage = page.getByTestId("collection-manage");
            assert.equal(await approvalManage.getAttribute("open"), null);
            await approvalManage.locator(":scope > summary").click();
            assert.equal(await approvalManage.getAttribute("open"), "");
            await page.getByTestId("approval-files").setInputFiles({
              name: "wrong-target.json",
              mimeType: "application/json",
              buffer: Buffer.from(JSON.stringify(signatures)),
            });
            await page.getByTestId("approval-error").waitFor();
            assert.equal((await page.getByTestId("approval-count").innerText()).trim(), "0 / 2");
            assert.equal(await timeline.getByTestId("timeline-verified-signature").count(), 0);
            await page.getByTestId("approval-files").setInputFiles({
              name: "rejection-approvals.json",
              mimeType: "application/json",
              buffer: Buffer.from(JSON.stringify(cancellationSignatures)),
            });
            await page.waitForFunction(
              () =>
                document.querySelector("[data-testid=approval-count]")?.textContent?.trim() ===
                "2 / 2",
            );
            assert.equal(await timeline.getByTestId("timeline-verified-signature").count(), 2);
            assert.equal(await timeline.locator("time").count(), 0);
            const beforeExit = ledger.length;
            await page.getByTestId("edit-transaction").click();
            await page.getByTestId("review-exit-dialog").waitFor();
            await page.getByTestId("stay-on-review").click();
            assert.equal((await page.getByTestId("approval-count").innerText()).trim(), "2 / 2");
            const download = page.waitForEvent("download");
            await page.getByTestId("export-signature").click();
            const path = await (await download).path();
            assert.ok(path);
            assert.deepEqual(
              JSON.parse(await readFile(path, "utf8")),
              [...cancellationSignatures].sort((left, right) =>
                left.owner.toLowerCase().localeCompare(right.owner.toLowerCase()),
              ),
            );
            assert.equal(ledger.length, beforeExit, "Import, Stay and export add no requests");
            await page.screenshot({
              path: resolve(output, `rejection-review-${width}.png`),
              fullPage: true,
            });
            await page.getByTestId("edit-transaction").click();
            await page.getByTestId("safe-activity").waitFor();
            assert.equal(
              await page.getByTestId("review-exit-dialog").count(),
              0,
              "Downloaded approvals permit Back to transactions",
            );
          } else await page.screenshot({ path: resolve(output, `${name}.png`), fullPage: true });
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
          );
        }
        assert.deepEqual(scenario.inspected, [cancellation]);
        assert.equal(inspectReads(scenario).length, 1);
      }
      assert.equal(sourceReads(scenario).length, 0);
      measurements.push({
        scenario: name,
        width,
        requests: ledger.filter((entry) => entry.scenario === name).length,
        inspectAborted: scenario.inspectAborted ?? false,
        cancellationHash: cancellation.safeTxHash,
      });
    } finally {
      await context.close();
    }
  }, Promise.resolve());
  await [390, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    const context = await activeBrowser.newContext({ viewport: { width, height: 900 } });
    try {
      const scenario: Scenario = {
        name: `review-density-${width}`,
        mode: "current",
        status: "ok",
        publications: true,
      };
      const page = await start(context, scenario);
      const balance = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/balance",
      );
      const publicationConfig = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/publications/config",
      );
      await openSaved(page);
      await Promise.all([(await balance).finished(), (await publicationConfig).finished()]);
      await waitForQuiet(page);
      await review(page);
      const manage = page.getByTestId("collection-manage");
      const draft = page.getByTestId("draft-preview-options");
      assert.equal(await manage.getAttribute("open"), null);
      assert.equal(await draft.getAttribute("open"), null);
      assert.equal(
        await page.getByTestId("transaction-data-disclosure").getAttribute("open"),
        null,
      );
      assert.equal(
        (await page.getByTestId("proposal-hash").textContent())?.trim(),
        proposal.safeTxHash,
      );
      assert.equal(await page.locator(".collection-raw").getAttribute("open"), null);
      assert.equal(await page.getByText(/Custom gas or refund settings/).isVisible(), true);
      assert.equal(await page.getByTestId("submitted-transaction").count(), 0);
      assert.equal(await page.getByTestId("export-signature").isVisible(), true);
      assert.equal(await page.getByRole("heading", { name: "Approvals", exact: true }).count(), 1);
      assert.equal(await page.getByTestId("automatic-execution-status").count(), 0);
      assert.equal(await page.getByTestId("execution-connect-wallet").isVisible(), true);
      assert.equal(
        await page
          .getByTestId("execution-actions")
          .getByText("Connect a wallet to pay network fees. It does not need to be a Safe owner.", {
            exact: true,
          })
          .isVisible(),
        true,
      );
      // File tools stay beside the decision, before mounted historical evidence.
      const secondary = page.getByTestId("review-secondary");
      const approvalFiles = page.getByTestId("review-actions").locator(".approval-collection");
      assert.equal(await approvalFiles.count(), 1);
      assert.equal(await secondary.locator(".approval-collection").count(), 0);
      await approvalFiles.getByTestId("export-handoff").focus();
      await page.keyboard.press(forwardTab);
      assert.equal(
        await approvalFiles
          .getByTestId("export-signature")
          .evaluate((node) => node === document.activeElement),
        true,
      );
      await page.keyboard.press(forwardTab);
      assert.equal(
        await approvalFiles
          .getByTestId("export-proposal")
          .evaluate((node) => node === document.activeElement),
        true,
      );
      await page.keyboard.press(forwardTab);
      assert.equal(
        await approvalFiles
          .locator(".collection-raw > summary")
          .evaluate((node) => node === document.activeElement),
        true,
      );
      const auditTriggers = await page
        .getByTestId("transaction-timeline")
        .locator(".transaction-timeline-actor > summary")
        .all();
      assert.equal(
        auditTriggers.length,
        3,
        "Creator and both checked signatures keep their own accessible identities",
      );
      await serial(auditTriggers, async (trigger) => {
        await page.keyboard.press(forwardTab);
        assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
      });
      await page.keyboard.press(forwardTab);
      assert.equal(
        await page
          .getByTestId("owner-approval-disclosure")
          .locator(":scope > summary")
          .evaluate((node) => node === document.activeElement),
        true,
      );
      await page.keyboard.press(forwardTab);
      assert.equal(
        await secondary
          .locator(".publication-options > summary")
          .evaluate((node) => node === document.activeElement),
        true,
      );
      const publicationControls = page.getByTestId("publication-controls");
      await publicationControls.waitFor();
      const publicationOptions = publicationControls.getByTestId("publication-options");
      assert.equal(await publicationOptions.getAttribute("open"), null);
      assert.equal(
        await publicationControls.getByTestId("prepare-proposal-publication").isVisible(),
        false,
      );
      const beforeSharingDisclosure = ledger.length;
      await publicationOptions.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      assert.equal(await publicationOptions.getAttribute("open"), "");
      assert.equal(ledger.length, beforeSharingDisclosure, "Opening sharing starts no reads");
      assert.equal(
        await publicationControls.getByTestId("prepare-proposal-publication").isVisible(),
        true,
      );
      assert.equal(
        await publicationControls.getByTestId("prepare-approval-publication").isVisible(),
        true,
      );
      const geometry = await page.evaluate(() => {
        const status = document.querySelector("[data-testid=review-approval-status]");
        const meaning = document.querySelector("[data-testid=transaction-explanation]");
        const actions = document.querySelector("[data-testid=execution-actions]");
        const timeline = document.querySelector("[data-testid=transaction-timeline]");
        const publication = document.querySelector("[data-testid=publication-controls]");
        const primary = document.querySelector("[data-testid=execution-connect-wallet]");
        const secondaryRegion = document.querySelector("[data-testid=review-secondary]");
        const collection = document.querySelector(".approval-collection");
        const download = document.querySelector("[data-testid=export-handoff]");
        const decision = document.querySelector(".review-approvals");
        const rail = document.querySelector("[data-testid=review-actions]");
        if (
          !status ||
          !meaning ||
          !actions ||
          !timeline ||
          !publication ||
          !primary ||
          !secondaryRegion ||
          !collection ||
          !download ||
          !decision ||
          !rail
        )
          throw new Error("Missing review regions");
        return {
          meaningY: meaning.getBoundingClientRect().top + scrollY,
          actionY: actions.getBoundingClientRect().top + scrollY,
          primaryY: primary.getBoundingClientRect().top + scrollY,
          timelineY: timeline.getBoundingClientRect().top + scrollY,
          decisionY: decision.getBoundingClientRect().top + scrollY,
          decisionContainsAction: decision.contains(actions),
          decisionBeforeFiles: Boolean(
            decision.compareDocumentPosition(collection) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          filesBeforeAudit: Boolean(
            collection.compareDocumentPosition(timeline) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          publicationY: publication.getBoundingClientRect().top + scrollY,
          statusBeforeAction: Boolean(
            status.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          actionBeforePublication: Boolean(
            actions.compareDocumentPosition(publication) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          timelineContainsAction: timeline.contains(actions),
          secondaryX: secondaryRegion.getBoundingClientRect().left,
          secondaryY: secondaryRegion.getBoundingClientRect().top + scrollY,
          secondaryWidth: secondaryRegion.getBoundingClientRect().width,
          meaningX: meaning.getBoundingClientRect().left,
          railWidth: rail.getBoundingClientRect().width,
          railBottom: rail.getBoundingClientRect().bottom + scrollY,
          railContainsFilesAndAudit: rail.contains(collection) && rail.contains(timeline),
          secondaryContainsSharing: secondaryRegion.contains(publication),
          railBeforeSecondary: Boolean(
            rail.compareDocumentPosition(secondaryRegion) & Node.DOCUMENT_POSITION_FOLLOWING,
          ),
          downloadHeight: download.getBoundingClientRect().height,
          approvalStatusFontSize: Number.parseFloat(getComputedStyle(status).fontSize),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.equal(geometry.overflow, false);
      assert.equal(geometry.statusBeforeAction, true);
      assert.equal(geometry.actionBeforePublication, true);
      assert.equal(geometry.decisionContainsAction, true);
      assert.equal(geometry.timelineContainsAction, false);
      assert.equal(geometry.decisionBeforeFiles, true);
      assert.equal(geometry.filesBeforeAudit, true);
      assert.equal(geometry.railContainsFilesAndAudit, true);
      assert.equal(geometry.secondaryContainsSharing, true);
      assert.equal(geometry.railBeforeSecondary, true);
      assert.ok(geometry.downloadHeight >= 44, "Primary export retains a touch-sized target");
      assert.ok(geometry.approvalStatusFontSize >= 12, "Ownership context remains readable");
      if (width === 1280) {
        assert.ok(
          geometry.secondaryWidth > geometry.railWidth,
          "Auxiliary sharing uses the wider column",
        );
        assert.ok(
          Math.abs(geometry.secondaryX - geometry.meaningX) <= 2,
          "Secondary region aligns with meaning column",
        );
      } else {
        assert.ok(
          geometry.secondaryY >= geometry.railBottom,
          "Mobile secondary work follows the primary rail",
        );
      }
      assert.ok(
        geometry.actionY < geometry.publicationY,
        "The primary Safe action precedes auxiliary onchain publication",
      );
      assert.ok(
        geometry.actionY < geometry.timelineY,
        "The current approval decision precedes the historical audit",
      );
      assert.ok(
        geometry.decisionY <= (width === 390 ? 900 : 470),
        `The approval decision begins next to the reviewed transaction before secondary controls: ${JSON.stringify({ width, decisionY: geometry.decisionY, primaryY: geometry.primaryY })}`,
      );
      assert.ok(
        geometry.primaryY <= (width === 390 ? 1325 : 900),
        "The primary action remains close to the reviewed transaction",
      );
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: resolve(output, `review-density-${width}.png`),
        fullPage: true,
      });
      if (width === 390) {
        scenario.hold = "draft";
        await draft.locator(":scope > summary").click();
        await page.getByRole("button", { name: "Simulate draft", exact: true }).click();
        await page.getByText("Draft preview in progress…", { exact: true }).waitFor();
        await draft.locator(":scope > summary").click();
        assert.equal(await draft.getAttribute("open"), null);
        assert.equal(
          await page.getByText("Draft preview in progress…", { exact: true }).isVisible(),
          true,
        );
        await assertEventually(() => scenario.entered === true);
        scenario.release?.();
        await page.getByTestId("draft-simulation").getByRole("alert").waitFor();
        assert.equal(
          await draft.getAttribute("open"),
          null,
          "A closed optional preview does not hide its failure",
        );
        assert.equal((await page.getByTestId("approval-count").textContent())?.trim(), "2 / 2");
      }
      const before = ledger.length;
      await manage.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      assert.equal(await page.getByTestId("approval-files").isVisible(), true);
      const roster = page.getByTestId("owner-checklist");
      assert.equal(await roster.getAttribute("open"), null);
      await roster.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      assert.equal(await roster.getAttribute("open"), "");
      await page.getByTestId("remove-approval").last().click();
      await page.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "Approvals", exact: true }).count(), 1);
      assert.equal(await page.getByTestId("automatic-execution-status").count(), 0);
      assert.equal(
        await page.getByTestId("execution-actions").locator(".execution-refusal").count(),
        1,
        "Incomplete approvals keep the exact deferred condition mounted without a duplicate idle status",
      );
      assert.equal(await page.getByTestId("review-approval-status").isVisible(), true);
      assert.equal(
        await page.getByRole("heading", { name: "Approvals", exact: true }).isVisible(),
        true,
      );
      assert.equal(
        await page.getByTestId("sign-proposal").count(),
        0,
        "Disconnected source review has no signing action",
      );
      assert.equal(
        await page
          .locator('section[data-testid="owner-approval"]')
          .getByRole("button", { name: "Connect wallet", exact: true })
          .isVisible(),
        true,
      );
      assert.equal(await page.getByTestId("execute-transaction").isDisabled(), true);
      assert.equal(
        await page.locator('.review-approvals section[data-testid="owner-approval"]').count(),
        1,
      );
      assert.equal(
        await page.getByTestId("transaction-timeline").getByTestId("execution-actions").count(),
        0,
      );
      assert.match(
        await page.getByTestId("review-approval-status").innerText(),
        /^Current owners checked at block \d+\.$/,
      );
      assert.equal(
        await page.getByRole("button", { name: "Simulate draft", exact: true }).isVisible(),
        false,
        "A quorum change preserves the closed optional preview",
      );
      await page.getByTestId("approval-files").setInputFiles({
        name: "approvals.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(signatures)),
      });
      await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
      assert.equal(await page.getByRole("heading", { name: "Approvals", exact: true }).count(), 1);
      assert.equal(await page.getByTestId("automatic-execution-status").count(), 0);
      assert.equal(
        await page.locator(".review-approvals").getByTestId("execution-actions").count(),
        1,
      );
      assert.equal(
        await page.getByTestId("approval-files").isVisible(),
        true,
        "Quorum promotion preserves an already-open collection",
      );
      await manage.locator(":scope > summary").click();
      assert.equal(await page.getByTestId("approval-files").isVisible(), false);
      assert.equal(await page.getByTestId("export-signature").isVisible(), true);
      await page.getByTestId("edit-transaction").click();
      await page.getByTestId("review-exit-dialog").waitFor();
      await page.getByRole("button", { name: "Stay", exact: true }).click();
      assert.equal(
        ledger.length,
        before,
        "Disclosures, local collection edits and the exit guard add no requests",
      );
      assert.equal(
        ledger.filter(
          (entry) => entry.scenario === scenario.name && entry.path === "/api/publications/config",
        ).length,
        1,
        "Configured publication reads exactly one local config without discovery",
      );
      measurements.push({
        scenario: scenario.name,
        width,
        ...geometry,
        requests:
          sourceReads(scenario).length +
          ledger.filter(
            (entry) => entry.scenario === scenario.name && entry.path !== "/api/safe-import",
          ).length,
      });
    } finally {
      await context.close();
    }
  }, Promise.resolve());
  await [320, 390, 1280].reduce<Promise<void>>(async (previous, width) => {
    await previous;
    const context = await activeBrowser.newContext({
      viewport: { width, height: 900 },
      timezoneId: "Europe/London",
    });
    try {
      const scenario: Scenario = {
        name: `source-dates-${width}`,
        mode: "current",
        status: "ok",
        clock: Date.parse("2026-10-17T12:00:00Z"),
      };
      const dated = (nonce: string, executionDate: string | null): SafeImportRow => ({
        ...historyRow,
        proposal: createProposal({
          chainId: proposal.chainId,
          safe,
          transaction: { ...historyRow.proposal.transaction, nonce },
        }),
        source: { ...historyRow.source, executionDate },
      });
      const historicalRows = [
        dated("2", null),
        dated("3", "2027-01-01T00:00:00Z"),
        dated("4", "2026-10-15T12:00:00Z"),
        dated("5", "2026-10-16T20:00:00Z"),
        dated("6", "2026-10-16T23:30:00Z"),
      ];
      const seeds = [
        safeImportPageSchema.parse({
          ...sourcePage("pending"),
          nextOffset: null,
          hasMore: false,
          rows: [
            { ...mainRow, source: { ...mainRow.source, submissionDate: "2026-10-17T11:59:00Z" } },
            {
              ...competingRow,
              source: { ...competingRow.source, submissionDate: "2026-10-17T12:01:00Z" },
            },
          ],
        }),
        ...[0, 2, 4].map((offset) => {
          const rows = historicalRows.slice(offset, offset + 2);
          return safeImportPageSchema.parse({
            ...sourcePage("history"),
            offset,
            rows,
            examined: rows.length,
          });
        }),
      ];
      const page = await start(context, scenario, "saved", seeds);
      // Overview deliberately cancels deferred discovery when it becomes inactive.
      // Settle this fixture's existing asset setup before testing date-only reads.
      const assetSetup = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/token-discovery" &&
          url.searchParams.get("chainId") === "31337" &&
          url.searchParams.get("safe") === safe
        );
      });
      const nativeSetup = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/balance" &&
          url.searchParams.get("chainId") === "31337" &&
          url.searchParams.get("address") === safe
        );
      });
      await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
      await Promise.all([assetSetup, nativeSetup]);
      await openSaved(page);
      const pending = page.getByTestId("safe-activity-pending");
      const row = pending.locator(`[data-proposal-hash="${proposal.safeTxHash}"]`);
      await row.getByText("1m ago", { exact: true }).waitFor();
      await pending.getByText("Future source date", { exact: true }).waitFor();
      await waitForQuiet(page);
      const reads = ledger.filter((entry) => entry.scenario === scenario.name).length;
      assert.equal(
        reads,
        5,
        `Two chain loads, Safe, native balance and one token-discovery setup: ${JSON.stringify(ledger.filter((entry) => entry.scenario === scenario.name))}`,
      );
      await page.clock.fastForward(60_000);
      await row.getByText("2m ago", { exact: true }).waitFor();
      assert.equal(
        ledger.filter((entry) => entry.scenario === scenario.name).length,
        reads,
        "Age refresh adds no API request",
      );
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.clock.fastForward(120_000);
      assert.match((await row.textContent()) ?? "", /2m ago/);
      scenario.dateForegroundReturn = true;
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await row.getByText("4m ago", { exact: true }).waitFor();
      await waitForQuiet(page);
      assert.equal(ledger.filter((entry) => entry.scenario === scenario.name).length, 6);
      await page.screenshot({
        path: resolve(output, `source-dates-queue-${width}.png`),
        fullPage: true,
      });
      await openActivityCategory(page, "history");
      const history = page.getByTestId("safe-activity-history");
      assert.deepEqual(await history.locator(".safe-activity-date-divider h3").allTextContents(), [
        "17 October 2026",
        "16 October 2026",
        "15 October 2026",
        "Future source dates",
        "Execution date unavailable",
      ]);
      assert.deepEqual(await history.locator(".safe-activity-nonce > span").allTextContents(), [
        "#6",
        "#5",
        "#4",
        "#3",
        "#2",
      ]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await page.screenshot({
        path: resolve(output, `source-dates-history-default-${width}.png`),
        fullPage: true,
      });
      await history
        .getByTestId("safe-activity-row")
        .first()
        .getByTestId("toggle-activity-summary")
        .focus();
      await page.keyboard.press("Enter");
      const source = history
        .getByTestId("safe-activity-row")
        .first()
        .locator(".safe-activity-row-details");
      await source.locator("summary").click();
      await source.getByText("2026-10-16T23:30:00Z", { exact: true }).waitFor();
      assert.equal(sourceReads(scenario).length, 0);
      assert.equal(inspectReads(scenario).length, 0);
      await page.screenshot({
        path: resolve(output, `source-dates-history-${width}.png`),
        fullPage: true,
      });
      await openActivityCategory(page, "pending");
      await row.locator(".safe-activity-nonce").click();
      await page.locator(".transaction-back").click();
      const competitor = pending.locator(
        `[data-proposal-hash="${competingRow.proposal.safeTxHash}"]`,
      );
      await competitor.locator(".safe-activity-nonce").click();
      await page.evaluate(() => window.history.go(-2));
      await page.waitForURL((url) => url.pathname.endsWith(proposal.safeTxHash));
      await page.clock.fastForward(600_000);
      await page.evaluate(() => window.history.go(2));
      await page.waitForURL((url) => url.pathname.endsWith(competingRow.proposal.safeTxHash));
      await frames(page);
      assert.equal(
        await competitor.locator(".safe-activity-age").textContent(),
        "12m ago",
        "An exact-hash transition refreshes time without enabling a detail timer",
      );
      await openActivityCategory(page, "history");
      await page.clock.fastForward(60_000);
      await page.evaluate(() => window.history.go(-2));
      await page.waitForURL((url) => url.pathname.endsWith(competingRow.proposal.safeTxHash));
      await frames(page);
      assert.equal(
        await competitor.locator(".safe-activity-age").textContent(),
        "13m ago",
        "History-to-exact-hash navigation refreshes the non-ticking clock",
      );
      assert.equal(
        ledger.filter((entry) => entry.scenario === scenario.name).length,
        6,
        "Date context changes add no API requests",
      );
      measurements.push({
        scenario: scenario.name,
        engine,
        width,
        reads,
        sourceReads: 0,
        inspectReads: 0,
      });
    } finally {
      await context.close();
    }
  }, Promise.resolve());
  await (["open", "more", "unknown-queue"] as const).reduce<Promise<void>>(
    async (previous, action) => {
      await previous;
      const context = await activeBrowser.newContext();
      try {
        await context.addInitScript(() => {
          Reflect.set(window, "newStartEvents", []);
          window.addEventListener(
            "storage",
            (event) => {
              if (event.key !== "safu.safe-activity.v1") return;
              const observed: unknown = Reflect.get(window, "newStartEvents");
              if (Array.isArray(observed)) observed.push(event.newValue);
              if (Reflect.get(window, "holdNewStartNotifications"))
                event.stopImmediatePropagation();
            },
            true,
          );
        });
        const scenario: Scenario = {
          name: `new-start-after-reset-${action}`,
          mode: "current",
          status: "ok",
        };
        const page = await start(
          context,
          scenario,
          action === "unknown-queue" ? "corrupt" : "saved",
        );
        if (action === "unknown-queue") {
          await page.getByTestId("add-safe").click();
          await page.getByTestId("safe-name").fill("Queued Safe");
          await page.getByTestId("chain-select").selectOption("31337");
          await page.getByTestId("safe-address").fill(otherSafe);
          await page.getByTestId("load-safe").click();
          await page.getByTestId("account-overview").waitFor();
          assert.equal(
            await page.getByTestId("continue-activity-import").count(),
            0,
            "Unreadable storage cannot enqueue automatic source work",
          );
          await waitForQuiet(page);
        } else {
          await openSaved(page);
          await page.evaluate(() => Reflect.set(window, "holdNewStartNotifications", true));
        }
        assert.equal(sourceReads(scenario).length, 0);
        const second = await start(context, scenario, "none");
        if (action !== "unknown-queue")
          await page.evaluate((key) => localStorage.setItem(key, "{broken"), activityKey);
        await second.getByTestId("activity-storage-repair").waitFor();
        await second.getByTestId("reset-unreadable-activity").click();
        await second.getByTestId("confirm-activity-reset").click();
        await second.getByTestId("activity-storage-repair").waitFor({ state: "detached" });
        const marker = await second.evaluate((key) => localStorage.getItem(key), activityKey);
        assert.ok(marker && marker !== "{broken");
        await page.waitForFunction((value) => {
          const observed: unknown = Reflect.get(window, "newStartEvents");
          return Array.isArray(observed) && observed.includes(value);
        }, marker);
        if (action === "open") {
          await page
            .locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`)
            .getByTestId("open-imported-proposal")
            .click();
          await page.waitForFunction(
            () =>
              document.querySelector("[data-testid=transaction-review]") !== null ||
              document
                .querySelector("[data-testid=activity-import-progress]")
                ?.textContent?.includes("Imported snapshots changed"),
          );
          assert.equal(await page.getByTestId("transaction-review").count(), 0);
          assert.equal(inspectReads(scenario).length, 0, "An old row refuses before fresh RPC");
        } else if (action === "more") {
          await openActivityCategory(page, "pending");
          await page.getByTestId("continue-safe-activity-pending").click();
          await page
            .getByTestId("activity-import-progress")
            .filter({ hasText: "Imported snapshots changed" })
            .waitFor();
          await waitForQuiet(page);
          assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
        } else {
          await frames(page);
          assert.equal(
            await page.getByTestId("continue-activity-import").count(),
            0,
            "The delivered reset event clears a queue even when its old generation was unknown",
          );
        }
        assert.equal(sourceReads(scenario).length, 0, "Old queued scopes/cursors do not restart");
        assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), marker);
        measurements.push({ resetBeforeNewStart: action, sourceReads: 0, inspectionReads: 0 });
      } finally {
        await context.close();
      }
    },
    Promise.resolve(),
  );
  const orphanContext = await activeBrowser.newContext();
  try {
    await orphanContext.addInitScript(() => {
      window.addEventListener(
        "storage",
        (event) => {
          if (
            Reflect.get(window, "delayOrphanNotifications") &&
            (event.key === "safu.safe-activity.v1" || event.key === "safu.saved-safes.v1")
          )
            event.stopImmediatePropagation();
        },
        true,
      );
    });
    const scenario: Scenario = {
      name: "orphan-readded-during-lock",
      mode: "current",
      status: "ok",
      hold: "source",
    };
    const first = await start(orphanContext, scenario);
    await first.evaluate(
      (input) => {
        localStorage.setItem(
          input.bookmarkKey,
          JSON.stringify({
            schemaVersion: input.bookmarkKey,
            safes: [input.bookmark, input.otherBookmark],
          }),
        );
        localStorage.setItem(
          input.activityKey,
          JSON.stringify({ schemaVersion: input.activityKey, pages: input.pages }),
        );
        window.dispatchEvent(new StorageEvent("storage", { key: input.bookmarkKey }));
      },
      {
        bookmarkKey,
        activityKey,
        bookmark,
        otherBookmark,
        // This campaign isolates generation/orphan admission, not stale page-zero refresh.
        // Keep the original source/event evidence and make only retrieval freshness current.
        pages: [sourcePage("pending"), scopedPage(otherSafe, "pending")].map((page) => ({
          ...page,
          retrievedAt: new Date().toISOString(),
        })),
      },
    );
    const second = await start(orphanContext, scenario, "none");
    await openSaved(second, "Operations");
    await second.evaluate(() => Reflect.set(window, "delayOrphanNotifications", true));
    await assertEventually(() => scenario.entered === true);
    const controller = await orphanContext.newPage();
    await controller.goto(`${origin}/blank`);
    assert.equal(await controller.locator("script").count(), 0, "The controller runs no app");
    // Preserve the controller's original 30s readiness deadline, including a
    // protocol evaluation that never settles. Only resolved true admits a phase.
    async function waitForOrphanState(predicate: () => Promise<boolean>) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      async function poll(): Promise<void> {
        if (stopped) return;
        if (await predicate()) return;
        if (stopped) return;
        await pause(10);
        return poll();
      }
      try {
        await Promise.race([
          poll(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              stopped = true;
              reject(new Error("Orphan storage/lock state did not settle within 30s"));
            }, 30_000);
          }),
        ]);
      } finally {
        stopped = true;
        if (timer) clearTimeout(timer);
      }
    }
    async function gatherOrphanDiagnostic(phase: string, oldRelease?: () => void) {
      const pageState = async (label: string, page: Page) => {
        try {
          return await page.evaluate((pageLabel) => {
            const messages = [
              ...document.querySelectorAll(
                '[role="alert"], [role="status"], [data-testid="activity-import-progress"]',
              ),
            ]
              .filter((element) => element.getClientRects().length > 0)
              .map((element) => element.textContent?.replace(/\s+/g, " ").trim())
              .filter((message): message is string => Boolean(message))
              .join(" | ")
              .slice(0, 240);
            return {
              label: pageLabel,
              path: location.pathname,
              visibility: document.visibilityState,
              focused: document.hasFocus(),
              readyState: document.readyState,
              activityBusy: document
                .querySelector("[data-testid=safe-activity]")
                ?.getAttribute("aria-busy"),
              message: messages,
            };
          }, label);
        } catch (failure) {
          return {
            label,
            error: failure instanceof Error ? failure.message.slice(0, 240) : "page unavailable",
          };
        }
      };
      const storageAndLocks = await controller.evaluate(
        async (input) => {
          let bookmarks: unknown = { readable: false, allowed: [] };
          try {
            const stored: unknown = JSON.parse(localStorage.getItem(input.bookmarkKey) ?? "null");
            if (stored && typeof stored === "object" && "safes" in stored) {
              const rows = Array.isArray(stored.safes) ? stored.safes : [];
              bookmarks = {
                readable: true,
                allowed: rows.slice(0, 4).map((row: unknown) => {
                  if (!row || typeof row !== "object") return { invalid: true };
                  return {
                    chainId: "chainId" in row ? row.chainId : undefined,
                    safe: "safe" in row ? row.safe : undefined,
                    name: "name" in row ? row.name : undefined,
                  };
                }),
              };
            }
          } catch {
            bookmarks = { readable: false, allowed: [] };
          }
          let activity: unknown = { readable: false };
          try {
            const stored: unknown = JSON.parse(localStorage.getItem(input.activityKey) ?? "null");
            if (stored && typeof stored === "object") {
              const pages =
                "entries" in stored && Array.isArray(stored.entries)
                  ? stored.entries.map((entry: unknown) =>
                      entry && typeof entry === "object" && "page" in entry ? entry.page : null,
                    )
                  : "pages" in stored && Array.isArray(stored.pages)
                    ? stored.pages
                    : [];
              const pageKindCounts: Record<string, number> = {};
              for (const page of pages) {
                const pageSafe =
                  page && typeof page === "object" && "safe" in page
                    ? String(page.safe)
                    : "invalid";
                const kind =
                  page && typeof page === "object" && "kind" in page
                    ? String(page.kind)
                    : "invalid";
                const key = `${pageSafe}:${kind}`;
                pageKindCounts[key] = (pageKindCounts[key] ?? 0) + 1;
              }
              const scopes =
                "scopes" in stored && Array.isArray(stored.scopes)
                  ? stored.scopes.slice(0, 4).map((scope: unknown) => {
                      if (!scope || typeof scope !== "object") return { invalid: true };
                      return {
                        chainId: "chainId" in scope ? scope.chainId : undefined,
                        safe: "safe" in scope ? scope.safe : undefined,
                        epoch: "epoch" in scope ? scope.epoch : undefined,
                        automatic: "automatic" in scope ? scope.automatic : undefined,
                      };
                    })
                  : [];
              activity = {
                readable: true,
                schemaVersion: "schemaVersion" in stored ? stored.schemaVersion : undefined,
                generation: "generation" in stored ? stored.generation : undefined,
                pageKindCounts,
                scopeEpochs: scopes,
              };
            }
          } catch {
            activity = { readable: false };
          }
          const locks = await navigator.locks.query();
          return {
            bookmarks,
            activity,
            locks: {
              pending: (locks.pending ?? [])
                .filter((lock) => lock.name === "safu.safe-activity")
                .map((lock) => ({ name: lock.name, mode: lock.mode })),
              held: (locks.held ?? [])
                .filter((lock) => lock.name === "safu.safe-activity")
                .map((lock) => ({ name: lock.name, mode: lock.mode })),
            },
          };
        },
        { bookmarkKey, activityKey },
      );
      return {
        phase,
        storageAndLocks,
        pages: await Promise.all([
          pageState("first-app", first),
          pageState("second-app", second),
          pageState("controller", controller),
        ]),
        sourceReads: sourceReads(scenario).map((entry, index) => ({ index, query: entry.query })),
        hold: scenario.hold ?? null,
        entered: scenario.entered === true,
        releasePresent: typeof scenario.release === "function",
        releaseIsOld: oldRelease ? scenario.release === oldRelease : null,
        scenarioErrors: errors
          .filter((message) => message.startsWith(`${scenario.name} (`))
          .slice(-8),
      };
    }
    async function orphanDiagnostic(phase: string, oldRelease?: () => void) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          gatherOrphanDiagnostic(phase, oldRelease),
          new Promise<{ phase: string; unavailable: true }>((done) => {
            timer = setTimeout(() => done({ phase, unavailable: true }), 2_000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    // The controller only coordinates storage and locks. Keep the retained app
    // foregrounded so it may schedule the intended automatic replacement.
    await second.bringToFront();
    await controller.evaluate(() => {
      void navigator.locks.request(
        "safu.safe-activity",
        () =>
          new Promise<void>((finish) => {
            Reflect.set(window, "releaseOrphanLock", finish);
          }),
      );
    });
    await controller.waitForFunction(
      () => typeof Reflect.get(window, "releaseOrphanLock") === "function",
    );
    await controller.evaluate(
      (key) => localStorage.setItem(key, JSON.stringify({ schemaVersion: key, safes: [] })),
      bookmarkKey,
    );
    // waitForFunction treats an async predicate's Promise as truthy, including
    // one resolving false. Await each lock/state sample before deciding to poll.
    await waitForOrphanState(() =>
      controller.evaluate(
        async () =>
          ((await navigator.locks.query()).pending ?? []).filter(
            (lock) => lock.name === "safu.safe-activity",
          ).length >= 1,
      ),
    );
    // The first tab has already selected both scopes for cleanup. Hold subsequent
    // notifications so only the callback's fresh membership read can preserve B.
    await first.evaluate(() => Reflect.set(window, "delayOrphanNotifications", true));
    await controller.evaluate(
      (input) =>
        localStorage.setItem(
          input.key,
          JSON.stringify({ schemaVersion: input.key, safes: [input.bookmark] }),
        ),
      { key: bookmarkKey, bookmark: otherBookmark },
    );
    // Cleanup A rotates the global generation. Finish that semantic phase before
    // releasing the old B response: cross-context lock grant order is not a test
    // control. The replacement remains held so the obsolete page's refusal can
    // still be observed independently.
    const oldRelease = scenario.release;
    assert.ok(oldRelease);
    await controller.evaluate(() => {
      const release: unknown = Reflect.get(window, "releaseOrphanLock");
      if (typeof release === "function") release();
    });
    await waitForOrphanState(() =>
      controller.evaluate(
        async (input) => {
          const locks = await navigator.locks.query();
          if (
            [...(locks.pending ?? []), ...(locks.held ?? [])].some(
              (lock) => lock.name === "safu.safe-activity",
            )
          )
            return false;
          try {
            const stored: unknown = JSON.parse(localStorage.getItem(input.activityKey) ?? "null");
            if (
              !stored ||
              typeof stored !== "object" ||
              !("generation" in stored) ||
              typeof stored.generation !== "string" ||
              stored.generation === "legacy" ||
              !("entries" in stored) ||
              !Array.isArray(stored.entries)
            )
              return false;
            const pages: unknown[] = stored.entries.map((entry: unknown) =>
              entry && typeof entry === "object" && "page" in entry ? entry.page : null,
            );
            const preserved = pages.filter(
              (page) =>
                page !== null &&
                typeof page === "object" &&
                "safe" in page &&
                page.safe === input.preservedSafe,
            );
            return (
              pages.every(
                (page) =>
                  page === null ||
                  typeof page !== "object" ||
                  !("safe" in page) ||
                  page.safe !== input.removedSafe,
              ) &&
              preserved.length === 1 &&
              preserved.some(
                (page) =>
                  page !== null &&
                  typeof page === "object" &&
                  "kind" in page &&
                  page.kind === "pending",
              )
            );
          } catch {
            return false;
          }
        },
        { activityKey, removedSafe: safe, preservedSafe: otherSafe },
      ),
    );
    oldRelease();
    try {
      await assertEventually(
        () => sourceReads(scenario).length === 2 && scenario.release !== oldRelease,
      );
    } catch (failure) {
      const diagnostic = await orphanDiagnostic("post-timeout", oldRelease);
      console.error(`ORPHAN_CI_DIAGNOSTIC ${JSON.stringify(diagnostic)}`);
      throw failure;
    }
    const fenced: unknown = await controller.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
      activityKey,
    );
    assert.ok(
      fenced && typeof fenced === "object" && "entries" in fenced && Array.isArray(fenced.entries),
    );
    assert.deepEqual(
      fenced.entries
        .map((value: unknown) => safeActivityEntrySchema.parse(value).page)
        .filter((page) => page.safe === otherSafe)
        .map((page) => page.kind),
      ["pending"],
      "The released old-generation history response cannot persist before its fresh replacement",
    );
    delete scenario.hold;
    scenario.release?.();
    await waitForQuiet(second);
    await waitForOrphanState(() =>
      controller.evaluate(async () => {
        const state = await navigator.locks.query();
        return [...(state.pending ?? []), ...(state.held ?? [])].every(
          (lock) => lock.name !== "safu.safe-activity",
        );
      }),
    );
    const preserved: unknown = await controller.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
      activityKey,
    );
    assert.ok(
      preserved &&
        typeof preserved === "object" &&
        "entries" in preserved &&
        Array.isArray(preserved.entries),
    );
    const pages = preserved.entries.map(
      (item: unknown) => safeActivityEntrySchema.parse(item).page,
    );
    assert.equal(
      pages.filter((page) => page.safe === safe).length,
      0,
      "The actual orphan A is removed",
    );
    assert.deepEqual(
      pages
        .filter((page) => page.safe === otherSafe)
        .map((page) => page.kind)
        .sort(),
      ["history", "pending"],
      "Re-added B preserves its original and newly saved pages despite the stale cleanup list",
    );
    assert.deepEqual(
      (
        await second
          .getByTestId("safe-activity-row")
          .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-proposal-hash")))
      ).sort(),
      pages.flatMap((page) => page.rows.map((row) => row.proposal.safeTxHash)).sort(),
      "The re-added Safe also retains every pending/history row in the tab",
    );
    assert.equal(
      sourceReads(scenario).length,
      2,
      "One obsolete generation read and one fresh missing-history read",
    );
    assert.ok(
      sourceReads(scenario).every((entry) => {
        const query = new URLSearchParams(entry.query);
        return (
          query.get("kind") === "history" &&
          query.get("chainId") === "31337" &&
          query.get("safe") === otherSafe &&
          query.get("offset") === "0"
        );
      }),
    );
    measurements.push({
      orphanCleanup: "fresh-membership-inside-lock",
      preservedNewPage: true,
      sourceReads: 2,
      obsoleteGenerationReads: 1,
    });
  } finally {
    await orphanContext.close();
  }
  const repairContext = await activeBrowser.newContext({
    acceptDownloads: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const scenario: Scenario = { name: "explicit-storage-repair", mode: "current", status: "ok" };
    const page = await start(repairContext, scenario);
    await page.evaluate(() => {
      localStorage.setItem(
        "safu.tracked-tokens.v1",
        JSON.stringify({ schemaVersion: "safu.tracked-tokens.v1", tokens: [] }),
      );
      sessionStorage.setItem(
        "safu.submission.v1",
        JSON.stringify({
          schemaVersion: "safu.submission.v1",
          status: "submitted",
          chainId: 31337,
          safe: "0x4444444444444444444444444444444444444444",
          transactionHash: `0x${"ab".repeat(32)}`,
        }),
      );
    });
    await page.reload();
    await openSaved(page);
    await review(page);
    await fields(page);
    const unrelated = await page.evaluate(() => ({
      bookmarks: localStorage.getItem("safu.saved-safes.v1"),
      tokens: localStorage.getItem("safu.tracked-tokens.v1"),
      submitted: sessionStorage.getItem("safu.submission.v1"),
    }));
    const raw = "{broken 😀";
    await page.evaluate(
      (input) => {
        localStorage.setItem(input.key, input.raw);
        window.dispatchEvent(new StorageEvent("storage", { key: input.key }));
      },
      { key: activityKey, raw },
    );
    const repair = page.getByTestId("activity-storage-repair");
    await repair.waitFor();
    const requests = ledger.length;
    await page.getByTestId("reset-unreadable-activity").click();
    await page.getByTestId("activity-reset-dialog").waitFor();
    await page.getByTestId("cancel-activity-reset").click();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), raw);
    assert.equal(ledger.length, requests, "Opening/canceling reset does not fetch");
    const downloaded = page.waitForEvent("download");
    await page.getByTestId("backup-unreadable-activity").click();
    const backup = await (await downloaded).path();
    assert.ok(backup);
    assert.equal(
      await readFile(backup, "utf8"),
      raw,
      "The raw backup is exact, not JSON stringification",
    );
    assert.match(await page.getByTestId("activity-repair-message").innerText(), /does not prove/);
    await page.getByTestId("reset-unreadable-activity").click();
    await page.evaluate((key) => localStorage.setItem(key, "{changed"), activityKey);
    await page.getByTestId("confirm-activity-reset").click();
    await page.getByTestId("activity-repair-message").filter({ hasText: "data changed" }).waitFor();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), "{changed");
    await page.getByTestId("cancel-activity-reset").click();
    await page.evaluate((input) => localStorage.setItem(input.key, input.raw), {
      key: activityKey,
      raw,
    });
    await page.evaluate((key) => {
      const originalSet = Storage.prototype.setItem;
      const originalGet = Storage.prototype.getItem;
      Storage.prototype.setItem = function (name, value) {
        if (name === key && Reflect.get(window, "resetWriteFault"))
          throw new DOMException("Controlled quota", "QuotaExceededError");
        originalSet.call(this, name, value);
        if (name === key && Reflect.get(window, "resetReadbackFault"))
          Reflect.set(window, "resetWritten", true);
      };
      Storage.prototype.getItem = function (name) {
        if (name === key && Reflect.get(window, "resetWritten"))
          throw new DOMException("Controlled readback", "SecurityError");
        return originalGet.call(this, name);
      };
      Reflect.set(window, "resetWriteFault", true);
    }, activityKey);
    await page.getByTestId("reset-unreadable-activity").click();
    await page.getByTestId("confirm-activity-reset").click();
    await page
      .getByTestId("activity-repair-message")
      .filter({ hasText: "could not be reset" })
      .waitFor();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), raw);
    await page.evaluate(() => {
      Reflect.set(window, "resetWriteFault", false);
      Reflect.set(window, "resetReadbackFault", true);
    });
    await page.getByTestId("confirm-activity-reset").click();
    await page
      .getByTestId("activity-repair-message")
      .filter({ hasText: "written but could not be confirmed" })
      .waitFor();
    await page.evaluate(() => {
      Reflect.set(window, "resetReadbackFault", false);
      Reflect.set(window, "resetWritten", false);
    });
    const unconfirmed = await page.evaluate((key) => localStorage.getItem(key), activityKey);
    assert.ok(unconfirmed?.includes('"schemaVersion":"safu.safe-activity.v7"'));
    assert.equal(await page.getByTestId("activity-storage-repair").count(), 1);
    await fields(page);
    await page.getByTestId("cancel-activity-reset").click();
    // Controlled restoration only: exercise the successful branch from the same
    // unreadable bytes after the independent write/readback fault probes.
    await page.evaluate(
      (input) => {
        localStorage.setItem(input.key, input.raw);
        window.dispatchEvent(new StorageEvent("storage", { key: input.key }));
      },
      { key: activityKey, raw },
    );
    assert.equal(ledger.length, requests, "Confirmation faults perform no network work");
    // Hold the actual browser lock briefly. Reset queues, then succeeds once the
    // owner releases it; no network or user interaction runs under Safu's lock.
    const lockPage = await start(repairContext, scenario, "none");
    await lockPage.evaluate(() => {
      const waiting = navigator.locks.request(
        "safu.safe-activity",
        () =>
          new Promise<void>((done) => {
            Reflect.set(window, "releaseActivityLock", done);
          }),
      );
      Reflect.set(window, "heldActivityLock", waiting);
    });
    await lockPage.waitForFunction(
      () => typeof Reflect.get(window, "releaseActivityLock") === "function",
    );
    await page.getByTestId("reset-unreadable-activity").click();
    await page.getByTestId("confirm-activity-reset").click();
    assert.equal(await page.getByTestId("confirm-activity-reset").isDisabled(), true);
    await lockPage.evaluate(() => {
      const release: unknown = Reflect.get(window, "releaseActivityLock");
      if (typeof release === "function") release();
    });
    await page.getByTestId("activity-reset-dialog").waitFor({ state: "detached" });
    assert.equal(ledger.length, requests + 1, "Only the new controlled tab loaded chain metadata");
    const stored: unknown = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
      activityKey,
    );
    assert.ok(
      stored &&
        typeof stored === "object" &&
        "generation" in stored &&
        typeof stored.generation === "string" &&
        "entries" in stored &&
        Array.isArray(stored.entries),
    );
    assert.match(stored.generation, /^[0-9a-f-]{36}$/);
    assert.deepEqual(stored.entries, []);
    await fields(page);
    assert.equal((await page.getByTestId("approval-count").innerText()).trim(), "2 / 2");
    assert.match(
      await page.getByTestId("submission-hash").inputValue(),
      new RegExp("ab".repeat(32)),
    );
    assert.deepEqual(
      await page.evaluate(() => ({
        bookmarks: localStorage.getItem("safu.saved-safes.v1"),
        tokens: localStorage.getItem("safu.tracked-tokens.v1"),
        submitted: sessionStorage.getItem("safu.submission.v1"),
      })),
      unrelated,
    );
    const approvalDownload = page.waitForEvent("download");
    await page.getByTestId("export-signature").click();
    const approvalFile = await (await approvalDownload).path();
    assert.ok(approvalFile);
    assert.equal(JSON.parse(await readFile(approvalFile, "utf8")).length, 2);
    await page.getByRole("button", { name: "Back to account", exact: true }).click();
    assert.equal(await page.getByTestId("review-exit-dialog").count(), 0);
    await openActivityCategory(page, "pending");
    await page.getByTestId("continue-safe-activity-pending").click();
    await page.getByTestId("safe-activity-row").first().waitFor();
    const epoch = stored.generation;
    await page.reload();
    await openSaved(page);
    assert.equal(
      await page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row").count(),
      2,
    );
    assert.equal(sourceReads(scenario).length, 1);
    const after: unknown = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
      activityKey,
    );
    assert.ok(after && typeof after === "object" && "generation" in after);
    assert.equal(after.generation, epoch);
    measurements.push({
      repair: "explicit-only",
      rawBackupExact: true,
      checkedReviewPreserved: true,
      submittedReferencePreserved: true,
      generation: epoch,
    });
  } finally {
    await repairContext.close();
  }

  await (["source", "inspect"] as const).reduce<Promise<void>>(async (previous, hold) => {
    await previous;
    const context = await activeBrowser.newContext();
    await context.addInitScript(() => {
      window.addEventListener(
        "storage",
        (event) => {
          if (
            event.key !== "safu.safe-activity.v1" ||
            !Reflect.get(window, "delayActivityNotifications")
          )
            return;
          event.stopImmediatePropagation();
          const delayed: unknown = Reflect.get(window, "delayedActivityNotifications");
          if (Array.isArray(delayed))
            delayed.push({ key: event.key, oldValue: event.oldValue, newValue: event.newValue });
        },
        true,
      );
    });
    try {
      const scenario: Scenario = {
        name: `reset-before-late-${hold}`,
        mode: "current",
        status: "ok",
        hold,
      };
      const page = await start(context, scenario);
      await openSaved(page);
      if (hold === "inspect") {
        await installPageQuota(page);
        await openActivityCategory(page, "pending");
        await page.getByTestId("continue-safe-activity-pending").click();
        await page.getByTestId("activity-recovery").waitFor();
        await page.evaluate(() => Reflect.set(window, "activityQuota", false));
      }
      const priorRows = await page.getByTestId("safe-activity-row").count();
      await page.evaluate(() => {
        Reflect.set(window, "delayActivityNotifications", true);
        Reflect.set(window, "delayedActivityNotifications", []);
      });
      if (hold === "source") {
        await openActivityCategory(page, "pending");
        await page.getByTestId("continue-safe-activity-pending").click();
      } else
        await page
          .locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`)
          .getByTestId("open-imported-proposal")
          .click();
      await assertEventually(() => scenario.entered === true);
      const second = await start(context, scenario, "none");
      await second.evaluate((key) => {
        localStorage.setItem(key, "{broken");
        window.dispatchEvent(new StorageEvent("storage", { key }));
      }, activityKey);
      await second.getByTestId("reset-unreadable-activity").click();
      await second.getByTestId("confirm-activity-reset").click();
      await second.getByTestId("activity-storage-repair").waitFor({ state: "detached" });
      const marker = await second.evaluate((key) => localStorage.getItem(key), activityKey);
      assert.equal(await page.getByTestId("safe-activity-row").count(), priorRows);
      assert.equal(
        (await page.getByTestId("activity-import-progress").allTextContents())
          .join(" ")
          .includes("another tab"),
        false,
        "The old document has not received the reset notification",
      );
      scenario.release?.();
      await pause(100);
      await writeFile(
        resolve(output, `reset-${hold}-debug.json`),
        JSON.stringify(
          {
            body: await page.locator("body").innerText(),
            delayed: await page.evaluate(() => Reflect.get(window, "delayedActivityNotifications")),
            ledger: ledger.filter((entry) => entry.scenario === scenario.name),
          },
          null,
          2,
        ),
      );
      await page
        .getByTestId("activity-import-progress")
        .filter({ hasText: "snapshots changed" })
        .waitFor();
      assert.equal(await page.getByTestId("transaction-review").count(), 0);
      assert.equal(await page.getByTestId("approval-count").count(), 0);
      assert.equal(
        await page.evaluate((key) => localStorage.getItem(key), activityKey),
        marker,
        "A reset epoch fences a late response before any notification reaches the old UI",
      );
      assert.equal(
        await page.getByTestId("activity-recovery").count(),
        hold === "inspect" ? 1 : 0,
        "Only a page received before the remote reset remains available for download",
      );
      assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
      assert.equal(await page.getByTestId("open-imported-proposal").count(), 0);
      if (hold === "inspect") {
        assert.match(await page.getByTestId("activity-recovery").innerText(), /download only/);
        assert.equal(await page.getByTestId("continue-safe-activity-pending").isDisabled(), true);
      }
      assert.equal(sourceReads(scenario).length, 1);
      assert.equal(inspectReads(scenario).length, hold === "inspect" ? 1 : 0);
      await page.evaluate(() => {
        Reflect.set(window, "delayActivityNotifications", false);
        window.dispatchEvent(new StorageEvent("storage", { key: "safu.safe-activity.v1" }));
      });
      await page.getByTestId("safe-activity-row").first().waitFor({ state: "detached" });
      assert.equal(await page.getByTestId("activity-review-error").count(), 0);
      if (hold === "inspect") {
        assert.equal(
          await page.getByTestId("activity-recovery").count(),
          1,
          "Delayed notification also preserves only the download copy",
        );
        const download = page.waitForEvent("download");
        await page.getByTestId("download-activity-recovery").click();
        const saved = await (await download).path();
        assert.ok(saved);
        assert.deepEqual(
          safeImportPageSchema.parse(JSON.parse(await readFile(saved, "utf8"))),
          sourcePage("pending", 2),
        );
        await page.getByTestId("activity-recovery").waitFor({ state: "detached" });
        assert.equal(
          await page.getByTestId("safe-activity-row").count(),
          0,
          "Acknowledging the fenced page never redisplays it",
        );
        assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), marker);
        assert.equal(
          sourceReads(scenario).length,
          1,
          "Acknowledgement does not rescan or save the copy",
        );

        // A normally delivered remote reset also keeps an already received page,
        // while a confirmed reset in the owning tab deliberately discards its copy.
        await page.evaluate(() => Reflect.set(window, "activityQuota", true));
        await openActivityCategory(page, "pending");
        await page.getByTestId("continue-safe-activity-pending").click();
        await page.getByTestId("activity-recovery").waitFor();
        await page.evaluate(() => Reflect.set(window, "activityQuota", false));
        await second.evaluate((key) => {
          localStorage.setItem(key, "{remote again");
          window.dispatchEvent(new StorageEvent("storage", { key }));
        }, activityKey);
        await second.getByTestId("reset-unreadable-activity").click();
        await second.getByTestId("confirm-activity-reset").click();
        await second.getByTestId("activity-storage-repair").waitFor({ state: "detached" });
        await page.getByTestId("activity-recovery").filter({ hasText: "download only" }).waitFor();
        assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
        const remoteMarker = await page.evaluate((key) => localStorage.getItem(key), activityKey);
        await page.getByTestId("discard-activity-recovery").click();
        await page.getByTestId("activity-recovery").waitFor({ state: "detached" });
        assert.equal(
          await page.evaluate((key) => localStorage.getItem(key), activityKey),
          remoteMarker,
          "Discarding the tab copy never writes over remote state",
        );
        assert.equal(await page.getByTestId("safe-activity-row").count(), 0);

        await page.evaluate(() => Reflect.set(window, "activityQuota", true));
        await openActivityCategory(page, "pending");
        await page.getByTestId("continue-safe-activity-pending").click();
        await page.getByTestId("activity-recovery").waitFor();
        await page.evaluate((key) => {
          Reflect.set(window, "activityQuota", false);
          localStorage.setItem(key, "{local reset");
          window.dispatchEvent(new StorageEvent("storage", { key }));
        }, activityKey);
        await page.getByTestId("reset-unreadable-activity").click();
        await page.getByTestId("confirm-activity-reset").click();
        await page.getByTestId("activity-storage-repair").waitFor({ state: "detached" });
        assert.equal(
          await page.getByTestId("activity-recovery").count(),
          0,
          "Local confirmation explicitly discards this tab's unsaved copy",
        );
        assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
        assert.equal(sourceReads(scenario).length, 3);
      }
      measurements.push({
        repairRace: hold,
        preexistingPageDownloadOnly: hold === "inspect",
        delayedNotifications: true,
        oldResponseDiscarded: true,
      });
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  const noLocksContext = await activeBrowser.newContext();
  try {
    await noLocksContext.addInitScript(() =>
      Object.defineProperty(navigator, "locks", { value: undefined }),
    );
    const scenario: Scenario = { name: "missing-storage-locks", mode: "current", status: "ok" };
    const page = await start(noLocksContext, scenario);
    await openSaved(page);
    await page
      .locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`)
      .getByTestId("open-imported-proposal")
      .click();
    await page
      .getByTestId("activity-review-error")
      .filter({ hasText: "could not be locked" })
      .waitFor();
    await openActivityCategory(page, "pending");
    await page.getByTestId("continue-safe-activity-pending").click();
    await page
      .getByTestId("activity-import-progress")
      .filter({ hasText: "could not be locked" })
      .waitFor();
    assert.equal(inspectReads(scenario).length, 0);
    assert.equal(sourceReads(scenario).length, 0);
    await page.getByTestId("account-home").click();
    await page.getByTestId("open-transaction-home").click();
    await page.getByTestId("proposal-file").setInputFiles({
      name: "proposal.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(proposal)),
    });
    await page.getByTestId("import-proposal").click();
    await page.getByTestId("transaction-review").waitFor();
    await fields(page);
    assert.equal(
      inspectReads(scenario).length,
      1,
      "Ordinary proposal files do not depend on snapshot locks",
    );
  } finally {
    await noLocksContext.close();
  }

  await [320, 390, 1280].reduce<Promise<void>>(async (step, width) => {
    await step;
    const context = await activeBrowser.newContext({ viewport: { width, height: 844 } });
    try {
      const scenario: Scenario = { name: `row-feedback-${width}`, mode: "unknown", status: "ok" };
      const page = await start(context, scenario);
      await openSaved(page);
      const row = page.locator(
        `[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`,
      );
      const button = row.getByTestId("open-imported-proposal");
      const header = await activityHeader(row);
      await button.click();
      const failure = row.getByTestId("activity-review-error");
      await failure.waitFor();
      stableActivityHeader(header, await activityHeader(row));
      const bounds = await failure.boundingBox();
      assert.ok(
        bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844,
        "The clicked row displays its failure within the mobile viewport without scrolling",
      );
      assert.match(await failure.innerText(), /could not complete|unavailable|try again/i);
      assert.equal(await page.getByTestId("transaction-review").count(), 0);
      assert.equal(inspectReads(scenario).length, 1);
      assert.equal(sourceReads(scenario).length, 0);
      assert.equal(await page.getByTestId("activity-review-error").count(), 1);
      await page.screenshot({ path: resolve(output, `activity-review-error-${width}.png`) });
      await checkActivityHeader(
        page,
        row,
        headerMeasurements,
        scenario.name,
        resolve(output, `activity-review-error-${width}-expanded.png`),
      );
      scenario.mode = "current";
      await button.focus();
      await page.keyboard.press("Enter");
      await page.getByTestId("transaction-review").waitFor();
      await fields(page);
      assert.equal(
        inspectReads(scenario).length,
        2,
        "Keyboard retry starts exactly one fresh check",
      );
      assert.equal(await page.getByTestId("activity-review-error").count(), 0);
      assert.equal((await page.getByTestId("approval-count").innerText()).trim(), "2 / 2");
      measurements.push({ scenario: scenario.name, width, inlineFailureBounds: bounds });
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  await (["cancel", "switch", "timeout"] as const).reduce<Promise<void>>(async (step, action) => {
    await step;
    const context = await activeBrowser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const scenario: Scenario = {
        name: `row-pending-${action}`,
        mode: "current",
        status: "ok",
        hold: "inspect",
      };
      const page = await start(context, scenario);
      await seedActivity(page, initialPages);
      await openSaved(page);
      const row = page.locator(
        `[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`,
      );
      await row.getByTestId("open-imported-proposal").click();
      await row.getByTestId("activity-review-pending").waitFor();
      await assertEventually(() => scenario.entered === true);
      assert.equal(inspectReads(scenario).length, 1);
      assert.equal(await page.getByTestId("transaction-review").count(), 0);
      const release = scenario.release;
      assert.ok(release);
      if (action === "timeout") {
        await row.getByTestId("activity-review-error").waitFor({ timeout: 30_000 });
        const failure = row.getByTestId("activity-review-error");
        assert.match(await failure.innerText(), /took too long/);
        const bounds = await failure.boundingBox();
        assert.ok(
          bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844,
          "Timeout remains visible beside the mobile row",
        );
        assert.equal(inspectReads(scenario).length, 1, "Timeout must not retry");
        release();
        await pause(100);
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
        assert.equal(await page.getByTestId("activity-review-error").count(), 1);
      } else if (action === "cancel") {
        await row.getByTestId("cancel-imported-proposal").click();
        assert.equal(await row.getByTestId("activity-review-pending").count(), 0);
        assert.equal(await row.getByTestId("activity-review-error").count(), 0);
        delete scenario.hold;
        scenario.mode = "unknown";
        const otherRow = page.locator(
          `[data-testid=safe-activity-row][data-proposal-hash="${competingRow.proposal.safeTxHash}"]`,
        );
        await otherRow.getByTestId("open-imported-proposal").click();
        await otherRow.getByTestId("activity-review-error").waitFor();
        release();
        await pause(100);
        assert.equal(
          await row.getByTestId("activity-review-error").count(),
          0,
          "Canceled old row cannot replace the new operation's feedback",
        );
        assert.equal(await otherRow.getByTestId("activity-review-error").count(), 1);
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
        assert.equal(inspectReads(scenario).length, 2);
      } else {
        await page.getByTestId("safe-picker-trigger").click();
        await page
          .locator(`[data-testid=safe-picker-option][data-safe-address="${otherSafe}"]`)
          .click();
        await page.getByTestId("account-overview").waitFor();
        release();
        await pause(100);
        assert.equal(await page.getByTestId("activity-review-pending").count(), 0);
        assert.equal(await page.getByTestId("activity-review-error").count(), 0);
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
        assert.equal(await page.getByTestId("approval-count").count(), 0);
        assert.equal(inspectReads(scenario).length, 1);
      }
      assert.equal(sourceReads(scenario).length, 0);
      measurements.push({ scenario: scenario.name, inspectReads: inspectReads(scenario).length });
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  const initialContext = await activeBrowser.newContext({
    viewport: { width: 390, height: 900 },
    acceptDownloads: true,
  });
  try {
    const scenario: Scenario = { name: "initial-and-retained", mode: "current", status: "ok" };
    const page = await start(initialContext, scenario, "none");
    assert.equal(sourceReads(scenario).length, 0, "Home does not query the index");
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("Treasury");
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(safe);
    await page.getByTestId("load-safe").click();
    await openActivityCategory(page, "pending");
    await page
      .getByTestId("safe-activity-pending")
      .getByTestId("safe-activity-row")
      .first()
      .waitFor();
    await waitForQuiet(page);
    assert.equal(sourceReads(scenario).length, 2, "Only initial pending/history pages are read");
    assert.ok(
      (sourceReads(scenario)[1]?.at ?? 0) - (sourceReads(scenario)[0]?.at ?? 0) >= 590,
      "Source starts are paced",
    );
    assert.equal(
      await page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row").count(),
      2,
    );
    assert.equal(
      await page
        .getByTestId("safe-activity-history")
        .getByRole("button", { name: "Review", exact: true })
        .count(),
      0,
    );
    const amount = page.locator(
      `[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"] .safe-activity-value`,
    );
    assert.ok((await amount.innerText()).includes("1.2345 ETH"));
    assert.ok(
      (await amount.getAttribute("title"))?.includes("1.23456789 ETH"),
      "Compact rows retain the exact native amount in their accessible value context",
    );
    await [320, 390, 768, 1280].reduce<Promise<void>>(async (step, width) => {
      await step;
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      const layout = await page.evaluate(() => ({
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
      }));
      assert.ok(layout.scrollWidth <= width, "Activity list has no horizontal overflow");
      const importCompletion = await importFeedbackPresentation(
        page.getByTestId("activity-import-progress"),
        true,
      );
      measurements.push({ ...layout, importCompletion });
      await page.screenshot({ path: resolve(output, `activity-${width}.png`), fullPage: true });
    }, Promise.resolve());
    const pendingMore = page.getByTestId("continue-safe-activity-pending");
    await pendingMore.focus();
    await page.keyboard.press("Enter");
    const remainingOffsets = Array.from(
      { length: SAFE_IMPORT_LIMITS.pages - 1 },
      (_, index) => (index + 1) * SAFE_IMPORT_LIMITS.pageSize,
    );
    await remainingOffsets.reduce<Promise<void>>(async (previousPage, offset) => {
      await previousPage;
      const hasPage = await page.evaluate(
        ({ key, offset: wantedOffset }) => {
          const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
          return (
            stored !== null &&
            typeof stored === "object" &&
            "entries" in stored &&
            Array.isArray(stored.entries) &&
            stored.entries
              .map((entry: unknown) =>
                entry && typeof entry === "object" && "page" in entry ? entry.page : null,
              )
              .some(
                (value: unknown) =>
                  value !== null &&
                  typeof value === "object" &&
                  "kind" in value &&
                  value.kind === "pending" &&
                  "offset" in value &&
                  value.offset === wantedOffset,
              )
          );
        },
        { key: activityKey, offset },
      );
      if (!hasPage) await pendingMore.scrollIntoViewIfNeeded();
      await page.waitForFunction(
        ({ key, offset: wantedOffset }) => {
          const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
          return (
            stored !== null &&
            typeof stored === "object" &&
            "entries" in stored &&
            Array.isArray(stored.entries) &&
            stored.entries
              .map((entry: unknown) =>
                entry && typeof entry === "object" && "page" in entry ? entry.page : null,
              )
              .some(
                (value: unknown) =>
                  value !== null &&
                  typeof value === "object" &&
                  "kind" in value &&
                  value.kind === "pending" &&
                  "offset" in value &&
                  value.offset === wantedOffset,
              )
          );
        },
        { key: activityKey, offset },
      );
    }, Promise.resolve());
    await waitForQuiet(page);
    const retainedReadCount = SAFE_IMPORT_LIMITS.pages + 1;
    assert.equal(
      sourceReads(scenario).length,
      retainedReadCount,
      `Exactly eleven pagination reads: ${JSON.stringify({
        count: sourceReads(scenario).length,
        queries: sourceReads(scenario)
          .slice(0, 16)
          .map((entry) => entry.query),
      })}`,
    );
    assert.deepEqual(
      sourceReads(scenario).map((entry) => {
        const query = new URLSearchParams(entry.query);
        return [query.get("kind"), Number(query.get("offset"))];
      }),
      [["pending", 0], ["history", 0], ...remainingOffsets.map((offset) => ["pending", offset])],
      "Exactly ten two-row pending pages and one initial history page; no duplicate or skipped cursor",
    );
    assert.equal(
      await page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row").count(),
      SAFE_IMPORT_LIMITS.pages * SAFE_IMPORT_LIMITS.pageSize,
    );
    assert.equal(await pendingMore.count(), 0, "Ten pages stop at the shared cursor bound");
    scenario.status = "unavailable";
    await page.reload();
    await openSaved(page);
    assert.equal(
      sourceReads(scenario).length,
      retainedReadCount,
      "Reload/saved account uses retained data without index access",
    );
    await review(page);
    await fields(page);
    const provenance = await page.getByTestId("imported-activity-review").innerText();
    assert.match(provenance, /1 invalid/);
    assert.match(provenance, /2 unsupported/);
    assert.match(provenance, /unverified/i);
    assert.equal(
      inspectReads(scenario).length,
      1,
      "Explicit Review performs a fresh ordinary account check",
    );
    assert.equal(
      (await page.getByTestId("approval-count").textContent())?.trim(),
      "2 / 2",
      "Wrong claimed owner is not a third approval",
    );
    await (["future", "consumed", "removed", "current"] as const).reduce<Promise<void>>(
      async (step, mode) => {
        await step;
        scenario.mode = mode;
        const refreshed = page.waitForResponse(
          (response) => new URL(response.url()).pathname === "/api/proposal/inspect",
        );
        await page.getByRole("button", { name: "Refresh account check", exact: true }).click();
        await refreshed;
        await page.waitForFunction(() =>
          [...document.querySelectorAll<HTMLButtonElement>("button")].some(
            (button) =>
              button.getAttribute("aria-label") === "Refresh account check" &&
              !button.disabled &&
              button.getAttribute("aria-disabled") !== "true",
          ),
        );
        if (mode === "future") await page.getByTestId("approval-queued").waitFor();
        if (mode === "consumed") await page.getByTestId("approval-stale").waitFor();
        if (mode === "removed") {
          await page.getByTestId("retained-approvals").waitFor();
          await page.waitForFunction(
            () =>
              document.querySelector("[data-testid=approval-count]")?.textContent?.trim() ===
              "1 / 2",
          );
        }
        assert.equal(
          await page.getByTestId("simulate-execution").isDisabled(),
          true,
          "No payer is connected; stale/current source data cannot submit",
        );
        await fields(page);
      },
      Promise.resolve(),
    );
    const retainedApprovalBytes = await page.getByTestId("signature-output").inputValue();
    assert.deepEqual(
      JSON.parse(retainedApprovalBytes),
      signatures.toSorted((left, right) =>
        left.owner.toLowerCase().localeCompare(right.owner.toLowerCase()),
      ),
    );
    const retainedSourceBytes = await page.evaluate(
      (key) => localStorage.getItem(key),
      activityKey,
    );
    const beforeBackInspections = inspectReads(scenario).length;
    await page.getByRole("button", { name: "Back to account", exact: true }).click();
    await page.getByTestId("review-exit-dialog").waitFor();
    await fields(page);
    assert.equal((await page.getByTestId("approval-count").innerText()).trim(), "2 / 2");
    assert.equal(await page.getByTestId("signature-output").inputValue(), retainedApprovalBytes);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), activityKey),
      retainedSourceBytes,
      "Requesting Back leaves the original source snapshot intact",
    );
    assert.equal(inspectReads(scenario).length, beforeBackInspections);
    assert.equal(sourceReads(scenario).length, retainedReadCount);
    await page.getByTestId("leave-review").click();
    await openActivityCategory(page);
    await page.getByTestId("safe-activity").waitFor();
    assert.equal(await page.getByTestId("transaction-review").count(), 0);
    assert.equal(inspectReads(scenario).length, beforeBackInspections);
    assert.equal(sourceReads(scenario).length, retainedReadCount);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), activityKey),
      retainedSourceBytes,
      "Confirmed review exit does not clear the separate source snapshot",
    );
    {
      await openActivityStorage(page);
      await page.getByTestId("clear-safe-activity").click();
    }
    await page.waitForFunction(
      () => document.querySelectorAll("[data-testid=safe-activity-row]").length === 0,
    );
    assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
    assert.equal(
      sourceReads(scenario).length,
      retainedReadCount,
      "Clear removes local capabilities without source work",
    );
    await page.reload();
    await openSaved(page);
    assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
    assert.equal(sourceReads(scenario).length, retainedReadCount);
  } finally {
    await initialContext.close();
  }

  await (["unknown", "mismatch"] as const).reduce<Promise<void>>(async (step, mode) => {
    await step;
    const context = await activeBrowser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const scenario: Scenario = { name: `atomic-${mode}`, mode, status: "ok" };
      const page = await start(context, scenario);
      await openSaved(page);
      await page
        .locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`)
        .getByTestId("open-imported-proposal")
        .click();
      const rowError = page.getByTestId("activity-review-error");
      await rowError.waitFor();
      const bounds = await rowError.boundingBox();
      assert.ok(
        bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844,
        "Fresh-state refusal remains visible at the clicked mobile row",
      );
      assert.equal(
        await rowError.locator("xpath=ancestor::li").getAttribute("data-proposal-hash"),
        proposal.safeTxHash,
      );
      assert.equal(
        await page.getByTestId("transaction-review").count(),
        0,
        "Failed fresh check admits neither proposal nor approvals",
      );
      assert.equal(
        await page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row").count(),
        2,
      );
      assert.equal(inspectReads(scenario).length, 1);
      assert.equal(sourceReads(scenario).length, 0);
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  await (["home", "delete-bookmark"] as const).reduce<Promise<void>>(async (step, cancel) => {
    await step;
    const context = await activeBrowser.newContext();
    try {
      const scenario: Scenario = {
        name: `late-inspect-${cancel}`,
        mode: "current",
        status: "ok",
        hold: "inspect",
      };
      const page = await start(context, scenario);
      await openSaved(page);
      await page
        .locator(`[data-testid=safe-activity-row][data-proposal-hash="${proposal.safeTxHash}"]`)
        .getByTestId("open-imported-proposal")
        .click();
      await assertEventually(() => scenario.entered === true);
      if (cancel === "home") await page.getByTestId("account-home").click();
      else {
        const second = await context.newPage();
        await second.goto(origin);
        await second.evaluate(
          (key) => localStorage.setItem(key, JSON.stringify({ schemaVersion: key, safes: [] })),
          bookmarkKey,
        );
        await second.close();
        await page.getByTestId("status-message").filter({ hasText: "removed" }).waitFor();
      }
      scenario.release?.();
      await pause(100);
      assert.equal(
        await page.getByTestId("transaction-review").count(),
        0,
        "Late fresh-state result cannot admit a canceled/removed snapshot",
      );
      assert.equal(await page.getByTestId("approval-count").count(), 0);
      assert.equal(sourceReads(scenario).length, 0);
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  await (["cancel", "home", "storage-delete", "rate", "quota"] as const).reduce<Promise<void>>(
    async (step, stop) => {
      await step;
      const context = await activeBrowser.newContext();
      try {
        const scenario: Scenario = {
          name: `source-stop-${stop}`,
          mode: "current",
          status: stop === "rate" ? "rate_limited" : "ok",
          ...(stop === "rate" || stop === "quota" ? {} : { hold: "source" as const }),
        };
        const page = await start(context, scenario, "none");
        if (stop === "quota") {
          await page.evaluate((key) => {
            const original = Storage.prototype.setItem;
            Storage.prototype.setItem = function (name: string, value: string) {
              if (name === key) throw new DOMException("Controlled quota", "QuotaExceededError");
              original.call(this, name, value);
            };
          }, activityKey);
        }
        const before = await page.evaluate((key) => localStorage.getItem(key), activityKey);
        await page.getByTestId("add-safe").click();
        await page.getByTestId("safe-name").fill("Treasury");
        await page.getByTestId("chain-select").selectOption("31337");
        await page.getByTestId("safe-address").fill(safe);
        await page.getByTestId("load-safe").click();
        await openActivityCategory(page);
        await page.getByTestId("safe-activity").waitFor();
        if (scenario.hold) {
          await assertEventually(() => scenario.entered === true);
          await importFeedbackPresentation(page.getByTestId("activity-import-progress"), false);
          assert.equal(await page.getByTestId("cancel-activity-import").isVisible(), true);
          if (stop === "cancel") await page.getByTestId("cancel-activity-import").click();
          else if (stop === "home") {
            await page.getByTestId("account-home").click();
            // Navigation pauses the old view, then the finite initial queue drains
            // from Home. Only explicit Cancel opts out of that automatic run.
            delete scenario.hold;
          } else {
            const second = await context.newPage();
            await second.goto(origin);
            await second.evaluate(
              (key) => localStorage.setItem(key, JSON.stringify({ schemaVersion: key, safes: [] })),
              bookmarkKey,
            );
            await second.close();
            await page.getByTestId("safe-activity-row").first().waitFor({ state: "detached" });
          }
          scenario.release?.();
        }
        if (stop === "home")
          await page
            .getByTestId("activity-import-progress")
            .filter({ hasText: "checks finished" })
            .waitFor();
        await waitForQuiet(page);
        await pause();
        if (stop === "home") {
          assert.deepEqual(
            sourceReads(scenario).map((entry) => {
              const query = new URLSearchParams(entry.query);
              return [query.get("kind"), query.get("offset")];
            }),
            [
              ["pending", "0"],
              ["pending", "0"],
              ["history", "0"],
            ],
            "Home invalidates the held attempt, then drains exactly the finite missing initial pair",
          );
          const retained = await page.evaluate((key) => localStorage.getItem(key), activityKey);
          assert.ok(retained);
          const parsed: unknown = JSON.parse(retained);
          assert.ok(
            parsed &&
              typeof parsed === "object" &&
              "entries" in parsed &&
              Array.isArray(parsed.entries),
          );
          assert.deepEqual(
            parsed.entries.map((value: unknown) => safeActivityEntrySchema.parse(value).page),
            initialPages,
          );
        } else
          assert.equal(
            sourceReads(scenario).length,
            1,
            "Explicit cancellation, removal or failed source never retries/history-crawls",
          );
        if (stop === "cancel" || stop === "rate")
          await importFeedbackPresentation(page.getByTestId("activity-import-progress"), false);
        if (stop === "quota") {
          const recovery = page.getByTestId("activity-recovery");
          await recovery.waitFor();
          await importFeedbackPresentation(recovery, false);
          assert.equal(await page.getByTestId("safe-activity-warning").count(), 0);
          const recoveryText = await recovery.innerText();
          assert.equal(await recovery.getAttribute("role"), "status");
          assert.match(recoveryText, /Storage could not be updated/);
          assert.match(recoveryText, new RegExp(safe));
          assert.match(recoveryText, /Local fixture/);
          assert.equal(await recovery.getByTestId("download-activity-recovery").isEnabled(), true);
          assert.equal(
            await page.evaluate((key) => localStorage.getItem(key), activityKey),
            before,
            "Quota failure leaves retained bytes unchanged",
          );
          assert.equal(await page.getByTestId("continue-safe-activity-pending").isDisabled(), true);
        } else if (stop === "storage-delete") {
          const retained = await page.evaluate((key) => localStorage.getItem(key), activityKey);
          assert.equal(
            retained?.includes(proposal.safeTxHash) ?? false,
            false,
            "Removed account is not resurrected by the late page",
          );
        }
      } finally {
        await context.close();
      }
    },
    Promise.resolve(),
  );

  const emptyFailureContext = await activeBrowser.newContext();
  try {
    const scenario: Scenario = {
      name: "empty-failure-quota",
      mode: "current",
      status: "unavailable",
    };
    const page = await start(emptyFailureContext, scenario);
    await seedActivity(page, []);
    await installPageQuota(page);
    await openSaved(page);
    const failureResponse = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/safe-import",
    );
    await openActivityCategory(page, "pending");
    await page.getByTestId("continue-safe-activity-pending").click();
    assert.equal((await failureResponse).status(), 200);
    await page.getByTestId("safe-activity-warning").waitFor();
    await waitForQuiet(page);
    assert.equal(sourceReads(scenario).length, 1);
    assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
    assert.equal(
      await page.getByTestId("activity-recovery").count(),
      0,
      "An empty failure page needs no recovery download",
    );
    assert.equal(await page.getByTestId("download-activity-recovery").count(), 0);
    assert.equal(await page.getByTestId("continue-activity-import").isDisabled(), false);
    await queueCountPresentation(page);
    await importFeedbackPresentation(page.getByTestId("activity-import-progress"), false);
    await importFeedbackPresentation(page.getByTestId("safe-activity-warning"), false);
    assert.equal(await page.getByTestId("continue-safe-activity-pending").isDisabled(), false);
    await page.evaluate(() => Reflect.set(window, "activityQuota", false));
    scenario.status = "ok";
    await openActivityCategory(page, "pending");
    await page.getByTestId("continue-safe-activity-pending").click();
    // Inspect the missing initial History category while recovery is running.
    // Hidden Queue continuation must not fetch another pending page; the earlier
    // campaign separately exercises every visible continuation through offset18.
    await openActivityCategory(page, "history");
    await page
      .getByTestId("safe-activity-history")
      .getByTestId("safe-activity-row")
      .first()
      .waitFor();
    await waitForQuiet(page);
    assert.equal(
      await page.getByTestId("safe-activity-pending").getByTestId("safe-activity-row").count(),
      2,
      "Successful pending recovery retains both conflicting proposals while History is selected",
    );
    await queueCountPresentation(page, 2);
    assert.deepEqual(
      sourceReads(scenario).map((entry) => {
        const query = new URLSearchParams(entry.query);
        return [query.get("kind"), query.get("offset")];
      }),
      [
        ["pending", "0"],
        ["pending", "0"],
        ["history", "0"],
      ],
      "Failure never retries automatically; explicit successful retry resumes only the missing initial history page",
    );
    const historyReads = ledger.filter((entry) => entry.scenario === scenario.name).length;
    const historyBytes = await page.evaluate((key) => localStorage.getItem(key), activityKey);
    await [390, 1280].reduce<Promise<void>>(async (previous, width) => {
      await previous;
      await page.setViewportSize({ width, height: 900 });
      await frames(page);
      assert.equal(
        await page.getByTestId("activity-tab-history").getAttribute("aria-selected"),
        "true",
      );
      await importFeedbackPresentation(page.getByTestId("activity-import-progress"), true);
    }, Promise.resolve());
    assert.equal(ledger.filter((entry) => entry.scenario === scenario.name).length, historyReads);
    assert.equal(
      await page.evaluate((key) => localStorage.getItem(key), activityKey),
      historyBytes,
    );
  } finally {
    await emptyFailureContext.close();
  }

  await (["other-safe", "home"] as const).reduce<Promise<void>>(async (step, location) => {
    await step;
    const context = await activeBrowser.newContext({ acceptDownloads: true });
    try {
      const scenario: Scenario = {
        name: `protected-recovery-${location}`,
        mode: "current",
        status: "ok",
      };
      const page = await start(context, scenario);
      await seedActivity(page, [scopedPage(otherSafe, "pending")]);
      await installPageQuota(page);
      await openSaved(page);
      await openActivityCategory(page, "pending");
      await page.getByTestId("continue-safe-activity-pending").click();
      await page.getByTestId("activity-recovery").waitFor();
      await waitForQuiet(page);
      assert.equal(await page.getByTestId("safe-activity-warning").count(), 0);
      assert.equal(sourceReads(scenario).length, 1);
      await page.evaluate(() => Reflect.set(window, "activityQuota", false));
      await page.getByTestId("account-home").click();
      await openSaved(page, "Operations");
      {
        await openActivityStorage(page);
        await page.getByTestId("clear-safe-activity").click();
      }
      assert.equal(
        await page.getByTestId("continue-activity-import").isDisabled(),
        true,
        "Clearing persisted B cannot acknowledge the unsaved page for A",
      );
      assert.equal(await page.getByTestId("continue-safe-activity-history").isDisabled(), true);
      await page.evaluate(
        (key) => window.dispatchEvent(new StorageEvent("storage", { key })),
        activityKey,
      );
      await frames(page);
      assert.equal(
        await page.getByTestId("continue-activity-import").isDisabled(),
        true,
        "Readable storage does not acknowledge an unsaved page",
      );
      if (location === "home") await page.getByTestId("account-home").click();
      const recovery = page.getByTestId("activity-recovery");
      const recoveryText = `This page is kept only in this tab. Storage could not be updated; download it before continuing. The retained source observations belong to Safe ${safe} on Local fixture. New transaction imports are paused until you request its download or clear that Safe's snapshot or remove that Safe.`;
      assert.match(await recovery.innerText(), new RegExp(safe));
      assert.match(await recovery.innerText(), /Local fixture/);
      assert.doesNotMatch(await recovery.innerText(), new RegExp(otherSafe));
      await [320, 390].reduce<Promise<void>>(async (widthStep, width) => {
        await widthStep;
        await page.setViewportSize({ width, height: 900 });
        await frames(page);
        const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(scrollWidth <= width, "The full recovery Safe identity wraps on mobile");
        await importFeedbackPresentation(recovery, false);
        if (location === "other-safe") await queueCountPresentation(page);
        assert.equal(await recovery.count(), 1);
        assert.equal(await recovery.getAttribute("role"), "status");
        assert.equal(await recovery.locator(":scope > p").innerText(), recoveryText);
        assert.equal(await page.getByTestId("safe-activity-warning").count(), 0);
        if (location === "other-safe")
          assert.equal(await page.getByTestId("safe-activity").count(), 1);
        assert.equal(await recovery.getByTestId("download-activity-recovery").isEnabled(), true);
        measurements.push({ recoveryLocation: location, width, scrollWidth });
        await page.screenshot({
          path: resolve(output, `recovery-${location}-${width}.png`),
          fullPage: true,
        });
      }, Promise.resolve());
      // A failed browser download must not release the only recovery copy.
      await page.evaluate(() => {
        const original = URL.createObjectURL;
        Reflect.set(window, "restoreActivityDownload", () => {
          URL.createObjectURL = original;
        });
        URL.createObjectURL = () => {
          throw new Error("Controlled download failure");
        };
      });
      await page.getByTestId("download-activity-recovery").click();
      assert.equal(await recovery.isVisible(), true);
      assert.equal(await recovery.locator(":scope > p").innerText(), recoveryText);
      assert.equal(await page.getByTestId("safe-activity-warning").count(), 0);
      assert.equal(await page.getByTestId("continue-activity-import").isDisabled(), true);
      await page.evaluate(() => {
        const restore: unknown = Reflect.get(window, "restoreActivityDownload");
        if (typeof restore === "function") restore();
      });
      const downloaded = page.waitForEvent("download");
      await page.getByTestId("download-activity-recovery").click();
      const file = await downloaded;
      const path = await file.path();
      assert.ok(path);
      const input: unknown = JSON.parse(await readFile(path, "utf8"));
      assert.deepEqual(safeImportPageSchema.parse(input), sourcePage("pending"));
      assert.equal(await recovery.count(), 0);
      assert.equal(
        await page.getByTestId("continue-activity-import").count(),
        0,
        "Download acknowledges this one remaining queued page without fetching it",
      );
      assert.equal(sourceReads(scenario).length, 1, "Recovery/download never starts source work");
      await activityReadFault(page, true);
      assert.equal(
        await recovery.count(),
        0,
        "An unrelated storage warning cannot re-protect an acknowledged page",
      );
      assert.equal(await page.getByTestId("download-activity-recovery").count(), 0);
      if (location === "other-safe") {
        await page
          .getByTestId("safe-activity-warning")
          .filter({ hasText: "could not be read" })
          .waitFor();
        assert.equal(await page.getByTestId("continue-safe-activity-history").isDisabled(), false);
      }
      await activityReadFault(page, false);
      assert.equal(
        await recovery.count(),
        0,
        "A healthy storage notification never re-locks the acknowledged page",
      );
      if (location === "other-safe")
        await page.getByTestId("safe-activity-warning").waitFor({ state: "detached" });
      assert.equal(
        sourceReads(scenario).length,
        1,
        "Storage faults and notifications never query the source",
      );
      if (location === "other-safe") {
        const historyResponse = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname === "/api/safe-import" &&
            url.searchParams.get("safe") === otherSafe &&
            url.searchParams.get("kind") === "history"
          );
        });
        await openActivityCategory(page, "history");
        await page.getByTestId("continue-safe-activity-history").click();
        assert.equal((await historyResponse).status(), 200);
        await openActivityCategory(page, "pending");
        await page
          .getByTestId("safe-activity-pending")
          .getByTestId("safe-activity-row")
          .first()
          .waitFor();
        await waitForQuiet(page);
        assert.deepEqual(
          sourceReads(scenario).map((entry) => {
            const query = new URLSearchParams(entry.query);
            return [query.get("safe"), query.get("kind"), query.get("offset")];
          }),
          [
            [safe, "pending", "0"],
            [otherSafe, "history", "0"],
            [otherSafe, "pending", "0"],
          ],
          "Only explicit successful B resume enables its one missing initial category; A's recovery copy is not fetched again",
        );
      }
      measurements.push({
        recoveryLocation: location,
        sourceRequests: sourceReads(scenario).length,
      });
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  const readableContext = await activeBrowser.newContext();
  try {
    const scenario: Scenario = {
      name: "read-error-clears-on-storage",
      mode: "current",
      status: "ok",
    };
    const page = await start(readableContext, scenario, "corrupt");
    await openSaved(page);
    await page.getByTestId("safe-activity-warning").waitFor();
    const second = await readableContext.newPage();
    try {
      await second.goto(origin);
      await second.evaluate(
        (input) =>
          localStorage.setItem(
            input.key,
            JSON.stringify({ schemaVersion: input.key, pages: input.pages }),
          ),
        {
          key: activityKey,
          // Recovery of a freshly retrieved page is request-free; stale recovery is
          // covered separately by the visible refresh fixture.
          // Both restored categories are current observations; an old History
          // clock would independently admit refresh during this storage-only test.
          pages: initialPages.map((snapshot) => ({
            ...snapshot,
            retrievedAt: new Date().toISOString(),
          })),
        },
      );
      await page.getByTestId("safe-activity-row").first().waitFor();
      await page.getByTestId("safe-activity-warning").waitFor({ state: "detached" });
      assert.equal(sourceReads(scenario).length, 0);
      assert.equal(await page.getByTestId("activity-recovery").count(), 0);
    } finally {
      await second.close();
    }
  } finally {
    await readableContext.close();
  }

  await ([false, true] as const).reduce<Promise<void>>(async (caseStep, readError) => {
    await caseStep;
    const discardedContext = await activeBrowser.newContext();
    try {
      const scenario: Scenario = {
        name: `deleted-inflight-retains-other-queue${readError ? "-read-error" : ""}`,
        mode: "current",
        status: "ok",
        hold: "source",
        discovery: true,
      };
      const page = await start(discardedContext, scenario, "none");
      await page.getByTestId("discover-wallet").click();
      await page.getByTestId("wallet-option").filter({ hasText: "Legacy browser wallet" }).click();
      await page.getByTestId("discovery-row").nth(1).waitFor();
      await (
        await page.getByTestId("discovery-row").all()
      ).reduce<Promise<void>>(async (step, row) => {
        await step;
        await row.locator("input[type=checkbox]").check();
      }, Promise.resolve());
      await page.getByTestId("import-selected").click();
      await assertEventually(() => scenario.entered === true);
      assert.equal(new URLSearchParams(sourceReads(scenario)[0]?.query).get("safe"), safe);
      if (readError) await activityReadFault(page, true);
      // Mutate bookmarks before delivering the held page, then notify the UI.
      // This reaches the fresh-store discard branch, not only the event's abort.
      await page.evaluate(
        (input) =>
          localStorage.setItem(
            input.key,
            JSON.stringify({ schemaVersion: input.key, safes: [input.bookmark] }),
          ),
        { key: bookmarkKey, bookmark: otherBookmark },
      );
      delete scenario.hold;
      scenario.release?.();
      await page.getByTestId("continue-activity-import").waitFor();
      assert.equal(await page.getByTestId("continue-activity-import").isDisabled(), false);
      if (readError) {
        await page.getByTestId("account-home").click();
        await page
          .locator(`[data-testid=saved-safe-card][data-safe-address="${otherSafe}"]`)
          .click();
        await openActivityCategory(page);
        await page.getByTestId("safe-activity").waitFor();
        await page
          .getByTestId("safe-activity-warning")
          .filter({ hasText: "could not be read" })
          .waitFor();
        assert.equal(await page.getByTestId("activity-recovery").count(), 0);
        assert.equal(
          await page.getByTestId("continue-activity-import").isDisabled(),
          false,
          "Discarding A preserves the generic read warning without blocking B",
        );
      }
      await page.evaluate(
        (key) => window.dispatchEvent(new StorageEvent("storage", { key })),
        bookmarkKey,
      );
      await frames(page);
      assert.match(
        await page.getByTestId("activity-import-progress").innerText(),
        /2 transaction categories/,
      );
      assert.equal(await page.getByTestId("continue-activity-import").isDisabled(), false);
      if (readError) {
        await page
          .getByTestId("safe-activity-warning")
          .filter({ hasText: "could not be read" })
          .waitFor();
        assert.equal(await page.getByTestId("activity-recovery").count(), 0);
        assert.equal(
          await page.getByTestId("continue-activity-import").isDisabled(),
          false,
          "A retained generic read warning does not block B's queue",
        );
        assert.equal(sourceReads(scenario).length, 1);
        await activityReadFault(page, false);
        await page.getByTestId("safe-activity-warning").waitFor({ state: "detached" });
      }
      await page.getByTestId("continue-activity-import").click();
      await page
        .getByTestId("activity-import-progress")
        .filter({ hasText: "checks finished" })
        .waitFor();
      const queries = sourceReads(scenario).map((row) => new URLSearchParams(row.query));
      assert.deepEqual(
        queries.map((query) => [query.get("safe"), query.get("kind")]),
        [
          [safe, "pending"],
          [otherSafe, "pending"],
          [otherSafe, "history"],
        ],
      );
      const retained: unknown = await page.evaluate(
        (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
        activityKey,
      );
      assert.ok(
        retained &&
          typeof retained === "object" &&
          "entries" in retained &&
          Array.isArray(retained.entries),
      );
      assert.equal(retained.entries.length, 2);
      assert.ok(
        retained.entries
          .map((entry: unknown) => safeActivityEntrySchema.parse(entry).page)
          .every(
            (item: unknown) =>
              item && typeof item === "object" && "safe" in item && item.safe === otherSafe,
          ),
      );
      measurements.push({
        deletedInflightSafeRequests: queries.length,
        retainedPages: retained.entries.length,
        genericReadWarning: readError,
      });
    } finally {
      await discardedContext.close();
    }
  }, Promise.resolve());

  const unsupportedContext = await activeBrowser.newContext();
  try {
    const scenario: Scenario = {
      name: "unsupported-categories",
      mode: "current",
      status: "unsupported",
    };
    const page = await start(unsupportedContext, scenario, "none");
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("Treasury");
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(safe);
    await page.getByTestId("load-safe").click();
    await openActivityCategory(page);
    await page.getByTestId("safe-activity").waitFor();
    await waitForQuiet(page);
    assert.equal(sourceReads(scenario).length, 2);
    assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
    await queueCountPresentation(page);
    assert.match(await page.getByTestId("safe-activity-pending").innerText(), /not imported/);
    assert.match(await page.getByTestId("safe-activity-history").innerText(), /not imported/);
    assert.equal(await page.getByTestId("continue-safe-activity-pending").count(), 0);
    assert.equal(await page.getByTestId("continue-safe-activity-history").count(), 0);
    await page.screenshot({ path: resolve(output, "unsupported-categories.png"), fullPage: true });
    assert.doesNotMatch(
      await page.getByTestId("activity-import-progress").innerText(),
      /pages imported/i,
      "Unsupported categories are not reported as imported pages",
    );
    const stored = await page.evaluate((key) => localStorage.getItem(key), bookmarkKey);
    assert.ok(
      stored?.includes(safe),
      "Bookmark success remains distinct from unavailable categories",
    );
  } finally {
    await unsupportedContext.close();
  }

  await (["hash", "approval"] as const).reduce<Promise<void>>(async (step, invalid) => {
    await step;
    const context = await activeBrowser.newContext({ viewport: { width: 320, height: 844 } });
    try {
      const scenario: Scenario = {
        name: `invalid-retained-${invalid}`,
        mode: "current",
        status: "ok",
      };
      const page = await start(context, scenario);
      const row: SafeImportRow =
        invalid === "hash"
          ? { ...mainRow, proposal: { ...proposal, safeTxHash: numberToHex(1, { size: 32 }) } }
          : {
              ...mainRow,
              approvalCandidates: [mainRow.approvalCandidates[2]].filter(
                (entry) => entry !== undefined,
              ),
              examinedApprovals: 3,
            };
      const packet = {
        ...sourcePage("pending"),
        rows: [row],
        examined: 1,
        nextOffset: null,
        hasMore: false,
      };
      await page.evaluate(
        (input) =>
          localStorage.setItem(
            input.key,
            JSON.stringify({ schemaVersion: input.key, pages: [input.packet] }),
          ),
        { key: activityKey, packet },
      );
      await page.reload();
      await openSaved(page);
      await page.getByTestId("open-imported-proposal").click();
      if (invalid === "hash") {
        const rowError = page.getByTestId("activity-review-error");
        await rowError.waitFor();
        const bounds = await rowError.boundingBox();
        assert.ok(
          bounds && bounds.y >= 0 && bounds.y + bounds.height <= 844,
          "Local forged-hash refusal is visible at the clicked 320px row",
        );
        assert.equal(
          inspectReads(scenario).length,
          0,
          "Forged retained hashes fail locally before any account/RPC request",
        );
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
      } else {
        await page.getByTestId("transaction-review").waitFor();
        await page.waitForFunction(
          () =>
            document.querySelector("[data-testid=approval-count]")?.textContent?.trim() === "0 / 2",
        );
        assert.equal(await page.locator(".review-source-note").isVisible(), true);
        await revealExactTransactionFields(page);
        assert.match(
          await page.getByTestId("imported-activity-review").innerText(),
          /1 invalid and 2 unsupported/,
        );
        assert.equal(await page.getByTestId("simulate-execution").isDisabled(), true);
      }
      assert.equal(sourceReads(scenario).length, 0);
    } finally {
      await context.close();
    }
  }, Promise.resolve());

  const deadlineContext = await activeBrowser.newContext();
  try {
    const scenario: Scenario = {
      name: "source-deadline",
      mode: "current",
      status: "ok",
      hold: "source",
    };
    const page = await start(deadlineContext, scenario, "none");
    await page.getByTestId("add-safe").click();
    await page.getByTestId("safe-name").fill("Treasury");
    await page.getByTestId("chain-select").selectOption("31337");
    await page.getByTestId("safe-address").fill(safe);
    const started = Date.now();
    await page.getByTestId("load-safe").click();
    await openActivityCategory(page);
    await page.getByTestId("safe-activity").waitFor();
    await assertEventually(() => scenario.entered === true);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-testid=safe-activity]")?.getAttribute("aria-busy") ===
        "false",
      undefined,
      { timeout: 35_000 },
    );
    const elapsed = Date.now() - started;
    measurements.push({ deadlineMilliseconds: elapsed });
    assert.ok(
      elapsed >= 29_000 && elapsed < 35_000,
      "Real group deadline releases activity work within its budget",
    );
    scenario.release?.();
    await pause();
    assert.equal(
      sourceReads(scenario).length,
      1,
      "A timed out first page never starts queued history",
    );
    assert.equal(
      await page.getByTestId("safe-activity-row").count(),
      0,
      "Timed out source response cannot be admitted later",
    );
    assert.ok(
      (await page.evaluate((key) => localStorage.getItem(key), bookmarkKey))?.includes(safe),
    );
  } finally {
    await deadlineContext.close();
  }

  const corruptContext = await activeBrowser.newContext();
  try {
    const scenario: Scenario = { name: "corrupt-store", mode: "current", status: "ok" };
    const page = await start(corruptContext, scenario, "corrupt");
    await openSaved(page);
    await page.getByTestId("safe-activity-warning").waitFor();
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), "{broken");
    assert.equal(sourceReads(scenario).length, 0);
    await openActivityCategory(page, "pending");
    await page.getByTestId("continue-safe-activity-pending").click();
    await page.getByTestId("safe-activity-warning").filter({ hasText: "Repair it" }).waitFor();
    assert.equal(
      await page.getByTestId("continue-activity-import").count(),
      0,
      "Unreadable storage refuses admission before creating an import queue",
    );
    const advanced = page.locator("details").filter({ has: page.getByTestId("remove-saved-safe") });
    await openAccountSection(page, "settings");
    await advanced.locator("summary").click();
    await page.getByTestId("remove-saved-safe").click();
    await page.getByTestId("home-view").waitFor();
    assert.equal(
      await page.getByTestId("continue-activity-import").count(),
      0,
      "Own removal clears queued scope even when generation is unknown",
    );
    assert.equal(await page.getByTestId("activity-review-error").count(), 0);
    assert.equal(sourceReads(scenario).length, 0);
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), "{broken");
  } finally {
    await corruptContext.close();
  }
  await (
    [
      { name: "history-export-filter-390", width: 390, incoming: "partial" },
      { name: "history-export-empty-390", width: 390, incoming: "unavailable" },
      { name: "history-export-peer-scope-1280", width: 1280, incoming: "partial" },
    ] as const
  ).reduce<Promise<void>>(async (step, input) => {
    await step;
    const context = await activeBrowser.newContext({
      acceptDownloads: true,
      viewport: { width: input.width, height: 900 },
    });
    try {
      const scenario: Scenario = {
        name: input.name,
        mode: "current",
        status: input.name === "history-export-empty-390" ? "unavailable" : "ok",
        incoming: input.incoming,
      };
      const retrievedAt = new Date().toISOString();
      const initialCurrentPages = initialPages.map((page) => ({
        ...page,
        retrievedAt,
        ...(page.kind === "pending"
          ? { hasMore: false, nextOffset: null }
          : input.name === "history-export-empty-390"
            ? { examined: 2, rejected: 1, hasMore: true, nextOffset: 2 }
            : {}),
      }));
      const currentPages =
        input.name === "history-export-empty-390"
          ? [
              ...initialCurrentPages,
              safeImportPageSchema.parse({
                ...sourcePage("history"),
                offset: 2,
                retrievedAt,
                status: "unavailable",
                rows: [],
                examined: 0,
                nextOffset: null,
                hasMore: false,
              }),
            ]
          : initialCurrentPages;
      const page = await start(context, scenario, "saved", currentPages, true);
      await openSaved(page);
      assert.equal(
        await page.getByTestId("download-observed-history").count(),
        0,
        "Queue never offers a History export",
      );
      await openActivityCategory(page, "history");
      if (input.name === "history-export-empty-390") {
        await page.getByTestId("safe-activity-history").getByTestId("safe-activity-row").waitFor();
        await page
          .getByTestId("safe-activity-history")
          .locator(".safe-activity-status")
          .filter({
            hasText:
              "The source could not return this page. Previously imported records are unchanged.",
          })
          .waitFor();
      }

      if (input.incoming === "partial")
        await page.getByTestId("incoming-transfer-row").first().waitFor();
      else
        await page
          .locator(".incoming-transfers-status")
          .filter({ hasText: "source is unavailable" })
          .waitFor();
      await assertEventually(
        () =>
          ledger.filter(
            (entry) =>
              entry.scenario === scenario.name && entry.path.startsWith("/api/import-jobs"),
          ).length === 3,
      );

      if (input.name === "history-export-filter-390") {
        await page.getByTestId("toggle-history-filter").click();
        await page
          .getByRole("group", { name: "History record type", exact: true })
          .getByRole("button", { name: "Received", exact: true })
          .click();
        await page.getByText("Showing 2 of 3 observed records.", { exact: true }).waitFor();
        const downloaded = await downloadObservedHistory(page, scenario);
        assert.deepEqual(downloaded.filter, { kind: "incoming" });
        assert.equal(downloaded.coverage.multisigLatestAttempt, null);
        assert.equal(downloaded.records.length, 2);
        assert.deepEqual(
          downloaded.records.map((record) =>
            record.kind === "incoming" ? record.identity.sourceIdentity.kind : record.kind,
          ),
          ["log", "trace"],
        );
        assert.deepEqual(downloaded.coverage.incoming, {
          state: "ready",
          stale: false,
          refreshing: false,
          page: {
            source: "safe-transaction-service",
            retrievedAt: "2026-10-16T02:02:00Z",
            status: "ok",
            coverage: "newest-source-page",
            sourceCount: 3,
            examined: 2,
            rejected: 0,
            unsupported: 0,
            duplicates: 0,
            conflicts: 0,
            hasMore: true,
            partial: true,
          },
        });
        assert.equal(JSON.stringify(downloaded).includes("approvalCandidates"), false);
        assert.equal(downloaded.completeAccountHistory, false);
        assert.equal(downloaded.browserExportedAtAuthority, "untrusted-browser-clock");
        await page
          .getByRole("group", { name: "History record type", exact: true })
          .getByRole("button", { name: "Multisig", exact: true })
          .click();
        await page.getByText("Showing 1 of 3 observed records.", { exact: true }).waitFor();
        await page
          .getByTestId("safe-activity-history")
          .getByTestId("safe-activity-row")
          .first()
          .locator(".safe-activity-nonce")
          .click();
        await page.locator(".transaction-back").waitFor();
        assert.equal(
          await page.getByTestId("download-observed-history").count(),
          0,
          "Transaction details never offers the list export",
        );

        // Retained-state consumer proof, after all original source/filter/detail assertions.
        // The separate refresh fixture proves actual acquisition/persistence. This stage injects
        // four validated physical entries and exercises only the built History consumers.
        const beforeRetainedStage = ledger.filter((entry) => entry.scenario === scenario.name);
        const sourceBeforeRetainedStage = sourceReads(scenario).length;
        const reviewBeforeRetainedStage = reviewRefreshReads.length;
        const walletBeforeRetainedStage = wallet.length;
        const submissionBeforeRetainedStage = await page.evaluate(() =>
          sessionStorage.getItem("safu.submission.v1"),
        );
        const originalHistory = currentPages.find((snapshot) => snapshot.kind === "history");
        const originalPending = currentPages.find((snapshot) => snapshot.kind === "pending");
        assert.ok(originalHistory && originalPending);
        const observedAt = await page.evaluate(() => Date.now());
        assert.ok(Date.parse(originalHistory.retrievedAt) < observedAt - 1);
        const ordinaryRow: SafeImportRow = {
          ...historyRow,
          proposal: createProposal({
            chainId: historyRow.proposal.chainId,
            safe,
            transaction: { ...historyRow.proposal.transaction, nonce: "6" },
          }),
          source: {
            ...historyRow.source,
            transactionHash: numberToHex(43, { size: 32 }),
            blockNumber: "43",
            executionDate: "2026-10-16T01:02:00Z",
          },
        };
        const latestRow: SafeImportRow = {
          ...mainRow,
          source: {
            ...historyRow.source,
            transactionHash: numberToHex(44, { size: 32 }),
            blockNumber: "44",
            executionDate: "2026-10-16T01:03:00Z",
          },
        };
        assert.deepEqual(
          latestRow.proposal,
          proposal,
          "History and the old pending copy share every signed byte",
        );
        const ordinaryHistory = safeImportPageSchema.parse({
          ...originalHistory,
          retrievedAt: new Date(observedAt - 1).toISOString(),
          rows: [ordinaryRow],
        });
        const latestHistory = safeImportPageSchema.parse({
          ...ordinaryHistory,
          retrievedAt: new Date(observedAt).toISOString(),
          rows: [latestRow],
        });
        const retainedEntries = [
          { role: "ordinary", page: originalPending },
          { role: "retained-history", page: originalHistory },
          { role: "ordinary", page: ordinaryHistory },
          { role: "latest-history-head", page: latestHistory },
        ].map((entry) => safeActivityEntrySchema.parse(entry));
        assert.equal(JSON.stringify(retainedEntries[0]?.page), JSON.stringify(originalPending));
        assert.equal(JSON.stringify(retainedEntries[1]?.page), JSON.stringify(originalHistory));
        const previousRaw = await page.evaluate((key) => localStorage.getItem(key), activityKey);
        assert.ok(previousRaw);
        const previous: unknown = JSON.parse(previousRaw);
        assert.ok(
          previous &&
            typeof previous === "object" &&
            "generation" in previous &&
            "scopes" in previous,
        );
        assert.equal(previous.generation, "legacy");
        assert.deepEqual(previous.scopes, [
          { chainId: 31337, safe, epoch: "legacy", automatic: true },
        ]);
        const retainedPacket = JSON.stringify({
          schemaVersion: "safu.safe-activity.v5",
          generation: previous.generation,
          scopes: previous.scopes,
          entries: retainedEntries,
        });
        assert.ok(Buffer.byteLength(retainedPacket, "utf8") <= MAX_SAFE_ACTIVITY_BYTES);
        await page.evaluate(
          ({ key, packet }) => {
            localStorage.setItem(key, packet);
            window.dispatchEvent(new StorageEvent("storage", { key }));
          },
          { key: activityKey, packet: retainedPacket },
        );
        await openActivityCategory(page, "history");
        const retainedHistoryView = page.getByTestId("safe-activity-history");
        await retainedHistoryView
          .locator(`[data-proposal-hash="${latestRow.proposal.safeTxHash}"]`)
          .waitFor();
        const historyFilterToggle = page.getByTestId("toggle-history-filter");
        if ((await historyFilterToggle.getAttribute("aria-expanded")) === "false")
          await historyFilterToggle.click();
        await page
          .getByRole("group", { name: "History record type", exact: true })
          .getByRole("button", { name: "Multisig", exact: true })
          .click();
        await page.getByText("Showing 3 of 5 observed records.", { exact: true }).waitFor();
        const expectedObservations = retainedEntries.filter(
          ({ page: snapshot }) => snapshot.kind === "history",
        );
        assert.deepEqual(
          (
            await retainedHistoryView
              .getByTestId("safe-activity-row")
              .evaluateAll((rows) =>
                rows.map((element) => element.getAttribute("data-proposal-hash")),
              )
          ).sort(),
          expectedObservations
            .flatMap(({ page: snapshot }) =>
              snapshot.rows.map((record) => record.proposal.safeTxHash),
            )
            .sort(),
        );
        assert.equal(
          await page.getByTestId("continue-safe-activity-history").count(),
          0,
          "Archived offsets cannot offer a continuation for the terminal latest head",
        );
        await page.screenshot({
          path: resolve(output, "activity-retained-history-390.png"),
          fullPage: true,
        });
        const observedExport = await downloadObservedHistory(page, scenario);
        assert.deepEqual(observedExport.filter, { kind: "multisig" });
        assert.equal(observedExport.records.length, 3);
        assert.equal(observedExport.completeAccountHistory, false);
        assert.deepEqual(observedExport.coverage.incoming, downloaded.coverage.incoming);
        assert.deepEqual(
          observedExport.coverage.multisig.map(({ role, offset, retrievedAt: at }) => ({
            role,
            offset,
            retrievedAt: at,
          })),
          expectedObservations.map(({ role, page: snapshot }) => ({
            role,
            offset: snapshot.offset,
            retrievedAt: snapshot.retrievedAt,
          })),
        );
        for (const observation of expectedObservations) {
          const expectedRow = observation.page.rows[0];
          assert.ok(expectedRow);
          const record = observedExport.records.find(
            (candidate) =>
              candidate.kind === "multisig" &&
              candidate.proposal.safeTxHash === expectedRow.proposal.safeTxHash,
          );
          assert.ok(record?.kind === "multisig");
          assert.deepEqual(
            record.proposal,
            expectedRow.proposal,
            "All ten signed fields and the canonical hash survive the built export",
          );
          assert.deepEqual(record.source, expectedRow.source);
          assert.deepEqual(record.sourcePage, {
            role: observation.role,
            offset: observation.page.offset,
            retrievedAt: observation.page.retrievedAt,
          });
        }
        await page
          .getByRole("searchbox", { name: "Search observed History", exact: true })
          .fill(historyRow.proposal.safeTxHash);
        await page
          .getByTestId("history-filter")
          .getByRole("button", { name: "Apply", exact: true })
          .click();
        await page.getByText("Showing 1 of 5 observed records.", { exact: true }).waitFor();
        assert.equal(await retainedHistoryView.getByTestId("safe-activity-row").count(), 1);
        assert.equal(
          await retainedHistoryView
            .getByTestId("safe-activity-row")
            .getAttribute("data-proposal-hash"),
          historyRow.proposal.safeTxHash,
        );
        const filteredRetainedExport = await downloadObservedHistory(page, scenario);
        assert.deepEqual(filteredRetainedExport.filter, {
          kind: "multisig",
          query: historyRow.proposal.safeTxHash,
        });
        assert.equal(filteredRetainedExport.records.length, 1);
        assert.deepEqual(
          filteredRetainedExport.records[0],
          observedExport.records.find(
            (record) =>
              record.kind === "multisig" &&
              record.proposal.safeTxHash === historyRow.proposal.safeTxHash,
          ),
        );
        assert.deepEqual(filteredRetainedExport.coverage, observedExport.coverage);
        assert.equal(JSON.stringify(filteredRetainedExport).includes("approvalCandidates"), false);
        await page
          .getByTestId("history-filter")
          .getByRole("button", { name: "Clear", exact: true })
          .click();
        const latestLink = retainedHistoryView.locator(
          `[data-proposal-hash="${proposal.safeTxHash}"] .safe-activity-nonce`,
        );
        const canonicalHref = await latestLink.getAttribute("href");
        assert.equal(canonicalHref, `/safes/31337/${safe}/transactions/${proposal.safeTxHash}`);
        await latestLink.click();
        await page.locator(".transaction-back").waitFor();
        assert.equal(await page.getByTestId("safe-activity-row").count(), 1);
        assert.equal(await page.getByTestId("safe-activity-history").isVisible(), true);
        assert.equal(await page.getByTestId("safe-activity-pending").isVisible(), false);
        assert.equal(await page.getByTestId("open-imported-proposal").count(), 0);
        await page.locator(".transaction-back").click();
        await retainedHistoryView.getByTestId("safe-activity-row").first().waitFor();
        // Native same-document Back reparses the canonical URL as pending; it must still
        // resolve the newer History observation instead of reopening the older pending copy.
        const canonicalBackResponse = await page.goBack();
        assert.equal(canonicalBackResponse, null, "Canonical Back stays in the same document");
        await page.waitForURL((url) => url.pathname === canonicalHref);
        await page.locator(".transaction-back").waitFor();
        assert.equal(await page.getByTestId("safe-activity-row").count(), 1);
        assert.equal(await page.getByTestId("safe-activity-history").isVisible(), true);
        assert.equal(await page.getByTestId("safe-activity-pending").isVisible(), false);
        assert.equal(await page.getByTestId("open-imported-proposal").count(), 0);
        const resolvedSource = page
          .getByTestId("safe-activity-row")
          .locator("details.safe-activity-row-details");
        if ((await resolvedSource.getAttribute("open")) === null)
          await resolvedSource.locator(":scope > summary").click();
        const sourceQualification = (await resolvedSource.innerText()).replace(/\s+/g, " ");
        assert.ok(sourceQualification.includes("Source reports success."));
        assert.ok(
          sourceQualification.includes(
            "This is not a checked receipt, asset effect or finality proof.",
          ),
        );
        assert.equal(
          await page.evaluate((key) => localStorage.getItem(key), activityKey),
          retainedPacket,
        );
        assert.equal(
          await page.evaluate(() => sessionStorage.getItem("safu.submission.v1")),
          submissionBeforeRetainedStage,
        );
        assert.deepEqual(
          ledger.filter((entry) => entry.scenario === scenario.name),
          beforeRetainedStage,
          "Retained rows, filter/export and canonical Back add no API requests",
        );
        assert.equal(sourceReads(scenario).length, sourceBeforeRetainedStage);
        assert.equal(reviewRefreshReads.length, reviewBeforeRetainedStage);
        assert.equal(wallet.length, walletBeforeRetainedStage);
        measurements.push({
          scenario: scenario.name,
          engine,
          width: input.width,
          stage: "injected-retained-history-consumer",
          retainedHistoryHashes: expectedObservations.flatMap(({ page: snapshot }) =>
            snapshot.rows.map((record) => record.proposal.safeTxHash),
          ),
          canonicalDetailHash: proposal.safeTxHash,
          requestsAdded: 0,
        });
      } else if (input.name === "history-export-empty-390") {
        await page.getByTestId("toggle-history-filter").click();
        await page
          .getByRole("group", { name: "History record type", exact: true })
          .getByRole("button", { name: "Received", exact: true })
          .click();
        await page.getByText("Showing 0 of 1 observed records.", { exact: true }).waitFor();
        const downloaded = await downloadObservedHistory(page, scenario);
        assert.deepEqual(downloaded.records, []);
        assert.deepEqual(downloaded.filter, { kind: "incoming" });
        assert.deepEqual(
          downloaded.coverage.multisig.map(({ offset, status, hasMore, nextOffset }) => ({
            offset,
            status,
            hasMore,
            nextOffset,
          })),
          [
            { offset: 0, status: "ok", hasMore: true, nextOffset: 2 },
            { offset: 2, status: "unavailable", hasMore: false, nextOffset: null },
          ],
        );
        assert.equal(downloaded.coverage.multisigLatestAttempt, null);
        assert.deepEqual(downloaded.coverage.incoming, {
          state: "ready",
          stale: false,
          refreshing: false,
          page: {
            source: "safe-transaction-service",
            retrievedAt: "2026-10-16T02:02:00Z",
            status: "unavailable",
            coverage: "newest-source-page",
            sourceCount: null,
            examined: 0,
            rejected: 0,
            unsupported: 0,
            duplicates: 0,
            conflicts: 0,
            hasMore: false,
            partial: true,
          },
        });
      } else {
        const peer = await context.newPage();
        await peer.goto(`${origin}/blank`);
        await peer.evaluate(
          (value) => {
            localStorage.setItem(
              value.bookmarkKey,
              JSON.stringify({
                schemaVersion: value.bookmarkKey,
                safes: [value.bookmark, value.otherBookmark],
              }),
            );
            localStorage.setItem(
              value.activityKey,
              JSON.stringify({
                schemaVersion: "safu.safe-activity.v3",
                generation: "legacy",
                pages: [...value.initialPages, ...value.otherPages],
                scopes: [
                  {
                    chainId: value.bookmark.chainId,
                    safe: value.bookmark.safe,
                    epoch: "legacy",
                    automatic: true,
                  },
                  {
                    chainId: value.otherBookmark.chainId,
                    safe: value.otherBookmark.safe,
                    epoch: "legacy",
                    automatic: true,
                  },
                ],
              }),
            );
          },
          {
            bookmarkKey,
            activityKey,
            bookmark,
            otherBookmark,
            initialPages: currentPages,
            otherPages: [scopedPage(otherSafe, "pending"), scopedPage(otherSafe, "history")].map(
              (activityPage) => ({ ...activityPage, retrievedAt }),
            ),
          },
        );
        await peer.close();
        await page.getByTestId("account-switcher").click();
        await page
          .locator(`[data-testid=safe-picker-option][data-safe-address="${otherSafe}"]`)
          .click();
        await page.waitForURL((url) => url.pathname.includes(otherSafe));
        await openActivityCategory(page, "history");
        await page.getByTestId("incoming-transfer-row").first().waitFor();
        await assertEventually(
          () =>
            ledger.filter(
              (entry) =>
                entry.scenario === scenario.name && entry.path.startsWith("/api/import-jobs"),
            ).length === 6,
        );
        const downloaded = await downloadObservedHistory(page, scenario);
        assert.deepEqual(downloaded.scope, { chainId: 31337, safe: otherSafe });
        assert.equal(downloaded.records.length, 3);
        assert.ok(
          downloaded.records.every((record) =>
            record.kind === "multisig"
              ? record.proposal.safe === otherSafe
              : record.transfer.to === otherSafe,
          ),
        );
        assert.equal(JSON.stringify(downloaded).includes(safe), false);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), input.width);
      measurements.push({
        scenario: scenario.name,
        engine,
        width: input.width,
        requests: ledger.filter((entry) => entry.scenario === scenario.name).length,
      });
    } finally {
      await context.close();
    }
  }, Promise.resolve());
  const tabsContext = await activeBrowser.newContext();
  try {
    const scenario: Scenario = { name: "cross-tab", mode: "current", status: "ok" };
    const page = await start(tabsContext, scenario);
    await openSaved(page);
    const second = await tabsContext.newPage();
    await second.goto(origin);
    await second.evaluate(
      (input) => {
        localStorage.setItem(
          input.bookmarkKey,
          JSON.stringify({
            schemaVersion: input.bookmarkKey,
            safes: [input.bookmark, input.otherBookmark],
          }),
        );
        // This peer writes fresh observations while exercising local row
        // replacement and scope-safe clearing, not the recurring source producer.
        const retrievedAt = new Date().toISOString();
        const pages = input.initialPages.map((snapshot) => ({
          ...snapshot,
          retrievedAt,
          safe: input.otherSafe,
          rows: [],
          examined: 0,
          nextOffset: null,
          hasMore: false,
        }));
        const updated = input.initialPages.map((snapshot) => ({
          ...snapshot,
          retrievedAt,
          ...(snapshot.kind === "pending"
            ? {
                rows: snapshot.rows.slice(1),
                examined: 1,
                nextOffset: null,
                hasMore: false,
              }
            : {}),
        }));
        localStorage.setItem(
          input.activityKey,
          JSON.stringify({ schemaVersion: input.activityKey, pages: [...updated, ...pages] }),
        );
      },
      { bookmarkKey, activityKey, bookmark, otherBookmark, initialPages, otherSafe },
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          "[data-testid=safe-activity-pending] [data-testid=safe-activity-row]",
        ).length === 1,
    );
    {
      await openActivityStorage(page);
      await page.getByTestId("clear-safe-activity").click();
    }
    await page.waitForFunction(
      () => document.querySelectorAll("[data-testid=safe-activity-row]").length === 0,
    );
    const stored: unknown = await page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key) ?? "null"),
      activityKey,
    );
    assert.ok(
      stored && typeof stored === "object" && "entries" in stored && Array.isArray(stored.entries),
    );
    assert.equal(
      stored.entries.length,
      2,
      "Fresh clear preserves the other tab's unrelated snapshot",
    );
    assert.ok(
      stored.entries
        .map((entry: unknown) => safeActivityEntrySchema.parse(entry).page)
        .every(
          (snapshot: unknown) =>
            snapshot &&
            typeof snapshot === "object" &&
            "safe" in snapshot &&
            snapshot.safe === otherSafe,
        ),
    );
    await second.evaluate((key) => localStorage.removeItem(key), activityKey);
    await pause(100);
    assert.equal(await page.getByTestId("safe-activity-row").count(), 0);
    assert.equal(sourceReads(scenario).length, 0);
    await second.close();
  } finally {
    await tabsContext.close();
  }
  assert.equal(measurements.length, 49, "All original full-campaign measurements run first");
  await serial([390, 1280], async (width) => {
    const context = await activeBrowser.newContext({
      viewport: { width, height: 900 },
      timezoneId: "Europe/London",
    });
    try {
      const scenario: Scenario = {
        name: `timeline-missing-times-${width}`,
        mode: "current",
        status: "ok",
        clock: Date.parse("2026-10-17T12:00:00Z"),
      };
      const pages = initialPages.map((snapshot) =>
        safeImportPageSchema.parse({
          ...snapshot,
          hasMore: false,
          nextOffset: null,
          ...(snapshot.kind === "pending"
            ? {
                rows: [{ ...mainRow, source: { ...mainRow.source, approvalMetadata: [] } }],
                examined: 1,
              }
            : {}),
        }),
      );
      const page = await start(context, scenario, "saved", pages);
      const setup = ["/api/balance", "/api/token-discovery"].map((path) =>
        page.waitForResponse((response) => new URL(response.url()).pathname === path),
      );
      await page.getByTestId("saved-safe-card").filter({ hasText: "Treasury" }).click();
      await Promise.all(setup);
      await openSaved(page);
      await waitForQuiet(page);
      const reads = ledger.filter((entry) => entry.scenario === scenario.name);
      assert.deepEqual(
        reads.map((entry) => entry.path).sort(),
        ["/api/chains", "/api/chains", "/api/safe", "/api/balance", "/api/token-discovery"].sort(),
      );
      const stored = await page.evaluate((key) => localStorage.getItem(key), activityKey);
      const row = page
        .getByTestId("safe-activity-pending")
        .locator(`[data-proposal-hash="${proposal.safeTxHash}"]`);
      await row.getByTestId("toggle-activity-summary").click();
      const timeline = row.getByTestId("transaction-timeline");
      const events = timeline.locator(":scope > ol > li");
      assert.equal(await events.count(), 3);
      assert.equal(
        await timeline.getByRole("heading", { name: "Created", exact: true }).count(),
        1,
      );
      assert.equal(
        await timeline.getByRole("heading", { name: "Approval reported", exact: true }).count(),
        2,
      );
      assert.equal(await timeline.getByTestId("timeline-verified-signature").count(), 0);
      assert.equal(await timeline.locator("[aria-label$='current-owner approvals']").count(), 0);
      assert.deepEqual(
        await timeline
          .locator("time")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime"))),
        ["2026-10-16T01:00:00Z"],
      );
      assert.equal(
        await row.getByText("Source-reported · unverified", { exact: true }).isVisible(),
        true,
      );
      await serial([0, 1, 2], async (index) => {
        const actor = index === 2 ? bob.address : alice.address;
        const disclosure = timeline.locator(".transaction-timeline-actor").nth(index);
        const summary = disclosure.locator(":scope > summary");
        await summary.focus();
        await page.keyboard.press("Enter");
        assert.equal(await disclosure.locator(":scope > code").textContent(), actor);
        assert.equal(
          await disclosure
            .getByText(index === 0 ? "Source record" : "Check in Review", { exact: true })
            .isVisible(),
          true,
        );
        await page.keyboard.press("Enter");
        assert.equal(await disclosure.locator(":scope > code").isVisible(), false);
      });
      const unknown = events.filter({ hasText: "Approval reported" });
      const inlineMissing = await timeline.getByText("Time unavailable", { exact: true }).count();
      const shared = timeline.locator(".transaction-timeline-note");
      const sharedNotes = await shared.count();
      assert.ok(
        (inlineMissing === 2 && sharedNotes === 0) || (inlineMissing === 0 && sharedNotes === 1),
        "All missing times use exactly two inline labels or one shared note",
      );
      const describedBy = await unknown.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("aria-describedby")),
      );
      const noteId = sharedNotes === 1 ? await shared.getAttribute("id") : null;
      if (sharedNotes === 1) {
        assert.equal(await shared.isVisible(), true);
        assert.equal(await shared.innerText(), "Some event times are unavailable.");
        assert.ok(noteId);
        assert.deepEqual(describedBy, [noteId, noteId]);
      } else assert.equal(await unknown.getByText("Time unavailable", { exact: true }).count(), 2);
      assert.equal(await events.first().getAttribute("aria-describedby"), null);
      const data = row.getByTestId("activity-transaction-data");
      await data.locator(":scope > summary").click();
      assert.equal(await row.getByTestId("activity-details-chain").innerText(), "31337");
      assert.equal(await row.getByTestId("activity-details-safe").innerText(), safe);
      assert.equal(await row.getByTestId("activity-details-hash").innerText(), proposal.safeTxHash);
      await serial(Object.entries(proposal.transaction), async ([field, value]) => {
        assert.equal(
          field === "data"
            ? await row.getByTestId("review-data").inputValue()
            : await row
                .getByTestId(`review-${field}`)
                .locator(".transaction-copy-value")
                .textContent(),
          String(value),
        );
      });
      await data.locator(":scope > summary").click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.equal(await page.evaluate((key) => localStorage.getItem(key), activityKey), stored);
      assert.equal(
        ledger.filter((entry) => entry.scenario === scenario.name).length,
        reads.length,
        "Audit, actor and exact-field disclosures add no requests",
      );
      assert.equal(sourceReads(scenario).length, 0);
      assert.equal(inspectReads(scenario).length, 0);
      assert.equal(
        reviewRefreshReads.filter((entry) => entry.scenario === scenario.name).length,
        0,
      );
      await page.screenshot({
        path: resolve(output, `timeline-repeated-missing-${width}.png`),
        fullPage: true,
      });
      measurements.push({
        scenario: scenario.name,
        width,
        stage: "repeated-missing-timeline",
        knownTimes: 1,
        reportedApprovals: 2,
        verifiedSignatures: 0,
        inlineMissing,
        sharedNotes,
        noteId,
        describedBy,
        setupReads: reads.length,
        interactionReads: 0,
        sourceReads: 0,
        inspectReads: 0,
        storageUnchanged: true,
      });
    } finally {
      await context.close();
    }
  });
  assert.deepEqual(wallet, [], "All source import/recovery/storage actions are wallet independent");
  assert.ok(discoveryWallet.length > 0);
  assert.ok(
    discoveryWallet.every((method) =>
      ["eth_accounts", "eth_requestAccounts", "eth_chainId"].includes(method),
    ),
    "Only explicit discovery connection may query the controlled wallet",
  );
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  console.log(
    "Safe activity browser checks passed (controlled API, genuine local EOA recovery; no EVM or source-entitlement claim).",
  );
}
try {
  const activeBrowser = await (engine === "webkit" ? webkit : chromium).launch();
  browser = activeBrowser;
  if (mixedHistoryOnly) await runMixedHistoryCampaign(activeBrowser);
  else await runFullActivityCampaign(activeBrowser);
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
  }
  await writeFile(
    resolve(output, "results.json"),
    JSON.stringify(
      {
        campaign: mixedHistoryOnly ? "mixed-history" : "full",
        initialTheme: requestedTheme ?? "dark",
        measurements,
        headerMeasurements,
        ledger,
        tokenSetupReads,
        reviewRefreshReads,
        expandedWindowReads: [...expandedWindowReads],
        wallet,
        external,
        errors,
      },
      null,
      2,
    ) + "\n",
  );
}

async function assertEventually(predicate: () => boolean) {
  const end = Date.now() + 10_000;
  async function check(): Promise<void> {
    if (predicate()) return;
    assert.ok(Date.now() < end, "Controlled held request was reached");
    await pause(10);
    return check();
  }
  await check();
}
