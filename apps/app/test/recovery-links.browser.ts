import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser } from "playwright";
import { parseProposal } from "@safu/core";
import { buildRoute, safeRoute } from "../src/account-routes.js";
import {
  alternate,
  createRecoveryHistoryFixture,
  proposal,
  scope,
} from "./recovery-history-fixture.js";

// Real built UI over synthetic RPC observations, not owned/public-chain qualification.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const reportPath = process.env.SAFU_RECOVERY_LINK_REPORT;
if (!reportPath || !isAbsolute(reportPath) || !relative(project, reportPath).startsWith(`..${sep}`))
  throw new Error("Report path must be absolute and outside the repository");
const output = reportPath;
await mkdir(output, { recursive: true });
const dist = resolve(project, "apps/app/recovery/dist");
const limits = {
  contexts: 2,
  rpcCallsPerEngine: 40,
  responseBytesPerEngine: 512 * 1024,
  quietMs: 250,
  signatureResultMs: 28_000,
  signatureReplyDelayMs: 5000,
};
type Attempt = {
  engine: string;
  rpcCalls: number;
  responseBytes: number;
  phases: { name: string; calls: number }[];
  phase: string;
  delayedReplies: number;
  cancelledDelays: number;
  external: string[];
  pageErrors: string[];
  diagnostics: string[];
  assets: Record<string, { bytes: number; sha256: string }>;
  failure?: string;
  failureState?: string[];
  diagnosticFailure?: string;
  passed: boolean;
};
const results: Attempt[] = [];
const cleanupErrors: string[] = [];
let current: Attempt | undefined;
let rpc = createRecoveryHistoryFixture();

