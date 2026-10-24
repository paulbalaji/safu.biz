import { safeStateSchema } from "@safu/core";
import { z } from "zod";
import { AppError } from "./api.js";
import { isSafePresentationText } from "./presentation-text.js";

export const SAVED_SAFES_KEY = "safu.saved-safes.v1";
export const MAX_SAVED_SAFES = 32;
export const MAX_SAVED_SAFES_BYTES = 16_384;
const nameSchema = z.string().trim().min(1).max(60).refine(isSafePresentationText);
const bookmarkSchema = z.strictObject({
  chainId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  safe: safeStateSchema.shape.safe,
  name: nameSchema,
});
const bookmarksSchema = z.array(bookmarkSchema).max(MAX_SAVED_SAFES);
const storedSafesSchema = z.strictObject({
  schemaVersion: z.literal("safu.saved-safes.v1"),
  safes: bookmarksSchema,
});

export type SavedSafeInput = z.input<typeof bookmarkSchema>;
export type SavedSafe = z.infer<typeof bookmarkSchema> & { id: string };
export type BookmarkStorage = Pick<Storage, "getItem" | "setItem">;
export interface SavedSafesResult {
  safes: SavedSafe[];
  warning?: string;
}
export interface SavedSafesWriteResult {
  warning?: string;
}

function identify(bookmark: z.infer<typeof bookmarkSchema>): SavedSafe {
  return { ...bookmark, id: `${bookmark.chainId}:${bookmark.safe}` };
}

function deduplicate(bookmarks: z.infer<typeof bookmarksSchema>): SavedSafe[] {
  const byAccount = new Map<string, SavedSafe>();
  for (const bookmark of bookmarks) {
    const entry = identify(bookmark);
    byAccount.set(entry.id, entry);
  }
  return [...byAccount.values()];
}

function storedFields(safes: readonly SavedSafe[]) {
  return safes.map(({ chainId, safe, name }) => ({ chainId, safe, name }));
}

export function validateSavedSafes(safes: unknown): SavedSafe[] {
  const parsed = bookmarksSchema.safeParse(safes);
  if (!parsed.success)
    throw new AppError("Saved Safe details are invalid. Reload and import the Safe again.");
  return deduplicate(parsed.data);
}

function currentSafes(safes: readonly SavedSafe[]): SavedSafe[] {
  return validateSavedSafes(storedFields(safes));
}

export function encodeSavedSafes(safes: readonly SavedSafe[]) {
  const records = storedFields(currentSafes(safes));
  const text = JSON.stringify(
    storedSafesSchema.parse({ schemaVersion: SAVED_SAFES_KEY, safes: records }),
  );
  if (new TextEncoder().encode(text).byteLength > MAX_SAVED_SAFES_BYTES)
    throw new AppError("These Safe bookmarks are too large to save in this browser.");
  return { safes: validateSavedSafes(records), text };
}

/** Bookmarks identify accounts to load; they contain no authority or cached account state. */
export function upsertSavedSafe(safes: readonly SavedSafe[], input: SavedSafeInput): SavedSafe[] {
  const parsed = bookmarkSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      "Use a valid network and Safe address with the correct checksum, and a name of 1 to 60 characters.",
    );
  }
  const next = identify(parsed.data);
  const existing = currentSafes(safes);
  const index = existing.findIndex((bookmark) => bookmark.id === next.id);
  if (index >= 0) return existing.map((bookmark) => (bookmark.id === next.id ? next : bookmark));
  if (existing.length >= MAX_SAVED_SAFES)
    throw new AppError("You can save up to 32 Safes. Remove one before importing another.");
  return [...existing, next];
}

export function renameSavedSafe(
  safes: readonly SavedSafe[],
  id: string,
  name: string,
): SavedSafe[] {
  const existing = currentSafes(safes);
  const bookmark = existing.find((entry) => entry.id === id);
  if (!bookmark) throw new AppError("This saved Safe no longer exists. Choose another Safe.");
  const parsedName = nameSchema.safeParse(name);
  if (!parsedName.success)
    throw new AppError(
      name.trim()
        ? "Use a name of 1 to 60 characters without hidden control or direction marks."
        : "Enter an account name.",
    );
  return upsertSavedSafe(existing, {
    chainId: bookmark.chainId,
    safe: bookmark.safe,
    name: parsedName.data,
  });
}

export function removeSavedSafe(safes: readonly SavedSafe[], id: string): SavedSafe[] {
  return currentSafes(safes).filter((bookmark) => bookmark.id !== id);
}

export function mergeImportedSafes(
  safes: readonly SavedSafe[],
  inputs: readonly SavedSafeInput[],
): SavedSafe[] {
  const parsed = bookmarksSchema.safeParse(inputs);
  if (!parsed.success) throw new AppError("Selected Safe names or addresses are invalid.");
  return parsed.data.reduce(
    (result, entry) =>
      result.some((saved) => saved.chainId === entry.chainId && saved.safe === entry.safe)
        ? result
        : upsertSavedSafe(result, entry),
    currentSafes(safes),
  );
}

function browserStorage(storage?: BookmarkStorage): BookmarkStorage {
  if (storage) return storage;
  if (typeof window === "undefined") throw new Error("Browser storage is unavailable");
  return window.localStorage;
}

