import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  approvalReferencesSchema,
  eoaSignaturePublisherAbi,
} from "@safu/core/approval-publication";
import {
  assertSafeExecutionReceipt,
  createProposal,
  encodeProposalPublication,
  ownerSignatureSchema,
  parseProposal,
  proposalPublisherAbi,
  publicationReferenceSchema,
  safeAbi,
  safeTypedData,
  type SafeProposal,
  type OwnerSignature,
} from "@safu/core";
import { scanPublishedProposals } from "@safu/core/publication-history";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  getAddress,
  http,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { z } from "zod";

// Public Anvil development accounts; never fund these keys on public networks.
const mnemonic = "test test test test test test test test test test test junk";
const payer = mnemonicToAccount(mnemonic, { addressIndex: 0 });
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(mnemonic, { addressIndex }));
const recipient = mnemonicToAccount(mnemonic, { addressIndex: 4 }).address;
const gasPrice = 2_000_000_000n;
const hex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const hash = publicationReferenceSchema.shape.transactionHash;
const inclusion = z.object({ blockNumber: z.string(), blockHash: hash });
const coverage = z.object({
  status: z.literal("rpc-reported-range"),
  anchor: inclusion,
  nextFromBlock: z.string().nullable(),
});
const pageSchema = z.object({
  publications: z.array(
    z.object({
      proposal: z.unknown(),
      reference: publicationReferenceSchema,
      inclusion,
      envelopeHash: hash,
    }),
  ),
  coverage,
  publisherStatus: z.literal("unattested"),
  currentStateStatus: z.literal("unverified"),
  rejected: z.array(z.object({ reference: publicationReferenceSchema, code: z.string() })),
  duplicates: z.object({ exact: z.number(), alternate: z.number() }),
});
function scanSummary(stderr: string) {
  assert.ok(stderr.startsWith("Publication scan: "));
  return z
    .object({
      mode: z.enum(["proposals", "approvals"]),
      accepted: z.number(),
      rejected: z.number(),
      duplicates: z.object({ exact: z.number(), alternate: z.number() }),
      outputWritten: z.boolean(),
      publisherStatus: z.literal("unattested"),
      currentStateStatus: z.literal("unverified"),
      coverage,
    })
    .parse(JSON.parse(stderr.slice("Publication scan: ".length)));
}
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
const readMethods = new Set([
  "eth_chainId",
  "eth_getLogs",
  "eth_getTransactionReceipt",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
]);
const rpcRequest = z.object({
  id: z.union([z.number(), z.string(), z.null()]),
  jsonrpc: z.literal("2.0"),
  method: z.string(),
  params: z.array(z.unknown()).optional(),
});

