import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import { createProposal, parseProposal, type SafeProposal } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { getAddress, numberToHex, zeroAddress, type Hex } from "viem";
import {
  unsupportedSafeImportFixture,
  unsupportedTokenDiscoveryFixture,
} from "./safe-import-fixture.js";

// Real built app and browser with synthetic public-shaped snapshots. This is not
// wallet acceptance, provider truth, public-chain inclusion, or a token effect proof.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const dist = resolve(process.env.SAFU_SEND_AGAIN_DIST ?? resolve(project, "apps/app/dist"));
const output = process.env.SAFU_SEND_AGAIN_REPORT;
if (!output || !isAbsolute(output) || !relative(project, output).startsWith(".."))
  throw new Error("Set SAFU_SEND_AGAIN_REPORT to an absolute directory outside the repository");
await mkdir(output, { recursive: true });

const safe = getAddress("0x1111111111111111111111111111111111111111");
const otherSafe = getAddress("0x5555555555555555555555555555555555555555");
const recipient = getAddress("0x2222222222222222222222222222222222222222");
const owner = getAddress("0x4444444444444444444444444444444444444444");
const token = getAddress("0x3333333333333333333333333333333333333333");
const transfer =
  `0xa9059cbb${recipient.slice(2).toLowerCase().padStart(64, "0")}${1234567n.toString(16).padStart(64, "0")}` as Hex;
function historical(
  to: typeof recipient,
  value: string,
  data: Hex,
  nonce: string,
  operation: 0 | 1 = 0,
) {
  return createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to,
      value,
      data,
      operation,
      safeTxGas: "700",
      baseGas: "800",
      gasPrice: "900",
      gasToken: owner,
      refundReceiver: owner,
      nonce,
    },
  });
}
const native = historical(recipient, "100000000000000001", "0x", "3");
const tokenCall = historical(token, "0", transfer, "4");
const failedNative = historical(recipient, "7", "0x", "5");
const delegated = historical(recipient, "0", "0x1234", "6", 1);
const pageSnapshot = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  chainId: 31337,
  safe,
  kind: "history",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: "2026-10-18T01:00:00Z",
  status: "ok",
  coverage: "source-page",
  rows: [native, tokenCall].map((proposal, index) => ({
    proposal,
    approvalCandidates: [],
    examinedApprovals: 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: true,
      isSuccessful: true,
      transactionHash: numberToHex(index + 20, { size: 32 }),
      blockNumber: String(100 + index),
      submissionDate: `2026-10-17T0${index}:00:00Z`,
      executionDate: `2026-10-17T1${index}:00:00Z`,
    },
  })),
  examined: 2,
  rejected: 0,
  duplicates: 0,
  nextOffset: 2,
  hasMore: true,
});
const refusedPageSnapshot = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  chainId: 31337,
  safe,
  kind: "history",
  offset: 2,
  source: "safe-transaction-service",
  retrievedAt: "2026-10-18T01:00:00Z",
  status: "ok",
  coverage: "source-page",
  rows: [failedNative, delegated].map((proposal, index) => ({
    proposal,
    approvalCandidates: [],
    examinedApprovals: 0,
    invalidApprovals: 0,
    unsupportedApprovals: 0,
    source: {
      isExecuted: true,
      isSuccessful: index !== 0,
      transactionHash: numberToHex(index + 30, { size: 32 }),
      blockNumber: String(110 + index),
      submissionDate: `2026-10-16T0${index}:00:00Z`,
      executionDate: `2026-10-16T1${index}:00:00Z`,
    },
  })),
  examined: 2,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
});
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v3",
  generation: "legacy",
  pages: [pageSnapshot, refusedPageSnapshot],
  scopes: [{ chainId: 31337, safe, epoch: "legacy", automatic: false }],
});

