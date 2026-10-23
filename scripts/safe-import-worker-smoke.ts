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
import {
  assertSafeExecutionReceipt,
  createProposal,
  safeAbi,
  safeTransactionArgs,
  safeTypedData,
} from "@safu/core";
import { z } from "zod";
import { runSafeImportWorkerBrowser } from "../apps/app/test/safe-import-worker.browser.js";

// Actual Worker/default RPC/Anvil and official Safe. ONLY Safe-source fetch is injected.
const mnemonic = "test test test test test test test test test test test junk";
const payer = mnemonicToAccount(mnemonic);
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(mnemonic, { addressIndex }));
const packetSchema = z.object({ method: z.string(), params: z.array(z.unknown()).optional() });
const officialSchema = z.object({
  bytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
  deployedBytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
});
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
function object(value: unknown): value is Record<string, unknown> {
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
  let output = "",
    failure: Error | undefined;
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
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  const pid = child.pid;
  const signal = (kind: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(kind);
      else process.kill(-pid, kind);
    } catch (error) {
      if (!object(error) || error.code !== "ESRCH") throw error;
    }
  };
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
      throw new Error("Local import snapshot fixture did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}
async function main() {
  assert.equal(process.versions.node, "26.12.1");
  const reportPath = process.env.SAFU_SAFE_IMPORT_REPORT;
  const historyProfile = process.env.SAFU_SAFE_IMPORT_POST_EXECUTION_HISTORY;
  assert.ok(historyProfile === undefined || historyProfile === "1");
  const postExecutionHistory = historyProfile === "1";
  let phaseCount = 0;
  let previousPhase: string | undefined;
  const phase = (stage: string) => {
    if (!postExecutionHistory) return;
    assert.ok(++phaseCount <= 64, "Finite journey phase diagnostics");
    console.log(
      JSON.stringify({
        profile: "post-execution-history",
        phase: stage,
        previousPhase,
        sourceCalls: sourceLedger.length,
        workerRpcCalls: rpcLedger.length,
      }),
    );
    previousPhase = stage;
  };
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_SAFE_IMPORT_REPORT must be absolute and outside the repository");
  const directory = await mkdtemp(join(tmpdir(), "safu-safe-import-"));
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const origin = `http://127.0.0.1:${await freePort()}`;
  const rpcLedger: z.infer<typeof packetSchema>[] = [];
  const sourceLedger: { url: string; available: boolean }[] = [];
  let sourceAvailable = true;
  let sources: Record<string, unknown> = {};
  const bridge = createServer(async (request, response) => {
    try {
      if (request.method === "GET") {
        const source = new URL(request.url ?? "", "http://127.0.0.1").searchParams.get("url");
        assert.ok(source);
        const parsed = new URL(source);
        assert.equal(parsed.origin, "https://api.safe.global");
        if (parsed.pathname === sources.detailPath) {
          assert.equal(
            sourceAvailable,
            false,
            "Only explicit retained Review reads detail after source removal",
          );
          assert.equal(parsed.search, "");
          assert.equal(
            sourceLedger.filter((call) => new URL(call.url).pathname === sources.detailPath).length,
            0,
          );
          sourceLedger.push({ url: source, available: false });
          response.writeHead(503, { "Content-Type": "application/json" });
          response.end(JSON.stringify({ unavailable: true }));
          return;
        }
        assert.equal(parsed.pathname, sources.path);
        assert.equal(parsed.searchParams.get("trusted"), "true");
        assert.equal(parsed.searchParams.get("limit"), "2");
        assert.equal(parsed.searchParams.get("offset"), "0");
        const kind = parsed.searchParams.get("executed") === "true" ? "history" : "pending";
        assert.equal(
          parsed.searchParams.get("ordering"),
          kind === "history" ? "-nonce,-created" : "nonce,created",
        );
        sourceLedger.push({ url: source, available: sourceAvailable });
        response.writeHead(sourceAvailable ? 200 : 503, { "Content-Type": "application/json" });
        response.end(JSON.stringify(sourceAvailable ? sources[kind] : { unavailable: true }));
        return;
      }
      assert.equal(request.method, "POST");
      let body = "";
      for await (const chunk of request) {
        assert.ok(Buffer.isBuffer(chunk));
        body += chunk.toString("utf8");
        assert.ok(Buffer.byteLength(body) <= 1024 * 1024);
      }
      const packet = packetSchema.parse(JSON.parse(body));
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
          "alchemy_getTokenBalances",
        ].includes(packet.method),
      );
      rpcLedger.push(packet);
      const upstream = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(5000),
      });
      const text = await upstream.text();
      assert.ok(Buffer.byteLength(text) <= 1024 * 1024);
      if (packet.method === "alchemy_getTokenBalances") {
        const refusal: unknown = JSON.parse(text);
        assert.ok(object(refusal) && object(refusal.error));
        assert.equal(
          refusal.error.code,
          -32601,
          "Actual Anvil refuses the unsupported Alchemy token-index method",
        );
      }
      response.writeHead(upstream.status, { "Content-Type": "application/json" });
      response.end(text);
    } catch {
      response.writeHead(502);
      response.end("Local fixture bridge failed");
    }
  });
  let anvil: ReturnType<typeof start> | undefined, worker: ReturnType<typeof start> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    phase("anvil-start");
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
      account: payer,
      transport: http(rpcUrl, { retryCount: 0 }),
    });
    await eventually(async () => {
      runningAnvil.healthy();
      assert.equal(await client.getChainId(), 31337);
    }, Date.now() + 10_000);
    phase("anvil-ready");
    const setup: { hash: Hex; gasUsed: string; label: string }[] = [];
    async function mined(hash: Hex, label: string) {
      const receipt = await client.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      setup.push({ hash, gasUsed: receipt.gasUsed.toString(), label });
      return receipt;
    }
    async function deployed(hash: Hex, label: string): Promise<Address> {
      const receipt = await mined(hash, label);
      assert.ok(receipt.contractAddress);
      return getAddress(receipt.contractAddress);
    }
    const artifact = officialSchema.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/Safe.json"), "utf8")),
    );
    const proxyArtifact = officialSchema.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/SafeProxy.json"), "utf8")),
    );
    const singleton = await deployed(
      await wallet.deployContract({ abi: [], bytecode: `0x${artifact.bytecode.slice(2)}` }),
      "official singleton",
    );
    const safe = await deployed(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address singleton)"]),
        bytecode: `0x${proxyArtifact.bytecode.slice(2)}`,
        args: [singleton],
      }),
      "official proxy",
    );
    assert.equal(
      keccak256((await client.getCode({ address: singleton })) ?? "0x"),
      keccak256(`0x${artifact.deployedBytecode.slice(2)}`),
    );
    assert.equal(
      keccak256((await client.getCode({ address: safe })) ?? "0x"),
      keccak256(`0x${proxyArtifact.deployedBytecode.slice(2)}`),
    );
    await mined(
      await wallet.sendTransaction({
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
      "2of3 setup",
    );
    await mined(await wallet.sendTransaction({ to: safe, value: 10n ** 16n }), "fund owned Safe");
    phase("safe-deployed-and-funded");
    const recipient = mnemonicToAccount(mnemonic, { addressIndex: 4 }).address;
    assert.equal(
      owners.some((owner) => owner.address === payer.address),
      false,
    );
    const proposal = createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to: recipient,
        value: "1000",
        data: "0x",
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: "0",
      },
    });
    const signatures = await Promise.all(
      owners.slice(0, 2).map(async (owner, index) => {
        if (index === 0)
          return {
            owner: owner.address,
            signature: await owner.signTypedData(safeTypedData(proposal)),
          };
        const raw = await owner.signMessage({ message: { raw: proposal.safeTxHash } });
        const v = raw.slice(-2);
        assert.ok(v === "1b" || v === "1c");
        const signature: Hex = `0x${raw.slice(2, -2)}${v === "1b" ? "1f" : "20"}`;
        return { owner: owner.address, signature };
      }),
    );
    assert.equal(
      await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "getTransactionHash",
        args: [...safeTransactionArgs(proposal.transaction), 0n],
      }),
      proposal.safeTxHash,
    );
    const first = signatures[0],
      second = signatures[1],
      owner = owners[0];
    assert.ok(first && second && owner);
    const personal = await owner.signMessage({ message: { raw: proposal.safeTxHash } });
    const competing = createProposal({
      chainId: 31337,
      safe,
      transaction: { ...proposal.transaction, value: "2000" },
    });
    const history = createProposal({
      chainId: 31337,
      safe,
      transaction: { ...proposal.transaction, nonce: "9", value: "17" },
    });
    const row = (input: typeof proposal, executed = false) => ({
      safe,
      ...input.transaction,
      safeTxHash: input.safeTxHash,
      confirmations: [],
      isExecuted: executed,
      isSuccessful: executed ? true : null,
      transactionHash: executed ? `0x${"a1".repeat(32)}` : null,
      blockNumber: executed ? 42 : null,
      submissionDate: "2026-10-16T12:00:00.000Z",
      executionDate: executed ? "2026-10-16T12:01:00.000Z" : null,
    });
    const pending = {
      ...row(proposal),
      confirmations: [
        ...signatures.map((entry, index) => ({
          ...entry,
          signatureType: index === 0 ? "EOA" : "ETH_SIGN",
        })),
        { ...second, owner: first.owner, signatureType: "ETH_SIGN" },
        { owner: first.owner, signature: personal, signatureType: "ETH_SIGN" },
        { ...second, signatureType: "EOA" },
        { owner: owners[2]?.address, signature: "0x1234", signatureType: "CONTRACT_SIGNATURE" },
      ],
    };
    sources = {
      path: `/tx-service/fixture/api/v2/safes/${safe}/multisig-transactions/`,
      detailPath: `/tx-service/fixture/api/v2/multisig-transactions/${proposal.safeTxHash}/`,
      pending: { count: 2, next: null, results: [pending, row(competing)] },
      history: { count: 1, next: null, results: [row(history, true)] },
    };
    bridge.listen(0, "127.0.0.1");
    await once(bridge, "listening");
    const address = bridge.address();
    assert.ok(address && typeof address !== "string");
    const bridgeOrigin = `http://127.0.0.1:${address.port}`;
    const entry = join(directory, "entry.ts");
    await writeFile(
      entry,
      `import { createApp } from ${JSON.stringify(resolve("apps/service/src/index.ts"))};\nexport default createApp({ discoveryChainPrefixes:{31337:"fixture"},safeImportFetch:async(input,init)=>{ const url=new URL(String(input)); if(url.origin!=="https://api.safe.global"||init?.redirect!=="manual")throw new Error("Unexpected Safe source request"); return fetch(${JSON.stringify(bridgeOrigin + "/source?url=")}+encodeURIComponent(url.toString()),{signal:init.signal,redirect:"manual"}); } });\n`,
    );
    await writeFile(
      join(directory, "wrangler.json"),
      JSON.stringify({
        name: "safu-safe-import-local-smoke",
        main: entry,
        compatibility_date: "2026-10-15",
        vars: {
          SAFU_RPC_URLS_JSON: JSON.stringify({
            "31337": {
              name: "Local Anvil",
              nativeCurrencySymbol: "ETH",
              nativeCurrencyDecimals: 18,
              rpcUrl: bridgeOrigin,
            },
          }),
        },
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
        "--ip",
        "127.0.0.1",
        "--port",
        new URL(origin).port,
        "--persist-to",
        join(directory, "state"),
      ],
      environment,
    );
    const runningWorker = worker;
    phase("worker-start");
    await eventually(async () => {
      runningWorker.healthy();
      assert.equal((await fetch(`${origin}/api/health`)).status, 200);
    }, Date.now() + 30_000);
    phase("worker-ready");
    browser = await chromium.launch({ headless: true });
    phase("browser-launched");
    const beforeRecipient = await client.getBalance({ address: recipient });
    async function verifyExecution(hash: Hex) {
      phase("owned-receipt-wait");
      const receipt = await client.waitForTransactionReceipt({ hash });
      assertSafeExecutionReceipt(proposal, "1.5.0", receipt);
      assert.equal(
        await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
        1n,
      );
      assert.equal(await client.getBalance({ address: recipient }), beforeRecipient + 1000n);
      phase("owned-receipt-and-effect-verified");
      return receipt;
    }
    let verified: ReturnType<typeof verifyExecution> | undefined;
    let verifiedHash: Hex | undefined;
    function verifiedOnce(hash: Hex) {
      if (verified) {
        assert.equal(hash, verifiedHash);
        return verified;
      }
      verifiedHash = hash;
      verified = verifyExecution(hash);
      return verified;
    }
    let executedIndexRow: ReturnType<typeof row> | undefined;
    const browserResult = await runSafeImportWorkerBrowser(browser, {
      origin,
      safe,
      proposal,
      competing,
      history,
      signatures,
      payer: payer.address,
      balanceBefore: await client.getBalance({ address: safe }),
      reportDirectory: reportPath ? dirname(reportPath) : directory,
      sourceCalls: () => sourceLedger,
      rpcCalls: () => rpcLedger,
      removeSource: () => {
        sourceAvailable = false;
        sources = { path: sources.path, detailPath: sources.detailPath };
      },
      submit: (transaction) =>
        wallet.sendTransaction({ to: safe, value: 0n, type: "legacy", ...transaction }),
      ...(postExecutionHistory ? { phase } : {}),
      ...(postExecutionHistory
        ? {
            publishMinedHistory: async (transactionHash: Hex) => {
              assert.equal(sourceAvailable, false);
              assert.equal(sourceLedger.length, 3);
              assert.equal(executedIndexRow, undefined, "Publish the mined index observation once");
              const receipt = await verifiedOnce(transactionHash);
              assert.ok(receipt.blockNumber <= BigInt(Number.MAX_SAFE_INTEGER));
              executedIndexRow = {
                ...row(proposal, true),
                transactionHash: receipt.transactionHash,
                blockNumber: Number(receipt.blockNumber),
                executionDate: null,
              };
              sources = {
                path: sources.path,
                detailPath: sources.detailPath,
                pending: { count: 0, next: null, results: [] },
                history: { count: 1, next: null, results: [executedIndexRow] },
              };
              sourceAvailable = true;
              return {
                transactionHash: receipt.transactionHash,
                blockNumber: receipt.blockNumber.toString(),
                blockHash: receipt.blockHash,
              };
            },
          }
        : {}),
    });
    phase("browser-assertions-complete");
    const receipt = await verifiedOnce(browserResult.transactionHash);
    assert.equal(
      sourceLedger.length,
      postExecutionHistory ? 5 : 3,
      "Original pending/history and exact-hash Review; opt-in adds mined History and empty Pending",
    );
    assert.equal(sourceLedger.filter((call) => !call.available).length, 1);
    assert.equal(new URL(sourceLedger[2]?.url ?? "").pathname, sources.detailPath);
    if (postExecutionHistory) {
      assert.deepEqual(
        sourceLedger.slice(3).map((call) => ({
          executed: new URL(call.url).searchParams.get("executed"),
          offset: new URL(call.url).searchParams.get("offset"),
          available: call.available,
        })),
        [
          { executed: "true", offset: "0", available: true },
          { executed: "false", offset: "0", available: true },
        ],
      );
      assert.ok(executedIndexRow);
      assert.equal(executedIndexRow.safeTxHash, proposal.safeTxHash);
      assert.equal(executedIndexRow.transactionHash, receipt.transactionHash);
    }
    const report = {
      qualification:
        "Owned local Osaka Anvil, pristine official Safe1.5 singleton/proxy, genuine mixed typed/native2of3 devEOA approvals and unrelated payer, actual workerd/default bounded RPC/browser. ONLY Safe source fetcher injected; source executed/success/transaction/block history values are synthetic unverified claims, not inclusion. Source removed before reload/open/simulation/one send; original native signature bytes retained. No public provider/transaction/deployment, physical wallet, source entitlement or edge CPU proof.",
      browser: browserResult,
      setup,
      proposal,
      competing,
      history,
      execution: {
        transactionHash: receipt.transactionHash,
        gasUsed: receipt.gasUsed.toString(),
        nonce: "1",
        recipientDelta: "1000",
      },
      source: sourceLedger,
      rpc: rpcLedger,
      ...(postExecutionHistory
        ? {
            profile: "post-execution-history",
            executedIndexRow,
            sourceLimit: 5,
            qualificationBoundary:
              "Owned index-consumer witness derived only after the actual verified Anvil receipt. Fresh History remains a source claim, not a checked receipt or upstream-index guarantee.",
          }
        : {}),
    };
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    }
    phase("report-written");
    console.log(
      JSON.stringify({
        status: "passed",
        qualification: report.qualification,
        execution: report.execution,
        sourceCalls: sourceLedger.length,
        workerRpcCalls: rpcLedger.length,
        reportPath,
      }),
    );
  } catch (error) {
    phase("campaign-failed-before-cleanup");
    if (postExecutionHistory)
      console.error(
        JSON.stringify({
          profile: "post-execution-history",
          failureKind: error instanceof Error ? error.name : typeof error,
        }),
      );
    throw error;
  } finally {
    try {
      phase("browser-closing");
      await browser?.close();
      phase("browser-closed");
    } finally {
      try {
        phase("worker-stopping");
        if (worker) await stop(worker.child);
        phase("worker-stopped");
      } finally {
        try {
          phase("anvil-stopping");
          if (anvil) await stop(anvil.child);
          phase("anvil-stopped");
        } finally {
          phase("bridge-closing");
          if (bridge.listening) {
            bridge.closeAllConnections();
            await new Promise<void>((done, reject) =>
              bridge.close((error) => (error ? reject(error) : done())),
            );
          }
          phase("bridge-closed");
          await rm(directory, { recursive: true, force: true });
          phase("temporary-directory-removed");
        }
      }
    }
  }
}
await main();
