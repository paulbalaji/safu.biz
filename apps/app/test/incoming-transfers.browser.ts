import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, relative, resolve } from "node:path";
import { chromium, webkit, type Route } from "playwright";
import { safeTransferActivityPageSchema } from "@safu/core/safe-transfer-activity";
import { safeImportPageSchema } from "@safu/core/safe-import";

const dist = resolve(import.meta.dirname, "../dist");
const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" as const };
const sender = "0x2222222222222222222222222222222222222222";
const now = Date.parse("2026-10-18T12:00:00Z");
const transfer = safeTransferActivityPageSchema.parse({
  schemaVersion: "safu.safe-transfer-activity.v1",
  ...scope,
  source: "safe-transaction-service",
  retrievedAt: new Date(now).toISOString(),
  status: "ok",
  coverage: "newest-source-page",
  sourceCount: 1,
  rows: [
    {
      type: "native",
      transactionHash: `0x${"12".repeat(32)}`,
      executionDate: new Date(now - 60_000).toISOString(),
      blockNumber: "42",
      from: sender,
      to: scope.safe,
      value: "1000000000000000000",
      identity: { kind: "trace", traceAddress: [] },
      token: null,
    },
  ],
  examined: 1,
  rejected: 0,
  unsupported: 0,
  duplicates: 0,
  conflicts: 0,
  hasMore: false,
  partial: false,
});
const storedPages = (["pending", "history"] as const).map((kind) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: new Date(now).toISOString(),
    status: "ok",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  }),
);
const server = createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(dist, pathname.startsWith("/assets/") ? `.${pathname}` : "index.html");
    assert.ok(!relative(dist, file).startsWith(".."));
    response.setHeader(
      "Content-Type",
      extname(file) === ".js"
        ? "text/javascript"
        : extname(file) === ".css"
          ? "text/css"
          : "text/html",
    );
    response.setHeader("Cache-Control", "no-store");
    response.end(await readFile(file));
  } catch {
    response.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const base = `/safes/1/${scope.safe}`;
const modes = [
  "eligible",
  "queue",
  "hidden",
  "automatic-disabled",
  "wallet-dialog",
  "held-wallet-dialog",
  "held-navigation",
] as const;
const reports: unknown[] = [];
async function settle(page: import("playwright").Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
try {
  await (
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const
  ).reduce<Promise<void>>(async (previousEngine, [engine, launcher]) => {
    await previousEngine;
    const browser = await launcher.launch();
    try {
      await modes.reduce<Promise<void>>(async (previousMode, mode) => {
        await previousMode;
        const context = await browser.newContext();
        const ledger: { method: string; path: string }[] = [];
        const errors: string[] = [];
        const external: string[] = [];
        let creates = 0;
        let held: Route | undefined;
        await context.addInitScript(
          ({ selected, fixtureOrigin, hidden, activityPages, automaticDisabled }) => {
            if (location.origin !== fixtureOrigin) return;
            if (hidden)
              Object.defineProperty(document, "visibilityState", {
                configurable: true,
                get() {
                  return "hidden";
                },
              });
            localStorage.setItem(
              "safu.saved-safes.v1",
              JSON.stringify({
                schemaVersion: "safu.saved-safes.v1",
                safes: [{ ...selected, name: "Treasury" }],
              }),
            );
            localStorage.setItem(
              "safu.safe-activity.v1",
              JSON.stringify(
                automaticDisabled
                  ? {
                      schemaVersion: "safu.safe-activity.v4",
                      generation: "11111111-1111-4111-8111-111111111111",
                      scopes: [
                        {
                          ...selected,
                          epoch: "22222222-2222-4222-8222-222222222222",
                          automatic: false,
                        },
                      ],
                      pages: [],
                    }
                  : {
                      schemaVersion: "safu.safe-activity.v3",
                      generation: "legacy",
                      scopes: [],
                      pages: activityPages,
                    },
              ),
            );
            Reflect.set(window, "ethereum", {
              async request({ method }: { method: string }) {
                if (method === "eth_accounts") return [];
                throw new Error(`Unexpected wallet ${method}`);
              },
            });
          },
          {
            selected: scope,
            fixtureOrigin: origin,
            hidden: mode === "hidden" || mode === "wallet-dialog",
            activityPages: storedPages,
            automaticDisabled: mode === "automatic-disabled",
          },
        );
        context.on("page", (page) => {
          page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
          page.on("console", (message) => {
            if (message.type() === "error") errors.push(message.text());
          });
          page.on("request", (request) => {
            if (new URL(request.url()).origin !== origin) external.push(request.url());
          });
        });
        await context.route("**/api/**", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          ledger.push({ method: request.method(), path: url.pathname + url.search });
          assert.ok(ledger.length <= 12, `${engine}/${mode} API cap`);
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
                ...scope,
                version: "1.5.0",
                blockNumber: "1",
                owners: [sender],
                threshold: 1,
                nonce: "0",
              },
            });
          if (url.pathname === "/api/balance")
            return route.fulfill({ json: { ...scope, blockNumber: "1", balance: "0" } });
          if (url.pathname === "/api/import-jobs") {
            assert.equal(request.method(), "POST");
            assert.deepEqual(request.postDataJSON(), {
              ...scope,
              purpose: "visible-incoming-transfers",
            });
            creates += 1;
            return route.fulfill({
              status: 201,
              json: {
                jobId: creates.toString(16).padStart(64, "0"),
                capability: "11111111-1111-4111-8111-111111111111",
                scope,
                expiresAt: new Date(now + 600_000).toISOString(),
              },
            });
          }
          const match = /^\/api\/import-jobs\/([a-f0-9]{64})(?:\/transfers)?$/.exec(url.pathname);
          if (match) {
            assert.equal(
              request.headers().authorization,
              "Bearer 11111111-1111-4111-8111-111111111111",
            );
            if (request.method() === "DELETE") return route.fulfill({ status: 204 });
            assert.equal(url.pathname, `/api/import-jobs/${match[1]}/transfers`);
            if ((mode === "held-navigation" || mode === "held-wallet-dialog") && !held) {
              held = route;
              return;
            }
            return route.fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: new Date(now + 600_000).toISOString(),
                page: { ...transfer, retrievedAt: new Date(now + creates).toISOString() },
              },
            });
          }
          errors.push(`Unexpected API ${request.method()} ${url.pathname}`);
          return route.fulfill({ status: 404 });
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await page.clock.install({ time: now });
        const route =
          mode === "queue" ? `${base}/transactions/queue` : `${base}/transactions/history`;
        await page.goto(origin + route);
        await page
          .getByTestId("safe-context")
          .waitFor()
          .catch((error: unknown) => {
            throw new Error(
              `${engine}/${mode} did not load: ${JSON.stringify({ ledger, errors, external })}`,
              { cause: error },
            );
          });
        await settle(page);
        if (mode === "queue" || mode === "automatic-disabled") assert.equal(creates, 0);
        else if (mode === "hidden") {
          assert.equal(creates, 0);
          await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "visible";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await page.getByTestId("incoming-transfer-row").waitFor();
          assert.equal(creates, 1);
        } else if (mode === "wallet-dialog") {
          assert.equal(creates, 0);
          await page.getByTestId("connect-wallet").click();
          await page.getByTestId("wallet-chooser").waitFor();
          await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              get() {
                return "visible";
              },
            });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          await settle(page);
          assert.equal(creates, 0);
          await page.getByTestId("close-wallet-chooser").click();
          await page.getByTestId("incoming-transfer-row").waitFor();
          assert.equal(creates, 1);
        } else if (mode === "held-navigation" || mode === "held-wallet-dialog") {
          await page.waitForFunction(() => document.querySelector(".incoming-transfers") !== null);
          await assert.rejects(page.getByTestId("incoming-transfer-row").waitFor({ timeout: 50 }));
          assert.ok(held);
          if (mode === "held-navigation") {
            await page.getByTestId("account-settings-nav").click();
            await page.waitForFunction(() => location.pathname.endsWith("/settings"));
          } else {
            await page.getByTestId("connect-wallet").click();
            await page.getByTestId("wallet-chooser").waitFor();
          }
          await held
            .fulfill({
              json: {
                schemaVersion: "safu.import-job.v1",
                scope,
                state: "complete",
                expiresAt: new Date(now + 600_000).toISOString(),
                page: transfer,
              },
            })
            .catch(() => {});
          await settle(page);
          assert.equal(await page.getByTestId("incoming-transfer-row").count(), 0);
          assert.equal(creates, 1);
          if (mode === "held-wallet-dialog") {
            await page.getByTestId("close-wallet-chooser").click();
            await page.getByTestId("incoming-transfer-row").waitFor();
            assert.equal(creates, 2);
          }
        } else {
          await page.getByTestId("incoming-transfer-row").waitFor();
          const row = await page.getByTestId("incoming-transfer-row").innerText();
          assert.match(row, /^1 ETH\nReceived from\n0x2222…2222\n/);
          assert.match(row, /\nDetails$/);
          await page.getByTestId("activity-tab-pending").click();
          await page.getByTestId("activity-tab-history").click();
          await settle(page);
          assert.equal(creates, 1, "fresh remount uses the tab cache");
        }
        const jobCalls = ledger.filter((entry) => entry.path.startsWith("/api/import-jobs"));
        if (creates > 0) {
          assert.equal(jobCalls.filter((entry) => entry.method === "POST").length, creates);
          assert.equal(jobCalls.filter((entry) => entry.method === "DELETE").length, creates);
        }
        assert.deepEqual(external, []);
        assert.deepEqual(errors, []);
        reports.push({ engine, mode, creates, ledger });
        await context.close();
      }, Promise.resolve());
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
  const report = process.env.SAFU_INCOMING_TRANSFERS_REPORT;
  if (report) await writeFile(report, JSON.stringify(reports, null, 2) + "\n");
  console.log(JSON.stringify(reports));
} finally {
  await new Promise<void>((done) => server.close(() => done()));
}
