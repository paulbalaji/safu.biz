import {
  analyzeTransaction,
  parseProposal,
  safeTokenSnapshotSchema,
  type SafeProposal,
  type SafeTokenSnapshot,
} from "@safu/core";
import { formatUnits, getAddress, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { AppError } from "./api.js";
import type { CallDraft, NativeCurrency } from "./proposals.js";

export type SendAgainCandidate = Readonly<
  | {
      kind: "native";
      chainId: number;
      safe: Address;
      sourceHash: Hex;
      recipient: Address;
      value: string;
    }
  | {
      kind: "token-shaped";
      chainId: number;
      safe: Address;
      sourceHash: Hex;
      token: Address;
      recipient: Address;
      baseUnits: string;
      data: Hex;
    }
>;

export interface SendAgainPrefill {
  readonly candidate: SendAgainCandidate;
  readonly draft: Readonly<CallDraft>;
  readonly token?: SafeTokenSnapshot;
  readonly expected: Readonly<{ to: Address; value: string; data: Hex }>;
}

function nonzeroOther(address: Address, safe: Address) {
  return address !== zeroAddress && address !== safe;
}

/** A strict local convenience classifier. It provides no token or execution authority. */
export function classifySendAgain(input: unknown): SendAgainCandidate | undefined {
  let analysis: ReturnType<typeof analyzeTransaction>;
  try {
    analysis = analyzeTransaction(input);
  } catch {
    return undefined;
  }
  const { proposal, explanation } = analysis;
  const root = explanation.root;
  if (root.operation !== 0 || !nonzeroOther(root.to, proposal.safe)) return undefined;
  if (root.data === "0x") {
    if (BigInt(root.value) <= 0n) return undefined;
    return Object.freeze({
      kind: "native",
      chainId: proposal.chainId,
      safe: proposal.safe,
      sourceHash: proposal.safeTxHash,
      recipient: root.to,
      value: root.value,
    });
  }
  if (root.value !== "0" || root.status !== "candidate" || root.candidates.length !== 1)
    return undefined;
  const candidate = root.candidates[0];
  const recipient = candidate?.arguments[0];
  const amount = candidate?.arguments[1];
  if (
    candidate?.kind !== "standard_candidate" ||
    candidate.signature !== "transfer(address,uint256)" ||
    recipient?.type !== "address" ||
    typeof recipient.value !== "string" ||
    amount?.type !== "uint256" ||
    typeof amount.value !== "string" ||
    BigInt(amount.value) <= 0n
  )
    return undefined;
  const normalizedRecipient = getAddress(recipient.value);
  if (!nonzeroOther(normalizedRecipient, proposal.safe)) return undefined;
  return Object.freeze({
    kind: "token-shaped",
    chainId: proposal.chainId,
    safe: proposal.safe,
    sourceHash: proposal.safeTxHash,
    token: root.to,
    recipient: normalizedRecipient,
    baseUnits: amount.value,
    data: root.data,
  });
}

export function prepareSendAgain(
  candidate: SendAgainCandidate,
  currency: NativeCurrency & { chainId: number },
  snapshots: readonly SafeTokenSnapshot[],
): SendAgainPrefill | undefined {
  if (candidate.chainId !== currency.chainId || snapshots.length > 32) return undefined;
  if (candidate.kind === "native") {
    const amount = formatUnits(BigInt(candidate.value), currency.nativeCurrencyDecimals);
    if (parseUnits(amount, currency.nativeCurrencyDecimals).toString() !== candidate.value)
      return undefined;
    return Object.freeze({
      candidate,
      draft: Object.freeze({ to: candidate.recipient, amount, data: "0x" }),
      expected: Object.freeze({ to: candidate.recipient, value: candidate.value, data: "0x" }),
    });
  }
  const matches = snapshots.flatMap((snapshot) => {
    const parsed = safeTokenSnapshotSchema.safeParse(snapshot);
    return parsed.success &&
      parsed.data.chainId === candidate.chainId &&
      parsed.data.safe === candidate.safe &&
      parsed.data.token === candidate.token
      ? [parsed.data]
      : [];
  });
  const token = matches.length === 1 ? matches[0] : undefined;
  if (!token || token.balance === null || token.decimals === null) return undefined;
  const amount = formatUnits(BigInt(candidate.baseUnits), token.decimals);
  if (parseUnits(amount, token.decimals).toString() !== candidate.baseUnits) return undefined;
  const frozenToken = Object.freeze({ ...token });
  return Object.freeze({
    candidate,
    draft: Object.freeze({ to: candidate.recipient, amount, data: candidate.data }),
    token: frozenToken,
    expected: Object.freeze({ to: candidate.token, value: "0", data: candidate.data }),
  });
}

/** Recheck only the call fields and zero fee/refund policy created for this new request. */
export function assertSendAgainCall(prefill: SendAgainPrefill, input: unknown): SafeProposal {
  const proposal = parseProposal(input);
  const transaction = proposal.transaction;
  if (
    proposal.chainId !== prefill.candidate.chainId ||
    proposal.safe !== prefill.candidate.safe ||
    transaction.to !== prefill.expected.to ||
    transaction.value !== prefill.expected.value ||
    transaction.data !== prefill.expected.data ||
    transaction.operation !== 0 ||
    transaction.safeTxGas !== "0" ||
    transaction.baseGas !== "0" ||
    transaction.gasPrice !== "0" ||
    transaction.gasToken !== zeroAddress ||
    transaction.refundReceiver !== zeroAddress
  )
    throw new AppError("The prepared transaction no longer matches the History prefill.");
  return proposal;
}
