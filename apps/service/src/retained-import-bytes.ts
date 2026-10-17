import type { SafeProposal } from "@safu/core";

/**
 * Exact JSON UTF-8 size. Callers supply only proposals whose calldata grammar
 * they already validated. Only those transaction identities may omit the ASCII
 * hex data characters; native serialization still counts every key and quote.
 * The identity set lasts for this calculation only.
 */
export function retainedArchiveByteLength(
  state: unknown,
  validatedProposals: readonly SafeProposal[],
): number {
  // Approval-only archives have no large calldata to omit. Keep their native
  // serializer fast path instead of visiting every signature with a replacer.
  if (!validatedProposals.some((proposal) => proposal.transaction.data.length > 2))
    return new TextEncoder().encode(JSON.stringify(state)).byteLength;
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
