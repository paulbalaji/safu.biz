import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  concatHex,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  numberToHex,
  parseAbi,
  parseEther,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  createProposal,
  parseProposal,
  safeAbi,
  safeTransactionArgs,
  multiSendAbi,
} from "@safu/core";
import { connect } from "../apps/cli/src/runtime.js";
import { officialRuntimeFixture } from "./official-runtime-fixture.js";
import { stopOwnedProcess, trackOwnedProcess, type OwnedProcessHandle } from "./owned-process.js";
import { runOwnedCommand, stopOwnedCommands } from "./owned-command.js";

// Public Anvil development mnemonic. Never use these accounts on a public chain.
const DEV_MNEMONIC = "test test test test test test test test test test test junk";
const deployer = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 0 });
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex }));
const recipient = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 4 }).address;
const setupAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver)",
]);
const proxyAbi = parseAbi(["constructor(address singleton)"]);
const tokenAbi = parseAbi([
  "constructor(address holder, uint256 amount)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function balanceOf(address owner) view returns (uint256)",
]);

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("Could not reserve a local port");
  const port = address.port;
  await new Promise<void>((resolveClose, reject) =>
    server.close((error) => (error ? reject(error) : resolveClose())),
  );
  return port;
}

async function bytecode(relative: string): Promise<Hex> {
  const artifact: unknown = JSON.parse(await readFile(resolve("contracts/out", relative), "utf8"));
  if (typeof artifact !== "object" || artifact === null || !("bytecode" in artifact))
    throw new Error("Missing fixture bytecode");
  const code = artifact.bytecode;
  if (
    typeof code !== "object" ||
    code === null ||
    !("object" in code) ||
    typeof code.object !== "string" ||
    !/^0x[0-9a-fA-F]+$/.test(code.object)
  ) {
    throw new Error("Invalid fixture bytecode");
  }
  return `0x${code.object.slice(2)}`;
}

function keyFor(index: number): Hex {
  const key = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: index }).getHdKey().privateKey;
  if (!key) throw new Error("Development key unavailable");
  return toHex(key);
}

const ownedCliChildren = new Set<OwnedProcessHandle>();

