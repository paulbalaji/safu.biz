import assert from "node:assert/strict";
import { safeImportPageSchema, safeImportQuerySchema } from "@safu/core/safe-import";

/** Controlled older-UI fixtures have no source index; never fabricate empty success. */
export function unsupportedSafeImportFixture(url: URL) {
  assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "kind", "offset", "safe"]);
  const query = safeImportQuerySchema.parse({
    chainId: Number(url.searchParams.get("chainId")),
    safe: url.searchParams.get("safe"),
    kind: url.searchParams.get("kind"),
    offset: Number(url.searchParams.get("offset")),
  });
  return safeImportPageSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...query,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-16T00:00:00Z",
    status: "unsupported",
    coverage: "source-page",
    rows: [],
    examined: 0,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
  });
}
