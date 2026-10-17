import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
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
  toHex,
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
  ownerSignatureSchema,
  parseProposal,
  publicationReferenceSchema,
  safeTypedData,
  encodeExecuteTransaction,
  validateAndPackSignatures,
} from "@safu/core";
import { z } from "zod";
import { approvalReferencesSchema } from "@safu/core/approval-publication";
import { runRecoveryEvidenceWorkerBrowser } from "../apps/app/test/recovery-evidence-worker.browser.js";

// Owned local Anvil only; actual publishers, CLI, Worker, browser and Safe execution.
// Only normalized combined evidence survives the producer-file deletion.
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
  "function removeOwner(address prevOwner,address owner,uint256 threshold)",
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
      throw new Error("Local recovery evidence smoke did not become ready", { cause: error });
    await delay(100);
    await eventually(check, deadline);
  }
}
function devKey(index: number): Hex {
  const key = mnemonicToAccount("test test test test test test test test test test test junk", {
    addressIndex: index,
  }).getHdKey().privateKey;
  assert.ok(key);
  return toHex(key);
}
function cli(args: string[], key?: Hex) {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (key) env.SAFU_PRIVATE_KEY = key;
  const result = spawnSync(process.execPath, [resolve("apps/cli/dist/index.js"), ...args], {
    env,
    encoding: "utf8",
    timeout: 40_000,
    maxBuffer: 3 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.signal, null);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
function cliJson(args: string[], key?: Hex) {
  const output: unknown = JSON.parse(cli(args, key));
  return output;
}
async function main() {
  assert.equal(process.versions.node, "26.10.0");
  const reportPath = process.env.SAFU_RECOVERY_EVIDENCE_REPORT;
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_RECOVERY_EVIDENCE_REPORT must be absolute and outside the repository");
  const directory = await mkdtemp(join(tmpdir(), "safu-recovery-evidence-"));
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const origin = `http://127.0.0.1:${await freePort()}`;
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
    const setupReceipts: { hash: Hex; gasUsed: string; label: string }[] = [];
    async function mined(hash: Hex, label: string) {
      const receipt = await client.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      setupReceipts.push({ hash, gasUsed: receipt.gasUsed.toString(), label });
      return receipt;
    }
    async function deployed(hash: Hex, label: string): Promise<Address> {
      const receipt = await mined(hash, label);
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
      "official singleton",
    );
    assert.equal(
      keccak256((await client.getCode({ address: singleton })) ?? "0x"),
      keccak256(`0x${safeArtifact.deployedBytecode.slice(2)}`),
    );
    async function newSafe(label: string) {
      const safe = await deployed(
        await wallet.deployContract({
          abi: parseAbi(["constructor(address singleton)"]),
          bytecode: `0x${proxyArtifact.bytecode.slice(2)}`,
          args: [singleton],
        }),
        label,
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
        `${label} setup`,
      );
      await mined(
        await wallet.sendTransaction({ to: safe, value: 10n ** 16n }),
        `${label} funding`,
      );
      return safe;
    }
    async function deployPublisher(name: string) {
      const artifact = artifactSchema.parse(
        JSON.parse(await readFile(resolve(`contracts/out/${name}.sol/${name}.json`), "utf8")),
      );
      return deployed(
        await wallet.deployContract({
          abi: [],
          bytecode: `0x${artifact.bytecode.object.slice(2)}`,
        }),
        name,
      );
    }
    const publisher = await deployPublisher("ProposalPublisher");
    const signaturePublisher = await deployPublisher("EoaSignaturePublisher");
    const safe = await newSafe("primary Safe");
    const futureSafe = await newSafe("future/removal Safe");
    const recipient = mnemonicToAccount(
      "test test test test test test test test test test test junk",
      { addressIndex: 4 },
    ).address;
    const proposal = (address: Address, nonce: string) =>
      createProposal({
        chainId: 31337,
        safe: address,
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
          nonce,
        },
      });
    const primary = proposal(safe, "0");
    const future = proposal(futureSafe, "1");
    const signaturesSchema = z.array(ownerSignatureSchema).length(2);
    async function produce(label: string, input: typeof primary, futureNonce = false) {
      const producer = join(directory, `${label}-original`);
      await mkdir(producer);
      const proposalFile = join(producer, "proposal.json");
      await writeFile(proposalFile, JSON.stringify(input), { mode: 0o600 });
      const before = {
        nonce: await client.readContract({
          address: input.safe,
          abi: safeAbi,
          functionName: "nonce",
        }),
        balance: await client.getBalance({ address: input.safe }),
        owners: await client.readContract({
          address: input.safe,
          abi: safeAbi,
          functionName: "getOwners",
        }),
      };
      assert.equal(before.owners.includes(account.address), false);
      const publication = z
        .object({ reference: publicationReferenceSchema })
        .parse(
          cliJson(
            [
              "publication-publish",
              "--proposal",
              proposalFile,
              "--publisher",
              publisher,
              "--rpc-url",
              rpcUrl,
            ],
            devKey(0),
          ),
        );
      await mined(publication.reference.transactionHash, `${label} full proposal`);
      const approvals: z.infer<typeof publicationReferenceSchema>[] = [];
      const expected: z.infer<typeof ownerSignatureSchema>[] = [];
      await [1, 2].reduce(async (previous, index) => {
        await previous;
        const file = join(producer, `owner-${index}.json`);
        if (futureNonce) {
          const owner = owners[index - 1];
          assert.ok(owner);
          // Deliberate future-nonce fixture signature. Existing CLI sign intentionally refuses it.
          await writeFile(
            file,
            JSON.stringify([
              { owner: owner.address, signature: await owner.signTypedData(safeTypedData(input)) },
            ]),
            { mode: 0o600 },
          );
        } else
          cli(
            ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", file],
            devKey(index),
          );
        const entries = z
          .array(ownerSignatureSchema)
          .length(1)
          .parse(JSON.parse(await readFile(file, "utf8")));
        expected.push(...entries);
        const published = z
          .object({ reference: publicationReferenceSchema })
          .parse(
            cliJson(
              [
                "approval-publication-publish",
                "--proposal",
                proposalFile,
                "--signature",
                file,
                "--publisher",
                signaturePublisher,
                "--rpc-url",
                rpcUrl,
              ],
              devKey(0),
            ),
          );
        approvals.push(published.reference);
        await mined(published.reference.transactionHash, `${label} EOA signature ${index}`);
      }, Promise.resolve());
      const manifest = approvalReferencesSchema.parse({
        proposal: publication.reference,
        approvals,
      });
      const manifestFile = join(producer, "references.json");
      await writeFile(manifestFile, JSON.stringify(manifest));
      const recovered = z
        .object({ proposal: z.unknown(), signatures: signaturesSchema, evidence: z.unknown() })
        .parse(
          cliJson([
            "approval-publication-import",
            "--references",
            manifestFile,
            "--rpc-url",
            rpcUrl,
            "--out",
            join(producer, "recovered-approvals.json"),
          ]),
        );
      assert.deepEqual(parseProposal(recovered.proposal), input);
      const sort = (entries: readonly z.infer<typeof ownerSignatureSchema>[]) =>
        entries.slice().sort((left, right) => (BigInt(left.owner) < BigInt(right.owner) ? -1 : 1));
      assert.deepEqual(sort(recovered.signatures), sort(expected));
      assert.equal(
        await client.readContract({
          address: input.safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(input.transaction), BigInt(input.transaction.nonce)],
        }),
        input.safeTxHash,
      );
      assert.deepEqual(
        {
          nonce: await client.readContract({
            address: input.safe,
            abi: safeAbi,
            functionName: "nonce",
          }),
          balance: await client.getBalance({ address: input.safe }),
          owners: await client.readContract({
            address: input.safe,
            abi: safeAbi,
            functionName: "getOwners",
          }),
        },
        before,
      );
      const evidenceFile = join(directory, `${label}-only-evidence.json`);
      await writeFile(evidenceFile, JSON.stringify(recovered.evidence), { mode: 0o600 });
      await rm(producer, { recursive: true });
      await assert.rejects(readFile(proposalFile));
      return {
        evidenceFile,
        proposal: input,
        signatures: recovered.signatures,
        evidenceBytes: Buffer.byteLength(JSON.stringify(recovered.evidence)),
      };
    }
    const mainEvidence = await produce("main", primary);
    const futureEvidence = await produce("future", future, true);
    console.log(
      JSON.stringify({
        phase: "producer-complete",
        originalInputsDeleted: true,
        canonicalSafeHashOracles: true,
        mainEvidenceBytes: mainEvidence.evidenceBytes,
        futureEvidenceBytes: futureEvidence.evidenceBytes,
        setupTransactions: setupReceipts.length,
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
    await writeFile(
      join(directory, "wrangler.json"),
      JSON.stringify({
        name: "safu-recovery-evidence-local-smoke",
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
    const beforeRecipient = await client.getBalance({ address: recipient });
    const ownerA = owners[0],
      ownerB = owners[1],
      ownerC = owners[2];
    assert.ok(ownerA && ownerB && ownerC);
    const result = await runRecoveryEvidenceWorkerBrowser(browser, {
      origin,
      mainEvidence,
      futureEvidence,
      payer: account.address,
      removedOwner: ownerB.address,
      reportDirectory: reportPath ? dirname(reportPath) : directory,
      submit: (transaction) =>
        wallet.sendTransaction({ to: safe, value: 0n, type: "legacy", ...transaction }),
      removeOwner: async () => {
        const removal = createProposal({
          chainId: 31337,
          safe: futureSafe,
          transaction: {
            ...future.transaction,
            to: futureSafe,
            value: "0",
            nonce: "0",
            data: encodeFunctionData({
              abi: setupAbi,
              functionName: "removeOwner",
              args: [ownerA.address, ownerB.address, 2n],
            }),
          },
        });
        const signatures = await Promise.all(
          [ownerA, ownerC].map(async (owner) => ({
            owner: owner.address,
            signature: await owner.signTypedData(safeTypedData(removal)),
          })),
        );
        const packed = await validateAndPackSignatures(
          removal,
          signatures,
          owners.map((owner) => owner.address),
          2,
        );
        const hash = await wallet.sendTransaction({
          to: futureSafe,
          value: 0n,
          data: encodeExecuteTransaction(removal, packed),
          gas: 1_000_000n,
          gasPrice: 2_000_000_000n,
          type: "legacy",
        });
        assertSafeExecutionReceipt(
          removal,
          "1.5.0",
          await mined(hash, "authorized ownerB removal by ownerA/ownerC"),
        );
        assert.equal(
          await client.readContract({ address: futureSafe, abi: safeAbi, functionName: "nonce" }),
          1n,
        );
        assert.equal(
          (
            await client.readContract({
              address: futureSafe,
              abi: safeAbi,
              functionName: "getOwners",
            })
          ).includes(ownerB.address),
          false,
        );
      },
    });
    const receipt = await client.waitForTransactionReceipt({ hash: result.transactionHash });
    assertSafeExecutionReceipt(primary, "1.5.0", receipt);
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    assert.equal(await client.getBalance({ address: recipient }), beforeRecipient + 1000n);
    const report = {
      qualification:
        "Owned local Osaka Anvil, actual CLI publications and signing, official Safe1.5 singleton/proxy, original MIT stateless publishers, actual Worker/default RPC/browser, unrelated public-dev payer and genuine2of3EOA quorum. Future signatures are produced directly by owned dev EOAs so retained-evidence recovery remains independent of CLI queued-signing behavior. Original producer inputs deleted before browser import. Offline evidence history remains unverified despite fresh authority. No public deployment/transaction, provider mocks, edge CPU or physical wallet proof.",
      browser: result,
      main: { proposal: primary, evidenceBytes: mainEvidence.evidenceBytes },
      future: { proposal: future, evidenceBytes: futureEvidence.evidenceBytes },
      setupReceipts,
      execution: {
        hash: receipt.transactionHash,
        gasUsed: receipt.gasUsed.toString(),
        nonce: "1",
        recipientDelta: "1000",
      },
      rpc: ledger,
    };
    if (reportPath) {
      await mkdir(dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
    }
    console.log(
      JSON.stringify({
        status: "passed",
        qualification: report.qualification,
        execution: report.execution,
        setupTransactions: setupReceipts.length,
        workerRpcCalls: ledger.length,
        reportPath,
      }),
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
