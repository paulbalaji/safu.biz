import assert from "node:assert/strict";
import { z } from "zod";
import {
  MAX_SAFE_ACTIVITY_BYTES,
  SAFE_ACTIVITY_KEY,
  loadSafeActivity,
} from "../src/safe-activity.js";
import {
  safeImportPageSchema,
  safeImportQuerySchema,
  safeImportTransactionSchema,
} from "@safu/core/safe-import";

/** Validate raw legacy/current stores through the actual read-only production boundary. */
export function parseActivityFixtureStore(raw: string) {
  assert.ok(Buffer.byteLength(raw) <= MAX_SAFE_ACTIVITY_BYTES);
  const { schemaVersion } = z
    .object({
      schemaVersion: z.enum([
        "safu.safe-activity.v1",
        "safu.safe-activity.v2",
        "safu.safe-activity.v3",
        "safu.safe-activity.v4",
        "safu.safe-activity.v5",
        "safu.safe-activity.v6",
        "safu.safe-activity.v7",
      ]),
    })
    .parse(JSON.parse(raw));
  const stored = loadSafeActivity({
    getItem(key) {
      assert.equal(key, SAFE_ACTIVITY_KEY);
      return raw;
    },
    setItem() {
      assert.fail("Fixture validation must not migrate or write stored activity");
    },
  });
  assert.equal(stored.warning, undefined);
  assert.equal(stored.unreadable, undefined);
  assert.ok(stored.generation !== undefined);
  return {
    schemaVersion,
    generation: stored.generation,
    entries: stored.accounts.flatMap((account) => account.entries),
    scopes: stored.scopes ?? [],
  };
}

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
    retrievedAt: new Date().toISOString(),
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

/** These UI fixtures have no asset index. Keep the unsupported response explicit. */
export function unsupportedTokenDiscoveryFixture(url: URL) {
  assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "safe"]);
  safeImportQuerySchema.pick({ chainId: true, safe: true }).parse({
    chainId: Number(url.searchParams.get("chainId")),
    safe: url.searchParams.get("safe"),
  });
  return {
    error: {
      code: "token_discovery_unsupported",
      message: "Token discovery is unavailable in this controlled fixture.",
    },
  };
}

/** Wait for named initial reads before measuring an action that must add no work. */
export async function settleAutomaticAccountReads(page: import("playwright").Page) {
  await page
    .getByTestId("token-discovery-error")
    .filter({ hasText: "Token discovery is unavailable in this controlled fixture." })
    .waitFor();
  await page.waitForFunction(() => {
    const panel = document.querySelector<HTMLElement>("[data-testid=safe-activity]");
    if (!panel) return false;
    const scope = panel.dataset;
    const raw = localStorage.getItem("safu.safe-activity.v1");
    if (!raw) return false;
    const stored: unknown = JSON.parse(raw);
    if (!stored || typeof stored !== "object") return false;
    if ("scopes" in stored && Array.isArray(stored.scopes))
      for (const value of stored.scopes)
        if (
          value !== null &&
          typeof value === "object" &&
          "chainId" in value &&
          String(value.chainId) === scope.chainId &&
          "safe" in value &&
          value.safe === scope.safe &&
          "automatic" in value &&
          value.automatic === false
        )
          return true;
    const pages =
      "schemaVersion" in stored &&
      stored.schemaVersion === "safu.safe-activity.v7" &&
      "entries" in stored &&
      Array.isArray(stored.entries)
        ? stored.entries.flatMap((entry: unknown) =>
            entry &&
            typeof entry === "object" &&
            "role" in entry &&
            entry.role === "ordinary" &&
            "page" in entry
              ? [entry.page]
              : [],
          )
        : "schemaVersion" in stored &&
            typeof stored.schemaVersion === "string" &&
            [
              "safu.safe-activity.v1",
              "safu.safe-activity.v2",
              "safu.safe-activity.v3",
              "safu.safe-activity.v4",
            ].includes(stored.schemaVersion) &&
            "pages" in stored
          ? stored.pages
          : undefined;
    if (!Array.isArray(pages)) return false;
    let pending = false,
      history = false;
    for (const value of pages) {
      if (
        !value ||
        typeof value !== "object" ||
        !("chainId" in value) ||
        String(value.chainId) !== scope.chainId ||
        !("safe" in value) ||
        value.safe !== scope.safe ||
        !("offset" in value) ||
        value.offset !== 0 ||
        !("kind" in value)
      )
        continue;
      pending ||= value.kind === "pending";
      history ||= value.kind === "history";
    }
    return pending && history;
  });
  const raw = await page.evaluate(() => localStorage.getItem("safu.safe-activity.v1"));
  assert.ok(raw);
  parseActivityFixtureStore(raw);
}

/** A named Review may read only its original pending proposal, without changing its snapshot. */
export function unavailablePendingReviewFixture(
  request: Pick<import("playwright").Request, "method" | "url">,
  proposals: readonly import("@safu/core").SafeProposal[],
) {
  const url = new URL(request.url());
  assert.equal(request.method(), "GET");
  assert.deepEqual([...url.searchParams.keys()].sort(), ["chainId", "safe"]);
  const proposal = proposals.find(
    (candidate) => url.pathname === `/api/safe-import/transactions/${candidate.safeTxHash}`,
  );
  assert.ok(proposal, "Only an explicitly known pending proposal may refresh source approvals");
  assert.equal(url.searchParams.get("chainId"), String(proposal.chainId));
  assert.equal(url.searchParams.get("safe"), proposal.safe);
  return safeImportTransactionSchema.parse({
    schemaVersion: "safu.safe-import-transaction.v1",
    chainId: proposal.chainId,
    safe: proposal.safe,
    safeTxHash: proposal.safeTxHash,
    source: "safe-transaction-service",
    retrievedAt: new Date().toISOString(),
    status: "unavailable",
    row: null,
  });
}
