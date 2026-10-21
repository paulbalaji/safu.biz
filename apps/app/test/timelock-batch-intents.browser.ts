import { unavailablePendingReviewFixture } from "./safe-import-fixture.js";
import { revealExactTransactionFields } from "./account-ui-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Locator, type Page } from "playwright";
import {
  analyzeTransaction,
  createProposal,
  parseProposal,
  safeTransactionSchema,
  safeTypedData,
} from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import { encodeFunctionData, numberToHex, parseAbi, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

// Source-only qualification preparation. Root supplies a reviewed physical supervisor/RSS guard.
assert.equal(process.env.SAFU_TIMELOCK_BATCH_OWNED_NATIVE, "1");
const project = fileURLToPath(new URL("../../..", import.meta.url));
const output = process.env.SAFU_TIMELOCK_BATCH_REPORT;
assert(output && isAbsolute(output) && relative(project, output).startsWith(".."));
const directory = dirname(output);
await mkdir(directory, { recursive: false, mode: 0o700 });
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
async function serial<T>(values: readonly T[], action: (value: T) => Promise<void>) {
  await values.reduce<Promise<void>>(async (previous, value) => {
    await previous;
    await action(value);
  }, Promise.resolve());
}
const safe = "0x1111111111111111111111111111111111111111";
const target = "0x2222222222222222222222222222222222222222";
const other = "0x3333333333333333333333333333333333333333";
const maximum = (1n << 256n) - 1n;
const predecessor = safeTransactionSchema.shape.data.parse("0x" + "00".repeat(31) + "0b");
const salt = safeTransactionSchema.shape.data.parse("0x" + "ff".repeat(32));
const signer = privateKeyToAccount(numberToHex(1, { size: 32 }));
const abi = parseAbi([
  "function scheduleBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt,uint256 delay)",
  "function executeBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt)",
]);
const definitions = [
  { method: "scheduleBatch", head: 192, title: "Request timelock batch scheduling" },
  { method: "executeBatch", head: 160, title: "Request timelock batch execution" },
] as const;
const profiles = ["small", "64-near-budget", "one-maximum"] as const;
const calls = await Promise.all(
  definitions.flatMap((definition) =>
    profiles.map(async (profile) => {
      const count = profile === "small" ? 2 : profile === "64-near-budget" ? 64 : 1;
      const size =
        profile === "small"
          ? 33
          : profile === "64-near-budget"
            ? 1888
            : Math.floor((128 * 1024 - 4 - definition.head - 224) / 32) * 32;
      const targets = Array.from({ length: count }, (_, index) => (index % 2 ? target : other));
      const values = Array.from({ length: count }, (_, index) =>
        index % 2 ? maximum - BigInt(index) : 9007199254740993n,
      );
      const payloads: Hex[] = Array.from({ length: count }, (_, index) =>
        safeTransactionSchema.shape.data.parse(
          profile === "small" && index === 1 ? "0x" : "0x" + "ab".repeat(size),
        ),
      );
      const data =
        definition.method === "scheduleBatch"
          ? encodeFunctionData({
              abi,
              functionName: definition.method,
              args: [targets, values, payloads, predecessor, salt, maximum],
            })
          : encodeFunctionData({
              abi,
              functionName: definition.method,
              args: [targets, values, payloads, predecessor, salt],
            });
      const proposal = createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to: target,
          value: "99",
          data,
          operation: 0,
          nonce: "7",
          safeTxGas: "3",
          baseGas: "4",
          gasPrice: "5",
          gasToken: zeroAddress,
          refundReceiver: zeroAddress,
        },
      });
      const argumentsExpected = [
        { name: "targets", type: "address[]", value: targets },
        { name: "values", type: "uint256[]", value: values.map(String) },
        { name: "payloads", type: "bytes[]", value: payloads },
        { name: "predecessor", type: "bytes32", value: predecessor },
        { name: "salt", type: "bytes32", value: salt },
        ...(definition.method === "scheduleBatch"
          ? [{ name: "delay", type: "uint256", value: maximum.toString() }]
          : []),
      ];
      const analysis = analyzeTransaction(proposal);
      assert.equal(analysis.intents.actions.length, 1);
      assert.equal(analysis.intents.actions[0]?.title, definition.title);
      assert.deepEqual(analysis.intents.actions[0]?.arguments, argumentsExpected);
      const approval = {
        owner: signer.address,
        signature: await signer.signTypedData(safeTypedData(proposal)),
      };
      return {
        key: `${definition.method}-${profile}`,
        ...definition,
        profile,
        count,
        proposal,
        approval,
        argumentsExpected,
      };
    }),
  ),
);
assert.equal(calls.length, 6);
const pages = Array.from({ length: 3 }, (_, index) =>
  safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    chainId: 31337,
    safe,
    kind: "pending",
    offset: index * 2,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    rows: calls.slice(index * 2, index * 2 + 2).map(({ proposal, approval }) => ({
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
    nextOffset: index === 2 ? null : index * 2 + 2,
    hasMore: index !== 2,
  }),
);
const activity = JSON.stringify({
  schemaVersion: "safu.safe-activity.v3",
  generation: "legacy",
  pages,
  scopes: [{ chainId: 31337, safe, epoch: "legacy", automatic: false }],
});
assert(Buffer.byteLength(activity) <= 2 * 1024 * 1024);
const bookmarks = JSON.stringify({
  schemaVersion: "safu.saved-safes.v1",
  safes: [{ chainId: 31337, safe, name: "Timelock batch fixture" }],
});
async function boundedRead(path: string, cap = 8 * 1024 * 1024) {
  const before = await lstat(path);
  assert(before.isFile() && !before.isSymbolicLink() && before.size <= cap);
  const bytes = await readFile(path);
  assert.equal(bytes.length, before.size);
  const after = await lstat(path);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.ino, before.ino);
  return bytes;
}
async function snapshot() {
  const files: { path: string; bytes: number; sha256: string }[] = [];
  let total = 0;
  async function add(path: string) {
    const bytes = await boundedRead(join(project, path));
    total += bytes.length;
    assert(total <= 32 * 1024 * 1024);
    files.push({ path, bytes: bytes.length, sha256: sha(bytes) });
  }
  await serial(
    [
      "packages/core/src/transaction-intents.ts",
      "packages/core/src/timelock-batch-intents.test.ts",
      "packages/core/test/fixtures/timelock-batch-intents.json",
      "apps/app/test/timelock-batch-intents.browser.ts",
      "apps/app/src/components/TransactionIntentActions.tsx",
      "apps/app/src/components/DecodedArgumentValue.tsx",
      "apps/app/src/components/DecodedArgumentValue.css",
      "apps/app/src/function-argument.ts",
    ],
    add,
  );
  await serial(["apps/app/dist", "packages/core/dist"], async (prefix) => {
    const entries = await readdir(join(project, prefix), { recursive: true, withFileTypes: true });
    assert(entries.length <= 512);
    await serial(
      entries.sort((a, b) => join(a.parentPath, a.name).localeCompare(join(b.parentPath, b.name))),
      async (entry) => {
        assert(entry.isDirectory() || entry.isFile());
        if (entry.isFile()) await add(relative(project, join(entry.parentPath, entry.name)));
      },
    );
  });
  return files;
}
const before = await snapshot();
const assets = new Map<string, Buffer>();
await serial(
  before.filter((item) => item.path.startsWith("apps/app/dist/")),
  async (row) => {
    const name = "/" + row.path.slice("apps/app/dist/".length);
    assets.set(name, await boundedRead(join(project, row.path)));
  },
);
assert(assets.size > 0 && assets.size <= 128);
const indexHtml = assets.get("/index.html");
assert(indexHtml);
const entry = indexHtml.toString().match(/src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"/)?.[1];
assert(entry);
const bundle = assets.get(entry);
assert(bundle);
assert(
  bundle.toString().includes("Request timelock batch scheduling") &&
    bundle.toString().includes("Request timelock batch execution"),
  "Fresh App build must include batch interpretation",
);
const base = `/safes/31337/${safe}`;
const navigationPaths = new Set(
  calls.map((call) => `${base}/transactions/${call.proposal.safeTxHash}`),
);
const mime: Readonly<Record<string, string>> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".json": "application/json",
};
const server = createServer((request, response) => {
  const raw = request.url ?? "/";
  const url = URL.parse(raw, "http://127.0.0.1");
  if (
    request.method !== "GET" ||
    !url ||
    url.origin !== "http://127.0.0.1" ||
    url.search ||
    /[%\\]/u.test(raw) ||
    raw.includes("..")
  )
    return void response.writeHead(404).end();
  const body = assets.get(navigationPaths.has(url.pathname) ? "/index.html" : url.pathname);
  if (!body) return void response.writeHead(404).end();
  response
    .writeHead(200, {
      "Content-Type": navigationPaths.has(url.pathname)
        ? "text/html"
        : (mime[extname(url.pathname)] ?? "application/octet-stream"),
      "Content-Length": body.length,
      "Cache-Control": "no-store",
    })
    .end(body);
});
server.requestTimeout = 5000;
server.headersTimeout = 5000;
server.keepAliveTimeout = 1000;
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const results: unknown[] = [];
const failures: string[] = [];
type ActiveFlow = {
  engine: string;
  width: number;
  key: string;
  phase: string;
  argument: string | null;
  argumentIndex: number | null;
};
let activeFlow: ActiveFlow | null = null;
const failureEvidence: {
  flow: ActiveFlow | null;
  measured: unknown;
  geometry: unknown;
  screenshot: string | null;
  diagnosticError: string | null;
}[] = [];
const scrollEdgeFailures: {
  flow: ActiveFlow | null;
  requestedEdge: "top" | "bottom";
  geometry: unknown;
  screenshot: string | null;
  diagnosticError: string | null;
}[] = [];
const deadline = Date.now() + 170_000;
async function bounded<T>(operation: Promise<T>, ms: number, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_done, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} deadline`)),
          Math.min(ms, Math.max(1, deadline - Date.now())),
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function geometry(page: Page) {
  const measured = await page.evaluate(() => ({
    viewport: innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    elements: document.querySelectorAll("body *").length,
    textCharacters: document.body.textContent?.length ?? 0,
    viewportHeight: innerHeight,
    documentHeight: document.documentElement.scrollHeight,
  }));
  if (measured.scrollWidth > measured.viewport + 1 && failureEvidence.length === 0) {
    const evidence: (typeof failureEvidence)[number] = {
      flow: activeFlow && { ...activeFlow },
      measured,
      geometry: null,
      screenshot: null,
      diagnosticError: null,
    };
    failureEvidence.push(evidence);
    try {
      evidence.geometry = await bounded(
        page.evaluate(() => {
          const elements = Array.from(document.querySelectorAll("body *"));
          const ancestors = [];
          let current = document.activeElement;
          while (current && ancestors.length < 8) {
            const style = getComputedStyle(current);
            ancestors.push({
              tag: current.tagName,
              id: current.id.slice(0, 80),
              className:
                typeof current.className === "string" ? current.className.slice(0, 160) : "",
              rect: current.getBoundingClientRect().toJSON(),
              scrollWidth: current.scrollWidth,
              clientWidth: current.clientWidth,
              whiteSpace: style.whiteSpace,
              overflowWrap: style.overflowWrap,
              wordBreak: style.wordBreak,
              minWidth: style.minWidth,
              maxWidth: style.maxWidth,
              display: style.display,
            });
            current = current.parentElement;
          }
          return {
            totalElements: elements.length,
            inspectedElements: Math.min(elements.length, 2000),
            scrollX,
            scrollY,
            visualViewport: visualViewport && {
              width: visualViewport.width,
              height: visualViewport.height,
              offsetLeft: visualViewport.offsetLeft,
              offsetTop: visualViewport.offsetTop,
              scale: visualViewport.scale,
            },
            activeAncestors: ancestors,
            offenders: elements
              .slice(0, 2000)
              .map((element) => ({
                tag: element.tagName,
                id: element.id.slice(0, 80),
                className:
                  typeof element.className === "string" ? element.className.slice(0, 160) : "",
                rect: element.getBoundingClientRect().toJSON(),
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
              }))
              .filter(
                (element) =>
                  element.rect.left < -1 ||
                  element.rect.right > innerWidth + 1 ||
                  element.scrollWidth > element.clientWidth + 1,
              )
              .slice(0, 16),
          };
        }),
        5000,
        "Failure geometry",
      );
      assert(Buffer.byteLength(JSON.stringify(evidence.geometry)) <= 32 * 1024);
      await capture(page, "layout-failure-viewport.png");
      evidence.screenshot = "layout-failure-viewport.png";
    } catch (error) {
      evidence.diagnosticError =
        error instanceof Error ? error.message.slice(0, 512) : "Failure diagnostic unavailable";
    }
    await writeFile(
      join(directory, "layout-failure.json"),
      JSON.stringify(evidence, null, 2) + "\n",
      { flag: "wx", mode: 0o600 },
    );
  }
  assert(measured.scrollWidth <= measured.viewport + 1, "Expanded exact values fit viewport");
  return measured;
}
async function capture(page: Page, name: string) {
  const bytes = await bounded(page.screenshot({ fullPage: false }), 10_000, "Viewport capture");
  assert(bytes.length <= 8 * 1024 * 1024);
  await writeFile(join(directory, name), bytes, { flag: "wx", mode: 0o600 });
}
async function scrollPosition(exact: Locator) {
  return exact.evaluate((element) => ({
    scrollTop: element.scrollTop,
    scrollLeft: element.scrollLeft,
    scrollHeight: element.scrollHeight,
    scrollWidth: element.scrollWidth,
    clientHeight: element.clientHeight,
    clientWidth: element.clientWidth,
  }));
}
async function waitScrollEdge(page: Page, edge: "top" | "bottom") {
  try {
    await page.waitForFunction(
      (expected) => {
        const element = document.activeElement;
        return (
          element instanceof HTMLElement &&
          element.matches("pre.decoded-argument-value") &&
          (expected === "top"
            ? element.scrollTop <= 1
            : element.scrollHeight - element.clientHeight - element.scrollTop <= 1)
        );
      },
      edge,
      { polling: 50, timeout: 10_000 },
    );
  } catch (error) {
    if (scrollEdgeFailures.length === 0) {
      const evidence: (typeof scrollEdgeFailures)[number] = {
        flow: activeFlow && { ...activeFlow },
        requestedEdge: edge,
        geometry: null,
        screenshot: null,
        diagnosticError: null,
      };
      scrollEdgeFailures.push(evidence);
      try {
        evidence.geometry = await bounded(
          page.evaluate(() => {
            const element = document.activeElement;
            const style = element && getComputedStyle(element);
            const selection = window.getSelection();
            return {
              viewport: { width: innerWidth, height: innerHeight },
              windowOffsets: { scrollX, scrollY },
              documentWidth: document.documentElement.scrollWidth,
              documentHeight: document.documentElement.scrollHeight,
              selectionLength: selection?.toString().length ?? 0,
              documentHasFocus: document.hasFocus(),
              active: element && {
                tag: element.tagName,
                id: element.id.slice(0, 80),
                className:
                  typeof element.className === "string" ? element.className.slice(0, 160) : "",
                isExactPre: element.matches("pre.decoded-argument-value"),
                rect: element.getBoundingClientRect().toJSON(),
                scrollTop: element.scrollTop,
                scrollLeft: element.scrollLeft,
                scrollHeight: element.scrollHeight,
                scrollWidth: element.scrollWidth,
                clientHeight: element.clientHeight,
                clientWidth: element.clientWidth,
                overflowX: style?.overflowX,
                overflowY: style?.overflowY,
                maxHeight: style?.maxHeight,
              },
            };
          }),
          5000,
          "Scroll edge failure geometry",
        );
        assert(Buffer.byteLength(JSON.stringify(evidence.geometry)) <= 16 * 1024);
        await capture(page, "scroll-edge-failure-viewport.png");
        evidence.screenshot = "scroll-edge-failure-viewport.png";
      } catch (diagnosticError) {
        evidence.diagnosticError =
          diagnosticError instanceof Error
            ? diagnosticError.message.slice(0, 512)
            : "Scroll edge diagnostic unavailable";
      }
      try {
        await writeFile(
          join(directory, "scroll-edge-failure.json"),
          JSON.stringify(evidence, null, 2) + "\n",
          { flag: "wx", mode: 0o600 },
        );
      } catch (diagnosticError) {
        evidence.diagnosticError =
          diagnosticError instanceof Error
            ? diagnosticError.message.slice(0, 512)
            : "Scroll edge diagnostic write unavailable";
      }
    }
    throw error;
  }
}
async function argumentsCheck(
  page: Page,
  intent: Locator,
  call: (typeof calls)[number],
  prefix: string,
) {
  const started = performance.now();
  const evidence = intent.locator("details.intent-evidence");
  await evidence.locator(":scope > summary").focus();
  await page.keyboard.press("Enter");
  assert.equal(await evidence.getAttribute("open"), "");
  const rows = intent.getByTestId("intent-exact-arguments").locator(":scope > div");
  assert.equal(await rows.count(), call.argumentsExpected.length);
  const values: {
    name: string;
    type: string;
    characters: number;
    sha256: string;
    selectionExact: boolean;
    layout: Awaited<ReturnType<typeof geometry>>;
    scroll: {
      before: Awaited<ReturnType<typeof scrollPosition>>;
      top?: Awaited<ReturnType<typeof scrollPosition>>;
      bottom?: Awaited<ReturnType<typeof scrollPosition>>;
      returnedTop?: Awaited<ReturnType<typeof scrollPosition>>;
    };
  }[] = [];
  await serial([...call.argumentsExpected.entries()], async ([argumentIndex, argument]) => {
    if (activeFlow) {
      activeFlow.phase = prefix.endsWith("-details") ? "details-argument" : "review-argument";
      activeFlow.argument = argument.name;
      activeFlow.argumentIndex = argumentIndex;
    }
    const row = rows.nth(argumentIndex);
    assert.equal(
      (await row.locator("dt").textContent())?.trim(),
      `${argument.name} · ${argument.type}`,
    );
    const text = Array.isArray(argument.value)
      ? JSON.stringify(argument.value, null, 2)
      : argument.value;
    const disclosure = row.locator("details.decoded-argument-disclosure");
    if (await disclosure.count()) {
      assert.equal(await disclosure.getAttribute("open"), null);
      const summary = disclosure.locator(":scope > summary");
      const box = await summary.boundingBox();
      assert(box && box.height >= 44);
      await summary.focus();
      await page.keyboard.press("Enter");
      assert.equal(await disclosure.getAttribute("open"), "");
    }
    const exact = row.locator("pre.decoded-argument-value");
    assert.equal(await exact.textContent(), text);
    await exact.focus();
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    assert.equal(selected, text);
    const scroll: (typeof values)[number]["scroll"] = { before: await scrollPosition(exact) };
    if (scroll.before.scrollHeight > scroll.before.clientHeight + 1) {
      await exact.evaluate((element) => element.scrollIntoView({ block: "start" }));
      await page.keyboard.press("Home");
      await waitScrollEdge(page, "top");
      scroll.top = await scrollPosition(exact);
      if (call.profile === "one-maximum" && argument.name === "payloads")
        await capture(page, `${prefix}-payload-scroll-top.png`);
      await page.keyboard.press("End");
      await waitScrollEdge(page, "bottom");
      scroll.bottom = await scrollPosition(exact);
      if (call.profile === "one-maximum" && argument.name === "payloads")
        await capture(page, `${prefix}-payload-scroll-bottom.png`);
      await page.keyboard.press("Home");
      await waitScrollEdge(page, "top");
      scroll.returnedTop = await scrollPosition(exact);
    }
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await exact.evaluate((element) => element === document.activeElement), true);
    assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ""), text);
    const layout = await geometry(page);
    values.push({
      name: argument.name,
      type: argument.type,
      characters: text.length,
      sha256: sha(text),
      selectionExact: true,
      layout,
      scroll,
    });
    if (await disclosure.count()) {
      await disclosure.locator(":scope > summary").focus();
      await page.keyboard.press("Enter");
      assert.equal(await disclosure.getAttribute("open"), null);
    }
  });
  assert.equal(
    await intent.locator(".intent-action-list").count(),
    0,
    "Opaque payloads never become Safe child actions",
  );
  return { wallMs: performance.now() - started, values };
}
try {
  await serial([chromium, webkit], async (engine) => {
    const browser = await bounded(engine.launch({ timeout: 10_000 }), 12_000, "Browser launch");
    try {
      await serial([320, 1280], async (width) => {
        const context = await bounded(
          browser.newContext({ viewport: { width, height: 960 }, serviceWorkers: "block" }),
          10_000,
          "Context create",
        );
        const errors: string[] = [],
          refused: string[] = [];
        let walletCalls = 0,
          websocketAttempts = 0;
        let active: (typeof calls)[number] | undefined;
        let ledger: { method: string; path: string }[] = [];
        let reviewRefreshReads: string[] = [];
        let requests = 0;
        let allowInspection = false;
        await context.routeWebSocket("**/*", (socket) => {
          websocketAttempts++;
          socket.close();
        });
        await context.exposeFunction("refuseTimelockWallet", () => {
          walletCalls++;
          throw new Error("No wallet in interpretation qualification");
        });
        await context.addInitScript(
          ({ source, saved, expectedOrigin }) => {
            if (location.origin !== expectedOrigin) return;
            localStorage.setItem("safu.saved-safes.v1", saved);
            localStorage.setItem("safu.safe-activity.v1", source);
            Reflect.set(window, "ethereum", {
              on() {},
              removeListener() {},
              request() {
                return Reflect.get(window, "refuseTimelockWallet")();
              },
            });
            const observed = {
              active: true,
              frames: 0,
              timers: 0,
              frameLast: performance.now(),
              timerLast: performance.now(),
              frameMaxMs: 0,
              timerMaxMs: 0,
              frame(at: number) {
                if (!this.active || this.frames >= 3000) return;
                this.frameMaxMs = Math.max(this.frameMaxMs, at - this.frameLast);
                this.frameLast = at;
                this.frames++;
                requestAnimationFrame((next) => this.frame(next));
              },
              task() {
                if (!this.active || this.timers >= 3000) return;
                const now = performance.now();
                this.timerMaxMs = Math.max(this.timerMaxMs, now - this.timerLast);
                this.timerLast = now;
                this.timers++;
                setTimeout(() => this.task(), 16);
              },
            };
            Reflect.set(window, "timelockBatchObservation", observed);
            requestAnimationFrame((at) => observed.frame(at));
            setTimeout(() => observed.task(), 16);
          },
          { source: activity, saved: bookmarks, expectedOrigin: origin },
        );
        await context.route("**/*", async (route) => {
          try {
            assert(active);
            const request = route.request(),
              url = new URL(request.url());
            assert.equal(url.origin, origin);
            if (url.pathname.startsWith("/api/safe-import/transactions/")) {
              assert(allowInspection);
              const observation = unavailablePendingReviewFixture(request, [active.proposal]);
              reviewRefreshReads.push(url.pathname);
              assert.equal(reviewRefreshReads.length, 1);
              return await route.fulfill({ json: observation });
            }
            requests++;
            assert(requests <= 32);
            assert.equal(url.origin, origin);
            const method = request.method();
            if (!url.pathname.startsWith("/api/")) {
              assert.equal(method, "GET");
              assert.equal(url.search, "");
              assert(assets.has(url.pathname) || navigationPaths.has(url.pathname));
              return await route.continue();
            }
            ledger.push({ method, path: url.pathname });
            assert(ledger.length <= 4);
            if (url.pathname === "/api/proposal/inspect") {
              assert(allowInspection);
              assert.equal(method, "POST");
              assert.equal(url.search, "");
              assert.deepEqual(parseProposal(request.postDataJSON()), active.proposal);
              assert.equal(ledger.filter((row) => row.path === url.pathname).length, 1);
              return await route.fulfill({
                json: {
                  chainId: 31337,
                  safe,
                  version: "1.5.0",
                  blockNumber: "124",
                  nonce: "7",
                  owners: [signer.address],
                  threshold: 1,
                  contractHash: active.proposal.safeTxHash,
                  nonceMatches: true,
                },
              });
            }
            assert.equal(method, "GET");
            assert.equal(ledger.filter((row) => row.path === url.pathname).length, 1);
            if (url.pathname === "/api/chains") {
              assert.equal(url.search, "");
              return await route.fulfill({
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
            }
            assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId"]);
            assert.equal(url.searchParams.get("address"), safe);
            assert.equal(url.searchParams.get("chainId"), "31337");
            if (url.pathname === "/api/safe")
              return await route.fulfill({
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
            assert.equal(url.pathname, "/api/balance");
            return await route.fulfill({
              json: { chainId: 31337, safe, blockNumber: "123", balance: "0" },
            });
          } catch {
            if (refused.length < 16) refused.push("request-refused");
            await route.abort();
          }
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        page.on("pageerror", (error) => {
          if (errors.length < 16) errors.push(error.message.slice(0, 256));
        });
        try {
          await serial(calls, async (call) => {
            active = call;
            ledger = [];
            requests = 0;
            reviewRefreshReads = [];
            allowInspection = false;
            const prefix = `${engine.name()}-${width}-${call.key}`;
            activeFlow = {
              engine: engine.name(),
              width,
              key: call.key,
              phase: "details-collapsed",
              argument: null,
              argumentIndex: null,
            };
            const original = JSON.stringify(call.proposal),
              started = performance.now();
            await bounded(
              (async () => {
                await page.goto(`${origin}${base}/transactions/${call.proposal.safeTxHash}`, {
                  timeout: 10_000,
                });
                const row = page.locator(
                  `[data-testid=safe-activity-row][data-proposal-hash="${call.proposal.safeTxHash}"]`,
                );
                await row.waitFor();
                const details = row.getByTestId("transaction-intents");
                await details.waitFor();
                assert.equal(
                  (await details.locator(".intent-title strong").textContent())?.trim(),
                  call.title,
                );
                assert.match(await details.innerText(), /payloads are not expanded or verified/);
                assert.match(await details.innerText(), /not immediate Safe calls/);
                const collapsed = await geometry(page);
                await capture(page, `${prefix}-collapsed.png`);
                const beforeDisclosure = ledger.length;
                const detailArguments = await argumentsCheck(
                  page,
                  details,
                  call,
                  `${prefix}-details`,
                );
                assert.equal(ledger.length, beforeDisclosure);
                allowInspection = true;
                if (activeFlow) {
                  activeFlow.phase = "review-exact-fields";
                  activeFlow.argument = null;
                  activeFlow.argumentIndex = null;
                }
                await row.getByTestId("open-imported-proposal").click();
                await page.getByTestId("transaction-review").waitFor();
                const review = page.getByTestId("transaction-intents");
                assert.equal(
                  (await review.locator(".intent-title strong").textContent())?.trim(),
                  call.title,
                );
                await revealExactTransactionFields(page);
                await serial(
                  Object.entries(call.proposal.transaction),
                  async ([name, expected]) => {
                    const field = page.getByTestId(`review-${name}`);
                    assert.equal(
                      name === "data"
                        ? await field.inputValue()
                        : (await field.textContent())?.trim(),
                      name === "operation" ? "0 · CALL" : String(expected),
                    );
                  },
                );
                assert.equal(
                  (await page.getByTestId("proposal-hash").textContent())?.trim(),
                  call.proposal.safeTxHash,
                );
                const beforeReview = ledger.length;
                const reviewArguments = await argumentsCheck(
                  page,
                  review,
                  call,
                  `${prefix}-review`,
                );
                assert.equal(ledger.length, beforeReview);
                await page.waitForLoadState("networkidle", { timeout: 5_000 });
                const observation: unknown = await page.evaluate(() => {
                  const value: unknown = Reflect.get(window, "timelockBatchObservation");
                  if (!value || typeof value !== "object") throw new Error("Observation missing");
                  Reflect.set(value, "active", false);
                  return {
                    frames: Reflect.get(value, "frames"),
                    timers: Reflect.get(value, "timers"),
                    frameMaxMs: Reflect.get(value, "frameMaxMs"),
                    timerMaxMs: Reflect.get(value, "timerMaxMs"),
                  };
                });
                assert.deepEqual(ledger.map((item) => `${item.method} ${item.path}`).sort(), [
                  "GET /api/balance",
                  "GET /api/chains",
                  "GET /api/safe",
                  "POST /api/proposal/inspect",
                ]);
                assert.equal(walletCalls, 0);
                assert.equal(websocketAttempts, 0);
                assert.deepEqual(errors, []);
                assert.deepEqual(refused, []);
                assert.equal(JSON.stringify(call.proposal), original);
                const stored = await page.evaluate(() =>
                  localStorage.getItem("safu.safe-activity.v1"),
                );
                assert(stored && Buffer.byteLength(stored) <= 2 * 1024 * 1024);
                const currentPages = z
                  .object({ pages: z.array(safeImportPageSchema).length(3) })
                  .parse(JSON.parse(stored)).pages;
                assert.deepEqual(
                  currentPages.flatMap((sourcePage) =>
                    sourcePage.rows.map((sourceRow) => sourceRow.proposal),
                  ),
                  calls.map((candidate) => candidate.proposal),
                );
                assert.equal(reviewRefreshReads.length, 1);
                results.push({
                  reviewRefreshReads: [...reviewRefreshReads],
                  engine: engine.name(),
                  width,
                  key: call.key,
                  profile: call.profile,
                  count: call.count,
                  calldataBytes: (call.proposal.transaction.data.length - 2) / 2,
                  proposalSha256: sha(original),
                  rawDataSha256: sha(call.proposal.transaction.data),
                  wallMs: performance.now() - started,
                  requests,
                  ledger: [...ledger],
                  collapsed,
                  detailArguments,
                  reviewArguments,
                  observation,
                  walletCalls,
                  websocketAttempts,
                });
                assert(results.length <= 24);
              })(),
              30_000,
              prefix,
            );
          });
        } finally {
          await bounded(context.close(), 5_000, "Context close");
        }
      });
    } finally {
      await bounded(browser.close(), 5_000, "Browser close");
    }
  });
  assert.equal(results.length, 24);
} catch (error) {
  failures.push(error instanceof Error ? error.message.slice(0, 512) : "Qualification failed");
} finally {
  server.closeAllConnections();
  await bounded(
    new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done()))),
    5000,
    "Server close",
  );
  const after = await snapshot();
  assert.deepEqual(after, before);
  const report = {
    passed: failures.length === 0 && results.length === 24,
    scope:
      "Controlled local actual built-App batch interpretation; saved direct Details to fresh Review. No RPC/wallet/public-chain/production proof. Frame/task gaps include protocol, assertions and viewport captures; not CPU or painted-pixel measurements.",
    limits: {
      contexts: 4,
      flows: 24,
      requestsPerFlow: 32,
      apiPerFlow: 4,
      explicitReviewSourceReadsPerFlow: 1,
      flowMs: 30000,
      logicalWorkMs: 170000,
      screenshotsFullPage: false,
      screenshotCount: 56,
      failureScreenshots: 1,
      failureGeometryElements: 2000,
      failureGeometryOffenders: 16,
      failureGeometryAncestors: 8,
      screenshotBytesEach: 8 * 1024 * 1024,
      externalSupervisorRequired: true,
    },
    before,
    after,
    results,
    failures,
    activeFlow,
    failureEvidence,
    scrollEdgeFailures,
  };
  const bytes = JSON.stringify(report, null, 2) + "\n";
  assert(Buffer.byteLength(bytes) <= 512 * 1024);
  await writeFile(output, bytes, { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ passed: report.passed, flows: results.length, output }));
}
assert.deepEqual(failures, []);
