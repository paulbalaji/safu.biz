/** Pinned API Kit owner writes through the actual app/controller and real SQLite.
 * Injected transport only; actual Worker/SDK HTTP qualification remains separate. */
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { validateOwnerSignatures } from "@safu/core";
import {
  NATIVE_COORDINATION_LIMITS,
  nativeCoordinationWriteSchema,
  nativeCoordinationRecordSchema,
  nativeCoordinationListSchema,
} from "@safu/core/native-coordination";
import { createApp } from "../src/index.ts";
import {
  NativeCoordinationController,
  NATIVE_COORDINATION_NAME,
} from "../src/native-coordination-http.ts";
import {
  CoordinationSqlite,
  coordinationInspection,
  coordinationOwners,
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
assert.equal(
  pins.sdkEntry,
  "9ac79a07bf8f144e6d8b53b874b8ffd0c6563d75486a64aa9013a8c75e1abb25",
  "Exact pinned unmodified API Kit4.2 distribution",
);
const { default: SafeApiKit } = await import(pathToFileURL(sdkEntry).href);
assert.equal(typeof SafeApiKit, "function");
const directory = await mkdtemp(join(tmpdir(), "safu-native-sdk-"));
let database = new CoordinationSqlite(join(directory, "native.sqlite"));
const key = Buffer.alloc(32, 7).toString("base64url");
const scope = { chainId: 31337, safe: coordinationSafe };
let alarm = null,
  inspectionCount = 0,
  bindingCount = 0;
const time = { now: 1_000_000 };
const getByName = (name) => {
  assert.equal(name, NATIVE_COORDINATION_NAME);
  bindingCount++;
  return { fetch: (request) => controller.fetch(request) };
};
const bindings = {
  SAFU_NATIVE_COORDINATION_ENABLED: "1",
  SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED: "1",
  NATIVE_COORDINATION_API_KEY: key,
  SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify([scope]),
  NATIVE_COORDINATION: { getByName },
};
const createController = () =>
  new NativeCoordinationController(database, bindings, {
    now: () => time.now,
    equal: timingSafeEqual,
    inspect: async (proposal) => {
      inspectionCount++;
      return coordinationInspection(proposal);
    },
    alarms: {
      get: async () => alarm,
      set: async (at) => {
        alarm = at;
      },
      delete: async () => {
        alarm = null;
      },
    },
  });
let controller = createController();
const app = createApp({ now: () => time.now, nativeCredentialEqual: timingSafeEqual });
const origin = "https://native-coordination.invalid";
const ownerBase = `${origin}/api/native/compat/v1/chains/${scope.chainId}/safes/${scope.safe}/api`;
const nativeBase = `${origin}/api/native/v1/chains/${scope.chainId}/safes/${scope.safe}/proposals`;
const captures = [];
const started = performance.now();
const signal = AbortSignal.timeout(20_000);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
let missingCredentialRead = false;
async function transport(input, init) {
  signal.throwIfAborted();
  assert.ok(captures.length < 32, "Fixture request budget exceeded");
  const request = new Request(input, { ...init, signal });
  const url = new URL(request.url);
  assert.equal(url.origin, origin, "No external transport is permitted");
  if (missingCredentialRead) {
    assert.equal(request.headers.get("authorization"), null);
    assert.equal(request.method, "GET");
    assert.equal(url.pathname, `${new URL(ownerBase).pathname}/v1/safes/${scope.safe}/`);
    assert.equal(url.search, "");
  } else {
    assert.equal(
      request.headers.get("authorization"),
      `Bearer ${key}`,
      "SDK custom-host Bearer must actually be present",
    );
  }
  // Only this injected test transport consumes bytes before forwarding a fresh
  // synthetic Request. Production forwarding never clones or rereads POSTs.
  const text = await request.text();
  assert.ok(Buffer.byteLength(text) <= NATIVE_COORDINATION_LIMITS.requestBytes);
  if (missingCredentialRead) assert.equal(text, "");
  const body = text ? JSON.parse(text) : undefined;
  const capture = {
    method: request.method,
    path: url.pathname,
    queryKeys: [...url.searchParams.keys()].sort(),
    query: Object.fromEntries(url.searchParams),
    bytes: Buffer.byteLength(text),
    bodySha256: digest(text),
    fields: body ? Object.keys(body).sort() : [],
    authorizationPresent: request.headers.has("authorization"),
  };
  captures.push(capture);
  const response = await app.request(
    new Request(request.url, {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      ...(text ? { body: text } : {}),
    }),
    undefined,
    bindings,
  );
  capture.status = response.status;
  assert.equal(
    response.headers.has("x-safu-native-owner-signature"),
    false,
    "Internal signature header never escapes",
  );
  return response;
}
const nativeCall = (url, init = {}) =>
  transport(url, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
  });

