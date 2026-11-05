import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import { openActivityCategory } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, relative } from "node:path";
import { chromium, webkit, type Browser, type Page, type Route } from "playwright";
import { createProposal, parseProposal } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  type SafeImportPage,
} from "@safu/core/safe-import";
import { safeTransferActivityPageSchema } from "@safu/core/safe-transfer-activity";
import { zeroAddress } from "viem";
import { observedHistoryExportSchema } from "../src/history-export.js";
import {
  loadSafeActivity,
  safeActivityEntrySchema,
  type SafeActivityEntry,
} from "../src/safe-activity.js";
import { unsupportedTokenDiscoveryFixture } from "./safe-import-fixture.js";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import { startCiMemoryObservation } from "../../../scripts/ci-memory-observation.js";

const dist = resolve(import.meta.dirname, "../dist");
const report = process.env.SAFU_VISIBLE_REFRESH_REPORT;
const screenshots = report ? dirname(resolve(report)) : undefined;
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" as const };
const owner = "0x2222222222222222222222222222222222222222";
const now = Date.parse("2026-10-17T12:00:00Z");
const proposal = createProposal({
  ...scope,
  transaction: {
    to: owner,
    value: "1",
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
const row = {
  proposal,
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
};
const base = `/safes/1/${scope.safe}`;
const activityKey = "safu.safe-activity.v1";
const pageZero = (fresh = false): SafeImportPage =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: new Date(fresh ? now : now - 900000).toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: [row],
    examined: 1,
    rejected: 0,
    duplicates: 0,
    hasMore: false,
    nextOffset: null,
  });
const history = { ...pageZero(), kind: "history", rows: [], examined: 0 };
const switchedScope = { ...scope, safe: "0x3333333333333333333333333333333333333333" as const };
const switchedProposal = createProposal({
  ...switchedScope,
  transaction: { ...proposal.transaction, value: "2" },
});
const switchedInitial = safeImportPageSchema.parse({
  ...pageZero(),
  ...switchedScope,
  rows: [{ ...row, proposal: switchedProposal }],
});
const switchedNext = { ...switchedInitial, retrievedAt: new Date(now).toISOString() };
const switchedHistory = safeImportPageSchema.parse({ ...history, ...switchedScope });
const switchedNextHistory = { ...switchedHistory, retrievedAt: switchedNext.retrievedAt };
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(
      dist,
      path.startsWith("/assets/") ||
        path === "/favicon.svg" ||
        path === "/logos/chains/ethereum.svg" ||
        [
          "/fonts/manrope-latin.woff2",
          "/fonts/manrope-latin-ext.woff2",
          "/fonts/space-grotesk-latin.woff2",
          "/fonts/space-grotesk-latin-ext.woff2",
        ].includes(path) ||
        path === "/fonts/geist-mono.woff2"
        ? `.${path}`
        : "index.html",
    );
    assert.ok(!relative(dist, file).startsWith(".."));
    response.setHeader(
      "Content-Type",
      extname(file) === ".js"
        ? "text/javascript"
        : extname(file) === ".css"
          ? "text/css"
          : extname(file) === ".woff2"
            ? "font/woff2"
            : extname(file) === ".svg"
              ? "image/svg+xml"
              : "text/html",
    );
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const reports: unknown[] = [];
async function runAutomaticReconnect(browser: Browser, engine: string) {
  const context = await browser.newContext();
  await context.clock.install({ time: now });
  const initialPending = pageZero(true);
  const initialHistory = safeImportPageSchema.parse({
    ...history,
    retrievedAt: initialPending.retrievedAt,
  });
  const initialEntries: SafeActivityEntry[] = [initialPending, initialHistory].map((page) => ({
    role: "ordinary",
    page,
  }));
  const ledger: { method: string; path: string }[] = [];
  type RequestPhase = "offline" | "online";
  const requestPhases = new WeakMap<object, RequestPhase>();
  const failures: {
    method: string;
    path: string;
    error: string | undefined;
    phase: RequestPhase;
  }[] = [];
  const responses: { method: string; path: string; status: number; phase: RequestPhase }[] = [];
  const errors: string[] = [],
    external: string[] = [],
    wallet: unknown[] = [];
  let offline = false;
  let nonce = "7";
  let sourceTime = now;
  const pending = () =>
    safeImportPageSchema.parse({
      ...initialPending,
      retrievedAt: new Date(sourceTime).toISOString(),
      nonceFloor: nonce,
      rows: [
        {
          ...row,
          proposal: createProposal({ ...scope, transaction: { ...proposal.transaction, nonce } }),
        },
      ],
    });
  const recoveredHistory = () =>
    safeImportPageSchema.parse({
      ...initialHistory,
      retrievedAt: new Date(sourceTime).toISOString(),
      examined: 1,
      rows: [
        {
          ...row,
          source: {
            ...row.source,
            isExecuted: true,
            isSuccessful: true,
            transactionHash: `0x${"11".repeat(32)}`,
            blockNumber: "8",
            executionDate: new Date(sourceTime).toISOString(),
          },
        },
      ],
    });
  const handle = {
    jobId: "aa".repeat(32),
    capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
    scope,
    expiresAt: new Date(now + 600000).toISOString(),
  };
  const active = new Map<string, "pending" | "history">();
  await context.exposeFunction("unexpectedAutomaticReconnectWallet", (value: unknown) => {
    wallet.push(value);
    throw new Error("No wallet");
  });
  await context.addInitScript(
    ({ key, entries, account, fixtureOrigin }) => {
      if (location.origin !== fixtureOrigin) return;
      localStorage.setItem(
        key,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v7",
          generation: "legacy",
          scopes: [{ ...account, epoch: "legacy", automatic: true }],
          entries,
        }),
      );
      localStorage.setItem(
        "safu.saved-safes.v1",
        JSON.stringify({
          schemaVersion: "safu.saved-safes.v1",
          safes: [{ ...account, name: "Treasury" }],
        }),
      );
      Reflect.set(window, "ethereum", {
        async request(value: unknown) {
          const tripwire = Reflect.get(window, "unexpectedAutomaticReconnectWallet");
          if (typeof tripwire === "function") return tripwire(value);
          throw new Error("Missing wallet control");
        },
      });
    },
    { key: activityKey, entries: initialEntries, account: scope, fixtureOrigin: origin },
  );
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      const url = new URL(request.url());
      requestPhases.set(request, offline ? "offline" : "online");
      if (url.origin !== origin) external.push(request.url());
      if (url.pathname.startsWith("/api/")) {
        ledger.push({ method: request.method(), path: url.pathname });
        assert.ok(ledger.length <= 13, `${engine}/automatic-reconnect: bounded native requests`);
      }
    });
    page.on("requestfailed", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/"))
        failures.push({
          method: request.method(),
          path: url.pathname,
          error: request.failure()?.errorText,
          phase: requestPhases.get(request) ?? (offline ? "offline" : "online"),
        });
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname.startsWith("/api/"))
        responses.push({
          method: response.request().method(),
          path: url.pathname,
          status: response.status(),
          phase: requestPhases.get(response.request()) ?? (offline ? "offline" : "online"),
        });
    });
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (offline) return route.continue();
    if (url.pathname === "/api/chains")
      return route.fulfill({
        headers: { "X-Safu-Background-Imports": "1" },
        json: {
          chains: [
            {
              chainId: 1,
              name: "Fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    if (url.pathname === "/api/safe" || url.pathname === "/api/balance") {
      assert.equal(request.method(), "GET");
      assert.deepEqual(Object.fromEntries(url.searchParams), { chainId: "1", address: scope.safe });
      return route.fulfill({
        json:
          url.pathname === "/api/safe"
            ? {
                ...scope,
                version: "1.5.0",
                blockNumber: nonce,
                owners: [owner],
                threshold: 1,
                nonce,
              }
            : { ...scope, blockNumber: "7", balance: "100" },
      });
    }
    if (url.pathname === "/api/import-jobs") {
      assert.equal(request.method(), "POST");
      const body: unknown = request.postDataJSON();
      assert.ok(body && typeof body === "object" && "purpose" in body);
      assert.ok(
        body.purpose === "visible-pending-refresh" || body.purpose === "visible-history-discovery",
      );
      const kind = body.purpose === "visible-pending-refresh" ? "pending" : "history";
      assert.deepEqual(body, {
        ...scope,
        purpose: body.purpose,
        ...(kind === "pending" ? { nonceFloor: "8" } : { historyAnchors: [] }),
      });
      const jobId = (kind === "pending" ? "aa" : "bb").repeat(32);
      assert.equal(active.has(jobId), false);
      active.set(jobId, kind);
      return route.fulfill({ status: 201, json: { ...handle, jobId } });
    }
    const jobId = url.pathname.split("/")[3];
    assert.ok(jobId);
    const kind = active.get(jobId);
    assert.ok(kind, `Unexpected ${request.method()} ${url.pathname}`);
    assert.equal(request.headers().authorization, `Bearer ${handle.capability}`);
    if (request.method() === "DELETE") {
      assert.equal(url.pathname + url.search, `/api/import-jobs/${jobId}`);
      active.delete(jobId);
      return route.fulfill({ status: 204 });
    }
    assert.equal(request.method(), "GET");
    assert.equal(
      url.pathname + url.search,
      `/api/import-jobs/${jobId}/pages?kind=${kind}&offset=0`,
    );
    return route.fulfill({
      json: {
        schemaVersion: "safu.import-job.v1",
        scope,
        state: "complete",
        expiresAt: handle.expiresAt,
        page: kind === "pending" ? pending() : recoveredHistory(),
        ...(kind === "history" ? { discovery: "source_end" } : {}),
      },
    });
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10000);
  try {
    const balance = tab.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/balance",
    );
    await tab.goto(origin + base + "/transactions/queue");
    await (await balance).finished();
    await tab.getByTestId("safe-context").waitFor();
    await settle(tab);
    assert.equal(ledger.length, 3);
    assert.deepEqual(await readStoredEntries(tab, true), initialEntries);
    const bookmarks = await tab.evaluate(() => localStorage.getItem("safu.saved-safes.v1"));
    await context.setOffline(true);
    offline = true;
    assert.equal(await tab.evaluate(() => navigator.onLine), false);
    await context.clock.fastForward(60001);
    await tab.waitForFunction((key) => {
      const raw = localStorage.getItem(key);
      return (
        raw?.includes('"pendingRefresh":') &&
        raw.includes('"historyRefresh":') &&
        raw.includes('"outcome":"unavailable"')
      );
    }, activityKey);
    await settle(tab);
    const paused = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    assert.ok(paused);
    const stored = loadSafeActivity({
      getItem: (key) => (key === activityKey ? paused : null),
      setItem() {
        throw new Error("Read only");
      },
    });
    assert.equal(stored.warning, undefined);
    assert.equal(stored.scopes?.[0]?.pendingRefresh?.outcome, "unavailable");
    assert.equal(stored.scopes?.[0]?.historyRefresh?.outcome, "unavailable");
    assert.deepEqual(await readStoredEntries(tab, true), initialEntries);
    const offlineFailures = failures.filter(({ phase }) => phase === "offline");
    assert.deepEqual(
      offlineFailures.map(({ method, path }) => ({ method, path })),
      [
        { method: "GET", path: "/api/safe" },
        { method: "POST", path: "/api/import-jobs" },
        { method: "POST", path: "/api/import-jobs" },
      ],
    );
    assert.ok(offlineFailures.every(({ error }) => error));
    assert.equal(ledger.length, 6);
    await context.setOffline(false);
    offline = false;
    assert.equal(await tab.evaluate(() => navigator.onLine), true);
    await context.clock.fastForward(60000);
    await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
    await settle(tab);
    assert.equal(ledger.length, 6, "Reconnect and focus do not defeat the source failure cooldown");
    assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), paused);
    await context.clock.fastForward(13 * 60000);
    await settle(tab);
    assert.equal(ledger.length, 6, "No native request before the fifteen-minute cooldown ends");
    assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), paused);
    nonce = "8";
    sourceTime = (await tab.evaluate(() => Date.now())) + 120001;
    handle.expiresAt = new Date(sourceTime + 600000).toISOString();
    await context.clock.fastForward(120001);
    await waitForStoredPage(tab, pending());
    await waitForStoredPage(tab, recoveredHistory());
    await settle(tab);
    assert.equal(active.size, 0, "Both ephemeral jobs are deleted after recovery");
    assert.equal(ledger.length, 13);
    const onlineFailures = failures.filter(({ phase }) => phase === "online");
    assert.ok(
      onlineFailures.every(
        (failure) =>
          failure.method === "DELETE" &&
          failure.path.startsWith("/api/import-jobs/") &&
          responses.some(
            (response) =>
              response.phase === "online" &&
              response.method === failure.method &&
              response.path === failure.path &&
              response.status === 204,
          ),
      ),
      "Online request cancellations must correspond to completed ephemeral-job deletions",
    );
    assert.deepEqual(
      responses
        .filter(
          ({ phase, method, status }) =>
            phase === "online" && method === "DELETE" && status === 204,
        )
        .map(({ path }) => path)
        .sort(),
      [`/api/import-jobs/${"aa".repeat(32)}`, `/api/import-jobs/${"bb".repeat(32)}`].sort(),
    );
    assert.ok(
      (await readStoredEntries(tab, true)).some(
        ({ page }) => JSON.stringify(page) === JSON.stringify(initialPending),
      ),
    );
    assert.equal(
      await tab.evaluate(() => sessionStorage.getItem("safu.import-job-handles.v1")),
      null,
    );
    assert.equal(await tab.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), bookmarks);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(wallet, []);
    reports.push({
      engine,
      mode: "automatic-reconnect",
      ledger,
      failures,
      responses,
      cooldownPreserved: true,
      automaticRecovery: true,
      evidencePreserved: true,
    });
  } catch (failure) {
    const browserState = await tab.evaluate(
      (key) => ({
        online: navigator.onLine,
        activity: localStorage.getItem(key),
        jobHandles: sessionStorage.getItem("safu.import-job-handles.v1"),
        progress: document.querySelector('[data-testid="activity-import-progress"]')?.textContent,
      }),
      activityKey,
    );
    console.error(
      JSON.stringify({
        engine,
        mode: "automatic-reconnect",
        ledger,
        failures,
        responses,
        browserState,
        activeJobs: [...active.keys()],
        errors,
        external,
        wallet,
      }),
    );
    throw failure;
  } finally {
    await context.close();
  }
}
// A thrown explicit import must pause both bootstrap categories in the current fence.
async function runExplicitImportFailure(
  browser: Browser,
  engine: string,
  failureMode: "http" | "offline" = "http",
) {
  const mode = failureMode === "offline" ? "explicit-import-reconnect" : "explicit-import-failure";
  const expectedFailure =
    failureMode === "offline"
      ? "Could not reach Safu. Check your connection and try again."
      : "Controlled Pending import unavailable.";
  let nativeNetworkFailure: string | undefined;
  const nativeRequestEvents: {
    event: "request" | "failed" | "response";
    path: string;
    detail?: string | undefined;
  }[] = [];
  let offline = false;
  const context = await browser.newContext();
  await context.clock.install({ time: now });
  const retained = safeImportPageSchema.parse({ ...pageZero(), nonceFloor: "7" });
  const otherEntries = [switchedNext, switchedNextHistory].map((page) =>
    safeActivityEntrySchema.parse({ role: "ordinary", page }),
  );
  const initialEntries = [
    safeActivityEntrySchema.parse({ role: "latest-pending-window", page: retained }),
    ...otherEntries,
  ];
  const bookmarks = {
    schemaVersion: "safu.saved-safes.v1",
    safes: [
      { ...scope, name: "Treasury" },
      { ...switchedScope, name: "Second Safe" },
    ],
  };
  const ledger: { path: string; method: string }[] = [];
  const sourceReads: { safe: string; kind: string; offset: string }[] = [];
  const errors: string[] = [],
    external: string[] = [],
    wallet: unknown[] = [];
  let held: Route | undefined;
  let sourceTime = now;
  let pendingReads = 0;
  const recoveredPending = () =>
    safeImportPageSchema.parse({
      ...pageZero(true),
      retrievedAt: new Date(sourceTime).toISOString(),
    });
  const recoveredHistory = () =>
    safeImportPageSchema.parse({
      ...history,
      retrievedAt: new Date(sourceTime).toISOString(),
    });
  await context.exposeFunction("unexpectedExplicitImportWallet", (value: unknown) => {
    wallet.push(value);
    throw new Error("No wallet");
  });
  await context.addInitScript(
    ({ key, entries, scopes, saved, fixtureOrigin }) => {
      if (location.origin !== fixtureOrigin) return;
      localStorage.setItem(
        key,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v7",
          generation: "legacy",
          scopes,
          entries,
        }),
      );
      localStorage.setItem("safu.saved-safes.v1", JSON.stringify(saved));
      Reflect.set(window, "ethereum", {
        async request(value: unknown) {
          const tripwire = Reflect.get(window, "unexpectedExplicitImportWallet");
          if (typeof tripwire === "function") return tripwire(value);
          throw new Error("Missing wallet control");
        },
      });
    },
    {
      key: activityKey,
      entries: initialEntries,
      scopes: [scope, switchedScope].map((account) => ({
        ...account,
        epoch: "legacy",
        automatic: false,
      })),
      saved: bookmarks,
      fixtureOrigin: origin,
    },
  );
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin) external.push(request.url());
      if (new URL(request.url()).pathname === "/api/safe-import")
        nativeRequestEvents.push({ event: "request", path: new URL(request.url()).pathname });
    });
    page.on("requestfailed", (request) => {
      if (new URL(request.url()).pathname === "/api/safe-import")
        nativeRequestEvents.push({
          event: "failed",
          path: new URL(request.url()).pathname,
          detail: request.failure()?.errorText,
        });
    });
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/safe-import")
        nativeRequestEvents.push({
          event: "response",
          path: new URL(response.url()).pathname,
          detail: String(response.status()),
        });
    });
  });
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    ledger.push({ path: url.pathname, method: request.method() });
    assert.ok(ledger.length <= 21, `${engine}/${mode}: bounded API reads`);
    assert.equal(request.method(), "GET");
    if (url.pathname === "/api/chains")
      return route.fulfill({
        headers: { "X-Safu-Background-Imports": "0" },
        json: {
          chains: [
            {
              chainId: 1,
              name: "Fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    if (url.pathname === "/api/safe-import") {
      const query = Object.fromEntries(url.searchParams);
      assert.deepEqual(query, { chainId: "1", safe: scope.safe, kind: query.kind, offset: "0" });
      assert.ok(query.kind === "pending" || query.kind === "history");
      sourceReads.push({ safe: scope.safe, kind: query.kind, offset: "0" });
      if (query.kind === "pending" && ++pendingReads === 1 && failureMode === "http") {
        held = route;
        return;
      }
      if (offline) return route.continue();
      return route.fulfill({
        json: query.kind === "pending" ? recoveredPending() : recoveredHistory(),
      });
    }
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    assert.ok(
      url.pathname === "/api/safe" || url.pathname === "/api/balance",
      `Unexpected read: ${url.pathname}`,
    );
    const account = url.searchParams.get("address") === switchedScope.safe ? switchedScope : scope;
    assert.deepEqual(Object.fromEntries(url.searchParams), { chainId: "1", address: account.safe });
    return route.fulfill({
      json:
        url.pathname === "/api/safe"
          ? {
              ...account,
              version: "1.5.0",
              blockNumber: "1",
              owners: [owner],
              threshold: 1,
              nonce: "7",
            }
          : { ...account, blockNumber: "1", balance: "100" },
    });
  });
  const tab = await context.newPage();
  try {
    const balance = tab.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/balance",
    );
    await tab.goto(origin + base + "/transactions/queue");
    await (await balance).finished();
    await tab.getByTestId("safe-context").waitFor();
    await settle(tab);
    assert.deepEqual(await readStoredEntries(tab, true), initialEntries);
    assert.deepEqual(sourceReads, []);
    const originalBookmarks = await tab.evaluate(() => localStorage.getItem("safu.saved-safes.v1"));
    assert.ok(originalBookmarks);
    const disconnected =
      failureMode === "offline"
        ? tab.waitForEvent("requestfailed", {
            predicate: (request) => {
              const url = new URL(request.url());
              return (
                url.pathname === "/api/safe-import" && url.searchParams.get("kind") === "pending"
              );
            },
          })
        : undefined;
    if (failureMode === "offline") {
      await context.setOffline(true);
      offline = true;
      assert.equal(await tab.evaluate(() => navigator.onLine), false);
    }
    const started = tab.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/safe-import",
    );
    await tab.getByTestId("continue-safe-activity-pending").click();
    if (failureMode === "http") await tab.getByTestId("cancel-activity-import").waitFor();
    await context.clock.runFor(650);
    await started;
    const admitted = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    assert.ok(admitted);
    const admittedStore = loadSafeActivity({
      getItem: (key) => (key === activityKey ? admitted : null),
      setItem() {
        throw new Error("Read-only fence inspection");
      },
    });
    assert.equal(admittedStore.warning, undefined);
    assert.equal(
      admittedStore.scopes?.find((account) => account.safe === scope.safe)?.automatic,
      true,
    );
    assert.deepEqual(await readStoredEntries(tab, true), initialEntries);
    const failureSettled = tab
      .waitForFunction(
        (message) =>
          document
            .querySelector('[data-testid="activity-import-progress"] p')
            ?.textContent?.includes(message) &&
          !document.querySelector('[data-testid="cancel-activity-import"]'),
        expectedFailure,
      )
      .then(
        () => "failure-settled",
        () => "observation-closed",
      );
    const unwantedHistory = tab
      .waitForRequest((request) => {
        const url = new URL(request.url());
        return url.pathname === "/api/safe-import" && url.searchParams.get("kind") === "history";
      })
      .then(
        () => "automatic-history",
        () => "observation-closed",
      );
    if (failureMode === "offline") {
      assert.ok(disconnected);
      nativeNetworkFailure = (await disconnected).failure()?.errorText;
      assert.ok(nativeNetworkFailure, "Native offline transport rejects the import request");
      assert.ok(sourceReads.length <= 1, "Offline transport may reject before interception");
    } else {
      assert.ok(held);
      await held.fulfill({
        status: 503,
        json: {
          error: {
            code: "sync_fixture_unavailable",
            message: expectedFailure,
          },
        },
      });
    }
    assert.equal(
      await Promise.race([failureSettled, unwantedHistory]),
      "failure-settled",
      "A failed explicit Pending import must not start automatic History work",
    );
    const failedReads = [...sourceReads];
    assert.deepEqual(
      failedReads,
      failedReads.length ? [{ safe: scope.safe, kind: "pending", offset: "0" }] : [],
    );
    await context.clock.runFor(650);
    await context.clock.fastForward(60001);
    await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
    await settle(tab);
    assert.deepEqual(
      sourceReads,
      failedReads,
      "Thrown explicit Pending must not bootstrap missing History or retry Pending",
    );
    assert.equal(
      await tab.evaluate((key) => localStorage.getItem(key), activityKey),
      admitted,
      "Thrown source read preserves the admitted envelope byte for byte",
    );
    assert.deepEqual(await readStoredEntries(tab, true), initialEntries);
    if (failureMode === "offline") {
      assert.deepEqual(
        nativeRequestEvents.map(({ event }) => event),
        ["request", "failed"],
        "No background retry may hide behind offline rejection before interception",
      );
      await context.setOffline(false);
      offline = false;
      assert.equal(await tab.evaluate(() => navigator.onLine), true);
      await context.clock.runFor(650);
      await context.clock.fastForward(60001);
      await settle(tab);
      assert.deepEqual(
        nativeRequestEvents.map(({ event }) => event),
        ["request", "failed"],
        "Reconnect must not issue another native request",
      );
      assert.deepEqual(
        sourceReads,
        failedReads,
        "Reconnect alone must not retry the explicit import or bootstrap History",
      );
      assert.equal(
        await tab.evaluate((key) => localStorage.getItem(key), activityKey),
        admitted,
        "Reconnect preserves the failed import's envelope and source timestamps",
      );
      assert.match(
        await tab.getByTestId("activity-import-progress").innerText(),
        /Check your connection/,
      );
    }
    sourceTime = await tab.evaluate(() => Date.now());
    const expectedPending = recoveredPending();
    await tab.getByTestId("continue-activity-import").click();
    await context.clock.runFor(650);
    await waitForStoredPage(tab, expectedPending);
    await tab.getByTestId("cancel-activity-import").waitFor({ state: "hidden" });
    await settle(tab);
    assert.deepEqual(
      sourceReads.map(({ kind }) => kind),
      [...failedReads.map(({ kind }) => kind), "pending"],
      "Only explicit Continue retries the failed read",
    );
    const afterRetry = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    await (
      [
        [switchedScope, "Second Safe"],
        [scope, "Treasury"],
      ] as const
    ).reduce(async (previous, [account, name]) => {
      await previous;
      await tab.getByTestId("account-switcher").click();
      const tokens = tab.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/token-discovery" && url.searchParams.get("safe") === account.safe
        );
      });
      await tab.getByTestId("safe-picker-option").filter({ hasText: name }).click();
      await tab.waitForURL(`${origin}/safes/1/${account.safe}`);
      await (await tokens).finished();
      await tab.getByTestId("token-discovery-error").waitFor();
      await settle(tab);
      assert.match(await tab.getByTestId("safe-context").innerText(), new RegExp(name));
      assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), afterRetry);
      assert.equal(
        sourceReads.length,
        failedReads.length + 1,
        "Account changes do not re-enable the failed scope's missing History",
      );
    }, Promise.resolve());
    await openActivityCategory(tab, "history");
    sourceTime = await tab.evaluate(() => Date.now());
    const expectedHistory = recoveredHistory();
    await tab.getByTestId("continue-safe-activity-history").click();
    await context.clock.runFor(650);
    await waitForStoredPage(tab, expectedHistory);
    await tab.getByTestId("cancel-activity-import").waitFor({ state: "hidden" });
    await settle(tab);
    assert.deepEqual(
      sourceReads,
      [
        ...failedReads,
        ...["pending", "history"].map((kind) => ({ safe: scope.safe, kind, offset: "0" })),
      ],
      "Manual History recovery remains available without cross-account reads",
    );
    const entries = await readStoredEntries(tab, true);
    assert.deepEqual(
      entries.filter(({ page }) => page.safe === switchedScope.safe),
      otherEntries,
    );
    assert.ok(
      entries.some(
        ({ role, page }) =>
          role === "ordinary" && JSON.stringify(page) === JSON.stringify(expectedPending),
      ),
    );
    assert.ok(
      entries.some(
        ({ role, page }) =>
          role === "ordinary" && JSON.stringify(page) === JSON.stringify(expectedHistory),
      ),
    );
    assert.ok(entries.some(({ page }) => JSON.stringify(page) === JSON.stringify(retained)));
    assert.equal(
      await tab.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
      originalBookmarks,
    );
    assert.deepEqual(JSON.parse(originalBookmarks), bookmarks);
    assert.deepEqual(wallet, []);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    reports.push({
      engine,
      mode,
      ledger,
      sourceReads,
      pausedAfterThrow: true,
      manualRetry: true,
      accountSwitchPreserved: true,
      ...(nativeNetworkFailure ? { nativeNetworkFailure, reconnectRequiresContinue: true } : {}),
    });
  } catch (failure) {
    const progress = await tab.evaluate(() => ({
      online: navigator.onLine,
      message: document.querySelector('[data-testid="activity-import-progress"]')?.textContent,
    }));
    console.error(
      JSON.stringify({
        engine,
        mode,
        progress,
        nativeRequestEvents,
        ledger,
        sourceReads,
        errors,
        external,
        wallet,
      }),
    );
    throw failure;
  } finally {
    await context.close();
  }
}

