import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { chromium, type BrowserContext, type Page, type Request } from "playwright";
import {
  createPublicClient,
  createWalletClient,
  getAddress,
  http,
  keccak256,
  serializeTypedData,
  zeroAddress,
  type Address,
  type Hex,
  type TypedData,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { z } from "zod";
import {
  createProposal,
  encodeExecuteTransaction,
  encodeProposalPublication,
  safeAbi,
  safeTypedData,
  assertSafeExecutionReceipt,
  validateAndPackSignatures,
  ownerSignatureSchema,
  type OwnerSignature,
  type SafeProposal,
} from "@safu/core";
import { encodeEoaSignaturePublication } from "@safu/core/approval-publication";
import { publisherDeploymentSchema } from "@safu/core/publication-coordination";
import {
  publicationJobHandleSchema,
  publicationJobResponseSchema,
} from "@safu/core/publication-jobs";
import { revealExactTransactionFields } from "../apps/app/test/account-ui-fixture.js";

interface SmokeContext {
  origin: string;
  rpcUrl: string;
  directory: string;
  deployment: unknown;
  safe: Address;
  receipts: { label: string; hash: Hex; gasUsed: string }[];
  restart(): Promise<void>;
}
const digest = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((v): Hex => `0x${v.slice(2).toLowerCase()}`);
const hex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/)
  .transform((v): Hex => `0x${v.slice(2)}`);
const quantity = z
  .string()
  .max(66)
  .regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/)
  .transform((v) => BigInt(v));
const selection = z.object({ transactionHash: digest, logIndex: z.number().int().nonnegative() });
const packet = z.object({
  proposal: z.unknown(),
  references: z.object({ proposal: selection, approvals: z.array(selection) }),
  evidence: z.object({ kind: z.enum(["proposal", "proposal-and-approvals"]), value: z.unknown() }),
});
const receiptResult = z.object({
  status: z.enum(["included", "included-not-confirmed"]),
  reference: selection,
  proposalHash: digest,
});
const transactionInput = z.strictObject({
  from: z.string(),
  to: z.string(),
  data: hex,
  value: quantity,
  gas: quantity,
  chainId: quantity,
  gasPrice: quantity.optional(),
  type: z.literal("0x0").optional(),
});

const rendererReceiptSchema = z.strictObject({
  transactionHash: digest,
  startedAtMs: z.number(),
  hasSignal: z.boolean(),
  signalAborted: z.boolean(),
  abortedAtMs: z.number().optional(),
  responseStatus: z.number().optional(),
  responseAtMs: z.number().optional(),
  rejectedAtMs: z.number().optional(),
});

