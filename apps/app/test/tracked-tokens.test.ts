import { describe, expect, it, vi } from "vitest";
import { numberToHex, getAddress } from "viem";
import type { SafeTokenReference } from "@safu/core";
import {
  addTrackedToken,
  loadTrackedTokens,
  removeTrackedToken,
  updateTrackedTokens,
  readTrackedTokens,
  TRACKED_TOKENS_KEY,
  MAX_TRACKED_TOKEN_BYTES,
  MAX_TRACKED_TOKEN_RECORDS,
} from "../src/tracked-tokens.js";

const safe = getAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
const entry = (index = 1, chainId = 1): SafeTokenReference => ({
  chainId,
  safe,
  token: numberToHex(index, { size: 20 }),
});
function memory() {
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
  };
  return { values, storage };
}
function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return {
    promise,
    resolve(value: T) {
      if (!resolve) throw new Error("Missing test resolver");
      resolve(value);
    },
  };
}

describe("tracked token preferences", () => {
  it("roundtrips generated scoped addresses, preserving disjoint accounts and no observed state", () => {
    const { values, storage } = memory();
    let tokens: SafeTokenReference[] = [];
    for (let chainId = 1; chainId <= 16; chainId++) {
      for (let index = 1; index <= 8; index++) {
        const input = entry(index, chainId);
        const result = updateTrackedTokens(
          tokens,
          false,
          (current) => addTrackedToken(current, input),
          storage,
        );
        tokens = result.tokens;
        expect(result.warning).toBeUndefined();
        expect(loadTrackedTokens(storage).tokens).toEqual(tokens);
        expect(
          new Set(tokens.map((item) => `${item.chainId}:${item.safe}:${item.token}`)).size,
        ).toBe(tokens.length);
      }
    }
    const text = values.get(TRACKED_TOKENS_KEY);
    if (!text) throw new Error("No saved tokens");
    const serialized: unknown = JSON.parse(text);
    expect(serialized).toEqual({ schemaVersion: TRACKED_TOKENS_KEY, tokens });
    expect(text).not.toMatch(/balance|decimals|symbol|nonce|signature|provider/);
    const removed = removeTrackedToken(tokens, entry(1, 3));
    expect(removed.filter((item) => item.chainId !== 3)).toEqual(
      tokens.filter((item) => item.chainId !== 3),
    );
    expect(removed).toHaveLength(tokens.length - 1);
  });
  it("deduplicates normalized checksums, refuses malformed or zero addresses and bounds each scope", () => {
    const input = { ...entry(), token: safe.toLowerCase() };
    const tokens = addTrackedToken([], input);
    expect(addTrackedToken(tokens, { ...input, token: safe })).toEqual(tokens);
    expect(() => addTrackedToken([], { ...entry(), token: safe.slice(0, -1) + "D" })).toThrow(
      /checksum/,
    );
    expect(() => addTrackedToken([], entry(0))).toThrow();
    expect(() => addTrackedToken([], { ...entry(), symbol: "Trusted" })).toThrow();
    const full = Array.from({ length: 8 }, (_, index) => entry(index + 1));
    expect(() => addTrackedToken(full, entry(9))).toThrow(/8/);
    expect(addTrackedToken(full, entry(9, 2))).toHaveLength(9);
  });
  it("enforces the global record bound and permits removal at capacity", () => {
    const full = Array.from({ length: MAX_TRACKED_TOKEN_RECORDS }, (_, index) =>
      entry((index % 8) + 1, Math.floor(index / 8) + 1),
    );
    expect(() => addTrackedToken(full, entry(1, 100))).toThrow(/full/);
    expect(removeTrackedToken(full, entry())).toHaveLength(MAX_TRACKED_TOKEN_RECORDS - 1);
  });
  it("applies mutations to fresh storage, retaining other tabs' additions and removals", () => {
    const { storage } = memory();
    const old = updateTrackedTokens(
      [],
      false,
      (current) => addTrackedToken(current, entry()),
      storage,
    ).tokens;
    updateTrackedTokens(old, false, (current) => addTrackedToken(current, entry(2, 2)), storage);
    const merged = updateTrackedTokens(
      old,
      false,
      (current) => addTrackedToken(current, entry(3)),
      storage,
    );
    expect(merged.tokens).toEqual([entry(), entry(2, 2), entry(3)]);
    const removed = updateTrackedTokens(
      old,
      false,
      (current) => removeTrackedToken(current, entry()),
      storage,
    );
    expect(removed.tokens).toEqual([entry(2, 2), entry(3)]);
  });
  it("keeps failed-write session entries rather than restoring an older persisted list", () => {
    const { storage } = memory();
    updateTrackedTokens([], false, (current) => addTrackedToken(current, entry()), storage);
    storage.setItem.mockImplementation(() => {
      throw new Error("quota");
    });
    const failed = updateTrackedTokens(
      [entry()],
      false,
      (current) => addTrackedToken(current, entry(2)),
      storage,
    );
    expect(failed.warning).toMatch(/session/);
    const next = updateTrackedTokens(
      failed.tokens,
      true,
      (current) => removeTrackedToken(current, entry()),
      storage,
    );
    expect(next.tokens).toEqual([entry(2)]);
    expect(next.warning).toBeDefined();
  });
  it.each([
    "{",
    JSON.stringify({ schemaVersion: "future", tokens: [] }),
    JSON.stringify({ schemaVersion: TRACKED_TOKENS_KEY, tokens: [{ ...entry(), balance: "1" }] }),
    JSON.stringify({
      schemaVersion: TRACKED_TOKENS_KEY,
      tokens: Array.from({ length: 9 }, (_, index) => entry(index + 1)),
    }),
    " ".repeat(MAX_TRACKED_TOKEN_BYTES + 1),
  ])("warns without rewriting malformed or oversized persisted preferences %#", (text) => {
    const { values, storage } = memory();
    values.set(TRACKED_TOKENS_KEY, text);
    expect(loadTrackedTokens(storage)).toMatchObject({ tokens: [], warning: expect.any(String) });
    expect(values.get(TRACKED_TOKENS_KEY)).toBe(text);
    expect(storage.setItem).not.toHaveBeenCalled();
  });
  it("supports usable session addresses when browser storage is denied", () => {
    const denied = {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("denied");
      },
    };
    expect(loadTrackedTokens(denied).warning).toBeDefined();
    const result = updateTrackedTokens(
      [],
      false,
      (current) => addTrackedToken(current, entry()),
      denied,
    );
    expect(result.tokens).toEqual([entry()]);
    expect(result.warning).toMatch(/session/);
  });
});