const modes = [
  "overview",
  "queue",
  "fresh",
  "foreground",
  "dialog",
  "wallet-dialog",
  "held-wallet-dialog",
  "hidden",
  "history",
  "details",
  "settings",
  "held-navigation",
  "held-hidden",
  "peer-replace",
  "two-tabs",
  "rate-limited",
  "partial",
  "jobs",
  "jobs-failure",
  "review-isolation",
  "regular-sync",
  "jobs-duplicate",
  "account-switch",
] as const;
// Existing account boot plus one admitted Safe observation and each allowed page-zero read.
const expectedReads = {
  overview: 7,
  foreground: 9,
  dialog: 9,
  "wallet-dialog": 9,
  "held-wallet-dialog": 6,
  hidden: 3,
  queue: 6,
  fresh: 4,
  history: 6,
  details: 3,
  settings: 3,
  "held-navigation": 6,
  "held-hidden": 6,
  "peer-replace": 7,
  "two-tabs": 10,
  "rate-limited": 7,
  partial: 7,
  jobs: 11,
  "jobs-failure": 7,
  "review-isolation": 5,
  "regular-sync": 29,
  "jobs-duplicate": 11,
  "account-switch": 12,
};
async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function readStoredEntries(page: Page, requireV7 = false): Promise<SafeActivityEntry[]> {
  const stored: unknown = JSON.parse(
    (await page.evaluate((key) => localStorage.getItem(key), activityKey)) ?? "null",
  );
  assert.ok(stored !== null && typeof stored === "object" && "schemaVersion" in stored);
  if (stored.schemaVersion === "safu.safe-activity.v7") {
    assert.ok("entries" in stored && Array.isArray(stored.entries));
    assert.ok(stored.entries.length <= SAFE_IMPORT_LIMITS.pages * 2);
    return stored.entries.map((entry: unknown) => safeActivityEntrySchema.parse(entry));
  }
  assert.equal(requireV7, false, "A successful write must use the v7 envelope");
  assert.equal(stored.schemaVersion, "safu.safe-activity.v3");
  assert.ok("pages" in stored && Array.isArray(stored.pages));
  assert.ok(stored.pages.length <= SAFE_IMPORT_LIMITS.pages * 2);
  return stored.pages.map((item: unknown) => ({
    role: "ordinary",
    page: safeImportPageSchema.parse(item),
  }));
}
async function readPage(page: Page) {
  const pending = (await readStoredEntries(page))
    .map(({ page: snapshot }) => snapshot)
    .filter((entry) => entry.kind === "pending" && entry.offset === 0)
    .sort((left, right) => Date.parse(right.retrievedAt) - Date.parse(left.retrievedAt))[0];
  assert.ok(pending, "The fixture retains a pending head");
  return pending;
}
async function waitForStoredPage(page: Page, expectedPage: SafeImportPage) {
  await page.waitForFunction(
    ({ key, expected }) => {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      return (
        stored !== null &&
        typeof stored === "object" &&
        "schemaVersion" in stored &&
        stored.schemaVersion === "safu.safe-activity.v7" &&
        "entries" in stored &&
        Array.isArray(stored.entries) &&
        stored.entries.some(
          (entry: unknown) =>
            entry !== null &&
            typeof entry === "object" &&
            "page" in entry &&
            JSON.stringify(entry.page) === JSON.stringify(expected),
        )
      );
    },
    { key: activityKey, expected: expectedPage },
    { polling: 50, timeout: 10000 },
  );
}
function replacePeerPending({ key, replacement }: { key: string; replacement: SafeImportPage }) {
  const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
  if (stored === null || typeof stored !== "object" || !("schemaVersion" in stored))
    throw new Error("Missing peer snapshot");
  const predicates = {
    ordinaryPending(page: unknown) {
      return (
        page !== null &&
        typeof page === "object" &&
        "kind" in page &&
        page.kind === "pending" &&
        "offset" in page &&
        page.offset === 0 &&
        !("nonceFloor" in page)
      );
    },
  };
  if (
    stored.schemaVersion === "safu.safe-activity.v7" &&
    "entries" in stored &&
    Array.isArray(stored.entries)
  ) {
    const index = stored.entries.findIndex(
      (entry: unknown) =>
        entry !== null &&
        typeof entry === "object" &&
        "role" in entry &&
        entry.role === "ordinary" &&
        "page" in entry &&
        predicates.ordinaryPending(entry.page),
    );
    const entry: unknown = stored.entries[index];
    if (index < 0 || entry === null || typeof entry !== "object")
      throw new Error("Missing ordinary peer head");
    stored.entries[index] = { ...entry, page: replacement };
  } else if (
    stored.schemaVersion === "safu.safe-activity.v3" &&
    "pages" in stored &&
    Array.isArray(stored.pages)
  ) {
    const index = stored.pages.findIndex(predicates.ordinaryPending);
    if (index < 0) throw new Error("Missing legacy peer head");
    stored.pages[index] = replacement;
  } else throw new Error("Unexpected peer snapshot version");
  localStorage.setItem(key, JSON.stringify(stored));
}
const discoveryCampaign = process.env.SAFU_VISIBLE_HISTORY_DISCOVERY;
assert.ok(discoveryCampaign === undefined || discoveryCampaign === "1");
const queueWindowCampaign = process.env.SAFU_VISIBLE_QUEUE_WINDOW_REFRESH;
assert.ok(queueWindowCampaign === undefined || queueWindowCampaign === "1");
const queueCatchUpCampaign = process.env.SAFU_VISIBLE_QUEUE_WINDOW_CATCH_UP;
assert.ok(queueCatchUpCampaign === undefined || queueCatchUpCampaign === "1");
const importReconnectCampaign = process.env.SAFU_VISIBLE_IMPORT_RECONNECT;
assert.ok(importReconnectCampaign === undefined || importReconnectCampaign === "1");
const automaticReconnectCampaign = process.env.SAFU_VISIBLE_AUTOMATIC_RECONNECT;
assert.ok(automaticReconnectCampaign === undefined || automaticReconnectCampaign === "1");
assert.ok(
  [
    discoveryCampaign,
    queueWindowCampaign,
    queueCatchUpCampaign,
    importReconnectCampaign,
    automaticReconnectCampaign,
  ].filter((value) => value === "1").length <= 1,
  "Select one finite campaign",
);
async function runHistoryDiscovery(browser: Browser, engine: string) {
  await (["burst", "deadline", "quota"] as const).reduce<Promise<void>>(async (previous, mode) => {
    await previous;
    const context = await browser.newContext({
      viewport: { width: 390, height: 900 },
      colorScheme: "dark",
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(10000);
    const ledger: { method: string; path: string }[] = [];
    const errors: string[] = [],
      external: string[] = [];
    let wallets = 0;
    let held: Route | undefined;
    const at = Date.now();
    const observedAt = new Date(at).toISOString();
    const oldAt = new Date(at - 900000).toISOString();
    const old = (nonces: number[], offset: number, more: boolean, retrieval = oldAt) =>
      safeImportPageSchema.parse({
        ...history,
        offset,
        retrievedAt: retrieval,
        hasMore: more,
        nextOffset: more ? offset + 2 : null,
        examined: nonces.length,
        rows: nonces.map((nonce) => ({
          ...row,
          proposal: createProposal({
            ...scope,
            transaction: { ...proposal.transaction, nonce: String(nonce) },
          }),
          source: {
            ...row.source,
            isExecuted: true,
            executionDate: new Date(at - 1000000 + nonce).toISOString(),
          },
        })),
      });
    const oldHead = old([6, 5], 0, true);
    const oldTail = old([4, 3], 2, false);
    const pending = safeImportPageSchema.parse({
      ...old([9, 8], 0, false),
      kind: "pending",
      rows: [9, 8].map((nonce) => ({
        ...row,
        proposal: createProposal({
          ...scope,
          transaction: { ...proposal.transaction, nonce: String(nonce) },
        }),
      })),
    });
    const head = old([9, 8], 0, true, observedAt);
    const tail = old([7, 6], 2, true, observedAt);
    const unknown = tail.rows[0];
    assert.ok(unknown);
    const seed = {
      schemaVersion: "safu.safe-activity.v3",
      generation: "legacy",
      scopes: [],
      pages: [pending, oldHead, oldTail],
    };
    assert.ok(
      seed.pages.every((snapshot) =>
        snapshot.rows.every((record) => record.proposal.safeTxHash !== unknown.proposal.safeTxHash),
      ),
      "The seventh transaction was genuinely unknown before this cycle",
    );
    const refreshedPending = safeImportPageSchema.parse({
      ...pageZero(true),
      retrievedAt: observedAt,
      nonceFloor: "10",
      rows: [],
      examined: 0,
    });
    const handle = {
      jobId: "cc".repeat(32),
      capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(at + 600000).toISOString(),
    };
    const historyHandle = {
      ...handle,
      jobId: "dd".repeat(32),
      capability: "b0dd0792-fd54-4215-bd1f-a3955725883c",
    };
    const incomingHandle = {
      ...handle,
      jobId: "ee".repeat(32),
      capability: "c0dd0792-fd54-4215-bd1f-a3955725883c",
    };
    const active = new Set<string>();
    let incomingDeleteDone: (() => void) | undefined;
    const incomingDeleted = new Promise<void>((done) => {
      incomingDeleteDone = done;
    });
    const waitForIncomingCleanup = async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          incomingDeleted,
          new Promise<never>((_, reject) => {
            deadline = setTimeout(
              () =>
                reject(
                  new Error(
                    `Incoming DELETE 204 did not settle: ${JSON.stringify({ ledger, active: [...active] })}`,
                  ),
                ),
              10000,
            );
          }),
        ]);
      } finally {
        if (deadline !== undefined) clearTimeout(deadline);
      }
      assert.equal(
        active.size,
        0,
        `Live capabilities remain: ${JSON.stringify({ ledger, active: [...active] })}`,
      );
    };
    const state = {
      ...scope,
      blockNumber: "10",
      nonce: "10",
      version: "1.5.0",
      owners: [owner],
      threshold: 1,
    };
    try {
      tab.on("pageerror", (failure) => errors.push(failure.message));
      tab.on("request", (request) => {
        if (new URL(request.url()).origin !== origin) external.push(request.url());
      });
      await context.exposeFunction("discoveryWallet", () => {
        wallets++;
        throw new Error("No wallet");
      });
      await context.addInitScript(
        ({ key, initial, account, fixtureOrigin }) => {
          if (location.origin !== fixtureOrigin) return;
          if (!localStorage.getItem(key)) {
            localStorage.setItem(key, JSON.stringify(initial));
            localStorage.setItem(
              "safu.saved-safes.v1",
              JSON.stringify({
                schemaVersion: "safu.saved-safes.v1",
                safes: [{ ...account, name: "Treasury" }],
              }),
            );
          }
          Reflect.set(window, "ethereum", {
            async request() {
              const reject = Reflect.get(window, "discoveryWallet");
              if (typeof reject !== "function") throw new Error("Missing refusal");
              return reject();
            },
          });
        },
        { key: activityKey, initial: seed, account: scope, fixtureOrigin: origin },
      );
      await context.route("**/api/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        ledger.push({ method: request.method(), path: url.pathname + url.search });
        assert.ok(
          ledger.length <= (mode === "deadline" ? 12 : 15),
          `${engine}/${mode}: ${JSON.stringify(ledger)}`,
        );
        if (url.pathname === "/api/chains") {
          assert.equal(request.method(), "GET");
          assert.equal(url.search, "");
          return route.fulfill({
            headers: { "X-Safu-Background-Imports": "1" },
            json: {
              chains: [
                {
                  chainId: 1,
                  name: "Fixture",
                  nativeCurrencySymbol: "ETH",
                  nativeCurrencyDecimals: 18,
                },
              ],
            },
          });
        }
        if (["/api/safe", "/api/balance", "/api/token-discovery"].includes(url.pathname)) {
          assert.equal(request.method(), "GET");
          assert.deepEqual(Object.fromEntries(url.searchParams), {
            chainId: "1",
            ...(url.pathname === "/api/token-discovery"
              ? { safe: scope.safe }
              : { address: scope.safe }),
          });
          if (url.pathname === "/api/safe") return route.fulfill({ json: state });
          if (url.pathname === "/api/balance")
            return route.fulfill({ json: { ...scope, blockNumber: "10", balance: "100" } });
          return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
        }
        if (url.pathname === "/api/import-jobs") {
          assert.equal(request.method(), "POST");
          assert.equal(url.search, "");
          const body: unknown = request.postDataJSON();
          assert.ok(body && typeof body === "object" && "purpose" in body);
          const selected =
            body.purpose === "visible-pending-refresh"
              ? handle
              : body.purpose === "visible-history-discovery"
                ? historyHandle
                : incomingHandle;
          assert.deepEqual(body, {
            ...scope,
            purpose:
              selected === handle
                ? "visible-pending-refresh"
                : selected === historyHandle
                  ? "visible-history-discovery"
                  : "visible-incoming-transfers",
            ...(selected === handle
              ? { nonceFloor: "10" }
              : selected === historyHandle
                ? { historyAnchors: oldHead.rows.map((record) => record.proposal.safeTxHash) }
                : {}),
          });
          assert.equal(active.has(selected.jobId), false);
          active.add(selected.jobId);
          return route.fulfill({ status: 201, json: selected });
        }
        const id = url.pathname.split("/")[3];
        assert.ok(
          id && active.has(id),
          `Only a live fixture capability may be used: ${url.pathname}`,
        );
        const selectedHandle = [handle, historyHandle, incomingHandle].find(
          (candidate) => candidate.jobId === id,
        );
        assert.ok(selectedHandle);
        assert.equal(request.headers().authorization, `Bearer ${selectedHandle.capability}`);
        if (request.method() === "DELETE") {
          assert.equal(url.pathname, `/api/import-jobs/${id}`);
          assert.equal(url.search, "");
          active.delete(id);
          await route.fulfill({ status: 204 });
          if (id === incomingHandle.jobId) incomingDeleteDone?.();
          return;
        }
        assert.equal(request.method(), "GET");
        if (id === incomingHandle.jobId) {
          assert.ok(mode === "burst" || mode === "quota");
          assert.equal(url.pathname + url.search, `/api/import-jobs/${id}/transfers`);
          return route.fulfill({
            json: {
              schemaVersion: "safu.import-job.v1",
              scope,
              expiresAt: handle.expiresAt,
              state: "complete",
              page: safeTransferActivityPageSchema.parse({
                schemaVersion: "safu.safe-transfer-activity.v1",
                ...scope,
                source: "safe-transaction-service",
                retrievedAt: observedAt,
                status: "unavailable",
                coverage: "newest-source-page",
                sourceCount: null,
                rows: [],
                examined: 0,
                rejected: 0,
                unsupported: 0,
                duplicates: 0,
                conflicts: 0,
                hasMore: false,
                partial: true,
              }),
            },
          });
        }
        const kind = id === handle.jobId ? "pending" : "history";
        assert.equal(url.pathname, `/api/import-jobs/${id}/pages`);
        const offset = url.searchParams.get("offset");
        assert.deepEqual(Object.fromEntries(url.searchParams), { kind, offset });
        assert.ok(offset === "0" || (kind === "history" && offset === "2"));
        if (kind === "history" && offset === "2") {
          assert.equal(held, undefined);
          held = route;
          return;
        }
        return route.fulfill({
          json: {
            schemaVersion: "safu.import-job.v1",
            scope,
            expiresAt: handle.expiresAt,
            state: kind === "pending" ? "complete" : "running",
            page: kind === "pending" ? refreshedPending : head,
          },
        });
      });
      await tab.goto(origin + base);
      await tab.getByTestId("safe-context").waitFor();
      await new Promise<void>((resolveHeld, reject) => {
        const finishAt = Date.now() + 10000;
        const check = () => {
          if (held) resolveHeld();
          else if (Date.now() >= finishAt) reject(new Error("History continuation did not enter"));
          else setTimeout(check, 20);
        };
        check();
      });
      assert.ok(held);
      // Overview's optional display read has a real quiet period. Observe its
      // result before History navigation can legitimately cancel that read.
      await tab.getByTestId("token-discovery-error").waitFor();
      assert.equal(
        ledger.filter((entry) => entry.path.startsWith("/api/token-discovery?")).length,
        1,
        "The planned Overview token discovery settled exactly once",
      );
      const before = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
      assert.ok(before);
      const prior = loadSafeActivity({
        getItem: (key) => (key === activityKey ? before : null),
        setItem() {
          throw new Error("Read only");
        },
      });
      assert.equal(prior.warning, undefined);
      const checkpoint = prior.scopes?.[0]?.historyDiscovery?.checkpoint;
      assert.deepEqual(
        checkpoint?.hashes,
        oldHead.rows.map((record) => record.proposal.safeTxHash),
      );
      assert.ok(
        prior.accounts.every((account) =>
          account.entries.every(({ page: snapshot }) =>
            snapshot.rows.every(
              (record) => record.proposal.safeTxHash !== unknown.proposal.safeTxHash,
            ),
          ),
        ),
      );
      assert.ok(
        (await tab.locator(`[data-proposal-hash="${unknown.proposal.safeTxHash}"]`).count()) === 0,
      );
      const presentation: { width: number; requests: number }[] = [];
      const capture = async () => {
        const terminalReads = ledger.length;
        await [390, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
          await previousWidth;
          await tab.setViewportSize({ width, height: 900 });
          await settle(tab);
          assert.equal(
            await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
            false,
          );
          if (mode === "deadline") {
            const [downloadBox, discardBox] = await Promise.all([
              tab.getByTestId("download-activity-recovery").boundingBox(),
              tab.getByTestId("discard-activity-recovery").boundingBox(),
            ]);
            assert.ok(downloadBox && discardBox, "Both recovery actions are visible");
            for (const box of [downloadBox, discardBox]) {
              assert.ok(box.width >= 44 && box.height >= 44, "Recovery targets are at least 44px");
              assert.ok(box.x >= 0 && box.x + box.width <= width, "Recovery actions fit the view");
            }
            assert.ok(
              discardBox.x >= downloadBox.x + downloadBox.width + 8 ||
                discardBox.y >= downloadBox.y + downloadBox.height + 8,
              "Recovery actions remain separated when they wrap",
            );
          }
          if (screenshots)
            await tab.screenshot({
              path: resolve(screenshots, `history-discovery-${engine}-${mode}-${width}.png`),
              fullPage: true,
            });
          assert.equal(ledger.length, terminalReads);
          assert.equal(wallets, 0);
          assert.equal(await tab.getByTestId("transaction-review").count(), 0);
          presentation.push({ width, requests: ledger.length });
        }, Promise.resolve());
      };
      if (mode === "deadline") {
        await tab
          .getByTestId("activity-recovery")
          .getByText("History refresh timed out.", { exact: false })
          .waitFor({ timeout: 35000 });
        assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), before);
        assert.equal(active.size, 0, "Expired source work deletes both ephemeral capabilities");
        assert.equal(await tab.getByTestId("transaction-review").count(), 0);
        const note = await tab.getByTestId("activity-recovery").innerText();
        assert.ok(note.includes("download only; it cannot be opened or saved"));
        await capture();
        const pendingDownload = tab.waitForEvent("download");
        await tab.getByTestId("download-activity-recovery").click();
        const download = await pendingDownload;
        const path = await download.path();
        assert.ok(path);
        const bytes = await readFile(path);
        assert.ok(bytes.byteLength <= 2 * 1024 * 1024);
        assert.deepEqual(safeImportPageSchema.parse(JSON.parse(bytes.toString("utf8"))), head);
        assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), before);
        assert.equal(ledger.length, 12);
        await held.abort();
        held = undefined;
      } else {
        if (mode === "quota")
          await tab.evaluate((key) => {
            const write = Storage.prototype.setItem;
            const quota = {
              setItem(this: Storage, name: string, value: string) {
                if (name === key)
                  throw new DOMException("Controlled History window quota", "QuotaExceededError");
                return write.call(this, name, value);
              },
            };
            Storage.prototype.setItem = quota.setItem;
          }, activityKey);
        await held.fulfill({
          json: {
            schemaVersion: "safu.import-job.v1",
            scope,
            expiresAt: handle.expiresAt,
            state: "complete",
            discovery: "checkpoint_overlap",
            page: tail,
          },
        });
        held = undefined;
        if (mode === "quota") {
          await tab.getByTestId("activity-recovery").waitFor();
          assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), before);
          assert.equal(ledger.length, 12);
          await tab.getByTestId("account-transactions-nav").click();
          await tab.getByTestId("activity-tab-history").click();
          const snapshot = tab.getByRole("button", {
            name: "Download source snapshot",
            exact: true,
          });
          await snapshot.waitFor();
          await tab.evaluate(() => {
            const original = URL.createObjectURL;
            Reflect.set(window, "__restoreDiscoveryDownload", {
              restore() {
                URL.createObjectURL = original;
              },
            });
            const fault = {
              create(): string {
                throw new Error("Controlled download preparation failure");
              },
            };
            URL.createObjectURL = fault.create;
          });
          await snapshot.click();
          await tab
            .getByText("Could not start the source snapshot download. Please try again.", {
              exact: true,
            })
            .waitFor();
          assert.equal(
            await tab.getByTestId("activity-recovery").count(),
            1,
            "Failed download preparation never acknowledges the protected set",
          );
          assert.equal(ledger.length, 12, "Failed export cannot release incoming/source work");
          assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), before);
          await tab.evaluate(() => {
            const control: unknown = Reflect.get(window, "__restoreDiscoveryDownload");
            if (
              !control ||
              typeof control !== "object" ||
              !("restore" in control) ||
              typeof control.restore !== "function"
            )
              throw new Error("Missing download fault cleanup");
            control.restore();
            Reflect.deleteProperty(window, "__restoreDiscoveryDownload");
          });
          const pendingDownload = tab.waitForEvent("download");
          await snapshot.click();
          const download = await pendingDownload;
          const path = await download.path();
          assert.ok(path);
          const bytes = await readFile(path);
          assert.ok(bytes.byteLength <= 2 * 1024 * 1024);
          const packet: unknown = JSON.parse(bytes.toString("utf8"));
          assert.ok(Array.isArray(packet));
          assert.deepEqual(
            packet.map((entry: unknown) => safeImportPageSchema.parse(entry)),
            [head, tail],
          );
          await tab.getByTestId("activity-recovery").waitFor({ state: "detached" });
          await tab
            .getByText(
              "The incoming-transfer source is unavailable. Existing History is unchanged.",
              { exact: true },
            )
            .first()
            .waitFor();
          await waitForIncomingCleanup();
          assert.equal(
            ledger.length,
            15,
            "Only the independently resumed incoming capture adds three HTTP requests",
          );
          assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), before);
          const stillRetained = loadSafeActivity({
            getItem: (key) => (key === activityKey ? before : null),
            setItem() {
              throw new Error("Read only");
            },
          });
          assert.deepEqual(stillRetained.scopes?.[0]?.historyDiscovery?.checkpoint, checkpoint);
          assert.ok(
            stillRetained.accounts.every((account) =>
              account.entries.every(
                ({ page: retained }) =>
                  retained.retrievedAt !== observedAt || retained.kind !== "history",
              ),
            ),
          );
          await capture();
        } else {
          await waitForStoredPage(tab, tail);
          const raw = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
          assert.ok(raw);
          const accepted = loadSafeActivity({
            getItem: (key) => (key === activityKey ? raw : null),
            setItem() {
              throw new Error("Read only");
            },
          });
          assert.deepEqual(accepted.scopes?.[0]?.historyDiscovery, {
            checkpoint: {
              hashes: head.rows.map((record) => record.proposal.safeTxHash),
              observation: { kind: "history", offset: 0, retrievedAt: observedAt },
            },
          });
          const entries = accepted.accounts[0]?.entries;
          assert.ok(entries);
          assert.ok(
            entries.some(
              (entry) =>
                entry.role === "retained-history" &&
                JSON.stringify(entry.page) === JSON.stringify(tail),
            ),
          );
          for (const original of [pending, oldHead, oldTail])
            assert.ok(
              entries.some(
                (entry) =>
                  entry.role === "ordinary" &&
                  JSON.stringify(entry.page) === JSON.stringify(original),
              ),
            );
          await tab.getByTestId("account-transactions-nav").click();
          await tab.getByTestId("activity-tab-history").click();
          const section = tab.getByTestId("safe-activity-history");
          await section.locator(`[data-proposal-hash="${unknown.proposal.safeTxHash}"]`).waitFor();
          await tab
            .getByText(
              "The incoming-transfer source is unavailable. Existing History is unchanged.",
              { exact: true },
            )
            .first()
            .waitFor();
          await waitForIncomingCleanup();
          assert.equal(ledger.length, 15);
          const snapshots = entries.filter((entry) => entry.page.kind === "history");
          assert.equal(await section.getByTestId("safe-activity-row").count(), 7);
          assert.equal(await tab.getByTestId("history-discovery-gap").count(), 0);
          assert.equal(await section.getByTestId("open-imported-proposal").count(), 0);
          await capture();
          await tab.getByTestId("toggle-history-filter").click();
          await tab.getByRole("searchbox", { name: "Search observed History" }).fill("#7");
          await tab.getByRole("searchbox", { name: "Search observed History" }).press("Enter");
          await tab.waitForFunction(
            () =>
              document
                .querySelector('[data-testid="safe-activity-history"]')
                ?.querySelectorAll('[data-testid="safe-activity-row"]').length === 1,
          );
          const pendingExport = tab.waitForEvent("download");
          await tab.getByTestId("download-observed-history").click();
          const exported = await pendingExport;
          const path = await exported.path();
          assert.ok(path);
          const text = await readFile(path, "utf8");
          assert.ok(Buffer.byteLength(text) <= 8 * 1024 * 1024);
          const packet = observedHistoryExportSchema.parse(JSON.parse(text));
          assert.equal(packet.completeAccountHistory, false);
          assert.equal(packet.records.length, 1);
          const seventh = packet.records[0];
          assert.ok(seventh?.kind === "multisig");
          assert.deepEqual(seventh.proposal, unknown.proposal);
          assert.deepEqual(seventh.source, unknown.source);
          assert.deepEqual(seventh.sourcePage, {
            role: "retained-history",
            offset: 2,
            retrievedAt: observedAt,
          });
          assert.equal(packet.coverage.multisig.length, snapshots.length);
          const selectedRow = section.locator(
            `[data-proposal-hash="${unknown.proposal.safeTxHash}"]`,
          );
          const reported = selectedRow.locator(".safe-activity-reported-status");
          assert.equal(await reported.innerText(), "Reported execution");
          assert.equal(
            await reported.getAttribute("title"),
            "Source-reported outcome; not a checked receipt.",
          );
          await selectedRow.locator("a.safe-activity-nonce").click();
          await tab.waitForURL(
            (url) => url.pathname === `${base}/transactions/${unknown.proposal.safeTxHash}`,
          );
          assert.equal(
            await tab.getByTestId("safe-activity-row").count(),
            1,
            "A canonical hash detail has exactly one History surface",
          );
          await tab.getByText("Source-reported · unverified", { exact: true }).waitFor();
          assert.equal(await tab.getByTestId("open-imported-proposal").count(), 0);
          assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), raw);
        }
      }
      assert.equal(ledger.length, mode === "deadline" ? 12 : 15);
      assert.equal(active.size, 0);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      const expected = [
        "GET /api/chains",
        `GET /api/safe?chainId=1&address=${scope.safe}`,
        `GET /api/balance?chainId=1&address=${scope.safe}`,
        `GET /api/token-discovery?chainId=1&safe=${scope.safe}`,
        `GET /api/safe?chainId=1&address=${scope.safe}`,
        ...[handle, historyHandle, ...(mode !== "deadline" ? [incomingHandle] : [])].flatMap(
          (selected) => [
            "POST /api/import-jobs",
            `GET /api/import-jobs/${selected.jobId}/${selected === incomingHandle ? "transfers" : `pages?kind=${selected === handle ? "pending" : "history"}&offset=0`}`,
            `DELETE /api/import-jobs/${selected.jobId}`,
          ],
        ),
        `GET /api/import-jobs/${historyHandle.jobId}/pages?kind=history&offset=2`,
      ];
      assert.deepEqual(ledger.map((item) => `${item.method} ${item.path}`).sort(), expected.sort());
      reports.push({
        engine,
        mode: `history-discovery-${mode}`,
        ledger,
        unknownHash: unknown.proposal.safeTxHash,
        checkpoint,
        presentation,
        wallets,
        deadlineMs: mode === "deadline" ? 30000 : undefined,
      });
    } catch (failure) {
      console.error(
        JSON.stringify({
          phase: "history-discovery-failure",
          engine,
          mode,
          ledger,
          active: [...active],
          held: held !== undefined,
          wallets,
          errors,
          external,
        }),
      );
      throw failure;
    } finally {
      if (held) await held.abort().catch(() => undefined);
      await context.close();
    }
  }, Promise.resolve());
}

