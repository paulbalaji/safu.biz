import { z } from "zod";
import { AppError } from "./api.js";
import { displayFileName } from "./presentation-text.js";
import {
  CONTACTS_KEY,
  MAX_CONTACTS,
  contactIdentity,
  encodeContacts,
  loadContacts,
  validateContacts,
  type Contact,
} from "./contacts.js";
import {
  MAX_SAVED_SAFES,
  SAVED_SAFES_KEY,
  encodeSavedSafes,
  loadSavedSafes,
  upsertSavedSafe,
  validateSavedSafes,
  type SavedSafe,
  type SavedSafeInput,
} from "./saved-safes.js";

export const BROWSER_DATA_SCHEMA_VERSION = "safu.browser-data.v1";
export const MAX_BROWSER_DATA_BYTES = 96 * 1024;

const transferSchema = z.strictObject({
  schemaVersion: z.literal(BROWSER_DATA_SCHEMA_VERSION),
  safes: z.array(z.unknown()).max(MAX_SAVED_SAFES),
  contacts: z.array(z.unknown()).max(MAX_CONTACTS),
});

export type BrowserDataStorage = Pick<Storage, "getItem" | "setItem">;
export type BrowserDataFile = Pick<File, "name" | "size" | "text">;
export interface BrowserDataTransfer {
  schemaVersion: typeof BROWSER_DATA_SCHEMA_VERSION;
  safes: SavedSafeInput[];
  contacts: Contact[];
}
export interface BrowserDataConflict {
  kind: "safe" | "contact";
  identity: string;
  chainId: number;
  address: string;
  currentName: string;
  importedName: string;
}
export interface BrowserDataPreview {
  transfer: BrowserDataTransfer;
  baseline: { safes: string; contacts: string };
  additions: { safes: number; contacts: number };
  unchanged: { safes: number; contacts: number };
  conflicts: BrowserDataConflict[];
}
export type BrowserDataWriteStatus = "applied" | "unchanged" | "failed";
export interface BrowserDataApplyResult {
  safes: { status: BrowserDataWriteStatus; records: SavedSafe[] };
  contacts: { status: BrowserDataWriteStatus; records: Contact[] };
}

export class BrowserDataPreviewStaleError extends AppError {}

function byteLength(text: string) {
  return new TextEncoder().encode(text).byteLength;
}

function browserStorage(storage?: BrowserDataStorage): BrowserDataStorage {
  if (storage) return storage;
  if (typeof window === "undefined") throw new AppError("Browser storage is unavailable.");
  return window.localStorage;
}

function savedSafeIdentity(safe: Pick<SavedSafe, "chainId" | "safe">) {
  return `${safe.chainId}:${safe.safe}`;
}

function storedSafeFields(safes: readonly SavedSafe[]): SavedSafeInput[] {
  return safes.map(({ chainId, safe, name }) => ({ chainId, safe, name }));
}

function parseTransfer(input: unknown): BrowserDataTransfer {
  const envelope = transferSchema.safeParse(input);
  if (!envelope.success)
    throw new AppError("Choose a Safu browser-data v1 JSON file with Safes and Contacts.");
  let safes: SavedSafe[];
  try {
    safes = validateSavedSafes(envelope.data.safes);
  } catch {
    throw new AppError("Safes in this browser-data file are invalid. Check addresses and names.");
  }
  if (safes.length !== envelope.data.safes.length)
    throw new AppError("Each Safe can appear once per chain in a browser-data file.");
  let contacts: Contact[];
  try {
    contacts = validateContacts(envelope.data.contacts);
  } catch (failure) {
    throw new AppError(
      failure instanceof AppError
        ? failure.message
        : "Contacts in this browser-data file are invalid. Check addresses and names.",
    );
  }
  // Exercise the existing per-store byte limits before the transfer reaches preview.
  encodeSavedSafes(safes);
  encodeContacts(contacts);
  return {
    schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
    safes: storedSafeFields(safes),
    contacts: contacts.map((contact) => ({ ...contact })),
  };
}

