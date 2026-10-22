import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import { createProposal, parseProposal, safeTypedData } from "@safu/core";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  unsupportedTokenDiscoveryFixture,
  settleAutomaticAccountReads,
} from "./safe-import-fixture.js";

// Actual built UI; controlled source/inspection responses and genuine local EOA
// records. This tests navigation cancellation, not Worker or EVM acceptance.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_ACCOUNT_SECTION_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_ACCOUNT_RACE_REPORT;
const engine = process.env.SAFU_ACCOUNT_SECTION_BROWSER ?? "chromium";
if (engine !== "chromium" && engine !== "webkit") throw new Error("Choose chromium or webkit");
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_ACCOUNT_RACE_REPORT to an absolute JSON path outside the repo");
await mkdir(dirname(output), { recursive: true });
const safe = "0x1111111111111111111111111111111111111111";
const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: "0x3333333333333333333333333333333333333333",
    value: "123",
    data: "0x",
    operation: 0,
    nonce: "7",
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
  },
});
const approvals = await Promise.all(
  [alice, bob].map(async (owner) => ({
    owner: owner.address,
    signature: await owner.signTypedData(safeTypedData(proposal)),
  })),
);
const state = {
  chainId: 31337,
  safe,
  version: "1.5.0",
  blockNumber: "123",
  nonce: "7",
  owners: [alice.address, bob.address],
  threshold: 2,
};
const requests: { scenario: string; path: string; method: string }[] = [];
const errors: string[] = [],
  external: string[] = [];
let walletCalls = 0;
const results: unknown[] = [];
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
    assert.equal(relative(dist, file).startsWith(".."), false);
    const body = await readFile(file);
    const types: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    response
      .writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" })
      .end(body);
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const browser = await (engine === "webkit" ? webkit : chromium)
  .launch()
  .catch((failure: unknown) => {
    server.close();
    throw failure;
  });
