import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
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
import { z } from "zod";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";

// Public development accounts. This command owns its loopback Anvil and never
// reads a private key, RPC URL or publisher address from the environment.
const mnemonic = "test test test test test test test test test test test junk";
const payer = mnemonicToAccount(mnemonic);
const owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(mnemonic, { addressIndex }));
const hex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .transform((v): Hex => `0x${v.slice(2)}`);
const official = z.object({ bytecode: hex, deployedBytecode: hex });
const artifact = z.object({
  bytecode: z.object({ object: hex }),
  deployedBytecode: z.object({ object: hex }),
});
const setup = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);

interface OwnedProcess {
  child: ChildProcess;
  healthy(): void;
  output(): string;
}
function start(command: string, args: string[], env = process.env): OwnedProcess {
  const child = spawn(command, args, { env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let failure: Error | undefined;
  let output = "";
  child.on("error", (error) => {
    failure = error;
  });
  const collect = (chunk: Buffer) => {
    output = (output + chunk.toString()).slice(-20_000);
  };
  child.stdout?.on("data", collect);
  child.stderr?.on("data", collect);
  return {
    child,
    output: () => output,
    healthy() {
      if (failure) throw failure;
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`Owned ${command} exited: ${output}`);
    },
  };
}
async function stop(owned: OwnedProcess | undefined) {
  const child = owned?.child;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  const exited = once(child, "exit");
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-pid, name);
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
    }
  };
  signal("SIGTERM");
  if (!(await Promise.race([exited.then(() => true), delay(3000).then(() => false)]))) {
    signal("SIGKILL");
    await Promise.race([
      exited,
      delay(3000).then(() => {
        throw new Error("Owned process did not stop");
      }),
    ]);
  }
}
async function port() {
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
async function eventually(action: () => Promise<void>, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  async function attempt(): Promise<void> {
    try {
      await action();
    } catch (error) {
      if (Date.now() >= end) throw error;
      await delay(100);
      return attempt();
    }
  }
  await attempt();
}

async function main() {
  assert.ok(
    process.argv.slice(2).every((arg) => arg === "--smoke"),
    "Only --smoke is supported",
  );
  assert.match(
    execFileSync("anvil", ["--version"], { encoding: "utf8" }),
    /Version: 1\.5\.0(?:-|\s|$)/,
  );
  const directory = await mkdtemp(join(tmpdir(), "safu-local-coordination-"));
  const rpcUrl = `http://127.0.0.1:${await port()}`;
  const origin = `http://127.0.0.1:${await port()}`;
  let anvil: OwnedProcess | undefined;
  let worker: OwnedProcess | undefined;
  const receipts: { label: string; hash: Hex; gasUsed: string }[] = [];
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
    const client = createPublicClient({
      chain: foundry,
      cacheTime: 0,
      transport: http(rpcUrl, { retryCount: 0, timeout: 5000 }),
    });
    const wallet = createWalletClient({
      chain: foundry,
      account: payer,
      transport: http(rpcUrl, { retryCount: 0, timeout: 5000 }),
    });
    await eventually(async () => {
      anvil?.healthy();
      assert.equal(await client.getChainId(), 31337);
    });
    async function mined(hash: Hex, label: string) {
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
      assert.equal(receipt.status, "success");
      receipts.push({ label, hash, gasUsed: receipt.gasUsed.toString() });
      return receipt;
    }
    async function deploy(bytecode: Hex, expectedRuntime: Hex, label: string) {
      const receipt = await mined(await wallet.deployContract({ abi: [], bytecode }), label);
      assert.ok(receipt.contractAddress);
      const address = getAddress(receipt.contractAddress);
      const runtimeHash = keccak256(expectedRuntime);
      assert.equal(keccak256((await client.getCode({ address })) ?? "0x"), runtimeHash);
      return {
        address,
        runtimeHash,
        deploymentBlock: receipt.blockNumber.toString(),
        deploymentBlockHash: receipt.blockHash,
      };
    }
    const singletonArtifact = official.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/Safe.json"), "utf8")),
    );
    const proxyArtifact = official.parse(
      JSON.parse(await readFile(resolve("contracts/artifacts/safe-1.5.0/SafeProxy.json"), "utf8")),
    );
    const singleton = await deploy(
      singletonArtifact.bytecode,
      singletonArtifact.deployedBytecode,
      "Safe singleton",
    );
    const proxyReceipt = await mined(
      await wallet.deployContract({
        abi: parseAbi(["constructor(address singleton)"]),
        bytecode: proxyArtifact.bytecode,
        args: [singleton.address],
      }),
      "Safe proxy",
    );
    assert.ok(proxyReceipt.contractAddress);
    const safe: Address = getAddress(proxyReceipt.contractAddress);
    assert.equal(
      keccak256((await client.getCode({ address: safe })) ?? "0x"),
      keccak256(proxyArtifact.deployedBytecode),
    );
    await mined(
      await wallet.sendTransaction({
        to: safe,
        data: encodeFunctionData({
          abi: setup,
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
      "Safe setup",
    );
    await mined(await wallet.sendTransaction({ to: safe, value: 10n ** 16n }), "Safe funding");
    async function publisher(name: string) {
      const compiled = artifact.parse(
        JSON.parse(await readFile(resolve(`contracts/out/${name}.sol/${name}.json`), "utf8")),
      );
      return deploy(compiled.bytecode.object, compiled.deployedBytecode.object, name);
    }
    const deployment = publisherDeploymentSchema.parse({
      schemaVersion: "safu.publishers.v1",
      chainId: 31337,
      proposalPublisher: await publisher("ProposalPublisher"),
      approvalPublisher: await publisher("EoaSignaturePublisher"),
      policy: { confirmations: 1, maxBlocksPerJob: 2000 },
    });
    // One empty block makes both deployment anchors observable below the head.
    await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "evm_mine", params: [] }),
      signal: AbortSignal.timeout(5000),
    });
    await mkdir(join(directory, "state"));
    const config = join(directory, "wrangler.json");
    await writeFile(
      config,
      JSON.stringify({
        name: "safu-coordination-local",
        main: resolve("apps/service/src/local-coordination-worker.ts"),
        compatibility_date: "2026-10-15",
        assets: {
          directory: resolve("apps/app/dist"),
          binding: "ASSETS",
          run_worker_first: true,
          not_found_handling: "single-page-application",
        },
        durable_objects: {
          bindings: [{ name: "PUBLICATION_DISCOVERY", class_name: "PublicationDiscoveryJob" }],
        },
        migrations: [{ tag: "v1", new_sqlite_classes: ["PublicationDiscoveryJob"] }],
        r2_buckets: [{ binding: "PUBLICATION_ARCHIVE", bucket_name: "safu-local-publications" }],
        vars: {
          SAFU_LOCAL_PUBLICATIONS_JSON: JSON.stringify([deployment]),
          SAFU_RPC_URLS_JSON: JSON.stringify({ 31337: { name: "Local", rpcUrl } }),
        },
      }),
    );
    const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: "false" };
    delete env.ALCHEMY_API_KEY;
    delete env.SAFE_API_KEY;
    delete env.SAFU_PRIVATE_KEY;
    const launchWorker = () =>
      start(
        "pnpm",
        [
          "--filter",
          "@safu/service",
          "exec",
          "wrangler",
          "dev",
          "--config",
          config,
          "--local",
          "--ip",
          "127.0.0.1",
          "--port",
          new URL(origin).port,
          "--persist-to",
          join(directory, "state"),
        ],
        env,
      );
    worker = launchWorker();
    await eventually(async () => {
      worker?.healthy();
      const response = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(1000) });
      assert.equal(response.status, 200);
      await response.arrayBuffer();
    });
    const context = {
      origin,
      rpcUrl,
      directory,
      deployment,
      safe,
      client,
      wallet,
      owners,
      receipts,
      restart: async () => {
        await stop(worker);
        worker = launchWorker();
        await eventually(async () => {
          worker?.healthy();
          assert.equal(
            (await fetch(origin + "/api/health", { signal: AbortSignal.timeout(1000) })).status,
            200,
          );
        });
      },
    };
    if (process.argv.includes("--smoke")) {
      // Kept separate so normal local development needs neither browser injection
      // nor a synthetic wallet. The proof owns its development keys and chain.
      const { runLocalCoordinationSmoke } = await import("./local-coordination-smoke.js");
      await runLocalCoordinationSmoke(context);
    } else {
      console.log(
        JSON.stringify(
          {
            app: origin,
            rpc: rpcUrl,
            safe,
            deployment,
            qualification:
              "Owned local Anvil and local Worker/R2/SQLite only; public development accounts.",
          },
          null,
          2,
        ),
      );
      await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
    }
  } finally {
    await stop(worker);
    await stop(anvil);
    await rm(directory, { recursive: true, force: true });
  }
}
await main();
