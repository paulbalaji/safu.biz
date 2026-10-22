import {
  mountNativeCoordinationRoutes,
  type NativeBindings,
  type NativeCredentialEqual,
} from "./native-coordination-http.js";
import {
  ApiError,
  configuredChains,
  createRpcClient,
  alchemyChains,
  publicMetadata,
  chainKey,
  type ConfiguredChain,
} from "./service-rpc.js";
import { readJson } from "./request-body.js";
export { supportedChains } from "./service-rpc.js";
import { Hono, type Context } from "hono";
import {
  createReadDiagnostics,
  readOperation,
  type ReadCategory,
  type ReadDiagnosticSink,
  type ReadOutcome,
} from "./read-diagnostics.js";
import { safeExtensionsQuerySchema, readSafeExtensionsResponse } from "./safe-extensions.js";
import { z } from "zod";
import {
  configuredChainsSchema,
  discoveryChainPrefixes,
  discoveryChainsSchema,
  discoveryResponseSchema,
  importVerifyRequestSchema,
  importVerifyResponseSchema,
  MAX_DISCOVERY_OFFSET,
  safeTransactionSchema,
  safeTokenReferenceSchema,
  readSafeToken,
  type SafeTokenClient,
  type ImportVerifyResponse,
  inspectProposal,
  parseProposal,
  readSafeState,
  readSafeBalance,
  readExecutionLookup,
  SafeReadError,
  serializeProposalInspection,
  serializeSafeState,
  type SafeRpcClient,
  type SafeBalanceClient,
  type SafeExecutionClient,
  type ExecutionReadClient,
  executionReferenceSchema,
  simulateBrowserSafeExecution,
  draftSimulationRequestSchema,
  simulateDraftSafeTransaction,
  DraftSimulationError,
  UnsupportedSafeRuntimeError,
  SafeExecutionPreparationError,
} from "@safu/core";
import {
  attestNativeBatchRuntime,
  requiresNativeBatchRuntime,
  UnsupportedNativeBatchRuntimeError,
} from "@safu/core/native-batch";
import { createTokenClient } from "./token-client.js";
import { mountPublicationRoutes, localPublicationDeployments } from "./publication-routes.js";
import { mountRetainedImportRoutes } from "./retained-import-routes.js";
import { assetPricesRequestSchema } from "@safu/core/asset-prices";
import { createAssetPriceLookup, AssetPricesError } from "./asset-prices.js";
import { tokenDiscoveryQuerySchema } from "@safu/core/token-discovery";
import { discoverTokens, supportsTokenDiscovery, TokenDiscoveryError } from "./token-discovery.js";
import {
  createContractAbiClient,
  createContractAbiLookup,
  contractAbiReferenceSchema,
  ContractAbiLookupError,
  type ContractAbiClient,
} from "./contract-abi.js";

import { discoverSafes } from "./discovery.js";
import { safeImportQuerySchema, safeImportTransactionQuerySchema } from "@safu/core/safe-import";
import {
  emptySafeImportPage,
  readSafeImportPage,
  emptySafeImportTransaction,
  readSafeImportTransaction,
} from "./safe-import.js";
import {
  importJobCreateSchema,
  importJobIdSchema,
  importJobCapabilitySchema,
  importJobHandleSchema,
  importJobPageQuerySchema,
  importJobExplanationQuerySchema,
} from "@safu/core/import-job";
import {
  createFunctionSignatureLookup,
  FunctionSignatureLookupError,
} from "./function-signatures.js";

interface Assets {
  fetch(request: Request): Promise<Response>;
}

export interface ServiceBindings extends NativeBindings {
  SAFU_READ_DIAGNOSTICS?: string;
  ALCHEMY_API_KEY?: string;
  SAFE_API_KEY?: string;
  SAFU_RPC_URLS_JSON?: string;
  ASSETS?: Assets;
  SAFE_IMPORT_JOBS?: DurableObjectNamespace;
  SAFE_IMPORT_ARCHIVES?: DurableObjectNamespace;
  SAFE_IMPORT_ARCHIVE_ADMISSION?: DurableObjectNamespace;
  SAFU_LOCAL_PUBLICATIONS_JSON?: string;
  PUBLICATION_ARCHIVE?: R2Bucket;
  PUBLICATION_DISCOVERY?: DurableObjectNamespace;
}