/** Actual owned Anvil/Worker/R2/SQLite/browser proof. No source, API or RPC responses are mocked. */
export async function runLocalCoordinationSmoke(input: SmokeContext) {
  const started = Date.now();
  const origin = new URL(input.origin).origin;
  for (const url of [new URL(origin), new URL(input.rpcUrl)]) {
    assert.equal(url.protocol, "http:");
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.pathname, "/");
    assert.equal(url.username + url.password + url.search + url.hash, "");
  }
  const deployment = publisherDeploymentSchema.parse(input.deployment);
  assert.equal(deployment.chainId, 31337);
  // Public Anvil development accounts only. No key or RPC is loaded from environment.
  const accounts = Array.from({ length: 6 }, (_, addressIndex) =>
    mnemonicToAccount("test test test test test test test test test test test junk", {
      addressIndex,
    }),
  );
  function accountAt(index: number) {
    const value = accounts[index];
    assert.ok(value);
    return value;
  }
  const payer = accountAt(0),
    firstOwner = accountAt(1),
    secondOwner = accountAt(2),
    recipient = accountAt(5);
  const client = createPublicClient({
    chain: foundry,
    cacheTime: 0,
    transport: http(input.rpcUrl, { retryCount: 0, timeout: 5000 }),
  });
  assert.equal(await client.getChainId(), 31337);
  assert.match(await client.request({ method: "web3_clientVersion" }), /anvil/i);
  const proposal = createProposal({
    chainId: 31337,
    safe: input.safe,
    transaction: {
      to: recipient.address,
      value: "1234567890000",
      data: "0x",
      operation: 0,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: "0",
    },
  });
  const reportPath =
    process.env.SAFU_COORDINATION_REPORT ?? join(input.directory, "coordination-report.json");
  assert.ok(isAbsolute(reportPath), "Report path must be absolute");
  const workspaceRelative = relative(resolve("."), resolve(reportPath));
  assert.ok(
    workspaceRelative.startsWith(`..${sep}`) || isAbsolute(workspaceRelative),
    "Report must stay outside the repository",
  );
  const signatures = new Map<Address, OwnerSignature>();
  const sent: {
    kind: "proposal" | "approval" | "execution";
    payer: Address;
    hash: Hex;
    data: Hex;
    at: number;
  }[] = [];
  const api: { cohort: string; method: string; path: string; status?: number }[] = [];
  const methods: { cohort: string; method: string }[] = [];
  const spamCase: {
    proposal?: SafeProposal;
    proposalPublication?: Hex;
    nonOwnerApprovals: { owner: Address; hash: Hex }[];
    reviewed?: boolean;
    warning?: string;
  } = { nonOwnerApprovals: [] };
  const acceptedBeforeReceipt: string[] = [];
  let heldReceipt: { hash: Hex; elapsedMs: number } | undefined;
  const receiptRequests: Hex[] = [];
  const failedReceiptRequests: {
    cohort: string;
    transactionHash?: Hex;
    atMs: number;
    error: string;
    timing: ReturnType<Request["timing"]>;
    response?: { status: number; atMs: number };
    contextClosingAtMs?: number;
    verificationObservedAtMs?: number;
    snapshot?: {
      inspectedAtMs: number;
      journal: string | null;
      verifiedHashes: string[];
      fetchObservations: unknown;
    };
    snapshotFailure?: string;
  }[] = [];
  const routeFailures: {
    cohort: string;
    url: string;
    atMs: number;
    error: string;
    receiptObservations?: unknown;
    publicationObservations?: unknown;
    pageErrors: string[];
    abortError?: string;
  }[] = [];
  const receiptResponses = new Map<Request, { status: number; atMs: number }>();
  const contextClosing = new Map<string, number>();
  const verifiedPublications = new Map<Hex, { cohort: string; atMs: number }>();
  const cohorts = new WeakMap<Page, string>();
  const rendererReceipts = new Map<string, z.infer<typeof rendererReceiptSchema>[]>();
  let rendererValidatedArtifacts: typeof failedReceiptRequests = [];
  const responseAudits: Promise<void>[] = [];
  const expectedContention: {
    cohort: string;
    path: string;
    status: number;
    code: string;
    source?: "cdp" | "renderer";
    rendererId?: number;
  }[] = [];
  const bodyAuditDiagnostics: {
    cohort: string;
    url: string;
    method: string;
    status: number;
    requestStartedAtMs: number;
    cdpBodyError: string;
    rendererWitness?: unknown;
    rendererError?: string;
  }[] = [];
  const errors: string[] = [],
    external: string[] = [],
    unexpectedResponses: string[] = [];
  const checkpoints: { name: string; elapsedMs: number }[] = [];
  const checkpoint = (name: string) => checkpoints.push({ name, elapsedMs: Date.now() - started });
  const browser = await chromium.launch({ headless: true });
  async function request(
    path: string,
    body?: unknown,
    expectedStatus = 200,
    sourceRetries = 4,
    deadline = Date.now() + 30_000,
  ): Promise<unknown> {
    assert.ok(path.startsWith("/api/publications/"));
    assert.ok(Date.now() < deadline, "The local publication API operation exceeded 30 seconds");
    const response = await fetch(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "CF-Connecting-IP": "198.51.100.210" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    });
    const text = await response.text();
    api.push({
      cohort: "node",
      method: body === undefined ? "GET" : "POST",
      path: new URL(origin + path).pathname,
      status: response.status,
    });
    const value: unknown = JSON.parse(text);
    const refused = z.object({ error: z.object({ code: z.string() }) }).safeParse(value);
    const pathname = new URL(origin + path).pathname;
    const eligible =
      (pathname === "/api/publications/retain" && body !== undefined) ||
      (pathname === "/api/publications/jobs" && body !== undefined) ||
      (/^\/api\/publications\/jobs\/[0-9a-f-]{36}$/i.test(pathname) && body === undefined);
    const transient =
      refused.success &&
      ((response.status === 429 &&
        ["source_unavailable", "rate_limited"].includes(refused.data.error.code)) ||
        (response.status === 409 && ["interrupted", "busy"].includes(refused.data.error.code)));
    if (eligible && transient && sourceRetries > 0) {
      expectedContention.push({
        cohort: "node",
        path: pathname,
        status: response.status,
        code: refused.data.error.code,
      });
      // Respect the DO source window for finite job reads/starts and explicit
      // idempotent retention. Wallet sends and unrelated failures never retry.
      assert.ok(Date.now() + 1100 < deadline, "No time remains for the bounded publication retry");
      await delay(1100);
      return request(path, body, expectedStatus, sourceRetries - 1, deadline);
    }
    assert.equal(
      response.status,
      expectedStatus,
      `${path}: ${response.status} ${text.slice(0, 1000)}`,
    );
    return value;
  }
  async function freshPage(index: number, cohort: string) {
    const account = accounts[index];
    assert.ok(account);
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    await page.setExtraHTTPHeaders({ "CF-Connecting-IP": cohort });
    page.on("pageerror", (error) => errors.push(error.message));
    cohorts.set(page, cohort);
    page.on("requestfailed", (networkRequest) => {
      if (new URL(networkRequest.url()).pathname !== "/api/publications/receipt") return;
      const body = z.object({ transactionHash: digest }).safeParse(networkRequest.postDataJSON());
      const transactionHash = body.success ? body.data.transactionHash : undefined;
      const closingAtMs = contextClosing.get(cohort);
      const verifiedAtMs = transactionHash
        ? verifiedPublications.get(transactionHash)?.atMs
        : undefined;
      const response = receiptResponses.get(networkRequest);
      const failure: (typeof failedReceiptRequests)[number] = {
        cohort,
        ...(transactionHash ? { transactionHash } : {}),
        atMs: Date.now() - started,
        error: networkRequest.failure()?.errorText ?? "Receipt request failed",
        timing: networkRequest.timing(),
        ...(response ? { response } : {}),
        ...(closingAtMs === undefined ? {} : { contextClosingAtMs: closingAtMs }),
        ...(verifiedAtMs === undefined ? {} : { verificationObservedAtMs: verifiedAtMs }),
      };
      failedReceiptRequests.push(failure);
      responseAudits.push(
        (async () => {
          try {
            const snapshot = await page.evaluate(() => {
              const fetchObservations: unknown = Reflect.get(
                globalThis,
                "__safuReceiptFetchObservations",
              );
              return {
                journal: sessionStorage.getItem("safu.publication-submission.v1"),
                verifiedHashes: Array.from(
                  document.querySelectorAll('[data-testid="verified-publication"] code'),
                )
                  .filter((element) => element.getClientRects().length > 0)
                  .map((element) => element.textContent?.trim() ?? ""),
                fetchObservations,
              };
            });
            failure.snapshot = { inspectedAtMs: Date.now() - started, ...snapshot };
          } catch (error) {
            failure.snapshotFailure = error instanceof Error ? error.message : String(error);
          }
        })(),
      );
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.pathname === "/api/publications/receipt")
        receiptResponses.set(response.request(), {
          status: response.status(),
          atMs: Date.now() - started,
        });
      if (url.pathname.startsWith("/api/"))
        api.push({
          cohort,
          method: response.request().method(),
          path: url.pathname,
          status: response.status(),
        });
      if (
        response.status() < 400 ||
        ["/api/token-discovery", "/api/safe-import", "/api/import-jobs"].includes(url.pathname)
      )
        return;
      responseAudits.push(
        (async () => {
          const method = response.request().method();
          const publicationPath =
            (url.pathname === "/api/publications/retain" && method === "POST") ||
            (url.pathname === "/api/publications/jobs" && method === "POST") ||
            (/^\/api\/publications\/jobs\/[0-9a-f-]{36}$/i.test(url.pathname) && method === "GET");
          if (publicationPath && [409, 429].includes(response.status())) {
            let cdpBodyError: string | undefined;
            try {
              const {
                error: { code },
              } = z.object({ error: z.object({ code: z.string() }) }).parse(await response.json());
              if (
                (response.status() === 429 &&
                  ["source_unavailable", "rate_limited"].includes(code)) ||
                (response.status() === 409 && ["interrupted", "busy"].includes(code))
              ) {
                expectedContention.push({
                  cohort,
                  path: url.pathname,
                  status: response.status(),
                  code,
                  source: "cdp",
                });
                return;
              }
            } catch (error) {
              cdpBodyError = (error instanceof Error ? error.message : String(error)).slice(
                0,
                1000,
              );
            }
            if (cdpBodyError) {
              const requestStartedAtMs = response.request().timing().startTime - started;
              const diagnostic: (typeof bodyAuditDiagnostics)[number] = {
                cohort,
                url: response.url(),
                method,
                status: response.status(),
                requestStartedAtMs,
                cdpBodyError,
              };
              bodyAuditDiagnostics.push(diagnostic);
              try {
                const identity = {
                  url: response.url(),
                  method,
                  requestBody: response.request().postData() ?? "",
                  status: response.status(),
                  requestStartedAtMs,
                };
                await page.waitForFunction(
                  (expected) => {
                    const observations: unknown = Reflect.get(
                      globalThis,
                      "__safuPublicationFetchObservations",
                    );
                    return (
                      Array.isArray(observations) &&
                      observations.some(
                        (value: unknown) =>
                          value !== null &&
                          typeof value === "object" &&
                          "url" in value &&
                          "method" in value &&
                          "requestBody" in value &&
                          "status" in value &&
                          "startedAtMs" in value &&
                          "completedAtMs" in value &&
                          value.url === expected.url &&
                          value.method === expected.method &&
                          value.requestBody === expected.requestBody &&
                          value.status === expected.status &&
                          typeof value.startedAtMs === "number" &&
                          Math.abs(value.startedAtMs - expected.requestStartedAtMs) < 500 &&
                          value.completedAtMs !== undefined,
                      )
                    );
                  },
                  identity,
                  { timeout: 3000 },
                );
                const values: unknown = await page.evaluate(() =>
                  Reflect.get(globalThis, "__safuPublicationFetchObservations"),
                );
                const schema = z.object({
                  id: z.number(),
                  url: z.string(),
                  method: z.string(),
                  requestBody: z.string(),
                  startedAtMs: z.number(),
                  status: z.number().optional(),
                  code: z.string().optional(),
                  readError: z.string().optional(),
                  completedAtMs: z.number().optional(),
                });
                const candidates = z
                  .array(schema)
                  .parse(values)
                  .filter(
                    (value) =>
                      value.url === response.url() &&
                      value.method === method &&
                      value.requestBody === (response.request().postData() ?? "") &&
                      value.status === response.status() &&
                      Math.abs(value.startedAtMs - requestStartedAtMs) < 500,
                  );
                if (candidates.length !== 1)
                  throw new Error(
                    `Renderer request identity is ambiguous (${candidates.length} candidates)`,
                  );
                const witness = candidates[0];
                assert.ok(witness);
                diagnostic.rendererWitness = witness;
                if (
                  !witness.readError &&
                  witness.completedAtMs !== undefined &&
                  witness.code &&
                  ((response.status() === 429 &&
                    ["source_unavailable", "rate_limited"].includes(witness.code)) ||
                    (response.status() === 409 && ["interrupted", "busy"].includes(witness.code)))
                ) {
                  expectedContention.push({
                    cohort,
                    path: url.pathname,
                    status: response.status(),
                    code: witness.code,
                    source: "renderer",
                    rendererId: witness.id,
                  });
                  return;
                }
              } catch (error) {
                diagnostic.rendererError = error instanceof Error ? error.message : String(error);
              }
            }
          }
          unexpectedResponses.push(`${url.pathname}:${response.status()}`);
        })(),
      );
    });
    await page.addInitScript(
      ({ runStartedAt }) => {
        const originalFetch = window.fetch.bind(window);
        const observations: {
          transactionHash: string;
          startedAtMs: number;
          hasSignal: boolean;
          signalAborted: boolean;
          abortedAtMs?: number;
          responseStatus?: number;
          responseAtMs?: number;
          rejectedAtMs?: number;
        }[] = [];
        Reflect.set(globalThis, "__safuReceiptFetchObservations", observations);
        const publicationObservations: {
          id: number;
          url: string;
          method: string;
          requestBody: string;
          startedAtMs: number;
          status?: number;
          code?: string;
          readError?: string;
          completedAtMs?: number;
        }[] = [];
        Reflect.set(globalThis, "__safuPublicationFetchObservations", publicationObservations);
        // Object methods stay self-contained when tsx serializes this browser script.
        // Named nested functions acquire an out-of-scope esbuild __name helper.
        const observer = {
          inspectError(response: Response, observation: (typeof publicationObservations)[number]) {
            const declared = response.headers.get("content-length");
            if (declared !== null && (!/^[0-9]+$/.test(declared) || Number(declared) > 4096)) {
              observation.readError = "Error body exceeds the declared diagnostic limit";
              observation.completedAtMs = Date.now() - runStartedAt;
              return;
            }
            let cloned: Response;
            try {
              cloned = response.clone();
            } catch (error) {
              observation.readError = error instanceof Error ? error.message : String(error);
              observation.completedAtMs = Date.now() - runStartedAt;
              return;
            }
            const body = cloned.body;
            if (!body) {
              observation.readError = "Error body is unavailable";
              observation.completedAtMs = Date.now() - runStartedAt;
              return;
            }
            const reader = body.getReader();
            const bytes = new Uint8Array(4096);
            let size = 0;
            const stream = {
              async read(remaining: number): Promise<string> {
                if (observation.readError || remaining <= 0)
                  throw new Error("Error body exceeds its diagnostic chunk/deadline limit");
                const chunk = await reader.read();
                if (chunk.done)
                  return new TextDecoder("utf-8", { fatal: true }).decode(bytes.slice(0, size));
                if (chunk.value.byteLength > bytes.byteLength - size)
                  throw new Error("Error body exceeds its streamed diagnostic limit");
                bytes.set(chunk.value, size);
                size += chunk.value.byteLength;
                return stream.read(remaining - 1);
              },
            };
            let timer: ReturnType<typeof setTimeout> | undefined;
            void Promise.race([
              stream.read(64),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error("Error body diagnostic timed out")),
                  2000,
                );
              }),
            ])
              .then((text) => {
                const payload: unknown = JSON.parse(text);
                if (
                  payload === null ||
                  typeof payload !== "object" ||
                  !("error" in payload) ||
                  payload.error === null ||
                  typeof payload.error !== "object" ||
                  !("code" in payload.error) ||
                  typeof payload.error.code !== "string" ||
                  payload.error.code.length > 128
                )
                  throw new Error("Error body has no bounded code");
                observation.code = payload.error.code;
              })
              .catch((error: unknown) => {
                observation.readError = error instanceof Error ? error.message : String(error);
                void reader.cancel().catch((cancelError: unknown) => {
                  observation.readError += `; cancellation: ${cancelError instanceof Error ? cancelError.message : String(cancelError)}`;
                });
              })
              .finally(() => {
                clearTimeout(timer);
                observation.completedAtMs = Date.now() - runStartedAt;
              });
          },
        };
        window.fetch = (resource, init) => {
          const resourceUrl =
            typeof resource === "string"
              ? resource
              : resource instanceof URL
                ? resource.href
                : resource.url;
          const fullUrl = new URL(resourceUrl, location.href);
          const method = (
            init?.method ?? (resource instanceof Request ? resource.method : "GET")
          ).toUpperCase();
          const publicationPath =
            (fullUrl.pathname === "/api/publications/retain" && method === "POST") ||
            (fullUrl.pathname === "/api/publications/jobs" && method === "POST") ||
            (/^\/api\/publications\/jobs\/[0-9a-f-]{36}$/i.test(fullUrl.pathname) &&
              method === "GET");
          if (publicationPath) {
            const observation: (typeof publicationObservations)[number] = {
              id: publicationObservations.length,
              url: fullUrl.href,
              method,
              requestBody: typeof init?.body === "string" ? init.body : "",
              startedAtMs: Date.now() - runStartedAt,
            };
            publicationObservations.push(observation);
            return originalFetch(resource, init).then((response) => {
              observation.status = response.status;
              // Clone only bounded contention errors. Receipt and successful bodies stay untouched.
              if ([409, 429].includes(response.status))
                observer.inspectError(response, observation);
              return response;
            });
          }
          if (fullUrl.pathname !== "/api/publications/receipt")
            return originalFetch(resource, init);
          let transactionHash = "unreadable";
          try {
            const payload: unknown =
              typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
            if (
              payload !== null &&
              typeof payload === "object" &&
              "transactionHash" in payload &&
              typeof payload.transactionHash === "string"
            )
              transactionHash = payload.transactionHash;
          } catch {
            /* Diagnostic metadata never changes the actual fetch input. */
          }
          const signal =
            init?.signal ?? (resource instanceof Request ? resource.signal : undefined);
          const observation: (typeof observations)[number] = {
            transactionHash,
            startedAtMs: Date.now() - runStartedAt,
            hasSignal: Boolean(signal),
            signalAborted: signal?.aborted ?? false,
          };
          if (signal?.aborted) observation.abortedAtMs = Date.now() - runStartedAt;
          signal?.addEventListener(
            "abort",
            () => {
              observation.signalAborted = true;
              observation.abortedAtMs = Date.now() - runStartedAt;
            },
            { once: true },
          );
          observations.push(observation);
          // Preserve the original request and Response. Do not consume or clone its body.
          return originalFetch(resource, init).then(
            (response) => {
              observation.responseStatus = response.status;
              observation.responseAtMs = Date.now() - runStartedAt;
              return response;
            },
            (failure: unknown) => {
              observation.rejectedAtMs = Date.now() - runStartedAt;
              throw failure;
            },
          );
        };
      },
      { runStartedAt: started },
    );
    await page.route("**/*", async (route) => {
      try {
        if (new URL(route.request().url()).origin === origin) {
          if (new URL(route.request().url()).pathname === "/api/publications/receipt") {
            const expected = z
              .object({ transactionHash: digest, calldataHash: digest })
              .parse(route.request().postDataJSON());
            const text = await page.evaluate(() =>
              sessionStorage.getItem("safu.publication-submission.v1"),
            );
            assert.ok(text, "The accepted hash is persisted before receipt work starts");
            const retained = z
              .object({
                status: z.literal("submitted"),
                transactionHash: digest,
                calldataHash: digest,
              })
              .parse(JSON.parse(text));
            assert.equal(retained.transactionHash, expected.transactionHash);
            assert.equal(retained.calldataHash, expected.calldataHash);
            const visibleVerifiedHashes = await page
              .locator('[data-testid="verified-publication"] code:visible')
              .allTextContents();
            assert.ok(
              visibleVerifiedHashes.every((value) => value.trim() === retained.transactionHash),
              "A new pending publication must not reuse another transaction's verified banner",
            );
            acceptedBeforeReceipt.push(retained.transactionHash);
            receiptRequests.push(retained.transactionHash);
            if (!heldReceipt) {
              heldReceipt = { hash: retained.transactionHash, elapsedMs: 0 };
              const holdStarted = performance.now();
              // Passive delay only: the actual Worker handles the original request.
              // A discovery render must not abort/restart this accepted transaction's check.
              await delay(3500);
              // Timers may wake just before their requested interval. Keep the
              // minimum hold and its assertion on the same monotonic clock.
              const remaining = 3500 - (performance.now() - holdStarted);
              if (remaining > 0) await delay(Math.ceil(remaining) + 1);
              heldReceipt.elapsedMs = performance.now() - holdStarted;
              const currentText = await page.evaluate(() =>
                sessionStorage.getItem("safu.publication-submission.v1"),
              );
              assert.ok(
                currentText,
                "The accepted hash remains saved throughout a held receipt check",
              );
              assert.deepEqual(JSON.parse(currentText), JSON.parse(text));
              const heldObservations: unknown = await page.evaluate(() =>
                Reflect.get(globalThis, "__safuReceiptFetchObservations"),
              );
              const heldFetch = z
                .array(rendererReceiptSchema)
                .parse(heldObservations)
                .filter((value) => value.transactionHash === retained.transactionHash);
              assert.equal(
                heldFetch.length,
                1,
                `Exactly one renderer signal must track held receipt ${retained.transactionHash}; raw observations: ${JSON.stringify(heldObservations)}; page errors: ${JSON.stringify(errors)}`,
              );
              assert.equal(heldFetch[0]?.hasSignal, true);
              assert.equal(
                heldFetch[0]?.signalAborted,
                false,
                "The renderer signal must remain un-aborted during the held request",
              );
              assert.equal(heldFetch[0]?.rejectedAtMs, undefined);
              assert.equal(
                receiptRequests.filter((hash) => hash === retained.transactionHash).length,
                1,
                "A background update must not restart the held receipt request",
              );
            }
          }
          await route.continue();
        } else {
          external.push(route.request().url());
          await route.abort();
        }
      } catch (error) {
        // Playwright does not propagate rejected async route handlers to the main flow.
        // Retain evidence and abort the request so the awaited UI operation fails normally.
        const failure: (typeof routeFailures)[number] = {
          cohort,
          url: route.request().url(),
          atMs: Date.now() - started,
          error: error instanceof Error ? (error.stack ?? error.message) : String(error),
          pageErrors: [...errors],
        };
        routeFailures.push(failure);
        errors.push(`Route assertion failed: ${failure.error}`);
        try {
          const observations = await page.evaluate(() => ({
            receipt: Reflect.get(globalThis, "__safuReceiptFetchObservations"),
            publication: Reflect.get(globalThis, "__safuPublicationFetchObservations"),
          }));
          failure.receiptObservations = observations.receipt;
          failure.publicationObservations = observations.publication;
        } catch (observationError) {
          errors.push(
            `Route diagnostics unavailable: ${observationError instanceof Error ? observationError.message : String(observationError)}`,
          );
        }
        try {
          await route.abort();
        } catch (abortError) {
          failure.abortError =
            abortError instanceof Error ? abortError.message : String(abortError);
        }
      }
    });
    let authorityRequests = 0;
    await page.exposeFunction("__safuLocalWallet", async (serialized: string) => {
      const call = z
        .object({ method: z.string(), params: z.unknown().optional() })
        .parse(JSON.parse(serialized));
      methods.push({ cohort, method: call.method });
      if (call.method === "eth_accounts" || call.method === "eth_requestAccounts")
        return JSON.stringify([account.address]);
      if (call.method === "eth_chainId") return JSON.stringify("0x7a69");
      authorityRequests++;
      assert.equal(authorityRequests, 1, "Only one wallet authority request may be open");
      try {
        if (call.method === "eth_signTypedData_v4") {
          assert.ok(
            index === 1 || index === 2,
            "The unrelated payer must never be asked to sign as an owner",
          );
          const params = z.tuple([z.string(), z.string()]).parse(call.params);
          assert.equal(getAddress(params[0]), account.address);
          const types: TypedData = {
            EIP712Domain: [
              { name: "chainId", type: "uint256" },
              { name: "verifyingContract", type: "address" },
            ],
            ...safeTypedData(proposal).types,
          };
          assert.deepEqual(
            JSON.parse(params[1]),
            JSON.parse(
              serializeTypedData({
                ...safeTypedData(proposal),
                types,
              }),
            ),
          );
          const signature = ownerSignatureSchema.parse({
            owner: account.address,
            signature: await account.signTypedData(safeTypedData(proposal)),
          });
          signatures.set(account.address, signature);
          return JSON.stringify(signature.signature);
        }
        assert.equal(
          call.method,
          "eth_sendTransaction",
          "No alternative signing, network switch or submission method is permitted",
        );
        const [transaction] = z.tuple([transactionInput]).parse(call.params);
        assert.equal(getAddress(transaction.from), account.address);
        assert.equal(transaction.chainId, 31337n);
        assert.equal(transaction.value, 0n);
        assert.ok(transaction.gas > 0n && transaction.gas <= 16_777_216n);
        const to = getAddress(transaction.to);
        let kind: "proposal" | "approval" | "execution";
        if (to === deployment.proposalPublisher.address) {
          kind = "proposal";
          assert.equal(transaction.data, encodeProposalPublication(proposal));
        } else if (to === deployment.approvalPublisher.address) {
          kind = "approval";
          const signature = signatures.get(account.address);
          assert.ok(signature);
          assert.equal(transaction.data, await encodeEoaSignaturePublication(proposal, signature));
        } else {
          assert.equal(
            to,
            input.safe,
            "The synthetic wallet only submits to the owned publishers or Safe",
          );
          kind = "execution";
          assert.equal(account.address, payer.address);
          const packed = await validateAndPackSignatures(
            proposal,
            [...signatures.values()],
            [
              firstOwner.address,
              secondOwner.address,
              ...accounts.slice(3, 4).map((owner) => owner.address),
            ],
            2,
          );
          assert.equal(transaction.data, encodeExecuteTransaction(proposal, packed));
          assert.equal(
            sent.filter((item) => item.kind === "execution").length,
            0,
            "Execution is sent exactly once",
          );
        }
        const wallet = createWalletClient({
          account,
          chain: foundry,
          transport: http(input.rpcUrl, { retryCount: 0, timeout: 5000 }),
        });
        const hash = await wallet.sendTransaction({
          to,
          data: transaction.data,
          value: 0n,
          gas: transaction.gas,
          ...(transaction.gasPrice === undefined ? {} : { gasPrice: transaction.gasPrice }),
        });
        sent.push({
          kind,
          payer: account.address,
          hash,
          data: transaction.data,
          at: Date.now() - started,
        });
        return JSON.stringify(hash);
      } finally {
        authorityRequests--;
      }
    });
    await page.addInitScript(() => {
      Reflect.set(globalThis, "ethereum", {
        async request(call: unknown) {
          const bridge: unknown = Reflect.get(globalThis, "__safuLocalWallet");
          if (typeof bridge !== "function")
            throw new Error("Owned local wallet bridge is unavailable");
          const text: unknown = await bridge(JSON.stringify(call));
          if (typeof text !== "string") throw new Error("Invalid owned wallet result");
          return JSON.parse(text);
        },
        on() {},
        removeListener() {},
      });
    });
    return { page, context };
  }
  async function closeContext(cohort: string, context: BrowserContext) {
    contextClosing.set(cohort, Date.now() - started);
    await context.close();
    await Promise.all(responseAudits);
  }
  async function fields(page: Page, expected: SafeProposal = proposal) {
    await page.getByTestId("transaction-review").waitFor();
    await revealExactTransactionFields(page);
    await Promise.all(
      Object.entries(expected.transaction).map(async ([key, value]) => {
        const field = page.getByTestId(`review-${key}`);
        assert.equal(
          key === "data" ? await field.inputValue() : (await field.textContent())?.trim(),
          key === "operation" ? "0 · CALL" : String(value),
          `Exact ${key}`,
        );
      }),
    );
    assert.equal(
      (await page.getByTestId("proposal-hash").textContent())?.trim(),
      expected.safeTxHash,
    );
  }
  async function connect(page: Page, execution = false) {
    await page.getByTestId(execution ? "execution-connect-wallet" : "connect-wallet").click();
    await page.getByTestId("wallet-option").filter({ hasText: "Legacy browser wallet" }).click();
  }
  const references: {
    proposal?: { transactionHash: Hex; logIndex: number };
    approvals: { transactionHash: Hex; logIndex: number }[];
  } = { approvals: [] };
  async function publish(page: Page, kind: "proposal" | "approval") {
    const before = sent.length;
    const controls = page.getByTestId("publication-controls");
    // Signing renders active disabled controls; wait for its idle disclosure before opening it.
    await page.locator('[data-testid="publication-controls"][aria-busy="false"]').waitFor();
    const options = controls.getByTestId("publication-options");
    if ((await options.count()) > 0 && (await options.getAttribute("open")) === null)
      await options.locator(":scope > summary").click();
    const prepare = controls.getByTestId(
      kind === "proposal" ? "prepare-proposal-publication" : "prepare-approval-publication",
    );
    await prepare.waitFor({ state: "visible" });
    await prepare.click();
    await page.getByTestId("publication-plan").waitFor();
    assert.equal(sent.length, before, "Preparation never asks the wallet to submit");
    await page.getByTestId("confirm-publication").click();
    const until = Date.now() + 10_000;
    async function submitted(): Promise<void> {
      if (sent.length > before) return;
      assert.ok(Date.now() < until, "Wallet did not return an accepted hash");
      await delay(25);
      return submitted();
    }
    await submitted();
    const submission = sent.at(-1);
    assert.ok(submission);
    const accepted = submission.hash;
    await page
      .locator(
        '[data-testid="global-publication-attempt"] code, [data-testid="verified-publication"] code',
      )
      .filter({ hasText: accepted })
      .first()
      .waitFor();
    assert.equal(submission.hash, accepted);
    assert.equal(submission.kind, kind);
    const receipt = await client.waitForTransactionReceipt({ hash: accepted, timeout: 10_000 });
    assert.equal(receipt.status, "success");
    input.receipts.push({
      label: `Browser ${kind} publication`,
      hash: accepted,
      gasUsed: receipt.gasUsed.toString(),
    });
    const result = receiptResult.parse(
      await request("/api/publications/receipt", {
        kind,
        proposal,
        payer: submission.payer,
        transactionHash: accepted,
        calldataHash: keccak256(submission.data),
      }),
    );
    assert.equal(result.status, "included");
    assert.equal(result.proposalHash, proposal.safeTxHash);
    if (kind === "proposal") references.proposal = result.reference;
    else references.approvals.push(result.reference);
    assert.ok(references.proposal);
    const selectionRequest = {
      chainId: 31337,
      proposal: references.proposal,
      approvals: references.approvals,
    };
    const recovered = packet.parse(await request("/api/publications/recover", selectionRequest));
    assert.equal(
      z.object({ safeTxHash: digest }).parse(recovered.proposal).safeTxHash,
      proposal.safeTxHash,
    );
    await request("/api/publications/retain", selectionRequest, 200, 1);
    await page
      .getByTestId("verified-publication")
      .locator("code")
      .filter({ hasText: accepted })
      .waitFor();
    await page.getByTestId("global-publication-attempt").waitFor({ state: "hidden" });
    const cohort = cohorts.get(page);
    assert.ok(cohort);
    verifiedPublications.set(accepted, { cohort, atMs: Date.now() - started });
    const renderer: unknown = await page.evaluate(() =>
      Reflect.get(globalThis, "__safuReceiptFetchObservations"),
    );
    rendererReceipts.set(cohort, z.array(rendererReceiptSchema).parse(renderer));
    return recovered;
  }
  try {
    const config = await request("/api/publications/config?chainId=31337");
    assert.equal(
      z.object({ mode: z.literal("local-only"), discoveryAvailable: z.boolean() }).parse(config)
        .discoveryAvailable,
      true,
    );
    await request(
      "/api/publications/prepare",
      { kind: "proposal", proposal, payer: payer.address, rpcUrl: "https://example.invalid" },
      400,
    );
    const original = join(input.directory, "original-proposal.json");
    await writeFile(original, JSON.stringify(proposal));
    const first = await freshPage(1, "198.51.100.211");
    const firstCatalog = first.page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/chains" && response.ok(),
    );
    await first.page.goto(origin);
    await firstCatalog;
    await first.page.getByTestId("open-transaction-home").click();
    await first.page.getByTestId("proposal-file").setInputFiles(original);
    await first.page.getByTestId("import-proposal").click();
    await fields(first.page);
    await connect(first.page);
    await first.page.getByTestId("sign-proposal").click();
    await publish(first.page, "proposal");
    await publish(first.page, "approval");
    await Promise.all(responseAudits);
    await closeContext("198.51.100.211", first.context);
    checkpoint("First owner published the proposal and one approval through the browser");
    await rm(original);
    assert.equal(
      await readFile(original).then(
        () => true,
        () => false,
      ),
      false,
    );
    const transactionUrl = `${origin}/safes/31337/${input.safe}/transactions/${proposal.safeTxHash}`;
    const second = await freshPage(2, "198.51.100.212");
    await second.page.goto(transactionUrl);
    await fields(second.page);
    assert.equal(
      methods.filter((item) => item.cohort === "198.51.100.212").length,
      0,
      "Automatic discovery and reconstruction never request wallet permission",
    );
    await connect(second.page);
    await second.page.getByTestId("sign-proposal").click();
    await publish(second.page, "approval");
    await Promise.all(responseAudits);
    await closeContext("198.51.100.212", second.context);
    assert.equal(signatures.size, 2);
    checkpoint("Independent second owner discovered, recovered and published the second approval");
    const selected = {
      chainId: 31337,
      proposal: references.proposal,
      approvals: references.approvals,
    };
    const jobHandle = publicationJobHandleSchema.parse(
      await request("/api/publications/jobs", {
        chainId: 31337,
        safe: input.safe,
        fromBlock: deployment.approvalPublisher.deploymentBlock,
        proposal: references.proposal,
      }),
    );
    const jobPath = `/api/publications/jobs/${jobHandle.jobId}?chainId=31337&offset=0`;
    const deadline = Date.now() + 30_000;
    async function completedJob(): Promise<ReturnType<typeof publicationJobResponseSchema.parse>> {
      const result = publicationJobResponseSchema.parse(await request(jobPath));
      if (result.state !== "running") {
        assert.equal(result.state, "complete", JSON.stringify(result));
        return result;
      }
      assert.ok(Date.now() < deadline, "Finite discovery did not finish in 30 seconds");
      await delay(1000);
      return completedJob();
    }
    const persistedJob = await completedJob();
    const record = persistedJob.records.find(
      (value) => value.proposal.safeTxHash === proposal.safeTxHash,
    );
    assert.ok(record);
    assert.equal(record.approvals.length, 2);
    const mirrorPath = `/api/publications/mirror?chainId=31337&envelopeHash=${record.envelopeHash}&evidenceHash=${record.evidenceHash}`;
    const beforeMirror = await request(mirrorPath);
    assert.equal(
      z.object({ status: z.literal("retained-candidate") }).parse(beforeMirror).status,
      "retained-candidate",
    );
    const beforeRestart = packet.parse(await request("/api/publications/recover", selected));
    await input.restart();
    const afterRestart = packet.parse(await request("/api/publications/recover", selected));
    assert.deepEqual(afterRestart, beforeRestart);
    assert.deepEqual(
      await request(mirrorPath),
      beforeMirror,
      "Local R2 objects survive Worker restart",
    );
    assert.deepEqual(
      publicationJobResponseSchema.parse(await request(jobPath)),
      persistedJob,
      "The original SQLite job handle and records survive restart",
    );
    checkpoint("Worker restarted with publication receipts independently recoverable");
    const final = await freshPage(0, "198.51.100.213");
    await final.page.goto(transactionUrl);
    await fields(final.page);
    await final.page.getByTestId("approval-count").filter({ hasText: "2 / 2" }).waitFor();
    assert.equal(methods.filter((item) => item.cohort === "198.51.100.213").length, 0);
    assert.equal(
      await client.readContract({ address: input.safe, abi: safeAbi, functionName: "nonce" }),
      0n,
      "Publishing proposals and approvals does not consume Safe nonces",
    );
    const nativeBefore = await client.getBalance({ address: recipient.address });
    await connect(final.page, true);
    await final.page.getByTestId("simulation-summary").waitFor();
    await final.page.getByTestId("execute-transaction").click();
    await final.page.getByTestId("submission-hash").waitFor();
    const executionHash = digest.parse(
      await final.page.getByTestId("submission-hash").inputValue(),
    );
    const execution = await client.waitForTransactionReceipt({
      hash: executionHash,
      timeout: 10_000,
    });
    assertSafeExecutionReceipt(proposal, "1.5.0", execution);
    assert.equal(
      await client.getBalance({ address: recipient.address }),
      nativeBefore + BigInt(proposal.transaction.value),
    );
    assert.equal(
      await client.readContract({ address: input.safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    input.receipts.push({
      label: "Browser independent recovered Safe execution",
      hash: executionHash,
      gasUsed: execution.gasUsed.toString(),
    });
    assert.equal(sent.filter((item) => item.kind === "execution").length, 1);
    assert.equal(sent.filter((item) => item.kind === "proposal").length, 1);
    assert.equal(sent.filter((item) => item.kind === "approval").length, 2);
    assert.equal(methods.filter((item) => item.method === "eth_signTypedData_v4").length, 2);
    assert.equal(
      await final.page.evaluate(() => localStorage.getItem("safu.saved-safes.v1")),
      null,
      "Opening a public transaction does not silently bookmark its Safe",
    );
    await Promise.all(responseAudits);
    await closeContext("198.51.100.213", final.context);
    checkpoint(
      "Fresh unrelated payer reconstructed the quorum and executed once with proven Safe event, nonce and recipient effect",
    );
    // Public development nonowners deliberately exercise permissionless-source limits.
    // These are actual chain publications, not wallet requests or mocked job pages.
    const currentNonce = await client.readContract({
      address: input.safe,
      abi: safeAbi,
      functionName: "nonce",
    });
    assert.equal(currentNonce, 1n);
    const spamProposal = createProposal({
      chainId: proposal.chainId,
      safe: proposal.safe,
      transaction: { ...proposal.transaction, nonce: currentNonce.toString(), value: "1" },
    });
    spamCase.proposal = spamProposal;
    const actualOwners = await client.readContract({
      address: input.safe,
      abi: safeAbi,
      functionName: "getOwners",
    });
    const nonOwners = Array.from({ length: 33 }, (_, offset) =>
      mnemonicToAccount("test test test test test test test test test test test junk", {
        addressIndex: offset + 6,
      }),
    );
    assert.equal(new Set(nonOwners.map((value) => value.address)).size, 33);
    assert.ok(nonOwners.every((value) => !actualOwners.includes(value.address)));
    const publishingWallet = createWalletClient({
      account: payer,
      chain: foundry,
      transport: http(input.rpcUrl, { retryCount: 0, timeout: 5000 }),
    });
    async function availabilityPublication(to: Address, data: Hex, label: string) {
      const hash = await publishingWallet.sendTransaction({ to, data, value: 0n, gas: 500_000n });
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
      assert.equal(receipt.status, "success");
      input.receipts.push({ label, hash, gasUsed: receipt.gasUsed.toString() });
      return hash;
    }
    spamCase.proposalPublication = await availabilityPublication(
      deployment.proposalPublisher.address,
      encodeProposalPublication(spamProposal),
      "Partial discovery fixture proposal",
    );
    async function publishNonOwner(index: number): Promise<void> {
      const account = nonOwners[index];
      if (!account) return;
      const signature = {
        owner: account.address,
        signature: await account.signTypedData(safeTypedData(spamProposal)),
      };
      const hash = await availabilityPublication(
        deployment.approvalPublisher.address,
        await encodeEoaSignaturePublication(spamProposal, signature),
        `Partial discovery nonowner ${index + 1}`,
      );
      spamCase.nonOwnerApprovals.push({ owner: account.address, hash });
      return publishNonOwner(index + 1);
    }
    await publishNonOwner(0);
    assert.equal(spamCase.nonOwnerApprovals.length, 33);
    const partial = await freshPage(0, "198.51.100.214");
    await partial.page.goto(
      `${origin}/safes/31337/${input.safe}/transactions/${spamProposal.safeTxHash}`,
    );
    await fields(partial.page, spamProposal);
    const warning =
      "Approval discovery is incomplete. This review contains only the recovered references; missing approvals are not counted.";
    await partial.page.getByText(warning, { exact: true }).waitFor();
    await partial.page.getByTestId("approval-count").filter({ hasText: "0 / 2" }).waitFor();
    assert.equal(await partial.page.getByTestId("simulate-execution").isDisabled(), true);
    assert.equal(await partial.page.getByTestId("execute-transaction").isDisabled(), true);
    assert.equal(
      methods.filter((value) => value.cohort === "198.51.100.214").length,
      0,
      "Partial recovery must never prompt an owner or fee-paying wallet",
    );
    assert.equal(
      await client.readContract({ address: input.safe, abi: safeAbi, functionName: "nonce" }),
      1n,
    );
    assert.deepEqual(
      await client.readContract({ address: input.safe, abi: safeAbi, functionName: "getOwners" }),
      actualOwners,
    );
    spamCase.reviewed = true;
    spamCase.warning = warning;
    await Promise.all(responseAudits);
    await closeContext("198.51.100.214", partial.context);
    checkpoint(
      "33 valid nonowner publications leave bounded partial recovery available, explicitly incomplete and at 0 / 2 eligible approvals without wallet requests",
    );
    assert.equal(
      new Set(acceptedBeforeReceipt).size,
      3,
      "All three accepted hashes were persisted before actual browser receipt checks",
    );
    assert.ok(
      heldReceipt && heldReceipt.elapsedMs >= 3500,
      "The first actual receipt request was held beyond the discovery interval",
    );
    const publicationHashes = sent
      .filter((value) => value.kind !== "execution")
      .map((value) => value.hash)
      .sort();
    assert.deepEqual(
      [...receiptRequests].sort(),
      publicationHashes,
      "Every publication has exactly one actual browser receipt request",
    );
    assert.deepEqual(
      [...verifiedPublications.keys()].sort(),
      publicationHashes,
      "Every publication is visibly verified and its journal automatically clears",
    );
    function rendererValidated(failure: (typeof failedReceiptRequests)[number]) {
      const hash = failure.transactionHash;
      const snapshot = failure.snapshot;
      if (
        !hash ||
        failure.error !== "net::ERR_ABORTED" ||
        failure.response?.status !== 200 ||
        !snapshot?.verifiedHashes.includes(hash) ||
        !verifiedPublications.has(hash)
      )
        return false;
      const observations = z.array(rendererReceiptSchema).safeParse(snapshot.fetchObservations);
      if (!observations.success) return false;
      const matching = observations.data.filter((value) => value.transactionHash === hash);
      const renderer = matching[0];
      if (
        matching.length !== 1 ||
        !renderer?.hasSignal ||
        renderer.signalAborted ||
        renderer.responseStatus !== 200 ||
        renderer.rejectedAtMs !== undefined
      )
        return false;
      // Linux CDP can report stream-end ERR_ABORTED after HTTP 200 and renderer
      // validation (observed 4627ms vs response 4624ms after a 3501ms hold).
      // The held request qualifies only after its full uninterrupted hold ended;
      // a failure during the hold or any aborted renderer signal still fails.
      if (hash === heldReceipt?.hash) {
        const heldUntilMs = renderer.startedAtMs + heldReceipt.elapsedMs;
        if (
          failure.atMs < heldUntilMs ||
          renderer.responseAtMs === undefined ||
          renderer.responseAtMs < heldUntilMs
        )
          return false;
      }
      if (snapshot.journal !== null) {
        const journal = z
          .object({ status: z.literal("submitted"), transactionHash: digest })
          .safeParse(JSON.parse(snapshot.journal));
        if (!journal.success || journal.data.transactionHash !== hash) return false;
      }
      return true;
    }
    rendererValidatedArtifacts = failedReceiptRequests.filter(rendererValidated);
    assert.deepEqual(
      failedReceiptRequests.filter((value) => !rendererValidated(value)),
      [],
      "Actual renderer aborts, failed held checks and unqualified CDP failures remain refusals",
    );
    if (rendererValidatedArtifacts.length)
      console.log(
        JSON.stringify({
          receiptDiagnostics: "Renderer-validated CDP stream-end artifacts only",
          rendererValidatedArtifacts,
          heldReceipt,
          receiptRequests,
          verifiedPublications: [...verifiedPublications],
          rendererReceipts: [...rendererReceipts],
        }),
      );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(unexpectedResponses, []);
    if (bodyAuditDiagnostics.length)
      console.log(
        JSON.stringify({
          publicationContentionDiagnostics:
            "Named error codes read from uniquely matched actual renderer responses",
          bodyAuditDiagnostics,
        }),
      );
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          status: "passed",
          qualification:
            "Owned local Anvil, Worker, R2 and SQLite only; synthetic wallets, no public transactions or physical wallet acceptance",
          elapsedMs: Date.now() - started,
          proposal,
          spamCase,
          references,
          checkpoints,
          receipts: input.receipts,
          apiRequests: api,
          walletRequests: methods,
          acceptedBeforeReceipt,
          heldReceipt,
          receiptRequests,
          failedReceiptRequests,
          routeFailures,
          rendererValidatedArtifacts,
          rendererReceipts: [...rendererReceipts],
          verifiedPublications: [...verifiedPublications],
          contextClosing: [...contextClosing],
          submissions: sent,
          errors,
          external,
          unexpectedResponses,
          expectedContention,
          bodyAuditDiagnostics,
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({
        localCoordination: "passed",
        report: reportPath,
        elapsedMs: Date.now() - started,
        proposalHash: proposal.safeTxHash,
        publications: 3,
        additionalAvailabilityPublications: spamCase.nonOwnerApprovals.length + 1,
        executions: 1,
      }),
    );
  } catch (error) {
    await Promise.all(responseAudits);
    console.log(
      JSON.stringify({
        localCoordination: "failed",
        qualification:
          "Actual owned local chain/Worker/browser proof; renderer aborts and unqualified protocol failures remain refusals",
        error: error instanceof Error ? error.message : String(error),
        unexpectedResponses,
        bodyAuditDiagnostics,
        checkpoints,
        spamCase,
        failedReceiptRequests,
        routeFailures,
        rendererValidatedArtifacts,
        rendererReceipts: [...rendererReceipts],
        heldReceipt,
        receiptRequests,
        verifiedPublications: [...verifiedPublications],
        contextClosing: [...contextClosing],
      }),
    );
    await writeFile(
      reportPath,
      JSON.stringify(
        {
          status: "failed",
          error: error instanceof Error ? error.stack : String(error),
          checkpoints,
          spamCase,
          apiRequests: api,
          walletRequests: methods,
          acceptedBeforeReceipt,
          heldReceipt,
          receiptRequests,
          failedReceiptRequests,
          routeFailures,
          rendererValidatedArtifacts,
          rendererReceipts: [...rendererReceipts],
          verifiedPublications: [...verifiedPublications],
          contextClosing: [...contextClosing],
          submissions: sent,
          errors,
          external,
          unexpectedResponses,
          expectedContention,
          bodyAuditDiagnostics,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await browser.close();
  }
}
