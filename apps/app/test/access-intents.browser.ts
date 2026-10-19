import { openTransactionAction } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Locator, type Page } from "playwright";
import { createProposal, parseProposal, safeTransactionSchema, safeTypedData } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_ACCESS_INTENTS_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_ACCESS_INTENTS_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_ACCESS_INTENTS_REPORT outside the repository");
const outputDirectory = dirname(output);
await mkdir(outputDirectory, { recursive: true });
const index = await readFile(resolve(dist, "index.html"));
const entry = index.toString().match(/src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"/)?.[1];
assert.ok(entry);
const bundle = await readFile(resolve(dist, `.${entry}`));
const safe = "0x1111111111111111111111111111111111111111",
  target = "0x2222222222222222222222222222222222222222";
const signer = privateKeyToAccount(numberToHex(1, { size: 32 }));
const vectors = z
  .record(z.string(), z.object({ data: safeTransactionSchema.shape.data }))
  .parse(
    JSON.parse(
      await readFile(
        resolve(project, "packages/core/test/fixtures/administrative-intents.json"),
        "utf8",
      ),
    ),
  );
const definitions = [
  { key: "transfer", title: "Request ownership transfer", text: "pending two-step transfer" },
  {
    key: "renounceOwnership",
    title: "Request ownership renunciation",
    text: "owner-only functionality may become unavailable",
  },
  { key: "accept", title: "Request ownership acceptance", text: "execution caller" },
  { key: "grant", title: "Request role grant", text: "0xa5a5a5a5" },
  { key: "revoke", title: "Request role revocation", text: "0xa5a5a5a5" },
  { key: "renounceRole", title: "Request role renunciation", text: "effective caller" },
  {
    key: "transferZero",
    title: "Request ownership transfer",
    text: "may cancel a pending two-step transfer or be rejected",
  },
  {
    key: "grant",
    title: "Delegatecall: Request role grant",
    text: "Delegatecall runs target code using the Safe",
  },
];
const calls = await Promise.all(
  definitions.map(async (definition, position) => {
    const data = vectors[definition.key]?.data;
    assert.ok(data);
    const proposal = createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to: target,
        value: "0",
        data,
        operation: position === 7 ? 1 : 0,
        nonce: "7",
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    });
    const approval = {
      owner: signer.address,
      signature: await signer.signTypedData(safeTypedData(proposal)),
    };
    return { ...definition, proposal, approval };
  }),
);
const pages = Array.from({ length: 4 }, (_, page) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind: "pending",
    offset: page * 2,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: calls.slice(page * 2, page * 2 + 2).map(({ proposal, approval }) => ({
      proposal,
      approvalCandidates: [approval],
      examinedApprovals: 1,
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
    })),
    examined: 2,
    rejected: 0,
    duplicates: 0,
    nextOffset: page === 3 ? null : page * 2 + 2,
    hasMore: page !== 3,
  }),
);
const bookmarks = JSON.stringify({
  schemaVersion: "safu.saved-safes.v1",
  safes: [{ chainId: 31337, safe, name: "Access fixture" }],
});
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v3",
  generation: "legacy",
  pages,
  scopes: [{ chainId: 31337, safe, epoch: "legacy", automatic: false }],
});
const base = `/safes/31337/${safe}`;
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
let walletRequests = 0;
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
type PointerSnapshot = {
  href: string | null;
  ariaExpanded: string | null;
  rowExpanded: string | null;
  url: string;
};
async function pointerSnapshot(page: Page, row: Locator): Promise<PointerSnapshot> {
  const summary = row.getByTestId("toggle-activity-summary");
  return {
    href: await summary.getAttribute("href"),
    ariaExpanded: await summary.getAttribute("aria-expanded"),
    rowExpanded: await row.getAttribute("data-expanded"),
    url: page.url(),
  };
}
function boundedFailure(failure: unknown) {
  return (failure instanceof Error ? `${failure.name}: ${failure.message}` : String(failure)).slice(
    0,
    512,
  );
}
async function run(
  browser: Browser,
  engine: string,
  width: number,
  mode: "queue" | "direct" | "cold",
) {
  const context = await browser.newContext({ viewport: { width, height: 960 } });
  const ledger: { method: string; path: string }[] = [];
  await context.exposeFunction("accessWallet", () => {
    walletRequests++;
    throw new Error("No wallet permission in parsing flow");
  });
  await context.addInitScript(
    ({ source, saved, mode: initialMode, expectedOrigin }) => {
      if (location.origin !== expectedOrigin) return;
      if (initialMode === "queue") localStorage.setItem("safu.saved-safes.v1", saved);
      if (initialMode !== "cold") localStorage.setItem("safu.safe-activity.v1", source);
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request() {
          const bridge: unknown = Reflect.get(window, "accessWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge();
        },
      });
    },
    { source: activity, saved: bookmarks, mode, expectedOrigin: origin },
  );
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  let allowInspection = false;
  await context.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      external.push(url.href);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    ledger.push({ method: request.method(), path: url.pathname });
    if (url.pathname === "/api/chains")
      return route.fulfill({
        ...(mode === "cold" ? { headers: { "X-Safu-Retained-Imports": "1" } } : {}),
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
    if (url.pathname === "/api/safe")
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          version: "1.5.0",
          blockNumber: "123",
          nonce: "7",
          owners: [signer.address],
          threshold: 1,
        },
      });
    if (url.pathname === "/api/balance")
      return route.fulfill({ json: { chainId: 31337, safe, blockNumber: "123", balance: "0" } });
    if (url.pathname.startsWith("/api/retained-imports/transactions/")) {
      assert.equal(mode, "cold");
      assert.equal(url.searchParams.get("safe"), safe);
      assert.equal(url.searchParams.get("chainId"), "31337");
      assert.equal(url.searchParams.get("offset"), "0");
      const call = calls.find((candidate) => url.pathname.endsWith(candidate.proposal.safeTxHash));
      assert.ok(call);
      const page = pages.find((candidate) =>
        candidate.rows.some((row) => row.proposal.safeTxHash === call.proposal.safeTxHash),
      );
      assert.ok(page);
      const row = page.rows.find(
        (candidate) => candidate.proposal.safeTxHash === call.proposal.safeTxHash,
      );
      assert.ok(row);
      return route.fulfill({
        json: {
          schemaVersion: "safu.retained-transaction.v1",
          scope: { chainId: 31337, safe },
          proposal: call.proposal,
          offset: 0,
          observations: [
            {
              captureId: "11111111-1111-4111-8111-111111111111",
              captureState: "complete",
              expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
              kind: "pending",
              offset: page.offset,
              retrievedAt: page.retrievedAt,
              hasMore: page.hasMore,
              record: { ...row, proposal: call.proposal.safeTxHash },
            },
          ],
          nextOffset: null,
        },
      });
    }
    if (url.pathname === "/api/proposal/inspect") {
      assert.ok(allowInspection, "Parsing does not initiate fresh inspection automatically");
      const input = parseProposal(request.postDataJSON());
      assert.ok(calls.some((call) => call.proposal.safeTxHash === input.safeTxHash));
      return route.fulfill({
        json: {
          chainId: 31337,
          safe,
          version: "1.5.0",
          blockNumber: "124",
          nonce: "7",
          owners: [signer.address],
          threshold: 1,
          contractHash: input.safeTxHash,
          nonceMatches: input.transaction.nonce === "7",
        },
      });
    }
    throw new Error(`Unexpected parsing request ${request.method()} ${url.pathname}`);
  });
  const page = await context.newPage();
  await page.addInitScript({
    content: `(() => {
      const key = "__safuAccessInteractionTrace";
      const describe = (value) => {
        if (!(value instanceof Element)) return null;
        const row = value.closest('[data-testid="safe-activity-row"]');
        return {
          tag: value.tagName,
          testId: value.getAttribute("data-testid"),
          rowHash: row?.getAttribute("data-proposal-hash") ?? null,
          text: (value.textContent ?? "").trim().replace(/\\s+/g, " ").slice(0, 96),
        };
      };
      const record = (value) => {
        const trace = Reflect.get(window, key);
        if (!Array.isArray(trace)) return;
        trace.push(value);
        if (trace.length > 24) trace.splice(0, trace.length - 24);
      };
      Reflect.set(window, key, []);
      for (const type of ["pointerdown", "pointerup", "click"])
        for (const [phase, capture] of [
          ["capture", true],
          ["bubble", false],
        ])
          document.addEventListener(
            type,
            (event) => {
              const pointer = event instanceof MouseEvent ? event : null;
              record({
                kind: "event",
                type,
                phase,
                defaultPrevented: event.defaultPrevented,
                target: describe(event.target),
                activeElement: describe(document.activeElement),
                path: event
                  .composedPath()
                  .slice(0, 8)
                  .map((entry) => describe(entry)),
                clientX: pointer?.clientX ?? null,
                clientY: pointer?.clientY ?? null,
                elementFromPoint: pointer
                  ? describe(document.elementFromPoint(pointer.clientX, pointer.clientY))
                  : null,
                scrollY,
              });
            },
            capture,
          );
      new MutationObserver((entries) => {
        for (const entry of entries) {
          if (!(entry.target instanceof Element)) continue;
          record({
            kind: "mutation",
            attribute: entry.attributeName,
            oldValue: entry.oldValue,
            newValue: entry.target.getAttribute("data-expanded"),
            target: describe(entry.target),
          });
        }
      }).observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["data-expanded"],
        attributeOldValue: true,
      });
    })();`,
  });
  page.setDefaultTimeout(10_000);
  try {
    await serial(calls, async (call) => {
      allowInspection = false;
      await page.goto(
        `${origin}${mode === "queue" ? `${base}/transactions/queue` : `${base}/transactions/${call.proposal.safeTxHash}`}`,
      );
      await page.getByTestId("safe-context").waitFor();
      const row =
        mode !== "cold"
          ? page.locator(
              `[data-testid="safe-activity-row"][data-proposal-hash="${call.proposal.safeTxHash}"]`,
            )
          : undefined;
      let beforePointer: PointerSnapshot | undefined;
      let afterPointer: PointerSnapshot | undefined;
      let interactionTrace: { records: unknown[]; events: number; mutations: number } | undefined;
      if (row) {
        await row.waitFor();
        assert.match(
          await row.innerText(),
          new RegExp(call.proposal.transaction.operation === 1 ? "Delegatecall" : call.title),
        );
        if (mode === "queue") {
          beforePointer = await pointerSnapshot(page, row);
          await page.evaluate(() => Reflect.set(window, "__safuAccessInteractionTrace", []));
          await row.getByTestId("toggle-activity-summary").click();
          afterPointer = await pointerSnapshot(page, row);
          interactionTrace = await page.evaluate(() => {
            const value = Reflect.get(window, "__safuAccessInteractionTrace");
            const records = Array.isArray(value) ? value.slice(-24) : [];
            return {
              records,
              events: records.filter(
                (record) =>
                  record && typeof record === "object" && Reflect.get(record, "kind") === "event",
              ).length,
              mutations: records.filter(
                (record) =>
                  record &&
                  typeof record === "object" &&
                  Reflect.get(record, "kind") === "mutation",
              ).length,
            };
          });
        }
      }
      const details = row
        ? row.getByTestId("transaction-intents")
        : page.getByTestId("retained-transaction");
      try {
        await details.waitFor();
      } catch (failure) {
        const diagnosticId = `${engine}-${width}-${mode}-${call.proposal.safeTxHash.slice(2, 10)}`;
        const captureFailures: string[] = [];
        const diagnostic: Record<string, unknown> = {
          schemaVersion: "safu.access-intents.wait-diagnostic.v1",
          engine,
          width,
          mode,
          key: call.key,
          hash: call.proposal.safeTxHash,
          beforePointer: beforePointer ?? null,
          afterPointer: afterPointer ?? null,
          interactionTrace: interactionTrace ?? null,
          originalFailure: failure instanceof Error ? failure.name : "unknown",
          finalUrl: page.url(),
          errorsCount: errors.length,
          existingErrors: errors.slice(-8).map((message) => message.slice(0, 256)),
          apiLedgerCount: ledger.length,
        };
        try {
          diagnostic.rowExpanded = row ? await row.getAttribute("data-expanded") : null;
        } catch (captureFailure) {
          captureFailures.push(`row:${boundedFailure(captureFailure)}`);
        }
        try {
          const detailsCount = await details.count();
          diagnostic.detailsCount = detailsCount;
          diagnostic.detailsVisible = detailsCount > 0 ? await details.first().isVisible() : false;
        } catch (captureFailure) {
          captureFailures.push(`details:${boundedFailure(captureFailure)}`);
        }
        try {
          diagnostic.fontStatus = await page.evaluate(() => document.fonts.status);
        } catch (captureFailure) {
          captureFailures.push(`fonts:${boundedFailure(captureFailure)}`);
        }
        try {
          diagnostic.refusalText = (
            await page
              .locator('[role="alert"], .message.error, .activity-review-error, .intent-refusal')
              .allInnerTexts()
          )
            .join("\n")
            .slice(0, 2048);
        } catch (captureFailure) {
          captureFailures.push(`refusal:${boundedFailure(captureFailure)}`);
        }
        try {
          await page.screenshot({
            path: resolve(outputDirectory, `${diagnosticId}-wait-failure.png`),
            fullPage: true,
          });
        } catch (captureFailure) {
          captureFailures.push(`screenshot:${boundedFailure(captureFailure)}`);
        }
        diagnostic.captureFailures = captureFailures;
        try {
          await writeFile(
            resolve(outputDirectory, `${diagnosticId}-wait-failure.json`),
            `${JSON.stringify(diagnostic, null, 2)}\n`,
          );
        } catch (captureFailure) {
          captureFailures.push(`write:${boundedFailure(captureFailure)}`);
        }
        console.error(
          JSON.stringify({
            accessIntentsWaitDiagnostic: {
              engine,
              width,
              mode,
              key: call.key,
              hash: call.proposal.safeTxHash,
              beforePointer,
              afterPointer,
              interactionEvents: interactionTrace?.events ?? 0,
              interactionMutations: interactionTrace?.mutations ?? 0,
              interactionTrace: interactionTrace?.records ?? [],
              finalUrl: diagnostic.finalUrl,
              rowExpanded: diagnostic.rowExpanded,
              detailsCount: diagnostic.detailsCount,
              detailsVisible: diagnostic.detailsVisible,
              fontStatus: diagnostic.fontStatus,
              errorsCount: diagnostic.errorsCount,
              apiLedgerCount: diagnostic.apiLedgerCount,
              captureFailures,
            },
          }),
        );
        throw failure;
      }
      assert.match(await (row ?? details).innerText(), new RegExp(call.text));
      assert.match(await details.innerText(), new RegExp(call.title));
      assert.doesNotMatch(await details.innerText(), /rather than this Safe/);
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "Decoded detail fits viewport",
      );
      assert.equal(
        ledger.filter(
          (request) =>
            request.path.includes("function-signatures") ||
            request.path.includes("contract-abi") ||
            request.path.includes("/safe-import"),
        ).length,
        0,
      );
      if (mode === "direct") {
        assert.ok(row);
        const inspectionsBefore = ledger.filter(
          (request) => request.path === "/api/proposal/inspect",
        ).length;
        await row.getByTestId("open-imported-proposal").click();
        await row
          .getByTestId("activity-review-error")
          .filter({ hasText: "This Safe is no longer saved." })
          .waitFor();
        assert.equal(
          ledger.filter((request) => request.path === "/api/proposal/inspect").length,
          inspectionsBefore,
          "An unsaved snapshot cannot initiate a fresh review inspection",
        );
        await openTransactionAction(page, "import-proposal-action");
        await page.getByText("Or paste transaction JSON", { exact: true }).click();
        await page.getByTestId("proposal-import").fill(JSON.stringify(call.proposal));
        allowInspection = true;
        await page.getByTestId("import-proposal").click();
      } else {
        allowInspection = true;
        if (row) await row.getByTestId("open-imported-proposal").click();
        else await page.getByRole("button", { name: "Review for signing", exact: true }).click();
      }
      await page.getByTestId("transaction-review").waitFor();
      const meaning = page.getByTestId("transaction-intents");
      assert.match(await meaning.innerText(), new RegExp(call.title));
      assert.match(await page.getByTestId("transaction-review").innerText(), new RegExp(call.text));
      const raw = page.getByTestId("transaction-data-disclosure");
      assert.equal(await raw.getAttribute("open"), null);
      await raw.locator("summary").first().click();
      assert.equal(
        await page.getByTestId("review-data").inputValue(),
        call.proposal.transaction.data,
      );
      assert.equal(await page.getByTestId("review-to").innerText(), target);
      assert.equal(await page.getByTestId("proposal-hash").innerText(), call.proposal.safeTxHash);
      const reviewedLayout = await page.evaluate(() => ({
        viewport: innerWidth,
        width: document.documentElement.scrollWidth,
        offenders: [...document.querySelectorAll("body *")]
          .filter(
            (element) =>
              element.getBoundingClientRect().right > innerWidth + 1 ||
              element.scrollWidth > element.clientWidth + 1,
          )
          .map((element) => ({
            tag: element.tagName,
            class: element.className,
            right: element.getBoundingClientRect().right,
            scroll: element.scrollWidth,
            client: element.clientWidth,
            text: element.textContent?.slice(0, 120),
          }))
          .slice(0, 15),
      }));
      if (reviewedLayout.width > reviewedLayout.viewport + 1) {
        await page.screenshot({ path: resolve(outputDirectory, "overflow.png"), fullPage: true });
        console.log(JSON.stringify({ call: call.key, mode, reviewedLayout }));
      }
      assert.ok(reviewedLayout.width <= reviewedLayout.viewport + 1, "Reviewed data fits viewport");
      if (mode !== "queue")
        assert.equal(await page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), null);
      if (call.key === "grant" && call.proposal.transaction.operation === 0)
        await page.screenshot({
          path: resolve(outputDirectory, `${engine}-${width}-${mode}-review.png`),
          fullPage: true,
        });
    });
    results.push({ engine, width, mode, requests: ledger, transactions: calls.length });
  } finally {
    await context.close();
  }
}
try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await engine.launch(engine === chromium ? { channel: "chromium" } : {});
    try {
      await serial([320, 390, 1280], (width) =>
        serial(
          process.env.SAFU_ADMIN_RETAINED_BROWSER === "1"
            ? (["queue", "direct", "cold"] as const)
            : (["queue", "direct"] as const),
          (mode) => run(browser, engine.name(), width, mode),
        ),
      );
    } finally {
      await browser.close();
    }
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.equal(walletRequests, 0);
  assert.deepEqual(await readFile(resolve(dist, `.${entry}`)), bundle);
  const report = {
    dist,
    producer: { entry, sha256: createHash("sha256").update(bundle).digest("hex") },
    results,
    errors,
    external,
    walletRequests,
  };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report));
} finally {
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
}
