import type { Context, Hono } from "hono";
import { keccak256, stringToHex } from "viem";
import { z } from "zod";
import {
  preparePublication,
  publicationRequestSchema,
  publisherDeploymentSchema,
  type PublisherDeployment,
} from "@safu/core/publication-coordination";
import { publicationJobScopeSchema } from "@safu/core/publication-jobs";
import {
  createPublicationClient,
  withPublicationOperation,
  type PublicationBackendClient,
} from "./publication-client.js";
import { recoverPublication, publicationRecoveryRequestSchema } from "./publication-recovery.js";
import { readMirroredPublication, publicationMirrorReferenceSchema } from "./publication-mirror.js";
import { publicationReceiptRequestSchema, readPublicationReceipt } from "./publication-receipt.js";
import type { ServiceBindings } from "./index.js";

type PublicationContext = Context<{ Bindings: ServiceBindings }>;
class InvalidPublicationRequest extends Error {}

interface RouteOptions {
  isRequestError(error: unknown): boolean;
  clientFactory?: (chain: { rpcUrl: string }, signal: AbortSignal) => PublicationBackendClient;
  chain(context: PublicationContext, chainId: number): { rpcUrl: string };
  readJson(request: Request): Promise<unknown>;
  run(
    context: PublicationContext,
    action: (signal: AbortSignal) => Promise<Response>,
  ): Promise<Response>;
}
const chainIdSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const jobIdSchema = z.uuid();
const deploymentsSchema = z.array(publisherDeploymentSchema).max(1);
const encoder = new TextEncoder();

