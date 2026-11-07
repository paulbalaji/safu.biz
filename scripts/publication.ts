import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { z } from "zod";
import {
  assertSafeExecutionReceipt,
  attestSafeRuntime,
  createProposal,
  decodeProposalEnvelope,
  encodeProposalEnvelope,
  encodeProposalPublication,
  inspectProposal,
  ownerSignatureSchema,
  parseProposal,
  prepareSafeExecution,
  publicationReferenceSchema,
  proposalPublisherAbi,
  readPublishedProposal,
  recoverProposalPublication,
  safeAbi,
  safeTransactionArgs,
  SUPPORTED_SAFE_VERSIONS,
  type SafeProposal,
  type SafeVersion,
} from "@safu/core";
import { officialRuntimeFixture } from "./official-runtime-fixture.js";
import { stopOwnedProcess, trackOwnedProcess, type OwnedProcessHandle } from "./owned-process.js";
import { runOwnedCommand, stopOwnedCommands } from "./owned-command.js";

// Public Anvil development accounts. Never fund these keys on a public network.
const mnemonic = "test test test test test test test test test test test junk";
const deployer = mnemonicToAccount(mnemonic, { addressIndex: 0 });
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(mnemonic, { addressIndex }));
const recipient = mnemonicToAccount(mnemonic, { addressIndex: 4 }).address;
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
const factoryMethod =
  "function createProxyWithNonce(address singleton,bytes initializer,uint256 saltNonce) returns(address proxy)";
const factoryAbis = {
  legacy: parseAbi([factoryMethod, "event ProxyCreation(address proxy,address singleton)"]),
  indexed: parseAbi([
    factoryMethod,
    "event ProxyCreation(address indexed proxy,address singleton)",
  ]),
};
const wrapperAbi = parseAbi([
  "struct SafeTx { address to; uint256 value; bytes data; uint8 operation; uint256 safeTxGas; uint256 baseGas; uint256 gasPrice; address gasToken; address refundReceiver; uint256 nonce; }",
  "function publish(address publisher,address safe,bytes32 claimedHash,SafeTx transaction)",
]);
const hashSchema = z
  .string()
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const publicationOutput = z.object({
  reference: publicationReferenceSchema,
  evidence: z.unknown(),
  gasUsed: z.string(),
});

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
  return address.port;
}
function devKey(index: number): Hex {
  const key = mnemonicToAccount(mnemonic, { addressIndex: index }).getHdKey().privateKey;
  if (!key) throw new Error("No local development key");
  return toHex(key);
}
const ownedCliChildren = new Set<OwnedProcessHandle>();

async function cli(args: string[], key?: Hex, refusal?: RegExp) {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (key) env.SAFU_PRIVATE_KEY = key;
  const result = await runOwnedCommand(
    ownedCliChildren,
    process.execPath,
    [resolve("apps/cli/dist/index.js"), ...args],
    { env, timeoutMs: 30_000, maxOutputBytes: 3 * 1024 * 1024 },
  );
  if (refusal) {
    assert.equal(result.status, 1, "CLI should refuse the operation");
    assert.match(result.stderr, refusal);
  } else assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
  return result.stdout;
}
async function bytecode(path: string): Promise<Hex> {
  return z
    .object({
      bytecode: z.object({
        object: z
          .string()
          .regex(/^0x[0-9a-fA-F]+$/)
          .transform((value): Hex => `0x${value.slice(2)}`),
      }),
    })
    .parse(JSON.parse(await readFile(resolve(path), "utf8"))).bytecode.object;
}
function transactionValues(proposal: SafeProposal) {
  const tx = proposal.transaction;
  return {
    ...tx,
    value: BigInt(tx.value),
    safeTxGas: BigInt(tx.safeTxGas),
    baseGas: BigInt(tx.baseGas),
    gasPrice: BigInt(tx.gasPrice),
    nonce: BigInt(tx.nonce),
  };
}

