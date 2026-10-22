import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import {
  createPublicClient,
  createTestClient,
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
  safeStateSchema,
  safeTransactionArgs,
  safeTypedData,
  encodeExecuteTransaction,
  validateAndPackSignatures,
  prepareSafeExecution,
  type SafeProposal,
} from "@safu/core";
import { createBatchProposal, type BatchAction } from "@safu/core/batch";
import { z } from "zod";
import { runNativeBatchWorkerBrowser } from "../apps/app/test/native-batch-worker.browser.js";

// Owned Anvil only. Worker, browser, RPC, signatures and transfers are real.
// anvil_setCode installs official helper runtime locally; no public deployment is claimed.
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
export function startNativeBatchProcess(
  command: string,
  args: string[],
  env = process.env,
  ipc = false,
) {
  const child = spawn(command, args, {
    env,
    stdio: ipc ? ["ignore", "pipe", "pipe", "ipc"] : ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let output = "";
  let failure: Error | undefined;
  let closed = false;
  child.once("close", () => {
    closed = true;
  });
  child.on("error", (error) => {
    failure = error;
  });
  const collect = (chunk: Buffer) => {
    output = `${output}${chunk.toString()}`.slice(-12_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  return {
    child,
    closed: () => closed,
    logs: () => output,
    healthy() {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`${command} exited: ${output}`);
    },
  };
}
function groupExists(child: ChildProcess) {
  if (child.pid === undefined) return false;
  if (process.platform === "win32") return child.exitCode === null && child.signalCode === null;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    if (record(error) && error.code === "ESRCH") return false;
    throw error;
  }
}
export async function stopNativeBatchProcess(running: ReturnType<typeof startNativeBatchProcess>) {
  const { child } = running;
  const pid = child.pid;
  function signal(kind: NodeJS.Signals) {
    try {
      if (process.platform === "win32") child.kill(kind);
      else if (pid !== undefined) process.kill(-pid, kind);
    } catch (error) {
      if (!record(error) || error.code !== "ESRCH") throw error;
    }
  }
  async function settled(deadline: number): Promise<boolean> {
    if (!groupExists(child) && running.closed()) return true;
    if (Date.now() >= deadline) return false;
    await delay(50);
    return settled(deadline);
  }
  signal("SIGTERM");
  if (!(await settled(Date.now() + 3000))) {
    signal("SIGKILL");
    assert.ok(
      await settled(Date.now() + 3000),
      "Owned native batch process group or output pipes remain open",
    );
  }
}
const workerReadySchema = z.strictObject({
  event: z.literal("DEV_SERVER_READY"),
  ip: z.literal("127.0.0.1"),
  port: z.number().int().min(1).max(65535),
});
export function nativeBatchWorkerOrigin(
  running: ReturnType<typeof startNativeBatchProcess>,
  deadline: number,
): Promise<string> {
  return new Promise((accept, reject) => {
    const { child } = running;
    const timer = setTimeout(
      () => finish(new Error(`Local native batch Worker readiness timed out: ${running.logs()}`)),
      Math.max(0, deadline - Date.now()),
    );
    function finish(error?: unknown, origin?: string) {
      clearTimeout(timer);
      child.off("message", message);
      child.off("error", finish);
      child.off("exit", exited);
      if (error !== undefined) reject(error);
      else if (origin !== undefined) accept(origin);
    }
    function exited() {
      finish(new Error(`Local native batch Worker exited before readiness: ${running.logs()}`));
    }
    function message(value: unknown) {
      try {
        assert.ok(Date.now() < deadline, "Worker readiness arrived after its deadline");
        // Pinned Wrangler 4.151.3 emits these three fields as a JSON string (at most 58 bytes).
        assert.ok(typeof value === "string" && Buffer.byteLength(value) <= 512);
        const ready = workerReadySchema.parse(JSON.parse(value));
        finish(undefined, `http://${ready.ip}:${ready.port}`);
      } catch (error) {
        finish(error);
      }
    }
    child.on("message", message);
    child.once("error", finish);
    child.once("exit", exited);
    try {
      running.healthy();
    } catch (error) {
      finish(error);
    }
  });
}
async function eventually(check: () => Promise<void>, deadline: number): Promise<void> {
  try {
    await check();
  } catch (error) {
    if (Date.now() >= deadline)
      throw new Error("Local native batch smoke did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}
async function main() {
  const reportPath = process.env.SAFU_NATIVE_BATCH_REPORT;
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_NATIVE_BATCH_REPORT must be absolute and outside the repository");
  const directory = await mkdtemp(join(tmpdir(), "safu-native-batch-"));
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const ledger: z.infer<typeof rpcPacket>[] = [];
  const proxy = createServer(async (request, response) => {
    try {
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
  let anvil: ReturnType<typeof startNativeBatchProcess> | undefined;
  let worker: ReturnType<typeof startNativeBatchProcess> | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    anvil = startNativeBatchProcess("anvil", [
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
    const control = createTestClient({
      chain: foundry,
      mode: "anvil",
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
    const helperProvenance = z
      .object({
        artifact: z.object({
          path: z.literal("contracts/artifacts/safe-1.4.1/MultiSendCallOnly.json"),
          bytes: z.number().int().positive(),
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
        }),
      })
      .parse(
        JSON.parse(await readFile(resolve("docs/native-batch-runtime-provenance.json"), "utf8")),
      );
    const helperBytes = await readFile(resolve(helperProvenance.artifact.path));
    assert.equal(helperBytes.byteLength, helperProvenance.artifact.bytes);
    assert.equal(
      createHash("sha256").update(helperBytes).digest("hex"),
      helperProvenance.artifact.sha256,
      "The helper artifact must match its pristine upstream provenance",
    );
    const helperArtifact = officialSchema.parse(JSON.parse(helperBytes.toString("utf8")));
    const helper = getAddress("0x9641d764fc13c8B624c04430C7356C1C7C8102e2");
    const helperCode: Hex = `0x${helperArtifact.deployedBytecode.slice(2)}`;
    assert.equal((helperCode.length - 2) / 2, 410);
    assert.equal(
      keccak256(helperCode),
      "0xecd5bd14a08c5d2122379900b2f272bdf107a7e92423c10dd5fe3254386c9939",
    );
    await control.setCode({ address: helper, bytecode: helperCode });
    await control.mine({ blocks: 1 });
    const singleton = await deployed(
      await wallet.deployContract({ abi: [], bytecode: `0x${safeArtifact.bytecode.slice(2)}` }),
    );
    async function newSafe() {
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
      assert.equal(
        keccak256((await client.getCode({ address })) ?? "0x"),
        keccak256(`0x${proxyArtifact.deployedBytecode.slice(2)}`),
      );
      return address;
    }
    const safe = await newSafe();
    const otherSafe = await newSafe();
    assert.equal(
      keccak256((await client.getCode({ address: singleton })) ?? "0x"),
      keccak256(`0x${safeArtifact.deployedBytecode.slice(2)}`),
    );
    const funded = await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({ to: safe, value: 5n * 10n ** 18n }),
    });
    assert.equal(funded.status, "success");
    const recipientArtifact = artifactSchema.parse(
      JSON.parse(
        await readFile(
          resolve("contracts/out/NativeBatchRecipient.sol/NativeBatchRecipient.json"),
          "utf8",
        ),
      ),
    );
    const reverting = await deployed(
      await wallet.deployContract({
        abi: [],
        bytecode: `0x${recipientArtifact.bytecode.object.slice(2)}`,
      }),
    );
    const recipients = [4, 5].map(
      (addressIndex) =>
        mnemonicToAccount("test test test test test test test test test test test junk", {
          addressIndex,
        }).address,
    );
    const first = recipients[0];
    const second = recipients[1];
    const signer = owners[0];
    const peer = owners[1];
    assert.ok(first && second && signer && peer);
    const initialBalances = await Promise.all(
      [first, second].map((address) => client.getBalance({ address })),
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
    await writeFile(
      join(directory, "wrangler.json"),
      JSON.stringify({
        name: "safu-native-batch-local-smoke",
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
    const readyDeadline = Date.now() + 30_000;
    worker = startNativeBatchProcess(
      process.execPath,
      [
        createRequire(new URL("../apps/service/package.json", import.meta.url)).resolve("wrangler"),
        "dev",
        "--config",
        join(directory, "wrangler.json"),
        "--local",
        "--inspector-port",
        "0",
        "--ip",
        "127.0.0.1",
        "--port",
        "0",
        "--persist-to",
        join(directory, "worker-state"),
      ],
      environment,
      true,
    );
    const runningWorker = worker;
    const origin = await nativeBatchWorkerOrigin(runningWorker, readyDeadline);
    assert.notEqual(new URL(origin).port, new URL(rpcUrl).port);
    assert.notEqual(new URL(origin).port, String(proxyAddress.port));
    await eventually(async () => {
      runningWorker.healthy();
      const response = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(Math.max(1, readyDeadline - Date.now())),
        redirect: "error",
      });
      assert.equal(response.status, 200);
      await response.body?.cancel();
    }, readyDeadline);
    const stateResponse = await fetch(`${origin}/api/safe?chainId=31337&address=${safe}`);
    assert.equal(stateResponse.status, 200);
    const state = safeStateSchema.parse(await stateResponse.json());
    assert.equal(state.version, "1.5.0");
    assert.equal(state.threshold, 2);
    assert.equal(state.nonce, "0");
    assert.deepEqual(state.owners.slice().sort(), owners.map((owner) => owner.address).sort());
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ acceptDownloads: true });
    const payer = createWalletClient({
      chain: foundry,
      account: signer,
      transport: http(rpcUrl, { retryCount: 0 }),
    });
    const result = await runNativeBatchWorkerBrowser(page, {
      origin,
      safe,
      otherSafe,
      recipients: [first, second],
      reverting,
      owner: signer.address,
      owners: state.owners,
      reportDirectory: reportPath ? dirname(reportPath) : directory,
      rpcCalls: () => ledger,
      oracle: async (proposal) => {
        assert.equal(
          await client.readContract({
            address: safe,
            abi: safeAbi,
            functionName: "getTransactionHash",
            args: [
              ...safeTransactionArgs(proposal.transaction),
              BigInt(proposal.transaction.nonce),
            ],
          }),
          proposal.safeTxHash,
        );
      },
      sign: (proposal) => signer.signTypedData(safeTypedData(proposal)),
      peer: async (proposal) => ({
        owner: peer.address,
        signature: await peer.signTypedData(safeTypedData(proposal)),
      }),
      setRuntime: async (kind) => {
        const bytecode: Hex =
          kind === "missing"
            ? "0x"
            : kind === "mutated"
              ? `0x${helperCode.slice(2, -2)}${helperCode.endsWith("00") ? "01" : "00"}`
              : helperCode;
        await control.setCode({ address: helper, bytecode });
        await control.mine({ blocks: 1 });
        assert.equal((await client.getCode({ address: helper })) ?? "0x", bytecode);
      },
      submit: (transaction) =>
        payer.sendTransaction({ to: safe, value: 0n, type: "legacy", ...transaction }),
    });
    assert.ok(result.simulation);
    const execution = await client.waitForTransactionReceipt({ hash: result.transactionHash });
    assertSafeExecutionReceipt(result.proposal, "1.5.0", execution);
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    const finalBalances = await Promise.all(
      [first, second].map((address) => client.getBalance({ address })),
    );
    assert.equal(finalBalances[0], (initialBalances[0] ?? 0n) + 10n ** 16n);
    assert.equal(finalBalances[1], (initialBalances[1] ?? 0n) + 2n * 10n ** 16n);
    const beforeRollback = await client.getBalance({ address: first });
    const rollbackSignatures = await Promise.all(
      [signer, peer].map(async (owner) => ({
        owner: owner.address,
        signature: await owner.signTypedData(safeTypedData(result.revertedProposal)),
      })),
    );
    const rollbackPacked = await validateAndPackSignatures(
      result.revertedProposal,
      rollbackSignatures,
      state.owners,
      2,
    );
    // Deliberate owned fixture broadcast despite the browser's correct simulation refusal.
    const rollbackHash = await payer.sendTransaction({
      to: safe,
      value: 0n,
      data: encodeExecuteTransaction(result.revertedProposal, rollbackPacked),
      gas: 1_000_000n,
      type: "legacy",
      gasPrice: 2_000_000_000n,
    });
    const rollbackReceipt = await client.waitForTransactionReceipt({ hash: rollbackHash });
    assert.equal(rollbackReceipt.status, "reverted");
    assert.equal(await client.getBalance({ address: first }), beforeRollback);
    assert.equal(await client.getBalance({ address: reverting }), 0n);
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    assert.deepEqual(
      (await client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }))
        .slice()
        .sort(),
      state.owners.slice().sort(),
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
      2n,
    );
    // Controlled local gas comparison only: different Safe/hash/blocks and signature bytes.
    // These direct fixture transactions are not browser sends and do not alter its one-send oracle.
    const singlesFunding = await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({ to: otherSafe, value: 3n * 10n ** 16n }),
    });
    assert.equal(singlesFunding.status, "success");
    const baselineBefore = await Promise.all(
      [first, second].map((address) => client.getBalance({ address })),
    );
    const singles: {
      hash: Hex;
      gasUsed: string;
      calldataBytes: number;
      nonce: string;
      recipient: Address;
      value: string;
    }[] = [];
    await [
      { to: first, value: 10n ** 16n },
      { to: second, value: 2n * 10n ** 16n },
    ].reduce(async (previous, payment, index) => {
      await previous;
      const single = createProposal({
        chainId: 31337,
        safe: otherSafe,
        transaction: {
          to: payment.to,
          value: payment.value.toString(),
          data: "0x",
          operation: 0,
          safeTxGas: "0",
          baseGas: "0",
          gasPrice: "0",
          gasToken: zeroAddress,
          refundReceiver: zeroAddress,
          nonce: String(index),
        },
      });
      assert.equal(
        await client.readContract({
          address: otherSafe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(single.transaction), BigInt(index)],
        }),
        single.safeTxHash,
      );
      const signatures = await Promise.all(
        [signer, peer].map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(single)),
        })),
      );
      const signatureBytes = await validateAndPackSignatures(single, signatures, state.owners, 2);
      const data = encodeExecuteTransaction(single, signatureBytes);
      const hash = await payer.sendTransaction({
        to: otherSafe,
        data,
        value: 0n,
        gas: 1_000_000n,
        type: "legacy",
        gasPrice: 2_000_000_000n,
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      assertSafeExecutionReceipt(single, "1.5.0", receipt);
      assert.equal(
        await client.readContract({ address: otherSafe, abi: safeAbi, functionName: "nonce" }),
        BigInt(index + 1),
      );
      singles.push({
        hash,
        gasUsed: receipt.gasUsed.toString(),
        calldataBytes: (data.length - 2) / 2,
        nonce: String(index),
        recipient: payment.to,
        value: payment.value.toString(),
      });
    }, Promise.resolve());
    const baselineAfter = await Promise.all(
      [first, second].map((address) => client.getBalance({ address })),
    );
    assert.equal(baselineAfter[0], (baselineBefore[0] ?? 0n) + 10n ** 16n);
    assert.equal(baselineAfter[1], (baselineBefore[1] ?? 0n) + 2n * 10n ** 16n);
    assert.equal(await client.getBalance({ address: otherSafe }), 0n);
    // Core/contract oracle independent of the browser's existing one-send ledger.
    // CALL success does not imply ERC-20 movement: test false-return behavior explicitly.
    const tokenAbi = parseAbi([
      "constructor(address holder,uint256 amount)",
      "function transfer(address to,uint256 amount) returns (bool)",
      "function balanceOf(address owner) view returns (uint256)",
    ]);
    const targetAbi = parseAbi([
      "function step(uint256 expected,uint256 next)",
      "function value() view returns (uint256)",
    ]);
    const mixedRecipient = first;
    const signingOwners = [signer, peer];
    async function fixtureBytecode(name: string): Promise<Hex> {
      const artifact = artifactSchema.parse(
        JSON.parse(await readFile(resolve(`contracts/out/${name}.sol/${name}.json`), "utf8")),
      );
      return `0x${artifact.bytecode.object.slice(2)}`;
    }
    const token = await deployed(
      await wallet.deployContract({
        abi: tokenAbi,
        bytecode: await fixtureBytecode("TestToken"),
        args: [safe, 1000n],
      }),
    );
    const falseToken = await deployed(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address holder,uint256 amount,bool returnFalse)"]),
        bytecode: await fixtureBytecode("GuidedTransferToken"),
        args: [safe, 1000n, true],
      }),
    );
    const target = await deployed(
      await wallet.deployContract({ abi: [], bytecode: await fixtureBytecode("MixedBatchTarget") }),
    );
    function step(expected: bigint, next: bigint): BatchAction {
      return {
        to: target,
        value: "0",
        operation: 0,
        data: encodeFunctionData({ abi: targetAbi, functionName: "step", args: [expected, next] }),
      };
    }
    function transfer(to: Address, amount: bigint): BatchAction {
      return {
        to,
        value: "0",
        operation: 0,
        data: encodeFunctionData({
          abi: tokenAbi,
          functionName: "transfer",
          args: [mixedRecipient, amount],
        }),
      };
    }
    async function batch(actions: BatchAction[]) {
      const nonce = await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "nonce",
      });
      const { proposal } = createBatchProposal({
        chainId: 31337,
        safe,
        nonce: String(nonce),
        actions,
      });
      assert.equal(
        await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), nonce],
        }),
        proposal.safeTxHash,
        "Mixed batch hash must match the actual Safe contract oracle",
      );
      return proposal;
    }
    async function approvals(proposal: SafeProposal) {
      return Promise.all(
        signingOwners.map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(proposal)),
        })),
      );
    }
    const unrelatedPayer = wallet;
    assert.ok(!state.owners.includes(account.address));
    async function submitChecked(proposal: SafeProposal) {
      const prepared = await prepareSafeExecution(
        proposal,
        await approvals(proposal),
        client,
        account.address,
        { requireRuntimeAttestation: true },
      );
      assert.ok(prepared.attestation && prepared.nativeBatchRuntime);
      const hash = await unrelatedPayer.sendTransaction({
        to: safe,
        value: 0n,
        data: prepared.data,
        gas: prepared.gas,
        gasPrice: prepared.gasPrice,
        type: "legacy",
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      assertSafeExecutionReceipt(proposal, "1.5.0", receipt);
      return { hash, gasUsed: String(receipt.gasUsed) };
    }
    const mixedBefore = await client.getBalance({ address: first });
    const mixedProposal = await batch([
      { to: first, value: "1", data: "0x", operation: 0 },
      transfer(token, 17n),
      step(0n, 1n),
      step(1n, 2n),
    ]);
    const mixedSuccess = await submitChecked(mixedProposal);
    assert.equal(await client.getBalance({ address: first }), mixedBefore + 1n);
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [first],
      }),
      17n,
    );
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [safe],
      }),
      983n,
    );
    assert.equal(
      await client.readContract({ address: target, abi: targetAbi, functionName: "value" }),
      2n,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      2n,
    );
    const mixedRollback = await batch([
      transfer(token, 19n),
      { to: first, value: "2", data: "0x", operation: 0 },
      step(2n, 3n),
      step(999n, 4n),
    ]);
    const rollbackApprovals = await approvals(mixedRollback);
    await assert.rejects(
      prepareSafeExecution(mixedRollback, rollbackApprovals, client, account.address, {
        requireRuntimeAttestation: true,
      }),
      "The shared execution preparation must refuse the reverting mixed batch",
    );
    // Deliberate local broadcast despite preparation refusal proves EVM rollback of prior CALLs.
    const mixedRollbackHash = await unrelatedPayer.sendTransaction({
      to: safe,
      value: 0n,
      data: encodeExecuteTransaction(
        mixedRollback,
        await validateAndPackSignatures(mixedRollback, rollbackApprovals, state.owners, 2),
      ),
      gas: 1_000_000n,
      type: "legacy",
      gasPrice: 2_000_000_000n,
    });
    const mixedRollbackReceipt = await client.waitForTransactionReceipt({
      hash: mixedRollbackHash,
    });
    assert.equal(mixedRollbackReceipt.status, "reverted");
    assert.equal(await client.getBalance({ address: first }), mixedBefore + 1n);
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [first],
      }),
      17n,
    );
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [safe],
      }),
      983n,
    );
    assert.equal(
      await client.readContract({ address: target, abi: targetAbi, functionName: "value" }),
      2n,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      2n,
    );
    const falseReturnProposal = await batch([transfer(falseToken, 23n), step(2n, 3n)]);
    const falseReturn = await submitChecked(falseReturnProposal);
    assert.equal(
      await client.readContract({
        address: falseToken,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [safe],
      }),
      1000n,
    );
    assert.equal(
      await client.readContract({
        address: falseToken,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [first],
      }),
      0n,
    );
    assert.equal(
      await client.readContract({ address: target, abi: targetAbi, functionName: "value" }),
      3n,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      3n,
    );
    const mixed = {
      qualification:
        "Owned local contract/core oracle, separate from browser sends. Actual Safe hash, runtime attestation, fresh quorum, unrelated payer, ordered dependent calls and token/native effects. False-return CALL succeeds without moving tokens.",
      success: {
        ...mixedSuccess,
        safeTxHash: mixedProposal.safeTxHash,
        nativeMoved: "1",
        tokensMoved: "17",
        orderedValue: "2",
        nonce: "2",
      },
      rollback: {
        hash: mixedRollbackHash,
        safeTxHash: mixedRollback.safeTxHash,
        status: mixedRollbackReceipt.status,
        priorEffectsUnchanged: true,
        nonce: "2",
      },
      falseReturn: {
        ...falseReturn,
        safeTxHash: falseReturnProposal.safeTxHash,
        tokensMoved: "0",
        orderedValue: "3",
        nonce: "3",
      },
    };
    const singleGas = singles.reduce((sum, row) => sum + BigInt(row.gasUsed), 0n);
    const helperReads = ledger.filter(
      (packet) => packet.method === "eth_getCode" && packet.params?.[0] === helper,
    );
    assert.ok(helperReads.length >= 8);
    helperReads.forEach((packet) => {
      assert.ok(record(packet.params?.[1]));
      assert.equal(packet.params[1].requireCanonical, true);
      assert.match(String(packet.params[1].blockHash), /^0x[0-9a-f]{64}$/);
    });
    const report = {
      qualification:
        "Owned local Osaka Anvil, actual Wrangler/default RPC/browser, official Safe1.5 runtime/proxy and genuine EOA quorum. Official1.4.1 helper installed at canonical address using anvil_setCode, NOT a deployment/network-presence claim. Browser sends once; rollback receipt is a separate deliberately failing local fixture transaction. No public writes, API mocks or physical wallet proof.",
      helper: { address: helper, codeHash: keccak256(helperCode), runtimeBytes: 410 },
      browser: result,
      success: {
        hash: execution.transactionHash,
        gasUsed: execution.gasUsed.toString(),
        nonce: "1",
        initialBalances: initialBalances.map(String),
        finalBalances: finalBalances.map(String),
      },
      rollback: {
        hash: rollbackHash,
        status: rollbackReceipt.status,
        gasUsed: rollbackReceipt.gasUsed.toString(),
        firstRecipientUnchanged: true,
        nonce: "1",
        rejectedByBrowser: true,
      },
      controlledSinglesComparison: {
        qualification:
          "Owned local EVM, same official Safe release/2-of-3 owners, recipients, values and payer. Different Safe addresses, hashes, signature bytes and block contexts; not a universal savings guarantee or network fee quote. Two direct fixture sends are separate from the one browser send and deliberate rollback transaction.",
        safe: otherSafe,
        receipts: singles,
        beforeBalances: baselineBefore.map(String),
        afterBalances: baselineAfter.map(String),
        totalGasUsed: singleGas.toString(),
        batchGasUsed: execution.gasUsed.toString(),
        gasDifference: (singleGas - execution.gasUsed).toString(),
        batchCalldataBytes: (result.simulation.data.length - 2) / 2,
        finalNonce: "2",
      },
      mixed,
      rpc: ledger,
      methodCounts: Object.fromEntries(
        [...new Set(ledger.map((row) => row.method))].map((method) => [
          method,
          ledger.filter((row) => row.method === method).length,
        ]),
      ),
    };
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    }
    console.log(
      JSON.stringify({
        status: "passed",
        qualification: report.qualification,
        success: report.success,
        rollback: report.rollback,
        controlledSinglesComparison: report.controlledSinglesComparison,
        mixed: report.mixed,
        methodCounts: report.methodCounts,
        reportPath,
      }),
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        if (worker) await stopNativeBatchProcess(worker);
      } finally {
        try {
          if (anvil) await stopNativeBatchProcess(anvil);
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
if (import.meta.main) await main();