async function respond(request: IncomingMessage, response: ServerResponse) {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const attempt = current;
  const fixture = rpc;
  assert(attempt);
  if (pathname === "/rpc") {
    assert(++attempt.rpcCalls <= limits.rpcCallsPerEngine, "Fixture RPC limit exceeded");
    assert.equal(request.method, "POST");
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.referer, undefined);
    let input = "";
    for await (const chunk of request) {
      input += String(chunk);
      assert(Buffer.byteLength(input) <= 2048, "Fixture request too large");
    }
    const body = Buffer.from(JSON.stringify(fixture.respond(input)));
    if (
      attempt.engine === "webkit" &&
      attempt.phase === "signatures-A" &&
      attempt.delayedReplies < 2
    ) {
      attempt.delayedReplies++;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      response.once("close", cancel);
      try {
        if (response.destroyed) controller.abort();
        await delay(limits.signatureReplyDelayMs, undefined, { signal: controller.signal });
      } catch (error) {
        if (!controller.signal.aborted) throw error;
        attempt.cancelledDelays++;
        return;
      } finally {
        response.off("close", cancel);
      }
    }
    attempt.responseBytes += body.byteLength;
    assert(
      attempt.responseBytes <= limits.responseBytesPerEngine,
      "Fixture response limit exceeded",
    );
    response.writeHead(200, { "content-type": "application/json" }).end(body);
    return;
  }
  if (pathname === "/favicon.ico") return void response.writeHead(204).end();
  assert.equal(request.method, "GET");
  const file = resolve(dist, pathname === "/" ? "index.html" : `.${decodeURIComponent(pathname)}`);
  const mime: Record<string, string> = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
  };
  const contentType = mime[extname(file)];
  assert(!relative(dist, file).startsWith("..") && contentType, "Unexpected fixture resource");
  const body = await readFile(file);
  attempt.assets[pathname] = {
    bytes: body.byteLength,
    sha256: createHash("sha256").update(body).digest("hex"),
  };
  response.writeHead(200, { "content-type": contentType }).end(body);
}
const server = createServer((request, response) => {
  void respond(request, response).catch((error: unknown) => {
    if (current) current.failure = String(error);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const port = address.port;
let activeBrowser: Browser | undefined;
let timedOut = false;
const deadline = setTimeout(() => {
  timedOut = true;
  server.closeAllConnections();
  void activeBrowser?.close().catch((error: unknown) => cleanupErrors.push(String(error)));
}, 60_000);

async function runEngine(engine: typeof chromium | typeof webkit) {
  assert(results.length < limits.contexts);
  const origin = `http://${engine === webkit ? "localhost" : "127.0.0.1"}:${port}`;
  const attempt: Attempt = {
    engine: engine === chromium ? "chromium" : "webkit",
    rpcCalls: 0,
    responseBytes: 0,
    phases: [],
    phase: "setup",
    delayedReplies: 0,
    cancelledDelays: 0,
    external: [],
    pageErrors: [],
    diagnostics: [],
    assets: {},
    passed: false,
  };
  current = attempt;
  rpc = createRecoveryHistoryFixture();
  results.push(attempt);
  const browser = await engine.launch({ headless: true, timeout: 15_000 });
  activeBrowser = browser;
  let readFailureState: (() => Promise<string[]>) | undefined;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        attempt.external.push(route.request().url());
        await route.abort();
      } else await route.continue();
    });
    const page = await context.newPage();
    readFailureState = () =>
      page
        .locator(
          '[role="status"], [role="alert"], .selection p, .coverage h3, #discovery-fromBlock, #discovery-toBlock',
        )
        .evaluateAll((elements) =>
          elements
            .slice(0, 10)
            .map((element) =>
              (element instanceof HTMLInputElement
                ? `${element.id}=${element.value}`
                : (element.textContent ?? "")
              ).slice(0, 500),
            ),
        );
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => attempt.pageErrors.push(error.message));
    page.on("console", (message) =>
      attempt.diagnostics.push(`${message.type()}: ${message.text()}`),
    );
    const link = page.getByLabel("Shared transaction link or path", { exact: true });
    const chain = page.getByLabel("Chain ID", { exact: true });
    const safe = page.getByLabel("Safe address", { exact: true });
    const read = page.getByRole("button", { name: "Read proposal range", exact: true });
    const result = page.getByRole("heading", { name: "Bounded discovery result", exact: true });
    const selection = page.getByRole("heading", {
      name: "Explicitly selected proposal",
      exact: true,
    });
    const choice = (value: typeof proposal) =>
      page.getByRole("button", {
        name: `Select proposal ${value.safeTxHash.slice(0, 10)}…`,
        exact: true,
      });
    const sharedLink = (value: typeof proposal) =>
      `https://cold-link.invalid${buildRoute(safeRoute(value, "transactions", "pending", value.safeTxHash))}`;
    async function quiet(expected: number) {
      await page.waitForTimeout(limits.quietMs);
      assert.equal(attempt.rpcCalls, expected, "Unexpected automatic or follow-on RPC");
    }
    async function range(from: string, to: string) {
      await page.getByLabel("From block (inclusive)", { exact: true }).fill(from);
      await page.getByLabel("To block (inclusive)", { exact: true }).fill(to);
      assert.equal(
        await page.getByLabel("From block (inclusive)", { exact: true }).inputValue(),
        from,
      );
      assert.equal(await page.getByLabel("To block (inclusive)", { exact: true }).inputValue(), to);
    }
    async function select(value: typeof proposal) {
      attempt.phase = "select-proposal";
      await choice(value).click();
      await selection.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.textContent === "Explicitly selected proposal",
      );
    }
    async function apply(value: string) {
      attempt.phase = "apply-link";
      const calls = attempt.rpcCalls;
      await link.fill(value);
      assert(await read.isDisabled(), "Unapplied link must block reads");
      assert.equal(await result.count(), 0, "Link edits must clear old range results");
      assert.equal(await selection.count(), 0, "Link edits must clear old selection");
      await link.press("Tab");
      await page.keyboard.press("Enter");
      const target = page.getByRole("heading", { name: "Link target", exact: true });
      await target.waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === "Link target");
      assert(await target.evaluate((element) => document.activeElement === element));
      assert.equal(await chain.inputValue(), String(scope.chainId));
      assert.equal(await safe.inputValue(), scope.safe);
      assert.equal(await chain.getAttribute("readonly"), "");
      assert.equal(await safe.getAttribute("readonly"), "");
      await quiet(calls);
    }
    async function proposals(name: string) {
      attempt.phase = name;
      const before = attempt.rpcCalls;
      await read.click();
      await result.waitFor();
      await quiet(before + 10);
      assert.equal(await page.getByRole("button", { name: /^Select proposal / }).count(), 2);
      attempt.phases.push({ name, calls: attempt.rpcCalls - before });
    }
    await page.goto(origin);
    await page.getByRole("button", { name: "Find publications", exact: true }).click();
    await page.getByText("Use a shared transaction link", { exact: true }).click();
    await chain.fill(String(scope.chainId));
    await safe.fill(scope.safe);
    await page
      .getByLabel("Proposal publisher address", { exact: true })
      .fill(scope.proposalPublisher);
    await page
      .getByLabel("EOA signature publisher address", { exact: true })
      .fill(scope.approvalPublisher);
    await range(scope.fromBlock, scope.toBlock);
    const endpoint = page.getByLabel("Discovery RPC URL", { exact: true });
    await endpoint.fill("http://[::1]:8545/rpc-preflight-marker");
    await read.click();
    await page.getByRole("alert").waitFor();
    await quiet(0);
    assert(
      !attempt.diagnostics.some((message) => message.includes("rpc-preflight-marker")),
      "Unsupported RPC must be refused before a browser CSP fetch violation",
    );
    await endpoint.fill(`${origin}/rpc`);
    assert(await read.isEnabled());
    await link.fill(`${sharedLink(proposal)}?harmless-private-marker=1`);
    assert(await read.isDisabled());
    await page.getByRole("button", { name: "Use transaction link", exact: true }).click();
    const error = await page.getByRole("alert").innerText();
    assert.match(error, /Invalid transaction link/);
    assert(!error.includes("harmless-private-marker"));
    await quiet(0);
    await page.getByRole("button", { name: "Clear link target", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.id === "discovery-link");
    assert(await link.evaluate((element) => document.activeElement === element));
    assert.equal(await chain.getAttribute("readonly"), null);
    assert(await read.isEnabled());
    await chain.fill("");
    await safe.fill("");
    await apply(`${sharedLink(proposal).slice(0, -66)}0x${"ff".repeat(32)}`);
    await proposals("no-match");
    assert(await choice(proposal).isDisabled());
    assert(await choice(alternate).isDisabled());
    assert.match(await page.locator(".discovery-results").innerText(), /not proof of absence/);
    await apply(sharedLink(proposal));
    await proposals("target-A");
    assert(await choice(proposal).isEnabled());
    assert(await choice(alternate).isDisabled());
    await select(proposal);
    await range("30", "39");
    assert.equal(await selection.count(), 1, "Range-only edits must keep the selection");
    assert.equal(await result.count(), 0, "Range edits must clear the old result");
    const beforeSignatures = attempt.rpcCalls;
    attempt.phase = "signatures-A";
    await page
      .getByRole("button", { name: "Read signatures for selected proposal", exact: true })
      .click();
    await result.or(page.getByRole("alert")).first().waitFor({ timeout: limits.signatureResultMs });
    assert.deepEqual(
      await page.getByRole("alert").allTextContents(),
      [],
      "Signature range refused",
    );
    assert(
      await page
        .getByText("1 historical EOA signature(s) recovered in this range.", { exact: false })
        .isVisible(),
      "Expected one recovered historical signature after the range settled",
    );
    assert(attempt.rpcCalls > beforeSignatures && attempt.rpcCalls - beforeSignatures <= 28);
    attempt.phases.push({ name: "signatures-A", calls: attempt.rpcCalls - beforeSignatures });
    await apply(sharedLink(alternate));
    assert.equal(
      await page
        .getByRole("button", { name: "Review proposal and signatures offline", exact: true })
        .count(),
      0,
    );
    await range(scope.fromBlock, scope.toBlock);
    await proposals("target-B");
    assert(await choice(proposal).isDisabled());
    assert(await choice(alternate).isEnabled());
    await select(alternate);
    assert.match(await selection.locator("..").innerText(), /No signature range attached/);
    const beforeOffline = attempt.rpcCalls;
    attempt.phase = "offline-handoff";
    await page
      .getByRole("button", { name: "Review selected proposal offline", exact: true })
      .click();
    const handoffText = await page.getByLabel("Or paste JSON", { exact: true }).inputValue();
    const handoff: unknown = JSON.parse(handoffText);
    assert.deepEqual(parseProposal(handoff), alternate);
    assert.deepEqual(handoff, alternate, "No old approval may leak into the replacement handoff");
    assert(!handoffText.includes("cold-link.invalid") && !handoffText.includes(origin));
    await page.getByRole("button", { name: "Review offline", exact: true }).click();
    await page.getByRole("heading", { name: "Recovered transaction", exact: true }).waitFor();
    const recovered = page.locator('[aria-labelledby="recovered-title"]');
    assert.match(await recovered.innerText(), /0 EOA signature\(s\) recovered/);
    assert((await recovered.innerText()).includes(alternate.safeTxHash));
    await quiet(beforeOffline);
    await page.waitForFunction(
      () => document.activeElement?.textContent === "Recovered transaction",
    );
    attempt.phase = "snapshot-feedback";
    const snapshot = page.locator('[aria-labelledby="rpc-title"]');
    const snapshotRead = snapshot.getByRole("button", {
      name: "Check current Safe snapshot",
      exact: true,
    });
    await page.getByLabel("Independent RPC URL", { exact: true }).fill("http://[::1]:8545");
    await snapshotRead.focus();
    await page.keyboard.press("Enter");
    await snapshot.getByRole("alert").waitFor();
    assert.match(await snapshot.getByRole("alert").innerText(), /Could not complete this step/);
    assert.match(
      await snapshot.getByRole("status", { name: "Independent RPC status" }).innerText(),
      /Step failed/,
    );
    assert.equal(await page.locator("#file-feedback").innerText(), "");
    assert(await snapshotRead.evaluate((button) => document.activeElement === button));
    await quiet(beforeOffline);

    attempt.phase = "file-feedback";
    await page.getByRole("button", { name: "Clear input", exact: true }).click();
    assert.equal(await page.getByRole("alert").count(), 0);
    await page.getByLabel("Or paste JSON", { exact: true }).fill("{");
    await page.getByRole("button", { name: "Review offline", exact: true }).click();
    await page.locator("#file-feedback").getByRole("alert").waitFor();
    assert.equal(await snapshot.getByRole("alert").count(), 0);
    assert.equal(await page.locator("#rpc-feedback").innerText(), "");
    assert.equal(await recovered.count(), 0);
    await quiet(beforeOffline);
    assert.equal(attempt.failure, undefined);
    assert.deepEqual(attempt.external, []);
    assert.deepEqual(attempt.pageErrors, []);
    assert(
      !attempt.diagnostics.some((message) => message.includes("connect-src")),
      "Recovery RPCs must not trigger connect-src parse or fetch violations",
    );
    assert.equal(attempt.delayedReplies, engine === webkit ? 2 : 0);
    assert.equal(attempt.cancelledDelays, 0);
    assert.equal(timedOut, false);
    attempt.passed = true;
    await context.close();
  } catch (error) {
    attempt.failure ??= String(error);
    try {
      if (readFailureState) attempt.failureState = await readFailureState();
    } catch (diagnosticError) {
      attempt.diagnosticFailure = String(diagnosticError);
    }
    throw error;
  } finally {
    await browser.close();
    activeBrowser = undefined;
  }
}
try {
  await runEngine(chromium);
  await runEngine(webkit);
} catch (error) {
  const message =
    `${current?.engine ?? "setup"}: ${String(error)}; phase=${current?.phase}; RPCs=${current?.rpcCalls}; UI=${JSON.stringify(current?.failureState ?? current?.diagnosticFailure)}`
      .slice(0, 4000)
      .replaceAll("%", "%25")
      .replaceAll("\r", "%0D")
      .replaceAll("\n", "%0A");
  console.error(`::error title=Recovery link fixture::${message}`);
  throw error;
} finally {
  clearTimeout(deadline);
  server.closeAllConnections();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ results, timedOut, cleanupErrors, limits }, null, 2),
  );
}
assert.deepEqual(cleanupErrors, []);
console.log(
  JSON.stringify({
    passed: true,
    engines: results.map((entry) => ({ engine: entry.engine, rpcCalls: entry.rpcCalls })),
  }),
);