const index = await readFile(resolve(dist, "index.html"));
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const file = resolve(dist, `.${path}`);
  if (relative(dist, file).startsWith("..")) return void response.writeHead(400).end();
  try {
    const body = await readFile(file);
    response
      .writeHead(200, {
        "Content-Type":
          (
            {
              ".html": "text/html",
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
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const serverAddress = server.address();
assert.ok(serverAddress && typeof serverAddress !== "string");
const origin = `http://127.0.0.1:${serverAddress.port}`;
const errors: string[] = [];
const external: string[] = [];
const walletCalls: unknown[] = [];
const reports: unknown[] = [];

async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}

async function setSourceSuccess(page: Page, sourceHash: Hex, successful: boolean) {
  await page.evaluate(
    ({ hash, success }) => {
      const key = "safu.safe-activity.v1";
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (!stored || typeof stored !== "object") throw new Error("Missing activity store");
      const pages: unknown = Reflect.get(stored, "pages");
      if (!Array.isArray(pages)) throw new Error("Missing activity pages");
      const rows = pages.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const value: unknown = Reflect.get(entry, "rows");
        return Array.isArray(value) ? value : [];
      });
      const row = rows.find((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const proposal: unknown = Reflect.get(entry, "proposal");
        return (
          proposal !== null &&
          typeof proposal === "object" &&
          Reflect.get(proposal, "safeTxHash") === hash
        );
      });
      if (!row || typeof row !== "object") throw new Error("Missing source row");
      const source: unknown = Reflect.get(row, "source");
      if (!source || typeof source !== "object") throw new Error("Missing source evidence");
      Reflect.set(source, "isSuccessful", success);
      localStorage.setItem(key, JSON.stringify(stored));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    },
    { hash: sourceHash, success: successful },
  );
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
          const context = await browser.newContext({ viewport: { width, height: 900 } });
          const ledger: { method: string; path: string }[] = [];
          const inspected: SafeProposal[] = [];
          let safeReads = 0;
          let holdNextInspection = false;
          let releaseInspection: (() => void) | undefined;
          let markInspectionStarted: (() => void) | undefined;
          const inspectionStarted = new Promise<void>((resolveStarted) => {
            markInspectionStarted = resolveStarted;
          });
          let holdNextAccountSafe = false;
          let releaseAccountSafe: (() => void) | undefined;
          let markAccountSafeStarted: (() => void) | undefined;
          const accountSafeStarted = new Promise<void>((resolveStarted) => {
            markAccountSafeStarted = resolveStarted;
          });
          await context.exposeFunction("recordSendAgainWallet", (input: unknown) => {
            walletCalls.push(input);
            throw new Error("Send again must not call a wallet");
          });
          await context.addInitScript(
            ({ origin: expectedOrigin, activity: seededActivity, safe: selectedSafe, other }) => {
              if (location.origin !== expectedOrigin) return;
              localStorage.setItem("safu.safe-activity.v1", seededActivity);
              localStorage.setItem(
                "safu.saved-safes.v1",
                JSON.stringify({
                  schemaVersion: "safu.saved-safes.v1",
                  safes: [
                    { chainId: 31337, safe: selectedSafe, name: "Treasury" },
                    { chainId: 31337, safe: other, name: "Operations" },
                  ],
                }),
              );
              Reflect.set(window, "ethereum", {
                on() {},
                removeListener() {},
                request(input: unknown) {
                  const record: unknown = Reflect.get(window, "recordSendAgainWallet");
                  if (typeof record !== "function") throw new Error("Missing wallet call recorder");
                  return record(input);
                },
              });
              const safeControl: {
                active: boolean;
                started: boolean;
                reject: ((reason?: unknown) => void) | undefined;
                arm(): void;
                release(): void;
              } = {
                active: false,
                started: false,
                reject: undefined,
                arm() {
                  this.active = true;
                  this.started = false;
                  this.reject = undefined;
                },
                release() {
                  this.reject?.(new DOMException("Controlled stale Safe response", "AbortError"));
                },
              };
              window.fetch = new Proxy(window.fetch, {
                apply(target, thisArg, argumentsList) {
                  const request = new Request(argumentsList[0], argumentsList[1]);
                  const url = new URL(request.url);
                  if (
                    safeControl.active &&
                    url.origin === expectedOrigin &&
                    url.pathname === "/api/safe"
                  ) {
                    safeControl.active = false;
                    safeControl.started = true;
                    return new Promise<Response>((_resolve, reject) => {
                      safeControl.reject = reject;
                    });
                  }
                  return Reflect.apply(target, thisArg, argumentsList);
                },
              });
              Reflect.set(window, "sendAgainSafeControl", safeControl);
            },
            { origin, activity, safe, other: otherSafe },
          );
          await context.route("**/*", async (route) => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== origin) {
              external.push(url.origin);
              return route.abort();
            }
            if (!url.pathname.startsWith("/api/")) return route.continue();
            ledger.push({ method: request.method(), path: url.pathname + url.search });
            assert.ok(ledger.length <= 13, `${engine}/${width} bounded API calls`);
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
            if (url.pathname === "/api/safe") {
              safeReads += 1;
              if (holdNextAccountSafe) {
                holdNextAccountSafe = false;
                markAccountSafeStarted?.();
                await new Promise<void>((resolveSafe) => {
                  releaseAccountSafe = resolveSafe;
                });
              }
              return route.fulfill({
                json: {
                  chainId: 31337,
                  safe: url.searchParams.get("address") ?? safe,
                  blockNumber: String(120 + safeReads),
                  version: "1.5.0",
                  nonce: safeReads === 1 ? "7" : "9",
                  owners: [owner],
                  threshold: 1,
                },
              });
            }
            if (url.pathname === "/api/balance")
              return route.fulfill({
                json: {
                  chainId: 31337,
                  safe: url.searchParams.get("address") ?? safe,
                  blockNumber: "121",
                  balance: "5000000000000000000",
                },
              });
            if (url.pathname === "/api/token")
              return route.fulfill({
                json: {
                  chainId: 31337,
                  safe,
                  token,
                  blockNumber: "122",
                  blockHash: `0x${"ab".repeat(32)}`,
                  balance: "9000000",
                  decimals: 6,
                  symbol: "UNIT",
                },
              });
            if (url.pathname === "/api/proposal/inspect") {
              assert.equal(request.method(), "POST");
              const proposal = parseProposal(request.postDataJSON());
              inspected.push(proposal);
              if (holdNextInspection) {
                holdNextInspection = false;
                markInspectionStarted?.();
                await new Promise<void>((resolveInspection) => {
                  releaseInspection = resolveInspection;
                });
              }
              return route.fulfill({
                json: {
                  chainId: 31337,
                  safe,
                  blockNumber: "123",
                  version: "1.5.0",
                  nonce: "9",
                  owners: [owner],
                  threshold: 1,
                  contractHash: proposal.safeTxHash,
                  nonceMatches: proposal.transaction.nonce === "9",
                },
              });
            }
            if (url.pathname === "/api/token-discovery")
              return route.fulfill({ status: 422, json: unsupportedTokenDiscoveryFixture(url) });
            if (url.pathname === "/api/safe-import")
              return route.fulfill({ status: 422, json: unsupportedSafeImportFixture(url) });
            throw new Error(`Unexpected API request ${request.method()} ${url.pathname}`);
          });
          const page = await context.newPage();
          page.setDefaultTimeout(10_000);
          page.on("pageerror", (error) => errors.push(`${engine}/${width}: ${error.message}`));
          await page.goto(`${origin}/safes/31337/${safe}/transactions/history`);
          const nativeRow = page.locator(`[data-proposal-hash="${native.safeTxHash}"]`);
          const tokenRow = page.locator(`[data-proposal-hash="${tokenCall.safeTxHash}"]`);
          await tokenRow.getByText(/1\.2345 UNIT/).waitFor();
          const setupCalls = ledger.length;
          assert.equal(ledger.filter((entry) => entry.path.startsWith("/api/token?")).length, 1);

          const failedRow = page.locator(`[data-proposal-hash="${failedNative.safeTxHash}"]`);
          const delegatedRow = page.locator(`[data-proposal-hash="${delegated.safeTxHash}"]`);
          await failedRow.getByTestId("toggle-activity-details").click();
          assert.equal(await failedRow.getByTestId("send-again").count(), 0);
          await delegatedRow.getByTestId("toggle-activity-details").click();
          assert.equal(await delegatedRow.getByTestId("send-again").count(), 0);

          await nativeRow.locator(".safe-activity-nonce").click();
          await page.waitForURL(`**/${native.safeTxHash}`);
          assert.equal(await nativeRow.getByTestId("send-again").count(), 1);
          await page.screenshot({
            path: resolve(output, `history-native-${engine}-${width}.png`),
            fullPage: true,
          });
          await nativeRow.getByTestId("send-again").click();
          assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
          assert.equal(
            await page.getByTestId("transaction-value").inputValue(),
            "0.100000000000000001",
          );
          assert.match(
            await page.getByTestId("send-again-provenance").innerText(),
            /Review creates a new transaction/,
          );
          assert.match(
            (await page.getByTestId("send-again-units").textContent()) ?? "",
            /100000000000000001[\s\S]*base units/,
          );
          assert.equal(ledger.length, setupCalls, "Prefill performs no API request");
          await page.goBack();
          await page.waitForURL(`**/${native.safeTxHash}`);
          await page.goForward();
          await page.waitForURL(`**/safes/31337/${safe}/send`);
          assert.equal(await page.getByTestId("transaction-to").inputValue(), "");
          assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
          assert.equal(await page.getByTestId("send-again-provenance").count(), 0);
          assert.equal(ledger.length, setupCalls, "Native Back/Forward adds no API work");
          await page.goBack();
          await page.waitForURL(`**/${native.safeTxHash}`);
          await nativeRow.getByTestId("send-again").click();
          assert.equal(
            new URL(page.url()).pathname.endsWith("/send"),
            true,
            "Native History link remains actionable after Back/Forward",
          );
          await page.getByTestId("cancel-transaction").click();
          await nativeRow.waitFor();
          assert.equal(new URL(page.url()).pathname.endsWith(`/${native.safeTxHash}`), true);
          await nativeRow.getByTestId("toggle-activity-details").click();
          await page.waitForURL(/\/transactions\/history$/);

          await tokenRow.getByTestId("toggle-activity-details").click();
          await page.screenshot({
            path: resolve(output, `history-token-${engine}-${width}.png`),
            fullPage: true,
          });
          await tokenRow.getByTestId("send-again").click();
          assert.equal(await page.getByTestId("transaction-to").inputValue(), recipient);
          assert.equal(await page.getByTestId("transaction-value").inputValue(), "1.234567");
          assert.match(
            (await page.getByTestId("send-again-units").textContent()) ?? "",
            /1234567[\s\S]*6[\s\S]*122/,
          );
          assert.equal(ledger.length, setupCalls, "Token prefill reuses the observed snapshot");
          const prefillBounds = await page.evaluate(() => ({
            body: document.body.scrollWidth,
            viewport: document.documentElement.clientWidth,
            review: document
              .querySelector("[data-testid=compose-proposal]")
              ?.getBoundingClientRect(),
          }));
          assert.ok(prefillBounds.body <= prefillBounds.viewport, JSON.stringify(prefillBounds));
          assert.ok(prefillBounds.review && prefillBounds.review.height >= 40);
          await page.screenshot({
            path: resolve(output, `prefill-${engine}-${width}.png`),
            fullPage: true,
          });
          await page.getByTestId("compose-proposal").click();
          await page.getByTestId("transaction-review").waitFor();
          const reviewed = inspected.at(-1);
          assert.ok(reviewed);
          assert.equal(
            reviewed.transaction.nonce,
            "9",
            "Explicit Review uses the fresh Safe nonce",
          );
          assert.equal(reviewed.transaction.to, token);
          assert.equal(reviewed.transaction.value, "0");
          assert.equal(reviewed.transaction.data, transfer);
          assert.equal(reviewed.transaction.safeTxGas, "0");
          assert.equal(reviewed.transaction.baseGas, "0");
          assert.equal(reviewed.transaction.gasPrice, "0");
          assert.equal(reviewed.transaction.gasToken, zeroAddress);
          assert.equal(reviewed.transaction.refundReceiver, zeroAddress);
          assert.equal(
            ledger.length,
            setupCalls + 2,
            "Review adds one Safe read and one inspection",
          );
          await page.getByTestId("edit-transaction").click();
          await page.getByTestId("send-again-provenance").waitFor();
          await page.getByTestId("transaction-value").fill("2.000001");
          assert.equal(await page.getByTestId("send-again-provenance").count(), 0);
          await page.getByTestId("compose-proposal").click();
          await page.getByTestId("transaction-review").waitFor();
          const edited = inspected.at(-1);
          assert.ok(edited);
          assert.equal(edited.transaction.to, token);
          assert.equal(edited.transaction.nonce, "9");
          assert.equal(BigInt(`0x${edited.transaction.data.slice(-64)}`), 2000001n);
          assert.equal(
            ledger.length,
            setupCalls + 4,
            "Edited token Review adds one fresh Safe read and the ordinary inspection",
          );
          assert.deepEqual(
            ledger.slice(setupCalls + 2).map((entry) => ({
              method: entry.method,
              path: new URL(entry.path, origin).pathname,
            })),
            [
              { method: "GET", path: "/api/safe" },
              { method: "POST", path: "/api/proposal/inspect" },
            ],
            "Editing removes source binding but keeps the one-read ordinary Review contract",
          );
          await page.getByTestId("edit-transaction").click();
          await page.getByTestId("cancel-transaction").click();
          await tokenRow.getByTestId("toggle-activity-details").click();
          await tokenRow.getByTestId("send-again").click();
          await page.getByTestId("send-again-provenance").waitFor();
          if (width === 390) {
            await setSourceSuccess(page, tokenCall.safeTxHash, false);
            await page.getByTestId("send-again-provenance").waitFor({ state: "detached" });
            assert.equal(await page.getByTestId("transaction-to").inputValue(), "");
            assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
            assert.match(
              await page.getByTestId("send-review-error").innerText(),
              /snapshot changed/i,
            );

            await page.getByTestId("cancel-transaction").click();
            await page.evaluate(
              ({ key, value }) => {
                localStorage.setItem(key, value);
                window.dispatchEvent(new StorageEvent("storage", { key }));
              },
              { key: "safu.safe-activity.v1", value: activity },
            );
            await nativeRow.getByTestId("toggle-activity-details").click();
            await nativeRow.getByTestId("send-again").click();
            await page.evaluate(() => {
              const control: unknown = Reflect.get(window, "sendAgainSafeControl");
              const arm =
                control && typeof control === "object" ? Reflect.get(control, "arm") : undefined;
              if (typeof arm !== "function") throw new Error("Missing controlled Safe read");
              Reflect.apply(arm, control, []);
            });
            await page.getByTestId("compose-proposal").click();
            await page.waitForFunction(() => {
              const control: unknown = Reflect.get(window, "sendAgainSafeControl");
              return (
                control !== null &&
                typeof control === "object" &&
                Reflect.get(control, "started") === true
              );
            });
            await page.getByTestId("cancel-transaction").click();
            await page.getByTestId("safe-picker-trigger").click();
            holdNextAccountSafe = true;
            const destinationDiscovery = page.waitForResponse((response) => {
              const url = new URL(response.url());
              return (
                response.request().method() === "GET" &&
                url.origin === origin &&
                url.pathname === "/api/token-discovery" &&
                url.searchParams.get("chainId") === "31337" &&
                url.searchParams.get("safe") === otherSafe
              );
            });
            await page.getByTestId("safe-picker-option").filter({ hasText: "Operations" }).click();
            await accountSafeStarted;
            await page.evaluate(() => {
              const control: unknown = Reflect.get(window, "sendAgainSafeControl");
              const release =
                control && typeof control === "object"
                  ? Reflect.get(control, "release")
                  : undefined;
              if (typeof release !== "function")
                throw new Error("Missing controlled Safe rejection");
              Reflect.apply(release, control, []);
            });
            await page.evaluate(
              () => new Promise<void>((resolveMicrotasks) => queueMicrotask(resolveMicrotasks)),
            );
            const release = releaseAccountSafe;
            assert.ok(release, "New account Safe read has a release callback");
            release();
            await page.getByTestId("account-overview").waitFor();
            assert.match(await page.getByTestId("safe-context").innerText(), /Operations/);
            assert.equal(await page.getByTestId("send-review-error").count(), 0);
            assert.equal((await destinationDiscovery).status(), 422);
            await page.getByTestId("token-discovery-error").waitFor();
          } else {
            await page.getByTestId("cancel-transaction").click();
            await tokenRow.waitFor();
            await page.evaluate(
              ({ key, value }) => {
                localStorage.setItem(key, value);
                window.dispatchEvent(new StorageEvent("storage", { key }));
              },
              { key: "safu.safe-activity.v1", value: activity },
            );
            await tokenRow.getByTestId("toggle-activity-details").click();
            await tokenRow.getByTestId("send-again").click();
            holdNextInspection = true;
            await page.getByTestId("compose-proposal").click();
            await Promise.race([
              inspectionStarted,
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("Inspection did not start")), 10_000),
              ),
            ]);
            await setSourceSuccess(page, tokenCall.safeTxHash, false);
            const release = releaseInspection;
            assert.ok(release, "Held inspection has a release callback");
            release();
            await page.getByTestId("send-review-error").waitFor();
            assert.match(
              await page.getByTestId("send-review-error").innerText(),
              /snapshot changed/i,
            );
            assert.equal(await page.getByTestId("transaction-review").count(), 0);
            await page.goto(`${origin}/safes/31337/${otherSafe}/send`);
            await page.getByTestId("transaction-to").waitFor();
            assert.equal(await page.getByTestId("transaction-to").inputValue(), "");
            assert.equal(await page.getByTestId("transaction-value").inputValue(), "");
            assert.equal(await page.getByTestId("send-again-provenance").count(), 0);
            await page.getByTestId("transaction-value").fill("2");
          }
          assert.equal(await page.getByTestId("send-again-provenance").count(), 0);
          assert.equal(
            ledger.length,
            setupCalls + (width === 390 ? 7 : 9),
            "Only the explicit Review and scope-guard controls add API work",
          );

          const bounds = await page.evaluate(() => ({
            body: document.body.scrollWidth,
            viewport: document.documentElement.clientWidth,
          }));
          assert.ok(bounds.body <= bounds.viewport, JSON.stringify(bounds));
          await page.screenshot({
            path: resolve(output, `${engine}-${width}.png`),
            fullPage: true,
          });
          reports.push({
            engine,
            width,
            setupCalls,
            totalCalls: ledger.length,
            safeReads,
            prefillButton: prefillBounds.review,
            ledger,
          });
          await context.close();
        });
      } finally {
        await browser.close();
      }
    },
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  assert.deepEqual(walletCalls, []);
} finally {
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ errors, external, walletCalls: walletCalls.length, reports }, null, 2),
  );
  server.close();
}
console.log(
  JSON.stringify({ cases: reports.length, errors: errors.length, walletCalls: walletCalls.length }),
);
