import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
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
  // Optional styled standalone captures; original nine cases and defaults remain unchanged.
  camera?: boolean;
}) {
  assert(isAbsolute(options.output) && relative(project, options.output).startsWith(".."));
  assert(options.engines.length >= 1 && options.engines.length <= 2);
  assert.equal(new Set(options.engines).size, options.engines.length);
  const camera = options.camera === true;
  if (camera) {
    assert(!options.baseline, "Camera and historical source baseline are separate controls");
    assert(/^\/tmp\/safu-approval-lifecycle-camera-[A-Za-z0-9_-]{1,48}$/.test(options.output));
  }
  await mkdir(options.output, { mode: 0o700 });
  const cameraOwner = camera ? await lstat(options.output) : undefined;
  if (cameraOwner) {
    assert(cameraOwner.isDirectory() && !cameraOwner.isSymbolicLink());
    assert.equal(cameraOwner.uid, process.getuid?.());
    assert.equal(cameraOwner.mode & 0o777, 0o700);
  }
  const directory = await mkdtemp(join(tmpdir(), "safu-approval-lifecycle-"));
  const source = await readFile(component, "utf8");
  let usedSource = source;
  let copiedSource: string | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  const dist = join(directory, "dist");
  const artifacts: { path: string; bytes: number; sha256: string }[] = [];
  const results: unknown[] = [];
  const failures: string[] = [];
  type CameraResponse = { path: string; status: number; resource: string; contentType: string };
  async function fontWitness(page: Page, mode: "normal" | "wrong-proposal") {
    return bounded(
      page.evaluate(
        async (statusId) => {
          await document.fonts.ready;
          const faces: FontFace[] = [];
          document.fonts.forEach((face) => faces.push(face));
          if (faces.length === 0 || faces.length > 8)
            throw new Error("Bounded declared app faces required");
          const fontHelpers = {
            family(name: string) {
              return name.replaceAll('"', "").replaceAll("'", "").trim();
            },
            describe(face: FontFace) {
              return {
                family: face.family,
                style: face.style,
                weight: face.weight,
                status: face.status,
                unicodeRange: face.unicodeRange,
              };
            },
          };
          return [
            { selector: `[data-testid=${statusId}]`, expected: "Manrope" },
            { selector: ".collection-heading h2", expected: "Space Grotesk" },
            { selector: "[data-testid=approval-count]", expected: "Space Grotesk" },
          ].reduce<
            Promise<
              {
                selector: string;
                expected: string;
                fontFamily: string;
                font: string;
                text: string;
                declared: ReturnType<typeof fontHelpers.describe>[];
                loaded: ReturnType<typeof fontHelpers.describe>[];
                checked: boolean;
              }[]
            >
          >(async (previous, target) => {
            const result = await previous;
            const element = document.querySelector(target.selector);
            if (!(element instanceof HTMLElement) || element.getClientRects().length === 0)
              throw new Error("Actual rendered font target missing");
            const style = getComputedStyle(element);
            if (
              style.fontFamily.length > 256 ||
              fontHelpers.family(style.fontFamily.split(",")[0] ?? "") !== target.expected
            )
              throw new Error("Captured target must use the expected primary app family");
            const text = element.textContent?.trim() ?? "";
            if (!text || text.length > 256) throw new Error("Bounded actual font sample required");
            const declared = faces.filter(
              (face) => fontHelpers.family(face.family) === target.expected,
            );
            if (declared.length === 0 || declared.length > 2)
              throw new Error("Expected declared faces missing");
            const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} "${target.expected}"`;
            if (font.length > 128) throw new Error("Bounded computed font query required");
            const loaded = await document.fonts.load(font, text);
            if (
              loaded.length === 0 ||
              loaded.length > 2 ||
              loaded.some(
                (face) =>
                  !declared.includes(face) ||
                  fontHelpers.family(face.family) !== target.expected ||
                  face.status !== "loaded",
              )
            )
              throw new Error("Positive matching loaded app faces required");
            if (!document.fonts.check(font, text))
              throw new Error("Actual target font load unavailable");
            const summaries = [...declared, ...loaded].map(fontHelpers.describe);
            if (
              summaries.some(
                (face) =>
                  face.family.length > 64 ||
                  face.style.length > 48 ||
                  face.weight.length > 48 ||
                  face.unicodeRange.length > 1024,
              )
            )
              throw new Error("Font metadata bound");
            result.push({
              ...target,
              fontFamily: style.fontFamily,
              font,
              text,
              declared: declared.map(fontHelpers.describe),
              loaded: loaded.map(fontHelpers.describe),
              checked: true,
            });
            return result;
          }, Promise.resolve([]));
        },
        mode === "normal" ? "approval-message" : "approval-error",
      ),
      1500,
      "Positive captured font witness within existing case deadline",
    );
  }
  const cameraImages: {
    engine: string;
    mode: string;
    width: number;
    height: number;
    path: string;
    bytes: number;
    sha256: string;
    statusText: string;
    statusRole: string | null;
    statusClass: string | null;
    fontWitness: Awaited<ReturnType<typeof fontWitness>>;
    assetResponses: CameraResponse[];
  }[] = [];
  const cameraFonts: { path: string; bytes: number; sha256: string }[] = [];
  let cameraBytes = 0;
  let cameraStyleBody: Buffer | undefined;
  let cameraStyle: { path: string; bytes: number; sha256: string } | undefined;
  const cameraIO: {
    engine: string;
    mode: string;
    requests: number;
    localGETs: number;
    fontGETs: number;
    APIRequests: number;
    otherRequests: number;
    assetResponses: CameraResponse[];
    responseOverflow: boolean;
  }[] = [];
  async function capturePair(
    page: Page,
    engine: string,
    mode: "normal" | "wrong-proposal",
    responses: readonly CameraResponse[],
    responseOverflow: () => boolean,
  ) {
    assert(camera && cameraOwner);
    function assets() {
      assert.equal(responseOverflow(), false, "Bounded font/style response ledger");
      assert(responses.length > 0 && responses.length <= 16);
      assert(
        responses.every((row) => row.status === 200),
        "Captured app font/style responses must succeed",
      );
      assert(
        responses.some(
          (row) => row.resource === "stylesheet" && row.contentType.startsWith("text/css"),
        ),
      );
      for (const path of ["/fonts/manrope-latin.woff2", "/fonts/space-grotesk-latin.woff2"])
        assert(
          responses.some(
            (row) =>
              row.path === path &&
              row.resource === "font" &&
              row.contentType.startsWith("font/woff2"),
          ),
        );
      return responses.map((row) => ({ ...row }));
    }
    const originalViewport = page.viewportSize();
    assert(originalViewport);
    const originalScroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    try {
      await [
        { width: 1280, height: 960 },
        { width: 390, height: 1200 },
      ].reduce<Promise<void>>(async (previous, viewport) => {
        await previous;
        assert(cameraImages.length < options.engines.length * 4 && cameraImages.length < 8);
        const owner = await lstat(options.output);
        assert(owner.isDirectory() && !owner.isSymbolicLink());
        assert.equal(owner.dev, cameraOwner.dev);
        assert.equal(owner.ino, cameraOwner.ino);
        assert.equal(owner.uid, cameraOwner.uid);
        assert.equal(owner.mode & 0o777, 0o700);
        await page.setViewportSize(viewport);
        const status = page.getByTestId(mode === "normal" ? "approval-message" : "approval-error");
        await status.scrollIntoViewIfNeeded({ timeout: 500 });
        assert.equal(await status.isVisible(), true);
        const text = (await status.textContent()) ?? "";
        assert(text.length > 0 && text.length <= 256);
        assert.equal(await status.getAttribute("role"), mode === "normal" ? "status" : "alert");
        const typefaces = await fontWitness(page, mode);
        assets();
        const bytes = await page.screenshot({
          type: "png",
          fullPage: false,
          animations: "disabled",
          timeout: 1500,
        });
        assert(bytes.length > 24 && bytes.length <= 2 * 1024 * 1024);
        assert(bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")));
        assert.equal(bytes.readUInt32BE(8), 13);
        assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
        assert.equal(bytes.readUInt32BE(16), viewport.width);
        assert.equal(bytes.readUInt32BE(20), viewport.height);
        cameraBytes += bytes.length;
        assert(cameraBytes <= 8 * 1024 * 1024, "All optional lifecycle PNGs <=8MiB");
        const path = join(options.output, `${engine}-${mode}-${viewport.width}.png`);
        await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
        cameraImages.push({
          engine,
          mode,
          ...viewport,
          path,
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          statusText: text,
          statusRole: await status.getAttribute("role"),
          statusClass: await status.getAttribute("class"),
          fontWitness: typefaces,
          assetResponses: assets(),
        });
      }, Promise.resolve());
    } finally {
      await page.setViewportSize(originalViewport);
      await page.evaluate((position) => scrollTo(position.x, position.y), originalScroll);
    }
  }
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
    if (camera) {
      const path = join(project, "apps/app/src/styles.css");
      const before = await lstat(path);
      assert(
        before.isFile() &&
          !before.isSymbolicLink() &&
          before.nlink === 1 &&
          before.size <= 512 * 1024,
      );
      cameraStyleBody = await bounded(readFile(path), 2000, "Optional style source read");
      const after = await lstat(path);
      assert.equal(cameraStyleBody.length, before.size);
      assert.equal(after.dev, before.dev);
      assert.equal(after.ino, before.ino);
      assert.equal(after.size, before.size);
      assert.equal(after.mtimeMs, before.mtimeMs);
      assert.equal(after.ctimeMs, before.ctimeMs);
      cameraStyle = {
        path,
        bytes: cameraStyleBody.length,
        sha256: createHash("sha256").update(cameraStyleBody).digest("hex"),
      };
    }
    await writeFile(
      join(directory, "index.html"),
      `<!doctype html><html><body><div id="root"></div><script type="module" src="/entry.tsx"></script></body></html>`,
      { flag: "wx", mode: 0o600 },
    );
    await writeFile(
      join(directory, "entry.tsx"),
      (camera ? `import ${JSON.stringify(join(project, "apps/app/src/styles.css"))};\n` : "") +
        `import ${JSON.stringify(fixture)};\n`,
      {
        flag: "wx",
        mode: 0o600,
      },
    );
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
    if (camera) {
      const names = [
        "manrope-latin-ext.woff2",
        "manrope-latin.woff2",
        "space-grotesk-latin-ext.woff2",
        "space-grotesk-latin.woff2",
        "geist-mono.woff2",
      ];
      const fonts = await bounded(
        Promise.all(
          names.map(async (name) => {
            const path = join(project, "apps/app/public/fonts", name);
            const before = await lstat(path);
            assert(
              before.isFile() &&
                !before.isSymbolicLink() &&
                before.nlink === 1 &&
                before.size <= 256 * 1024,
            );
            const bytes = await readFile(path);
            const after = await lstat(path);
            assert.equal(bytes.length, before.size);
            assert.equal(after.dev, before.dev);
            assert.equal(after.ino, before.ino);
            assert.equal(after.size, before.size);
            assert.equal(after.mtimeMs, before.mtimeMs);
            assert.equal(after.ctimeMs, before.ctimeMs);
            return { name, path, bytes };
          }),
        ),
        2000,
        "Bounded optional local font reads",
      );
      assert(fonts.reduce((total, font) => total + font.bytes.length, 0) <= 1024 * 1024);
      for (const font of fonts) {
        content.set(`/fonts/${font.name}`, font.bytes);
        cameraFonts.push({
          path: font.path,
          bytes: font.bytes.length,
          sha256: createHash("sha256").update(font.bytes).digest("hex"),
        });
      }
    }
    const mime: Readonly<Record<string, string>> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ...(camera ? { ".woff2": "font/woff2" } : {}),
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
          const staticIO = { localGETs: 0, fontGETs: 0, APIRequests: 0, otherRequests: 0 };
          const cameraResponses: CameraResponse[] = [];
          let cameraResponseOverflow = false;
          const before = failures.length;
          let casePage: Page | undefined;
          try {
            await context.route("**/*", async (route) => {
              requests += 1;
              const url = new URL(route.request().url());
              if (camera) {
                if (url.pathname.startsWith("/api/")) staticIO.APIRequests += 1;
                if (
                  route.request().method() === "GET" &&
                  url.origin === origin &&
                  !url.pathname.startsWith("/api/")
                ) {
                  staticIO.localGETs += 1;
                  if (url.pathname.startsWith("/fonts/")) staticIO.fontGETs += 1;
                } else staticIO.otherRequests += 1;
              }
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
            if (camera)
              page.on("response", (response) => {
                const url = new URL(response.url());
                const resource = response.request().resourceType();
                if (url.origin !== origin || !["stylesheet", "font"].includes(resource)) return;
                const contentType = response.headers()["content-type"] ?? "";
                if (
                  cameraResponses.length >= 16 ||
                  url.pathname.length > 512 ||
                  contentType.length > 128
                ) {
                  cameraResponseOverflow = true;
                  return;
                }
                cameraResponses.push({
                  path: url.pathname,
                  status: response.status(),
                  resource,
                  contentType,
                });
              });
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
                if (camera && (mode === "normal" || mode === "wrong-proposal")) {
                  await fontWitness(page, mode);
                  const requestCount = requests;
                  await capturePair(
                    page,
                    engine,
                    mode,
                    cameraResponses,
                    () => cameraResponseOverflow,
                  );
                  assert.equal(
                    requests,
                    requestCount,
                    "Camera adds no further static requests after fonts settle",
                  );
                  assert.deepEqual(
                    await readState(page),
                    state,
                    "Camera does not mutate lifecycle state",
                  );
                }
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
            if (camera) {
              assert(cameraIO.length < 18);
              cameraIO.push({
                engine,
                mode,
                requests,
                ...staticIO,
                assetResponses: cameraResponses,
                responseOverflow: cameraResponseOverflow,
              });
            }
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
      if (camera) {
        assert(cameraStyleBody && cameraStyle);
        const finalStyle = await lstat(cameraStyle.path);
        assert(
          finalStyle.isFile() &&
            !finalStyle.isSymbolicLink() &&
            finalStyle.nlink === 1 &&
            finalStyle.size === cameraStyle.bytes,
        );
        assert(
          (await bounded(readFile(cameraStyle.path), 2000, "Final optional style fence")).equals(
            cameraStyleBody,
          ),
        );
        const complete =
          failures.length === 0 &&
          cameraImages.length === options.engines.length * 4 &&
          cameraIO.length === options.engines.length * 9;
        const bytes = Buffer.from(
          JSON.stringify(
            {
              schemaVersion: 1,
              complete,
              engines: options.engines,
              originalCasesPerEngine: modes.length,
              states: ["normal", "wrong-proposal"],
              images: cameraImages,
              PNGBytes: cameraBytes,
              fonts: cameraFonts,
              globalStyle: cameraStyle,
              localStaticIO: cameraIO,
              additionalStaticFontIORecorded: true,
              totalIOIsZeroClaimed: false,
              sourceSha256: createHash("sha256").update(source).digest("hex"),
              limits: {
                PNGsPerEngine: 4,
                PNGsTotal: 8,
                PNGBytesEach: 2097152,
                PNGAggregateBytes: 8388608,
                maximumWidth: 1280,
                maximumHeight: 1200,
                reportBytes: 131072,
                existingCaseMs: 8000,
                screenshotMs: 1500,
                fontWitnessMs: 1500,
                assetResponseRowsPerCase: 16,
                fontReadMs: 2000,
                fontSources: 5,
                fontBytesEach: 262144,
                fontAggregateBytes: 1048576,
                styleBytes: 524288,
                outputLeaves: 10,
              },
              scope:
                "Styled standalone synthetic fixture success and wrong-proposal refusal only. Viewport PNGs keep feedback visible. Declared/loaded faces, computed families and successful asset responses qualify status/heading/count fonts only; not per-glyph attribution, all unused faces, native file-control typography, full-page, stopped-Remove, real-account, authority or trusted-user timing proof. No added contexts/cases/API/wallet actions.",
            },
            null,
            2,
          ) + "\n",
        );
        assert(bytes.length <= 128 * 1024);
        await writeFile(join(options.output, "camera.json"), bytes, { flag: "wx", mode: 0o600 });
        assert.deepEqual(
          (await readdir(options.output)).sort(),
          [
            "camera.json",
            "results.json",
            ...cameraImages.map((image) => image.path.slice(options.output.length + 1)),
          ].sort(),
        );
        assert(cameraImages.length + 2 <= 10, "Finite optional output leaf count");
        assert(complete, "Both existing camera states captured at both widths per engine");
      }
      // Keep the bounded scratch source/dist and failed evidence outside Git.
    }
  }
  assert.deepEqual(failures, [], "All approval lifecycle controls must pass");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  assert(
    args.length === 1 || (args.length === 2 && ["--baseline", "--camera"].includes(args[1] ?? "")),
  );
  const output = args[0];
  assert(output, "Pass a fresh absolute output directory outside the repository");
  await runApprovalLifecycleChecks({
    engines: ["chromium", "webkit"],
    output,
    baseline: args[1] === "--baseline",
    ...(args[1] === "--camera" ? { camera: true } : {}),
  });
}
