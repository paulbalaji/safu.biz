import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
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
  ownerSignatureSchema,
  parseProposal,
  proposalInspectionSchema,
  safeAbi,
  SUPPORTED_SAFE_VERSIONS,
  simulatePackedSafeExecution,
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

function developmentKey(index: number): Hex {
  const key = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: index }).getHdKey().privateKey;
  if (!key) throw new Error("Local development key is unavailable");
  return toHex(key);
}

function cli(arguments_: string[], options: { key?: Hex; refusal?: RegExp } = {}) {
  const environment = { ...process.env };
  delete environment.SAFU_PRIVATE_KEY;
  if (options.key) environment.SAFU_PRIVATE_KEY = options.key;
  const result = spawnSync(process.execPath, [resolve("apps/cli/dist/index.js"), ...arguments_], {
    encoding: "utf8",
    env: environment,
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (options.refusal) {
    assert.equal(result.status, 1, "CLI should refuse the operation");
    assert.match(result.stderr, options.refusal);
  } else assert.equal(result.status, 0, `CLI failed: ${result.stderr}`);
  return result.stdout;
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
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil = spawn(
    "anvil",
    ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
    { stdio: "ignore" },
  );
  let startupError: Error | undefined;
  anvil.on("error", (error: Error) => {
    startupError = error;
  });
  const client = connect(rpcUrl);
  const wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(rpcUrl) });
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
      const singleton = await deploy(
        variant.version,
        `${prefix}${variant.layer === "L2" ? "L2" : ""}`,
      );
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
      const hash = await wallet.writeContract({
        address: factory,
        abi: factoryAbi,
        functionName: "createProxyWithNonce",
        args: [singleton, initializer, BigInt(index)],
      });
      const creation = await client.waitForTransactionReceipt({ hash });
      assert.equal(creation.status, "success");
      const [event] = parseEventLogs({
        abi: factoryAbi,
        logs: creation.logs.filter((entry) => getAddress(entry.address) === factory),
        eventName: "ProxyCreation",
      });
      if (!event) throw new Error("Release factory did not emit its expected ProxyCreation event");
      const safe = getAddress(event.args.proxy);
      const funding = await client.waitForTransactionReceipt({
        hash: await wallet.sendTransaction({ to: safe, value: parseEther("1") }),
      });
      assert.equal(funding.status, "success");
      async function checkApprovals(mode: "typed" | "mixed" | "native-only", nonceValue: number) {
        const stem = join(directory, `${variant.version}-${variant.layer}-${mode}`);
        const proposalFile = `${stem}-proposal.json`;
        cli([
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
          JSON.parse(cli(["inspect", "--proposal", proposalFile, "--rpc-url", rpcUrl])),
        );
        assert.equal(inspection.version, variant.version);
        assert.equal(inspection.contractHash, proposal.safeTxHash);
        assert.equal(inspection.nonceMatches, true);
        const firstSignatureFile = `${stem}-owner-one.json`;
        const secondSignatureFile = `${stem}-owner-two.json`;
        cli(
          ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", firstSignatureFile],
          {
            key: developmentKey(1),
          },
        );
        cli(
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
        cli(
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
        cli(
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
        cli(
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
          cli(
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
        const execution = z
          .object({ transactionHash: z.string().regex(/^0x[0-9a-f]{64}$/), gasUsed: z.string() })
          .parse(
            JSON.parse(
              cli(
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
          );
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
        cli(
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
        });
        process.stderr.write(
          `Verified Safe ${variant.version} ${variant.layer} ${mode}: canonical hash, original approval bytes, native effect, and replay refusal\n`,
        );
      }
      await checkApprovals("typed", 0);
      await checkApprovals("mixed", 1);
      await checkApprovals("native-only", 2);
    }

    async function runNext(index: number): Promise<void> {
      const variant = variants[index];
      if (!variant) return;
      await checkVariant(variant, index);
      return runNext(index + 1);
    }
    await runNext(0);
    assert.equal(results.length, 24);
    assert.deepEqual([...observedNativeV].sort(), [31, 32]);
    process.stdout.write(
      `${JSON.stringify({ network: "isolated Anvil", variants: results, verified: ["canonical contract hash", "typed, mixed and native-only EOA quorum with original bytes and v31/v32", "EOA approvals and owner ordering", "nonowner refusal", "insufficient quorum refusal", "successful simulation", "version-correct execution event", "native destination effect", "nonce replay refusal"] }, null, 2)}\n`,
    );
  } finally {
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
