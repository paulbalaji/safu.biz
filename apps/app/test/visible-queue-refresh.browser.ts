import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, relative } from "node:path";
import { chromium, webkit, type Page, type Route } from "playwright";
import { createProposal, parseProposal } from "@safu/core";
import { safeImportPageSchema, type SafeImportPage } from "@safu/core/safe-import";
import { zeroAddress } from "viem";
import { unsupportedTokenDiscoveryFixture } from "./safe-import-fixture.js";
import { unavailableSafeExtensionsFixture } from "./safe-extensions-fixture.js";
import { startCiMemoryObservation } from "../../../scripts/ci-memory-observation.js";

const dist = resolve(import.meta.dirname, "../dist");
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
] as const;
async function settle(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function readPage(page: Page) {
  return page.evaluate((key) => {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value.pages.find(
      (entry: { kind: string; offset: number }) => entry.kind === "pending" && entry.offset === 0,
    );
  }, activityKey);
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
        const errors: string[] = [],
          external: string[] = [],
          wallet: unknown[] = [];
        let refreshReads = 0;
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
          mode === "wallet-dialog";
        const initial = pageZero(fresh);
        const next = safeImportPageSchema.parse(
          mode === "rate-limited"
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
                },
        );
        const jobs = mode === "jobs" || mode === "jobs-failure";
        const handle = {
          jobId: "aa".repeat(32),
          capability: "a0dd0792-fd54-4215-bd1f-a3955725883c",
          scope,
          expiresAt: new Date(now + 600000).toISOString(),
        };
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
              pages: [initial, history],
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
          ledger.push({ path: url.pathname, method: request.method() });
          const legacyReads = ledger.filter((entry) => entry.path !== "/api/safe-extensions");
          const settingsReads = ledger.filter((entry) => entry.path === "/api/safe-extensions");
          assert.ok(
            legacyReads.length <=
              (mode === "two-tabs" ? 14 : mode === "review-isolation" ? 12 : 10),
            `${engine}/${mode}: bounded API count`,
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
            blockNumber: "1",
            owners: [owner],
            threshold: 1,
            nonce: "7",
          };
          if (url.pathname === "/api/safe") return route.fulfill({ json: state });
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
            assert.deepEqual(request.postDataJSON(), {
              ...scope,
              purpose: "visible-pending-refresh",
            });
            refreshReads++;
            if (mode === "jobs-failure")
              return route.fulfill({ status: 503, json: { error: "unavailable" } });
            return route.fulfill({ status: 201, json: handle });
          }
          if (url.pathname.startsWith("/api/import-jobs/")) {
            assert.equal(jobs, true);
            assert.equal(request.headers().authorization, `Bearer ${handle.capability}`);
            if (request.method() === "DELETE") {
              assert.equal(url.pathname, `/api/import-jobs/${handle.jobId}`);
              return route.fulfill({ status: 204 });
            }
            assert.equal(
              url.pathname + url.search,
              `/api/import-jobs/${handle.jobId}/pages?kind=pending&offset=0`,
            );
            return route.fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: handle.expiresAt,
                page: next,
              },
            });
          }
          if (url.pathname === "/api/safe-import") {
            assert.equal(jobs, false);
            assert.equal(request.method(), "GET");
            assert.deepEqual(Object.fromEntries(url.searchParams), {
              chainId: "1",
              safe: scope.safe,
              kind: "pending",
              offset: "0",
            });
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
        await settle(tab);
        if (mode === "foreground" || mode === "dialog" || mode === "wallet-dialog") {
          if (mode === "dialog") await tab.getByTestId("new-transaction").click();
          if (mode === "wallet-dialog") await tab.getByTestId("connect-wallet").click();
          assert.equal(refreshReads, 0);
          await tab.clock.fastForward(900000);
          await settle(tab);
          assert.equal(refreshReads, 0, "Elapsed time alone never polls the source");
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
        if (
          ["fresh", "hidden", "history", "details", "settings", "review-isolation"].includes(mode)
        ) {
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
            await peer.evaluate(
              ({ key, replacement }) => {
                const stored = JSON.parse(localStorage.getItem(key) ?? "null");
                stored.pages[0] = replacement;
                localStorage.setItem(key, JSON.stringify(stored));
              },
              { key: activityKey, replacement: next },
            );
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
              await peer.evaluate(
                ({ key, replacement }) => {
                  const stored = JSON.parse(localStorage.getItem(key) ?? "null");
                  stored.pages[0] = replacement;
                  localStorage.setItem(key, JSON.stringify(stored));
                },
                {
                  key: activityKey,
                  replacement: { ...initial, retrievedAt: new Date(now - 100).toISOString() },
                },
              );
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
                      !("pages" in stored) ||
                      !Array.isArray(stored.pages)
                    )
                      return false;
                    const pages: unknown[] = stored.pages;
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
          await tab.waitForFunction(
            ({ key }) =>
              JSON.parse(localStorage.getItem(key) ?? "null").schemaVersion ===
              "safu.safe-activity.v4",
            { key: activityKey },
          );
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
          const before = refreshReads;
          await tab.getByTestId("account-transactions-nav").click();
          await settle(tab);
          assert.equal(refreshReads, before);
          if (jobs)
            assert.deepEqual(
              ledger
                .filter((entry) => entry.path.startsWith("/api/import-jobs"))
                .map((entry) => entry.method),
              mode === "jobs-failure" ? ["POST"] : ["POST", "GET", "DELETE"],
            );
        }
        assert.deepEqual(wallet, []);
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
        const expectedReads = {
          overview: 5,
          foreground: 7,
          dialog: 7,
          "wallet-dialog": 7,
          "held-wallet-dialog": 5,
          hidden: 3,
          queue: 4,
          fresh: 4,
          history: 3,
          details: 3,
          settings: 3,
          "held-navigation": 5,
          "held-hidden": 5,
          "peer-replace": 6,
          "two-tabs": 9,
          "rate-limited": 5,
          partial: 5,
          jobs: 7,
          "jobs-failure": 5,
          "review-isolation": 5,
        };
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
        reports.push({ engine, mode, ledger, refreshReads, aborted });
        await memoryObservation.mark(`${engine}/${mode}:end`);
        await context.close();
        await memoryObservation.mark(`${engine}/${mode}:context-closed`);
      }, Promise.resolve());
    } finally {
      await browser.close();
      await memoryObservation.mark(`${engine}:browser-closed`);
    }
  }, Promise.resolve());
  const report = process.env.SAFU_VISIBLE_REFRESH_REPORT;
  if (report) await writeFile(report, JSON.stringify(reports, null, 2) + "\n");
  console.log(JSON.stringify(reports));
} finally {
  try {
    await new Promise<void>((done) => server.close(() => done()));
  } finally {
    await memoryObservation.stop();
  }
}
