import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createWalletClient,
  createTestClient,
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
  createSafeCancellationProposal,
  encodeExecuteTransaction,
  ownerSignatureSchema,
  parseProposal,
  prepareSafeExecution,
  proposalInspectionSchema,
  safeAbi,
  safeTransactionArgs,
  safeTypedData,
  SUPPORTED_SAFE_VERSIONS,
  simulatePackedSafeExecution,
  validateAndPackSignatures,
  type OwnerSignature,
  type SafeProposal,
  type SafeVersion,
} from "@safu/core";
import { connect } from "../apps/cli/src/runtime.js";

// Public local development mnemonic. These accounts must never hold real assets.
const DEV_MNEMONIC = "test test test test test test test test test test test junk";
const deployer = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 0 });
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex }));
const recipient = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 4 }).address;
const variants = SUPPORTED_SAFE_VERSIONS.flatMap((version) => [
  { version, layer: "base" as const },
  { version, layer: "L2" as const },
]);
const setupAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver)",
]);
const factoryMethods =
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)";
const legacyFactoryAbi = parseAbi([
  factoryMethods,
  "event ProxyCreation(address proxy, address singleton)",
]);
const indexedFactoryAbi = parseAbi([
  factoryMethods,
  "event ProxyCreation(address indexed proxy, address singleton)",
]);

