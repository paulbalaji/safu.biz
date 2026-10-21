import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, type BrowserContext, type Page, type Route } from "playwright";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseEventLogs,
  serializeTypedData,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type TypedData,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  assertSafeExecutionReceipt,
  browserSimulationRequestSchema,
  browserSimulationResponseSchema,
  createSafeGovernancePlan,
  encodeExecuteTransaction,
  ownerSignatureSchema,
  parseProposal,
  safeAbi,
  safeStateSchema,
  safeExtensionsObservationSchema,
  safeTransactionArgs,
  safeTypedData,
  validateAndPackSignatures,
  type BrowserSimulationResponse,
  type SafeProposal,
  type SafeStateSnapshot,
} from "@safu/core";
import { z } from "zod";
import { revealExactTransactionFields } from "../apps/app/test/account-ui-fixture.js";

// Public Anvil development accounts only. This fixture never uses a public provider or chain.
const mnemonic = "test test test test test test test test test test test junk";
const deployer = mnemonicToAccount(mnemonic);
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(mnemonic, { addressIndex })) as [
  ReturnType<typeof mnemonicToAccount>,
  ReturnType<typeof mnemonicToAccount>,
  ReturnType<typeof mnemonicToAccount>,
];
const rpcPacketSchema = z.object({ method: z.string(), params: z.array(z.unknown()).optional() });
const officialArtifactSchema = z.object({
  bytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
  deployedBytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
});
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, reject) =>
    server.close((error) => (error ? reject(error) : done())),
  );
  return address.port;
}