async function main() {
  const reportPath = process.env.SAFU_PUBLICATION_REPORT;
  if (reportPath && !isAbsolute(reportPath))
    throw new Error("SAFU_PUBLICATION_REPORT must be absolute");
  const directory = await mkdtemp(join(tmpdir(), "safu-publication-"));
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const child = spawn(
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
      "--silent",
    ],
    { stdio: "ignore" },
  );
  const ownedAnvil = trackOwnedProcess(child, "child");
  let startupError: Error | undefined;
  child.on("error", (error: Error) => {
    startupError = error;
  });
  const client = createPublicClient({
    ccipRead: false,
    transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }),
  });
  const wallet = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }),
  });
  const control = createTestClient({
    chain: foundry,
    mode: "anvil",
    transport: http(rpcUrl, { timeout: 5000, retryCount: 0 }),
  });
  const matrix: unknown[] = [];
  const gasRows: unknown[] = [];
  try {
    const deadline = Date.now() + 10_000;
    async function waitForAnvil(): Promise<void> {
      if (startupError) throw startupError;
      try {
        assert.equal(await client.getChainId(), 31337);
      } catch {
        if (Date.now() > deadline) throw new Error("Owned Anvil did not start");
        await delay(100);
        return waitForAnvil();
      }
    }
    await waitForAnvil();
    async function deploy(path: string): Promise<Address> {
      const receipt = await client.waitForTransactionReceipt({
        hash: await wallet.deployContract({
          abi: [],
          bytecode: await bytecode(path),
          gas: 5_000_000n,
        }),
      });
      assert.equal(receipt.status, "success");
      if (!receipt.contractAddress) throw new Error("No deployment address");
      return getAddress(receipt.contractAddress);
    }
    const publisher = await deploy("contracts/out/ProposalPublisher.sol/ProposalPublisher.json");
    const wrapper = await deploy("contracts/out/ProposalPublisher.t.sol/PublicationWrapper.json");
    let lastProposal: SafeProposal | undefined;
    async function checkVariant(version: SafeVersion, layer: "base" | "L2") {
      const prefix = version === "1.3.0" ? "GnosisSafe" : "Safe";
      const officialRuntime =
        version === "1.4.0" ? undefined : await officialRuntimeFixture(version, layer);
      function artifact(name: string) {
        return `contracts/out/releases/${version}/${name}.sol/${name}.json`;
      }
      const singleton = await deploy(artifact(`${prefix}${layer === "L2" ? "L2" : ""}`));
      if (officialRuntime) {
        await control.setCode({ address: singleton, bytecode: officialRuntime.singleton.runtime });
        await control.mine({ blocks: 1 });
        assert.equal(
          keccak256((await client.getCode({ address: singleton })) ?? "0x"),
          officialRuntime.singleton.runtimeCodeHash,
        );
      }
      const factory = await deploy(artifact(`${prefix}ProxyFactory`));
      const factoryAbi = version === "1.3.0" ? factoryAbis.legacy : factoryAbis.indexed;
      const initializer = encodeFunctionData({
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
      });
      const creation = await client.waitForTransactionReceipt({
        hash: await wallet.writeContract({
          address: factory,
          abi: factoryAbi,
          functionName: "createProxyWithNonce",
          args: [singleton, initializer, BigInt(matrix.length)],
        }),
      });
      const [created] = parseEventLogs({
        abi: factoryAbi,
        eventName: "ProxyCreation",
        logs: creation.logs.filter((log) => getAddress(log.address) === factory),
      });
      if (!created) throw new Error("Missing release proxy event");
      const safe = getAddress(created.args.proxy);
      if (officialRuntime) {
        const beforeRuntimeInstall = await Promise.all([
          client.readContract({ address: safe, abi: safeAbi, functionName: "VERSION" }),
          client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
          client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
          client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
          client.getStorageAt({ address: safe, slot: "0x0" }),
        ]);
        await control.setCode({ address: safe, bytecode: officialRuntime.proxy.runtime });
        await control.mine({ blocks: 1 });
        assert.deepEqual(
          await Promise.all([
            client.readContract({ address: safe, abi: safeAbi, functionName: "VERSION" }),
            client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
            client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
            client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
            client.getStorageAt({ address: safe, slot: "0x0" }),
          ]),
          beforeRuntimeInstall,
          "Official proxy runtime installation must preserve initialized Safe state",
        );
        const attestation = await attestSafeRuntime({
          client,
          safe,
          expectedVersion: version,
          blockNumber: await client.getBlockNumber({ cacheTime: 0 }),
        });
        assert.equal(attestation.proxyCodeHash, officialRuntime.proxy.runtimeCodeHash);
        assert.equal(attestation.singleton, singleton);
        assert.equal(attestation.singletonCodeHash, officialRuntime.singleton.runtimeCodeHash);
        assert.equal(attestation.variant, layer === "L2" ? "SafeL2" : "Safe");
      }
      await client.waitForTransactionReceipt({
        hash: await wallet.sendTransaction({ to: safe, value: parseEther("0.1") }),
      });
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
      const before = await inspectProposal(proposal, client);
      assert.equal(before.owners.includes(deployer.address), false, "Publisher must be a nonowner");
      const original = join(directory, `${version}-${layer}-original.json`);
      await writeFile(original, JSON.stringify(proposal));
      const published = publicationOutput.parse(
        JSON.parse(
          await cli(
            [
              "publication-publish",
              "--proposal",
              original,
              "--publisher",
              publisher,
              "--rpc-url",
              rpcUrl,
            ],
            devKey(0),
          ),
        ),
      );
      const after = await inspectProposal(proposal, client);
      assert.deepEqual(
        { ...after, blockNumber: 0n },
        { ...before, blockNumber: 0n },
        "Publication must not alter Safe state",
      );
      assert.equal(await client.getBalance({ address: safe }), parseEther("0.1"));
      assert.deepEqual(
        await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), 0n],
        }),
        proposal.safeTxHash,
      );
      const allFields = createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to: recipient,
          value: ((1n << 255n) + 7n).toString(),
          data: "0x00010203ff",
          operation: 1,
          safeTxGas: "19",
          baseGas: "23",
          gasPrice: "29",
          gasToken: publisher,
          refundReceiver: deployer.address,
          nonce: "31",
        },
      });
      const decodedAllFields = decodeProposalEnvelope(encodeProposalEnvelope(allFields));
      assert.deepEqual(decodedAllFields, allFields);
      assert.equal(
        await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(decodedAllFields.transaction), 31n],
        }),
        decodedAllFields.safeTxHash,
      );
      await rm(original);
      const imported = join(directory, `${version}-${layer}-imported.json`);
      await cli([
        "publication-import",
        "--chain-id",
        "31337",
        "--publisher",
        publisher,
        "--transaction-hash",
        published.reference.transactionHash,
        "--log-index",
        String(published.reference.logIndex),
        "--rpc-url",
        rpcUrl,
        "--out",
        imported,
      ]);
      assert.deepEqual(parseProposal(JSON.parse(await readFile(imported, "utf8"))), proposal);
      const evidence = join(directory, `${version}-${layer}-evidence.json`);
      await writeFile(evidence, JSON.stringify(published.evidence));
      const recovered = join(directory, `${version}-${layer}-offline.json`);
      const offline = z
        .object({ historyStatus: z.literal("unverified-offline") })
        .parse(
          JSON.parse(
            await cli(["publication-recover", "--evidence", evidence, "--out", recovered]),
          ),
        );
      assert.equal(offline.historyStatus, "unverified-offline");
      assert.deepEqual(parseProposal(JSON.parse(await readFile(recovered, "utf8"))), proposal);
      const signatureFiles = [1, 2].map((index) =>
        join(directory, `${version}-${layer}-owner${index}.json`),
      );
      const signatures = await signatureFiles.reduce<
        Promise<z.infer<typeof ownerSignatureSchema>[]>
      >(async (previous, file, index) => {
        const entries = await previous;
        await cli(
          ["sign", "--proposal", recovered, "--rpc-url", rpcUrl, "--out", file],
          devKey(index + 1),
        );
        entries.push(
          ...z.array(ownerSignatureSchema).parse(JSON.parse(await readFile(file, "utf8"))),
        );
        return entries;
      }, Promise.resolve<z.infer<typeof ownerSignatureSchema>[]>([]));
      const signatureFile = join(directory, `${version}-${layer}-signatures.json`);
      const approvals = signatures.reverse();
      await writeFile(signatureFile, JSON.stringify(approvals));
      const balance = await client.getBalance({ address: recipient });
      const executionArguments = [
        "--proposal",
        recovered,
        "--signatures",
        signatureFile,
        "--rpc-url",
        rpcUrl,
      ];
      const execution = officialRuntime
        ? z
            .object({ status: z.literal("included"), transactionHash: hashSchema })
            .parse(JSON.parse(await cli(["execute", ...executionArguments], devKey(0))))
        : await (async () => {
            const stateBeforeRefusal = await Promise.all([
              client.getTransactionCount({ address: deployer.address }),
              client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
              client.getBalance({ address: safe }),
              client.getBalance({ address: recipient }),
            ]);
            const unsupported = /unsupported Safe runtime attestation context/;
            await cli(["simulate", ...executionArguments], devKey(0), unsupported);
            await cli(["execute", ...executionArguments], devKey(0), unsupported);
            assert.deepEqual(
              await Promise.all([
                client.getTransactionCount({ address: deployer.address }),
                client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
                client.getBalance({ address: safe }),
                client.getBalance({ address: recipient }),
              ]),
              stateBeforeRefusal,
              "Safe 1.4.0 CLI refusal must not submit or alter state",
            );
            const prepared = await prepareSafeExecution(
              proposal,
              approvals,
              client,
              deployer.address,
            );
            const transactionHash = await wallet.sendTransaction({
              to: safe,
              data: prepared.data,
              gas: prepared.gas,
              gasPrice: prepared.gasPrice,
              value: 0n,
              type: "legacy",
            });
            const receipt = await client.waitForTransactionReceipt({ hash: transactionHash });
            assertSafeExecutionReceipt(proposal, version, receipt);
            return { status: "included" as const, transactionHash };
          })();
      assert.equal(await client.getBalance({ address: recipient }), balance + 1000n);
      assert.equal(
        await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
        1n,
      );
      matrix.push({
        version,
        layer,
        publisher,
        safe,
        safeTxHash: proposal.safeTxHash,
        publicationTransactionHash: published.reference.transactionHash,
        publicationGas: published.gasUsed,
        executionTransactionHash: execution.transactionHash,
        executionPath: officialRuntime ? "attested-cli" : "compiled-contract-oracle",
        nonce: "1",
      });
      lastProposal = proposal;
    }
    const variants = SUPPORTED_SAFE_VERSIONS.flatMap((version) =>
      (["base", "L2"] as const).map((layer) => ({ version, layer })),
    );
    async function nextVariant(index: number): Promise<void> {
      const variant = variants[index];
      if (!variant) return;
      await checkVariant(variant.version, variant.layer);
      return nextVariant(index + 1);
    }
    await nextVariant(0);
    if (!lastProposal) throw new Error("Release matrix was empty");

    // Recovery through an arbitrary caller does not depend on its top-level input.
    const wrapperReceipt = await client.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        address: wrapper,
        abi: wrapperAbi,
        functionName: "publish",
        args: [
          publisher,
          lastProposal.safe,
          lastProposal.safeTxHash,
          transactionValues(lastProposal),
        ],
      }),
    });
    const [wrapped] = parseEventLogs({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      logs: wrapperReceipt.logs,
    });
    if (!wrapped) throw new Error("Missing wrapper publication");
    const wrappedRecovered = await readPublishedProposal(
      {
        chainId: 31337,
        publisher,
        transactionHash: wrapperReceipt.transactionHash,
        logIndex: wrapped.logIndex,
      },
      client,
    );
    assert.deepEqual(wrappedRecovered.proposal, lastProposal);
    assert.equal(
      wrappedRecovered.inspection.nonceMatches,
      false,
      "Consumed proposal must remain recoverable",
    );
    assert.notEqual(
      (await client.getTransaction({ hash: wrapperReceipt.transactionHash })).to,
      publisher,
    );
    const future = createProposal({
      chainId: 31337,
      safe: lastProposal.safe,
      transaction: { ...lastProposal.transaction, nonce: "999" },
    });
    const futureHash = await wallet.sendTransaction({
      to: publisher,
      data: encodeProposalPublication(future),
      gas: 16_777_216n,
    });
    const futureReceipt = await client.waitForTransactionReceipt({ hash: futureHash });
    const [futureEvent] = parseEventLogs({
      abi: proposalPublisherAbi,
      eventName: "ProposalPublished",
      logs: futureReceipt.logs,
    });
    if (!futureEvent) throw new Error("Missing future publication");
    assert.deepEqual(
      (
        await readPublishedProposal(
          {
            chainId: 31337,
            publisher,
            transactionHash: futureHash,
            logIndex: futureEvent.logIndex,
          },
          client,
        )
      ).proposal,
      future,
    );
    const falseHash = await wallet.writeContract({
      address: publisher,
      abi: proposalPublisherAbi,
      functionName: "publishV1",
      args: [future.safe, `0x${"00".repeat(32)}`, transactionValues(future)],
    });
    const falseReceipt = await client.waitForTransactionReceipt({ hash: falseHash });
    assert.equal(
      falseReceipt.status,
      "success",
      "Publisher deliberately accepts false claimed hashes",
    );
    const falseLog = falseReceipt.logs[0];
    if (!falseLog) throw new Error("Missing false-hash publication");
    assert.throws(() =>
      recoverProposalPublication({
        reference: {
          chainId: 31337,
          publisher,
          transactionHash: falseHash,
          logIndex: falseLog.logIndex,
        },
        receipt: falseReceipt,
        block: { hash: falseReceipt.blockHash, number: falseReceipt.blockNumber },
      }),
    );

    async function measure(label: string, proposal: SafeProposal) {
      const data = encodeProposalPublication(proposal);
      const hash = await wallet.sendTransaction({ to: publisher, data, gas: 16_777_216n });
      const receipt = await client.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      const [event] = parseEventLogs({
        abi: proposalPublisherAbi,
        eventName: "ProposalPublished",
        logs: receipt.logs,
      });
      if (!event) throw new Error("Missing measured publication event");
      assert.deepEqual(decodeProposalEnvelope(event.args.envelope), proposal);
      assert.equal(event.args.envelope, encodeProposalEnvelope(proposal));
      const bytes = Buffer.from(data.slice(2), "hex");
      const zero = bytes.reduce((count, byte) => count + (byte === 0 ? 1 : 0), 0);
      const floor = 21_000n + 10n * BigInt(zero + 4 * (bytes.length - zero));
      assert.ok(receipt.gasUsed >= floor);
      gasRows.push({
        label,
        innerBytes: (proposal.transaction.data.length - 2) / 2,
        envelopeBytes: (event.args.envelope.length - 2) / 2,
        transactionBytes: bytes.length,
        zeroBytes: zero,
        nonzeroBytes: bytes.length - zero,
        dataFloor: floor.toString(),
        gasUsed: receipt.gasUsed.toString(),
        gasLimit: "16777216",
        transactionHash: hash,
        envelopeHash: keccak256(event.args.envelope),
      });
    }
    await measure("empty", lastProposal);
    const samples: { label: string; proposal: SafeProposal }[] = [];
    for (const size of [1024, 8192, 32768, 131072]) {
      const shaped = encodeAbiParameters(
        [{ type: "uint256[]" }],
        [Array.from({ length: (size - 64) / 32 }, (_, index) => BigInt(index))],
      );
      const entropy = toHex(
        Buffer.concat(
          Array.from({ length: size / 32 }, (_, index) =>
            createHash("sha256").update(`safu-publication-${index}`).digest(),
          ),
        ),
      );
      for (const [kind, data] of [
        ["abi-shaped", shaped],
        ["high-entropy", entropy],
      ] as const)
        samples.push({
          label: `${kind}-${size}`,
          proposal: createProposal({
            chainId: 31337,
            safe: lastProposal.safe,
            transaction: { ...lastProposal.transaction, data },
          }),
        });
    }
    async function nextSample(index: number): Promise<void> {
      const sample = samples[index];
      if (!sample) return;
      await measure(sample.label, sample.proposal);
      return nextSample(index + 1);
    }
    await nextSample(0);
    const samplePath = process.env.SAFU_PUBLICATION_SAMPLE;
    if (samplePath) {
      const sample = parseProposal(JSON.parse(await readFile(samplePath, "utf8")));
      // Preserve all ten original public fields, explicitly rebinding only the local domain.
      await measure(
        "external-public-sample-local-domain",
        createProposal({
          chainId: 31337,
          safe: lastProposal.safe,
          transaction: sample.transaction,
        }),
      );
    }
    const report = {
      schemaVersion: "safu.local-publication-witness.v1",
      localOnly: true,
      hardfork: "osaka",
      node: process.version,
      compiler: "0.8.30",
      releaseCompiler: "0.7.6",
      publisherSourceSha256: createHash("sha256")
        .update(await readFile("contracts/src/ProposalPublisher.sol"))
        .digest("hex"),
      matrix,
      securityChecks: [
        "Nonowner publication does not alter Safe nonce/owners/quorum/balances",
        "Every release reconstructs from real logs after deleting the original proposal and retains genuine owner-signature execution: six through the attested CLI and two Safe1.4.0 variants through the compiled contract oracle after CLI refusal",
        "Offline evidence recovery explicitly leaves history unverified",
        "Wrapper, duplicate, consumed and future publication remains recoverable",
        "False claimed Safe hash is published but client rejects it",
      ],
      gasRows,
      limitations: [
        "Local receipts only, no public deployment or fee quote",
        "Anvil1.5 does not enforce EIP7825 admission itself; every measured gas limit explicitly capped",
        "No broad history scanning, approval publication, receipt proofs, or finality guarantee",
        "Optional external sample keeps ten fields but rebinds chain and Safe locally",
      ],
    };
    if (reportPath) await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    try {
      await stopOwnedCommands(ownedCliChildren);
    } finally {
      await stopOwnedProcess(ownedAnvil);
    }
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