const MAX_CONCURRENT_READS = 8;
const MAX_CONCURRENT_DISCOVERY = 2;
const MAX_CONCURRENT_SIMULATIONS = 2;
const MAX_SIMULATIONS_PER_MINUTE = 6;
const MAX_TOKEN_DISCOVERY_PER_MINUTE = 6;
const MAX_READS_PER_MINUTE = 30;
const MAX_RATE_ENTRIES = 512;
const REQUEST_TIMEOUT_MS = 10_000;
export interface AppOptions {
  nativeCredentialEqual?: NativeCredentialEqual;
  readDiagnosticSink?: ReadDiagnosticSink;
  publicationClientFactory?: (
    chain: { rpcUrl: string },
    signal: AbortSignal,
  ) => import("./publication-client.js").PublicationBackendClient;
  safeImportFetch?: typeof fetch;
  tokenDiscoveryFetch?: typeof fetch;
  assetPricesFetch?: typeof fetch;
  functionSignaturesFetch?: typeof fetch;
  contractAbiFetch?: typeof fetch;
  contractAbiClientFactory?: (chain: ConfiguredChain, signal: AbortSignal) => ContractAbiClient;
  discoveryFetch?: typeof fetch;
  discoveryChainPrefixes?: Readonly<Record<number, string>>;
  clientFactory?: (
    chain: ConfiguredChain,
    signal: AbortSignal,
  ) => SafeRpcClient & SafeBalanceClient & SafeExecutionClient & ExecutionReadClient;
  tokenClientFactory?: (chain: ConfiguredChain, signal: AbortSignal) => SafeTokenClient;
  now?: () => number;
}
type ServiceContext = Context<{ Bindings: ServiceBindings }>;

function selectedChain(context: ServiceContext, chainId: number): ConfiguredChain {
  const chain = configuredChains(context.env).find((entry) => entry.chainId === chainId);
  if (!chain) throw new ApiError(404, "chain_not_configured", "Chain is not configured");
  return chain;
}

