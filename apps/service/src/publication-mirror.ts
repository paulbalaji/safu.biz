import { bytesToHex, hexToBytes, keccak256, type Hex } from "viem";
import { z } from "zod";
import {
  decodeProposalEnvelope,
  encodeProposalEnvelope,
  MAX_PROPOSAL_ENVELOPE_BYTES,
} from "@safu/core";
import { serializeProposalPublicationEvidence } from "@safu/core/publication-coordination";
import {
  assertVerifiedPublication,
  MAX_PUBLICATION_ARCHIVE_BYTES,
  recoverPortablePublication,
  type VerifiedPublicationRecovery,
  type PublicationReadOptions,
} from "./publication-recovery.js";

/** Binding-only object access. There is deliberately no listing, URL or arbitrary key API. */
export interface PublicationBucket {
  get(key: string): Promise<{ size: number; body: ReadableStream<Uint8Array> } | null>;
  put(
    key: string,
    body: Uint8Array,
    options: {
      onlyIf: { etagDoesNotMatch: "*" };
      httpMetadata: { contentType: string };
    },
  ): Promise<unknown>;
}
export interface PublicationMirrorQuota {
  /** Atomically reserve distinct keys in durable state BEFORE any put. Fail closed on exhaustion. */
  reserve(objects: readonly { key: string; bytes: number }[]): Promise<void>;
}
const hash = z
  .string()
  .length(66)
  .regex(/^0x[0-9a-f]{64}$/)
  .transform((v): Hex => `0x${v.slice(2)}`);
export const publicationMirrorReferenceSchema = z.strictObject({
  envelopeHash: hash,
  evidenceHash: hash,
});
export type PublicationMirrorReference = z.infer<typeof publicationMirrorReferenceSchema>;
const portableSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("proposal"),
    value: z.strictObject({ reference: z.unknown(), receipt: z.unknown(), block: z.unknown() }),
  }),
  z.strictObject({ kind: z.literal("proposal-and-approvals"), value: z.unknown() }),
]);
const archiveSchema = z.strictObject({
  schemaVersion: z.literal("safu.publication-archive.v1"),
  envelopeHash: hash,
  evidence: portableSchema,
});
const encoder = new TextEncoder();
const envelopeKey = (digest: Hex) => `publication/v1/envelopes/${digest.slice(2)}`;
const evidenceKey = (digest: Hex) => `publication/v1/evidence/${digest.slice(2)}`;

async function bytes(
  object: { size: number; body: ReadableStream<Uint8Array> },
  maximum: number,
  signal?: AbortSignal,
) {
  if (!Number.isSafeInteger(object.size) || object.size < 0 || object.size > maximum) {
    await object.body.cancel();
    throw new Error("Publication archive exceeds its byte limit");
  }
  signal?.throwIfAborted();
  const result = new Uint8Array(maximum);
  let size = 0;
  await object.body.pipeTo(
    new WritableStream<Uint8Array>({
      write(chunk) {
        signal?.throwIfAborted();
        if (chunk.byteLength > maximum - size)
          throw new Error("Publication archive exceeds its streamed byte limit");
        result.set(chunk, size);
        size += chunk.byteLength;
      },
    }),
    signal ? { signal } : {},
  );
  signal?.throwIfAborted();
  if (size !== object.size) throw new Error("Publication archive size is inconsistent");
  return result.slice(0, size);
}
async function checkedObject(
  bucket: PublicationBucket,
  key: string,
  digest: Hex,
  maximum: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const object = await bucket.get(key);
  if (signal?.aborted) {
    await object?.body.cancel();
    signal.throwIfAborted();
  }
  if (!object) return null;
  const data = await bytes(object, maximum, signal);
  if (keccak256(data) !== digest) throw new Error("Publication archive content hash mismatch");
  return data;
}