try {
  // API Kit's own documented browser transport branch; no socket/server/fetch fallback.
  Object.defineProperty(globalThis, "window", { configurable: true, value: { fetch: transport } });
  const sdk = new SafeApiKit({ chainId: 31337n, txServiceUrl: ownerBase, apiKey: key });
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
    });
    assert.deepEqual(
      await sdk.confirmTransaction(proposal.safeTxHash, second.confirmation.signature),
      { signature: second.confirmation.signature },
    );
    const response = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
    assert.equal(response.status, 200);
    const detail = nativeCoordinationRecordSchema.parse(await response.json());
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
  const directResponse = await nativeCall(nativeBase, {
    method: "POST",
    body: JSON.stringify(direct),
  });
  const directResult = nativeCoordinationWriteSchema.parse(await directResponse.json());
  assert.deepEqual(directResult.record.proposal, direct.proposal);
  expected.push(directResult.record);
  database.close();
  database = new CoordinationSqlite(join(directory, "native.sqlite"));
  controller = createController();
  await expected.reduce(async (previous, record) => {
    await previous;
    assert.deepEqual(
      nativeCoordinationRecordSchema.parse(
        await (await nativeCall(`${nativeBase}/${record.proposal.safeTxHash}`)).json(),
      ),
      record,
    );
  }, Promise.resolve());
  const page = nativeCoordinationListSchema.parse(await (await nativeCall(nativeBase)).json());
  assert.equal(page.count, 3);
  assert.equal(page.results.length, 3);
  assert.equal(page.next, null);
  assert.equal(page.coverage, "retained-native-records");
  assert.ok(
    page.results.every((row) => !Object.hasOwn(row, "proposal") && !Object.hasOwn(row, "data")),
  );
  const beforeUnsupported = inspectionCount;
  await [
    () => sdk.getSafeInfo(coordinationSafe),
    () => sdk.getTransaction(direct.proposal.safeTxHash),
    () => sdk.getTransactionConfirmations(direct.proposal.safeTxHash),
    () => sdk.getPendingTransactions(coordinationSafe),
    () => sdk.getPendingTransactions(coordinationSafe, { currentNonce: 0 }),
    () => sdk.getPendingTransactions(coordinationSafe, { currentNonce: 7 }),
    () => sdk.getNextNonce(coordinationSafe),
  ].reduce(async (previous, action) => {
    await previous;
    await assert.rejects(action, /Safe Transaction Service reads and next nonce are unavailable/);
  }, Promise.resolve());
  assert.equal(
    inspectionCount,
    beforeUnsupported,
    "Unsupported reads never inspect or manufacture complete queue/nonce",
  );
  const assertSdkFailure = (action, statusCode, code) =>
    assert.rejects(action, (error) => {
      assert.equal(error.name, "HttpError");
      assert.equal(error.statusCode, statusCode);
      assert.equal(error.data.code, code);
      assert.equal(error.message, error.data.detail);
      return true;
    });
  await assertSdkFailure(
    () =>
      sdk.getPendingTransactions(coordinationSafe, {
        currentNonce: 7,
        hasConfirmations: true,
        ordering: "-nonce",
        limit: 100,
        offset: 100,
      }),
    501,
    "native_compat_unsupported",
  );
  assert.deepEqual(captures.at(-1).query, {
    executed: "false",
    nonce__gte: "7",
    has_confirmations: "true",
    ordering: "-nonce",
    limit: "100",
    offset: "100",
  });
  await assertSdkFailure(
    () => sdk.getMultisigTransactions(coordinationSafe, { executed: true, limit: 50, offset: 0 }),
    400,
    "native_query",
  );
  await assertSdkFailure(() => sdk.getServiceInfo(), 404, "native_route");
  await assertSdkFailure(
    () => sdk.getSafeDelegates({ safeAddress: coordinationSafe, limit: 100, offset: 0 }),
    404,
    "native_route",
  );
  await assertSdkFailure(
    () => sdk.getAllTransactions(coordinationSafe, { limit: 50, offset: 0 }),
    404,
    "native_route",
  );
  await assertSdkFailure(
    () => sdk.estimateSafeTransaction(coordinationSafe, direct.proposal.transaction),
    404,
    "native_route",
  );
  const proposeArgs = {
    safeAddress: direct.proposal.safe,
    safeTransactionData: { ...direct.proposal.transaction, nonce: 9 },
    safeTxHash: direct.proposal.safeTxHash,
    senderAddress: direct.confirmation.owner,
    senderSignature: direct.confirmation.signature,
  };
  await [
    { origin: "synthetic untrusted description" },
    { safeTransactionData: { ...proposeArgs.safeTransactionData, data: null } },
    {
      safeTransactionData: {
        ...proposeArgs.safeTransactionData,
        nonce: Number.MAX_SAFE_INTEGER + 1,
      },
    },
  ].reduce(async (previous, patch) => {
    await previous;
    await assertSdkFailure(
      () => sdk.proposeTransaction({ ...proposeArgs, ...patch }),
      400,
      "native_request",
    );
  }, Promise.resolve());
  assert.equal(inspectionCount, beforeUnsupported);
  assert.equal(captures.length, 27);
  assert.equal(inspectionCount, 5);

  // An independently generated second encoding must not replace this owner's
  // retained evidence. Only an explicit retry of the retained bytes may succeed.
  const owner = coordinationOwners[0];
  assert.ok(owner);
  assert.equal(owner.address, direct.confirmation.owner);
  const personal = await owner.signMessage({ message: { raw: direct.proposal.safeTxHash } });
  assert.ok(personal.endsWith("1b") || personal.endsWith("1c"));
  const personalWire = `0x${personal.slice(2, 130)}${personal.endsWith("1b") ? "1f" : "20"}`;
  const [alternativeConfirmation] = await validateOwnerSignatures(
    direct.proposal,
    [{ owner: owner.address, signature: personalWire }],
    coordinationOwners.map(({ address }) => address),
  );
  assert.ok(alternativeConfirmation);
  const alternative = alternativeConfirmation.signature;
  assert.notEqual(alternative, direct.confirmation.signature);
  time.now += 1000;
  const conflictStart = captures.length;
  await assertSdkFailure(
    () => sdk.confirmTransaction(direct.proposal.safeTxHash, alternative),
    409,
    "native_confirmation_conflict",
  );
  assert.equal(
    captures.length,
    conflictStart + 1,
    "SDK conflict must not trigger an automatic retry",
  );
  const conflictCapture = captures.at(-1);
  assert.ok(conflictCapture);
  assert.equal(conflictCapture.status, 409);
  assert.equal(conflictCapture.method, "POST");
  assert.equal(
    conflictCapture.path,
    `${new URL(ownerBase).pathname}/v1/multisig-transactions/${direct.proposal.safeTxHash}/confirmations/`,
  );
  assert.deepEqual(conflictCapture.fields, ["signature"]);
  assert.equal(conflictCapture.bodySha256, digest(JSON.stringify({ signature: alternative })));
  assert.deepEqual(
    nativeCoordinationRecordSchema.parse(
      await (await nativeCall(`${nativeBase}/${direct.proposal.safeTxHash}`)).json(),
    ),
    directResult.record,
    "Conflicting signature must not change canonical record, owner evidence or expiry",
  );
  time.now += 1000;
  const retryStart = captures.length;
  assert.deepEqual(
    await sdk.confirmTransaction(direct.proposal.safeTxHash, direct.confirmation.signature),
    { signature: direct.confirmation.signature },
  );
  assert.equal(captures.length, retryStart + 1, "Retained signature retry must remain explicit");
  const retryCapture = captures.at(-1);
  assert.ok(retryCapture);
  assert.equal(retryCapture.status, 201);
  assert.equal(retryCapture.method, "POST");
  assert.equal(retryCapture.path, conflictCapture.path);
  assert.deepEqual(retryCapture.fields, ["signature"]);
  assert.equal(
    retryCapture.bodySha256,
    digest(JSON.stringify({ signature: direct.confirmation.signature })),
  );
  assert.deepEqual(
    nativeCoordinationRecordSchema.parse(
      await (await nativeCall(`${nativeBase}/${direct.proposal.safeTxHash}`)).json(),
    ),
    directResult.record,
    "Exact retry after conflict must preserve original bytes and nonrenewed expiry",
  );
  assert.equal(captures.length, 31);
  assert.equal(inspectionCount, 7);

  // A custom URL alone supplies no Safu credential. Exercise the actual SDK
  // constructor omission without changing any authenticated request above.
  const missingKeySdk = new SafeApiKit({ chainId: 31337n, txServiceUrl: ownerBase });
  const beforeMissingKey = {
    bindings: bindingCount,
    inspections: inspectionCount,
    statements: database.statements,
    returnedRows: database.returnedRows,
    commits: database.commits,
    rollbacks: database.rollbacks,
    alarm,
  };
  missingCredentialRead = true;
  try {
    await assert.rejects(
      () => missingKeySdk.getSafeInfo(coordinationSafe),
      (error) => {
        assert.equal(error.name, "HttpError");
        assert.equal(error.statusCode, 401);
        assert.deepEqual(error.data, {
          code: "native_unauthorized",
          detail: "Native owner API request failed.",
        });
        assert.equal(error.message, error.data.detail);
        return true;
      },
    );
  } finally {
    missingCredentialRead = false;
  }
  assert.deepEqual(
    {
      bindings: bindingCount,
      inspections: inspectionCount,
      statements: database.statements,
      returnedRows: database.returnedRows,
      commits: database.commits,
      rollbacks: database.rollbacks,
      alarm,
    },
    beforeMissingKey,
    "Missing-key SDK read must refuse before binding, inspection, SQL or alarm work",
  );
  assert.equal(captures.length, 32, "Missing-key SDK read must not retry or fall back");
  assert.deepEqual(captures.at(-1), {
    method: "GET",
    path: `${new URL(ownerBase).pathname}/v1/safes/${scope.safe}/`,
    queryKeys: [],
    query: {},
    bytes: 0,
    bodySha256: digest(""),
    fields: [],
    authorizationPresent: false,
    status: 401,
  });
  assert.equal(captures.filter((entry) => entry.authorizationPresent).length, 31);
  assert.equal(captures.filter((entry) => !entry.authorizationPresent).length, 1);
  signal.throwIfAborted();
  const report = {
    scope:
      "Local real API Kit4.2 serialization through actual app/controller/SQLite with injected transport. No network, Worker, external HTTP or STS replacement proof.",
    pins,
    wallMs: performance.now() - started,
    requests: captures,
    assertions: {
      operations: [0, 1],
      exactTenFieldsAndHashes: true,
      declaredSdkNumericNonce: true,
      actualProductionTranslator: true,
      explicitUnsupportedReadsAndNextNonce: true,
      exactPendingQuerySerialization: true,
      sdkStatusCodeAndStructuredErrors: true,
      sdkAlternativeOwnerSignatureConflict: true,
      conflictPreservesRecordAndExpiry: true,
      explicitRetainedSignatureRetryAfterConflict: true,
      noAutomaticRetryAfterConflict: true,
      sdkMissingCustomHostKeyRefused: true,
      sdkUnauthorizedBeforeBindingInspectionSqlAndAlarm: true,
      sdkUnauthorizedExactReadOnlyRequest: true,
      sdkUnauthorizedNoRetryOrFallback: true,
      sdkOriginNullDataAndUnsafeNonceRefused: true,
      unsupportedMetadataDelegatesEstimationAndMixedHistoryRefused: true,
      exactTwoOwnerSignatures: true,
      directRestConsumer: true,
      durableRestart: true,
      metadataOnly: true,
      externalRequests: 0,
      authorizationHeaders: captures.filter((entry) => entry.authorizationPresent).length,
      unauthenticatedRequests: captures.filter((entry) => !entry.authorizationPresent).length,
      credentialValuesRecorded: false,
      requestLimit: 32,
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
