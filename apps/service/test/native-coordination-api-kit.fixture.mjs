/** Pinned API Kit owner writes through the actual app/controller and real SQLite.
 * Injected transport only; actual Worker/SDK HTTP qualification remains separate. */
import assert from "node:assert/strict";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

const reportPath = process.env.SAFU_NATIVE_COORDINATION_API_KIT_REPORT;
const safeScopeProfile = process.env.SAFU_NATIVE_COORDINATION_API_KIT_SAFE_SCOPE === "1";
assert.ok(
  process.env.SAFU_NATIVE_COORDINATION_API_KIT_SAFE_SCOPE === undefined || safeScopeProfile,
  "Only the named configured-Safe scope profile is supported",
);
const rateLimitProfile = process.env.SAFU_NATIVE_COORDINATION_API_KIT_RATE_LIMIT === "1";
assert.ok(
  process.env.SAFU_NATIVE_COORDINATION_API_KIT_RATE_LIMIT === undefined || rateLimitProfile,
  "Only the named gateway rate-limit profile is supported",
);
const currentOwnerProfile = process.env.SAFU_NATIVE_COORDINATION_API_KIT_CURRENT_OWNER === "1";
assert.ok(
  process.env.SAFU_NATIVE_COORDINATION_API_KIT_CURRENT_OWNER === undefined || currentOwnerProfile,
  "Only the named current-owner profile is supported",
);
const pageRevisionProfile = process.env.SAFU_NATIVE_COORDINATION_API_KIT_PAGE_REVISION === "1";
assert.ok(
  process.env.SAFU_NATIVE_COORDINATION_API_KIT_PAGE_REVISION === undefined || pageRevisionProfile,
  "Only the named pagination-revision profile is supported",
);
assert.ok(
  [safeScopeProfile, rateLimitProfile, currentOwnerProfile, pageRevisionProfile].filter(Boolean)
    .length <= 1,
  "SDK profiles are mutually exclusive",
);
assert.ok(
  reportPath && isAbsolute(reportPath) && !resolve(reportPath).startsWith(`${process.cwd()}/`),
  "Supply a fresh absolute report outside the repository",
);
const sdkEntry = await realpath(fileURLToPath(import.meta.resolve("@safe-global/api-kit")));
const sdkPackageRoot = resolve(dirname(sdkEntry), "../..");
assert.equal(sdkEntry, join(sdkPackageRoot, "dist/esm/index.mjs"));
const manifest = JSON.parse(await readFile(join(sdkPackageRoot, "package.json"), "utf8"));
assert.equal(manifest.name, "@safe-global/api-kit");
assert.equal(manifest.version, "5.0.4");
const digest = (value) => createHash("sha256").update(value).digest("hex");
const sdkRequire = createRequire(pathToFileURL(sdkEntry));
const typesRoot = resolve(dirname(sdkRequire.resolve("@safe-global/types-kit")), "../..");
const pins = {
  sdkTransactionTypes: digest(await readFile(join(typesRoot, "dist/src/types.d.ts"))),
  version: manifest.version,
  sdkEntry: digest(await readFile(sdkEntry)),
  workspaceLock: digest(
    await readFile(fileURLToPath(new URL("../../../pnpm-lock.yaml", import.meta.url))),
  ),
};
assert.equal(
  pins.sdkEntry,
  "af5acfb92d1aece5b9417e8a3daad634e614eeb0f17813570cb4e08ff1a07535",
  "Exact pinned unmodified API Kit5.0.4 distribution",
);
const { default: SafeApiKit } = await import(pathToFileURL(sdkEntry).href);
assert.equal(typeof SafeApiKit, "function");
const directory = await mkdtemp(join(tmpdir(), "safu-native-sdk-"));
let database = new CoordinationSqlite(join(directory, "native.sqlite"));
const key = Buffer.alloc(32, 7).toString("base64url");
const scope = { chainId: 31337, safe: coordinationSafe };
const otherScope = { chainId: 31337, safe: "0x3333333333333333333333333333333333333333" };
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
  SAFU_NATIVE_COORDINATION_SCOPES_JSON: JSON.stringify(
    safeScopeProfile ? [scope, otherScope] : [scope],
  ),
  NATIVE_COORDINATION: { getByName },
};
let currentOwnerAddresses;
const currentOwnerInspections = [];
const safeInfoReads = [];
const maximumInjectedInfoReads = pageRevisionProfile
  ? 1
  : safeScopeProfile || rateLimitProfile || currentOwnerProfile
    ? 0
    : 4;
const injectedRequestLimit =
  safeScopeProfile || currentOwnerProfile
    ? 4
    : pageRevisionProfile
      ? 15
      : rateLimitProfile
        ? 32
        : 35;
function injectedSafeInfo() {
  return {
    address: scope.safe,
    nonce: "7",
    threshold: 2,
    owners: coordinationOwners.map(({ address }) => address),
    singleton: "0x2222222222222222222222222222222222222222",
    modules: [],
    fallbackHandler: "0x0000000000000000000000000000000000000000",
    guard: "0x0000000000000000000000000000000000000000",
    version: "1.5.0",
  };
}

