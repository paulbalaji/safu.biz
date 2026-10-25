/** Normal API Kit HTTP -> real Worker/SQLite -> owned official Safe/Anvil.
 * No injected inspection, public provider, production activation or SDK transport. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  lstat,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  zeroAddress,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  assertSafeExecutionReceipt,
  createProposal,
  createSafeGovernancePlan,
  encodeExecuteTransaction,
  readSafeState,
  safeAbi,
  safeTypedData,
  serializeSafeState,
  validateAndPackSignatures,
} from "@safu/core";
import { nativeCoordinationRecordSchema } from "@safu/core/native-coordination";
import { z } from "zod";

assert.equal(process.versions.node, "26.12.1");
const confirmationHistoryProfile = process.argv[2] === "--confirmations-history";
assert.equal(process.argv.length, confirmationHistoryProfile ? 3 : 2);
const maximumFunctional = confirmationHistoryProfile ? 7 : 4;
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const service = join(root, "apps/service");
const reportPath = process.env.SAFU_NATIVE_OWNED_CHAIN_REPORT;
assert(
  reportPath && isAbsolute(reportPath) && !reportPath.startsWith(`${root}/`),
  "Fresh absolute report outside repository required",
);
const directory = await mkdtemp(join(tmpdir(), "safu-native-owned-chain-"));
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sdkEntry = await realpath(fileURLToPath(import.meta.resolve("@safe-global/api-kit")));
const sdkRoot = resolve(dirname(sdkEntry), "../..");
assert.equal(sdkEntry, join(sdkRoot, "dist/esm/index.mjs"));
const sdkManifest = JSON.parse(await readFile(join(sdkRoot, "package.json"), "utf8"));
assert.equal(sdkManifest.name, "@safe-global/api-kit");
assert.equal(sdkManifest.version, "5.0.4");
assert.equal(
  digest(await readFile(sdkEntry)),
  "af5acfb92d1aece5b9417e8a3daad634e614eeb0f17813570cb4e08ff1a07535",
);
const { default: SafeApiKit } = await import(pathToFileURL(sdkEntry).href);
const localRequire = createRequire(import.meta.url);
const wranglerRoot = dirname(localRequire.resolve("wrangler/package.json"));
const wranglerEntry = join(wranglerRoot, "wrangler-dist/cli.js");
const inputFiles = [
  "apps/service/test/native-coordination.worker.ts",
  "apps/service/test/native-coordination-owned-chain.fixture.mjs",
  "contracts/artifacts/safe-1.5.0/Safe.json",
  "contracts/artifacts/safe-1.5.0/SafeProxy.json",
  "pnpm-lock.yaml",
];
async function snapshot() {
  const paths = [...inputFiles];
  async function walk(folder) {
    await (await readdir(join(root, folder))).sort().reduce(async (previous, name) => {
      await previous;
      const path = join(folder, name),
        stat = await lstat(join(root, path));
      assert(!stat.isSymbolicLink());
      if (stat.isDirectory()) await walk(path);
      else {
        assert(stat.isFile());
        paths.push(path);
      }
      assert(paths.length <= 512);
    }, Promise.resolve());
  }
  await ["apps/service/src", "packages/core/src", "packages/core/dist"].reduce(
    async (previous, folder) => {
      await previous;
      await walk(folder);
    },
    Promise.resolve(),
  );
  let total = 0;
  return Promise.all(
    [...new Set(paths)].sort().map(async (path) => {
      const stat = await lstat(join(root, path));
      assert(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8 * 1024 * 1024);
      const bytes = await readFile(join(root, path));
      total += bytes.length;
      assert(total <= 32 * 1024 * 1024);
      return { path, bytes: bytes.length, sha256: digest(bytes) };
    }),
  );
}
const before = await snapshot();
const sdkPins = {
  version: sdkManifest.version,
  entry: digest(await readFile(sdkEntry)),
  manifest: digest(await readFile(join(sdkRoot, "package.json"))),
  workspaceLock: digest(await readFile(join(root, "pnpm-lock.yaml"))),
};
const startedAt = Date.now(),
  stop = new AbortController();
const children = [],
  processes = [],
  functional = [],
  rpc = [],
  checkpoints = [];
let readyCalls = 0,
  checkpointCalls = 0,
  rpcRequestBytes = 0,
  rpcResponseBytes = 0,
  responseBytes = 0;
let worker, bridge, failure, report, failurePhase;
const cleanupFailures = [];
let phase = "setup";
function mark(value) {
  phase = value;
  console.log(
    JSON.stringify({ phase, functionalCalls: functional.length, workerRpcCalls: rpc.length }),
  );
}
const environment = {
  PATH: process.env.PATH,
  HOME: directory,
  XDG_CONFIG_HOME: join(directory, "config"),
  XDG_CACHE_HOME: join(directory, "cache"),
  CI: "true",
  NO_COLOR: "1",
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_NO_SKILLS_UPDATE_PROMPTS: "true",
  CLOUDFLARE_CF_FETCH_ENABLED: "false",
};
const anvilPath = join(process.env.HOME, ".foundry/bin/anvil");
function launch(command, args) {
  assert(!stop.signal.aborted);
  const child = spawn(command, args, {
    cwd: root,
    env: environment,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const record = { pid: child.pid, executable: command, exit: null, diagnostic: Buffer.alloc(0) };
  processes.push(record);
  children.push(child);
  child.once("exit", (code, signal) => {
    record.exit = { code, signal };
  });
  child.once("error", () => stop.abort(new Error("Owned child failed")));
  let bytes = 0;
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      bytes += chunk.length;
      record.diagnostic = Buffer.concat([
        record.diagnostic,
        chunk.subarray(0, Math.max(0, 65536 - record.diagnostic.length)),
      ]);
      if (bytes > 65536) stop.abort(new Error("Owned child output exceeded 64KiB"));
    });
  return child;
}
async function terminate(child) {
  if (!child?.pid) return;
  const exists = () => {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch (error) {
      if (error.code === "ESRCH") return false;
      throw error;
    }
  };
  const signal = (value) => {
    try {
      process.kill(-child.pid, value);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  async function waitGone(deadline) {
    if (!exists() || Date.now() >= deadline) return;
    await delay(25);
    await waitGone(deadline);
  }
  if (exists()) signal("SIGTERM");
  const deadline = Date.now() + 3000;
  await waitGone(deadline);
  if (exists()) {
    signal("SIGKILL");
    const reap = Date.now() + 3000;
    await waitGone(reap);
  }
  assert.equal(exists(), false, "Owned group must settle");
}
const interrupt = () => stop.abort(new Error("Owned chain fixture interrupted or exceeded 120s"));
process.once("SIGTERM", interrupt);
process.once("SIGINT", interrupt);
const timer = setTimeout(interrupt, 120000);
stop.signal.addEventListener(
  "abort",
  () => {
    for (const child of children)
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch (error) {
          if (error.code !== "ESRCH") console.error("Owned stop signal failed");
        }
      }
    bridge?.closeAllConnections();
  },
  { once: true },
);
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  await new Promise((done, reject) => server.close((error) => (error ? reject(error) : done())));
  return address.port;
}
const signal = () => AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
async function packet(origin, path, kind) {
  stop.signal.throwIfAborted();
  if (kind === "ready") assert(++readyCalls <= 20);
  else if (kind === "checkpoint") assert(++checkpointCalls <= 3);
  else assert(functional.length < maximumFunctional);
  const response = await fetch(origin + path, {
    headers: { Authorization: `Bearer ${key}` },
    redirect: "error",
    signal: signal(),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  assert(bytes.length <= 1024 * 1024);
  responseBytes += bytes.length;
  assert(responseBytes <= 4 * 1024 * 1024);
  assert.equal(response.status, 200);
  if (kind === "native")
    functional.push({
      method: "GET",
      path,
      status: response.status,
      sha256: digest(bytes),
      bytes: bytes.length,
    });
  return {
    text: bytes.toString("utf8"),
    value: JSON.parse(bytes.toString("utf8")),
    observedHttp: response.headers.get("x-fixture-owner-chain-http"),
  };
}
const mnemonic = "test test test test test test test test test test test junk";
const payer = mnemonicToAccount(mnemonic),
  owners = [1, 2, 3].map((addressIndex) => mnemonicToAccount(mnemonic, { addressIndex }));
const removed = owners[0];
assert(removed);
const key = Buffer.alloc(32, 7).toString("base64url");
const setupAbi = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
const artifactSchema = z.object({
  bytecode: z.string().regex(/^0x[0-9a-fA-F]+$/),
  deployedBytecode: z.string().regex(/^0x[0-9a-fA-F]+$/),
});
try {
  const rpcUrl = `http://127.0.0.1:${await freePort()}`;
  const origin = `http://127.0.0.1:${await freePort()}`;
  mark("anvil-start");
  const anvil = launch(anvilPath, [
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
    transport: http(rpcUrl, { retryCount: 0, timeout: 5000 }),
    cacheTime: 0,
  });
  const wallet = createWalletClient({
    chain: foundry,
    account: payer,
    transport: http(rpcUrl, { retryCount: 0, timeout: 5000 }),
  });
  let ready = false;
  await Array.from({ length: 40 }).reduce(async (previous) => {
    await previous;
    if (ready) return;
    stop.signal.throwIfAborted();
    try {
      assert.equal(await client.getChainId(), 31337);
      ready = true;
    } catch {
      assert(anvil.exitCode === null && anvil.signalCode === null);
      await delay(100);
    }
  }, Promise.resolve());
  assert(ready);
  const transactions = [];
  async function mined(hash, label) {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10000, retryCount: 0 });
    assert.equal(receipt.status, "success");
    transactions.push({ hash, label, blockNumber: receipt.blockNumber.toString() });
    return receipt;
  }
  async function deploy(file, args = []) {
    const artifact = artifactSchema.parse(
      JSON.parse(await readFile(join(root, `contracts/artifacts/safe-1.5.0/${file}.json`), "utf8")),
    );
    const receipt = await mined(
      await wallet.deployContract({
        abi: args.length ? parseAbi(["constructor(address singleton)"]) : [],
        bytecode: artifact.bytecode,
        args,
      }),
      file,
    );
    assert(receipt.contractAddress);
    const address = getAddress(receipt.contractAddress);
    assert.equal(
      keccak256(await client.getCode({ address })),
      keccak256(artifact.deployedBytecode),
    );
    return address;
  }
  const singleton = await deploy("Safe"),
    safe = await deploy("SafeProxy", [singleton]);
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
    "2of3 setup",
  );
  const initial = serializeSafeState(await readSafeState({ chainId: 31337, safe }, client));
  assert.equal(initial.nonce, "0");
  assert.equal(initial.threshold, 2);
  assert.equal(initial.owners.length, 3);
  const proposal = createProposal({
    chainId: 31337,
    safe,
    transaction: {
      to: payer.address,
      value: "0",
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "1",
    },
  });
  const signature = await removed.signTypedData(safeTypedData(proposal));
  let rpcPhase = "queued-admission";
  bridge = createServer(async (request, response) => {
    try {
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/");
      let body = "";
      for await (const chunk of request) {
        body += chunk.toString("utf8");
        assert(Buffer.byteLength(body) <= 8192);
      }
      rpcRequestBytes += Buffer.byteLength(body);
      assert(rpcRequestBytes <= 65536 && rpc.length < 14);
      const parsed = z
        .object({
          jsonrpc: z.literal("2.0"),
          id: z.union([z.number(), z.string()]),
          method: z.enum(["eth_chainId", "eth_blockNumber", "eth_call"]),
          params: z.array(z.unknown()).optional(),
        })
        .parse(JSON.parse(body));
      const row = { phase: rpcPhase, method: parsed.method, params: parsed.params ?? [] };
      rpc.push(row);
      const upstream = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: signal(),
      });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      assert(bytes.length <= 16384);
      rpcResponseBytes += bytes.length;
      assert(rpcResponseBytes <= 65536);
      assert.equal(upstream.status, 200);
      const result = z.object({ result: z.unknown() }).parse(JSON.parse(bytes.toString("utf8")));
      row.result = result.result;
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(bytes);
    } catch {
      stop.abort(new Error("Worker issued invalid or unbounded RPC"));
      response.writeHead(502);
      response.end();
    }
  });
  bridge.listen(0, "127.0.0.1");
  await once(bridge, "listening");
  const bridgeAddress = bridge.address();
  assert(bridgeAddress && typeof bridgeAddress !== "string");
  const config = join(directory, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({
      name: "safu-native-owned-chain-proof",
      main: join(service, "test/native-coordination.worker.ts"),
      compatibility_date: "2026-10-15",
      limits: { cpu_ms: 250 },
      durable_objects: {
        bindings: [{ name: "NATIVE_COORDINATION", class_name: "NativeCoordinationLocal" }],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["NativeCoordinationLocal"] }],
      vars: {
        FIXTURE_OFFSET: "0",
        FIXTURE_OWNER_CHAIN_QUALIFICATION: "1",
        SAFU_NATIVE_COORDINATION_ENABLED: "1",
        SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "1",
        NATIVE_COORDINATION_API_KEY: key,
        SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([{ chainId: 31337, safe }]),
        SAFU_RPC_URLS_JSON: JSON.stringify({
          31337: { name: "Owned", rpcUrl: `http://127.0.0.1:${bridgeAddress.port}` },
        }),
      },
    }),
  );
  async function startWorker() {
    worker = launch(process.execPath, [
      wranglerEntry,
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
    ]);
    let healthy = false;
    await Array.from({ length: 10 }).reduce(async (previous) => {
      await previous;
      if (healthy) return;
      try {
        await packet(origin, "/api/health", "ready");
        healthy = true;
      } catch {
        stop.signal.throwIfAborted();
        assert(worker.exitCode === null && worker.signalCode === null);
        await delay(500);
      }
    }, Promise.resolve());
    assert(healthy, "Owned Worker health readiness");
  }
  const nativeBase = `/api/native/v1/chains/31337/safes/${safe}/proposals`;
  const sdk = new SafeApiKit({
    chainId: 31337n,
    txServiceUrl: `${origin}/api/native/compat/v1/chains/31337/safes/${safe}/api`,
    apiKey: key,
  });
  async function checkpoint(label) {
    const { value, observedHttp } = await packet(origin, "/fixture/stats", "checkpoint");
    assert(value.ownerChain);
    value.http = z
      .object({
        requests: z
          .array(z.object({ method: z.string(), path: z.string(), status: z.number().int() }))
          .max(8),
        overflow: z.literal(false),
      })
      .parse(JSON.parse(observedHttp));
    assert.equal(value.ownerChain.proposals.length, 1);
    assert.equal(value.ownerChain.meta[0].records, 1);
    assert.equal(value.ownerChain.scopes.length, 1);
    assert.equal(typeof value.alarm, "number");
    checkpoints.push({ label, ...value });
    return value;
  }
  function storedState(value) {
    const { rate: _rate, ...state } = value.ownerChain;
    return { ...state, alarm: value.alarm };
  }
  function inspectWave(label, expectedState) {
    const rows = rpc.filter((row) => row.phase === label);
    assert.equal(rows.length, 7);
    assert.equal(rows.filter((row) => row.method === "eth_chainId").length, 1);
    assert.equal(rows.filter((row) => row.method === "eth_blockNumber").length, 1);
    const calls = rows.filter((row) => row.method === "eth_call");
    assert.equal(calls.length, 5);
    const values = new Map();
    for (const row of calls) {
      const [transaction, block] = row.params;
      assert(transaction && transaction.to.toLowerCase() === safe.toLowerCase());
      assert.equal(BigInt(block).toString(), expectedState.blockNumber);
      const decoded = decodeFunctionData({ abi: safeAbi, data: transaction.data });
      assert(!values.has(decoded.functionName));
      values.set(
        decoded.functionName,
        decodeFunctionResult({
          abi: safeAbi,
          functionName: decoded.functionName,
          data: row.result,
        }),
      );
    }
    assert.equal(values.get("VERSION"), "1.5.0");
    assert.equal(values.get("nonce").toString(), expectedState.nonce);
    assert.deepEqual(values.get("getOwners"), expectedState.owners);
    assert.equal(values.get("getThreshold"), 2n);
    assert.equal(values.get("getTransactionHash"), proposal.safeTxHash);
  }
  const confirmationHistoryReads = [];
  async function readConfirmationHistory(label, expected, expectedRpc) {
    assert(confirmationHistoryProfile && functional.length < maximumFunctional);
    const value = await sdk.getTransactionConfirmations(proposal.safeTxHash);
    assert.deepEqual(value, expected);
    assert.equal(rpc.length, expectedRpc, "Confirmation GET must not inspect the chain");
    functional.push({ method: "GET", path: "SDK getTransactionConfirmations", status: 200 });
    confirmationHistoryReads.push({ label, value });
  }
  const confirmationGet = {
    method: "GET",
    path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`,
    status: 200,
  };
  mark("worker-admission");
  await startWorker();
  await sdk.proposeTransaction({
    safeAddress: safe,
    safeTransactionData: { ...proposal.transaction, nonce: 1 },
    safeTxHash: proposal.safeTxHash,
    senderAddress: removed.address,
    senderSignature: signature,
  });
  functional.push({ method: "POST", path: "SDK proposeTransaction", status: 201 });
  assert.equal(rpc.length, 7);
  const original = await packet(origin, `${nativeBase}/${proposal.safeTxHash}`, "native");
  const originalRecord = nativeCoordinationRecordSchema.parse(original.value);
  assert.deepEqual(originalRecord.proposal, proposal);
  assert.equal(originalRecord.confirmations.length, 1);
  assert.equal(originalRecord.confirmations[0].signature, signature);
  assert.equal(originalRecord.confirmations[0].observation.nonceRelation, "queued");
  assert.equal(originalRecord.confirmations[0].observation.nonce, "0");
  inspectWave("queued-admission", initial);
  const expectedHistory = {
    count: 1,
    results: [
      {
        owner: removed.address,
        signature,
        submissionDate: new Date(originalRecord.confirmations[0].confirmedAt).toISOString(),
        signatureType: "EOA",
      },
    ],
  };
  if (confirmationHistoryProfile)
    await readConfirmationHistory("before-removal", expectedHistory, 7);
  const baseline = await checkpoint("before-removal");
  const physical = baseline.ownerChain.proposals[0];
  assert.equal(physical.hash, proposal.safeTxHash);
  assert.equal(physical.scope, `31337:${safe}`);
  assert.equal(physical.nonce_key, "1".padStart(78, "0"));
  assert.equal(physical.confirmations, 1);
  assert.equal(physical.expires_at, originalRecord.expiresAt);
  assert.equal(physical.created_at, originalRecord.createdAt);
  assert(baseline.ownerChain.indexes.some((index) => index.name === "native_scope_nonce"));
  assert(baseline.ownerChain.indexes.some((index) => index.name === "native_expiry"));
  assert.equal(baseline.signals.started, confirmationHistoryProfile ? 3 : 2);
  assert.equal(baseline.ownerChain.rate[0].count, confirmationHistoryProfile ? 3 : 2);
  assert.deepEqual(
    nativeCoordinationRecordSchema.parse(JSON.parse(baseline.ownerChain.proposals[0].record)),
    originalRecord,
  );
  assert.deepEqual(baseline.http.requests, [
    {
      method: "POST",
      path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v2/safes/${safe}/multisig-transactions/`,
      status: 201,
    },
    { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
    ...(confirmationHistoryProfile ? [confirmationGet] : []),
  ]);
  const governance = createSafeGovernancePlan({
    state: initial,
    change: { kind: "remove_owner", owner: removed.address, threshold: 2 },
  }).proposal;
  const approvals = await Promise.all(
    owners.slice(1).map(async (owner) => ({
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(governance)),
    })),
  );
  const packed = await validateAndPackSignatures(
    governance,
    approvals,
    initial.owners,
    initial.threshold,
  );
  mark("execute-owned-owner-removal");
  const removalReceipt = await mined(
    await wallet.sendTransaction({
      to: safe,
      data: encodeExecuteTransaction(governance, packed),
      gas: 500000n,
    }),
    "removeOwner nonce0",
  );
  assertSafeExecutionReceipt(governance, "1.5.0", removalReceipt);
  const current = serializeSafeState(await readSafeState({ chainId: 31337, safe }, client));
  assert.equal(current.nonce, "1");
  assert.equal(current.threshold, 2);
  assert.equal(current.owners.length, 2);
  assert(!current.owners.includes(removed.address));
  assert.deepEqual(new Set(current.owners), new Set(owners.slice(1).map((owner) => owner.address)));
  const currentApprovals = await Promise.all(
    owners.slice(1).map(async (owner) => ({
      owner: owner.address,
      signature: await owner.signTypedData(safeTypedData(proposal)),
    })),
  );
  await validateAndPackSignatures(proposal, currentApprovals, current.owners, current.threshold);
  rpcPhase = "removed-owner-refusal";
  mark("retry-exact-retained-signature");
  await assert.rejects(
    () => sdk.confirmTransaction(proposal.safeTxHash, signature),
    (error) => {
      assert.equal(error.name, "HttpError");
      assert.equal(error.statusCode, 422);
      assert.deepEqual(error.data, {
        code: "native_confirmation_invalid",
        detail: "Native owner API request failed.",
      });
      assert.equal(error.message, error.data.detail);
      return true;
    },
  );
  functional.push({
    method: "POST",
    path: "SDK confirmTransaction",
    status: 422,
    signatureSha256: digest(signature),
  });
  assert.equal(rpc.length, 14);
  inspectWave("removed-owner-refusal", current);
  const afterRefusal = await packet(origin, `${nativeBase}/${proposal.safeTxHash}`, "native");
  assert.equal(afterRefusal.text, original.text);
  if (confirmationHistoryProfile)
    await readConfirmationHistory("after-removal", expectedHistory, 14);
  const refused = await checkpoint("after-refusal");
  assert.equal(refused.signals.started, confirmationHistoryProfile ? 6 : 4);
  assert.deepEqual(storedState(refused), storedState(baseline));
  assert.equal(refused.ownerChain.rate[0].start, baseline.ownerChain.rate[0].start);
  assert.equal(refused.ownerChain.rate[0].count, confirmationHistoryProfile ? 6 : 4);
  assert.equal(
    functional.length,
    confirmationHistoryProfile ? 6 : 4,
    "No automatic SDK retries or fallback",
  );
  assert.deepEqual(refused.http.requests, [
    ...baseline.http.requests,
    {
      method: "POST",
      path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`,
      status: 422,
    },
    { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
    ...(confirmationHistoryProfile ? [confirmationGet] : []),
  ]);
  mark("restart-same-sqlite");
  await terminate(worker);
  await startWorker();
  if (confirmationHistoryProfile)
    await readConfirmationHistory("after-restart", expectedHistory, 14);
  const restarted = await checkpoint("after-restart");
  assert.deepEqual(storedState(restarted), storedState(baseline));
  assert.deepEqual(
    restarted.ownerChain.rate,
    confirmationHistoryProfile
      ? refused.ownerChain.rate.map((entry) => ({ ...entry, count: entry.count + 1 }))
      : refused.ownerChain.rate,
  );
  assert.equal(restarted.signals.started, confirmationHistoryProfile ? 1 : 0);
  assert.deepEqual(restarted.http.requests, confirmationHistoryProfile ? [confirmationGet] : []);
  assert.equal(rpc.length, 14);
  assert(Date.now() < originalRecord.expiresAt);
  stop.signal.throwIfAborted();
  report = {
    passed: true,
    qualification:
      "Unmodified APIKit5.0.4 normal Node HTTP to actual local Worker/SQLite and owned official Safe1.5/Anvil. Actual removeOwner nonce0 makes queuedproposal nonce1 current; exact former-owner signature refused after fresh RPC. Not production activation, public-chain/physical-wallet/provider or complete STS compatibility proof.",
    ...(confirmationHistoryProfile
      ? {
          profile: "retained-confirmation-history",
          confirmationHistoryReads,
          historyScope:
            "Historical admitted signatures; no current-owner, quorum or execution claim from GET.",
        }
      : {}),
    sdkPins,
    functional,
    readyCalls,
    checkpointCalls,
    rpc,
    rpcRequestBytes,
    rpcResponseBytes,
    responseBytes,
    initial,
    current,
    originalRecord,
    originalRecordSha256: digest(original.text),
    governance,
    removalReceipt: {
      transactionHash: removalReceipt.transactionHash,
      blockNumber: removalReceipt.blockNumber.toString(),
      blockHash: removalReceipt.blockHash,
    },
    transactions,
    checkpoints,
    assertions: {
      originalRecordEvidenceExpiryIndexAndAlarmUnchanged: true,
      currentNonceNotStale: true,
      remainingQuorumValid: true,
      noAutomaticRetry: true,
      workerInspections: 2,
      workerRpcCalls: 14,
      functionalHttp: maximumFunctional,
      readOnlyCheckpoints: 3,
      maximumHealthReads: 20,
      deadlineMs: 120000,
    },
  };
} catch (error) {
  failure = error;
  failurePhase = phase;
  console.error(
    JSON.stringify({
      phase,
      failureKind: error instanceof Error ? error.name : typeof error,
      functionalCalls: functional.length,
      workerRpcCalls: rpc.length,
    }),
  );
} finally {
  clearTimeout(timer);
  process.removeListener("SIGTERM", interrupt);
  process.removeListener("SIGINT", interrupt);
  mark("cleanup");
  await children.toReversed().reduce(async (previous, child) => {
    await previous;
    try {
      await terminate(child);
    } catch (error) {
      cleanupFailures.push({ stage: "child-stop", error });
    }
  }, Promise.resolve());
  try {
    if (bridge) {
      bridge.closeAllConnections();
      await new Promise((done, reject) =>
        bridge.close((error) => (error ? reject(error) : done())),
      );
    }
  } catch (error) {
    cleanupFailures.push({ stage: "bridge-close", error });
  }
  try {
    await rm(directory, { recursive: true, force: true });
  } catch (error) {
    cleanupFailures.push({ stage: "temporary-directory-remove", error });
  }
  if (cleanupFailures.length)
    failure = new AggregateError(
      [...(failure ? [failure] : []), ...cleanupFailures.map(({ error }) => error)],
      "Owned chain cleanup failed",
    );
}
const after = await snapshot();
assert.deepEqual(after, before, "Runtime/Core/contract inputs changed");
assert.equal(digest(await readFile(sdkEntry)), sdkPins.entry);
assert.equal(digest(await readFile(join(sdkRoot, "package.json"))), sdkPins.manifest);
await mkdir(dirname(reportPath), { recursive: true });
await writeFile(
  reportPath,
  JSON.stringify(
    {
      ...(report ?? { passed: false, phase, functional, rpc }),
      passed: failure === undefined,
      ...(failure
        ? {
            failure: {
              phase: failurePhase ?? phase,
              kind: failure instanceof Error ? failure.name : typeof failure,
            },
          }
        : {}),
      cleanupFailures: cleanupFailures.map(({ stage, error }) => ({
        stage,
        kind: error instanceof Error ? error.name : typeof error,
      })),
      processes: processes.map(({ diagnostic, ...record }) => ({
        ...record,
        diagnostic: diagnostic.toString("utf8").replaceAll(key, "[fixture credential redacted]"),
      })),
      sourceInputs: before,
      sourceBeforeAfterEqual: true,
      wallMs: Date.now() - startedAt,
    },
    null,
    2,
  ) + "\n",
  { flag: "wx", mode: 0o600 },
);
if (failure) throw failure;
console.log(
  JSON.stringify({
    passed: true,
    functionalHttp: functional.length,
    workerRpcCalls: rpc.length,
    checkpointCalls,
    reportPath,
  }),
);
