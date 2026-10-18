import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { MAX_CALLDATA_BYTES, createProposal, type OwnerSignature } from "@safu/core";
import { safeImportPageSchema } from "@safu/core/safe-import";
import {
  RETAINED_IMPORT_LIMITS,
  parseRetainedImportPageWithDigest,
  retainedPageReferenceSchema,
  type RetainedPageReference,
} from "@safu/core/retained-imports";
import { bytesToHex, getAddress, zeroAddress, type Hex } from "viem";
import { retainedImportStorage } from "../src/retained-import-storage.js";
import { RetainedImportController } from "../src/retained-imports.js";
import { MemoryRetainedDatabase, legacyStorage } from "./retained-import-storage-memory.js";

const scope = { chainId: 1, safe: "0x1111111111111111111111111111111111111111" } as const;
const now = Date.parse("2026-10-17T00:00:00Z");
const captureId = "00000000-0000-4000-8000-000000000001";
const capability = "00000000-0000-4000-8000-000000000010";
const query = `chainId=1&safe=${scope.safe}`;
const proposal = (nonce: string) =>
  createProposal({
    ...scope,
    transaction: {
      to: "0x2222222222222222222222222222222222222222",
      value: "1",
      data: "0x",
      operation: 0,
      nonce,
      safeTxGas: "0",
      baseGas: "0",
      gasPrice: "0",
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
    },
  });
const selected = proposal("7"),
  neighbor = proposal("8");
const page = safeImportPageSchema.parse({
  schemaVersion: "safu.safe-import.v1",
  ...scope,
  kind: "pending",
  offset: 0,
  source: "safe-transaction-service",
  retrievedAt: new Date(now).toISOString(),
  status: "ok",
  coverage: "source-page",
  examined: 2,
  rejected: 0,
  duplicates: 0,
  nextOffset: null,
  hasMore: false,
  rows: [selected, neighbor].map((item) => ({
    proposal: item,
    approvalCandidates: [],
    examinedApprovals: 0,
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
  })),
});
const pageWithApprovals = safeImportPageSchema.parse({
  ...page,
  rows: page.rows.map((row, index) =>
    index === 0
      ? {
          ...row,
          approvalCandidates: [
            {
              owner: getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef1234"),
              signature: `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
            },
          ],
          examinedApprovals: 1,
        }
      : row,
  ),
});
const metadataOwner = getAddress("0x0123456789abcdef0123456789abcdef01234567");
const pageWithMetadata = safeImportPageSchema.parse({
  ...page,
  rows: page.rows.map((row, index) =>
    index === 0
      ? {
          ...row,
          source: {
            ...row.source,
            proposer: metadataOwner,
            approvalMetadata: [
              {
                owner: metadataOwner,
                signatureHash: `0x${"a".repeat(64)}`,
                submissionDate: "2026-10-17T00:00:00Z",
              },
            ],
          },
        }
      : row,
  ),
});
function corruptCandidate(candidate: OwnerSignature, corruption: "signature" | "checksum") {
  if (corruption === "signature") {
    candidate.signature = `0x${candidate.signature.slice(2, -2)}00`;
    return;
  }
  const index = candidate.owner.search(/[a-fA-F]/),
    character = candidate.owner[index];
  if (index < 2 || character === undefined) throw new Error("Missing checksum fixture character");
  const toggled =
    character === character.toUpperCase() ? character.toLowerCase() : character.toUpperCase();
  candidate.owner = `0x${candidate.owner.slice(2, index)}${toggled}${candidate.owner.slice(index + 1)}`;
}

async function fixture(sourcePage = page) {
  const database = new MemoryRetainedDatabase();
  const productStorage = retainedImportStorage({
    transaction: async (action) => {
      const before = structuredClone(database.records);
      try {
        return await action(database);
      } catch (error) {
        database.records.clear();
        for (const [key, value] of before) database.records.set(key, value);
        throw error;
      }
    },
    setAlarm: (at) => database.setAlarm(at),
    deleteAlarm: () => database.deleteAlarm(),
  });
  const storage = legacyStorage(database, productStorage);
  const controller = new RetainedImportController(
    productStorage,
    { confirm: async () => true },
    () => now,
  );
  const post = (path: string, body: unknown) =>
    controller.fetch(
      new Request(`https://archive${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${capability}` },
        body: JSON.stringify(body),
      }),
    );
  expect(
    (
      await post("/internal/captures", {
        scope,
        captureId,
        capability,
        reservationId: "00000000-0000-4000-8000-000000000020",
        expiresAt: "2026-10-24T00:00:00Z",
      })
    ).status,
  ).toBe(201);
  expect(
    (await post(`/internal/captures/${captureId}/pages`, { generation: 0, page: sourcePage }))
      .status,
  ).toBe(200);
  const read = (path: string) =>
    controller.fetch(
      new Request(`https://archive${path}${path.includes("?") ? "&" : "?"}${query}`),
    );
  return { database, storage, post, read };
}

const encodedBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
function indexWithByteTotal<T extends Record<string, unknown>>(projection: T, recordBytes: number) {
  let storedBytes = 1;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const next = encodedBytes({ ...projection, storedBytes }) + recordBytes;
    if (next === storedBytes) return { ...projection, storedBytes };
    storedBytes = next;
  }
  throw new Error("Test byte ledger did not converge");
}

async function installPageReadView(
  database: MemoryRetainedDatabase,
  key: string,
  transformed: unknown,
  accepted: boolean,
) {
  const storedCaptureKey = `retained-imports:capture:${captureId}`,
    originalCapture = await database.get<Record<string, unknown>>(storedCaptureKey),
    originalIndex = await database.get<Record<string, unknown>>("retained-imports:index:v2");
  if (!originalCapture || !originalIndex) throw new Error("Missing transformed read fixture");
  const pages = originalCapture.pages;
  if (!Array.isArray(pages)) throw new Error("Missing transformed page metadata");
  const nextPages = pages.map(async (entry) => {
    if (!entry || typeof entry !== "object" || entry.kind !== "pending" || entry.offset !== 0)
      return entry;
    const next = { ...entry, recordBytes: encodedBytes(transformed) };
    if (!accepted) return next;
    const reference = retainedPageReferenceSchema.parse(transformed),
      proposals = new Map(
        [selected, neighbor].map(
          (savedProposal) => [savedProposal.safeTxHash, savedProposal] as const,
        ),
      );
    const referenceDigest = bytesToHex(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(reference))),
      ),
    );
    return parseRetainedImportPageWithDigest({
      ...reference,
      rows: reference.rows.map((row) => {
        const savedProposal = proposals.get(row.proposal);
        if (!savedProposal) throw new Error("Missing transformed proposal fixture");
        return { ...row, proposal: savedProposal };
      }),
    }).then(({ digest, byteLength }) => ({
      ...next,
      digest,
      referenceDigest,
      pageBytes: byteLength,
    }));
  });
  const resolvedPages = await Promise.all(nextPages),
    nextCapture = { ...originalCapture, pages: resolvedPages },
    captures = originalIndex.captures;
  if (!Array.isArray(captures)) throw new Error("Missing transformed capture index");
  const nextCaptures = captures.map((entry) =>
    entry && typeof entry === "object" && entry.captureId === captureId
      ? {
          ...entry,
          recordBytes: encodedBytes(nextCapture),
          pageRecordsBytes: resolvedPages.reduce(
            (total, pageMetadata) =>
              total +
              (pageMetadata &&
              typeof pageMetadata === "object" &&
              typeof pageMetadata.recordBytes === "number"
                ? pageMetadata.recordBytes
                : 0),
            0,
          ),
        }
      : entry,
  );
  const projection = {
      schemaVersion: originalIndex.schemaVersion,
      scope: originalIndex.scope,
      captures: nextCaptures,
      proposals: originalIndex.proposals,
    },
    proposals = Array.isArray(originalIndex.proposals) ? originalIndex.proposals : [],
    recordBytes =
      nextCaptures.reduce(
        (total, entry) =>
          total +
          (entry && typeof entry === "object" && typeof entry.recordBytes === "number"
            ? entry.recordBytes
            : 0) +
          (entry && typeof entry === "object" && typeof entry.pageRecordsBytes === "number"
            ? entry.pageRecordsBytes
            : 0),
        0,
      ) +
      proposals.reduce(
        (total, entry) =>
          total +
          (entry && typeof entry === "object" && typeof entry.proposalBytes === "number"
            ? entry.proposalBytes
            : 0) +
          (entry && typeof entry === "object" && typeof entry.observationsBytes === "number"
            ? entry.observationsBytes
            : 0),
        0,
      ),
    nextIndex = indexWithByteTotal(projection, recordBytes);
  database.transformRead = (recordKey, value) =>
    recordKey === key
      ? transformed
      : recordKey === storedCaptureKey
        ? nextCapture
        : recordKey === "retained-imports:index:v2"
          ? nextIndex
          : value;
}

