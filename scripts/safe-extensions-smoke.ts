import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  createPublicClient,
  createWalletClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { z } from "zod";
import {
  attestSafeRuntime,
  createProposal,
  encodeExecuteTransaction,
  readSafeExtensions,
  safeTypedData,
  SUPPORTED_SAFE_VERSIONS,
  validateAndPackSignatures,
  type SafeVersion,
} from "../packages/core/src/index.js";

// Public disposable local key; never a public provider, fork or configured Safe.
const owner = mnemonicToAccount("test test test test test test test test test test test junk");
const sentinel = "0x0000000000000000000000000000000000000001";
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
const extensionsAbi = parseAbi([
  "function setFallbackHandler(address handler)",
  "function setGuard(address guard)",
  "function enableModule(address module)",
  "function nonce() view returns (uint256)",
]);
const hex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/)
  .transform((value): Hex => `0x${value.slice(2)}`);
const artifactSchema = z.object({ bytecode: z.object({ object: hex }) });
const packetSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.number(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const artifacts: { path: string; sha256: string }[] = [];
async function bytecode(version: SafeVersion, name: string) {
  const path = `contracts/out/releases/${version}/${name}.sol/${name}.json`;
  const raw = await readFile(resolve(path));
  artifacts.push({ path, sha256: createHash("sha256").update(raw).digest("hex") });
  return artifactSchema.parse(JSON.parse(raw.toString())).bytecode.object;
}
const modules = Array.from({ length: 17 }, (_, i) =>
  getAddress(`0x${(100 + i).toString(16).padStart(40, "0")}`),
);
const fallback = getAddress("0x2222222222222222222222222222222222222222");
const tool = execFileSync("anvil", ["--version"], {
  encoding: "utf8",
  timeout: 5000,
  maxBuffer: 4096,
});
assert.match(tool, /^anvil Version: 1\.5\.0-v1\.5\.0/m);
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert(address && typeof address !== "string");
const port = address.port;
await new Promise<void>((done, fail) => server.close((error) => (error ? fail(error) : done())));
const url = `http://127.0.0.1:${port}`;
const child = spawn(
  "anvil",
  ["--host", "127.0.0.1", "--port", String(port), "--chain-id", "31337", "--silent"],
  { stdio: "ignore" },
);
let startupError: Error | undefined;
child.on("error", (error) => {
  startupError = error;
});
const stop = () => child.kill("SIGTERM");
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
const deadline = Date.now() + 180_000;
const ledger: { method: string; phase: string; settled: boolean }[] = [];
let phase = "startup";
let active = 0;
let peak = 0;
const pending = new Set<Promise<unknown>>();
const transport = custom(
  {
    request: async ({ method, params }) => {
      assert(Date.now() < deadline, "Oracle total deadline");
      assert(ledger.length < 2500, "Oracle RPC cap");
      assert(
        [
          "eth_chainId",
          "eth_blockNumber",
          "eth_getBlockByNumber",
          "eth_call",
          "eth_getStorageAt",
          "eth_getCode",
          "eth_getTransactionCount",
          "eth_sendRawTransaction",
          "eth_getTransactionReceipt",
          "eth_estimateGas",
          "eth_gasPrice",
          "eth_maxPriorityFeePerGas",
        ].includes(method),
        `Unexpected method ${method}`,
      );
      const row = { method, phase, settled: false };
      ledger.push(row);
      const id = ledger.length;
      active++;
      peak = Math.max(peak, active);
      assert(active <= 3);
      const operation = (async () => {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
          redirect: "error",
          signal: AbortSignal.timeout(Math.min(5000, deadline - Date.now())),
        });
        assert.equal(response.status, 200);
        assert(Number(response.headers.get("content-length") ?? "0") <= 1_048_576);
        const reader = response.body?.getReader();
        assert(reader);
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        try {
          async function collect(): Promise<void> {
            const part = await reader.read();
            if (part.done) return;
            bytes += part.value.byteLength;
            assert(bytes <= 1_048_576);
            chunks.push(part.value);
            return collect();
          }
          await collect();
        } finally {
          await reader.cancel();
        }
        const packet = packetSchema.parse(JSON.parse(Buffer.concat(chunks).toString()));
        assert.equal(packet.id, id);
        if (packet.error) throw new Error(`Owned RPC error ${packet.error.code}`);
        return packet.result;
      })();
      pending.add(operation);
      try {
        return await operation;
      } finally {
        pending.delete(operation);
        active--;
        row.settled = true;
      }
    },
  },
  { retryCount: 0 },
);
const client = createPublicClient({ chain: foundry, transport, pollingInterval: 10, cacheTime: 0 });
const wallet = createWalletClient({ account: owner, chain: foundry, transport });
const results: unknown[] = [];
try {
  const readyBy = Date.now() + 10_000;
  async function ready(): Promise<void> {
    if (startupError) throw startupError;
    assert(child.exitCode === null && child.signalCode === null);
    try {
      assert.equal(await client.getChainId(), 31337);
    } catch {
      assert(Date.now() < readyBy);
      await delay(50);
      return ready();
    }
  }
  await ready();
  async function mined(hash: Hex) {
    const receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 5000,
      checkReplacement: false,
    });
    assert.equal(receipt.status, "success");
    return receipt;
  }
  async function deploy(code: Hex): Promise<Address> {
    const receipt = await mined(
      await wallet.deployContract({ abi: [], bytecode: code, gas: 8_000_000n }),
    );
    assert(receipt.contractAddress);
    return getAddress(receipt.contractAddress);
  }
  // Existing draft-simulation fixture: ERC165=true, every guard hook reverts. Installed last.
  const guard = await deploy(
    "0x601f600c600039601f6000f360003560e01c6301ffc9a71460145760006000fd5b600160005260206000f3",
  );
  const variants = SUPPORTED_SAFE_VERSIONS.flatMap((version) =>
    (["Safe", "SafeL2"] as const).map((layer) => ({ version, layer })),
  );
  await variants.reduce<Promise<void>>(async (previous, { version, layer }) => {
    await previous;
    phase = `${version}/${layer}/setup`;
    const prefix = version === "1.3.0" ? "GnosisSafe" : "Safe";
    const singleton = await deploy(
      await bytecode(version, `${prefix}${layer === "SafeL2" ? "L2" : ""}`),
    );
    const proxy = await bytecode(version, `${prefix}Proxy`);
    const safe = await deploy(
      `${proxy}${encodeAbiParameters([{ type: "address" }], [singleton]).slice(2)}`,
    );
    await mined(
      await wallet.sendTransaction({
        to: safe,
        gas: 1_000_000n,
        data: encodeFunctionData({
          abi: setupAbi,
          functionName: "setup",
          args: [[owner.address], 1n, zeroAddress, "0x", zeroAddress, zeroAddress, 0n, zeroAddress],
        }),
      }),
    );
    let nonce = 0n;
    async function selfCall(data: Hex) {
      const proposal = createProposal({
        chainId: 31337,
        safe,
        transaction: {
          to: safe,
          value: "0",
          data,
          operation: 0,
          safeTxGas: "0",
          baseGas: "0",
          gasPrice: "0",
          gasToken: zeroAddress,
          refundReceiver: zeroAddress,
          nonce: String(nonce),
        },
      });
      const signature = await owner.signTypedData(safeTypedData(proposal));
      const packed = await validateAndPackSignatures(
        proposal,
        [{ owner: owner.address, signature }],
        [owner.address],
        1,
      );
      await mined(
        await wallet.sendTransaction({
          to: safe,
          gas: 1_000_000n,
          data: encodeExecuteTransaction(proposal, packed),
        }),
      );
      nonce++;
      assert.equal(
        await client.readContract({ address: safe, abi: extensionsAbi, functionName: "nonce" }),
        nonce,
      );
    }
    async function observe(label: string) {
      phase = `${version}/${layer}/${label}`;
      const before = ledger.length;
      const observation = await readSafeExtensions({ chainId: 31337, safe, version }, client, {
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(ledger.length - before, 7);
      assert(ledger.slice(before).every((row) => row.settled));
      return observation;
    }
    const empty = await observe("empty");
    assert.equal(empty.status, "complete");
    if (empty.status !== "complete") throw new Error("Expected complete");
    assert.deepEqual(empty.guard, { status: "observed", address: null });
    assert.deepEqual(empty.fallbackHandler, { status: "observed", address: null });
    assert.deepEqual(empty.modules, { status: "observed", addresses: [], continuation: false });
    phase = `${version}/${layer}/self-calls`;
    await selfCall(
      encodeFunctionData({
        abi: extensionsAbi,
        functionName: "setFallbackHandler",
        args: [fallback],
      }),
    );
    await modules.slice(0, 16).reduce<Promise<void>>(async (priorModule, module) => {
      await priorModule;
      await selfCall(
        encodeFunctionData({ abi: extensionsAbi, functionName: "enableModule", args: [module] }),
      );
    }, Promise.resolve());
    const sixteen = await observe("sixteen");
    assert.equal(sixteen.status, "complete");
    if (sixteen.status !== "complete") throw new Error("Expected complete");
    assert.deepEqual(sixteen.modules, {
      status: "observed",
      addresses: modules.slice(0, 16).reverse(),
      continuation: false,
    });
    assert.deepEqual(sixteen.fallbackHandler, { status: "observed", address: fallback });
    const seventeenth = modules[16];
    assert(seventeenth);
    await selfCall(
      encodeFunctionData({
        abi: extensionsAbi,
        functionName: "enableModule",
        args: [seventeenth],
      }),
    );
    const seventeen = await observe("seventeen");
    assert.equal(seventeen.status, "partial");
    if (seventeen.status !== "partial") throw new Error("Expected partial");
    assert.deepEqual(seventeen.modules, {
      status: "observed",
      addresses: modules.slice(1).reverse(),
      continuation: true,
    });
    const literal = await client.readContract({
      address: safe,
      abi: parseAbi([
        "function getModulesPaginated(address start,uint256 pageSize) view returns (address[] array,address next)",
      ]),
      functionName: "getModulesPaginated",
      args: [sentinel, 16n],
      blockNumber: BigInt(seventeen.blockNumber),
    });
    assert.deepEqual(literal[0], modules.slice(1).reverse());
    assert.equal(getAddress(literal[1]), version === "1.3.0" ? modules[0] : modules[1]);
    await selfCall(
      encodeFunctionData({ abi: extensionsAbi, functionName: "setGuard", args: [guard] }),
    );
    const configured = await observe("guard");
    assert.equal(configured.status, "partial");
    if (configured.status !== "partial") throw new Error("Expected partial");
    assert.deepEqual(configured.guard, { status: "observed", address: guard });
    if (version === "1.4.0") {
      const count = ledger.length;
      await assert.rejects(
        attestSafeRuntime({
          safe,
          expectedVersion: version,
          blockNumber: BigInt(configured.blockNumber),
          client,
        }),
        /unsupported Safe runtime attestation context/,
      );
      assert.equal(ledger.length, count);
    }
    results.push({
      version,
      layer,
      safe,
      nonce: String(nonce),
      empty,
      sixteen,
      seventeen,
      configured,
      literalCursor: literal[1],
      execution140StillRefused: version === "1.4.0",
    });
  }, Promise.resolve());
  assert.equal(results.length, 8);
  assert.equal(active, 0);
  assert.equal(pending.size, 0);
  assert(ledger.every((row) => row.settled));
  const output = process.argv[2];
  if (output)
    await writeFile(
      resolve(output),
      JSON.stringify(
        {
          scope: "owned-local-Anvil-only",
          tool: tool.trim(),
          ownedProcess: { pid: child.pid, host: "127.0.0.1", port },
          artifacts,
          variants: 8,
          observations: 32,
          observationCalls: 224,
          rpcCalls: ledger.length,
          peak,
          active,
          pending: pending.size,
          results,
          ledger,
        },
        null,
        2,
      ) + "\n",
    );
  console.log(
    `Safe extensions oracle passed: 8 releases, 32 seven-call observations, ${ledger.length} RPCs, max ${peak} active; no public runtime/authority claim.`,
  );
} catch (error) {
  const output = process.argv[2];
  if (output)
    await writeFile(
      resolve(output),
      JSON.stringify({ failed: true, phase, active, results, ledger }, null, 2) + "\n",
    );
  throw error;
} finally {
  await Promise.allSettled([...pending]);
  process.removeListener("SIGINT", stop);
  process.removeListener("SIGTERM", stop);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), delay(2000)]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
  }
}
