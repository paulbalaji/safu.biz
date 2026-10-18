import type { SafeProposal } from "@safu/core";
import type { RetainedPageReference } from "@safu/core/retained-imports";

// Strict imported evidence contains only ASCII strings. Derive JSON syntax from
// native serialization, then add the validated values without rebuilding every
// object. Variable ISO dates are still counted from their exact string length.
const candidateSyntaxBytes = JSON.stringify({ owner: "", signature: "" }).length;
const metadataSyntaxBytes = JSON.stringify({
  owner: "",
  signatureHash: "",
  submissionDate: "",
}).length;
const candidateBytes = candidateSyntaxBytes + (2 + 20 * 2) + (2 + 65 * 2);

type ValidatedCapture = { pages: readonly { page: RetainedPageReference }[] };

function candidateArrayBytes(
  candidates: RetainedPageReference["rows"][number]["approvalCandidates"],
) {
  if ("toJSON" in candidates) return undefined;
  // This identity comes only from the strict candidate schema. Unlike metadata,
  // both values have fixed widths, so no item traversal is needed.
  return 2 + candidates.length * candidateBytes + Math.max(0, candidates.length - 1);
}

function metadataArrayBytes(
  metadata: NonNullable<RetainedPageReference["rows"][number]["source"]["approvalMetadata"]>,
) {
  if ("toJSON" in metadata) return undefined;
  let bytes = 2;
  for (const entry of metadata) {
    if ("toJSON" in entry) return undefined;
    // The supplied array identity comes from the strict metadata schema: owner
    // and hash are fixed-width hex, while ISO dates are unescaped ASCII.
    bytes +=
      metadataSyntaxBytes +
      entry.owner.length +
      entry.signatureHash.length +
      entry.submissionDate.length;
  }
  return bytes + Math.max(0, metadata.length - 1);
}

function referenceArchiveByteLength(
  state: unknown,
  validatedCaptures: readonly ValidatedCapture[],
) {
  const referenceArrays = new WeakMap<object, number>();
  let hasReferences = false;
  for (const capture of validatedCaptures)
    for (const { page } of capture.pages)
      for (const { approvalCandidates, source } of page.rows) {
        if (approvalCandidates.length) {
          const bytes = candidateArrayBytes(approvalCandidates);
          if (bytes !== undefined) {
            referenceArrays.set(approvalCandidates, bytes);
            hasReferences = true;
          }
        }
        if (source.approvalMetadata?.length) {
          const bytes = metadataArrayBytes(source.approvalMetadata);
          if (bytes !== undefined) {
            referenceArrays.set(source.approvalMetadata, bytes);
            hasReferences = true;
          }
        }
      }
  if (!hasReferences) return new TextEncoder().encode(JSON.stringify(state)).byteLength;
  let omittedBytes = 0;
  const json = JSON.stringify(state, (_key: string, value: unknown) => {
    if (value !== null && typeof value === "object") {
      const bytes = referenceArrays.get(value);
      if (bytes !== undefined) {
        // Native serialization of the replacement [] already counts both brackets.
        omittedBytes += bytes - 2;
        return [];
      }
    }
    return value;
  });
  return omittedBytes + new TextEncoder().encode(json).byteLength;
}

/**
 * Exact JSON UTF-8 size. Callers supply only strictly parsed plain proposals and
 * pages. Their transaction calldata and fixed-width candidate arrays may omit
 * proven ASCII characters; every other value uses native JSON/UTF-8 accounting.
 * Write callers supply only frozen originals, keeping changed raw inputs native.
 * Identity tables last for this calculation only.
 */
export function retainedArchiveByteLength(
  state: unknown,
  validatedProposals: readonly SafeProposal[],
  validatedCaptures: readonly ValidatedCapture[],
): number {
  // Candidate elision benefits signature-heavy archives. Keep the measured
  // nonempty-calldata serializer path unchanged; combining both shifted its GC.
  if (!validatedProposals.some((proposal) => proposal.transaction.data.length > 2))
    return referenceArchiveByteLength(state, validatedCaptures);
  const transactions = new WeakSet<object>(
    validatedProposals.map((proposal) => proposal.transaction),
  );
  let dataBytes = 0;
  const json = JSON.stringify(state, function (this: unknown, key: string, value: unknown) {
    if (
      key === "data" &&
      typeof value === "string" &&
      typeof this === "object" &&
      this !== null &&
      transactions.has(this)
    ) {
      dataBytes += value.length;
      return "";
    }
    return value;
  });
  return dataBytes + new TextEncoder().encode(json).byteLength;
}
