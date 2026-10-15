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
  }[] = [];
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
      const stem = join(directory, `${variant.version}-${variant.layer}`);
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
        "0",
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
      cli(["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", firstSignatureFile], {
        key: developmentKey(1),
      });
      cli(["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", secondSignatureFile], {
        key: developmentKey(2),
      });
      const first = z
        .array(ownerSignatureSchema)
        .parse(JSON.parse(await readFile(firstSignatureFile, "utf8")));
      const second = z
        .array(ownerSignatureSchema)
        .parse(JSON.parse(await readFile(secondSignatureFile, "utf8")));
      const signaturesFile = `${stem}-approvals.json`;
      await writeFile(signaturesFile, JSON.stringify([...second, ...first]), { mode: 0o600 });
      cli(
        ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", `${stem}-nonowner.json`],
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
      assert.equal(nonce, 1n);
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
      });
      process.stderr.write(
        `Verified Safe ${variant.version} ${variant.layer}: canonical hash, owner approvals, native effect, and replay refusal\n`,
      );
    }

    async function runNext(index: number): Promise<void> {
      const variant = variants[index];
      if (!variant) return;
      await checkVariant(variant, index);
      return runNext(index + 1);
    }
    await runNext(0);
    assert.equal(results.length, 8);
    process.stdout.write(
      `${JSON.stringify({ network: "isolated Anvil", variants: results, verified: ["canonical contract hash", "EOA approvals and owner ordering", "nonowner refusal", "insufficient quorum refusal", "successful simulation", "version-correct execution event", "native destination effect", "nonce replay refusal"] }, null, 2)}\n`,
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
