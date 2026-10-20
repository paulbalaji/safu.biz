import {
  FUNCTION_SIGNATURE_LIMITS,
  functionSelectorSchema,
  functionSignaturesSchema,
  type FunctionSignatures,
} from "@safu/core";
import { z } from "zod";

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_CACHE_BYTES = 512 * 1024;
const MAX_CACHE_ENTRIES = 64;
const MAX_RATE_ENTRIES = 512;
const TIMEOUT_MS = 3000;
const querySchema = z.strictObject({ selector: z.tuple([functionSelectorSchema]) });
const recordSchema = z.object({
  id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  text_signature: z.string().min(1).max(FUNCTION_SIGNATURE_LIMITS.signatureBytes),
  hex_signature: functionSelectorSchema,
});
const pageSchema = z.object({
  count: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  next: z.string().max(2048).nullable(),
  results: z.array(z.unknown()).max(FUNCTION_SIGNATURE_LIMITS.records),
});

export class FunctionSignatureLookupError extends Error {
  constructor(
    readonly status: 429 | 502 | 504,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const unavailable = () =>
  new FunctionSignatureLookupError(
    502,
    "signature_lookup_unavailable",
    "Function lookup is unavailable. You can still review the original transaction.",
  );
const rateLimited = () =>
  new FunctionSignatureLookupError(
    429,
    "signature_lookup_rate_limited",
    "Too many function lookups. Try again shortly; the original transaction is still available.",
  );

// Optional external enrichment has its own two slots: it cannot occupy any of
// the eight RPC/discovery slots. There is no queue, fallback provider or retry.
export function createFunctionSignatureLookup(options: {
  fetcher: typeof fetch;
  now: () => number;
}) {
  let active = 0;
  let cooldownUntil = 0;
  let cacheBytes = 0;
  const starts: number[] = [];
  const rates = new Map<string, { start: number; count: number }>();
  const cache = new Map<string, { value: FunctionSignatures; expires: number; bytes: number }>();
  return async (
    query: unknown,
    ip: string,
    requestSignal: AbortSignal,
  ): Promise<FunctionSignatures> => {
    const time = options.now();
    const previous = rates.get(ip);
    if (previous && time - previous.start < 60_000 && previous.count >= 6) throw rateLimited();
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
    requestSignal.throwIfAborted();
    const {
      selector: [selector],
    } = querySchema.parse(query);
    const cached = cache.get(selector);
    if (cached && cached.expires > time) return cached.value;
    while (starts.length && time - (starts[0] ?? time) >= 1000) starts.shift();
    if (active >= 2 || starts.length >= 2 || cooldownUntil > time) throw rateLimited();
    starts.push(time);
    active += 1;
    const controller = new AbortController();
    const abort = () => controller.abort();
    requestSignal.addEventListener("abort", abort, { once: true });
    if (requestSignal.aborted) controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    async function fetchPacket(): Promise<FunctionSignatures> {
      controller.signal.throwIfAborted();
      const url = new URL("https://www.4byte.directory/api/v1/signatures/");
      url.searchParams.set("hex_signature", selector);
      const response = await options.fetcher.call(globalThis, url, {
        signal: controller.signal,
        redirect: "manual",
        headers: { Accept: "application/json" },
      });
      if (controller.signal.aborted) {
        await response.body?.cancel();
        controller.signal.throwIfAborted();
      }
      if (response.status === 429 || response.status >= 500) {
        const header = response.headers.get("retry-after");
        const seconds =
          header !== null && /^[0-9]+$/.test(header) ? Number(header) * 1000 : undefined;
        const date = header === null ? Number.NaN : Date.parse(header);
        const delay = seconds ?? (Number.isFinite(date) ? date - options.now() : 1000);
        cooldownUntil = options.now() + Math.max(1000, Math.min(delay, 3_600_000));
      }
      if (response.status === 429) {
        await response.body?.cancel();
        throw rateLimited();
      }
      if (
        !response.ok ||
        response.redirected ||
        response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
          "application/json"
      ) {
        await response.body?.cancel();
        throw unavailable();
      }
      const declared = response.headers.get("content-length");
      if (
        declared !== null &&
        (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_RESPONSE_BYTES)
      ) {
        await response.body?.cancel();
        throw unavailable();
      }
      if (!response.body) throw unavailable();
      const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
      let length = 0;
      await response.body.pipeTo(
        new WritableStream<Uint8Array>({
          write(chunk) {
            if (chunk.byteLength > MAX_RESPONSE_BYTES - length) throw unavailable();
            bytes.set(chunk, length);
            length += chunk.byteLength;
          },
        }),
        { signal: controller.signal },
      );
      controller.signal.throwIfAborted();
      const page = pageSchema.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
            bytes.subarray(0, length),
          ),
        ),
      );
      const signatures: FunctionSignatures["signatures"] = [];
      let omitted = false;
      for (const input of page.results) {
        const record = recordSchema.safeParse(input);
        if (!record.success || record.data.hex_signature !== selector) {
          omitted = true;
          continue;
        }
        signatures.push({
          signature: record.data.text_signature,
          sourceRecordId: String(record.data.id),
        });
      }
      const value = functionSignaturesSchema.parse({
        schemaVersion: "safu.function-signatures.v1",
        selector,
        source: "4byte.directory",
        retrievedAt: new Date(options.now()).toISOString(),
        complete: !omitted && page.next === null && page.count === page.results.length,
        signatures,
      });
      const storedBytes = new TextEncoder().encode(JSON.stringify(value)).byteLength;
      const old = cache.get(selector);
      if (old) {
        cache.delete(selector);
        cacheBytes -= old.bytes;
      }
      while (cache.size >= MAX_CACHE_ENTRIES || cacheBytes + storedBytes > MAX_CACHE_BYTES) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        const entry = cache.get(oldest);
        cache.delete(oldest);
        cacheBytes -= entry?.bytes ?? 0;
      }
      cache.set(selector, {
        value,
        bytes: storedBytes,
        expires: options.now() + (value.signatures.length ? 3_600_000 : 60_000),
      });
      cacheBytes += storedBytes;
      return value;
    }
    // Caller timeout/abort releases its waiter, not a still-running transport or body.
    const packet = fetchPacket().finally(() => {
      active -= 1;
    });
    try {
      return await Promise.race([
        packet,
        new Promise<never>((_, reject) => {
          abortListener = () => reject(unavailable());
          controller.signal.addEventListener("abort", abortListener, { once: true });
          if (controller.signal.aborted) abortListener();
          timer = setTimeout(() => {
            reject(
              new FunctionSignatureLookupError(
                504,
                "signature_lookup_timeout",
                "Function lookup timed out. You can still review the original transaction.",
              ),
            );
            controller.abort();
          }, TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      if (error instanceof FunctionSignatureLookupError) throw error;
      throw unavailable();
    } finally {
      clearTimeout(timer);
      if (abortListener) controller.signal.removeEventListener("abort", abortListener);
      requestSignal.removeEventListener("abort", abort);
    }
  };
}
