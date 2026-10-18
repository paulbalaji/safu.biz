import {
  SAFE_TRANSFER_ACTIVITY_LIMITS,
  safeTransferActivityReferenceSchema,
  type SafeTransferActivityReference,
} from "@safu/core/safe-transfer-activity";
import {
  proposalSchema,
  safeStateSchema,
  type SafeProposal,
  type SafeStateSnapshot,
} from "@safu/core";

export type AccountSection = "overview" | "assets" | "transactions" | "contacts" | "settings";
export type TransactionKind = "pending" | "history";
export type ComposeView = "send" | "batch" | "contract" | "import";
type Scope = Pick<SafeStateSnapshot, "chainId" | "safe">;
export interface AccountRoute extends Scope {
  kind: "account";
  section: AccountSection;
  transactionKind: TransactionKind;
  hash?: SafeProposal["safeTxHash"];
  owner?: SafeStateSnapshot["safe"];
  incoming?: SafeTransferActivityReference;
}
export interface ComposeRoute extends Scope {
  kind: "compose";
  view: ComposeView;
}
export type AppRoute =
  | { kind: "home" }
  | { kind: "import" }
  | { kind: "open" }
  | { kind: "manage" }
  | AccountRoute
  | ComposeRoute;
export type ParsedRoute = AppRoute | { kind: "invalid" };

/** URLs identify public account context, never proposal bytes or approval signatures. */
export function safeRoute(
  scope: Scope,
  section: AccountSection,
  transactionKind: TransactionKind = "pending",
  hash?: SafeProposal["safeTxHash"],
  owner?: SafeStateSnapshot["safe"],
): AccountRoute {
  return {
    kind: "account",
    chainId: scope.chainId,
    safe: scope.safe,
    section,
    transactionKind,
    ...(hash === undefined ? {} : { hash }),
    ...(owner === undefined ? {} : { owner }),
  };
}

/** Preserve the actual source identity size: prefix/hash consumes 65 of its 512 bytes. */
export const INCOMING_ROUTE_MAX_LENGTH =
  `/safes/${Number.MAX_SAFE_INTEGER}/${"0".repeat(42)}/transactions/history/incoming/${"0".repeat(66)}/trace/`
    .length +
  SAFE_TRANSFER_ACTIVITY_LIMITS.transferIdBytes -
  65;

export function incomingRoute(input: SafeTransferActivityReference): AccountRoute {
  const incoming = safeTransferActivityReferenceSchema.parse(input);
  return { ...safeRoute(incoming, "transactions", "history"), incoming };
}

