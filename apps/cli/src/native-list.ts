import {
  NATIVE_COORDINATION_LIMITS,
  nativeCoordinationCursorSchema,
  nativeCoordinationListSchema,
  nativeCoordinationQuerySchema,
} from "@safu/core/native-coordination";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { nativeConnection, readNativeJson } from "./native-http.js";

/** Cursor files are tiny explicit continuation objects, not proposal/evidence files. */
export async function readNativeCursor(filename: string) {
  const file = await open(
    filename,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > 2048n)
      throw new Error("Native cursor file exceeds its limit.");
    const bytes = new Uint8Array(2049);
    async function readRemaining(offset: number): Promise<number> {
      if (offset === bytes.length) return offset;
      const part = await file.read(bytes, offset, bytes.length - offset, null);
      return part.bytesRead ? readRemaining(offset + part.bytesRead) : offset;
    }
    const size = await readRemaining(0);
    if (size > 2048 || BigInt(size) !== before.size)
      throw new Error("Native cursor file changed or exceeds its limit.");
    const after = await file.stat({ bigint: true });
    const path = await lstat(filename, { bigint: true });
    if (!path.isFile() || path.isSymbolicLink()) throw new Error("Native cursor path changed.");
    for (const key of ["dev", "ino", "mode", "size", "mtimeNs", "ctimeNs"] as const)
      if (before[key] !== after[key] || before[key] !== path[key])
        throw new Error("Native cursor file changed.");
    const value: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)),
    );
    return nativeCoordinationCursorSchema.parse(value);
  } finally {
    await file.close();
  }
}

/** One retained-metadata page. No signing key, RPC, implicit pagination or retry. */
export async function listNativeProposals(input: unknown, baseInput: string, tokenEnv: string) {
  const query = nativeCoordinationQuerySchema.parse(input);
  const { base, token } = nativeConnection(baseInput, tokenEnv, "list");
  const path = `/api/native/v1/chains/${query.scope.chainId}/safes/${query.scope.safe}/proposals`;
  const url = new URL(path, base);
  url.searchParams.set("nonceGte", query.nonceGte);
  url.searchParams.set("limit", String(query.limit));
  if (query.cursor) url.searchParams.set("cursor", JSON.stringify(query.cursor));
  if (url.search.length > 2048) throw new Error("Native list query exceeds its URL limit.");
  const signal = AbortSignal.timeout(10_000);
  let refusedStatus: number | undefined;
  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "error",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      signal,
    });
    if (response.status !== 200) refusedStatus = response.status;
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
        "application/json" ||
      response.headers.get("cache-control")?.trim().toLowerCase() !== "no-store"
    ) {
      await response.body?.cancel();
      throw new Error("native_response");
    }
    const page = nativeCoordinationListSchema.parse(await readNativeJson(response, signal, 65536));
    if (page.scope.chainId !== query.scope.chainId || page.scope.safe !== query.scope.safe)
      throw new Error("native_response_identity");
    const offset = query.cursor?.offset ?? 0;
    if (
      page.results.length > query.limit ||
      offset + page.results.length > page.count ||
      (query.cursor &&
        (page.revision !== query.cursor.revision ||
          page.count !== query.cursor.count ||
          page.observedAt < query.cursor.observedAt))
    )
      throw new Error("native_response_page");
    const seenHashes = new Set<string>();
    for (const [index, row] of page.results.entries()) {
      const identity = row.safeTxHash.toLowerCase();
      if (seenHashes.has(identity)) throw new Error("native_response_identity");
      seenHashes.add(identity);
      if (
        BigInt(row.nonce) < BigInt(query.nonceGte) ||
        row.createdAt > page.observedAt ||
        row.expiresAt <= page.observedAt ||
        row.expiresAt - row.createdAt !== NATIVE_COORDINATION_LIMITS.retentionMs
      )
        throw new Error("native_response_record");
      const previous = page.results[index - 1];
      if (
        previous &&
        (BigInt(previous.nonce) < BigInt(row.nonce) ||
          (previous.nonce === row.nonce && previous.safeTxHash >= row.safeTxHash))
      )
        throw new Error("native_response_order");
    }
    if (page.next) {
      if (
        page.results.length === 0 ||
        page.next.offset !== offset + page.results.length ||
        page.next.offset >= page.count ||
        page.next.revision !== page.revision ||
        page.next.count !== page.count ||
        page.next.observedAt !== page.observedAt ||
        (query.cursor && page.next.key !== query.cursor.key)
      )
        throw new Error("native_response_cursor");
    } else if (offset + page.results.length !== page.count) {
      throw new Error("native_response_incomplete");
    }
    return page;
  } catch {
    const status = refusedStatus === undefined ? "" : ` (HTTP ${refusedStatus})`;
    const cursor = refusedStatus === 409 ? " Start a new list without the cursor." : "";
    throw new Error(
      `Native retained proposals could not be read${status}.${cursor} No request was retried.`,
    );
  }
}
