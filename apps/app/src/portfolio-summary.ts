import {
  safeBalanceSchema,
  safeTokenReferenceSchema,
  safeTokenSnapshotSchema,
  type SafeBalanceSnapshot,
  type SafeTokenReference,
  type SafeTokenSnapshot,
} from "@safu/core";
import { assetPriceUsdSchema, type AssetPricesResponse } from "@safu/core/asset-prices";
import { getAddress } from "viem";
import { freshAssetQuote } from "./asset-prices.js";

interface Scope {
  chainId: number;
  safe: string;
}
export type AssetDiscoveryCoverage = "pending" | "partial" | "complete" | "unavailable";
interface PortfolioInput {
  scope: Scope;
  coverage: AssetDiscoveryCoverage;
  excludedAssets?: number;
  native?: { snapshot: SafeBalanceSnapshot | undefined; decimals: number } | undefined;
  tokens: readonly { token: string; snapshot: SafeTokenSnapshot | undefined }[];
  prices: { chainId: number; quotes: AssetPricesResponse["quotes"] };
}
export interface PortfolioSummary {
  label: string;
  partial: boolean;
  coverage: AssetDiscoveryCoverage;
  valuedAssets: number;
  missingAssets: number;
  totalAssets: number;
  /** Discovered assets hidden for this visit, without a tracked observation. */
  excludedAssets: number;
  cents?: string;
  assetValues: { token: string | null; cents: string }[];
}
interface Value {
  units: bigint;
  price: bigint;
  scale: number;
}
const unavailable = (
  coverage: AssetDiscoveryCoverage,
  fields: Partial<PortfolioSummary> = {},
): PortfolioSummary => ({
  label:
    coverage === "pending"
      ? "Loading assets…"
      : coverage === "unavailable"
        ? "Assets unavailable"
        : coverage === "partial"
          ? "Value unavailable"
          : fields.excludedAssets
            ? "Value unavailable"
            : "Price unavailable",
  partial: true,
  coverage,
  valuedAssets: 0,
  missingAssets: 0,
  totalAssets: 0,
  excludedAssets: 0,
  assetValues: [],
  ...fields,
});

/** Preserve visit hiding without reading hidden suggestions or losing their coverage gap. */
export function selectPortfolioTokens(
  scope: Scope,
  tracked: readonly SafeTokenReference[],
  candidates: readonly string[],
  hidden: readonly string[],
) {
  const observed = new Map(
    tracked
      .filter((entry) => entry.chainId === scope.chainId && entry.safe === scope.safe)
      .map((entry) => [entry.token, entry]),
  );
  const hiddenTokens = new Set(hidden);
  const excluded = new Set<string>();
  for (const token of candidates) {
    const entry = safeTokenReferenceSchema.parse({ ...scope, token });
    if (hiddenTokens.has(entry.token) && !observed.has(entry.token)) excluded.add(entry.token);
    else observed.set(entry.token, entry);
  }
  return { observedTokens: [...observed.values()], excludedAssets: excluded.size };
}

function valueFor(
  balance: string | null,
  decimals: number | null,
  token: string | null,
  input: PortfolioInput,
  now: number,
): Value | undefined {
  if (balance === null) return undefined;
  if (balance === "0") return { units: 0n, price: 0n, scale: 0 };
  if (
    decimals === null ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 255 ||
    input.prices.chainId !== input.scope.chainId
  )
    return undefined;
  const matches = input.prices.quotes.filter((quote) => quote.token === token);
  const quote = matches[0];
  if (
    matches.length !== 1 ||
    !quote ||
    !freshAssetQuote(quote, now) ||
    !assetPriceUsdSchema.safeParse(quote.usd).success ||
    quote.usd === null
  )
    return undefined;
  const [whole = "0", fraction = ""] = quote.usd.split(".");
  return {
    units: BigInt(balance),
    price: BigInt(whole + fraction),
    scale: decimals + fraction.length,
  };
}
function dollars(cents: bigint, positive: boolean) {
  if (cents === 0n && positive) return "<$0.01";
  if (cents >= 100_000_000_000_000_000n) return "≥$1,000T";
  for (const [threshold, suffix] of [
    [100_000_000_000_000n, "T"],
    [100_000_000_000n, "B"],
    [100_000_000n, "M"],
  ] as const) {
    if (cents >= threshold) {
      const scaled = (cents * 100n) / threshold;
      return `$${scaled / 100n}.${String(scaled % 100n).padStart(2, "0")}${suffix}`;
    }
  }
  return `$${String(cents / 100n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${String(cents % 100n).padStart(2, "0")}`;
}

/** Indicative value of observed holdings only; no RPC, prices, balances or authority are inferred. */
export function summarizePortfolio(input: PortfolioInput, now = Date.now()): PortfolioSummary {
  const excludedAssets = input.excludedAssets ?? 0;
  if (!Number.isSafeInteger(excludedAssets) || excludedAssets < 0)
    return unavailable(input.coverage);
  if (input.tokens.length > 32 || input.prices.quotes.length > 33 || !Number.isFinite(now))
    return unavailable(input.coverage, { excludedAssets });
  const values: { token: string | null; value: Value }[] = [];
  const seen = new Set<string>();
  let missingAssets = 0;
  const totalAssets = input.tokens.length + (input.native ? 1 : 0);
  if (input.native) {
    const parsed = safeBalanceSchema.safeParse(input.native.snapshot);
    const matches =
      parsed.success &&
      parsed.data.chainId === input.scope.chainId &&
      parsed.data.safe === input.scope.safe;
    const value = matches
      ? valueFor(parsed.data.balance, input.native.decimals, null, input, now)
      : undefined;
    if (value) values.push({ token: null, value });
    else missingAssets++;
  }
  for (const entry of input.tokens) {
    let token: string;
    try {
      token = getAddress(entry.token);
    } catch {
      missingAssets++;
      continue;
    }
    if (seen.has(token))
      return unavailable(input.coverage, {
        totalAssets,
        missingAssets: totalAssets,
        excludedAssets,
      });
    seen.add(token);
    const parsed = safeTokenSnapshotSchema.safeParse(entry.snapshot);
    const matches =
      parsed.success &&
      parsed.data.chainId === input.scope.chainId &&
      parsed.data.safe === input.scope.safe &&
      parsed.data.token === token;
    const value = matches
      ? valueFor(parsed.data.balance, parsed.data.decimals, token, input, now)
      : undefined;
    if (value) values.push({ token, value });
    else missingAssets++;
  }
  const valuedAssets = values.length;
  if (
    !totalAssets ||
    !values.length ||
    ((excludedAssets > 0 || missingAssets > 0 || input.coverage !== "complete") &&
      values.every(({ value }) => value.units === 0n))
  )
    return unavailable(input.coverage, {
      valuedAssets,
      missingAssets,
      totalAssets,
      excludedAssets,
    });
  const scale = Math.max(0, ...values.map(({ value }) => value.scale));
  const numerator = values.reduce(
    (sum, { value }) => sum + value.units * value.price * 10n ** BigInt(scale - value.scale),
    0n,
  );
  const cents = (numerator * 100n) / 10n ** BigInt(scale);
  return {
    label: dollars(cents, numerator > 0n),
    partial: excludedAssets > 0 || missingAssets > 0 || input.coverage !== "complete",
    coverage: input.coverage,
    valuedAssets,
    missingAssets,
    totalAssets,
    excludedAssets,
    cents: cents.toString(),
    assetValues: values.map(({ token, value }) => ({
      token,
      cents: ((value.units * value.price * 100n) / 10n ** BigInt(value.scale)).toString(),
    })),
  };
}
