import { z } from "zod";
import type { Hono } from "hono";
import {
  createProposal,
  safeTransactionSchema,
  assertSafeEoaSignature,
  nativeExecutedTransactionDetailSchema,
} from "@safu/core";
import { nativeExecutedTransactionDetail } from "./native-execution-detail.js";
import {
  nativeCoordinationScopeSchema,
  nativeCoordinationSubmissionSchema,
  nativeCoordinationConfirmationSchema,
  nativeCoordinationQuerySchema,
  nativeCoordinationRecordSchema,
  nativeCoordinationListSchema,
  nativeCoordinationWriteSchema,
  nativeExecutionAttachmentSchema,
  nativeExecutionAttachmentResultSchema,
  NATIVE_COORDINATION_LIMITS as LIMITS,
  type NativeCoordinationScope,
  type NativeCoordinationRecord,
} from "@safu/core/native-coordination";
import { ApiError } from "./service-rpc.js";
import { readJson } from "./request-body.js";
import {
  nativeCoordinationStore,
  NativeCoordinationFailure,
  NativeCoordinationAdmissionFailure,
  type NativeCoordinationDatabase,
} from "./native-coordination-store.js";
import {
  NATIVE_SAFE_INFO_BYTES,
  NATIVE_SAFE_INFO_ENVELOPE_BYTES,
  parseNativeSafeInfoEnvelope,
} from "./native-safe-info.js";
import type { ServiceBindings } from "./index.js";

export const NATIVE_COORDINATION_NAME = "native-coordination-v1";
export interface NativeBindings {
  SAFU_NATIVE_COORDINATION_ENABLED?: string;
  SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED?: string;
  SAFU_NATIVE_COORDINATION_SCOPES_JSON?: string;
  SAFU_NATIVE_EXECUTION_PROFILE?: string;
  NATIVE_COORDINATION_API_KEY?: string;
  NATIVE_COORDINATION?: { getByName(name: string): { fetch(request: Request): Promise<Response> } };
}
export type NativeCredentialEqual = (left: Uint8Array, right: Uint8Array) => boolean;
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const rateSchema = z.strictObject({ start: integer, count: integer.max(30) });
const day = 86_400_000;
const deadlineHeader = "x-safu-native-deadline";
const signatureHeader = "x-safu-native-owner-signature";
const compatPrefix =
  /^\/api\/native\/compat\/v1\/chains\/([1-9][0-9]{0,15})\/safes\/(0x[0-9a-fA-F]{40})\/api(\/.*)$/;