async function runLoadedQueueWindow(browser: Browser, engine: string, catchUp = false) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 900 },
    colorScheme: "dark",
  });
  await context.clock.install({ time: now });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10000);
  const ledger: { method: string; path: string }[] = [];
  const errors: string[] = [],
    external: string[] = [];
  let wallets = 0;
  const refreshedAt = new Date(now + 60001).toISOString();
  const requestCap = catchUp ? 30 : 12;
  let refreshCycle = 1;
  const pending = (nonces: number[], offset: number, retrieval: string, filtered = false) =>
    safeImportPageSchema.parse({
      ...pageZero(true),
      offset,
      retrievedAt: retrieval,
      ...(filtered ? { nonceFloor: "9" } : {}),
      hasMore: nonces.length === SAFE_IMPORT_LIMITS.pageSize,
      nextOffset:
        nonces.length === SAFE_IMPORT_LIMITS.pageSize && offset < SAFE_IMPORT_LIMITS.maxOffset
          ? offset + SAFE_IMPORT_LIMITS.pageSize
          : null,
      examined: nonces.length,
      rows: nonces.map((nonce) => ({
        ...row,
        proposal: createProposal({
          ...scope,
          transaction: { ...proposal.transaction, nonce: String(nonce) },
        }),
      })),
    });
  const initialHead = pending([9, 10], 0, new Date(now).toISOString());
  const initialTail = safeImportPageSchema.parse({
    ...pending([12, 13], 2, initialHead.retrievedAt),
    hasMore: false,
    nextOffset: null,
  });
  const initialHistory = safeImportPageSchema.parse({
    ...history,
    retrievedAt: initialHead.retrievedAt,
  });
  const head = pending([9, 10], 0, refreshedAt, true);
  const candidate = { owner, signature: `0x${"01".repeat(64)}1b` };
  const tail = safeImportPageSchema.parse({
    ...pending([11, 12], 2, refreshedAt, true),
    rows: pending([11, 12], 2, refreshedAt, true).rows.map((record) =>
      record.proposal.transaction.nonce === "12"
        ? { ...record, approvalCandidates: [candidate], examinedApprovals: 1 }
        : record,
    ),
  });
  const freshHistory = safeImportPageSchema.parse({ ...initialHistory, retrievedAt: refreshedAt });
  const unknown = tail.rows.find((record) => record.proposal.transaction.nonce === "11");
  const updated = tail.rows.find((record) => record.proposal.transaction.nonce === "12");
  assert.ok(unknown && updated);
  const seed = {
    schemaVersion: "safu.safe-activity.v3",
    generation: "legacy",
    scopes: [],
    pages: [initialHead, initialTail, initialHistory],
  };
  assert.ok(
    seed.pages.every((snapshot) =>
      snapshot.rows.every((record) => record.proposal.safeTxHash !== unknown.proposal.safeTxHash),
    ),
  );
  const original = JSON.stringify(seed.pages);
  const handles = [
    {
      jobId: "fa".repeat(32),
      capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    },
    {
      jobId: "fb".repeat(32),
      capability: "b0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    },
  ];
  const laterHandles = [
    {
      jobId: "fc".repeat(32),
      capability: "c0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    },
    {
      jobId: "fd".repeat(32),
      capability: "d0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    },
    {
      jobId: "fe".repeat(32),
      capability: "e0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    },
    {
      jobId: "ff".repeat(32),
      capability: "f0dd0792-fd54-4215-bd1f-a3955725883c",
      scope,
      expiresAt: new Date(now + 600000).toISOString(),
    },
  ];
  const allHandles = catchUp ? [...handles, ...laterHandles] : handles;
  const requestedLimits: number[] = [];
  const candidate13 = { owner, signature: `0x${"02".repeat(64)}1b` };
  const pagesForCycle = (cycle: number): SafeImportPage[] => {
    if (cycle === 1) return [head, tail];
    const retrieval = new Date(now + 60001 * cycle).toISOString();
    return [
      safeImportPageSchema.parse({ ...head, retrievedAt: retrieval }),
      safeImportPageSchema.parse({ ...tail, retrievedAt: retrieval }),
      safeImportPageSchema.parse({
        ...pending([13], 4, retrieval, true),
        hasMore: false,
        nextOffset: null,
        rows: pending([13], 4, retrieval, true).rows.map((record) => ({
          ...record,
          approvalCandidates: [candidate13],
          examinedApprovals: 1,
        })),
      }),
    ];
  };
  const active = new Set<string>();
  const state = {
    ...scope,
    version: "1.5.0",
    blockNumber: "10",
    nonce: "9",
    owners: [owner],
    threshold: 1,
  };
  const assertNoImportFailure = async () => {
    assert.equal(await tab.getByTestId("continue-activity-import").count(), 0);
    assert.equal(
      await tab
        .getByTestId("activity-import-progress")
        .filter({ hasText: "Transaction pages could not be imported." })
        .count(),
      0,
      "This refresh-only profile must not enter an unsuccessful ordinary import",
    );
  };
  try {
    tab.on("pageerror", (failure) => errors.push(failure.message));
    tab.on("request", (request) => {
      if (new URL(request.url()).origin !== origin) external.push(request.url());
    });
    await context.exposeFunction("queueWindowWallet", () => {
      wallets++;
      throw new Error("No wallet");
    });
    await context.addInitScript(
      ({ key, initial, account, fixtureOrigin }) => {
        if (location.origin !== fixtureOrigin) return;
        if (!localStorage.getItem(key)) {
          localStorage.setItem(key, JSON.stringify(initial));
          localStorage.setItem(
            "safu.saved-safes.v1",
            JSON.stringify({
              schemaVersion: "safu.saved-safes.v1",
              safes: [{ ...account, name: "Treasury" }],
            }),
          );
        }
        Reflect.set(window, "ethereum", {
          async request() {
            const reject = Reflect.get(window, "queueWindowWallet");
            if (typeof reject !== "function") throw new Error("Missing wallet refusal");
            return reject();
          },
        });
      },
      { key: activityKey, initial: seed, account: scope, fixtureOrigin: origin },
    );
    await context.route("**/api/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      ledger.push({ method: request.method(), path: url.pathname + url.search });
      assert.ok(
        ledger.length <= requestCap,
        `${engine}/${catchUp ? "queue-window-catch-up" : "loaded-queue-window"}: ${JSON.stringify(ledger)}`,
      );
      if (url.pathname === "/api/chains") {
        assert.equal(request.method(), "GET");
        assert.equal(url.search, "");
        return route.fulfill({
          headers: { "X-Safu-Background-Imports": "1" },
          json: {
            chains: [
              {
                chainId: 1,
                name: "Fixture",
                nativeCurrencySymbol: "ETH",
                nativeCurrencyDecimals: 18,
              },
            ],
          },
        });
      }
      if (["/api/safe", "/api/balance", "/api/token-discovery"].includes(url.pathname)) {
        assert.equal(request.method(), "GET");
        assert.deepEqual(Object.fromEntries(url.searchParams), {
          chainId: "1",
          ...(url.pathname === "/api/token-discovery"
            ? { safe: scope.safe }
            : { address: scope.safe }),
        });
        if (url.pathname === "/api/safe") return route.fulfill({ json: state });
        if (url.pathname === "/api/balance")
          return route.fulfill({ json: { ...scope, blockNumber: "10", balance: "100" } });
        return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
      }
      if (url.pathname === "/api/import-jobs") {
        assert.equal(request.method(), "POST");
        assert.equal(url.search, "");
        const body: unknown = request.postDataJSON();
        assert.ok(body && typeof body === "object" && "purpose" in body);
        const pendingJob = body.purpose === "visible-pending-refresh";
        const selected = allHandles[(refreshCycle - 1) * 2 + (pendingJob ? 0 : 1)];
        const pageLimit = refreshCycle === 1 ? 2 : 3;
        assert.ok(selected);
        assert.deepEqual(body, {
          ...scope,
          purpose: pendingJob ? "visible-pending-refresh" : "visible-history-discovery",
          ...(pendingJob
            ? { nonceFloor: "9", pendingPageLimit: pageLimit }
            : { historyAnchors: [] }),
        });
        if (pendingJob) requestedLimits.push(pageLimit);
        assert.equal(active.has(selected.jobId), false);
        active.add(selected.jobId);
        return route.fulfill({ status: 201, json: selected });
      }
      const selected = allHandles.find((handle) =>
        url.pathname.startsWith(`/api/import-jobs/${handle.jobId}`),
      );
      assert.ok(
        selected && active.has(selected.jobId),
        "Only the current same-job capability may be used",
      );
      assert.equal(request.headers().authorization, `Bearer ${selected.capability}`);
      if (request.method() === "DELETE") {
        assert.equal(url.pathname, `/api/import-jobs/${selected.jobId}`);
        assert.equal(url.search, "");
        active.delete(selected.jobId);
        return route.fulfill({ status: 204 });
      }
      assert.equal(request.method(), "GET");
      assert.equal(url.pathname, `/api/import-jobs/${selected.jobId}/pages`);
      const kind = allHandles.indexOf(selected) % 2 === 0 ? "pending" : "history";
      const offset = url.searchParams.get("offset");
      assert.deepEqual(Object.fromEntries(url.searchParams), { kind, offset });
      assert.ok(
        offset === "0" ||
          (kind === "pending" && (offset === "2" || (refreshCycle > 1 && offset === "4"))),
      );
      const windowPages = pagesForCycle(refreshCycle);
      const captured =
        kind === "history"
          ? safeImportPageSchema.parse({
              ...freshHistory,
              retrievedAt: new Date(now + 60001 * refreshCycle).toISOString(),
            })
          : windowPages.find((snapshot) => snapshot.offset === Number(offset));
      assert.ok(captured);
      return route.fulfill({
        json: {
          schemaVersion: "safu.import-job.v1",
          scope,
          state: "complete",
          expiresAt: selected.expiresAt,
          ...(kind === "pending"
            ? { pendingPageLimit: refreshCycle === 1 ? 2 : 3 }
            : { discovery: "source_end" }),
          page: captured,
        },
      });
    });
    await tab.goto(origin + base);
    await tab.getByTestId("safe-context").waitFor();
    await tab.getByTestId("token-discovery-error").waitFor();
    await settle(tab);
    assert.equal(ledger.length, 4, "Fresh Overview boots without starting source jobs");
    const seedRaw = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    assert.ok(seedRaw);
    assert.deepEqual(JSON.parse(seedRaw), seed);
    await tab.getByTestId("account-transactions-nav").click();
    const section = tab.getByTestId("safe-activity-pending");
    await section.getByTestId("safe-activity-row").first().waitFor();
    assert.equal(await section.getByTestId("safe-activity-row").count(), 4);
    assert.equal(
      await section.locator(`[data-proposal-hash="${unknown.proposal.safeTxHash}"]`).count(),
      0,
    );
    assert.equal(ledger.length, 4, "Navigating to a still-fresh loaded Queue adds no reads");
    await assertNoImportFailure();
    const firstDeletes = catchUp
      ? handles.map((handle) =>
          tab.waitForResponse(
            (response) =>
              response.request().method() === "DELETE" &&
              new URL(response.url()).pathname === `/api/import-jobs/${handle.jobId}` &&
              response.status() === 204,
          ),
        )
      : [];
    await context.clock.fastForward(60001);
    await waitForStoredPage(tab, tail);
    await waitForStoredPage(tab, freshHistory);
    if (catchUp) await Promise.all(firstDeletes);
    await tab.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="safe-activity-pending"]')
          ?.querySelectorAll('[data-testid="safe-activity-row"]').length === 5,
    );
    await settle(tab);
    const raw = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    assert.ok(raw);
    const stored = loadSafeActivity({
      getItem: (key) => (key === activityKey ? raw : null),
      setItem() {
        throw new Error("Read only");
      },
    });
    assert.equal(stored.warning, undefined);
    assert.equal(JSON.parse(raw).schemaVersion, "safu.safe-activity.v7");
    const entries = stored.accounts[0]?.entries;
    assert.ok(entries);
    assert.deepEqual(
      entries
        .filter(({ role }) => role === "latest-pending-window")
        .map(({ page: snapshot }) => snapshot),
      [head, tail],
    );
    for (const originalPage of seed.pages)
      assert.ok(
        entries.some(
          ({ role, page: snapshot }) =>
            role === "ordinary" && JSON.stringify(snapshot) === JSON.stringify(originalPage),
        ),
      );
    const current = section.locator(`[data-proposal-hash="${updated.proposal.safeTxHash}"]`);
    await current.waitFor();
    assert.equal(
      await current.locator(".safe-activity-candidates").getAttribute("aria-label"),
      "1 approval candidate, imported and not verified until Review",
    );
    assert.equal(
      await section.locator(`[data-proposal-hash="${unknown.proposal.safeTxHash}"]`).count(),
      1,
    );
    const displaced = initialTail.rows.find((record) => record.proposal.transaction.nonce === "13");
    assert.ok(displaced);
    assert.equal(
      await section.locator(`[data-proposal-hash="${displaced.proposal.safeTxHash}"]`).count(),
      1,
      "A bounded loaded_range cannot imply disappearance beyond its prefix",
    );
    const storedUpdate = entries
      .flatMap(({ role, page: snapshot }) =>
        role === "latest-pending-window" ? snapshot.rows : [],
      )
      .find((record) => record.proposal.safeTxHash === updated.proposal.safeTxHash);
    assert.deepEqual(storedUpdate, updated);
    assert.deepEqual(storedUpdate?.approvalCandidates, [candidate]);
    assert.deepEqual(
      head.rows,
      initialHead.rows,
      "An unchanged head does not stop same-job tail work",
    );
    assert.equal(tail.hasMore, true);
    assert.equal(tail.nextOffset, 4);
    assert.equal(active.size, 0);
    assert.equal(ledger.length, 12);
    await assertNoImportFailure();
    await current.getByTestId("toggle-activity-summary").click();
    await current.getByText("Source-reported · unverified", { exact: true }).waitFor();
    await current.getByRole("button", { name: "Review" }).waitFor();
    const imported = current.locator("details.transaction-candidate-details");
    assert.ok((await imported.locator(":scope > summary").innerText()).includes("1 unverified"));
    await imported.locator(":scope > summary").click();
    await imported
      .getByText("Imported signature candidates. Verification happens in Review.", { exact: true })
      .waitFor();
    const reportedOwner = imported.getByTestId("activity-approval");
    assert.equal(await reportedOwner.count(), 1);
    const reportedOwnerSummary = reportedOwner.locator(":scope > summary");
    await reportedOwnerSummary.focus();
    await reportedOwnerSummary.press("Enter");
    assert.equal(await reportedOwner.getAttribute("open"), "");
    const reportedOwnerCodes = reportedOwner.locator(":scope > code");
    assert.equal(await reportedOwnerCodes.count(), 2);
    assert.equal(await reportedOwnerCodes.nth(0).isVisible(), true);
    assert.equal(await reportedOwnerCodes.nth(1).isVisible(), true);
    assert.deepEqual(await reportedOwnerCodes.allTextContents(), [
      candidate.owner,
      candidate.signature,
    ]);
    await reportedOwnerSummary.press("Enter");
    assert.equal(await reportedOwner.getAttribute("open"), null);
    await imported.locator(":scope > summary").click();
    await current.getByTestId("toggle-activity-summary").click();
    await tab.getByTestId("toggle-activity-source").click();
    await tab.locator(".safe-activity-import-records > summary").click();
    const sourceRecords = tab.getByTestId("safe-activity-source");
    assert.equal(await sourceRecords.count(), entries.length);
    assert.equal(await sourceRecords.filter({ hasText: "latest Queue window" }).count(), 2);
    assert.ok(
      (await tab.getByTestId("activity-source-panel").innerText()).includes("filtered page only"),
    );
    await tab.getByTestId("toggle-activity-source").click();
    const presentation: { width: number; requests: number }[] = [];
    await [390, 1280].reduce<Promise<void>>(async (previous, width) => {
      await previous;
      await tab.setViewportSize({ width, height: 900 });
      await settle(tab);
      assert.equal(
        await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
        false,
      );
      if (screenshots && !catchUp)
        await tab.screenshot({
          path: resolve(screenshots, `loaded-queue-window-${engine}-${width}.png`),
          fullPage: true,
        });
      assert.equal(ledger.length, 12);
      assert.equal(wallets, 0);
      assert.equal(await tab.getByTestId("transaction-review").count(), 0);
      assert.equal(await tab.getByTestId("activity-recovery").count(), 0);
      await assertNoImportFailure();
      assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), raw);
      presentation.push({ width, requests: ledger.length });
    }, Promise.resolve());
    const pendingHandle = handles[0],
      historyHandle = handles[1];
    assert.ok(pendingHandle && historyHandle);
    const expected = [
      "GET /api/chains",
      `GET /api/safe?chainId=1&address=${scope.safe}`,
      `GET /api/safe?chainId=1&address=${scope.safe}`,
      `GET /api/balance?chainId=1&address=${scope.safe}`,
      `GET /api/token-discovery?chainId=1&safe=${scope.safe}`,
      ...handles.flatMap((handle) => [
        "POST /api/import-jobs",
        `DELETE /api/import-jobs/${handle.jobId}`,
      ]),
      `GET /api/import-jobs/${pendingHandle.jobId}/pages?kind=pending&offset=0`,
      `GET /api/import-jobs/${pendingHandle.jobId}/pages?kind=pending&offset=2`,
      `GET /api/import-jobs/${historyHandle.jobId}/pages?kind=history&offset=0`,
    ];
    assert.deepEqual(ledger.map(({ method, path }) => `${method} ${path}`).sort(), expected.sort());
    assert.equal(JSON.stringify(seed.pages), original);
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    if (catchUp) {
      assert.deepEqual(requestedLimits, [2]);
      assert.deepEqual(
        displaced.approvalCandidates,
        [],
        "Cycle one retains the original unupdated nonce13 observation",
      );
      const cycleChecks: {
        cycle: number;
        pageLimit: number;
        offsets: number[];
        outcome: string;
        requests: number;
        ordinaryBytesPreserved: boolean;
      }[] = [
        {
          cycle: 1,
          pageLimit: 2,
          offsets: [0, 2],
          outcome: "loaded_range",
          requests: 12,
          ordinaryBytesPreserved: true,
        },
      ];
      await [2, 3].reduce<Promise<void>>(async (previousCycle, cycle) => {
        await previousCycle;
        assert.equal(active.size, 0);
        refreshCycle = cycle;
        const expectedWindow = pagesForCycle(cycle);
        const last = expectedWindow.at(-1);
        assert.ok(last);
        const nextHistory = safeImportPageSchema.parse({
          ...freshHistory,
          retrievedAt: last.retrievedAt,
        });
        const pendingCycleHandle = allHandles[(cycle - 1) * 2];
        const historyCycleHandle = allHandles[(cycle - 1) * 2 + 1];
        assert.ok(pendingCycleHandle && historyCycleHandle);
        const pendingDeleted = tab.waitForResponse(
          (response) =>
            response.request().method() === "DELETE" &&
            new URL(response.url()).pathname === `/api/import-jobs/${pendingCycleHandle.jobId}` &&
            response.status() === 204,
        );
        const historyDeleted = tab.waitForResponse(
          (response) =>
            response.request().method() === "DELETE" &&
            new URL(response.url()).pathname === `/api/import-jobs/${historyCycleHandle.jobId}` &&
            response.status() === 204,
        );
        await context.clock.fastForward(60001);
        await waitForStoredPage(tab, last);
        await waitForStoredPage(tab, nextHistory);
        await pendingDeleted;
        await historyDeleted;
        await tab.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="safe-activity-pending"]')
              ?.querySelectorAll('[data-testid="safe-activity-row"]').length === 5,
        );
        await settle(tab);
        const currentEntries = await readStoredEntries(tab, true);
        assert.deepEqual(
          currentEntries
            .filter(({ role }) => role === "latest-pending-window")
            .map(({ page: snapshot }) => snapshot),
          expectedWindow,
        );
        assert.deepEqual(
          currentEntries
            .filter(({ role }) => role === "ordinary")
            .map(({ page: snapshot }) => JSON.stringify(snapshot))
            .sort(),
          seed.pages.map((snapshot) => JSON.stringify(snapshot)).sort(),
          "Catch-up preserves exact ordinary source pages without cursor promotion",
        );
        const updated13 = last.rows.find(
          (record) => record.proposal.safeTxHash === displaced.proposal.safeTxHash,
        );
        assert.ok(updated13);
        assert.deepEqual(updated13.approvalCandidates, [candidate13]);
        assert.deepEqual(updated13.proposal, displaced.proposal);
        const current13 = section.locator(
          `[data-proposal-hash="${displaced.proposal.safeTxHash}"]`,
        );
        assert.equal(await current13.count(), 1);
        assert.equal(
          await current13.locator(".safe-activity-candidates").getAttribute("aria-label"),
          "1 approval candidate, imported and not verified until Review",
        );
        const readCount = cycle === 2 ? 21 : 30;
        assert.equal(ledger.length, readCount);
        assert.equal(active.size, 0);
        assert.deepEqual(requestedLimits, cycle === 2 ? [2, 3] : [2, 3, 3]);
        assert.equal(last.hasMore, false);
        assert.equal(last.nextOffset, null);
        assert.equal(wallets, 0);
        assert.equal(await tab.getByTestId("transaction-review").count(), 0);
        assert.equal(await tab.getByTestId("activity-recovery").count(), 0);
        await assertNoImportFailure();
        cycleChecks.push({
          cycle,
          pageLimit: 3,
          offsets: [0, 2, 4],
          outcome: "source_end",
          requests: readCount,
          ordinaryBytesPreserved: true,
        });
      }, Promise.resolve());
      const final13 = section.locator(`[data-proposal-hash="${displaced.proposal.safeTxHash}"]`);
      await final13.getByTestId("toggle-activity-summary").click();
      await final13.getByText("Source-reported · unverified", { exact: true }).waitFor();
      const finalCandidates = final13.locator("details.transaction-candidate-details");
      await finalCandidates.locator(":scope > summary").click();
      const finalOwner = finalCandidates.getByTestId("activity-approval");
      const finalOwnerSummary = finalOwner.locator(":scope > summary");
      await finalOwnerSummary.focus();
      await finalOwnerSummary.press("Enter");
      assert.equal(await finalOwner.getAttribute("open"), "");
      const finalCodes = finalOwner.locator(":scope > code");
      assert.equal(await finalCodes.count(), 2);
      assert.equal(await finalCodes.nth(0).isVisible(), true);
      assert.equal(await finalCodes.nth(1).isVisible(), true);
      assert.deepEqual(await finalCodes.allTextContents(), [
        candidate13.owner,
        candidate13.signature,
      ]);
      await finalOwnerSummary.press("Enter");
      assert.equal(await finalOwner.getAttribute("open"), null);
      await finalCandidates.locator(":scope > summary").click();
      await final13.getByTestId("toggle-activity-summary").click();
      const finalRaw = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
      assert.ok(finalRaw);
      const finalPresentation: {
        width: number;
        requests: number;
        scrollY: number;
        viewportHeight: number;
        row: { top: number; bottom: number };
        navigation: { top: number; bottom: number } | null;
        fullPage: boolean;
      }[] = [];
      await [390, 1280].reduce<Promise<void>>(async (previousWidth, width) => {
        await previousWidth;
        await tab.setViewportSize({ width, height: 900 });
        if (width === 390)
          await final13.evaluate((node) =>
            node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }),
          );
        else await tab.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: "instant" }));
        await settle(tab);
        const viewport = await tab.evaluate(() => ({ scrollY, viewportHeight: innerHeight }));
        const rowBox = await final13.boundingBox();
        assert.ok(rowBox);
        const navigationBox =
          width === 390 ? await tab.locator(".sidebar .account-navigation").boundingBox() : null;
        if (width === 390) {
          assert.ok(navigationBox);
          assert.ok(rowBox.y >= 0 && rowBox.y + rowBox.height < navigationBox.y);
          assert.ok(navigationBox.y + navigationBox.height <= viewport.viewportHeight + 1);
        }
        assert.equal(
          await tab.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
          false,
        );
        if (screenshots)
          await tab.screenshot({
            path: resolve(screenshots, `queue-window-catch-up-${engine}-${width}.png`),
            fullPage: width !== 390,
          });
        assert.equal(ledger.length, 30);
        assert.equal(wallets, 0);
        assert.equal(await tab.getByTestId("transaction-review").count(), 0);
        assert.equal(await tab.getByTestId("activity-recovery").count(), 0);
        await assertNoImportFailure();
        assert.equal(await tab.evaluate((key) => localStorage.getItem(key), activityKey), finalRaw);
        finalPresentation.push({
          width,
          requests: ledger.length,
          ...viewport,
          row: { top: rowBox.y, bottom: rowBox.y + rowBox.height },
          navigation: navigationBox
            ? { top: navigationBox.y, bottom: navigationBox.y + navigationBox.height }
            : null,
          fullPage: width !== 390,
        });
      }, Promise.resolve());
      const expectedCatchUp = [
        "GET /api/chains",
        `GET /api/safe?chainId=1&address=${scope.safe}`,
        `GET /api/balance?chainId=1&address=${scope.safe}`,
        `GET /api/token-discovery?chainId=1&safe=${scope.safe}`,
      ];
      for (const cycle of [1, 2, 3]) {
        expectedCatchUp.push(`GET /api/safe?chainId=1&address=${scope.safe}`);
        const pendingJob = allHandles[(cycle - 1) * 2];
        const historyJob = allHandles[(cycle - 1) * 2 + 1];
        assert.ok(pendingJob && historyJob);
        for (const job of [pendingJob, historyJob])
          expectedCatchUp.push("POST /api/import-jobs", `DELETE /api/import-jobs/${job.jobId}`);
        for (const offset of cycle === 1 ? [0, 2] : [0, 2, 4])
          expectedCatchUp.push(
            `GET /api/import-jobs/${pendingJob.jobId}/pages?kind=pending&offset=${offset}`,
          );
        expectedCatchUp.push(
          `GET /api/import-jobs/${historyJob.jobId}/pages?kind=history&offset=0`,
        );
      }
      assert.equal(expectedCatchUp.length, 30);
      assert.deepEqual(
        ledger.map(({ method, path }) => `${method} ${path}`).sort(),
        expectedCatchUp.sort(),
      );
      assert.equal(JSON.stringify(seed.pages), original);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      reports.push({
        engine,
        mode: "queue-window-catch-up",
        ledger,
        requestedLimits,
        cycleChecks,
        unknownHash: unknown.proposal.safeTxHash,
        updatedHash: displaced.proposal.safeTxHash,
        candidate: candidate13,
        ordinaryBytesPreserved: true,
        presentation: finalPresentation,
        wallets,
      });
      return;
    }
    reports.push({
      engine,
      mode: "loaded-queue-window",
      ledger,
      pendingPageLimit: 2,
      pendingOutcome: "loaded_range",
      unknownHash: unknown.proposal.safeTxHash,
      updatedHash: updated.proposal.safeTxHash,
      candidate,
      oldMissingHashPreserved: displaced.proposal.safeTxHash,
      presentation,
      wallets,
    });
  } catch (failure) {
    console.error(
      JSON.stringify({
        phase: catchUp ? "queue-window-catch-up-failure" : "loaded-queue-window-failure",
        engine,
        ledger,
        active: [...active],
        wallets,
        errors,
        external,
      }),
    );
    throw failure;
  } finally {
    await context.close();
  }
}

