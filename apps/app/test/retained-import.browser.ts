import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser } from "playwright";
import { createProposal, parseProposal, safeTypedData } from "@safu/core";
import type { SafeImportPage, SafeImportRow } from "@safu/core/safe-import";
import { numberToHex, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Synthetic retained public observations + genuine local EOA signatures. This proves
// the built browser consumer; server persistence and chain execution have separate fixtures.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_RETAINED_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_RETAINED_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_RETAINED_REPORT outside the repository");
const outputDirectory = dirname(output);
await mkdir(outputDirectory, { recursive: true });
const index = await readFile(resolve(dist, "index.html"));
const entryPath = index.toString().match(/src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"/)?.[1];
assert.ok(entryPath);
const bundle = await readFile(resolve(dist, `.${entryPath}`));
const owner = privateKeyToAccount(numberToHex(1, { size: 32 }));
const nonowner = privateKeyToAccount(numberToHex(2, { size: 32 }));
const safe = "0x1111111111111111111111111111111111111111";
const otherSafe = "0x3333333333333333333333333333333333333333";
const proposal = createProposal({
  chainId: 31337,
  safe,
  transaction: {
    to: nonowner.address,
    value: "500000000000000000",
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
  [owner, nonowner].map(async (account) => ({
    owner: account.address,
    signature: await account.signTypedData(safeTypedData(proposal)),
  })),
);
const base = `/safes/31337/${safe}`;
const bookmarks = JSON.stringify({
  schemaVersion: "safu.saved-safes.v1",
  safes: [{ chainId: 31337, safe, name: "Treasury" }],
});
const switchBookmarks = JSON.stringify({
  schemaVersion: "safu.saved-safes.v1",
  safes: [
    { chainId: 31337, safe, name: "Treasury" },
    { chainId: 31337, safe: otherSafe, name: "Other" },
  ],
});
const cancellationScenarios = new Set([
  "same-hash",
  "account-switch",
  "generation",
  "epoch",
  "remove",
  "navigate",
  "hidden",
]);
const sourceTransactionHash: Hex = `0x${"aa".repeat(32)}`;
function localPage(
  selectedProposal = proposal,
  candidateApprovals = approvals,
  submissionDate = "2026-10-17T11:58:00.000Z",
): SafeImportPage {
  return {
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T12:00:00.000Z",
    status: "ok",
    coverage: "source-page",
    rows: [
      {
        proposal: structuredClone(selectedProposal),
        approvalCandidates: structuredClone(candidateApprovals),
        examinedApprovals: candidateApprovals.length,
        invalidApprovals: 0,
        unsupportedApprovals: 0,
        source: {
          isExecuted: false,
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate,
          executionDate: null,
        },
      },
    ],
    examined: 1,
    rejected: 0,
    duplicates: 0,
    hasMore: false,
    nextOffset: null,
  };
}
function localActivity(
  pages: SafeImportPage[],
  generation = "77777777-7777-4777-8777-777777777777",
) {
  return JSON.stringify({
    schemaVersion: "safu.safe-activity.v3",
    generation,
    pages,
    scopes: [
      {
        chainId: 31337,
        safe,
        epoch: "88888888-8888-4888-8888-888888888888",
        automatic: true,
      },
    ],
  });
}
function evidence(selectedProposal = proposal, candidateApprovals = approvals, singlePage = false) {
  const source: SafeImportRow["source"] = {
    isExecuted: false,
    isSuccessful: null,
    transactionHash: null,
    blockNumber: null,
    submissionDate: null,
    executionDate: null,
  };
  const observation = {
    captureId: "11111111-1111-4111-8111-111111111111",
    captureState: (singlePage ? "cancelled" : "complete") as "cancelled" | "complete",
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    retrievedAt: new Date(Date.now() - 60_000).toISOString(),
    kind: "pending",
    offset: 0,
    hasMore: singlePage,
    record: {
      proposal: selectedProposal.safeTxHash,
      approvalCandidates: candidateApprovals,
      examinedApprovals: 2,
      invalidApprovals: 0,
      unsupportedApprovals: 0,
      source,
    },
  };
  const history = structuredClone(observation);
  history.captureId = "22222222-2222-4222-8222-222222222222";
  history.kind = "history";
  history.record.source.isExecuted = true;
  history.record.source.isSuccessful = true;
  history.record.source.transactionHash = sourceTransactionHash;
  history.record.source.blockNumber = "122";
  return {
    schemaVersion: "safu.retained-transaction.v1",
    scope: { chainId: 31337, safe },
    proposal: structuredClone(selectedProposal),
    offset: 0,
    observations: singlePage ? [observation] : [observation, history],
    nextOffset: singlePage ? null : 2,
  };
}
const mime: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (request.method !== "GET" || path.startsWith("/api/"))
    return void response.writeHead(404).end();
  if (path === "/fixture-empty")
    return void response
      .writeHead(200, { "Content-Type": "text/html" })
      .end("<!doctype html><title>Native lock fixture</title>");
  const file = resolve(dist, path === "/" ? "index.html" : `.${path}`);
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const body = await readFile(file);
    response
      .writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" })
      .end(body);
  } catch {
    response.writeHead(200, { "Content-Type": "text/html" }).end(index);
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const errors: string[] = [],
  external: string[] = [],
  results: unknown[] = [];
let walletCalls = 0;
async function run(browser: Browser, engine: string, scenario: string, width: number) {
  const selectedProposal =
    scenario === "delegate" || scenario === "refund"
      ? createProposal({
          chainId: proposal.chainId,
          safe: proposal.safe,
          transaction: {
            ...proposal.transaction,
            operation: scenario === "delegate" ? 1 : 0,
            gasPrice: scenario === "refund" ? "1" : "0",
          },
        })
      : proposal;
  const selectedApprovals =
    selectedProposal !== proposal
      ? await Promise.all(
          [owner, nonowner].map(async (account) => ({
            owner: account.address,
            signature: await account.signTypedData(safeTypedData(selectedProposal)),
          })),
        )
      : approvals;
  const selectedDetail = `${base}/transactions/${selectedProposal.safeTxHash}`;
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const saved = [
    "saved",
    "missing",
    "remove",
    "clear",
    "preflight-clear",
    "local-existing",
    "same-hash",
    "account-switch",
  ].includes(scenario);
  const initialActivity = scenario === "local-existing" ? localActivity([localPage()]) : undefined;
  await context.addInitScript(
    ({
      bookmarks: savedBookmarks,
      saved: hasBookmark,
      activity,
      origin: expectedOrigin,
      abortPath,
    }) => {
      if (location.origin !== expectedOrigin) return;
      if (abortPath) {
        const abortReasons: string[] = [];
        Object.defineProperty(window, "safuFixtureArchiveAbortReasons", { value: abortReasons });
        const originalFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const target = new URL(
            typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
            location.href,
          );
          const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
          if (target.origin === expectedOrigin && target.pathname === abortPath && signal) {
            const recorder = {
              record() {
                const reason: unknown = signal.reason;
                abortReasons.push(
                  typeof reason === "object" &&
                    reason !== null &&
                    "name" in reason &&
                    typeof reason.name === "string"
                    ? reason.name
                    : typeof reason,
                );
              },
            };
            if (signal.aborted) recorder.record();
            else signal.addEventListener("abort", recorder.record, { once: true });
          }
          return originalFetch(input, init);
        };
      }
      if (hasBookmark) localStorage.setItem("safu.saved-safes.v1", savedBookmarks);
      if (activity) localStorage.setItem("safu.safe-activity.v1", activity);
      let requests = 0;
      Object.defineProperty(window, "safuFixtureWalletCalls", {
        get() {
          return requests;
        },
      });
      Object.defineProperty(window, "ethereum", {
        value: {
          request() {
            requests++;
            throw new Error("Unexpected wallet request");
          },
        },
      });
    },
    {
      bookmarks: scenario === "account-switch" ? switchBookmarks : bookmarks,
      saved,
      activity: initialActivity,
      origin,
      abortPath: cancellationScenarios.has(scenario)
        ? `/api/retained-imports/transactions/${selectedProposal.safeTxHash}`
        : undefined,
    },
  );
  const calls: string[] = [];
  const provenanceWidths: {
    disclosure: "source" | "review";
    viewport: number;
    document: number;
    addedApiCalls: number;
  }[] = [];
  let deliveredEvidence: ReturnType<typeof evidence> | undefined;
  let release: (() => void) | undefined;
  const held = new Promise<void>((done) => {
    release = done;
  });
  const gated = [
    "saved",
    "generation",
    "epoch",
    "remove",
    "navigate",
    "hidden",
    "same-hash",
    "account-switch",
  ].includes(scenario);
  let fetched: (() => void) | undefined;
  const started = new Promise<void>((done) => {
    fetched = done;
  });
  let indexed: (() => void) | undefined;
  const indexStarted = new Promise<void>((done) => {
    indexed = done;
  });
  let inspectionStarted: (() => void) | undefined;
  const inspected = new Promise<void>((done) => {
    inspectionStarted = done;
  });
  let releaseInspection: (() => void) | undefined;
  const inspectionHeld = new Promise<void>((done) => {
    releaseInspection = done;
  });
  let allowInspection = false;
  let requestAborted = false;
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  context.on("requestfailed", (request) => {
    if (request.url().includes("/api/retained-imports/")) requestAborted = true;
  });
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      external.push(url.href);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    calls.push(url.pathname);
    assert.ok(calls.length < 40, "Bounded request campaign");
    if (url.pathname === "/api/chains")
      return route.fulfill({
        headers: scenario === "absent" ? {} : { "X-Safu-Retained-Imports": "1" },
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
    if (url.pathname === "/api/safe") {
      const requestedSafe = url.searchParams.get("address");
      assert.ok(requestedSafe === safe || requestedSafe === otherSafe);
      return route.fulfill({
        json: {
          chainId: 31337,
          safe: requestedSafe,
          blockNumber: "123",
          version: "1.5.0",
          nonce: requestedSafe === safe ? "7" : "9",
          owners: [owner.address],
          threshold: 1,
        },
      });
    }
    if (url.pathname === "/api/balance") {
      const requestedSafe = url.searchParams.get("address");
      assert.ok(requestedSafe === safe || requestedSafe === otherSafe);
      return route.fulfill({
        json: {
          chainId: 31337,
          safe: requestedSafe,
          blockNumber: "123",
          balance: "1000000000000000000",
        },
      });
    }
    if (url.pathname === "/api/token-discovery")
      return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
    if (url.pathname.startsWith("/api/retained-imports/transactions/")) {
      assert.equal(request.method(), "GET");
      assert.equal(
        url.pathname,
        `/api/retained-imports/transactions/${selectedProposal.safeTxHash}`,
      );
      assert.equal(url.searchParams.get("safe"), safe);
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("offset"), "0");
      fetched?.();
      if (gated) await held;
      if (scenario === "missing")
        return route.fulfill({
          status: 404,
          json: { error: { code: "not_found", message: "No retained observations" } },
        });
      if (scenario === "gone")
        return route.fulfill({
          status: 410,
          json: { error: { code: "gone", message: "Expired" } },
        });
      if (scenario === "outage")
        return route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "Unavailable" } },
        });
      const data = evidence(selectedProposal, selectedApprovals, scenario === "refresh-one-page");
      deliveredEvidence = data;
      if (scenario === "corrupt") data.proposal.transaction.value = "999";
      if (scenario === "expired")
        data.observations.forEach((entry) => {
          entry.expiresAt = new Date(Date.now() - 1).toISOString();
        });
      await route.fulfill({ json: data }).catch(() => undefined);
      return;
    }
    if (url.pathname === "/api/safe-import") {
      indexed?.();
      return route.fulfill({ json: unsupportedSafeImportFixture(url) });
    }
    if (url.pathname === "/api/proposal/inspect") {
      assert.ok(allowInspection, "Cold link must not auto-inspect");
      assert.deepEqual(parseProposal(request.postDataJSON()), selectedProposal);
      inspectionStarted?.();
      if (scenario === "review-generation") await inspectionHeld;
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          blockNumber: "124",
          version: "1.5.0",
          nonce: "7",
          owners: [owner.address],
          threshold: 1,
          contractHash: selectedProposal.safeTxHash,
          nonceMatches: true,
        },
      });
    }
    throw new Error(`Unexpected ${request.method()} ${url.pathname}`);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const holder = scenario === "preflight-clear" ? await context.newPage() : undefined;
  const peer = scenario === "same-hash" ? await context.newPage() : undefined;
  if (holder) {
    await holder.goto(`${origin}/fixture-empty`);
    await holder.evaluate(async () => {
      let unlock: (() => void) | undefined;
      const pending = new Promise<void>((done) => {
        unlock = done;
      });
      Reflect.set(window, "releaseRetainedLock", () => unlock?.());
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
    await page.bringToFront();
  }
  if (peer) {
    await peer.goto(`${origin}/fixture-empty`);
    await page.bringToFront();
  }
  try {
    await page.goto(`${origin}${selectedDetail}`);
    await page.getByTestId("safe-context").waitFor();
    if (scenario === "preflight-clear" && holder) {
      await page.getByTestId("retained-transaction-loading").waitFor();
      await page.waitForFunction(async () => {
        for (const lock of (await navigator.locks.query()).pending ?? [])
          if (lock.name === "safu.safe-activity") return true;
        return false;
      });
      const queued = await holder.evaluate(
        async () =>
          (await navigator.locks.query()).pending?.filter(
            (lock) => lock.name === "safu.safe-activity",
          ).length ?? 0,
      );
      assert.ok(queued >= 1, "Archive preflight waits behind the real native storage lock");
      await page.evaluate(
        ({ safe: scopeSafe }) => {
          const value = JSON.stringify({
            schemaVersion: "safu.safe-activity.v3",
            generation: "legacy",
            pages: [],
            scopes: [
              {
                chainId: 31337,
                safe: scopeSafe,
                epoch: "66666666-6666-4666-8666-666666666666",
                automatic: false,
              },
            ],
          });
          localStorage.setItem("safu.safe-activity.v1", value);
          window.dispatchEvent(
            new StorageEvent("storage", { key: "safu.safe-activity.v1", newValue: value }),
          );
        },
        { safe },
      );
      await holder.evaluate(() => {
        const unlock: unknown = Reflect.get(window, "releaseRetainedLock");
        if (typeof unlock === "function") unlock();
      });
      await page.getByTestId("retained-transaction-loading").waitFor({ state: "hidden" });
      assert.equal(
        calls.filter((path) => path.startsWith("/api/retained-imports/")).length,
        0,
        "A scope cleared during preflight cannot initiate a new archive read",
      );
      assert.equal(await page.getByTestId("retained-transaction").count(), 0);
    } else if (scenario === "absent") {
      await page.getByTestId("transaction-unavailable").waitFor();
      assert.equal(calls.filter((path) => path.startsWith("/api/retained-imports/")).length, 0);
    } else if (scenario === "local-existing") {
      const row = page.getByTestId("safe-activity-row");
      await row.waitFor();
      assert.equal(await page.getByTestId("retained-transaction").count(), 0);
      assert.equal(
        calls.filter((path) => path.startsWith("/api/retained-imports/")).length,
        0,
        "Existing exact local evidence wins without an archive lookup",
      );
      const localTimes = await row
        .locator("time")
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("datetime")));
      assert.ok(localTimes.length > 0, "The exact local source observation remains visible");
      assert.deepEqual([...new Set(localTimes)], ["2026-10-17T11:58:00.000Z"]);
    } else {
      let startTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          started,
          new Promise<never>((_, reject) => {
            startTimer = setTimeout(
              () => reject(new Error(`Retained request did not start (${engine}/${scenario})`)),
              10_000,
            );
          }),
        ]);
      } finally {
        clearTimeout(startTimer);
      }
      assert.equal(
        calls.filter((path) => path === "/api/safe-import").length,
        0,
        "Exact retained read precedes index work",
      );
      if (gated) {
        await page.getByTestId("retained-transaction-loading").waitFor();
        assert.equal(
          await page.getByTestId("transaction-unavailable").count(),
          0,
          "Do not report unavailable while exact recovery is still loading",
        );
        const archiveAbort = cancellationScenarios.has(scenario)
          ? context.waitForEvent("requestfailed", {
              predicate: (request) =>
                request.method() === "GET" &&
                new URL(request.url()).pathname ===
                  `/api/retained-imports/transactions/${selectedProposal.safeTxHash}`,
              timeout: 10_000,
            })
          : undefined;
        void archiveAbort?.catch(() => undefined);
        if (scenario === "generation" || scenario === "epoch")
          await page.evaluate(
            ({ safe: scopeSafe, scenario: caseName }) => {
              const value = JSON.stringify({
                schemaVersion: "safu.safe-activity.v3",
                generation:
                  caseName === "generation" ? "33333333-3333-4333-8333-333333333333" : "legacy",
                pages: [],
                scopes: [
                  {
                    chainId: 31337,
                    safe: scopeSafe,
                    epoch: caseName === "epoch" ? "44444444-4444-4444-8444-444444444444" : "legacy",
                    automatic: false,
                  },
                ],
              });
              localStorage.setItem("safu.safe-activity.v1", value);
              window.dispatchEvent(
                new StorageEvent("storage", { key: "safu.safe-activity.v1", newValue: value }),
              );
            },
            { safe, scenario },
          );
        if (scenario === "remove")
          await page.evaluate(() => {
            localStorage.removeItem("safu.saved-safes.v1");
            window.dispatchEvent(
              new StorageEvent("storage", { key: "safu.saved-safes.v1", newValue: null }),
            );
          });
        if (scenario === "navigate")
          await page.getByRole("link", { name: "Assets", exact: true }).click();
        if (scenario === "same-hash") {
          const replacement = localActivity(
            [localPage(proposal, approvals, "2026-10-17T11:59:00.000Z")],
            "99999999-9999-4999-8999-999999999999",
          );
          assert.ok(peer);
          await peer.evaluate((raw) => {
            localStorage.setItem("safu.safe-activity.v1", raw);
          }, replacement);
        }
        if (scenario === "account-switch") {
          await page.getByTestId("account-switcher").click();
          await page
            .locator(`[data-testid=safe-picker-option][data-safe-address="${otherSafe}"]`)
            .click();
          await page.waitForURL(`${origin}/safes/31337/${otherSafe}`);
          await page.getByTestId("safe-context").waitFor();
        }
        if (scenario === "hidden")
          await page.evaluate(() => {
            Object.defineProperty(document, "visibilityState", {
              configurable: true,
              value: "hidden",
            });
            document.dispatchEvent(new Event("visibilitychange"));
            const reasons: unknown = Reflect.get(window, "safuFixtureArchiveAbortReasons");
            if (!Array.isArray(reasons) || reasons.length !== 1 || reasons[0] !== "AbortError")
              throw new Error(
                `Hiding the document must synchronously abort the retained lookup: ${JSON.stringify(reasons)}`,
              );
          });
        if (archiveAbort) {
          await archiveAbort;
          assert.equal(deliveredEvidence, undefined, "Archive response stays held until abort");
          assert.deepEqual(
            await page.evaluate(() => Reflect.get(window, "safuFixtureArchiveAbortReasons")),
            ["AbortError"],
            `Scope cancellation must abort the held fetch before its timeout (${engine}/${scenario})`,
          );
        }
        release?.();
      }
      if (
        ["generation", "epoch", "remove", "navigate", "hidden", "account-switch"].includes(scenario)
      ) {
        if (scenario !== "navigate")
          await page.getByTestId("retained-transaction-loading").waitFor({ state: "hidden" });
        assert.equal(
          await page.getByTestId("retained-transaction").count(),
          0,
          `Scope cancellation must not admit retained evidence (${engine}/${scenario})`,
        );
        if (scenario === "account-switch") {
          assert.equal(new URL(page.url()).pathname, `/safes/31337/${otherSafe}`);
          assert.match(
            await page.getByTestId("safe-context").innerText(),
            /Other/,
            "The selected Safe completes its ordinary fresh account read and replaces old context",
          );
          assert.equal(await page.getByTestId("safe-nonce").innerText(), "9");
          assert.equal(calls.filter((path) => path === "/api/proposal/inspect").length, 0);
        }
      } else if (scenario === "same-hash") {
        const row = page.getByTestId("safe-activity-row");
        await row.waitFor();
        assert.equal(await page.getByTestId("retained-transaction").count(), 0);
        const replacementTimes = await row
          .locator("time")
          .evaluateAll((elements) => elements.map((element) => element.getAttribute("datetime")));
        assert.ok(
          replacementTimes.length > 0,
          "A same-hash local replacement wins with its current source metadata",
        );
        assert.deepEqual([...new Set(replacementTimes)], ["2026-10-17T11:59:00.000Z"]);
      } else if (["missing", "gone", "outage", "corrupt", "expired"].includes(scenario)) {
        await page.getByTestId("transaction-unavailable").waitFor();
        await page.getByTestId("retained-transaction-loading").waitFor({ state: "hidden" });
        assert.equal(await page.getByTestId("retained-transaction").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Review for signing" }).count(), 0);
        if (saved) await indexStarted;
      } else {
        const panel = page.getByTestId("retained-transaction");
        await panel.waitFor();
        assert.equal(
          (await panel.locator(":scope > .section-heading > h2").innerText()).trim(),
          `#${selectedProposal.transaction.nonce} · ${scenario === "delegate" ? "Delegatecall" : "Send"}`,
        );
        assert.match(await panel.innerText(), /2 imported approval candidates/);
        assert.doesNotMatch(
          await panel.innerText(),
          /Retained source evidence|Partial view/,
          "Technical provenance stays secondary",
        );
        if (scenario === "refund")
          assert.equal(await page.getByTestId("retained-refund-warning").isVisible(), true);
        if (scenario === "delegate")
          assert.match(await panel.innerText(), /Delegatecall runs target code using the Safe/);
        assert.ok(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
          "Closed details fit the viewport",
        );
        assert.equal(await page.getByTestId("transaction-review").count(), 0);
        assert.equal(
          calls.filter((path) => path === "/api/proposal/inspect" || path === "/api/safe-import")
            .length,
          0,
        );
        assert.equal(
          await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
          null,
        );
        const observations = page.getByTestId("retained-observations");
        assert.equal(await observations.getAttribute("open"), null);
        const beforeSourceDisclosure = calls.length;
        await observations.locator("summary").first().click();
        assert.match(
          await observations.innerText(),
          scenario === "refresh-one-page"
            ? /Retained source evidence · 1 observations.*Capture cancelled · Source page reported more rows/s
            : /2 observations.*Partial view/s,
        );
        assert.ok(deliveredEvidence);
        assert.deepEqual(
          await observations.locator("pre").allTextContents(),
          deliveredEvidence.observations.map((observation) =>
            JSON.stringify(observation.record.source, null, 2),
          ),
          "Source evidence bytes remain complete when wrapped",
        );
        if (scenario === "refresh-one-page")
          assert.doesNotMatch(await observations.innerText(), new RegExp(sourceTransactionHash));
        else assert.match(await observations.innerText(), new RegExp(sourceTransactionHash));
        const sourceLayout = await page.evaluate(() => ({
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
        }));
        assert.ok(
          sourceLayout.document <= sourceLayout.viewport + 1,
          `Open source observations fit ${width}px: ${sourceLayout.document}px document`,
        );
        assert.equal(
          calls.length,
          beforeSourceDisclosure,
          "Revealing source evidence makes no API request",
        );
        provenanceWidths.push({
          disclosure: "source",
          ...sourceLayout,
          addedApiCalls: calls.length - beforeSourceDisclosure,
        });
        if (width <= 390)
          await page.screenshot({
            path: resolve(outputDirectory, `${engine}-${width}-open-source.png`),
            fullPage: true,
          });
        assert.equal(
          await observations.getByText("Pending when captured", { exact: true }).count(),
          1,
        );
        assert.equal(
          await observations.getByText("Execution reported by source", { exact: true }).count(),
          scenario === "refresh-one-page" ? 0 : 1,
        );
        await observations.locator("summary").first().click();
        await page.screenshot({
          path: resolve(outputDirectory, `${engine}-${width}-${scenario}.png`),
          fullPage: true,
        });
        if (scenario === "clear") {
          await observations.locator("summary").first().click();
          await page.getByRole("button", { name: "Clear local snapshot", exact: true }).click();
          await panel.waitFor({ state: "hidden" });
          await page.waitForFunction(() => localStorage.getItem("safu.safe-activity.v1") !== null);
          const stored = await page.evaluate(() =>
            JSON.parse(localStorage.getItem("safu.safe-activity.v1") ?? "null"),
          );
          assert.equal(stored.scopes[0].automatic, false);
          await page.reload();
          await page.getByTestId("safe-context").waitFor();
          assert.equal(calls.filter((path) => path.startsWith("/api/retained-imports/")).length, 1);
        } else {
          allowInspection = true;
          await page.getByRole("button", { name: "Review for signing", exact: true }).click();
          if (scenario === "review-generation") {
            await inspected;
            await page.evaluate(() => {
              const value = JSON.stringify({
                schemaVersion: "safu.safe-activity.v3",
                generation: "55555555-5555-4555-8555-555555555555",
                pages: [],
                scopes: [],
              });
              localStorage.setItem("safu.safe-activity.v1", value);
              window.dispatchEvent(
                new StorageEvent("storage", { key: "safu.safe-activity.v1", newValue: value }),
              );
            });
            releaseInspection?.();
            await panel.waitFor({ state: "hidden" });
            assert.equal(
              await page.getByTestId("transaction-review").count(),
              0,
              "A late fresh check cannot admit an old local generation",
            );
            assert.equal(calls.filter((path) => path === "/api/proposal/inspect").length, 1);
          } else {
            await page.getByTestId("transaction-review").waitFor();
            assert.equal(
              await page.getByTestId("proposal-hash").innerText(),
              selectedProposal.safeTxHash,
            );
            assert.match(await page.getByTestId("approval-count").innerText(), /1.*1/);
            assert.equal(
              await page.getByTestId("collected-approval").count(),
              2,
              "Both locally valid signature records remain available",
            );
            assert.equal(
              await page.getByText(" · Not a current owner; excluded", { exact: false }).count(),
              1,
              "Nonowner cannot contribute to current quorum",
            );
            const raw = page.getByTestId("transaction-data-disclosure");
            await raw.locator("summary").first().click();
            assert.equal(
              await page.getByTestId("review-value").innerText(),
              proposal.transaction.value,
            );
            assert.equal(await page.getByTestId("review-nonce").innerText(), "7");
            const retainedReview = page.getByTestId("retained-review-evidence");
            assert.equal(await retainedReview.count(), 1);
            assert.equal(await retainedReview.getAttribute("open"), null);
            const beforeReviewDisclosure = calls.length;
            await retainedReview.locator("summary").first().click();
            assert.ok(deliveredEvidence);
            const reviewEvidenceText = await retainedReview.locator("pre").textContent();
            assert.ok(reviewEvidenceText);
            assert.deepEqual(
              JSON.parse(reviewEvidenceText),
              deliveredEvidence.observations,
              "Complete observations and genuine candidate signature bytes remain available in Review",
            );
            const reviewLayout = await page.evaluate(() => ({
              viewport: innerWidth,
              document: document.documentElement.scrollWidth,
            }));
            assert.ok(
              reviewLayout.document <= reviewLayout.viewport + 1,
              `Open review evidence fits ${width}px: ${reviewLayout.document}px document`,
            );
            assert.equal(
              calls.length,
              beforeReviewDisclosure,
              "Revealing Review evidence makes no API request",
            );
            provenanceWidths.push({
              disclosure: "review",
              ...reviewLayout,
              addedApiCalls: calls.length - beforeReviewDisclosure,
            });
            if (width <= 390)
              await page.screenshot({
                path: resolve(outputDirectory, `${engine}-${width}-open-review.png`),
                fullPage: true,
              });
            assert.equal(
              await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1")),
              null,
            );
          }
        }
      }
      assert.equal(
        calls.filter((path) => path.startsWith("/api/retained-imports/")).length,
        1,
        "No automatic pagination or retry loop",
      );
      if (cancellationScenarios.has(scenario))
        assert.equal(
          requestAborted,
          true,
          `The held archive request is cancelled after scope loss (${engine}/${scenario})`,
        );
    }
    if (!saved)
      assert.equal(
        await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
        null,
        "Public URL never bookmarks a Safe",
      );
    assert.equal(await page.evaluate(() => localStorage.getItem("safu.submission.v1")), null);
    const requests = await page.evaluate(() => Reflect.get(window, "safuFixtureWalletCalls"));
    assert.equal(requests, 0, JSON.stringify({ scenario, errors }));
    walletCalls += requests;
    if (scenario === "refresh-one-page")
      assert.deepEqual(
        calls,
        [
          "/api/chains",
          "/api/safe",
          "/api/balance",
          `/api/retained-imports/transactions/${selectedProposal.safeTxHash}`,
          "/api/proposal/inspect",
        ],
        "One-page cold evidence does not crawl source, create a job, or invent history",
      );
    results.push({ engine, scenario, width, calls, requestAborted, provenanceWidths });
  } finally {
    release?.();
    releaseInspection?.();
    await peer?.close();
    await context.close();
  }
}
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await engine.launch(engine === chromium ? { channel: "chromium" } : {});
    try {
      await serial(
        [
          "preflight-clear",
          "local-existing",
          "same-hash",
          "account-switch",
          "unsaved",
          "refresh-one-page",
          "provenance-320",
          "delegate",
          "refund",
          "review-generation",
          "saved",
          "clear",
          "absent",
          "missing",
          "gone",
          "outage",
          "corrupt",
          "expired",
          "generation",
          "epoch",
          "remove",
          "navigate",
          "hidden",
        ],
        (scenario) =>
          run(
            browser,
            engine.name(),
            scenario,
            scenario === "unsaved" || scenario === "refresh-one-page"
              ? 390
              : scenario === "provenance-320"
                ? 320
                : 1280,
          ),
      );
    } finally {
      await browser.close();
    }
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal(walletCalls, 0);
  assert.deepEqual(await readFile(resolve(dist, `.${entryPath}`)), bundle);
  const report = {
    dist,
    producer: { entry: entryPath, sha256: createHash("sha256").update(bundle).digest("hex") },
    results,
    errors,
    external,
    walletCalls,
  };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
