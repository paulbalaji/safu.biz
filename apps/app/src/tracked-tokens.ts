import { safeTokenReferenceSchema, type SafeTokenReference } from "@safu/core";
import { z } from "zod";
import { AppError } from "./api.js";

export const TRACKED_TOKENS_KEY = "safu.tracked-tokens.v1";
export const MAX_TRACKED_TOKENS = 8;
export const MAX_TRACKED_TOKEN_RECORDS = 256;
export const MAX_TRACKED_TOKEN_BYTES = 65_536;
const recordsSchema = z.array(safeTokenReferenceSchema).max(MAX_TRACKED_TOKEN_RECORDS);
const storedSchema = z.strictObject({
  schemaVersion: z.literal("safu.tracked-tokens.v1"),
  tokens: recordsSchema,
});
type TokenStorage = Pick<Storage, "getItem" | "setItem">;
export interface TrackedTokensResult {
  tokens: SafeTokenReference[];
  warning?: string;
}
export const tokenScope = (entry: Pick<SafeTokenReference, "chainId" | "safe">) =>
  `${entry.chainId}:${entry.safe}`;
export const tokenIdentity = (entry: SafeTokenReference) => `${tokenScope(entry)}:${entry.token}`;

function validatedTokens(input: unknown): SafeTokenReference[] {
  const parsed = recordsSchema.parse(input);
  const unique = new Map(parsed.map((entry) => [tokenIdentity(entry), entry]));
  const scopes = new Map<string, number>();
  for (const entry of unique.values()) {
    const scope = tokenScope(entry);
    const count = (scopes.get(scope) ?? 0) + 1;
    if (count > MAX_TRACKED_TOKENS) throw new AppError("Track up to 8 tokens per Safe.");
    scopes.set(scope, count);
  }
  return [...unique.values()];
}

export function addTrackedToken(
  tokens: readonly SafeTokenReference[],
  input: unknown,
): SafeTokenReference[] {
  const parsed = safeTokenReferenceSchema.safeParse(input);
  if (!parsed.success)
    throw new AppError("Enter a token contract address with the correct checksum.");
  const current = validatedTokens(tokens);
  if (current.some((entry) => tokenIdentity(entry) === tokenIdentity(parsed.data))) return current;
  if (current.length >= MAX_TRACKED_TOKEN_RECORDS)
    throw new AppError("The saved token list is full. Remove a token before adding another.");
  return validatedTokens([...current, parsed.data]);
}

export function removeTrackedToken(
  tokens: readonly SafeTokenReference[],
  input: SafeTokenReference,
): SafeTokenReference[] {
  const identity = tokenIdentity(safeTokenReferenceSchema.parse(input));
  return validatedTokens(tokens).filter((entry) => tokenIdentity(entry) !== identity);
}

function storageOrBrowser(storage?: TokenStorage): TokenStorage {
  if (storage) return storage;
  if (typeof window === "undefined") throw new Error("Browser storage unavailable");
  return window.localStorage;
}

export function loadTrackedTokens(storage?: TokenStorage): TrackedTokensResult {
  try {
    const text = storageOrBrowser(storage).getItem(TRACKED_TOKENS_KEY);
    if (text === null) return { tokens: [] };
    if (
      text.length > MAX_TRACKED_TOKEN_BYTES ||
      new TextEncoder().encode(text).byteLength > MAX_TRACKED_TOKEN_BYTES
    )
      return {
        tokens: [],
        warning: "The saved token list is too large to load. Add tokens again.",
      };
    const input: unknown = JSON.parse(text);
    return { tokens: validatedTokens(storedSchema.parse(input).tokens) };
  } catch {
    return {
      tokens: [],
      warning: "Saved tokens could not be read. You can track addresses for this session.",
    };
  }
}

/** Fresh persisted mutation preserves other tabs/scopes; failed writes retain session preferences. */
export function updateTrackedTokens(
  session: readonly SafeTokenReference[],
  sessionOnly: boolean,
  operation: (tokens: readonly SafeTokenReference[]) => SafeTokenReference[],
  storage?: TokenStorage,
): TrackedTokensResult {
  const persisted = loadTrackedTokens(storage);
  const current = sessionOnly || persisted.warning ? session : persisted.tokens;
  const next = validatedTokens(operation(current));
  const text = JSON.stringify(
    storedSchema.parse({ schemaVersion: TRACKED_TOKENS_KEY, tokens: next }),
  );
  try {
    if (new TextEncoder().encode(text).byteLength > MAX_TRACKED_TOKEN_BYTES)
      throw new Error("Token preferences too large");
    storageOrBrowser(storage).setItem(TRACKED_TOKENS_KEY, text);
    return { tokens: next };
  } catch {
    return {
      tokens: next,
      warning: "These tokens are kept for this session. Browser storage could not save the list.",
    };
  }
}

/** Two open-account reads at a time. Cancellation prevents starting remaining queued rows. */
export async function readTrackedTokens<T>(
  tokens: readonly SafeTokenReference[],
  signal: AbortSignal,
  read: (token: SafeTokenReference, signal: AbortSignal) => Promise<T>,
  settled: (token: SafeTokenReference, result: { value: T } | { error: unknown }) => void,
): Promise<void> {
  if (tokens.length > MAX_TRACKED_TOKENS) throw new AppError("Track up to 8 tokens per Safe.");
  let offset = 0;
  async function worker(): Promise<void> {
    if (signal.aborted) return;
    const token = tokens[offset++];
    if (!token) return;
    let result: { value: T } | { error: unknown };
    try {
      result = { value: await read(token, signal) };
    } catch (error) {
      result = { error };
    }
    if (!signal.aborted) settled(token, result);
    return worker();
  }
  await Promise.all([worker(), worker()]);
}
