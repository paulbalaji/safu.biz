import { parseActivityFixtureStore } from "./safe-import-fixture.js";
import { openActivityCategory, openActivityStorage } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, relative, resolve } from "node:path";
import { chromium, webkit, type Page } from "playwright";
import { safeImportPageSchema } from "@safu/core/safe-import";

// Actual built App, native Web Locks/storage, controlled same-origin read APIs.
// No RPC inclusion, live source, wallet acceptance or transaction effect is claimed.
const assets = resolve(
  process.env.SAFU_ACTIVITY_PREFLIGHT_DIST ?? resolve(import.meta.dirname, "../dist"),
);
const safe = "0x1111111111111111111111111111111111111111";
const state = {
  chainId: 1,
  safe,
  blockNumber: "100",
  version: "1.5.0",
  nonce: "0",
  owners: ["0x2222222222222222222222222222222222222222"],
  threshold: 1,
};
const initial = (["pending", "history"] as const).map((kind) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 1,
    safe,
    kind,
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "auth_required",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    hasMore: false,
    nextOffset: null,
  }),
);
const calls: string[] = [],
  errors: string[] = [],
  wallet: string[] = [];
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };
    if (url.pathname.startsWith("/api/")) calls.push(url.pathname + url.search);
    if (url.pathname === "/api/chains")
      return json({
        chains: [
          { chainId: 1, name: "Ethereum", nativeCurrencySymbol: "ETH", nativeCurrencyDecimals: 18 },
        ],
      });
    if (url.pathname === "/api/safe") return json(state);
    if (url.pathname === "/api/balance")
      return json({ chainId: 1, safe, blockNumber: "100", balance: "0" });
    if (url.pathname === "/api/token-discovery")
      return json({
        chainId: 1,
        safe,
        source: "alchemy-token-api",
        retrievedAt: "2026-10-16T00:00:00Z",
        candidates: [],
        nextPageKey: null,
        examined: 0,
        skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
        labelsIncomplete: false,
      });
    if (url.pathname === "/api/safe-import") {
      assert.equal(request.method, "GET");
      assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "kind", "offset", "safe"]);
      assert.equal(url.searchParams.get("chainId"), "1");
      assert.equal(url.searchParams.get("safe"), safe);
      assert.equal(url.searchParams.get("offset"), "0");
      const page = initial.find((entry) => entry.kind === url.searchParams.get("kind"));
      assert.ok(page);
      return json(page);
    }
    assert.ok(!url.pathname.startsWith("/api/"), `Unexpected API ${url.pathname}`);
    const path = resolve(assets, url.pathname === "/" ? "index.html" : `.${url.pathname}`);
    assert.ok(!relative(assets, path).startsWith(".."));
    response.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(path)] ?? "application/octet-stream",
    );
    response.end(await readFile(path));
  })().catch((error: unknown) => {
    errors.push(String(error));
    response.writeHead(500).end();
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = server.address();
assert.ok(address && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
async function frames(page: Page) {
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
      await (["clear", "home"] as const).reduce<Promise<void>>(async (previousCase, action) => {
        await previousCase;
        const context = await browser.newContext();
        try {
          await context.exposeFunction("preflightWallet", (method: string) => {
            wallet.push(method);
          });
          const page = await context.newPage();
          page.setDefaultTimeout(10_000);
          await page.clock.install();
          page.on("pageerror", (error) => errors.push(error.message));
          await page.addInitScript(
            ({ safe: accountAddress, pages }) => {
              localStorage.setItem(
                "safu.saved-safes.v1",
                JSON.stringify({
                  schemaVersion: "safu.saved-safes.v1",
                  safes: [{ chainId: 1, safe: accountAddress, name: "Treasury" }],
                }),
              );
              localStorage.setItem(
                "safu.safe-activity.v1",
                JSON.stringify({
                  schemaVersion: "safu.safe-activity.v3",
                  generation: "legacy",
                  scopes: [],
                  pages,
                }),
              );
              Reflect.set(window, "ethereum", {
                async request({ method }: { method: string }) {
                  const record: unknown = Reflect.get(window, "preflightWallet");
                  if (typeof record === "function") await record(method);
                  throw new Error("No wallet request is expected");
                },
              });
            },
            { safe, pages: initial },
          );
          await page.goto(origin);
          await page.getByTestId("saved-safe-card").click();
          await page.getByTestId("account-overview").waitFor();
          await page
            .locator('[data-testid="token-discovery"][aria-busy="false"][data-candidate-count="0"]')
            .getByText("Asset sources", { exact: true })
            .waitFor();
          await openActivityCategory(page);
          const holder = await context.newPage();
          await holder.goto(origin);
          await holder.evaluate(async () => {
            let release: (() => void) | undefined;
            const pending = new Promise<void>((done) => {
              release = done;
            });
            Reflect.set(window, "releasePreflightLock", () => release?.());
            let acquired: (() => void) | undefined;
            const ready = new Promise<void>((done) => {
              acquired = done;
            });
            void navigator.locks.request("safu.safe-activity", async () => {
              acquired?.();
              await pending;
            });
            await ready;
          });
          const beforeRaw = await page.evaluate(() =>
            localStorage.getItem("safu.safe-activity.v1"),
          );
          assert.ok(beforeRaw);
          parseActivityFixtureStore(beforeRaw);
          const before = calls.length;
          await page.getByTestId("continue-safe-activity-pending").click();
          if (action === "clear") {
            await openActivityStorage(page);
            await page.getByTestId("clear-safe-activity").click();
          } else await page.getByTestId("account-home").click();
          // Read the native lock ledger after both UI events; no lock is substituted.
          const pending = await holder.evaluate(
            async () =>
              (await navigator.locks.query()).pending?.filter(
                (entry) => entry.name === "safu.safe-activity",
              ).length ?? 0,
          );
          assert.ok(pending >= (action === "clear" ? 1 : 0));
          await holder.evaluate(() => {
            const release: unknown = Reflect.get(window, "releasePreflightLock");
            if (typeof release === "function") release();
          });
          await holder.evaluate(async () => {
            // Drain already-queued captures and their short follow-up storage phases.
            await Array.from({ length: 8 }).reduce<Promise<void>>(async (previous) => {
              await previous;
              await navigator.locks.request("safu.safe-activity", () => {});
            }, Promise.resolve());
          });
          await frames(page);
          // The source reader deliberately waits 600ms even on its first request.
          // Flush that named production timer, then await any started import's real
          // completion; a network-idle window shorter than the pace hides the bug.
          await page.clock.runFor(600);
          if (action === "clear")
            await page.waitForFunction(
              () =>
                document.querySelector("[data-testid=safe-activity]")?.getAttribute("aria-busy") ===
                "false",
            );
          await frames(page);
          const observed = calls.slice(before);
          assert.equal(
            observed.filter((path) => path.startsWith("/api/safe-import")).length,
            0,
            `${engine}/${action}: cancelled manual preflight cannot start a source request`,
          );
          const raw = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
          assert.ok(raw);
          const retained = parseActivityFixtureStore(raw);
          if (action === "clear") assert.equal(retained.schemaVersion, "safu.safe-activity.v7");
          else
            assert.equal(
              raw,
              beforeRaw,
              "Cancelled preflight navigation preserves the exact pre-action store",
            );
          const retainedPages = retained.entries.map(({ page: snapshot }) => snapshot);
          assert.deepEqual(
            retainedPages,
            action === "clear" ? [] : initial,
            "Clear stays cleared; navigation preserves the original pages exactly",
          );
          if (action === "home")
            assert.equal(await page.getByTestId("home-view").isVisible(), true);
          console.log(
            JSON.stringify({
              engine,
              action,
              sourceRequests: 0,
              retainedPages: retainedPages.length,
            }),
          );
        } finally {
          await context.close();
        }
      }, Promise.resolve());
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
  assert.deepEqual(wallet, []);
  assert.deepEqual(errors, []);
} finally {
  server.closeAllConnections();
  await new Promise<void>((done, failed) =>
    server.close((error) => (error ? failed(error) : done())),
  );
}