const signatureSchema = nativeCoordinationSubmissionSchema.shape.confirmation.shape.signature;
const compatConfirmationSchema = z.strictObject({ signature: signatureSchema });
const compatSubmissionSchema = z.strictObject({
  ...safeTransactionSchema.shape,
  nonce: z.union([
    safeTransactionSchema.shape.nonce,
    z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(String),
  ]),
  contractTransactionHash: nativeCoordinationConfirmationSchema.shape.safeTxHash,
  sender: nativeCoordinationSubmissionSchema.shape.confirmation.shape.owner,
  signature: signatureSchema,
});
function isCompat(request: Request) {
  return new URL(request.url).pathname.startsWith("/api/native/compat/");
}
function compatFailure(status: number, code: string) {
  const response = failure(status, code);
  return new Response(
    JSON.stringify({
      code,
      detail:
        code === "native_compat_unsupported"
          ? "Transaction detail, pending lists and next nonce are unavailable; use native retained-record reads."
          : "Native owner API request failed.",
    }),
    { status, headers: response.headers },
  );
}
function compatibilityRoute(
  request: Request,
  scopes: NativeCoordinationScope[],
  url: URL,
  executionProfile: boolean,
) {
  const matched = compatPrefix.exec(url.pathname);
  if (!matched) throw new ApiError(404, "native_route", "Unavailable");
  const scope = nativeCoordinationScopeSchema.parse({
    chainId: Number(matched[1]),
    safe: matched[2],
  });
  if (!scopes.some((allowed) => sameScope(allowed, scope)))
    throw new ApiError(403, "native_scope", "Forbidden");
  const path = matched[3] ?? "";
  const safePath = /^\/(v1|v2)\/safes\/(0x[0-9a-fA-F]{40})\/(multisig-transactions\/)?$/.exec(path);
  const hashPath = /^\/(v1|v2)\/multisig-transactions\/(0x[0-9a-f]{64})\/(confirmations\/)?$/.exec(
    path,
  );
  if (safePath) {
    const nested = nativeCoordinationScopeSchema.parse({
      chainId: scope.chainId,
      safe: safePath[2],
    });
    if (!sameScope(nested, scope)) throw new ApiError(400, "native_identity", "Invalid request");
  }
  const proposalPath = safePath?.[1] === "v2" && Boolean(safePath[3]);
  const infoPath = safePath?.[1] === "v1" && !safePath[3];
  const confirmationPath = hashPath?.[1] === "v1" && Boolean(hashPath[3]);
  const detailPath = hashPath?.[1] === "v2" && !hashPath[3];
  if (!proposalPath && !infoPath && !confirmationPath && !detailPath)
    throw new ApiError(404, "native_route", "Unavailable");
  const kind =
    request.method === "POST" && proposalPath
      ? "submit"
      : request.method === "POST" && confirmationPath
        ? "confirmSignature"
        : request.method === "GET" && confirmationPath
          ? "detail"
          : request.method === "GET" && infoPath
            ? "safeInfo"
            : request.method === "GET" && detailPath && executionProfile
              ? "executedDetail"
              : request.method === "GET"
                ? "unsupported"
                : undefined;
  if (!kind) throw new ApiError(405, "native_method", "Invalid method");
  const values = Object.fromEntries(url.searchParams);
  const pendingKeys = [
    "executed",
    "nonce__gte",
    "has_confirmations",
    "ordering",
    "limit",
    "offset",
  ];
  if (
    [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1) ||
    Object.keys(values).some(
      (key) => kind !== "unsupported" || !proposalPath || !pendingKeys.includes(key),
    )
  )
    throw new ApiError(400, "native_query", "Invalid query");
  if (
    (values.executed !== undefined && values.executed !== "false") ||
    (values.has_confirmations !== undefined &&
      !["true", "false"].includes(values.has_confirmations)) ||
    (values.ordering !== undefined &&
      !["nonce", "-nonce", "submissionDate", "-submissionDate"].includes(values.ordering))
  )
    throw new ApiError(400, "native_query", "Invalid query");
  try {
    if (values.nonce__gte !== undefined) safeTransactionSchema.shape.nonce.parse(values.nonce__gte);
    if (values.limit !== undefined)
      z.string()
        .regex(/^[1-9][0-9]{0,2}$/)
        .refine((value) => Number(value) <= 100)
        .parse(values.limit);
    if (values.offset !== undefined)
      z.string()
        .regex(/^(0|[1-9][0-9]{0,15})$/)
        .refine((value) => Number.isSafeInteger(Number(value)))
        .parse(values.offset);
  } catch {
    throw new ApiError(400, "native_query", "Invalid query");
  }
  return {
    scope,
    hash: hashPath?.[2],
    kind,
    query: undefined,
    compat:
      kind === "submit"
        ? "propose"
        : kind === "confirmSignature"
          ? "confirm"
          : kind === "detail"
            ? "confirmations"
            : kind === "safeInfo"
              ? "safeInfo"
              : "unsupported",
  };
}
/** Retained admission history only, never current owners, quorum or execution evidence. */
function compatibilityConfirmations(record: NativeCoordinationRecord) {
  return {
    count: record.confirmations.length,
    results: record.confirmations.map(({ owner, signature, confirmedAt }) => {
      assertSafeEoaSignature(signature);
      const date = new Date(confirmedAt);
      if (!Number.isFinite(date.getTime()))
        throw new ApiError(503, "native_response", "Unavailable");
      return {
        owner,
        submissionDate: date.toISOString(),
        signature,
        // Safe wire v classifies the signature, not the originating wallet method.
        signatureType: ["1f", "20"].includes(signature.slice(-2)) ? "ETH_SIGN" : "EOA",
      };
    }),
  };
}
function compatibilitySubmission(value: unknown, scope: NativeCoordinationScope) {
  const { contractTransactionHash, sender, signature, ...transaction } =
    compatSubmissionSchema.parse(value);
  const proposal = createProposal({ ...scope, transaction });
  if (proposal.safeTxHash !== contractTransactionHash)
    throw new ApiError(400, "native_identity", "Invalid request");
  return nativeCoordinationSubmissionSchema.parse({
    schemaVersion: "safu.native-submit.v1",
    proposal,
    confirmation: { owner: sender, signature },
  });
}
const prefix =
  /^\/api\/native\/v1\/chains\/([1-9][0-9]{0,15})\/safes\/(0x[0-9a-fA-F]{40})\/proposals(?:\/(0x[0-9a-f]{64})(\/(?:confirmations|execution-reference))?)?$/;
