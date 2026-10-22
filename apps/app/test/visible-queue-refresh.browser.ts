import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, relative } from "node:path";
import { chromium, webkit, type Page, type Route } from "playwright";
import { createProposal, parseProposal } from "@safu/core";
import {
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  type SafeImportPage,
} from "@safu/core/safe-import";
import { zeroAddress } from "viem";
import type { SafeActivityEntry } from "../src/safe-activity.js";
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
};
async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function readStoredEntries(page: Page, requireV5 = false): Promise<SafeActivityEntry[]> {
  const stored: unknown = JSON.parse(
    (await page.evaluate((key) => localStorage.getItem(key), activityKey)) ?? "null",
  );
  assert.ok(stored !== null && typeof stored === "object" && "schemaVersion" in stored);
  if (stored.schemaVersion === "safu.safe-activity.v5") {
    assert.ok("entries" in stored && Array.isArray(stored.entries));
    assert.ok(stored.entries.length <= SAFE_IMPORT_LIMITS.pages * 2);
    return stored.entries.map((entry: unknown) => {
      assert.ok(entry !== null && typeof entry === "object" && "role" in entry && "page" in entry);
      const role = entry.role;
      assert.ok(
        role === "ordinary" || role === "latest-history-head" || role === "retained-history",
      );
      return { role, page: safeImportPageSchema.parse(entry.page) };
    });
  }
  assert.equal(requireV5, false, "A successful write must use the v5 envelope");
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
        stored.schemaVersion === "safu.safe-activity.v5" &&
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
    stored.schemaVersion === "safu.safe-activity.v5" &&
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
      await modes.reduce<Promise<void>>(async (previousMode, mode) => {
        await previousMode;
        await memoryObservation.mark(`${engine}/${mode}:start`);
        const context = await browser.newContext();
        // Page clocks belong to their context. Install once before either tab exists.
        await context.clock.install({ time: now });
        const ledger: { path: string; method: string }[] = [];
        const overviewQueueChecks: { state: string; count: string; sourcePreserved: boolean }[] =
          [];
        const reviewRefreshReads: string[] = [];
        const errors: string[] = [],
          external: string[] = [],
          wallet: unknown[] = [];
        let refreshReads = 0;
        let historyReads = 0;
        let safeReads = 0;
        let sourceTime = now;
        let observedNonce = "7";
        let historyHeld: Route | undefined;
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
        const jobs = mode === "jobs" || mode === "jobs-failure" || mode === "regular-sync";
        // The two-tab scenario isolates its original pending lock ownership;
        // regular-sync below covers both categories in one serial cycle.
        const initialHistory = {
          ...history,
          retrievedAt: mode === "two-tabs" ? new Date(now).toISOString() : initial.retrievedAt,
        };
        const next = safeImportPageSchema.parse({
          ...(mode === "rate-limited"
            ? { ...pageZero(true), status: "rate_limited", rows: [], examined: 0 }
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
          ({ key, snapshot, account, fixtureOrigin, forcedVisibility }) => {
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
                  safes: [{ ...account, name: "Treasury" }],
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
              pages: [initial, initialHistory],
            },
            account: scope,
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
          const state = {
            ...scope,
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
              address: scope.safe,
            });
            safeReads++;
            return route.fulfill({ json: state });
          }
          if (url.pathname === "/api/safe-extensions") {
            assert.equal(request.method(), "GET");
            return route.fulfill({ json: unavailableSafeExtensionsFixture(url) });
          }
          if (url.pathname === "/api/balance")
            return route.fulfill({ json: { ...scope, blockNumber: "1", balance: "100" } });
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
                body.purpose === "visible-history-refresh",
            );
            const kind = body.purpose === "visible-pending-refresh" ? "pending" : "history";
            assert.deepEqual(request.postDataJSON(), {
              ...scope,
              purpose: body.purpose,
              ...(kind === "pending" ? { nonceFloor: observedNonce } : {}),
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
            return route.fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: handle.expiresAt,
                page,
              },
            });
          }
          if (url.pathname === "/api/safe-import") {
            assert.equal(jobs, false);
            assert.equal(request.method(), "GET");
            const kind = url.searchParams.get("kind");
            assert.ok(kind === "pending" || kind === "history");
            assert.deepEqual(Object.fromEntries(url.searchParams), {
              chainId: "1",
              safe: scope.safe,
              kind,
              offset: "0",
            });
            refreshKinds.push(kind);
            if (kind === "history") {
              historyReads++;
              return route.fulfill({ json: nextHistory });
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
              ].includes(mode)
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
            return route.fulfill({ json: next });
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
            },
          });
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
                      stored.schemaVersion !== "safu.safe-activity.v5" ||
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
            mode === "rate-limited" || mode === "partial" || mode === "jobs-failure"
              ? initial
              : next,
          );
          if (mode === "rate-limited" || mode === "jobs-failure") {
            const retainedCount = await tab.locator("#overview-pending-heading .badge").innerText();
            assert.equal(retainedCount, "1", "A failed refresh preserves the observed Queue count");
            const coverage = tab.getByTestId("overview-pending-coverage");
            await coverage
              .filter({
                hasText: mode === "rate-limited" ? "Refresh rate limited" : "Refresh unavailable",
              })
              .waitFor();
            assert.equal(
              await coverage.locator("time").getAttribute("datetime"),
              initial.retrievedAt,
            );
            overviewQueueChecks.push({ state: mode, count: retainedCount, sourcePreserved: true });
            if (screenshots)
              await tab.screenshot({
                path: resolve(screenshots, `overview-queue-${engine}-${mode}.png`),
                fullPage: true,
              });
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
          mode === "regular-sync" ? 5 : mode === "two-tabs" ? 3 : noRefresh ? 1 : 2,
        );
        assert.equal(historyReads, mode === "regular-sync" ? 3 : noRefresh || pendingOnly ? 0 : 1);
        if (mode !== "regular-sync")
          assert.deepEqual(
            refreshKinds,
            noRefresh ? [] : pendingOnly ? ["pending"] : ["pending", "history"],
          );
        const expectedLedger: string[] = [];
        const add = (path: string, count: number, method = "GET") => {
          for (let index = 0; index < count; index++) expectedLedger.push(`${method} ${path}`);
        };
        add(
          "/api/chains",
          ["peer-replace", "two-tabs", "review-isolation", "regular-sync"].includes(mode) ? 2 : 1,
        );
        add("/api/safe", mode === "regular-sync" ? 5 : mode === "two-tabs" ? 3 : noRefresh ? 1 : 2);
        add(
          "/api/balance",
          mode === "regular-sync"
            ? 3
            : ["foreground", "dialog", "wallet-dialog", "two-tabs"].includes(mode)
              ? 2
              : 1,
        );
        add(
          "/api/token-discovery",
          ["queue", "history", "details", "settings", "hidden", "review-isolation"].includes(mode)
            ? 0
            : ["foreground", "dialog", "wallet-dialog", "two-tabs"].includes(mode)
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
        } else if (!noRefresh) add("/api/safe-import", pendingOnly ? 1 : 2);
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
        });
        await memoryObservation.mark(`${engine}/${mode}:end`);
        await context.close();
        await memoryObservation.mark(`${engine}/${mode}:context-closed`);
      }, Promise.resolve());
    } finally {
      await browser.close();
      await memoryObservation.mark(`${engine}:browser-closed`);
    }
  }, Promise.resolve());
  assert.equal(reports.length, modes.length * 2);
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
