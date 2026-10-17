import type { SafeProposal } from "@safu/core";
import type { RetainedPageReference } from "@safu/core/retained-imports";

// Strict candidates contain only an ASCII 20-byte owner and 65-byte signature.
// Derive the JSON key/quote syntax separately from their fixed hex widths.
const candidateBytes =
  JSON.stringify({ owner: "", signature: "" }).length + (2 + 20 * 2) + (2 + 65 * 2);

type ValidatedCapture = { pages: readonly { page: RetainedPageReference }[] };

function candidateArchiveByteLength(
  state: unknown,
  validatedCaptures: readonly ValidatedCapture[],
) {
  const candidateArrays = new WeakMap<object, number>();
  let hasCandidates = false;
  for (const capture of validatedCaptures)
    for (const { page } of capture.pages)
      for (const { approvalCandidates } of page.rows)
        if (approvalCandidates.length && !Object.hasOwn(approvalCandidates, "toJSON")) {
          // A JSON array has two brackets and one comma between adjacent items.
          candidateArrays.set(
            approvalCandidates,
            2 + approvalCandidates.length * candidateBytes + approvalCandidates.length - 1,
          );
          hasCandidates = true;
        }
  if (!hasCandidates) return new TextEncoder().encode(JSON.stringify(state)).byteLength;
  let omittedBytes = 0;
  const json = JSON.stringify(state, (_key: string, value: unknown) => {
    if (value !== null && typeof value === "object") {
      const bytes = candidateArrays.get(value);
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
    return candidateArchiveByteLength(state, validatedCaptures);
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