async function run(width: number) {
  const scenario = `${engine}-${width}`;
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  try {
    await context.exposeFunction("unexpectedSectionWallet", () => {
      walletCalls++;
      throw new Error("No wallet request expected");
    });
    await context.addInitScript(
      ({ safe: savedSafe }) => {
        localStorage.setItem(
          "safu.saved-safes.v1",
          JSON.stringify({
            schemaVersion: "safu.saved-safes.v1",
            safes: [{ chainId: 31337, safe: savedSafe, name: "Treasury" }],
          }),
        );
        Reflect.set(window, "ethereum", {
          on() {},
          removeListener() {},
          request() {
            const bridge: unknown = Reflect.get(window, "unexpectedSectionWallet");
            if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
            return bridge();
          },
        });
      },
      { safe },
    );
    let started: () => void = () => {
      throw new Error("Inspection start barrier is uninitialized");
    };
    let release: () => void = () => {
      throw new Error("Inspection delivery barrier is uninitialized");
    };
    let settled: () => void = () => {
      throw new Error("Inspection completion barrier is uninitialized");
    };
    const inspectionStarted = new Promise<void>((done) => {
      started = done;
    });
    const delivery = new Promise<void>((done) => {
      release = done;
    });
    const inspectionSettled = new Promise<void>((done) => {
      settled = done;
    });
    const reviewRefreshReads: string[] = [];
    let inspectionAborted = false;
    let inspectionFailure: string | undefined;
    await context.route("**/*", async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      if (url.origin !== origin) {
        external.push(url.origin);
        return route.abort();
      }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      if (url.pathname.startsWith("/api/safe-import/transactions/")) {
        const observation = unavailablePendingReviewFixture(request, [proposal]);
        reviewRefreshReads.push(url.pathname);
        assert.ok(reviewRefreshReads.length <= 1, "Bounded explicit Review source reads");
        return route.fulfill({ json: observation });
      }
      assert.ok(requests.length < 20, "Bounded exact account fixture ledger");
      assert.equal(request.method(), url.pathname === "/api/proposal/inspect" ? "POST" : "GET");
      requests.push({ scenario, path: url.pathname, method: request.method() });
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
      if (url.pathname === "/api/safe") return route.fulfill({ json: state });
      if (url.pathname === "/api/balance")
        return route.fulfill({
          json: { chainId: 31337, safe, blockNumber: "123", balance: "1000000000000000000" },
        });
      if (url.pathname === "/api/token-discovery")
        return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
      if (url.pathname === "/api/safe-import") {
        assert.deepEqual([...url.searchParams.keys()].sort(), [
          "chainId",
          "kind",
          "offset",
          "safe",
        ]);
        assert.equal(url.searchParams.get("safe"), safe);
        assert.equal(url.searchParams.get("chainId"), "31337");
        assert.equal(url.searchParams.get("offset"), "0");
        const kind = url.searchParams.get("kind");
        assert.ok(kind === "pending" || kind === "history");
        const rows =
          kind === "pending"
            ? [
                {
                  proposal,
                  approvalCandidates: approvals,
                  examinedApprovals: 2,
                  invalidApprovals: 0,
                  unsupportedApprovals: 0,
                  source: {
                    isExecuted: false,
                    isSuccessful: null,
                    transactionHash: null,
                    blockNumber: null,
                    submissionDate: "2026-10-16T01:00:00Z",
                    executionDate: null,
                  },
                },
              ]
            : [];
        return route.fulfill({
          json: {
            schemaVersion: "safu.safe-import.v1",
            chainId: 31337,
            safe,
            kind,
            offset: 0,
            source: "safe-transaction-service",
            retrievedAt: new Date().toISOString(),
            status: "ok",
            coverage: "source-page",
            rows,
            examined: rows.length,
            rejected: 0,
            duplicates: 0,
            nextOffset: null,
            hasMore: false,
          },
        });
      }
      if (url.pathname === "/api/proposal/inspect") {
        assert.equal(request.method(), "POST");
        assert.deepEqual(parseProposal(request.postDataJSON()), proposal);
        started();
        await delivery;
        try {
          if (!request.failure())
            await route.fulfill({
              json: { ...state, contractHash: proposal.safeTxHash, nonceMatches: true },
            });
        } finally {
          settled();
        }
        return;
      }
      throw new Error(`Unexpected fixture API ${url.pathname}`);
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("requestfailed", (request) => {
      const url = new URL(request.url());
      inspectionFailure = request.failure()?.errorText;
      if (
        url.origin === origin &&
        url.pathname === "/api/proposal/inspect" &&
        request.method() === "POST" &&
        (engine === "webkit"
          ? ["cancelled", "Load request cancelled"].includes(request.failure()?.errorText ?? "")
          : request.failure()?.errorText === "net::ERR_ABORTED")
      )
        inspectionAborted = true;
      else errors.push(`Unexpected failed request ${url.pathname}`);
    });
    await page.goto(origin);
    await page.getByTestId("saved-safe-card").click();
    await page.getByTestId("account-overview").waitFor();
    await settleAutomaticAccountReads(page);
    await page.getByTestId("account-transactions-nav").click();
    const storedBefore = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
    const count = requests.length;
    const requested = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/proposal/inspect",
    );
    await Promise.all([page.getByTestId("open-imported-proposal").click(), requested]);
    await inspectionStarted;
    assert.equal(await page.getByTestId("activity-review-pending").count(), 1);
    const aborted = page.waitForEvent("requestfailed", {
      predicate: (request) => {
        const url = new URL(request.url());
        return (
          url.origin === origin &&
          url.pathname === "/api/proposal/inspect" &&
          request.method() === "POST"
        );
      },
    });
    await Promise.all([page.getByTestId("account-assets-nav").click(), aborted]);
    await page.getByRole("heading", { name: "Assets", exact: true, level: 1 }).waitFor();
    // The actual failed-request event proves cancellation before releasing the old response.
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    const abortedAtNavigation = inspectionAborted;
    release();
    await inspectionSettled;
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    assert.equal(
      abortedAtNavigation,
      true,
      `Changing section must abort the pending row inspection: ${inspectionFailure}`,
    );
    assert.equal(
      await page.getByTestId("transaction-review").count(),
      0,
      "Old Open cannot override the selected Assets section",
    );
    assert.equal(
      await page.getByRole("heading", { name: "Assets", exact: true, level: 1 }).count(),
      1,
    );
    assert.equal(await page.getByTestId("activity-review-pending").count(), 0);
    assert.deepEqual(requests.slice(count), [
      { scenario, path: "/api/proposal/inspect", method: "POST" },
    ]);
    assert.equal(
      await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
      storedBefore,
      "Cancellation preserves exact source/signature bytes",
    );
    assert.equal(walletCalls, 0);
    assert.deepEqual(
      requests
        .filter((request) => request.scenario === scenario)
        .map((request) => request.path)
        .sort(),
      [
        "/api/chains",
        "/api/safe",
        "/api/balance",
        "/api/token-discovery",
        "/api/safe-import",
        "/api/safe-import",
        "/api/proposal/inspect",
      ].sort(),
    );
    assert.equal(reviewRefreshReads.length, 1);
    results.push({
      scenario,
      reviewRefreshReads,
      abortedAtNavigation,
      inspectionFailure,
      lateReview: false,
      additionalRequests: requests.length - count,
      sourceBytesPreserved: true,
    });
  } finally {
    await context.close();
  }
}
try {
  await run(390);
  await run(1280);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  await writeFile(
    output,
    JSON.stringify({ engine, results, requests, walletCalls, errors, external }, null, 2),
  );
} finally {
  try {
    await browser.close();
  } finally {
    server.close();
  }
}