export function createBrowserDataTransfer(
  safes: readonly SavedSafe[],
  contacts: readonly Contact[],
): BrowserDataTransfer {
  const encodedSafes = encodeSavedSafes(safes).safes;
  const encodedContacts = encodeContacts(contacts).contacts;
  const transfer = parseTransfer({
    schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
    safes: storedSafeFields(encodedSafes),
    contacts: encodedContacts,
  });
  const text = `${JSON.stringify(transfer, null, 2)}\n`;
  if (byteLength(text) > MAX_BROWSER_DATA_BYTES)
    throw new AppError("Saved Safes and Contacts are too large to export together.");
  return transfer;
}

function displayName(file: BrowserDataFile) {
  return displayFileName(file.name, 80) || "Browser-data file";
}

export async function readBrowserDataFile(
  file: BrowserDataFile,
  isCurrent: () => boolean,
): Promise<BrowserDataTransfer> {
  if (!isCurrent()) throw new AppError("The browser-data import is no longer active.");
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_BROWSER_DATA_BYTES)
    throw new AppError("Choose one browser-data JSON file of 96 KiB or less.");
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new AppError(`Could not read ${displayName(file)}.`);
  }
  if (!isCurrent()) throw new AppError("The browser-data import is no longer active.");
  if (text.length > MAX_BROWSER_DATA_BYTES || byteLength(text) > MAX_BROWSER_DATA_BYTES)
    throw new AppError("Choose one browser-data JSON file of 96 KiB or less.");
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new AppError(`${displayName(file)} is not valid JSON.`);
  }
  return parseTransfer(input);
}

function mergeSafes(
  current: readonly SavedSafe[],
  imported: readonly SavedSafeInput[],
  replaceNames: boolean,
) {
  let result = validateSavedSafes(storedSafeFields(current));
  for (const input of imported) {
    const parsed = validateSavedSafes([input])[0];
    if (!parsed) throw new AppError("Browser-data Safe details are invalid.");
    const existing = result.find((safe) => savedSafeIdentity(safe) === savedSafeIdentity(parsed));
    const fields = { chainId: parsed.chainId, safe: parsed.safe, name: parsed.name };
    if (!existing) result = upsertSavedSafe(result, fields);
    else if (replaceNames && existing.name !== parsed.name)
      result = upsertSavedSafe(result, fields);
  }
  return result;
}

function mergeContacts(
  current: readonly Contact[],
  imported: readonly Contact[],
  replaceNames: boolean,
) {
  const result = validateContacts(current).map((contact) => ({ ...contact }));
  for (const contact of validateContacts(imported)) {
    const index = result.findIndex((entry) => contactIdentity(entry) === contactIdentity(contact));
    if (index < 0) result.push({ ...contact });
    else if (replaceNames && result[index]?.name !== contact.name) result[index] = { ...contact };
  }
  try {
    return validateContacts(result);
  } catch (failure) {
    if (failure instanceof AppError) throw failure;
    throw new AppError(
      "Imported Contacts would exceed 128 total or 64 per network. Remove entries first.",
    );
  }
}

