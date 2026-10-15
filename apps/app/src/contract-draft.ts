import type { ContractAbiEvidence } from "@safu/core";
import { AppError } from "./api.js";

export interface ContractDraft {
  target: string;
  evidence: ContractAbiEvidence | undefined;
  signature: string;
  values: (string | boolean | undefined)[];
}
export const emptyContractDraft = (): ContractDraft => ({
  target: "",
  evidence: undefined,
  signature: "",
  values: [],
});

/** Display input bounds only; canonical types/encoding are independently checked by core. */
export function changeContractTarget(draft: ContractDraft, target: string): ContractDraft {
  if (target.length > 128) throw new AppError("Enter the contract address, without extra text.");
  return { target, evidence: undefined, signature: "", values: [] };
}

export function changeContractValue(
  values: readonly (string | boolean | undefined)[],
  types: readonly string[],
  index: number,
  value: string | boolean | undefined,
): (string | boolean | undefined)[] {
  if (types.length > 16 || index < 0 || index >= types.length)
    throw new AppError("Choose a supported contract function first.");
  const type = types[index];
  const dynamic = type === "string" || type === "bytes";
  if (typeof value === "string" && value.length > (dynamic ? 8194 : 256))
    throw new AppError(
      dynamic
        ? "This form accepts at most 4 KiB of string and bytes input. Your previous value was kept."
        : "This input is too long. Your previous value was kept.",
    );
  const next = [...values];
  next[index] = value;
  let dynamicBytes = 0;
  for (let position = 0; position < types.length; position++) {
    const input = next[position];
    if (typeof input !== "string") continue;
    if (types[position] === "string") dynamicBytes += new TextEncoder().encode(input).byteLength;
    else if (types[position] === "bytes")
      dynamicBytes += Math.ceil(Math.max(0, input.length - (input.startsWith("0x") ? 2 : 0)) / 2);
  }
  if (dynamicBytes > 4096)
    throw new AppError(
      "This form accepts at most 4 KiB of string and bytes input in total. Your previous value was kept.",
    );
  return next;
}
