import { revealExactTransactionFields } from "../apps/app/test/account-ui-fixture.js";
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
  encodeErrorResult,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { BaseError, ContractFunctionRevertedError } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  assertSafeExecutionReceipt,
  contractAbiEvidenceSchema,
  createProposal,
  safeAbi,
  safeStateSchema,
  safeTransactionArgs,
  safeTypedData,
} from "@safu/core";
import {
  EIP1967_IMPLEMENTATION_SLOT,
  ERC1167_RUNTIME_PREFIX,
  ERC1167_RUNTIME_SUFFIX,
  decodeImplementationAbiCandidates,
  implementationAbiEvidenceSchema,
} from "@safu/core/implementation-abi";
import { z } from "zod";
import {
  runContractAbiWorkerBrowser,
  runGuidedContractWorkerBrowser,
} from "../apps/app/test/contract-abi-worker.browser.js";

// Owned Anvil only. ABI and empty directory sources are synthetic; Worker/RPC/browser are real.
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
const cloneAbi = parseAbi([
  "error CloneFailure(uint256 code)",
  "function stored() view returns(uint256)",
  "function setAndReturn(uint256 value) returns(uint256)",
  "function echo(bytes value) pure returns(bytes)",
  "function fail(uint256 code) pure",
]);
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function rawRevertData(error: unknown): Hex {
  if (!(error instanceof BaseError)) throw error;
  const reverted = error.walk((cause) => cause instanceof ContractFunctionRevertedError);
  if (!(reverted instanceof ContractFunctionRevertedError) || !reverted.raw) throw error;
  return reverted.raw;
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
      throw new Error("Local ABI smoke did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}
async function main() {
  const reportPath = process.env.SAFU_CONTRACT_ABI_REPORT;
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_CONTRACT_ABI_REPORT must be absolute and outside the repository");
  const directory = await mkdtemp(join(tmpdir(), "safu-contract-abi-worker-"));
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const origin = `http://127.0.0.1:${await freePort()}`;
  const ledger: z.infer<typeof rpcPacket>[] = [];
  const sourcePackets = new Map<string, unknown>();
  const sourceRequests: string[] = [];
  const upstreamMethods: string[] = [];
  const proxy = createServer(async (request, response) => {
    try {
      if (request.method === "GET") {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        assert.match(url.pathname, /^\/source\/server\/v2\/contract\/31337\/0x[0-9a-fA-F]{40}$/);
        assert.equal(url.searchParams.get("fields"), "abi,runtimeBytecode.onchainBytecode");
        assert.equal(request.headers.accept, "application/json");
        assert.ok(sourceRequests.length < 32, "Bounded source witness work");
        const address = url.pathname.split("/").at(-1);
        assert.ok(address);
        sourceRequests.push(address.toLowerCase());
        upstreamMethods.push("sourceGET");
        const source = sourcePackets.get(address.toLowerCase());
        response.writeHead(source ? 200 : 404, { "Content-Type": "application/json" });
        response.end(source ? JSON.stringify(source) : "{}");
        return;
      }
      assert.equal(request.method, "POST");
      let body = "";
      for await (const chunk of request) {
        assert.ok(Buffer.isBuffer(chunk));
        body += chunk.toString("utf8");
        assert.ok(Buffer.byteLength(body) <= 1024 * 1024);
      }
      const packet = rpcPacket.parse(JSON.parse(body));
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
      );
      ledger.push(packet);
      upstreamMethods.push(packet.method);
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
      response.end("Local witness RPC failed");
    }
  });
  let anvil: ReturnType<typeof start> | undefined;
  let worker: ReturnType<typeof start> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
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
    const safe = await deployed(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address singleton)"]),
        bytecode: `0x${proxyArtifact.bytecode.slice(2)}`,
        args: [singleton],
      }),
    );
    const setup = await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({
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
    });
    assert.equal(setup.status, "success");
    const singletonCode = await client.getCode({ address: singleton });
    const proxyCode = await client.getCode({ address: safe });
    assert.ok(singletonCode && proxyCode);
    assert.equal(
      keccak256(singletonCode),
      keccak256(`0x${safeArtifact.deployedBytecode.slice(2)}`),
    );
    assert.equal(keccak256(proxyCode), keccak256(`0x${proxyArtifact.deployedBytecode.slice(2)}`));
    const tokenArtifact = artifactSchema.parse(
      JSON.parse(
        await readFile(
          resolve("contracts/out/GuidedTransferToken.sol/GuidedTransferToken.json"),
          "utf8",
        ),
      ),
    );
    const tokenBytecode: Hex = `0x${tokenArtifact.bytecode.object.slice(2)}`;
    const token = await deployed(
      await wallet.deployContract({
        abi: tokenConstructor,
        bytecode: tokenBytecode,
        args: [safe, 1_000_000n, false],
      }),
    );
    const malformed = await deployed(
      await wallet.deployContract({
        abi: tokenConstructor,
        bytecode: tokenBytecode,
        args: [safe, 1_000_000n, true],
      }),
    );
    const runtime = await client.getCode({ address: token });
    assert.ok(runtime);
    async function implementationFixture(name: string) {
      return artifactSchema.parse(
        JSON.parse(
          await readFile(
            resolve(`contracts/out/ImplementationAbiFixtures.sol/${name}.json`),
            "utf8",
          ),
        ),
      );
    }
    const logicArtifact = await implementationFixture("ImplementationAbiLogic");
    const implementation = await deployed(
      await wallet.deployContract({
        abi: [],
        bytecode: `0x${logicArtifact.bytecode.object.slice(2)}`,
      }),
    );
    const delegateArtifact = await implementationFixture("ImplementationAbiProxy");
    const delegate = await deployed(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address implementation)"]),
        bytecode: `0x${delegateArtifact.bytecode.object.slice(2)}`,
        args: [implementation],
      }),
    );
    const callerArtifact = await implementationFixture("ImplementationAbiCallerProxy");
    const caller = await deployed(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address implementation,address admin)"]),
        bytecode: `0x${callerArtifact.bytecode.object.slice(2)}`,
        args: [implementation, account.address],
      }),
    );
    const fakeArtifact = await implementationFixture("ImplementationAbiSlotOnly");
    const fake = await deployed(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address implementation)"]),
        bytecode: `0x${fakeArtifact.bytecode.object.slice(2)}`,
        args: [implementation],
      }),
    );
    const cloneLogicArtifact = artifactSchema.parse(
      JSON.parse(
        await readFile(resolve("contracts/out/CloneAbiFixtures.sol/CloneAbiLogic.json"), "utf8"),
      ),
    );
    const cloneImplementation = await deployed(
      await wallet.deployContract({
        abi: [],
        bytecode: `0x${cloneLogicArtifact.bytecode.object.slice(2)}`,
      }),
    );
    const cloneCreationCode: Hex = `0x3d602d80600a3d3981f3${ERC1167_RUNTIME_PREFIX.slice(2)}${cloneImplementation.slice(2)}${ERC1167_RUNTIME_SUFFIX}`;
    const clone = await deployed(await wallet.sendTransaction({ data: cloneCreationCode }));
    const expectedCloneRuntime: Hex = `${ERC1167_RUNTIME_PREFIX}${cloneImplementation.slice(2).toLowerCase()}${ERC1167_RUNTIME_SUFFIX}`;
    const cloneRuntime = await client.getCode({ address: clone });
    assert.equal(cloneRuntime, expectedCloneRuntime);
    assert.equal(
      await client.readContract({ address: clone, abi: cloneAbi, functionName: "stored" }),
      0n,
    );
    assert.equal(
      await client
        .simulateContract({
          account,
          address: clone,
          abi: cloneAbi,
          functionName: "setAndReturn",
          args: [41n],
        })
        .then(({ result }) => result),
      42n,
    );
    const cloneWrite = await client.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        address: clone,
        abi: cloneAbi,
        functionName: "setAndReturn",
        args: [41n],
      }),
    });
    assert.equal(cloneWrite.status, "success");
    assert.equal(
      await client.readContract({ address: clone, abi: cloneAbi, functionName: "stored" }),
      41n,
    );
    assert.equal(
      await client.readContract({
        address: cloneImplementation,
        abi: cloneAbi,
        functionName: "stored",
      }),
      0n,
    );
    const echoValue = "0x1234abcdef";
    assert.equal(
      await client.readContract({
        address: clone,
        abi: cloneAbi,
        functionName: "echo",
        args: [echoValue],
      }),
      echoValue,
    );
    async function failureData(address: Address) {
      try {
        await client.readContract({
          address,
          abi: cloneAbi,
          functionName: "fail",
          args: [73n],
        });
      } catch (error) {
        return rawRevertData(error);
      }
      throw new Error("Clone failure fixture unexpectedly returned");
    }
    const expectedFailure = encodeErrorResult({
      abi: cloneAbi,
      errorName: "CloneFailure",
      args: [73n],
    });
    assert.equal(await failureData(cloneImplementation), expectedFailure);
    assert.equal(await failureData(clone), expectedFailure);
    const implementationFixtures = await Promise.all(
      [
        { address: implementation, abi: logicArtifact.abi },
        { address: cloneImplementation, abi: cloneLogicArtifact.abi },
        { address: delegate, abi: delegateArtifact.abi },
        { address: caller, abi: callerArtifact.abi },
        { address: fake, abi: fakeArtifact.abi },
      ].map(async (fixture) => {
        const code = await client.getCode({ address: fixture.address });
        assert.ok(code);
        return { ...fixture, code };
      }),
    );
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
    const sources = Object.fromEntries(
      [
        [token, runtime],
        [malformed, "0xabc"],
        [safe, "0x6000"],
      ].map(([address, code]) => {
        assert.ok(address);
        return [
          address.toLowerCase(),
          {
            chainId: "31337",
            address,
            matchId: "1",
            runtimeMatch: "match",
            runtimeBytecode: { onchainBytecode: code },
            abi: tokenArtifact.abi,
          },
        ];
      }),
    );
    for (const fixture of implementationFixtures)
      sources[fixture.address.toLowerCase()] = {
        chainId: "31337",
        address: fixture.address,
        matchId: "2",
        runtimeMatch: "exact_match",
        runtimeBytecode: { onchainBytecode: fixture.code },
        abi: fixture.abi,
      };
    for (const [key, value] of Object.entries(sources)) sourcePackets.set(key, value);
    await writeFile(
      join(directory, "entry.ts"),
      `import { createApp } from ${JSON.stringify(resolve("apps/service/src/index.ts"))};\nexport default createApp({ functionSignaturesFetch: async (input, init) => { const url = new URL(String(input)); if (url.origin !== "https://www.4byte.directory" || url.pathname !== "/api/v1/signatures/" || url.searchParams.size !== 1 || !/^0x[0-9a-f]{8}$/.test(url.searchParams.get("hex_signature") ?? "") || init?.redirect !== "manual") throw new Error("Unexpected directory request"); return Response.json({ count: 0, next: null, results: [] }); }, contractAbiFetch: async (input, init) => { const url = new URL(String(input)); if (url.origin !== "https://sourcify.dev" || url.searchParams.get("fields") !== "abi,runtimeBytecode.onchainBytecode" || init?.method !== "GET" || init?.redirect !== "manual") throw new Error("Unexpected source request"); const local = new URL(${JSON.stringify(`http://127.0.0.1:${proxyAddress.port}`)}); local.pathname = "/source" + url.pathname; local.search = url.search; return fetch(local, init); } });\n`,
    );
    await writeFile(
      join(directory, "wrangler.json"),
      JSON.stringify({
        name: "safu-contract-abi-local-smoke",
        main: join(directory, "entry.ts"),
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
    const launchWorker = () =>
      start(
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
    worker = launchWorker();
    const runningWorker = worker;
    await eventually(async () => {
      runningWorker.healthy();
      assert.equal((await fetch(`${origin}/api/health`)).status, 200);
    }, Date.now() + 30_000);
    const targetUrl = (address: Address) =>
      `${origin}/api/contract-abi?chainId=31337&address=${address}`;
    const response = await fetch(targetUrl(token));
    assert.equal(response.status, 200);
    const evidence = contractAbiEvidenceSchema.parse(await response.json());
    assert.equal(evidence.runtimeCodeHash, keccak256(runtime));
    assert.equal(evidence.complete, true);
    assert.deepEqual(
      ledger.map((packet) => packet.method),
      ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getBlockByNumber"],
    );
    assert.deepEqual(ledger[2]?.params, [
      token,
      { blockHash: evidence.blockHash, requireCanonical: true },
    ]);
    const positiveRpc = ledger.splice(0);
    const malformedResponse = await fetch(targetUrl(malformed));
    assert.equal(malformedResponse.status, 502);
    assert.equal(ledger.length, 0);
    await delay(1100);
    const wrongRuntime = await fetch(targetUrl(safe));
    assert.equal(wrongRuntime.status, 409);
    assert.deepEqual(
      ledger.map((packet) => packet.method),
      ["eth_chainId", "eth_getBlockByNumber", "eth_getCode"],
    );
    const mismatchRpc = ledger.splice(0);
    const stateResponse = await fetch(`${origin}/api/safe?chainId=31337&address=${safe}`);
    assert.equal(stateResponse.status, 200);
    const state = safeStateSchema.parse(await stateResponse.json());
    assert.equal(state.version, "1.5.0");
    assert.equal(state.threshold, 2);
    assert.equal(state.nonce, "0");
    assert.deepEqual(state.owners.slice().sort(), owners.map((owner) => owner.address).sort());
    const normalRpc = ledger.splice(0);
    await delay(1100);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ acceptDownloads: true });
    const reportDirectory = reportPath ? dirname(reportPath) : directory;
    const browserReport = await runContractAbiWorkerBrowser(page, {
      expectedEvidence: evidence,
      origin,
      safe,
      token,
      chainId: 31337,
      reportDirectory,
    });
    assert.equal(browserReport.runtimeCodeHash, keccak256(runtime));
    assert.equal(browserReport.abiDigest, evidence.abiDigest);
    const browserCode = ledger.filter((packet) => packet.method === "eth_getCode");
    assert.equal(browserCode.length, 1);
    assert.deepEqual(browserCode[0]?.params, [
      token,
      { blockHash: browserReport.blockHash, requireCanonical: true },
    ]);
    const browserRpc = ledger.splice(0);
    await delay(1100);
    const metadataAbi = parseAbi([
      "function decimals() view returns(uint8)",
      "function symbol() view returns(string)",
    ]);
    const initialMetadata = {
      decimals: await client.readContract({
        address: token,
        abi: metadataAbi,
        functionName: "decimals",
      }),
      symbol: await client.readContract({
        address: token,
        abi: metadataAbi,
        functionName: "symbol",
      }),
    };
    assert.deepEqual(initialMetadata, { decimals: 6, symbol: "LOCAL" });
    const guidedPage = await browser.newPage({ acceptDownloads: true });
    const guided = await runGuidedContractWorkerBrowser(guidedPage, {
      expectedEvidence: evidence,
      origin,
      safe,
      token,
      chainId: 31337,
      reportDirectory,
      payer: account.address,
      rpcCalls: () => ledger,
      approvals: async (proposal) => {
        const contractHash = await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
        });
        assert.equal(contractHash, proposal.safeTxHash);
        return Promise.all(
          owners.slice(0, 2).map(async (owner) => ({
            owner: owner.address,
            signature: await owner.signTypedData(safeTypedData(proposal)),
          })),
        );
      },
      submit: (transaction) =>
        wallet.sendTransaction({ to: safe, value: 0n, type: "legacy", ...transaction }),
    });
    const execution = await client.waitForTransactionReceipt({ hash: guided.transactionHash });
    assertSafeExecutionReceipt(guided.proposal, "1.5.0", execution);
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    const decimals = await client.readContract({
      address: token,
      abi: metadataAbi,
      functionName: "decimals",
    });
    const symbol = await client.readContract({
      address: token,
      abi: metadataAbi,
      functionName: "symbol",
    });
    assert.equal(decimals, 8);
    assert.equal(symbol, "NEXT");
    const guidedRpc = ledger.splice(0);
    // A new real Worker isolate preserves every admission limit for the added phase.
    await stop(worker.child);
    worker = undefined;
    worker = launchWorker();
    const implementationWorker = worker;
    await eventually(async () => {
      implementationWorker.healthy();
      assert.equal((await fetch(`${origin}/api/health`)).status, 200);
    }, Date.now() + 30_000);
    sourceRequests.splice(0);
    const answerAbi = parseAbi(["function answer(uint256 value) view returns(uint256)"]);
    const answerData = encodeFunctionData({ abi: answerAbi, functionName: "answer", args: [7n] });
    const cloneData = encodeFunctionData({
      abi: cloneAbi,
      functionName: "setAndReturn",
      args: [7n],
    });
    const nonadmin = owners[0];
    assert.ok(nonadmin);
    const nonadminAddress = nonadmin.address;
    async function observeImplementation(target: Address) {
      await delay(1100);
      const sourceStart = sourceRequests.length;
      const upstreamStart = upstreamMethods.length;
      const result = await fetch(`${targetUrl(target)}&mode=implementation`);
      assert.equal(result.status, 200);
      const observed = implementationAbiEvidenceSchema.parse(await result.json());
      if (observed.schemaVersion !== "safu.implementation-abi.v1")
        throw new Error("Expected storage-slot implementation evidence");
      assert.equal(observed.target, target);
      assert.equal(observed.implementation, implementation);
      assert.equal(observed.dispatch, "unverified");
      const block = await client.getBlock({ blockNumber: BigInt(observed.blockNumber) });
      assert.equal(observed.blockHash, block.hash);
      const blockContext = { blockHash: observed.blockHash, requireCanonical: true };
      const targetCode = await client.request({
        method: "eth_getCode",
        params: [target, blockContext],
      });
      const implementationCode = await client.request({
        method: "eth_getCode",
        params: [implementation, blockContext],
      });
      const slotWord = await client.request({
        method: "eth_getStorageAt",
        params: [target, EIP1967_IMPLEMENTATION_SLOT, blockContext],
      });
      assert.equal(observed.targetRuntimeCodeHash, keccak256(targetCode));
      assert.equal(observed.implementationAbi.runtimeCodeHash, keccak256(implementationCode));
      assert.equal(observed.slotWord, slotWord);
      assert.equal(
        observed.slotWord,
        `0x${implementation.slice(2).toLowerCase().padStart(64, "0")}`,
      );
      assert.equal(observed.implementationAbi.address, implementation);
      assert.equal(observed.implementationAbi.blockHash, observed.blockHash);
      assert.equal(observed.implementationAbi.blockNumber, observed.blockNumber);
      const rpc = ledger.splice(0);
      assert.deepEqual(
        rpc.map((packet) => packet.method),
        [
          "eth_chainId",
          "eth_getBlockByNumber",
          "eth_getCode",
          "eth_getStorageAt",
          "eth_getCode",
          "eth_getBlockByNumber",
        ],
      );
      assert.deepEqual(rpc[2]?.params, [target, blockContext]);
      assert.deepEqual(rpc[3]?.params, [target, EIP1967_IMPLEMENTATION_SLOT, blockContext]);
      assert.deepEqual(rpc[4]?.params, [implementation, blockContext]);
      assert.deepEqual(rpc[5]?.params, [`0x${BigInt(observed.blockNumber).toString(16)}`, false]);
      assert.deepEqual(sourceRequests.slice(sourceStart), [implementation.toLowerCase()]);
      const upstream = upstreamMethods.slice(upstreamStart);
      assert.deepEqual(upstream, [
        "eth_chainId",
        "eth_getBlockByNumber",
        "eth_getCode",
        "eth_getStorageAt",
        "eth_getCode",
        "sourceGET",
        "eth_getBlockByNumber",
      ]);
      const decoded = decodeImplementationAbiCandidates(
        { chainId: 31337, address: target, data: answerData },
        observed,
      );
      assert.equal(decoded.evidence.target, target);
      assert.equal(decoded.decoded.address, implementation);
      assert.deepEqual(decoded.decoded.candidates, [
        {
          signature: "answer(uint256)",
          arguments: [{ name: "value", type: "uint256", value: "7" }],
        },
      ]);
      const call = async (from: Address) =>
        BigInt(
          await client.request({
            method: "eth_call",
            params: [{ from, to: target, data: answerData }, blockContext],
          }),
        );
      const implementationResult = BigInt(
        await client.request({
          method: "eth_call",
          params: [{ from: nonadminAddress, to: implementation, data: answerData }, blockContext],
        }),
      );
      assert.equal(implementationResult, 107n);
      const adminResult = await call(account.address);
      const nonadminResult = await call(nonadminAddress);
      assert.equal(adminResult, target === caller ? 9007n : target === fake ? 2007n : 107n);
      assert.equal(nonadminResult, target === fake ? 2007n : 107n);
      return {
        evidence: observed,
        decoded: decoded.decoded,
        rpc,
        sourceGets: sourceRequests.length - sourceStart,
        upstream,
        implementationResult: implementationResult.toString(),
        adminResult: adminResult.toString(),
        nonadminResult: nonadminResult.toString(),
      };
    }
    const implementationReports = [
      await observeImplementation(delegate),
      await observeImplementation(caller),
      await observeImplementation(fake),
    ];
    async function observeClone() {
      await delay(1100);
      const sourceStart = sourceRequests.length;
      const upstreamStart = upstreamMethods.length;
      const result = await fetch(`${targetUrl(clone)}&mode=implementation`);
      assert.equal(result.status, 200);
      const observed = implementationAbiEvidenceSchema.parse(await result.json());
      if (observed.schemaVersion !== "safu.erc1167-implementation-abi.v1")
        throw new Error("Expected canonical ERC-1167 implementation evidence");
      assert.equal(observed.target, clone);
      assert.equal(observed.implementation, cloneImplementation);
      assert.equal(observed.targetRuntimeCode, expectedCloneRuntime);
      assert.equal(observed.targetRuntimeCodeHash, keccak256(expectedCloneRuntime));
      assert.equal(observed.dispatch, "erc1167-canonical");
      const block = await client.getBlock({ blockNumber: BigInt(observed.blockNumber) });
      assert.equal(observed.blockHash, block.hash);
      const blockContext = { blockHash: observed.blockHash, requireCanonical: true };
      const implementationCode = await client.request({
        method: "eth_getCode",
        params: [cloneImplementation, blockContext],
      });
      assert.equal(observed.implementationAbi.runtimeCodeHash, keccak256(implementationCode));
      assert.equal(observed.implementationAbi.address, cloneImplementation);
      assert.equal(observed.implementationAbi.blockHash, observed.blockHash);
      assert.equal(observed.implementationAbi.blockNumber, observed.blockNumber);
      const rpc = ledger.splice(0);
      assert.deepEqual(
        rpc.map((packet) => packet.method),
        [
          "eth_chainId",
          "eth_getBlockByNumber",
          "eth_getCode",
          "eth_getCode",
          "eth_getBlockByNumber",
        ],
      );
      assert.deepEqual(rpc[2]?.params, [clone, blockContext]);
      assert.deepEqual(rpc[3]?.params, [cloneImplementation, blockContext]);
      assert.deepEqual(rpc[4]?.params, [`0x${BigInt(observed.blockNumber).toString(16)}`, false]);
      assert.equal(
        rpc.some((packet) => packet.method === "eth_getStorageAt"),
        false,
      );
      assert.deepEqual(sourceRequests.slice(sourceStart), [cloneImplementation.toLowerCase()]);
      const upstream = upstreamMethods.slice(upstreamStart);
      assert.deepEqual(upstream, [
        "eth_chainId",
        "eth_getBlockByNumber",
        "eth_getCode",
        "eth_getCode",
        "sourceGET",
        "eth_getBlockByNumber",
      ]);
      const decoded = decodeImplementationAbiCandidates(
        { chainId: 31337, address: clone, data: cloneData },
        observed,
      );
      assert.equal(decoded.evidence.target, clone);
      assert.equal(decoded.decoded.address, cloneImplementation);
      assert.deepEqual(decoded.decoded.candidates, [
        {
          signature: "setAndReturn(uint256)",
          arguments: [{ name: "value", type: "uint256", value: "7" }],
        },
      ]);
      const returnValue = await client.call({
        account: nonadminAddress,
        to: clone,
        data: cloneData,
        blockNumber: BigInt(observed.blockNumber),
      });
      assert.equal(BigInt(returnValue.data ?? "0x"), 8n);
      return {
        evidence: observed,
        decoded: decoded.decoded,
        rpc,
        sourceGets: sourceRequests.length - sourceStart,
        upstream,
        returnValue: (returnValue.data ?? "0x").toString(),
      };
    }
    const cloneReport = await observeClone();
    await page.close();
    await guidedPage.close();
    // Measure the new UI action in its own isolate without changing rate policies.
    await stop(worker.child);
    worker = undefined;
    worker = launchWorker();
    const browserImplementationWorker = worker;
    await eventually(async () => {
      browserImplementationWorker.healthy();
      assert.equal((await fetch(`${origin}/api/health`)).status, 200);
    }, Date.now() + 30_000);
    const implementationContext = await browser.newContext({
      acceptDownloads: true,
      viewport: { width: 390, height: 844 },
    });
    const implementationWalletCalls: unknown[] = [];
    const implementationErrors: string[] = [];
    const implementationExternal: string[] = [];
    const implementationBrowserRequests: { url: string; method: string; body: string | null }[] =
      [];
    const implementationUrl = `${targetUrl(clone)}&mode=implementation`;
    let capturedCount = 0;
    let captureComplete: ((value: { status: number; body: Buffer }) => void) | undefined;
    let captureFailed: ((failure: unknown) => void) | undefined;
    const capturedResponse = new Promise<{ status: number; body: Buffer }>((complete, fail) => {
      captureComplete = complete;
      captureFailed = fail;
    });
    await implementationContext.exposeFunction(
      "unexpectedImplementationWallet",
      (request: unknown) => {
        implementationWalletCalls.push(request);
        throw new Error("The implementation lookup must not request a wallet");
      },
    );
    await implementationContext.addInitScript(() => {
      Reflect.set(window, "ethereum", {
        on() {},
        removeListener() {},
        request(input: unknown) {
          const bridge: unknown = Reflect.get(window, "unexpectedImplementationWallet");
          if (typeof bridge !== "function") throw new Error("Missing wallet ledger");
          return bridge(input);
        },
      });
    });
    await implementationContext.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== origin) {
        implementationExternal.push(route.request().url());
        return route.abort();
      }
      if (route.request().url() === implementationUrl) {
        try {
          // Read the real Worker response once, before delivering it unchanged.
          // Chromium's lazy CDP body lookup is not reliable on Linux.
          assert.equal(++capturedCount, 1);
          const upstreamResponse = await route.fetch({
            maxRedirects: 0,
            maxRetries: 0,
            timeout: 15_000,
          });
          const body = await upstreamResponse.body();
          assert.ok(body.byteLength <= 1_048_576);
          await route.fulfill({ response: upstreamResponse, body });
          assert.ok(captureComplete);
          captureComplete({ status: upstreamResponse.status(), body });
        } catch (failure) {
          captureFailed?.(failure);
          await route.abort();
        }
        return;
      }
      return route.continue();
    });
    const implementationPage = await implementationContext.newPage();
    implementationPage.on("pageerror", (error) => implementationErrors.push(error.message));
    implementationPage.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/contract-abi")
        implementationBrowserRequests.push({
          url: request.url(),
          method: request.method(),
          body: request.postData(),
        });
    });
    const currentNonce = await client.readContract({
      address: safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    const implementationProposal = createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to: clone,
        data: cloneData,
        value: "19",
        operation: 0,
        safeTxGas: "17",
        baseGas: "23",
        gasPrice: "29",
        gasToken: zeroAddress,
        refundReceiver: account.address,
        nonce: currentNonce.toString(),
      },
    });
    assert.equal(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [...safeTransactionArgs(implementationProposal.transaction), currentNonce],
      }),
      implementationProposal.safeTxHash,
    );
    await implementationPage.goto(origin);
    await implementationPage.getByTestId("open-transaction-home").click();
    await implementationPage.getByTestId("proposal-file").setInputFiles({
      name: "proxy-call.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(implementationProposal)),
    });
    const rpcStart = ledger.length;
    const sourceStart = sourceRequests.length;
    const upstreamStart = upstreamMethods.length;
    await implementationPage.getByTestId("import-proposal").click();
    await implementationPage.getByTestId("transaction-review").waitFor();
    await implementationPage.waitForLoadState("networkidle");
    const captured = await capturedResponse;
    const displayedImplementation = implementationPage.getByTestId("implementation-abi-result");
    await displayedImplementation.waitFor();
    assert.deepEqual(
      implementationBrowserRequests,
      [
        {
          url: targetUrl(clone),
          method: "GET",
          body: null,
        },
        {
          url: implementationUrl,
          method: "GET",
          body: null,
        },
      ],
      "Root CALL automatically tries its signed target and then implementation evidence once",
    );
    assert.deepEqual(sourceRequests.slice(sourceStart), [
      clone.toLowerCase(),
      cloneImplementation.toLowerCase(),
    ]);
    async function exactImplementationFields() {
      await revealExactTransactionFields(implementationPage);
      assert.equal(Object.keys(implementationProposal.transaction).length, 10);
      await Promise.all(
        Object.entries(implementationProposal.transaction).map(async ([field, value]) => {
          const node = implementationPage.getByTestId(`review-${field}`);
          assert.equal(
            field === "data" ? await node.inputValue() : (await node.textContent())?.trim(),
            field === "operation" ? "0 · CALL" : value,
          );
        }),
      );
      assert.equal(
        (await implementationPage.getByTestId("proposal-hash").textContent())?.trim(),
        implementationProposal.safeTxHash,
      );
    }
    await exactImplementationFields();
    assert.equal(captured.status, 200);
    assert.equal(capturedCount, 1);
    const observedBrowserEvidence = implementationAbiEvidenceSchema.parse(
      JSON.parse(captured.body.toString("utf8")),
    );
    if (observedBrowserEvidence.schemaVersion !== "safu.erc1167-implementation-abi.v1")
      throw new Error("Expected canonical ERC-1167 implementation evidence");
    assert.match(
      await implementationPage.getByTestId("implementation-dispatch").innerText(),
      /Canonical ERC-1167 runtime/,
    );
    assert.notEqual(clone, cloneImplementation);
    assert.equal(
      await displayedImplementation
        .getByTestId("implementation-abi-candidate")
        .locator(":scope > summary")
        .count(),
      0,
    );
    assert.match(
      await displayedImplementation.getByTestId("implementation-abi-candidate").innerText(),
      /setAndReturn\(uint256\)/,
    );
    assert.equal((await displayedImplementation.locator("pre").innerText()).trim(), "7");
    const provenance = displayedImplementation.getByTestId("implementation-abi-source");
    await provenance.locator("summary").click();
    await Promise.all(
      [
        { label: "Chain", value: String(observedBrowserEvidence.chainId) },
        { label: "Signed target", value: clone },
        { label: "Recorded implementation", value: cloneImplementation },
        { label: "Block number", value: observedBrowserEvidence.blockNumber },
        { label: "Block hash", value: observedBrowserEvidence.blockHash },
        { label: "Target runtime hash", value: observedBrowserEvidence.targetRuntimeCodeHash },
        {
          label: "Implementation runtime hash",
          value: observedBrowserEvidence.implementationAbi.runtimeCodeHash,
        },
        { label: "Association", value: "Canonical ERC-1167 runtime" },
        { label: "Target runtime", value: observedBrowserEvidence.targetRuntimeCode },
        { label: "ABI digest", value: observedBrowserEvidence.implementationAbi.abiDigest },
      ].map(async ({ label, value }) => {
        const row = provenance.getByText(label, { exact: true }).locator("..");
        assert.equal((await row.locator("dd code").textContent())?.trim(), value);
      }),
    );
    assert.equal(
      await implementationPage.evaluate(() => document.documentElement.scrollWidth > innerWidth),
      false,
    );
    await exactImplementationFields();
    const downloadEvent = implementationPage.waitForEvent("download");
    await revealExactTransactionFields(implementationPage);
    await implementationPage.getByTestId("export-proposal").click();
    const downloadPath = await (await downloadEvent).path();
    assert.ok(downloadPath);
    assert.deepEqual(JSON.parse(await readFile(downloadPath, "utf8")), implementationProposal);
    await implementationPage.waitForLoadState("networkidle");
    const implementationBrowserWindow = ledger.slice(rpcStart);
    const implementationBrowserRpc = implementationBrowserWindow.slice(-5);
    assert.deepEqual(
      implementationBrowserRpc.map((packet) => packet.method),
      ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_getCode", "eth_getBlockByNumber"],
    );
    assert.deepEqual(sourceRequests.slice(sourceStart), [
      clone.toLowerCase(),
      cloneImplementation.toLowerCase(),
    ]);
    assert.equal(
      implementationBrowserWindow.some((packet) => packet.method === "eth_getStorageAt"),
      false,
    );
    assert.deepEqual(upstreamMethods.slice(upstreamStart).slice(-7), [
      "sourceGET",
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_getCode",
      "sourceGET",
      "eth_getBlockByNumber",
    ]);
    assert.equal(implementationBrowserRequests.length, 2);
    const browserRequest = implementationBrowserRequests[1];
    assert.ok(browserRequest);
    assert.equal(browserRequest.method, "GET");
    assert.equal(browserRequest.body, null);
    assert.equal(browserRequest.url, `${targetUrl(clone)}&mode=implementation`);
    const inspectedBrowserBlock = await client.getBlock({
      blockNumber: BigInt(observedBrowserEvidence.blockNumber),
    });
    assert.equal(observedBrowserEvidence.blockHash, inspectedBrowserBlock.hash);
    assert.equal(observedBrowserEvidence.target, clone);
    assert.equal(observedBrowserEvidence.implementation, cloneImplementation);
    const earlierObservation = cloneReport.evidence;
    assert.equal(observedBrowserEvidence.blockHash, earlierObservation.blockHash);
    assert.equal(
      observedBrowserEvidence.targetRuntimeCodeHash,
      earlierObservation.targetRuntimeCodeHash,
    );
    assert.equal(observedBrowserEvidence.targetRuntimeCode, earlierObservation.targetRuntimeCode);
    assert.equal(
      observedBrowserEvidence.implementationAbi.runtimeCodeHash,
      earlierObservation.implementationAbi.runtimeCodeHash,
    );
    assert.equal(
      observedBrowserEvidence.implementationAbi.abiDigest,
      earlierObservation.implementationAbi.abiDigest,
    );
    const browserBlockContext = {
      blockHash: observedBrowserEvidence.blockHash,
      requireCanonical: true,
    };
    assert.deepEqual(implementationBrowserRpc[2]?.params, [clone, browserBlockContext]);
    assert.deepEqual(implementationBrowserRpc[3]?.params, [
      cloneImplementation,
      browserBlockContext,
    ]);
    assert.deepEqual(implementationWalletCalls, []);
    assert.deepEqual(implementationErrors, []);
    assert.deepEqual(implementationExternal, []);
    await implementationPage.screenshot({
      path: join(reportDirectory, "implementation-worker-browser.png"),
    });
    const implementationBrowser = {
      proposal: implementationProposal,
      evidence: observedBrowserEvidence,
      rpc: implementationBrowserRpc,
      sourceGets: sourceRequests.length - sourceStart,
      responseCapture: {
        count: capturedCount,
        status: captured.status,
        bytes: captured.body.length,
      },
      requests: implementationBrowserRequests,
      signedFieldsHashAndDownloadUnchanged: true,
      walletCalls: implementationWalletCalls.length,
      errors: implementationErrors,
      external: implementationExternal,
    };
    await implementationContext.close();
    const report = {
      qualification:
        "Owned local Anvil, actual local Wrangler Worker/default RPC and browser. Sourcify and the empty fallback signature-directory response are synthetic; default Worker RPC, browser and local chain remain real. No public source entitlement, verification, deployment or network compatibility claim.",
      evidence,
      positiveRpc,
      malformedRuntimeStatus: malformedResponse.status,
      mismatchRuntimeStatus: wrongRuntime.status,
      mismatchRpc,
      normalState: state,
      normalRpc,
      browserReport,
      browserRpc,
      implementation: implementationReports,
      clone: cloneReport,
      implementationBrowser,
      guided: {
        ...guided,
        initialMetadata,
        rpc: guidedRpc,
        receiptGasUsed: execution.gasUsed.toString(),
        nonce: "1",
        decimals,
        symbol,
      },
    };
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    }
    console.log(
      JSON.stringify({ status: "passed", positiveRpcRequests: positiveRpc.length, ...report }),
    );
  } finally {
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
