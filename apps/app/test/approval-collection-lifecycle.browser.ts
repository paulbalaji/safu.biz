import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit, type Page } from "playwright";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import {
  createProposal,
  ownerSignatureSchema,
  proposalInspectionSchema,
  safeTypedData,
} from "@safu/core";
import { numberToHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

const project = resolve(import.meta.dirname, "../../..");
const component = join(project, "apps/app/src/components/ApprovalCollection.tsx");
const fixture = join(project, "apps/app/test/approval-collection-lifecycle.fixture.tsx");
const modes = [
  "normal",
  "mount-layout",
  "hash-layout",
  "snapshot-layout",
  "disabled",
  "hash-cancel",
  "owners-cancel",
  "unmount",
  "wrong-proposal",
] as const;
const stateSchema = z.strictObject({
  mode: z.enum(modes),
  reads: z.number().int().min(0).max(1),
  readsSettled: z.number().int().min(0).max(1),
  changes: z.array(z.array(ownerSignatureSchema).max(2)).max(2),
  trace: z.array(z.string().max(48)).max(32),
  count: z.string().max(24).nullable(),
  message: z.string().max(256).nullable(),
  error: z.string().max(256).nullable(),
  busy: z.boolean(),
});
async function bounded<T>(operation: Promise<T>, milliseconds: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_done, fail) => {
        timer = setTimeout(
          () => fail(new Error(`${label} exceeded ${milliseconds}ms`)),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function invoke(page: Page, method: "begin" | "cancel" | "release" | "state" | "cleanup") {
  return page.evaluate((name) => {
    const control: unknown = Reflect.get(window, "approvalLifecycle");
    if (!control || typeof control !== "object") throw new Error("Lifecycle control missing");
    const operation: unknown = Reflect.get(control, name);
    if (typeof operation !== "function") throw new Error("Lifecycle operation missing");
    return operation();
  }, method);
}
async function readState(page: Page) {
  return stateSchema.parse(await invoke(page, "state"));
}

/** Actual component lifecycle regression; synthetic layout input is not trusted-user timing. */
export async function runApprovalLifecycleChecks(options: {
  engines: readonly ("chromium" | "webkit")[];
  output: string;
  // Standalone source-review control only; ordinary CI never enables this option.
  baseline?: boolean;
}) {
  assert(isAbsolute(options.output) && relative(project, options.output).startsWith(".."));
  assert(options.engines.length >= 1 && options.engines.length <= 2);
  assert.equal(new Set(options.engines).size, options.engines.length);
  await mkdir(options.output, { mode: 0o700 });
  const directory = await mkdtemp(join(tmpdir(), "safu-approval-lifecycle-"));
  const source = await readFile(component, "utf8");
  let usedSource = source;
  let copiedSource: string | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  const dist = join(directory, "dist");
  const artifacts: { path: string; bytes: number; sha256: string }[] = [];
  const results: unknown[] = [];
  const failures: string[] = [];
  try {
    if (options.baseline) {
      assert.equal(source.match(/useLayoutEffect/g)?.length, 3);
      usedSource = source.replaceAll("useLayoutEffect", "useEffect");
      assert.equal(
        createHash("sha256").update(usedSource).digest("hex"),
        "4e2dfdb349e45a246a794b66035308aeeba85300c1f8570fa580aa5b859d21ff",
        "Standalone baseline must remain the exact original component",
      );
      copiedSource = join(directory, "ApprovalCollection-baseline.tsx");
      const relocated = usedSource.replaceAll(
        /from "(\.\.?\/[^"]+)"|import "(\.\.?\/[^"]+)"/g,
        (statement: string, imported: string | undefined, css: string | undefined) => {
          const name = imported ?? css;
          if (!name) throw new Error("Baseline relative import missing");
          const absolute = resolve(project, "apps/app/src/components", name);
          return statement.replace(JSON.stringify(name), JSON.stringify(absolute));
        },
      );
      await writeFile(copiedSource, relocated, { flag: "wx", mode: 0o600 });
      await writeFile(join(options.output, "baseline-component.tsx"), usedSource, {
        flag: "wx",
        mode: 0o600,
      });
      await writeFile(join(options.output, "baseline-relocated.tsx"), relocated, {
        flag: "wx",
        mode: 0o600,
      });
    }
    await writeFile(
      join(directory, "index.html"),
      `<!doctype html><html><body><div id="root"></div><script type="module" src="/entry.tsx"></script></body></html>`,
      { flag: "wx", mode: 0o600 },
    );
    await writeFile(join(directory, "entry.tsx"), `import ${JSON.stringify(fixture)};\n`, {
      flag: "wx",
      mode: 0o600,
    });
    // Compile actual production React/component bytes; no Vite dev client is served.
    await bounded(
      build({
        configFile: false,
        root: directory,
        cacheDir: join(directory, "cache"),
        plugins: [react()],
        build: { outDir: dist, emptyOutDir: false, sourcemap: false },
        resolve: {
          alias: [
            ...(copiedSource
              ? [
                  {
                    find: /^\.\.\/src\/components\/ApprovalCollection\.js$/,
                    replacement: copiedSource,
                  },
                ]
              : []),
            { find: /^@safu\/core$/, replacement: join(project, "packages/core/dist/index.js") },
            { find: /^@safu\/core\/(.*)$/, replacement: join(project, "packages/core/dist/$1.js") },
            { find: "react", replacement: join(project, "apps/app/node_modules/react") },
            { find: "react-dom", replacement: join(project, "apps/app/node_modules/react-dom") },
          ],
        },
      }),
      10_000,
      "Lifecycle scratch build (outer supervisor owns physical termination)",
    );
    const entries = await readdir(dist, { recursive: true, withFileTypes: true });
    assert(
      entries.every((entry) => entry.isDirectory() || entry.isFile()),
      "No special output files",
    );
    const files = entries.filter((entry) => entry.isFile());
    assert(files.length > 0 && files.length < 16, "Lifecycle compiled file budget");
    const sizes = await Promise.all(
      files.map(async (entry) => {
        const file = join(entry.parentPath, entry.name);
        const size = await stat(file);
        return { file, path: `/${relative(dist, file).split("\\").join("/")}`, bytes: size.size };
      }),
    );
    assert(
      sizes.reduce((bytes, item) => bytes + item.bytes, 0) <= 8 * 1024 * 1024,
      "Lifecycle compiled byte budget",
    );
    const content = new Map(
      await Promise.all(
        sizes.map(async (item) => {
          const bytes = await readFile(item.file);
          assert.equal(bytes.length, item.bytes);
          artifacts.push({
            path: item.path,
            bytes: bytes.length,
            sha256: createHash("sha256").update(bytes).digest("hex"),
          });
          return [item.path, bytes] as const;
        }),
      ),
    );
    const mime: Readonly<Record<string, string>> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
    };
    server = createServer((request, response) => {
      const raw = request.url ?? "/";
      if (
        request.method !== "GET" ||
        raw.includes("..") ||
        raw.includes("%") ||
        raw.includes("\\")
      ) {
        response.writeHead(404).end();
        return;
      }
      const url = URL.parse(raw, "http://127.0.0.1");
      if (!url || url.origin !== "http://127.0.0.1") {
        response.writeHead(404).end();
        return;
      }
      const path = url.pathname === "/" ? "/index.html" : url.pathname;
      const bytes = url.search === "" ? content.get(path) : undefined;
      if (!bytes) {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, {
        "Content-Type": mime[extname(path)] ?? "application/octet-stream",
        "Content-Length": bytes.length,
        "Cache-Control": "no-store",
      });
      response.end(bytes);
    });
    server.requestTimeout = 5_000;
    server.headersTimeout = 5_000;
    server.keepAliveTimeout = 1_000;
    server.listen(0, "127.0.0.1");
    await bounded(once(server, "listening"), 5_000, "Lifecycle static server launch");
    const address = server.address();
    assert(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    const alice = privateKeyToAccount(numberToHex(1, { size: 32 }));
    const bob = privateKeyToAccount(numberToHex(2, { size: 32 }));
    const proposal = createProposal({
      chainId: 31337,
      safe: "0x1111111111111111111111111111111111111111",
      transaction: {
        to: alice.address,
        value: "0",
        data: "0x",
        operation: 0,
        nonce: "0",
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
      },
    });
    const nextProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, value: "1" },
    });
    const signatures = async (transaction: typeof proposal) =>
      Promise.all(
        [alice, bob].map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(transaction)),
        })),
      );
    const approvals = await signatures(proposal);
    const nextApprovals = await signatures(nextProposal);
    const inspection = proposalInspectionSchema.parse({
      chainId: proposal.chainId,
      safe: proposal.safe,
      version: "1.5.0",
      blockNumber: "123",
      nonce: "0",
      owners: [alice.address, bob.address],
      threshold: 2,
      contractHash: proposal.safeTxHash,
      nonceMatches: true,
    });
    await options.engines.reduce<Promise<void>>(async (previousEngine, engine) => {
      await previousEngine;
      const browser = await (engine === "chromium" ? chromium : webkit).launch({ timeout: 10_000 });
      try {
        await modes.reduce<Promise<void>>(async (previousMode, mode) => {
          await previousMode;
          const context = await browser.newContext();
          const errors: string[] = [];
          const unexpected: string[] = [];
          let requests = 0;
          const before = failures.length;
          let casePage: Page | undefined;
          try {
            await context.route("**/*", async (route) => {
              requests += 1;
              const url = new URL(route.request().url());
              if (
                requests > 128 ||
                route.request().method() !== "GET" ||
                url.origin !== origin ||
                url.pathname.startsWith("/api/")
              ) {
                if (unexpected.length < 8)
                  unexpected.push(`${route.request().method()} ${url.pathname}`);
                await route.abort();
              } else await route.continue();
            });
            await context.routeWebSocket("**/*", (socket) => {
              if (unexpected.length < 8) unexpected.push("websocket");
              socket.close();
            });
            await context.addInitScript(
              (input) => {
                Reflect.set(window, "approvalLifecycleInput", input);
                Reflect.set(window, "approvalLifecycleWalletCalls", 0);
                Reflect.set(window, "ethereum", {
                  request() {
                    Reflect.set(window, "approvalLifecycleWalletCalls", 1);
                    throw new Error("Lifecycle fixture never requests a wallet");
                  },
                });
              },
              { mode, proposal, nextProposal, inspection, approvals, nextApprovals },
            );
            const page = await context.newPage();
            casePage = page;
            page.setDefaultTimeout(5_000);
            page.on("pageerror", (error) => {
              if (errors.length < 8) errors.push(error.message.slice(0, 256));
            });
            await bounded(
              (async () => {
                await page.goto(origin, { timeout: 5_000 });
                await page.waitForFunction(
                  () =>
                    document.documentElement.dataset.ready === "true" &&
                    document.documentElement.dataset.passive === "true",
                  undefined,
                  { polling: 20, timeout: 5_000 },
                );
                await invoke(page, "begin");
                if (mode === "normal")
                  await page.getByTestId("approval-files").setInputFiles({
                    name: "normal-approvals.json",
                    mimeType: "application/json",
                    buffer: Buffer.from(JSON.stringify(approvals)),
                  });
                const cancelled = ["disabled", "hash-cancel", "owners-cancel", "unmount"].includes(
                  mode,
                );
                if (cancelled) {
                  assert.equal((await readState(page)).reads, 1);
                  await invoke(page, "cancel");
                }
                await invoke(page, "release");
                await page.waitForFunction(
                  ({ successful, cancellationExpected }) => {
                    const control: unknown = Reflect.get(window, "approvalLifecycle");
                    if (!control || typeof control !== "object") return false;
                    const operation: unknown = Reflect.get(control, "state");
                    if (typeof operation !== "function") return false;
                    const state: unknown = operation();
                    if (!state || typeof state !== "object") return false;
                    if (cancellationExpected) return Reflect.get(state, "readsSettled") === 1;
                    if (successful) {
                      const changes: unknown = Reflect.get(state, "changes");
                      // The callback runs before React commits the parent entries and status.
                      const message: unknown = Reflect.get(state, "message");
                      return (
                        Array.isArray(changes) &&
                        changes.length === 1 &&
                        Reflect.get(state, "count") === "2 / 2" &&
                        typeof message === "string" &&
                        message.startsWith("2 owner approvals checked") &&
                        Reflect.get(state, "error") === null &&
                        Reflect.get(state, "busy") === false
                      );
                    }
                    return typeof Reflect.get(state, "error") === "string";
                  },
                  { successful: mode !== "wrong-proposal", cancellationExpected: cancelled },
                  { polling: 20, timeout: 2_000 },
                );
                if (cancelled)
                  await page.evaluate(() => new Promise<void>((done) => setTimeout(done, 0)));
                const state = await readState(page);
                if (cancelled || mode === "wrong-proposal") assert.deepEqual(state.changes, []);
                else {
                  const expected = mode === "hash-layout" ? nextApprovals : approvals;
                  assert.equal(state.changes.length, 1);
                  assert.deepEqual(
                    state.changes[0],
                    [...expected].sort((a, b) => (BigInt(a.owner) < BigInt(b.owner) ? -1 : 1)),
                  );
                  assert.equal(state.count, "2 / 2");
                  assert.match(state.message ?? "", /^2 owner approvals checked/);
                  assert.equal(state.error, null);
                  assert.equal(state.busy, false);
                }
                if (mode === "wrong-proposal")
                  assert.match(
                    state.error ?? "",
                    /invalid, duplicate, wrong-proposal or non-owner/,
                  );
                assert.equal(
                  await page.evaluate(() => Reflect.get(window, "approvalLifecycleWalletCalls")),
                  0,
                );
                assert.deepEqual(errors, []);
                assert.deepEqual(unexpected, []);
                results.push({ engine, requests, ...state });
                await invoke(page, "cleanup");
              })(),
              8_000,
              `${engine}/${mode} lifecycle case`,
            );
          } catch (error) {
            assert(failures.length < 18);
            failures.push(
              `${engine}/${mode}: ${error instanceof Error ? error.message.slice(0, 512) : "unknown error"}`,
            );
            if (results.length < 18 && failures.length > before) {
              const state = casePage
                ? await bounded(readState(casePage), 500, "Failed lifecycle readback").catch(
                    (readbackError: unknown) => ({
                      diagnosticError:
                        readbackError instanceof Error
                          ? readbackError.message.slice(0, 256)
                          : "State unavailable",
                    }),
                  )
                : undefined;
              results.push({ engine, mode, requests, errors, unexpected, state, failed: true });
            }
          } finally {
            await bounded(context.close(), 5_000, "Lifecycle context close");
          }
        }, Promise.resolve());
      } finally {
        await bounded(browser.close(), 5_000, "Lifecycle browser close");
      }
    }, Promise.resolve());
  } finally {
    try {
      const current = server;
      if (current) {
        current.closeAllConnections();
        await bounded(
          new Promise<void>((done, fail) =>
            current.close((error) => (error ? fail(error) : done())),
          ),
          5_000,
          "Lifecycle static server close",
        );
      }
    } finally {
      assert.equal(await readFile(component, "utf8"), source, "Lifecycle source remains unchanged");
      await writeFile(
        join(options.output, "results.json"),
        JSON.stringify(
          {
            baseline: options.baseline === true,
            sourceSha256: createHash("sha256").update(source).digest("hex"),
            exercisedSourceSha256: createHash("sha256").update(usedSource).digest("hex"),
            compilation:
              "Production-mode Vite/React, fresh scratch root and outputs, no dev client or WebSocket server",
            artifactDirectory: directory,
            artifacts: artifacts.toSorted((left, right) => left.path.localeCompare(right.path)),
            scope:
              "Actual ReactDOM/browser File; layout changes are artificial programmatic events, not trusted input or CI-failure attribution. No paint/latency/production proof.",
            results,
            failures,
          },
          null,
          2,
        ) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      // Keep the bounded scratch source/dist and failed evidence outside Git.
    }
  }
  assert.deepEqual(failures, [], "All approval lifecycle controls must pass");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  assert(args.length === 1 || (args.length === 2 && args[1] === "--baseline"));
  const output = args[0];
  assert(output, "Pass a fresh absolute output directory outside the repository");
  await runApprovalLifecycleChecks({
    engines: ["chromium", "webkit"],
    output,
    baseline: args[1] === "--baseline",
  });
}
