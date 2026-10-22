import {
  apiErrorSchema,
  publicationReferenceSchema,
  proposalSchema,
  ownerSignatureSchema,
  parseProposal,
  type SafeProposal as CanonicalProposal,
  configuredChainsSchema,
  functionSignaturesSchema,
  contractAbiEvidenceSchema,
  proposalInspectionSchema,
  safeStateSchema,
  safeExtensionsReferenceSchema,
  safeExtensionsObservationSchema,
  SAFE_EXTENSIONS_LIMITS,
  type SafeExtensionsReference,
  safeBalanceSchema,
  safeTokenSnapshotSchema,
  discoveryResponseSchema,
  discoveryChainsSchema,
  importVerifyRequestSchema,
  importVerifyResponseSchema,
  browserSimulationResponseSchema,
  draftSimulationResultSchema,
  type DraftSimulationRequest,
  executionLookupResponseSchema,
  type BrowserSimulationRequest,
  type ExecutionReference,
  type SafeProposal,
} from "@safu/core";
import { z } from "zod";
import {
  retainedImportScopeSchema,
  retainedProposalHashSchema,
  retainedTransactionQuerySchema,
  retainedTransactionReadSchema,
} from "@safu/core/retained-imports";
import {
  parseRetainedTransaction,
  type RetainedTransactionSelection,
} from "./retained-import-client.js";
import {
  publisherDeploymentSchema,
  publicationRequestSchema,
  publicationPlanSchema,
  type PublicationRequest,
} from "@safu/core/publication-coordination";
import {
  publicationJobScopeSchema,
  publicationJobHandleSchema,
  publicationJobResponseSchema,
  publicationJobSelectionSchema,
  type PublicationJobScope,
  type PublicationJobHandle,
} from "@safu/core/publication-jobs";
import { implementationAbiEvidenceSchema } from "@safu/core/implementation-abi";
import {
  assetPricesRequestSchema,
  assetPricesResponseSchema,
  type AssetPricesRequest,
} from "@safu/core/asset-prices";
import { assertNativeBatchRuntimeProof } from "@safu/core/native-batch";
import {
  tokenDiscoveryQuerySchema,
  tokenDiscoveryResponseSchema,
  type TokenDiscoveryQuery,
} from "@safu/core/token-discovery";
import {
  safeImportQuerySchema,
  safeImportPageSchema,
  type SafeImportQuery,
} from "@safu/core/safe-import";

import {
  readImportJobPage,
  readKnownPendingPage,
  readPendingTransaction,
  refreshActivityPages,
  readImportJobExplanation,
  cancelImportJob,
  getImportJobPersistenceWarning,
  readIncomingTransferPage,
} from "./import-job-client.js";
import type { SafeTransferActivityQuery } from "@safu/core/safe-transfer-activity";
import { historyDiscoveryStop, type ActivityRefreshPages } from "@safu/core/import-job";

let backgroundImports = false;
let importModeKnown = false;
let assetPrices = false;
let publications = false;
let retainedImports = false;
const publicationConfigSchema = z.strictObject({
  schemaVersion: z.literal("safu.publication-config.v1"),
  mode: z.literal("local-only"),
  deployment: publisherDeploymentSchema.nullable(),
  archiveAvailable: z.boolean(),
  discoveryAvailable: z.boolean(),
});
const publicationRecoveryRequestSchema = z.strictObject({
  chainId: z.number().int().positive(),
  proposal: publicationJobSelectionSchema,
  approvals: z.array(publicationJobSelectionSchema).max(32).default([]),
});
const publicationReceiptRequestSchema = z.strictObject({
  kind: z.enum(["proposal", "approval"]),
  proposal: proposalSchema,
  payer: publicationReferenceSchema.shape.publisher,
  transactionHash: publicationReferenceSchema.shape.transactionHash,
  calldataHash: publicationReferenceSchema.shape.transactionHash,
});
const publicationInclusionFields = {
  kind: z.enum(["proposal", "approval"]),
  proposalHash: publicationReferenceSchema.shape.transactionHash,
  blockNumber: proposalSchema.shape.transaction.shape.nonce,
  blockHash: publicationReferenceSchema.shape.transactionHash,
};
const publicationReceiptSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  z.strictObject({
    status: z.literal("reverted"),
    transactionHash: publicationReferenceSchema.shape.transactionHash,
    ...publicationInclusionFields,
  }),
  z.strictObject({
    status: z.literal("included"),
    reference: publicationReferenceSchema,
    ...publicationInclusionFields,
    approval: ownerSignatureSchema.optional(),
  }),
  z.strictObject({
    status: z.literal("included-not-confirmed"),
    reference: publicationReferenceSchema,
    ...publicationInclusionFields,
    approval: ownerSignatureSchema.optional(),
  }),
]);
export const MAX_JSON_BYTES = 1024 * 1024;
export class AppError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

