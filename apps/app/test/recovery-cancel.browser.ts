import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Browser, type Locator } from "playwright";
import { z } from "zod";
import { createRecoveryHistoryFixture, proposal, scope } from "./recovery-history-fixture.js";

// Controlled file/RPC stalls over the built UI, not device or chain qualification.
const project = fileURLToPath(new URL("../../..", import.meta.url));
const reportPath = process.env.SAFU_RECOVERY_CANCEL_REPORT;
if (!reportPath || !isAbsolute(reportPath) || !relative(project, reportPath).startsWith(`..${sep}`))
  throw new Error("Report path must be absolute and outside the repository");
const output = reportPath;
await mkdir(output, { recursive: true });
const dist = resolve(project, "apps/app/recovery/dist");
const limits = { contexts: 2, calls: 16, responseBytes: 128 * 1024, holdMs: 5000, quietMs: 250 };
const heldRequest = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: z.number().int(),
    method: z.literal("eth_chainId"),
    params: z.array(z.unknown()).optional(),
  })
  .strict();
type Attempt = {
  engine: string;
  phase: string;
  mode: "hold" | "history";
  calls: number;
  held: number;
  closed: number;
  responseBytes: number;
  external: string[];
  errors: string[];
  diagnostics: string[];
  assets: Record<string, string>;
  failure?: string;
  failureState?: { active: string; regions: string[] };
  diagnosticFailure?: string;
  passed: boolean;
};
const results: Attempt[] = [];
const cleanupErrors: string[] = [];
let current: Attempt | undefined;
let history = createRecoveryHistoryFixture();
let heldClosed: Promise<void> | undefined;
async function respond(request: IncomingMessage, response: ServerResponse) {
  const attempt = current;
  assert(attempt);
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  if (pathname === "/rpc") {
    assert(++attempt.calls <= limits.calls, "RPC budget exceeded");
    assert.equal(request.method, "POST");
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.referer, undefined);
    let input = "";
    for await (const chunk of request) {
      input += String(chunk);
      assert(Buffer.byteLength(input) <= 2048, "Request budget exceeded");
    }
    if (attempt.mode === "hold") {
      heldRequest.parse(JSON.parse(input));
      attempt.held++;
      const timer = setTimeout(() => {
        attempt.failure = "Held RPC expired instead of being cancelled";
        response.destroy();
      }, limits.holdMs);
      heldClosed = new Promise<void>((done) =>
        response.once("close", () => {
          clearTimeout(timer);
          attempt.closed++;
          done();
        }),
      );
      server.emit("fixture-held");
      return;
    }
    const body = Buffer.from(JSON.stringify(history.respond(input)));
    attempt.responseBytes += body.byteLength;
    assert(attempt.responseBytes <= limits.responseBytes, "Response budget exceeded");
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
  assert(!relative(dist, file).startsWith("..") && contentType, "Unexpected resource");
  const body = await readFile(file);
  attempt.assets[pathname] = createHash("sha256").update(body).digest("hex");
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
    engine: engine.name(),
    phase: "file-cancel",
    mode: "hold",
    calls: 0,
    held: 0,
    closed: 0,
    responseBytes: 0,
    external: [],
    errors: [],
    diagnostics: [],
    assets: {},
    passed: false,
  };
  current = attempt;
  history = createRecoveryHistoryFixture();
  results.push(attempt);
  const browser = await engine.launch({ headless: true, timeout: 15_000 });
  activeBrowser = browser;
  let readFailureState: (() => Promise<{ active: string; regions: string[] }>) | undefined;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.addCookies([{ name: "ambient", value: "fixture-only", url: origin }]);
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        attempt.external.push(route.request().url());
        await route.abort();
      } else await route.continue();
    });
    await context.addInitScript({
      content: `
      const original = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        if (this.name !== "cancel-fixture.json") return original.call(this);
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("File fixture hold expired")), 5000);
          window.addEventListener("release-fixture-file", () => {
            clearTimeout(timer);
            resolve(original.call(this));
          }, { once: true });
        });
      };
      let earlyResultFrame = false;
      window.addEventListener("begin-result-frame", () => { earlyResultFrame = true; });
      window.addEventListener("end-result-frame", () => { earlyResultFrame = false; });
      const nativeFrame = window.requestAnimationFrame;
      window.requestAnimationFrame = function (callback) {
        if (earlyResultFrame && String(callback).includes("focus")) {
          earlyResultFrame = false;
          callback(performance.now());
          return 0;
        }
        return nativeFrame.call(window, callback);
      };
    `,
    });
    const page = await context.newPage();
    readFailureState = () =>
      page.evaluate(() => ({
        active: `${document.activeElement?.tagName}:${document.activeElement?.id}`,
        regions: Array.from(document.querySelectorAll('h2,h3,[role="status"],[role="alert"]'))
          .slice(0, 12)
          .map((element) => (element.textContent ?? "").slice(0, 200)),
      }));
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => attempt.errors.push(error.message));
    page.on("console", (message) =>
      attempt.diagnostics.push(`${message.type()}: ${message.text()}`),
    );
    async function focus(target: Locator) {
      const handle = await target.elementHandle();
      assert(handle);
      try {
        await page.waitForFunction((element) => document.activeElement === element, handle);
      } finally {
        await handle.dispose();
      }
    }
    async function quiet() {
      const calls = attempt.calls;
      await page.waitForTimeout(limits.quietMs);
      assert.equal(attempt.calls, calls, "Cancellation must not start follow-on reads");
      assert.equal(attempt.failure, undefined);
    }
    async function start(button: Locator) {
      attempt.mode = "hold";
      await Promise.all([
        once(server, "fixture-held", { signal: AbortSignal.timeout(8000) }),
        button.click(),
      ]);
      assert(heldClosed);
    }
    async function closed() {
      assert(heldClosed);
      await heldClosed;
      assert.equal(attempt.closed, attempt.held);
      await quiet();
    }
    async function cancel(name: string, target: Locator) {
      const button = page.getByRole("button", { name, exact: true });
      await button.focus();
      assert(await button.evaluate((element) => document.activeElement === element));
      await page.keyboard.press("Enter");
      await closed();
      await focus(target);
    }

    await page.goto(origin);
    const file = page.getByLabel("Choose a JSON file", { exact: true });
    const text = page.getByLabel("Or paste JSON", { exact: true });
    await file.setInputFiles({
      name: "cancel-fixture.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(proposal)),
    });
    const fileCancel = page.getByRole("button", { name: "Cancel", exact: true });
    await fileCancel.focus();
    assert(await fileCancel.evaluate((element) => document.activeElement === element));
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.dispatchEvent(new Event("release-fixture-file")));
    await focus(file);
    await quiet();
    assert.equal(await text.inputValue(), "");
    assert.match(await page.locator("#file-feedback").innerText(), /Cancelled/);
    assert.equal(attempt.calls, 0);

    await text.fill(JSON.stringify(proposal));
    attempt.phase = "offline-result";
    await page.evaluate(() => window.dispatchEvent(new Event("begin-result-frame")));
    await page.getByRole("button", { name: "Review offline", exact: true }).click();
    await focus(page.getByRole("heading", { name: "Recovered transaction", exact: true }));
    await page.evaluate(() => window.dispatchEvent(new Event("end-result-frame")));
    const rpc = page.getByLabel("Independent RPC URL", { exact: true });
    const check = page.getByRole("button", { name: "Check current Safe snapshot", exact: true });
    await rpc.fill(`${origin}/rpc`);
    attempt.phase = "snapshot-cancel";
    await start(check);
    await cancel("Cancel check", check);
    attempt.phase = "endpoint-edit";
    await start(check);
    await rpc.fill(`${origin}/rpc?changed=1`);
    await closed();
    await focus(rpc);
    attempt.phase = "file-edit";
    await start(check);
    await text.fill("{");
    await closed();
    await focus(text);
    assert.equal(
      await page.getByRole("heading", { name: "Recovered transaction", exact: true }).count(),
      0,
    );

    await page.getByRole("button", { name: "Find publications", exact: true }).click();
    await page.getByLabel("Chain ID", { exact: true }).fill(String(scope.chainId));
    await page.getByLabel("Safe address", { exact: true }).fill(scope.safe);
    await page
      .getByLabel("Proposal publisher address", { exact: true })
      .fill(scope.proposalPublisher);
    await page
      .getByLabel("EOA signature publisher address", { exact: true })
      .fill(scope.approvalPublisher);
    await page.getByLabel("From block (inclusive)", { exact: true }).fill(scope.fromBlock);
    await page.getByLabel("To block (inclusive)", { exact: true }).fill(scope.toBlock);
    await page.getByLabel("Discovery RPC URL", { exact: true }).fill(`${origin}/rpc`);
    const read = page.getByRole("button", { name: "Read proposal range", exact: true });
    attempt.phase = "proposal-cancel";
    await start(read);
    await cancel("Cancel range", read);
    attempt.phase = "select-proposal";
    attempt.mode = "history";
    await page.evaluate(() => window.dispatchEvent(new Event("begin-result-frame")));
    await read.click();
    await focus(page.getByRole("heading", { name: "Bounded discovery result", exact: true }));
    await page.evaluate(() => window.dispatchEvent(new Event("end-result-frame")));
    await page
      .getByRole("button", {
        name: `Select proposal ${proposal.safeTxHash.slice(0, 10)}…`,
        exact: true,
      })
      .click();
    await focus(page.getByRole("heading", { name: "Explicitly selected proposal", exact: true }));
    const from = page.getByLabel("From block (inclusive)", { exact: true });
    await from.fill("30");
    await page.getByLabel("To block (inclusive)", { exact: true }).fill("39");
    const signatures = page.getByRole("button", {
      name: "Read signatures for selected proposal",
      exact: true,
    });
    attempt.phase = "signature-cancel";
    await start(signatures);
    await cancel("Cancel range", signatures);
    attempt.phase = "scope-edit";
    await start(signatures);
    await from.fill("31");
    await closed();
    await focus(from);
    assert.equal(
      await page.getByRole("heading", { name: "Bounded discovery result", exact: true }).count(),
      0,
    );
    assert.equal(attempt.calls, limits.calls);
    assert.equal(attempt.held, 6);
    assert.deepEqual(attempt.errors, []);
    assert.deepEqual(attempt.external, []);
    assert.equal(attempt.failure, undefined);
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
    `${current?.engine}: ${String(error)}; phase=${current?.phase}; calls=${current?.calls}; UI=${JSON.stringify(current?.failureState ?? current?.diagnosticFailure)}`
      .slice(0, 4000)
      .replaceAll("%", "%25")
      .replaceAll("\r", "%0D")
      .replaceAll("\n", "%0A");
  console.error(`::error title=Recovery cancellation fixture::${message}`);
  throw error;
} finally {
  clearTimeout(deadline);
  server.closeAllConnections();
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify({ results, limits, timedOut, cleanupErrors }, null, 2),
  );
}
assert.deepEqual(cleanupErrors, []);
console.log(JSON.stringify({ passed: true, engines: results.map((entry) => entry.engine) }));