export function loadSavedSafes(storage?: BookmarkStorage): SavedSafesResult {
  let text: string | null;
  try {
    text = browserStorage(storage).getItem(SAVED_SAFES_KEY);
  } catch {
    return {
      safes: [],
      warning: "Saved Safes could not be read in this browser. You can still open a Safe manually.",
    };
  }
  if (text === null) return { safes: [] };
  if (
    text.length > MAX_SAVED_SAFES_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_SAVED_SAFES_BYTES
  ) {
    return {
      safes: [],
      warning: "Stored Safe bookmarks are too large to load. Open Manage Safes to review recovery.",
    };
  }
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return {
      safes: [],
      warning: "Stored Safe bookmarks are invalid. Open Manage Safes to review recovery.",
    };
  }
  const parsed = storedSafesSchema.safeParse(input);
  if (!parsed.success)
    return {
      safes: [],
      warning: "Stored Safe bookmarks are invalid. Open Manage Safes to review recovery.",
    };
  return { safes: deduplicate(parsed.data.safes) };
}

export function saveSavedSafes(
  safes: readonly SavedSafe[],
  storage?: BookmarkStorage,
): SavedSafesWriteResult {
  let text: string;
  try {
    text = encodeSavedSafes(safes).text;
  } catch {
    return { warning: "Safe bookmarks were not saved because their details are invalid." };
  }
  try {
    browserStorage(storage).setItem(SAVED_SAFES_KEY, text);
  } catch {
    return {
      warning:
        "Safe bookmarks could not be saved in this browser. Keep the Safe address before leaving this page.",
    };
  }
  return {};
}

export interface SavedSafesPersistence {
  sessionOnly: boolean;
  readProtected: boolean;
}

/** A partial tab list must stay protected even if a later storage read recovers. */
export function updateSavedSafes(
  session: readonly SavedSafe[],
  persistence: SavedSafesPersistence,
  operation: (current: readonly SavedSafe[]) => SavedSafe[],
  storage?: BookmarkStorage,
): SavedSafesResult & SavedSafesPersistence {
  const persisted = loadSavedSafes(storage);
  const protectedRead = persisted.warning !== undefined || persistence.readProtected;
  const current = protectedRead || persistence.sessionOnly ? session : persisted.safes;
  const next = currentSafes(operation(current));
  if (protectedRead)
    return {
      safes: next,
      sessionOnly: true,
      readProtected: true,
      warning: `${persisted.warning ?? "Saved Safes were previously unreadable in this tab."} Bookmark changes stay in this tab; export visible browser data before closing it. Stored data was not overwritten.`,
    };
  const result = saveSavedSafes(next, storage);
  return {
    safes: next,
    sessionOnly: result.warning !== undefined,
    readProtected: false,
    ...result,
  };
}

const recoverySafesSchema = storedSafesSchema.extend({
  safes: z.array(bookmarkSchema.extend({ name: z.string().min(1).max(60) })).max(MAX_SAVED_SAFES),
});

export interface SavedSafesRecovery {
  text: string;
  /** Missing for unsupported data: exact raw download remains available. */
  safes?: (SavedSafe & { needsName: boolean })[];
}

function recoverySnapshot(text: string): SavedSafesRecovery {
  if (
    text.length > MAX_SAVED_SAFES_BYTES ||
    new TextEncoder().encode(text).byteLength > MAX_SAVED_SAFES_BYTES
  )
    throw new AppError("Stored bookmarks exceed the 16 KiB recovery limit. No data was changed.");
  // Blob converts lone surrogates to U+FFFD; refuse before offering an exact backup.
  if (/\p{Cs}/u.test(text))
    throw new AppError(
      "Stored bookmarks contain invalid Unicode and cannot be downloaded exactly here. Do not clear browser data; manual recovery is required. No data was changed.",
    );
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return { text };
  }
  const parsed = recoverySafesSchema.safeParse(input);
  if (!parsed.success) return { text };
  const safes = parsed.data.safes.map((entry) => ({
    ...identify(entry),
    needsName: !nameSchema.safeParse(entry.name).success || entry.name !== entry.name.trim(),
  }));
  if (new Set(safes.map((entry) => entry.id)).size !== safes.length) return { text };
  return { text, safes };
}

/** Only the known bookmark store is read; no account state is loaded. */
export function readSavedSafesRecovery(storage?: BookmarkStorage): SavedSafesRecovery {
  let text: string | null;
  try {
    text = browserStorage(storage).getItem(SAVED_SAFES_KEY);
  } catch {
    throw new AppError("Stored bookmarks could not be read. No data was changed.");
  }
  if (text === null) throw new AppError("No stored bookmark data is available to recover.");
  return recoverySnapshot(text);
}

/** Explicit name-only repair. Reparse the raw snapshot; never trust mutable preview rows. */
export function repairSavedSafeNames(
  original: string,
  names: readonly string[],
  hasUnsavedBookmarks: boolean,
  storage?: BookmarkStorage,
): void {
  if (hasUnsavedBookmarks)
    throw new AppError(
      "Export JSON for the bookmarks in this tab, then open a fresh page to repair stored names.",
    );
  const snapshot = recoverySnapshot(original);
  if (!snapshot.safes || !snapshot.safes.some((entry) => entry.needsName))
    throw new AppError(
      "This data does not support name-only recovery. Download the original data.",
    );
  if (
    names.length !== snapshot.safes.length ||
    snapshot.safes.some((entry, index) => !entry.needsName && names[index] !== entry.name)
  )
    throw new AppError("Only the indicated invalid names can be replaced.");
  const repaired = snapshot.safes.map((entry, index) => ({
    chainId: entry.chainId,
    safe: entry.safe,
    name: names[index],
  }));
  const encoded = encodeSavedSafes(validateSavedSafes(repaired));
  if (readSavedSafesRecovery(storage).text !== original)
    throw new AppError("Stored bookmarks changed. Review recovery again before saving.");
  try {
    browserStorage(storage).setItem(SAVED_SAFES_KEY, encoded.text);
  } catch {
    throw new AppError("Repaired names could not be saved. Stored data was not changed.");
  }
}
