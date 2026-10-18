import assert from "node:assert/strict";
import { safeExtensionsObservationSchema, safeExtensionsReferenceSchema } from "@safu/core";

/** Older UI fixtures have no extension source; missing observations never imply absence. */
export function unavailableSafeExtensionsFixture(url: URL) {
  assert.equal(url.pathname, "/api/safe-extensions");
  assert.deepEqual([...url.searchParams.keys()].sort(), ["address", "chainId", "version"]);
  const reference = safeExtensionsReferenceSchema.parse({
    chainId: Number(url.searchParams.get("chainId")),
    safe: url.searchParams.get("address"),
    version: url.searchParams.get("version"),
  });
  return safeExtensionsObservationSchema.parse({
    ...reference,
    runtimeIdentity: "not_checked",
    layoutBasis: "reported-version",
    status: "unavailable",
    reason: "fields_unavailable",
  });
}