function calldataSamples(): Hex[] {
  let seed = 0x7a31c45d;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const sizes = [0, 1, MAX_CALLDATA_BYTES, ...Array.from({ length: 24 }, () => next() % 2048)];
  return sizes.map(
    (size): Hex =>
      `0x${Array.from({ length: size }, () => (next() & 255).toString(16).padStart(2, "0")).join(
        "",
      )}`,
  );
}

function candidateCases() {
  const signature = `0x${"0".repeat(63)}1${"0".repeat(63)}11b`,
    candidate = { owner: "0xaBcDefabcdefABcDefabcdefabCdefABcDef1234", signature };
  let seed = 0x9e3779b9;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const cases: {
    name: string;
    value(): unknown;
    snapshotAccepted: boolean;
    publicAccepted: boolean;
  }[] = Array.from({ length: 257 }, (_, count) => {
    const candidates = Array.from({ length: count }, () => ({
      owner: `0x${next().toString(16).padStart(40, "0")}`,
      signature,
    }));
    return {
      name: `count-${count}`,
      value: () => structuredClone(candidates),
      snapshotAccepted: true,
      publicAccepted: true,
    };
  });
  const add = (
    name: string,
    value: () => unknown,
    snapshotAccepted = true,
    publicAccepted = snapshotAccepted,
  ) => cases.push({ name, value: () => [value()], snapshotAccepted, publicAccepted });
  add("mixed owner case", () => ({ ...candidate }), true, false);
  add(
    "uppercase signature",
    () => ({
      ...candidate,
      signature: signature.toUpperCase().replace("0X", "0x"),
    }),
    true,
    false,
  );
  add("reversed keys", () => ({ signature, owner: candidate.owner }), true, false);
  add(
    "hidden toJSON",
    () => Object.defineProperty({ ...candidate }, "toJSON", { value: () => "💩" }),
    true,
    false,
  );
  add("enumerable toJSON", () => ({ ...candidate, toJSON: () => "💩" }), false);
  add("symbol key", () => ({ ...candidate, [Symbol("hidden")]: "💩" }), true, false);
  add(
    "accessor",
    () =>
      Object.defineProperties(
        {},
        {
          owner: { get: () => candidate.owner, enumerable: true },
          signature: { value: signature, enumerable: true },
        },
      ),
    true,
    false,
  );
  add(
    "hidden owner",
    () => Object.defineProperty({ ...candidate }, "owner", { enumerable: false }),
    true,
    false,
  );
  add("frozen", () => Object.freeze({ ...candidate }), true, false);
  add("null prototype", () => Object.assign(Object.create(null), candidate), true, false);
  add(
    "inherited toJSON",
    () => Object.assign(Object.create({ toJSON: () => "💩" }), candidate),
    false,
  );
  add(
    "hidden inherited toJSON",
    () =>
      Object.assign(
        Object.create(Object.defineProperty({}, "toJSON", { value: () => "💩" })),
        candidate,
      ),
    true,
    false,
  );
  add("extra key", () => ({ ...candidate, extra: "💩" }), false);
  add("zero owner", () => ({ ...candidate, owner: zeroAddress }), false);
  for (const ending of ["\n", "\r", "\u2028", "\u2029"]) {
    add(
      `owner ending ${ending.codePointAt(0)}`,
      () => ({ ...candidate, owner: candidate.owner + ending }),
      false,
    );
    add(
      `signature ending ${ending.codePointAt(0)}`,
      () => ({ ...candidate, signature: signature + ending }),
      false,
    );
  }
  for (const value of [
    null,
    [],
    {},
    "é",
    1,
    true,
    { ...candidate, signature: "0x1" },
    { ...candidate, signature: "é".repeat(132) },
    { ...candidate, owner: 1 },
  ])
    add(`malformed ${cases.length}`, () => value, false);
  cases.push({
    name: "too many",
    value: () => Array.from({ length: 257 }, () => ({ ...candidate })),
    snapshotAccepted: false,
    publicAccepted: false,
  });
  cases.push({
    name: "aliased",
    value: () => {
      const shared = { ...candidate };
      return [shared, shared];
    },
    snapshotAccepted: true,
    publicAccepted: false,
  });
  return cases;
}

