import {
  normalizeSafeImportPage,
  normalizeSafeImportTransaction,
  safeImportTransactionSchema,
  safeImportTransactionQuerySchema,
  type SafeImportTransaction,
  type SafeImportTransactionQuery,
  SAFE_IMPORT_LIMITS,
  safeImportPageSchema,
  safeImportQuerySchema,
  type SafeImportPage,
  type SafeImportQuery,
} from "@safu/core/safe-import";

export function emptySafeImportPage(
  query: SafeImportQuery,
  status: Exclude<SafeImportPage["status"], "ok">,
  retrievedAt: string,
): SafeImportPage {
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...query,
    source: "safe-transaction-service",
    retrievedAt,
    status,
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
}

/** One fixed Safe source read; no RPC, redirects, retry, or authority observation. */
export async function readSafeImportPage(input: {
  query: SafeImportQuery;
  prefix: string;
  signal: AbortSignal;
  fetcher: typeof fetch;
  apiKey?: string;
  retrievedAt: string;
  nonceFloor?: string;
}): Promise<SafeImportPage> {
  const query = safeImportQuerySchema.parse(input.query);
  const retrievedAt = input.retrievedAt;
  const nonceFloor = safeImportPageSchema.shape.nonceFloor.parse(input.nonceFloor);
  if (nonceFloor !== undefined && (query.kind !== "pending" || query.offset !== 0))
    throw new Error("A nonce floor requires a pending head observation");
  const basis = nonceFloor === undefined ? {} : { nonceFloor };
  const empty = (status: Exclude<SafeImportPage["status"], "ok"> = "unavailable") =>
    safeImportPageSchema.parse({ ...emptySafeImportPage(query, status, retrievedAt), ...basis });
  if (
    input.signal.aborted ||
    !/^[a-z0-9-]{1,40}$/.test(input.prefix) ||
    (input.apiKey !== undefined && !/^[A-Za-z0-9._-]{1,4096}$/.test(input.apiKey))
  )
    return empty();
  const url = new URL(
    `https://api.safe.global/tx-service/${input.prefix}/api/v2/safes/${query.safe}/multisig-transactions/`,
  );
  url.search = new URLSearchParams({
    executed: String(query.kind === "history"),
    ordering: query.kind === "history" ? "-nonce,-created" : "nonce,created",
    trusted: "true",
    limit: String(SAFE_IMPORT_LIMITS.pageSize),
    offset: String(query.offset),
  }).toString();
  if (nonceFloor !== undefined) url.searchParams.set("nonce__gte", nonceFloor);
  return readSafeSource(input, url, empty, (raw) => {
    // Treat the continuation as evidence only. Never request a URL from a record.
    if (raw !== null && typeof raw === "object" && "next" in raw && raw.next !== null) {
      if (typeof raw.next !== "string" || raw.next.length > 2048) return empty();
      const next = new URL(raw.next);
      const expected = new URL(url);
      expected.searchParams.set("offset", String(query.offset + SAFE_IMPORT_LIMITS.pageSize));
      if (
        next.origin !== expected.origin ||
        next.pathname !== expected.pathname ||
        next.username ||
        next.password ||
        next.hash ||
        [...next.searchParams.keys()].length !== [...expected.searchParams.keys()].length ||
        [...expected.searchParams].some(
          ([key, value]) =>
            next.searchParams.getAll(key).length !== 1 || next.searchParams.get(key) !== value,
        )
      )
        return empty();
    }
    return safeImportPageSchema.parse({
      ...normalizeSafeImportPage(raw, query, retrievedAt),
      ...basis,
    });
  });
}

export function emptySafeImportTransaction(
  query: SafeImportTransactionQuery,
  status: Exclude<SafeImportTransaction["status"], "ok">,
  retrievedAt: string,
): SafeImportTransaction {
  return safeImportTransactionSchema.parse({
    schemaVersion: "safu.safe-import-transaction.v1",
    ...query,
    source: "safe-transaction-service",
    retrievedAt,
    status,
    row: null,
  });
}