/** Only internal reconstruction results can enter this public-byte mirror. No drafts are accepted. */
export async function mirrorPublication(
  recovered: VerifiedPublicationRecovery,
  bucket: PublicationBucket,
  quota: PublicationMirrorQuota,
  options: PublicationReadOptions = {},
) {
  assertVerifiedPublication(recovered);
  if (recovered.attestation.deployment.chainId !== 31337)
    throw new Error("Publication retention is currently local-chain only");
  options.signal?.throwIfAborted();
  const offline = await recoverPortablePublication(recovered.evidence, options);
  const envelope = hexToBytes(encodeProposalEnvelope(offline.proposal));
  const envelopeHash = keccak256(envelope);
  if (envelopeHash !== recovered.envelopeHash || bytesToHex(envelope) !== recovered.envelope)
    throw new Error("Reconstructed proposal changed before retention");
  const evidence = encoder.encode(
    JSON.stringify({
      schemaVersion: "safu.publication-archive.v1",
      envelopeHash,
      evidence: offline.evidence,
    }),
  );
  if (evidence.byteLength > MAX_PUBLICATION_ARCHIVE_BYTES)
    throw new Error("Publication archive exceeds 1 MiB");
  const evidenceHash = keccak256(evidence);
  const objects = [
    {
      key: envelopeKey(envelopeHash),
      bytes: envelope,
      digest: envelopeHash,
      maximum: MAX_PROPOSAL_ENVELOPE_BYTES,
      contentType: "application/octet-stream",
    },
    {
      key: evidenceKey(evidenceHash),
      bytes: evidence,
      digest: evidenceHash,
      maximum: MAX_PUBLICATION_ARCHIVE_BYTES,
      contentType: "application/json",
    },
  ];
  const missing: typeof objects = [];
  async function preflight(index: number): Promise<void> {
    const object = objects[index];
    if (!object) return;
    if (!(await checkedObject(bucket, object.key, object.digest, object.maximum, options.signal)))
      missing.push(object);
    return preflight(index + 1);
  }
  await preflight(0);
  options.signal?.throwIfAborted();
  await quota.reserve(
    missing.map((object) => ({ key: object.key, bytes: object.bytes.byteLength })),
  );
  async function persist(index: number): Promise<void> {
    const object = missing[index];
    if (!object) return;
    options.signal?.throwIfAborted();
    await bucket.put(object.key, object.bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: object.contentType },
    });
    // A concurrent conditional loser is valid only when the retained bytes independently match.
    if (!(await checkedObject(bucket, object.key, object.digest, object.maximum, options.signal)))
      throw new Error("Publication archive write was not retained");
    return persist(index + 1);
  }
  await persist(0);
  return {
    envelopeHash,
    evidenceHash,
    envelopeKey: envelopeKey(envelopeHash),
    evidenceKey: evidenceKey(evidenceHash),
    bytes: envelope.byteLength + evidence.byteLength,
  };
}

/** A missing mirror is explicit. Corruption is refused; callers must not silently mask it. */
export async function readMirroredPublication(
  input: unknown,
  bucket: PublicationBucket,
  options: PublicationReadOptions = {},
) {
  const reference = publicationMirrorReferenceSchema.parse(input);
  const evidenceBytes = await checkedObject(
    bucket,
    evidenceKey(reference.evidenceHash),
    reference.evidenceHash,
    MAX_PUBLICATION_ARCHIVE_BYTES,
    options.signal,
  );
  if (!evidenceBytes) return { status: "missing" as const };
  const envelopeBytes = await checkedObject(
    bucket,
    envelopeKey(reference.envelopeHash),
    reference.envelopeHash,
    MAX_PROPOSAL_ENVELOPE_BYTES,
    options.signal,
  );
  if (!envelopeBytes) return { status: "missing" as const };
  const archive = archiveSchema.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(evidenceBytes)),
  );
  if (archive.envelopeHash !== reference.envelopeHash)
    throw new Error("Publication archive references a different envelope");
  const canonical = decodeProposalEnvelope(bytesToHex(envelopeBytes));
  const evidence =
    archive.evidence.kind === "proposal"
      ? {
          kind: "proposal" as const,
          value: serializeProposalPublicationEvidence(archive.evidence.value),
        }
      : archive.evidence;
  const recovered = await recoverPortablePublication(evidence, options);
  if (encodeProposalEnvelope(recovered.proposal) !== encodeProposalEnvelope(canonical))
    throw new Error("Publication archive evidence does not match its envelope");
  return { status: "retained-candidate" as const, ...reference, ...recovered };
}