async function cli(args: string[], key?: Hex, expectedSuccess = true): Promise<string> {
  const env = { ...process.env };
  delete env.SAFU_PRIVATE_KEY;
  if (key !== undefined) env.SAFU_PRIVATE_KEY = key;
  const result = await runOwnedCommand(
    ownedCliChildren,
    process.execPath,
    [resolve("apps/cli/dist/index.js"), ...args],
    { env, timeoutMs: 30_000, maxOutputBytes: 2 * 1024 * 1024 },
  );
  if (expectedSuccess && result.status !== 0) throw new Error(`CLI failed: ${result.stderr}`);
  if (!expectedSuccess) assert.notEqual(result.status, 0, "CLI should have refused this operation");
  return result.stdout;
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "safu-demo-"));
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const anvil = spawn(
    "anvil",
    ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const ownedAnvil = trackOwnedProcess(anvil, "child");
  let startupError: Error | undefined;
  anvil.on("error", (error: Error) => {
    startupError = error;
  });
  const client = connect(rpcUrl);
  const wallet = createWalletClient({ account: deployer, chain: foundry, transport: http(rpcUrl) });
  try {
    const deadline = Date.now() + 10_000;
    async function waitForAnvil(): Promise<void> {
      if (startupError) throw startupError;
      try {
        await client.getChainId();
      } catch {
        if (Date.now() > deadline) throw new Error("Local Anvil did not start");
        await delay(100);
        return waitForAnvil();
      }
    }
    await waitForAnvil();
    assert.equal(await client.getChainId(), 31337);

    async function deployedAddress(hash: Hex): Promise<Address> {
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (!receipt.contractAddress || receipt.status !== "success")
        throw new Error("Fixture deployment failed");
      return getAddress(receipt.contractAddress);
    }
    async function deployBytecode(deploymentBytecode: Hex): Promise<Address> {
      return deployedAddress(
        await wallet.deployContract({ abi: [], bytecode: deploymentBytecode }),
      );
    }
    async function deploy(relative: string): Promise<Address> {
      return deployBytecode(await bytecode(relative));
    }
    const official = await officialRuntimeFixture("1.5.0", "base");
    const singleton = await deployBytecode(official.singleton.bytecode);
    assert.equal(
      keccak256((await client.getCode({ address: singleton })) ?? "0x"),
      official.singleton.runtimeCodeHash,
    );
    const safe = await deployedAddress(
      await wallet.deployContract({
        abi: proxyAbi,
        bytecode: official.proxy.bytecode,
        args: [singleton],
      }),
    );
    const initialized = await client.waitForTransactionReceipt({
      hash: await wallet.writeContract({
        address: safe,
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
    });
    assert.equal(initialized.status, "success");
    assert.equal(
      keccak256((await client.getCode({ address: safe })) ?? "0x"),
      official.proxy.runtimeCodeHash,
    );
    assert.deepEqual(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
      owners.map((owner) => owner.address),
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
      2n,
    );
    const multiSend = await deploy("MultiSendCallOnly.sol/MultiSendCallOnly.json");
    await client.waitForTransactionReceipt({
      hash: await wallet.sendTransaction({ to: safe, value: parseEther("5") }),
    });
    const tokenCreation = await client.waitForTransactionReceipt({
      hash: await wallet.deployContract({
        abi: tokenAbi,
        bytecode: await bytecode("TestToken.sol/TestToken.json"),
        args: [safe, 1000n],
      }),
    });
    if (!tokenCreation.contractAddress) throw new Error("Fixture token deployment failed");
    const token = getAddress(tokenCreation.contractAddress);

    const oracleCases = Array.from({ length: 16 }, (_, i) =>
      createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to: recipient,
          value: String(i),
          data: toHex(`oracle-${i}`),
          operation: i % 2 === 0 ? 0 : 1,
          safeTxGas: String(i * 11),
          baseGas: String(i * 7),
          gasPrice: String(i * 3),
          gasToken: zeroAddress,
          refundReceiver: deployer.address,
          nonce: String(i),
        },
      }),
    );
    await Promise.all(
      oracleCases.map(async (proposal) => {
        const oracle = await client.readContract({
          address: safe,
          abi: safeAbi,
          functionName: "getTransactionHash",
          args: [...safeTransactionArgs(proposal.transaction), BigInt(proposal.transaction.nonce)],
        });
        assert.equal(
          proposal.safeTxHash,
          oracle,
          "TypeScript hash must match deployed Safe oracle",
        );
        assert.deepEqual(parseProposal(JSON.parse(JSON.stringify(proposal))), proposal);
      }),
    );

    async function execute(name: string, to: Address, value: bigint, data: Hex, operation: 0 | 1) {
      const proposalFile = join(directory, `${name}.json`);
      const nonce = await client.readContract({
        address: safe,
        abi: safeAbi,
        functionName: "nonce",
      });
      await cli([
        "propose",
        "--chain-id",
        "31337",
        "--safe",
        safe,
        "--to",
        to,
        "--value",
        String(value),
        "--data",
        data,
        "--operation",
        String(operation),
        "--nonce",
        String(nonce),
        "--out",
        proposalFile,
      ]);
      const signatureFiles = [join(directory, `${name}-1.json`), join(directory, `${name}-2.json`)];
      await signatureFiles.reduce(async (previous, filename, index) => {
        await previous;
        await cli(
          ["sign", "--proposal", proposalFile, "--rpc-url", rpcUrl, "--out", filename],
          keyFor(index + 1),
        );
      }, Promise.resolve());
      const signatureData: unknown[] = await Promise.all(
        signatureFiles.map(async (filename) => JSON.parse(await readFile(filename, "utf8"))),
      );
      const signatures = signatureData.flatMap((entries) => {
        if (!Array.isArray(entries)) throw new Error("Invalid signature file");
        return entries;
      });
      const signatureFile = join(directory, `${name}-signatures.json`);
      await writeFile(signatureFile, JSON.stringify(signatures), { mode: 0o600 });
      await cli(
        [
          "simulate",
          "--proposal",
          proposalFile,
          "--signatures",
          signatureFile,
          "--rpc-url",
          rpcUrl,
        ],
        keyFor(0),
      );
      const result: unknown = JSON.parse(
        await cli(
          [
            "execute",
            "--proposal",
            proposalFile,
            "--signatures",
            signatureFile,
            "--rpc-url",
            rpcUrl,
          ],
          keyFor(0),
        ),
      );
      await cli(
        ["execute", "--proposal", proposalFile, "--signatures", signatureFile, "--rpc-url", rpcUrl],
        keyFor(0),
        false,
      );
      return result;
    }

    const before = await client.getBalance({ address: recipient });
    const native = await execute("native", recipient, parseEther("1"), "0x", 0);
    assert.equal(await client.getBalance({ address: recipient }), before + parseEther("1"));
    const erc20 = await execute(
      "erc20",
      token,
      0n,
      encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [recipient, 25n] }),
      0,
    );
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [recipient],
      }),
      25n,
    );
    const tokenCall = encodeFunctionData({
      abi: tokenAbi,
      functionName: "transfer",
      args: [recipient, 10n],
    });
    function batchCall(to: Address, value: bigint, data: Hex) {
      return concatHex([
        numberToHex(0, { size: 1 }),
        to,
        numberToHex(value, { size: 32 }),
        numberToHex((data.length - 2) / 2, { size: 32 }),
        data,
      ]);
    }
    const batchData = encodeFunctionData({
      abi: multiSendAbi,
      functionName: "multiSend",
      args: [
        concatHex([batchCall(recipient, parseEther("0.5"), "0x"), batchCall(token, 0n, tokenCall)]),
      ],
    });
    const batch = await execute("multisend", multiSend, 0n, batchData, 1);
    assert.equal(await client.getBalance({ address: recipient }), before + parseEther("1.5"));
    assert.equal(
      await client.readContract({
        address: token,
        abi: tokenAbi,
        functionName: "balanceOf",
        args: [recipient],
      }),
      35n,
    );
    assert.equal(
      await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      3n,
    );
    process.stdout.write(
      `${JSON.stringify({ network: "isolated Anvil", safe, threshold: "2 of 3", hashOracleCases: oracleCases.length, verified: ["native destination balance", "ERC20 destination balance", "MultiSend destination effects", "consumed nonce refused for every transaction"], receipts: { native, erc20, batch } }, null, 2)}\n`,
    );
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
