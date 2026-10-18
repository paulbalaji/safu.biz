import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { MAX_CALLDATA_BYTES, createProposal } from "@safu/core";
import {
  RETAINED_IMPORT_LIMITS,
  retainedPageReferenceSchema,
  type RetainedPageReference,
} from "@safu/core/retained-imports";
import { getAddress, zeroAddress, type Hex } from "viem";
import { retainedArchiveByteLength } from "../src/retained-import-bytes.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
function proposal(data: Hex, nonce = 0) {
  return createProposal({
    ...scope,
    transaction: {
      to: zeroAddress,
      data,
      nonce: String(nonce),
      operation: 0,
      value: "0",
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
}
const candidate = {
  owner: getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef1234"),
  signature: `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
};
function page(candidateCount: number) {
  return retainedPageReferenceSchema.parse({
    schemaVersion: "safu.safe-import.v1",
    ...scope,
    kind: "pending",
    offset: 0,
    source: "safe-transaction-service",
    retrievedAt: "2026-10-17T00:00:00Z",
    status: "ok",
    coverage: "source-page",
    examined: 1,
    rejected: 0,
    duplicates: 0,
    nextOffset: null,
    hasMore: false,
    rows: [
      {
        proposal: `0x${"a".repeat(64)}`,
        approvalCandidates: Array.from({ length: candidateCount }, () => ({ ...candidate })),
        examinedApprovals: candidateCount,
        invalidApprovals: 0,
        unsupportedApprovals: 0,
        source: {
          isExecuted: false,
          isSuccessful: null,
          transactionHash: null,
          blockNumber: null,
          submissionDate: null,
          executionDate: null,
        },
      },
    ],
  });
}

function pageWithMetadata(dates: readonly string[], candidateCount = 0) {
  const parsed = page(candidateCount),
    row = parsed.rows[0];
  if (!row) throw new Error("Missing metadata row fixture");
  return retainedPageReferenceSchema.parse({
    ...parsed,
    rows: [
      {
        ...row,
        source: {
          ...row.source,
          proposer: candidate.owner,
          approvalMetadata: dates.map((submissionDate, index) => ({
            owner: candidate.owner,
            signatureHash: `0x${index.toString(16).padStart(64, "0")}`,
            submissionDate,
          })),
        },
      },
    ],
  });
}

function captures(...pages: RetainedPageReference[]) {
  return [{ pages: pages.map((reference) => ({ page: reference })) }];
}

describe("retained archive JSON byte accounting", () => {
  it("matches the UTF-8 oracle for generated metadata counts, dates and aliases", () => {
    const dates = [
      "2026-10-17T00:00:00Z",
      "2026-10-17T00:00:00.123Z",
      "2026-10-17T05:30:00+05:30",
      "2026-10-16T16:00:00-08:00",
    ];
    let seed = 0x16d4e5f6;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const counts = [0, 1, 256, ...Array.from({ length: 80 }, () => next() % 257)];
    for (const count of counts) {
      const selected = Array.from({ length: count }, (_, index) => {
        const date = dates[(index + next()) % dates.length];
        if (date === undefined) throw new Error("Missing generated metadata date");
        return date;
      });
      const parsed = pageWithMetadata(selected),
        metadata = parsed.rows[0]?.source.approvalMetadata;
      if (!metadata) throw new Error("Missing generated metadata fixture");
      const state = {
        scope,
        captures: [],
        proposals: [],
        page: parsed,
        alias: metadata,
        duplicatePage: parsed,
        "é中💩\ud800": { text: '"\\\n', unrelated: [{ submissionDate: "💩" }] },
      };
      expect(retainedArchiveByteLength(state, [], captures(parsed, parsed))).toBe(
        Buffer.byteLength(JSON.stringify(state), "utf8"),
      );
      expect(retainedArchiveByteLength(state, [], captures(structuredClone(parsed)))).toBe(
        Buffer.byteLength(JSON.stringify(state), "utf8"),
      );
    }
  });

  it("falls back to native JSON for own and inherited metadata or candidate hooks", () => {
    const fixtures = [
      () => {
        const parsed = pageWithMetadata(["2026-10-17T00:00:00Z"]),
          metadata = parsed.rows[0]?.source.approvalMetadata;
        if (!metadata) throw new Error("Missing own metadata-array hook fixture");
        Object.defineProperty(metadata, "toJSON", {
          value: () => ({ text: "é中💩", source: "own-array" }),
        });
        return parsed;
      },
      () => {
        const parsed = pageWithMetadata(["2026-10-17T00:00:00Z"]),
          metadata = parsed.rows[0]?.source.approvalMetadata;
        if (!metadata) throw new Error("Missing inherited metadata-array hook fixture");
        const prototype = Object.assign(Object.create(Array.prototype) as object, {
          toJSON: () => ({ text: "é中💩", source: "inherited-array" }),
        });
        Object.setPrototypeOf(metadata, prototype);
        return parsed;
      },
      () => {
        const parsed = pageWithMetadata(["2026-10-17T00:00:00Z"]),
          entry = parsed.rows[0]?.source.approvalMetadata?.[0];
        if (!entry) throw new Error("Missing own metadata-item hook fixture");
        Object.defineProperty(entry, "toJSON", { value: () => "own-item-💩" });
        return parsed;
      },
      () => {
        const parsed = pageWithMetadata(["2026-10-17T00:00:00Z"]),
          entry = parsed.rows[0]?.source.approvalMetadata?.[0];
        if (!entry) throw new Error("Missing inherited metadata-item hook fixture");
        Object.setPrototypeOf(entry, { toJSON: () => "inherited-item-💩" });
        return parsed;
      },
      () => {
        const parsed = page(1),
          candidates = parsed.rows[0]?.approvalCandidates;
        if (!candidates) throw new Error("Missing inherited candidate-array hook fixture");
        const prototype = Object.assign(Object.create(Array.prototype) as object, {
          toJSON: () => ({ text: "candidate-array-💩" }),
        });
        Object.setPrototypeOf(candidates, prototype);
        return parsed;
      },
    ];
    for (const fixture of fixtures) {
      const parsed = fixture();
      const state = { scope, captures: [], proposals: [], page: parsed };
      expect(retainedArchiveByteLength(state, [], captures(parsed))).toBe(
        Buffer.byteLength(JSON.stringify(state), "utf8"),
      );
    }
  });

  it("keeps changed raw metadata outside the validated identity on native accounting", () => {
    const original = pageWithMetadata(["2026-10-17T00:00:00Z"]);
    const changed = structuredClone(original),
      changedEntry = changed.rows[0]?.source.approvalMetadata?.[0];
    if (!changedEntry) throw new Error("Missing changed raw metadata fixture");
    Object.defineProperty(changedEntry, "submissionDate", { value: '"中💩\\\n' });
    const changedState = { scope, captures: [], proposals: [], page: changed };
    expect(retainedArchiveByteLength(changedState, [], captures(original))).toBe(
      Buffer.byteLength(JSON.stringify(changedState), "utf8"),
    );
  });

  it("preserves the exact archive limit and one-byte-over classification", () => {
    const parsed = pageWithMetadata(["2026-10-17T00:00:00Z", "2026-10-17T05:30:00+05:30"]);
    const state = { scope, captures: [], proposals: [], page: parsed, padding: "" };
    const base = Buffer.byteLength(JSON.stringify(state), "utf8");
    state.padding = "a".repeat(RETAINED_IMPORT_LIMITS.storedBytes - base);
    expect(Buffer.byteLength(JSON.stringify(state), "utf8")).toBe(
      RETAINED_IMPORT_LIMITS.storedBytes,
    );
    expect(retainedArchiveByteLength(state, [], captures(parsed))).toBe(
      RETAINED_IMPORT_LIMITS.storedBytes,
    );
    state.padding += "a";
    expect(retainedArchiveByteLength(state, [], captures(parsed))).toBe(
      RETAINED_IMPORT_LIMITS.storedBytes + 1,
    );
  });

  it("matches the independent UTF-8 oracle for every candidate count, aliases and mixed case", () => {
    const item = proposal("0x");
    for (let count = 0; count <= 256; count++) {
      const parsed = page(count),
        row = parsed.rows[0];
      if (!row) throw new Error("Missing candidate array fixture");
      const state = {
        scope,
        captures: [],
        proposals: [item],
        page: parsed,
        alias: row.approvalCandidates,
        duplicatePage: parsed,
        "é中💩\ud800": { data: '"\\\n', approvalCandidates: [{ owner: "é", signature: "💩" }] },
      };
      const expected = Buffer.byteLength(JSON.stringify(state));
      expect(retainedArchiveByteLength(state, [item], captures(parsed, parsed))).toBe(expected);
      expect(retainedArchiveByteLength(state, [item], captures(structuredClone(parsed)))).toBe(
        expected,
      );
    }
  });

  it("counts raw changed arrays, toJSON hooks and unrelated Unicode natively", () => {
    const parsed = page(256),
      row = parsed.rows[0];
    if (!row) throw new Error("Missing changed candidate fixture");
    const changed = [{ ...row.approvalCandidates[0], signature: "中💩\ud800" }];
    const hooked = Object.assign([...changed], {
      toJSON: () => ({ text: "é中💩", signature: "\\\n" }),
    });
    const hookedCandidate = { ...candidate, toJSON: () => "💩" };
    const state = {
      scope,
      captures: [],
      proposals: [],
      parsed,
      changed,
      hooked,
      candidateHook: [hookedCandidate],
      aliases: [row.approvalCandidates, row.approvalCandidates],
    };
    expect(retainedArchiveByteLength(state, [], captures(parsed))).toBe(
      Buffer.byteLength(JSON.stringify(state)),
    );
    const ownHook = page(1),
      ownRow = ownHook.rows[0];
    if (!ownRow) throw new Error("Missing own hook fixture");
    Object.defineProperty(ownRow.approvalCandidates, "toJSON", {
      value() {
        return this;
      },
    });
    const ownState = { scope, captures: [], proposals: [], page: ownHook };
    expect(retainedArchiveByteLength(ownState, [], captures(ownHook))).toBe(
      Buffer.byteLength(JSON.stringify(ownState)),
    );
    expect(() =>
      retainedArchiveByteLength({ ...state, unsupported: 1n }, [], captures(parsed)),
    ).toThrow();
  });

  it("matches the maximum two-capture candidate graph without caching changed identities", () => {
    const pages = Array.from({ length: 40 }, () => {
      const parsed = page(256),
        row = parsed.rows[0];
      if (!row) throw new Error("Missing maximum candidate fixture");
      return retainedPageReferenceSchema.parse({ ...parsed, examined: 2, rows: [row, { ...row }] });
    });
    const state = { scope, captures: [], proposals: [], pages };
    expect(retainedArchiveByteLength(state, [], captures(...pages))).toBe(
      Buffer.byteLength(JSON.stringify(state)),
    );
    const fresh = structuredClone(state);
    expect(retainedArchiveByteLength(fresh, [], captures(...pages))).toBe(
      Buffer.byteLength(JSON.stringify(fresh)),
    );
  });

  it("keeps exact native counting for mixed calldata, empty captures and absent captures", () => {
    const item = proposal(`0x${"ab".repeat(MAX_CALLDATA_BYTES)}`),
      parsed = pageWithMetadata(["2026-10-17T00:00:00Z", "2026-10-17T05:30:00+05:30"], 256);
    const state = { proposals: [item], page: parsed, label: "é中💩\ud800\n" };
    const expected = Buffer.byteLength(JSON.stringify(state));
    expect(retainedArchiveByteLength(state, [item], captures(parsed))).toBe(expected);
    expect(retainedArchiveByteLength(state, [item], captures())).toBe(expected);
    expect(retainedArchiveByteLength(state, [item], [])).toBe(expected);
  });

  it("matches independent Node UTF-8 accounting for generated hex and arbitrary Unicode elsewhere", () => {
    let seed = 0xc3517f9a;
    const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const strings = ["", '"\\\n\r\t\b\f', "é中💩", "\ud800", "\udfff", "\u2028\u2029"];
    const sizes = [0, 1, 2047, 2048, 2049, MAX_CALLDATA_BYTES];
    for (let index = 0; index < 80; index++) {
      const size = sizes[index] ?? next() % 4096;
      const data: Hex = `0x${Array.from({ length: size }, () =>
        (next() & 255).toString(16).padStart(2, "0"),
      ).join("")}`;
      const item = proposal(data, index);
      const text = strings[index % strings.length];
      if (text === undefined) throw new Error("Missing Unicode fixture");
      const state = {
        scope,
        captures: [],
        proposals: [item],
        [text]: {
          data: text,
          nested: [null, false, next(), text, { [text]: text }],
          clonedTransaction: { ...item.transaction, data: text },
        },
      };
      const expected = Buffer.byteLength(JSON.stringify(state), "utf8");
      expect(retainedArchiveByteLength(state, [item], [])).toBe(expected);
      expect(retainedArchiveByteLength(state, [], [])).toBe(expected);
      // Matching fields, hash and data do not grant a different object identity.
      expect(retainedArchiveByteLength(state, [structuredClone(item)], [])).toBe(expected);
    }
  });

  it("counts every occurrence of a validated identity and keeps raw changed data native", () => {
    const original = proposal(`0x${"ab".repeat(MAX_CALLDATA_BYTES)}`);
    for (const raw of ["0xa\n", "0xa\r", "0xa\u2028", "0xAB", "中💩", "\ud800"]) {
      const state = {
        scope,
        captures: [],
        proposals: [original, { ...original, transaction: { ...original.transaction, data: raw } }],
        alias: { ...original, transaction: original.transaction },
      };
      // Raw values are intentionally not admitted to the validated identity set.
      const expected = Buffer.byteLength(JSON.stringify(state));
      expect(retainedArchiveByteLength(state, [original], [])).toBe(expected);
    }
  });

  it("preserves native serialization refusal and never retains a whitelist between calls", () => {
    const original = proposal("0xabcdef");
    const state = { scope, captures: [], proposals: [original] };
    expect(retainedArchiveByteLength(state, [original], [])).toBe(
      Buffer.byteLength(JSON.stringify(state)),
    );
    const changed = {
      ...state,
      proposals: [{ ...original, transaction: { ...original.transaction, data: "💩" } }],
    };
    expect(retainedArchiveByteLength(changed, [], [])).toBe(
      Buffer.byteLength(JSON.stringify(changed)),
    );
    expect(() =>
      retainedArchiveByteLength({ ...state, unsupported: 1n }, [original], []),
    ).toThrow();
    const circular = { ...state, cycle: {} };
    circular.cycle = circular;
    expect(() => retainedArchiveByteLength(circular, [original], [])).toThrow();
  });
});