// A missing History exception must not permanently starve an already observed Queue.
async function runFailedBootstrapSibling(browser: Browser, engine: string) {
  const context = await browser.newContext();
  await context.clock.install({ time: now });
  const original = pageZero();
  const otherEntries = [switchedNext, switchedNextHistory].map((page) =>
    safeActivityEntrySchema.parse({ role: "ordinary", page }),
  );
  const initialEntries = [
    safeActivityEntrySchema.parse({ role: "ordinary", page: original }),
    ...otherEntries,
  ];
  const bookmarks = {
    schemaVersion: "safu.saved-safes.v1",
    safes: [
      { ...scope, name: "Treasury" },
      { ...switchedScope, name: "Second Safe" },
    ],
  };
  const ledger: { path: string; method: string }[] = [];
  const sourceReads: string[] = [];
  const errors: string[] = [],
    external: string[] = [],
    wallet: unknown[] = [];
  let heldHistory: Route | undefined,
    firstHeldPending: Route | undefined,
    secondHeldPending: Route | undefined,
    manualHeldHistory: Route | undefined;
  let historyReads = 0,
    pendingReads = 0;
  let manualHistory: SafeImportPage | undefined;
  const heldRoutes = new EventEmitter();
  const scheduledCycles: { pathname: string; serial: number }[] = [];
  await context.exposeFunction("unexpectedBootstrapWallet", (value: unknown) => {
    wallet.push(value);
    throw new Error("No wallet");
  });
  await context.addInitScript(
    ({ key, entries, saved, other, fixtureOrigin }) => {
      if (location.origin !== fixtureOrigin) return;
      // Observe the existing clock-installed APIs; never replace their callbacks,
      // receiver, arguments, delay or return value. Only this case uses the observer.
      const refreshTimers: {
        serial: number;
        active: { id: number; serial: number; pathname: string; at: number; perf: number }[];
        cleared: number[];
        overflow: boolean;
        unsupported: boolean;
      } = { serial: 0, active: [], cleared: [], overflow: false, unsupported: false };
      Reflect.set(window, "__safuBootstrapRefreshTimers", refreshTimers);
      window.setTimeout = new Proxy(window.setTimeout, {
        apply(nativeTimer, receiver: unknown, argumentsList: unknown[]) {
          const id: unknown = Reflect.apply(nativeTimer, receiver, argumentsList);
          if (argumentsList[1] === 60000) {
            if (typeof id !== "number") refreshTimers.unsupported = true;
            else if (refreshTimers.active.length >= 16) refreshTimers.overflow = true;
            else
              refreshTimers.active.push({
                id,
                serial: ++refreshTimers.serial,
                pathname: location.pathname,
                at: Date.now(),
                perf: performance.now(),
              });
          }
          return id;
        },
      });
      window.clearTimeout = new Proxy(window.clearTimeout, {
        apply(nativeTimer, receiver: unknown, argumentsList: unknown[]) {
          const result: unknown = Reflect.apply(nativeTimer, receiver, argumentsList);
          const id = argumentsList[0];
          if (typeof id === "number") {
            const previousTimer = refreshTimers.active.find((timer) => timer.id === id);
            if (previousTimer) {
              refreshTimers.active = refreshTimers.active.filter((timer) => timer.id !== id);
              refreshTimers.cleared.push(previousTimer.serial);
              if (refreshTimers.cleared.length > 16) refreshTimers.cleared.shift();
            }
          }
          return result;
        },
      });
      localStorage.setItem(
        key,
        JSON.stringify({
          schemaVersion: "safu.safe-activity.v7",
          generation: "legacy",
          entries,
          scopes: [{ ...other, epoch: "legacy", automatic: false }],
        }),
      );
      localStorage.setItem("safu.saved-safes.v1", JSON.stringify(saved));
      Reflect.set(window, "ethereum", {
        async request(value: unknown) {
          const tripwire = Reflect.get(window, "unexpectedBootstrapWallet");
          if (typeof tripwire === "function") return tripwire(value);
          throw new Error("Missing wallet control");
        },
      });
    },
    {
      key: activityKey,
      entries: initialEntries,
      saved: bookmarks,
      other: switchedScope,
      fixtureOrigin: origin,
    },
  );
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin) external.push(request.url());
    });
  });
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    ledger.push({ path: url.pathname, method: request.method() });
    assert.ok(ledger.length <= 21, `${engine}/failed-bootstrap-sibling: bounded reads`);
    assert.equal(request.method(), "GET");
    if (url.pathname === "/api/chains")
      return route.fulfill({
        headers: { "X-Safu-Background-Imports": "0" },
        json: {
          chains: [
            {
              chainId: 1,
              name: "Fixture",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
            },
          ],
        },
      });
    if (url.pathname === "/api/safe-import") {
      const query = Object.fromEntries(url.searchParams);
      assert.deepEqual(query, { chainId: "1", safe: scope.safe, kind: query.kind, offset: "0" });
      assert.ok(query.kind === "pending" || query.kind === "history");
      sourceReads.push(query.kind);
      if (query.kind === "pending") {
        if (++pendingReads === 1) firstHeldPending = route;
        else {
          assert.equal(pendingReads, 2);
          secondHeldPending = route;
        }
        heldRoutes.emit(`pending-${pendingReads}`);
        return;
      }
      if (++historyReads === 1) {
        heldHistory = route;
        heldRoutes.emit("history-held");
        return;
      }
      assert.ok(manualHistory, "History can only resume at its explicit UI action");
      assert.equal(historyReads, 2);
      manualHeldHistory = route;
      heldRoutes.emit("manual-history");
      return;
    }
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    assert.ok(
      url.pathname === "/api/safe" || url.pathname === "/api/balance",
      `Unexpected read ${url.pathname}`,
    );
    const account = url.searchParams.get("address") === switchedScope.safe ? switchedScope : scope;
    assert.deepEqual(Object.fromEntries(url.searchParams), { chainId: "1", address: account.safe });
    return route.fulfill({
      json:
        url.pathname === "/api/safe"
          ? {
              ...account,
              version: "1.5.0",
              blockNumber: "1",
              owners: [owner],
              threshold: 1,
              nonce: "7",
            }
          : { ...account, blockNumber: "1", balance: "100" },
    });
  });
  const tab = await context.newPage();
  async function waitForScheduledCycle(pathname: string, after?: number) {
    const observed = await tab.waitForFunction(
      ({ expected, previous }) => {
        const state: unknown = Reflect.get(window, "__safuBootstrapRefreshTimers");
        if (
          state === null ||
          typeof state !== "object" ||
          !("active" in state) ||
          !Array.isArray(state.active) ||
          state.active.length !== 1 ||
          !("cleared" in state) ||
          !Array.isArray(state.cleared) ||
          !("overflow" in state) ||
          state.overflow !== false ||
          !("unsupported" in state) ||
          state.unsupported !== false ||
          location.pathname !== expected
        )
          return false;
        const timer: unknown = state.active[0];
        if (
          timer === null ||
          typeof timer !== "object" ||
          !("serial" in timer) ||
          typeof timer.serial !== "number" ||
          !("pathname" in timer) ||
          timer.pathname !== expected
        )
          return false;
        if (
          previous !== undefined &&
          (timer.serial <= previous || !state.cleared.includes(previous))
        )
          return false;
        return timer.serial;
      },
      { expected: pathname, previous: after },
      { polling: "raf", timeout: 10000 },
    );
    try {
      const serial: unknown = await observed.jsonValue();
      assert.ok(typeof serial === "number");
      scheduledCycles.push({ pathname, serial });
      return serial;
    } finally {
      await observed.dispose();
    }
  }
  try {
    const balance = tab.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/balance",
      { timeout: 10000 },
    );
    const bootstrap = once(heldRoutes, "history-held", { signal: AbortSignal.timeout(10000) });
    await Promise.all([
      bootstrap,
      (async () => {
        await tab.goto(origin + base + "/transactions/queue");
        await (await balance).finished();
        await tab.getByTestId("safe-context").waitFor();
        await settle(tab);
        await context.clock.runFor(650);
      })(),
    ]);
    assert.ok(heldHistory);
    assert.deepEqual(
      sourceReads,
      ["history"],
      "Missing History bootstrap keeps initial priority over refreshing Queue",
    );
    const beforeFailure = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    const beforeBookmarks = await tab.evaluate(() => localStorage.getItem("safu.saved-safes.v1"));
    assert.ok(beforeBookmarks);
    assert.deepEqual(await readStoredEntries(tab, true), initialEntries);
    const firstRefresh = once(heldRoutes, "pending-1", { signal: AbortSignal.timeout(10000) });
    const historyRoute = heldHistory;
    await Promise.all([
      firstRefresh,
      (async () => {
        await historyRoute.fulfill({
          status: 503,
          json: {
            error: {
              code: "sync_fixture_unavailable",
              message: "Controlled History bootstrap unavailable.",
            },
          },
        });
        await tab.waitForFunction(
          () =>
            document
              .querySelector('[data-testid="activity-import-progress"] p')
              ?.textContent?.includes("Controlled History bootstrap unavailable.") &&
            !document.querySelector('[data-testid="cancel-activity-import"]'),
        );
      })(),
    ]);
    await settle(tab);
    assert.ok(firstHeldPending);
    assert.equal(
      await tab.evaluate((key) => localStorage.getItem(key), activityKey),
      beforeFailure,
      "Neither failed History nor merely starting Pending overwrites original source bytes",
    );
    const first = safeImportPageSchema.parse({
      ...pageZero(true),
      retrievedAt: new Date(await tab.evaluate(() => Date.now())).toISOString(),
    });
    await firstHeldPending.fulfill({ json: first });
    await waitForStoredPage(tab, first);
    const queueCycle = await waitForScheduledCycle(`${base}/transactions/queue`);
    await openActivityCategory(tab, "history");
    await settle(tab);
    await waitForScheduledCycle(`${base}/transactions/history`, queueCycle);
    assert.equal(
      await tab.getByText("Multisig history not imported.", { exact: true }).isVisible(),
      true,
    );
    assert.ok(
      (await tab.getByTestId("activity-import-progress").innerText()).includes(
        "Controlled History bootstrap unavailable.",
      ),
    );
    assert.equal(historyReads, 1);
    const secondRefresh = once(heldRoutes, "pending-2", { signal: AbortSignal.timeout(10000) });
    await Promise.all([secondRefresh, context.clock.fastForward(60001)]);
    await settle(tab);
    assert.ok(secondHeldPending);
    const second = safeImportPageSchema.parse({
      ...pageZero(true),
      retrievedAt: new Date(await tab.evaluate(() => Date.now())).toISOString(),
    });
    assert.ok(Date.parse(second.retrievedAt) > Date.parse(first.retrievedAt));
    await secondHeldPending.fulfill({ json: second });
    await waitForStoredPage(tab, second);
    await settle(tab);
    assert.deepEqual(
      sourceReads,
      ["history", "pending", "pending"],
      "One settled cadence refreshes only the retained healthy category, never retrying failed History",
    );
    assert.equal(
      (await readStoredEntries(tab, true)).some(
        ({ page }) => page.safe === scope.safe && page.kind === "history",
      ),
      false,
    );
    const refreshedRaw = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
    await (
      [
        [switchedScope, "Second Safe"],
        [scope, "Treasury"],
      ] as const
    ).reduce<Promise<void>>(async (previous, [account, name]) => {
      await previous;
      await tab.getByTestId("account-switcher").click();
      const tokens = tab.waitForResponse(
        (response) => {
          const url = new URL(response.url());
          return (
            url.pathname === "/api/token-discovery" && url.searchParams.get("safe") === account.safe
          );
        },
        { timeout: 10000 },
      );
      await tab.getByTestId("safe-picker-option").filter({ hasText: name }).click();
      await tab.waitForURL(`${origin}/safes/1/${account.safe}`);
      await (await tokens).finished();
      await tab.getByTestId("token-discovery-error").waitFor();
      await settle(tab);
      assert.equal(
        await tab.evaluate((key) => localStorage.getItem(key), activityKey),
        refreshedRaw,
      );
      assert.deepEqual(sourceReads, ["history", "pending", "pending"]);
    }, Promise.resolve());
    await openActivityCategory(tab, "history");
    assert.equal(
      await tab.getByText("Multisig history not imported.", { exact: true }).isVisible(),
      true,
    );
    manualHistory = safeImportPageSchema.parse({
      ...history,
      retrievedAt: new Date(await tab.evaluate(() => Date.now())).toISOString(),
    });
    const manualRead = once(heldRoutes, "manual-history", { signal: AbortSignal.timeout(10000) });
    await Promise.all([manualRead, tab.getByTestId("continue-safe-activity-history").click()]);
    assert.ok(manualHeldHistory);
    await tab.getByTestId("cancel-activity-import").waitFor();
    await manualHeldHistory.fulfill({ json: manualHistory });
    await context.clock.runFor(650);
    await waitForStoredPage(tab, manualHistory);
    await tab.getByTestId("cancel-activity-import").waitFor({ state: "hidden" });
    await settle(tab);
    assert.deepEqual(
      sourceReads,
      ["history", "pending", "pending", "history"],
      "Only explicit Import retries failed History",
    );
    const entries = await readStoredEntries(tab, true);
    assert.deepEqual(
      entries.filter(({ page }) => page.safe === switchedScope.safe),
      otherEntries,
    );
    assert.deepEqual(
      entries.filter(({ page }) => page.safe === scope.safe).map(({ page }) => page),
      [second, manualHistory],
    );
    assert.equal(
      await tab.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
      beforeBookmarks,
    );
    assert.deepEqual(wallet, []);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    reports.push({
      engine,
      mode: "failed-bootstrap-sibling",
      ledger,
      sourceReads,
      initialPriority: true,
      healthyCadence: true,
      partialHistoryRetained: true,
      manualRecovery: true,
      accountSwitchPreserved: true,
      scheduledCycles,
    });
  } catch (failure) {
    let timerDiagnostic: unknown;
    let diagnosticFailure: string | undefined;
    try {
      if (!tab.isClosed())
        timerDiagnostic = await tab.evaluate(() =>
          Reflect.get(window, "__safuBootstrapRefreshTimers"),
        );
    } catch (observationFailure) {
      diagnosticFailure = String(observationFailure).slice(0, 200);
    }
    console.error(
      JSON.stringify({
        engine,
        mode: "failed-bootstrap-sibling",
        ledger,
        sourceReads,
        errors,
        external,
        wallet,
        scheduledCycles,
        timerDiagnostic,
        diagnosticFailure,
      }),
    );
    throw failure;
  } finally {
    heldRoutes.removeAllListeners();
    await context.close();
  }
}

