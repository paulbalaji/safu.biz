import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, relative, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
  zeroAddress,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { z } from "zod";
import {
  createProposal,
  encodeExecuteTransaction,
  interpretStandardRevert,
  safeAbi,
  safeTypedData,
  validateAndPackSignatures,
  type SafeProposal,
} from "../packages/core/src/index.js";
import { simulateDraftSafeTransaction } from "../packages/core/src/draft-simulation.js";

// Public disposable Anvil accounts. No external RPC, persistent fork, key or service.
const mnemonic = "test test test test test test test test test test test junk";
const payer = mnemonicToAccount(mnemonic, { addressIndex: 0 });
const owners = [
  mnemonicToAccount(mnemonic, { addressIndex: 1 }),
  mnemonicToAccount(mnemonic, { addressIndex: 10 }),
] as const;
const owner = owners[0];
assert.ok(owner);
const recipient = mnemonicToAccount(mnemonic, { addressIndex: 3 }).address;
const hex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const artifact = z.object({ bytecode: hex });
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
const guardSlot: Hex = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const port = address.port;
await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
const child = spawn(
  "anvil",
  ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const stopOwnedChild = () => {
  child.kill("SIGTERM");
};
process.once("SIGINT", stopOwnedChild);
process.once("SIGTERM", stopOwnedChild);
let failure: Error | undefined;
child.on("error", (error) => {
  failure = error;
});
let logs = "";
child.stderr.on("data", (chunk: Buffer) => {
  logs = `${logs}${chunk.toString()}`.slice(-2000);
});
const url = `http://127.0.0.1:${port}`;
const client = createPublicClient({
  chain: foundry,
  transport: http(url, { retryCount: 0, timeout: 3000 }),
  pollingInterval: 20,
});
const wallet = createWalletClient({
  chain: foundry,
  account: payer,
  transport: http(url, { retryCount: 0, timeout: 3000 }),
});
const report: unknown[] = [];
try {
  const startupDeadline = Date.now() + 10_000;
  async function waitReady(): Promise<void> {
    if (failure) throw failure;
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(`Anvil exited: ${logs}`);
    if (Date.now() > startupDeadline) throw new Error("Owned Anvil did not start before deadline");
    const chain = await client.getChainId().catch(() => undefined);
    if (chain !== undefined) {
      assert.equal(chain, 31337);
      return;
    }
    await delay(50);
    return waitReady();
  }
  await waitReady();
  async function mined(hash: Hex) {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
    assert.equal(receipt.status, "success");
    return receipt;
  }
  async function deploy(bytecode: Hex) {
    const receipt = await mined(await wallet.deployContract({ abi: [], bytecode }));
    assert.ok(receipt.contractAddress);
    return getAddress(receipt.contractAddress);
  }
  const singleton = await deploy(
    artifact.parse(JSON.parse(await readFile("contracts/artifacts/safe-1.5.0/Safe.json", "utf8")))
      .bytecode,
  );
  const proxy = artifact.parse(
    JSON.parse(await readFile("contracts/artifacts/safe-1.5.0/SafeProxy.json", "utf8")),
  );
  const created = await mined(
    await wallet.deployContract({
      abi: parseAbi(["constructor(address singleton)"]),
      bytecode: proxy.bytecode,
      args: [singleton],
    }),
  );
  assert.ok(created.contractAddress);
  const safe = getAddress(created.contractAddress);
  await mined(
    await wallet.sendTransaction({
      to: safe,
      data: encodeFunctionData({
        abi: setupAbi,
        functionName: "setup",
        args: [
          owners.map((signer) => signer.address),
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
  );
  await mined(await wallet.sendTransaction({ to: safe, value: 10n ** 18n }));
  // Independent tiny EVM oracles, not copied Solidity: always revert, and ERC165=true then revert every guard hook.
  const revertingTarget = await deploy("0x6005600c60003960056000f360006000fd");
  const guard = await deploy(
    "0x601f600c600039601f6000f360003560e01c6301ffc9a71460145760006000fd5b600160005260206000f3",
  );
  const make = (nonce = "0", to = recipient, data: Hex = "0x", value = "19", safeTxGas = "0") =>
    createProposal({
      chainId: 31337,
      safe,
      transaction: {
        to,
        data,
        value,
        operation: 0,
        safeTxGas,
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce,
      },
    });
  async function snapshot() {
    const [
      nonce,
      threshold,
      currentOwners,
      safeBalance,
      recipientBalance,
      payerBalance,
      ownerBalance,
      storedGuard,
      storedSingleton,
    ] = await Promise.all([
      client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
      client.readContract({ address: safe, abi: safeAbi, functionName: "getThreshold" }),
      client.readContract({ address: safe, abi: safeAbi, functionName: "getOwners" }),
      client.getBalance({ address: safe }),
      client.getBalance({ address: recipient }),
      client.getBalance({ address: payer.address }),
      client.getBalance({ address: owner.address }),
      client.getStorageAt({ address: safe, slot: guardSlot }),
      client.getStorageAt({ address: safe, slot: "0x0" }),
    ]);
    return {
      nonce: nonce.toString(),
      threshold: threshold.toString(),
      owners: currentOwners,
      safeBalance: safeBalance.toString(),
      recipientBalance: recipientBalance.toString(),
      payerBalance: payerBalance.toString(),
      ownerBalance: ownerBalance.toString(),
      ownerBalances: await Promise.all(
        owners.map(async (account) =>
          (await client.getBalance({ address: account.address })).toString(),
        ),
      ),
      guard: storedGuard,
      singleton: storedSingleton,
    };
  }
  async function simulate(label: string, proposal: SafeProposal, assumeQueuedNonce = false) {
    const before = await snapshot();
    const blockBefore = await client.getBlockNumber({ cacheTime: 0 });
    const signal = AbortSignal.timeout(5000);
    const scoped = createPublicClient({
      chain: foundry,
      transport: http(url, { retryCount: 0, timeout: 3000, fetchOptions: { signal } }),
    });
    const result = await simulateDraftSafeTransaction(
      { proposal, sender: owner.address, assumeQueuedNonce },
      scoped,
      { signal },
    );
    assert.deepEqual(
      await snapshot(),
      before,
      `${label}: every observed state field must remain unchanged`,
    );
    assert.equal(
      await client.getBlockNumber({ cacheTime: 0 }),
      blockBefore,
      `${label}: no block was mined`,
    );
    report.push({
      label,
      proposalHash: proposal.safeTxHash,
      result,
      before,
      after: await snapshot(),
    });
    return result;
  }
  const unfunded = owners[1];
  const beforeUnfunded = await snapshot();
  const blockBeforeUnfunded = await client.getBlockNumber({ cacheTime: 0 });
  assert.equal(await client.getBalance({ address: unfunded.address }), 0n);
  await assert.rejects(
    simulateDraftSafeTransaction({ proposal: make(), sender: unfunded.address }, client, {
      signal: AbortSignal.timeout(5000),
    }),
    (error: unknown) =>
      error instanceof Error && error.message.includes("maximum simulation gas budget"),
  );
  assert.deepEqual(await snapshot(), beforeUnfunded);
  assert.equal(await client.getBlockNumber({ cacheTime: 0 }), blockBeforeUnfunded);
  report.push({
    label: "unfunded existing owner refused before simulation",
    before: beforeUnfunded,
    after: await snapshot(),
  });
  assert.equal((await simulate("native transfer without signatures", make())).outcome, "success");
  const queued = await simulate("future nonce with explicit hypothetical state", make("3"), true);
  assert.equal(queued.outcome, "success");
  assert.deepEqual(
    queued.overrides.map((change) => change.reason),
    ["threshold", "queued_nonce"],
  );
  assert.equal(
    (
      await simulate(
        "Safe inner failure returns false",
        make("0", revertingTarget, "0x", "0", "10000"),
      )
    ).outcome,
    "safe-failure",
  );
  const install = make(
    "0",
    safe,
    encodeFunctionData({
      abi: parseAbi(["function setGuard(address guard)"]),
      functionName: "setGuard",
      args: [guard],
    }),
    "0",
  );
  const signatures = await Promise.all(
    owners.map(async (signer) => ({
      owner: signer.address,
      signature: await signer.signTypedData(safeTypedData(install)),
    })),
  );
  const packed = await validateAndPackSignatures(
    install,
    signatures,
    owners.map((signer) => signer.address),
    2,
  );
  await mined(
    await wallet.sendTransaction({
      to: safe,
      data: encodeExecuteTransaction(install, packed),
      gas: 1_000_000n,
    }),
  );
  assert.equal(
    (await snapshot()).guard?.toLowerCase(),
    `0x${guard.slice(2).toLowerCase().padStart(64, "0")}`,
  );
  const rejected = await simulate("guard remains enabled and rejects draft", make("1"));
  assert.equal(rejected.outcome, "reverted");
  assert.deepEqual(
    interpretStandardRevert(rejected.returnData),
    { kind: "unknown" },
    "The actual guard revert has no standard payload and must not acquire a reason",
  );
  assert.equal(
    rejected.overrides.some((change) => change.slot === guardSlot),
    false,
  );
  const final = await snapshot();
  assert.equal(final.nonce, "1");
  assert.equal(final.threshold, "2");
  console.log(
    "Draft Anvil proof passed: exact pinned Safe1.5.0, no signatures for draft, hypothetical queued nonce, true/false/guard-revert outcomes, zero persistent simulation changes.",
  );
  const output = process.env.SAFU_DRAFT_REPORT;
  if (output) {
    if (!isAbsolute(output) || !relative(process.cwd(), output).startsWith(".."))
      throw new Error("SAFU_DRAFT_REPORT must be absolute and outside the repository");
    await writeFile(
      resolve(output),
      JSON.stringify({ scope: "owned-local-anvil-only", chainId: 31337, safe, report }, null, 2) +
        "\n",
    );
  }
} finally {
  if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }, 2000);
    timer.unref();
    await once(child, "exit");
    clearTimeout(timer);
  }
  process.removeListener("SIGINT", stopOwnedChild);
  process.removeListener("SIGTERM", stopOwnedChild);
}