export function createApp(options: AppOptions = {}) {
  const app = new Hono<{ Bindings: ServiceBindings }>();
  const now = options.now ?? Date.now;
  const lookupFunctionSignatures = createFunctionSignatureLookup({
    fetcher: options.functionSignaturesFetch ?? fetch,
    now,
  });
  const clientFactory = options.clientFactory ?? createRpcClient;
  const tokenClientFactory =
    options.tokenClientFactory ?? ((chain, signal) => createTokenClient(chain.rpcUrl, signal));
  const lookupAssetPrices = createAssetPriceLookup({
    fetcher: options.assetPricesFetch ?? fetch,
    now,
  });
  const lookupContractAbi = createContractAbiLookup({
    fetcher: options.contractAbiFetch ?? fetch,
    now,
  });
  const contractAbiClientFactory =
    options.contractAbiClientFactory ??
    ((chain, signal) => createContractAbiClient(chain.rpcUrl, signal));
  let activeReads = 0;
  let activeDiscovery = 0;
  let activeSimulations = 0;
  // Isolate-local admission control bounds provider work. It is not a global quota.
  const rpcRates = new Map<string, { start: number; count: number }>();
  const discoveryRates = new Map<string, { start: number; count: number }>();
  const tokenDiscoveryRates = new Map<string, { start: number; count: number }>();
  const simulationRates = new Map<string, { start: number; count: number }>();
  const jobReadRates = new Map<string, { start: number; count: number }>();
  const discoveryStarts: number[] = [];
  const tokenDiscoveryStarts: number[] = [];
  const prefixes = options.discoveryChainPrefixes ?? discoveryChainPrefixes;
  const diagnostics = createReadDiagnostics(
    options.readDiagnosticSink ?? ((event) => console.info(event)),
    now,
  );

  async function withRead(
    context: ServiceContext,
    action: (signal: AbortSignal) => Promise<Response>,
    category: ReadCategory = "rpc",
    onTimeout?: () => Response,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) {
    const rates =
      category === "job"
        ? jobReadRates
        : category === "rpc" || category === "asset-prices" || category === "publication"
          ? rpcRates
          : category === "discovery"
            ? discoveryRates
            : category === "token-discovery"
              ? tokenDiscoveryRates
              : simulationRates;
    const limit =
      category === "job"
        ? 120
        : category === "simulation"
          ? MAX_SIMULATIONS_PER_MINUTE
          : category === "token-discovery"
            ? MAX_TOKEN_DISCOVERY_PER_MINUTE
            : MAX_READS_PER_MINUTE;
    const indexed =
      category === "discovery" ||
      category === "token-discovery" ||
      category === "asset-prices" ||
      category === "publication";
    const ip = context.req.header("CF-Connecting-IP") ?? "local";
    const time = now();
    const diagnosticEnabled =
      options.readDiagnosticSink !== undefined || context.env?.SAFU_READ_DIAGNOSTICS === "1";
    const operation = diagnosticEnabled
      ? readOperation(context.req.method, context.req.routePath)
      : "other";
    const counts = () => ({
      shared: activeReads,
      indexed: activeDiscovery,
      simulation: activeSimulations,
    });
    const previous = rates.get(ip);
    if (previous && time - previous.start < 60_000 && previous.count >= limit) {
      if (diagnosticEnabled) diagnostics.refuse(operation, category, "rate_limited", counts());
      throw new ApiError(429, "rate_limited", "Too many requests; try again shortly");
    }
    if (
      activeReads >= MAX_CONCURRENT_READS ||
      (indexed && activeDiscovery >= MAX_CONCURRENT_DISCOVERY) ||
      (category === "simulation" && activeSimulations >= MAX_CONCURRENT_SIMULATIONS)
    ) {
      if (diagnosticEnabled)
        diagnostics.refuse(
          operation,
          category,
          "busy",
          counts(),
          activeReads >= MAX_CONCURRENT_READS
            ? "shared"
            : indexed && activeDiscovery >= MAX_CONCURRENT_DISCOVERY
              ? "indexed"
              : "simulation",
        );
      throw new ApiError(429, "busy", "Service is busy; try again shortly");
    }
    if (!rates.has(ip) && rates.size >= MAX_RATE_ENTRIES) {
      const oldest = rates.keys().next().value;
      if (oldest !== undefined) rates.delete(oldest);
    }
    rates.set(
      ip,
      previous && time - previous.start < 60_000
        ? { start: previous.start, count: previous.count + 1 }
        : { start: time, count: 1 },
    );
    activeReads += 1;
    if (indexed) activeDiscovery += 1;
    if (category === "simulation") activeSimulations += 1;
    const diagnostic = diagnosticEnabled ? diagnostics.start(operation, category) : undefined;
    let outcome: ReadOutcome = "error";
    let timedOut = false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.req.raw.signal.addEventListener("abort", abort, { once: true });
    if (context.req.raw.signal.aborted) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const response = await Promise.race([
        action(controller.signal),
        new Promise<Response>((resolve, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            if (onTimeout) resolve(onTimeout());
            else reject(new ApiError(504, "rpc_timeout", "RPC read timed out"));
          }, timeoutMs);
        }),
      ]);
      outcome = response.status >= 400 ? "http_error" : "complete";
      return response;
    } finally {
      clearTimeout(timer);
      context.req.raw.signal.removeEventListener("abort", abort);
      activeReads -= 1;
      if (indexed) activeDiscovery -= 1;
      if (category === "simulation") activeSimulations -= 1;
      if (diagnostic)
        diagnostics.finish(
          diagnostic,
          timedOut ? "timeout" : context.req.raw.signal.aborted ? "aborted" : outcome,
          counts(),
        );
    }
  }

  app.use("*", async (context, next) => {
    await next();
    if (context.req.path === "/api" || context.req.path.startsWith("/api/"))
      context.header("Cache-Control", "no-store");
    const fingerprintedAsset = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$/.exec(
      context.req.path,
    );
    const assetType = context.res.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase();
    // Missing assets can return SPA HTML; only successful build assets are immutable.
    if (
      context.res.status === 200 &&
      (context.req.method === "GET" || context.req.method === "HEAD") &&
      fingerprintedAsset &&
      (fingerprintedAsset[1] === "css"
        ? assetType === "text/css"
        : assetType === "text/javascript" || assetType === "application/javascript")
    )
      context.header("Cache-Control", "public, max-age=31536000, immutable");
    context.header("X-Content-Type-Options", "nosniff");
    context.header("Referrer-Policy", "no-referrer");
    context.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    context.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
  });
  app.onError((error, context) => {
    if (error instanceof UnsupportedNativeBatchRuntimeError)
      return context.json(
        {
          error: {
            code: error.code,
            message:
              "The batch helper is not recognized on this network. Use a single payment instead.",
          },
        },
        422,
      );
    if (error instanceof AssetPricesError)
      return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof TokenDiscoveryError)
      return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof ContractAbiLookupError || error instanceof FunctionSignatureLookupError)
      return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof ApiError)
      return context.json({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof UnsupportedSafeRuntimeError)
      return context.json(
        {
          error: {
            code: error.code,
            message:
              "This Safe's deployed contracts are not recognized for browser execution. Review and export are still available.",
          },
        },
        422,
      );
    if (error instanceof SafeExecutionPreparationError)
      return context.json({ error: { code: error.code, message: error.message } }, 422);
    if (error instanceof z.ZodError)
      return context.json(
        { error: { code: "invalid_request", message: "Request data is invalid" } },
        400,
      );
    if (error instanceof SafeReadError) {
      return context.json(
        { error: { code: error.code, message: error.message } },
        error.code === "chain_mismatch" ? 502 : 422,
      );
    }
    return context.json({ error: { code: "rpc_read_failed", message: "RPC read failed" } }, 502);
  });

  mountNativeCoordinationRoutes(app, {
    now,
    ...(options.nativeCredentialEqual ? { equal: options.nativeCredentialEqual } : {}),
    run: (context, action) => withRead(context, action),
  });

  mountPublicationRoutes(app, {
    isRequestError: (error) => error instanceof ApiError,
    ...(options.publicationClientFactory
      ? { clientFactory: options.publicationClientFactory }
      : {}),
    chain: selectedChain,
    readJson,
    run: (context, action) =>
      withRead(
        context,
        action,
        context.req.path.includes("/publications/jobs/") ? "job" : "publication",
        undefined,
        30_000,
      ),
  });

  mountRetainedImportRoutes(app, {
    isRequestError: (error) => error instanceof ApiError,
    chain: selectedChain,
    run: (context, action) => withRead(context, action, "job"),
  });

  app.get("/api/health", (context) => context.json({ status: "ok" }));
  app.get("/api/function-signatures", async (context) => {
    return context.json(
      await lookupFunctionSignatures(
        context.req.queries(),
        context.req.header("CF-Connecting-IP") ?? "local",
        context.req.raw.signal,
      ),
    );
  });
  app.get("/api/contract-abi", (context) => {
    const query = z
      .strictObject({
        chainId: z.tuple([chainKey]).transform(([value]) => Number(value)),
        address: z.tuple([z.string()]).transform(([value]) => value),
        mode: z
          .tuple([z.literal("implementation")])
          .transform(([value]) => value)
          .optional(),
      })
      .parse(context.req.queries());
    const reference = contractAbiReferenceSchema.parse(query);
    const chain = selectedChain(context, reference.chainId);
    return withRead(context, async (signal) =>
      context.json(
        await lookupContractAbi(
          reference,
          context.req.header("CF-Connecting-IP") ?? "local",
          signal,
          (requestSignal) => contractAbiClientFactory(chain, requestSignal),
        ),
      ),
    );
  });
  app.get("/api/chains", (context) => {
    const chains = configuredChains(context.env).map(publicMetadata);
    if (context.env.SAFE_IMPORT_JOBS) context.header("X-Safu-Background-Imports", "1");
    if (context.env.SAFE_IMPORT_ARCHIVES) context.header("X-Safu-Retained-Imports", "1");
    if (localPublicationDeployments(context.env).length) context.header("X-Safu-Publications", "1");
    if (context.env.ALCHEMY_API_KEY) context.header("X-Safu-Asset-Prices", "1");
    return context.json(configuredChainsSchema.parse({ chains }));
  });
  app.get("/api/asset-prices", (context) => {
    const query = z
      .strictObject({
        chainId: z.tuple([chainKey]).transform(([value]) => Number(value)),
        token: z.array(z.string().max(42)).max(16).optional(),
        native: z.tuple([z.literal("true")]).optional(),
      })
      .parse(context.req.queries());
    const request = assetPricesRequestSchema.parse({
      chainId: query.chainId,
      tokens: query.token ?? [],
      native: query.native !== undefined,
    });
    selectedChain(context, request.chainId);
    const catalog = alchemyChains.find((chain) => chain.chainId === request.chainId);
    // Do not assign real-market prices to test-network currencies or contracts.
    const network = catalog?.slug.endsWith("-mainnet") ? catalog.slug : undefined;
    return withRead(
      context,
      async (signal) =>
        context.json(
          await lookupAssetPrices(request, context.env.ALCHEMY_API_KEY, network, signal),
        ),
      "asset-prices",
    );
  });
  app.get("/api/token-discovery", (context) => {
    const query = z
      .strictObject({
        chainId: z.tuple([chainKey]).transform(([value]) => Number(value)),
        safe: z.tuple([z.string()]).transform(([value]) => value),
        pageKey: z
          .tuple([z.string()])
          .transform(([value]) => value)
          .optional(),
      })
      .parse(context.req.queries());
    const reference = tokenDiscoveryQuerySchema.parse(query);
    const chain = selectedChain(context, reference.chainId);
    if (!supportsTokenDiscovery(chain.chainId, chain.rpcUrl))
      throw new ApiError(
        404,
        "token_discovery_unsupported",
        "Token suggestions are not supported on this network. You can still track a token by address.",
      );
    const time = now();
    while (tokenDiscoveryStarts.length && time - (tokenDiscoveryStarts[0] ?? time) >= 1000)
      tokenDiscoveryStarts.shift();
    if (tokenDiscoveryStarts.length >= 2)
      throw new ApiError(
        429,
        "rate_limited",
        "Too many token suggestion requests; try again shortly",
      );
    return withRead(
      context,
      async (signal) => {
        tokenDiscoveryStarts.push(time);
        return context.json(
          await discoverTokens(reference, {
            rpcUrl: chain.rpcUrl,
            signal,
            fetcher: options.tokenDiscoveryFetch ?? fetch,
            now,
          }),
        );
      },
      "token-discovery",
    );
  });
  app.get("/api/discovery/chains", (context) => {
    const chainIds = configuredChains(context.env)
      .filter((chain) => prefixes[chain.chainId] !== undefined)
      .map((chain) => chain.chainId);
    return context.json(discoveryChainsSchema.parse({ chainIds }));
  });
  app.get("/api/discovery", async (context) => {
    const query = z
      .strictObject({
        owner: safeTransactionSchema.shape.to,
        chainId: chainKey.transform(Number),
        offset: z
          .string()
          .regex(/^(0|[1-9][0-9]*)$/)
          .transform(Number)
          .pipe(z.number().int().min(0).max(MAX_DISCOVERY_OFFSET))
          .default(0),
      })
      .parse(context.req.query());
    const empty = (status: "unsupported" | "unavailable" | "rate_limited") =>
      context.json(
        discoveryResponseSchema.parse({
          owner: query.owner,
          chainId: query.chainId,
          status,
          safes: [],
          nextOffset: null,
        }),
      );
    const prefix = prefixes[query.chainId];
    if (
      prefix === undefined ||
      !configuredChains(context.env).some((chain) => chain.chainId === query.chainId)
    )
      return empty("unsupported");
    const time = now();
    while (discoveryStarts.length && time - (discoveryStarts[0] ?? time) >= 1000)
      discoveryStarts.shift();
    if (discoveryStarts.length >= 2) return empty("rate_limited");
    try {
      return await withRead(
        context,
        async (signal) => {
          discoveryStarts.push(time);
          const result = await discoverSafes({
            ...query,
            prefix,
            signal,
            fetcher: options.discoveryFetch ?? fetch,
            ...(context.env.SAFE_API_KEY === undefined ? {} : { apiKey: context.env.SAFE_API_KEY }),
          });
          return context.json(result);
        },
        "discovery",
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) return empty("rate_limited");
      return empty("unavailable");
    }
  });
  app.post("/api/import-jobs", (context) =>
    withRead(
      context,
      async (signal) => {
        const namespace = context.env.SAFE_IMPORT_JOBS;
        if (!namespace)
          throw new ApiError(
            503,
            "background_import_unavailable",
            "Background imports are unavailable.",
          );
        const origin = context.req.header("Origin");
        if (origin !== undefined && origin !== new URL(context.req.url).origin)
          throw new ApiError(400, "invalid_request", "Request origin is invalid.");
        if (Object.keys(context.req.queries()).length)
          throw new ApiError(400, "invalid_request", "Request data is invalid.");
        const { purpose, nonceFloor, historyAnchors, pendingPageLimit, ...scope } =
          importJobCreateSchema.parse(await readJson(context.req.raw));
        selectedChain(context, scope.chainId);
        const prefix = prefixes[scope.chainId];
        if (prefix === undefined)
          throw new ApiError(
            422,
            "source_unsupported",
            "This network has no supported import source.",
          );
        signal.throwIfAborted();
        const id = namespace.newUniqueId();
        const capability = crypto.randomUUID();
        const response = await namespace.get(id).fetch(
          new Request("https://import-job.internal/start", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              scope,
              prefix,
              capability,
              ...(purpose ? { purpose } : {}),
              ...(nonceFloor !== undefined ? { nonceFloor } : {}),
              ...(historyAnchors !== undefined ? { historyAnchors } : {}),
              ...(pendingPageLimit !== undefined ? { pendingPageLimit } : {}),
            }),
            signal,
          }),
        );
        if (!response.ok)
          throw new ApiError(
            response.status === 429 ? 429 : 503,
            "background_import_unavailable",
            "Background imports are busy. Try again shortly.",
          );
        const handle = importJobHandleSchema.parse(await response.json());
        if (
          handle.jobId !== id.toString() ||
          handle.capability !== capability ||
          handle.scope.chainId !== scope.chainId ||
          handle.scope.safe !== scope.safe
        )
          throw new ApiError(
            502,
            "background_import_unavailable",
            "Background import context disagrees.",
          );
        return context.json(handle, 201);
      },
      "discovery",
    ),
  );
  function jobRequest(
    context: ServiceContext,
    path: "pages" | "explanations" | "transfers" | "cancel",
  ) {
    return withRead(
      context,
      async (signal) => {
        const namespace = context.env.SAFE_IMPORT_JOBS;
        if (!namespace)
          throw new ApiError(
            503,
            "background_import_unavailable",
            "Background imports are unavailable.",
          );
        const jobId = importJobIdSchema.parse(context.req.param("id"));
        const authorization = context.req.header("Authorization");
        if (!authorization?.startsWith("Bearer "))
          throw new ApiError(400, "invalid_request", "An import capability is required.");
        const capability = importJobCapabilitySchema.parse(authorization.slice(7));
        const values = context.req.queries();
        if (Object.values(values).some((items) => items.length !== 1))
          throw new ApiError(400, "invalid_request", "Request data is invalid.");
        let query: URLSearchParams;
        if (path === "pages") {
          const raw = z
            .strictObject({
              kind: z.enum(["pending", "history"]),
              offset: z
                .string()
                .regex(/^(0|[1-9][0-9]?)$/)
                .default("0"),
            })
            .parse(context.req.query());
          const parsed = importJobPageQuerySchema.parse({ ...raw, offset: Number(raw.offset) });
          query = new URLSearchParams({ kind: parsed.kind, offset: String(parsed.offset) });
        } else if (path === "explanations") {
          const parsed = importJobExplanationQuerySchema.parse(context.req.query());
          query = new URLSearchParams(parsed);
        } else {
          z.strictObject({}).parse(context.req.query());
          if (path === "cancel") {
            const origin = context.req.header("Origin");
            if (origin !== undefined && origin !== new URL(context.req.url).origin)
              throw new ApiError(400, "invalid_request", "Request origin is invalid.");
          }
          query = new URLSearchParams();
        }
        const response = await namespace.get(namespace.idFromString(jobId)).fetch(
          new Request(`https://import-job.internal/${path === "cancel" ? "" : path}?${query}`, {
            method: path === "cancel" ? "DELETE" : "GET",
            headers: { Authorization: `Bearer ${capability}` },
            signal,
          }),
        );
        return new Response(response.body, {
          status: response.status,
          headers: { "Content-Type": "application/json" },
        });
      },
      "job",
    );
  }
  app.get("/api/import-jobs/:id/pages", (context) => jobRequest(context, "pages"));
  app.get("/api/import-jobs/:id/explanations", (context) => jobRequest(context, "explanations"));
  app.get("/api/import-jobs/:id/transfers", (context) => jobRequest(context, "transfers"));
  app.delete("/api/import-jobs/:id", (context) => jobRequest(context, "cancel"));

  app.get("/api/safe-import/transactions/:hash", async (context) => {
    const values = context.req.queries();
    if (Object.values(values).some((items) => items.length !== 1))
      throw new ApiError(400, "invalid_request", "Request data is invalid");
    const raw = z
      .strictObject({ chainId: chainKey, safe: z.string().length(42) })
      .parse(Object.fromEntries(Object.entries(values).map(([key, items]) => [key, items[0]])));
    const query = safeImportTransactionQuerySchema.parse({
      ...raw,
      chainId: Number(raw.chainId),
      safeTxHash: context.req.param("hash"),
    });
    const retrievedAt = new Date(now()).toISOString();
    const empty = (status: "unsupported" | "unavailable" | "rate_limited") =>
      context.json(emptySafeImportTransaction(query, status, retrievedAt));
    const prefix = prefixes[query.chainId];
    if (
      prefix === undefined ||
      !configuredChains(context.env).some((chain) => chain.chainId === query.chainId)
    )
      return empty("unsupported");
    const time = now();
    while (discoveryStarts.length && time - (discoveryStarts[0] ?? time) >= 1000)
      discoveryStarts.shift();
    if (discoveryStarts.length >= 2) return empty("rate_limited");
    try {
      return await withRead(
        context,
        async (signal) => {
          discoveryStarts.push(time);
          return context.json(
            await readSafeImportTransaction({
              query,
              prefix,
              signal,
              fetcher: options.safeImportFetch ?? fetch,
              retrievedAt,
              ...(context.env.SAFE_API_KEY === undefined
                ? {}
                : { apiKey: context.env.SAFE_API_KEY }),
            }),
          );
        },
        "discovery",
        () => empty("unavailable"),
      );
    } catch (error) {
      return empty(
        error instanceof ApiError && error.status === 429 ? "rate_limited" : "unavailable",
      );
    }
  });
  app.get("/api/safe-import", async (context) => {
    if (context.env.SAFE_IMPORT_JOBS)
      throw new ApiError(
        404,
        "background_import_required",
        "Reload Safu to use background imports.",
      );
    const values = context.req.queries();
    if (Object.values(values).some((items) => items.length !== 1))
      throw new ApiError(400, "invalid_request", "Request data is invalid");
    const raw = z
      .strictObject({
        chainId: chainKey,
        safe: z.string().length(42),
        kind: z.enum(["pending", "history"]),
        offset: z
          .string()
          .regex(/^(0|[1-9][0-9]?)$/)
          .default("0"),
      })
      .parse(Object.fromEntries(Object.entries(values).map(([key, items]) => [key, items[0]])));
    const query = safeImportQuerySchema.parse({
      ...raw,
      chainId: Number(raw.chainId),
      offset: Number(raw.offset),
    });
    const retrievedAt = new Date(now()).toISOString();
    const empty = (status: "unsupported" | "unavailable" | "rate_limited") =>
      context.json(emptySafeImportPage(query, status, retrievedAt));
    const prefix = prefixes[query.chainId];
    if (
      prefix === undefined ||
      !configuredChains(context.env).some((chain) => chain.chainId === query.chainId)
    )
      return empty("unsupported");
    const time = now();
    while (discoveryStarts.length && time - (discoveryStarts[0] ?? time) >= 1000)
      discoveryStarts.shift();
    if (discoveryStarts.length >= 2) return empty("rate_limited");
    try {
      return await withRead(
        context,
        async (signal) => {
          discoveryStarts.push(time);
          return context.json(
            await readSafeImportPage({
              query,
              prefix,
              signal,
              fetcher: options.safeImportFetch ?? fetch,
              retrievedAt,
              ...(context.env.SAFE_API_KEY === undefined
                ? {}
                : { apiKey: context.env.SAFE_API_KEY }),
            }),
          );
        },
        "discovery",
        () => empty("unavailable"),
      );
    } catch (error) {
      return empty(
        error instanceof ApiError && error.status === 429 ? "rate_limited" : "unavailable",
      );
    }
  });
  app.post("/api/import/verify", (context) => {
    let input: z.infer<typeof importVerifyRequestSchema> | undefined;
    const results: ImportVerifyResponse["results"] = [];
    return withRead(
      context,
      async (signal) => {
        const parsed = importVerifyRequestSchema.parse(await readJson(context.req.raw));
        input = parsed;
        const chains = configuredChains(context.env);
        let next = 0;
        async function worker(): Promise<void> {
          if (next < parsed.safes.length) {
            const index = next;
            next += 1;
            const reference = parsed.safes[index];
            if (reference === undefined) return;
            if (signal.aborted) {
              results[index] = { ...reference, status: "unavailable" };
              return worker();
            }
            const chain = chains.find((entry) => entry.chainId === reference.chainId);
            if (chain === undefined) {
              results[index] = { ...reference, status: "unsupported" };
              return worker();
            }
            try {
              const state = await readSafeState(reference, clientFactory(chain, signal));
              results[index] = signal.aborted
                ? { ...reference, status: "unavailable" }
                : state.owners.includes(parsed.owner)
                  ? { ...reference, status: "verified", state: serializeSafeState(state) }
                  : { ...reference, status: "not_owner" };
            } catch (error) {
              results[index] = {
                ...reference,
                status:
                  error instanceof SafeReadError && error.code === "unsupported_safe"
                    ? "unsupported"
                    : "unavailable",
              };
            }
            return worker();
          }
        }
        await Promise.all([worker(), worker()]);
        return context.json(importVerifyResponseSchema.parse({ owner: parsed.owner, results }));
      },
      "rpc",
      () => {
        if (input === undefined)
          return context.json(
            { error: { code: "rpc_timeout", message: "Import verification timed out" } },
            504,
          );
        return context.json(
          importVerifyResponseSchema.parse({
            owner: input.owner,
            results: input.safes.map(
              (reference, index) => results[index] ?? { ...reference, status: "unavailable" },
            ),
          }),
        );
      },
    );
  });
  app.get("/api/safe", (context) =>
    withRead(context, async (signal) => {
      const query = z
        .strictObject({ chainId: chainKey, address: z.string() })
        .parse(context.req.query());
      const chain = selectedChain(context, Number(query.chainId));
      const state = await readSafeState(
        { chainId: chain.chainId, safe: query.address },
        clientFactory(chain, signal),
      );
      return context.json(serializeSafeState(state));
    }),
  );
  app.get("/api/safe-extensions", (context) =>
    withRead(
      context,
      async (signal) => {
        const query = safeExtensionsQuerySchema.parse(context.req.queries());
        const chain = selectedChain(context, query.chainId);
        return readSafeExtensionsResponse(query, clientFactory(chain, signal), signal);
      },
      "rpc",
      undefined,
      5000,
    ),
  );
  app.get("/api/token", (context) =>
    withRead(context, async (signal) => {
      const query = z
        .strictObject({
          chainId: z.tuple([chainKey]).transform(([value]) => Number(value)),
          address: z.tuple([z.string()]).transform(([value]) => value),
          token: z.tuple([z.string()]).transform(([value]) => value),
        })
        .parse(context.req.queries());
      const reference = safeTokenReferenceSchema.parse({
        chainId: query.chainId,
        safe: query.address,
        token: query.token,
      });
      const chain = selectedChain(context, reference.chainId);
      try {
        return context.json(
          await readSafeToken(reference, tokenClientFactory(chain, signal), { signal }),
        );
      } catch (error) {
        if (error instanceof SafeReadError) throw error;
        // Upstream malformed headers and reorgs are not malformed user input.
        throw new ApiError(502, "rpc_read_failed", "RPC read failed");
      }
    }),
  );
  app.get("/api/balance", (context) =>
    withRead(context, async (signal) => {
      const query = z
        .strictObject({ chainId: chainKey, address: z.string() })
        .parse(context.req.query());
      const chain = selectedChain(context, Number(query.chainId));
      const balance = await readSafeBalance(
        { chainId: chain.chainId, safe: query.address },
        clientFactory(chain, signal),
      );
      return context.json(balance);
    }),
  );
  app.post("/api/proposal/inspect", (context) =>
    withRead(context, async (signal) => {
      const proposal = parseProposal(await readJson(context.req.raw));
      const chain = selectedChain(context, proposal.chainId);
      const client = clientFactory(chain, signal);
      const state = await inspectProposal(proposal, client);
      signal.throwIfAborted();
      if (requiresNativeBatchRuntime(proposal)) {
        const block = await client.getBlock({ blockNumber: state.blockNumber });
        signal.throwIfAborted();
        if (
          block.number !== state.blockNumber ||
          typeof block.hash !== "string" ||
          !/^0x[0-9a-fA-F]{64}$/.test(block.hash)
        )
          throw new ApiError(502, "rpc_read_failed", "RPC read failed");
        const nativeBatchRuntime = await attestNativeBatchRuntime({
          client,
          chainId: state.chainId,
          blockNumber: state.blockNumber,
          blockHash: block.hash,
          signal,
        });
        signal.throwIfAborted();
        const finalBlock = await client.getBlock({ blockNumber: state.blockNumber });
        signal.throwIfAborted();
        if (finalBlock.number !== block.number || finalBlock.hash !== block.hash)
          throw new ApiError(502, "rpc_read_failed", "RPC read failed");
        return context.json({ ...serializeProposalInspection(state), nativeBatchRuntime });
      }
      return context.json(serializeProposalInspection(state));
    }),
  );
  app.post("/api/proposal/simulate-draft", (context) =>
    withRead(
      context,
      async (signal) => {
        const input = draftSimulationRequestSchema.parse(await readJson(context.req.raw));
        const client = clientFactory(selectedChain(context, input.proposal.chainId), signal);
        try {
          return context.json(await simulateDraftSafeTransaction(input, client, { signal }));
        } catch (error) {
          if (error instanceof DraftSimulationError) {
            const status =
              error.code === "draft_unsupported"
                ? 422
                : error.code === "draft_context_changed"
                  ? 409
                  : 502;
            throw new ApiError(status, error.code, error.message);
          }
          if (
            error instanceof UnsupportedSafeRuntimeError ||
            error instanceof UnsupportedNativeBatchRuntimeError ||
            error instanceof SafeReadError ||
            error instanceof z.ZodError
          )
            throw error;
          throw new ApiError(502, "draft_rpc_failed", "Draft simulation could not be completed.");
        }
      },
      "simulation",
    ),
  );
  app.post("/api/proposal/simulate", (context) =>
    withRead(
      context,
      async (signal) => {
        const input = await readJson(context.req.raw);
        try {
          const result = await simulateBrowserSafeExecution(
            input,
            (chainId) => clientFactory(selectedChain(context, chainId), signal),
            { signal },
          );
          return context.json(result);
        } catch (error) {
          if (
            error instanceof ApiError ||
            error instanceof UnsupportedSafeRuntimeError ||
            error instanceof UnsupportedNativeBatchRuntimeError ||
            error instanceof SafeExecutionPreparationError ||
            error instanceof SafeReadError ||
            error instanceof z.ZodError
          )
            throw error;
          throw new ApiError(
            502,
            "simulation_unavailable",
            "Safe simulation could not be completed. Check the approvals and transaction details, then try again.",
          );
        }
      },
      "simulation",
    ),
  );
  app.get("/api/execution", (context) =>
    withRead(context, async (signal) => {
      const reference = executionReferenceSchema.parse(
        z
          .strictObject({
            chainId: chainKey.transform(Number),
            safe: z.string(),
            transactionHash: z.string(),
          })
          .parse(context.req.query()),
      );
      const chain = selectedChain(context, reference.chainId);
      return context.json(
        await readExecutionLookup(reference, clientFactory(chain, signal), signal),
      );
    }),
  );
  const apiNotFound = (context: ServiceContext) =>
    context.json({ error: { code: "not_found", message: "API route not found" } }, 404);
  app.all("/api", apiNotFound);
  app.all("/api/*", apiNotFound);
  app.all("*", async (context) => {
    if (context.req.method !== "GET" && context.req.method !== "HEAD")
      return context.json(
        { error: { code: "method_not_allowed", message: "Method not allowed" } },
        405,
      );
    return context.env.ASSETS
      ? context.env.ASSETS.fetch(context.req.raw)
      : context.json({ error: { code: "not_found", message: "Asset not found" } }, 404);
  });
  return app;
}

export const app = createApp();
export default app;
