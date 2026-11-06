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
import { createServer, request as openRequest } from "node:http";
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
import {
  nativeCoordinationListSchema,
  nativeCoordinationRecordSchema,
  nativeCoordinationSubmissionSchema,
} from "@safu/core/native-coordination";
import { z } from "zod";

assert.equal(process.versions.node, "26.12.1");
const retainedListPaginationProfile = process.argv[2] === "--retained-list-pagination-safe130l2";
const concurrentConfirmationsProfile = process.argv[2] === "--concurrent-confirmations-safe130l2";
const confirmationHistoryProfile = process.argv[2] === "--confirmations-history";
const responseLossProfile = process.argv[2] === "--post-commit-response-loss";
const nativeListProfile = process.argv[2] === "--safe-info-safe130l2-native-list";
const nativeGetProfile = process.argv[2] === "--safe-info-safe130l2-native-get";
const safe130L2InfoProfile =
  process.argv[2] === "--safe-info-safe130l2" || nativeListProfile || nativeGetProfile;
const safe130L2Profile =
  safe130L2InfoProfile || concurrentConfirmationsProfile || retainedListPaginationProfile;
const safeInfoProfile = process.argv[2] === "--safe-info" || safe130L2InfoProfile;
const expectedSafeVersion = safe130L2Profile ? "1.3.0" : "1.5.0";
const safe130L2Artifacts = {
  Safe: {
    path: "contracts/artifacts/safe-1.3.0/GnosisSafeL2.json",
    sha256: "1e0b8f7e373a4e0568375a4038edd48dbc1611a2f8d8ddb556c7c3032a6fdeea",
  },
  SafeProxy: {
    path: "contracts/artifacts/safe-1.3.0/GnosisSafeProxy.json",
    sha256: "c471f8d4ab81d290c7872cae0c8d1ac55fb5e47476f6e01225b8bcfa07421ddf",
  },
};
assert.equal(
  process.argv.length,
  safeInfoProfile ||
    confirmationHistoryProfile ||
    responseLossProfile ||
    concurrentConfirmationsProfile ||
    retainedListPaginationProfile
    ? 3
    : 2,
);
const maximumFunctional = responseLossProfile
  ? 8
  : retainedListPaginationProfile
    ? 13
    : concurrentConfirmationsProfile
      ? 13
      : nativeListProfile || nativeGetProfile
        ? 12
        : safeInfoProfile
          ? 9
          : confirmationHistoryProfile
            ? 7
            : 4;
const maximumWorkerRpc = responseLossProfile
  ? 28
  : retainedListPaginationProfile
    ? 28
    : concurrentConfirmationsProfile
      ? 49
      : safeInfoProfile
        ? 82
        : 14;
const maximumRpcRequestBytes =
  safeInfoProfile || concurrentConfirmationsProfile ? 128 * 1024 : 65536;
const maximumRpcResponseBytes =
  safeInfoProfile || concurrentConfirmationsProfile ? 512 * 1024 : 65536;
const maximumRpcResponseBody =
  safeInfoProfile || concurrentConfirmationsProfile ? 64 * 1024 : 16384;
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
  ...(safe130L2Profile
    ? Object.values(safe130L2Artifacts).map((artifact) => artifact.path)
    : [
        "contracts/artifacts/safe-1.5.0/Safe.json",
        "contracts/artifacts/safe-1.5.0/SafeProxy.json",
      ]),
  "pnpm-lock.yaml",
  ...(nativeListProfile || retainedListPaginationProfile || nativeGetProfile
    ? [
        "apps/cli/src/index.ts",
        "apps/cli/src/json-input.ts",
        "apps/cli/src/native-list.ts",
        "apps/cli/src/native-http.ts",
        "apps/cli/src/native-execution-reference.ts",
        ...(nativeGetProfile ? ["apps/cli/src/native-get.ts"] : []),
      ]
    : []),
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
  if (nativeListProfile || retainedListPaginationProfile || nativeGetProfile) {
    await walk("apps/cli/dist");
    const compiled = paths.filter((path) => path.startsWith("apps/cli/dist/"));
    assert.equal(
      compiled.length,
      26,
      "Native CLI source growth: exactly thirteen JS modules plus thirteen source maps",
    );
    assert.equal(compiled.filter((path) => path.endsWith(".js")).length, 13);
    assert.equal(compiled.filter((path) => path.endsWith(".js.map")).length, 13);
    assert(compiled.includes("apps/cli/dist/index.js"));
    assert(compiled.includes("apps/cli/dist/native-list.js"));
    assert(compiled.includes("apps/cli/dist/native-http.js"));
    const expectedCompiled = [
      "approval-publication",
      "errors",
      "index",
      "json-input",
      "native-execution-reference",
      "native-get",
      "native-http",
      "native-list",
      "publication-history",
      "publication-transport",
      "publication",
      "rpc-transport",
      "runtime",
    ]
      .flatMap((entryName) => [
        `apps/cli/dist/${entryName}.js`,
        `apps/cli/dist/${entryName}.js.map`,
      ])
      .sort();
    assert.deepEqual(compiled, expectedCompiled, "No other compiled CLI leaf-set change accepted");
  }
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
  responseBytes = 0,
  rpcActive = 0,
  rpcPeak = 0;