function failure(code: string, status = 422): Response {
  return Response.json(
    {
      error: {
        code,
        message:
          "Publication evidence is unavailable. Existing proposal files and Safe execution are unaffected.",
      },
    },
    { status },
  );
}
function response(value: unknown): Response {
  const body = JSON.stringify(value);
  if (encoder.encode(body).byteLength > 1024 * 1024)
    return failure("publication_response_limit", 413);
  return new Response(body, {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
function query(context: PublicationContext, allowed: readonly string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, values] of Object.entries(context.req.queries())) {
    if (!allowed.includes(name) || values.length !== 1 || values[0] === undefined)
      throw new InvalidPublicationRequest("Invalid publication query");
    result[name] = values[0];
  }
  return result;
}

/** Local activation is deliberately separate from production's RPC catalog. */
export function localPublicationDeployments(bindings: ServiceBindings): PublisherDeployment[] {
  const source = bindings.SAFU_LOCAL_PUBLICATIONS_JSON;
  if (source === undefined) return [];
  if (source.length > 16_384) throw new Error("Invalid local publisher configuration");
  const deployments = deploymentsSchema.parse(JSON.parse(source));
  if (deployments.some((entry) => entry.chainId !== 31337))
    throw new Error("Only owned local publishers are enabled");
  return deployments;
}

export function mountPublicationRoutes(
  app: Hono<{ Bindings: ServiceBindings }>,
  options: RouteOptions,
) {
  const client =
    options.clientFactory ??
    ((chain: { rpcUrl: string }, signal: AbortSignal) =>
      createPublicationClient(chain.rpcUrl, signal));
  function selected(context: PublicationContext, chainId: number) {
    const deployment = localPublicationDeployments(context.env).find(
      (entry) => entry.chainId === chainId,
    );
    if (!deployment) return undefined;
    const chain = options.chain(context, chainId);
    const rpc = new URL(chain.rpcUrl);
    if (
      rpc.protocol !== "http:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(rpc.hostname) ||
      rpc.username ||
      rpc.password ||
      rpc.pathname !== "/" ||
      rpc.search ||
      rpc.hash
    )
      throw new Error("Publication RPC must be owned loopback development");
    return { deployment, rpcUrl: chain.rpcUrl };
  }
  function stub(context: PublicationContext, deployment: PublisherDeployment) {
    return context.env.PUBLICATION_DISCOVERY?.getByName(
      keccak256(stringToHex(JSON.stringify(deployment))),
    );
  }
  const guarded = (
    context: PublicationContext,
    action: (signal: AbortSignal) => Promise<Response>,
  ) =>
    options.run(context, async (signal) => {
      try {
        if (context.req.method === "POST" || context.req.method === "DELETE") {
          const origin = context.req.header("Origin");
          if (origin !== undefined && origin !== new URL(context.req.url).origin)
            throw new InvalidPublicationRequest("Invalid request origin");
          if (context.req.method === "POST") query(context, []);
        }
        return await action(signal);
      } catch (error) {
        if (options.isRequestError(error)) throw error;
        if (error instanceof z.ZodError || error instanceof InvalidPublicationRequest)
          return failure("invalid_publication_request", 400);
        return failure(
          signal.aborted ? "publication_timeout" : "publication_unavailable",
          signal.aborted ? 504 : 422,
        );
      }
    });

  app.get("/api/publications/config", (context) => {
    try {
      const q = query(context, ["chainId"]);
      const chainId = chainIdSchema.parse(q.chainId);
      const configuration = selected(context, chainId);
      return response({
        schemaVersion: "safu.publication-config.v1",
        mode: "local-only",
        deployment: configuration?.deployment ?? null,
        archiveAvailable: Boolean(
          configuration && context.env.PUBLICATION_ARCHIVE && context.env.PUBLICATION_DISCOVERY,
        ),
        discoveryAvailable: Boolean(
          configuration && context.env.PUBLICATION_DISCOVERY && context.env.PUBLICATION_ARCHIVE,
        ),
      });
    } catch {
      return failure("invalid_publication_configuration", 400);
    }
  });
  app.post("/api/publications/prepare", (context) =>
    guarded(context, async (signal) => {
      const input = publicationRequestSchema.parse(await options.readJson(context.req.raw));
      const configuration = selected(context, input.proposal.chainId);
      if (!configuration) return failure("publication_not_enabled", 404);
      return withPublicationOperation(
        async (operation) =>
          response(
            await preparePublication(
              input,
              configuration.deployment,
              client(configuration, operation),
              { signal: operation },
            ),
          ),
        signal,
      );
    }),
  );
  app.post("/api/publications/recover", (context) =>
    guarded(context, async (signal) => {
      const input = publicationRecoveryRequestSchema.parse(await options.readJson(context.req.raw));
      const configuration = selected(context, input.chainId);
      if (!configuration) return failure("publication_not_enabled", 404);
      return withPublicationOperation(
        async (operation) =>
          response(
            await recoverPublication(
              input,
              configuration.deployment,
              client(configuration, operation),
              { signal: operation },
            ),
          ),
        signal,
      );
    }),
  );
  app.post("/api/publications/receipt", (context) =>
    guarded(context, async (signal) => {
      const input = publicationReceiptRequestSchema.parse(await options.readJson(context.req.raw));
      const configuration = selected(context, input.proposal.chainId);
      if (!configuration) return failure("publication_not_enabled", 404);
      return withPublicationOperation(
        async (operation) =>
          response(
            await readPublicationReceipt(
              input,
              configuration.deployment,
              client(configuration, operation),
              { signal: operation },
            ),
          ),
        signal,
      );
    }),
  );
  app.post("/api/publications/retain", (context) =>
    guarded(context, async (signal) => {
      const input = publicationRecoveryRequestSchema.parse(await options.readJson(context.req.raw));
      const configuration = selected(context, input.chainId);
      if (!configuration || !context.env.PUBLICATION_ARCHIVE)
        return failure("publication_archive_not_enabled", 404);
      const target = stub(context, configuration.deployment);
      if (!target) return failure("publication_archive_not_enabled", 404);
      return target.fetch("https://publication/retain", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...configuration, request: input }),
        signal,
      });
    }),
  );
  app.get("/api/publications/mirror", (context) =>
    guarded(context, async (signal) => {
      const q = query(context, ["chainId", "envelopeHash", "evidenceHash"]);
      const chainId = chainIdSchema.parse(q.chainId);
      const configuration = selected(context, chainId);
      if (!configuration || !context.env.PUBLICATION_ARCHIVE)
        return failure("publication_archive_not_enabled", 404);
      const reference = publicationMirrorReferenceSchema.parse({
        envelopeHash: q.envelopeHash,
        evidenceHash: q.evidenceHash,
      });
      const candidate = await readMirroredPublication(reference, context.env.PUBLICATION_ARCHIVE, {
        signal,
      });
      if (candidate.status === "missing") return failure("publication_archive_missing", 404);
      if (candidate.proposal.chainId !== chainId)
        return failure("publication_archive_scope_mismatch");
      return response(candidate);
    }),
  );
  app.post("/api/publications/jobs", (context) =>
    guarded(context, async (signal) => {
      const scope = publicationJobScopeSchema.parse(await options.readJson(context.req.raw));
      const configuration = selected(context, scope.chainId);
      if (!configuration || !context.env.PUBLICATION_ARCHIVE)
        return failure("publication_discovery_not_enabled", 404);
      const target = stub(context, configuration.deployment);
      if (!target) return failure("publication_discovery_not_enabled", 404);
      return target.fetch("https://publication/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...configuration, scope }),
        signal,
      });
    }),
  );
  for (const method of ["get", "delete"] as const) {
    app[method]("/api/publications/jobs/:id", (context) =>
      guarded(context, async (signal) => {
        const q = query(context, method === "get" ? ["chainId", "offset"] : ["chainId"]);
        const id = jobIdSchema.parse(context.req.param("id"));
        const chainId = chainIdSchema.parse(q.chainId);
        const offset = z.coerce
          .number()
          .int()
          .min(0)
          .max(64)
          .parse(q.offset ?? "0");
        const configuration = selected(context, chainId);
        if (!configuration) return failure("publication_discovery_not_enabled", 404);
        const target = stub(context, configuration.deployment);
        if (!target) return failure("publication_discovery_not_enabled", 404);
        return target.fetch(
          `https://publication/${method === "get" ? "read" : "cancel"}?id=${id}${method === "get" ? `&offset=${offset}` : ""}`,
          { method: method === "get" ? "GET" : "DELETE", signal },
        );
      }),
    );
  }
}
