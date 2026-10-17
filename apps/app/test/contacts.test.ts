import { describe, expect, it } from "vitest";
import { getAddress, numberToHex, zeroAddress } from "viem";
import {
  CONTACTS_KEY,
  MAX_CONTACTS,
  MAX_CONTACTS_PER_CHAIN,
  addContact,
  contactsForChain,
  editContact,
  loadContacts,
  removeContact,
  repairContacts,
  resolveContact,
  updateContacts,
  validateContacts,
  type Contact,
} from "../src/contacts.js";

class MemoryStorage {
  value: string | null = null;
  writes = 0;
  failRead = false;
  failWrite = false;
  getItem(key: string) {
    expect(key).toBe(CONTACTS_KEY);
    if (this.failRead) throw new Error("read refused");
    return this.value;
  }
  setItem(key: string, value: string) {
    expect(key).toBe(CONTACTS_KEY);
    if (this.failWrite) throw new Error("write refused");
    this.writes += 1;
    this.value = value;
  }
}

const address = (number: number) => getAddress(numberToHex(number, { size: 20 }));
const contact = (number: number, chainId = 1, name = `Contact ${number}`): Contact => ({
  chainId,
  address: address(number),
  name,
});

describe("browser-local contacts", () => {
  it("treats a missing store as an empty address book", () => {
    expect(loadContacts(new MemoryStorage())).toEqual({ contacts: [] });
  });

  it("normalizes valid input and resolves only within the exact chain", () => {
    const saved = addContact([], {
      chainId: 1,
      address: address(1).toLowerCase(),
      name: "  Treasury  ",
    });
    expect(saved).toEqual([contact(1, 1, "Treasury")]);
    expect(resolveContact(saved, 1, address(1))?.name).toBe("Treasury");
    expect(resolveContact(saved, 10, address(1))).toBeUndefined();
    expect(resolveContact(saved, 1, "0x123")).toBeUndefined();
  });

  it.each([
    { chainId: 0, address: address(1), name: "Zero chain" },
    { chainId: 1, address: zeroAddress, name: "Zero address" },
    { chainId: 1, address: "0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", name: "Bad checksum" },
    { chainId: 1, address: address(1), name: "" },
    { chainId: 1, address: address(1), name: "x".repeat(61) },
    { chainId: 1, address: address(1), name: "Control\u007f" },
    { chainId: 1, address: address(1), name: "Unknown", extra: true },
  ])("refuses malformed contact %#", (input) => {
    expect(() => addContact([], input)).toThrow();
  });

  it("refuses duplicate identities and both capacity boundaries", () => {
    expect(() => validateContacts([contact(1), contact(1)])).toThrow(/once per chain/);
    const chainFull = Array.from({ length: MAX_CONTACTS_PER_CHAIN }, (_, index) =>
      contact(index + 1),
    );
    expect(() => addContact(chainFull, contact(1000))).toThrow(/64 contacts per chain/);
    const globallyFull = Array.from({ length: MAX_CONTACTS }, (_, index) =>
      contact(index + 1, index < 64 ? 1 : 10),
    );
    expect(() => addContact(globallyFull, contact(1000, 137))).toThrow(/list is full/);
  });

  it("loads strictly and leaves corrupt or oversized bytes untouched", () => {
    const storage = new MemoryStorage();
    storage.value = JSON.stringify({
      schemaVersion: CONTACTS_KEY,
      contacts: [contact(1)],
      extra: 1,
    });
    expect(loadContacts(storage)).toMatchObject({ contacts: [], unreadable: true });
    const before = storage.value;
    const session = updateContacts(
      [],
      false,
      (current) => addContact(current, contact(2)),
      storage,
    );
    expect(session).toMatchObject({ contacts: [contact(2)], unreadable: true });
    expect(storage.value).toBe(before);
    expect(storage.writes).toBe(0);

    storage.value = "x".repeat(65_537);
    expect(loadContacts(storage)).toMatchObject({ contacts: [], unreadable: true });
  });

  it("keeps unavailable writes in the session without partial persistence", () => {
    const storage = new MemoryStorage();
    storage.failWrite = true;
    const result = updateContacts([], false, (current) => addContact(current, contact(1)), storage);
    expect(result.contacts).toEqual([contact(1)]);
    expect(result.unavailable).toBe(true);
    expect(storage.value).toBeNull();
    expect(storage.writes).toBe(0);

    storage.failWrite = false;
    storage.failRead = true;
    expect(loadContacts(storage)).toMatchObject({ contacts: [], unavailable: true });
  });

  it("repairs only through the explicit repair operation", () => {
    const storage = new MemoryStorage();
    storage.value = "not json";
    const repaired = repairContacts([contact(1)], storage);
    expect(repaired).toEqual({ contacts: [contact(1)] });
    expect(storage.writes).toBe(1);
    expect(loadContacts(storage)).toEqual({ contacts: [contact(1)] });
  });

  it("freshly merges other-chain writes and refuses stale edits and deletes", () => {
    const storage = new MemoryStorage();
    repairContacts([contact(1)], storage);
    const stale = contact(1);
    repairContacts([contact(1, 1, "Renamed elsewhere"), contact(2, 10)], storage);

    expect(() =>
      updateContacts(
        [stale],
        false,
        (current) => editContact(current, stale, { ...stale, name: "Mine" }),
        storage,
      ),
    ).toThrow(/changed in another tab/);
    expect(() =>
      updateContacts([stale], false, (current) => removeContact(current, stale), storage),
    ).toThrow(/changed in another tab/);

    const merged = updateContacts(
      [stale],
      false,
      (current) => addContact(current, contact(3, 1)),
      storage,
    );
    expect(merged.contacts).toEqual([
      contact(1, 1, "Renamed elsewhere"),
      contact(2, 10),
      contact(3, 1),
    ]);
  });

  it("edits identity safely, removes expected records, and orders local search inputs", () => {
    const zulu = contact(1, 1, "Zulu");
    const beta = contact(4, 1, "Beta");
    const initial = [zulu, contact(2, 10, "Other"), contact(3, 1, "alpha")];
    const edited = editContact(initial, zulu, {
      chainId: 1,
      address: address(4),
      name: "Beta",
    });
    expect(contactsForChain(edited, 1).map((entry) => entry.name)).toEqual(["alpha", "Beta"]);
    expect(removeContact(edited, beta)).toEqual([contact(2, 10, "Other"), contact(3, 1, "alpha")]);
  });
});