describe("open-account token read pool", () => {
  it("caps active reads at two and advances rows only when a slot settles", async () => {
    const tokens = Array.from({ length: 8 }, (_, index) => entry(index + 1));
    const gates = tokens.map(() => deferred<string>());
    const started: number[] = [];
    const observed: unknown[] = [];
    const done = readTrackedTokens(
      tokens,
      new AbortController().signal,
      (token) => {
        const index = tokens.indexOf(token);
        started.push(index);
        const gate = gates[index];
        if (!gate) throw new Error("Missing gate");
        return gate.promise;
      },
      (_, result) => {
        observed.push(result);
      },
    );
    expect(started).toEqual([0, 1]);
    gates[0]?.resolve("first");
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);
    for (const gate of gates) gate.resolve("ok");
    await done;
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(observed).toHaveLength(8);
  });
  it("discards late results and starts no queued rows after cancellation", async () => {
    const control = new AbortController();
    const gate = deferred<string>();
    const read = vi.fn(() => gate.promise);
    const settled = vi.fn();
    const done = readTrackedTokens(
      Array.from({ length: 8 }, (_, index) => entry(index + 1)),
      control.signal,
      read,
      settled,
    );
    expect(read).toHaveBeenCalledTimes(2);
    control.abort();
    gate.resolve("old Safe data");
    await done;
    expect(read).toHaveBeenCalledTimes(2);
    expect(settled).not.toHaveBeenCalled();
  });
  it("makes failed rows unavailable without preventing later queued addresses", async () => {
    const observed: unknown[] = [];
    await readTrackedTokens(
      [entry(), entry(2), entry(3)],
      new AbortController().signal,
      async (token) => {
        if (token.token === entry().token) throw new Error("unavailable");
        return token.token;
      },
      (_, result) => {
        observed.push(result);
      },
    );
    expect(observed).toHaveLength(3);
    expect(
      observed.filter(
        (result) => typeof result === "object" && result !== null && "error" in result,
      ),
    ).toHaveLength(1);
  });
});