function metadataCases() {
  const canonical = {
    owner: metadataOwner,
    signatureHash: `0x${"a".repeat(64)}`,
    submissionDate: "2026-10-17T00:00:00Z",
  };
  let seed = 0x4c31a29f;
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  const cases: {
    name: string;
    value(): unknown;
    snapshotAccepted: boolean;
    publicAccepted: boolean;
  }[] = [0, 1, 255, 256].map((count) => ({
    name: `count-${count}`,
    value: () => Array.from({ length: count }, () => ({ ...canonical })),
    snapshotAccepted: true,
    publicAccepted: true,
  }));
  for (let index = 0; index < 80; index++) {
    const owner = `0x${Array.from({ length: 5 }, () => next().toString(16).padStart(8, "0")).join("")}`,
      signatureHash = `0x${next().toString(16).padStart(64, "0")}`;
    cases.push({
      name: `generated-${index}`,
      value: () => [
        {
          owner,
          signatureHash,
          submissionDate:
            index % 2 === 0 ? "2026-10-17T05:30:00+05:30" : "2026-10-16T16:00:00-08:00",
        },
      ],
      snapshotAccepted: true,
      publicAccepted: true,
    });
  }
  const add = (name: string, value: () => unknown, snapshotAccepted = true) =>
    cases.push({
      name,
      value: () => [value()],
      snapshotAccepted,
      publicAccepted: snapshotAccepted,
    });
  add("uppercase hash", () => ({
    ...canonical,
    signatureHash: canonical.signatureHash.toUpperCase().replace("0X", "0x"),
  }));
  add("lowercase owner", () => ({ ...canonical, owner: metadataOwner.toLowerCase() }));
  add("zero owner", () => ({ ...canonical, owner: zeroAddress }), false);
  add(
    "wrong checksum",
    () => {
      const candidate = { owner: metadataOwner, signature: "0x" } satisfies OwnerSignature;
      corruptCandidate(candidate, "checksum");
      return { ...canonical, owner: candidate.owner };
    },
    false,
  );
  add("malformed hash", () => ({ ...canonical, signatureHash: "0x1" }), false);
  add("malformed date", () => ({ ...canonical, submissionDate: "2026-10-17" }), false);
  add("extra key", () => ({ ...canonical, extra: true }), false);
  add("enumerable toJSON", () => ({ ...canonical, toJSON: () => "changed" }), false);
  add("hidden toJSON", () =>
    Object.defineProperty({ ...canonical }, "toJSON", { value: () => "changed" }),
  );
  add("getter", () =>
    Object.defineProperties(
      {},
      {
        owner: { get: () => canonical.owner, enumerable: true },
        signatureHash: { value: canonical.signatureHash, enumerable: true },
        submissionDate: { value: canonical.submissionDate, enumerable: true },
      },
    ),
  );
  add(
    "inherited toJSON",
    () => Object.assign(Object.create({ toJSON: () => "changed" }), canonical),
    false,
  );
  cases.push({
    name: "too many",
    value: () => Array.from({ length: 257 }, () => ({ ...canonical })),
    snapshotAccepted: false,
    publicAccepted: false,
  });
  return cases;
}