function start(command: string, args: string[], environment = process.env) {
  const child = spawn(command, args, {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let output = "";
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  const collect = (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-12_000);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  return {
    child,
    healthy() {
      if (failure) throw failure;
      if (child.exitCode !== null) throw new Error(`${command} exited: ${output}`);
    },
    output: () => output,
  };
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  const pid = child.pid;
  const signal = (kind: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(kind);
      else process.kill(-pid, kind);
    } catch (error) {
      if (!record(error) || error.code !== "ESRCH") throw error;
    }
  };
  const exited = once(child, "exit");
  signal("SIGTERM");
  if (!(await Promise.race([exited.then(() => true), delay(3_000).then(() => false)]))) {
    signal("SIGKILL");
    await exited;
  }
}

async function eventually(check: () => Promise<void>, deadline: number): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (Date.now() >= deadline)
      throw new Error("Local governance Worker fixture did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}

function serializedSigningData(proposal: SafeProposal) {
  const data = safeTypedData(proposal);
  const types: TypedData = {
    EIP712Domain: [
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ],
    ...data.types,
  };
  return serializeTypedData({ ...data, types });
}

async function connectWallet(page: Page) {
  await page.getByTestId("connect-wallet").click();
  await page
    .getByTestId("wallet-chooser")
    .getByTestId("wallet-option")
    .filter({ hasText: "Legacy browser wallet" })
    .click();
  await page
    .getByTestId("status-message")
    .filter({ hasText: /wallet connected/i })
    .waitFor();
}

async function main() {
  assert.equal(process.versions.node, "26.12.1");
  const reportPath = process.env.SAFU_GOVERNANCE_WORKER_REPORT;
  if (
    !reportPath ||
    !isAbsolute(reportPath) ||
    !relative(resolve(), reportPath).startsWith(`..${sep}`)
  )
    throw new Error("Set SAFU_GOVERNANCE_WORKER_REPORT to an absolute path outside the repository");

  const directory = await mkdtemp(join(tmpdir(), "safu-governance-worker-"));
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const origin = `http://127.0.0.1:${await freePort()}`;
  const deadline = Date.now() + 180_000;
  const rpcLedger: z.infer<typeof rpcPacketSchema>[] = [];
  const apiLedger: { client: string; method: string; path: string; status?: number }[] = [];
  const apiFailures: { client: string; method: string; path: string }[] = [];
  const browserErrors: string[] = [];
  const browserExternal: string[] = [];
  const proxy = createServer(async (request, response) => {
    try {
      assert.equal(request.method, "POST");
      let body = "";
      for await (const chunk of request) {
        assert.ok(Buffer.isBuffer(chunk));
        body += chunk.toString("utf8");
        assert.ok(Buffer.byteLength(body) <= 1024 * 1024, "RPC request byte budget");
      }
      const packet = rpcPacketSchema.parse(JSON.parse(body));
      assert.ok(
        [
          "eth_chainId",
          "eth_getBlockByNumber",
          "eth_getCode",
          "eth_getBalance",
          "eth_blockNumber",
          "eth_call",
          "eth_getStorageAt",
          "eth_estimateGas",
          "eth_gasPrice",
          "eth_getBlockByHash",
          "eth_getTransactionByHash",
          "eth_getTransactionReceipt",
        ].includes(packet.method),
        `Unexpected Worker RPC method ${packet.method}`,
      );
      rpcLedger.push(packet);
      assert.ok(rpcLedger.length <= 192, "Worker RPC request budget");
      const upstream = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(5_000),
      });
      const text = await upstream.text();
      assert.ok(Buffer.byteLength(text) <= 1024 * 1024, "RPC response byte budget");
      response.writeHead(upstream.status, { "Content-Type": "application/json" });
      response.end(text);
    } catch {
      response.writeHead(502, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ error: "Local fixture RPC failed" }));
    }
  });

  let anvil: ReturnType<typeof start> | undefined;
  let worker: ReturnType<typeof start> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let overallTimer: NodeJS.Timeout | undefined;
  try {
    anvil = start("anvil", [
      "--host",
      "127.0.0.1",
      "--port",
      new URL(rpcUrl).port,
      "--chain-id",
      "31337",
      "--hardfork",
      "osaka",
      "--silent",
    ]);
    const runningAnvil = anvil;
    const client = createPublicClient({
      chain: foundry,
      transport: http(rpcUrl, { retryCount: 0, timeout: 5_000 }),
      cacheTime: 0,
    });
    const deployerWallet = createWalletClient({
      chain: foundry,
      account: deployer,
      transport: http(rpcUrl, { retryCount: 0, timeout: 5_000 }),
    });
    const ownerWallet = createWalletClient({
      chain: foundry,
      account: owners[0],
      transport: http(rpcUrl, { retryCount: 0, timeout: 5_000 }),
    });
    await eventually(
      async () => {
        runningAnvil.healthy();
        assert.equal(await client.getChainId(), 31337);
      },
      Math.min(deadline, Date.now() + 10_000),
    );

    const setupTransactions: { label: string; hash: Hex; gasUsed: string }[] = [];
    async function mined(hash: Hex, label: string) {
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
      assert.equal(receipt.status, "success");
      setupTransactions.push({ label, hash, gasUsed: receipt.gasUsed.toString() });
      return receipt;
    }
    async function deployed(hash: Hex, label: string): Promise<Address> {
      const receipt = await mined(hash, label);
      assert.ok(receipt.contractAddress);
      return getAddress(receipt.contractAddress);
    }
    const safeArtifact = officialArtifactSchema.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/Safe.json"), "utf8")),
    );
    const proxyArtifact = officialArtifactSchema.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/SafeProxy.json"), "utf8")),
    );
    const singleton = await deployed(
      await deployerWallet.deployContract({ abi: [], bytecode: safeArtifact.bytecode as Hex }),
      "official Safe 1.5 singleton",
    );
    const safe = await deployed(
      await deployerWallet.deployContract({
        abi: parseAbi(["constructor(address singleton)"]),
        bytecode: proxyArtifact.bytecode as Hex,
        args: [singleton],
      }),
      "official Safe proxy",
    );
    assert.equal(
      keccak256((await client.getCode({ address: singleton })) ?? "0x"),
      keccak256(safeArtifact.deployedBytecode as Hex),
    );
    assert.equal(
      keccak256((await client.getCode({ address: safe })) ?? "0x"),
      keccak256(proxyArtifact.deployedBytecode as Hex),
    );
    await mined(
      await deployerWallet.sendTransaction({
        to: safe,
        data: encodeFunctionData({
          abi: setupAbi,
          functionName: "setup",
          args: [
            owners.map((owner) => owner.address),
            2n,
            zeroAddress,
            "0x",
            zeroAddress,
            zeroAddress,
            0n,
            zeroAddress,
          ],
        }),
      }),
      "2-of-3 owner setup",
    );
    assert.equal(setupTransactions.length, 3);

    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const proxyAddress = proxy.address();
    assert.ok(proxyAddress && typeof proxyAddress !== "string");
    const rpcMap = JSON.stringify({
      "31337": {
        name: "Local Anvil",
        nativeCurrencySymbol: "ETH",
        nativeCurrencyDecimals: 18,
        rpcUrl: `http://127.0.0.1:${proxyAddress.port}`,
      },
    });
    await writeFile(
      join(directory, "wrangler.json"),
      JSON.stringify({
        name: "safu-governance-worker-smoke",
        main: resolve("apps/service/src/index.ts"),
        compatibility_date: "2026-10-15",
        vars: { SAFU_RPC_URLS_JSON: rpcMap },
        assets: {
          directory: resolve("apps/app/dist"),
          binding: "ASSETS",
          run_worker_first: true,
          not_found_handling: "single-page-application",
        },
      }),
    );
    const workerEnvironment: NodeJS.ProcessEnv = {
      ...process.env,
      WRANGLER_SEND_METRICS: "false",
    };
    delete workerEnvironment.ALCHEMY_API_KEY;
    delete workerEnvironment.SAFE_API_KEY;
    delete workerEnvironment.SAFU_PRIVATE_KEY;
    const wrangler = createRequire(resolve("apps/service/package.json")).resolve("wrangler");
    worker = start(
      process.execPath,
      [
        wrangler,
        "dev",
        "--config",
        join(directory, "wrangler.json"),
        "--local",
        "--inspector-port",
        "0",
        "--ip",
        "127.0.0.1",
        "--port",
        new URL(origin).port,
        "--persist-to",
        join(directory, "worker-state"),
      ],
      workerEnvironment,
    );
    const runningWorker = worker;
    await eventually(
      async () => {
        runningWorker.healthy();
        const health = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2_000) });
        assert.equal(health.status, 200);
      },
      Math.min(deadline, Date.now() + 30_000),
    );

    browser = await chromium.launch({ headless: true });
    overallTimer = setTimeout(() => void browser?.close(), Math.max(1, deadline - Date.now()));
    const bound: { proposal?: SafeProposal } = {};
    const simulations: Promise<BrowserSimulationResponse>[] = [];
    const simulationRequests: ReturnType<typeof browserSimulationRequestSchema.parse>[] = [];
    const submitted: Hex[] = [];
    const walletCalls: { client: string; method: string }[] = [];
    // Thirteen three-read identity checks, two permissions/signatures and one explicit send.
    const expectedWalletMethods = {
      eth_chainId: 26,
      eth_accounts: 13,
      eth_requestAccounts: 2,
      eth_signTypedData_v4: 2,
      eth_sendTransaction: 1,
    };
    const walletBudget = Object.values(expectedWalletMethods).reduce(
      (total, count) => total + count,
      0,
    );
    let sendFailure: { stage: string; kind: "assertion" | "exception" } | undefined;

    async function instrument(context: BrowserContext, label: string, ownerIndex: 0 | 1) {
      const owner = owners[ownerIndex];
      await context.exposeFunction(`${label}Wallet`, async (serialized: string) => {
        const input: unknown = JSON.parse(serialized);
        assert.ok(record(input) && typeof input.method === "string");
        walletCalls.push({ client: label, method: input.method });
        assert.ok(walletCalls.length <= walletBudget, "Wallet call budget");
        if (input.method === "eth_accounts" || input.method === "eth_requestAccounts")
          return JSON.stringify([owner.address]);
        if (input.method === "eth_chainId") return JSON.stringify("0x7a69");
        if (input.method === "eth_signTypedData_v4") {
          assert.ok(bound.proposal && Array.isArray(input.params));
          const [account, payload] = input.params;
          assert.equal(getAddress(String(account)), owner.address);
          assert.equal(typeof payload, "string");
          assert.deepEqual(JSON.parse(payload), JSON.parse(serializedSigningData(bound.proposal)));
          return JSON.stringify(await owner.signTypedData(safeTypedData(bound.proposal)));
        }
        if (input.method === "eth_sendTransaction") {
          let stage = "preconditions";
          try {
            assert.equal(label, "proposer", "Only the explicit proposer execution may send");
            assert.ok(bound.proposal && Array.isArray(input.params));
            assert.ok(simulations.length >= 2, "Execution requires a second fresh simulation");
            const simulation = await simulations.at(-1);
            assert.ok(simulation);
            stage = "request-fields";
            assert.deepEqual(input.params, [
              {
                from: owner.address,
                to: safe,
                data: simulation.data,
                value: "0x0",
                gas: toHex(BigInt(simulation.gas)),
                gasPrice: toHex(BigInt(simulation.gasPrice)),
                chainId: "0x7a69",
                type: "0x0",
              },
            ]);
            stage = "canonical-data";
            const latestRequest = simulationRequests.at(-1);
            assert.ok(latestRequest);
            assert.equal(
              simulation.data,
              encodeExecuteTransaction(bound.proposal, latestRequest.packedSignatures),
            );
            stage = "once-only";
            assert.equal(submitted.length, 0, "The browser may submit exactly once");
            stage = "local-send";
            const hash = await ownerWallet.sendTransaction({
              to: safe,
              data: simulation.data,
              value: 0n,
              gas: BigInt(simulation.gas),
              gasPrice: BigInt(simulation.gasPrice),
              type: "legacy",
            });
            submitted.push(hash);
            return JSON.stringify(hash);
          } catch (error) {
            sendFailure = {
              stage,
              kind: error instanceof assert.AssertionError ? "assertion" : "exception",
            };
            throw error;
          }
        }
        throw new Error(`Unexpected wallet method ${input.method}`);
      });
      await context.addInitScript(
        ({ bridgeName }) => {
          const listeners = new Map<string, Set<(value: unknown) => void>>();
          Reflect.set(window, "ethereum", {
            async request(args: { method: string; params?: unknown[] }) {
              const bridge: unknown = Reflect.get(window, bridgeName);
              if (typeof bridge !== "function") throw new Error("Missing governance wallet bridge");
              const reply: unknown = await bridge(JSON.stringify(args));
              if (typeof reply !== "string") throw new Error("Malformed governance wallet reply");
              return JSON.parse(reply);
            },
            on(event: string, listener: (value: unknown) => void) {
              const entries = listeners.get(event) ?? new Set();
              entries.add(listener);
              listeners.set(event, entries);
            },
            removeListener(event: string, listener: (value: unknown) => void) {
              listeners.get(event)?.delete(listener);
            },
          });
        },
        { bridgeName: `${label}Wallet` },
      );
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === origin) {
          if (label === "proposer" && url.pathname === "/api/proposal/simulate") {
            const captured = (async () => {
              assert.equal(route.request().method(), "POST");
              const remaining = deadline - Date.now();
              assert.ok(remaining > 0, "Simulation capture remains within the fixture deadline");
              const actual = await route.fetch({
                maxRetries: 0,
                maxRedirects: 0,
                timeout: Math.min(12_000, remaining),
              });
              const body = await actual.body();
              assert.equal(actual.status(), 200);
              assert.ok(body.byteLength <= 1024 * 1024);
              const result = browserSimulationResponseSchema.parse(
                JSON.parse(body.toString("utf8")),
              );
              await route.fulfill({ response: actual, body });
              return result;
            })();
            void captured.catch(() => undefined);
            simulations.push(captured);
            await captured;
            return;
          }
          return route.continue();
        }
        browserExternal.push(route.request().url());
        await route.abort("blockedbyclient");
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12_000);
      await page.setExtraHTTPHeaders({
        "CF-Connecting-IP": label === "proposer" ? "192.0.2.70" : "192.0.2.71",
      });
      page.on("pageerror", (error) => browserErrors.push(`${label}: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() === "error") browserErrors.push(`${label}: ${message.text()}`);
      });
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin === origin && url.pathname.startsWith("/api/")) {
          apiLedger.push({ client: label, method: request.method(), path: url.pathname });
          if (label === "proposer" && url.pathname === "/api/proposal/simulate") {
            simulationRequests.push(browserSimulationRequestSchema.parse(request.postDataJSON()));
          }
        }
      });
      page.on("response", (response) => {
        const url = new URL(response.url());
        const entry = apiLedger.findLast(
          (candidate) =>
            candidate.client === label &&
            candidate.path === url.pathname &&
            candidate.status === undefined,
        );
        if (entry) entry.status = response.status();
      });
      page.on("requestfailed", (request) => {
        const url = new URL(request.url());
        if (url.origin === origin && url.pathname.startsWith("/api/"))
          apiFailures.push({ client: label, method: request.method(), path: url.pathname });
      });
      return page;
    }

    const proposerContext = await browser.newContext({ acceptDownloads: true });
    const approverContext = await browser.newContext({ acceptDownloads: true });
    const extensionMatch = (url: URL) =>
      url.origin === origin && url.pathname === "/api/safe-extensions";
    let proposer: Page | undefined;
    let extensionRoute: ((route: Route) => Promise<void>) | undefined;
    let extensionCaptureTimer: NodeJS.Timeout | undefined;
    try {
      proposer = await instrument(proposerContext, "proposer", 0);
      const approver = await instrument(approverContext, "approver", 1);
      const extensionCapture =
        Promise.withResolvers<z.output<typeof safeExtensionsObservationSchema>>();
      extensionRoute = async (route) => {
        const captured = (async () => {
          const request = route.request();
          assert.equal(request.method(), "GET");
          const url = new URL(request.url());
          assert.equal(url.origin, origin);
          assert.equal(url.pathname, "/api/safe-extensions");
          const remaining = deadline - Date.now();
          assert.ok(remaining > 0, "Extension capture remains within the fixture deadline");
          const actual = await route.fetch({
            maxRetries: 0,
            maxRedirects: 0,
            timeout: Math.min(12_000, remaining),
          });
          const body = await actual.body();
          assert.equal(actual.status(), 200);
          assert.ok(body.byteLength <= 4 * 1024, "Extension response byte budget");
          const observation = safeExtensionsObservationSchema.parse(
            JSON.parse(body.toString("utf8")),
          );
          await route.fulfill({ response: actual, body });
          return observation;
        })();
        void captured.then(extensionCapture.resolve, extensionCapture.reject);
        await captured;
      };
      await proposer.route(extensionMatch, extensionRoute);
      const captureTimeout = Math.min(12_000, Math.max(1, deadline - Date.now()));
      extensionCaptureTimer = setTimeout(
        () => extensionCapture.reject(new Error("Extension response capture timed out")),
        captureTimeout,
      );
      const [, extensions] = await Promise.all([
        proposer.goto(`${origin}/safes/31337/${safe}/settings`),
        extensionCapture.promise,
      ]);
      clearTimeout(extensionCaptureTimer);
      extensionCaptureTimer = undefined;
      await proposer.unroute(extensionMatch, extensionRoute);
      extensionRoute = undefined;
      await proposer.getByRole("heading", { name: "Settings", level: 1, exact: true }).waitFor();
      assert(extensions.status === "complete");
      assert.equal(extensions.chainId, 31337);
      assert.equal(extensions.safe, safe);
      assert.equal(extensions.version, "1.5.0");
      assert.deepEqual(extensions.guard, { status: "observed", address: null });
      assert.deepEqual(extensions.fallbackHandler, { status: "observed", address: null });
      assert.deepEqual(extensions.modules, {
        status: "observed",
        addresses: [],
        continuation: false,
      });
      await proposer
        .getByTestId("settings-extensions")
        .getByText("None observed", { exact: true })
        .first()
        .waitFor();
      assert.equal(
        await proposer
          .getByTestId("settings-extensions")
          .getByText("None observed", { exact: true })
          .count(),
        3,
      );

      await proposer.getByRole("button", { name: "Change threshold", exact: true }).click();
      assert.equal(await proposer.getByTestId("governance-threshold").inputValue(), "2");
      await proposer.getByTestId("review-governance").click();
      await proposer
        .getByTestId("governance-error")
        .filter({ hasText: "Threshold is already set to this value" })
        .waitFor();
      assert.deepEqual(walletCalls, [], "A no-op policy request makes no wallet request");
      assert.deepEqual(submitted, [], "A no-op policy request cannot submit");
      await proposer.getByRole("button", { name: "Cancel", exact: true }).click();

      const initialState: SafeStateSnapshot = safeStateSchema.parse({
        chainId: 31337,
        safe,
        blockNumber: (await client.getBlockNumber({ cacheTime: 0 })).toString(),
        version: await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "VERSION",
        }),
        nonce: (
          await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" })
        ).toString(),
        owners: await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getOwners",
        }),
        threshold: Number(
          await client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
        ),
      });
      assert.deepEqual(
        initialState.owners,
        owners.map((owner) => owner.address),
      );
      assert.equal(initialState.threshold, 2);
      assert.equal(initialState.nonce, "0");
      const expected = createSafeGovernancePlan({
        state: initialState,
        change: { kind: "remove_owner", owner: owners[2].address, threshold: 2 },
      });

      const row = proposer.locator(".owners-list > li").filter({ hasText: owners[2].address });
      await row.getByRole("button", { name: "Remove", exact: true }).click();
      assert.equal(await proposer.getByTestId("governance-threshold").inputValue(), "2");
      await proposer.getByTestId("review-governance").click();
      await proposer.getByTestId("governance-review").waitFor();
      assert.ok(
        (await proposer.getByTestId("governance-review").innerText()).includes(
          `nonce 0, threshold 2 of 3, observed at block ${initialState.blockNumber}`,
        ),
      );
      assert.equal(
        (await proposer.getByTestId("proposal-hash").textContent())?.trim(),
        expected.proposal.safeTxHash,
      );

      await revealExactTransactionFields(proposer);
      const [proposalDownload] = await Promise.all([
        proposer.waitForEvent("download"),
        proposer.getByTestId("export-proposal").click(),
      ]);
      const proposalPath = join(directory, "governance-proposal.json");
      await proposalDownload.saveAs(proposalPath);
      const proposal = parseProposal(JSON.parse(await readFile(proposalPath, "utf8")));
      bound.proposal = proposal;
      assert.deepEqual(proposal, expected.proposal);
      assert.equal(
        await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), 0n],
        }),
        proposal.safeTxHash,
      );

      await connectWallet(proposer);
      await proposer.getByTestId("sign-proposal").click();
      await proposer.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
      await proposer.getByTestId("edit-transaction").click();
      await proposer.getByTestId("review-exit-dialog").waitFor();
      const exitWarning = await proposer.getByTestId("review-exit-dialog").innerText();
      assert.match(exitWarning, /clears the approvals/i);
      assert.match(exitWarning, /download them first/i);
      await proposer.getByTestId("stay-on-review").click();
      await proposer.getByTestId("transaction-review").waitFor();
      const [ownDownload] = await Promise.all([
        proposer.waitForEvent("download"),
        proposer.getByTestId("export-signature").click(),
      ]);
      const ownPath = join(directory, "alice-approval.json");
      await ownDownload.saveAs(ownPath);
      const ownApproval = z
        .array(ownerSignatureSchema)
        .length(1)
        .parse(JSON.parse(await readFile(ownPath, "utf8")));
      assert.equal(ownApproval[0]?.owner, owners[0].address);

      await approver.goto(origin);
      await approver.getByTestId("open-transaction-home").click();
      await approver.getByTestId("proposal-file").setInputFiles(proposalPath);
      await approver.getByTestId("import-proposal").click();
      await approver.getByTestId("transaction-review").waitFor();
      assert.equal(
        (await approver.getByTestId("proposal-hash").textContent())?.trim(),
        proposal.safeTxHash,
      );
      await connectWallet(approver);
      await approver.getByTestId("sign-proposal").click();
      await approver.getByTestId("approval-count").filter({ hasText: "1 / 2" }).waitFor();
      const [peerDownload] = await Promise.all([
        approver.waitForEvent("download"),
        approver.getByTestId("export-signature").click(),
      ]);
      const peerPath = join(directory, "bob-approval.json");
      await peerDownload.saveAs(peerPath);
      const peerApproval = z
        .array(ownerSignatureSchema)
        .length(1)
        .parse(JSON.parse(await readFile(peerPath, "utf8")));
      assert.equal(peerApproval[0]?.owner, owners[1].address);

      await proposer.getByTestId("approval-files").setInputFiles(peerPath);
      await proposer.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
      const approvals = [...ownApproval, ...peerApproval];
      const packed = await validateAndPackSignatures(
        proposal,
        approvals,
        initialState.owners,
        initialState.threshold,
      );
      await proposer.getByTestId("simulation-summary").waitFor();
      assert.ok(simulations.length >= 1);
      const firstSimulation = await simulations[0];
      assert.equal(firstSimulation.data, encodeExecuteTransaction(proposal, packed));
      assert.deepEqual(simulationRequests[0]?.proposal, proposal);
      assert.equal(simulationRequests[0]?.packedSignatures, packed);
      assert.equal(firstSimulation.state.contractHash, proposal.safeTxHash);
      assert.equal(firstSimulation.state.nonceMatches, true);

      const simulationsBeforeExecution = simulations.length;
      await proposer.getByTestId("execute-transaction").click();
      try {
        await proposer.getByTestId("submission-hash").waitFor();
      } catch (error) {
        throw new Error(
          `Execution did not submit: ${JSON.stringify({
            executionError: await proposer.getByTestId("execution-error").allTextContents(),
            appError: await proposer.getByTestId("app-error").allTextContents(),
            walletCalls,
            sendFailure,
            simulationRequests: simulationRequests.length,
            simulationResponses: simulations.length,
            apiTail: apiLedger.slice(-12),
            browserErrors,
          })}`,
          { cause: error },
        );
      }
      assert.ok(
        simulations.length > simulationsBeforeExecution,
        "Explicit execution performs a fresh simulation",
      );
      assert.equal(submitted.length, 1);
      assert.equal(await proposer.getByTestId("submission-hash").inputValue(), submitted[0]);
      await proposer
        .getByTestId("submission-status")
        .filter({ hasText: "Safe execution verified" })
        .waitFor({ timeout: 15_000 });
      const readbackMessage = proposer
        .locator(".submission-message")
        .filter({ hasText: "Fresh policy observed" });
      await readbackMessage.waitFor({ timeout: 15_000 });
      assert.match(
        await readbackMessage.innerText(),
        /Fresh policy observed at block 4: threshold 2 of 2\./,
      );

      const transactionHash = submitted[0];
      assert.ok(transactionHash);
      const receipt = await client.waitForTransactionReceipt({
        hash: transactionHash,
        timeout: 10_000,
      });
      assertSafeExecutionReceipt(proposal, "1.5.0", receipt);
      const events = parseEventLogs({
        abi: safeAbi,
        logs: receipt.logs.filter((log) => getAddress(log.address) === safe),
      });
      assert.ok(
        events.some(
          (event) =>
            event.eventName === "ExecutionSuccess" && event.args.txHash === proposal.safeTxHash,
        ),
      );
      const finalOwners = await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getOwners",
        blockNumber: receipt.blockNumber,
      });
      const finalThreshold = await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getThreshold",
        blockNumber: receipt.blockNumber,
      });
      const finalNonce = await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "nonce",
        blockNumber: receipt.blockNumber,
      });
      assert.deepEqual(finalOwners, [owners[0].address, owners[1].address]);
      assert.equal(finalThreshold, 2n);
      assert.equal(finalNonce, 1n);
      const requestsBeforeResponseSettlement = {
        api: apiLedger.length,
        wallet: walletCalls.length,
      };
      await eventually(
        async () => {
          assert.ok(
            apiLedger.every((entry) => entry.status !== undefined),
            JSON.stringify({ apiLedger, apiFailures }),
          );
        },
        Math.min(deadline, Date.now() + 5_000),
      );
      assert.deepEqual(
        {
          api: apiLedger.length,
          wallet: walletCalls.length,
        },
        requestsBeforeResponseSettlement,
        "Waiting for in-flight API responses adds no API or wallet request",
      );
      assert.deepEqual(browserErrors, []);
      assert.deepEqual(browserExternal, []);
      const settingsReads = apiLedger.filter((entry) => entry.path === "/api/safe-extensions");
      assert.deepEqual(
        settingsReads.map(({ client: clientName, method, status }) => ({
          client: clientName,
          method,
          status,
        })),
        [{ client: "proposer", method: "GET", status: 200 }],
        "The actual Settings consumer performs one bounded extension read",
      );
      assert.ok(
        apiLedger.filter((entry) => entry.path !== "/api/safe-extensions").length <= 72,
        "Browser legacy API request budget",
      );
      assert.ok(apiLedger.length <= 72, "Browser total API request budget");
      assert.ok(rpcLedger.length <= 192, "Settings reads preserve the Worker RPC budget");
      assert.equal(walletCalls.filter((entry) => entry.method === "eth_sendTransaction").length, 1);
      assert.equal(walletCalls.length, walletBudget);
      assert.deepEqual(
        Object.fromEntries(
          Object.keys(expectedWalletMethods).map((method) => [
            method,
            walletCalls.filter((entry) => entry.method === method).length,
          ]),
        ),
        expectedWalletMethods,
        "The identity fence adds chain reads without extra permissions, signatures or sends",
      );
      assert.ok(
        apiLedger.some(
          (entry) =>
            entry.client === "proposer" && entry.path === "/api/execution" && entry.status === 200,
        ),
      );
      assert.ok(
        apiLedger.filter(
          (entry) =>
            entry.client === "proposer" && entry.path === "/api/safe" && entry.status === 200,
        ).length >= 4,
        "Settings preparation and success must include a fresh policy readback",
      );
      assert.ok(
        apiLedger.every((entry) => entry.status !== undefined),
        JSON.stringify({ apiLedger, apiFailures }),
      );

      const report = {
        qualification:
          "Owned local Osaka Anvil, pristine official Safe 1.5 singleton/proxy, actual Worker/default bounded RPC and built browser app, two real public-dev EOA owner approvals exchanged through exported files, fresh Worker simulation, one explicit wallet submission, actual receipt/ExecutionSuccess, and fresh Worker policy readback. No mocked Safe, inspection, simulation, execution, or receipt endpoint; no public provider, transaction, auth, physical wallet, edge runtime, or production proof.",
        safe,
        initial: initialState,
        extensions,
        change: expected.change,
        proposal,
        approvals: approvals.map((entry) => entry.owner),
        setupTransactions,
        execution: {
          transactionHash,
          blockNumber: receipt.blockNumber.toString(),
          gasUsed: receipt.gasUsed.toString(),
          event: "ExecutionSuccess",
          owners: finalOwners,
          threshold: finalThreshold.toString(),
          nonce: finalNonce.toString(),
        },
        budgets: {
          deadlineMs: 180_000,
          apiRequests: apiLedger.length,
          apiLimit: 72,
          workerRpcRequests: rpcLedger.length,
          workerRpcLimit: 192,
          walletCalls: walletCalls.length,
          walletCallLimit: walletBudget,
          setupTransactions: setupTransactions.length,
          governanceTransactions: submitted.length,
        },
        api: apiLedger,
        rpc: rpcLedger,
        wallet: walletCalls,
        browserErrors,
        browserExternal,
      };
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
      console.log(
        JSON.stringify({
          status: "passed",
          execution: report.execution,
          budgets: report.budgets,
          reportPath,
        }),
      );
    } finally {
      if (extensionCaptureTimer) clearTimeout(extensionCaptureTimer);
      try {
        if (proposer && extensionRoute) await proposer.unroute(extensionMatch, extensionRoute);
      } finally {
        await Promise.all([proposerContext.close(), approverContext.close()]);
      }
    }
  } finally {
    if (overallTimer) clearTimeout(overallTimer);
    try {
      await browser?.close();
    } finally {
      try {
        if (worker) await stop(worker.child);
      } finally {
        try {
          if (anvil) await stop(anvil.child);
        } finally {
          if (proxy.listening) {
            proxy.closeAllConnections();
            await new Promise<void>((done, reject) =>
              proxy.close((error) => (error ? reject(error) : done())),
            );
          }
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  }
}

await main();
