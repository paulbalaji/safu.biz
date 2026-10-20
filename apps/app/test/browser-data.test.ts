import { describe, expect, it, vi } from "vitest";
import { getAddress, numberToHex, zeroAddress } from "viem";
import {
  BROWSER_DATA_SCHEMA_VERSION,
  BrowserDataPreviewStaleError,
  MAX_BROWSER_DATA_BYTES,
  applyBrowserData,
  createBrowserDataTransfer,
  previewBrowserData,
  readBrowserDataFile,
  type BrowserDataFile,
  type BrowserDataStorage,
  type BrowserDataTransfer,
} from "../src/browser-data.js";
import { CONTACTS_KEY, encodeContacts, type Contact } from "../src/contacts.js";
import {
  SAVED_SAFES_KEY,
  encodeSavedSafes,
  upsertSavedSafe,
  type SavedSafe,
} from "../src/saved-safes.js";

const address = (value: number) => getAddress(numberToHex(value, { size: 20 }));
const saved = (value: number, name = `Safe ${value}`, chainId = 1): SavedSafe => {
  const result = upsertSavedSafe([], { chainId, safe: address(value), name })[0];
  if (!result) throw new Error("Saved Safe fixture was not created");
  return result;
};
const contact = (value: number, name = `Contact ${value}`, chainId = 1): Contact => ({
  chainId,
  address: address(value),
  name,
});

class MemoryStorage implements BrowserDataStorage {
  readonly values = new Map<string, string>();
  readonly writes: string[] = [];
  failRead = false;
  failKeys = new Set<string>();
  getItem(key: string) {
    if (this.failRead) throw new Error("Controlled read refusal");
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.writes.push(key);
    if (this.failKeys.has(key)) throw new Error("Controlled write refusal");
    this.values.set(key, value);
  }
  seed(safes: readonly SavedSafe[], contacts: readonly Contact[]) {
    this.values.set(SAVED_SAFES_KEY, encodeSavedSafes(safes).text);
    this.values.set(CONTACTS_KEY, encodeContacts(contacts).text);
    this.writes.length = 0;
  }
}

function transfer(
  safes: readonly SavedSafe[] = [],
  contacts: readonly Contact[] = [],
): BrowserDataTransfer {
  return createBrowserDataTransfer(safes, contacts);
}

function file(
  input: unknown,
  size?: number,
  read: () => Promise<string> = async () => JSON.stringify(input),
): BrowserDataFile {
  const text = JSON.stringify(input);
  return {
    name: "browser-data.json",
    size: size ?? new TextEncoder().encode(text).byteLength,
    text: read,
  };
}

