/** Real pinned API Kit serialization through an injected, network-free transport.
 * Run with tsx after core build; this is not a deployed STS compatibility route. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { recoverAddress } from "viem";
import { z } from "zod";
import { createProposal, safeTransactionSchema } from "@safu/core";
import {
  NATIVE_COORDINATION_LIMITS,
  nativeCoordinationSubmissionSchema,
} from "@safu/core/native-coordination";
import { nativeCoordinationStore } from "../src/native-coordination-store.ts";
import {
  CoordinationSqlite,
  coordinationInspection,
  coordinationProposal,
  coordinationSafe,
  coordinationSubmission,
} from "./native-coordination-sqlite.ts";

const sdkRoot = process.env.SAFU_NATIVE_COORDINATION_API_KIT_DIR;
const reportPath = process.env.SAFU_NATIVE_COORDINATION_API_KIT_REPORT;
assert.ok(sdkRoot && isAbsolute(sdkRoot), "Supply the isolated pinned SDK installation directory");
assert.ok(
  reportPath && isAbsolute(reportPath) && !resolve(reportPath).startsWith(`${process.cwd()}/`),
  "Supply a fresh absolute report outside the repository",
);
const sdkEntry = join(sdkRoot, "node_modules/@safe-global/api-kit/dist/esm/index.mjs");
const manifest = JSON.parse(
  await readFile(join(sdkRoot, "node_modules/@safe-global/api-kit/package.json"), "utf8"),
);
assert.equal(manifest.version, "4.2.0");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sdkRequire = createRequire(pathToFileURL(await realpath(sdkEntry)));
const typesRoot = resolve(dirname(sdkRequire.resolve("@safe-global/types-kit")), "../..");
const pins = {
  sdkTransactionTypes: digest(await readFile(join(typesRoot, "dist/src/types.d.ts"))),
  version: manifest.version,
  sdkEntry: digest(await readFile(sdkEntry)),
  scratchLock: digest(await readFile(join(sdkRoot, "pnpm-lock.yaml"))),
};
const { default: SafeApiKit } = await import(pathToFileURL(sdkEntry).href);
assert.equal(typeof SafeApiKit, "function");
const flatSchema = z.strictObject({
  ...safeTransactionSchema.shape,
  nonce: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(String),
  contractTransactionHash: nativeCoordinationSubmissionSchema.shape.proposal.shape.safeTxHash,
  sender: nativeCoordinationSubmissionSchema.shape.confirmation.shape.owner,
  signature: nativeCoordinationSubmissionSchema.shape.confirmation.shape.signature,
  origin: z.literal("safu-native-fixture"),
});
const confirmationSchema = z.strictObject({
  signature: nativeCoordinationSubmissionSchema.shape.confirmation.shape.signature,
});
const directory = await mkdtemp(join(tmpdir(), "safu-native-sdk-"));
let database = new CoordinationSqlite(join(directory, "native.sqlite"));
const dependencies = {
  inspect: async (proposal) => coordinationInspection(proposal),
  now: () => 1_000_000,
};
let store = nativeCoordinationStore(database, dependencies);
const origin = "https://native-coordination.invalid";
const scope = { chainId: 31337, safe: coordinationSafe };
const captures = [];
const started = performance.now();
const signal = AbortSignal.timeout(20_000);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
async function transport(input, init) {
  signal.throwIfAborted();
  assert.ok(captures.length < 12, "Fixture request budget exceeded");
  const request = new Request(input, { ...init, signal });
  const url = new URL(request.url);
  assert.equal(url.origin, origin, "No external transport is permitted");
  assert.equal(request.headers.has("authorization"), false);
  const text = await request.text();
  assert.ok(Buffer.byteLength(text) <= NATIVE_COORDINATION_LIMITS.requestBytes);
  const capture = {
    method: request.method,
    path: url.pathname,
    bytes: Buffer.byteLength(text),
    bodySha256: digest(text),
  };
  captures.push(capture);
  let result;
  if (
    request.method === "POST" &&
    url.pathname === `/api/v2/safes/${coordinationSafe}/multisig-transactions/`
  ) {
    const flat = flatSchema.parse(JSON.parse(text));
    const { contractTransactionHash, sender, signature, origin: source, ...transaction } = flat;
    assert.equal(source, "safu-native-fixture");
    const proposal = createProposal({ ...scope, transaction });
    assert.equal(proposal.safeTxHash, contractTransactionHash);
    result = await store.submit(
      {
        schemaVersion: "safu.native-submit.v1",
        proposal,
        confirmation: { owner: sender, signature },
      },
      signal,
    );
    capture.fields = Object.keys(flat).sort();
    capture.numericWireNonce = Number.isSafeInteger(JSON.parse(text).nonce);
    capture.safeTxHash = result.record.proposal.safeTxHash;
    capture.status = 201;
    return new Response(null, { status: 201 });
  }
  const confirm = /^\/api\/v1\/multisig-transactions\/(0x[0-9a-f]{64})\/confirmations\/$/.exec(
    url.pathname,
  );
  if (request.method === "POST" && confirm) {
    const { signature } = confirmationSchema.parse(JSON.parse(text));
    const hash = confirm[1];
    const owner = await recoverAddress({ hash, signature });
    result = await store.confirm(
      {
        schemaVersion: "safu.native-confirm.v1",
        scope,
        safeTxHash: hash,
        confirmation: { owner, signature },
      },
      signal,
    );
    capture.fields = Object.keys(JSON.parse(text));
    capture.safeTxHash = result.record.proposal.safeTxHash;
    capture.status = 201;
    return new Response(null, { status: 201 });
  }
  if (request.method === "POST" && url.pathname === "/native/proposals")
    result = await store.submit(JSON.parse(text), signal);
  else if (request.method === "GET" && url.pathname === "/native/proposals")
    result = store.list({ scope, limit: 100 }, signal);
  else if (request.method === "GET" && /^\/native\/proposals\/0x[0-9a-f]{64}$/.test(url.pathname))
    result = store.get(scope, url.pathname.split("/").at(-1), signal);
  else throw new Error("Unexpected fixture route");
  capture.status = 200;
  return Response.json(result);
}
try {
  // API Kit's own documented browser transport branch; no socket/server/fetch fallback.
  Object.defineProperty(globalThis, "window", { configurable: true, value: { fetch: transport } });
  const sdk = new SafeApiKit({ chainId: 31337n, txServiceUrl: `${origin}/api` });
  const expected = [];
  await [0, 1].reduce(async (previous, operation) => {
    await previous;
    const proposal = coordinationProposal({ operation });
    assert.ok(Number.isSafeInteger(Number(proposal.transaction.nonce)));
    const first = await coordinationSubmission(proposal, 0);
    const second = await coordinationSubmission(proposal, 1);
    await sdk.proposeTransaction({
      safeAddress: proposal.safe,
      safeTransactionData: { ...proposal.transaction, nonce: Number(proposal.transaction.nonce) },
      safeTxHash: proposal.safeTxHash,
      senderAddress: first.confirmation.owner,
      senderSignature: first.confirmation.signature,
      origin: "safu-native-fixture",
    });
    await sdk.confirmTransaction(proposal.safeTxHash, second.confirmation.signature);
    const response = await transport(`${origin}/native/proposals/${proposal.safeTxHash}`);
    const detail = await response.json();
    assert.deepEqual(detail.proposal, proposal);
    assert.deepEqual(
      detail.confirmations
        .map(({ owner, signature }) => ({ owner, signature }))
        .sort((left, right) => left.owner.localeCompare(right.owner)),
      [first.confirmation, second.confirmation].sort((left, right) =>
        left.owner.localeCompare(right.owner),
      ),
    );
    expected.push(detail);
  }, Promise.resolve());
  const direct = await coordinationSubmission(coordinationProposal({ nonce: "9" }));
  const directResponse = await transport(`${origin}/native/proposals`, {
    method: "POST",
    body: JSON.stringify(direct),
  });
  const directResult = await directResponse.json();
  assert.deepEqual(directResult.record.proposal, direct.proposal);
  expected.push(directResult.record);
  database.close();
  database = new CoordinationSqlite(join(directory, "native.sqlite"));
  store = nativeCoordinationStore(database, dependencies);
  for (const record of expected)
    assert.deepEqual(store.get(scope, record.proposal.safeTxHash, signal), record);
  const page = await (await transport(`${origin}/native/proposals`)).json();
  assert.equal(page.count, 3);
  assert.equal(page.results.length, 3);
  assert.equal(page.next, null);
  assert.equal(page.coverage, "retained-native-records");
  assert.ok(
    page.results.every((row) => !Object.hasOwn(row, "proposal") && !Object.hasOwn(row, "data")),
  );
  assert.equal(captures.length, 8);
  signal.throwIfAborted();
  const report = {
    scope:
      "Local real API Kit4.2 serialization using injected transport and real SQLite. No network, HTTP deployment, Worker or STS drop-in claim.",
    pins,
    wallMs: performance.now() - started,
    requests: captures,
    assertions: {
      operations: [0, 1],
      exactTenFieldsAndHashes: true,
      declaredSdkNumericNonce: true,
      exactTwoOwnerSignatures: true,
      directRestConsumer: true,
      durableRestart: true,
      metadataOnly: true,
      externalRequests: 0,
      authorizationHeaders: 0,
      requestLimit: 12,
      deadlineMs: 20000,
    },
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(
    `API Kit4.2 native coordination fixture passed: ${captures.length} injected requests, zero network calls`,
  );
} finally {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  database.close();
  await rm(directory, { recursive: true, force: true });
}
