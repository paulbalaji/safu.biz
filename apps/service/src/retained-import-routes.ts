import type { Context, Hono } from "hono";
import { z } from "zod";
import { parseProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS,
  parseRetainedImportPage,
  retainedCaptureIdSchema,
  retainedCaptureListSchema,
  retainedCaptureReadSchema,
  retainedImportObjectName,
  retainedImportScopeSchema,
  retainedPageQuerySchema,
  retainedProposalHashSchema,
  retainedTransactionQuerySchema,
  retainedTransactionReadSchema,
} from "@safu/core/retained-imports";
import type { ServiceBindings } from "./index.js";

type RetainedContext = Context<{ Bindings: ServiceBindings }>;
interface Options {
  chain(context: RetainedContext, chainId: number): unknown;
  isRequestError(error: unknown): boolean;
  run(
    context: RetainedContext,
    action: (signal: AbortSignal) => Promise<Response>,
  ): Promise<Response>;
}
const chain = z.string().regex(/^[1-9][0-9]{0,15}$/);
const offset = z.string().regex(/^(0|[1-9][0-9]?)$/);
const scopeQuery = z.strictObject({ chainId: chain, safe: z.string() });
const pageQuery = scopeQuery.extend({
  kind: z.enum(["pending", "history"]).optional(),
  offset: offset.optional(),
});
const transactionQuery = scopeQuery.extend({ offset: offset.optional() });
class InvalidRetainedResponse extends Error {}
function failure(status: number, code: string): Response {
  return Response.json(
    { error: { code, message: "Retained transaction evidence is unavailable." } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new InvalidRetainedResponse();
  const declared = response.headers.get("content-length");
  if (
    declared !== null &&
    (!/^[0-9]+$/.test(declared) || Number(declared) > RETAINED_IMPORT_LIMITS.responseBytes)
  ) {
    await response.body.cancel();
    throw new InvalidRetainedResponse();
  }
  const bytes = new Uint8Array(RETAINED_IMPORT_LIMITS.responseBytes);
  let size = 0;
  await response.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        if (chunk.byteLength > bytes.byteLength - size) throw new InvalidRetainedResponse();
        bytes.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    { signal },
  );
  signal.throwIfAborted();
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, size)),
  );
}

/** Public read-only observations. Caller paths, capabilities and source URLs never reach a writer. */
export function mountRetainedImportRoutes(
  app: Hono<{ Bindings: ServiceBindings }>,
  options: Options,
) {
  function read(context: RetainedContext, operation: "list" | "capture" | "transaction") {
    return options.run(context, async (signal) => {
      let reading = false;
      try {
        const raw = context.req.queries();
        if (Object.values(raw).some((values) => values.length !== 1))
          return failure(400, "invalid_retained_request");
        const parsed = (
          operation === "list" ? scopeQuery : operation === "capture" ? pageQuery : transactionQuery
        ).parse(context.req.query());
        const scope = retainedImportScopeSchema.parse({
          chainId: Number(parsed.chainId),
          safe: parsed.safe,
        });
        options.chain(context, scope.chainId);
        const query = new URLSearchParams({ chainId: String(scope.chainId), safe: scope.safe });
        let path = "/captures";
        if (operation === "capture") {
          path += `/${retainedCaptureIdSchema.parse(context.req.param("id"))}`;
          const source = pageQuery.parse(parsed);
          if (source.kind !== undefined || source.offset !== undefined) {
            const page = retainedPageQuerySchema.parse({
              kind: source.kind,
              offset: source.offset === undefined ? undefined : Number(source.offset),
            });
            query.set("kind", page.kind);
            query.set("offset", String(page.offset));
          }
        } else if (operation === "transaction") {
          path = `/transactions/${retainedProposalHashSchema.parse(context.req.param("hash"))}`;
          const source = transactionQuery.parse(parsed);
          const selected = retainedTransactionQuerySchema.parse({
            offset: source.offset === undefined ? undefined : Number(source.offset),
          });
          query.set("offset", String(selected.offset));
        }
        const namespace = context.env.SAFE_IMPORT_ARCHIVES;
        if (!namespace) return failure(503, "retained_import_unavailable");
        signal.throwIfAborted();
        reading = true;
        const response = await namespace
          .getByName(retainedImportObjectName(scope))
          .fetch(new Request(`https://retained.internal${path}?${query}`, { signal }));
        if (!response.ok) {
          await response.body?.cancel();
          return failure(
            [404, 410, 413].includes(response.status) ? response.status : 503,
            "retained_evidence_unavailable",
          );
        }
        const body = await boundedJson(response, signal);
        const result =
          operation === "list"
            ? retainedCaptureListSchema.parse(body)
            : operation === "capture"
              ? retainedCaptureReadSchema.parse(body)
              : retainedTransactionReadSchema.parse(body);
        if (result.scope.chainId !== scope.chainId || result.scope.safe !== scope.safe)
          throw new InvalidRetainedResponse();
        if ("capture" in result) {
          if (result.capture.captureId !== context.req.param("id"))
            throw new InvalidRetainedResponse();
          if (result.page) {
            const selected = pageQuery.parse(parsed);
            if (
              result.page.kind !== selected.kind ||
              result.page.offset !== Number(selected.offset ?? 0)
            )
              throw new InvalidRetainedResponse();
            parseRetainedImportPage(result.page);
          } else if ("kind" in parsed && parsed.kind !== undefined)
            throw new InvalidRetainedResponse();
        }
        if ("proposal" in result) {
          parseProposal(result.proposal);
          if (
            result.proposal.safeTxHash !== context.req.param("hash") ||
            result.offset !== Number(transactionQuery.parse(parsed).offset ?? 0)
          )
            throw new InvalidRetainedResponse();
        }
        signal.throwIfAborted();
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        if (options.isRequestError(error)) throw error;
        return failure(
          signal.aborted ? 504 : !reading && error instanceof z.ZodError ? 400 : 503,
          signal.aborted ? "retained_import_timeout" : "retained_import_unavailable",
        );
      }
    });
  }
  app.get("/api/retained-imports/captures", (context) => read(context, "list"));
  app.get("/api/retained-imports/captures/:id", (context) => read(context, "capture"));
  app.get("/api/retained-imports/transactions/:hash", (context) => read(context, "transaction"));
}