describe("browser-data transfer", () => {
  it("exports only the strict canonical Safe and Contact fields", () => {
    const one = saved(1, "  Treasury  ");
    const two = contact(2, "  Operations  ");
    const result = createBrowserDataTransfer([{ ...one, extra: "ignored" } as SavedSafe], [two]);
    expect(result).toEqual({
      schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
      safes: [{ chainId: 1, safe: address(1), name: "Treasury" }],
      contacts: [{ chainId: 1, address: address(2), name: "Operations" }],
    });
    expect(JSON.stringify(result)).not.toMatch(/id|extra|nonce|approval|wallet/);
  });

  it("roundtrips canonical Unicode names without mutating either input", async () => {
    const safes = Object.freeze([Object.freeze(saved(1, "財務 Safe"))]);
    const contacts = Object.freeze([Object.freeze(contact(2, "Ops 🧭"))]);
    const exported = createBrowserDataTransfer(safes, contacts);
    const parsed = await readBrowserDataFile(file(exported), () => true);
    expect(parsed).toEqual(exported);
    expect(safes[0]?.name).toBe("財務 Safe");
    expect(contacts[0]?.name).toBe("Ops 🧭");
  });

  it.each([
    { schemaVersion: "future", safes: [], contacts: [] },
    { schemaVersion: BROWSER_DATA_SCHEMA_VERSION, safes: [], contacts: [], extra: true },
    { schemaVersion: BROWSER_DATA_SCHEMA_VERSION, safes: "bad", contacts: [] },
    {
      schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
      safes: [{ chainId: 1, safe: "0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed", name: "Bad" }],
      contacts: [],
    },
    {
      schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
      safes: [],
      contacts: [{ chainId: 1, address: zeroAddress, name: "Zero" }],
    },
    {
      schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
      safes: [],
      contacts: [{ chainId: 1, address: address(2), name: "Control\u0085" }],
    },
  ])("refuses a malformed strict envelope %#", async (input) => {
    await expect(readBrowserDataFile(file(input), () => true)).rejects.toThrow();
  });

  it("refuses duplicate identities instead of choosing a row", async () => {
    const one = saved(1);
    const input = {
      schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
      safes: [
        { chainId: one.chainId, safe: one.safe, name: one.name },
        { chainId: one.chainId, safe: one.safe, name: "Other" },
      ],
      contacts: [],
    };
    await expect(readBrowserDataFile(file(input), () => true)).rejects.toThrow(/once per chain/);
    const duplicateContacts = {
      schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
      safes: [],
      contacts: [contact(2), contact(2, "Other")],
    };
    await expect(readBrowserDataFile(file(duplicateContacts), () => true)).rejects.toThrow(
      /once per chain/,
    );
  });

  it("explains invalid file rows without exposing validator internals or storage recovery advice", async () => {
    await expect(
      readBrowserDataFile(
        file({ schemaVersion: BROWSER_DATA_SCHEMA_VERSION, safes: [], contacts: [contact(0)] }),
        () => true,
      ),
    ).rejects.toThrow("Contacts in this browser-data file are invalid. Check addresses and names.");
    await expect(
      readBrowserDataFile(
        file({
          schemaVersion: BROWSER_DATA_SCHEMA_VERSION,
          safes: [{ chainId: 1, safe: "invalid", name: "Treasury" }],
          contacts: [],
        }),
        () => true,
      ),
    ).rejects.toThrow("Safes in this browser-data file are invalid. Check addresses and names.");
  });

  it("checks declared and actual UTF-8 size and fences a late file read", async () => {
    const valid = transfer();
    const oversizedDeclared = file(valid, MAX_BROWSER_DATA_BYTES + 1);
    await expect(readBrowserDataFile(oversizedDeclared, () => true)).rejects.toThrow(/96 KiB/);
    expect(oversizedDeclared.text).not.toHaveProperty("mock");

    const oversizedUtf8 = file(valid, 1, async () => `"${"é".repeat(MAX_BROWSER_DATA_BYTES / 2)}"`);
    await expect(readBrowserDataFile(oversizedUtf8, () => true)).rejects.toThrow(/96 KiB/);

    let current = true;
    let release: ((text: string) => void) | undefined;
    const held = file(valid, 1, () => new Promise((resolve) => (release = resolve)));
    const pending = readBrowserDataFile(held, () => current);
    current = false;
    release?.(JSON.stringify(valid));
    await expect(pending).rejects.toThrow(/no longer active/);
  });

  it("previews additions, exact rows and conflicts without writing", () => {
    const storage = new MemoryStorage();
    storage.seed([saved(1, "Current"), saved(2, "Same")], [contact(3, "Current contact")]);
    const preview = previewBrowserData(
      transfer(
        [saved(1, "Imported"), saved(2, "Same"), saved(4, "New")],
        [contact(3, "Imported contact"), contact(5, "New contact")],
      ),
      storage,
    );
    expect(preview.additions).toEqual({ safes: 1, contacts: 1 });
    expect(preview.unchanged).toEqual({ safes: 1, contacts: 0 });
    expect(
      preview.conflicts.map(({ kind, currentName, importedName }) => ({
        kind,
        currentName,
        importedName,
      })),
    ).toEqual([
      { kind: "safe", currentName: "Current", importedName: "Imported" },
      { kind: "contact", currentName: "Current contact", importedName: "Imported contact" },
    ]);
    expect(storage.writes).toEqual([]);
  });

  it("keeps conflict names by default, adds missing rows and never removes local rows", () => {
    const storage = new MemoryStorage();
    storage.seed([saved(1, "Current"), saved(9, "Local only")], [contact(2, "Current")]);
    const preview = previewBrowserData(
      transfer([saved(1, "Imported"), saved(3, "New")], [contact(2, "Imported"), contact(4)]),
      storage,
    );
    const result = applyBrowserData(preview, false, storage);
    expect(result.safes.status).toBe("applied");
    expect(result.contacts.status).toBe("applied");
    expect(result.safes.records.map(({ name }) => name)).toEqual(["Current", "Local only", "New"]);
    expect(result.contacts.records.map(({ name }) => name)).toEqual(["Current", "Contact 4"]);
    expect(storage.writes).toEqual([SAVED_SAFES_KEY, CONTACTS_KEY]);
  });

  it("replaces only conflicting names when explicitly selected", () => {
    const storage = new MemoryStorage();
    storage.seed([saved(1, "Current")], [contact(2, "Current")]);
    const preview = previewBrowserData(
      transfer([saved(1, "Imported")], [contact(2, "Imported")]),
      storage,
    );
    const result = applyBrowserData(preview, true, storage);
    expect(result.safes.records[0]?.name).toBe("Imported");
    expect(result.contacts.records[0]?.name).toBe("Imported");
  });

  it.each([SAVED_SAFES_KEY, CONTACTS_KEY])(
    "refuses a stale %s preview before either write",
    (key) => {
      const storage = new MemoryStorage();
      storage.seed([saved(1)], [contact(2)]);
      const preview = previewBrowserData(transfer([saved(3)], [contact(4)]), storage);
      storage.values.set(
        key,
        key === SAVED_SAFES_KEY
          ? encodeSavedSafes([saved(1), saved(5, "Peer")]).text
          : encodeContacts([contact(2), contact(5, "Peer")]).text,
      );
      expect(() => applyBrowserData(preview, false, storage)).toThrow(BrowserDataPreviewStaleError);
      expect(storage.writes).toEqual([]);
    },
  );

  it("refuses a merged Safe count over 32 without writing either store", () => {
    const storage = new MemoryStorage();
    storage.seed(
      Array.from({ length: 32 }, (_, index) => saved(index + 1)),
      [],
    );
    expect(() => previewBrowserData(transfer([saved(1000)], [contact(2)]), storage)).toThrow(
      "You can save up to 32 Safes. Remove one before importing another.",
    );
    expect(storage.writes).toEqual([]);
  });

  it("refuses a merged per-chain Contact count over 64 before writing either store", () => {
    const storage = new MemoryStorage();
    storage.seed(
      [],
      Array.from({ length: 64 }, (_, index) => contact(index + 1)),
    );
    expect(() => previewBrowserData(transfer([saved(1)], [contact(1000)]), storage)).toThrow(
      "Save up to 64 contacts per chain.",
    );
    expect(storage.writes).toEqual([]);
  });

  it("prevalidates both lower store limits before Apply", () => {
    const storage = new MemoryStorage();
    storage.seed(
      [],
      Array.from({ length: 128 }, (_, index) =>
        contact(index + 1, `Contact ${index + 1}`, index < 64 ? 1 : 10),
      ),
    );
    expect(() =>
      previewBrowserData(transfer([], [contact(1000, "Overflow", 137)]), storage),
    ).toThrow("Imported Contacts would exceed 128 total or 64 per network. Remove entries first.");
    expect(storage.writes).toEqual([]);
  });

  it.each([[CONTACTS_KEY], [SAVED_SAFES_KEY], [SAVED_SAFES_KEY, CONTACTS_KEY]])(
    "reports exact write outcomes without rolling back or skipping the other key: %j",
    (...failKeys) => {
      const storage = new MemoryStorage();
      storage.seed([], []);
      for (const key of failKeys) storage.failKeys.add(key);
      const result = applyBrowserData(
        previewBrowserData(transfer([saved(1)], [contact(2)]), storage),
        false,
        storage,
      );
      expect(result).toMatchObject({
        safes: { status: failKeys.includes(SAVED_SAFES_KEY) ? "failed" : "applied" },
        contacts: { status: failKeys.includes(CONTACTS_KEY) ? "failed" : "applied" },
      });
      expect(storage.writes).toEqual([SAVED_SAFES_KEY, CONTACTS_KEY]);
      expect(storage.values.get(SAVED_SAFES_KEY)?.includes(address(1))).toBe(
        !failKeys.includes(SAVED_SAFES_KEY),
      );
      expect(storage.values.get(CONTACTS_KEY)?.includes(address(2))).toBe(
        !failKeys.includes(CONTACTS_KEY),
      );
    },
  );

  it("does not touch unreadable or unavailable stores", () => {
    const storage = new MemoryStorage();
    storage.seed([], []);
    storage.values.set(CONTACTS_KEY, "{broken");
    expect(() => previewBrowserData(transfer([saved(1)], [contact(2)]), storage)).toThrow(
      /readable and fully saved/,
    );
    expect(storage.writes).toEqual([]);
    storage.failRead = true;
    expect(() => previewBrowserData(transfer(), storage)).toThrow(/readable and fully saved/);
  });

  it("performs no writes when the import changes nothing", () => {
    const storage = new MemoryStorage();
    storage.seed([saved(1)], [contact(2)]);
    const result = applyBrowserData(
      previewBrowserData(transfer([saved(1)], [contact(2)]), storage),
      false,
      storage,
    );
    expect(result.safes.status).toBe("unchanged");
    expect(result.contacts.status).toBe("unchanged");
    expect(storage.writes).toEqual([]);
  });

  it("reports an unreadable file without exposing its contents", async () => {
    const unreadable = file(
      transfer(),
      1,
      vi.fn(async () => Promise.reject(new Error("secret"))),
    );
    await expect(readBrowserDataFile(unreadable, () => true)).rejects.toThrow(
      /Could not read browser-data.json/,
    );
  });

  it("visibly escapes unsafe file-name characters in refusals", async () => {
    const unsafe: BrowserDataFile = {
      name: "backup\u202ejson\nfile",
      size: 1,
      text: vi.fn(async () => "{"),
    };
    const failure = readBrowserDataFile(unsafe, () => true);
    await expect(failure).rejects.toThrow("backup\\u202ejson\\u000afile is not valid JSON");
    await expect(failure).rejects.not.toThrow(unsafe.name);
  });
});