const memoryObservation = startCiMemoryObservation();
try {
  await memoryObservation.mark("fixture:start");
  await (
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const
  ).reduce<Promise<void>>(async (previousEngine, [engine, launcher]) => {
    await previousEngine;
    await memoryObservation.mark(`${engine}:launch`);
    const browser = await launcher.launch();
    try {
      if (discoveryCampaign === "1") await runHistoryDiscovery(browser, engine);
      if (queueWindowCampaign === "1") await runLoadedQueueWindow(browser, engine);
      if (queueCatchUpCampaign === "1") await runLoadedQueueWindow(browser, engine, true);
      if (importReconnectCampaign === "1")
        await runExplicitImportFailure(browser, engine, "offline");
      if (automaticReconnectCampaign === "1") await runAutomaticReconnect(browser, engine);
      const selectedModes =
        discoveryCampaign === "1" ||
        queueWindowCampaign === "1" ||
        queueCatchUpCampaign === "1" ||
        importReconnectCampaign === "1" ||
        automaticReconnectCampaign === "1"
          ? []
          : modes;
      await selectedModes.reduce<Promise<void>>(async (previousMode, mode) => {
        await previousMode;
        await memoryObservation.mark(`${engine}/${mode}:start`);
        const context = await browser.newContext();
        // Page clocks belong to their context. Install once before either tab exists.
        await context.clock.install({ time: now });
        const ledger: { path: string; method: string }[] = [];
        const overviewQueueChecks: { state: string; count: string; sourcePreserved: boolean }[] =
          [];
        const reviewRefreshReads: string[] = [];
        const scopeSwitchChecks: {
          oldHeadPreserved: boolean;
          currentHeadPreserved: boolean;
          lateResponse: string;
        }[] = [];
        const errors: string[] = [],
          external: string[] = [],
          wallet: unknown[] = [];
        let refreshReads = 0;
        let historyReads = 0;
        let safeReads = 0;
        let sourceTime = now;
        let observedNonce = "7";
        let historyHeld: Route | undefined;
        let historyCheckpointHashes: string[] = [];
        let historyReady: (() => void) | undefined;
        let jobCreates = 0;
        const activeHandles = new Map<
          string,
          { kind: "pending" | "history"; page: SafeImportPage }
        >();
        const refreshKinds: ("pending" | "history")[] = [];
        const requestedFloors: string[] = [];
        const regularChecks: {
          phase: string;
          requests: number;
          activeNonce: string;
          pendingAt: string;
          historyAt: string;
          retainedHistoryHashes: string[];
        }[] = [];
        let held: Route | undefined;
        let heldPage: "primary" | "peer" | undefined;
        let refreshPeer: Page | undefined;
        let aborted = 0;
        const pageRoles = new Map<Page, "primary" | "peer">();
        const fresh =
          mode === "fresh" ||
          mode === "review-isolation" ||
          mode === "foreground" ||
          mode === "dialog" ||
          mode === "wallet-dialog" ||
          mode === "regular-sync";
        const initial = pageZero(fresh);
        const jobs =
          mode === "jobs" ||
          mode === "jobs-failure" ||
          mode === "regular-sync" ||
          mode === "jobs-duplicate";
        // The two-tab scenario isolates its original pending lock ownership;
        // regular-sync below covers both categories in one serial cycle.
        const initialHistory = {
          ...history,
          retrievedAt: mode === "two-tabs" ? new Date(now).toISOString() : initial.retrievedAt,
        };
        const next = safeImportPageSchema.parse({
          ...(mode === "rate-limited"
            ? { ...pageZero(true), status: "rate_limited", rows: [], examined: 0 }
            : mode === "jobs-duplicate"
              ? {
                  ...pageZero(true),
                  rows: [],
                  examined: 2,
                  duplicates: 2,
                  hasMore: true,
                  nextOffset: 2,
                }
              : mode === "partial"
                ? { ...pageZero(true), rows: [], examined: 1, rejected: 1 }
                : {
                    ...pageZero(true),
                    retrievedAt: new Date(
                      mode === "foreground" || mode === "dialog" || mode === "wallet-dialog"
                        ? now + 900000
                        : now,
                    ).toISOString(),
                    rows: [],
                    examined: 0,
                  }),
          ...(jobs ? { nonceFloor: "7" } : {}),
        });
        const nextHistory = safeImportPageSchema.parse({
          ...history,
          retrievedAt: next.retrievedAt,
        });
        const regularPending = () =>
          safeImportPageSchema.parse({
            ...pageZero(true),
            nonceFloor: observedNonce,
            retrievedAt: new Date(sourceTime).toISOString(),
            rows: [
              {
                ...row,
                proposal: createProposal({
                  ...scope,
                  transaction: { ...proposal.transaction, nonce: observedNonce },
                }),
              },
            ],
            examined: 1,
          });
        const regularHistory = () =>
          safeImportPageSchema.parse({
            ...history,
            retrievedAt: new Date(sourceTime).toISOString(),
            examined: 1,
            rows: [
              {
                ...row,
                proposal: createProposal({
                  ...scope,
                  transaction: {
                    ...proposal.transaction,
                    nonce: (BigInt(observedNonce) - 7n).toString(),
                  },
                }),
                source: {
                  ...row.source,
                  isExecuted: true,
                  isSuccessful: true,
                  transactionHash: `0x${"11".repeat(32)}`,
                  blockNumber: "1",
                  executionDate: new Date(sourceTime).toISOString(),
                },
              },
            ],
          });
        const handle = {
          jobId: "aa".repeat(32),
          capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
          scope,
          expiresAt: new Date(now + 600000).toISOString(),
        };
        const historyHandle = { ...handle, jobId: "bb".repeat(32) };
        await context.exposeFunction("unexpectedRefreshWallet", (value: unknown) => {
          wallet.push(value);
          throw new Error("No wallet");
        });
        await context.addInitScript(
          ({ key, snapshot, account, additionalAccounts, fixtureOrigin, forcedVisibility }) => {
            if (location.origin !== fixtureOrigin) return;
            if (forcedVisibility)
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get() {
                  return forcedVisibility;
                },
              });
            if (!localStorage.getItem(key)) {
              localStorage.setItem(key, JSON.stringify(snapshot));
              localStorage.setItem(
                "safu.saved-safes.v1",
                JSON.stringify({
                  schemaVersion: "safu.saved-safes.v1",
                  safes: [{ ...account, name: "Treasury" }, ...additionalAccounts],
                }),
              );
            }
            Reflect.set(window, "ethereum", {
              async request(value: unknown) {
                const request = Reflect.get(window, "unexpectedRefreshWallet");
                if (typeof request === "function") return request(value);
                throw new Error("Missing wallet control");
              },
            });
          },
          {
            key: activityKey,
            snapshot: {
              schemaVersion: "safu.safe-activity.v3",
              generation: "legacy",
              scopes: [],
              pages: [
                initial,
                initialHistory,
                ...(mode === "account-switch" ? [switchedInitial, switchedHistory] : []),
              ],
            },
            account: scope,
            additionalAccounts:
              mode === "account-switch" ? [{ ...switchedScope, name: "Second Safe" }] : [],
            fixtureOrigin: origin,
            forcedVisibility:
              mode === "hidden"
                ? ("hidden" as const)
                : mode === "two-tabs"
                  ? ("visible" as const)
                  : null,
          },
        );
        context.on("page", (page) => {
          page.on("pageerror", (error) => errors.push(error.message));
          page.on("request", (request) => {
            if (new URL(request.url()).origin !== origin) external.push(request.url());
          });
          page.on("requestfailed", (request) => {
            if (new URL(request.url()).pathname === "/api/safe-import") aborted++;
          });
        });
        await context.route("**/api/**", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          if (url.pathname.startsWith("/api/safe-import/transactions/")) {
            const observation = unavailablePendingReviewFixture(request, [proposal]);
            assert.equal(mode, "review-isolation");
            reviewRefreshReads.push(url.pathname);
            assert.ok(reviewRefreshReads.length <= 1, "Bounded explicit Review source reads");
            return route.fulfill({ json: observation });
          }
          ledger.push({ path: url.pathname, method: request.method() });
          const legacyReads = ledger.filter((entry) => entry.path !== "/api/safe-extensions");
          const settingsReads = ledger.filter((entry) => entry.path === "/api/safe-extensions");
          assert.ok(
            legacyReads.length <= expectedReads[mode],
            `${engine}/${mode}: bounded API count ${JSON.stringify({
              requestRole: pageRoles.get(request.frame().page()) ?? "unassigned",
              ledger,
              refreshReads,
              historyReads,
              safeReads,
            })}`,
          );
          assert.ok(settingsReads.length <= 1, `${engine}/${mode}: bounded Settings reads`);
          if (url.pathname === "/api/chains")
            return route.fulfill({
              headers: { "X-Safu-Background-Imports": jobs ? "1" : "0" },
              json: {
                chains: [
                  {
                    chainId: 1,
                    name: "Fixture",
                    nativeCurrencySymbol: "ETH",
                    nativeCurrencyDecimals: 18,
                  },
                ],
              },
            });
          const requestedScope =
            mode === "account-switch" && url.searchParams.get("address") === switchedScope.safe
              ? switchedScope
              : scope;
          const state = {
            ...requestedScope,
            version: "1.5.0",
            blockNumber: mode === "regular-sync" ? observedNonce : "1",
            owners: [owner],
            threshold: 1,
            nonce: observedNonce,
          };
          if (url.pathname === "/api/safe") {
            assert.equal(request.method(), "GET");
            assert.deepEqual(Object.fromEntries(url.searchParams), {
              chainId: "1",
              address: requestedScope.safe,
            });
            safeReads++;
            return route.fulfill({ json: state });
          }
          if (url.pathname === "/api/safe-extensions") {
            assert.equal(request.method(), "GET");
            return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
          }
          if (url.pathname === "/api/balance")
            return route.fulfill({ json: { ...requestedScope, blockNumber: "1", balance: "100" } });
          if (url.pathname === "/api/token-discovery")
            return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
          if (url.pathname === "/api/proposal/inspect") {
            const input = parseProposal(request.postDataJSON());
            assert.deepEqual(input, proposal);
            return route.fulfill({
              json: { ...state, contractHash: proposal.safeTxHash, nonceMatches: true },
            });
          }
          if (url.pathname === "/api/import-jobs") {
            assert.equal(jobs, true);
            assert.equal(request.method(), "POST");
            assert.equal(url.search, "");
            const body: unknown = request.postDataJSON();
            assert.ok(body && typeof body === "object" && "purpose" in body);
            assert.ok(
              body.purpose === "visible-pending-refresh" ||
                body.purpose === "visible-history-discovery",
            );
            const kind = body.purpose === "visible-pending-refresh" ? "pending" : "history";
            assert.deepEqual(request.postDataJSON(), {
              ...scope,
              purpose: body.purpose,
              ...(kind === "pending"
                ? { nonceFloor: observedNonce }
                : { historyAnchors: historyCheckpointHashes }),
            });
            if (kind === "pending") requestedFloors.push(observedNonce);
            refreshKinds.push(kind);
            if (kind === "pending") refreshReads++;
            else historyReads++;
            if (mode === "jobs-failure")
              return route.fulfill({ status: 503, json: { error: "unavailable" } });
            jobCreates++;
            const selectedHandle =
              mode === "regular-sync"
                ? { ...handle, jobId: String(jobCreates).padStart(64, "0") }
                : kind === "pending"
                  ? handle
                  : historyHandle;
            activeHandles.set(selectedHandle.jobId, {
              kind,
              page:
                mode === "regular-sync"
                  ? kind === "pending"
                    ? regularPending()
                    : regularHistory()
                  : kind === "pending"
                    ? next
                    : nextHistory,
            });
            return route.fulfill({ status: 201, json: selectedHandle });
          }
          if (url.pathname.startsWith("/api/import-jobs/")) {
            assert.equal(jobs, true);
            const id = url.pathname.split("/")[3];
            assert.ok(id);
            const selected = activeHandles.get(id);
            assert.ok(
              selected,
              "Only a currently created ephemeral capability may be read or deleted",
            );
            const { kind, page } = selected;
            assert.equal(request.headers().authorization, `Bearer ${handle.capability}`);
            if (request.method() === "DELETE") {
              assert.equal(url.pathname, `/api/import-jobs/${id}`);
              assert.equal(url.search, "");
              activeHandles.delete(id);
              return route.fulfill({ status: 204 });
            }
            assert.equal(request.method(), "GET");
            assert.equal(
              url.pathname + url.search,
              `/api/import-jobs/${id}/pages?kind=${kind}&offset=0`,
            );
            if (mode === "regular-sync" && kind === "history" && historyReads === 2) {
              assert.equal(historyHeld, undefined);
              historyHeld = route;
              historyReady?.();
              return;
            }
            await route.fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: handle.expiresAt,
                page,
                ...(kind === "history" ? { discovery: "source_end" } : {}),
              },
            });
            if (kind === "history")
              historyCheckpointHashes = page.rows.map(
                (recordValue) => recordValue.proposal.safeTxHash,
              );
            return;
          }
          if (url.pathname === "/api/safe-import") {
            assert.equal(jobs, false);
            assert.equal(request.method(), "GET");
            const kind = url.searchParams.get("kind");
            assert.ok(kind === "pending" || kind === "history");
            const sourceScope =
              mode === "account-switch" && url.searchParams.get("safe") === switchedScope.safe
                ? switchedScope
                : scope;
            assert.deepEqual(Object.fromEntries(url.searchParams), {
              chainId: "1",
              safe: sourceScope.safe,
              kind,
              offset: "0",
            });
            refreshKinds.push(kind);
            if (kind === "history") {
              historyReads++;
              return route.fulfill({
                json: sourceScope === switchedScope ? switchedNextHistory : nextHistory,
              });
            }
            const requestPage = pageRoles.get(request.frame().page());
            assert.ok(requestPage, `${engine}/${mode}: refresh belongs to a controlled page`);
            if (
              [
                "held-navigation",
                "held-hidden",
                "held-wallet-dialog",
                "peer-replace",
                "two-tabs",
              ].includes(mode) ||
              (mode === "account-switch" && sourceScope === scope)
            ) {
              if (mode === "two-tabs") {
                assert.equal(held, undefined, `${engine}/${mode}: a second held refresh entered`);
                assert.equal(requestPage, "primary", `${engine}/${mode}: primary owns the refresh`);
              }
              refreshReads++;
              held = route;
              heldPage = requestPage;
              return;
            }
            refreshReads++;
            return route.fulfill({ json: sourceScope === switchedScope ? switchedNext : next });
          }
          errors.push(`Unexpected ${url.pathname}`);
          return route.fulfill({ status: 404 });
        });
        const tab = await context.newPage();
        pageRoles.set(tab, "primary");
        tab.setDefaultTimeout(10000);
        assert.equal(tab.clock, context.clock);
        const route =
          mode === "history"
            ? `${base}/transactions/history`
            : mode === "details"
              ? `${base}/transactions/${proposal.safeTxHash}`
              : mode === "settings"
                ? `${base}/settings`
                : mode === "queue" || mode === "review-isolation"
                  ? `${base}/transactions/queue`
                  : base;
        const accountReady = [
          "/api/balance",
          ...(route === base && mode !== "hidden" ? ["/api/token-discovery"] : []),
        ].map((path) =>
          tab.waitForResponse((response) => new URL(response.url()).pathname === path),
        );
        await tab.goto(origin + route);
        await Promise.all((await Promise.all(accountReady)).map((response) => response.finished()));
        await tab.getByTestId("safe-context").waitFor();
        await tab.locator('.brand img[src="/favicon.svg"]').evaluate(async (image) => {
          if (!(image instanceof HTMLImageElement)) throw new Error("Missing brand image");
          await image.decode();
          if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0)
            throw new Error("The visible brand image did not decode");
        });
        await tab.locator('img[src="/logos/chains/ethereum.svg"]').evaluateAll(async (images) => {
          if (images.length === 0) throw new Error("Missing rendered Ethereum logo");
          await Promise.all(
            images.map(async (image) => {
              if (!(image instanceof HTMLImageElement))
                throw new Error("Unexpected native logo element");
              await image.decode();
              if (!image.complete || image.naturalWidth === 0 || image.naturalHeight === 0)
                throw new Error("The rendered Ethereum logo did not decode");
            }),
          );
        });
        await settle(tab);
        if (mode === "foreground" || mode === "dialog" || mode === "wallet-dialog") {
          if (mode === "dialog") await tab.getByTestId("new-transaction").click();
          if (mode === "wallet-dialog") await tab.getByTestId("connect-wallet").click();
          assert.equal(refreshReads, 0);
          await tab.clock.fastForward(900000);
          if (mode === "foreground") {
            await waitForStoredPage(tab, next);
            await waitForStoredPage(tab, nextHistory);
          }
          await settle(tab);
          assert.equal(
            refreshReads,
            mode === "foreground" ? 1 : 0,
            "Idle visible accounts refresh, while an open dialog still blocks source work",
          );
          await tab.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "hidden";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await settle(tab);
          const foregroundAssetsReady = ["/api/balance", "/api/token-discovery"].map((path) =>
            tab.waitForResponse((response) => new URL(response.url()).pathname === path),
          );
          await tab.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "visible";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await Promise.all(
            (await Promise.all(foregroundAssetsReady)).map((response) => response.finished()),
          );
        }
        if (mode === "dialog" || mode === "wallet-dialog") {
          await settle(tab);
          assert.equal(refreshReads, 0, "An open dialog blocks queue source work");
          if (mode === "wallet-dialog") await tab.getByTestId("close-wallet-chooser").click();
          else
            await tab.getByRole("button", { name: "Close new transaction", exact: true }).click();
        }
        if (mode === "regular-sync") {
          const discoveryError = tab.getByTestId("token-discovery-error");
          await discoveryError.waitFor();
          const discoveryFailure = await discoveryError.textContent();
          const discoveryFailureAt = await tab.evaluate(() => Date.now());
          assert.equal(
            ledger.filter((entry) => entry.path === "/api/token-discovery").length,
            1,
            "The initial unsupported discovery is observed exactly once",
          );
          assert.equal(refreshReads, 0);
          assert.equal(historyReads, 0);
          assert.equal(safeReads, 1);
          // Advance the original context clock only after each observed render
          // and committed snapshot; no reload or wall-clock sleep drives either cycle.
          const observedHistory = new Map<string, SafeImportPage>();
          const checkpoint = async (phase: string) => {
            const pending = regularPending();
            const historyPage = regularHistory();
            const active = pending.rows[0];
            assert.ok(active);
            await waitForStoredPage(tab, pending);
            await waitForStoredPage(tab, historyPage);
            await tab.waitForFunction(
              ({ hash }) =>
                document.querySelectorAll(".overview-pending-row").length === 1 &&
                document
                  .querySelector(".overview-pending-row")
                  ?.getAttribute("href")
                  ?.endsWith(hash) &&
                document.querySelector(".overview-pending-state")?.textContent === "Next" &&
                document.querySelector("#overview-pending-heading .badge")?.textContent === "1",
              { hash: active.proposal.safeTxHash },
              { polling: 50, timeout: 10000 },
            );
            assert.deepEqual(await readPage(tab), pending);
            assert.deepEqual(
              (await readStoredEntries(tab, true)).find(
                ({ role, page }) =>
                  role === "ordinary" &&
                  page.kind === "pending" &&
                  page.offset === 0 &&
                  page.nonceFloor === undefined,
              )?.page,
              initial,
              "The original ordinary page zero remains exact beside the newer filtered head",
            );
            const currentHistoryRow = historyPage.rows[0];
            assert.ok(currentHistoryRow);
            observedHistory.set(currentHistoryRow.proposal.safeTxHash, historyPage);
            const historyEntries = (await readStoredEntries(tab, true)).filter(
              ({ page }) => page.kind === "history",
            );
            for (const expectedHistory of observedHistory.values())
              assert.ok(
                historyEntries.some(
                  ({ page }) => JSON.stringify(page) === JSON.stringify(expectedHistory),
                ),
                "Every previously observed History row retains its exact source page after later heads",
              );
            assert.deepEqual(
              [
                ...new Set(
                  historyEntries.flatMap(({ page }) =>
                    page.rows.map(({ proposal: observedProposal }) => observedProposal.safeTxHash),
                  ),
                ),
              ].sort(),
              [...observedHistory.keys()].sort(),
            );
            assert.equal(
              await tab.evaluate(() => sessionStorage.getItem("safu.import-job-handles.v1")),
              null,
            );
            regularChecks.push({
              phase,
              requests: ledger.length,
              activeNonce: observedNonce,
              pendingAt: pending.retrievedAt,
              historyAt: historyPage.retrievedAt,
              retainedHistoryHashes: [...observedHistory.keys()],
            });
          };
          observedNonce = "8";
          sourceTime = (await tab.evaluate(() => Date.now())) + 60000;
          await tab.clock.fastForward(60000);
          await checkpoint("idle-cycle-1");
          assert.equal(
            ledger.length,
            11,
            "Initial four reads plus one Safe and two disposable page-zero captures",
          );
          observedNonce = "9";
          sourceTime = (await tab.evaluate(() => Date.now())) + 60000;
          await tab.clock.fastForward(60000);
          const secondActive = regularPending().rows[0];
          assert.ok(secondActive);
          await tab.waitForFunction(
            ({ hash }) =>
              document.querySelector(".overview-pending-row")?.getAttribute("href")?.endsWith(hash),
            { hash: secondActive.proposal.safeTxHash },
            { polling: 50, timeout: 10000 },
          );
          if (!historyHeld)
            await new Promise<void>((finish, reject) => {
              const deadline = setTimeout(
                () => reject(new Error("History did not enter its held response")),
                10000,
              );
              historyReady = () => {
                clearTimeout(deadline);
                finish();
              };
            });
          assert.ok(
            historyHeld,
            "Second cycle holds History only after the new nonce is displayed",
          );
          assert.equal(safeReads, 3, "One current Safe observation for each admitted cycle");
          assert.equal(await tab.locator(".overview-pending-row").count(), 1);
          await historyHeld.fulfill({
            json: {
              schemaVersion: "safu.import-job.v1",
              scope,
              state: "complete",
              expiresAt: handle.expiresAt,
              page: regularHistory(),
              discovery: "source_end",
            },
          });
          historyCheckpointHashes = regularHistory().rows.map(
            (recordValue) => recordValue.proposal.safeTxHash,
          );
          await checkpoint("idle-cycle-2-held-history");
          assert.equal(ledger.length, 18);
          await tab.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "hidden";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await settle(tab);
          const hiddenReads = ledger.length;
          await tab.clock.fastForward(120000);
          assert.equal(ledger.length, hiddenReads, "Hidden account starts no source or Safe reads");
          observedNonce = "10";
          sourceTime = await tab.evaluate(() => Date.now());
          // The initial discovery422 remains cached for five minutes, including
          // revision changes. This four-minute timeline resumes only native balance.
          const resumedBalance = tab.waitForResponse(
            (response) => new URL(response.url()).pathname === "/api/balance",
          );
          await tab.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "visible";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await (await resumedBalance).finished();
          await checkpoint("hidden-resume");
          assert.equal(
            ledger.length,
            26,
            `Resume has one balance read plus one seven-request cycle: ${JSON.stringify(ledger)}`,
          );
          const discoveryFailureAge = (await tab.evaluate(() => Date.now())) - discoveryFailureAt;
          assert.ok(
            discoveryFailureAge >= 240000 && discoveryFailureAge < 300000,
            `The four-minute timeline stays within the five-minute discovery refusal: ${discoveryFailureAge}`,
          );
          assert.equal(
            ledger.filter((entry) => entry.path === "/api/token-discovery").length,
            1,
            "The warm discovery refusal survives foreground revision without another HTTP lookup",
          );
          assert.equal(await discoveryError.textContent(), discoveryFailure);
          await tab.getByTestId("account-transactions-nav").click();
          await tab.waitForFunction(
            ({ hash }) => {
              const pendingSection = document.querySelector(
                '[data-testid="safe-activity-pending"]',
              );
              const historySection = document.querySelector(
                '[data-testid="safe-activity-history"]',
              );
              const pendingRows = pendingSection?.querySelectorAll(
                '[data-testid="safe-activity-row"]',
              );
              return (
                pendingSection instanceof HTMLElement &&
                !pendingSection.hidden &&
                historySection instanceof HTMLElement &&
                historySection.hidden &&
                pendingRows?.length === 1 &&
                pendingRows[0]?.getAttribute("data-proposal-hash") === hash
              );
            },
            { hash: regularPending().rows[0]?.proposal.safeTxHash },
            { polling: 50, timeout: 10000 },
          );
          await tab.getByTestId("toggle-activity-source").click();
          await tab.getByText("Earlier proposal records", { exact: true }).click();
          const earlier = tab.locator(
            `.safe-activity-source-content a[href$="${proposal.safeTxHash}"]`,
          );
          assert.equal(await earlier.count(), 1);
          assert.ok((await earlier.innerText()).includes("#7"));
          const href = await earlier.getAttribute("href");
          assert.equal(href, `${base}/transactions/${proposal.safeTxHash}`);
          assert.equal(ledger.length, 26, "Opening Source does not start source work");
          await tab.goto(origin + href);
          await tab.getByTestId("open-imported-proposal").waitFor();
          assert.equal(await tab.getByTestId("safe-activity-row").count(), 1);
          assert.ok((await tab.getByTestId("safe-activity-row").innerText()).includes("#7"));
          assert.deepEqual(await readPage(tab), regularPending());
          assert.equal(
            safeReads,
            5,
            "Initial, three admitted cycles and the explicit direct-link navigation",
          );
          assert.deepEqual(refreshKinds, [
            "pending",
            "history",
            "pending",
            "history",
            "pending",
            "history",
          ]);
          assert.equal(jobCreates, 6);
          assert.deepEqual(requestedFloors, ["8", "9", "10"]);
          assert.equal(aborted, 0);
          assert.equal(
            activeHandles.size,
            0,
            "Every disposable capture is deleted, including held History",
          );
          assert.deepEqual(
            ledger
              .filter((entry) => entry.path.startsWith("/api/import-jobs"))
              .map((entry) => entry.method),
            [
              "POST",
              "GET",
              "DELETE",
              "POST",
              "GET",
              "DELETE",
              "POST",
              "GET",
              "DELETE",
              "POST",
              "GET",
              "DELETE",
              "POST",
              "GET",
              "DELETE",
              "POST",
              "GET",
              "DELETE",
            ],
          );
        } else if (["fresh", "hidden", "details", "settings", "review-isolation"].includes(mode)) {
          assert.equal(refreshReads, 0);
          if (mode === "review-isolation") {
            await tab.getByTestId("open-imported-proposal").click();
            await tab.getByTestId("transaction-review").waitFor();
            const before = await tab.getByTestId("transaction-review").innerText();
            const peer = await context.newPage();
            const peerChains = peer.waitForResponse(
              (response) => new URL(response.url()).pathname === "/api/chains",
              { timeout: 10000 },
            );
            await peer.goto(origin + "/fixture-empty");
            await (await peerChains).finished();
            await peer.evaluate(replacePeerPending, { key: activityKey, replacement: next });
            await settle(tab);
            assert.equal(await tab.getByTestId("transaction-review").innerText(), before);
            assert.equal(refreshReads, 0);
          }
        } else if (mode === "account-switch") {
          if (!held)
            await tab.waitForRequest(
              (request) => new URL(request.url()).pathname === "/api/safe-import",
            );
          await settle(tab);
          assert.ok(held);
          const cancelled = tab.waitForEvent("requestfailed", (request) => {
            const url = new URL(request.url());
            return (
              url.pathname === "/api/safe-import" && url.searchParams.get("safe") === scope.safe
            );
          });
          await tab.getByTestId("account-switcher").click();
          await cancelled;
          const switchedTokens = tab.waitForResponse((response) => {
            const url = new URL(response.url());
            return (
              url.pathname === "/api/token-discovery" &&
              url.searchParams.get("safe") === switchedScope.safe
            );
          });
          await tab.getByTestId("safe-picker-option").filter({ hasText: "Second Safe" }).click();
          await tab.waitForURL(`${origin}/safes/1/${switchedScope.safe}`);
          await waitForStoredPage(tab, switchedNext);
          await waitForStoredPage(tab, switchedNextHistory);
          await switchedTokens;
          await tab.getByTestId("token-discovery-error").waitFor();
          await tab
            .locator(`.overview-pending-row[href*="${switchedProposal.safeTxHash}"]`)
            .waitFor();
          assert.match(await tab.getByTestId("safe-context").innerText(), /Second Safe/);
          const admitted = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
          let lateResponse = "fulfilled";
          try {
            await held.fulfill({ json: next });
          } catch {
            lateResponse = "cancelled";
          }
          await settle(tab);
          assert.equal(
            await tab.evaluate((key) => localStorage.getItem(key), activityKey),
            admitted,
          );
          const entries = await readStoredEntries(tab, true);
          assert.deepEqual(
            entries.filter(({ page }) => page.safe === scope.safe).map(({ page }) => page),
            [initial, initialHistory],
          );
          assert.deepEqual(
            entries.filter(({ page }) => page.safe === switchedScope.safe),
            [
              { role: "ordinary", page: switchedHistory },
              { role: "ordinary", page: switchedNext },
              { role: "latest-history-head", page: switchedNextHistory },
            ],
          );
          assert.equal(refreshReads, 2);
          assert.ok(aborted >= 1);
          scopeSwitchChecks.push({
            oldHeadPreserved: true,
            currentHeadPreserved: true,
            lateResponse,
          });
        } else if (
          [
            "held-navigation",
            "held-hidden",
            "held-wallet-dialog",
            "peer-replace",
            "two-tabs",
          ].includes(mode)
        ) {
          if (!held)
            await tab.waitForRequest(
              (request) => new URL(request.url()).pathname === "/api/safe-import",
            );
          await settle(tab);
          assert.ok(held);
          const cancelled =
            mode === "two-tabs"
              ? undefined
              : tab.waitForEvent(
                  "requestfailed",
                  (request) => new URL(request.url()).pathname === "/api/safe-import",
                );
          if (mode === "held-navigation") await tab.getByTestId("account-settings-nav").click();
          if (mode === "held-wallet-dialog") {
            await tab.getByTestId("connect-wallet").click();
            await tab.getByTestId("wallet-chooser").waitFor();
          }
          if (mode === "held-hidden")
            await tab.evaluate(() => {
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get() {
                  return "hidden";
                },
              });
              document.dispatchEvent(new Event("visibilitychange"));
            });
          if (mode === "peer-replace" || mode === "two-tabs") {
            if (mode === "two-tabs") await memoryObservation.mark(`${engine}/${mode}:peer-create`);
            const peer = await context.newPage();
            pageRoles.set(peer, "peer");
            if (mode === "two-tabs") refreshPeer = peer;
            assert.equal(peer.clock, context.clock);
            if (mode === "two-tabs") await memoryObservation.mark(`${engine}/${mode}:peer-created`);
            const peerAccountReady = (
              mode === "two-tabs"
                ? ["/api/chains", "/api/safe", "/api/balance", "/api/token-discovery"]
                : ["/api/chains"]
            ).map((path) =>
              peer.waitForResponse((response) => new URL(response.url()).pathname === path, {
                timeout: 10000,
              }),
            );
            if (mode === "two-tabs")
              await memoryObservation.mark(`${engine}/${mode}:peer-navigation`);
            await peer.goto(origin + (mode === "two-tabs" ? base : "/fixture-empty"));
            await Promise.all(
              (await Promise.all(peerAccountReady)).map((response) => response.finished()),
            );
            if (mode === "two-tabs")
              await memoryObservation.mark(`${engine}/${mode}:peer-responses`);
            if (mode === "peer-replace")
              await peer.evaluate(replacePeerPending, {
                key: activityKey,
                replacement: { ...initial, retrievedAt: new Date(now - 100).toISOString() },
              });
            await settle(peer);
            if (mode === "two-tabs") {
              await memoryObservation.mark(`${engine}/${mode}:peer-settled`);
              assert.deepEqual(
                await Promise.all(
                  [tab, peer].map((page) => page.evaluate(() => document.visibilityState)),
                ),
                ["visible", "visible"],
                `${engine}/${mode}: both lock contenders stay logically foreground`,
              );
              assert.equal(heldPage, "primary", `${engine}/${mode}: primary owns held refresh`);
              assert.equal(refreshReads, 1, `${engine}/${mode}: peer remains behind the lock`);
              assert.equal(aborted, 0, `${engine}/${mode}: foreground refresh remains active`);
            }
          }
          if (cancelled) await cancelled;
          if (mode === "two-tabs") await memoryObservation.mark(`${engine}/${mode}:held-fulfill`);
          await held.fulfill({ json: next }).catch(() => {});
          if (mode === "two-tabs") await memoryObservation.mark(`${engine}/${mode}:held-fulfilled`);
          if (mode === "two-tabs") {
            assert.ok(refreshPeer);
            assert.equal(next.rows.length, 0);
            // The held owner may be a native background tab. Wait for the actual
            // shared snapshot and both rendered results, without depending on rAF.
            await Promise.all(
              [tab, refreshPeer].map(async (page) => {
                await page.waitForFunction(
                  ({ key, expected }) => {
                    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
                    if (
                      stored === null ||
                      typeof stored !== "object" ||
                      !("schemaVersion" in stored) ||
                      stored.schemaVersion !== "safu.safe-activity.v7" ||
                      !("entries" in stored) ||
                      !Array.isArray(stored.entries)
                    )
                      return false;
                    const pages: unknown[] = stored.entries.flatMap((entry: unknown) =>
                      entry !== null && typeof entry === "object" && "page" in entry
                        ? [entry.page]
                        : [],
                    );
                    const pending = pages.find(
                      (entry) =>
                        entry !== null &&
                        typeof entry === "object" &&
                        "chainId" in entry &&
                        entry.chainId === expected.chainId &&
                        "safe" in entry &&
                        entry.safe === expected.safe &&
                        "kind" in entry &&
                        entry.kind === "pending" &&
                        "offset" in entry &&
                        entry.offset === 0,
                    );
                    const empty = document.querySelector(".overview-pending-empty strong");
                    return (
                      JSON.stringify(pending) === JSON.stringify(expected) &&
                      document.querySelectorAll(".overview-pending-row").length === 0 &&
                      document.querySelector("#overview-pending-heading .badge")?.textContent ===
                        "0" &&
                      empty !== null &&
                      empty.textContent?.trim() === "No imported pending transactions" &&
                      empty.getClientRects().length > 0 &&
                      getComputedStyle(empty).visibility !== "hidden"
                    );
                  },
                  { key: activityKey, expected: next },
                  { polling: 50, timeout: 10000 },
                );
                assert.deepEqual(await readPage(page), next);
                assert.equal(await page.locator(".overview-pending-row").count(), 0);
                assert.equal(
                  await page.locator(".overview-pending-empty strong").innerText(),
                  "No imported pending transactions",
                );
              }),
            );
            const zeroCount = await refreshPeer
              .locator("#overview-pending-heading .badge")
              .innerText();
            assert.equal(zeroCount, "0", "An observed empty Queue retains its known-zero count");
            overviewQueueChecks.push({
              state: "known-zero",
              count: zeroCount,
              sourcePreserved: true,
            });
            if (screenshots)
              await refreshPeer.screenshot({
                path: resolve(screenshots, `overview-queue-${engine}-known-zero.png`),
                fullPage: true,
              });
            await memoryObservation.mark(`${engine}/${mode}:storage-updated`);
            assert.equal(
              aborted,
              0,
              `${engine}/${mode}: completed foreground refresh stays active`,
            );
          } else {
            await settle(tab);
            assert.equal(
              (await readPage(tab)).retrievedAt,
              mode === "peer-replace" ? new Date(now - 100).toISOString() : initial.retrievedAt,
            );
            assert.ok(aborted >= 1, `${mode} aborts held fetch`);
          }
          assert.equal(
            refreshReads,
            1,
            `${engine}/${mode}: exactly one refresh ${JSON.stringify(ledger)}`,
          );
        } else {
          if (mode === "jobs-failure")
            await tab.waitForFunction(
              ({ key }) =>
                JSON.parse(localStorage.getItem(key) ?? "null").scopes.some(
                  (state: { pendingRefresh?: unknown; historyRefresh?: unknown }) =>
                    state.pendingRefresh && state.historyRefresh,
                ),
              { key: activityKey },
              { polling: 50, timeout: 10000 },
            );
          else await waitForStoredPage(tab, nextHistory);
          assert.equal(
            refreshReads,
            1,
            `${engine}/${mode}: exactly one refresh ${JSON.stringify(ledger)}`,
          );
          const retained = await readPage(tab);
          assert.deepEqual(
            retained,
            mode === "rate-limited" ||
              mode === "partial" ||
              mode === "jobs-failure" ||
              mode === "jobs-duplicate"
              ? initial
              : next,
          );
          if (mode === "rate-limited" || mode === "jobs-failure" || mode === "jobs-duplicate") {
            const retainedCount = await tab.locator("#overview-pending-heading .badge").innerText();
            assert.equal(retainedCount, "1", "A failed refresh preserves the observed Queue count");
            const coverage = tab.getByTestId("overview-pending-coverage");
            await coverage
              .filter({
                hasText:
                  mode === "rate-limited"
                    ? "Refresh rate limited"
                    : mode === "jobs-duplicate"
                      ? "Refresh incomplete"
                      : "Refresh unavailable",
              })
              .waitFor();
            assert.equal(
              await coverage.locator("time").getAttribute("datetime"),
              initial.retrievedAt,
            );
            overviewQueueChecks.push({
              state: mode,
              count: retainedCount,
              sourcePreserved: true,
            });
            if (screenshots && mode !== "jobs-duplicate")
              await tab.screenshot({
                path: resolve(screenshots, `overview-queue-${engine}-${mode}.png`),
                fullPage: true,
              });
          }
          if (mode === "jobs-duplicate") {
            const raw = await tab.evaluate((key) => localStorage.getItem(key), activityKey);
            assert.ok(raw);
            const persisted = loadSafeActivity({
              getItem: (key) => (key === activityKey ? raw : null),
              setItem() {
                throw new Error("Read-only source inspection");
              },
            });
            assert.equal(persisted.warning, undefined);
            assert.equal(
              persisted.scopes?.find((state) => state.safe === scope.safe)?.pendingRefresh?.outcome,
              "partial",
            );
            assert.deepEqual(
              persisted.accounts[0]?.entries.filter(({ page }) => page.kind === "pending"),
              [{ role: "ordinary", page: initial }],
            );
            assert.deepEqual(retained.rows[0]?.proposal, proposal);
            assert.equal(activeHandles.size, 0);
            assert.deepEqual(requestedFloors, ["7"]);
          }
          const before = refreshReads;
          await tab.getByTestId("account-transactions-nav").click();
          await settle(tab);
          assert.equal(refreshReads, before);
          if (jobs)
            assert.deepEqual(
              ledger
                .filter((entry) => entry.path.startsWith("/api/import-jobs"))
                .map((entry) => entry.method),
              mode === "jobs-failure"
                ? ["POST", "POST"]
                : ["POST", "GET", "DELETE", "POST", "GET", "DELETE"],
            );
        }
        assert.deepEqual(wallet, []);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
        assert.equal(
          ledger.filter((entry) => entry.path !== "/api/safe-extensions").length,
          expectedReads[mode],
          `${engine}/${mode}: exact legacy API ledger`,
        );
        assert.equal(
          ledger.filter((entry) => entry.path === "/api/safe-extensions").length,
          mode === "settings" || mode === "held-navigation" ? 1 : 0,
          `${engine}/${mode}: exact Settings read ledger`,
        );
        if (mode === "hidden")
          assert.deepEqual(
            ledger.map((entry) => entry.path),
            ["/api/chains", "/api/safe", "/api/balance"],
          );
        const noRefresh = ["fresh", "hidden", "details", "settings", "review-isolation"].includes(
          mode,
        );
        const pendingOnly = [
          "held-navigation",
          "held-hidden",
          "held-wallet-dialog",
          "peer-replace",
          "two-tabs",
        ].includes(mode);
        assert.equal(
          safeReads,
          mode === "regular-sync"
            ? 5
            : mode === "account-switch"
              ? 4
              : mode === "two-tabs"
                ? 3
                : noRefresh
                  ? 1
                  : 2,
        );
        assert.equal(historyReads, mode === "regular-sync" ? 3 : noRefresh || pendingOnly ? 0 : 1);
        if (mode !== "regular-sync")
          assert.deepEqual(
            refreshKinds,
            noRefresh
              ? []
              : mode === "account-switch"
                ? ["pending", "pending", "history"]
                : pendingOnly
                  ? ["pending"]
                  : ["pending", "history"],
          );
        const expectedLedger: string[] = [];
        const add = (path: string, count: number, method = "GET") => {
          for (let index = 0; index < count; index++) expectedLedger.push(`${method} ${path}`);
        };
        add(
          "/api/chains",
          ["peer-replace", "two-tabs", "review-isolation", "regular-sync"].includes(mode) ? 2 : 1,
        );
        add(
          "/api/safe",
          mode === "regular-sync"
            ? 5
            : mode === "account-switch"
              ? 4
              : mode === "two-tabs"
                ? 3
                : noRefresh
                  ? 1
                  : 2,
        );
        add(
          "/api/balance",
          mode === "regular-sync"
            ? 3
            : ["foreground", "dialog", "wallet-dialog", "two-tabs", "account-switch"].includes(mode)
              ? 2
              : 1,
        );
        add(
          "/api/token-discovery",
          ["queue", "history", "details", "settings", "hidden", "review-isolation"].includes(mode)
            ? 0
            : ["foreground", "dialog", "wallet-dialog", "two-tabs", "account-switch"].includes(mode)
              ? 2
              : 1,
        );
        if (mode === "review-isolation") add("/api/proposal/inspect", 1, "POST");
        if (mode === "settings" || mode === "held-navigation") add("/api/safe-extensions", 1);
        if (jobs) {
          add("/api/import-jobs", mode === "regular-sync" ? 6 : 2, "POST");
          if (mode !== "jobs-failure")
            for (const id of mode === "regular-sync"
              ? Array.from({ length: 6 }, (_, index) => String(index + 1).padStart(64, "0"))
              : [handle.jobId, historyHandle.jobId]) {
              add(`/api/import-jobs/${id}/pages`, 1);
              add(`/api/import-jobs/${id}`, 1, "DELETE");
            }
        } else if (!noRefresh)
          add("/api/safe-import", mode === "account-switch" ? 3 : pendingOnly ? 1 : 2);
        assert.deepEqual(
          ledger.map((entry) => `${entry.method} ${entry.path}`).sort(),
          expectedLedger.sort(),
          `${engine}/${mode}: exact method/path multiset; ordered arrival ledger retained`,
        );
        assert.equal(reviewRefreshReads.length, mode === "review-isolation" ? 1 : 0);
        reports.push({
          reviewRefreshReads,
          engine,
          mode,
          ledger,
          refreshReads,
          historyReads,
          safeReads,
          refreshKinds,
          requestedFloors,
          aborted,
          ...(regularChecks.length ? { regularChecks } : {}),
          ...(overviewQueueChecks.length ? { overviewQueueChecks } : {}),
          ...(scopeSwitchChecks.length ? { scopeSwitchChecks } : {}),
        });
        await memoryObservation.mark(`${engine}/${mode}:end`);
        await context.close();
        await memoryObservation.mark(`${engine}/${mode}:context-closed`);
      }, Promise.resolve());
      if (selectedModes.length) await runExplicitImportFailure(browser, engine);
      if (selectedModes.length) await runExplicitImportFailure(browser, engine, "offline");
      if (selectedModes.length) await runAutomaticReconnect(browser, engine);
      if (selectedModes.length) await runFailedBootstrapSibling(browser, engine);
    } finally {
      await browser.close();
      await memoryObservation.mark(`${engine}:browser-closed`);
    }
  }, Promise.resolve());
  assert.equal(
    reports.length,
    queueWindowCampaign === "1" ||
      queueCatchUpCampaign === "1" ||
      importReconnectCampaign === "1" ||
      automaticReconnectCampaign === "1"
      ? 2
      : discoveryCampaign === "1"
        ? 6
        : (modes.length + 4) * 2,
  );
  const text = JSON.stringify(reports);
  assert.ok(
    Buffer.byteLength(text) <= 60 * 1024,
    "Result leaves room in the existing 64KiB stdout bound",
  );
  const formatted = JSON.stringify(reports, null, 2) + "\n";
  assert.ok(Buffer.byteLength(formatted) <= 512 * 1024, "Bounded native report");
  if (report) await writeFile(report, formatted);
  console.log(text);
} finally {
  try {
    await new Promise<void>((done) => server.close(() => done()));
  } finally {
    await memoryObservation.stop();
  }
}