function failure(status: number, code: string) {
  return Response.json(
    { error: { code, message: "Native coordination request failed." } },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(status === 401 ? { "WWW-Authenticate": 'Bearer realm="native-coordination"' } : {}),
      },
    },
  );
}
function keyBytes(value: string | undefined) {
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value))
    throw new ApiError(503, "native_configuration", "Unavailable");
  const bytes = Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/") + "="), (c) =>
    c.charCodeAt(0),
  );
  if (
    bytes.length !== 32 ||
    btoa(String.fromCharCode(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "") !== value
  )
    throw new ApiError(503, "native_configuration", "Unavailable");
  return bytes;
}
function runtimeEqual(left: Uint8Array, right: Uint8Array) {
  if (typeof crypto.subtle.timingSafeEqual !== "function")
    throw new ApiError(503, "native_configuration", "Unavailable");
  return crypto.subtle.timingSafeEqual(left, right);
}
function authorize(request: Request, env: NativeBindings, equal: NativeCredentialEqual) {
  if (isCompat(request) && env.SAFU_NATIVE_COORDINATION_OWNER_API_ENABLED !== "1")
    throw new ApiError(404, "native_unavailable", "Unavailable");
  if (env.SAFU_NATIVE_COORDINATION_ENABLED !== "1")
    throw new ApiError(404, "native_unavailable", "Unavailable");
  const source = env.SAFU_NATIVE_COORDINATION_SCOPES_JSON;
  if (!env.NATIVE_COORDINATION || !source || new TextEncoder().encode(source).length > 4096)
    throw new ApiError(503, "native_configuration", "Unavailable");
  const expected = keyBytes(env.NATIVE_COORDINATION_API_KEY);
  let scopes: NativeCoordinationScope[];
  try {
    scopes = z.array(nativeCoordinationScopeSchema).min(1).max(16).parse(JSON.parse(source));
  } catch {
    throw new ApiError(503, "native_configuration", "Unavailable");
  }
  if (new Set(scopes.map((scope) => `${scope.chainId}:${scope.safe}`)).size !== scopes.length)
    throw new ApiError(503, "native_configuration", "Unavailable");
  const authorization = request.headers.get("authorization");
  if (!authorization || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization))
    throw new ApiError(401, "native_unauthorized", "Unauthorized");
  let actual: Uint8Array;
  try {
    actual = keyBytes(authorization.slice(7));
  } catch {
    throw new ApiError(401, "native_unauthorized", "Unauthorized");
  }
  if (!equal(actual, expected)) throw new ApiError(401, "native_unauthorized", "Unauthorized");
  return scopes;
}
function route(request: Request, scopes: NativeCoordinationScope[], executionProfile = false) {
  const url = new URL(request.url);
  if (url.pathname.length > 512 || url.search.length > 2048)
    throw new ApiError(400, "native_request", "Invalid request");
  if (isCompat(request)) return compatibilityRoute(request, scopes, url, executionProfile);
  const matched = prefix.exec(url.pathname);
  if (!matched) throw new ApiError(404, "native_route", "Unavailable");
  const scope = nativeCoordinationScopeSchema.parse({
    chainId: Number(matched[1]),
    safe: matched[2],
  });
  if (!scopes.some((allowed) => allowed.chainId === scope.chainId && allowed.safe === scope.safe))
    throw new ApiError(403, "native_scope", "Forbidden");
  const hash = matched[3];
  const kind =
    request.method === "GET"
      ? hash && !matched[4]
        ? "detail"
        : !hash
          ? "list"
          : undefined
      : request.method === "POST"
        ? !hash
          ? "submit"
          : matched[4] === "/confirmations"
            ? "confirm"
            : matched[4] === "/execution-reference"
              ? executionProfile
                ? "attachExecutionReference"
                : "unsupported"
              : undefined
        : undefined;
  if (!kind) throw new ApiError(405, "native_method", "Invalid method");
  const values = Object.fromEntries(url.searchParams);
  if (
    [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length !== 1) ||
    Object.keys(values).some(
      (key) => kind !== "list" || !["nonceGte", "limit", "cursor"].includes(key),
    )
  )
    throw new ApiError(400, "native_query", "Invalid query");
  let query;
  if (kind === "list") {
    const limit = values.limit;
    if (limit !== undefined && !/^[1-9][0-9]{0,2}$/.test(limit))
      throw new ApiError(400, "native_query", "Invalid query");
    try {
      query = nativeCoordinationQuerySchema.parse({
        scope,
        ...(values.nonceGte === undefined ? {} : { nonceGte: values.nonceGte }),
        ...(limit === undefined ? {} : { limit: Number(limit) }),
        ...(values.cursor === undefined ? {} : { cursor: JSON.parse(values.cursor) }),
      });
    } catch {
      throw new ApiError(400, "native_query", "Invalid query");
    }
  }
  return { scope, hash, kind, query, compat: undefined };
}
function sameScope(left: NativeCoordinationScope, right: NativeCoordinationScope) {
  return left.chainId === right.chainId && left.safe === right.safe;
}
function boundedResponse(value: unknown, maximum: number, status = 200) {
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).length > maximum)
    throw new ApiError(503, "native_response", "Unavailable");
  return new Response(text, {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function caught(error: unknown, signal?: AbortSignal, committed = false, respond = failure) {
  if (committed) return respond(signal?.aborted ? 504 : 503, "native_commit_uncertain");
  if (signal?.aborted) return respond(504, "native_timeout");
  if (error instanceof NativeCoordinationAdmissionFailure)
    return respond(422, "native_confirmation_invalid");
  if (error instanceof ApiError || error instanceof NativeCoordinationFailure)
    return respond(error.status, error.code);
  if (error instanceof z.ZodError) return respond(400, "native_request");
  return respond(503, "native_unavailable");
}

/** Node-testable actual HTTP owner; the native wrapper alone supplies SQL, alarms and RPC. */
export class NativeCoordinationController {
  private active = 0;
  private alarmRepair: Promise<void> | undefined;
  private store: ReturnType<typeof nativeCoordinationStore> | undefined;
  constructor(
    private readonly database: NativeCoordinationDatabase,
    private readonly env: NativeBindings,
    private readonly options: {
      now: () => number;
      inspect: Parameters<typeof nativeCoordinationStore>[1]["inspect"];
      verifyExecution: Parameters<typeof nativeCoordinationStore>[1]["verifyExecution"];
      readSafeInfo: (scope: NativeCoordinationScope, signal: AbortSignal) => Promise<unknown>;
      equal?: NativeCredentialEqual;
      alarms: {
        get(): Promise<number | null>;
        set(at: number): Promise<void>;
        delete(): Promise<void>;
      };
    },
  ) {}
  private storage() {
    if (!this.store) {
      const store = nativeCoordinationStore(this.database, this.options);
      this.database.sql.exec(
        "CREATE TABLE IF NOT EXISTS native_http_rate (id INTEGER PRIMARY KEY CHECK(id=1), start INTEGER NOT NULL, count INTEGER NOT NULL)",
      );
      this.store = store;
    }
    return this.store;
  }
  private attempt() {
    try {
      this.database.transactionSync(() => {
        const time = integer.parse(this.options.now());
        const row = this.database.sql
          .exec("SELECT start,count FROM native_http_rate WHERE id=1")
          .toArray()[0];
        const previous = row ? rateSchema.parse(row) : undefined;
        if (previous && time < previous.start)
          throw new ApiError(503, "native_clock", "Unavailable");
        const current =
          previous && time - previous.start < 60_000 ? previous : { start: time, count: 0 };
        if (current.count >= 30)
          throw new ApiError(429, "native_rate_limited", "Too many requests");
        this.database.sql.exec(
          "INSERT INTO native_http_rate VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET start=excluded.start,count=excluded.count",
          current.start,
          current.count + 1,
        );
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(503, "native_storage", "Unavailable");
    }
  }
  async fetch(request: Request): Promise<Response> {
    let signal: AbortSignal | undefined;
    let committed = false;
    try {
      const selected = route(
        request,
        authorize(request, this.env, this.options.equal ?? runtimeEqual),
        this.env.SAFU_NATIVE_EXECUTION_PROFILE === "owned-geth-path-v7" ||
          this.env.SAFU_NATIVE_EXECUTION_PROFILE === "owned-geth-path-safe130l2-v1",
      );
      if (selected.kind === "unsupported") return failure(501, "native_compat_unsupported");
      const rawDeadline = request.headers.get(deadlineHeader);
      if (!rawDeadline || !/^[0-9]{1,16}$/.test(rawDeadline))
        throw new ApiError(400, "native_deadline", "Invalid request");
      const deadline = Number(rawDeadline),
        remaining = deadline - this.options.now();
      if (!Number.isSafeInteger(deadline) || remaining <= 0 || remaining > 10_000)
        throw new ApiError(504, "native_timeout", "Timed out");
      signal = AbortSignal.any([request.signal, AbortSignal.timeout(remaining)]);
      signal.throwIfAborted();
      const store = this.storage();
      this.attempt();
      if (this.active >= 2) throw new ApiError(429, "native_busy", "Busy");
      this.active++;
      const actionSignal = signal;
      const bodyResponse = new AbortController();
      const action = (async () => {
        await this.repairAlarm(actionSignal);
        actionSignal.throwIfAborted();
        if (selected.kind === "safeInfo") {
          const value = parseNativeSafeInfoEnvelope(
            await this.options.readSafeInfo(selected.scope, actionSignal),
            selected.scope,
          );
          actionSignal.throwIfAborted();
          return boundedResponse(value, NATIVE_SAFE_INFO_ENVELOPE_BYTES);
        }
        if (selected.kind === "executedDetail") {
          const { record, verified } = await store.verifyExistingExecution(
            selected.scope,
            selected.hash,
            actionSignal,
          );
          return boundedResponse(
            nativeExecutedTransactionDetail(record, verified, actionSignal),
            16384,
          );
        }
        if (selected.kind === "detail")
          return boundedResponse(
            nativeCoordinationRecordSchema.parse(
              store.get(selected.scope, selected.hash, actionSignal),
            ),
            LIMITS.recordBytes,
          );
        if (selected.kind === "list")
          return boundedResponse(
            nativeCoordinationListSchema.parse(store.list(selected.query, actionSignal)),
            64 * 1024,
          );
        let input: unknown;
        const bodySignal = AbortSignal.any([actionSignal, bodyResponse.signal]);
        const bodyTimer = setTimeout(() => {
          const error = new ApiError(400, "body_timeout", "Request body did not complete");
          // Respond independently of raw pipe cancellation. This action still owns
          // its permit until readJson/stream cleanup actually settles below.
          bodyResponse.abort(error);
        }, 5000);
        try {
          const value =
            selected.kind === "attachExecutionReference"
              ? await readJson(request, bodySignal, 4096)
              : await readJson(request, bodySignal);
          bodySignal.throwIfAborted();
          input =
            selected.compat === "propose"
              ? compatibilitySubmission(value, selected.scope)
              : selected.compat === "confirm"
                ? compatConfirmationSchema.parse(value)
                : selected.kind === "attachExecutionReference"
                  ? nativeExecutionAttachmentSchema.parse(value)
                  : selected.kind === "submit"
                    ? nativeCoordinationSubmissionSchema.parse(value)
                    : nativeCoordinationConfirmationSchema.parse(value);
        } catch (error) {
          if (
            error instanceof ApiError &&
            (error.code === "content_type" || error.code === "body_too_large") &&
            request.body &&
            !request.bodyUsed &&
            !request.body.locked
          ) {
            // Return the refusal now; retain the raw permit through cancellation settlement.
            bodyResponse.abort(error);
            await request.body.cancel(error);
          }
          if (error instanceof z.ZodError)
            throw new ApiError(400, "native_request", "Invalid request");
          throw error;
        } finally {
          clearTimeout(bodyTimer);
        }
        if (selected.kind === "attachExecutionReference") {
          const attachment = nativeExecutionAttachmentSchema.parse(input);
          if (
            !sameScope(attachment.scope, selected.scope) ||
            attachment.safeTxHash !== selected.hash
          )
            throw new ApiError(400, "native_identity", "Invalid request");
          const result = await store.attachExecutionReference(attachment, actionSignal);
          committed = true;
          await this.repairAlarm(actionSignal);
          actionSignal.throwIfAborted();
          return boundedResponse(result, 4096, result.created ? 201 : 200);
        }
        const submission =
          selected.kind === "submit" ? nativeCoordinationSubmissionSchema.parse(input) : undefined;
        const confirmation =
          selected.kind === "confirm"
            ? nativeCoordinationConfirmationSchema.parse(input)
            : undefined;
        if (
          (submission && !sameScope(submission.proposal, selected.scope)) ||
          (confirmation &&
            (!sameScope(confirmation.scope, selected.scope) ||
              confirmation.safeTxHash !== selected.hash))
        )
          throw new ApiError(400, "native_identity", "Invalid request");
        const signatureOnly =
          selected.compat === "confirm" ? compatConfirmationSchema.parse(input) : undefined;
        actionSignal.throwIfAborted();
        const result = submission
          ? await store.submit(submission, actionSignal)
          : signatureOnly
            ? await store.confirmSignature(
                {
                  scope: selected.scope,
                  safeTxHash: selected.hash,
                  signature: signatureOnly.signature,
                },
                actionSignal,
              )
            : await store.confirm(confirmation, actionSignal);
        committed = true;
        // Canonical SQL is committed. Alarm/delivery failure is an uncertain response,
        // never evidence that the signed record was not retained. Exact retry repairs it.
        await this.repairAlarm(actionSignal);
        actionSignal.throwIfAborted();
        const response = boundedResponse(
          nativeCoordinationWriteSchema.parse(result),
          LIMITS.recordBytes + 4096,
          result.created ? 201 : 200,
        );
        if (signatureOnly) response.headers.set(signatureHeader, signatureOnly.signature);
        return response;
      })()
        .catch((error: unknown) => {
          if (error instanceof z.ZodError) throw new ApiError(503, "native_storage", "Unavailable");
          throw error;
        })
        .finally(() => {
          this.active--;
        });
      return await new Promise<Response>((resolve, reject) => {
        const abort = () => reject(actionSignal.reason);
        const bodyAbort = () => reject(bodyResponse.signal.reason);
        actionSignal.addEventListener("abort", abort, { once: true });
        bodyResponse.signal.addEventListener("abort", bodyAbort, { once: true });
        if (actionSignal.aborted) abort();
        if (bodyResponse.signal.aborted) bodyAbort();
        action.then(resolve, reject).finally(() => {
          actionSignal.removeEventListener("abort", abort);
          bodyResponse.signal.removeEventListener("abort", bodyAbort);
        });
      });
    } catch (error) {
      return caught(error, signal, committed);
    }
  }
  private async repairAlarm(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    // A prior cleanup can delete an alarm while this request commits a new row.
    // Recheck after it settles; merely sharing its stale result could lose the new alarm.
    if (this.alarmRepair) {
      await this.alarmRepair;
      return this.repairAlarm(signal);
    }
    const row = this.database.sql
      .exec("SELECT records FROM native_coordination_meta WHERE id=1")
      .toArray()[0];
    if (z.object({ records: integer }).parse(row).records === 0) return;
    this.alarmRepair = (async () => {
      const existing = await this.options.alarms.get();
      signal.throwIfAborted();
      if (existing === null) await this.options.alarms.set(this.options.now() + day);
    })().finally(() => {
      this.alarmRepair = undefined;
    });
    await this.alarmRepair;
    signal.throwIfAborted();
  }
  async alarm() {
    // No unbounded queue of alarm callbacks behind a noncooperative storage promise.
    if (this.alarmRepair) throw new Error("Native alarm work is still active");
    this.alarmRepair = (async () => {
      const result = this.storage().cleanup(AbortSignal.timeout(10_000));
      if (!result.remaining) {
        await this.options.alarms.delete();
        return;
      }
      const row = this.database.sql
        .exec("SELECT MIN(expires_at) AS expiry FROM native_coordination_proposals")
        .toArray()[0];
      const expiry = z.object({ expiry: integer }).parse(row).expiry;
      const now = this.options.now();
      await this.options.alarms.set(
        Math.max(now + 60_000, Math.min(now + day, expiry + LIMITS.expiredIdentityMs)),
      );
    })().finally(() => {
      this.alarmRepair = undefined;
    });
    const pending = this.alarmRepair;
    const signal = AbortSignal.timeout(10_000);
    await new Promise<void>((resolve, reject) => {
      const abort = () => {
        signal.removeEventListener("abort", abort);
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }
}

export function mountNativeCoordinationRoutes(
  app: Hono<{ Bindings: ServiceBindings }>,
  options: {
    now: () => number;
    equal?: NativeCredentialEqual;
    run: (
      context: import("hono").Context<{ Bindings: ServiceBindings }>,
      action: (signal: AbortSignal) => Promise<Response>,
    ) => Promise<Response>;
  },
) {
  app.all("/api/native/*", async (context) => {
    const formatFailure = isCompat(context.req.raw) ? compatFailure : failure;
    const deadline = options.now() + 10_000;
    try {
      const selected = route(
        context.req.raw,
        authorize(context.req.raw, context.env, options.equal ?? runtimeEqual),
        context.env.SAFU_NATIVE_EXECUTION_PROFILE === "owned-geth-path-v7" ||
          context.env.SAFU_NATIVE_EXECUTION_PROFILE === "owned-geth-path-safe130l2-v1",
      );
      if (selected.kind === "unsupported") return formatFailure(501, "native_compat_unsupported");
      const namespace = context.env.NATIVE_COORDINATION;
      if (!namespace) throw new ApiError(503, "native_configuration", "Unavailable");
      return await options.run(context, async (signal) => {
        signal.throwIfAborted();
        const headers = new Headers();
        for (const name of ["authorization", "content-type", "content-length"]) {
          const value = context.req.header(name);
          if (value !== undefined) headers.set(name, value);
        }
        headers.set(deadlineHeader, String(deadline));
        const response = await namespace
          .getByName(NATIVE_COORDINATION_NAME)
          .fetch(new Request(context.req.raw, { headers, signal }));
        try {
          const maximum =
            selected.kind === "safeInfo"
              ? NATIVE_SAFE_INFO_ENVELOPE_BYTES
              : selected.kind === "executedDetail"
                ? 16384
                : selected.kind === "attachExecutionReference"
                  ? 4096
                  : selected.kind === "list"
                    ? 64 * 1024
                    : LIMITS.recordBytes + 4096;
          const body = await readJson(response, signal, maximum);
          if (!response.ok) {
            if (selected.compat && response.headers.has(signatureHeader))
              throw new ApiError(503, "native_response", "Unavailable");
            const parsed = z
              .strictObject({
                error: z.strictObject({
                  code: z
                    .string()
                    .regex(
                      /^(?:native_[a-z_]{1,48}|content_type|body_too_large|body_timeout|invalid_json)$/,
                    ),
                  message: z.string().max(128),
                }),
              })
              .parse(body);
            return formatFailure(
              [400, 401, 403, 404, 405, 409, 410, 413, 415, 422, 429, 501, 503, 504].includes(
                response.status,
              )
                ? response.status
                : 503,
              parsed.error.code,
            );
          }
          if (selected.compat && ![200, 201].includes(response.status))
            throw new ApiError(503, "native_response", "Unavailable");
          if (selected.kind === "safeInfo") {
            if (
              response.status !== 200 ||
              response.headers.has(signatureHeader) ||
              response.headers.get("Cache-Control") !== "no-store" ||
              response.headers.get("X-Content-Type-Options") !== "nosniff"
            )
              throw new ApiError(503, "native_response", "Unavailable");
            const value = parseNativeSafeInfoEnvelope(body, selected.scope);
            signal.throwIfAborted();
            return boundedResponse(value.info, NATIVE_SAFE_INFO_BYTES);
          }
          if (selected.kind === "executedDetail") {
            if (
              response.status !== 200 ||
              response.headers.has(signatureHeader) ||
              response.headers.get("Cache-Control") !== "no-store" ||
              response.headers.get("X-Content-Type-Options") !== "nosniff"
            )
              throw new ApiError(503, "native_response", "Unavailable");
            const detail = nativeExecutedTransactionDetailSchema.parse(body);
            const canonical = createProposal({
              chainId: selected.scope.chainId,
              safe: detail.safe,
              transaction: {
                to: detail.to,
                value: detail.value,
                data: detail.data,
                operation: detail.operation,
                safeTxGas: detail.safeTxGas,
                baseGas: detail.baseGas,
                gasPrice: detail.gasPrice,
                gasToken: detail.gasToken,
                refundReceiver: detail.refundReceiver,
                nonce: detail.nonce,
              },
            });
            if (
              detail.safe !== selected.scope.safe ||
              detail.safeTxHash !== selected.hash ||
              canonical.safeTxHash !== selected.hash
            )
              throw new ApiError(503, "native_response", "Unavailable");
            signal.throwIfAborted();
            return boundedResponse(detail, 16384);
          }
          if (selected.kind === "attachExecutionReference") {
            if (![200, 201].includes(response.status) || response.headers.has(signatureHeader))
              throw new ApiError(503, "native_response", "Unavailable");
            const result = nativeExecutionAttachmentResultSchema.parse(body);
            if (
              response.status !== (result.created ? 201 : 200) ||
              !sameScope(result.scope, selected.scope) ||
              result.safeTxHash !== selected.hash
            )
              throw new ApiError(503, "native_response", "Unavailable");
            signal.throwIfAborted();
            return boundedResponse(result, 4096, response.status);
          }
          const value =
            selected.kind === "list"
              ? nativeCoordinationListSchema.parse(body)
              : selected.kind === "detail"
                ? nativeCoordinationRecordSchema.parse(body)
                : nativeCoordinationWriteSchema.parse(body);
          const record = "record" in value ? value.record : "proposal" in value ? value : undefined;
          if (
            (record &&
              (!sameScope(record.proposal, selected.scope) ||
                (selected.hash && record.proposal.safeTxHash !== selected.hash))) ||
            ("scope" in value && !sameScope(value.scope, selected.scope))
          )
            throw new ApiError(503, "native_response", "Unavailable");
          signal.throwIfAborted();
          if (selected.compat === "propose") {
            if (response.headers.has(signatureHeader))
              throw new ApiError(503, "native_response", "Unavailable");
            return new Response(null, {
              status: 201,
              headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
            });
          }
          if (selected.compat === "confirm") {
            const signature = signatureSchema.parse(response.headers.get(signatureHeader));
            assertSafeEoaSignature(signature);
            const write = nativeCoordinationWriteSchema.parse(value);
            if (
              !write.record.confirmations.some(
                (confirmation) => confirmation.signature === signature,
              )
            )
              throw new ApiError(503, "native_response", "Unavailable");
            return boundedResponse({ signature }, 4096, 201);
          }
          if (selected.compat === "confirmations") {
            if (response.status !== 200 || response.headers.has(signatureHeader) || !record)
              throw new ApiError(503, "native_response", "Unavailable");
            return boundedResponse(compatibilityConfirmations(record), maximum);
          }
          return boundedResponse(value, maximum, response.status);
        } catch {
          signal.throwIfAborted();
          throw new ApiError(503, "native_response", "Unavailable");
        }
      });
    } catch (error) {
      return caught(error, undefined, false, formatFailure);
    }
  });
}
