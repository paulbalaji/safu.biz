import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { safeAbi, safeStateSchema, safeTransactionArgs } from "@safu/core";
import { z } from "zod";
import {
  runTokenDiscoveryWorkerBrowser,
  type DiscoveryScenario,
} from "../apps/app/test/token-discovery.browser.js";

// Owned Anvil only. Only the two Alchemy token-index methods are mocked.
// All eth_* state/hash reads reach the real local chain unchanged.
const account = mnemonicToAccount("test test test test test test test test test test test junk");
const owners = [1, 2, 3].map((addressIndex) =>
  mnemonicToAccount("test test test test test test test test test test test junk", {
    addressIndex,
  }),
);
const rpcPacket = z.object({ method: z.string(), params: z.array(z.unknown()).optional() });
const artifactSchema = z.object({
  bytecode: z.object({ object: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/) }),
  abi: z.array(z.unknown()),
});
const officialSchema = z.object({
  bytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
  deployedBytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
});
const tokenConstructor = parseAbi(["constructor(address holder,uint256 amount,bool returnFalse)"]);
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
function start(command: string, args: string[], env = process.env) {
  const child = spawn(command, args, {
    env,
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
  };
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  const pid = child.pid;
  function signal(kind: NodeJS.Signals) {
    try {
      if (process.platform === "win32") child.kill(kind);
      else process.kill(-pid, kind);
    } catch (error) {
      if (!record(error) || error.code !== "ESRCH") throw error;
    }
  }
  const exited = once(child, "exit");
  signal("SIGTERM");
  if (!(await Promise.race([exited.then(() => true), delay(3000).then(() => false)]))) {
    signal("SIGKILL");
    await exited;
  }
}
async function eventually(check: () => Promise<void>, deadline: number): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (Date.now() >= deadline)
      throw new Error("Local token discovery smoke did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}

async function main() {
  const reportPath = process.env.SAFU_TOKEN_DISCOVERY_REPORT;
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_TOKEN_DISCOVERY_REPORT must be absolute and outside the repository");
  const directory = await mkdtemp(join(tmpdir(), "safu-token-discovery-"));
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const origin = `http://127.0.0.1:${await freePort()}`;
  const ledger: z.infer<typeof rpcPacket>[] = [];
  let scenario: DiscoveryScenario = "poisoned";
  const tokens: Address[] = [];
  let safe: Address = zeroAddress;
  let otherSafe: Address = zeroAddress;
  let activeMetadata = 0;
  let maximumMetadata = 0;
  let metadataHold: Promise<void> | undefined;
  let releaseMetadata: (() => void) | undefined;
  let unselectedChainRequests = 0;
  let anvil: ReturnType<typeof start> | undefined;
  let worker: ReturnType<typeof start> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const proxy = createServer(async (request, response) => {
    try {
      if (request.url !== "/") unselectedChainRequests++;
      assert.equal(request.url, "/", "Unselected chain RPC must remain unused");
      assert.equal(request.method, "POST");
      let body = "";
      for await (const chunk of request) {
        assert.ok(Buffer.isBuffer(chunk));
        body += chunk.toString("utf8");
        assert.ok(Buffer.byteLength(body) <= 1024 * 1024);
      }
      const raw: unknown = JSON.parse(body);
      const packet = rpcPacket.parse(raw);
      assert.ok(record(raw));
      ledger.push(packet);
      if (packet.method === "alchemy_getTokenBalances") {
        const indexedSafe = packet.params?.[0];
        assert.ok(indexedSafe === safe || indexedSafe === otherSafe);
        assert.equal(packet.params?.[1], "erc20");
        const options = z
          .object({ maxCount: z.literal(8), pageKey: z.string().optional() })
          .parse(packet.params?.[2]);
        const candidate = (index: number, tokenBalance = "0x100") => ({
          contractAddress: tokens[index],
          tokenBalance,
        });
        let result: unknown;
        if (indexedSafe === otherSafe) result = { address: otherSafe, tokenBalances: [] };
        else if (scenario === "malformed")
          result = { address: safe, tokenBalances: Array.from({ length: 9 }, () => candidate(0)) };
        else if (scenario === "private-error") {
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: raw.id,
              error: {
                code: -32000,
                message: "PRIVATE_FIXTURE_PROVIDER https://private.invalid/SECRET_FIXTURE_KEY",
              },
            }),
          );
          return;
        } else if (scenario === "pages" || scenario === "loop") {
          const index = options.pageKey === "page-one" ? 1 : options.pageKey === "page-two" ? 2 : 0;
          result = {
            address: safe,
            tokenBalances:
              scenario === "pages"
                ? Array.from({ length: 8 }, (_, offset) =>
                    candidate((index + offset) % tokens.length),
                  )
                : [candidate(index)],
            pageKey:
              scenario === "loop" ? "page-one" : ["page-one", "page-two", "page-three"][index],
          };
        } else {
          result = {
            address: safe,
            tokenBalances: [
              candidate(0),
              candidate(1),
              candidate(0),
              candidate(2, "0x0000"),
              { contractAddress: "not-an-address", tokenBalance: "0x1" },
              { contractAddress: tokens[4], tokenBalance: null, error: "UNTRUSTED_INDEX_ERROR" },
              candidate(3),
              { contractAddress: account.address, tokenBalance: "0x1" },
            ],
          };
        }
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id: raw.id, result }));
        return;
      }
      if (packet.method === "alchemy_getTokenMetadata") {
        assert.equal(packet.params?.length, 1);
        const token = packet.params?.[0];
        assert.ok(
          typeof token === "string" &&
            (tokens.includes(getAddress(token)) || token === account.address),
        );
        activeMetadata++;
        maximumMetadata = Math.max(maximumMetadata, activeMetadata);
        try {
          await delay(40);
          await metadataHold;
          response.writeHead(200, { "Content-Type": "application/json" });
          response.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: raw.id,
              result: {
                symbol: token === tokens[3] ? "\u202eCONTROL" : "POISONED_INDEX",
                name: "Untrusted index name",
                decimals: 18,
                logo: "https://external.invalid/never-fetch-this.svg",
              },
            }),
          );
        } finally {
          activeMetadata--;
        }
        return;
      }
      assert.ok(
        [
          "eth_chainId",
          "eth_getBlockByNumber",
          "eth_blockNumber",
          "eth_call",
          "eth_getBalance",
        ].includes(packet.method),
        `Unexpected service method ${packet.method}`,
      );
      const upstream = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(5000),
      });
      const text = await upstream.text();
      assert.ok(Buffer.byteLength(text) <= 1024 * 1024);
      response.writeHead(upstream.status, { "Content-Type": "application/json" });
      response.end(text);
    } catch {
      response.writeHead(502);
      response.end("Local token-index witness failed");
    }
  });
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
      transport: http(rpcUrl, { retryCount: 0 }),
      cacheTime: 0,
    });
    const wallet = createWalletClient({
      chain: foundry,
      account,
      transport: http(rpcUrl, { retryCount: 0 }),
    });
    await eventually(async () => {
      runningAnvil.healthy();
      assert.equal(await client.getChainId(), 31337);
    }, Date.now() + 10_000);
    async function deployed(hash: Hex): Promise<Address> {
      const receipt = await client.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      assert.ok(receipt.contractAddress);
      return getAddress(receipt.contractAddress);
    }
    const safeArtifact = officialSchema.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/Safe.json"), "utf8")),
    );
    const proxyArtifact = officialSchema.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/SafeProxy.json"), "utf8")),
    );
    const singleton = await deployed(
      await wallet.deployContract({ abi: [], bytecode: `0x${safeArtifact.bytecode.slice(2)}` }),
    );
    async function createSafe() {
      const address = await deployed(
        await wallet.deployContract({
          abi: parseAbi(["constructor(address singleton)"]),
          bytecode: `0x${proxyArtifact.bytecode.slice(2)}`,
          args: [singleton],
        }),
      );
      const receipt = await client.waitForTransactionReceipt({
        hash: await wallet.sendTransaction({
          to: address,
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
      });
      assert.equal(receipt.status, "success");
      return address;
    }
    safe = await createSafe();
    otherSafe = await createSafe();
    const singletonCode = await client.getCode({ address: singleton });
    const proxyCode = await client.getCode({ address: safe });
    assert.ok(singletonCode && proxyCode);
    assert.equal(
      keccak256(singletonCode),
      keccak256(`0x${safeArtifact.deployedBytecode.slice(2)}`),
    );
    assert.equal(keccak256(proxyCode), keccak256(`0x${proxyArtifact.deployedBytecode.slice(2)}`));
    const artifact = artifactSchema.parse(
      JSON.parse(
        await readFile(
          resolve("contracts/out/GuidedTransferToken.sol/GuidedTransferToken.json"),
          "utf8",
        ),
      ),
    );
    await Array.from({ length: 9 }, (_, index) => index).reduce(async (previous, index) => {
      await previous;
      tokens.push(
        await deployed(
          await wallet.deployContract({
            abi: tokenConstructor,
            bytecode: `0x${artifact.bytecode.object.slice(2)}`,
            args: [safe, index === 1 ? 0n : index === 0 ? 1_234_567n : 2_000_000n, false],
          }),
        ),
      );
    }, Promise.resolve());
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
      "31338": {
        name: "Unselected local network",
        nativeCurrencySymbol: "ETH",
        nativeCurrencyDecimals: 18,
        rpcUrl: `http://127.0.0.1:${proxyAddress.port}/unselected`,
      },
    });
    await writeFile(
      join(directory, "wrangler.json"),
      JSON.stringify({
        name: "safu-token-discovery-local-smoke",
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
    const environment: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: "false" };
    delete environment.ALCHEMY_API_KEY;
    delete environment.SAFE_API_KEY;
    delete environment.SAFU_PRIVATE_KEY;
    worker = start(
      "pnpm",
      [
        "--filter",
        "@safu/service",
        "exec",
        "wrangler",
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
      environment,
    );
    const runningWorker = worker;
    await eventually(async () => {
      runningWorker.healthy();
      assert.equal((await fetch(`${origin}/api/health`)).status, 200);
    }, Date.now() + 30_000);
    browser = await chromium.launch({ headless: true });
    const browserReport = await runTokenDiscoveryWorkerBrowser(browser, {
      origin,
      safe,
      otherSafe,
      tokens,
      recipient: account.address,
      reportDirectory: reportPath ? dirname(reportPath) : directory,
      rpcCalls: () => ledger,
      setScenario: (next) => {
        scenario = next;
      },
    });
    const proposal = browserReport.proposal;
    // Two held real index actions occupy the shared discovery allowance. Their
    // physical metadata requests may reach four; ordinary account reads retain
    // capacity. This is a local admission witness, not a spending guarantee.
    scenario = "poisoned";
    await delay(1100);
    metadataHold = new Promise<void>((done) => {
      releaseMetadata = done;
    });
    const discoveryUrl = `${origin}/api/token-discovery?chainId=31337&safe=${safe}`;
    const held = [201, 202].map((cohort) =>
      fetch(discoveryUrl, {
        headers: { "CF-Connecting-IP": `198.51.100.${cohort}` },
        signal: AbortSignal.timeout(10_000),
      }),
    );
    // Attach rejection handlers before awaiting readiness to avoid unhandled
    // failures if an admission assertion fails while requests are still held.
    const results = Promise.allSettled(held);
    try {
      await eventually(async () => {
        assert.equal(activeMetadata, 4);
      }, Date.now() + 5000);
      await delay(1100); // Distinguish admission refusal from the two-starts/second guard.
      const refused = await fetch(discoveryUrl, {
        headers: { "CF-Connecting-IP": "198.51.100.203" },
      });
      assert.equal(refused.status, 429);
      const ordinary = await fetch(`${origin}/api/safe?chainId=31337&address=${safe}`, {
        headers: { "CF-Connecting-IP": "198.51.100.204" },
      });
      assert.equal(ordinary.status, 200);
      const state = safeStateSchema.parse(await ordinary.json());
      assert.equal(state.safe, safe);
    } finally {
      releaseMetadata?.();
      metadataHold = undefined;
    }
    await Promise.all(
      (await results).map(async (result) => {
        assert.equal(result.status, "fulfilled");
        if (result.status === "fulfilled") {
          assert.equal(result.value.status, 200);
          await result.value.arrayBuffer();
        }
      }),
    );
    assert.equal(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
      }),
      proposal.safeTxHash,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      0n,
    );
    const report = {
      status: "passed",
      qualification:
        "Actual owned Anvil, official Safe1.5 runtime, actual Wrangler Worker/default RPC and Chromium. ONLY alchemy_getTokenBalances/getTokenMetadata responses are mocked at a loopback proxy. All eth_* reads are forwarded unchanged; no wallet request or execution occurs. Not provider entitlement/public deployment proof.",
      node: process.version,
      safe,
      otherSafe,
      tokens,
      maximumMetadata,
      admission: {
        heldDiscoveryOperations: 2,
        observedActiveMetadata: 4,
        thirdStatus: 429,
        ordinarySafeStatus: 200,
      },
      browserReport,
      rpc: ledger,
    };
    assert.equal(maximumMetadata, 4);
    assert.equal(unselectedChainRequests, 0);
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    }
    console.log(JSON.stringify(report));
  } finally {
    releaseMetadata?.();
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
            await new Promise<void>((done) => proxy.close(() => done()));
          }
          await rm(directory, { recursive: true, force: true });
        }
      }
    }
  }
}
await main();
