import {
  safeStateSchema,
  createProposal,
  parseProposal,
  type SafeProposal,
  type SafeStateSnapshot,
  type ProposalInspectionSnapshot,
} from "@safu/core";
import { getAddress, parseUnits, zeroAddress } from "viem";
import { AppError, MAX_JSON_BYTES } from "./api.js";

export interface CallDraft {
  to: string;
  amount: string;
  data: string;
}

export function safeAddress(value: string) {
  return safeStateSchema.shape.safe.parse(value);
}

export interface NativeCurrency {
  nativeCurrencySymbol: string;
  nativeCurrencyDecimals: number;
}

/** Plain native units only; never round excess fractional precision. */
export function nativeAmount(amount: string, currency: NativeCurrency): string {
  if (
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amount) ||
    (amount.split(".")[1]?.length ?? 0) > currency.nativeCurrencyDecimals
  )
    throw new AppError(
      `Enter a ${currency.nativeCurrencySymbol} amount with at most ${currency.nativeCurrencyDecimals} decimal places.`,
    );
  return parseUnits(amount, currency.nativeCurrencyDecimals).toString();
}

export function callProposal(
  safe: SafeStateSnapshot,
  draft: CallDraft,
  currency: NativeCurrency,
): SafeProposal {
  const value = nativeAmount(draft.amount, currency);
  try {
    return createProposal({
      chainId: safe.chainId,
      safe: safe.safe,
      transaction: {
        to: draft.to,
        value,
        data: draft.data,
        operation: 0,
        safeTxGas: "0",
        baseGas: "0",
        gasPrice: "0",
        gasToken: zeroAddress,
        refundReceiver: zeroAddress,
        nonce: safe.nonce,
      },
    });
  } catch {
    throw new AppError(
      "Check the recipient address and hex calldata. Addresses must have a valid checksum when mixed case.",
    );
  }
}

export function importProposal(text: string): SafeProposal {
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES)
    throw new AppError("Proposal files must be 1 MiB or smaller.");
  try {
    return parseProposal(JSON.parse(text));
  } catch {
    throw new AppError(
      "This is not a valid Safu proposal. Check every field and the transaction hash.",
    );
  }
}

export function assertInspection(proposal: SafeProposal, inspection: ProposalInspectionSnapshot) {
  if (
    inspection.chainId !== proposal.chainId ||
    getAddress(inspection.safe) !== proposal.safe ||
    inspection.contractHash !== proposal.safeTxHash
  ) {
    throw new AppError(
      "The account check does not match this proposal. Inspect the transaction again.",
    );
  }
  if (!inspection.nonceMatches || inspection.nonce !== proposal.transaction.nonce) {
    throw new AppError(
      `This proposal uses nonce ${proposal.transaction.nonce}, but the Safe is now at nonce ${inspection.nonce}. Prepare a new proposal.`,
    );
  }
}

export function downloadJson(filename: string, value: unknown, space: 0 | 2 = 2) {
  const text = JSON.stringify(value, null, space);
  const blob = new Blob([space === 0 ? text : `${text}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
