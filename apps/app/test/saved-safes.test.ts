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
  updateSavedSafes,
  readSavedSafesRecovery,
  repairSavedSafeNames,
  type BookmarkStorage,
  type SavedSafe,
} from "../src/saved-safes.js";

import { createBrowserDataTransfer } from "../src/browser-data.js";
import { displayFileName } from "../src/presentation-text.js";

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

describe("explicit stored bookmark name recovery", () => {
  const invalid = { ...input, name: "Team\u200dTreasury\u202e" };
  const peer = { ...input, chainId: 8453, name: "Peer treasury" };
  const original = JSON.stringify(
    { schemaVersion: SAVED_SAFES_KEY, safes: [invalid, peer] },
    null,
    2,
  );

  it("keeps the exact raw snapshot until one intentional name-only write", () => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, original);
    const snapshot = readSavedSafesRecovery(storage);
    expect(snapshot.text).toBe(original);
    expect(snapshot.safes?.map(({ needsName }) => needsName)).toEqual([true, false]);
    expect(displayFileName(snapshot.safes?.[0]?.name ?? "", 60)).toBe("Team\\u200dTreasury\\u202e");
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(data.get(SAVED_SAFES_KEY)).toBe(original);
    repairSavedSafeNames(snapshot.text, ["Team treasury", peer.name], false, storage);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(loadSavedSafes(storage)).toEqual({
      safes: [
        { ...input, name: "Team treasury", id: `1:${safe}` },
        { ...peer, id: `8453:${safe}` },
      ],
    });
  });

  it.each(["\ud800", "\udfff"])(
    "refuses literal unpaired surrogates before a lossy Blob backup or repair",
    async (surrogate) => {
      const { storage, data } = memoryStorage();
      // This raw JSON contains a literal code unit, not JSON.stringify's safe \u escape.
      const raw = `{"schemaVersion":"${SAVED_SAFES_KEY}","safes":[{"chainId":1,"safe":"${safe}","name":"Team${surrogate}"}]}`;
      expect(raw).toContain(surrogate);
      expect(await new Blob([raw]).text()).not.toBe(raw);
      data.set(SAVED_SAFES_KEY, raw);
      expect(() => readSavedSafesRecovery(storage)).toThrow(/cannot be downloaded exactly/);
      expect(() => repairSavedSafeNames(raw, ["Team"], false, storage)).toThrow(
        /cannot be downloaded exactly/,
      );
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(data.get(SAVED_SAFES_KEY)).toBe(raw);
    },
  );

  it("retains an exact downloadable JSON escape and permits explicit surrogate-name repair", async () => {
    const { storage, data } = memoryStorage();
    const text = stored([{ ...input, name: "Team\ud800" }]);
    expect(text).toContain("\\ud800");
    data.set(SAVED_SAFES_KEY, text);
    const snapshot = readSavedSafesRecovery(storage);
    expect(snapshot.safes?.[0]?.needsName).toBe(true);
    expect(await new Blob([snapshot.text]).text()).toBe(text);
    expect(data.get(SAVED_SAFES_KEY)).toBe(text);
    repairSavedSafeNames(snapshot.text, ["Team"], false, storage);
    expect(loadSavedSafes(storage).safes[0]).toMatchObject({ ...input, name: "Team" });
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it.each([
    "{invalid",
    JSON.stringify({ schemaVersion: "future", safes: [invalid] }),
    stored([{ ...invalid, safe: "0x1234" }]),
    stored([{ ...invalid, safe: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" }]),
    stored([{ ...invalid, chainId: 0 }]),
    stored([{ ...invalid, extra: true }]),
    stored([{ ...invalid, name: "a".repeat(61) }]),
    stored([invalid, { ...invalid, safe: safe.toLowerCase() }]),
    stored(Array.from({ length: 33 }, (_, index) => ({ ...invalid, chainId: index + 1 }))),
  ])("offers only exact raw download for unsupported data", (text) => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, text);
    expect(readSavedSafesRecovery(storage)).toEqual({ text });
    expect(() => repairSavedSafeNames(text, ["Repaired"], false, storage)).toThrow(
      /does not support name-only recovery/,
    );
    expect(data.get(SAVED_SAFES_KEY)).toBe(text);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("bounds raw input before parsing and refuses denied or missing reads", () => {
    const { storage, data } = memoryStorage();
    for (const text of ["x".repeat(MAX_SAVED_SAFES_BYTES + 1), "€".repeat(6000)]) {
      data.set(SAVED_SAFES_KEY, text);
      expect(() => readSavedSafesRecovery(storage)).toThrow(/16 KiB/);
      expect(data.get(SAVED_SAFES_KEY)).toBe(text);
    }
    const exact = `${original}${" ".repeat(MAX_SAVED_SAFES_BYTES - new TextEncoder().encode(original).byteLength)}`;
    data.set(SAVED_SAFES_KEY, exact);
    expect(readSavedSafesRecovery(storage).text).toBe(exact);
    data.clear();
    expect(() => readSavedSafesRecovery(storage)).toThrow(/No stored bookmark/);
    vi.mocked(storage.getItem).mockImplementation(() => {
      throw new Error("Private storage failure");
    });
    expect(() => readSavedSafesRecovery(storage)).toThrow(
      "Stored bookmarks could not be read. No data was changed.",
    );
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("refuses peer changes, tab-only data and invalid replacements without writing", () => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, original);
    const snapshot = readSavedSafesRecovery(storage);
    expect(() => repairSavedSafeNames(snapshot.text, ["Team", peer.name], true, storage)).toThrow(
      /fresh page/,
    );
    for (const names of [["Team"], ["Team", "Renamed peer"], ["\u202e", peer.name]]) {
      expect(() => repairSavedSafeNames(snapshot.text, names, false, storage)).toThrow();
    }
    expect(data.get(SAVED_SAFES_KEY)).toBe(original);
    const changed = stored([invalid, peer, { ...input, chainId: 10 }]);
    data.set(SAVED_SAFES_KEY, changed);
    expect(() => repairSavedSafeNames(snapshot.text, ["Team", peer.name], false, storage)).toThrow(
      /changed/,
    );
    expect(data.get(SAVED_SAFES_KEY)).toBe(changed);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("does not trust mutable preview identities and preserves data on failed writes", () => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, original);
    const snapshot = readSavedSafesRecovery(storage);
    if (!snapshot.safes?.[0]) throw new Error("Expected recoverable row");
    snapshot.safes[0].chainId = 999;
    snapshot.safes[0].name = "Forged preview";
    vi.mocked(storage.setItem).mockImplementation(() => {
      throw new Error("Private write failure");
    });
    expect(() => repairSavedSafeNames(snapshot.text, ["Team", peer.name], false, storage)).toThrow(
      "Repaired names could not be saved. Stored data was not changed.",
    );
    expect(data.get(SAVED_SAFES_KEY)).toBe(original);
    vi.mocked(storage.setItem).mockImplementation((key, text) => data.set(key, text));
    repairSavedSafeNames(snapshot.text, ["Team", peer.name], false, storage);
    expect(loadSavedSafes(storage).safes[0]).toMatchObject({ chainId: 1, safe, name: "Team" });
  });

  it("repairs all 32 distinct identities, requiring explicit whitespace replacement too", () => {
    const { storage, data } = memoryStorage();
    const rows = Array.from({ length: 32 }, (_, index) => ({
      ...input,
      chainId: index + 1,
      name: index === 0 ? " Treasury " : `Team\u200d${index}`,
    }));
    const text = stored(rows);
    data.set(SAVED_SAFES_KEY, text);
    expect(readSavedSafesRecovery(storage).safes?.every((entry) => entry.needsName)).toBe(true);
    repairSavedSafeNames(
      text,
      rows.map((_, index) => `Treasury ${index}`),
      false,
      storage,
    );
    expect(
      loadSavedSafes(storage).safes.map(({ chainId, safe: address }) => [chainId, address]),
    ).toEqual(rows.map(({ chainId, safe: address }) => [chainId, address]));
    expect(storage.setItem).toHaveBeenCalledTimes(1);
  });

  it("refuses a denied commit reread without retrying or writing", () => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, original);
    const snapshot = readSavedSafesRecovery(storage);
    vi.mocked(storage.getItem).mockImplementation(() => {
      throw new Error("Private read error");
    });
    expect(() => repairSavedSafeNames(snapshot.text, ["Team", peer.name], false, storage)).toThrow(
      "Stored bookmarks could not be read. No data was changed.",
    );
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(data.get(SAVED_SAFES_KEY)).toBe(original);
  });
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
    expect(() => renameSavedSafe(original, "missing", " ")).toThrow(/no longer exists/);
  });

  it.each([
    "",
    "   ",
    "a".repeat(61),
    "Treasury\nOwner",
    "Treasury\u202eOwner",
    "Treasury\u2066Owner",
    "Treasury\ud800Owner",
  ])("refuses unusable names %#", (name) => {
    expect(() => upsertSavedSafe([], { ...input, name })).toThrow();
    const original = upsertSavedSafe([], input);
    const before = JSON.stringify(original);
    expect(() => renameSavedSafe(original, `1:${safe}`, name)).toThrow(
      name.trim() ? /1 to 60 characters.*control or direction marks/ : /Enter an account name/,
    );
    expect(JSON.stringify(original)).toBe(before);
  });

  it("preserves ordinary international bookmark names", () => {
    expect(upsertSavedSafe([], { ...input, name: "München 財務 🧭" })[0]?.name).toBe(
      "München 財務 🧭",
    );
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
    stored([{ ...input, name: "Persisted\u202eName" }]),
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
  it.each(["Treasury\u202eName", "Treasury 👩‍💻"])(
    "preserves the entire legacy store through tab-local add, rename, remove and discovery: %s",
    (name) => {
      const { storage, data } = memoryStorage();
      const original = stored([
        { ...input, name },
        { ...input, chainId: 8453, name: "Other" },
      ]);
      data.set(SAVED_SAFES_KEY, original);
      const initial = loadSavedSafes(storage);
      expect(initial.safes).toEqual([]);
      expect(initial.warning).toMatch(/invalid/);
      const added = updateSavedSafes(
        initial.safes,
        { sessionOnly: false, readProtected: false },
        (current) => upsertSavedSafe(current, input),
        storage,
      );
      expect(added).toMatchObject({
        sessionOnly: true,
        warning: expect.stringContaining(initial.warning ?? "missing"),
      });
      expect(added.warning).toContain("Stored data was not overwritten");
      expect(data.get(SAVED_SAFES_KEY)).toBe(original);
      const renamed = updateSavedSafes(
        added.safes,
        added,
        (current) => renameSavedSafe(current, `1:${safe}`, "Tab treasury"),
        storage,
      );
      expect(renamed.safes[0]?.name).toBe("Tab treasury");
      expect(data.get(SAVED_SAFES_KEY)).toBe(original);
      const discovered = updateSavedSafes(
        renamed.safes,
        renamed,
        (current) =>
          mergeImportedSafes(current, [{ ...input, chainId: 10, name: "Tab discovery" }]),
        storage,
      );
      expect(discovered.safes).toHaveLength(2);
      expect(data.get(SAVED_SAFES_KEY)).toBe(original);
      const removed = updateSavedSafes(
        discovered.safes,
        discovered,
        (current) => removeSavedSafe(current, `1:${safe}`),
        storage,
      );
      expect(removed.safes).toMatchObject([{ chainId: 10, safe, name: "Tab discovery" }]);
      expect(removed.sessionOnly).toBe(true);
      expect(data.get(SAVED_SAFES_KEY)).toBe(original);
      expect(storage.setItem).not.toHaveBeenCalled();
      const exported = createBrowserDataTransfer(removed.safes, []);
      expect(exported.safes).toEqual([{ chainId: 10, safe, name: "Tab discovery" }]);
      expect(data.get(SAVED_SAFES_KEY)).toBe(original);
    },
  );

  it.each(["{", stored([{ ...input, safe: "invalid" }]), " ".repeat(MAX_SAVED_SAFES_BYTES + 1)])(
    "preserves other unreadable stores and their original warning during a mutation %#",
    (original) => {
      const { storage, data } = memoryStorage();
      data.set(SAVED_SAFES_KEY, original);
      const before = loadSavedSafes(storage);
      const result = updateSavedSafes(
        [],
        { sessionOnly: false, readProtected: false },
        (current) => upsertSavedSafe(current, input),
        storage,
      );
      expect(result.warning).toContain(before.warning);
      expect(result.sessionOnly).toBe(true);
      expect(data.get(SAVED_SAFES_KEY)).toBe(original);
      expect(storage.setItem).not.toHaveBeenCalled();
    },
  );

  it("does not write after a failed read even when setItem would succeed", () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new Error("Read denied");
      }),
      setItem: vi.fn(),
    };
    const result = updateSavedSafes(
      [],
      { sessionOnly: false, readProtected: false },
      (current) => upsertSavedSafe(current, input),
      storage,
    );
    expect(result.sessionOnly).toBe(true);
    expect(result.warning).toContain("could not be read");
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("retains failed-write session changes and saves them when storage recovers", () => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, stored([input]));
    vi.mocked(storage.setItem).mockImplementationOnce(() => {
      throw new Error("Quota");
    });
    const renamed = updateSavedSafes(
      [],
      { sessionOnly: false, readProtected: false },
      (current) => renameSavedSafe(current, `1:${safe}`, "Session treasury"),
      storage,
    );
    expect(renamed.sessionOnly).toBe(true);
    expect(renamed.readProtected).toBe(false);
    expect(renamed.warning).toContain("could not be saved");
    expect(data.get(SAVED_SAFES_KEY)).toBe(stored([input]));
    const recovered = updateSavedSafes(
      renamed.safes,
      renamed,
      (current) => upsertSavedSafe(current, { ...input, chainId: 10 }),
      storage,
    );
    expect(recovered.sessionOnly).toBe(false);
    expect(recovered.warning).toBeUndefined();
    expect(loadSavedSafes(storage).safes).toEqual(recovered.safes);
    expect(recovered.safes[0]?.name).toBe("Session treasury");
  });

  it("uses current readable records and refuses invalid mutations before any write", () => {
    const { storage, data } = memoryStorage();
    data.set(SAVED_SAFES_KEY, stored([{ ...input, name: "Peer name" }]));
    const result = updateSavedSafes(
      upsertSavedSafe([], input),
      { sessionOnly: false, readProtected: false },
      (current) => upsertSavedSafe(current, { ...input, chainId: 10 }),
      storage,
    );
    expect(result.safes[0]?.name).toBe("Peer name");
    expect(result.sessionOnly).toBe(false);
    const accepted = data.get(SAVED_SAFES_KEY);
    vi.mocked(storage.setItem).mockClear();
    expect(() =>
      updateSavedSafes(
        result.safes,
        { sessionOnly: false, readProtected: false },
        (current) => upsertSavedSafe(current, { ...input, name: "Bad\u202eName" }),
        storage,
      ),
    ).toThrow();
    expect(data.get(SAVED_SAFES_KEY)).toBe(accepted);
    expect(storage.setItem).not.toHaveBeenCalled();
  });
  it.each(["read-denied", "invalid-store"])(
    "never overwrites recovered records from a partial protected session: %s",
    (mode) => {
      const { storage, data } = memoryStorage();
      const original = stored([input, { ...input, chainId: 8453, name: "Prior other" }]);
      const peer = { ...input, chainId: 137, name: "Peer addition" };
      const repaired = stored([input, { ...input, chainId: 8453, name: "Prior other" }, peer]);
      data.set(SAVED_SAFES_KEY, mode === "invalid-store" ? "{" : original);
      if (mode === "read-denied")
        vi.mocked(storage.getItem).mockImplementationOnce(() => {
          throw new Error("Read denied");
        });
      const added = updateSavedSafes(
        [],
        { sessionOnly: false, readProtected: false },
        (current) => upsertSavedSafe(current, { ...input, chainId: 10, name: "Tab only" }),
        storage,
      );
      expect(added.readProtected).toBe(true);
      expect(storage.setItem).not.toHaveBeenCalled();
      // The underlying store recovers, including a peer write never seen by this tab.
      data.set(SAVED_SAFES_KEY, repaired);
      const renamed = updateSavedSafes(
        added.safes,
        added,
        (current) => renameSavedSafe(current, `10:${safe}`, "Tab renamed"),
        storage,
      );
      const discovered = updateSavedSafes(
        renamed.safes,
        renamed,
        (current) =>
          mergeImportedSafes(current, [{ ...input, chainId: 42161, name: "Tab discovered" }]),
        storage,
      );
      const removed = updateSavedSafes(
        discovered.safes,
        discovered,
        (current) => removeSavedSafe(current, `10:${safe}`),
        storage,
      );
      expect(removed.safes).toMatchObject([{ chainId: 42161, name: "Tab discovered" }]);
      expect(removed).toMatchObject({ sessionOnly: true, readProtected: true });
      expect(removed.warning).toContain("previously unreadable");
      expect(data.get(SAVED_SAFES_KEY)).toBe(repaired);
      expect(storage.setItem).not.toHaveBeenCalled();
      // A newly loaded tab reads the complete repaired list rather than the partial session.
      expect(loadSavedSafes(storage).safes).toHaveLength(3);
    },
  );
});
