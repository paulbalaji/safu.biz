import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, relative, resolve } from "node:path";
import { chromium, webkit, type Page, type Route } from "playwright";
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
const maxUint256 = ((1n << 256n) - 1n).toString();
const longSymbol = "S".repeat(64);
const denseTransfer = safeTransferActivityPageSchema.parse({
  ...transfer,
  sourceCount: 8,
  rows: Array.from({ length: 8 }, (_, index) =>
    index < 2
      ? {
          type: "erc20",
          transactionHash: `0x${(index + 32).toString(16).padStart(2, "0").repeat(32)}`,
          executionDate: new Date(now - (index + 1) * 60_000).toISOString(),
          blockNumber: String(100 + index),
          from: sender,
          to: scope.safe,
          value: index === 0 ? maxUint256 : "42",
          identity: { kind: "log", logIndex: index },
          token: {
            address: "0x3333333333333333333333333333333333333333",
            metadata:
              index === 0
                ? {
                    source: "safe-transaction-service",
                    name: "Maximum-width token",
                    symbol: longSymbol,
                    decimals: 0,
                  }
                : null,
          },
        }
      : {
          type: "native",
          transactionHash: `0x${(index + 32).toString(16).padStart(2, "0").repeat(32)}`,
          executionDate: new Date(now - (index + 1) * 60_000).toISOString(),
          blockNumber: String(100 + index),
          from: sender,
          to: scope.safe,
          value: String(index),
          identity: { kind: "trace", traceAddress: [index] },
          token: null,
        },
  ),
  examined: 8,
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
  "density-390",
  "density-1280",
] as const;
const reports: unknown[] = [];
async function settle(page: import("playwright").Page) {
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}
async function assertNoHorizontalOverflow(page: Page, label: string) {
  const result = await page.evaluate(() => {
    const root = document.documentElement;
    const section = document.querySelector<HTMLElement>(".incoming-transfers");
    const rows = [...document.querySelectorAll<HTMLElement>("[data-testid=incoming-transfer-row]")]
      .filter((row) => row.getClientRects().length > 0)
      .map((row) => {
        const bounds = row.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          scrollWidth: row.scrollWidth,
          clientWidth: row.clientWidth,
        };
      });
    return {
      viewport: root.clientWidth,
      page: { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth },
      section: section
        ? { scrollWidth: section.scrollWidth, clientWidth: section.clientWidth }
        : null,
      rows,
    };
  });
  assert.ok(result.section, `${label} incoming section`);
  assert.ok(result.page.scrollWidth <= result.page.clientWidth + 1, `${label} page overflow`);
  assert.ok(
    result.section.scrollWidth <= result.section.clientWidth + 1,
    `${label} section overflow`,
  );
  assert.ok(result.rows.length > 0, `${label} visible rows`);
  for (const row of result.rows) {
    assert.ok(row.left >= -1 && row.right <= result.viewport + 1, `${label} row bounds`);
    assert.ok(row.scrollWidth <= row.clientWidth + 1, `${label} row overflow`);
  }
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
        const density = mode === "density-390" || mode === "density-1280";
        const context = await browser.newContext(
          density ? { viewport: { width: mode === "density-390" ? 390 : 1280, height: 900 } } : {},
        );
        const ledger: { method: string; path: string }[] = [];
        const errors: string[] = [];
        const external: string[] = [];
        let creates = 0;
        let held: Route | undefined;
        await context.addInitScript(
          ({ selected, fixtureOrigin, hidden, activityPages, automaticDisabled, contacts }) => {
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
            if (contacts)
              localStorage.setItem(
                "safu.contacts.v1",
                JSON.stringify({
                  schemaVersion: "safu.contacts.v1",
                  contacts: [
                    {
                      chainId: selected.chainId,
                      address: "0x2222222222222222222222222222222222222222",
                      name: "Treasury sender",
                    },
                  ],
                }),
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
            contacts: density,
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
                page: {
                  ...(density ? denseTransfer : transfer),
                  retrievedAt: new Date(now + creates).toISOString(),
                },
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
        } else if (density) {
          await page.getByTestId("incoming-transfer-row").first().waitFor();
          const rows = page.getByTestId("incoming-transfer-row");
          assert.equal(await rows.count(), 8);
          const initialVisibility = await Promise.all(
            Array.from({ length: 8 }, (_, index) => rows.nth(index).isVisible()),
          );
          assert.equal(
            initialVisibility.filter(Boolean).length,
            3,
            `${engine}/${mode} initially visible rows`,
          );
          assert.equal(
            await page
              .locator(".incoming-transfer-details")
              .evaluateAll((items) => items.every((item) => !(item as HTMLDetailsElement).open)),
            true,
          );
          await page.getByTestId("incoming-transfer-sender-name").first().waitFor();
          assert.equal(
            await page.getByTestId("incoming-transfer-sender-name").first().innerText(),
            "Treasury sender",
          );
          assert.match(
            await rows.nth(0).locator("strong").first().innerText(),
            new RegExp(longSymbol),
          );
          assert.equal(await rows.nth(1).locator("strong").first().innerText(), "Unknown units");
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/collapsed`);
          const beforeExpand = ledger.length;
          await page.locator(".incoming-transfer-more > summary").click();
          await settle(page);
          const expandedVisibility = await Promise.all(
            Array.from({ length: 8 }, (_, index) => rows.nth(index).isVisible()),
          );
          assert.equal(expandedVisibility.filter(Boolean).length, 8);
          assert.equal(ledger.length, beforeExpand, `${engine}/${mode} disclosure fetch`);
          assert.equal(creates, 1);
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/expanded`);
          await rows.nth(0).locator(".incoming-transfer-details > summary").click();
          assert.match(
            await rows.nth(0).innerText(),
            new RegExp(`Exact raw value\\s+${maxUint256}`),
          );
          assert.match(
            await rows.nth(0).innerText(),
            /Token\s+0x3333333333333333333333333333333333333333/,
          );
          assert.equal(
            await rows
              .nth(0)
              .getByLabel("Incoming transfer transaction hash. Select to copy.")
              .inputValue(),
            denseTransfer.rows[0]?.transactionHash,
          );
          await assertNoHorizontalOverflow(page, `${engine}/${mode}/details`);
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