async function stop(child: ChildProcess | undefined) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  try {
    child.kill("SIGTERM");
    await exited;
  } finally {
    clearTimeout(timer);
  }
}
async function writeJson(path: string, value: unknown) {
  await writeFile(
    path,
    `${JSON.stringify(value, (_, item: unknown) => (typeof item === "bigint" ? item.toString() : item), 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
}
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
  return address.port;
}
async function cli(args: string[], key?: Hex) {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (key) env.SAFU_PRIVATE_KEY = key;
  const child = spawn(process.execPath, [resolve("apps/cli/dist/index.js"), ...args], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "",
    stderr = "",
    bytes = 0;
  const exited = once(child, "close");
  const timer = setTimeout(() => child.kill("SIGKILL"), 40_000);
  const append = (chunk: Buffer, stream: "out" | "err") => {
    bytes += chunk.byteLength;
    if (bytes > 3 * 1024 * 1024) child.kill("SIGKILL");
    else if (stream === "out") stdout += chunk.toString("utf8");
    else stderr += chunk.toString("utf8");
  };
  child.stdout.on("data", (chunk: Buffer) => append(chunk, "out"));
  child.stderr.on("data", (chunk: Buffer) => append(chunk, "err"));
  try {
    const [code, signal] = await exited;
    assert.equal(signal, null, "Fresh CLI child must settle without signal");
    assert.equal(code, 0, `Fresh CLI failed: ${stderr}`);
    return { stdout, stderr };
  } finally {
    clearTimeout(timer);
    await stop(child);
  }
}
async function main() {
  assert.equal(process.versions.node, "26.12.1", "Use Node from .nvmrc");
  const reportPath = process.env.SAFU_HISTORY_REPORT;
  if (
    reportPath &&
    (!isAbsolute(reportPath) || !relative(resolve(), reportPath).startsWith(`..${sep}`))
  )
    throw new Error("SAFU_HISTORY_REPORT must be absolute and outside the repo");
  const directory = await mkdtemp(join(tmpdir(), "safu-publication-history-"));
  let child: ChildProcess | undefined;
  let proxy: ReturnType<typeof createServer> | undefined;
  const ledger: { method: string; params: unknown[] }[] = [];
  const proxyErrors: string[] = [];
  try {
    const port = await freePort();
    const rpcUrl = `http://127.0.0.1:${port}`;
    child = spawn(
      "anvil",
      [
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--chain-id",
        "31337",
        "--hardfork",
        "osaka",
        "--gas-limit",
        "60000000",
        "--gas-price",
        gasPrice.toString(),
        "--base-fee",
        "0",
        "--silent",
      ],
      { stdio: "ignore" },
    );
    let startupError: Error | undefined;
    child.on("error", (error: Error) => {
      startupError = error;
    });
    const client = createPublicClient({
      ccipRead: false,
      cacheTime: 0,
      transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }),
    });
    const wallet = createWalletClient({
      account: payer,
      chain: foundry,
      transport: http(rpcUrl, { retryCount: 0 }),
    });
    const test = createTestClient({ mode: "anvil", transport: http(rpcUrl, { retryCount: 0 }) });
    const deadline = Date.now() + 10_000;
    async function waitForAnvil(): Promise<void> {
      if (startupError) throw startupError;
      try {
        assert.equal(await client.getChainId(), 31337);
      } catch (error) {
        if (Date.now() >= deadline) throw new Error("Owned Anvil did not start", { cause: error });
        await delay(50);
        await waitForAnvil();
      }
    }
    await waitForAnvil();
    async function mined(transactionHash: Hex) {
      const receipt = await client.waitForTransactionReceipt({ hash: transactionHash });
      assert.equal(receipt.status, "success");
      return receipt;
    }
    async function official(name: "Safe" | "SafeProxy") {
      const bytes = await readFile(resolve(`contracts/artifacts/safe-1.5.0/${name}.json`));
      const provenance = z
        .object({ artifacts: z.array(z.object({ path: z.string(), sha256: z.string() })) })
        .parse(
          JSON.parse(
            await readFile(resolve("contracts/artifacts/safe-1.5.0/provenance.json"), "utf8"),
          ),
        );
      const entry = provenance.artifacts.find((item) => item.path === `${name}.json`);
      assert.ok(entry);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256);
      return z
        .object({ bytecode: hex, deployedBytecode: hex })
        .parse(JSON.parse(bytes.toString("utf8")));
    }
    async function deploy(bytecode: Hex, singleton?: Address) {
      const transactionHash = singleton
        ? await wallet.deployContract({
            abi: parseAbi(["constructor(address singleton)"]),
            bytecode,
            args: [singleton],
            gas: 8_000_000n,
            gasPrice,
          })
        : await wallet.deployContract({ abi: [], bytecode, gas: 8_000_000n, gasPrice });
      const receipt = await mined(transactionHash);
      assert.ok(receipt.contractAddress);
      return getAddress(receipt.contractAddress);
    }
    async function publisherArtifact(name: string) {
      return z
        .object({ bytecode: z.object({ object: hex }) })
        .parse(
          JSON.parse(await readFile(resolve(`contracts/out/${name}.sol/${name}.json`), "utf8")),
        ).bytecode.object;
    }
    const safeArtifact = await official("Safe"),
      proxyArtifact = await official("SafeProxy");
    const singleton = await deploy(safeArtifact.bytecode);
    assert.equal(
      keccak256(hex.parse(await client.getCode({ address: singleton }))),
      keccak256(safeArtifact.deployedBytecode),
    );
    async function newSafe() {
      const account = await deploy(proxyArtifact.bytecode, singleton);
      assert.equal(
        keccak256(hex.parse(await client.getCode({ address: account }))),
        keccak256(proxyArtifact.deployedBytecode),
      );
      await mined(
        await wallet.writeContract({
          address: account,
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
          gas: 1_000_000n,
          gasPrice,
        }),
      );
      return account;
    }
    const safe = await newSafe(),
      otherSafe = await newSafe();
    await mined(
      await wallet.sendTransaction({ to: safe, value: 10_000n, gas: 100_000n, gasPrice }),
    );
    const proposalPublisher = await deploy(await publisherArtifact("ProposalPublisher"));
    const approvalPublisher = await deploy(await publisherArtifact("EoaSignaturePublisher"));
    const make = (account: Address, value: string) =>
      createProposal({
        chainId: 31337,
        safe: account,
        transaction: {
          to: recipient,
          value,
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
    const expected = make(safe, "1000"),
      competing = make(safe, "2000"),
      other = make(otherSafe, "3000");
    const first = owners[0],
      second = owners[1],
      third = owners[2];
    assert.ok(first && second && third);
    const firstSignature = ownerSignatureSchema.parse({
      owner: first.address,
      signature: await first.signTypedData(safeTypedData(expected)),
    });
    const secondSignature = ownerSignatureSchema.parse({
      owner: second.address,
      signature: await second.signTypedData(safeTypedData(expected)),
    });
    const originals = join(directory, "original-files");
    await mkdir(originals);
    await writeJson(join(originals, "proposal.json"), expected);
    await writeJson(join(originals, "signatures.json"), [firstSignature, secondSignature]);
    const firstBlock = (await client.getBlockNumber()) + 1n;
    const published: { label: string; transactionHash: Hex; blockNumber: string }[] = [];
    async function record(label: string, transactionHash: Hex) {
      const receipt = await mined(transactionHash);
      published.push({ label, transactionHash, blockNumber: receipt.blockNumber.toString() });
    }
    async function publishProposal(label: string, proposal: SafeProposal) {
      await record(
        label,
        await wallet.sendTransaction({
          to: proposalPublisher,
          data: encodeProposalPublication(proposal),
          value: 0n,
          gas: 1_000_000n,
          gasPrice,
        }),
      );
    }
    await publishProposal("chosen", expected);
    await publishProposal("competing", competing);
    await publishProposal("duplicate", expected);
    await publishProposal("other-safe", other);
    const tx = expected.transaction;
    await record(
      "forged-proposal-claim",
      await wallet.writeContract({
        address: proposalPublisher,
        abi: proposalPublisherAbi,
        functionName: "publishV1",
        args: [
          safe,
          `0x${"00".repeat(32)}`,
          {
            to: tx.to,
            value: BigInt(tx.value),
            data: tx.data,
            operation: tx.operation,
            safeTxGas: BigInt(tx.safeTxGas),
            baseGas: BigInt(tx.baseGas),
            gasPrice: BigInt(tx.gasPrice),
            gasToken: tx.gasToken,
            refundReceiver: tx.refundReceiver,
            nonce: BigInt(tx.nonce),
          },
        ],
        gas: 1_000_000n,
        gasPrice,
      }),
    );
    async function publishApproval(label: string, entry: OwnerSignature) {
      await record(
        label,
        await wallet.writeContract({
          address: approvalPublisher,
          abi: eoaSignaturePublisherAbi,
          functionName: "publishV1",
          args: [safe, expected.safeTxHash, entry.owner, entry.signature],
          gas: 500_000n,
          gasPrice,
        }),
      );
    }
    await publishApproval("owner-one", firstSignature);
    await publishApproval("owner-two", secondSignature);
    await publishApproval("duplicate-owner", firstSignature);
    await publishApproval("forged-owner", { ...firstSignature, owner: third.address });
    const lastBlock = await client.getBlockNumber();
    assert.equal(lastBlock - firstBlock + 1n, 9n);
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      0n,
    );
    assert.equal(await client.getBalance({ address: safe }), 10_000n);
    await rm(originals, { recursive: true });
    assert.equal((await readdir(directory)).includes("original-files"), false);
    const beforeExecution = await test.snapshot();
    let cancelOnReceipt: AbortController | undefined;
    let reorgOnReceipt = false;
    let replacementAnchorHash: Hex | undefined;
    proxy = createServer(async (request, response) => {
      try {
        let body = "";
        for await (const chunk of request) {
          assert.ok(Buffer.isBuffer(chunk));
          body += chunk.toString("utf8");
          if (Buffer.byteLength(body) > 1024 * 1024) throw new Error("Fixture RPC body cap");
        }
        const call = rpcRequest.parse(JSON.parse(body));
        assert.ok(readMethods.has(call.method), `Read-only scanner tried ${call.method}`);
        ledger.push({ method: call.method, params: call.params ?? [] });
        if (call.method === "eth_getTransactionReceipt" && cancelOnReceipt) {
          const control = cancelOnReceipt;
          cancelOnReceipt = undefined;
          control.abort(new Error("fixture cancellation"));
        }
        if (call.method === "eth_getTransactionReceipt" && reorgOnReceipt) {
          reorgOnReceipt = false;
          await test.revert({ id: beforeExecution });
          await mined(
            await wallet.sendTransaction({ to: payer.address, value: 0n, gas: 21_000n, gasPrice }),
          );
          replacementAnchorHash = hash.parse(
            (await client.getBlock({ blockNumber: lastBlock + 1n })).hash,
          );
        }
        const upstream = await fetch(rpcUrl, {
          method: "POST",
          body,
          headers: { "Content-Type": "application/json" },
          redirect: "manual",
          signal: AbortSignal.timeout(5000),
        });
        response.setHeader("Content-Type", "application/json");
        response.end(await upstream.text());
      } catch (error) {
        proxyErrors.push(error instanceof Error ? error.message : "Fixture proxy error");
        response.statusCode = 502;
        response.end("Fixture read proxy failed");
      }
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const proxyAddress = proxy.address();
    assert.ok(proxyAddress && typeof proxyAddress !== "string");
    const readUrl = `http://127.0.0.1:${proxyAddress.port}`;
    const flags = [
      "--chain-id",
      "31337",
      "--safe",
      safe,
      "--proposal-publisher",
      proposalPublisher,
      "--approval-publisher",
      approvalPublisher,
      "--from-block",
      firstBlock.toString(),
      "--to-block",
      lastBlock.toString(),
      "--rpc-url",
      readUrl,
    ];
    const pageFile = join(directory, "page.json");
    const pageResult = await cli(["publication-scan", ...flags, "--out", pageFile]);
    const page = pageSchema.parse(JSON.parse(pageResult.stdout));
    assert.deepEqual(JSON.parse(await readFile(pageFile, "utf8")), JSON.parse(pageResult.stdout));
    assert.equal(page.publications.length, 2);
    assert.equal(page.duplicates.exact, 1);
    assert.equal(page.rejected.length, 1);
    assert.equal(page.rejected[0]?.code, "invalid_proposal");
    assert.equal(page.coverage.anchor.blockNumber, lastBlock.toString());
    assert.equal(page.coverage.nextFromBlock, (lastBlock + 1n).toString());
    const recovered = page.publications.map((entry) => ({
      ...entry,
      proposal: parseProposal(entry.proposal),
    }));
    assert.deepEqual(
      new Set(recovered.map((entry) => entry.proposal.safeTxHash)),
      new Set([expected.safeTxHash, competing.safeTxHash]),
    );
    assert.ok(
      recovered.every(
        (entry) => entry.proposal.transaction.nonce === "0" && entry.proposal.safe === safe,
      ),
    );
    const chosen = recovered.find((entry) => entry.proposal.safeTxHash === expected.safeTxHash),
      alternative = recovered.find((entry) => entry.proposal.safeTxHash === competing.safeTxHash);
    assert.ok(chosen && alternative);
    assert.equal(
      chosen.reference.transactionHash,
      published.find((row) => row.label === "chosen")?.transactionHash,
      "Duplicate proposal retains earliest actual publication",
    );
    const selectedFile = join(directory, "selected-reference.json");
    await writeJson(selectedFile, chosen.reference);
    const manifestFile = join(directory, "selected-approvals.json");
    const selected = await cli([
      "publication-scan",
      ...flags,
      "--proposal-reference",
      selectedFile,
      "--out",
      manifestFile,
    ]);
    const manifest = approvalReferencesSchema.parse(JSON.parse(selected.stdout));
    assert.deepEqual(manifest, JSON.parse(await readFile(manifestFile, "utf8")));
    assert.deepEqual(manifest.proposal, chosen.reference);
    assert.equal(manifest.approvals.length, 2);
    assert.deepEqual(
      new Set(manifest.approvals.map((entry) => entry.transactionHash)),
      new Set(
        published
          .filter((row) => row.label === "owner-one" || row.label === "owner-two")
          .map((row) => row.transactionHash),
      ),
      "Duplicate approval adds no vote or replacement reference",
    );
    const selectedSummary = scanSummary(selected.stderr);
    assert.equal(selectedSummary.accepted, 2);
    assert.equal(selectedSummary.rejected, 1);
    assert.deepEqual(selectedSummary.duplicates, { exact: 1, alternate: 0 });
    assert.equal(selectedSummary.outputWritten, true);
    const emptyReference = join(directory, "competing-reference.json");
    await writeJson(emptyReference, alternative.reference);
    const emptyFile = join(directory, "empty.json");
    const empty = await cli([
      "publication-scan",
      ...flags,
      "--proposal-reference",
      emptyReference,
      "--out",
      emptyFile,
    ]);
    assert.equal(empty.stdout, "");
    assert.equal((await readdir(directory)).includes("empty.json"), false);
    const emptySummary = scanSummary(empty.stderr);
    assert.equal(emptySummary.mode, "approvals");
    assert.equal(emptySummary.accepted, 0);
    assert.equal(emptySummary.outputWritten, false);
    const signaturesFile = join(directory, "recovered-signatures.json");
    const imported = await cli([
      "approval-publication-import",
      "--references",
      manifestFile,
      "--rpc-url",
      rpcUrl,
      "--out",
      signaturesFile,
    ]);
    const observed = z
      .object({
        proposal: z.unknown(),
        signatures: z.array(ownerSignatureSchema),
        inspection: z.object({ nonce: z.string(), nonceMatches: z.boolean() }),
        historyStatus: z.literal("rpc-consistent"),
        currentStateStatus: z.literal("observed"),
        evidence: z.unknown(),
      })
      .parse(JSON.parse(imported.stdout));
    assert.deepEqual(parseProposal(observed.proposal), expected);
    assert.equal(observed.signatures.length, 2);
    assert.equal(observed.inspection.nonceMatches, true);
    const reconstructedFile = join(directory, "reconstructed-proposal.json");
    await writeJson(reconstructedFile, observed.proposal);
    assert.deepEqual(
      new Set(observed.signatures.map((entry) => entry.owner)),
      new Set([first.address, second.address]),
    );
    const recipientBefore = await client.getBalance({ address: recipient });
    const privateKey = payer.getHdKey().privateKey;
    assert.ok(privateKey);
    const executed = await cli(
      [
        "execute",
        "--proposal",
        reconstructedFile,
        "--signatures",
        signaturesFile,
        "--rpc-url",
        rpcUrl,
        "--gas-limit",
        "1000000",
      ],
      toHex(privateKey),
    );
    const executionHash = z
      .object({ transactionHash: hash })
      .parse(JSON.parse(executed.stdout)).transactionHash;
    assertSafeExecutionReceipt(expected, "1.5.0", await mined(executionHash));
    assert.equal(await client.getBalance({ address: recipient }), recipientBefore + 1000n);
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    const staleFile = join(directory, "stale-signatures.json");
    const stale = JSON.parse(
      (
        await cli([
          "approval-publication-import",
          "--references",
          manifestFile,
          "--rpc-url",
          rpcUrl,
          "--out",
          staleFile,
        ])
      ).stdout,
    );
    assert.equal(
      z.object({ inspection: z.object({ nonceMatches: z.boolean() }) }).parse(stale).inspection
        .nonceMatches,
      false,
      "History survives consumption without readiness",
    );
    const scope = {
      chainId: 31337,
      safe,
      proposalPublisher,
      approvalPublisher,
      fromBlock: firstBlock.toString(),
      toBlock: lastBlock.toString(),
    };
    const cancelled = new AbortController();
    cancelOnReceipt = cancelled;
    const cancelClient = createPublicClient({
      ccipRead: false,
      cacheTime: 0,
      transport: http(readUrl, { retryCount: 0, fetchOptions: { signal: cancelled.signal } }),
    });
    const cancelStart = ledger.length;
    await assert.rejects(
      scanPublishedProposals(scope, cancelClient, {
        signal: cancelled.signal,
        yield: () => delay(0),
      }),
    );
    await delay(30);
    const cancelCalls = ledger.slice(cancelStart);
    assert.equal(
      cancelCalls.filter((call) => call.method === "eth_getTransactionReceipt").length,
      1,
      "Cancellation stops queued receipts",
    );
    const originalAnchorHash = hash.parse(
      (await client.getBlock({ blockNumber: lastBlock + 1n })).hash,
    );
    reorgOnReceipt = true;
    const reorgClient = createPublicClient({
      ccipRead: false,
      cacheTime: 0,
      transport: http(readUrl, { retryCount: 0 }),
    });
    const reorgScope = { ...scope, toBlock: (lastBlock + 1n).toString() };
    await assert.rejects(
      scanPublishedProposals(reorgScope, reorgClient, {
        signal: AbortSignal.timeout(30_000),
        yield: () => delay(0),
      }),
      (error: unknown) => error instanceof Error && /block changed/i.test(error.message),
      "Changed end anchor cannot report page coverage",
    );
    assert.ok(cancelled.signal.aborted);
    assert.ok(replacementAnchorHash);
    assert.notEqual(replacementAnchorHash, originalAnchorHash);
    assert.deepEqual(proxyErrors, []);
    const filters = ledger.filter((call) => call.method === "eth_getLogs");
    assert.equal(filters.length, 5, "One exact log query per explicit scan, with no auto crawl");
    const firstFilter = z
      .object({
        address: z.string(),
        fromBlock: z.string(),
        toBlock: z.string(),
        topics: z.array(hash),
      })
      .parse(filters[0]?.params[0]);
    assert.equal(firstFilter.address.toLowerCase(), proposalPublisher.toLowerCase());
    assert.equal(firstFilter.fromBlock, toHex(firstBlock));
    assert.equal(firstFilter.toBlock, toHex(lastBlock));
    assert.equal(firstFilter.topics.length, 2);
    assert.equal(firstFilter.topics[1], `0x${safe.slice(2).toLowerCase().padStart(64, "0")}`);
    const report = {
      scope:
        "Owned Anvil and official Safe1.5, public local test keys; no public-chain or publisher-attestation claim",
      safe,
      otherSafe,
      proposalPublisher,
      approvalPublisher,
      fromBlock: firstBlock.toString(),
      toBlock: lastBlock.toString(),
      originalsDeletedBeforeFreshProcesses: true,
      publicationTransactions: published,
      discoveredHashes: recovered.map((entry) => entry.proposal.safeTxHash),
      pageCoverage: page.coverage,
      rejected: page.rejected,
      duplicates: page.duplicates,
      selectedManifest: manifest,
      selectedSummary,
      zeroApprovalSummary: emptySummary,
      execution: {
        transactionHash: executionHash,
        observedRecipientIncrease: "1000",
        observedNonce: "1",
        laterReorgForNegativeWitness: true,
      },
      rangeAnchorReorg: {
        blockNumber: (lastBlock + 1n).toString(),
        originalHash: originalAnchorHash,
        replacementHash: replacementAnchorHash,
      },
      cancelCalls,
      readLedger: ledger,
      proxyErrors,
    };
    if (reportPath) await writeJson(reportPath, report);
    console.log(
      JSON.stringify(
        {
          result: "pass",
          discoveredProposals: recovered.length,
          recoveredApprovals: manifest.approvals.length,
          executionHash,
          reportPath,
        },
        null,
        2,
      ),
    );
  } finally {
    const activeProxy = proxy;
    if (activeProxy) {
      activeProxy.closeAllConnections();
      await new Promise<void>((done) => activeProxy.close(() => done()));
    }
    await stop(child);
    await rm(directory, { recursive: true, force: true });
  }
}
await main();
