import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import {
  loadSubmission,
  saveSubmission,
  MAX_SUBMISSION_BYTES,
  SUBMISSION_KEY,
  type SubmissionRecord,
} from "../src/submission.js";

const safe = getAddress("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed");
const sender = getAddress("0x52908400098527886E0F7030069857D2E4169EE7");
const pending: SubmissionRecord = {
  schemaVersion: "safu.submission.v1",
  status: "wallet-pending",
  chainId: 1,
  safe,
  sender,
  safeTxHash: `0x${"ab".repeat(32)}`,
};
const submitted: SubmissionRecord = {
  schemaVersion: "safu.submission.v1",
  status: "submitted",
  chainId: 1,
  safe,
  transactionHash: `0x${"cd".repeat(32)}`,
};
function memoryStorage() {
  const data = new Map<string, string>();
  const storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
    getItem: vi.fn((key) => data.get(key) ?? null),
    setItem: vi.fn((key, value) => {
      data.set(key, value);
    }),
    removeItem: vi.fn((key) => {
      data.delete(key);
    }),
  };
  return { storage, data };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("tab-scoped submission recovery references", () => {
  it.each([pending, submitted])(
    "roundtrips $status synchronously with canonical fields and no input mutation",
    (record) => {
      const { storage, data } = memoryStorage();
      data.set("unrelated.application", "keep");
      const original = Object.freeze({ ...record });
      const before = JSON.stringify(original);
      expect(saveSubmission(original, storage)).toEqual({});
      expect(JSON.parse(data.get(SUBMISSION_KEY) ?? "")).toEqual(record);
      const loaded = loadSubmission(storage);
      expect(loaded).toEqual({ record });
      expect(loaded.record).not.toBe(original);
      expect(JSON.stringify(original)).toBe(before);
      expect(storage.removeItem).not.toHaveBeenCalled();
      expect(data.get("unrelated.application")).toBe("keep");
    },
  );

  it("normalizes only checksum-valid addresses and hash casing on both boundaries", () => {
    const { storage, data } = memoryStorage();
    const raw: SubmissionRecord = {
      ...pending,
      safe: `0x${safe.slice(2).toLowerCase()}`,
      sender: `0x${sender.slice(2).toLowerCase()}`,
      safeTxHash: `0x${"AB".repeat(32)}`,
    };
    expect(saveSubmission(raw, storage)).toEqual({});
    expect(loadSubmission(storage)).toEqual({ record: pending });
    data.set(SUBMISSION_KEY, JSON.stringify(raw));
    expect(loadSubmission(storage)).toEqual({ record: pending });
    expect(raw.safe).toBe(safe.toLowerCase());
    expect(raw.safeTxHash).toBe(`0x${"AB".repeat(32)}`);
  });

  it("overwrites a pending attempt with one known hash and clears only on explicit request", () => {
    const { storage, data } = memoryStorage();
    expect(loadSubmission(storage)).toEqual({});
    saveSubmission(pending, storage);
    saveSubmission(submitted, storage);
    expect(loadSubmission(storage)).toEqual({ record: submitted });
    expect(data.size).toBe(1);
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(saveSubmission(undefined, storage)).toEqual({});
    expect(storage.removeItem).toHaveBeenCalledExactlyOnceWith(SUBMISSION_KEY);
    expect(loadSubmission(storage)).toEqual({});
  });

  it.each([
    null,
    [],
    {},
    { ...submitted, schemaVersion: "safu.submission.v2" },
    { ...pending, transactionHash: submitted.transactionHash },
    { ...submitted, safeTxHash: pending.safeTxHash, sender },
    { ...pending, signatures: [] },
    { ...submitted, proposal: {} },
    { ...pending, status: "included" },
    { ...pending, chainId: 0 },
    { ...pending, chainId: 1.5 },
    { ...pending, chainId: Number.MAX_SAFE_INTEGER + 1 },
    { ...pending, chainId: "1" },
    { ...pending, safe: "0x1234" },
    { ...pending, safe: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" },
    { ...pending, sender: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD" },
    { ...pending, safeTxHash: "0x01" },
    { ...submitted, transactionHash: "0xzz" },
    {
      schemaVersion: "safu.proposal.v1",
      chainId: 1,
      safe,
      transaction: { data: "0x" },
      safeTxHash: pending.safeTxHash,
    },
  ])(
    "rejects malformed domain or authority-bearing stored input %# without modifying it",
    (input) => {
      const { storage, data } = memoryStorage();
      const text = JSON.stringify(input);
      data.set(SUBMISSION_KEY, text);
      const result = loadSubmission(storage);
      expect(result.record).toBeUndefined();
      expect(result.warning).toMatch(/invalid/);
      expect(data.get(SUBMISSION_KEY)).toBe(text);
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
    },
  );

  it.each(["{", JSON.stringify(pending).slice(0, -1), "not JSON"])(
    "warns on truncated/malformed JSON %# without deleting it",
    (text) => {
      const { storage, data } = memoryStorage();
      data.set(SUBMISSION_KEY, text);
      expect(loadSubmission(storage)).toEqual({ warning: expect.stringMatching(/invalid/) });
      expect(data.get(SUBMISSION_KEY)).toBe(text);
      expect(storage.removeItem).not.toHaveBeenCalled();
    },
  );

  it("enforces actual UTF-8 byte limits before JSON parsing and accepts the exact boundary", () => {
    const { storage, data } = memoryStorage();
    const json = JSON.stringify(submitted);
    data.set(SUBMISSION_KEY, json.padEnd(MAX_SUBMISSION_BYTES, " "));
    expect(loadSubmission(storage)).toEqual({ record: submitted });
    const parse = vi.spyOn(JSON, "parse");
    data.set(SUBMISSION_KEY, json.padEnd(MAX_SUBMISSION_BYTES + 1, " "));
    expect(loadSubmission(storage).warning).toMatch(/too large/);
    data.set(SUBMISSION_KEY, "é".repeat(5000));
    expect(loadSubmission(storage).warning).toMatch(/too large/);
    expect(parse).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("refuses invalid saves without overwriting a previous record or leaking their data", () => {
    const { storage, data } = memoryStorage();
    saveSubmission(submitted, storage);
    const original = data.get(SUBMISSION_KEY);
    const untrusted = { ...pending, signatures: ["PRIVATE_DATA_SENTINEL"] };
    const result = saveSubmission(untrusted, storage);
    expect(result.warning).toMatch(/invalid/);
    expect(result.warning).not.toContain("PRIVATE_DATA_SENTINEL");
    expect(data.get(SUBMISSION_KEY)).toBe(original);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("handles unavailable or throwing sessionStorage getters without blocking startup", () => {
    vi.stubGlobal("window", undefined);
    expect(loadSubmission().warning).toMatch(/could not be read/);
    const unavailable = {};
    Object.defineProperty(unavailable, "sessionStorage", {
      get() {
        throw new Error("PRIVATE_SECURITY_DETAIL");
      },
    });
    vi.stubGlobal("window", unavailable);
    expect(loadSubmission().warning).toMatch(/Check your wallet/);
    expect(saveSubmission(pending).warning).toMatch(/wallet attempt could not be saved/);
    expect(saveSubmission(submitted).warning).toMatch(/Copy the transaction hash/);
    expect(saveSubmission(undefined).warning).toMatch(/could not be cleared/);
    expect(
      JSON.stringify([loadSubmission(), saveSubmission(pending), saveSubmission(submitted)]),
    ).not.toContain("PRIVATE_SECURITY_DETAIL");
  });

  it("reports read, quota and clear failures without changing caller memory or leaking errors", () => {
    const record = Object.freeze({ ...submitted });
    const storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = {
      getItem() {
        throw new Error("PRIVATE_READ_DETAIL");
      },
      setItem() {
        throw new Error("PRIVATE_QUOTA_DETAIL");
      },
      removeItem() {
        throw new Error("PRIVATE_CLEAR_DETAIL");
      },
    };
    expect(loadSubmission(storage).warning).toMatch(/Check your wallet/);
    expect(saveSubmission(record, storage).warning).toMatch(/Copy the transaction hash/);
    expect(saveSubmission(undefined, storage).warning).toMatch(/could not be cleared/);
    expect(record).toEqual(submitted);
    expect(
      JSON.stringify([
        loadSubmission(storage),
        saveSubmission(record, storage),
        saveSubmission(undefined, storage),
      ]),
    ).not.toMatch(/PRIVATE_/);
  });

  it("uses browser session storage rather than local storage by default", () => {
    const { storage, data } = memoryStorage();
    const localStorage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal("window", { sessionStorage: storage, localStorage });
    expect(saveSubmission(pending)).toEqual({});
    expect(loadSubmission()).toEqual({ record: pending });
    expect(data.has(SUBMISSION_KEY)).toBe(true);
    expect(localStorage.getItem).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(localStorage.removeItem).not.toHaveBeenCalled();
  });
});