const runtimeProvenanceSchema = z.object({
  runtimes: z.array(
    z.object({
      version: z.enum(["1.3.0", "1.4.1", "1.5.0"]),
      contract: z.enum([
        "GnosisSafe",
        "GnosisSafeL2",
        "GnosisSafeProxy",
        "Safe",
        "SafeL2",
        "SafeProxy",
      ]),
      runtimeBytes: z.number().int().positive(),
      runtimeCodeHash: z.string().regex(/^0x[a-f0-9]{64}$/),
      artifactSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
});
const officialArtifactSchema = z.object({
  contractName: z.string().min(1),
  deployedBytecode: z.string().regex(/^0x(?:[0-9a-fA-F]{2})+$/),
});

type OfficialRuntimeFixture = {
  singleton: Hex;
  singletonCodeHash: Hex;
  proxy: Hex;
  proxyCodeHash: Hex;
};

async function officialRuntimeFixture(
  version: Exclude<SafeVersion, "1.4.0">,
  layer: "base" | "L2",
): Promise<OfficialRuntimeFixture> {
  const prefix = version === "1.3.0" ? "GnosisSafe" : "Safe";
  const singletonContract = `${prefix}${layer === "L2" ? "L2" : ""}`;
  const proxyContract = `${prefix}Proxy`;
  const provenance = runtimeProvenanceSchema.parse(
    JSON.parse(await readFile(resolve("docs/contracts-runtime-provenance.json"), "utf8")),
  );
  async function readArtifact(contract: string) {
    const entry = provenance.runtimes.find(
      (candidate) => candidate.version === version && candidate.contract === contract,
    );
    if (!entry) throw new Error(`Missing official ${version} ${contract} provenance`);
    const path = resolve(`contracts/artifacts/safe-${version}/${contract}.json`);
    const bytes = await readFile(path);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      entry.artifactSha256,
      `Official ${version} ${contract} artifact provenance`,
    );
    const artifact = officialArtifactSchema.parse(JSON.parse(bytes.toString("utf8")));
    assert.equal(artifact.contractName, contract);
    const runtime: Hex = `0x${artifact.deployedBytecode.slice(2)}`;
    assert.equal((runtime.length - 2) / 2, entry.runtimeBytes);
    assert.equal(keccak256(runtime), entry.runtimeCodeHash);
    return { runtime, codeHash: entry.runtimeCodeHash as Hex };
  }
  const [singleton, proxy] = await Promise.all([
    readArtifact(singletonContract),
    readArtifact(proxyContract),
  ]);
  return {
    singleton: singleton.runtime,
    singletonCodeHash: singleton.codeHash,
    proxy: proxy.runtime,
    proxyCodeHash: proxy.codeHash,
  };
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Local port reservation failed");
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return address.port;
}

async function rpcLedgerProxy(upstream: string) {
  const methods: string[] = [];
  let failure: Error | undefined;
  const server = createHttpServer(async (request, response) => {
    try {
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/");
      let bytes = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.byteLength;
        assert.ok(bytes <= 1_048_576, "RPC fixture request exceeds 1 MiB");
        chunks.push(buffer);
      }
      const body = Buffer.concat(chunks);
      const packet: unknown = JSON.parse(body.toString("utf8"));
      const requests = z
        .union([
          z.object({ method: z.string().min(1) }),
          z
            .array(z.object({ method: z.string().min(1) }))
            .min(1)
            .max(32),
        ])
        .parse(packet);
      for (const entry of Array.isArray(requests) ? requests : [requests])
        methods.push(entry.method);
      assert.ok(methods.length <= 4096, "RPC fixture request ledger exceeded");
      const upstreamResponse = await fetch(upstream, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(upstreamResponse.status, 200);
      const declared = Number(upstreamResponse.headers.get("content-length"));
      assert.ok(!Number.isFinite(declared) || declared <= 1_048_576);
      if (!upstreamResponse.body) throw new Error("RPC fixture response body is missing");
      const outputChunks: Buffer[] = [];
      let outputBytes = 0;
      for await (const chunk of upstreamResponse.body) {
        const buffer = Buffer.from(chunk);
        outputBytes += buffer.byteLength;
        assert.ok(outputBytes <= 1_048_576, "RPC fixture response exceeds 1 MiB");
        outputChunks.push(buffer);
      }
      const output = Buffer.concat(outputChunks);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(output);
    } catch (error) {
      failure ??= error instanceof Error ? error : new Error("RPC fixture bridge failed");
      if (!response.headersSent) response.writeHead(502, { "content-type": "text/plain" });
      response.end("RPC fixture bridge refused");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("RPC proxy failed to bind");
  return {
    rpcUrl: `http://127.0.0.1:${address.port}`,
    methods,
    assertHealthy: () => {
      if (failure) throw failure;
    },
    close: () =>
      new Promise<void>((resolveClose, reject) =>
        server.close((error) => (error ? reject(error) : resolveClose())),
      ),
  };
}

function developmentKey(index: number): Hex {
  const key = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: index }).getHdKey().privateKey;
  if (!key) throw new Error("Local development key is unavailable");
  return toHex(key);
}

async function cli(arguments_: string[], options: { key?: Hex; refusal?: RegExp } = {}) {
  const environment = { ...process.env };
  delete environment.SAFU_PRIVATE_KEY;
  if (options.key) environment.SAFU_PRIVATE_KEY = options.key;
  const child = spawn(process.execPath, [resolve("apps/cli/dist/index.js"), ...arguments_], {
    env: environment,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  let outputBytes = 0;
  let failure: Error | undefined;
  const capture = (target: "stdout" | "stderr", chunk: Buffer) => {
    outputBytes += chunk.byteLength;
    if (outputBytes > 2 * 1024 * 1024) {
      failure ??= new Error("CLI fixture output exceeded 2 MiB");
      child.kill("SIGKILL");
      return;
    }
    if (target === "stdout") stdout += chunk.toString("utf8");
    else stderr += chunk.toString("utf8");
  };
  child.stdout.on("data", (chunk: Buffer) => capture("stdout", chunk));
  child.stderr.on("data", (chunk: Buffer) => capture("stderr", chunk));
  const timer = setTimeout(() => {
    failure ??= new Error("CLI fixture exceeded 30 seconds");
    child.kill("SIGKILL");
  }, 30_000);
  const result = await new Promise<{ status: number | null }>((resolveResult, reject) => {
    child.once("error", reject);
    child.once("close", (status) => resolveResult({ status }));
  }).finally(() => clearTimeout(timer));
  if (failure) throw failure;
  if (options.refusal) {
    assert.equal(result.status, 1, "CLI should refuse the operation");
    assert.match(stderr, options.refusal);
  } else assert.equal(result.status, 0, `CLI failed: ${stderr}`);
  return stdout;
}

async function releaseBytecode(version: SafeVersion, contract: string): Promise<Hex> {
  const path = resolve("contracts/out/releases", version, `${contract}.sol`, `${contract}.json`);
  const artifact = z
    .object({ bytecode: z.object({ object: z.string().regex(/^0x[0-9a-fA-F]+$/) }) })
    .parse(JSON.parse(await readFile(path, "utf8")));
  return `0x${artifact.bytecode.object.slice(2)}`;
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "safu-safe-versions-"));
  const port = await freePort();
  const anvilRpcUrl = `http://127.0.0.1:${port}`;
  const anvil = spawn(
    "anvil",
    ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
    { stdio: "ignore" },
  );
  let startupError: Error | undefined;
  anvil.on("error", (error: Error) => {
    startupError = error;
  });
  const client = connect(anvilRpcUrl);
  const wallet = createWalletClient({
    account: deployer,
    chain: foundry,
    transport: http(anvilRpcUrl),
  });
  const control = createTestClient({
    chain: foundry,
    mode: "anvil",
    transport: http(anvilRpcUrl, { retryCount: 0 }),
  });
  let bridge: Awaited<ReturnType<typeof rpcLedgerProxy>> | undefined;
  const results: {
    version: SafeVersion;
    layer: string;
    safe: Address;
    safeTxHash: Hex;
    transactionHash: Hex;
    nonce: string;
    gasUsed: string;
    approvals: "typed" | "mixed" | "native-only";
    nativeV: number[];
    executionPath: "attested-cli" | "compiled-contract-oracle";
  }[] = [];
  const cancellationResults: {
    version: SafeVersion;
    layer: string;
    safe: Address;
    targetHash: Hex;
    cancellationHash: Hex;
    cancellationTransactionHash: Hex;
    reverseSafe: Address;
    ordinaryFirstHash: Hex;
    reverseCancellationHash: Hex;
    queuedTargetHash: Hex;
    queuedCancellationHash: Hex;
    predecessorHash: Hex;
    queuedCancellationTransactionHash: Hex;
    finalNonce: string;
  }[] = [];
  const observedNativeV = new Set<number>();
  try {
    const deadline = Date.now() + 10_000;
    async function waitForAnvil(): Promise<void> {
      if (startupError) throw startupError;
      try {
        assert.equal(await client.getChainId(), 31337);
      } catch {
        if (Date.now() > deadline) throw new Error("Local Anvil did not start");
        await delay(100);
        return waitForAnvil();
      }
    }
    await waitForAnvil();
    const rpcBridge = await rpcLedgerProxy(anvilRpcUrl);
    bridge = rpcBridge;
    const rpcUrl = rpcBridge.rpcUrl;

    async function deploy(version: SafeVersion, name: string): Promise<Address> {
      const hash = await wallet.deployContract({
        abi: [],
        bytecode: await releaseBytecode(version, name),
      });
      const receipt = await client.waitForTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      if (!receipt.contractAddress)
        throw new Error("Release deployment returned no contract address");
      return getAddress(receipt.contractAddress);
    }

    async function checkVariant(variant: (typeof variants)[number], index: number) {
      const prefix = variant.version === "1.3.0" ? "GnosisSafe" : "Safe";
      const officialRuntime =
        variant.version === "1.4.0"
          ? undefined
          : await officialRuntimeFixture(variant.version, variant.layer);
      const singleton = await deploy(
        variant.version,
        `${prefix}${variant.layer === "L2" ? "L2" : ""}`,
      );
      if (officialRuntime) {
        await control.setCode({ address: singleton, bytecode: officialRuntime.singleton });
        await control.mine({ blocks: 1 });
        assert.equal(
          keccak256((await client.getCode({ address: singleton })) ?? "0x"),
          officialRuntime.singletonCodeHash,
        );
      }
      const factory = await deploy(variant.version, `${prefix}ProxyFactory`);
      const factoryAbi = variant.version === "1.3.0" ? legacyFactoryAbi : indexedFactoryAbi;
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
      async function createOwnedSafe(salt: bigint): Promise<Address> {
        const hash = await wallet.writeContract({
          address: factory,
          abi: factoryAbi,
          functionName: "createProxyWithNonce",
          args: [singleton, initializer, salt],
        });
        const creation = await client.waitForTransactionReceipt({ hash });
        assert.equal(creation.status, "success");
        const [event] = parseEventLogs({
          abi: factoryAbi,
          logs: creation.logs.filter((entry) => getAddress(entry.address) === factory),
          eventName: "ProxyCreation",
        });
        if (!event)
          throw new Error("Release factory did not emit its expected ProxyCreation event");
        const created = getAddress(event.args.proxy);
        if (officialRuntime) {
          const before = await Promise.all([
            client.readContract({ address: created, abi: safeAbi, functionName: "VERSION" }),
            client.readContract({ address: created, abi: safeAbi, functionName: "getOwners" }),
            client.readContract({ address: created, abi: safeAbi, functionName: "getThreshold" }),
            client.readContract({ address: created, abi: safeAbi, functionName: "nonce" }),
            client.getStorageAt({ address: created, slot: "0x0" }),
          ]);
          await control.setCode({ address: created, bytecode: officialRuntime.proxy });
          await control.mine({ blocks: 1 });
          const after = await Promise.all([
            client.readContract({ address: created, abi: safeAbi, functionName: "VERSION" }),
            client.readContract({ address: created, abi: safeAbi, functionName: "getOwners" }),
            client.readContract({ address: created, abi: safeAbi, functionName: "getThreshold" }),
            client.readContract({ address: created, abi: safeAbi, functionName: "nonce" }),
            client.getStorageAt({ address: created, slot: "0x0" }),
          ]);
          assert.deepEqual(
            after,
            before,
            "Runtime installation must preserve initialized Safe state",
          );
          const blockNumber = await client.getBlockNumber();
          const attestation = await attestSafeRuntime({
            client,
            safe: created,
            expectedVersion: variant.version,
            blockNumber,
          });
          assert.equal(attestation.proxyCodeHash, officialRuntime.proxyCodeHash);
          assert.equal(attestation.singleton, singleton);
          assert.equal(attestation.singletonCodeHash, officialRuntime.singletonCodeHash);
          assert.equal(attestation.variant, variant.layer === "L2" ? "SafeL2" : "Safe");
        }
        const funding = await client.waitForTransactionReceipt({
          hash: await wallet.sendTransaction({ to: created, value: parseEther("1") }),
        });
        assert.equal(funding.status, "success");
        return created;
      }
      const safe = await createOwnedSafe(BigInt(index));
      async function checkApprovals(mode: "typed" | "mixed" | "native-only", nonceValue: number) {
        const stem = join(directory, `${variant.version}-${variant.layer}-${mode}`);
        const proposalFile = `${stem}-proposal.json`;
        await cli([
          "propose",
          "--chain-id",
          "31337",
          "--safe",
          safe,
          "--to",
          recipient,
          "--value",
          parseEther("0.01").toString(),
          "--nonce",
          String(nonceValue),
          "--out",
          proposalFile,
        ]);
        const proposal = parseProposal(JSON.parse(await readFile(proposalFile, "utf8")));
        const inspection = proposalInspectionSchema.parse(
          JSON.parse(await cli(["inspect", "--proposal", proposalFile, "--rpc-url", rpcUrl])),
        );
        assert.equal(inspection.version, variant.version);
        assert.equal(inspection.contractHash, proposal.safeTxHash);
        assert.equal(inspection.nonceMatches, true);
        const firstSignatureFile = `${stem}-owner-one.json`;
        const secondSignatureFile = `${stem}-owner-two.json`;
        await cli(
          ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", firstSignatureFile],
          {
            key: developmentKey(1),
          },
        );
        await cli(
          ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", secondSignatureFile],
          {
            key: developmentKey(2),
          },
        );
        let first = z
          .array(ownerSignatureSchema)
          .parse(JSON.parse(await readFile(firstSignatureFile, "utf8")));
        let second = z
          .array(ownerSignatureSchema)
          .parse(JSON.parse(await readFile(secondSignatureFile, "utf8")));
        assert.ok(
          [...first, ...second].every((entry) => /1[bc]$/.test(entry.signature)),
          "CLI sign stays EIP-712-only",
        );
        async function nativeApproval(ownerIndex: number) {
          const owner = owners[ownerIndex];
          if (!owner) throw new Error("Missing local fixture owner");
          const raw = await owner.signMessage({ message: { raw: proposal.safeTxHash } });
          const signature: Hex = `0x${raw.slice(2, -2)}${(Number.parseInt(raw.slice(-2), 16) + 4).toString(16)}`;
          const entry = ownerSignatureSchema.parse({ owner: owner.address, signature });
          observedNativeV.add(Number.parseInt(signature.slice(-2), 16));
          return entry;
        }
        if (mode === "native-only") first = [await nativeApproval(0)];
        if (mode !== "typed") second = [await nativeApproval(1)];
        // The only conversion is fixture generation of Safe's native v. All readers,
        // exporters, packing and sends below must preserve these original bytes.
        await writeFile(firstSignatureFile, JSON.stringify(first), { mode: 0o600 });
        await writeFile(secondSignatureFile, JSON.stringify(second), { mode: 0o600 });
        const signaturesFile = `${stem}-approvals.json`;
        await writeFile(signaturesFile, JSON.stringify([...second, ...first]), { mode: 0o600 });
        await cli(
          [
            "sign",
            "--proposal",
            proposalFile,
            "--rpc-url",
            rpcUrl,
            "--out",
            `${stem}-nonowner.json`,
          ],
          { key: developmentKey(4), refusal: /not a current Safe owner/ },
        );
        await cli(
          [
            "simulate",
            "--proposal",
            proposalFile,
            "--signatures",
            firstSignatureFile,
            "--rpc-url",
            rpcUrl,
          ],
          { key: developmentKey(0), refusal: /Insufficient signatures/ },
        );
        if (officialRuntime) {
          await cli(
            [
              "simulate",
              "--proposal",
              proposalFile,
              "--signatures",
              signaturesFile,
              "--rpc-url",
              rpcUrl,
            ],
            { key: developmentKey(0) },
          );
        } else {
          const requestStart = rpcBridge.methods.length;
          const stateBefore = await Promise.all([
            client.getTransactionCount({ address: deployer.address }),
            client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
            client.getBalance({ address: safe }),
            client.getBalance({ address: recipient }),
          ]);
          const unsupported = /unsupported Safe runtime attestation context/;
          await cli(
            [
              "simulate",
              "--proposal",
              proposalFile,
              "--signatures",
              signaturesFile,
              "--rpc-url",
              rpcUrl,
            ],
            { key: developmentKey(0), refusal: unsupported },
          );
          await cli(
            [
              "execute",
              "--proposal",
              proposalFile,
              "--signatures",
              signaturesFile,
              "--rpc-url",
              rpcUrl,
            ],
            { key: developmentKey(0), refusal: unsupported },
          );
          const refusedMethods = rpcBridge.methods.slice(requestStart);
          assert.ok(!refusedMethods.includes("eth_estimateGas"));
          assert.ok(!refusedMethods.some((method) => method.startsWith("eth_send")));
          assert.deepEqual(
            await Promise.all([
              client.getTransactionCount({ address: deployer.address }),
              client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
              client.getBalance({ address: safe }),
              client.getBalance({ address: recipient }),
            ]),
            stateBefore,
            "Unsupported CLI execution must not change payer, Safe, or recipient state",
          );
        }
        const expectedRecords = [...first, ...second].sort((a, b) =>
          BigInt(a.owner) < BigInt(b.owner) ? -1 : 1,
        );
        const expectedPacked: Hex = `0x${expectedRecords.map((entry) => entry.signature.slice(2)).join("")}`;
        assert.deepEqual(
          z.array(ownerSignatureSchema).parse(JSON.parse(await readFile(signaturesFile, "utf8"))),
          [...second, ...first],
        );
        const wireCheck = await simulatePackedSafeExecution(
          proposal,
          expectedPacked,
          client,
          deployer.address,
        );
        assert.ok(
          wireCheck.data.includes(expectedPacked.slice(2)),
          "Packed simulation preserves original approval bytes",
        );
        if (index === 0 && mode === "mixed") {
          const typedFirst = first[0];
          if (!typedFirst) throw new Error("Missing typed fixture signature");
          const retagged: Hex = `0x${typedFirst.signature.slice(2, -2)}${(Number.parseInt(typedFirst.signature.slice(-2), 16) + 4).toString(16)}`;
          const invalidPacked: Hex = `0x${[...expectedRecords].map((entry) => (entry.owner === typedFirst.owner ? retagged : entry.signature).slice(2)).join("")}`;
          await assert.rejects(
            simulatePackedSafeExecution(proposal, invalidPacked, client, deployer.address),
            /GS026/,
          );
          assert.equal(
            await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
            BigInt(nonceValue),
          );
          const duplicateFile = `${stem}-duplicate-owner.json`;
          await writeFile(duplicateFile, JSON.stringify([...first, await nativeApproval(0)]), {
            mode: 0o600,
          });
          await cli(
            [
              "simulate",
              "--proposal",
              proposalFile,
              "--signatures",
              duplicateFile,
              "--rpc-url",
              rpcUrl,
            ],
            { key: developmentKey(0), refusal: /Duplicate/ },
          );
        }
        const before = await client.getBalance({ address: recipient });
        const execution = officialRuntime
          ? z
              .object({
                transactionHash: z.string().regex(/^0x[0-9a-f]{64}$/),
                gasUsed: z.string(),
              })
              .parse(
                JSON.parse(
                  await cli(
                    [
                      "execute",
                      "--proposal",
                      proposalFile,
                      "--signatures",
                      signaturesFile,
                      "--rpc-url",
                      rpcUrl,
                    ],
                    { key: developmentKey(0) },
                  ),
                ),
              )
          : await executeOwned(proposal, [...first, ...second]).then((receipt) => ({
              transactionHash: receipt.transactionHash,
              gasUsed: receipt.gasUsed.toString(),
            }));
        assert.equal(await client.getBalance({ address: recipient }), before + parseEther("0.01"));
        const nonce = await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "nonce",
        });
        assert.equal(nonce, BigInt(nonceValue + 1));
        const receipt = await client.waitForTransactionReceipt({
          hash: `0x${execution.transactionHash.slice(2)}`,
        });
        const eventAbi =
          variant.version === "1.3.0"
            ? parseAbi(["event ExecutionSuccess(bytes32 txHash,uint256 payment)"])
            : parseAbi(["event ExecutionSuccess(bytes32 indexed txHash,uint256 payment)"]);
        const success = parseEventLogs({
          abi: eventAbi,
          eventName: "ExecutionSuccess",
          logs: receipt.logs.filter((log) => getAddress(log.address) === safe),
        });
        assert.equal(success.length, 1);
        assert.equal(success[0]?.args.txHash, proposal.safeTxHash);
        if (officialRuntime) {
          await cli(
            [
              "execute",
              "--proposal",
              proposalFile,
              "--signatures",
              signaturesFile,
              "--rpc-url",
              rpcUrl,
            ],
            { key: developmentKey(0), refusal: /nonce does not match/ },
          );
        } else {
          await assert.rejects(
            prepareSafeExecution(proposal, [...first, ...second], client, deployer.address),
            /nonce does not match/,
          );
        }
        results.push({
          version: variant.version,
          layer: variant.layer,
          safe,
          safeTxHash: proposal.safeTxHash,
          transactionHash: `0x${execution.transactionHash.slice(2)}`,
          nonce: nonce.toString(),
          gasUsed: execution.gasUsed,
          approvals: mode,
          nativeV: [...first, ...second]
            .map((entry) => Number.parseInt(entry.signature.slice(-2), 16))
            .filter((v) => v === 31 || v === 32),
          executionPath: officialRuntime ? "attested-cli" : "compiled-contract-oracle",
        });
        process.stderr.write(
          `Verified Safe ${variant.version} ${variant.layer} ${mode}: canonical hash, original approval bytes, native effect, ${officialRuntime ? "attested CLI execution" : "CLI runtime refusal plus compiled contract oracle"}, and replay refusal\n`,
        );
      }

      async function typedApprovals(proposal: SafeProposal): Promise<OwnerSignature[]> {
        return Promise.all(
          owners.slice(0, 2).map(async (owner) =>
            ownerSignatureSchema.parse({
              owner: owner.address,
              signature: await owner.signTypedData(safeTypedData(proposal)),
            }),
          ),
        );
      }

      function ordinaryProposal(account: Address, nonce: string, value: string): SafeProposal {
        return createProposal({
          chainId: 31337,
          safe: account,
          transaction: {
            to: recipient,
            value,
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
      }

      async function assertContractHash(proposal: SafeProposal) {
        const oracle = await client.readContract({
          address: proposal.safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
        });
        assert.equal(oracle, proposal.safeTxHash);
      }

      async function executeOwned(proposal: SafeProposal, approvals: readonly OwnerSignature[]) {
        const packed = await validateAndPackSignatures(
          proposal,
          approvals,
          owners.map((owner) => owner.address),
          2,
        );
        const prepared = await prepareSafeExecution(proposal, approvals, client, deployer.address);
        assert.equal(prepared.data, encodeExecuteTransaction(proposal, packed));
        const transactionHash = await wallet.sendTransaction({
          to: proposal.safe,
          data: prepared.data,
          gas: prepared.gas,
          gasPrice: prepared.gasPrice,
          value: 0n,
          type: "legacy",
        });
        const receipt = await client.waitForTransactionReceipt({ hash: transactionHash });
        assertSafeExecutionReceipt(proposal, variant.version, receipt);
        return receipt;
      }

      async function assertRawContractRefusal(proposal: SafeProposal, packed: Hex, reason: RegExp) {
        await assert.rejects(
          client.call({
            account: deployer.address,
            to: proposal.safe,
            data: encodeExecuteTransaction(proposal, packed),
          }),
          reason,
        );
      }

      async function checkCancellation() {
        const ownerAddresses = owners.map((owner) => owner.address);
        const target = ordinaryProposal(safe, "3", "1234");
        const cancellation = createSafeCancellationProposal(target);
        await assertContractHash(cancellation);
        const targetApprovals = await typedApprovals(target);
        const cancellationApprovals = await typedApprovals(cancellation);
        await assert.rejects(
          validateAndPackSignatures(cancellation, targetApprovals, ownerAddresses, 2),
          /does not match/,
        );
        await assert.rejects(
          validateAndPackSignatures(
            cancellation,
            cancellationApprovals.slice(0, 1),
            ownerAddresses,
            2,
          ),
          /Insufficient signatures/,
        );
        const targetPacked = await validateAndPackSignatures(
          target,
          targetApprovals,
          ownerAddresses,
          2,
        );
        await assertRawContractRefusal(cancellation, targetPacked, /GS026/);
        const firstCancellationApproval = cancellationApprovals[0];
        if (!firstCancellationApproval) throw new Error("Missing cancellation fixture approval");
        await assertRawContractRefusal(cancellation, firstCancellationApproval.signature, /GS020/);
        const safeBefore = await client.getBalance({ address: safe });
        const recipientBefore = await client.getBalance({ address: recipient });
        const cancellationReceipt = await executeOwned(cancellation, cancellationApprovals);
        assert.equal(await client.getBalance({ address: safe }), safeBefore);
        assert.equal(await client.getBalance({ address: recipient }), recipientBefore);
        assert.equal(
          await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
          4n,
        );
        await assert.rejects(
          prepareSafeExecution(target, targetApprovals, client, deployer.address),
          /nonce does not match/,
        );
        await assertRawContractRefusal(target, targetPacked, /GS026/);

        const reverseSafe = await createOwnedSafe(BigInt(index + 1_000));
        const ordinaryFirst = ordinaryProposal(reverseSafe, "0", "4321");
        const reverseCancellation = createSafeCancellationProposal(ordinaryFirst);
        await assertContractHash(reverseCancellation);
        const ordinaryApprovals = await typedApprovals(ordinaryFirst);
        const reverseCancellationApprovals = await typedApprovals(reverseCancellation);
        const reverseCancellationPacked = await validateAndPackSignatures(
          reverseCancellation,
          reverseCancellationApprovals,
          ownerAddresses,
          2,
        );
        const reverseSafeBefore = await client.getBalance({ address: reverseSafe });
        const reverseRecipientBefore = await client.getBalance({ address: recipient });
        await executeOwned(ordinaryFirst, ordinaryApprovals);
        assert.equal(await client.getBalance({ address: reverseSafe }), reverseSafeBefore - 4321n);
        assert.equal(
          await client.getBalance({ address: recipient }),
          reverseRecipientBefore + 4321n,
        );
        await assert.rejects(
          prepareSafeExecution(
            reverseCancellation,
            reverseCancellationApprovals,
            client,
            deployer.address,
          ),
          /nonce does not match/,
        );
        await assertRawContractRefusal(reverseCancellation, reverseCancellationPacked, /GS026/);

        const queuedTarget = ordinaryProposal(safe, "5", "5678");
        const queuedCancellation = createSafeCancellationProposal(queuedTarget);
        await assertContractHash(queuedCancellation);
        const queuedApprovals = await typedApprovals(queuedCancellation);
        const queuedPacked = await validateAndPackSignatures(
          queuedCancellation,
          queuedApprovals,
          ownerAddresses,
          2,
        );
        await assert.rejects(
          prepareSafeExecution(queuedCancellation, queuedApprovals, client, deployer.address),
          /nonce does not match/,
        );
        await assertRawContractRefusal(queuedCancellation, queuedPacked, /GS026/);
        const predecessor = ordinaryProposal(safe, "4", "0");
        await executeOwned(predecessor, await typedApprovals(predecessor));
        assert.equal(
          await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
          5n,
        );
        const queuedSafeBefore = await client.getBalance({ address: safe });
        const queuedReceipt = await executeOwned(queuedCancellation, queuedApprovals);
        assert.equal(await client.getBalance({ address: safe }), queuedSafeBefore);
        const finalNonce = await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "nonce",
        });
        assert.equal(finalNonce, 6n);

        cancellationResults.push({
          version: variant.version,
          layer: variant.layer,
          safe,
          targetHash: target.safeTxHash,
          cancellationHash: cancellation.safeTxHash,
          cancellationTransactionHash: cancellationReceipt.transactionHash,
          reverseSafe,
          ordinaryFirstHash: ordinaryFirst.safeTxHash,
          reverseCancellationHash: reverseCancellation.safeTxHash,
          queuedTargetHash: queuedTarget.safeTxHash,
          queuedCancellationHash: queuedCancellation.safeTxHash,
          predecessorHash: predecessor.safeTxHash,
          queuedCancellationTransactionHash: queuedReceipt.transactionHash,
          finalNonce: finalNonce.toString(),
        });
        process.stderr.write(
          `Verified Safe ${variant.version} ${variant.layer} cancellation: contract hashes, typed quorum, both nonce races, queued progression, and zero-value effects\n`,
        );
      }
      await checkApprovals("typed", 0);
      await checkApprovals("mixed", 1);
      await checkApprovals("native-only", 2);
      await checkCancellation();
    }

    async function runNext(index: number): Promise<void> {
      const variant = variants[index];
      if (!variant) return;
      await checkVariant(variant, index);
      return runNext(index + 1);
    }
    await runNext(0);
    assert.equal(results.length, 24);
    assert.equal(cancellationResults.length, 8);
    assert.deepEqual([...observedNativeV].sort(), [31, 32]);
    rpcBridge.assertHealthy();
    process.stdout.write(
      `${JSON.stringify({ network: "isolated Anvil", variants: results, cancellations: cancellationResults, verified: ["canonical contract hash", "exact official runtime installation preserves initialized Safe state", "six attested CLI simulate and execute lifecycles", "two Safe1.4.0 CLI refusals before estimation or broadcast", "all eight compiled contract behavior oracles", "typed, mixed and native-only EOA quorum with original bytes and v31/v32", "EOA approvals and owner ordering", "nonowner refusal", "insufficient quorum refusal", "successful simulation", "version-correct execution event", "native destination effect", "nonce replay refusal", "cancellation contract hash and exact ExecutionSuccess", "target signatures rejected for cancellation", "raw Safe GS020 insufficient-signature refusal", "raw Safe GS026 wrong-hash, stale and future-nonce refusals", "cancellation first makes ordinary same-nonce transaction stale", "ordinary first makes same-nonce cancellation stale", "queued cancellation approvals do not execute before the predecessor", "fresh current-state checks admit queued cancellation after predecessor", "cancellation preserves Safe and recipient balances"] }, null, 2)}\n`,
    );
  } finally {
    if (bridge) {
      await bridge.close();
    }
    if (anvil.exitCode === null && anvil.signalCode === null && anvil.pid) {
      anvil.kill("SIGTERM");
      await Promise.race([once(anvil, "exit"), delay(2000)]);
      if (anvil.exitCode === null && anvil.signalCode === null) {
        anvil.kill("SIGKILL");
        await once(anvil, "exit");
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
