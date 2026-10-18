import { safeStateSchema, type SafeStateSnapshot } from "@safu/core";
import { zeroAddress } from "viem";
import { z } from "zod";
import { AppError } from "./api.js";

export const CONTACTS_KEY = "safu.contacts.v1";
export const MAX_CONTACTS_PER_CHAIN = 64;
export const MAX_CONTACTS = 128;
export const MAX_CONTACT_BYTES = 65_536;

const nameSchema = z
  .string()
  .transform((name) => name.trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(60)
      .refine(
        (name) =>
          ![...name].some((character) => {
            const code = character.charCodeAt(0);
            return code < 32 || (code >= 127 && code <= 159);
          }),
        "Contact names cannot contain control characters",
      ),
  );

export const contactSchema = z.strictObject({
  chainId: safeStateSchema.shape.chainId,
  address: safeStateSchema.shape.safe.refine(
    (address) => address !== zeroAddress,
    "Contact address must be nonzero",
  ),
  name: nameSchema,
});
export type Contact = z.output<typeof contactSchema>;

const storedSchema = z.strictObject({
  schemaVersion: z.literal(CONTACTS_KEY),
  contacts: z.array(contactSchema).max(MAX_CONTACTS),
});
type ContactStorage = Pick<Storage, "getItem" | "setItem">;

export interface ContactStoreResult {
  contacts: Contact[];
  warning?: string;
  unreadable?: boolean;
  unavailable?: boolean;
}

export interface ContactSessionResult {
  state: ContactStoreResult;
  baseline: Contact[];
}

export const contactIdentity = (contact: Pick<Contact, "chainId" | "address">) =>
  `${contact.chainId}:${contact.address}`;

function byteLength(text: string) {
  return new TextEncoder().encode(text).byteLength;
}

function storageOrBrowser(storage?: ContactStorage): ContactStorage {
  if (storage) return storage;
  if (typeof window === "undefined") throw new Error("Browser storage unavailable");
  return window.localStorage;
}

export function validateContacts(input: unknown): Contact[] {
  const contacts = z.array(contactSchema).max(MAX_CONTACTS).parse(input);
  const identities = new Set<string>();
  const chainCounts = new Map<number, number>();
  for (const contact of contacts) {
    const identity = contactIdentity(contact);
    if (identities.has(identity))
      throw new AppError("A contact address can appear once per chain.");
    identities.add(identity);
    const count = (chainCounts.get(contact.chainId) ?? 0) + 1;
    if (count > MAX_CONTACTS_PER_CHAIN)
      throw new AppError(`Save up to ${MAX_CONTACTS_PER_CHAIN} contacts per chain.`);
    chainCounts.set(contact.chainId, count);
  }
  return contacts;
}

export function encodeContacts(contacts: readonly Contact[]) {
  const validated = validateContacts(contacts);
  const text = JSON.stringify(
    storedSchema.parse({ schemaVersion: CONTACTS_KEY, contacts: validated }),
  );
  if (byteLength(text) > MAX_CONTACT_BYTES)
    throw new AppError("The saved contact list is too large.");
  return { contacts: validated, text };
}

export function loadContacts(storage?: ContactStorage): ContactStoreResult {
  let text: string | null;
  try {
    text = storageOrBrowser(storage).getItem(CONTACTS_KEY);
  } catch {
    return {
      contacts: [],
      warning: "Contacts are available for this tab only. Browser storage could not be read.",
      unavailable: true,
    };
  }
  if (text === null) return { contacts: [] };
  if (text.length > MAX_CONTACT_BYTES || byteLength(text) > MAX_CONTACT_BYTES)
    return {
      contacts: [],
      warning: "Saved contacts are too large to read. Reset them before saving new contacts.",
      unreadable: true,
    };
  try {
    const input: unknown = JSON.parse(text);
    return { contacts: validateContacts(storedSchema.parse(input).contacts) };
  } catch {
    return {
      contacts: [],
      warning: "Saved contacts could not be read. Reset them before saving new contacts.",
      unreadable: true,
    };
  }
}

function sameContact(left: Contact, right: Contact) {
  return (
    left.chainId === right.chainId && left.address === right.address && left.name === right.name
  );
}

export function addContact(contacts: readonly Contact[], input: unknown): Contact[] {
  const contact = contactSchema.parse(input);
  const current = validateContacts(contacts);
  if (current.some((entry) => contactIdentity(entry) === contactIdentity(contact)))
    throw new AppError("That address is already saved on this chain. Edit the existing contact.");
  if (current.length >= MAX_CONTACTS)
    throw new AppError("The saved contact list is full. Remove a contact before adding another.");
  return validateContacts([...current, contact]);
}

export function editContact(
  contacts: readonly Contact[],
  expected: Contact,
  input: unknown,
): Contact[] {
  const current = validateContacts(contacts);
  const before = contactSchema.parse(expected);
  const next = contactSchema.parse(input);
  const index = current.findIndex((entry) => contactIdentity(entry) === contactIdentity(before));
  const existing = current[index];
  if (!existing || !sameContact(existing, before))
    throw new AppError(
      "This contact changed in another tab. Review the current list and try again.",
    );
  if (
    contactIdentity(before) !== contactIdentity(next) &&
    current.some((entry) => contactIdentity(entry) === contactIdentity(next))
  )
    throw new AppError("That address is already saved on this chain.");
  const updated = [...current];
  updated[index] = next;
  return validateContacts(updated);
}