function classify(
  currentSafes: readonly SavedSafe[],
  currentContacts: readonly Contact[],
  transfer: BrowserDataTransfer,
) {
  const conflicts: BrowserDataConflict[] = [];
  let safeAdditions = 0;
  let safeUnchanged = 0;
  for (const input of transfer.safes) {
    const imported = validateSavedSafes([input])[0];
    if (!imported) throw new AppError("Browser-data Safe details are invalid.");
    const current = currentSafes.find(
      (safe) => savedSafeIdentity(safe) === savedSafeIdentity(imported),
    );
    if (!current) safeAdditions++;
    else if (current.name === imported.name) safeUnchanged++;
    else
      conflicts.push({
        kind: "safe",
        identity: `safe:${savedSafeIdentity(imported)}`,
        chainId: imported.chainId,
        address: imported.safe,
        currentName: current.name,
        importedName: imported.name,
      });
  }
  let contactAdditions = 0;
  let contactUnchanged = 0;
  for (const imported of transfer.contacts) {
    const current = currentContacts.find(
      (contact) => contactIdentity(contact) === contactIdentity(imported),
    );
    if (!current) contactAdditions++;
    else if (current.name === imported.name) contactUnchanged++;
    else
      conflicts.push({
        kind: "contact",
        identity: `contact:${contactIdentity(imported)}`,
        chainId: imported.chainId,
        address: imported.address,
        currentName: current.name,
        importedName: imported.name,
      });
  }
  return {
    additions: { safes: safeAdditions, contacts: contactAdditions },
    unchanged: { safes: safeUnchanged, contacts: contactUnchanged },
    conflicts,
  };
}

function readableStores(storage?: BrowserDataStorage) {
  const target = browserStorage(storage);
  const safes = loadSavedSafes(target);
  const contacts = loadContacts(target);
  if (safes.warning || contacts.warning)
    throw new AppError(
      "Saved browser data must be readable and fully saved before applying an import.",
    );
  return {
    target,
    safes: encodeSavedSafes(safes.safes),
    contacts: encodeContacts(contacts.contacts),
  };
}

export function previewBrowserData(
  transfer: BrowserDataTransfer,
  storage?: BrowserDataStorage,
): BrowserDataPreview {
  const parsed = parseTransfer(transfer);
  const current = readableStores(storage);
  // Validate both potential conflict policies and both lower store limits up front.
  encodeSavedSafes(mergeSafes(current.safes.safes, parsed.safes, false));
  encodeSavedSafes(mergeSafes(current.safes.safes, parsed.safes, true));
  encodeContacts(mergeContacts(current.contacts.contacts, parsed.contacts, false));
  encodeContacts(mergeContacts(current.contacts.contacts, parsed.contacts, true));
  return {
    transfer: parsed,
    baseline: { safes: current.safes.text, contacts: current.contacts.text },
    ...classify(current.safes.safes, current.contacts.contacts, parsed),
  };
}

export function applyBrowserData(
  preview: BrowserDataPreview,
  replaceNames: boolean,
  storage?: BrowserDataStorage,
): BrowserDataApplyResult {
  const current = readableStores(storage);
  if (
    current.safes.text !== preview.baseline.safes ||
    current.contacts.text !== preview.baseline.contacts
  )
    throw new BrowserDataPreviewStaleError(
      "Saved browser data changed after preview. Review the import again.",
    );

  const nextSafes = encodeSavedSafes(
    mergeSafes(current.safes.safes, preview.transfer.safes, replaceNames),
  );
  const nextContacts = encodeContacts(
    mergeContacts(current.contacts.contacts, preview.transfer.contacts, replaceNames),
  );
  let safesStatus: BrowserDataWriteStatus = "unchanged";
  let contactsStatus: BrowserDataWriteStatus = "unchanged";
  if (nextSafes.text !== current.safes.text) {
    try {
      current.target.setItem(SAVED_SAFES_KEY, nextSafes.text);
      safesStatus = "applied";
    } catch {
      safesStatus = "failed";
    }
  }
  if (nextContacts.text !== current.contacts.text) {
    try {
      current.target.setItem(CONTACTS_KEY, nextContacts.text);
      contactsStatus = "applied";
    } catch {
      contactsStatus = "failed";
    }
  }
  return {
    safes: {
      status: safesStatus,
      records: safesStatus === "applied" ? nextSafes.safes : current.safes.safes,
    },
    contacts: {
      status: contactsStatus,
      records: contactsStatus === "applied" ? nextContacts.contacts : current.contacts.contacts,
    },
  };
}
