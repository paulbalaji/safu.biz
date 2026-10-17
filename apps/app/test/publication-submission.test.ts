import { describe, expect, it } from "vitest";
import {
  PUBLICATION_SUBMISSION_KEY,
  createPublicationJournal,
  type PublicationSubmission,
} from "../src/publication-submission.js";
const record: PublicationSubmission = {
  schemaVersion: "safu.publication-submission.v1",
  status: "wallet-pending",
  kind: "proposal",
  chainId: 31337,
  safe: "0x1111111111111111111111111111111111111111",
  safeTxHash: `0x${"ab".repeat(32)}`,
  payer: "0x2222222222222222222222222222222222222222",
  publisher: "0x3333333333333333333333333333333333333333",
};
function storage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}
describe("publication submission journal", () => {
  it("roundtrips pending and accepted references separately from execution", () => {
    const target = storage();
    const journal = createPublicationJournal(target);
    expect(journal.read()).toBeUndefined();
    journal.write(record);
    expect(journal.read()).toEqual(record);
    const accepted = {
      ...record,
      status: "submitted",
      transactionHash: `0x${"cd".repeat(32)}`,
    } as const;
    journal.write(accepted);
    expect(journal.read()).toEqual(accepted);
    expect([...target.data.keys()]).toEqual([PUBLICATION_SUBMISSION_KEY]);
    journal.write(undefined);
    expect(journal.read()).toBeUndefined();
  });
  it("refuses corrupted, oversized and mixed-kind records without deleting recovery hints", () => {
    const target = storage();
    const journal = createPublicationJournal(target);
    for (const text of ["{}", JSON.stringify({ ...record, kind: "execution" }), " ".repeat(8193)]) {
      target.setItem(PUBLICATION_SUBMISSION_KEY, text);
      expect(() => journal.read()).toThrow("could not be read");
      expect(target.getItem(PUBLICATION_SUBMISSION_KEY)).toBe(text);
    }
  });
  it("reports unavailable storage for both persistence and acknowledgement", () => {
    const fail = () => {
      throw new Error("blocked");
    };
    const journal = createPublicationJournal({ getItem: fail, setItem: fail, removeItem: fail });
    expect(() => journal.read()).toThrow("could not be read");
    expect(() => journal.write(record)).toThrow("could not be saved");
    expect(() => journal.write(undefined)).toThrow("could not be saved");
  });
});