export function removeContact(contacts: readonly Contact[], expected: Contact): Contact[] {
  const current = validateContacts(contacts);
  const before = contactSchema.parse(expected);
  const index = current.findIndex((entry) => contactIdentity(entry) === contactIdentity(before));
  const existing = current[index];
  if (!existing || !sameContact(existing, before))
    throw new AppError(
      "This contact changed in another tab. Review the current list and try again.",
    );
  return current.filter((_, position) => position !== index);
}

export function updateContacts(
  session: readonly Contact[],
  baseline: readonly Contact[],
  sessionOnly: boolean,
  operation: (contacts: readonly Contact[]) => Contact[],
  storage?: ContactStorage,
): ContactSessionResult {
  const persisted = loadContacts(storage);
  const isolated = sessionOnly || persisted.warning !== undefined;
  const next = operation(isolated ? validateContacts(session) : persisted.contacts);
  const acceptedBaseline = isolated ? validateContacts(baseline) : persisted.contacts;
  if (isolated)
    return {
      state: {
        contacts: next,
        warning:
          persisted.warning ??
          "Contacts are available for this tab only. Browser storage could not save the list.",
        ...(persisted.unreadable ? { unreadable: true } : {}),
        ...(persisted.unavailable ? { unavailable: true } : {}),
      },
      baseline: acceptedBaseline,
    };
  try {
    const encoded = encodeContacts(next);
    storageOrBrowser(storage).setItem(CONTACTS_KEY, encoded.text);
    return { state: { contacts: encoded.contacts }, baseline: encoded.contacts };
  } catch {
    return {
      state: {
        contacts: next,
        warning:
          "Contacts are available for this tab only. Browser storage could not save the list.",
        unavailable: true,
      },
      baseline: acceptedBaseline,
    };
  }
}

function mergeSessionChanges(
  baseline: readonly Contact[],
  session: readonly Contact[],
  persisted: readonly Contact[],
) {
  const before = validateContacts(baseline);
  const desired = validateContacts(session);
  const merged = [...validateContacts(persisted)];
  const desiredByIdentity = new Map(
    desired.map((contact) => [contactIdentity(contact), contact] as const),
  );
  const beforeByIdentity = new Map(
    before.map((contact) => [contactIdentity(contact), contact] as const),
  );
  const conflict = (): never => {
    throw new AppError(
      "Saved contacts changed in another tab. Your session contacts were kept and saved contacts were not replaced.",
    );
  };
  for (const previous of before) {
    const identity = contactIdentity(previous);
    const next = desiredByIdentity.get(identity);
    if (next && sameContact(previous, next)) continue;
    const index = merged.findIndex((contact) => contactIdentity(contact) === identity);
    const current = merged[index];
    if (!next) {
      if (!current) continue;
      if (!sameContact(current, previous)) conflict();
      merged.splice(index, 1);
      continue;
    }
    if (!current) return conflict();
    if (sameContact(current, next)) continue;
    if (!sameContact(current, previous)) conflict();
    merged[index] = next;
  }
  for (const next of desired) {
    const identity = contactIdentity(next);
    if (beforeByIdentity.has(identity)) continue;
    const current = merged.find((contact) => contactIdentity(contact) === identity);
    if (!current) merged.push(next);
    else if (!sameContact(current, next)) conflict();
  }
  return validateContacts(merged);
}

export function retryContacts(
  baseline: readonly Contact[],
  session: readonly Contact[],
  storage?: ContactStorage,
): ContactSessionResult {
  const acceptedBaseline = validateContacts(baseline);
  const desired = validateContacts(session);
  const persisted = loadContacts(storage);
  if (persisted.warning)
    return {
      state: { ...persisted, contacts: desired },
      baseline: acceptedBaseline,
    };
  let encoded: ReturnType<typeof encodeContacts>;
  try {
    encoded = encodeContacts(mergeSessionChanges(acceptedBaseline, desired, persisted.contacts));
  } catch {
    return {
      state: {
        contacts: desired,
        warning:
          "Saved contacts changed in another tab. Your session contacts were kept and saved contacts were not replaced.",
      },
      baseline: acceptedBaseline,
    };
  }
  try {
    storageOrBrowser(storage).setItem(CONTACTS_KEY, encoded.text);
    return { state: { contacts: encoded.contacts }, baseline: encoded.contacts };
  } catch {
    return {
      state: {
        contacts: encoded.contacts,
        warning:
          "Contacts are available for this tab only. Browser storage could not save the list.",
        unavailable: true,
      },
      baseline: persisted.contacts,
    };
  }
}

export function resetContacts(
  contacts: readonly Contact[],
  storage?: ContactStorage,
): ContactStoreResult {
  try {
    const encoded = encodeContacts(contacts);
    storageOrBrowser(storage).setItem(CONTACTS_KEY, encoded.text);
    return { contacts: encoded.contacts };
  } catch {
    return {
      contacts: validateContacts(contacts),
      warning: "Contacts are available for this tab only. Browser storage could not save the list.",
      unavailable: true,
    };
  }
}

export function resolveContact(
  contacts: readonly Contact[],
  chainId: number,
  address: string,
): Contact | undefined {
  const parsedChain = safeStateSchema.shape.chainId.safeParse(chainId);
  const parsedAddress = safeStateSchema.shape.safe.safeParse(address);
  if (!parsedChain.success || !parsedAddress.success) return undefined;
  return contacts.find(
    (contact) => contact.chainId === parsedChain.data && contact.address === parsedAddress.data,
  );
}

export function contactsForChain(
  contacts: readonly Contact[],
  chainId: SafeStateSnapshot["chainId"],
) {
  return contacts
    .filter((contact) => contact.chainId === chainId)
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: "base" }) ||
        left.address.localeCompare(right.address),
    );
}
