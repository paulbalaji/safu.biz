import { openTransactionAction } from "../apps/app/test/account-ui-fixture.js";
import { unsupportedSafeImportFixture } from "../apps/app/test/safe-import-fixture.js";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { chromium, type Page } from "playwright";
import {
  browserSimulationRequestSchema,
  browserSimulationResponseSchema,
  createProposal,
  encodeExecuteTransaction,
  parseProposal,
  safeTypedData,
  importVerifyRequestSchema,
  type SafeStateSnapshot,
} from "@safu/core";
import { getAddress, serializeTypedData, zeroAddress, type TypedData } from "viem";
import { privateKeyToAccount } from "viem/accounts";

// Offline browser/provider integration fixture. APIs and submitted hashes are synthetic.
// These public test keys are never sent to a browser or a public network.
const ownerA = privateKeyToAccount(`0x${"11".repeat(32)}`);
const ownerB = privateKeyToAccount(`0x${"22".repeat(32)}`);
const state: SafeStateSnapshot = {
  chainId: 31337,
  safe: getAddress("0x4444444444444444444444444444444444444444"),
  version: "1.5.0",
  nonce: "0",
  blockNumber: "123",
  owners: [ownerA.address, ownerB.address],
  threshold: 2,
};
const proposal = createProposal({
  chainId: state.chainId,
  safe: state.safe,
  transaction: {
    to: ownerA.address,
    value: "0",
    data: "0x",
    operation: 0,
    safeTxGas: "0",
    baseGas: "0",
    gasPrice: "0",
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: state.nonce,
  },
});
const hash = `0x${"ab".repeat(32)}`;
const inspection = { ...state, contractHash: proposal.safeTxHash, nonceMatches: true };
const dist = resolve("apps/app/dist");
const artifacts = await mkdtemp(join(tmpdir(), "safu-wallet-choice-"));
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function gate() {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((done) => {
    release = done;
  });
  return {
    promise,
    release() {
      assert.ok(release);
      release();
    },
  };
}
let safeReadGate: ReturnType<typeof gate> | undefined;
let inspectReadGate: ReturnType<typeof gate> | undefined;
let approvalReadGate: ReturnType<typeof gate> | undefined;
let importReadGate: ReturnType<typeof gate> | undefined;
let discoveryEnabled = false;
const apiRequests: string[] = [];
const server = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/api/")) apiRequests.push(url.pathname);
    const json = (value: unknown) => {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(value));
    };
    if (url.pathname === "/api/safe-import") return json(unsupportedSafeImportFixture(url));
    if (url.pathname === "/api/token-discovery") {
      assert.equal(url.searchParams.get("chainId"), String(state.chainId));
      assert.equal(url.searchParams.get("safe"), state.safe);
      return json({
        chainId: state.chainId,
        safe: state.safe,
        source: "alchemy-token-api",
        retrievedAt: "2026-10-16T00:00:00Z",
        candidates: [],
        examined: 0,
        skipped: { zeroBalance: 0, failedBalance: 0, invalidEntry: 0, duplicate: 0 },
        nextPageKey: null,
        labelsIncomplete: false,
      });
    }
    if (url.pathname === "/api/chains")
      return json({
        chains: [
          {
            chainId: 31337,
            name: "Local fixture",
            nativeCurrencySymbol: "ETH",
            nativeCurrencyDecimals: 18,
          },
        ],
      });
    if (url.pathname === "/api/safe") {
      if (safeReadGate) await safeReadGate.promise;
      return json(state);
    }
    if (url.pathname === "/api/balance")
      return json({
        chainId: state.chainId,
        safe: state.safe,
        blockNumber: state.blockNumber,
        balance: "1000000000000000000",
      });
    if (url.pathname === "/api/discovery/chains")
      return json({ chainIds: discoveryEnabled ? [31337] : [] });
    if (url.pathname === "/api/discovery") {
      assert.equal(discoveryEnabled, true);
      return json({
        owner: url.searchParams.get("owner"),
        chainId: 31337,
        status: "ok",
        safes: [state.safe],
        nextOffset: null,
      });
    }
    if (url.pathname === "/api/import/verify") {
      let text = "";
      for await (const chunk of request) {
        text += String(chunk);
        assert.ok(text.length < 1_048_576);
      }
      const input = importVerifyRequestSchema.parse(JSON.parse(text));
      if (importReadGate) await importReadGate.promise;
      return json({
        owner: input.owner,
        results: input.safes.map((entry) => ({ ...entry, status: "verified", state })),
      });
    }
    if (url.pathname === "/api/execution")
      return json({
        chainId: state.chainId,
        safe: state.safe,
        transactionHash: hash,
        status: "pending",
      });
    if (url.pathname === "/api/proposal/inspect" || url.pathname === "/api/proposal/simulate") {
      let text = "";
      for await (const chunk of request) {
        text += String(chunk);
        assert.ok(text.length < 1_048_576);
      }
      const body: unknown = JSON.parse(text);
      if (url.pathname.endsWith("inspect")) {
        if (inspectReadGate) await inspectReadGate.promise;
        assert.deepEqual(parseProposal(body), proposal);
        return json(inspection);
      }
      const input = browserSimulationRequestSchema.parse(body);
      assert.deepEqual(input.proposal, proposal);
      assert.equal(input.sender, ownerB.address);
      return json(
        browserSimulationResponseSchema.parse({
          state: inspection,
          sender: input.sender,
          data: encodeExecuteTransaction(proposal, input.packedSignatures),
          gas: input.outerGasLimit ?? "150000",
          gasPrice: input.outerGasPrice ?? "1",
          blockHash: `0x${"cd".repeat(32)}`,
          attestation: {
            safe: state.safe,
            version: state.version,
            variant: "Safe",
            proxyCodeHash: hash,
            singleton: ownerA.address,
            singletonCodeHash: hash,
            blockNumber: state.blockNumber,
          },
        }),
      );
    }
    assert.ok(!url.pathname.startsWith("/api/"), `Unexpected API request ${url.pathname}`);
    const file = resolve(dist, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
    assert.ok(file.startsWith(`${dist}${sep}`));
    response.setHeader(
      "Content-Type",
      {
        ".html": "text/html",
        ".js": "application/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
      }[extname(file)] ?? "application/octet-stream",
    );
    response.end(await readFile(file));
  })().catch((error: unknown) => {
    response.statusCode = 500;
    response.end("Fixture failure");
    console.error(error);
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
const browser = await chromium.launch({ headless: true }).catch(async (failure: unknown) => {
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
  throw failure;
});
const errors: string[] = [];
const unexpectedOrigins: string[] = [];
const methods: { provider: string; method: string }[] = [];
let held: { provider: string; method: string; gate: ReturnType<typeof gate> } | undefined;
let reject: string | undefined;
let disconnected = false;
let chain = "0x7a69";
const accountOverrides = new Map<string, string>();
const walletDeclarations = [
  {
    id: "A",
    uuid: "00000000-0000-4000-8000-000000000001",
    name: "Wallet A",
    rdns: "org.example.a",
  },
  {
    id: "B",
    uuid: "00000000-0000-4000-8000-000000000002",
    name: "Wallet B",
    rdns: "org.example.b",
  },
];
async function newPage(
  fixtureMode: "multi" | "legacy" | "none" = "multi",
  fixtureHooks?: "getter" | "registration" | "cleanup" | "missing",
) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => errors.push(error.message));
  await context.route("**/*", async (route) => {
    const requestedOrigin = new URL(route.request().url()).origin;
    if (requestedOrigin !== origin) {
      if (unexpectedOrigins.length < 16) unexpectedOrigins.push(requestedOrigin.slice(0, 200));
      await route.abort();
    } else await route.continue();
  });
  await page.exposeFunction("__safuHoldApprovalFile", async () => {
    if (approvalReadGate) await approvalReadGate.promise;
  });
  await page.exposeFunction("__safuWalletChoice", async (serialized: string) => {
    const input: unknown = JSON.parse(serialized);
    assert.ok(object(input) && typeof input.id === "string" && typeof input.method === "string");
    methods.push({ provider: input.id, method: input.method });
    if (held?.provider === input.id && held.method === input.method) await held.gate.promise;
    if (reject === input.method) {
      reject = undefined;
      return JSON.stringify({ ok: false, code: 4001 });
    }
    let value: unknown;
    switch (input.method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        value = disconnected
          ? []
          : [
              accountOverrides.get(input.id) ??
                (input.id === "A" ? ownerA.address : ownerB.address),
            ];
        break;
      case "eth_chainId":
        value = chain;
        break;
      case "eth_signTypedData_v4": {
        assert.ok(Array.isArray(input.params));
        const [account, serializedData] = input.params;
        assert.equal(getAddress(String(account)), ownerB.address);
        assert.equal(typeof serializedData, "string");
        const types: TypedData = {
          EIP712Domain: [
            { name: "chainId", type: "uint256" },
            { name: "verifyingContract", type: "address" },
          ],
          ...safeTypedData(proposal).types,
        };
        assert.deepEqual(
          JSON.parse(String(serializedData)),
          JSON.parse(serializeTypedData({ ...safeTypedData(proposal), types })),
        );
        value = await ownerB.signTypedData(safeTypedData(proposal));
        break;
      }
      case "eth_sendTransaction":
        value = hash;
        break;
      default:
        throw new Error(`Unexpected wallet method ${input.method}`);
    }
    return JSON.stringify({ ok: true, value });
  });
  await page.addInitScript(
    ({ mode, declarations, hooks }) => {
      const providers = new Map<
        string,
        {
          request(request: { method: string; params?: unknown }): Promise<unknown>;
          on(event: string, listener: (payload: unknown) => void): void;
          removeListener(event: string, listener: (payload: unknown) => void): void;
          emit(event: string, payload: unknown): void;
          count(): number;
        }
      >();
      const fixture = {
        provider(id: string) {
          const existing = providers.get(id);
          if (existing) return existing;
          const listeners = new Map<string, Set<(payload: unknown) => void>>();
          const value = {
            async request(request: { method: string; params?: unknown }) {
              const bridge: unknown = Reflect.get(window, "__safuWalletChoice");
              if (typeof bridge !== "function") throw new Error("Missing fixture bridge");
              const serialized: unknown = await bridge(JSON.stringify({ id, ...request }));
              if (typeof serialized !== "string") throw new Error("Invalid fixture response");
              const result: unknown = JSON.parse(serialized);
              if (typeof result !== "object" || result === null || !("ok" in result))
                throw new Error("Invalid fixture response");
              if (result.ok && "value" in result) return result.value;
              throw Object.assign(new Error("Fixture user rejected"), { code: 4001 });
            },
            on(event: string, listener: (payload: unknown) => void) {
              const current = listeners.get(event) ?? new Set();
              current.add(listener);
              listeners.set(event, current);
            },
            removeListener(event: string, listener: (payload: unknown) => void) {
              listeners.get(event)?.delete(listener);
            },
            emit(event: string, payload: unknown) {
              for (const listener of listeners.get(event) ?? []) listener(payload);
            },
            count() {
              return [...listeners.values()].reduce((total, entries) => total + entries.size, 0);
            },
          };
          if (id === "B") {
            if (hooks === "getter")
              Object.defineProperty(value, "on", {
                get() {
                  throw new Error("fixture getter failure");
                },
              });
            if (hooks === "registration") {
              const original = value.on;
              Object.defineProperty(value, "on", {
                value(event: string, listener: (payload: unknown) => void) {
                  original.call(value, event, listener);
                  throw new Error("fixture registration failure");
                },
              });
            }
            if (hooks === "cleanup")
              Object.defineProperty(value, "removeListener", {
                value() {
                  throw new Error("fixture cleanup failure");
                },
              });
            if (hooks === "missing") {
              Object.defineProperty(value, "on", { value: undefined });
              Object.defineProperty(value, "removeListener", { value: undefined });
            }
          }
          providers.set(id, value);
          return value;
        },
        announce(id: string, info: { uuid: string; name: string; rdns: string }) {
          window.dispatchEvent(
            new CustomEvent("eip6963:announceProvider", {
              detail: {
                provider: fixture.provider(id),
                info: {
                  ...info,
                  icon: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' onload='window.__badIcon=true'/>",
                },
              },
            }),
          );
        },
      };
      window.addEventListener("eip6963:requestProvider", () => {
        if (mode === "multi") for (const entry of declarations) fixture.announce(entry.id, entry);
      });
      if (mode !== "none")
        Object.defineProperty(window, "ethereum", {
          value: fixture.provider("legacy"),
          configurable: true,
        });
      window.addEventListener("safu:fixture", (event) => {
        if (!(event instanceof CustomEvent)) return;
        const detail: unknown = event.detail;
        if (
          typeof detail !== "object" ||
          detail === null ||
          !("id" in detail) ||
          typeof detail.id !== "string"
        )
          return;
        if ("event" in detail && typeof detail.event === "string")
          fixture
            .provider(detail.id)
            .emit(detail.event, "payload" in detail ? detail.payload : undefined);
        if (
          "info" in detail &&
          typeof detail.info === "object" &&
          detail.info !== null &&
          "uuid" in detail.info &&
          typeof detail.info.uuid === "string" &&
          "name" in detail.info &&
          typeof detail.info.name === "string" &&
          "rdns" in detail.info &&
          typeof detail.info.rdns === "string"
        )
          fixture.announce(detail.id, {
            uuid: detail.info.uuid,
            name: detail.info.name,
            rdns: detail.info.rdns,
          });
        document.documentElement.dataset.walletListeners = JSON.stringify(
          [...providers].map(([id, value]) => [id, value.count()]),
        );
      });
    },
    { mode: fixtureMode, declarations: walletDeclarations, hooks: fixtureHooks },
  );
  await page.goto(origin);
  await page.getByTestId("home-view").waitFor();
  return page;
}
async function emitWalletEvent(page: Page, id: string, name: string, payload?: unknown) {
  await page.evaluate(
    (input) =>
      window.dispatchEvent(
        new CustomEvent("safu:fixture", {
          detail: { id: input.id, event: input.name, payload: input.payload },
        }),
      ),
    { id, name, payload },
  );
}
async function announceWallet(page: Page, id: string, uuid: string, name: string) {
  await page.evaluate(
    (input) =>
      window.dispatchEvent(
        new CustomEvent("safu:fixture", {
          detail: {
            id: input.id,
            info: { uuid: input.uuid, name: input.name, rdns: "org.example.late" },
          },
        }),
      ),
    { id, uuid, name },
  );
}
async function select(page: Page, name: string) {
  await page.getByTestId("wallet-option").filter({ hasText: name }).click();
}
async function connected(page: Page) {
  await page
    .getByTestId("status-message")
    .filter({ hasText: /Owner wallet connected/ })
    .waitFor();
}
async function addSafe(page: Page) {
  await page.getByTestId("add-safe").click();
  await page.getByTestId("safe-name").fill("Wallet fixture");
  await page.getByTestId("chain-select").selectOption("31337");
  await page.getByTestId("safe-address").fill(state.safe);
  await page.getByTestId("load-safe").click();
  await page.getByTestId("account-overview").waitFor();
}
async function review(page: Page) {
  await openTransactionAction(page, "import-proposal-action");
  await page.getByText("Or paste transaction JSON", { exact: true }).click();
  await page.getByTestId("proposal-import").fill(JSON.stringify(proposal));
  await page.getByTestId("import-proposal").click();
  await page.getByTestId("transaction-review").waitFor();
}
async function requested(provider: string, method: string, count: number) {
  const deadline = Date.now() + 5_000;
  await new Promise<void>((done, fail) => {
    const timer = setInterval(() => {
      if (
        methods.filter((entry) => entry.provider === provider && entry.method === method).length >=
        count
      ) {
        clearInterval(timer);
        done();
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        fail(new Error(`Expected ${provider}:${method}`));
      }
    }, 10);
  });
}