/** One fixed allowlisted source detail; never RPC, pagination, redirects or retry. */
export async function readSafeImportTransaction(input: {
  query: SafeImportTransactionQuery;
  prefix: string;
  signal: AbortSignal;
  fetcher: typeof fetch;
  apiKey?: string;
  retrievedAt: string;
}): Promise<SafeImportTransaction> {
  const query = safeImportTransactionQuerySchema.parse(input.query);
  const empty = (status: Exclude<SafeImportTransaction["status"], "ok"> = "unavailable") =>
    emptySafeImportTransaction(query, status, input.retrievedAt);
  const url = new URL(
    `https://api.safe.global/tx-service/${input.prefix}/api/v2/multisig-transactions/${query.safeTxHash}/`,
  );
  return readSafeSource(input, url, empty, (raw) =>
    normalizeSafeImportTransaction(raw, query, input.retrievedAt),
  );
}

/** Shared physical bounds for the two fixed Safe source reads. */
async function readSafeSource<T>(
  input: { prefix: string; signal: AbortSignal; fetcher: typeof fetch; apiKey?: string },
  url: URL,
  empty: (status?: "unavailable" | "rate_limited" | "auth_required") => T,
  project: (raw: unknown) => T,
): Promise<T> {
  if (
    input.signal.aborted ||
    !/^[a-z0-9-]{1,40}$/.test(input.prefix) ||
    (input.apiKey !== undefined && !/^[A-Za-z0-9._-]{1,4096}$/.test(input.apiKey))
  )
    return empty();
  const headers = new Headers({ Accept: "application/json" });
  if (input.apiKey) headers.set("Authorization", `Bearer ${input.apiKey}`);
  const controller = new AbortController();
  const parentSignal = input.signal;
  const abort = () => controller.abort();
  parentSignal.addEventListener("abort", abort, { once: true });
  if (parentSignal.aborted) controller.abort();
  const timer = setTimeout(abort, 3000);
  let releaseAbort: (() => void) | undefined;
  const cancelled = new Promise<T>((resolve) => {
    releaseAbort = () => resolve(empty());
    controller.signal.addEventListener("abort", releaseAbort, { once: true });
    if (controller.signal.aborted) releaseAbort();
  });
  async function read() {
    controller.signal.throwIfAborted();
    const response = await input.fetcher.call(globalThis, url, {
      headers,
      signal: controller.signal,
      redirect: "manual",
    });
    if (controller.signal.aborted) {
      await response.body?.cancel();
      return empty();
    }
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      await response.body?.cancel();
      return empty(response.status === 429 ? "rate_limited" : "auth_required");
    }
    if (
      !response.ok ||
      response.redirected ||
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json"
    ) {
      await response.body?.cancel();
      return empty();
    }
    const declared = response.headers.get("content-length");
    if (
      declared !== null &&
      (!/^[0-9]+$/.test(declared) || Number(declared) > SAFE_IMPORT_LIMITS.responseBytes)
    ) {
      await response.body?.cancel();
      return empty();
    }
    if (!response.body) return empty();
    const bytes = new Uint8Array(SAFE_IMPORT_LIMITS.responseBytes);
    let length = 0;
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (chunk.byteLength > bytes.byteLength - length)
            throw new Error("Safe import response exceeds limit");
          bytes.set(chunk, length);
          length += chunk.byteLength;
        },
      }),
      { signal: controller.signal },
    );
    controller.signal.throwIfAborted();
    const raw: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes.subarray(0, length)),
    );
    return project(raw);
  }
  try {
    return await Promise.race([read(), cancelled]);
  } catch {
    return empty();
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", abort);
    if (releaseAbort) controller.signal.removeEventListener("abort", releaseAbort);
  }
}
