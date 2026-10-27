/** Explicit local Geth -> production Native Worker/SQLite -> CLI/API Kit consumer.
 * Public synthetic keys only. No generic provider, production activation or cached truth. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { open, lstat, readdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { constants, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  encodeFunctionData,
  decodeFunctionData,
  decodeFunctionResult,
  getAddress,
  keccak256,
  parseAbi,
  toEventSelector,
  zeroAddress,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { localhost } from "viem/chains";
import {
  createProposal,
  safeTypedData,
  encodeExecuteTransaction,
  validateAndPackSignatures,
  assertSafeExecutionReceipt,
  readSafeExecutionOutcome,
  nativeExecutedTransactionDetailSchema,
  safeAbi,
} from "@safu/core";
import {
  nativeCoordinationWriteSchema,
  nativeCoordinationRecordSchema,
  nativeExecutionAttachmentResultSchema,
} from "@safu/core/native-coordination";
assert.equal(process.version, "v26.12.1");
assert.equal(process.argv.length, 3);
assert(
  [
    "--execution-detail",
    "--execution-detail-inner-failure",
    "--execution-detail-safe130l2",
    "--execution-detail-safe130l2-current-info",
    "--execution-detail-safe130l2-consumed-nonce",
  ].includes(process.argv[2]),
  "Explicit owned profile required before any launch",
);
const currentInfoProfile = process.argv[2] === "--execution-detail-safe130l2-current-info";
const consumedNonceProfile = process.argv[2] === "--execution-detail-safe130l2-consumed-nonce";
const safe130L2Profile =
  consumedNonceProfile || currentInfoProfile || process.argv[2] === "--execution-detail-safe130l2";
const CONSUMED_CONFIRM_PHASE = "consumed-confirm-after-mined-inner-failure";
const CONSUMED_PROPOSE_PHASE = "consumed-propose-after-sqlite-restart";
const CURRENT_INFO_PHASE = "owned-safe130l2-current-info";
const innerFailureProfile =
  safe130L2Profile || process.argv[2] === "--execution-detail-inner-failure";
const runtimeVersion = safe130L2Profile ? "1.3.0" : "1.5.0";
const executionProfile = safe130L2Profile ? "owned-geth-path-safe130l2-v1" : "owned-geth-path-v7";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const reportPath = process.env.SAFU_NATIVE_EXECUTION_DETAIL_REPORT;
const manifestPath = process.env.SAFU_NATIVE_GETH_MANIFEST;
assert(reportPath && isAbsolute(reportPath) && !reportPath.startsWith(root + "/"));
assert(
  manifestPath && isAbsolute(manifestPath),
  "Explicit acquired Geth manifest; no download/install fallback",
);
const sha = (b) => createHash("sha256").update(b).digest("hex");
async function stable(path, cap) {
  const a = await lstat(path);
  assert(a.isFile() && !a.isSymbolicLink() && a.size <= cap);
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const first = await fd.stat();
    assert.equal(first.dev, a.dev);
    assert.equal(first.ino, a.ino);
    const b = Buffer.alloc(cap + 1);
    let n = 0;
    async function readRemaining() {
      if (n >= b.length) return;
      const r = await fd.read(b, n, b.length - n, null);
      if (!r.bytesRead) return;
      n += r.bytesRead;
      return readRemaining();
    }
    await readRemaining();
    assert(n <= cap);
    const last = await fd.stat(),
      p = await lstat(path);
    for (const k of ["dev", "ino", "mode", "size", "mtimeMs", "ctimeMs"]) {
      assert.equal(first[k], last[k]);
      assert.equal(last[k], p[k]);
    }
    assert.equal(n, first.size);
    return b.subarray(0, n);
  } finally {
    await fd.close();
  }
}
const distribution = JSON.parse((await stable(manifestPath, 65536)).toString());
assert.equal(distribution.schemaVersion, "safu.native-geth-binary.v1");
assert.equal(distribution.passed, true);
assert.equal(distribution.profile, "homebrew-core-ethereum1.17.10-arm64-sequoia");
assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
assert.equal(
  distribution.bottle.sha256,
  "6b379aa2e158c58edf61b408972ec0354b89e3a52313117a132a30ea401a9a51",
);
assert.equal(
  distribution.bottle.url,
  "https://ghcr.io/v2/homebrew/core/ethereum/blobs/sha256:" + distribution.bottle.sha256,
);
assert.equal(distribution.extraction.onlyBinGeth, true);
assert.equal(distribution.extraction.archiveRemoved, true);
const geth = distribution.binary.path;
assert(isAbsolute(geth));
const binary = await stable(geth, 80 * 1024 * 1024);
assert.equal(binary.length, 59270818);
assert.equal(sha(binary), "a08c44a3bf9b23fb0b9e492294c8a2c6494a37a6fc54016f6e35508332f51b44");
const directory = await mkdtemp(join(tmpdir(), "safu-native-owned-detail-"));
const artifact = (name) =>
  join(
    root,
    `contracts/artifacts/safe-${runtimeVersion}/${safe130L2Profile ? (name === "Safe" ? "GnosisSafeL2" : "GnosisSafeProxy") : name}.json`,
  );
const safeArtifactBytes = await stable(artifact("Safe"), 1024 * 1024);
const proxyArtifactBytes = await stable(artifact("SafeProxy"), 1024 * 1024);
if (safe130L2Profile) {
  assert.equal(
    sha(safeArtifactBytes),
    "1e0b8f7e373a4e0568375a4038edd48dbc1611a2f8d8ddb556c7c3032a6fdeea",
  );
  assert.equal(
    sha(proxyArtifactBytes),
    "c471f8d4ab81d290c7872cae0c8d1ac55fb5e47476f6e01225b8bcfa07421ddf",
  );
}
const safeArtifact = JSON.parse(safeArtifactBytes.toString());
const proxyArtifact = JSON.parse(proxyArtifactBytes.toString());
const cli = join(root, "apps/cli/dist/index.js"),
  workerEntry = join(root, "apps/service/test/native-execution-detail.worker.ts");
const require = createRequire(import.meta.url),
  wrangler = join(dirname(require.resolve("wrangler/package.json")), "wrangler-dist/cli.js");
const sdkEntry = await realpath(fileURLToPath(import.meta.resolve("@safe-global/api-kit"))),
  sdkRoot = resolve(dirname(sdkEntry), "../..");
assert.equal(sdkEntry, join(sdkRoot, "dist/esm/index.mjs"));
assert.equal(
  JSON.parse((await stable(join(sdkRoot, "package.json"), 65536)).toString()).version,
  "5.0.4",
);
assert.equal(
  sha(await stable(sdkEntry, 1024 * 1024)),
  "af5acfb92d1aece5b9417e8a3daad634e614eeb0f17813570cb4e08ff1a07535",
);
const { default: SafeApiKit } = await import(pathToFileURL(sdkEntry).href);
const inputs = [
  fileURLToPath(import.meta.url),
  workerEntry,
  cli,
  artifact("Safe"),
  artifact("SafeProxy"),
  join(root, "pnpm-lock.yaml"),
  sdkEntry,
  join(root, "packages/core/dist/index.js"),
  join(root, "packages/core/dist/execution-entry.js"),
  ...(consumedNonceProfile
    ? [
        "apps/service/src/native-coordination-store.ts",
        "apps/service/src/native-coordination-http.ts",
        "apps/service/src/native-coordination-inspection.ts",
        "packages/core/dist/native-coordination.js",
        "packages/core/dist/rpc.js",
        "packages/core/dist/ecdsa.js",
      ].map((path) => join(root, path))
    : []),
  ...(currentInfoProfile
    ? [
        "apps/service/src/native-safe-info.ts",
        "apps/service/src/native-coordination-http.ts",
        "apps/service/src/service-rpc.ts",
        "packages/core/dist/safe-extensions.js",
        "packages/core/dist/attestation.js",
        "packages/core/dist/rpc.js",
      ].map((path) => join(root, path))
    : []),
];
async function snapshot() {
  return Promise.all(
    inputs.map(async (path) => {
      const b = await stable(path, 2 * 1024 * 1024);
      return { path, bytes: b.length, sha256: sha(b) };
    }),
  );
}
const before = await snapshot();
const limits = {
  workMs: 120000,
  cleanupPerGroupMs: 6000,
  maximumChildren: 6,
  totalMs: 156000,
  functionalHTTP: consumedNonceProfile ? 20 : currentInfoProfile ? 19 : 18,
  healthHTTP: 30,
  checkpoints: 4,
  setupRPC: innerFailureProfile ? 76 : 74,
  workerRPC: consumedNonceProfile ? 114 : currentInfoProfile ? 117 : 100,
  totalRPC: consumedNonceProfile ? 190 : currentInfoProfile ? 193 : innerFailureProfile ? 176 : 174,
  traceRPC: 9,
  receiptRPC: 40,
  setupTransactions: 21,
  httpBody: 65536,
  httpResponse: 262144,
  httpResponseAggregate: 4 * 1024 * 1024,
  rpcRequest: 65536,
  rpcRequestAggregate: 1024 * 1024,
  rpcResponse: 1048576,
  rpcResponseAggregate: 8 * 1024 * 1024,
  proofGas: 500000,
  setupGas: 6000000,
  prefixTransactions: 2,
  blockTransactions: 5,
  reportBytes: 262144,
  ...(currentInfoProfile ? { currentInfoWaveBytes: 128 * 1024 } : {}),
  ...(consumedNonceProfile ? { consumedNonceWaveBytes: 32 * 1024 } : {}),
  diskBytes: 150 * 1024 * 1024,
};
const started = Date.now(),
  stop = new AbortController(),
  children = [],
  stdioClosed = new Map(),
  processes = [],
  rpcLedger = [],
  httpLedger = [],
  transactions = [],
  receiptFacts = [],
  traceFiles = [],
  checkpoints = [];
const env = {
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
const key = Buffer.alloc(32, 7).toString("base64url");
let worker,
  gethChild,
  proxy,
  bridge,
  failure = null,
  phase = "setup",
  readyCalls = 0,
  readinessBytes = 0,
  checkpointCalls = 0,
  httpBytes = 0,
  rpcRequestBytes = 0,
  rpcResponseBytes = 0,
  setupCalls = 0,
  workerCalls = 0,
  traceCalls = 0,
  receiptCalls = 0,
  activeRPC = 0,
  peakRPC = 0,
  payerNonce = 0,
  serial = 0,
  hold = null,
  currentInfoScope = null,
  currentInfoObservation = null,
  currentInfoHttp = null,
  currentInfoRowBytes = 0,
  consumedNonceScope = null,
  consumedNonceRowBytes = 0;
const consumedNonceAttempts = [];
const interrupt = () => stop.abort(new Error("owned-detail-stop"));
const timer = setTimeout(interrupt, limits.workMs);
process.once("SIGTERM", interrupt);
process.once("SIGINT", interrupt);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    throw e;
  }
};
function launch(command, args, extra = {}) {
  stop.signal.throwIfAborted();
  assert(children.length < limits.maximumChildren);
  const c = spawn(command, args, {
    cwd: root,
    env: { ...env, ...extra },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert(c.pid && c.pid > 1 && c.pid !== process.pid);
  const r = {
    pid: c.pid,
    expectedPGID: c.pid,
    command,
    args,
    outputBytes: 0,
    exit: null,
    close: null,
  };
  stdioClosed.set(
    c,
    new Promise((closePromiseResolve) =>
      c.once("close", (code, signal) => {
        r.close = { code, signal };
        closePromiseResolve();
      }),
    ),
  );
  processes.push(r);
  children.push(c);
  writeFileSync(
    join(directory, `spawn-${c.pid}.json`),
    JSON.stringify({ pid: c.pid, expectedPGID: c.pid, command, args }) + "\n",
    { flag: "wx" },
  );
  console.log(JSON.stringify({ ownedChild: c.pid, expectedPGID: c.pid, command }));
  c.once("exit", (code, signal) => {
    r.exit = { code, signal };
  });
  c.once("error", interrupt);
  for (const [name, stream] of [
    ["stdout", c.stdout],
    ["stderr", c.stderr],
  ])
    stream.on("data", (b) => {
      r.outputBytes += b.length;
      r[name] =
        (r[name] ?? "") +
        b.subarray(0, Math.max(0, 65536 - Buffer.byteLength(r[name] ?? ""))).toString();
      if (r.outputBytes > 65536) interrupt();
    });
  return c;
}
async function closeChild(c) {
  if (!c?.pid) return;
  const deadline = Date.now() + limits.cleanupPerGroupMs;
  await [
    ["SIGTERM", 3000],
    ["SIGKILL", 3000],
  ].reduce(async (previous, [sig, ms]) => {
    await previous;
    if (!alive(-c.pid)) return;
    try {
      process.kill(-c.pid, sig);
    } catch (e) {
      if (e.code !== "ESRCH") throw e;
    }
    const end = Math.min(Date.now() + ms, deadline);
    async function waitGroup() {
      if (!alive(-c.pid) || Date.now() >= end) return;
      await delay(Math.min(25, Math.max(1, end - Date.now())));
      return waitGroup();
    }
    await waitGroup();
  }, Promise.resolve());
  assert(!alive(c.pid) && !alive(-c.pid), "Known individual and detached group must close");
  const closed = stdioClosed.get(c);
  assert(closed, "Close listener must have been registered at launch");
  await new Promise((done, reject) => {
    const cleanupTimer = setTimeout(
      () => reject(new Error("Owned stdio close exceeded existing cleanup bound")),
      Math.max(0, deadline - Date.now()),
    );
    closed.then(() => {
      clearTimeout(cleanupTimer);
      done();
    });
  });
}
stop.signal.addEventListener(
  "abort",
  () => {
    hold?.release();
    for (const c of children)
      if (c.pid && alive(-c.pid)) {
        try {
          process.kill(-c.pid, "SIGTERM");
        } catch (error) {
          if (error.code !== "ESRCH") console.error("Owned child stop failed");
        }
      }
    bridge?.closeAllConnections();
    proxy?.closeAllConnections();
  },
  { once: true },
);
async function port() {
  const s = createServer();
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const a = s.address();
  assert(a && typeof a !== "string");
  await new Promise((ok, no) => s.close((e) => (e ? no(e) : ok())));
  return a.port;
}
async function body(stream, cap) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    assert(size <= cap);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function webBody(response, cap) {
  assert(response.body);
  const reader = response.body.getReader(),
    chunks = [];
  let size = 0;
  try {
    async function readChunk() {
      const { done, value } = await reader.read();
      if (done) return;
      size += value.length;
      assert(size <= cap);
      chunks.push(value);
      return readChunk();
    }
    await readChunk();
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}
const signal = () => AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
function chargeHTTP(bytes) {
  httpBytes += bytes;
  if (httpBytes > limits.httpResponseAggregate) {
    interrupt();
    throw new Error("Owned HTTP aggregate exceeded");
  }
}
let rpcURL, origin, workerOrigin;
// Owned admission has four concurrent Safe-state reads. Preserve physical2;
// exactly two additional waiters fit that known wave, with no unbounded queue.
const rpcQueue = [];
let queuedRPCPeak = 0;
class OwnedRPCRefusal extends Error {
  constructor(code) {
    super("Owned RPC refused");
    this.name = "OwnedRPCRefusal";
    this.code = code;
  }
}
async function acquireRPC(requestSignal) {
  requestSignal.throwIfAborted();
  if (activeRPC < 2) {
    activeRPC++;
    peakRPC = Math.max(peakRPC, activeRPC);
    return;
  }
  if (rpcQueue.length >= 2) throw new OwnedRPCRefusal("owned_rpc_queue_limit");
  await new Promise((permit, refuse) => {
    let queued = true;
    const waiter = {
      grant() {
        queued = false;
        requestSignal.removeEventListener("abort", cancel);
        permit();
      },
    };
    function cancel() {
      if (!queued) return;
      queued = false;
      const index = rpcQueue.indexOf(waiter);
      if (index >= 0) rpcQueue.splice(index, 1);
      requestSignal.removeEventListener("abort", cancel);
      refuse(requestSignal.reason);
    }
    requestSignal.addEventListener("abort", cancel, { once: true });
    rpcQueue.push(waiter);
    queuedRPCPeak = Math.max(queuedRPCPeak, rpcQueue.length);
    if (requestSignal.aborted) cancel();
  });
}
function releaseRPC() {
  if (activeRPC < 1 || activeRPC > 2) throw new OwnedRPCRefusal("owned_rpc_slot_state");
  activeRPC--;
  const next = rpcQueue.shift();
  if (next) {
    // Transfer the already-owned physical slot before waking its waiter.
    activeRPC++;
    peakRPC = Math.max(peakRPC, activeRPC);
    next.grant();
  }
}
async function rpcCall(method, params = [], kind = "setup", disconnected) {
  stop.signal.throwIfAborted();
  assert(++serial <= limits.totalRPC);
  if (kind === "setup") assert(++setupCalls <= limits.setupRPC);
  else assert(++workerCalls <= limits.workerRPC);
  if (method === "eth_getTransactionReceipt" && kind === "setup")
    assert(++receiptCalls <= limits.receiptRPC);
  if (method === "debug_traceTransaction") assert(++traceCalls <= limits.traceRPC);
  const id = serial,
    data = JSON.stringify({ jsonrpc: "2.0", id, method, params });
  assert(Buffer.byteLength(data) <= limits.rpcRequest);
  rpcRequestBytes += Buffer.byteLength(data);
  assert(rpcRequestBytes <= limits.rpcRequestAggregate);
  const requestSignal = AbortSignal.any([signal(), ...(disconnected ? [disconnected] : [])]);
  await acquireRPC(requestSignal);
  try {
    requestSignal.throwIfAborted();
    const row = { kind, phase, method, params };
    rpcLedger.push(row);
    const response = await fetch(rpcURL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: data,
      redirect: "error",
      signal: requestSignal,
    });
    row.responseStatus = response.status;
    assert.equal(response.status, 200);
    const bytes = await webBody(response, limits.rpcResponse);
    rpcResponseBytes += bytes.length;
    assert(rpcResponseBytes <= limits.rpcResponseAggregate);
    row.bytes = bytes.length;
    row.sha256 = sha(bytes);
    const packet = JSON.parse(bytes.toString());
    assert.equal(packet.id, id);
    row.rpcErrorCode = Number.isSafeInteger(packet.error?.code) ? packet.error.code : null;
    if (
      kind === "setup" &&
      method === "eth_getTransactionReceipt" &&
      packet.jsonrpc === "2.0" &&
      !Object.hasOwn(packet, "result") &&
      packet.error?.code === -32000 &&
      packet.error.message === "transaction indexing is in progress" &&
      packet.error.data === "transaction indexing is in progress" &&
      Object.keys(packet.error).length === 3
    ) {
      assert(params.length === 1 && /^0x[a-f0-9]{64}$/.test(params[0]));
      assert(bytes.length <= 1024);
      row.receiptIndexingPending = true;
      row.rawResponse = bytes.toString();
      // The existing bounded receipt poll handles null; never resubmit a transaction.
      return null;
    }
    assert(!packet.error);
    assert(Object.hasOwn(packet, "result"));
    if (currentInfoProfile && row.kind === "worker" && row.phase === CURRENT_INFO_PHASE) {
      // Preserve the exact RPC response text, not a reconstructed JSON result.
      // Reserve48KiB for the bounded HTTP response/DTO and sidecar metadata.
      const rawResponse = bytes.toString();
      const encodedBytes = Buffer.byteLength(JSON.stringify({ ...row, rawResponse })) + 1;
      assert(currentInfoRowBytes + encodedBytes <= limits.currentInfoWaveBytes - 48 * 1024);
      currentInfoRowBytes += encodedBytes;
      row.rawResponse = rawResponse;
    }
    if (
      consumedNonceProfile &&
      row.kind === "worker" &&
      [CONSUMED_CONFIRM_PHASE, CONSUMED_PROPOSE_PHASE].includes(row.phase)
    ) {
      const rawResponse = bytes.toString();
      const encodedBytes = Buffer.byteLength(JSON.stringify({ ...row, rawResponse })) + 1;
      assert(consumedNonceRowBytes + encodedBytes <= limits.consumedNonceWaveBytes);
      consumedNonceRowBytes += encodedBytes;
      row.rawResponse = rawResponse;
    }
    if (method === "debug_traceTransaction") {
      const path = join(directory, `trace-${traceFiles.length + 1}.json`);
      await writeFile(path, bytes, { flag: "wx" });
      traceFiles.push({
        path,
        bytes: bytes.length,
        sha256: sha(bytes),
        transactionHash: params[0],
        context: packet.result,
      });
    }
    return packet.result;
  } finally {
    releaseRPC();
  }
}
const client = createPublicClient({
  chain: localhost,
  cacheTime: 0,
  transport: custom(
    { request: ({ method, params }) => rpcCall(method, params) },
    { retryCount: 0 },
  ),
});
const payer = privateKeyToAccount(
  "0xb71c71a67e1177ad4e901695e1b4b9ee17ae16c6668d313eac2f96dbcda3f291",
);
const owners = [1, 2, 3].map((addressIndex) =>
  mnemonicToAccount("test test test test test test test test test test test junk", {
    addressIndex,
  }),
);
const setupABI = parseAbi([
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
]);
const thresholdABI = parseAbi([
  "function changeThreshold(uint256 threshold)",
  "function getThreshold() view returns(uint256)",
  "function nonce() view returns(uint256)",
]);
const currentInfoABI = parseAbi([
  "function VERSION() view returns(string)",
  "function nonce() view returns(uint256)",
  "function getOwners() view returns(address[])",
  "function getThreshold() view returns(uint256)",
  "function getModulesPaginated(address start,uint256 pageSize) view returns(address[],address)",
]);
const infoSentinel = "0x0000000000000000000000000000000000000001";
const infoGuardSlot = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
const infoFallbackSlot = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
function assertCurrentInfoRequest(method, params) {
  assert(currentInfoProfile && phase === CURRENT_INFO_PHASE && currentInfoScope);
  assert(Array.isArray(params));
  const { safe, singleton, at } = currentInfoScope;
  if (method === "eth_chainId") assert.deepEqual(params, []);
  else if (method === "eth_getBlockByNumber") {
    assert.equal(params.length, 2);
    assert(["latest", at].includes(params[0]));
    assert.equal(params[1], false);
  } else if (method === "eth_call") {
    assert.equal(params.length, 2);
    assert.equal(params[1], at);
    const transaction = params[0];
    assert.deepEqual(Object.keys(transaction).sort(), ["data", "to"]);
    assert.equal(getAddress(transaction.to), safe);
    const call = decodeFunctionData({ abi: currentInfoABI, data: transaction.data });
    assert.deepEqual(
      call.args ?? [],
      call.functionName === "getModulesPaginated" ? [infoSentinel, 16n] : [],
    );
  } else if (method === "eth_getStorageAt") {
    assert.equal(params.length, 3);
    assert.equal(getAddress(params[0]), safe);
    assert(["0x0", infoGuardSlot, infoFallbackSlot].includes(params[1]));
    assert.equal(params[2], at);
  } else if (method === "eth_getCode") {
    assert.equal(params.length, 2);
    assert([safe, singleton].includes(getAddress(params[0])));
    assert.equal(params[1], at);
  } else assert.fail("Unadmitted current-info RPC method");
}
function inspectCurrentInfoWave(rows) {
  assert(currentInfoScope);
  const { safe, singleton, at, blockNumber, blockHash } = currentInfoScope;
  assert.equal(rows.length, 17);
  assert(rows.every((row) => row.kind === "worker" && row.phase === CURRENT_INFO_PHASE));
  assert.deepEqual(
    Object.fromEntries(
      ["eth_chainId", "eth_getBlockByNumber", "eth_call", "eth_getStorageAt", "eth_getCode"].map(
        (method) => [method, rows.filter((row) => row.method === method).length],
      ),
    ),
    { eth_chainId: 2, eth_getBlockByNumber: 4, eth_call: 6, eth_getStorageAt: 3, eth_getCode: 2 },
  );
  const responses = rows.map((row) => {
    assert.equal(row.responseStatus, 200);
    assert.equal(row.rpcErrorCode, null);
    assert.equal(typeof row.rawResponse, "string");
    const bytes = Buffer.from(row.rawResponse);
    assert.equal(bytes.length, row.bytes);
    assert.equal(sha(bytes), row.sha256);
    const packet = JSON.parse(row.rawResponse);
    assert.equal(packet.jsonrpc, "2.0");
    assert(!packet.error && Object.hasOwn(packet, "result"));
    return { row, result: packet.result };
  });
  assert.equal(rows[0].method, "eth_chainId");
  assert.equal(rows[1].method, "eth_getBlockByNumber");
  const headers = responses.filter(({ row }) => row.method === "eth_getBlockByNumber");
  assert.deepEqual(
    headers.map(({ row }) => row.params),
    [
      ["latest", false],
      ["latest", false],
      [at, false],
      [at, false],
    ],
  );
  for (const { result } of headers) {
    assert.equal(BigInt(result.number).toString(), blockNumber);
    assert.equal(result.hash.toLowerCase(), blockHash.toLowerCase());
  }
  for (const { result } of responses.filter(({ row }) => row.method === "eth_chainId"))
    assert.equal(BigInt(result), 1337n);
  for (const { row } of responses.filter(({ row: responseRow }) =>
    ["eth_call", "eth_getStorageAt", "eth_getCode"].includes(responseRow.method),
  ))
    assert.equal(row.params.at(-1), at);
  const calls = responses
    .filter(({ row }) => row.method === "eth_call")
    .map(({ row, result }) => {
      assert.equal(getAddress(row.params[0].to), safe);
      const call = decodeFunctionData({ abi: currentInfoABI, data: row.params[0].data });
      const value = decodeFunctionResult({
        abi: currentInfoABI,
        functionName: call.functionName,
        data: result,
      });
      if (call.functionName === "VERSION") assert.equal(value, "1.3.0");
      else if (call.functionName === "nonce") assert.equal(value, 2n);
      else if (call.functionName === "getOwners")
        assert.deepEqual(
          value,
          owners.map((owner) => owner.address),
        );
      else if (call.functionName === "getThreshold") assert.equal(value, 2n);
      else {
        assert.deepEqual(call.args, [infoSentinel, 16n]);
        assert.deepEqual(value, [[], infoSentinel]);
      }
      return call.functionName;
    });
  assert.deepEqual(
    calls.sort(),
    ["VERSION", "VERSION", "nonce", "getOwners", "getThreshold", "getModulesPaginated"].sort(),
  );
  const storage = responses.filter(({ row }) => row.method === "eth_getStorageAt");
  assert.deepEqual(
    storage.map(({ row }) => row.params[1]).sort(),
    [infoGuardSlot, infoFallbackSlot, "0x0"].sort(),
  );
  for (const { row, result } of storage) {
    assert.equal(getAddress(row.params[0]), safe);
    assert.match(result, /^0x[0-9a-fA-F]{64}$/);
    assert.equal(
      getAddress(`0x${result.slice(-40)}`),
      row.params[1] === "0x0" ? singleton : zeroAddress,
    );
  }
  const code = responses.filter(({ row }) => row.method === "eth_getCode");
  assert.deepEqual(
    code.map(({ row }) => getAddress(row.params[0])).sort(),
    [safe, singleton].sort(),
  );
  for (const { row, result } of code)
    assert.equal(
      result.toLowerCase(),
      (getAddress(row.params[0]) === safe
        ? proxyArtifact.deployedBytecode
        : safeArtifact.deployedBytecode
      ).toLowerCase(),
    );
  assert.equal(activeRPC, 0);
  assert.equal(rpcQueue.length, 0);
  assert(peakRPC <= 2 && queuedRPCPeak <= 2);
}
async function readCurrentInfo(safe, singleton, checkpointReceipt) {
  assert(currentInfoProfile && !currentInfoScope && !currentInfoObservation && !currentInfoHttp);
  currentInfoScope = {
    safe,
    singleton,
    at: `0x${checkpointReceipt.blockNumber.toString(16)}`,
    blockNumber: checkpointReceipt.blockNumber.toString(),
    blockHash: checkpointReceipt.blockHash,
  };
  phase = CURRENT_INFO_PHASE;
  const rpcStart = rpcLedger.length,
    workerStart = workerCalls,
    setupStart = setupCalls,
    httpStart = httpLedger.length;
  const value = await sdk(safe).getSafeInfo(safe);
  const decodedObjectBytes = Buffer.byteLength(JSON.stringify(value));
  assert(decodedObjectBytes <= 16 * 1024);
  assert.deepEqual(value, {
    address: safe,
    nonce: "2",
    threshold: 2,
    owners: owners.map((owner) => owner.address),
    singleton,
    modules: [],
    fallbackHandler: zeroAddress,
    guard: zeroAddress,
    version: "1.3.0",
  });
  assert.equal(workerCalls - workerStart, 17);
  assert.equal(setupCalls, setupStart);
  const rows = rpcLedger.slice(rpcStart);
  inspectCurrentInfoWave(rows);
  assert.equal(httpLedger.length - httpStart, 1);
  assert(currentInfoHttp);
  assert.deepEqual(httpLedger[httpStart], {
    method: "GET",
    path: `/api/native/compat/v1/chains/1337/safes/${safe}/api/v1/safes/${safe}/`,
    status: 200,
    bytes: currentInfoHttp.bytes,
    sha256: currentInfoHttp.sha256,
  });
  assert.equal(sha(Buffer.from(currentInfoHttp.rawResponse)), currentInfoHttp.sha256);
  assert.deepEqual(JSON.parse(currentInfoHttp.rawResponse), value);
  currentInfoObservation = {
    scope: currentInfoScope,
    value,
    decodedObjectBytes,
    rpcRows: rows.length,
  };
}
function proposal(safe, nonce, to = payer.address, data = "0x", operation = 0, safeTxGas = "0") {
  return createProposal({
    chainId: 1337,
    safe,
    transaction: {
      to,
      value: "0",
      data,
      operation,
      safeTxGas,
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: String(nonce),
    },
  });
}
async function signed(p, n = 2) {
  const sigs = [];
  await owners.slice(0, n).reduce(async (previous, owner) => {
    await previous;
    sigs.push({ owner: owner.address, signature: await owner.signTypedData(safeTypedData(p)) });
  }, Promise.resolve());
  return {
    sigs,
    packed: await validateAndPackSignatures(
      p,
      sigs,
      owners.map((o) => o.address),
      n,
    ),
  };
}
async function send(label, to, data, gas = 500000n, nonce) {
  assert(transactions.length < limits.setupTransactions);
  assert(
    gas <=
      BigInt(
        label.startsWith("setup-") || label.startsWith("deploy-")
          ? limits.setupGas
          : limits.proofGas,
      ),
  );
  const n = nonce ?? payerNonce++;
  const raw = await payer.signTransaction({
    chainId: 1337,
    type: "legacy",
    nonce: n,
    gas,
    gasPrice: 2000000000n,
    value: 0n,
    data,
    ...(to ? { to } : {}),
  });
  const hash = await rpcCall("eth_sendRawTransaction", [raw]);
  assert.equal(hash, keccak256(raw));
  transactions.push({ label, hash, to, gas: gas.toString(), nonce: n, input: data });
  return hash;
}
async function receipt(hash) {
  let r;
  await Array.from({ length: 4 }).reduce(async (previous) => {
    await previous;
    if (r) return;
    try {
      r = await client.getTransactionReceipt({ hash });
    } catch (e) {
      if (e.name !== "TransactionReceiptNotFoundError") throw e;
      await delay(75);
    }
  }, Promise.resolve());
  assert(r);
  receiptFacts.push(r);
  assert.equal(r.transactionHash, hash);
  assert.equal(r.status, "success");
  return r;
}
async function mined(label, to, data, gas) {
  return receipt(await send(label, to, data, gas));
}
async function deploy(name, bytecode, args = "0x") {
  const r = await mined("deploy-" + name, null, bytecode + args.slice(2), 6000000n);
  assert(r.contractAddress);
  return getAddress(r.contractAddress);
}
async function newSafe(name, singleton) {
  const safe = await deploy(
    name,
    proxyArtifact.bytecode,
    encodeAbiParameters([{ type: "address" }], [singleton]),
  );
  await mined(
    "setup-" + name,
    safe,
    encodeFunctionData({
      abi: setupABI,
      functionName: "setup",
      args: [
        owners.map((o) => o.address),
        2n,
        zeroAddress,
        "0x",
        zeroAddress,
        zeroAddress,
        0n,
        zeroAddress,
      ],
    }),
    6000000n,
  );
  return safe;
}
async function group(rows) {
  assert(rows.length <= 5);
  const first = payerNonce,
    hashes = new Array(rows.length);
  await Array.from({ length: rows.length }, (_, i) => rows.length - 1 - i).reduce(
    async (previous, i) => {
      await previous;
      hashes[i] = await send(rows[i].label, rows[i].to, rows[i].data, 500000n, first + i);
    },
    Promise.resolve(),
  );
  payerNonce += rows.length;
  const receipts = [];
  await hashes.reduce(async (previous, h) => {
    await previous;
    receipts.push(await receipt(h));
  }, Promise.resolve());
  assert(receipts.every((r) => r.blockHash === receipts[0].blockHash));
  return receipts;
}
function nativeBase(p) {
  return `/api/native/v1/chains/1337/safes/${p.safe}/proposals`;
}
function attachment(p, hash) {
  return {
    schemaVersion: "safu.native-execution-reference.v1",
    scope: { chainId: 1337, safe: p.safe },
    safeTxHash: p.safeTxHash,
    transactionHash: hash,
  };
}
async function request(path, { method = "GET", value, token = key, expected = 200 } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(value ? { "content-type": "application/json" } : {}),
    },
    ...(value ? { body: JSON.stringify(value) } : {}),
    redirect: "error",
    signal: signal(),
  });
  const bytes = await webBody(response, limits.httpResponse);
  assert.equal(response.status, expected);
  return JSON.parse(bytes.toString());
}
async function submit(p, s) {
  const value = nativeCoordinationWriteSchema.parse(
    await request(nativeBase(p), {
      method: "POST",
      value: { schemaVersion: "safu.native-submit.v1", proposal: p, confirmation: s.sigs[0] },
      expected: 201,
    }),
  );
  assert(value.created && value.confirmationCreated);
  assert.equal(value.record.executionReference, undefined);
  return value.record;
}
function sdk(safe) {
  return new SafeApiKit({
    chainId: 1337n,
    txServiceUrl: `${origin}/api/native/compat/v1/chains/1337/safes/${safe}/api`,
    apiKey: key,
  });
}
async function sdkRefusal(p, method = "getTransaction") {
  await assert.rejects(
    () =>
      method === "getTransaction"
        ? sdk(p.safe).getTransaction(p.safeTxHash)
        : sdk(p.safe).getPendingTransactions(p.safe, { currentNonce: 2 }),
    (e) => {
      assert.equal(e.statusCode, 501);
      assert.equal(e.data.code, "native_compat_unsupported");
      return true;
    },
  );
}
function assertConsumedNonceRequest(method, params, scope) {
  assert(consumedNonceProfile && scope && phase === scope.phase);
  if (method === "eth_chainId" || method === "eth_blockNumber") {
    assert.deepEqual(params, []);
    return;
  }
  assert.equal(method, "eth_call");
  assert.equal(params.length, 2);
  assert.equal(BigInt(params[1]), scope.blockNumber);
  const transaction = params[0];
  assert.deepEqual(Object.keys(transaction).sort(), ["data", "to"]);
  assert.equal(getAddress(transaction.to), scope.proposal.safe);
  const call = decodeFunctionData({ abi: safeAbi, data: transaction.data });
  assert(
    ["VERSION", "nonce", "getOwners", "getThreshold", "getTransactionHash"].includes(
      call.functionName,
    ),
  );
  const t = scope.proposal.transaction;
  assert.deepEqual(
    call.args ?? [],
    call.functionName === "getTransactionHash"
      ? [
          t.to,
          BigInt(t.value),
          t.data,
          t.operation,
          BigInt(t.safeTxGas),
          BigInt(t.baseGas),
          BigInt(t.gasPrice),
          t.gasToken,
          t.refundReceiver,
          BigInt(t.nonce),
        ]
      : [],
  );
}
async function refuseConsumedNonce(p, signatures, method, expectedNonce, blockNumber) {
  assert(consumedNonceProfile && !consumedNonceScope && consumedNonceAttempts.length < 2);
  assert.equal(p.transaction.nonce, "0");
  assert(expectedNonce > BigInt(p.transaction.nonce));
  const signer = signatures.sigs[0];
  assert(signer && owners.some((owner) => owner.address === signer.owner));
  phase = method === "confirmTransaction" ? CONSUMED_CONFIRM_PHASE : CONSUMED_PROPOSE_PHASE;
  assert(["confirmTransaction", "proposeTransaction"].includes(method));
  const expectedPath =
    method === "confirmTransaction"
      ? `/api/native/compat/v1/chains/1337/safes/${p.safe}/api/v1/multisig-transactions/${p.safeTxHash}/confirmations/`
      : `/api/native/compat/v1/chains/1337/safes/${p.safe}/api/v2/safes/${p.safe}/multisig-transactions/`;
  const expectedBody =
    method === "confirmTransaction"
      ? { signature: signer.signature }
      : {
          ...p.transaction,
          nonce: 0,
          contractTransactionHash: p.safeTxHash,
          sender: signer.owner,
          signature: signer.signature,
        };
  const attempt = {
    phase,
    method,
    safeTxHash: p.safeTxHash,
    signer: signer.owner,
    signatureSha256: sha(Buffer.from(signer.signature)),
    proposalNonce: p.transaction.nonce,
    expectedNonce: expectedNonce.toString(),
    blockNumber: blockNumber.toString(),
    request: null,
    http: null,
    verified: false,
  };
  consumedNonceAttempts.push(attempt);
  const workerStart = workerCalls,
    httpStart = httpLedger.length,
    rpcStart = rpcLedger.length;
  consumedNonceScope = { phase, proposal: p, blockNumber, expectedPath, expectedBody, attempt };
  try {
    await assert.rejects(
      () =>
        method === "confirmTransaction"
          ? sdk(p.safe).confirmTransaction(p.safeTxHash, signer.signature)
          : sdk(p.safe).proposeTransaction({
              safeAddress: p.safe,
              safeTransactionData: { ...p.transaction, nonce: 0 },
              safeTxHash: p.safeTxHash,
              senderAddress: signer.owner,
              senderSignature: signer.signature,
            }),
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
    assert.equal(workerCalls - workerStart, 7);
    assert.equal(httpLedger.length - httpStart, 1, "No automatic SDK retry/fallback");
    assert(attempt.request && attempt.http);
    assert.deepEqual(JSON.parse(attempt.request.rawBody), expectedBody);
    assert.deepEqual(JSON.parse(attempt.http.rawResponse), {
      code: "native_confirmation_invalid",
      detail: "Native owner API request failed.",
    });
    assert.deepEqual(httpLedger[httpStart], {
      method: "POST",
      path: expectedPath,
      status: 422,
      bytes: attempt.http.bytes,
      sha256: attempt.http.sha256,
    });
    const rows = rpcLedger.slice(rpcStart);
    assert.equal(rows.length, 7);
    assert(rows.every((row) => row.kind === "worker" && row.phase === phase));
    assert.deepEqual(
      Object.fromEntries(
        ["eth_chainId", "eth_blockNumber", "eth_call"].map((name) => [
          name,
          rows.filter((row) => row.method === name).length,
        ]),
      ),
      { eth_chainId: 1, eth_blockNumber: 1, eth_call: 5 },
    );
    const functions = [];
    for (const row of rows) {
      assertConsumedNonceRequest(row.method, row.params, consumedNonceScope);
      assert.equal(row.responseStatus, 200);
      assert.equal(row.rpcErrorCode, null);
      assert.equal(typeof row.rawResponse, "string");
      const raw = Buffer.from(row.rawResponse);
      assert.equal(raw.length, row.bytes);
      assert.equal(sha(raw), row.sha256);
      const response = JSON.parse(row.rawResponse);
      assert.equal(response.jsonrpc, "2.0");
      assert(!response.error && Object.hasOwn(response, "result"));
      if (row.method === "eth_chainId") assert.equal(BigInt(response.result), 1337n);
      else if (row.method === "eth_blockNumber") assert.equal(BigInt(response.result), blockNumber);
      else {
        const call = decodeFunctionData({ abi: safeAbi, data: row.params[0].data });
        const result = decodeFunctionResult({
          abi: safeAbi,
          functionName: call.functionName,
          data: response.result,
        });
        functions.push(call.functionName);
        if (call.functionName === "VERSION") assert.equal(result, "1.3.0");
        else if (call.functionName === "nonce") assert.equal(result, expectedNonce);
        else if (call.functionName === "getOwners") {
          assert.deepEqual(
            result,
            owners.map((owner) => owner.address),
          );
          assert(result.includes(signer.owner), "Rejected signer remains a current owner");
        } else if (call.functionName === "getThreshold") assert.equal(result, 2n);
        else assert.equal(result.toLowerCase(), p.safeTxHash);
      }
    }
    assert.deepEqual(
      functions.sort(),
      ["VERSION", "nonce", "getOwners", "getThreshold", "getTransactionHash"].sort(),
    );
    attempt.rpcIndexes = rows.map((row) => rpcLedger.indexOf(row));
    attempt.workerBefore = workerStart;
    attempt.workerAfter = workerCalls;
    attempt.retainedOwnerCurrent = true;
    attempt.verified = true;
  } finally {
    consumedNonceScope = null;
  }
}
async function detail(p, r, threshold, isSuccessful = true) {
  const value = nativeExecutedTransactionDetailSchema.parse(
    await sdk(p.safe).getTransaction(p.safeTxHash),
  );
  assert.equal(value.safeTxHash, p.safeTxHash);
  assert.equal(value.transactionHash, r.transactionHash);
  assert.equal(value.confirmationsRequired, threshold);
  assert.equal(value.isExecuted, true);
  assert.equal(value.isSuccessful, isSuccessful);
  assert.equal(value.trusted, false);
  assert.equal(value.signatures, null);
  assert(!Object.hasOwn(value, "confirmations"));
  return value;
}
async function stats(label) {
  assert(++checkpointCalls <= limits.checkpoints);
  const value = await request("/fixture/execution-stats");
  assert.equal(value.proposals.length, 3);
  const records = value.proposals.map((row) =>
    nativeCoordinationRecordSchema.parse(JSON.parse(row.record)),
  );
  checkpoints.push({ label, ...value, records });
  return value;
}
function durable(value) {
  const { meta, proposals, scopes, alarm } = value;
  return { meta, proposals, scopes, alarm };
}
async function cliAttach(p, hash) {
  const file = join(directory, `${p.safeTxHash}.json`);
  await writeFile(file, JSON.stringify(p), { flag: "wx" });
  const c = launch(
    process.execPath,
    [
      cli,
      "native-execution-reference",
      "--proposal",
      file,
      "--transaction-hash",
      hash,
      "--native-url",
      origin + "/",
      "--native-token-env",
      "FIXTURE_NATIVE_TOKEN",
    ],
    { FIXTURE_NATIVE_TOKEN: key },
  );
  const [code, exitSignal] = await once(c, "exit", { signal: signal() });
  assert.equal(code, 0);
  assert.equal(exitSignal, null);
  await closeChild(c);
  const row = processes.find((r) => r.pid === c.pid);
  return nativeExecutionAttachmentResultSchema.parse(JSON.parse(row.stdout));
}
async function disk(path) {
  return (await readdir(path)).reduce(async (previous, n) => {
    const size = await previous;
    const p = join(path, n),
      s = await lstat(p);
    assert(!s.isSymbolicLink());
    return size + (s.isDirectory() ? await disk(p) : s.size);
  }, Promise.resolve(0));
}
let config, proof;
async function startWorker(offset = 0) {
  const value = JSON.parse((await readFile(config)).toString());
  value.vars.FIXTURE_OFFSET = String(offset);
  await writeFile(config, JSON.stringify(value));
  worker = launch(process.execPath, [
    wrangler,
    "dev",
    "--config",
    config,
    "--local",
    "--ip",
    "127.0.0.1",
    "--port",
    new URL(workerOrigin).port,
    "--persist-to",
    join(directory, "state"),
  ]);
  let ready = false;
  await Array.from({ length: 10 }).reduce(async (previous) => {
    await previous;
    if (ready) return;
    assert(++readyCalls <= limits.healthHTTP);
    let response;
    try {
      response = await fetch(workerOrigin + "/api/health", { signal: signal() });
    } catch {
      stop.signal.throwIfAborted();
      assert(worker.exitCode === null && worker.signalCode === null);
      await delay(500);
      return;
    }
    // Body/per-body/aggregate refusals deliberately sit outside the retry catch.
    const bytes = await webBody(response, 65536);
    readinessBytes += bytes.length;
    chargeHTTP(bytes.length);
    if (response.status === 200) {
      ready = true;
      return;
    }
    stop.signal.throwIfAborted();
    assert(worker.exitCode === null && worker.signalCode === null);
    await delay(500);
  }, Promise.resolve());
  assert(ready);
}
try {
  phase = "geth-launch";
  rpcURL = `http://127.0.0.1:${await port()}`;
  gethChild = launch(geth, [
    "--dev",
    "--dev.period",
    "0",
    "--datadir",
    join(directory, "geth"),
    "--http",
    "--http.addr",
    "127.0.0.1",
    "--http.port",
    new URL(rpcURL).port,
    "--http.vhosts",
    "127.0.0.1",
    "--http.api",
    "eth,web3,debug",
    "--ipcdisable",
    "--maxpeers",
    "0",
    "--nodiscover",
    "--nat",
    "none",
    "--port",
    "0",
    "--cache",
    "32",
    "--state.scheme",
    "path",
    "--gcmode",
    "full",
    "--history.state",
    "0",
    "--dev.gaslimit",
    "12000000",
    "--txpool.accountqueue",
    "16",
    "--txpool.globalqueue",
    "16",
    "--txpool.accountslots",
    "16",
    "--txpool.globalslots",
    "16",
    "--verbosity",
    "2",
  ]);
  let ready = false;
  await Array.from({ length: 8 }).reduce(async (previous) => {
    await previous;
    if (ready) return;
    try {
      assert.equal(await client.getChainId(), 1337);
      ready = true;
    } catch {
      stop.signal.throwIfAborted();
      assert(gethChild.exitCode === null);
      await delay(150);
    }
  }, Promise.resolve());
  assert(ready);
  assert.match(await rpcCall("web3_clientVersion"), /^Geth\/v1\.17\.10(?:[-/]|$)/);
  assert.equal(await rpcCall("eth_getTransactionCount", [payer.address, "latest"]), "0x0");
  phase = "official-setup-before-admission";
  const singleton = await deploy("Safe", safeArtifact.bytecode),
    safeA = await newSafe("SafeA", singleton),
    safeB = await newSafe("SafeB", singleton);
  const basic = innerFailureProfile
      ? proposal(
          safeA,
          0,
          safeA,
          encodeFunctionData({ abi: thresholdABI, functionName: "changeThreshold", args: [0n] }),
          0,
          "100000",
        )
      : proposal(safeA, 0),
    basicSignature = await signed(basic),
    retained = proposal(
      safeB,
      1,
      safeB,
      encodeFunctionData({ abi: thresholdABI, functionName: "changeThreshold", args: [2n] }),
    ),
    retainedSignature = await signed(retained, 1),
    fakeCandidate = proposal(safeA, 2),
    fakeSignature = await signed(fakeCandidate);
  // Only real inherited production APIs do proposal admission. No SQLite fixture seed.
  bridge = createServer(async (req, res) => {
    const disconnected = new AbortController();
    const onClose = () => {
      if (!res.writableFinished) disconnected.abort();
    };
    res.once("close", onClose);
    try {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/");
      const bytes = await body(req, 4096),
        q = JSON.parse(bytes.toString());
      assert(!Array.isArray(q) && q.jsonrpc === "2.0");
      if (consumedNonceProfile && consumedNonceScope)
        assertConsumedNonceRequest(q.method, q.params ?? [], consumedNonceScope);
      else if (currentInfoProfile && phase === CURRENT_INFO_PHASE)
        assertCurrentInfoRequest(q.method, q.params ?? []);
      else {
        assert(
          [
            "eth_chainId",
            "eth_blockNumber",
            "eth_call",
            "eth_getTransactionByHash",
            "eth_getTransactionReceipt",
            "eth_getBlockByNumber",
            "eth_getBlockByHash",
            "debug_traceTransaction",
          ].includes(q.method),
        );
      }
      if (
        hold &&
        q.method === "debug_traceTransaction" &&
        q.params?.[0] === hold.hash &&
        !hold.claimed
      ) {
        hold.claimed = true;
        hold.observed();
        await hold.wait;
        stop.signal.throwIfAborted();
      }
      const value = await rpcCall(q.method, q.params ?? [], "worker", disconnected.signal);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: value }));
    } catch {
      interrupt();
      if (!res.headersSent) res.writeHead(502);
      res.end();
    } finally {
      res.removeListener("close", onClose);
    }
  });
  bridge.listen(0, "127.0.0.1");
  await once(bridge, "listening");
  const bridgeAddress = bridge.address();
  assert(bridgeAddress && typeof bridgeAddress !== "string");
  workerOrigin = `http://127.0.0.1:${await port()}`;
  origin = `http://127.0.0.1:${await port()}`;
  proxy = createServer(async (req, res) => {
    try {
      assert(req.url?.startsWith("/") && !req.url.startsWith("//"));
      assert(["GET", "POST"].includes(req.method));
      const path = new URL(req.url, origin).pathname;
      if (path !== "/fixture/execution-stats") assert(httpLedger.length < limits.functionalHTTP);
      const bytes = await body(req, limits.httpBody),
        headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === "string" && !["host", "connection", "content-length"].includes(k))
          headers.set(k, v);
      if (consumedNonceProfile && consumedNonceScope) {
        assert.equal(req.method, "POST");
        assert.equal(req.url, consumedNonceScope.expectedPath);
        assert(!consumedNonceScope.attempt.request && bytes.length <= 4096);
        assert.deepEqual(JSON.parse(bytes.toString()), consumedNonceScope.expectedBody);
        consumedNonceScope.attempt.request = {
          bytes: bytes.length,
          sha256: sha(bytes),
          rawBody: bytes.toString(),
        };
      }
      const upstream = await fetch(workerOrigin + req.url, {
        method: req.method,
        headers,
        ...(bytes.length ? { body: bytes } : {}),
        redirect: "error",
        signal: signal(),
      });
      const output = await webBody(upstream, limits.httpResponse);
      chargeHTTP(output.length);
      if (consumedNonceProfile && consumedNonceScope) {
        assert(!consumedNonceScope.attempt.http && output.length <= 1024);
        assert.equal(upstream.status, 422);
        assert.equal(upstream.headers.get("cache-control"), "no-store");
        consumedNonceScope.attempt.http = {
          bytes: output.length,
          sha256: sha(output),
          rawResponse: output.toString(),
          status: upstream.status,
          cacheControl: "no-store",
        };
      }
      if (currentInfoProfile && phase === CURRENT_INFO_PHASE) {
        assert(currentInfoScope && !currentInfoHttp);
        assert.equal(req.method, "GET");
        assert.equal(
          path,
          `/api/native/compat/v1/chains/1337/safes/${currentInfoScope.safe}/api/v1/safes/${currentInfoScope.safe}/`,
        );
        assert.equal(upstream.status, 200);
        assert(output.length <= 16 * 1024);
        currentInfoHttp = {
          bytes: output.length,
          sha256: sha(output),
          rawResponse: output.toString(),
        };
      }
      if (path !== "/fixture/execution-stats")
        httpLedger.push({
          method: req.method,
          path,
          status: upstream.status,
          bytes: output.length,
          sha256: sha(output),
        });
      const returned = Object.fromEntries(
        [...upstream.headers].filter(
          ([k]) =>
            !["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k),
        ),
      );
      res.writeHead(upstream.status, returned);
      res.end(output);
    } catch {
      interrupt();
      if (!res.headersSent) res.writeHead(502);
      res.end();
    }
  });
  proxy.listen(Number(new URL(origin).port), "127.0.0.1");
  await once(proxy, "listening");
  config = join(directory, "wrangler.json");
  await writeFile(
    config,
    JSON.stringify({
      name: "safu-native-owned-detail",
      main: workerEntry,
      compatibility_date: "2026-10-15",
      limits: { cpu_ms: 250 },
      durable_objects: {
        bindings: [{ name: "NATIVE_COORDINATION", class_name: "NativeExecutionDetailLocal" }],
      },
      migrations: [{ tag: "v1", new_sqlite_classes: ["NativeExecutionDetailLocal"] }],
      vars: {
        FIXTURE_OFFSET: "0",
        FIXTURE_EXECUTION_DETAIL: "1",
        SAFU_NATIVE_COORDINATION_ENABLED: "1",
        SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "1",
        SAFU_NATIVE_EXECUTION_PROFILE: executionProfile,
        NATIVE_COORDINATION_API_KEY: key,
        SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify(
          [safeA, safeB].map((safe) => ({ chainId: 1337, safe })),
        ),
        SAFU_RPC_URLS_JSON: JSON.stringify({
          1337: { name: "Owned Geth", rpcUrl: `http://127.0.0.1:${bridgeAddress.port}/` },
        }),
      },
    }),
  );
  await startWorker();
  phase = "admit-before-any-proof-execution";
  const basicRecord = await submit(basic, basicSignature),
    retainedRecord = await submit(retained, retainedSignature),
    fakeRecord = await submit(fakeCandidate, fakeSignature);
  assert.equal(basicRecord.confirmations[0].observation.nonceRelation, "current");
  assert.equal(retainedRecord.confirmations[0].observation.nonceRelation, "queued");
  assert.equal(fakeRecord.confirmations[0].observation.nonceRelation, "queued");
  assert.equal(workerCalls, 21);
  await sdkRefusal(basic);
  const baseline = await stats("admitted-before-execution");
  phase = "real-basic-execution";
  const basics = await group([
    { label: "basic", to: safeA, data: encodeExecuteTransaction(basic, basicSignature.packed) },
    ...Array.from({ length: 3 }, (_, i) => ({
      label: "basic-pad-" + i,
      to: payer.address,
      data: "0x",
    })),
  ]);
  const basicReceipt = basics[0];
  assert.equal(basicReceipt.transactionIndex, 0);
  let basicFailureState = null;
  if (innerFailureProfile) {
    assert.equal(basicReceipt.status, "success");
    assert.equal(
      readSafeExecutionOutcome(basic, runtimeVersion, basicReceipt).status,
      "inner-failure",
    );
    assert.throws(() => assertSafeExecutionReceipt(basic, runtimeVersion, basicReceipt));
    // Fixture-only post-state oracles; canonical entry context still comes from Core's hash-bound trace.
    const threshold = await client.readContract({
      address: safeA,
      abi: thresholdABI,
      functionName: "getThreshold",
    });
    const nonce = await client.readContract({
      address: safeA,
      abi: thresholdABI,
      functionName: "nonce",
    });
    assert.equal(threshold, 2n);
    assert.equal(nonce, 1n);
    basicFailureState = {
      outerStatus: "success",
      outcome: "inner-failure",
      thresholdAfter: threshold.toString(),
      nonceAfter: nonce.toString(),
      safeTxGas: basic.transaction.safeTxGas,
    };
  } else assertSafeExecutionReceipt(basic, runtimeVersion, basicReceipt);
  if (consumedNonceProfile) {
    assert(basicFailureState && basicFailureState.nonceAfter === "1");
    await refuseConsumedNonce(
      basic,
      basicSignature,
      "confirmTransaction",
      1n,
      basicReceipt.blockNumber,
    );
  }
  phase = "real-same-block-threshold";
  const lower = proposal(
      safeB,
      0,
      safeB,
      encodeFunctionData({ abi: thresholdABI, functionName: "changeThreshold", args: [1n] }),
    ),
    lowerSignature = await signed(lower);
  const retainedReceipts = await group([
    { label: "threshold-pad-before", to: payer.address, data: "0x" },
    {
      label: "threshold-2-to-1",
      to: safeB,
      data: encodeExecuteTransaction(lower, lowerSignature.packed),
    },
    {
      label: "retained-restore2",
      to: safeB,
      data: encodeExecuteTransaction(retained, retainedSignature.packed),
    },
    ...Array.from({ length: 2 }, (_, i) => ({
      label: "threshold-pad-after-" + i,
      to: payer.address,
      data: "0x",
    })),
  ]);
  const retainedReceipt = retainedReceipts[2];
  assert.equal(retainedReceipt.transactionIndex, 2);
  assertSafeExecutionReceipt(retained, runtimeVersion, retainedReceipt);
  assert.equal(
    await client.readContract({ address: safeB, abi: thresholdABI, functionName: "getThreshold" }),
    2n,
  );
  if (currentInfoProfile) await readCurrentInfo(safeB, singleton, retainedReceipt);
  phase = "real-approved-fake-singleton";
  const writerRuntime = "0x60003560005560203560045500";
  function creation(runtime) {
    const n = (runtime.length - 2) / 2;
    assert(n < 256);
    const size = n.toString(16).padStart(2, "0");
    return "0x60" + size + "600c60003960" + size + "6000f3" + runtime.slice(2);
  }
  const writer = await deploy("SlotWriter", creation(writerRuntime));
  // Both counterexamples emit a syntactically valid version-specific matching
  // success event; unsupported runtime, rather than wrong event ABI, must refuse.
  const fakeSuccess = safe130L2Profile
    ? "60045450600554507f" +
      fakeCandidate.safeTxHash.slice(2) +
      "6000527f" +
      toEventSelector("ExecutionSuccess(bytes32,uint256)").slice(2) +
      "60406000a1600160005260206000f3"
    : "60045450600554507f" +
      fakeCandidate.safeTxHash.slice(2) +
      "7f" +
      toEventSelector("ExecutionSuccess(bytes32,uint256)").slice(2) +
      "60206000a2600160005260206000f3";
  const restorePC = 7 + fakeSuccess.length / 2;
  assert.equal(restorePC, safe130L2Profile ? 99 : 96);
  const fakeRuntime =
    "0x3660401460" +
    restorePC.toString(16).padStart(2, "0") +
    "57" +
    fakeSuccess +
    "5b60003560005560203560045500";
  assert.equal((fakeRuntime.length - 2) / 2, safe130L2Profile ? 113 : 110);
  const fakeSingleton = await deploy("FakeSingleton", creation(fakeRuntime));
  const install = proposal(
      safeA,
      1,
      writer,
      encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [fakeSingleton, 1n]),
      1,
    ),
    installSignature = await signed(install);
  const fakeReceipts = await group([
    {
      label: "approved-install-fake",
      to: safeA,
      data: encodeExecuteTransaction(install, installSignature.packed),
    },
    {
      label: "fake-matching-event",
      to: safeA,
      data: encodeExecuteTransaction(fakeCandidate, fakeSignature.packed),
    },
    {
      label: "restore-official",
      to: safeA,
      data: encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [singleton, 2n]),
    },
    ...Array.from({ length: 2 }, (_, i) => ({
      label: "fake-pad-after-" + i,
      to: payer.address,
      data: "0x",
    })),
  ]);
  const fakeReceipt = fakeReceipts[1];
  assert.equal(fakeReceipt.transactionIndex, 1);
  assertSafeExecutionReceipt(fakeCandidate, runtimeVersion, fakeReceipt);
  assert.equal(
    getAddress(
      "0x" +
        (
          await client.getStorageAt({
            address: safeA,
            slot: "0x0",
            blockNumber: fakeReceipt.blockNumber,
          })
        ).slice(-40),
    ),
    singleton,
  );
  assert.equal(await client.getBlockNumber(), 10n);
  assert.deepEqual(
    [basicReceipt.blockNumber, retainedReceipt.blockNumber, fakeReceipt.blockNumber],
    [6n, 7n, 10n],
  );
  assert.equal(transactions.length, 21);
  phase = "authenticated-attachment-cas";
  const attachPath = (p) => `${nativeBase(p)}/${p.safeTxHash}/execution-reference`;
  await request(attachPath(basic), {
    method: "POST",
    value: attachment(basic, basicReceipt.transactionHash),
    token: Buffer.alloc(32, 8).toString("base64url"),
    expected: 401,
  });
  let release, observed;
  const wait = new Promise((ok) => {
      release = ok;
    }),
    seen = new Promise((ok) => {
      observed = ok;
    });
  hold = { hash: basicReceipt.transactionHash, wait, release, observed, claimed: false };
  const pending = request(attachPath(basic), {
    method: "POST",
    value: attachment(basic, basicReceipt.transactionHash),
    expected: 409,
  });
  pending.catch(() => {});
  try {
    await Promise.race([
      seen,
      delay(3000).then(() => {
        throw new Error("held-trace-not-observed");
      }),
    ]);
    const winner = nativeExecutionAttachmentResultSchema.parse(
      await request(attachPath(basic), {
        method: "POST",
        value: attachment(basic, basicReceipt.transactionHash),
        expected: 201,
      }),
    );
    assert(winner.created);
    assert(hold.claimed);
    release();
    await pending;
  } finally {
    release();
    hold = null;
    await pending.catch(() => {});
  }
  const basicDetail = await detail(basic, basicReceipt, 2, !innerFailureProfile);
  const duplicate = await cliAttach(basic, basicReceipt.transactionHash);
  assert.equal(duplicate.created, false);
  await request(attachPath(basic), {
    method: "POST",
    value: attachment(basic, retainedReceipt.transactionHash),
    expected: 409,
  });
  const retainedAck = await cliAttach(retained, retainedReceipt.transactionHash);
  assert.equal(retainedAck.created, true);
  const retainedDetail = await detail(retained, retainedReceipt, 1);
  if (currentInfoProfile) {
    assert(currentInfoObservation);
    assert.equal(currentInfoObservation.scope.safe, retained.safe);
    assert.equal(currentInfoObservation.scope.blockHash, retainedReceipt.blockHash);
    assert.equal(currentInfoObservation.value.nonce, "2");
    assert.equal(currentInfoObservation.value.threshold, 2);
    assert.equal(retainedDetail.confirmationsRequired, 1);
  }
  assert.equal(
    retainedRecord.confirmations[0].observation.threshold,
    2,
    "admission was not historical execution threshold",
  );
  await request(attachPath(fakeCandidate), {
    method: "POST",
    value: attachment(fakeCandidate, fakeReceipt.transactionHash),
    expected: 501,
  });
  await sdkRefusal(fakeCandidate);
  await sdkRefusal(basic, "getPendingTransactions");
  const attached = await stats("attached-and-read");
  assert.equal(attached.meta[0].revision, baseline.meta[0].revision + 2);
  for (const old of [basicRecord, retainedRecord, fakeRecord]) {
    const current = attached.proposals
      .map((row) => JSON.parse(row.record))
      .find((r) => r.proposal.safeTxHash === old.proposal.safeTxHash);
    assert(current);
    assert.equal(current.createdAt, old.createdAt);
    assert.equal(current.expiresAt, old.expiresAt);
    assert.deepEqual(current.confirmations, old.confirmations);
    assert.equal(Boolean(current.executionReference), old !== fakeRecord);
  }
  if (consumedNonceProfile) {
    assert.equal(attached.alarm, baseline.alarm);
    assert.deepEqual(
      attached.proposals.map((row) => row.id),
      baseline.proposals.map((row) => row.id),
    );
    for (const row of attached.proposals) {
      const prior = baseline.proposals.find((entry) => entry.id === row.id);
      assert(prior);
      for (const field of [
        "scope",
        "hash",
        "nonce_key",
        "created_at",
        "expires_at",
        "confirmations",
      ])
        assert.equal(row[field], prior[field]);
      const { executionReference: _reference, ...retainedEvidence } = JSON.parse(row.record);
      assert.deepEqual(
        retainedEvidence,
        JSON.parse(prior.record),
        "Only the already expected execution references may change",
      );
    }
    for (const checkpoint of [baseline, attached]) {
      assert.equal(checkpoint.meta[0].records, 3);
      assert.equal(checkpoint.meta[0].scopes, 2);
      assert.equal(
        checkpoint.meta[0].bytes,
        checkpoint.proposals.reduce((sum, row) => sum + row.bytes, 0),
      );
      for (const row of checkpoint.proposals)
        assert.equal(row.bytes, Buffer.byteLength(row.record));
      for (const scope of checkpoint.scopes) {
        const rows = checkpoint.proposals.filter((row) => row.scope === scope.scope);
        assert.equal(scope.records, rows.length);
        assert.equal(
          scope.bytes,
          rows.reduce((sum, row) => sum + row.bytes, 0),
        );
      }
    }
  }
  phase = "same-sqlite-restart-and-fresh-sdk";
  await closeChild(worker);
  await startWorker();
  await detail(basic, basicReceipt, 2, !innerFailureProfile);
  await detail(retained, retainedReceipt, 1);
  if (consumedNonceProfile)
    await refuseConsumedNonce(
      basic,
      basicSignature,
      "proposeTransaction",
      2n,
      fakeReceipt.blockNumber,
    );
  const restarted = await stats("restart-read-only");
  assert.deepEqual(durable(restarted), durable(attached));
  phase = "expired-record-no-stale-true";
  await closeChild(worker);
  await startWorker(
    Math.max(basicRecord.expiresAt, retainedRecord.expiresAt, fakeRecord.expiresAt) -
      Date.now() +
      1,
  );
  const beforeExpiryRPC = workerCalls;
  await sdkRefusal(retained);
  assert.equal(workerCalls, beforeExpiryRPC, "expired detail must not dispatch trace");
  assert.equal(httpLedger.length, limits.functionalHTTP);
  assert.equal(workerCalls, limits.workerRPC);
  if (consumedNonceProfile) {
    assert.equal(consumedNonceAttempts.length, 2);
    assert(consumedNonceAttempts.every((attempt) => attempt.verified));
    assert.equal(
      rpcLedger.filter(
        (row) =>
          row.kind === "worker" &&
          [CONSUMED_CONFIRM_PHASE, CONSUMED_PROPOSE_PHASE].includes(row.phase),
      ).length,
      14,
    );
  }
  assert.equal(traceCalls, 9);
  assert.equal(activeRPC, 0);
  assert.equal(rpcQueue.length, 0);
  assert(peakRPC <= 2 && queuedRPCPeak <= 2);
  assert(
    traceFiles.every(
      (t) => t.context.blockHash && t.context.txHash && Number.isInteger(t.context.txIndex),
    ),
  );
  const retainedTrace = traceFiles.find(
    (t) => t.transactionHash === retainedReceipt.transactionHash,
  );
  assert(retainedTrace);
  assert.equal(BigInt(retainedTrace.context.entry.threshold), 1n);
  assert.equal(retainedTrace.context.txIndex, 2);
  const fakeTrace = traceFiles.find((t) => t.transactionHash === fakeReceipt.transactionHash);
  assert(fakeTrace);
  assert.equal(getAddress(fakeTrace.context.entry.singleton), fakeSingleton);
  proof = {
    basicDetail,
    retainedDetail,
    ...(innerFailureProfile ? { basicInnerFailure: basicFailureState } : {}),
    ...(consumedNonceProfile
      ? {
          consumedNonceConfirm422AfterMinedFailure: true,
          consumedNoncePropose422AfterRestart: true,
          rejectedSignerStillCurrent: true,
          retainedEvidenceNotPendingOrExecutionAuthority: true,
        }
      : {}),
    baselineCheckpoint: "admitted-before-execution",
    attachedCheckpoint: "attached-and-read",
    restartedCheckpoint: "restart-read-only",
    admissionBeforeExecution: true,
    authRefusal: true,
    actualCAS409: true,
    duplicateCLIReadOnly: true,
    conflictBeforeRPC: true,
    confirmationHistoryPreserved: true,
    expiry501NoRPC: true,
    fakeReceiptOnlyWouldAccept: true,
    fakeEntryRuntimeRefused: true,
    ordinarySDK5_0_4: true,
    currentPendingStill501: true,
    thresholdAtEntry: 1,
    thresholdAtEnd: 2,
    ...(currentInfoProfile
      ? {
          currentInfoComparedWithHistoricalEntry: true,
          currentInfoNonce: currentInfoObservation.value.nonce,
          currentInfoThreshold: currentInfoObservation.value.threshold,
          currentInfoReadOnlySnapshotNotAuthority: true,
        }
      : {}),
    fakeRuntimeBytes: safe130L2Profile ? 113 : 110,
  };
} catch (error) {
  failure = {
    phase,
    kind: error instanceof Error ? error.name : typeof error,
    localCode: error instanceof OwnedRPCRefusal ? error.code : null,
  };
} finally {
  clearTimeout(timer);
  hold?.release();
  await [...children].reverse().reduce(async (previous, c) => {
    await previous;
    try {
      await closeChild(c);
    } catch {
      failure ??= { phase: "cleanup", kind: "known-process-closure" };
    }
  }, Promise.resolve());
  await [proxy, bridge].reduce(async (previous, server) => {
    await previous;
    if (server) {
      server.closeAllConnections();
      await new Promise((ok) => server.close(() => ok()));
    }
  }, Promise.resolve());
  process.removeListener("SIGTERM", interrupt);
  process.removeListener("SIGINT", interrupt);
}
try {
  assert(!stop.signal.aborted);
  assert(Date.now() - started <= limits.totalMs);
  assert.equal(activeRPC, 0);
  assert.equal(rpcQueue.length, 0);
  assert.deepEqual(await snapshot(), before);
  assert(processes.every((p) => p.close !== null && !alive(p.pid) && !alive(-p.pid)));
} catch {
  failure ??= { phase: "final-witness", kind: "input-closure-or-deadline" };
}
const processEvidence = [];
await processes.reduce(async (previous, row) => {
  await previous;
  const { stdout = "", stderr = "", ...identity } = row;
  const output = {};
  await [
    ["stdout", stdout],
    ["stderr", stderr],
  ].reduce(async (priorOutput, [name, text]) => {
    await priorOutput;
    const p = join(directory, `${row.pid}.${name}.log`);
    const b = Buffer.from(text);
    await writeFile(p, b, { flag: "wx" });
    output[name] = { path: p, bytes: b.length, sha256: sha(b) };
  }, Promise.resolve());
  processEvidence.push({
    ...identity,
    output,
    individualGone: !alive(row.pid),
    groupGone: !alive(-row.pid),
  });
}, Promise.resolve());
const normalize = (value) =>
  JSON.parse(JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
let currentInfoWave = null;
if (currentInfoProfile) {
  const rows = rpcLedger.filter((row) => row.kind === "worker" && row.phase === CURRENT_INFO_PHASE);
  const output = normalize({
    schema: "safu.owned-geth-current-info-wave.v1",
    passed: !failure && Boolean(currentInfoObservation),
    phase: CURRENT_INFO_PHASE,
    observation: currentInfoObservation,
    http: currentInfoHttp,
    rows,
    scope:
      "One actual current-info RPC/HTTP wave; rawResponse is exact response text. Not historical quorum, pending coverage, finality or execution authority.",
  });
  const bytes = Buffer.from(JSON.stringify(output) + "\n");
  assert(bytes.length <= limits.currentInfoWaveBytes);
  const path = join(directory, "current-info-wave.json");
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  currentInfoWave = {
    path,
    bytes: bytes.length,
    sha256: sha(bytes),
    dispatchedRows: rows.length,
    rawResponses: rows.filter((row) => typeof row.rawResponse === "string").length,
    passed: output.passed,
  };
}
// Final disk measurement includes child diagnostics, raw traces and optional info sidecar; reserve final report.
const diskEvidence = {
  ownedBytes: await disk(directory),
  binaryBytes: binary.length,
  reservedReportBytes: limits.reportBytes,
  reservedRootMetadataBytes: 1024 * 1024,
};
assert(
  diskEvidence.ownedBytes + binary.length + limits.reportBytes + 1024 * 1024 <= limits.diskBytes,
);
const report = normalize({
  passed: !failure,
  failure,
  profile: consumedNonceProfile
    ? "owned-geth-native-safe130l2-consumed-nonce-refusal.v1"
    : currentInfoProfile
      ? "owned-geth-native-safe130l2-current-info-historical-detail.v1"
      : safe130L2Profile
        ? "owned-geth-native-safe130l2-inner-failure-cli-apikit.v1"
        : innerFailureProfile
          ? "owned-geth-native-inner-failure-cli-apikit.v1"
          : "owned-geth-native-detail-cli-apikit.v1",
  ...(safe130L2Profile
    ? {
        runtimeQualification: {
          version: runtimeVersion,
          variant: "SafeL2",
          executedOutcomeABI: "unindexed",
          transactionInputEvidence:
            "Full signed transaction bytes remain in rpcLedger eth_sendRawTransaction params; transaction summaries retain input byte length and keccak256.",
        },
      }
    : {}),
  ...(consumedNonceProfile
    ? {
        consumedNonceAttempts,
        consumedNonceRowBytes,
        consumedNonceScope:
          "Two actual APIKit writes after ordered real chain transitions; current owners/hash/version are freshly decoded. Retained history is evidence only. No atomic/finality/forever-consumption, App polling, complete pending/history or activation claim.",
      }
    : {}),
  durationMs: Date.now() - started,
  limits,
  setupCalls,
  workerCalls,
  traceCalls,
  receiptCalls,
  httpLedger,
  rpcLedger: currentInfoProfile
    ? rpcLedger.filter((row) => !(row.kind === "worker" && row.phase === CURRENT_INFO_PHASE))
    : rpcLedger,
  ...(currentInfoProfile
    ? {
        currentInfoWave,
        rpcLedgerPartition: {
          totalDispatchedRows: rpcLedger.length,
          inlineDispatchedRows: rpcLedger.length - currentInfoWave.dispatchedRows,
          sidecarDispatchedRows: currentInfoWave.dispatchedRows,
          scheduledAttempts: serial,
          scope:
            "Exact disjoint partition by worker kind and fixed current-info phase; raw17 info responses live in the bounded pinned sidecar. Other RPC rows and signed wires are unchanged.",
        },
      }
    : {}),
  requestBytes: rpcRequestBytes,
  responseBytes: rpcResponseBytes,
  httpResponseBytes: httpBytes,
  readyCalls,
  readinessResponseBytes: readinessBytes,
  checkpointCalls,
  peakRPC,
  queuedRPCPeak,
  queuedRPCRemaining: rpcQueue.length,
  rpcAccountingScope:
    "setupCalls/workerCalls and requestBytes count scheduled attempts before the bounded queue; rpcLedger records dispatched fetches only. peakRPC counts acquired physical slots; queuedRPCPeak is separate. No external error message is retained.",
  processes: processEvidence,
  transactions: safe130L2Profile
    ? transactions.map(({ input, ...transaction }) => ({
        ...transaction,
        inputBytes: (input.length - 2) / 2,
        inputHash: keccak256(input),
      }))
    : transactions,
  receiptFacts,
  traceFiles: traceFiles.map(({ context: _context, ...d }) => d),
  checkpoints,
  proof,
  diskEvidence,
  before,
  after: await snapshot(),
  qualification:
    "Fresh explicit owned Geth1.17.10 path/full/history0 plus real Worker/SQLite/CLI and unmodifiedAPIKit5.0.4. No production activation, remote backend CPU capability, historical owner/quorum DTO, finality or atomic reorg proof. Existing confirmations retained without authority promotion. Expiry test is a restart-clock negative; held expiry and later-confirmation CAS are separate unit tests. Binary is Homebrew/core checksum pinned, not Geth-vendorPGP. No generic endpoint/chain fallback.",
});
const reportBytes = Buffer.from(JSON.stringify(report) + "\n");
assert(reportBytes.length <= limits.reportBytes);
await writeFile(reportPath, reportBytes, { flag: "wx" });
console.log(
  JSON.stringify({
    passed: report.passed,
    report: reportPath,
    setupRPC: setupCalls,
    workerRPC: workerCalls,
    traces: traceCalls,
    functionalHTTP: httpLedger.length,
  }),
);
if (failure) process.exitCode = 1;