describe("retained proposal storage validation boundaries", () => {
  it("records the intentional hard-cut from snapshot candidate tolerance to the public schema", () => {
    expect(
      candidateCases()
        .filter(({ snapshotAccepted, publicAccepted }) => snapshotAccepted !== publicAccepted)
        .map(({ name }) => name),
    ).toEqual([
      "mixed owner case",
      "uppercase signature",
      "reversed keys",
      "hidden toJSON",
      "symbol key",
      "accessor",
      "hidden owner",
      "frozen",
      "null prototype",
      "hidden inherited toJSON",
      "aliased",
    ]);
    expect(
      metadataCases().filter(
        ({ snapshotAccepted, publicAccepted }) => snapshotAccepted !== publicAccepted,
      ),
    ).toEqual([]);
  });

  it.each(candidateCases())("matches the shared public reader for $name", async (test) => {
    const f = await fixture(pageWithApprovals),
      key = `retained-imports:page:${captureId}:pending:0`;
    const stored = retainedPageReferenceSchema.parse(await f.database.get(key)),
      candidates = test.value(),
      transformed = {
        ...stored,
        rows: stored.rows.map((row, index) =>
          index === 0
            ? {
                ...row,
                approvalCandidates: candidates,
                examinedApprovals: Array.isArray(candidates) ? candidates.length : 1,
              }
            : row,
        ),
      },
      expected = retainedPageReferenceSchema.safeParse(transformed).success;
    expect(expected, `${test.name} explicit public acceptance`).toBe(test.publicAccepted);
    await installPageReadView(f.database, key, transformed, expected);
    const result = await f.read(`/captures/${captureId}?kind=pending&offset=0`);
    expect(result.ok, test.name).toBe(expected);
  });

  it.each(metadataCases())("matches full public metadata validation for $name", async (test) => {
    const f = await fixture(pageWithMetadata),
      key = `retained-imports:page:${captureId}:pending:0`;
    const stored = retainedPageReferenceSchema.parse(await f.database.get(key)),
      metadata = test.value(),
      transformed = {
        ...stored,
        rows: stored.rows.map((row, index) =>
          index === 0 ? { ...row, source: { ...row.source, approvalMetadata: metadata } } : row,
        ),
      };
    const expected = retainedPageReferenceSchema.safeParse(transformed).success;
    expect(expected, `${test.name} explicit public acceptance`).toBe(test.publicAccepted);
    await installPageReadView(f.database, key, transformed, expected);
    const result = await f.read(`/captures/${captureId}?kind=pending&offset=0`);
    expect(result.ok, test.name).toBe(expected);
  });

  it("keeps strict source validation on the optimized snapshot path", async () => {
    const f = await fixture(pageWithMetadata),
      key = `retained-imports:page:${captureId}:pending:0`;
    const stored = retainedPageReferenceSchema.parse(await f.database.get(key));
    await installPageReadView(
      f.database,
      key,
      {
        ...stored,
        rows: stored.rows.map((row, index) =>
          index === 0 ? { ...row, source: { ...row.source, extra: true } } : row,
        ),
      },
      false,
    );
    expect((await f.read(`/captures/${captureId}?kind=pending&offset=0`)).ok).toBe(false);
  });

  it.each(["owner", "hash", "date", "toJSON"])(
    "keeps full changed metadata validation for $case",
    async (testCase) => {
      const f = await fixture(pageWithMetadata),
        before = structuredClone(f.database.records);
      await expect(
        f.storage.atomic(async (values) => {
          const state = await values.read(),
            changed = structuredClone(state),
            entry = changed?.captures[0]?.pages[0]?.page.rows[0]?.source.approvalMetadata?.[0];
          if (!changed || !entry) throw new Error("Missing changed metadata fixture");
          if (testCase === "owner") {
            const candidate = { owner: entry.owner, signature: "0x" } satisfies OwnerSignature;
            corruptCandidate(candidate, "checksum");
            entry.owner = candidate.owner;
          } else if (testCase === "hash") entry.signatureHash = "0x1";
          else if (testCase === "date") entry.submissionDate = "2026-10-17";
          else Object.assign(entry, { toJSON: () => "changed" });
          await values.write(changed);
        }),
      ).rejects.toThrow();
      expect(f.database.records).toEqual(before);
    },
  );

  it("normalizes incoming lowercase metadata and rejects byte-ledger drift", async () => {
    const input = structuredClone(pageWithMetadata),
      entry = input.rows[0]?.source.approvalMetadata?.[0];
    if (!entry) throw new Error("Missing metadata fixture");
    entry.owner = metadataOwner.toLowerCase() as typeof entry.owner;
    const f = await fixture(input),
      response = await f.read(`/captures/${captureId}?kind=pending&offset=0`),
      body = (await response.json()) as { page?: typeof input };
    expect(response.status).toBe(200);
    expect(body.page?.rows[0]?.source.approvalMetadata?.[0]?.owner).toBe(metadataOwner);
    const index = await f.database.get<Record<string, unknown>>("retained-imports:index:v2");
    if (!index || typeof index.storedBytes !== "number") throw new Error("Missing byte ledger");
    f.database.records.set("retained-imports:index:v2", {
      ...index,
      storedBytes: index.storedBytes + 1,
    });
    expect((await f.read(`/captures/${captureId}`)).ok).toBe(false);
  });

  it("serializes aliased candidate arrays into an isolated public response", async () => {
    const f = await fixture(pageWithApprovals),
      history = {
        ...pageWithApprovals,
        kind: "history",
        rows: pageWithApprovals.rows.map((row) => ({
          ...row,
          source: { ...row.source, isExecuted: true },
        })),
      };
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: history }))
        .status,
    ).toBe(200);
    const candidates = () => {
      const candidate = pageWithApprovals.rows[0]?.approvalCandidates[0];
      if (!candidate) throw new Error("Missing alias fixture");
      const shared = { ...candidate };
      return [shared, shared];
    };
    let shared = candidates();
    const key = `retained-imports:page:${captureId}:pending:0`,
      stored = retainedPageReferenceSchema.parse(await f.database.get(key)),
      transformed = {
        ...stored,
        rows: stored.rows.map((row) => ({
          ...row,
          approvalCandidates: shared,
          examinedApprovals: shared.length,
        })),
      };
    await installPageReadView(f.database, key, transformed, true);
    const response = await f.read(`/captures/${captureId}?kind=pending&offset=0`),
      before = await response.text();
    expect(response.status).toBe(200);
    const candidate = shared[0];
    if (!candidate) throw new Error("Missing aliased candidate");
    const laterOwner = "0x3333333333333333333333333333333333333333";
    shared.splice(0, shared.length, { ...candidate, owner: laterOwner });
    expect(before).toContain(candidate.owner);
    expect(before).not.toContain(laterOwner);
    expect(Buffer.byteLength(before)).toBe(new TextEncoder().encode(before).byteLength);
  });

  it("reads only selected validated metadata for the write preflight", async () => {
    const f = await fixture(),
      before = structuredClone(f.database.records);
    f.database.reads.length = 0;
    f.database.writes.length = 0;
    expect(await f.storage.captureFence(captureId)).toEqual({
      capability,
      expiresAt: "2026-10-24T00:00:00Z",
      generation: 0,
      state: "partial",
    });
    expect(f.database.reads).toEqual([
      ["retained-imports:index:v2"],
      [`retained-imports:capture:${captureId}`],
    ]);
    expect(f.database.writes).toEqual([]);
    expect(f.database.records).toEqual(before);
    f.database.reads.length = 0;
    expect(await f.storage.captureFence("00000000-0000-4000-8000-000000000099")).toBeUndefined();
    expect(f.database.reads).toEqual([["retained-imports:index:v2"]]);
  });

  it.each(["key", "scope", "generation", "state", "expiry", "missing", "index"])(
    "refuses corrupt preflight metadata %s before loading payloads",
    async (corruption) => {
      const f = await fixture(),
        key = `retained-imports:capture:${captureId}`,
        metadata = await f.database.get<Record<string, unknown>>(key);
      if (!metadata) throw new Error("Missing fence metadata fixture");
      if (corruption === "missing") f.database.records.delete(key);
      else if (corruption === "index")
        f.database.records.set("retained-imports:index:v2", { malformed: true });
      else
        f.database.records.set(key, {
          ...metadata,
          ...(corruption === "key" ? { captureId: "00000000-0000-4000-8000-000000000099" } : {}),
          ...(corruption === "scope" ? { scope: { ...scope, chainId: 2 } } : {}),
          ...(corruption === "generation" ? { generation: 0.5 } : {}),
          ...(corruption === "state" ? { state: "unrecognized" } : {}),
          ...(corruption === "expiry" ? { expiresAt: "unrecognized" } : {}),
        });
      const before = structuredClone(f.database.records);
      f.database.reads.length = 0;
      f.database.writes.length = 0;
      expect(
        (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page })).status,
      ).toBe(corruption === "index" ? 400 : 503);
      expect(f.database.reads.flat()).toEqual(
        corruption === "index" ? ["retained-imports:index:v2"] : ["retained-imports:index:v2", key],
      );
      expect(f.database.writes).toEqual([]);
      expect(f.database.records).toEqual(before);
    },
  );

  it("requires the full atomic payload read after a successful preflight", async () => {
    const f = await fixture();
    f.database.records.set(`retained-imports:proposal:${selected.safeTxHash}`, {
      ...selected,
      transaction: { ...selected.transaction, data: "0xgg" },
    });
    expect(await f.storage.captureFence(captureId)).toMatchObject({
      state: "partial",
      generation: 0,
    });
    const before = structuredClone(f.database.records);
    f.database.reads.length = 0;
    f.database.writes.length = 0;
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page })).status,
    ).toBe(503);
    expect(f.database.reads.flat()).toContain(`retained-imports:proposal:${selected.safeTxHash}`);
    expect(f.database.writes).toEqual([]);
    expect(f.database.records).toEqual(before);
  });

  it.each(["signature", "toJSON"])(
    "refuses changed raw candidate %s before any write",
    async (corruption) => {
      const f = await fixture(pageWithApprovals),
        before = structuredClone(f.database.records);
      await expect(
        f.storage.atomic(async (values) => {
          const state = await values.read();
          if (!state) throw new Error("Missing candidate accounting fixture");
          const changed = structuredClone(state);
          const candidate = changed.captures[0]?.pages[0]?.page.rows[0]?.approvalCandidates[0];
          if (!candidate) throw new Error("Missing changed raw candidate");
          if (corruption === "signature") candidate.signature = "0xgg";
          else Object.assign(candidate, { toJSON: () => "💩" });
          await values.write(changed);
        }),
      ).rejects.toThrow();
      expect(f.database.records).toEqual(before);
    },
  );

  it.each(["empty", "maximum"])(
    "rejects byte-ledger drift with $calldata calldata",
    async (calldata) => {
      const canonical = createProposal({
        ...scope,
        transaction: {
          ...selected.transaction,
          data: calldata === "empty" ? "0x" : `0x${"ab".repeat(MAX_CALLDATA_BYTES)}`,
        },
      });
      const f = await fixture({
        ...pageWithApprovals,
        rows: pageWithApprovals.rows.map((row, index) =>
          index === 0 ? { ...row, proposal: canonical } : row,
        ),
      });
      const index = await f.database.get<Record<string, unknown>>("retained-imports:index:v2");
      if (!index || typeof index.storedBytes !== "number") throw new Error("Missing byte ledger");
      expect(index.storedBytes).toBeLessThanOrEqual(RETAINED_IMPORT_LIMITS.storedBytes);
      f.database.records.set("retained-imports:index:v2", {
        ...index,
        storedBytes: index.storedBytes + 1,
      });
      expect((await f.read(`/transactions/${canonical.safeTxHash}`)).ok).toBe(false);
    },
  );

  it.each(["0xgg", "0xab\n", "0xab\r", "0xab\u2028", "0x0"] as const)(
    "rejects malformed changed-shard calldata %# before committing any write",
    async (data) => {
      const f = await fixture();
      const before = structuredClone(f.database.records);
      await expect(
        f.storage.atomic(async (values) => {
          const state = await values.read();
          if (!state) throw new Error("Missing changed shard fixture");
          await values.write({
            ...state,
            proposals: [{ ...selected, transaction: { ...selected.transaction, data } }, neighbor],
          });
        }),
      ).rejects.toThrow();
      expect(f.database.records).toEqual(before);
    },
  );

  it.each(calldataSamples())(
    "roundtrips canonical calldata %# against the core proposal oracle",
    async (data) => {
      const canonical = createProposal({
        ...scope,
        transaction: { ...selected.transaction, data },
      });
      const f = await fixture({
        ...page,
        rows: page.rows.map((row, index) => (index === 0 ? { ...row, proposal: canonical } : row)),
      });
      expect((await f.storage.read())?.proposals[0]).toEqual(canonical);
      const exact = await f.read(`/transactions/${canonical.safeTxHash}`);
      expect(exact.status).toBe(200);
      expect(await exact.json()).toMatchObject({ proposal: canonical });
    },
  );

  it.each([
    "0x0",
    "0xgg",
    "0xAB",
    "0xa\n",
    "0xa\r",
    "0xa\u2028",
    `0x${"ab".repeat(MAX_CALLDATA_BYTES + 1)}`,
    null,
    42,
  ])("refuses noncanonical persisted calldata %#", async (data) => {
    const f = await fixture();
    f.database.records.set(`retained-imports:proposal:${selected.safeTxHash}`, {
      ...selected,
      transaction: { ...selected.transaction, data },
    });
    await expect(f.storage.read()).rejects.toThrow();
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
  });

  it("still normalizes valid incoming calldata and rejects invalid write address checksums", async () => {
    const mixedCase = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef1234");
    const valid = createProposal({
      ...scope,
      transaction: {
        ...selected.transaction,
        to: mixedCase,
        gasToken: mixedCase,
        refundReceiver: mixedCase,
        data: "0xabcdef",
      },
    });
    const validPage = structuredClone(page);
    const validRow = validPage.rows[0];
    if (!validRow) throw new Error("Missing valid write row");
    validRow.proposal = { ...valid, transaction: { ...valid.transaction, data: "0xABCDEF" } };
    const f = await fixture(validPage);
    expect((await f.read(`/transactions/${valid.safeTxHash}`)).status).toBe(200);
    const invalid = structuredClone(valid);
    const candidate = { owner: mixedCase, signature: "0x" } satisfies OwnerSignature;
    corruptCandidate(candidate, "checksum");
    invalid.transaction.to = candidate.owner;
    const before = structuredClone(f.database.records),
      invalidPage = structuredClone(page);
    const invalidRow = invalidPage.rows[0];
    if (!invalidRow) throw new Error("Missing invalid write row");
    invalidRow.proposal = invalid;
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: invalidPage }))
        .status,
    ).toBe(400);
    expect(f.database.records).toEqual(before);
  });

  it("does not rewrite immutable page/proposal shards when sealing a capture", async () => {
    const f = await fixture(pageWithApprovals);
    f.database.writes.length = 0;
    f.database.reads.length = 0;
    expect((await f.post(`/internal/captures/${captureId}/seal`, { generation: 0 })).status).toBe(
      200,
    );
    expect(f.database.writes.flat()).toEqual([
      `retained-imports:capture:${captureId}`,
      "retained-imports:index:v2",
    ]);
    // Sealing does not load immutable page or proposal bodies.
    const shardReads = f.database.reads.flat().filter((key) => /:(page|proposal):/.test(key));
    expect(shardReads).toHaveLength(0);
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).status).toBe(200);
  });

  it("appends only the new observation shard when proposals are already retained", async () => {
    const f = await fixture();
    f.database.writes.length = 0;
    const history = {
      ...page,
      kind: "history",
      rows: page.rows.map((row) => ({ ...row, source: { ...row.source, isExecuted: true } })),
    };
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: history }))
        .status,
    ).toBe(200);
    expect(f.database.writes.flat()).toEqual([
      `retained-imports:page:${captureId}:history:0`,
      `retained-imports:observations:${selected.safeTxHash}`,
      `retained-imports:observations:${neighbor.safeTxHash}`,
      `retained-imports:capture:${captureId}`,
      "retained-imports:index:v2",
    ]);
    f.database.writes.length = 0;
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: history }))
        .status,
    ).toBe(200);
    expect(f.database.writes).toEqual([]);
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).status).toBe(200);
  });

  it("does not let in-place mutation bypass changed-shard validation", async () => {
    const f = await fixture(pageWithApprovals),
      before = structuredClone(f.database.records);
    await expect(
      f.storage.atomic(async (values) => {
        const stored = await values.read();
        const candidate = stored?.captures[0]?.pages[0]?.page.rows[0]?.approvalCandidates[0];
        if (!stored || !candidate) throw new Error("Missing mutation fixture");
        candidate.owner = neighbor.transaction.to;
        await values.write(stored);
      }),
    ).rejects.toThrow();
    expect(f.database.records).toEqual(before);
  });

  it("writes a new observation shard without mutating the existing page", async () => {
    const f = await fixture(pageWithApprovals);
    f.database.writes.length = 0;
    const history = {
      ...pageWithApprovals,
      kind: "history" as const,
      rows: pageWithApprovals.rows.map((row) => ({
        ...row,
        source: { ...row.source, isExecuted: true },
      })),
    };
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: history }))
        .status,
    ).toBe(200);
    expect(f.database.writes.flat()).not.toContain(`retained-imports:page:${captureId}:pending:0`);
    const result = await f.read(`/transactions/${selected.safeTxHash}`);
    expect(result.status).toBe(200);
    expect((await result.json()) as { observations: unknown[] }).toMatchObject({
      observations: [{ kind: "pending" }, { kind: "history" }],
    });
  });

  it("reads only validated metadata to schedule expiry, without bypassing selected evidence checks", async () => {
    const f = await fixture();
    f.database.records.set(`retained-imports:proposal:${selected.safeTxHash}`, { broken: true });
    f.database.reads.length = 0;
    expect(await f.storage.nextExpiry()).toBe(Date.parse("2026-10-24T00:00:00Z"));
    expect(f.database.reads.flat()).toEqual([
      "retained-imports:index:v2",
      `retained-imports:capture:${captureId}`,
    ]);
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    const metadata = await f.database.get<Record<string, unknown>>(
      `retained-imports:capture:${captureId}`,
    );
    f.database.records.set(`retained-imports:capture:${captureId}`, {
      ...metadata,
      scope: { ...scope, chainId: 2 },
    });
    await expect(f.storage.nextExpiry()).rejects.toThrow("identity disagrees");
  });

  it("does not reuse a previous transaction snapshot after persisted corruption", async () => {
    const f = await fixture();
    await f.storage.atomic(async (values) => {
      expect(await values.read()).toBeDefined();
    });
    f.database.records.delete(`retained-imports:proposal:${selected.safeTxHash}`);
    await expect(f.storage.atomic((values) => values.read())).rejects.toThrow("missing");
  });

  it("propagates corruption from a demanded observation continuation", async () => {
    const f = await fixture(),
      observationsKey = `retained-imports:observations:${selected.safeTxHash}`,
      pageKey = `retained-imports:page:${captureId}:pending:0`,
      observations = structuredClone(f.database.records.get(observationsKey)) as {
        references: unknown[];
      },
      index = structuredClone(f.database.records.get("retained-imports:index:v2")) as {
        captures: { recordBytes: number; pageRecordsBytes: number }[];
        proposals: {
          safeTxHash: string;
          proposalBytes: number;
          observationsBytes: number;
        }[];
        storedBytes: number;
      };
    const reference = observations.references[0];
    if (!reference) throw new Error("Missing observation continuation fixture");
    const expanded = { ...observations, references: Array(17).fill(reference) };
    const proposalEntry = index.proposals.find(
      ({ safeTxHash }) => safeTxHash === selected.safeTxHash,
    );
    if (!proposalEntry) throw new Error("Missing observation index fixture");
    proposalEntry.observationsBytes = encodedBytes(expanded);
    const projection = {
      schemaVersion: "safu.retained-import-index.v2",
      scope,
      captures: index.captures,
      proposals: index.proposals,
    };
    const recordBytes =
      projection.captures.reduce(
        (total, entry) => total + entry.recordBytes + entry.pageRecordsBytes,
        0,
      ) +
      index.proposals.reduce(
        (total, entry) => total + entry.proposalBytes + entry.observationsBytes,
        0,
      );
    index.storedBytes = indexWithByteTotal(projection, recordBytes).storedBytes;
    f.database.records.set(observationsKey, expanded);
    f.database.records.set("retained-imports:index:v2", index);
    let observationsLoaded = false,
      selectedReads = 0;
    f.database.transformRead = (key, value) => {
      if (key === observationsKey) observationsLoaded = true;
      if (observationsLoaded && key === pageKey) {
        selectedReads += 1;
        if (selectedReads === 17) return { malformed: true };
      }
      return value;
    };
    await expect(f.storage.read()).rejects.toThrow();
    expect(selectedReads).toBe(17);
  });

  it("invalidates the original snapshot after a write in the same transaction", async () => {
    const f = await fixture();
    await f.storage.atomic(async (values) => {
      const state = await values.read();
      if (!state) throw new Error("Missing state");
      await values.write({
        ...state,
        captures: state.captures.map((capture) => ({ ...capture, state: "complete" })),
      });
      const updated = await values.read();
      expect(updated?.captures[0]?.state).toBe("complete");
      await values.write(undefined);
    });
    expect(f.database.records.size).toBe(0);
  });

  it("refuses corrupt selected signed bytes on exact and page reads while unrelated exact evidence remains readable", async () => {
    const f = await fixture();
    const pagePath = `/captures/${captureId}?kind=pending&offset=0`;
    expect((await f.read(pagePath)).status).toBe(200);
    f.database.records.set(`retained-imports:proposal:${selected.safeTxHash}`, {
      ...selected,
      transaction: { ...selected.transaction, value: "2" },
    });
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    const pageRead = await f.read(pagePath);
    expect(pageRead.ok).toBe(false);
    const valid = await f.read(`/transactions/${neighbor.safeTxHash}`);
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ proposal: neighbor });
  });

  it.each(["key", "scope"])(
    "still rejects a persisted proposal with a mismatched %s",
    async (mismatch) => {
      const f = await fixture();
      f.database.records.set(
        `retained-imports:proposal:${selected.safeTxHash}`,
        mismatch === "key" ? neighbor : { ...selected, safe: neighbor.transaction.to },
      );
      await expect(f.storage.read()).rejects.toThrow();
      await expect(f.storage.atomic((values) => values.read())).rejects.toThrow();
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    },
  );

  it.each(["signature", "checksum"] as const)(
    "refuses a corrupt selected approval %s for every observation sharing that page",
    async (corruption) => {
      const f = await fixture(pageWithApprovals);
      const pagePath = `/captures/${captureId}?kind=pending&offset=0`;
      expect((await f.read(pagePath)).status).toBe(200);
      const key = `retained-imports:page:${captureId}:pending:0`;
      const stored = await f.database.get<RetainedPageReference>(key);
      const candidate = stored?.rows[0]?.approvalCandidates[0];
      if (!stored || !candidate) throw new Error("Missing stored approval fixture");
      corruptCandidate(candidate, corruption);
      f.database.records.set(key, stored);
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
      expect((await f.read(pagePath)).ok).toBe(false);
      expect((await f.read(`/transactions/${neighbor.safeTxHash}`)).status).toBe(503);
    },
  );

  it.each(["capture-scope", "page-scope", "page-kind", "page-offset"])(
    "refuses persisted %s disagreement with the storage index/key",
    async (corruption) => {
      const f = await fixture();
      const key =
        corruption === "capture-scope"
          ? `retained-imports:capture:${captureId}`
          : `retained-imports:page:${captureId}:pending:0`;
      const stored = await f.database.get<Record<string, unknown>>(key);
      if (!stored) throw new Error("Missing stored metadata fixture");
      const changed =
        corruption === "capture-scope"
          ? { ...stored, scope: { ...scope, chainId: 2 } }
          : corruption === "page-scope"
            ? { ...stored, chainId: 2 }
            : corruption === "page-kind"
              ? { ...stored, kind: "history" }
              : { ...stored, offset: 2 };
      f.database.records.set(key, changed);
      await expect(f.storage.read()).rejects.toThrow();
      await expect(f.storage.atomic((values) => values.read())).rejects.toThrow();
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).ok).toBe(false);
    },
  );

  it.each(["accounting", "zero-owner", "candidate-limit", "signature-size"])(
    "retains persisted approval %s validation",
    async (corruption) => {
      const f = await fixture(pageWithApprovals);
      const key = `retained-imports:page:${captureId}:pending:0`;
      const stored = await f.database.get<RetainedPageReference>(key);
      const row = stored?.rows[0],
        candidate = row?.approvalCandidates[0];
      if (!stored || !row || !candidate) throw new Error("Missing stored approval fixture");
      if (corruption === "accounting") row.examinedApprovals = 0;
      else if (corruption === "zero-owner") candidate.owner = zeroAddress;
      else if (corruption === "signature-size") candidate.signature = "0x00";
      else row.approvalCandidates = Array.from({ length: 257 }, () => ({ ...candidate }));
      f.database.records.set(key, stored);
      await expect(f.storage.read()).rejects.toThrow();
      await expect(f.storage.atomic((values) => values.read())).rejects.toThrow();
    },
  );

  it.each(["captures", "proposals", "pages", "rows"])(
    "preserves persisted %s bounds in both ordinary and atomic reads",
    async (field) => {
      const f = await fixture(pageWithApprovals),
        key =
          field === "captures" || field === "proposals"
            ? "retained-imports:index:v2"
            : field === "pages"
              ? `retained-imports:capture:${captureId}`
              : `retained-imports:page:${captureId}:pending:0`,
        stored = await f.database.get<Record<string, unknown>>(key);
      if (!stored) throw new Error("Missing persisted bound fixture");
      const original = stored[field];
      if (!Array.isArray(original) || original.length === 0)
        throw new Error("Missing persisted array fixture");
      const maximum =
        field === "captures" ? 2 : field === "proposals" ? 80 : field === "pages" ? 20 : 2;
      f.database.records.set(key, {
        ...stored,
        [field]: Array.from({ length: maximum + 1 }, () => structuredClone(original[0])),
      });
      const before = structuredClone(f.database.records);
      await expect(f.storage.read()).rejects.toThrow();
      await expect(f.storage.atomic((values) => values.read())).rejects.toThrow();
      expect(f.database.records).toEqual(before);
    },
  );

  it.each(["signature", "checksum"] as const)(
    "continues to reject an invalid incoming approval %s before storage changes",
    async (corruption) => {
      const f = await fixture(pageWithApprovals),
        before = structuredClone(f.database.records);
      const forged = structuredClone(pageWithApprovals),
        candidate = forged.rows[0]?.approvalCandidates[0];
      if (!candidate) throw new Error("Missing incoming approval fixture");
      corruptCandidate(candidate, corruption);
      expect(
        (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: forged }))
          .status,
      ).toBe(400);
      expect(f.database.records).toEqual(before);
      expect((await f.read(`/transactions/${selected.safeTxHash}`)).status).toBe(200);
    },
  );

  it("continues to reject forged incoming proposals without changing persisted evidence", async () => {
    const f = await fixture(),
      before = structuredClone(f.database.records);
    const forged = structuredClone(page);
    const row = forged.rows[0];
    if (!row) throw new Error("Missing fixture row");
    row.proposal.transaction.value = "2";
    expect(
      (await f.post(`/internal/captures/${captureId}/pages`, { generation: 0, page: forged }))
        .status,
    ).toBe(400);
    expect(f.database.records).toEqual(before);
    expect((await f.read(`/transactions/${selected.safeTxHash}`)).status).toBe(200);
  });
});
