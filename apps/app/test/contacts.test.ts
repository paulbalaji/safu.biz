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
  resetContacts,
  resolveContact,
  retryContacts,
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
    expect(addContact([], contact(2, 1, "München 財務 🧭"))[0]?.name).toBe("München 財務 🧭");
  });

  it.each([
    { chainId: 0, address: address(1), name: "Zero chain" },
    { chainId: 1, address: zeroAddress, name: "Zero address" },
    { chainId: 1, address: "0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", name: "Bad checksum" },
    { chainId: 1, address: address(1), name: "" },
    { chainId: 1, address: address(1), name: "x".repeat(61) },
    { chainId: 1, address: address(1), name: "Control\u007f" },
    { chainId: 1, address: address(1), name: "Reversed\u202eName" },
    { chainId: 1, address: address(1), name: "Isolated\u2066Name" },
    { chainId: 1, address: address(1), name: "Unpaired\ud800Name" },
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
      [],
      false,
      (current) => addContact(current, contact(2)),
      storage,
    );
    expect(session.state).toMatchObject({ contacts: [contact(2)], unreadable: true });
    expect(storage.value).toBe(before);
    expect(storage.writes).toBe(0);

    storage.value = "x".repeat(65_537);
    expect(loadContacts(storage)).toMatchObject({ contacts: [], unreadable: true });

    storage.value = JSON.stringify({
      schemaVersion: CONTACTS_KEY,
      contacts: [contact(1, 1, "Persisted\u202eName")],
    });
    expect(loadContacts(storage)).toMatchObject({ contacts: [], unreadable: true });
  });

  it("keeps unavailable writes in the session without partial persistence", () => {
    const storage = new MemoryStorage();
    storage.failWrite = true;
    const result = updateContacts(
      [],
      [],
      false,
      (current) => addContact(current, contact(1)),
      storage,
    );
    expect(result.state.contacts).toEqual([contact(1)]);
    expect(result.state.unavailable).toBe(true);
    expect(storage.value).toBeNull();
    expect(storage.writes).toBe(0);

    storage.failWrite = false;
    storage.failRead = true;
    expect(loadContacts(storage)).toMatchObject({ contacts: [], unavailable: true });
  });

  it("replaces unreadable bytes only through the explicit reset operation", () => {
    const storage = new MemoryStorage();
    storage.value = "not json";
    const repaired = resetContacts([contact(1)], storage);
    expect(repaired).toEqual({ contacts: [contact(1)] });
    expect(storage.writes).toBe(1);
    expect(loadContacts(storage)).toEqual({ contacts: [contact(1)] });
  });

  it("freshly merges other-chain writes and refuses stale edits and deletes", () => {
    const storage = new MemoryStorage();
    resetContacts([contact(1)], storage);
    const stale = contact(1);
    resetContacts([contact(1, 1, "Renamed elsewhere"), contact(2, 10)], storage);

    expect(() =>
      updateContacts(
        [stale],
        [stale],
        false,
        (current) => editContact(current, stale, { ...stale, name: "Mine" }),
        storage,
      ),
    ).toThrow(/changed in another tab/);
    expect(() =>
      updateContacts([stale], [stale], false, (current) => removeContact(current, stale), storage),
    ).toThrow(/changed in another tab/);

    const merged = updateContacts(
      [stale],
      [stale],
      false,
      (current) => addContact(current, contact(3, 1)),
      storage,
    );
    expect(merged.state.contacts).toEqual([
      contact(1, 1, "Renamed elsewhere"),
      contact(2, 10),
      contact(3, 1),
    ]);
  });

  it("retries session additions against a fresh store without dropping peer contacts", () => {
    const storage = new MemoryStorage();
    const baseline = [contact(1)];
    resetContacts(baseline, storage);
    storage.failWrite = true;
    const session = updateContacts(
      baseline,
      baseline,
      false,
      (current) => addContact(current, contact(2)),
      storage,
    );
    storage.failWrite = false;
    resetContacts([contact(1), contact(3, 10)], storage);

    const recovered = retryContacts(baseline, session.state.contacts, storage);
    expect(recovered).toEqual({
      state: { contacts: [contact(1), contact(3, 10), contact(2)] },
      baseline: [contact(1), contact(3, 10), contact(2)],
    });
    expect(loadContacts(storage).contacts).toEqual([contact(1), contact(3, 10), contact(2)]);
  });

  it("keeps unreadable retry bytes intact until an explicit reset", () => {
    const storage = new MemoryStorage();
    const baseline = [contact(1)];
    const session = [contact(1), contact(2)];
    storage.value = "{peer-corruption";

    const recovered = retryContacts(baseline, session, storage);
    expect(recovered).toMatchObject({
      state: { contacts: session, unreadable: true },
      baseline,
    });
    expect(storage.value).toBe("{peer-corruption");
    expect(storage.writes).toBe(0);

    expect(resetContacts(session, storage)).toEqual({ contacts: session });
    expect(loadContacts(storage).contacts).toEqual(session);
  });

  it("refuses conflicting peer edits without replacing valid saved bytes", () => {
    const storage = new MemoryStorage();
    const baseline = [contact(1)];
    const session = [contact(1, 1, "My edit")];
    const peer = [contact(1, 1, "Peer edit")];
    resetContacts(peer, storage);
    const before = storage.value;

    const recovered = retryContacts(baseline, session, storage);
    expect(recovered.state).toMatchObject({ contacts: session });
    expect(recovered.state.warning).toMatch(/changed in another tab/);
    expect(recovered.baseline).toEqual(baseline);
    expect(storage.value).toBe(before);
    expect(loadContacts(storage).contacts).toEqual(peer);
  });

  it("retains the fresh peer baseline across a failed retry write", () => {
    const storage = new MemoryStorage();
    const baseline = [contact(1)];
    const session = [contact(1), contact(2)];
    const peer = [contact(1), contact(3, 10)];
    resetContacts(peer, storage);
    storage.failWrite = true;

    const failed = retryContacts(baseline, session, storage);
    expect(failed.state).toMatchObject({
      contacts: [contact(1), contact(3, 10), contact(2)],
      unavailable: true,
    });
    expect(failed.baseline).toEqual(peer);

    storage.failWrite = false;
    const recovered = retryContacts(failed.baseline, failed.state.contacts, storage);
    expect(recovered.state).toEqual({ contacts: [contact(1), contact(3, 10), contact(2)] });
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
