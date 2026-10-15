import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress, numberToHex } from "viem";
import {
  loadSavedSafes,
  mergeImportedSafes,
  MAX_SAVED_SAFES,
  MAX_SAVED_SAFES_BYTES,
  removeSavedSafe,
  renameSavedSafe,
  SAVED_SAFES_KEY,
  saveSavedSafes,
  upsertSavedSafe,
  type BookmarkStorage,
  type SavedSafe,
} from "../src/saved-safes.js";

const safe = getAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
const input = { chainId: 1, safe, name: "Treasury" };
function memoryStorage() {
  const data = new Map<string, string>();
  const storage: BookmarkStorage = {
    getItem: vi.fn((key) => data.get(key) ?? null),
    setItem: vi.fn((key, value) => {
      data.set(key, value);
    }),
  };
  return { storage, data };
}
function stored(safes: unknown) {
  return JSON.stringify({ schemaVersion: "safu.saved-safes.v1", safes });
}
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Safe bookmarks", () => {
  it("keeps a fresh cross-tab alias when a delayed discovery import finishes", () => {
    const pending = { ...input, name: "Safe from discovery" };
    const fresh = upsertSavedSafe([], { ...input, name: "New treasury alias" });
    const merged = mergeImportedSafes(fresh, [
      pending,
      { ...input, chainId: 8453, name: "Base treasury" },
    ]);
    expect(merged.find((entry) => entry.chainId === 1)?.name).toBe("New treasury alias");
    expect(merged.find((entry) => entry.chainId === 8453)?.name).toBe("Base treasury");
    expect(fresh).toHaveLength(1);
  });
  it("deduplicates checksum-normalized account identities while keeping networks separate", () => {
    const first = upsertSavedSafe([], { ...input, safe: safe.toLowerCase(), name: "  Treasury  " });
    const renamed = upsertSavedSafe(first, { ...input, name: "Shared treasury" });
    const anotherNetwork = upsertSavedSafe(renamed, { ...input, chainId: 8453 });
    expect(first[0]).toMatchObject({ ...input, id: `1:${safe}` });
    expect(renamed).toHaveLength(1);
    expect(renamed[0]?.name).toBe("Shared treasury");
    expect(anotherNetwork).toHaveLength(2);
    expect(new Set(anotherNetwork.map((entry) => entry.id)).size).toBe(2);
    expect(first[0]?.name).toBe("Treasury");
  });

  it("refuses invalid mixed-case checksums instead of repairing them", () => {
    expect(() =>
      upsertSavedSafe([], { ...input, safe: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" }),
    ).toThrow(/checksum/);
  });

  it("renames and removes only the selected account without changing identity", () => {
    const original = upsertSavedSafe(upsertSavedSafe([], input), {
      ...input,
      chainId: 8453,
      name: "Base treasury",
    });
    const id = `1:${safe}`;
    const renamed = renameSavedSafe(original, id, "  Main treasury  ");
    expect(renamed[0]).toMatchObject({ id, name: "Main treasury", safe, chainId: 1 });
    expect(renamed[1]).toEqual(original[1]);
    expect(removeSavedSafe(renamed, id)).toEqual([original[1]]);
    expect(() => renameSavedSafe(original, "missing", "Name")).toThrow(/no longer exists/);
  });

  it.each(["", "   ", "a".repeat(61), "Treasury\nOwner"])("refuses unusable names %#", (name) => {
    expect(() => upsertSavedSafe([], { ...input, name })).toThrow();
  });

  it("enforces the bookmark limit while permitting a rename at capacity", () => {
    let records: SavedSafe[] = [];
    for (let index = 1; index <= MAX_SAVED_SAFES; index++) {
      records = upsertSavedSafe(records, { ...input, safe: numberToHex(index, { size: 20 }) });
    }
    expect(records).toHaveLength(MAX_SAVED_SAFES);
    expect(() => upsertSavedSafe(records, input)).toThrow(/32/);
    const first = records[0];
    if (!first) throw new Error("Fixture did not create bookmarks");
    expect(renameSavedSafe(records, first.id, "Renamed at capacity")).toHaveLength(MAX_SAVED_SAFES);
  });

  it("persists only versioned bookmark fields and reconstructs identities on reload", () => {
    const { storage, data } = memoryStorage();
    data.set("unrelated.application", "preserve this");
    const records = upsertSavedSafe([], input);
    expect(saveSavedSafes(records, storage)).toEqual({});
    const text = data.get(SAVED_SAFES_KEY);
    expect(text).toBe(stored([{ chainId: 1, safe, name: "Treasury" }]));
    expect(loadSavedSafes(storage)).toEqual({ safes: records });
    expect(data.get("unrelated.application")).toBe("preserve this");
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("deduplicates stored bookmarks after canonical address validation", () => {
    const { storage, data } = memoryStorage();
    data.set(
      SAVED_SAFES_KEY,
      stored([input, { ...input, safe: safe.toLowerCase(), name: "Latest name" }]),
    );
    expect(loadSavedSafes(storage).safes).toEqual([
      { ...input, id: `1:${safe}`, name: "Latest name" },
    ]);
  });

  it.each([
    "{",
    JSON.stringify({ schemaVersion: "future", safes: [] }),
    stored([{ ...input, nonce: "7" }]),
    stored([{ ...input, safe: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" }]),
    stored([{ ...input, chainId: "1" }]),
    stored(Array.from({ length: MAX_SAVED_SAFES + 1 }, () => input)),
  ])("warns about invalid persisted data without changing storage %#", (text) => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, text);
    const result = loadSavedSafes(storage);
    expect(result.safes).toEqual([]);
    expect(result.warning).toMatch(/invalid/);
    expect(data.get(SAVED_SAFES_KEY)).toBe(text);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("refuses oversized storage before parsing and leaves it untouched", () => {
    const { storage, data } = memoryStorage();
    const text = " ".repeat(MAX_SAVED_SAFES_BYTES + 1);
    data.set(SAVED_SAFES_KEY, text);
    expect(loadSavedSafes(storage)).toMatchObject({
      safes: [],
      warning: expect.stringMatching(/too large/),
    });
    expect(data.get(SAVED_SAFES_KEY)).toBe(text);
  });

  it("warns when storage access is denied or persistence fails", () => {
    const denied: BookmarkStorage = {
      getItem() {
        throw new Error("Storage disabled");
      },
      setItem() {
        throw new Error("Storage quota exceeded");
      },
    };
    expect(loadSavedSafes(denied)).toMatchObject({
      safes: [],
      warning: expect.stringMatching(/could not be read/),
    });
    expect(saveSavedSafes(upsertSavedSafe([], input), denied).warning).toMatch(
      /could not be saved/,
    );
    vi.stubGlobal("window", {
      get localStorage() {
        throw new Error("Browser denied storage");
      },
    });
    expect(loadSavedSafes().warning).toMatch(/could not be read/);
    expect(saveSavedSafes([]).warning).toMatch(/could not be saved/);
  });
});