try {
  const page = await newPage();
  await addSafe(page);
  await page.locator("header .wallet-button").click();
  await page.getByTestId("wallet-option").first().waitFor();
  assert.equal(methods.length, 0, "Discovery must not ask for permissions or query every wallet");
  assert.equal(await page.getByTestId("wallet-option").count(), 3);
  assert.equal(await page.getByTestId("wallet-chooser").locator("img").count(), 0);
  async function viewport(width: number, stage = "chooser") {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    await page.screenshot({ path: join(artifacts, `${stage}-${width}.png`) });
  }
  await viewport(320);
  await viewport(390);
  await viewport(768);
  await viewport(1280);
  await page.keyboard.press("Escape");
  assert.equal(
    await page
      .locator("header .wallet-button")
      .evaluate((element) => document.activeElement === element),
    true,
  );
  await page.locator("header .wallet-button").press("Enter");
  await page.keyboard.press("Tab");
  assert.equal(
    await page
      .getByTestId("wallet-option")
      .first()
      .evaluate((element) => document.activeElement === element),
    true,
  );
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await connected(page);
  assert.equal(await page.getByTestId("selected-wallet").textContent(), "Wallet B");
  assert.equal(await page.locator("header .wallet-button").count(), 1);
  assert.equal(await page.getByRole("button", { name: "Change wallet", exact: true }).count(), 0);
  assert.match(
    (await page.locator("header .wallet-button").getAttribute("aria-label")) ?? "",
    /Change wallet: Wallet B/,
  );
  assert.ok(
    methods.every((entry) => entry.provider === "B"),
    "Only explicitly selected B may receive provider requests",
  );
  await viewport(320, "selected");
  await viewport(390, "selected");
  await viewport(768, "selected");
  await viewport(1280, "selected");
  await page.locator("header .wallet-button").click();
  await announceWallet(page, "late", "00000000-0000-4000-8000-000000000003", "Late wallet");
  await announceWallet(page, "collision", walletDeclarations[1]?.uuid ?? "", "Collision wallet");
  await page.getByTestId("wallet-option").filter({ hasText: "Late wallet" }).waitFor();
  assert.equal(await page.getByTestId("wallet-option").count(), 4);
  assert.equal(
    await page
      .getByTestId("wallet-option")
      .filter({ hasText: "Wallet B" })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(await page.getByText("Collision wallet", { exact: true }).count(), 0);
  await page.keyboard.press("Escape");
  await review(page);

  // Account/network events clear the connection without any method or wallet fallback.
  chain = "0x1";
  await emitWalletEvent(page, "B", "chainChanged");
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await page
    .getByTestId("app-error")
    .filter({ hasText: /Switch your wallet to chain 31337/ })
    .waitFor();
  chain = "0x7a69";
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await connected(page);
  const beforeEvent = methods.length;
  await emitWalletEvent(page, "B", "accountsChanged");
  await page
    .getByTestId("status-message")
    .filter({ hasText: /Wallet changed/ })
    .waitFor();
  assert.equal(methods.length, beforeEvent, "Account changes must not poll or reconnect providers");
  await page.locator("header .wallet-button").click();
  reject = "eth_requestAccounts";
  await select(page, "Wallet B");
  await page
    .getByTestId("app-error")
    .filter({ hasText: /Wallet connection was declined/ })
    .waitFor();
  disconnected = true;
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await page
    .getByTestId("app-error")
    .filter({ hasText: /wallet is disconnected/ })
    .waitFor();
  disconnected = false;
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await connected(page);
  reject = "eth_signTypedData_v4";
  await page.getByTestId("sign-proposal").click();
  await page
    .getByTestId("app-error")
    .filter({ hasText: /Signing was declined/ })
    .waitFor();
  assert.equal(
    methods.filter((entry) => entry.method === "personal_sign" || entry.method === "eth_sign")
      .length,
    0,
  );

  // Even a valid same-account notification invalidates an in-flight signature.
  const eventSignatureGate = gate();
  held = { provider: "B", method: "eth_signTypedData_v4", gate: eventSignatureGate };
  const beforeEventSignature = methods.filter(
    (entry) => entry.method === "eth_signTypedData_v4",
  ).length;
  await page.getByTestId("sign-proposal").click();
  await requested("B", "eth_signTypedData_v4", beforeEventSignature + 1);
  const beforeHeldEvent = methods.length;
  await emitWalletEvent(page, "B", "accountsChanged", [ownerB.address]);
  assert.equal(
    methods.length,
    beforeHeldEvent,
    "A notification never polls or queues another wallet action",
  );
  assert.equal(await page.locator("header .wallet-button").isDisabled(), false);
  eventSignatureGate.release();
  held = undefined;
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[data-testid="connect-wallet"]')?.disabled,
  );
  assert.equal(
    await page.getByTestId("signature-output").count(),
    0,
    "A same-account event discards the pending signature result",
  );
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await connected(page);

  // A held signature cannot become a new provider's approval; changing selection keeps the mutex.
  const signatureGate = gate();
  held = { provider: "B", method: "eth_signTypedData_v4", gate: signatureGate };
  const signatureCount = methods.filter((entry) => entry.method === "eth_signTypedData_v4").length;
  await page.getByTestId("sign-proposal").click();
  await requested("B", "eth_signTypedData_v4", signatureCount + 1);
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet A");
  assert.equal(await page.locator("header .wallet-button").isDisabled(), false);
  assert.equal(methods.filter((entry) => entry.provider === "A").length, 0);
  signatureGate.release();
  held = undefined;
  await page.locator("header .wallet-button").waitFor();
  await page.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[data-testid="connect-wallet"]')?.disabled,
  );
  assert.equal(await page.getByTestId("signature-output").count(), 0);
  await emitWalletEvent(page, "B", "accountsChanged");
  assert.equal(await page.getByTestId("selected-wallet").textContent(), "Wallet A");
  const listeners = await page.locator("html").getAttribute("data-wallet-listeners");
  assert.ok(listeners);
  assert.deepEqual(
    JSON.parse(listeners).find(([id]: [string, number]) => id === "B"),
    ["B", 0],
  );
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await connected(page);
  await page.getByTestId("sign-proposal").click();
  await page.getByTestId("signature-output").waitFor({ state: "attached" });
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet B");
  await connected(page);
  await page.getByTestId("signature-output").waitFor({ state: "attached" });
  await page.getByTestId("approval-files").setInputFiles({
    name: "peer.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify([
        { owner: ownerA.address, signature: await ownerA.signTypedData(safeTypedData(proposal)) },
      ]),
    ),
  });
  await page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
  await page.getByTestId("simulation-summary").waitFor();
  assert.equal(
    methods.filter((entry) => entry.method === "eth_sendTransaction").length,
    0,
    "Automatic preparation never submits before explicit Execute",
  );
  const sendGate = gate();
  held = { provider: "B", method: "eth_sendTransaction", gate: sendGate };
  await page.getByTestId("execute-transaction").click();
  await requested("B", "eth_sendTransaction", 1);
  await emitWalletEvent(page, "B", "chainChanged", "0x7a69");
  assert.equal(
    await page.locator("header .wallet-button").isDisabled(),
    false,
    "The unified control can change provider while submission remains open",
  );
  await page.locator("header .wallet-button").click();
  await select(page, "Wallet A");
  async function collectedReview() {
    const fields = await page.locator('[data-testid^="review-"]').evaluateAll((elements) =>
      elements
        .filter((element) =>
          /^review-(?:to|value|data|operation|nonce|safeTxGas|baseGas|gasPrice|gasToken|refundReceiver)$/.test(
            element.getAttribute("data-testid") ?? "",
          ),
        )
        .map((element) => ({
          key: element.getAttribute("data-testid"),
          value:
            element instanceof HTMLTextAreaElement ? element.value : element.textContent?.trim(),
        })),
    );
    assert.equal(fields.length, 10);
    return {
      fields,
      hash: (await page.getByTestId("proposal-hash").textContent())?.trim(),
      count: (await page.getByTestId("approval-count").textContent())?.trim(),
      signatures: await page.getByTestId("signature-output").inputValue(),
      accepted: await page.evaluate(() => sessionStorage.getItem("safu.submission.v1")),
    };
  }
  const retained = await collectedReview();
  assert.equal(retained.hash, proposal.safeTxHash);
  assert.equal(retained.count, "2 / 2");
  assert.equal(JSON.parse(retained.signatures).length, 2);
  const beforeLeave = { wallet: methods.length, api: apiRequests.length };
  await page.getByTestId("account-home").click();
  await page.getByTestId("review-exit-dialog").waitFor();
  assert.deepEqual(
    await collectedReview(),
    retained,
    "The warning preserves the pending-send review",
  );
  await page.getByTestId("leave-review").click();
  await page.getByTestId("home-view").waitFor();
  assert.equal(await page.getByTestId("transaction-review").count(), 0);
  assert.deepEqual({ wallet: methods.length, api: apiRequests.length }, beforeLeave);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("safu.submission.v1")),
    retained.accepted,
  );
  assert.equal(methods.filter((entry) => entry.provider === "A").length, 0);
  sendGate.release();
  held = undefined;
  await page.getByTestId("submission-hash").waitFor();
  assert.equal(await page.getByTestId("submission-hash").inputValue(), hash);
  assert.ok(
    methods.every((entry) => entry.provider === "B"),
    "B alone receives connection, identity, signing and submission requests",
  );

  // Returning from the selected extension must preserve the page's keyboard position.
  async function connectionFocus(
    claim: "none" | "reject" | "pointer" | "focus" | "navigate" | "provider",
  ) {
    const target = await newPage();
    await addSafe(target);
    const permission = gate();
    held = { provider: "B", method: "eth_requestAccounts", gate: permission };
    const before = methods.filter(
      (entry) => entry.provider === "B" && entry.method === "eth_requestAccounts",
    ).length;
    if (claim === "reject") reject = "eth_requestAccounts";
    await target.locator("header .wallet-button").press("Enter");
    await target.getByTestId("wallet-option").filter({ hasText: "Wallet B" }).press("Enter");
    await requested("B", "eth_requestAccounts", before + 1);
    await target.getByTestId("wallet-chooser").waitFor({ state: "detached" });
    assert.equal(
      await target
        .locator("header .wallet-button")
        .evaluate((element) => document.activeElement === element),
      true,
    );
    if (claim === "pointer")
      await target
        .getByTestId("account-overview")
        .getByRole("heading", { name: "Overview", exact: true })
        .click();
    if (claim === "focus") {
      await target.locator(".header-about").focus();
      await target.locator(".header-about").evaluate((element) => {
        if (element instanceof HTMLElement) element.blur();
      });
    }
    if (claim === "navigate") await target.getByTestId("account-home").click();
    if (claim === "provider") {
      await target.locator("header .wallet-button").click();
      await select(target, "Wallet A");
    }
    permission.release();
    held = undefined;
    const trigger = claim === "navigate" ? "discover-wallet" : "connect-wallet";
    await target.waitForFunction(
      (testid) => !document.querySelector<HTMLButtonElement>(`[data-testid="${testid}"]`)?.disabled,
      trigger,
    );
    if (claim === "none" || claim === "reject") {
      await target.waitForFunction(
        () => document.activeElement?.getAttribute("data-testid") === "connect-wallet",
      );
      await target.keyboard.press("Tab");
      assert.equal(
        await target
          .getByTestId("account-home")
          .evaluate((element) => document.activeElement === element),
        true,
      );
    } else if (claim === "provider") {
      assert.equal(await target.getByTestId("selected-wallet").textContent(), "Wallet A");
      assert.equal(
        await target.getByTestId(trigger).evaluate((element) => document.activeElement === element),
        true,
        "The chooser returns focus to the same unified wallet control",
      );
    } else {
      assert.equal(
        await target.getByTestId(trigger).evaluate((element) => document.activeElement === element),
        false,
        `${claim} must prevent delayed focus restoration`,
      );
    }
    await target.context().close();
  }
  await connectionFocus("none");
  await connectionFocus("reject");
  await connectionFocus("pointer");
  await connectionFocus("focus");
  await connectionFocus("navigate");
  await connectionFocus("provider");

  // Navigating while permission is held discards the result without auto-connecting again.
  const permissionPage = await newPage();
  await addSafe(permissionPage);
  const permissionGate = gate();
  held = { provider: "B", method: "eth_requestAccounts", gate: permissionGate };
  const permissionCount = methods.filter(
    (entry) => entry.provider === "B" && entry.method === "eth_requestAccounts",
  ).length;
  await permissionPage.locator("header .wallet-button").click();
  await select(permissionPage, "Wallet B");
  await requested("B", "eth_requestAccounts", permissionCount + 1);
  await emitWalletEvent(permissionPage, "B", "accountsChanged", [ownerB.address]);
  await permissionPage
    .getByTestId("status-message")
    .filter({ hasText: /Try the current action again/ })
    .waitFor();
  assert.equal(await permissionPage.locator("header .wallet-button").isDisabled(), false);
  await permissionPage.locator("header .wallet-button").click();
  await select(permissionPage, "Wallet A");
  await permissionPage.getByTestId("account-home").click();
  permissionGate.release();
  held = undefined;
  await permissionPage.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[data-testid="discover-wallet"]')?.disabled,
  );
  assert.equal(await permissionPage.getByTestId("home-view").isVisible(), true);
  assert.equal(await permissionPage.getByTestId("selected-wallet").textContent(), "Wallet A");
  assert.equal(methods.filter((entry) => entry.provider === "A").length, 0);

  // Changing wallets must not abort account reads, inspection or approval-file validation.
  const blocked = await newPage();
  await addSafe(blocked);
  await blocked.locator("header .wallet-button").click();
  await select(blocked, "Wallet B");
  await connected(blocked);
  await blocked.getByTestId("account-home").click();
  safeReadGate = gate();
  await blocked.getByTestId("saved-safe-card").click();
  await blocked
    .getByTestId("status-message")
    .filter({ hasText: /Reading the Safe/ })
    .waitFor();
  assert.equal(
    await blocked.locator("header .wallet-button").isDisabled(),
    true,
    "Change wallet must remain blocked during a Safe read",
  );
  safeReadGate.release();
  safeReadGate = undefined;
  await blocked.getByTestId("account-overview").waitFor();
  await review(blocked);
  inspectReadGate = gate();
  await blocked.getByRole("button", { name: "Refresh account check" }).click();
  await blocked
    .getByTestId("status-message")
    .filter({ hasText: /Checking the transaction/ })
    .waitFor();
  assert.equal(
    await blocked.locator("header .wallet-button").isDisabled(),
    true,
    "Change wallet must remain blocked during proposal inspection",
  );
  inspectReadGate.release();
  inspectReadGate = undefined;
  await blocked.waitForFunction(
    () => !document.querySelector<HTMLButtonElement>('[data-testid="connect-wallet"]')?.disabled,
  );
  await blocked.evaluate(() => {
    const original = File.prototype.text;
    Object.defineProperty(File.prototype, "text", {
      async value(this: File) {
        if (this.name === "held-approval.json") {
          const wait: unknown = Reflect.get(window, "__safuHoldApprovalFile");
          if (typeof wait !== "function") throw new Error("Missing approval read gate");
          await wait();
        }
        return original.call(this);
      },
    });
  });
  approvalReadGate = gate();
  await blocked.getByTestId("approval-files").setInputFiles({
    name: "held-approval.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify([
        { owner: ownerA.address, signature: await ownerA.signTypedData(safeTypedData(proposal)) },
      ]),
    ),
  });
  await blocked.waitForFunction(
    () => document.querySelector<HTMLInputElement>('[data-testid="approval-files"]')?.disabled,
  );
  assert.equal(
    await blocked.locator("header .wallet-button").isDisabled(),
    true,
    "Change wallet must remain blocked while validating approval files",
  );
  approvalReadGate.release();
  approvalReadGate = undefined;
  await blocked.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
  assert.equal(await blocked.locator("header .wallet-button").isDisabled(), false);
  await blocked.context().close();

  const empty = await newPage("none");
  await empty.getByTestId("discover-wallet").click();
  await empty.getByTestId("no-installed-wallets").waitFor();
  await empty.keyboard.press("Escape");
  assert.equal(await empty.getByTestId("home-view").isVisible(), true);
  const legacy = await newPage("legacy");
  await legacy.getByTestId("discover-wallet").click();
  await legacy.getByTestId("wallet-option").waitFor();
  assert.equal(await legacy.getByTestId("wallet-option").count(), 1);
  await select(legacy, "Legacy browser wallet");
  await legacy.getByRole("heading", { name: "Import Safes" }).waitFor();
  assert.equal(await legacy.getByTestId("selected-wallet").textContent(), "Legacy browser wallet");
  const beforeLegacyAnnouncement = methods.length;
  await announceWallet(
    legacy,
    "legacy",
    "00000000-0000-4000-8000-000000000004",
    "Announced legacy wallet",
  );
  await legacy
    .getByTestId("selected-wallet")
    .filter({ hasText: "Announced legacy wallet" })
    .waitFor();
  assert.equal(
    methods.length,
    beforeLegacyAnnouncement,
    "Late display metadata must not reconnect or query its provider",
  );
  // Discovery identity is not active-Safe signing authority. Wallet notifications
  // still invalidate transaction work, without discarding same-owner local naming.
  discoveryEnabled = true;
  const importing = await newPage();
  await importing.setViewportSize({ width: 390, height: 900 });
  await importing.getByTestId("discover-wallet").click();
  await select(importing, "Wallet A");
  await importing.getByTestId("discovery-progress").filter({ hasText: "Checked 1 of 1" }).waitFor();
  const importRow = importing.getByTestId("discovery-row");
  await importRow.locator(".discovery-alias input").fill("Treasury draft");
  await importRow.getByRole("checkbox").check();
  const beforeNotifications = { methods: methods.length, api: apiRequests.length };
  await emitWalletEvent(importing, "A", "accountsChanged", [ownerA.address]);
  await importing.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.equal(
    await importRow.isVisible(),
    true,
    "An unchanged account notification preserves discovery",
  );
  assert.equal(await importRow.locator(".discovery-alias input").inputValue(), "Treasury draft");
  assert.equal(await importRow.getByRole("checkbox").isChecked(), true);
  chain = "0x1";
  await emitWalletEvent(importing, "A", "chainChanged", chain);
  await importing.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.equal(await importRow.locator(".discovery-alias input").inputValue(), "Treasury draft");
  assert.equal(await importRow.getByRole("checkbox").isChecked(), true);
  assert.deepEqual(
    { methods: methods.length, api: apiRequests.length },
    beforeNotifications,
    "Same-owner notifications never poll, ask permission or rescan",
  );
  assert.ok(
    (await importing.getByTestId("discover-wallet").innerText()).includes(
      ownerA.address.slice(0, 6),
    ),
    "Header reflects the connected import identity",
  );
  const importHeader = importing.getByTestId("discover-wallet");
  const headerLabel = await importHeader.getAttribute("aria-label");
  assert.ok(
    headerLabel?.includes("Wallet A"),
    "Accessible header includes the visible wallet name",
  );
  assert.ok(
    headerLabel?.includes(`${ownerA.address.slice(0, 6)}…${ownerA.address.slice(-4)}`),
    "Accessible header includes the visible short account",
  );
  await importing.screenshot({
    path: join(artifacts, "import-same-owner-390.png"),
    fullPage: true,
  });
  // A misleading same-owner event cannot replace the existing fresh identity check.
  accountOverrides.set("A", ownerB.address);
  await emitWalletEvent(importing, "A", "accountsChanged", [ownerA.address]);
  await importing.getByTestId("import-selected").click();
  await importing.getByTestId("discovery-error").filter({ hasText: "wallet changed" }).waitFor();
  assert.equal(await importing.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), null);
  await emitWalletEvent(importing, "A", "accountsChanged", [ownerB.address]);
  await importing
    .getByText("Reconnect your wallet to discover its Safes, or import by address.", {
      exact: true,
    })
    .waitFor();
  assert.equal(
    await importing.getByTestId("discovery-row").count(),
    0,
    "A genuine new owner cannot retain the old discovery workspace",
  );
  await importing.getByTestId("discover-wallet").click();
  await select(importing, "Wallet A");
  await importing.getByTestId("discovery-progress").filter({ hasText: "Checked 1 of 1" }).waitFor();
  await importRow.locator(".discovery-alias input").fill("Old owner pending");
  await importRow.getByRole("checkbox").check();
  importReadGate = gate();
  const beforeImportReads = apiRequests.filter((path) => path === "/api/import/verify").length;
  await importing.getByTestId("import-selected").click();
  await importing.waitForFunction(() =>
    document
      .querySelector("[data-testid=import-selected]")
      ?.textContent?.includes("Checking ownership"),
  );
  assert.equal(
    apiRequests.filter((path) => path === "/api/import/verify").length,
    beforeImportReads + 1,
  );
  accountOverrides.set("A", ownerA.address);
  await emitWalletEvent(importing, "A", "accountsChanged", [ownerA.address]);
  await importing
    .getByText("Reconnect your wallet to discover its Safes, or import by address.", {
      exact: true,
    })
    .waitFor();
  importReadGate.release();
  importReadGate = undefined;
  await importing.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.equal(
    await importing.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
    null,
    "Late old-owner membership results do not save bookmarks",
  );
  await importing
    .locator("main")
    .getByRole("button", { name: "Import by address", exact: true })
    .click();
  await importing.getByTestId("safe-name").fill("Manual treasury");
  await importing.getByTestId("safe-address").fill(state.safe);
  assert.equal(new URL(importing.url()).pathname, "/import");
  await emitWalletEvent(importing, "A", "accountsChanged", [ownerB.address]);
  await importing.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.doesNotMatch(
    await importing.getByTestId("status-message").innerText(),
    /Reconnect|signing|owner account/i,
    "Manual address import never needs wallet reconnection",
  );
  const beforeManual = methods.length;
  safeReadGate = gate();
  await importing.getByTestId("load-safe").click();
  await importing
    .getByTestId("status-message")
    .filter({ hasText: /Reading the Safe/ })
    .waitFor();
  assert.equal(
    new URL(importing.url()).pathname,
    "/import",
    "A pending manual read keeps the populated import route",
  );
  await emitWalletEvent(importing, "A", "accountsChanged", [ownerA.address]);
  await importing.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.match(
    await importing.getByTestId("status-message").innerText(),
    /Wallet changed.*Try the current action again/,
    "A discarded manual read gives neutral retry feedback",
  );
  safeReadGate.release();
  safeReadGate = undefined;
  await importing.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  assert.equal(await importing.getByTestId("account-overview").count(), 0);
  assert.equal(
    new URL(importing.url()).pathname,
    "/import",
    "A cancelled manual read cannot commit an account route",
  );
  assert.equal(await importing.getByTestId("safe-name").inputValue(), "Manual treasury");
  assert.equal(await importing.getByTestId("safe-address").inputValue(), state.safe);
  const readsBeforeRefusal = apiRequests.filter((path) => path === "/api/safe").length;
  await importing.getByTestId("safe-address").fill(`${state.safe}9`);
  await importing.getByTestId("load-safe").click();
  await importing
    .getByTestId("app-error")
    .filter({ hasText: /valid Safe address/ })
    .waitFor();
  assert.equal(
    new URL(importing.url()).pathname,
    "/import",
    "A refused manual read keeps the editable import route",
  );
  assert.equal(await importing.getByTestId("safe-name").inputValue(), "Manual treasury");
  assert.equal(await importing.getByTestId("safe-address").inputValue(), `${state.safe}9`);
  assert.equal(apiRequests.filter((path) => path === "/api/safe").length, readsBeforeRefusal);
  assert.equal(await importing.evaluate(() => localStorage.getItem("safu.saved-safes.v1")), null);
  await importing.getByTestId("safe-address").fill(state.safe);
  await importing.getByTestId("load-safe").click();
  await importing.getByTestId("account-overview").waitFor();
  assert.equal(
    new URL(importing.url()).pathname,
    `/safes/${state.chainId}/${state.safe}`,
    "Only a successful verified import commits the account route",
  );
  assert.equal(methods.length, beforeManual);
  assert.ok(
    !(await importing.locator("header .wallet-button").innerText()).includes(
      ownerA.address.slice(0, 6),
    ),
    "An import identity does not authorize an active Safe wallet",
  );
  await importing.screenshot({ path: join(artifacts, "manual-import-390.png"), fullPage: true });
  await importing.context().close();
  discoveryEnabled = false;
  accountOverrides.clear();
  chain = "0x7a69";

  async function brokenHooks(hooks: "getter" | "registration" | "cleanup") {
    const target = await newPage("multi", hooks);
    await addSafe(target);
    await target.locator("header .wallet-button").click();
    await select(target, "Wallet B");
    if (hooks === "cleanup") {
      await connected(target);
      await target.locator("header .wallet-button").click();
      await select(target, "Wallet A");
      await connected(target);
      await emitWalletEvent(target, "B", "accountsChanged");
      assert.equal(await target.getByTestId("selected-wallet").textContent(), "Wallet A");
      assert.ok(
        (await target.locator("header .wallet-button").textContent())?.includes(
          ownerA.address.slice(0, 6),
        ),
      );
    }
    await target
      .getByTestId("app-error")
      .filter({ hasText: /Wallet notifications failed/ })
      .waitFor();
    assert.ok(await target.locator("#root").textContent());
    if (hooks !== "cleanup") {
      await target.waitForFunction(
        () =>
          !document.querySelector<HTMLButtonElement>('[data-testid="connect-wallet"]')?.disabled,
      );
      await target.locator("header .wallet-button").click();
      await select(target, "Wallet B");
      await connected(target);
    }
    await target.context().close();
  }
  await brokenHooks("getter");
  await brokenHooks("registration");
  await brokenHooks("cleanup");
  const noHooks = await newPage("multi", "missing");
  await addSafe(noHooks);
  await noHooks.locator("header .wallet-button").click();
  await select(noHooks, "Wallet B");
  await connected(noHooks);
  await review(noHooks);
  const beforeMissingHooksSign = methods.filter(
    (entry) => entry.method === "eth_signTypedData_v4",
  ).length;
  chain = "0x1";
  await noHooks.getByTestId("sign-proposal").click();
  await noHooks
    .getByTestId("app-error")
    .filter({ hasText: /wallet account or network changed/ })
    .waitFor();
  assert.equal(
    methods.filter((entry) => entry.method === "eth_signTypedData_v4").length,
    beforeMissingHooksSign,
    "Fresh identity checks must protect providers without event callbacks",
  );
  chain = "0x7a69";
  await noHooks.context().close();
  assert.deepEqual(unexpectedOrigins, [], "Remote wallet icons/inventory must never be requested");
  assert.equal(errors.length, 0, errors.join("\n"));
  await writeFile(
    join(artifacts, "result.json"),
    JSON.stringify(
      {
        scope: "Offline synthetic browser/provider integration; no chain execution proof",
        methods,
        apiRequests,
        importIdentity: {
          sameOwnerDraftRetained: true,
          noPassivePermissionOrScan: true,
          differentOwnerDiscarded: true,
          freshIdentityRefusal: true,
          manualImportIndependent: true,
        },
        screenshots: [320, 390, 768, 1280],
        browserErrors: errors,
      },
      null,
      2,
    ),
  );
  console.log(`Wallet choice browser fixture passed. Artifacts: ${artifacts}`);
} catch (failure) {
  console.error("Browser errors", errors);
  await Promise.all(
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .map(async (page) => console.error((await page.locator("body").innerText()).slice(0, 3000))),
  );
  throw failure;
} finally {
  held?.gate.release();
  safeReadGate?.release();
  inspectReadGate?.release();
  approvalReadGate?.release();
  importReadGate?.release();
  await browser.close();
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
}