async function readBody(response: Response, maximumBytes = MAX_JSON_BYTES): Promise<unknown> {
  if (!response.body) throw new AppError("Safu returned an empty response. Try again.");
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > maximumBytes)
      throw new AppError("Safu returned too much data. Try a different Safe.");
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new AppError("Safu returned an unreadable response. Try again.");
  }
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  body?: unknown,
  onResponse?: (response: Response) => void,
  maximumBytes = MAX_JSON_BYTES,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      signal,
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
  } catch {
    throw new AppError(
      signal.aborted
        ? "The request stopped. Try again."
        : "Could not reach Safu. Check your connection and try again.",
      signal.aborted ? "request_cancelled" : "network_unavailable",
    );
  }
  const data = await readBody(response, maximumBytes);
  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(data);
    throw new AppError(
      parsed.success
        ? parsed.data.error.message
        : "Safu could not complete that request. Try again.",
      parsed.success ? parsed.data.error.code : undefined,
    );
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new AppError("Safu returned unexpected account data. Try again.");
  onResponse?.(response);
  return parsed.data;
}

export const api = {
  refreshActivityTransaction: readPendingTransaction,
  publicationReceipt: (
    input: z.input<typeof publicationReceiptRequestSchema>,
    signal: AbortSignal,
  ) =>
    request(
      "/api/publications/receipt",
      publicationReceiptSchema,
      signal,
      publicationReceiptRequestSchema.parse(input),
    ),
  publicationsAvailable: () => publications,
  publicationConfig: (chainId: number, signal: AbortSignal) =>
    request(`/api/publications/config?chainId=${chainId}`, publicationConfigSchema, signal),
  publicationPrepare: (input: PublicationRequest, signal: AbortSignal) =>
    request(
      "/api/publications/prepare",
      publicationPlanSchema,
      signal,
      publicationRequestSchema.parse(input),
    ),
  publicationRecover: (
    input: z.input<typeof publicationRecoveryRequestSchema>,
    signal: AbortSignal,
  ) =>
    request(
      "/api/publications/recover",
      z.unknown(),
      signal,
      publicationRecoveryRequestSchema.parse(input),
    ),
  publicationRetain: (
    input: z.input<typeof publicationRecoveryRequestSchema>,
    signal: AbortSignal,
  ) =>
    request(
      "/api/publications/retain",
      z.unknown(),
      signal,
      publicationRecoveryRequestSchema.parse(input),
    ),
  publicationStart: (scope: PublicationJobScope, signal: AbortSignal) =>
    request(
      "/api/publications/jobs",
      publicationJobHandleSchema,
      signal,
      publicationJobScopeSchema.parse(scope),
    ),
  publicationPage: (handle: PublicationJobHandle, offset: number, signal: AbortSignal) =>
    request(
      `/api/publications/jobs/${handle.jobId}?chainId=${handle.scope.chainId}&offset=${offset}`,
      publicationJobResponseSchema,
      signal,
    ),
  assetPricesAvailable: () => assetPrices,
  assetPrices: async (input: AssetPricesRequest, signal: AbortSignal) => {
    const query = assetPricesRequestSchema.parse(input);
    const params = new URLSearchParams({ chainId: String(query.chainId) });
    for (const token of query.tokens) params.append("token", token);
    if (query.native) params.set("native", "true");
    const page = await request(`/api/asset-prices?${params}`, assetPricesResponseSchema, signal);
    const expected = [...(query.native ? [null] : []), ...query.tokens];
    if (
      page.chainId !== query.chainId ||
      page.quotes.length !== expected.length ||
      page.quotes.some((quote, index) => quote.token !== expected[index])
    )
      throw new AppError("The prices do not match the requested assets.");
    return page;
  },
  knownPendingPage: (
    scope: { chainId: number; safe: SafeImportQuery["safe"] },
    signal: AbortSignal,
  ) => (backgroundImports ? readKnownPendingPage(scope, signal) : Promise.resolve(undefined)),
  refreshActivityPages: async (
    scope: { chainId: number; safe: SafeImportQuery["safe"] },
    signal: AbortSignal,
    kind: SafeImportQuery["kind"] = "pending",
    nonceFloor?: string,
    historyAnchors: readonly string[] = [],
    caller: AbortSignal = signal,
    pendingPageLimit = 1,
  ): Promise<ActivityRefreshPages> => {
    if (!importModeKnown) throw new AppError("Wait for the import source configuration.");
    if (backgroundImports)
      return refreshActivityPages(
        scope,
        signal,
        kind,
        nonceFloor,
        historyAnchors,
        caller,
        pendingPageLimit,
      );
    if (pendingPageLimit !== 1)
      throw new AppError("Pending-window refresh requires background imports.");
    if (nonceFloor !== undefined)
      throw new AppError("Nonce-filtered refresh requires background imports.");
    const query = safeImportQuerySchema.parse({ ...scope, kind, offset: 0 });
    const page = await request(
      `/api/safe-import?${new URLSearchParams({ chainId: String(query.chainId), safe: query.safe, kind, offset: "0" })}`,
      safeImportPageSchema,
      signal,
    );
    if (
      page.chainId !== query.chainId ||
      page.safe !== query.safe ||
      page.kind !== kind ||
      page.offset !== 0
    )
      throw new AppError("The imported transactions do not match this Safe or requested page.");
    return kind === "pending"
      ? { pages: [page] }
      : {
          pages: [page],
          discovery: {
            outcome:
              historyDiscoveryStop([page], historyAnchors, Date.now()) ?? "bounded_incomplete",
            transport: "direct",
          },
        };
  },
  safeImport: async (input: SafeImportQuery, signal: AbortSignal) => {
    const query = safeImportQuerySchema.parse(input);
    const page = backgroundImports
      ? await readImportJobPage(query, signal)
      : await request(
          `/api/safe-import?${new URLSearchParams({ chainId: String(query.chainId), safe: query.safe, kind: query.kind, offset: String(query.offset) })}`,
          safeImportPageSchema,
          signal,
        );
    if (
      page.chainId !== query.chainId ||
      page.safe !== query.safe ||
      page.kind !== query.kind ||
      page.offset !== query.offset
    )
      throw new AppError("The imported transactions do not match this Safe or requested page.");
    return page;
  },
  tokenDiscovery: (input: TokenDiscoveryQuery, signal: AbortSignal) => {
    const query = tokenDiscoveryQuerySchema.parse(input);
    const params = new URLSearchParams({ chainId: String(query.chainId), safe: query.safe });
    if (query.pageKey !== undefined) params.set("pageKey", query.pageKey);
    return request(`/api/token-discovery?${params}`, tokenDiscoveryResponseSchema, signal);
  },
  contractAbi: (chainId: number, address: string, signal: AbortSignal) =>
    request(
      `/api/contract-abi?${new URLSearchParams({ chainId: String(chainId), address })}`,
      contractAbiEvidenceSchema,
      signal,
    ),
  implementationAbi: async (chainId: number, address: string, signal: AbortSignal) => {
    const evidence = await request(
      `/api/contract-abi?${new URLSearchParams({ chainId: String(chainId), address, mode: "implementation" })}`,
      implementationAbiEvidenceSchema,
      signal,
    );
    if (evidence.chainId !== chainId || evidence.target !== address)
      throw new AppError("The implementation ABI evidence does not match this call.");
    return evidence;
  },
  token: (chainId: number, address: string, token: string, signal: AbortSignal) =>
    request(
      `/api/token?${new URLSearchParams({ chainId: String(chainId), address, token })}`,
      safeTokenSnapshotSchema,
      signal,
    ),
  functionSignatures: (selector: string, signal: AbortSignal) =>
    request(
      `/api/function-signatures?${new URLSearchParams({ selector })}`,
      functionSignaturesSchema,
      signal,
    ),
  simulateDraft: (body: DraftSimulationRequest, signal: AbortSignal) =>
    request("/api/proposal/simulate-draft", draftSimulationResultSchema, signal, body),
  simulate: (body: BrowserSimulationRequest, signal: AbortSignal) =>
    request("/api/proposal/simulate", browserSimulationResponseSchema, signal, body),
  execution: (reference: ExecutionReference, signal: AbortSignal) =>
    request(
      `/api/execution?${new URLSearchParams({ chainId: String(reference.chainId), safe: reference.safe, transactionHash: reference.transactionHash })}`,
      executionLookupResponseSchema,
      signal,
    ),
  discoveryChains: (signal: AbortSignal) =>
    request("/api/discovery/chains", discoveryChainsSchema, signal),
  discover: (chainId: number, owner: string, offset: number, signal: AbortSignal) =>
    request(
      `/api/discovery?${new URLSearchParams({ chainId: String(chainId), owner, offset: String(offset) })}`,
      discoveryResponseSchema,
      signal,
    ),
  verifyImports: (body: z.input<typeof importVerifyRequestSchema>, signal: AbortSignal) =>
    request("/api/import/verify", importVerifyResponseSchema, signal, body),
  chains: async (signal: AbortSignal) => {
    return request("/api/chains", configuredChainsSchema, signal, undefined, (response) => {
      backgroundImports = response.headers.get("X-Safu-Background-Imports") === "1";
      importModeKnown = true;
      assetPrices = response.headers.get("X-Safu-Asset-Prices") === "1";
      publications = response.headers.get("X-Safu-Publications") === "1";
      retainedImports = response.headers.get("X-Safu-Retained-Imports") === "1";
    });
  },
  cancelActivityImport: (scope: Pick<SafeImportQuery, "chainId" | "safe">, signal?: AbortSignal) =>
    backgroundImports
      ? cancelImportJob({ chainId: scope.chainId, safe: scope.safe }, signal)
      : Promise.resolve(),
  backgroundImportsAvailable: () => backgroundImports,
  retainedImportsAvailable: () => retainedImports,
  retainedTransaction: async (selection: RetainedTransactionSelection, signal: AbortSignal) => {
    if (!retainedImports) throw new AppError("Retained transaction recovery is unavailable.");
    const scope = retainedImportScopeSchema.parse({
      chainId: selection.chainId,
      safe: selection.safe,
    });
    const hash = retainedProposalHashSchema.parse(selection.hash);
    const { offset } = retainedTransactionQuerySchema.parse({ offset: selection.offset });
    const params = new URLSearchParams({
      chainId: String(scope.chainId),
      safe: scope.safe,
      offset: String(offset),
    });
    const result = await request(
      `/api/retained-imports/transactions/${hash}?${params}`,
      retainedTransactionReadSchema,
      signal,
    );
    return parseRetainedTransaction(result, { ...scope, hash, offset });
  },
  incomingTransfers: (input: SafeTransferActivityQuery, signal: AbortSignal) => {
    if (!backgroundImports) throw new AppError("Background imports are unavailable.");
    return readIncomingTransferPage(input, signal);
  },
  activityImportWarning: () => (backgroundImports ? getImportJobPersistenceWarning() : undefined),
  importedExplanation: async (input: CanonicalProposal, signal: AbortSignal) => {
    const proposal = parseProposal(input);
    if (!backgroundImports) return undefined;
    const explanation = await readImportJobExplanation(
      { chainId: proposal.chainId, safe: proposal.safe },
      proposal.safeTxHash,
      signal,
    );
    if (
      explanation &&
      (explanation.safeTxHash !== proposal.safeTxHash ||
        explanation.chainId !== proposal.chainId ||
        explanation.safe !== proposal.safe ||
        JSON.stringify(explanation.transaction) !== JSON.stringify(proposal.transaction))
    )
      throw new AppError("The background explanation does not match this transaction.");
    return explanation;
  },
  safe: (chainId: number, address: string, signal: AbortSignal) =>
    request(
      `/api/safe?${new URLSearchParams({ chainId: String(chainId), address })}`,
      safeStateSchema,
      signal,
    ),
  safeExtensions: async (input: SafeExtensionsReference, signal: AbortSignal) => {
    const reference = safeExtensionsReferenceSchema.parse(input);
    const observation = await request(
      `/api/safe-extensions?${new URLSearchParams({ chainId: String(reference.chainId), address: reference.safe, version: reference.version })}`,
      safeExtensionsObservationSchema,
      signal,
      undefined,
      undefined,
      SAFE_EXTENSIONS_LIMITS.responseBytes,
    );
    signal.throwIfAborted();
    if (
      observation.chainId !== reference.chainId ||
      observation.safe !== reference.safe ||
      observation.version !== reference.version
    )
      throw new AppError("The extension observation does not match this Safe.");
    return observation;
  },
  balance: (chainId: number, address: string, signal: AbortSignal) =>
    request(
      `/api/balance?${new URLSearchParams({ chainId: String(chainId), address })}`,
      safeBalanceSchema,
      signal,
    ),
  inspect: async (proposal: SafeProposal, signal: AbortSignal) => {
    const expected = { ...proposal, transaction: { ...proposal.transaction } };
    const state = await request(
      "/api/proposal/inspect",
      proposalInspectionSchema,
      signal,
      expected,
    );
    try {
      assertNativeBatchRuntimeProof(
        expected,
        { chainId: state.chainId, blockNumber: state.blockNumber },
        state.nativeBatchRuntime,
      );
    } catch {
      throw new AppError("The batch helper code could not be verified for this account check.");
    }
    return state;
  },
};
