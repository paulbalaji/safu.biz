import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import {
  contractAbiEvidenceSchema,
  createProposal,
  normalizeContractAbi,
  type SafeProposal,
} from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import {
  encodeFunctionData,
  keccak256,
  parseAbi,
  toFunctionSelector,
  zeroAddress,
  type Address,
} from "viem";

// Actual built App, genuine canonical encoders, controlled same-origin evidence.
// No source imports, wallet authority, public RPC or execution outcome is claimed.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(project, "apps/app/dist");
const output = process.env.SAFU_SELECTOR_COVERAGE_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_SELECTOR_COVERAGE_REPORT to an external absolute directory");
await mkdir(output, { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const owner = "0x2222222222222222222222222222222222222222";
const first = "0x3333333333333333333333333333333333333333";
const second = "0x4444444444444444444444444444444444444444";
const target = "0x5555555555555555555555555555555555555555";
const claim = encodeFunctionData({
  abi: parseAbi(["function claimRewards(address,address,bytes)"]),
  args: [owner, second, "0x1234"],
});
assert.equal(claim.slice(0, 10), "0x5d0b5205");
function proposal(to: Address, nonce: string, data: SafeProposal["transaction"]["data"]) {
  return createProposal({
    chainId: 1,
    safe,
    transaction: {
      to,
      nonce,
      data,
      value: "0",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
const pending = [
  proposal(first, "7", toFunctionSelector("first()")),
  proposal(second, "8", toFunctionSelector("second()")),
  proposal(target, "9", claim),
];
const history = proposal(target, "6", claim);
function source(kind: "pending" | "history", rows: SafeProposal[], offset: number) {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind,
    offset,
    source: "safe-transaction-service",
    retrievedAt: new Date().toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: rows.map((item) => ({
      proposal: item,
      approvalCandidates: [],
      examinedApprovals: 0,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source: {
        isExecuted: kind === "history",
        isSuccessful: kind === "history" ? true : null,
        transactionHash: null,
        blockNumber: null,
        submissionDate: null,
        executionDate: kind === "history" ? "2026-10-01T00:00:00Z" : null,
      },
    })),
    examined: rows.length,
    rejected: 0,
    duplicates: 0,
    hasMore: false,
    nextOffset: null,
  });
}
function abi(address: Address, signature: "first()" | "second()") {
  return contractAbiEvidenceSchema.parse({
    schemaVersion: "safu.contract-abi.v1",
    chainId: 1,
    address,
    blockNumber: "123",
    blockHash: `0x${"ab".repeat(32)}`,
    runtimeCodeHash: keccak256("0x6000"),
    ...normalizeContractAbi(parseAbi([`function ${signature}`])),
    source: {
      provider: "sourcify",
      matchId: "1",
      runtimeMatch: "exact_match",
      retrievedAt: new Date().toISOString(),
    },
  });
}
const index = await readFile(resolve(dist, "index.html"));
const server = createServer((request, response) => {
  void (async () => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(dist, `.${pathname}`);
    if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
    try {
      const body = await readFile(file);
      response
        .writeHead(200, {
          "Content-Type":
            (
              {
                ".js": "text/javascript",
                ".css": "text/css",
                ".svg": "image/svg+xml",
                ".woff2": "font/woff2",
              } as Record<string, string>
            )[extname(file)] ?? "application/octet-stream",
        })
        .end(body);
    } catch {
      response.writeHead(200, { "Content-Type": "text/html" }).end(index);
    }
  })().catch(() => {
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const reports: unknown[] = [];
const errors: string[] = [];
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
try {
  await serial(
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const,
    async ([engine, launcher]) => {
      const browser = await launcher.launch();
      try {
        await serial([390, 1280], async (width) => {
          await serial(["overview", "history-held"] as const, async (mode) => {
            const context = await browser.newContext({ viewport: { width, height: 900 } });
            const ledger: { method: string; path: string }[] = [];
            const wallet: string[] = [];
            const external: string[] = [];
            let completed = false;
            let release: (() => void) | undefined;
            let heldResolve: (() => void) | undefined;
            const held = new Promise<void>((resolveHeld) => {
              heldResolve = resolveHeld;
            });
            const pages = [
              source("pending", mode === "overview" ? pending.slice(0, 2) : [], 0),
              ...(mode === "overview" ? [source("pending", pending.slice(2), 2)] : []),
              source("history", [history], 0),
            ];
            const stored = JSON.stringify({
              schemaVersion: "safu.safe-activity.v3",
              generation: "11111111-1111-4111-8111-111111111111",
              pages,
              scopes: [
                {
                  chainId: 1,
                  safe,
                  epoch: "22222222-2222-4222-8222-222222222222",
                  automatic: false,
                },
              ],
            });
            await context.exposeFunction("__selectorWallet", (method: string) => {
              wallet.push(method);
              throw new Error("Wallet forbidden");
            });
            await context.addInitScript(
              ({ stored: initialActivity, safe: fixtureSafe, origin: fixtureOrigin }) => {
                if (location.origin !== fixtureOrigin) return;
                localStorage.setItem("safu.safe-activity.v1", initialActivity);
                localStorage.setItem(
                  "safu.saved-safes.v1",
                  JSON.stringify({
                    schemaVersion: "safu.saved-safes.v1",
                    safes: [{ chainId: 1, safe: fixtureSafe, name: "Selector fixture" }],
                  }),
                );
                Reflect.set(window, "ethereum", {
                  on() {},
                  removeListener() {},
                  request(input: { method: string }) {
                    const report: unknown = Reflect.get(window, "__selectorWallet");
                    if (typeof report !== "function") throw new Error("Missing wallet ledger");
                    return report(input.method);
                  },
                });
              },
              { stored, safe, origin },
            );
            await context.route("**/*", async (route) => {
              try {
                const request = route.request(),
                  url = new URL(request.url());
                if (url.origin !== origin) {
                  external.push(url.origin);
                  await route.abort();
                  return;
                }
                if (!url.pathname.startsWith("/api/")) return route.continue();
                ledger.push({ method: request.method(), path: url.pathname + url.search });
                assert.equal(request.method(), "GET");
                assert.ok(ledger.length <= 10, "At most ten fixed API calls per context");
                if (["/api/safe", "/api/balance"].includes(url.pathname))
                  assert.deepEqual([...url.searchParams.entries()].sort(), [
                    ["address", safe],
                    ["chainId", "1"],
                  ]);
                if (url.pathname === "/api/token-discovery")
                  assert.deepEqual([...url.searchParams.entries()].sort(), [
                    ["chainId", "1"],
                    ["safe", safe],
                  ]);
                if (url.pathname === "/api/chains")
                  return route.fulfill({
                    headers: { "X-Safu-Background-Imports": "1" },
                    json: {
                      chains: [
                        {
                          chainId: 1,
                          name: "Ethereum",
                          nativeCurrencySymbol: "ETH",
                          nativeCurrencyDecimals: 18,
                        },
                      ],
                    },
                  });
                if (url.pathname === "/api/safe")
                  return route.fulfill({
                    json: {
                      chainId: 1,
                      safe,
                      version: "1.5.0",
                      blockNumber: "123",
                      nonce: "7",
                      owners: [owner],
                      threshold: 1,
                    },
                  });
                if (url.pathname === "/api/balance")
                  return route.fulfill({
                    json: { chainId: 1, safe, blockNumber: "123", balance: "0" },
                  });
                if (url.pathname === "/api/token-discovery")
                  return route.fulfill({
                    json: {
                      chainId: 1,
                      safe,
                      source: "alchemy-token-api",
                      retrievedAt: new Date().toISOString(),
                      candidates: [],
                      nextPageKey: null,
                      examined: 0,
                      skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
                      labelsIncomplete: false,
                    },
                  });
                if (url.pathname === "/api/contract-abi") {
                  assert.equal(url.searchParams.get("chainId"), "1");
                  const to = url.searchParams.get("address");
                  if (mode === "overview") {
                    assert.equal(url.searchParams.has("mode"), false);
                    assert.ok(to === first || to === second);
                    return route.fulfill({ json: abi(to, to === first ? "first()" : "second()") });
                  }
                  assert.equal(to, target);
                  if (!url.searchParams.has("mode")) {
                    heldResolve?.();
                    await new Promise<void>((finish) => {
                      release = finish;
                    });
                  } else assert.equal(url.searchParams.get("mode"), "implementation");
                  return route.fulfill({
                    status: 404,
                    json: {
                      error: {
                        code: "contract_abi_unavailable",
                        message: "Contract ABI unavailable",
                      },
                    },
                  });
                }
                if (url.pathname === "/api/function-signatures") {
                  assert.deepEqual([...url.searchParams.entries()], [["selector", "0x5d0b5205"]]);
                  return route.fulfill({
                    json: {
                      schemaVersion: "safu.function-signatures.v1",
                      selector: "0x5d0b5205",
                      source: "4byte.directory",
                      retrievedAt: new Date().toISOString(),
                      complete: true,
                      signatures: [
                        {
                          signature: "claimRewards(address,address,bytes)",
                          sourceRecordId: "1187006",
                        },
                      ],
                    },
                  });
                }
                throw new Error(`Unexpected API ${url.pathname}`);
              } catch (error) {
                errors.push(`${engine}/${width}/${mode}: ${String(error)}`);
                await route.abort();
              }
            });
            try {
              const page = await context.newPage();
              page.setDefaultTimeout(10_000);
              page.on("pageerror", (error) =>
                errors.push(`${engine}/${width}/${mode}: ${error.message}`),
              );
              const ready = Promise.all(
                [
                  "/api/chains",
                  "/api/safe",
                  "/api/balance",
                  ...(mode === "overview" ? ["/api/token-discovery"] : []),
                ].map((path) => page.waitForResponse((r) => new URL(r.url()).pathname === path)),
              );
              await Promise.all([
                page.goto(
                  `${origin}/safes/1/${safe}${mode === "overview" ? "" : "/transactions/history"}`,
                ),
                ready,
              ]);
              assert.equal(
                await page.evaluate(() => {
                  const provider: unknown = Reflect.get(window, "ethereum");
                  return (
                    typeof provider === "object" &&
                    provider !== null &&
                    "request" in provider &&
                    typeof provider.request === "function"
                  );
                }),
                true,
                "Fixture wallet probe is present",
              );
              if (mode === "overview") {
                await page
                  .locator(".overview-pending")
                  .getByText("claimRewards", { exact: true })
                  .waitFor();
                await page.getByTestId("overview-open-transactions").click();
                await page
                  .locator(`[data-proposal-hash="${pending[2]?.safeTxHash}"]`)
                  .getByText("claimRewards", { exact: true })
                  .waitFor();
                await page.getByTestId("activity-tab-history").click();
              } else {
                await Promise.race([
                  held,
                  new Promise<never>((_, reject) => {
                    const timer = setTimeout(
                      () => reject(new Error("Expected held ABI request")),
                      10_000,
                    );
                    held.finally(() => clearTimeout(timer)).catch(() => {});
                  }),
                ]);
                const aborted = context.waitForEvent("requestfailed", {
                  predicate: (r) =>
                    new URL(r.url()).pathname === "/api/contract-abi" &&
                    !new URL(r.url()).searchParams.has("mode"),
                  timeout: 10_000,
                });
                await page.getByLabel("History record type").selectOption("incoming");
                await aborted;
                assert.equal(
                  ledger.filter((r) => r.path.startsWith("/api/function-signatures")).length,
                  0,
                );
                release?.();
                await page.getByLabel("History record type").selectOption("all");
              }
              const historyRow = page.locator(
                `[data-testid="safe-activity-history"] [data-proposal-hash="${history.safeTxHash}"]`,
              );
              await historyRow
                .locator(".safe-activity-kind")
                .filter({ hasText: /^claimRewards$/ })
                .waitFor();
              assert.match(await historyRow.innerText(), /claimRewards\(address,address,bytes\)/);
              await historyRow.getByTestId("toggle-activity-details").click();
              const timeline = historyRow.locator(".transaction-timeline");
              await timeline
                .getByRole("heading", { name: "Execution reported", exact: true })
                .waitFor();
              await timeline.getByText("Source reports success", { exact: true }).waitFor();
              assert.equal(
                await timeline
                  .getByRole("heading", { name: "Execution checked", exact: true })
                  .count(),
                0,
                "An indexed report never becomes a checked receipt",
              );
              await historyRow.getByText("Directory candidate", { exact: true }).waitFor();
              const sourceDetails = historyRow.locator(".safe-activity-row-details");
              await sourceDetails.locator("summary").focus();
              await page.keyboard.press("Enter");
              await sourceDetails
                .getByText(
                  "Source reports success. This is not a checked receipt, asset effect or finality proof.",
                  { exact: true },
                )
                .waitFor();
              await page.keyboard.press("Enter");
              const beforeFilter = ledger.length;
              await page.getByLabel("History record type").selectOption("incoming");
              await page
                .getByText("No observed records match this exact filter.", { exact: true })
                .waitFor();
              await page.getByLabel("History record type").selectOption("all");
              await historyRow
                .locator(".safe-activity-kind")
                .filter({ hasText: /^claimRewards$/ })
                .waitFor();
              assert.equal(ledger.length, beforeFilter, "Filters reuse evidence without new reads");
              const lookup = ledger.filter(
                (r) =>
                  r.path.startsWith("/api/contract-abi") ||
                  r.path.startsWith("/api/function-signatures"),
              );
              assert.deepEqual(
                lookup,
                mode === "overview"
                  ? [
                      { method: "GET", path: `/api/contract-abi?chainId=1&address=${first}` },
                      { method: "GET", path: `/api/contract-abi?chainId=1&address=${second}` },
                      { method: "GET", path: "/api/function-signatures?selector=0x5d0b5205" },
                    ]
                  : [
                      { method: "GET", path: `/api/contract-abi?chainId=1&address=${target}` },
                      {
                        method: "GET",
                        path: `/api/contract-abi?chainId=1&address=${target}&mode=implementation`,
                      },
                      { method: "GET", path: "/api/function-signatures?selector=0x5d0b5205" },
                    ],
              );
              assert.equal(ledger.length, mode === "overview" ? 7 : 6);
              assert.deepEqual(wallet, []);
              assert.deepEqual(external, []);
              assert.deepEqual(errors, []);
              const actual = await page.evaluate(() =>
                JSON.parse(localStorage.getItem("safu.safe-activity.v1") ?? "null"),
              );
              assert.deepEqual(
                actual.pages,
                pages,
                "Enrichment does not modify source or signed bytes",
              );
              assert.ok(
                await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
              );
              await page.screenshot({
                path: resolve(output, `${engine}-${width}-${mode}.png`),
                fullPage: true,
              });
              completed = true;
            } finally {
              reports.push({ engine, width, mode, ledger, wallet, external, completed });
              release?.();
              await context.close();
            }
          });
        });
      } finally {
        await browser.close();
      }
    },
  );
} finally {
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ reports, errors }, null, 2) + "\n",
  );
  server.close();
  await once(server, "close");
}
assert.equal(reports.length, 8);
console.log(JSON.stringify({ contexts: reports.length, errors }));