const createController = () =>
  new NativeCoordinationController(database, bindings, {
    verifyExecution: async () => {
      throw new Error("Execution detail profile unavailable in this fixture.");
    },
    now: () => time.now,
    equal: timingSafeEqual,
    inspect: async (proposal) => {
      inspectionCount++;
      const inspected = coordinationInspection(proposal);
      if (!currentOwnerProfile) return inspected;
      const current = currentOwnerAddresses
        ? { ...inspected, owners: currentOwnerAddresses }
        : inspected;
      currentOwnerInspections.push(current);
      return current;
    },
    readSafeInfo: async (selected, actionSignal) => {
      actionSignal.throwIfAborted();
      assert.deepEqual(selected, scope);
      assert(safeInfoReads.length < maximumInjectedInfoReads, "Only declared injected info reads");
      const info = injectedSafeInfo();
      assert(Buffer.byteLength(JSON.stringify(info)) <= 16 * 1024);
      safeInfoReads.push({
        scope: selected,
        info,
        source: "Injected synthetic DTO, not fresh RPC/runtime evidence",
      });
      return { scope: selected, info };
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
let scopeRequestPlan = [];
let rateRequestPlan = [];
let ownerRequestPlan = [];
let pageRequestPlan = [];
async function transport(input, init) {
  signal.throwIfAborted();
  assert.ok(
    captures.length < injectedRequestLimit,
    "Explicit changed-contract profile request budget exceeded",
  );
  if (safeScopeProfile) assert.ok(captures.length < 4, "Configured-Safe profile has four requests");
  if (currentOwnerProfile)
    assert.ok(captures.length < 4, "Current-owner profile has four requests");
  if (pageRevisionProfile)
    assert.ok(captures.length < 15, "Pagination-revision profile has fifteen requests");
  const request = new Request(input, { ...init, signal });
  const url = new URL(request.url);
  assert.equal(url.origin, origin, "No external transport is permitted");
  if (safeScopeProfile) {
    const expectedRequest = scopeRequestPlan[captures.length];
    assert.ok(expectedRequest, "No request outside the configured-Safe sequence");
    assert.equal(request.method, expectedRequest.method);
    assert.equal(url.pathname, expectedRequest.path);
    assert.equal(url.search, "");
  }
  if (rateLimitProfile) {
    const expectedRequest = rateRequestPlan[captures.length];
    assert.ok(expectedRequest, "No request outside the rate-limit sequence");
    assert.equal(request.method, expectedRequest.method);
    assert.equal(url.pathname, expectedRequest.path);
    assert.equal(url.search, "");
  }
  if (currentOwnerProfile) {
    const expectedRequest = ownerRequestPlan[captures.length];
    assert.ok(expectedRequest, "No request outside the current-owner sequence");
    assert.equal(request.method, expectedRequest.method);
    assert.equal(url.pathname, expectedRequest.path);
    assert.equal(url.search, "");
  }
  if (pageRevisionProfile) {
    const expectedRequest = pageRequestPlan[captures.length];
    assert.ok(expectedRequest, "No request outside the pagination-revision sequence");
    assert.equal(request.method, expectedRequest.method);
    assert.equal(url.pathname, expectedRequest.path);
    assert.equal(url.search, expectedRequest.search);
  }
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
  if (rateLimitProfile || currentOwnerProfile || pageRevisionProfile) {
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.redirected, false);
  }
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

async function runConfiguredSafeScope(sdk) {
  const proposal = coordinationProposal();
  const first = await coordinationSubmission(proposal, 0);
  const second = await coordinationSubmission(proposal, 1);
  const otherOwnerBase = `${origin}/api/native/compat/v1/chains/${otherScope.chainId}/safes/${otherScope.safe}/api`;
  const otherSdk = new SafeApiKit({
    chainId: 31337n,
    txServiceUrl: otherOwnerBase,
    apiKey: key,
  });
  const detailPath = `${new URL(nativeBase).pathname}/${proposal.safeTxHash}`;
  const wrongConfirmationPath = `${new URL(otherOwnerBase).pathname}/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`;
  scopeRequestPlan = [
    {
      method: "POST",
      path: `${new URL(ownerBase).pathname}/v2/safes/${scope.safe}/multisig-transactions/`,
    },
    { method: "GET", path: detailPath },
    { method: "POST", path: wrongConfirmationPath },
    { method: "GET", path: detailPath },
  ];
  await sdk.proposeTransaction({
    safeAddress: proposal.safe,
    safeTransactionData: { ...proposal.transaction, nonce: Number(proposal.transaction.nonce) },
    safeTxHash: proposal.safeTxHash,
    senderAddress: first.confirmation.owner,
    senderSignature: first.confirmation.signature,
  });
  assert.equal(captures.length, 1);
  assert.equal(captures[0].status, 201);
  assert.deepEqual(
    captures[0].fields,
    [...Object.keys(proposal.transaction), "contractTransactionHash", "sender", "signature"].sort(),
  );
  const beforeResponse = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
  assert.equal(beforeResponse.status, 200);
  const beforeText = await beforeResponse.text();
  assert.ok(Buffer.byteLength(beforeText) <= NATIVE_COORDINATION_LIMITS.recordBytes);
  const before = nativeCoordinationRecordSchema.parse(JSON.parse(beforeText));
  assert.deepEqual(before.proposal, proposal);
  assert.deepEqual(
    before.confirmations.map(({ owner, signature }) => ({ owner, signature })),
    [first.confirmation],
  );
  assert.equal(inspectionCount, 1);
  const rateBefore = database.connection
    .prepare("SELECT count FROM native_http_rate WHERE id=1")
    .get();
  assert.equal(rateBefore?.count, 2);
  const beforeRefusal = {
    captures: captures.length,
    inspections: inspectionCount,
    bindings: bindingCount,
    statements: database.statements,
    returnedRows: database.returnedRows,
    commits: database.commits,
    rollbacks: database.rollbacks,
    alarm,
  };
  time.now += 1000;
  await assert.rejects(
    () => otherSdk.confirmTransaction(proposal.safeTxHash, second.confirmation.signature),
    (error) => {
      assert.equal(error.name, "HttpError");
      assert.equal(error.statusCode, 404);
      assert.deepEqual(error.data, {
        code: "native_proposal_missing",
        detail: "Native owner API request failed.",
      });
      assert.equal(error.message, error.data.detail);
      return true;
    },
  );
  assert.equal(captures.length, beforeRefusal.captures + 1, "No retry or hosted fallback after404");
  assert.equal(
    inspectionCount,
    beforeRefusal.inspections,
    "Missing scoped record is refused before inspection",
  );
  assert.equal(bindingCount, beforeRefusal.bindings + 1);
  assert.equal(
    alarm,
    beforeRefusal.alarm,
    "Wrong-Safe confirmation cannot renew the retained expiry alarm",
  );
  const afterRefusal = {
    inspections: inspectionCount,
    bindings: bindingCount,
    statements: database.statements,
    returnedRows: database.returnedRows,
    commits: database.commits,
    rollbacks: database.rollbacks,
    alarm,
  };
  const refused = captures[2];
  assert.ok(refused);
  assert.deepEqual(refused, {
    method: "POST",
    path: wrongConfirmationPath,
    queryKeys: [],
    query: {},
    bytes: Buffer.byteLength(JSON.stringify({ signature: second.confirmation.signature })),
    bodySha256: digest(JSON.stringify({ signature: second.confirmation.signature })),
    fields: ["signature"],
    authorizationPresent: true,
    status: 404,
  });
  const rateAfterRefusal = database.connection
    .prepare("SELECT count FROM native_http_rate WHERE id=1")
    .get();
  assert.equal(
    rateAfterRefusal?.count,
    3,
    "Authorized missing-record request retains its normal attempt charge",
  );
  const afterResponse = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
  assert.equal(afterResponse.status, 200);
  const afterText = await afterResponse.text();
  assert.equal(
    afterText,
    beforeText,
    "Original canonical record, owner bytes, observation and expiry stay exact",
  );
  assert.deepEqual(nativeCoordinationRecordSchema.parse(JSON.parse(afterText)), before);
  const retainedRows = database.connection
    .prepare("SELECT hash,record FROM native_coordination_proposals LIMIT 2")
    .all();
  assert.equal(retainedRows.length, 1, "Wrong configured Safe cannot gain a duplicate record");
  assert.equal(retainedRows[0]?.hash, proposal.safeTxHash);
  const retainedRow = retainedRows[0];
  assert.ok(retainedRow && typeof retainedRow.record === "string");
  assert.deepEqual(nativeCoordinationRecordSchema.parse(JSON.parse(retainedRow.record)), before);
  const finalRate = database.connection
    .prepare("SELECT count FROM native_http_rate WHERE id=1")
    .get();
  assert.equal(finalRate?.count, 4);
  assert.equal(captures.length, 4);
  assert.equal(inspectionCount, 1);
  assert.equal(alarm, beforeRefusal.alarm);
  assert.equal(captures.filter((entry) => entry.authorizationPresent).length, 4);
  signal.throwIfAborted();
  await writeFile(
    reportPath,
    `${JSON.stringify(
      {
        profile: "configured-safe-scope",
        scope:
          "Local unmodified API Kit5.0.4 serialization through actual app/controller/SQLite. Both Safe scopes are configured; the hash exists only under the original Safe. Injected transport only, not Worker, network, public profile, quorum or execution proof.",
        pins,
        scopes: [scope, otherScope],
        canonicalProposal: proposal,
        originalRecord: before,
        originalRecordSha256: digest(beforeText),
        wallMs: performance.now() - started,
        requests: captures,
        beforeRefusal,
        afterRefusal,
        assertions: {
          actualProductionTranslator: true,
          sdkHashOnlyConfirmationBoundToConfiguredSafe: true,
          sdkStructured404: true,
          exactSignatureOnlyBody: true,
          noInspectionForWrongSafe: true,
          noAutomaticRetryOrFallback: true,
          originalRecordSignaturesObservationAndExpiryUnchanged: true,
          noDuplicateRecordUnderOtherSafe: true,
          normalAttemptCharges: 4,
          inspections: 1,
          verificationSqlReads: 4,
          sqlCounterScope:
            "Controller sql.exec counters; four bounded direct SQLite postcondition reads are separate.",
          externalRequests: 0,
          authorizationHeaders: 4,
          credentialValuesRecorded: false,
          requestLimit: 4,
          historicalDefaultRequestLimit: 32,
          deadlineMs: 20000,
        },
      },
      null,
      2,
    )}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log(
    "API Kit5.0.4 configured-Safe scope profile passed:4 injected requests, zero network calls",
  );
}

async function runGatewayRateLimit(sdk) {
  const proposal = coordinationProposal();
  const submission = await coordinationSubmission(proposal, 0);
  const proposalPath = `${new URL(ownerBase).pathname}/v2/safes/${scope.safe}/multisig-transactions/`;
  const detailPath = `${new URL(nativeBase).pathname}/${proposal.safeTxHash}`;
  const confirmationPath = `${new URL(ownerBase).pathname}/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`;
  rateRequestPlan = [
    { method: "POST", path: proposalPath },
    ...Array.from({ length: 29 }, () => ({ method: "GET", path: detailPath })),
    { method: "POST", path: confirmationPath },
    { method: "POST", path: confirmationPath },
  ];
  assert.equal(rateRequestPlan.length, 32);
  await sdk.proposeTransaction({
    safeAddress: proposal.safe,
    safeTransactionData: { ...proposal.transaction, nonce: Number(proposal.transaction.nonce) },
    safeTxHash: proposal.safeTxHash,
    senderAddress: submission.confirmation.owner,
    senderSignature: submission.confirmation.signature,
  });
  assert.equal(captures.length, 1);
  assert.equal(captures[0].status, 201);
  assert.deepEqual(
    captures[0].fields,
    [...Object.keys(proposal.transaction), "contractTransactionHash", "sender", "signature"].sort(),
  );
  assert.equal(inspectionCount, 1);
  const detailResponse = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
  assert.equal(detailResponse.status, 200);
  const detailText = await detailResponse.text();
  assert.ok(Buffer.byteLength(detailText) <= NATIVE_COORDINATION_LIMITS.recordBytes);
  const originalRecord = nativeCoordinationRecordSchema.parse(JSON.parse(detailText));
  assert.deepEqual(originalRecord.proposal, proposal);
  assert.deepEqual(
    originalRecord.confirmations.map(({ owner, signature }) => ({ owner, signature })),
    [submission.confirmation],
  );
  await Array.from({ length: 28 }).reduce(async (previous) => {
    await previous;
    const response = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
    assert.equal(response.status, 200);
    assert.equal(
      await response.text(),
      detailText,
      "Ordinary reads cannot renew retained evidence",
    );
  }, Promise.resolve());
  assert.equal(captures.length, 30);
  assert.equal(bindingCount, 30);
  assert.equal(inspectionCount, 1);

  // Direct verification reads are declared separately from transport and the
  // controller's sql.exec counters; no ledger seeding or rate-limit bypass.
  let verificationSqlReads = 0;
  function retainedState() {
    const rate = database.connection
      .prepare("SELECT start,count FROM native_http_rate WHERE id=1")
      .get();
    verificationSqlReads++;
    assert.ok(rate && Number.isSafeInteger(rate.start) && Number.isSafeInteger(rate.count));
    const rows = database.connection
      .prepare("SELECT hash,record FROM native_coordination_proposals LIMIT 2")
      .all();
    verificationSqlReads++;
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row && typeof row.record === "string");
    assert.equal(row.hash, proposal.safeTxHash);
    assert.deepEqual(nativeCoordinationRecordSchema.parse(JSON.parse(row.record)), originalRecord);
    return {
      rate: { start: rate.start, count: rate.count },
      recordText: row.record,
      recordSha256: digest(row.record),
    };
  }
  function backendState() {
    return {
      bindings: bindingCount,
      inspections: inspectionCount,
      statements: database.statements,
      returnedRows: database.returnedRows,
      commits: database.commits,
      rollbacks: database.rollbacks,
      alarm,
    };
  }
  const beforeRetained = retainedState();
  assert.deepEqual(beforeRetained.rate, { start: time.now, count: 30 });
  const beforeRefusal = backendState();
  const confirmationBody = JSON.stringify({ signature: submission.confirmation.signature });
  await assert.rejects(
    () => sdk.confirmTransaction(proposal.safeTxHash, submission.confirmation.signature),
    (error) => {
      assert.equal(error.name, "HttpError");
      assert.equal(error.statusCode, 429);
      assert.deepEqual(error.data, {
        code: "rate_limited",
        detail: "Native owner API request failed.",
      });
      assert.equal(error.message, error.data.detail);
      return true;
    },
  );
  assert.equal(captures.length, 31, "SDK must not automatically retry or fall back after429");
  const afterRefusal = backendState();
  assert.deepEqual(
    afterRefusal,
    beforeRefusal,
    "Gateway429 refuses before binding or backend work",
  );
  const expectedConfirmation = {
    method: "POST",
    path: confirmationPath,
    queryKeys: [],
    query: {},
    bytes: Buffer.byteLength(confirmationBody),
    bodySha256: digest(confirmationBody),
    fields: ["signature"],
    authorizationPresent: true,
  };
  assert.deepEqual(captures[30], { ...expectedConfirmation, status: 429 });
  const refusedRetained = retainedState();
  assert.deepEqual(
    refusedRetained,
    beforeRetained,
    "Rate refusal preserves exact record and ledger",
  );

  // Advance the existing shared test clock only after the one refused request
  // settles. Both actual gateway and controller consume this same now function.
  time.now += 60_000;
  assert.deepEqual(
    await sdk.confirmTransaction(proposal.safeTxHash, submission.confirmation.signature),
    { signature: submission.confirmation.signature },
  );
  assert.equal(captures.length, 32, "Only the caller's explicit exact retry is admitted");
  assert.deepEqual(captures[31], { ...expectedConfirmation, status: 201 });
  const afterRetry = backendState();
  assert.equal(afterRetry.bindings, beforeRefusal.bindings + 1);
  assert.equal(afterRetry.inspections, beforeRefusal.inspections + 1);
  assert.equal(afterRetry.alarm, beforeRefusal.alarm);
  const retriedRetained = retainedState();
  assert.deepEqual(retriedRetained.rate, { start: time.now, count: 1 });
  assert.equal(retriedRetained.rate.start - beforeRetained.rate.start, 60_000);
  assert.equal(retriedRetained.recordText, beforeRetained.recordText);
  assert.equal(retriedRetained.recordSha256, beforeRetained.recordSha256);
  assert.equal(verificationSqlReads, 6);
  assert.equal(captures.filter((entry) => entry.authorizationPresent).length, 32);
  signal.throwIfAborted();
  await writeFile(
    reportPath,
    `${JSON.stringify(
      {
        profile: "gateway-rate-limit",
        scope:
          "Local unmodified API Kit5.0.4 gateway429 and explicit minute-boundary retry through actual app/controller/SQLite with injected transport. No network, Worker, public readiness, quorum or execution proof.",
        pins,
        canonicalProposal: proposal,
        originalRecord,
        originalRecordSha256: digest(detailText),
        wallMs: performance.now() - started,
        requests: captures,
        beforeRefusal,
        afterRefusal,
        afterRetry,
        beforeRetained,
        refusedRetained,
        retriedRetained,
        assertions: {
          actualProductionTranslator: true,
          sdkStructuredGateway429: true,
          gatewayRefusalBeforeBindingInspectionSqlAndAlarm: true,
          exactSignatureOnlyBody: true,
          noAutomaticRetryOrFallback: true,
          explicitExactRetryAfterMinuteBoundary: true,
          originalRecordSignaturesObservationAndExpiryUnchanged: true,
          initialAttemptCharges: 30,
          refusedAttemptCharges: 30,
          finalAttemptCharges: 1,
          controlledClockAdvanceMs: 60_000,
          inspections: inspectionCount,
          verificationSqlReads,
          sqlCounterScope:
            "Controller sql.exec counters; six bounded direct SQLite verification SELECTs are separate.",
          externalRequests: 0,
          authorizationHeaders: 32,
          credentialValuesRecorded: false,
          requestLimit: 32,
          deadlineMs: 20000,
        },
      },
      null,
      2,
    )}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log("API Kit5.0.4 gateway-rate profile passed:32 injected requests, zero network calls");
}

async function runCurrentOwner(sdk) {
  const proposal = coordinationProposal();
  const first = await coordinationSubmission(proposal, 0);
  const proposalPath = `${new URL(ownerBase).pathname}/v2/safes/${scope.safe}/multisig-transactions/`;
  const detailPath = `${new URL(nativeBase).pathname}/${proposal.safeTxHash}`;
  const confirmationPath = `${new URL(ownerBase).pathname}/v1/multisig-transactions/${proposal.safeTxHash}/confirmations/`;
  ownerRequestPlan = [
    { method: "POST", path: proposalPath },
    { method: "GET", path: detailPath },
    { method: "POST", path: confirmationPath },
    { method: "GET", path: detailPath },
  ];
  await sdk.proposeTransaction({
    safeAddress: proposal.safe,
    safeTransactionData: { ...proposal.transaction, nonce: Number(proposal.transaction.nonce) },
    safeTxHash: proposal.safeTxHash,
    senderAddress: first.confirmation.owner,
    senderSignature: first.confirmation.signature,
  });
  assert.equal(captures.length, 1);
  assert.equal(captures[0].status, 201);
  assert.deepEqual(
    captures[0].fields,
    [...Object.keys(proposal.transaction), "contractTransactionHash", "sender", "signature"].sort(),
  );
  const beforeResponse = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
  assert.equal(beforeResponse.status, 200);
  const beforeText = await beforeResponse.text();
  assert.ok(Buffer.byteLength(beforeText) <= NATIVE_COORDINATION_LIMITS.recordBytes);
  const originalRecord = nativeCoordinationRecordSchema.parse(JSON.parse(beforeText));
  assert.deepEqual(originalRecord.proposal, proposal);
  assert.deepEqual(
    originalRecord.confirmations.map(({ owner, signature }) => ({ owner, signature })),
    [first.confirmation],
  );
  assert.equal(inspectionCount, 1);
  assert.deepEqual(currentOwnerInspections, [coordinationInspection(proposal)]);

  // Direct postcondition SELECTs are separate from transport and sql.exec counters.
  let verificationSqlReads = 0;
  function retainedState() {
    const rate = database.connection
      .prepare("SELECT start,count FROM native_http_rate WHERE id=1")
      .get();
    verificationSqlReads++;
    assert.ok(rate && Number.isSafeInteger(rate.start) && Number.isSafeInteger(rate.count));
    const rows = database.connection
      .prepare("SELECT hash,record FROM native_coordination_proposals LIMIT 2")
      .all();
    verificationSqlReads++;
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.ok(row && typeof row.record === "string");
    assert.equal(row.hash, proposal.safeTxHash);
    assert.deepEqual(nativeCoordinationRecordSchema.parse(JSON.parse(row.record)), originalRecord);
    return { rate: { start: rate.start, count: rate.count }, recordText: row.record };
  }
  const beforeRetained = retainedState();
  assert.deepEqual(beforeRetained.rate, { start: time.now, count: 2 });
  assert.ok(typeof alarm === "number" && alarm > time.now, "Retained record has a cleanup alarm");
  const beforeRefusal = { inspections: inspectionCount, bindings: bindingCount, alarm };
  // Only trusted synthetic inspection changes. No client-supplied owners or quorum.
  currentOwnerAddresses = coordinationOwners
    .map(({ address }) => address)
    .filter((address) => address !== first.confirmation.owner);
  const expectedInspection = { ...coordinationInspection(proposal), owners: currentOwnerAddresses };
  assert.equal(currentOwnerAddresses.includes(first.confirmation.owner), false);
  assert.equal(new Set(currentOwnerAddresses).size, currentOwnerAddresses.length);
  assert.equal(expectedInspection.threshold, 2);
  assert.ok(currentOwnerAddresses.length >= expectedInspection.threshold);
  time.now += 1000;
  await assert.rejects(
    () => sdk.confirmTransaction(proposal.safeTxHash, first.confirmation.signature),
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
  assert.equal(captures.length, 3, "Owner refusal must not retry or fall back");
  assert.equal(inspectionCount, beforeRefusal.inspections + 1, "Exact retry needs fresh owners");
  assert.equal(bindingCount, beforeRefusal.bindings + 1);
  assert.equal(alarm, beforeRefusal.alarm, "Refusal cannot renew the retained expiry alarm");
  assert.deepEqual(currentOwnerInspections, [coordinationInspection(proposal), expectedInspection]);
  const confirmationBody = JSON.stringify({ signature: first.confirmation.signature });
  assert.deepEqual(captures[2], {
    method: "POST",
    path: confirmationPath,
    queryKeys: [],
    query: {},
    bytes: Buffer.byteLength(confirmationBody),
    bodySha256: digest(confirmationBody),
    fields: ["signature"],
    authorizationPresent: true,
    status: 422,
  });
  const refusedRetained = retainedState();
  assert.deepEqual(refusedRetained.rate, { start: beforeRetained.rate.start, count: 3 });
  assert.equal(refusedRetained.recordText, beforeRetained.recordText);
  const afterResponse = await nativeCall(`${nativeBase}/${proposal.safeTxHash}`);
  assert.equal(afterResponse.status, 200);
  assert.equal(
    await afterResponse.text(),
    beforeText,
    "Canonical record and all evidence remain exact",
  );
  const finalRetained = retainedState();
  assert.deepEqual(finalRetained.rate, { start: beforeRetained.rate.start, count: 4 });
  assert.equal(finalRetained.recordText, beforeRetained.recordText);
  assert.equal(verificationSqlReads, 6);
  assert.equal(captures.length, 4);
  assert.equal(inspectionCount, 2);
  assert.equal(alarm, beforeRefusal.alarm);
  assert.equal(captures.filter((entry) => entry.authorizationPresent).length, 4);
  signal.throwIfAborted();
  await writeFile(
    reportPath,
    `${JSON.stringify(
      {
        profile: "current-owner-refusal",
        scope:
          "Local unmodified API Kit5.0.4 exact retained-signature retry after a trusted synthetic owner-set change through actual app/controller/SQLite. Injected transport only, not a real owner transition, Worker, network, activation, quorum or execution proof.",
        pins,
        originalRecord,
        originalRecordSha256: digest(beforeText),
        trustedInspections: currentOwnerInspections,
        wallMs: performance.now() - started,
        requests: captures,
        beforeRefusal,
        beforeRetained,
        refusedRetained,
        finalRetained,
        assertions: {
          actualProductionTranslator: true,
          sdkStructured422: true,
          exactRetainedSignatureOnlyBody: true,
          freshInspectionExcludesFormerOwner: true,
          remainingOwnerSetSupportsThreshold: true,
          noAutomaticRetryOrFallback: true,
          originalRecordSignaturesObservationAndExpiryUnchanged: true,
          expiryAlarmUnchanged: true,
          normalAttemptCharges: 4,
          inspections: 2,
          verificationSqlReads,
          sqlCounterScope:
            "Controller sql.exec counters; six bounded direct SQLite postcondition SELECTs are separate. Authorized refusal retains its normal attempt charge.",
          externalRequests: 0,
          authorizationHeaders: 4,
          credentialValuesRecorded: false,
          requestLimit: 4,
          historicalDefaultRequestLimit: 32,
          deadlineMs: 20000,
        },
      },
      null,
      2,
    )}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log("API Kit5.0.4 current-owner profile passed:4 injected requests, zero network calls");
}

async function runDefaultSdk(sdk) {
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
  async function readConfirmations() {
    const directRecord = expected.find(
      (record) => record.proposal.safeTxHash === direct.proposal.safeTxHash,
    );
    assert(directRecord);
    assert.deepEqual(await sdk.getTransactionConfirmations(direct.proposal.safeTxHash), {
      count: directRecord.confirmations.length,
      results: directRecord.confirmations.map(({ owner, signature, confirmedAt }) => ({
        owner,
        signature,
        submissionDate: new Date(confirmedAt).toISOString(),
        signatureType: ["1f", "20"].includes(signature.slice(-2)) ? "ETH_SIGN" : "EOA",
      })),
    });
  }
  const beforeUnsupported = inspectionCount;
  const ownerPath = new URL(ownerBase).pathname;
  const infoRequest = {
    method: "GET",
    path: `${ownerPath}/v1/safes/${scope.safe}/`,
    query: {},
    status: 200,
  };
  const pendingRequest = {
    method: "GET",
    path: `${ownerPath}/v2/safes/${scope.safe}/multisig-transactions/`,
    query: { executed: "false", nonce__gte: "7" },
    status: 501,
  };
  async function readInfo() {
    assert.deepEqual(await sdk.getSafeInfo(coordinationSafe), injectedSafeInfo());
  }
  const metadataCases = [
    { action: readInfo, success: true, requests: [infoRequest] },
    {
      action: () => sdk.getTransaction(direct.proposal.safeTxHash),
      requests: [
        {
          method: "GET",
          path: `${ownerPath}/v2/multisig-transactions/${direct.proposal.safeTxHash}/`,
          query: {},
          status: 501,
        },
      ],
    },
    {
      action: readConfirmations,
      success: true,
      requests: [
        {
          method: "GET",
          path: `${ownerPath}/v1/multisig-transactions/${direct.proposal.safeTxHash}/confirmations/`,
          query: {},
          status: 200,
        },
      ],
    },
    {
      action: () => sdk.getPendingTransactions(coordinationSafe),
      requests: [infoRequest, pendingRequest],
    },
    {
      action: () => sdk.getPendingTransactions(coordinationSafe, { currentNonce: 0 }),
      requests: [infoRequest, pendingRequest],
    },
    {
      action: () => sdk.getPendingTransactions(coordinationSafe, { currentNonce: 7 }),
      requests: [pendingRequest],
    },
    { action: () => sdk.getNextNonce(coordinationSafe), requests: [infoRequest, pendingRequest] },
  ];
  await metadataCases.reduce(async (previous, item) => {
    await previous;
    const first = captures.length;
    if (item.success) await item.action();
    else
      await assert.rejects(item.action, (error) => {
        assert.equal(error.name, "HttpError");
        assert.equal(error.statusCode, 501);
        assert.equal(error.data.code, "native_compat_unsupported");
        assert.equal(error.message, error.data.detail);
        return true;
      });
    assert.deepEqual(
      captures
        .slice(first)
        .map(({ method, path, query, status }) => ({ method, path, query, status })),
      item.requests,
      "Actual installed SDK metadata dependencies, no retry/fallback or fabricated pending page",
    );
  }, Promise.resolve());
  assert.equal(safeInfoReads.length, 4);
  assert.equal(
    inspectionCount,
    beforeUnsupported,
    "Info uses its declared callback; unsupported reads never inspect or manufacture queue/nonce",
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
  assert.equal(captures.length, 30);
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
  assert.equal(captures.length, 34);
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
  assert.equal(captures.length, 35, "Missing-key SDK read must not retry or fall back");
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
  assert.equal(captures.filter((entry) => entry.authorizationPresent).length, 34);
  assert.equal(captures.filter((entry) => !entry.authorizationPresent).length, 1);
  // One declared direct verification SELECT; transport count is not an admission count.
  const nativeRate = database.connection
    .prepare("SELECT start,count FROM native_http_rate WHERE id=1")
    .get();
  assert(nativeRate);
  assert.equal(nativeRate.count, 23);
  assert.equal(bindingCount, 23);
  const beforeAdmission = captures.filter(
    (entry) =>
      [401, 404, 501].includes(entry.status) ||
      (entry.status === 400 && entry.query.executed === "true"),
  );
  assert.equal(beforeAdmission.length, 12);
  assert.deepEqual(
    Object.fromEntries(
      [401, 404, 501, 400].map((status) => [
        status,
        beforeAdmission.filter((entry) => entry.status === status).length,
      ]),
    ),
    { 401: 1, 404: 4, 501: 6, 400: 1 },
  );
  assert.equal(captures.length - beforeAdmission.length, 23);
  signal.throwIfAborted();
  const report = {
    scope:
      "Local real API Kit5.0.4 serialization through actual app/controller/SQLite with injected transport. No network, Worker, external HTTP or STS replacement proof.",
    pins,
    wallMs: performance.now() - started,
    requests: captures,
    assertions: {
      operations: [0, 1],
      exactTenFieldsAndHashes: true,
      declaredSdkNumericNonce: true,
      actualProductionTranslator: true,
      explicitInfoAndUnsupportedPendingDetailNextNonce: true,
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
      requestLimit: 35,
      historicalDefaultRequestLimit: 32,
      addedInfoPendingDependencies: 3,
      injectedSafeInfoReads: safeInfoReads,
      injectedRPC: 0,
      admissionReconciliation: {
        actualForwardedNamespaceCalls: bindingCount,
        actualDurableAttemptCount: nativeRate.count,
        frontAdmittedReads: bindingCount,
        beforeAdmissionRefusals: beforeAdmission.length,
        productionFrontRateLimit: 30,
        productionNativeSingletonRateLimit: 30,
        productionFrontPermits: 8,
        productionNativePermits: 2,
        scope:
          "One configured Safe; singleton native rate id1 shared across scopes. Serial awaited calls do not prove8/2 saturation. One directSQLite verification SELECT separate from controller counters; no quota or clock bypass.",
      },
      deadlineMs: 20000,
    },
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  console.log(
    `API Kit5.0.4 native coordination fixture passed: ${captures.length} injected requests, zero network calls`,
  );
}

async function runPageRevision(sdk) {
  const proposals = [coordinationProposal({ nonce: "7" }), coordinationProposal({ nonce: "8" })];
  const first = await coordinationSubmission(proposals[0], 0);
  const retained = await coordinationSubmission(proposals[1], 0);
  const appended = await coordinationSubmission(proposals[1], 1);
  const ownerPath = new URL(ownerBase).pathname;
  const listPath = new URL(nativeBase).pathname;
  const submitPath = `${ownerPath}/v2/safes/${scope.safe}/multisig-transactions/`;
  const confirmPath = `${ownerPath}/v1/multisig-transactions/${proposals[1].safeTxHash}/confirmations/`;
  const detailPath = `${listPath}/${proposals[1].safeTxHash}`;
  pageRequestPlan = [
    { method: "GET", path: `${ownerPath}/v1/safes/${scope.safe}/`, search: "" },
    { method: "POST", path: submitPath, search: "" },
    { method: "POST", path: submitPath, search: "" },
    { method: "GET", path: detailPath, search: "" },
    { method: "GET", path: listPath, search: "?limit=1" },
    { method: "POST", path: confirmPath, search: "" },
    { method: "GET", path: listPath, search: null },
    { method: "POST", path: confirmPath, search: "" },
    { method: "GET", path: listPath, search: null },
    { method: "GET", path: listPath, search: "?limit=1" },
    { method: "GET", path: listPath, search: null },
    { method: "GET", path: detailPath, search: "" },
    {
      method: "GET",
      path: `${ownerPath}/v2/multisig-transactions/${proposals[1].safeTxHash}/`,
      search: "",
    },
    {
      method: "GET",
      path: submitPath,
      search: "?executed=false&nonce__gte=7&limit=1&offset=1",
    },
    { method: "GET", path: confirmPath, search: "" },
  ];
  const controllerState = () => ({
    bindings: bindingCount,
    inspections: inspectionCount,
    statements: database.statements,
    returnedRows: database.returnedRows,
    commits: database.commits,
    rollbacks: database.rollbacks,
    alarm,
  });
  async function unsupported(action) {
    const before = controllerState();
    const requests = captures.length;
    await assert.rejects(action, (error) => {
      assert.equal(error.name, "HttpError");
      assert.equal(error.statusCode, 501);
      assert.equal(error.data.code, "native_compat_unsupported");
      assert.equal(error.message, error.data.detail);
      return true;
    });
    assert.equal(captures.length, requests + 1, "Unsupported SDK read must not retry or fall back");
    assert.deepEqual(
      controllerState(),
      before,
      "Unsupported SDK read never reaches storage/inspection",
    );
  }
  async function detail() {
    const response = await nativeCall(`${origin}${detailPath}`);
    assert.equal(response.status, 200);
    return nativeCoordinationRecordSchema.parse(await response.json());
  }
  async function page(search) {
    const response = await nativeCall(`${nativeBase}${search}`);
    assert.equal(response.status, 200);
    const result = nativeCoordinationListSchema.parse(await response.json());
    assert.equal(result.coverage, "retained-native-records");
    assert.deepEqual(result.scope, scope);
    assert.equal(result.count, 2);
    assert.equal(result.results.length, 1);
    assert.ok(
      result.results.every(
        (entry) => !Object.hasOwn(entry, "proposal") && !Object.hasOwn(entry, "data"),
      ),
    );
    return result;
  }
  async function confirm(signature) {
    const requests = captures.length;
    assert.deepEqual(await sdk.confirmTransaction(proposals[1].safeTxHash, signature), {
      signature,
    });
    assert.equal(
      captures.length,
      requests + 1,
      "Confirmation must remain one explicit SDK attempt",
    );
    const captured = captures.at(-1);
    assert.equal(captured.status, 201);
    assert.deepEqual(captured.fields, ["signature"]);
    assert.equal(captured.bodySha256, digest(JSON.stringify({ signature })));
  }
  const infoBefore = captures.length;
  assert.deepEqual(await sdk.getSafeInfo(coordinationSafe), injectedSafeInfo());
  assert.equal(captures.length, infoBefore + 1);
  assert.equal(captures.at(-1).status, 200);
  assert.equal(safeInfoReads.length, 1);
  assert.equal(inspectionCount, 0);
  await [first, retained].reduce(async (previous, submission) => {
    await previous;
    const transaction = {
      ...submission.proposal.transaction,
      nonce: Number(submission.proposal.transaction.nonce),
    };
    const requests = captures.length;
    const proposed = await sdk.proposeTransaction({
      safeAddress: submission.proposal.safe,
      safeTransactionData: transaction,
      safeTxHash: submission.proposal.safeTxHash,
      senderAddress: submission.confirmation.owner,
      senderSignature: submission.confirmation.signature,
    });
    assert.equal(proposed, undefined);
    assert.equal(captures.length, requests + 1);
    assert.equal(captures.at(-1).status, 201);
    assert.equal(
      captures.at(-1).bodySha256,
      digest(
        JSON.stringify({
          ...transaction,
          contractTransactionHash: submission.proposal.safeTxHash,
          sender: submission.confirmation.owner,
          signature: submission.confirmation.signature,
        }),
      ),
    );
  }, Promise.resolve());
  const originalRecord = await detail();
  assert.deepEqual(originalRecord.proposal, proposals[1]);
  assert.equal(originalRecord.confirmations.length, 1);
  assert.equal(originalRecord.confirmations[0].owner, retained.confirmation.owner);
  assert.equal(originalRecord.confirmations[0].signature, retained.confirmation.signature);
  const originalAlarm = alarm;
  const originalPage = await page("?limit=1");
  assert.equal(originalPage.revision, 2);
  assert.deepEqual(
    originalPage.results.map((entry) => entry.safeTxHash),
    [proposals[1].safeTxHash],
  );
  assert.equal(originalPage.results[0].confirmations, 1);
  assert.ok(originalPage.next);
  const oldContinuation = `?limit=1&cursor=${encodeURIComponent(JSON.stringify(originalPage.next))}`;
  pageRequestPlan[6].search = oldContinuation;
  pageRequestPlan[8].search = oldContinuation;
  time.now += 1000;
  await confirm(retained.confirmation.signature);
  const afterRetry = await page(oldContinuation);
  assert.equal(afterRetry.revision, originalPage.revision);
  assert.equal(afterRetry.next, null);
  assert.deepEqual(
    afterRetry.results.map((entry) => entry.safeTxHash),
    [proposals[0].safeTxHash],
  );
  time.now += 1000;
  await confirm(appended.confirmation.signature);
  const stale = await nativeCall(`${nativeBase}${oldContinuation}`);
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), {
    error: { code: "native_cursor_stale", message: "Native coordination request failed." },
  });
  const refreshed = await page("?limit=1");
  assert.equal(refreshed.revision, originalPage.revision + 1);
  assert.deepEqual(
    refreshed.results.map((entry) => entry.safeTxHash),
    [proposals[1].safeTxHash],
  );
  assert.equal(refreshed.results[0].confirmations, 2);
  assert.ok(refreshed.next);
  const freshContinuation = `?limit=1&cursor=${encodeURIComponent(JSON.stringify(refreshed.next))}`;
  pageRequestPlan[10].search = freshContinuation;
  const finalPage = await page(freshContinuation);
  assert.equal(finalPage.revision, refreshed.revision);
  assert.equal(finalPage.next, null);
  const hashes = [...refreshed.results, ...finalPage.results].map((entry) => entry.safeTxHash);
  assert.equal(new Set(hashes).size, 2);
  assert.deepEqual(hashes, [proposals[1].safeTxHash, proposals[0].safeTxHash]);
  const finalRecord = await detail();
  assert.deepEqual(finalRecord.proposal, originalRecord.proposal);
  assert.equal(finalRecord.createdAt, originalRecord.createdAt);
  assert.equal(finalRecord.expiresAt, originalRecord.expiresAt);
  assert.equal(finalRecord.confirmations.length, 2);
  assert.deepEqual(
    finalRecord.confirmations.find((entry) => entry.owner === retained.confirmation.owner),
    originalRecord.confirmations[0],
  );
  assert.deepEqual(
    finalRecord.confirmations
      .map(({ owner, signature }) => ({ owner, signature }))
      .sort((left, right) => left.owner.localeCompare(right.owner)),
    [retained.confirmation, appended.confirmation].sort((left, right) =>
      left.owner.localeCompare(right.owner),
    ),
  );
  assert.equal(alarm, originalAlarm);
  await unsupported(() => sdk.getTransaction(proposals[1].safeTxHash));
  await unsupported(() =>
    sdk.getPendingTransactions(coordinationSafe, { currentNonce: 7, limit: 1, offset: 1 }),
  );
  const beforeHistory = inspectionCount;
  const physicalHistory = database.connection
    .prepare("SELECT * FROM native_coordination_proposals")
    .all();
  assert.deepEqual(await sdk.getTransactionConfirmations(proposals[1].safeTxHash), {
    count: finalRecord.confirmations.length,
    results: finalRecord.confirmations.map(({ owner, signature, confirmedAt }) => ({
      owner,
      signature,
      submissionDate: new Date(confirmedAt).toISOString(),
      signatureType: "EOA",
    })),
  });
  assert.equal(inspectionCount, beforeHistory);
  assert.deepEqual(
    database.connection.prepare("SELECT * FROM native_coordination_proposals").all(),
    physicalHistory,
  );
  assert.equal(captures.length, 15);
  assert.deepEqual(
    captures.map((entry) => entry.status),
    [200, 201, 201, 200, 200, 201, 200, 201, 409, 200, 200, 200, 501, 501, 200],
  );
  assert.equal(inspectionCount, 4);
  assert.equal(alarm, originalAlarm);
  signal.throwIfAborted();
  const report = {
    profile: "pagination-revision",
    scope:
      "Actual API Kit5.0.4 SDK writes plus native retained-only pagination through injected app/controller/SQLite. No network, Worker, complete STS reads or activation proof.",
    pins,
    safeInfoReads,
    safeInfoScope: "Injected synthetic callback only; no fresh chain/runtime qualification",
    wallMs: performance.now() - started,
    requests: captures,
    originalRecord,
    finalRecord,
    pages: { originalPage, afterRetry, refreshed, finalPage },
    assertions: {
      exactMethodOriginChainSafeHashQueryBodyAndBearer: true,
      exactRetryKeepsCursorValid: true,
      newSignatureInvalidatesCursorWithoutChangingRecordCount: true,
      staleNativeCursor409: true,
      explicitFreshTraversalTwoHashesOnce: true,
      retainedMetadataOnly: true,
      proposalFirstEvidenceAndExpiryPreserved: true,
      unsupportedSdkReadsRemainStructured501: true,
      retainedConfirmationsReadWithoutInspection: true,
      unsupportedBeforeBindingInspectionSqlAndAlarm: true,
      noAutomaticRetryOrFallback: true,
      inspections: 4,
      verificationSqlReads: 0,
      syntheticClockAdvancesMs: [1000, 1000],
      rateWindowNotReset: true,
      durableRateCountNotSeparatelyMeasured: true,
      authorizationHeaders: captures.filter((entry) => entry.authorizationPresent).length,
      credentialValuesRecorded: false,
      externalRequests: 0,
      requestLimit: 15,
      historicalDefaultRequestLimit: 32,
      deadlineMs: 20000,
    },
  };
  assert.equal(report.assertions.authorizationHeaders, 15);
  const bytes = `${JSON.stringify(report, null, 2)}\n`;
  assert.ok(Buffer.byteLength(bytes) <= 65536, "Pagination profile report exceeds64KiB");
  await writeFile(reportPath, bytes, { flag: "wx", mode: 0o600 });
  console.log(
    "API Kit5.0.4 pagination-revision profile passed:15 injected requests, zero network calls",
  );
}

try {
  // API Kit's own documented browser transport branch; no socket/server/fetch fallback.
  Object.defineProperty(globalThis, "window", { configurable: true, value: { fetch: transport } });
  const sdk = new SafeApiKit({ chainId: 31337n, txServiceUrl: ownerBase, apiKey: key });
  if (safeScopeProfile) await runConfiguredSafeScope(sdk);
  else if (rateLimitProfile) await runGatewayRateLimit(sdk);
  else if (currentOwnerProfile) await runCurrentOwner(sdk);
  else if (pageRevisionProfile) await runPageRevision(sdk);
  else await runDefaultSdk(sdk);
} finally {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
  database.close();
  await rm(directory, { recursive: true, force: true });
}