/** Accept only local, explicit paths. Do not let URL normalization hide invalid input. */
export function parseRoute(input: string): ParsedRoute {
  if (
    input.length > INCOMING_ROUTE_MAX_LENGTH ||
    input.includes("?") ||
    input.includes("%") ||
    input.includes("\\")
  )
    return { kind: "invalid" };
  if (input.endsWith("#main") && input.indexOf("#") === input.length - 5)
    return parseRoute(input.slice(0, -5));
  if (input === "/" || input === "/safes") return { kind: "home" };
  if (input === "/import") return { kind: "import" };
  if (input === "/open") return { kind: "open" };
  if (input === "/manage") return { kind: "manage" };
  const parts = input.split("/");
  const chain = parts[2];
  const address = parts[3];
  if (parts[0] !== "" || parts[1] !== "safes" || !chain || !/^[1-9][0-9]*$/.test(chain))
    return { kind: "invalid" };
  const chainId = safeStateSchema.shape.chainId.safeParse(Number(chain));
  const safe = safeStateSchema.shape.safe.safeParse(address);
  if (!chainId.success || !safe.success) return { kind: "invalid" };
  const scope = { chainId: chainId.data, safe: safe.data };
  if (
    parts.length === 10 &&
    parts[4] === "transactions" &&
    parts[5] === "history" &&
    parts[6] === "incoming"
  ) {
    const raw = parts[9] ?? "";
    const canonical = /^(0|[1-9][0-9]*)$/;
    const identity =
      parts[8] === "log" && canonical.test(raw)
        ? { kind: "log", logIndex: Number(raw) }
        : parts[8] === "trace" &&
            (raw === "root" || raw.split(",").every((part) => canonical.test(part)))
          ? { kind: "trace", traceAddress: raw === "root" ? [] : raw.split(",").map(Number) }
          : undefined;
    const parsed = safeTransferActivityReferenceSchema.safeParse({
      ...scope,
      transactionHash: parts[7],
      identity,
    });
    return parsed.success ? incomingRoute(parsed.data) : { kind: "invalid" };
  }
  if (input.length > 512) return { kind: "invalid" };
  if (parts.length === 4) return safeRoute(scope, "overview");
  if (parts.length === 5) {
    const section = parts[4];
    if (section === "assets" || section === "contacts" || section === "settings")
      return safeRoute(scope, section);
    if (section === "transactions") return safeRoute(scope, "transactions");
    if (section === "send" || section === "batch" || section === "contract" || section === "import")
      return { kind: "compose", ...scope, view: section };
  }
  if (parts.length !== 6 || parts[4] !== "transactions") return { kind: "invalid" };
  const detail = parts[5];
  if (detail === "queue") return safeRoute(scope, "transactions");
  if (detail === "history") return safeRoute(scope, "transactions", "history");
  if (!detail) return { kind: "invalid" };
  const [rawHash, fragment, extra] = detail.split("#");
  if (extra !== undefined) return { kind: "invalid" };
  const hash = proposalSchema.shape.safeTxHash.safeParse(rawHash);
  if (!hash.success) return { kind: "invalid" };
  if (fragment === undefined) return safeRoute(scope, "transactions", "pending", hash.data);
  if (!fragment.startsWith("approval-")) return { kind: "invalid" };
  const owner = safeStateSchema.shape.safe.safeParse(fragment.slice("approval-".length));
  if (!owner.success) return { kind: "invalid" };
  return safeRoute(scope, "transactions", "pending", hash.data, owner.data);
}

export function buildRoute(route: AppRoute): string {
  if (route.kind === "home") return "/";
  if (route.kind === "import") return "/import";
  if (route.kind === "open") return "/open";
  if (route.kind === "manage") return "/manage";
  const chainId = safeStateSchema.shape.chainId.parse(route.chainId);
  const safe = safeStateSchema.shape.safe.parse(route.safe);
  const base = `/safes/${chainId}/${safe}`;
  if (route.kind === "compose") {
    if (!["send", "batch", "contract", "import"].includes(route.view))
      throw new Error("Unknown account action.");
    return `${base}/${route.view}`;
  }
  if (route.incoming !== undefined) {
    const reference = safeTransferActivityReferenceSchema.parse(route.incoming);
    if (
      route.section !== "transactions" ||
      route.transactionKind !== "history" ||
      route.hash !== undefined ||
      route.owner !== undefined ||
      reference.chainId !== chainId ||
      reference.safe !== safe
    )
      throw new Error("Incoming references require their exact History scope.");
    const identity =
      reference.identity.kind === "log"
        ? `log/${reference.identity.logIndex}`
        : `trace/${reference.identity.traceAddress.length ? reference.identity.traceAddress.join(",") : "root"}`;
    return `${base}/transactions/history/incoming/${reference.transactionHash}/${identity}`;
  }
  if (!["pending", "history"].includes(route.transactionKind))
    throw new Error("Unknown transaction category.");
  if (route.section !== "transactions" && (route.hash !== undefined || route.owner !== undefined))
    throw new Error("Transaction references require the transactions page.");
  if (route.owner !== undefined && route.hash === undefined)
    throw new Error("Approval references require a transaction hash.");
  if (route.section === "overview") return base;
  if (route.section === "assets" || route.section === "contacts" || route.section === "settings")
    return `${base}/${route.section}`;
  if (route.section !== "transactions") throw new Error("Unknown account page.");
  if (route.hash !== undefined) {
    const hash = proposalSchema.shape.safeTxHash.parse(route.hash);
    const owner =
      route.owner === undefined ? undefined : safeStateSchema.shape.safe.parse(route.owner);
    return `${base}/transactions/${hash}${owner === undefined ? "" : `#approval-${owner}`}`;
  }
  return `${base}/transactions/${route.transactionKind === "pending" ? "queue" : "history"}`;
}

export function routesEqual(left: AppRoute, right: AppRoute): boolean {
  return buildRoute(left) === buildRoute(right);
}
