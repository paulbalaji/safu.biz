import {
  normalizeSafeTransferActivityPage,
  SAFE_TRANSFER_ACTIVITY_LIMITS,
  safeTransferActivityPageSchema,
  safeTransferActivityQuerySchema,
  type SafeTransferActivityPage,
  type SafeTransferActivityQuery,
} from "@safu/core/safe-transfer-activity";

export function emptySafeTransferActivityPage(
  query: SafeTransferActivityQuery,
  status: Exclude<SafeTransferActivityPage["status"], "ok">,
  retrievedAt: string,
): SafeTransferActivityPage {
  return safeTransferActivityPageSchema.parse({
    schemaVersion: "safu.safe-transfer-activity.v1",
    ...query,
    source: "safe-transaction-service",
    retrievedAt,
    status,
    coverage: "newest-source-page",
    sourceCount: null,
    rows: [],
    examined: 0,
    rejected: 0,
    unsupported: 0,
    duplicates: 0,
    conflicts: 0,
    hasMore: false,
    partial: true,
  });
}

/** One fixed newest-eight transfer read; no RPC, redirect, retry, or continuation fetch. */
export async function readSafeTransferActivityPage(input: {
  query: SafeTransferActivityQuery;
  prefix: string;
  signal: AbortSignal;
  fetcher: typeof fetch;
  apiKey?: string;
  retrievedAt: string;
}): Promise<SafeTransferActivityPage> {
  const query = safeTransferActivityQuerySchema.parse(input.query);
  const empty = (status: Exclude<SafeTransferActivityPage["status"], "ok"> = "unavailable") =>
    emptySafeTransferActivityPage(query, status, input.retrievedAt);
  if (
    input.signal.aborted ||
    !/^[a-z0-9-]{1,40}$/.test(input.prefix) ||
    (input.apiKey !== undefined && !/^[A-Za-z0-9._-]{1,4096}$/.test(input.apiKey))
  )
    return empty();

  const url = new URL(
    `https://api.safe.global/tx-service/${input.prefix}/api/v1/safes/${query.safe}/incoming-transfers/`,
  );
  url.search = new URLSearchParams({
    limit: String(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize),
    offset: "0",
    erc721: "false",
  }).toString();
  const headers = new Headers({ Accept: "application/json" });
  if (input.apiKey) headers.set("Authorization", `Bearer ${input.apiKey}`);

  const controller = new AbortController();
  const abort = () => controller.abort();
  input.signal.addEventListener("abort", abort, { once: true });
  if (input.signal.aborted) controller.abort();
  const timer = setTimeout(abort, 3000);
  let releaseAbort: (() => void) | undefined;
  const cancelled = new Promise<SafeTransferActivityPage>((resolve) => {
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
      (!/^[0-9]+$/.test(declared) || Number(declared) > SAFE_TRANSFER_ACTIVITY_LIMITS.responseBytes)
    ) {
      await response.body?.cancel();
      return empty();
    }
    if (!response.body) return empty();
    const bytes = new Uint8Array(SAFE_TRANSFER_ACTIVITY_LIMITS.responseBytes);
    let length = 0;
    await response.body.pipeTo(
      new WritableStream<Uint8Array>({
        write(chunk) {
          if (chunk.byteLength > bytes.byteLength - length)
            throw new Error("Safe transfer activity response exceeds limit");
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
    // A continuation is coverage evidence only and is never requested.
    if (raw !== null && typeof raw === "object" && "next" in raw && raw.next !== null) {
      if (typeof raw.next !== "string" || raw.next.length > 2048) return empty();
      const next = new URL(raw.next);
      const expected = new URL(url);
      expected.searchParams.set("offset", String(SAFE_TRANSFER_ACTIVITY_LIMITS.pageSize));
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
    controller.signal.throwIfAborted();
    return normalizeSafeTransferActivityPage(raw, query, input.retrievedAt);
  }

  try {
    return await Promise.race([read(), cancelled]);
  } catch {
    return empty();
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener("abort", abort);
    if (releaseAbort) controller.signal.removeEventListener("abort", releaseAbort);
  }
}