let worker, bridge, failure, report, failurePhase;
const cleanupFailures = [];
let phase = "setup";
const responseLossEvidence = { stateCalls: [], rawCalls: [], reset: {} };
let responseLossControlCalls = 0;
function responseLossInboundBound() {
  if (responseLossProfile)
    assert(functional.length + readyCalls + checkpointCalls + responseLossControlCalls <= 40);
}
function mark(value) {
  phase = value;
  console.log(
    JSON.stringify({ phase, functionalCalls: functional.length, workerRpcCalls: rpc.length }),
  );
}
if (responseLossProfile) assert(process.env.HOME && isAbsolute(process.env.HOME));
const environment = {
  PATH: process.env.PATH,
  HOME: responseLossProfile ? process.env.HOME : directory,
  XDG_CONFIG_HOME: join(directory, "config"),
  XDG_CACHE_HOME: join(directory, "cache"),
  CI: "true",
  NO_COLOR: "1",
  WRANGLER_SEND_METRICS: "false",
  WRANGLER_NO_SKILLS_UPDATE_PROMPTS: "true",
  CLOUDFLARE_CF_FETCH_ENABLED: "false",
};
const anvilPath = join(process.env.HOME, ".foundry/bin/anvil");
function launch(command, args, childEnvironment = environment) {
  assert(!stop.signal.aborted);
  if (responseLossProfile) {
    assert.equal(childEnvironment.HOME, process.env.HOME, "Response loss preserves actual HOME");
    assert(children.length < 3, "Response loss: Anvil and two Worker starts");
  }
  if (nativeListProfile)
    assert(children.length < 6, "Anvil + two Worker starts + three CLI children only");
  if (nativeGetProfile)
    assert(children.length < 6, "Native-get: Anvil + two Worker starts + three CLI children only");
  if (retainedListPaginationProfile)
    assert(
      children.length < 10,
      "Retained pagination: Anvil + two Worker starts + seven CLI children only",
    );
  if (concurrentConfirmationsProfile)
    assert(children.length < 3, "Concurrent profile: Anvil plus two Worker starts only");
  const child = spawn(command, args, {
    cwd: root,
    env: childEnvironment,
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
  let attempted;
  if (responseLossProfile && kind === "native") {
    attempted = { method: "GET", path, status: null };
    functional.push(attempted);
  }
  responseLossInboundBound();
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
  if (attempted)
    Object.assign(attempted, {
      status: response.status,
      sha256: digest(bytes),
      bytes: bytes.length,
    });
  else if (kind === "native")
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
  const officialInfoRuntimes = new Map();
  async function mined(hash, label) {
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10000, retryCount: 0 });
    assert.equal(receipt.status, "success");
    transactions.push({ hash, label, blockNumber: receipt.blockNumber.toString() });
    return receipt;
  }
  async function deploy(file, args = []) {
    const selected = safe130L2Profile ? safe130L2Artifacts[file] : undefined;
    if (safe130L2Profile) assert(selected, "Only the two fixed official SafeL2 artifacts");
    const bytes = await readFile(
      join(root, selected?.path ?? `contracts/artifacts/safe-1.5.0/${file}.json`),
    );
    if (selected) assert.equal(digest(bytes), selected.sha256);
    const artifact = artifactSchema.parse(JSON.parse(bytes.toString("utf8")));
    const receipt = await mined(
      await wallet.deployContract({
        abi: args.length ? parseAbi(["constructor(address singleton)"]) : [],
        bytecode: artifact.bytecode,
        args,
      }),
      file,
    );
    if (safeInfoProfile) officialInfoRuntimes.set(file, artifact.deployedBytecode);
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
  let mergeBarrier;
  const concurrentEvidence = {
    barrier: null,
    busy: null,
    merge: null,
    retries: null,
    conflict: null,
  };
  bridge = createServer(async (request, response) => {
    let counted = false;
    try {
      if (
        safeInfoProfile ||
        concurrentConfirmationsProfile ||
        retainedListPaginationProfile ||
        responseLossProfile
      ) {
        rpcActive++;
        counted = true;
        rpcPeak = Math.max(rpcPeak, rpcActive);
        assert(rpcActive <= (concurrentConfirmationsProfile ? 8 : 4));
      }
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/");
      let body = "";
      for await (const chunk of request) {
        body += chunk.toString("utf8");
        assert(Buffer.byteLength(body) <= 8192);
      }
      rpcRequestBytes += Buffer.byteLength(body);
      assert(rpcRequestBytes <= maximumRpcRequestBytes && rpc.length < maximumWorkerRpc);
      const parsed = z
        .object({
          jsonrpc: z.literal("2.0"),
          id: z.union([z.number(), z.string()]),
          method: z.enum(
            safeInfoProfile
              ? [
                  "eth_chainId",
                  "eth_blockNumber",
                  "eth_call",
                  "eth_getBlockByNumber",
                  "eth_getStorageAt",
                  "eth_getCode",
                ]
              : ["eth_chainId", "eth_blockNumber", "eth_call"],
          ),
          params: z.array(z.unknown()).optional(),
        })
        .parse(JSON.parse(body));
      const row = { phase: rpcPhase, method: parsed.method, params: parsed.params ?? [] };
      rpc.push(row);
      if (
        concurrentConfirmationsProfile &&
        mergeBarrier &&
        rpcPhase === "concurrent-merge" &&
        parsed.method === "eth_chainId"
      ) {
        const barrier = mergeBarrier;
        assert(barrier.arrivals.length < 2 && Date.now() < barrier.deadline);
        barrier.arrivals.push({
          ordinal: barrier.arrivals.length,
          at: Date.now(),
          rpcIndex: rpc.length - 1,
        });
        if (barrier.arrivals.length === 2) barrier.arrived();
        await barrier.released;
        stop.signal.throwIfAborted();
        assert(barrier.releasedAt !== null && barrier.releasedAt <= barrier.deadline);
      }
      const upstream = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: signal(),
      });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      assert(bytes.length <= maximumRpcResponseBody);
      rpcResponseBytes += bytes.length;
      assert(rpcResponseBytes <= maximumRpcResponseBytes);
      assert.equal(upstream.status, 200);
      const result = z.object({ result: z.unknown() }).parse(JSON.parse(bytes.toString("utf8")));
      row.result = result.result;
      if (concurrentConfirmationsProfile || retainedListPaginationProfile) {
        row.responseStatus = upstream.status;
        row.responseBytes = bytes.length;
        row.responseSha256 = digest(bytes);
        row.responseBodyUtf8 = bytes.toString("utf8");
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(bytes);
    } catch {
      stop.abort(new Error("Worker issued invalid or unbounded RPC"));
      response.writeHead(502);
      response.end();
    } finally {
      if (counted) rpcActive--;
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
        ...(responseLossProfile ? { FIXTURE_POST_COMMIT_RESPONSE_LOSS: "1" } : {}),
        ...(retainedListPaginationProfile
          ? { FIXTURE_OWNER_CHAIN_PAGINATION_QUALIFICATION: "1" }
          : {}),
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
    assert.equal(value.ownerChain.proposals.length, retainedListPaginationProfile ? 3 : 1);
    assert.equal(value.ownerChain.meta[0].records, retainedListPaginationProfile ? 3 : 1);
    assert.equal(value.ownerChain.scopes.length, 1);
    assert.equal(typeof value.alarm, "number");
    checkpoints.push({ label, ...value });
    return value;
  }
  function storedState(value) {
    const { rate: _rate, ...state } = value.ownerChain;
    return { ...state, alarm: value.alarm };
  }
  function inspectWave(label, expectedState, suppliedRows, expectedProposal = proposal) {
    const rows = suppliedRows ?? rpc.filter((row) => row.phase === label);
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
      if (retainedListPaginationProfile && decoded.functionName === "getTransactionHash") {
        const tx = expectedProposal.transaction;
        assert.deepEqual(decoded.args, [
          tx.to,
          BigInt(tx.value),
          tx.data,
          tx.operation,
          BigInt(tx.safeTxGas),
          BigInt(tx.baseGas),
          BigInt(tx.gasPrice),
          tx.gasToken,
          tx.refundReceiver,
          BigInt(tx.nonce),
        ]);
      }
      values.set(
        decoded.functionName,
        decodeFunctionResult({
          abi: safeAbi,
          functionName: decoded.functionName,
          data: row.result,
        }),
      );
    }
    assert.equal(values.get("VERSION"), expectedSafeVersion);
    assert.equal(values.get("nonce").toString(), expectedState.nonce);
    assert.deepEqual(values.get("getOwners"), expectedState.owners);
    assert.equal(values.get("getThreshold"), 2n);
    assert.equal(values.get("getTransactionHash"), expectedProposal.safeTxHash);
  }
  const safeInfoReads = [];
  let safeInfoDecodedBytes = 0;
  const infoPath = `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/safes/${safe}/`;
  const infoHttp = { method: "GET", path: infoPath, status: 200 };
  const pendingHttp = {
    method: "GET",
    path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v2/safes/${safe}/multisig-transactions/`,
    status: 501,
  };
  const infoAbi = parseAbi([
    "function VERSION() view returns (string)",
    "function nonce() view returns (uint256)",
    "function getOwners() view returns (address[])",
    "function getThreshold() view returns (uint256)",
    "function getModulesPaginated(address start,uint256 pageSize) view returns (address[],address)",
  ]);
  const sentinel = "0x0000000000000000000000000000000000000001";
  const guardSlot = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
  const fallbackSlot = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
  function inspectInfoWave(label, state) {
    const rows = rpc.filter((row) => row.phase === label);
    assert.equal(rows.length, 17);
    assert.deepEqual(
      Object.fromEntries(
        ["eth_chainId", "eth_getBlockByNumber", "eth_call", "eth_getStorageAt", "eth_getCode"].map(
          (method) => [method, rows.filter((row) => row.method === method).length],
        ),
      ),
      { eth_chainId: 2, eth_getBlockByNumber: 4, eth_call: 6, eth_getStorageAt: 3, eth_getCode: 2 },
    );
    assert(!rows.some((row) => row.method === "eth_blockNumber"));
    const at = `0x${BigInt(state.blockNumber).toString(16)}`;
    assert.equal(rows[0].method, "eth_chainId");
    assert.equal(rows[1].method, "eth_getBlockByNumber");
    const headers = rows.filter((row) => row.method === "eth_getBlockByNumber");
    assert.deepEqual(
      headers.map((row) => row.params),
      [
        ["latest", false],
        ["latest", false],
        [at, false],
        [at, false],
      ],
    );
    const parsedHeaders = headers.map((row) =>
      z
        .object({
          number: z.string().regex(/^0x[0-9a-f]+$/),
          hash: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
        })
        .parse(row.result),
    );
    for (const value of parsedHeaders) {
      assert.equal(BigInt(value.number).toString(), state.blockNumber);
      assert.equal(value.hash, parsedHeaders[0].hash);
    }
    for (const chainObservation of rows.filter((row) => row.method === "eth_chainId"))
      assert.equal(BigInt(chainObservation.result), 31337n);
    for (const blockObservation of rows.filter((row) =>
      ["eth_call", "eth_getStorageAt", "eth_getCode"].includes(row.method),
    ))
      assert.equal(blockObservation.params.at(-1), at);
    const calls = rows.filter((row) => row.method === "eth_call");
    const decoded = calls.map((row) => {
      const transaction = row.params[0];
      assert.equal(getAddress(transaction.to), safe);
      return { row, call: decodeFunctionData({ abi: infoAbi, data: transaction.data }) };
    });
    assert.deepEqual(
      rows
        .slice(2, 6)
        .map((row) => decodeFunctionData({ abi: infoAbi, data: row.params[0].data }).functionName)
        .sort(),
      ["VERSION", "nonce", "getOwners", "getThreshold"].sort(),
    );
    assert.deepEqual(
      decoded.map(({ call }) => call.functionName).sort(),
      ["VERSION", "VERSION", "nonce", "getOwners", "getThreshold", "getModulesPaginated"].sort(),
    );
    for (const { row, call } of decoded) {
      const value = decodeFunctionResult({
        abi: infoAbi,
        functionName: call.functionName,
        data: row.result,
      });
      if (call.functionName === "VERSION") assert.equal(value, expectedSafeVersion);
      else if (call.functionName === "nonce") assert.equal(value.toString(), state.nonce);
      else if (call.functionName === "getOwners") assert.deepEqual(value, state.owners);
      else if (call.functionName === "getThreshold") assert.equal(value, BigInt(state.threshold));
      else {
        assert.deepEqual(call.args, [sentinel, 16n]);
        assert.deepEqual(value, [[], sentinel]);
      }
    }
    const storage = rows.filter((row) => row.method === "eth_getStorageAt");
    assert.deepEqual(
      storage.map((row) => row.params[1]).sort(),
      [guardSlot, fallbackSlot, "0x0"].sort(),
    );
    for (const row of storage) {
      assert.equal(getAddress(row.params[0]), safe);
      assert.match(row.result, /^0x[0-9a-fA-F]{64}$/);
      assert.equal(
        getAddress(`0x${row.result.slice(-40)}`),
        row.params[1] === "0x0" ? singleton : zeroAddress,
      );
    }
    const code = rows.filter((row) => row.method === "eth_getCode");
    assert.deepEqual(code.map((row) => getAddress(row.params[0])).sort(), [safe, singleton].sort());
    for (const row of code) {
      const expected = officialInfoRuntimes.get(
        getAddress(row.params[0]) === safe ? "SafeProxy" : "Safe",
      );
      assert(expected);
      assert.equal(row.result.toLowerCase(), expected.toLowerCase());
    }
    assert.equal(rpcActive, 0);
    assert(rpcPeak <= 4);
  }
  async function readSafeInfo(label, state) {
    assert(safeInfoProfile && functional.length < maximumFunctional);
    rpcPhase = label;
    const value = await sdk.getSafeInfo(safe);
    const bytes = Buffer.byteLength(JSON.stringify(value));
    assert(bytes <= 16 * 1024);
    safeInfoDecodedBytes += bytes;
    assert(safeInfoDecodedBytes <= 3 * 16 * 1024);
    assert.deepEqual(value, {
      address: safe,
      nonce: state.nonce,
      threshold: state.threshold,
      owners: state.owners,
      singleton,
      modules: [],
      fallbackHandler: zeroAddress,
      guard: zeroAddress,
      version: expectedSafeVersion,
    });
    functional.push(infoHttp);
    safeInfoReads.push({ label, value, decodedObjectBytes: bytes });
    inspectInfoWave(label, state);
  }
  const nativeListReads = [];
  let nativeListOutputBytes = 0;
  const nativeListHttp = { method: "GET", path: nativeBase, status: 200 };
  async function readNativeList(label, record) {
    assert(
      nativeListProfile && nativeListReads.length < 3 && functional.length < maximumFunctional,
    );
    stop.signal.throwIfAborted();
    const tokenEnv = "SAFU_OWNED_NATIVE_LIST_TOKEN";
    const childEnvironment = { ...environment, [tokenEnv]: key };
    assert(!Object.hasOwn(childEnvironment, "SAFU_PRIVATE_KEY"));
    assert(!Object.hasOwn(childEnvironment, "SAFU_RPC_URL"));
    const entry = join(root, "apps/cli/dist/index.js");
    const args = [
      entry,
      "native-list",
      "--chain-id",
      "31337",
      "--safe",
      safe,
      "--native-url",
      origin + "/",
      "--native-token-env",
      tokenEnv,
      "--nonce-gte",
      "1",
      "--limit",
      "1",
    ];
    const rpcBefore = rpc.length;
    const observedBefore = Date.now();
    const child = launch(process.execPath, args, childEnvironment);
    const processRecord = processes.at(-1);
    assert.equal(processRecord.pid, child.pid);
    let stdout = Buffer.alloc(0),
      stderrBytes = 0;
    child.stdout.on("data", (chunk) => {
      if (stdout.length + chunk.length > 65536) {
        stop.abort(new Error("Owned native-list stdout exceeded 64KiB"));
        return;
      }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on("data", (chunk) => {
      stderrBytes += chunk.length;
    });
    const [code, childSignal] = await once(child, "close", {
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]),
    });
    stop.signal.throwIfAborted();
    assert.deepEqual({ code, signal: childSignal }, { code: 0, signal: null });
    assert.deepEqual(processRecord.exit, { code: 0, signal: null });
    assert.equal(stderrBytes, 0);
    let groupGone = false;
    try {
      process.kill(-child.pid, 0);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      groupGone = true;
    }
    assert(groupGone, "Compiled CLI child group closed before accepting output");
    nativeListOutputBytes += stdout.length;
    assert(nativeListOutputBytes <= 3 * 65536);
    const value = nativeCoordinationListSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout)),
    );
    assert.deepEqual(value.scope, { chainId: 31337, safe });
    assert.equal(value.schemaVersion, "safu.native-proposals.v1");
    assert.equal(value.coverage, "retained-native-records");
    assert.equal(value.count, 1);
    assert.equal(value.next, null);
    assert.deepEqual(value.results, [
      {
        safeTxHash: proposal.safeTxHash,
        nonce: "1",
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        confirmations: 1,
      },
    ]);
    assert(value.observedAt >= observedBefore && value.observedAt <= Date.now());
    assert(value.observedAt < record.expiresAt);
    assert.equal(record.expiresAt - record.createdAt, 7 * 24 * 60 * 60 * 1000);
    assert.equal(rpc.length, rpcBefore, "Retained-list CLI must issue no chain RPC");
    const { observedAt: _observedAt, ...stable } = value;
    if (nativeListReads.length) {
      const { observedAt: _previousObservedAt, ...previous } = nativeListReads[0].value;
      assert.deepEqual(
        stable,
        previous,
        "Retained metadata/revision is stable, never current-owner authority",
      );
    }
    functional.push(nativeListHttp);
    nativeListReads.push({
      label,
      value,
      stdoutBytes: stdout.length,
      stdoutSha256: digest(stdout),
      executable: process.execPath,
      args,
      pid: child.pid,
      exit: processRecord.exit,
      close: { code, signal: childSignal },
      groupGone,
      stderrBytes,
      privateKeyEnvironmentAbsent: true,
      chainRpcBefore: rpcBefore,
      chainRpcAfter: rpc.length,
    });
  }
  function joinNativeListCheckpoint(value) {
    if (!nativeListProfile) return;
    assert.equal(nativeListReads.at(-1).value.revision, value.ownerChain.meta[0].revision);
    assert.equal(nativeListReads.at(-1).value.count, value.ownerChain.meta[0].records);
  }
  const nativeGetReads = [];
  let nativeGetOutputBytes = 0;
  const nativeGetHttp = {
    method: "GET",
    path: `${nativeBase}/${proposal.safeTxHash}`,
    status: 200,
  };
  async function readNativeGet(label, record) {
    assert(nativeGetProfile && nativeGetReads.length < 3 && functional.length < maximumFunctional);
    stop.signal.throwIfAborted();
    mark(`native-get-${label}`);
    const expectedJSON = JSON.stringify(nativeCoordinationRecordSchema.parse(record));
    const expectedStdoutBytes = Buffer.byteLength(expectedJSON + "\n");
    assert(
      expectedStdoutBytes <= 65536,
      "Existing64KiB CLI output bound must fit the actual retained record",
    );
    const tokenEnv = "SAFU_OWNED_NATIVE_GET_TOKEN";
    const childEnvironment = { ...environment, [tokenEnv]: key };
    assert(!Object.hasOwn(childEnvironment, "SAFU_PRIVATE_KEY"));
    assert(!Object.hasOwn(childEnvironment, "SAFU_RPC_URL"));
    const args = [
      join(root, "apps/cli/dist/index.js"),
      "native-get",
      "--chain-id",
      "31337",
      "--safe",
      safe,
      "--safe-tx-hash",
      proposal.safeTxHash,
      "--native-url",
      origin + "/",
      "--native-token-env",
      tokenEnv,
    ];
    const rpcBefore = rpc.length;
    const child = launch(process.execPath, args, childEnvironment);
    const processRecord = processes.at(-1);
    assert.equal(processRecord.pid, child.pid);
    let stdout = Buffer.alloc(0),
      stderrBytes = 0;
    child.stdout.on("data", (chunk) => {
      if (stdout.length + chunk.length > 65536) {
        stop.abort(new Error("Owned native-get stdout exceeded existing64KiB"));
        return;
      }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on("data", (chunk) => {
      stderrBytes += chunk.length;
    });
    const [code, childSignal] = await once(child, "close", {
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]),
    });
    stop.signal.throwIfAborted();
    assert.deepEqual({ code, signal: childSignal }, { code: 0, signal: null });
    assert.deepEqual(processRecord.exit, { code: 0, signal: null });
    assert.equal(stderrBytes, 0);
    let groupGone = false;
    try {
      process.kill(-child.pid, 0);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      groupGone = true;
    }
    assert(groupGone, "Compiled CLI child group closed before accepting output");
    nativeGetOutputBytes += stdout.length;
    assert(nativeGetOutputBytes <= 3 * 65536);
    const rawStdout = new TextDecoder("utf-8", { fatal: true }).decode(stdout);
    const value = nativeCoordinationRecordSchema.parse(JSON.parse(rawStdout));
    const recordJSON = JSON.stringify(value);
    assert.equal(
      rawStdout,
      recordJSON + "\n",
      "CLI returns one complete compact record plus newline",
    );
    assert.equal(recordJSON, expectedJSON);
    assert.equal(stdout.length, expectedStdoutBytes);
    assert.deepEqual(
      value,
      record,
      "Every signed field, historical confirmation, timestamp and optional reference retained",
    );
    assert.deepEqual(value.proposal, proposal);
    assert.equal(value.proposal.safe, safe);
    assert.equal(value.proposal.chainId, 31337);
    assert.equal(value.proposal.safeTxHash, proposal.safeTxHash);
    assert.equal(value.expiresAt - value.createdAt, 7 * 24 * 60 * 60 * 1000);
    assert.equal(value.confirmations.length, 1);
    assert.equal(value.confirmations[0].owner, removed.address);
    assert.equal(value.confirmations[0].signature, signature);
    assert.equal(rpc.length, rpcBefore, "Retained-get CLI issues no chain RPC");
    if (nativeGetReads.length) assert.deepEqual(value, nativeGetReads[0].value);
    functional.push(nativeGetHttp);
    nativeGetReads.push({
      label,
      value,
      rawStdout,
      recordJSON,
      recordBytes: Buffer.byteLength(recordJSON),
      recordSha256: digest(recordJSON),
      expectedStdoutBytes,
      stdoutBytes: stdout.length,
      stdoutSha256: digest(stdout),
      executable: process.execPath,
      args,
      pid: child.pid,
      exit: processRecord.exit,
      close: { code, signal: childSignal },
      groupGone,
      stderrBytes,
      privateKeyEnvironmentAbsent: true,
      chainRpcBefore: rpcBefore,
      chainRpcAfter: rpc.length,
    });
  }
  function joinNativeGetCheckpoint(value) {
    if (!nativeGetProfile) return;
    const cli = nativeGetReads.at(-1);
    assert(cli && value.ownerChain.proposals.length === 1);
    const row = value.ownerChain.proposals[0];
    const retained = nativeCoordinationRecordSchema.parse(JSON.parse(row.record));
    assert.deepEqual(cli.value, retained);
    assert.equal(cli.recordJSON, row.record);
    assert.equal(cli.rawStdout, row.record + "\n");
    assert.equal(row.id, `31337:${safe}:${proposal.safeTxHash}`);
    assert.equal(row.scope, `31337:${safe}`);
    assert.equal(row.hash, proposal.safeTxHash);
    assert.equal(row.nonce_key, proposal.transaction.nonce.padStart(78, "0"));
    assert.equal(row.bytes, Buffer.byteLength(row.record));
    assert.equal(row.bytes, cli.recordBytes);
    assert.equal(digest(row.record), cli.recordSha256);
    assert.equal(row.confirmations, retained.confirmations.length);
    assert.equal(row.created_at, retained.createdAt);
    assert.equal(row.expires_at, retained.expiresAt);
    assert.equal(value.ownerChain.meta[0].revision, 1);
    assert.equal(value.ownerChain.meta[0].records, 1);
    assert.equal(value.ownerChain.meta[0].scopes, 1);
    assert.equal(value.ownerChain.meta[0].bytes, row.bytes);
    assert.equal(value.ownerChain.scopes[0].scope, row.scope);
    assert.equal(value.ownerChain.scopes[0].records, 1);
    assert.equal(value.ownerChain.scopes[0].bytes, row.bytes);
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
  const concurrentHistoryReads = [];
  let concurrentHistoryBytes = 0;
  let concurrentOwnerSignatures = [];
  function inspectConcurrentWave(label, expectedState) {
    const rows = rpc.filter((row) => row.phase === label);
    assert.equal(rows.length, 14);
    const lanes = [[], []],
      counts = new Map();
    for (const row of rows) {
      const requestKey =
        row.method === "eth_call"
          ? decodeFunctionData({ abi: safeAbi, data: row.params[0].data }).functionName
          : row.method;
      const lane = counts.get(requestKey) ?? 0;
      assert(lane < 2);
      lanes[lane].push(row);
      counts.set(requestKey, lane + 1);
    }
    for (const lane of lanes) inspectWave(label, expectedState, lane);
  }
  async function concurrentConfirmation(confirmationSignature, status, code) {
    assert(concurrentConfirmationsProfile && functional.length < maximumFunctional);
    if (status === 201) {
      assert.deepEqual(await sdk.confirmTransaction(proposal.safeTxHash, confirmationSignature), {
        signature: confirmationSignature,
      });
    } else {
      await assert.rejects(
        () => sdk.confirmTransaction(proposal.safeTxHash, confirmationSignature),
        (error) => {
          assert.equal(error.name, "HttpError");
          assert.equal(error.statusCode, status);
          assert.deepEqual(error.data, { code, detail: "Native owner API request failed." });
          assert.equal(error.message, error.data.detail);
          return true;
        },
      );
    }
    functional.push({
      method: "POST",
      path: "SDK confirmTransaction",
      status,
      signatureSha256: digest(confirmationSignature),
    });
  }
  async function readConcurrentHistory(label) {
    assert(
      concurrentConfirmationsProfile &&
        concurrentHistoryReads.length < 3 &&
        functional.length < maximumFunctional,
    );
    const rpcBefore = rpc.length;
    const value = await sdk.getTransactionConfirmations(proposal.safeTxHash);
    const bytes = Buffer.byteLength(JSON.stringify(value));
    assert(bytes <= 4096);
    concurrentHistoryBytes += bytes;
    assert(concurrentHistoryBytes <= 12288);
    assert.equal(rpc.length, rpcBefore);
    assert.deepEqual(Object.keys(value).sort(), ["count", "results"]);
    assert.equal(value.count, 3);
    assert.equal(value.results.length, 3);
    const expected = new Map([
      [removed.address, signature],
      ...concurrentOwnerSignatures.map((entry) => [entry.owner, entry.signature]),
    ]);
    const seen = new Set();
    for (const entry of value.results) {
      assert.deepEqual(Object.keys(entry).sort(), [
        "owner",
        "signature",
        "signatureType",
        "submissionDate",
      ]);
      assert(!seen.has(entry.owner));
      seen.add(entry.owner);
      assert.equal(entry.signature, expected.get(entry.owner));
      assert.equal(entry.signatureType, "EOA");
      assert.equal(new Date(entry.submissionDate).toISOString(), entry.submissionDate);
      assert(
        Date.parse(entry.submissionDate) >= originalRecord.createdAt &&
          Date.parse(entry.submissionDate) <= Date.now(),
      );
    }
    assert.equal(seen.size, 3);
    if (concurrentHistoryReads.length) assert.deepEqual(value, concurrentHistoryReads[0].value);
    functional.push({ method: "GET", path: "SDK getTransactionConfirmations", status: 200 });
    concurrentHistoryReads.push({
      label,
      value,
      decodedBytes: bytes,
      rpcBefore,
      rpcAfter: rpc.length,
    });
  }
  function historyFromRecord(record) {
    return {
      count: record.confirmations.length,
      results: record.confirmations.map((entry) => ({
        owner: entry.owner,
        signature: entry.signature,
        submissionDate: new Date(entry.confirmedAt).toISOString(),
        signatureType: "EOA",
      })),
    };
  }
  const confirmationGet = {
    method: "GET",
    path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`,
    status: 200,
  };
  async function qualifyRetainedPagination(originalRecord, originalResponse) {
    assert(retainedListPaginationProfile && functional.length === 2 && rpc.length === 7);
    const pages = [],
      cliReads = [],
      admissions = [],
      cursorFiles = [];
    let cliStdoutBytes = 0;
    const listHttp = (status) => ({ method: "GET", path: nativeBase, status });
    const proposeHttp = {
      method: "POST",
      path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v2/safes/${safe}/multisig-transactions/`,
      status: 201,
    };
    const confirmHttp = {
      method: "POST",
      path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`,
      status: 201,
    };
    const expected = new Map([
      [
        proposal.safeTxHash,
        {
          proposal,
          signatures: new Map([[removed.address, signature]]),
          from: originalRecord.createdAt,
          to: originalRecord.createdAt,
        },
      ],
    ]);
    async function readPage(label, cursor, status = 200) {
      assert(cliReads.length < 7 && functional.length < maximumFunctional);
      stop.signal.throwIfAborted();
      const tokenEnv = "SAFU_OWNED_NATIVE_LIST_TOKEN";
      const childEnvironment = { ...environment, [tokenEnv]: key };
      assert(!Object.hasOwn(childEnvironment, "SAFU_PRIVATE_KEY"));
      assert(!Object.hasOwn(childEnvironment, "SAFU_RPC_URL"));
      const args = [
        join(root, "apps/cli/dist/index.js"),
        "native-list",
        "--chain-id",
        "31337",
        "--safe",
        safe,
        "--native-url",
        origin + "/",
        "--native-token-env",
        tokenEnv,
        "--nonce-gte",
        "1",
        "--limit",
        "1",
      ];
      let cursorFile;
      if (cursor) {
        const body = Buffer.from(JSON.stringify(cursor) + "\n");
        assert(body.length <= 2048);
        cursorFile = join(directory, `retained-cursor-${cliReads.length}.json`);
        await writeFile(cursorFile, body, { flag: "wx", mode: 0o600 });
        cursorFiles.push({
          path: cursorFile,
          bytes: body.length,
          sha256: digest(body),
          value: cursor,
        });
        args.push("--cursor-file", cursorFile);
      }
      const rpcBefore = rpc.length,
        observedBefore = Date.now();
      const child = launch(process.execPath, args, childEnvironment),
        processRecord = processes.at(-1);
      assert.equal(processRecord.pid, child.pid);
      let stdout = Buffer.alloc(0),
        stderr = Buffer.alloc(0);
      child.stdout.on("data", (chunk) => {
        if (stdout.length + chunk.length > 4096) {
          stop.abort(new Error("Retained page stdout exceeded4KiB"));
          return;
        }
        stdout = Buffer.concat([stdout, chunk]);
      });
      child.stderr.on("data", (chunk) => {
        if (stderr.length + chunk.length > 1024) {
          stop.abort(new Error("Retained page stderr exceeded1KiB"));
          return;
        }
        stderr = Buffer.concat([stderr, chunk]);
      });
      const [code, childSignal] = await once(child, "close", {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]),
      });
      stop.signal.throwIfAborted();
      assert.deepEqual(
        { code, signal: childSignal },
        { code: status === 200 ? 0 : 1, signal: null },
      );
      assert.deepEqual(processRecord.exit, { code, signal: childSignal });
      let groupGone = false;
      try {
        process.kill(-child.pid, 0);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        groupGone = true;
      }
      assert(groupGone);
      assert.equal(rpc.length, rpcBefore, "Every explicit CLI page/refusal adds zero RPC");
      cliStdoutBytes += stdout.length;
      assert(cliStdoutBytes <= 32768);
      if (cursorFile) assert.equal(digest(await readFile(cursorFile)), cursorFiles.at(-1).sha256);
      let value = null;
      if (status === 200) {
        assert.equal(stderr.length, 0);
        value = nativeCoordinationListSchema.parse(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(stdout)),
        );
        assert.equal(value.coverage, "retained-native-records");
        assert.deepEqual(value.scope, { chainId: 31337, safe });
        assert.equal(value.count, 3);
        assert.equal(value.results.length, 1);
        assert(value.observedAt >= observedBefore && value.observedAt <= Date.now());
        if (cursor) {
          assert.equal(value.revision, cursor.revision);
          assert.equal(value.count, cursor.count);
          assert(value.observedAt >= cursor.observedAt);
        }
        pages.push({ label, value });
      } else {
        assert.equal(status, 409);
        assert.equal(stdout.length, 0);
        assert.equal(
          stderr.toString("utf8"),
          "safu: Native retained proposals could not be read (HTTP 409). Start a new list without the cursor. No request was retried.\n",
        );
      }
      functional.push(listHttp(status));
      cliReads.push({
        label,
        status,
        value,
        args,
        cursor: cursor ?? null,
        stdoutBytes: stdout.length,
        stdoutSha256: digest(stdout),
        stderrBytes: stderr.length,
        stderrSha256: digest(stderr),
        stderrUtf8: stderr.toString("utf8"),
        pid: child.pid,
        exit: processRecord.exit,
        close: { code, signal: childSignal },
        groupGone,
        privateKeyEnvironmentAbsent: true,
        chainRpcBefore: rpcBefore,
        chainRpcAfter: rpc.length,
      });
      return value;
    }
    const actor = owners[1];
    assert(actor && initial.owners.includes(actor.address));
    await ["1", "2"].reduce(async (previous, value) => {
      await previous;
      const candidate = createProposal({
        chainId: 31337,
        safe,
        transaction: { ...proposal.transaction, nonce: "2", value },
      });
      assert(!expected.has(candidate.safeTxHash));
      const signed = await actor.signTypedData(safeTypedData(candidate));
      const from = Date.now();
      rpcPhase = `pagination-propose-${value}`;
      await sdk.proposeTransaction({
        safeAddress: safe,
        safeTransactionData: { ...candidate.transaction, nonce: 2 },
        safeTxHash: candidate.safeTxHash,
        senderAddress: actor.address,
        senderSignature: signed,
      });
      const to = Date.now();
      functional.push({ ...proposeHttp, safeTxHash: candidate.safeTxHash });
      inspectWave(rpcPhase, initial, undefined, candidate);
      expected.set(candidate.safeTxHash, {
        proposal: candidate,
        signatures: new Map([[actor.address, signed]]),
        from,
        to,
      });
      admissions.push({
        phase: rpcPhase,
        proposal: candidate,
        owner: actor.address,
        signature: signed,
        from,
        to,
      });
    }, Promise.resolve());
    assert.equal(expected.size, 3);
    assert.equal(rpc.length, 21);
    const first = await readPage("before-merge-first");
    assert.equal(first.revision, 3);
    assert(first.next);
    assert.equal(first.next.offset, 1);
    const second = await readPage("before-merge-second", first.next);
    assert(second.next);
    assert.equal(second.next.offset, 2);
    assert.equal(second.revision, 3);
    assert.equal(first.results[0].nonce, "2");
    assert.equal(second.results[0].nonce, "2");
    assert(
      first.results[0].safeTxHash < second.results[0].safeTxHash,
      "Same-nonce identities sort by exact hash",
    );
    assert.notEqual(first.results[0].safeTxHash, second.results[0].safeTxHash);
    const mergeSignature = await actor.signTypedData(safeTypedData(proposal));
    rpcPhase = "pagination-current-owner-merge";
    assert.deepEqual(await sdk.confirmTransaction(proposal.safeTxHash, mergeSignature), {
      signature: mergeSignature,
    });
    functional.push(confirmHttp);
    inspectWave(rpcPhase, initial);
    expected.get(proposal.safeTxHash).signatures.set(actor.address, mergeSignature);
    assert.equal(rpc.length, 28);
    await readPage("stale-after-merge", first.next, 409);
    const beforeRestart = await checkpoint("pagination-after-merge-before-restart");
    function verifySql(value) {
      const meta = value.ownerChain.meta[0];
      assert.equal(meta.records, 3);
      assert.equal(meta.scopes, 1);
      assert.equal(meta.revision, 4);
      assert.equal(value.ownerChain.proposals.length, 3);
      assert.equal(value.ownerChain.scopes.length, 1);
      assert.equal(value.ownerChain.scopes[0].records, 3);
      let recordBytes = 0;
      const metadata = [];
      for (const row of value.ownerChain.proposals) {
        const retained = nativeCoordinationRecordSchema.parse(JSON.parse(row.record));
        const e = expected.get(row.hash);
        assert(e);
        assert.deepEqual(retained.proposal, e.proposal);
        assert.equal(row.hash, e.proposal.safeTxHash);
        assert.equal(row.scope, `31337:${safe}`);
        assert.equal(row.id, `${row.scope}:${row.hash}`);
        assert.equal(row.nonce_key, e.proposal.transaction.nonce.padStart(78, "0"));
        assert.equal(row.bytes, Buffer.byteLength(row.record));
        recordBytes += row.bytes;
        assert.equal(retained.createdAt, row.created_at);
        assert.equal(retained.expiresAt, row.expires_at);
        assert(retained.createdAt >= e.from && retained.createdAt <= e.to);
        assert.equal(retained.expiresAt - retained.createdAt, 7 * 24 * 60 * 60 * 1000);
        assert.equal(retained.confirmations.length, e.signatures.size);
        assert.equal(row.confirmations, e.signatures.size);
        const seen = new Set();
        for (const confirmation of retained.confirmations) {
          assert(!seen.has(confirmation.owner));
          seen.add(confirmation.owner);
          assert.equal(confirmation.signature, e.signatures.get(confirmation.owner));
          assert.equal(confirmation.observation.nonce, "0");
          assert.equal(confirmation.observation.nonceRelation, "queued");
          assert.equal(confirmation.observation.version, expectedSafeVersion);
        }
        if (row.hash === proposal.safeTxHash) {
          assert.equal(retained.createdAt, originalRecord.createdAt);
          assert.equal(retained.expiresAt, originalRecord.expiresAt);
          assert.deepEqual(
            retained.confirmations.find((entry) => entry.owner === removed.address),
            originalRecord.confirmations[0],
          );
        }
        metadata.push({
          safeTxHash: row.hash,
          nonce: retained.proposal.transaction.nonce,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          confirmations: row.confirmations,
        });
      }
      assert.equal(meta.bytes, recordBytes);
      assert.equal(value.ownerChain.scopes[0].bytes, recordBytes);
      return metadata.sort((a, b) =>
        BigInt(a.nonce) > BigInt(b.nonce)
          ? -1
          : BigInt(a.nonce) < BigInt(b.nonce)
            ? 1
            : a.safeTxHash < b.safeTxHash
              ? -1
              : a.safeTxHash > b.safeTxHash
                ? 1
                : 0,
      );
    }
    const rows = verifySql(beforeRestart);
    assert.equal(rows.length, 3);
    assert.deepEqual(first.results, [rows[0]]);
    assert.deepEqual(second.results, [rows[1]]);
    assert.equal(beforeRestart.signals.started, 8);
    assert.equal(beforeRestart.ownerChain.rate[0].count, 8);
    assert.deepEqual(beforeRestart.http.requests, [
      proposeHttp,
      { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
      proposeHttp,
      proposeHttp,
      listHttp(200),
      listHttp(200),
      confirmHttp,
      listHttp(409),
    ]);
    mark("pagination-restart-same-sqlite");
    await terminate(worker);
    await startWorker();
    const fresh = await readPage("after-restart-fresh-first");
    assert.equal(fresh.revision, 4);
    assert(fresh.next);
    assert.equal(fresh.next.key, first.next.key);
    assert.deepEqual(fresh.results, [rows[0]]);
    const continued = await readPage("after-restart-second", fresh.next);
    assert(continued.next);
    assert.deepEqual(continued.results, [rows[1]]);
    const last = await readPage("after-restart-third", continued.next);
    assert.equal(last.next, null);
    assert.deepEqual(last.results, [rows[2]]);
    assert.deepEqual(
      [fresh, continued, last].flatMap((page) => page.results),
      rows,
    );
    assert.equal(
      new Set([fresh, continued, last].flatMap((page) => page.results.map((row) => row.safeTxHash)))
        .size,
      3,
    );
    const afterPages = await checkpoint("pagination-after-restart-pages");
    assert.deepEqual(storedState(afterPages), storedState(beforeRestart));
    assert.deepEqual(verifySql(afterPages), rows);
    assert.equal(afterPages.signals.started, 3);
    assert.equal(afterPages.ownerChain.rate[0].count, 11);
    assert.equal(afterPages.ownerChain.rate[0].start, beforeRestart.ownerChain.rate[0].start);
    assert.deepEqual(afterPages.http.requests, [listHttp(200), listHttp(200), listHttp(200)]);
    await readPage("stale-after-restart", first.next, 409);
    const rpcBeforePending = rpc.length;
    await assert.rejects(
      () => sdk.getPendingTransactions(safe, { currentNonce: 1 }),
      (error) => {
        assert.equal(error.name, "HttpError");
        assert.equal(error.statusCode, 501);
        assert.equal(error.data.code, "native_compat_unsupported");
        assert.equal(error.message, error.data.detail);
        return true;
      },
    );
    functional.push(pendingHttp);
    assert.equal(rpc.length, rpcBeforePending);
    const afterRefusals = await checkpoint("pagination-after-restart-refusals");
    assert.deepEqual(storedState(afterRefusals), storedState(beforeRestart));
    assert.deepEqual(verifySql(afterRefusals), rows);
    assert.equal(afterRefusals.signals.started, 4);
    assert.equal(afterRefusals.ownerChain.rate[0].count, 12);
    assert.equal(afterRefusals.ownerChain.rate[0].start, beforeRestart.ownerChain.rate[0].start);
    assert.deepEqual(afterRefusals.http.requests, [
      listHttp(200),
      listHttp(200),
      listHttp(200),
      listHttp(409),
      pendingHttp,
    ]);
    assert.equal(functional.length, 13);
    assert.equal(rpc.length, 28);
    assert.equal(cliReads.length, 7);
    assert.equal(children.length, 10);
    assert.equal(processes.length, 10);
    assert.equal(checkpointCalls, 3);
    assert.equal(checkpoints.length, 3);
    assert.equal(
      transactions.length,
      3,
      "Only existing singleton/proxy/setup transactions; no execution/owner-change transaction in this cursor mode",
    );
    assert.equal(rpcActive, 0);
    assert(rpcPeak <= 4);
    assert.deepEqual(
      Object.fromEntries(
        ["eth_chainId", "eth_blockNumber", "eth_call"].map((method) => [
          method,
          rpc.filter((row) => row.method === method).length,
        ]),
      ),
      { eth_chainId: 4, eth_blockNumber: 4, eth_call: 20 },
    );
    assert(Date.now() < originalRecord.expiresAt);
    stop.signal.throwIfAborted();
    return {
      passed: true,
      profile: "retained-list-pagination-safe130l2",
      sdkPins,
      functional,
      readyCalls,
      checkpointCalls,
      rpc,
      rpcRequestBytes,
      rpcResponseBytes,
      responseBytes,
      initial,
      originalRecord,
      originalRecordSha256: digest(originalResponse.text),
      transactions,
      checkpoints,
      cliReads,
      cliStdoutBytes,
      cursorFiles,
      admissions,
      retainedMetadata: rows,
      mergeSignature,
      rpcPeak,
      rpcActive,
      nativeListCliPins: before.filter((input) => input.path.startsWith("apps/cli/")),
      qualification:
        "Owned official SafeL2 1.3.0/Anvil31337; ordinaryAPIKit admissions plus actual compiled native-list oneGET children to actual Worker/SQLite. Three retained identities inclsame-nonce competition; oldcursor409 before/after restart, explicit freshpages, fixedTTL/records/revision/alarm, pending501. Not complete Safe pending/history, App polling, currentquorum/execution authority or production activation.",
      assertions: {
        exactThreeRetainedIdentities: true,
        exactNonceThenHashOrdering: true,
        staleCursorBeforeAndAfterRestart409: true,
        restartPreservesAllThreeSQLRecordsAndFirstObservedAlarm: true,
        noImplicitPageOrRetry: true,
        listAndRefusalsAddedRpc: 0,
        privateSigningKeyAbsentFromCLI: true,
        pendingRemains501: true,
        workerInspections: 4,
        workerRpcCalls: 28,
        functionalHttp: 13,
        readOnlyCheckpoints: 3,
        maximumHealthReads: 20,
        deadlineMs: 120000,
      },
      limits: {
        functionalHttp: 13,
        workerRpcCalls: 28,
        checkpoints: 3,
        transactions: 3,
        children: 10,
        cliInvocations: 7,
        cliSuccessful: 5,
        cliStaleRefusals: 2,
        cliWorkMs: 15000,
        cliHttpMs: 10000,
        cliResponseBytes: 65536,
        cliStdoutPerChild: 4096,
        cliStderrPerChild: 1024,
        cliStdoutAggregate: 32768,
        cursorFileBytes: 2048,
        maximumPhysicalRpcHttp: 4,
        workerHttpJournalPerLifetime: 8,
        actualWorkerHttpLifetimes: [8, 5],
        requestBody: 8192,
        requestAggregate: 65536,
        responseBody: 16384,
        responseAggregate: 65536,
        packetResponseBody: 1048576,
        packetResponseAggregate: 4194304,
        finalReportBytes: 1048576,
        deadlineMs: 120000,
      },
      responseCounterScope:
        "responseBytes is existing packet() native/checkpoint/readiness bodies, not everySDK HTTP wire byte. CLI stdout/stderr and28 RPC raw response bodies/bytes/SHA separately retained under newmode bounds; HTTPjournal records method/path/status only, not rawquery or errorbody. CLI stderr+actualjournal prove409, not an invented independent raw409body capture.",
    };
  }
  async function qualifyResponseLoss(originalRecord, originalResponse) {
    assert(responseLossProfile && functional.length === 2 && rpc.length === 7);
    const confirmationPath = `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`;
    const owner = owners[1];
    assert(owner);
    const exactSignature = await owner.signTypedData(safeTypedData(proposal));
    const signatureSchema = nativeCoordinationSubmissionSchema.shape.confirmation.shape.signature;
    const confirmationSchema = z.strictObject({ signature: signatureSchema });
    const historySchema = z.strictObject({
      count: z.number().int().nonnegative().max(256),
      results: z
        .array(
          z.strictObject({
            owner: nativeCoordinationSubmissionSchema.shape.confirmation.shape.owner,
            signature: signatureSchema,
            submissionDate: z.string().datetime(),
            signatureType: z.enum(["EOA", "ETH_SIGN"]),
          }),
        )
        .max(256),
    });
    const expectedBody = JSON.stringify(confirmationSchema.parse({ signature: exactSignature }));
    assert(Buffer.byteLength(expectedBody) <= 256);
    const holdSchema = z.strictObject({
      armed: z.boolean(),
      holding: z.boolean(),
      released: z.boolean(),
      timedOut: z.boolean(),
      startedAt: z.number().int().nonnegative(),
      completedAt: z.number().int().nonnegative(),
      path: z.string().max(512),
      status: z.number().int().nonnegative(),
    });
    let stateProbes = 0,
      rawResponseBytes = 0;
    async function control(release = false) {
      if (release) assert(responseLossControlCalls - stateProbes === 0);
      else assert(++stateProbes <= 4);
      responseLossControlCalls++;
      responseLossInboundBound();
      const path = release ? "/fixture/post-commit-release" : "/fixture/post-commit-state";
      const response = await fetch(origin + path, {
        method: release ? "POST" : "GET",
        headers: { Authorization: `Bearer ${key}` },
        redirect: "error",
        signal: signal(),
      });
      assert.equal(response.status, 200);
      assert(response.body);
      const reader = response.body.getReader(),
        chunks = [];
      let bytes = 0;
      async function readNext() {
        const part = await reader.read();
        if (part.done) return;
        bytes += part.value.byteLength;
        assert(bytes <= 1024, "Response-loss control body <=1KiB");
        chunks.push(Buffer.from(part.value));
        return readNext();
      }
      try {
        await readNext();
      } finally {
        await reader.cancel();
        reader.releaseLock();
      }
      const value = holdSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      const httpAudit = z
        .strictObject({
          requests: z
            .array(
              z.strictObject({
                method: z.enum(["GET", "POST"]),
                path: z.string().max(512),
                status: z.number().int().min(100).max(599),
              }),
            )
            .max(8),
          overflow: z.literal(false),
        })
        .parse(JSON.parse(response.headers.get("x-fixture-owner-chain-http")));
      responseLossEvidence.stateCalls.push({ path, value, bytes, http: httpAudit });
      return value;
    }
    function rawPost(held) {
      assert(functional.length < maximumFunctional);
      const attempt = {
        method: "POST",
        path: confirmationPath,
        status: null,
        transport: held ? "lost-rest" : "rest-exact-retry",
      };
      functional.push(attempt);
      responseLossInboundBound();
      const row = { held, responseSeen: false, resetAt: null, startedAt: Date.now() };
      responseLossEvidence.rawCalls.push(row);
      const request = openRequest(origin + confirmationPath, {
        method: "POST",
        agent: false,
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(expectedBody)),
          ...(held ? { "x-fixture-post-commit-hold": "1" } : {}),
        },
      });
      let socket, finishReady, connectReady, finishClose, finishResponse;
      const finished = new Promise((done) => {
        finishReady = done;
      });
      const connected = new Promise((done) => {
        connectReady = done;
      });
      const closed = new Promise((done) => {
        finishClose = done;
      });
      const responseDone = new Promise((done) => {
        finishResponse = done;
      });
      const cancel = () => {
        row.error ??= "actor_aborted";
        request.destroy();
      };
      stop.signal.addEventListener("abort", cancel, { once: true });
      const requestTimer = setTimeout(() => {
        row.error ??= "raw_request_deadline";
        request.destroy();
      }, 10000);
      request.once("socket", (value) => {
        socket = value;
        value.once("connect", () => {
          try {
            assert.equal(value.remoteAddress, "127.0.0.1");
            assert.equal(value.remotePort, Number(new URL(origin).port));
            assert.equal(value.remoteFamily, "IPv4");
            row.connectedAt = Date.now();
          } catch {
            row.error ??= "unowned_socket";
            request.destroy();
          }
          connectReady();
        });
        value.once("close", () => {
          row.socketClosedAt = Date.now();
          finishClose();
        });
      });
      request.once("finish", () => {
        row.uploadFinishedAt = Date.now();
        finishReady();
      });
      request.once("error", (error) => {
        row.networkError = typeof error.code === "string" ? error.code : "unknown";
        if (!held || row.resetAt === null) row.error ??= "unexpected_request_error";
        connectReady();
        finishReady();
        finishResponse();
      });
      request.once("close", () => {
        clearTimeout(requestTimer);
        stop.signal.removeEventListener("abort", cancel);
        connectReady();
        finishReady();
        finishResponse();
      });
      request.once("response", (response) => {
        row.responseSeen = true;
        row.status = response.statusCode;
        row.headers = response.headers;
        attempt.status = response.statusCode;
        const chunks = [];
        let bytes = 0;
        response.on("data", (chunk) => {
          bytes += chunk.length;
          rawResponseBytes += chunk.length;
          if (bytes > 4096 || rawResponseBytes > 8192) {
            row.error ??= "raw_response_bound";
            request.destroy();
          } else chunks.push(chunk);
        });
        response.once("error", () => {
          row.error ??= "raw_response_error";
          finishResponse();
        });
        response.once("aborted", () => {
          row.error ??= "raw_response_aborted";
          finishResponse();
        });
        response.once("end", () => {
          const body = Buffer.concat(chunks);
          row.body = body.toString("utf8");
          row.bytes = body.length;
          row.sha256 = digest(body);
          row.responseCompletedAt = Date.now();
          finishResponse();
        });
      });
      request.end(expectedBody);
      return {
        row,
        request,
        ready: Promise.all([connected, finished]),
        closed,
        responseDone,
        socket: () => socket,
      };
    }
    const baseline = await checkpoint("response-loss-before-confirmation");
    assert.equal(baseline.ownerChain.meta[0].revision, 1);
    assert.equal(baseline.ownerChain.proposals[0].record, originalResponse.text);
    mark("response-loss-commit");
    rpcPhase = "response-loss-commit";
    const lost = rawPost(true);
    let retry;
    try {
      await lost.ready;
      assert.equal(lost.row.error, undefined);
      let held;
      // Reserve the fourth state probe for the pre-restart actual HTTP journal.
      await Array.from({ length: 3 }).reduce(async (previous) => {
        await previous;
        if (held) return;
        const value = await control();
        if (value.holding) held = value;
        else await delay(50, undefined, { signal: stop.signal });
      }, Promise.resolve());
      assert(held && held.armed && !held.released && !held.timedOut);
      assert.equal(held.status, 201);
      assert.equal(held.path, confirmationPath);
      assert(Date.now() - lost.row.startedAt < 1000);
      assert.equal(lost.row.responseSeen, false);
      inspectWave("response-loss-commit", initial);
      const committedResponse = await packet(
        origin,
        `${nativeBase}/${proposal.safeTxHash}`,
        "native",
      );
      const committed = nativeCoordinationRecordSchema.parse(committedResponse.value);
      assert.deepEqual(committed.proposal, originalRecord.proposal);
      assert.equal(committed.createdAt, originalRecord.createdAt);
      assert.equal(committed.expiresAt, originalRecord.expiresAt);
      assert.equal(committed.confirmations.length, 2);
      assert.deepEqual(
        committed.confirmations.find((entry) => entry.owner === removed.address),
        originalRecord.confirmations[0],
      );
      assert.equal(
        committed.confirmations.find((entry) => entry.owner === owner.address)?.signature,
        exactSignature,
      );
      const witness = await checkpoint("response-loss-committed-before-reset");
      assert.equal(witness.ownerChain.meta[0].revision, 2);
      assert.equal(witness.ownerChain.proposals[0].record, committedResponse.text);
      assert.equal(witness.ownerChain.proposals[0].confirmations, 2);
      assert.equal(witness.alarm, baseline.alarm);
      assert.deepEqual(witness.ownerChain.indexes, baseline.ownerChain.indexes);
      assert.equal(lost.row.responseSeen, false);
      assert.equal(lost.row.socketClosedAt, undefined);
      assert.equal(lost.row.error, undefined);
      assert(Date.now() < held.startedAt + 2000);
      const socket = lost.socket();
      assert(socket && !socket.destroyed && typeof socket.resetAndDestroy === "function");
      lost.row.resetAt = Date.now();
      responseLossEvidence.reset = {
        operation: "socket.resetAndDestroy",
        at: lost.row.resetAt,
        commitWitness: "response-loss-committed-before-reset",
      };
      socket.resetAndDestroy();
      await Promise.race([lost.closed, delay(500, undefined, { signal: stop.signal })]);
      assert(lost.row.socketClosedAt !== undefined);
      assert.equal(lost.row.responseSeen, false);
      assert.equal(lost.row.error, undefined);
      const released = await control(true);
      assert(released.released && !released.holding && !released.timedOut);
      assert(released.completedAt < released.startedAt + 2000);
      responseLossEvidence.committedRecordSha256 = digest(committedResponse.text);
      mark("response-loss-sdk-retry");
      rpcPhase = "response-loss-sdk-retry";
      functional.push({
        method: "POST",
        path: confirmationPath,
        status: null,
        transport: "SDK exact retry",
      });
      responseLossInboundBound();
      const sdkRetry = confirmationSchema.parse(
        await sdk.confirmTransaction(proposal.safeTxHash, exactSignature),
      );
      assert.deepEqual(sdkRetry, { signature: exactSignature });
      functional.at(-1).status = 201;
      inspectWave("response-loss-sdk-retry", initial);
      mark("response-loss-rest-retry");
      rpcPhase = "response-loss-rest-retry";
      retry = rawPost(false);
      await retry.responseDone;
      assert.equal(retry.row.error, undefined);
      assert.equal(retry.row.status, 201);
      assert.equal(retry.row.body, expectedBody);
      assert.deepEqual(confirmationSchema.parse(JSON.parse(retry.row.body)), sdkRetry);
      assert.equal(retry.row.headers["content-type"], "application/json");
      assert.equal(retry.row.headers["cache-control"], "no-store");
      assert.equal(retry.row.headers["x-content-type-options"], "nosniff");
      for (const name of ["location", "x-safu-native-owner-signature", "x-safu-native-deadline"])
        assert.equal(retry.row.headers[name], undefined);
      inspectWave("response-loss-rest-retry", initial);
      const afterRetries = await control();
      assert(afterRetries.released && !afterRetries.timedOut && !afterRetries.holding);
      assert.deepEqual(responseLossEvidence.stateCalls.at(-1).http.requests, [
        {
          method: "POST",
          path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v2/safes/${safe}/multisig-transactions/`,
          status: 201,
        },
        { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
        { method: "POST", path: confirmationPath, status: 201 },
        { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
        { method: "POST", path: confirmationPath, status: 201 },
        { method: "POST", path: confirmationPath, status: 201 },
      ]);
      await terminate(worker);
      mark("response-loss-restart");
      await startWorker();
      const recovered = await packet(origin, `${nativeBase}/${proposal.safeTxHash}`, "native");
      nativeCoordinationRecordSchema.parse(recovered.value);
      assert.equal(recovered.text, committedResponse.text);
      functional.push({
        method: "GET",
        path: confirmationGet.path,
        status: null,
        transport: "SDK retained history",
      });
      responseLossInboundBound();
      const history = historySchema.parse(
        await sdk.getTransactionConfirmations(proposal.safeTxHash),
      );
      assert(Buffer.byteLength(JSON.stringify(history)) <= 4096);
      assert.deepEqual(history, historyFromRecord(committed));
      functional.at(-1).status = 200;
      const restarted = await checkpoint("response-loss-after-retry-restart");
      assert.deepEqual(storedState(restarted), storedState(witness));
      assert.equal(restarted.ownerChain.rate[0].count, witness.ownerChain.rate[0].count + 4);
      assert.equal(restarted.ownerChain.rate[0].start, witness.ownerChain.rate[0].start);
      assert.deepEqual(restarted.http.requests, [
        { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
        confirmationGet,
      ]);
      assert.equal(functional.length, 8);
      assert.equal(rpc.length, 28);
      assert.equal(checkpoints.length, 3);
      assert.equal(checkpointCalls, 3);
      assert.equal(transactions.length, 3);
      assert.equal(children.length, 3);
      assert.equal(processes.length, 3);
      assert.equal(rpcActive, 0);
      assert(rpcPeak >= 1 && rpcPeak <= 4);
      assert.deepEqual(
        Object.fromEntries(
          ["eth_chainId", "eth_blockNumber", "eth_call"].map((method) => [
            method,
            rpc.filter((row) => row.method === method).length,
          ]),
        ),
        { eth_chainId: 4, eth_blockNumber: 4, eth_call: 20 },
      );
      responseLossInboundBound();
      return {
        passed: true,
        profile: "post-commit-response-loss",
        sdkPins,
        functional,
        rpc,
        readyCalls,
        checkpointCalls,
        responseLossControlCalls,
        responseLossEvidence,
        checkpoints,
        transactions,
        rpcRequestBytes,
        rpcResponseBytes,
        responseBytes,
        rawResponseBytes,
        rpcActive,
        rpcPeak,
        initial,
        originalRecord,
        committedRecord: committed,
        history,
        qualification:
          "Owned-loopback REST confirmation socket reset after Core+SQL commit witness; unmodified APIKit5.0.4 normal HTTP explicit exact retry, independent REST201 bytes and retained history across restart. Not SDK caller cancellation, public transport, execution authority or production activation.",
        assertions: {
          functionalHttp: 8,
          workerRpcCalls: 28,
          readOnlyCheckpoints: 3,
          noAutomaticRetry: true,
          fixedExpiryAndCanonicalBytes: true,
        },
        limits: {
          functionalHttp: 8,
          workerRpcCalls: 28,
          checkpoints: 3,
          totalInbound: 40,
          stateProbes: 4,
          releaseCalls: 1,
          holdMs: 2000,
          rawResponseBytes: 8192,
          rawResponseCellBytes: 4096,
          children: 3,
          deadlineMs: 120000,
          reportBytes: 1048576,
        },
        responseCounterScope:
          "New REST response bytes are streamed/capped separately. Existing packet bytes are post-read readiness/native/checkpoint bodies; SDK outputs are decoded objects, not independent all-SDK raw-byte caps. Lost response has no HTTP status/body; no cancellation-propagation credit.",
      };
    } finally {
      await Promise.all(
        [lost, retry].filter(Boolean).map(async (raw) => {
          raw.request.destroy();
          await Promise.race([raw.closed, delay(1000)]);
          assert(raw.row.socketClosedAt !== undefined, "Owned raw socket cleanup must settle");
        }),
      );
    }
  }
  mark("worker-admission");
  await startWorker();
  if (responseLossProfile)
    functional.push({ method: "POST", path: "SDK proposeTransaction", status: null });
  await sdk.proposeTransaction({
    safeAddress: safe,
    safeTransactionData: { ...proposal.transaction, nonce: 1 },
    safeTxHash: proposal.safeTxHash,
    senderAddress: removed.address,
    senderSignature: signature,
  });
  if (responseLossProfile) functional.at(-1).status = 201;
  else functional.push({ method: "POST", path: "SDK proposeTransaction", status: 201 });
  assert.equal(rpc.length, 7);
  const original = await packet(origin, `${nativeBase}/${proposal.safeTxHash}`, "native");
  const originalRecord = nativeCoordinationRecordSchema.parse(original.value);
  assert.deepEqual(originalRecord.proposal, proposal);
  assert.equal(originalRecord.confirmations.length, 1);
  assert.equal(originalRecord.confirmations[0].signature, signature);
  assert.equal(originalRecord.confirmations[0].observation.nonceRelation, "queued");
  assert.equal(originalRecord.confirmations[0].observation.nonce, "0");
  inspectWave("queued-admission", initial);
  if (responseLossProfile) {
    report = await qualifyResponseLoss(originalRecord, original);
  } else if (retainedListPaginationProfile) {
    report = await qualifyRetainedPagination(originalRecord, original);
  } else {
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
    if (safeInfoProfile) await readSafeInfo("safe-info-before-removal", initial);
    if (nativeListProfile) await readNativeList("before-removal", originalRecord);
    if (nativeGetProfile) await readNativeGet("before-removal", originalRecord);
    if (concurrentConfirmationsProfile) {
      mark("concurrent-merge-and-controller-busy");
      concurrentOwnerSignatures = await Promise.all(
        owners.slice(1).map(async (owner) => ({
          owner: owner.address,
          signature: await owner.signTypedData(safeTypedData(proposal)),
        })),
      );
      assert.equal(concurrentOwnerSignatures.length, 2);
      await validateAndPackSignatures(
        proposal,
        concurrentOwnerSignatures,
        initial.owners,
        initial.threshold,
      );
      rpcPhase = "concurrent-merge";
      let arrived, release;
      const bothArrived = new Promise((resolveArrival) => {
        arrived = resolveArrival;
      });
      const released = new Promise((resolveRelease) => {
        release = resolveRelease;
      });
      const barrierStartedAt = Date.now();
      const barrier = {
        startedAt: barrierStartedAt,
        deadline: barrierStartedAt + 1000,
        arrivals: [],
        arrived,
        released,
        releasedAt: null,
      };
      mergeBarrier = barrier;
      const timeout = setTimeout(
        () => {
          stop.abort(new Error("Concurrent two-arrival barrier exceeded 1s"));
          arrived();
          release();
        },
        Math.max(0, barrier.deadline - Date.now()),
      );
      const merged = Promise.allSettled(
        concurrentOwnerSignatures.map((entry) => concurrentConfirmation(entry.signature, 201)),
      );
      try {
        await bothArrived;
        stop.signal.throwIfAborted();
        assert.equal(barrier.arrivals.length, 2);
        assert.equal(rpc.length, 9, "Only the two held first chainId requests started");
        const rpcBeforeBusy = rpc.length;
        await concurrentConfirmation(signature, 429, "native_busy");
        assert.equal(rpc.length, rpcBeforeBusy, "Controller busy refusal starts no RPC");
        assert(Date.now() <= barrier.deadline);
        concurrentEvidence.busy = {
          status: 429,
          code: "native_busy",
          rpcBefore: rpcBeforeBusy,
          rpcAfter: rpc.length,
          scope: "Controller active-request cap, not inner store admission-busy proof",
        };
        barrier.releasedAt = Date.now();
        clearTimeout(timeout);
        release();
        const settled = await merged;
        assert(settled.every((result) => result.status === "fulfilled"));
        inspectConcurrentWave("concurrent-merge", initial);
        concurrentEvidence.barrier = {
          startedAt: barrier.startedAt,
          deadline: barrier.deadline,
          arrivals: barrier.arrivals,
          releasedAt: barrier.releasedAt,
          maximumHoldMs: 1000,
        };
        concurrentEvidence.merge = {
          rpcBefore: 7,
          rpcAfter: rpc.length,
          acceptedOwners: concurrentOwnerSignatures.map((entry) => entry.owner),
        };
      } finally {
        clearTimeout(timeout);
        release();
        mergeBarrier = undefined;
        await merged;
      }
      await readConcurrentHistory("after-merge-before-removal");
    }
    const baseline = await checkpoint("before-removal");
    joinNativeListCheckpoint(baseline);
    joinNativeGetCheckpoint(baseline);
    const physical = baseline.ownerChain.proposals[0];
    assert.equal(physical.hash, proposal.safeTxHash);
    assert.equal(physical.scope, `31337:${safe}`);
    assert.equal(physical.nonce_key, "1".padStart(78, "0"));
    assert.equal(physical.confirmations, concurrentConfirmationsProfile ? 3 : 1);
    assert.equal(physical.expires_at, originalRecord.expiresAt);
    assert.equal(physical.created_at, originalRecord.createdAt);
    assert(baseline.ownerChain.indexes.some((index) => index.name === "native_scope_nonce"));
    assert(baseline.ownerChain.indexes.some((index) => index.name === "native_expiry"));
    assert.equal(
      baseline.signals.started,
      concurrentConfirmationsProfile
        ? 6
        : nativeListProfile || nativeGetProfile
          ? 4
          : safeInfoProfile
            ? 3
            : confirmationHistoryProfile
              ? 3
              : 2,
    );
    assert.equal(
      baseline.ownerChain.rate[0].count,
      concurrentConfirmationsProfile
        ? 6
        : nativeListProfile || nativeGetProfile
          ? 4
          : safeInfoProfile
            ? 3
            : confirmationHistoryProfile
              ? 3
              : 2,
    );
    const retainedRecord = concurrentConfirmationsProfile
      ? nativeCoordinationRecordSchema.parse(JSON.parse(physical.record))
      : originalRecord;
    if (concurrentConfirmationsProfile) {
      assert.deepEqual(retainedRecord.proposal, originalRecord.proposal);
      assert.equal(retainedRecord.createdAt, originalRecord.createdAt);
      assert.equal(retainedRecord.expiresAt, originalRecord.expiresAt);
      assert.deepEqual(
        retainedRecord.confirmations.find((entry) => entry.owner === removed.address),
        originalRecord.confirmations[0],
      );
      assert.equal(baseline.ownerChain.meta[0].revision, 3);
      assert.deepEqual(historyFromRecord(retainedRecord), concurrentHistoryReads[0].value);
    }
    assert.deepEqual(
      nativeCoordinationRecordSchema.parse(JSON.parse(physical.record)),
      retainedRecord,
    );
    assert.deepEqual(baseline.http.requests, [
      {
        method: "POST",
        path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v2/safes/${safe}/multisig-transactions/`,
        status: 201,
      },
      { method: "GET", path: `${nativeBase}/${proposal.safeTxHash}`, status: 200 },
      ...(concurrentConfirmationsProfile
        ? [
            {
              method: "POST",
              path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`,
              status: 429,
            },
            ...Array.from({ length: 2 }, () => ({
              method: "POST",
              path: `/api/native/compat/v1/chains/31337/safes/${safe}/api/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`,
              status: 201,
            })),
            confirmationGet,
          ]
        : []),
      ...(confirmationHistoryProfile ? [confirmationGet] : []),
      ...(safeInfoProfile ? [infoHttp] : []),
      ...(nativeListProfile ? [nativeListHttp] : []),
      ...(nativeGetProfile ? [nativeGetHttp] : []),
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
    assertSafeExecutionReceipt(governance, expectedSafeVersion, removalReceipt);
    const current = serializeSafeState(await readSafeState({ chainId: 31337, safe }, client));
    assert.equal(current.nonce, "1");
    assert.equal(current.threshold, 2);
    assert.equal(current.owners.length, 2);
    assert(!current.owners.includes(removed.address));
    assert.deepEqual(
      new Set(current.owners),
      new Set(owners.slice(1).map((owner) => owner.address)),
    );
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
    assert.equal(rpc.length, concurrentConfirmationsProfile ? 28 : safeInfoProfile ? 31 : 14);
    inspectWave("removed-owner-refusal", current);
    const afterRefusal = await packet(origin, `${nativeBase}/${proposal.safeTxHash}`, "native");
    assert.equal(
      afterRefusal.text,
      concurrentConfirmationsProfile ? physical.record : original.text,
    );
    if (confirmationHistoryProfile)
      await readConfirmationHistory("after-removal", expectedHistory, 14);
    if (safeInfoProfile) await readSafeInfo("safe-info-after-removal", current);
    if (nativeListProfile) await readNativeList("after-removal", originalRecord);
    if (nativeGetProfile) await readNativeGet("after-removal", originalRecord);
    const refused = await checkpoint("after-refusal");
    joinNativeListCheckpoint(refused);
    joinNativeGetCheckpoint(refused);
    assert.equal(
      refused.signals.started,
      concurrentConfirmationsProfile
        ? 8
        : nativeListProfile || nativeGetProfile
          ? 8
          : safeInfoProfile
            ? 6
            : confirmationHistoryProfile
              ? 6
              : 4,
    );
    assert.deepEqual(storedState(refused), storedState(baseline));
    assert.equal(refused.ownerChain.rate[0].start, baseline.ownerChain.rate[0].start);
    assert.equal(
      refused.ownerChain.rate[0].count,
      concurrentConfirmationsProfile
        ? 8
        : nativeListProfile || nativeGetProfile
          ? 8
          : safeInfoProfile
            ? 6
            : confirmationHistoryProfile
              ? 6
              : 4,
    );
    assert.equal(
      functional.length,
      concurrentConfirmationsProfile
        ? 8
        : nativeListProfile || nativeGetProfile
          ? 8
          : safeInfoProfile
            ? 6
            : confirmationHistoryProfile
              ? 6
              : 4,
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
      ...(safeInfoProfile ? [infoHttp] : []),
      ...(nativeListProfile ? [nativeListHttp] : []),
      ...(nativeGetProfile ? [nativeGetHttp] : []),
    ]);
    mark("restart-same-sqlite");
    await terminate(worker);
    await startWorker();
    if (concurrentConfirmationsProfile) {
      mark("concurrent-retries-and-conflict-after-restart");
      assert(concurrentOwnerSignatures.every((entry) => current.owners.includes(entry.owner)));
      await readConcurrentHistory("after-removal-and-restart");
      rpcPhase = "concurrent-exact-retries";
      const retries = await Promise.allSettled(
        concurrentOwnerSignatures.map((entry) => concurrentConfirmation(entry.signature, 201)),
      );
      assert(retries.every((result) => result.status === "fulfilled"));
      inspectConcurrentWave("concurrent-exact-retries", current);
      concurrentEvidence.retries = {
        rpcBefore: 28,
        rpcAfter: rpc.length,
        retainedOwnersStillCurrent: true,
      };
      const alternativeOwner = owners[1];
      assert(alternativeOwner && current.owners.includes(alternativeOwner.address));
      const personal = await alternativeOwner.signMessage({
        message: { raw: proposal.safeTxHash },
      });
      assert(["1b", "1c"].includes(personal.slice(-2)));
      const alternativeSignature = `${personal.slice(0, -2)}${personal.endsWith("1b") ? "1f" : "20"}`;
      assert.notEqual(alternativeSignature, concurrentOwnerSignatures[0].signature);
      await validateAndPackSignatures(
        proposal,
        [
          { owner: alternativeOwner.address, signature: alternativeSignature },
          concurrentOwnerSignatures[1],
        ],
        current.owners,
        current.threshold,
      );
      rpcPhase = "concurrent-alternate-conflict";
      await concurrentConfirmation(alternativeSignature, 409, "native_confirmation_conflict");
      inspectWave("concurrent-alternate-conflict", current);
      concurrentEvidence.conflict = {
        status: 409,
        owner: alternativeOwner.address,
        coreValidatedSameOwnerAlternative: true,
        signatureSha256: digest(alternativeSignature),
        rpcBefore: 42,
        rpcAfter: rpc.length,
      };
      await readConcurrentHistory("after-retries-and-conflict");
    }
    if (confirmationHistoryProfile)
      await readConfirmationHistory("after-restart", expectedHistory, 14);
    if (safeInfoProfile) {
      await readSafeInfo("safe-info-after-restart", current);
      rpcPhase = "safe-info-next-nonce";
      await assert.rejects(
        () => sdk.getNextNonce(safe),
        (error) => {
          assert.equal(error.name, "HttpError");
          assert.equal(error.statusCode, 501);
          assert.equal(error.data.code, "native_compat_unsupported");
          assert.equal(error.message, error.data.detail);
          return true;
        },
      );
      // Actual separate HTTP ledger below must earn BOTH info200 and pending501.
      functional.push(infoHttp, pendingHttp);
      inspectInfoWave("safe-info-next-nonce", current);
    }
    if (nativeListProfile) await readNativeList("after-restart", originalRecord);
    if (nativeGetProfile) await readNativeGet("after-restart", originalRecord);
    const restarted = await checkpoint("after-restart");
    joinNativeListCheckpoint(restarted);
    joinNativeGetCheckpoint(restarted);
    assert.deepEqual(storedState(restarted), storedState(baseline));
    assert.deepEqual(
      restarted.ownerChain.rate,
      concurrentConfirmationsProfile
        ? refused.ownerChain.rate.map((entry) => ({ ...entry, count: entry.count + 5 }))
        : safeInfoProfile
          ? refused.ownerChain.rate.map((entry) => ({
              ...entry,
              count: entry.count + (nativeListProfile || nativeGetProfile ? 3 : 2),
            }))
          : confirmationHistoryProfile
            ? refused.ownerChain.rate.map((entry) => ({ ...entry, count: entry.count + 1 }))
            : refused.ownerChain.rate,
    );
    assert.equal(
      restarted.signals.started,
      concurrentConfirmationsProfile
        ? 5
        : nativeListProfile || nativeGetProfile
          ? 3
          : safeInfoProfile
            ? 2
            : confirmationHistoryProfile
              ? 1
              : 0,
    );
    assert.deepEqual(
      restarted.http.requests,
      concurrentConfirmationsProfile
        ? [
            confirmationGet,
            ...Array.from({ length: 2 }, () => ({
              method: "POST",
              path: confirmationGet.path,
              status: 201,
            })),
            { method: "POST", path: confirmationGet.path, status: 409 },
            confirmationGet,
          ]
        : safeInfoProfile
          ? [
              infoHttp,
              infoHttp,
              pendingHttp,
              ...(nativeListProfile ? [nativeListHttp] : []),
              ...(nativeGetProfile ? [nativeGetHttp] : []),
            ]
          : confirmationHistoryProfile
            ? [confirmationGet]
            : [],
    );
    assert.equal(rpc.length, maximumWorkerRpc);
    if (concurrentConfirmationsProfile) {
      assert.equal(functional.length, 13);
      assert.equal(concurrentHistoryReads.length, 3);
      assert.equal(children.length, 3);
      assert.equal(processes.length, 3);
      assert.equal(checkpointCalls, 3);
      assert.equal(checkpoints.length, 3);
      assert.equal(transactions.length, 4);
      assert.equal(rpcActive, 0);
      assert(rpcPeak >= 2 && rpcPeak <= 8);
      assert.equal(restarted.ownerChain.meta[0].revision, 3);
      assert.deepEqual(historyFromRecord(retainedRecord), concurrentHistoryReads[2].value);
      assert.deepEqual(
        Object.fromEntries(
          ["eth_chainId", "eth_blockNumber", "eth_call"].map((method) => [
            method,
            rpc.filter((row) => row.method === method).length,
          ]),
        ),
        { eth_chainId: 7, eth_blockNumber: 7, eth_call: 35 },
      );
    }
    if (safeInfoProfile) {
      assert.equal(functional.length, nativeListProfile || nativeGetProfile ? 12 : 9);
      if (nativeListProfile) {
        assert.equal(nativeListReads.length, 3);
        assert.equal(children.length, 6);
        assert.equal(processes.length, 6);
      }
      if (nativeGetProfile) {
        assert.equal(nativeGetReads.length, 3);
        assert.equal(children.length, 6);
        assert.equal(processes.length, 6);
      }
      assert.equal(safeInfoReads.length, 3);
      assert.equal(checkpointCalls, 3);
      assert.equal(checkpoints.length, 3);
      assert(rpcPeak <= 4 && rpcActive === 0);
      assert.deepEqual(
        Object.fromEntries(
          [
            "eth_chainId",
            "eth_blockNumber",
            "eth_getBlockByNumber",
            "eth_call",
            "eth_getStorageAt",
            "eth_getCode",
          ].map((method) => [method, rpc.filter((row) => row.method === method).length]),
        ),
        {
          eth_chainId: 10,
          eth_blockNumber: 2,
          eth_getBlockByNumber: 16,
          eth_call: 34,
          eth_getStorageAt: 12,
          eth_getCode: 8,
        },
      );
      assert.equal(
        transactions.length,
        4,
        "Existing deploySafe/deployProxy/setup/removeOwner only; no extra transaction",
      );
    }
    assert(Date.now() < originalRecord.expiresAt);
    stop.signal.throwIfAborted();
    report = {
      passed: true,
      qualification: concurrentConfirmationsProfile
        ? "Unmodified APIKit5.0.4 normal Node HTTP to actual Worker/SQLite and official owned SafeL2 1.3.0/Anvil31337. Two overlapping genuine owner admissions, controller busy429, current-owner exact retries/alternative409, real removed-owner422 and historical confirmation persistence across restart. No inner-store-busy, pending/completeness, current quorum/execution authority, billed cost, public-chain/provider or activation claim."
        : safe130L2InfoProfile
          ? "Unmodified APIKit5.0.4 normal Node HTTP to actual local Worker/SQLite and owned official SafeL2 1.3.0/Anvil31337 current-info profile. Real removeOwner nonce0 makes queuedproposal nonce1 current; exact former-owner signature refused after fresh RPC. No Geth/trace-detail, production activation, public-chain/physical-wallet/provider, atomic finality/current-quorum authority or complete STS compatibility claim."
          : "Unmodified APIKit5.0.4 normal Node HTTP to actual local Worker/SQLite and owned official Safe1.5/Anvil. Actual removeOwner nonce0 makes queuedproposal nonce1 current; exact former-owner signature refused after fresh RPC. Not production activation, public-chain/physical-wallet/provider or complete STS compatibility proof.",
      ...(confirmationHistoryProfile
        ? {
            profile: "retained-confirmation-history",
            confirmationHistoryReads,
            historyScope:
              "Historical admitted signatures; no current-owner, quorum or execution claim from GET.",
          }
        : {}),
      ...(safeInfoProfile
        ? {
            profile: nativeGetProfile
              ? "safe-info-safe130l2-native-get"
              : nativeListProfile
                ? "safe-info-safe130l2-native-list"
                : safe130L2InfoProfile
                  ? "safe-info-safe130l2"
                  : "safe-info",
            safeInfoReads,
            safeInfoDecodedBytes,
            safeInfoScope:
              "Three observed ordinarySDK DTOs plus getNextNonce info200/pending501 ledger. Current snapshot only; never execution authority. Decoded-object bytes, not a raw SDK HTTP body-byte counter.",
            safeInfoPendingQueryScope:
              "HTTP ledger saves method/path/status only; exact SDK dependent query serialization covered separately by injected consumer, not invented here.",
            responseCounterScope:
              "responseBytes is existing packet() readiness/checkpoint/native response bodies, not all SDK wire bytes. safeInfoDecodedBytes measures three decoded SDK info objects only; fourth info is internal to failed getNextNonce. Source DTO cap16KiB applies to all four.",
            rpcPeak,
            rpcActive,
            profileLimits: {
              functionalHttp: nativeListProfile || nativeGetProfile ? 12 : 9,
              workerRpcCalls: 82,
              checkpoints: 3,
              deadlineMs: 120000,
              requestBody: 8192,
              requestAggregate: 131072,
              responseBody: 65536,
              responseAggregate: 524288,
              decodedInfoDTO: 16384,
            },
          }
        : {}),
      ...(nativeListProfile
        ? {
            nativeListReads,
            nativeListOutputBytes,
            nativeListCliPins: before.filter((input) => input.path.startsWith("apps/cli/")),
            nativeListScope:
              "Three actual compiled native-list CLI children each make one authenticated owned-loopback GET against actual Worker/SQLite; no injected SDK transport, RPC, retries or implicit pages. One retained nonce1 record and historical confirmation count remain stable before/after real owner removal and restart; not pending, current-owner, quorum or execution proof.",
            nativeListLimits: {
              children: 6,
              cliInvocations: 3,
              cliWorkMs: 15000,
              cliCombinedOutputPerChild: 65536,
              cliStdoutAggregate: 196608,
              compiledLeaves: 26,
              functionalHttp: 12,
              workerRpc: 82,
              transactions: 4,
              checkpoints: 3,
              deadlineMs: 120000,
            },
          }
        : {}),
      ...(nativeGetProfile
        ? {
            nativeGetReads,
            nativeGetOutputBytes,
            nativeGetCliPins: before.filter((input) => input.path.startsWith("apps/cli/")),
            nativeGetScope:
              "Three actual compiled native-get oneGET children against owned Worker/SQLite. Full canonical proposal, admitted historical confirmations, fixedTTL and optional reference compared to each actual SQL record before/after real owner removal+422 and Worker restart. GET adds zero RPC and never revalidates historical signatures as current owners/quorum or infers execution. Optional reference may be absent; no attachment request added.",
            nativeGetByteScope:
              "rawStdout is the actual bounded compact CLI emission, compared byte-for-byte with SQL record+newline; it is not an independently captured raw HTTP response/header. Existing packet() responseBytes and RPC byte counters retain their original scope; CLI stdout is separately counted. First observed SQL alarm and canonical row/meta/scope bytes stay stable across existing three checkpoints.",
            nativeGetLimits: {
              children: 6,
              cliInvocations: 3,
              cliWorkMs: 15000,
              cliHttpMs: 10000,
              cliCombinedOutputPerChild: 65536,
              cliStdoutAggregate: 196608,
              compiledLeaves: 26,
              functionalHttp: 12,
              workerRpc: 82,
              transactions: 4,
              checkpoints: 3,
              deadlineMs: 120000,
              finalReportBytes: 1048576,
            },
          }
        : {}),
      ...(concurrentConfirmationsProfile
        ? {
            profile: "concurrent-confirmations-safe130l2",
            concurrentEvidence,
            concurrentHistoryReads,
            concurrentHistoryBytes,
            retainedRecord,
            rpcPeak,
            rpcActive,
            responseCounterScope:
              "responseBytes covers packet() readiness/checkpoint/native bodies only, not all SDK HTTP bytes. Three decoded SDK history objects are separately bounded to4096 each/12288 aggregate; HTTP method/path/status is independently journaled. Every one of49 RPC raw response bodies/bytes/SHA is retained within the bounded512KiB RPC-response envelope and final1MiB report.",
            profileLimits: {
              functionalHttp: 13,
              workerRpcCalls: 49,
              checkpoints: 3,
              transactions: 4,
              children: 3,
              deadlineMs: 120000,
              firstChainIdBarrierMs: 1000,
              barrierArrivals: 2,
              productActiveRequests: 2,
              maximumPhysicalRpcHttp: 8,
              workerHttpJournalPerLifetime: 8,
              requestBody: 8192,
              requestAggregate: 131072,
              responseBody: 65536,
              responseAggregate: 524288,
              historyDecodedBody: 4096,
              historyDecodedAggregate: 12288,
              finalReportBytes: 1048576,
            },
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
        workerInspections: concurrentConfirmationsProfile ? 7 : 2,
        ...(safeInfoProfile
          ? {
              freshSafeInfoSnapshots: 4,
              noFabricatedPendingNonce: true,
              unchangedFourContractTransactions: true,
            }
          : {}),
        workerRpcCalls: maximumWorkerRpc,
        functionalHttp: maximumFunctional,
        readOnlyCheckpoints: 3,
        maximumHealthReads: 20,
        deadlineMs: 120000,
      },
    };
  }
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
const reportText =
  JSON.stringify(
    {
      ...(report ?? { passed: false, phase, functional, rpc }),
      ...(responseLossProfile ? { responseLossEvidence, responseLossControlCalls } : {}),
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
  ) + "\n";
if (retainedListPaginationProfile)
  assert(
    Buffer.byteLength(reportText) <= 1024 * 1024,
    "Retained pagination profile final report <=1MiB including rawRPC/CLI/SQL",
  );
if (nativeGetProfile)
  assert(
    Buffer.byteLength(reportText) <= 1024 * 1024,
    "Native-get profile final report fits existing Root1MiB report allowance",
  );
if (concurrentConfirmationsProfile)
  assert(
    Buffer.byteLength(reportText) <= 1024 * 1024,
    "Concurrent profile final report <=1MiB including raw RPC responses",
  );
if (responseLossProfile)
  assert(Buffer.byteLength(reportText) <= 1024 * 1024, "Response-loss report <=1MiB");
await writeFile(reportPath, reportText, { flag: "wx", mode: 0o600 });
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
